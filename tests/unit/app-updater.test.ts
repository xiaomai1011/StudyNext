import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateState } from '../../src/shared/update-check'
import { AppUpdaterService } from '../../src/main/lib/app-updater'

const LATEST_RELEASE_API = 'https://api.github.com/repos/xiaomai1011/StudyNext/releases/latest'
const RELEASE = 'https://github.com/xiaomai1011/StudyNext/releases'
const VERSION = '0.6.0'
const RELEASE_PAGE = `${RELEASE}/tag/v${VERSION}`
const ASSETS = `${RELEASE}/download/v${VERSION}`
const INSTALLER_NAME = `StudyNext-Setup-${VERSION}.exe`
const MANIFEST_NAME = 'release-manifest.json'
const CHECKSUMS_NAME = 'SHA256SUMS.txt'
const CDN = 'https://release-assets.githubusercontent.com/fixture'
const INSTALLER = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(198, 0x21)])

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex').toUpperCase()
}

function releaseAsset(name: string, overrides: Record<string, unknown> = {}) {
  return { name, browser_download_url: `${ASSETS}/${name}`, ...overrides }
}

function installerAsset(overrides: Record<string, unknown> = {}) {
  return releaseAsset(INSTALLER_NAME, {
    size: INSTALLER.length,
    digest: `sha256:${sha256(INSTALLER)}`,
    ...overrides
  })
}

function releaseResponse(assets: unknown[] = [installerAsset()]): Response {
  return Response.json({
    tag_name: `v${VERSION}`,
    html_url: RELEASE_PAGE,
    body: 'Update notes',
    assets
  })
}

function installerResponse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(INSTALLER.subarray(0, 1))
        controller.enqueue(INSTALLER.subarray(1, 80))
        controller.enqueue(INSTALLER.subarray(80))
        controller.close()
      }
    })
  )
}

function createFetch(routes: Record<string, () => Response> = {}) {
  const responses: Record<string, () => Response> = {
    [LATEST_RELEASE_API]: releaseResponse,
    [`${ASSETS}/${INSTALLER_NAME}`]: installerResponse,
    ...routes
  }
  return vi.fn<typeof fetch>(async (input) => {
    const response = responses[String(input)]
    if (!response) throw new Error(`Unexpected fetch: ${String(input)}`)
    return response()
  })
}

function redirect(location: string): Response {
  return new Response(null, { status: 302, headers: { location } })
}

