import { spawn, type SpawnOptions } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, lstatSync, renameSync, type BigIntStats } from 'node:fs'
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
  type FileHandle
} from 'node:fs/promises'
import { join } from 'node:path'
import { addAbortSignal, Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'
import {
  compareSemver,
  isSafeGithubAssetUrl,
  isSafeGithubDownloadRedirectUrl,
  isValidUpdateVersion,
  parseExpectedInstallerSha256,
  type AppUpdateAssetInfo,
  type AppUpdateCheckResult,
  type AppUpdateState
} from '@shared/update-check'
import { errorMessage, UserFacingError } from './errors'
import { checkForGithubUpdate } from './update-check'

const MAX_INSTALLER_BYTES = 500 * 1024 * 1024
const MAX_METADATA_BYTES = 256 * 1024
const METADATA_TIMEOUT_MS = 10_000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const METADATA_FILENAME = 'update-verified.json'
const NO_AUTO_INSTALL = '开发模式或当前平台不支持自动覆盖安装，请前往 GitHub Release 页面手动下载。'
const NO_CHECKSUM = new UserFacingError(
  'UPDATE_SHA256_MISSING',
  '该版本未附带 SHA-256 校验信息，为保障安全请前往 GitHub Release 页面手动核验下载。'
)
const INSTALLING_MESSAGE = '正在退出并安装更新，完成后将自动重启 StudyNext…'
const EMPTY_DOWNLOAD = {
  downloadedBytes: 0,
  totalBytes: null,
  percent: null,
  downloadedFilePath: null
}

type UpdateRelease = AppUpdateCheckResult & {
  latestVersion: string
  installerAsset: AppUpdateAssetInfo
}
type ExpectedInstaller = { sha256: string; size: number | null }

interface VerifiedUpdate {
  version: string
  fileName: string
  sha256: string
  size: number
}

interface AppUpdaterOptions {
  fetchImpl?: typeof fetch
  spawnImpl?: (
    executable: string,
    args: string[],
    options: SpawnOptions
  ) => {
    once(event: 'spawn', listener: () => void): void
    once(event: 'error', listener: (error: Error) => void): void
    unref(): void
  }
  userDataDir: string
  currentVersion: string
  platform: NodeJS.Platform
  isPackaged: boolean
  onStateChange: (state: AppUpdateState) => void
  beforeInstallAndQuit: () => Promise<void | (() => void)>
  quitApp: () => void
}

function integrityError(detail: string): UserFacingError {
  return new UserFacingError('UPDATE_INTEGRITY', `安装包校验失败（${detail}），请重新下载。`)
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return (
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

async function hasMzHeader(file: FileHandle): Promise<boolean> {
  const header = Buffer.alloc(2)
  const { bytesRead } = await file.read(header, 0, header.length, 0)
  return bytesRead === 2 && header[0] === 0x4d && header[1] === 0x5a
}

async function verifyInstallerFile(
  path: string,
  expected: ExpectedInstaller
): Promise<BigIntStats | null> {
  try {
    const initial = await lstat(path, { bigint: true })
    if (!initial.isFile() || initial.size < 2n || initial.size > BigInt(MAX_INSTALLER_BYTES))
      return null
    if (expected.size !== null && initial.size !== BigInt(expected.size)) return null

    const file = await open(path, 'r')
    try {
      if (!sameFile(initial, await file.stat({ bigint: true })) || !(await hasMzHeader(file)))
        return null
      const hash = createHash('sha256')
      let size = 0
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        size += chunk.length
        if (size > Number(initial.size)) return null
        hash.update(chunk)
      }
      if (size !== Number(initial.size) || hash.digest('hex').toUpperCase() !== expected.sha256)
        return null
      return sameFile(initial, await lstat(path, { bigint: true })) ? initial : null
    } finally {
      await file.close()
    }
  } catch {
    return null
  }
}

interface AssetResponse {
  headers: Headers
  body: Readable
}

export class AppUpdaterService {
  private readonly fetchImpl: typeof fetch
  private readonly spawnImpl: NonNullable<AppUpdaterOptions['spawnImpl']>
  private readonly updatesDir: string
  private readonly supported: boolean
  private state: AppUpdateState
  private latestResult: AppUpdateCheckResult | null = null
  private verified: VerifiedUpdate | null = null
  private checkRequest: Promise<AppUpdateCheckResult> | null = null
  private downloadJob: { controller: AbortController; completion: Promise<AppUpdateState> } | null =
    null
  private preparingInstall = false
  private cleanup: Promise<void> | null = null

  constructor(private readonly options: AppUpdaterOptions) {
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.spawnImpl = options.spawnImpl ?? spawn
    this.updatesDir = join(options.userDataDir, 'updates')
    this.supported = options.platform === 'win32' && options.isPackaged
    this.state = {
      stage: 'idle',
      currentVersion: options.currentVersion,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      notesPreview: null,
      canAutoInstall: false,
      ...EMPTY_DOWNLOAD,
      message: '尚未检查版本更新。',
      checkedAt: null
    }
  }

  getState(): AppUpdateState {
    return this.state
  }

  async checkForUpdates(): Promise<AppUpdateState> {
    if (!this.checkRequest && !this.downloadJob && !this.installBusy) {
      await this.checkForRelease()
    }
    return this.state
  }

  // The original IPC method still returns the GitHub release check result.
  async checkForRelease(): Promise<AppUpdateCheckResult> {
    if (this.checkRequest) return this.checkRequest
    if (this.latestResult && (this.downloadJob || this.installBusy)) return this.latestResult
    this.checkRequest = Promise.resolve().then(() => this.runCheck())
    this.verified = null
    this.setState({ stage: 'checking', ...EMPTY_DOWNLOAD, message: '正在检查新版本…' })
    try {
      return await this.checkRequest
    } finally {
      this.checkRequest = null
    }
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.downloadJob?.controller.signal.aborted) await this.downloadJob.completion
    if (
      this.checkRequest ||
      this.downloadJob ||
      this.installBusy ||
      this.state.stage === 'downloaded'
    ) {
      return this.state
    }
    if (!this.supported) return this.setState({ stage: 'error', message: NO_AUTO_INSTALL })
    const release = this.latestResult
    if (
      release?.status !== 'update_available' ||
      !release.latestVersion ||
      !release.installerAsset
    ) {
      return this.setState({
        stage: 'error',
        message: '未找到可用的更新安装包，请检查新版本或前往 GitHub Release 页面手动下载。'
      })
    }

    const update = {
      ...release,
      latestVersion: release.latestVersion,
      installerAsset: release.installerAsset
    }
    const controller = new AbortController()
    const completion = Promise.resolve().then(() =>
      this.downloadInstaller(update, controller.signal)
    )
    this.downloadJob = { controller, completion }
    this.setState({
      stage: 'downloading',
      ...EMPTY_DOWNLOAD,
      totalBytes: release.installerAsset.size,
      percent: release.installerAsset.size === null ? null : 0,
      message: '正在获取安装包校验信息…'
    })
    try {
      return await completion
    } finally {
      this.downloadJob = null
    }
  }

  cancelDownload(): AppUpdateState {
    if (
      !this.downloadJob ||
      (this.state.stage !== 'downloading' && this.state.stage !== 'verifying')
    ) {
      return this.state
    }
    this.downloadJob.controller.abort()
    return this.setState({
      stage: 'available',
      ...EMPTY_DOWNLOAD,
      message: '已取消下载更新，可随时重试。'
    })
  }

  async installUpdateAndRestart(): Promise<{ ok: boolean; message: string }> {
    if (!this.supported) return { ok: false, message: NO_AUTO_INSTALL }
    if (this.installBusy) return { ok: false, message: '更新正在安装，请稍候。' }
    const path = this.state.downloadedFilePath
    if (this.state.stage !== 'downloaded' || !path || !this.verified) {
      return { ok: false, message: '请先下载并校验更新安装包。' }
    }

    this.preparingInstall = true
    try {
      if (!(await verifyInstallerFile(path, this.verified))) return this.rejectChangedInstaller()
      let rollback: void | (() => void)
      try {
        rollback = await this.options.beforeInstallAndQuit()
      } catch (error) {
        return { ok: false, message: errorMessage(error) }
      }

      this.setState({ stage: 'installing', message: INSTALLING_MESSAGE })
      // Shutdown preparation can take time. Rehash after it and confirm the path just before spawn.
      const verifiedStat = await verifyInstallerFile(path, this.verified)
      if (!verifiedStat || !this.matchesInstallerStat(path, verifiedStat)) {
        rollback?.()
        return this.rejectChangedInstaller()
      }
      try {
        const child = this.spawnImpl(path, ['/S', '--updated', '--force-run'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        })
        await new Promise<void>((resolve, reject) => {
          child.once('spawn', resolve)
          child.once('error', reject)
        })
        child.unref()
      } catch {
        rollback?.()
        const message = '无法启动更新安装包，请重试或前往 GitHub Release 页面下载安装。'
        this.setState({ stage: 'downloaded', message })
        return { ok: false, message }
      }
    } finally {
      this.preparingInstall = false
    }

    this.options.quitApp()
    return { ok: true, message: INSTALLING_MESSAGE }
  }

  cleanupStaleUpdateFiles(): void {
    this.cleanup ??= this.removeStaleFiles().catch(() => undefined)
  }

  private get installBusy(): boolean {
    return this.preparingInstall || this.state.stage === 'installing'
  }

  private setState(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = { ...this.state, ...patch }
    this.options.onStateChange(this.state)
    return this.state
  }

  private async runCheck(): Promise<AppUpdateCheckResult> {
    const result = await checkForGithubUpdate(this.options.currentVersion, this.fetchImpl)
    this.latestResult = result
    const releaseState = {
      latestVersion: result.latestVersion,
      releaseUrl: result.releaseUrl,
      publishedAt: result.publishedAt,
      notesPreview: result.notesPreview,
      canAutoInstall: this.supported && Boolean(result.installerAsset),
      checkedAt: new Date().toISOString(),
      message: result.message
    }
    if (result.status !== 'update_available') {
      this.setState({
        ...releaseState,
        stage: result.status === 'no_release' ? 'idle' : result.status
      })
      return result
    }

    const { latestVersion, installerAsset } = result
    if (releaseState.canAutoInstall && latestVersion && installerAsset) {
      const cached = await this.checkCachedInstaller({ ...result, latestVersion, installerAsset })
      if (cached) {
        this.markDownloaded(cached.verified, cached.path, releaseState)
        return result
      }
    }
    this.setState({
      ...releaseState,
      stage: 'available',
      message: releaseState.canAutoInstall
        ? `发现新版本 v${latestVersion}，可在应用内下载。`
        : result.message
    })
    return result
  }

  private async checkCachedInstaller(
    release: UpdateRelease
  ): Promise<{ verified: VerifiedUpdate; path: string } | null> {
    const { latestVersion, installerAsset } = release
    const path = join(this.updatesDir, installerAsset.name)
    try {
      await this.cleanup
      if (!(await lstat(this.updatesDir)).isDirectory() || !(await lstat(path)).isFile())
        return null
      // The sidecar records verification. The current release supplies the trusted hash.
      const expected = await this.resolveExpectedInstaller(release)
      if (!expected) return null
      const stat = await verifyInstallerFile(path, expected)
      if (!stat) return null
      return {
        path,
        verified: {
          version: latestVersion,
          fileName: installerAsset.name,
          sha256: expected.sha256,
          size: Number(stat.size)
        }
      }
    } catch {
      return null
    }
  }

  private async downloadInstaller(
    release: UpdateRelease,
    signal: AbortSignal
  ): Promise<AppUpdateState> {
    const { latestVersion, installerAsset } = release
    const path = join(this.updatesDir, installerAsset.name)
    const partial = `${path}.part`
    const metadata = join(this.updatesDir, METADATA_FILENAME)
    const metadataPartial = `${metadata}.part`
    let cleanPartialFiles = false
    let failureMessage = '下载更新失败，请检查网络或磁盘空间后重试。'
    try {
      await this.cleanup
      signal.throwIfAborted()
      const expected = await this.resolveExpectedInstaller(release, signal)
      signal.throwIfAborted()
      if (!expected) throw NO_CHECKSUM
      if (expected.size !== null && expected.size > MAX_INSTALLER_BYTES) {
        throw integrityError('超过 500 MB 上限')
      }

      await mkdir(this.updatesDir, { recursive: true })
      if (!(await lstat(this.updatesDir)).isDirectory()) {
        throw new UserFacingError(
          'UPDATE_DIRECTORY_INVALID',
          '更新下载目录不可用，请检查本地数据目录。'
        )
      }
      cleanPartialFiles = true
      await Promise.all([rm(partial, { force: true }), rm(metadataPartial, { force: true })])
      const response = await this.fetchAsset(installerAsset.downloadUrl, signal)
      const { size, sha256 } = await this.streamInstaller(response, partial, expected.size, signal)
      signal.throwIfAborted()
      this.setState({ stage: 'verifying', downloadedBytes: size, message: '正在校验安装包完整性…' })
      signal.throwIfAborted()
      if (expected.size !== null && size !== expected.size) throw integrityError('大小不符')
      if (sha256 !== expected.sha256) throw integrityError('SHA-256 不匹配')
      const file = await open(partial, 'r')
      try {
        if (!(await hasMzHeader(file))) throw integrityError('缺少 Windows 安装包 MZ 标识')
      } finally {
        await file.close()
      }

      const verified = { version: latestVersion, fileName: installerAsset.name, sha256, size }
      await writeFile(metadataPartial, JSON.stringify(verified), { flag: 'wx', signal })
      signal.throwIfAborted()
      // Publish the executable last so a sidecar write failure leaves no new installer.
      renameSync(metadataPartial, metadata)
      renameSync(partial, path)
      return this.markDownloaded(verified, path)
    } catch (error) {
      if (error instanceof UserFacingError) failureMessage = error.message
    } finally {
      if (cleanPartialFiles) {
        await Promise.allSettled([
          rm(partial, { force: true }),
          rm(metadataPartial, { force: true })
        ])
      }
    }
    return signal.aborted ? this.state : this.setState({ stage: 'error', message: failureMessage })
  }

  private async streamInstaller(
    response: AssetResponse,
    path: string,
    expectedBytes: number | null,
    signal: AbortSignal
  ): Promise<{ size: number; sha256: string }> {
    const { body } = response
    const length = Number(response.headers.get('content-length'))
    const encoding = response.headers.get('content-encoding')
    const declaredBytes =
      (!encoding || encoding === 'identity') && Number.isSafeInteger(length) && length > 0
        ? length
        : null
    const totalBytes = expectedBytes ?? declaredBytes
    if (totalBytes !== null && totalBytes > MAX_INSTALLER_BYTES) {
      body.destroy()
      throw integrityError('超过 500 MB 上限')
    }
    if (expectedBytes !== null && declaredBytes !== null && expectedBytes !== declaredBytes) {
      body.destroy()
      throw integrityError('大小不符')
    }

    const hash = createHash('sha256')
    let size = 0
    let lastReport = Date.now()
    let lastPercent = 0
    this.setState({ totalBytes, percent: totalBytes === null ? null : 0, message: '正在下载更新…' })
    const measure = new Transform({
      transform: (chunk: Buffer, _encoding, done) => {
        size += chunk.length
        if (size > MAX_INSTALLER_BYTES) return done(integrityError('超过 500 MB 上限'))
        if (expectedBytes !== null && size > expectedBytes) return done(integrityError('大小不符'))
        hash.update(chunk)
        const percent =
          totalBytes === null ? null : Math.min(100, Math.floor((size / totalBytes) * 100))
        const now = Date.now()
        if (now - lastReport >= 150 || (percent !== null && percent >= lastPercent + 2)) {
          this.setState({ downloadedBytes: size, percent })
          lastReport = now
          lastPercent = percent ?? 0
        }
        done(null, chunk)
      }
    })
    await pipeline(body, measure, createWriteStream(path, { flags: 'wx' }), { signal })
    return { size, sha256: hash.digest('hex').toUpperCase() }
  }

  private async resolveExpectedInstaller(
    release: UpdateRelease,
    signal?: AbortSignal
  ): Promise<ExpectedInstaller | null> {
    const { latestVersion, installerAsset, manifestAsset, checksumsAsset } = release
    const input = { installerName: installerAsset.name, expectedVersion: latestVersion }
    const manifest = await this.readMetadata(manifestAsset, signal)
    if (manifest !== null) {
      let payload: unknown = null
      try {
        payload = JSON.parse(manifest)
      } catch {
        // An invalid manifest cannot supply an expected hash.
      }
      const expected = parseExpectedInstallerSha256({ ...input, manifestPayload: payload })
      if (expected) return expected
    }
    const checksumsText = await this.readMetadata(checksumsAsset, signal)
    const expected = parseExpectedInstallerSha256({
      ...input,
      checksumsText,
      assetDigestSha256: installerAsset.sha256
    })
    return expected ? { sha256: expected.sha256, size: expected.size ?? installerAsset.size } : null
  }

  private async readMetadata(
    asset: AppUpdateAssetInfo | null | undefined,
    signal?: AbortSignal
  ): Promise<string | null> {
    if (!asset || (asset.size !== null && asset.size > MAX_METADATA_BYTES)) return null
    const timeout = AbortSignal.timeout(METADATA_TIMEOUT_MS)
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const response = await this.fetchAsset(asset.downloadUrl, requestSignal)
      const body = addAbortSignal(requestSignal, response.body)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of body) {
        size += chunk.length
        if (size > MAX_METADATA_BYTES) return null
        chunks.push(chunk)
      }
      return Buffer.concat(chunks).toString('utf8')
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  private async fetchAsset(url: string, signal: AbortSignal): Promise<AssetResponse> {
    if (!isSafeGithubAssetUrl(url)) {
      throw new UserFacingError('UPDATE_URL_BLOCKED', '更新文件下载地址不在 StudyNext 发布范围内。')
    }
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      signal.throwIfAborted()
      const response = await this.fetchImpl(url, {
        credentials: 'omit',
        redirect: 'manual',
        signal
      })
      if (response.ok && response.body) {
        return {
          headers: response.headers,
          body: Readable.fromWeb(response.body as ReadableStream<Uint8Array>)
        }
      }
      void response.body?.cancel().catch(() => undefined)
      if (!REDIRECT_STATUSES.has(response.status)) {
        throw new UserFacingError(
          'UPDATE_HTTP',
          `无法下载更新文件（HTTP ${response.status}），请稍后重试。`
        )
      }
      const location = response.headers.get('location')
      const redirect = location && URL.canParse(location, url) ? new URL(location, url).href : null
      if (!isSafeGithubDownloadRedirectUrl(redirect)) {
        throw new UserFacingError(
          'UPDATE_REDIRECT_BLOCKED',
          '更新文件重定向到不受信任的地址，已停止下载。'
        )
      }
      url = redirect
    }
    throw new UserFacingError('UPDATE_REDIRECT_LIMIT', '更新文件重定向次数过多，请尝试手动下载。')
  }

  private markDownloaded(
    verified: VerifiedUpdate,
    path: string,
    releaseState?: Partial<AppUpdateState>
  ): AppUpdateState {
    this.verified = verified
    return this.setState({
      ...releaseState,
      stage: 'downloaded',
      downloadedBytes: verified.size,
      totalBytes: verified.size,
      percent: 100,
      downloadedFilePath: path,
      message: `新版本 v${verified.version} 已下载并通过 SHA-256 校验。`
    })
  }

  private matchesInstallerStat(path: string, verifiedStat: BigIntStats): boolean {
    try {
      return sameFile(verifiedStat, lstatSync(path, { bigint: true }))
    } catch {
      return false
    }
  }

  private rejectChangedInstaller(): { ok: false; message: string } {
    const message = '更新安装包已丢失或校验失败，请重新下载。'
    this.verified = null
    this.setState({ stage: 'available', ...EMPTY_DOWNLOAD, message })
    return { ok: false, message }
  }

  private async removeStaleFiles(): Promise<void> {
    if (!(await lstat(this.updatesDir)).isDirectory()) return
    const entries = await readdir(this.updatesDir, { withFileTypes: true })
    await Promise.allSettled(
      entries
        .filter((entry) => !entry.isDirectory())
        .map(async ({ name }) => {
          const path = join(this.updatesDir, name)
          if (name.endsWith('.part')) return rm(path, { force: true })
          const installerVersion = /^StudyNext-Setup-([0-9a-z.+_-]+)\.exe$/i.exec(name)?.[1]
          if (
            isValidUpdateVersion(installerVersion) &&
            compareSemver(installerVersion, this.options.currentVersion) <= 0
          ) {
            return rm(path, { force: true })
          }
          if (name === METADATA_FILENAME) {
            const metadata = (await lstat(path)).isFile()
              ? (JSON.parse(await readFile(path, 'utf8')) as { version?: unknown } | null)
              : null
            if (
              isValidUpdateVersion(metadata?.version) &&
              compareSemver(metadata.version, this.options.currentVersion) <= 0
            ) {
              await rm(path, { force: true })
            }
          }
        })
    )
  }
}