describe('AppUpdaterService', () => {
  let userDataDir: string
  let updatesDir: string
  let installerPath: string
  let metadataPath: string

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'studynext-updater-test-'))
    updatesDir = join(userDataDir, 'updates')
    installerPath = join(updatesDir, INSTALLER_NAME)
    metadataPath = join(updatesDir, 'update-verified.json')
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  function createService(
    overrides: Partial<ConstructorParameters<typeof AppUpdaterService>[0]> = {}
  ) {
    const events: AppUpdateState[] = []
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const spawnImpl = vi.fn<
      NonNullable<ConstructorParameters<typeof AppUpdaterService>[0]['spawnImpl']>
    >(() => {
      queueMicrotask(() => child.emit('spawn'))
      return child
    })
    const beforeInstallAndQuit = vi.fn<() => Promise<void | (() => void)>>(async () => undefined)
    const quitApp = vi.fn()
    const service = new AppUpdaterService({
      userDataDir,
      currentVersion: '0.5.0',
      platform: 'win32',
      isPackaged: true,
      fetchImpl: createFetch(),
      spawnImpl,
      beforeInstallAndQuit,
      quitApp,
      onStateChange: (state) => events.push(state),
      ...overrides
    })
    return { service, events, child, spawnImpl, beforeInstallAndQuit, quitApp }
  }

  it('deduplicates concurrent checks and preserves the legacy check result', async () => {
    const fetchImpl = createFetch()
    const { service, events } = createService({ fetchImpl })
    const check = service.checkForUpdates()
    const sameCheck = service.checkForRelease()
    await expect(service.checkForUpdates()).resolves.toMatchObject({ stage: 'checking' })
    await expect(check).resolves.toMatchObject({
      stage: 'available',
      latestVersion: VERSION,
      canAutoInstall: true,
      notesPreview: 'Update notes'
    })
    await expect(sameCheck).resolves.toMatchObject({
      status: 'update_available',
      latestVersion: VERSION
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(events.map(({ stage }) => stage)).toEqual(['checking', 'available'])
  })

  it('streams a redirected installer, publishes progress, and reuses the verified file on the next launch', async () => {
    const fetchImpl = createFetch({
      [LATEST_RELEASE_API]: () =>
        releaseResponse([
          installerAsset({ digest: `sha256:${'00'.repeat(32)}` }),
          releaseAsset(MANIFEST_NAME),
          releaseAsset(CHECKSUMS_NAME)
        ]),
      [`${ASSETS}/${MANIFEST_NAME}`]: () =>
        Response.json({
          schemaVersion: 1,
          version: VERSION,
          installer: { file: INSTALLER_NAME, sha256: sha256(INSTALLER), size: INSTALLER.length }
        }),
      [`${ASSETS}/${INSTALLER_NAME}`]: () => redirect(CDN),
      [CDN]: installerResponse
    })
    const { service, events } = createService({ fetchImpl })
    await service.checkForUpdates()
    const state = await service.downloadUpdate()
    expect(state).toMatchObject({
      stage: 'downloaded',
      downloadedFilePath: installerPath,
      downloadedBytes: INSTALLER.length,
      totalBytes: INSTALLER.length,
      percent: 100
    })
    expect(events).toContainEqual(
      expect.objectContaining({ stage: 'downloading', downloadedBytes: 80, percent: 40 })
    )
    expect(events.map(({ stage }) => stage)).toContain('verifying')
    expect(readdirSync(updatesDir).sort()).toEqual([INSTALLER_NAME, 'update-verified.json'].sort())
    expect(readFileSync(installerPath)).toEqual(INSTALLER)
    expect(JSON.parse(readFileSync(metadataPath, 'utf8'))).toEqual({
      version: VERSION,
      fileName: INSTALLER_NAME,
      sha256: sha256(INSTALLER),
      size: INSTALLER.length
    })
    expect(fetchImpl.mock.calls.slice(1).map(([url]) => url)).toEqual([
      `${ASSETS}/${MANIFEST_NAME}`,
      `${ASSETS}/${INSTALLER_NAME}`,
      CDN
    ])
    for (const [, options] of fetchImpl.mock.calls.slice(1)) {
      expect(options).toMatchObject({
        credentials: 'omit',
        redirect: 'manual',
        signal: expect.any(AbortSignal)
      })
    }

    fetchImpl.mockClear()
    const restarted = createService({ fetchImpl }).service
    await expect(restarted.checkForUpdates()).resolves.toMatchObject({
      stage: 'downloaded',
      downloadedFilePath: installerPath,
      percent: 100
    })
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      LATEST_RELEASE_API,
      `${ASSETS}/${MANIFEST_NAME}`
    ])
  })

  it('falls back to the checksum asset when manifest fetch fails and leaves unknown size indeterminate', async () => {
    const fetchImpl = createFetch({
      [LATEST_RELEASE_API]: () =>
        releaseResponse([
          installerAsset({ digest: null, size: null }),
          releaseAsset(MANIFEST_NAME),
          releaseAsset(CHECKSUMS_NAME)
        ]),
      [`${ASSETS}/${MANIFEST_NAME}`]: () => new Response(null, { status: 404 }),
      [`${ASSETS}/${CHECKSUMS_NAME}`]: () =>
        new Response(`${sha256(INSTALLER).toLowerCase()}  ${INSTALLER_NAME}\n`)
    })
    const { service, events } = createService({ fetchImpl })
    await service.checkForUpdates()
    await expect(service.downloadUpdate()).resolves.toMatchObject({
      stage: 'downloaded',
      percent: 100
    })
    expect(events.filter(({ stage }) => stage === 'downloading')).toEqual(
      expect.arrayContaining([expect.objectContaining({ totalBytes: null, percent: null })])
    )
  })

  it('does not download without a trusted hash and keeps the manual release link', async () => {
    const fetchImpl = createFetch({
      [LATEST_RELEASE_API]: () => releaseResponse([installerAsset({ digest: null })])
    })
    const { service } = createService({ fetchImpl })
    await service.checkForUpdates()
    await expect(service.downloadUpdate()).resolves.toMatchObject({
      stage: 'error',
      releaseUrl: RELEASE_PAGE,
      message: '该版本未附带 SHA-256 校验信息，为保障安全请前往 GitHub Release 页面手动核验下载。'
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(existsSync(installerPath)).toBe(false)
  })

  it('rejects a redirect off the allowlist without requesting that URL', async () => {
    const fetchImpl = createFetch({
      [`${ASSETS}/${INSTALLER_NAME}`]: () => redirect(CDN),
      [CDN]: () => redirect('https://example.com/installer.exe')
    })
    const { service } = createService({ fetchImpl })
    await service.checkForUpdates()
    const state = await service.downloadUpdate()
    expect(state.stage).toBe('error')
    expect(state.message).toContain('不受信任')
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([
      LATEST_RELEASE_API,
      `${ASSETS}/${INSTALLER_NAME}`,
      CDN
    ])
    expect(readdirSync(updatesDir)).toEqual([])
  })

  it('limits requests to five redirects', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url === LATEST_RELEASE_API) return releaseResponse()
      const hop = Number(new URL(url).searchParams.get('hop'))
      return redirect(`${CDN}?hop=${hop + 1}`)
    })
    const { service } = createService({ fetchImpl })
    await service.checkForUpdates()
    await expect(service.downloadUpdate()).resolves.toMatchObject({
      stage: 'error',
      message: expect.stringContaining('重定向次数过多')
    })
    expect(fetchImpl).toHaveBeenCalledTimes(7)
    expect(fetchImpl).not.toHaveBeenCalledWith(`${CDN}?hop=6`, expect.anything())
  })

  it.each([
    ['SHA-256 不匹配', INSTALLER, INSTALLER.length, '00'.repeat(32)],
    ['大小不符', INSTALLER, INSTALLER.length + 1, sha256(INSTALLER)],
    ['大小不符', INSTALLER, INSTALLER.length - 1, sha256(INSTALLER)],
    ['MZ 标识', Buffer.from('not a PE'), 8, sha256(Buffer.from('not a PE'))]
  ] as const)(
    'rejects an integrity failure (%s) and removes the partial file',
    async (detail, bytes, size, hash) => {
      const fetchImpl = createFetch({
        [LATEST_RELEASE_API]: () =>
          releaseResponse([installerAsset({ size, digest: `sha256:${hash}` })]),
        [`${ASSETS}/${INSTALLER_NAME}`]: () => new Response(Uint8Array.from(bytes))
      })
      const { service } = createService({ fetchImpl })
      await service.checkForUpdates()
      const state = await service.downloadUpdate()
      expect(state).toMatchObject({
        stage: 'error',
        downloadedFilePath: null,
        message: expect.stringContaining(detail)
      })
      expect(readdirSync(updatesDir)).toEqual([])
    }
  )

  it('enforces the 500 MB ceiling before consuming an oversized response', async () => {
    const fetchImpl = createFetch({
      [LATEST_RELEASE_API]: () => releaseResponse([installerAsset({ size: null })]),
      [`${ASSETS}/${INSTALLER_NAME}`]: () =>
        new Response('MZ', { headers: { 'content-length': String(500 * 1024 * 1024 + 1) } })
    })
    const { service } = createService({ fetchImpl })
    await service.checkForUpdates()
    await expect(service.downloadUpdate()).resolves.toMatchObject({
      stage: 'error',
      message: expect.stringContaining('超过 500 MB')
    })
    expect(readdirSync(updatesDir)).toEqual([])
  })

  it('cancels an in-flight stream and lets an immediate retry start after cleanup', async () => {
    const onStreamCancelled = vi.fn()
    let requests = 0
    const fetchImpl = createFetch({
      [`${ASSETS}/${INSTALLER_NAME}`]: () => {
        requests += 1
        if (requests > 1) return installerResponse()
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(INSTALLER.subarray(0, 80))
            },
            cancel: onStreamCancelled
          })
        )
      }
    })
    const { service } = createService({ fetchImpl })
    await service.checkForUpdates()
    const downloading = service.downloadUpdate()
    await vi.waitFor(() => expect(existsSync(`${installerPath}.part`)).toBe(true))
    expect(await service.checkForUpdates()).toMatchObject({ stage: 'downloading' })
    expect(service.cancelDownload()).toMatchObject({
      stage: 'available',
      message: '已取消下载更新，可随时重试。'
    })
    const retry = service.downloadUpdate()
    await expect(downloading).resolves.toMatchObject({ stage: 'available' })
    await expect(retry).resolves.toMatchObject({ stage: 'downloaded' })
    expect(onStreamCancelled).toHaveBeenCalledOnce()
    expect(requests).toBe(2)
    expect(existsSync(`${installerPath}.part`)).toBe(false)
  })

  it('cancels while verifying without committing the installer or metadata', async () => {
    const { service } = createService({
      onStateChange: (state) => {
        if (state.stage === 'verifying') service.cancelDownload()
      }
    })
    await service.checkForUpdates()
    await expect(service.downloadUpdate()).resolves.toMatchObject({ stage: 'available' })
    expect(readdirSync(updatesDir)).toEqual([])
  })

  it('rejects a modified cached file even if the sidecar hash was modified to match', async () => {
    const { service } = createService()
    await service.checkForUpdates()
    await service.downloadUpdate()
    const tampered = Buffer.from(INSTALLER)
    tampered[2] = 0
    writeFileSync(installerPath, tampered)
    writeFileSync(
      metadataPath,
      JSON.stringify({
        version: VERSION,
        fileName: INSTALLER_NAME,
        sha256: sha256(tampered),
        size: tampered.length
      })
    )
    await expect(service.checkForUpdates()).resolves.toMatchObject({
      stage: 'available',
      downloadedFilePath: null
    })
  })

  it.each(['modified', 'missing'] as const)(
    'resets a %s installer before spawn',
    async (change) => {
      const { service, spawnImpl, beforeInstallAndQuit, quitApp } = createService()
      await service.checkForUpdates()
      await service.downloadUpdate()
      if (change === 'missing') rmSync(installerPath)
      else
        writeFileSync(
          installerPath,
          Buffer.concat([Buffer.from('MZ'), Buffer.alloc(INSTALLER.length - 2)])
        )
      await expect(service.installUpdateAndRestart()).resolves.toMatchObject({
        ok: false,
        message: expect.stringContaining('校验失败')
      })
      expect(service.getState()).toMatchObject({ stage: 'available', downloadedFilePath: null })
      expect(beforeInstallAndQuit).not.toHaveBeenCalled()
      expect(spawnImpl).not.toHaveBeenCalled()
      expect(quitApp).not.toHaveBeenCalled()
    }
  )

  it('detects a file change during shutdown preparation and rolls back', async () => {
    const { service, spawnImpl, beforeInstallAndQuit, quitApp } = createService()
    const rollback = vi.fn()
    beforeInstallAndQuit.mockImplementation(async () => {
      rmSync(installerPath)
      return rollback
    })
    await service.checkForUpdates()
    await service.downloadUpdate()
    await expect(service.installUpdateAndRestart()).resolves.toMatchObject({ ok: false })
    expect(rollback).toHaveBeenCalledOnce()
    expect(service.getState().stage).toBe('available')
    expect(spawnImpl).not.toHaveBeenCalled()
    expect(quitApp).not.toHaveBeenCalled()
  })

  it('blocks installation while homework is active and retries with the silent restart arguments', async () => {
    const { service, child, spawnImpl, beforeInstallAndQuit, quitApp } = createService()
    beforeInstallAndQuit.mockRejectedValueOnce(new Error('正在处理作业提交区'))
    await service.checkForUpdates()
    await service.downloadUpdate()
    await expect(service.installUpdateAndRestart()).resolves.toEqual({
      ok: false,
      message: '正在处理作业提交区'
    })
    expect(service.getState().stage).toBe('downloaded')
    expect(spawnImpl).not.toHaveBeenCalled()
    await expect(service.installUpdateAndRestart()).resolves.toMatchObject({ ok: true })
    expect(service.getState().stage).toBe('installing')
    expect(beforeInstallAndQuit).toHaveBeenCalledBefore(spawnImpl)
    expect(spawnImpl).toHaveBeenCalledExactlyOnceWith(
      installerPath,
      ['/S', '--updated', '--force-run'],
      { detached: true, stdio: 'ignore', windowsHide: true }
    )
    expect(child.unref).toHaveBeenCalledBefore(quitApp)
    expect(quitApp).toHaveBeenCalledOnce()
  })

  it('recovers from a spawn error without quitting the app', async () => {
    const { service, child, spawnImpl, beforeInstallAndQuit, quitApp } = createService()
    const rollback = vi.fn()
    beforeInstallAndQuit.mockResolvedValue(rollback)
    spawnImpl.mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('error', new Error('spawn EPERM')))
      return child
    })
    await service.checkForUpdates()
    await service.downloadUpdate()
    await expect(service.installUpdateAndRestart()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('无法启动更新安装包')
    })
    expect(rollback).toHaveBeenCalledOnce()
    expect(service.getState().stage).toBe('downloaded')
    expect(quitApp).not.toHaveBeenCalled()
  })

  it.each([
    ['win32', false],
    ['linux', true]
  ] as const)('offers manual updates on %s with packaged=%s', async (platform, isPackaged) => {
    const { service, beforeInstallAndQuit, spawnImpl } = createService({ platform, isPackaged })
    await expect(service.checkForUpdates()).resolves.toMatchObject({
      stage: 'available',
      canAutoInstall: false,
      releaseUrl: RELEASE_PAGE
    })
    await expect(service.installUpdateAndRestart()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining('手动下载')
    })
    await expect(service.downloadUpdate()).resolves.toMatchObject({
      stage: 'error',
      releaseUrl: RELEASE_PAGE
    })
    expect(beforeInstallAndQuit).not.toHaveBeenCalled()
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it.each(['0.4.0', VERSION])(
    'cleans stale updates while keeping newer installers (metadata %s)',
    async (metadataVersion) => {
      mkdirSync(updatesDir)
      for (const name of [
        'StudyNext-Setup-0.4.0.exe',
        'StudyNext-Setup-0.5.0.exe',
        'StudyNext-Setup-0.7.0.exe.part',
        'update-verified.json.part',
        'other.exe',
        INSTALLER_NAME
      ]) {
        writeFileSync(join(updatesDir, name), INSTALLER)
      }
      writeFileSync(
        metadataPath,
        JSON.stringify({
          version: metadataVersion,
          fileName: INSTALLER_NAME,
          sha256: sha256(INSTALLER),
          size: INSTALLER.length
        })
      )
      const { service } = createService()
      service.cleanupStaleUpdateFiles()
      await expect(service.checkForUpdates()).resolves.toMatchObject({ stage: 'downloaded' })
      const remaining = [INSTALLER_NAME, 'other.exe']
      if (metadataVersion === VERSION) remaining.push('update-verified.json')
      expect(readdirSync(updatesDir).sort()).toEqual(remaining.sort())
    }
  )
})
