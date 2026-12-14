import { app, BrowserWindow, dialog, net, session, shell, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  copyFileSync,
  createWriteStream,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  unlinkSync
} from 'node:fs'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { PORTAL_PARTITION } from '@shared/constants'
import { classifyDownloadFailure, formatDownloadFailureSummary } from '@shared/download-error'
import { downloadSourceKey, selectRetryableFailedDownloads } from '@shared/materials'
import type { BatchRetryResult, MaterialLocalFile, PortalDownload } from '@shared/types'
import {
  buildAttachmentPreviewUrl,
  parseAttachmentDownloadUrl,
  resolveTaskAttachmentSource
} from '../integrations/chaoxing/attachment-download'
import {
  buildAnanasStatusUrl,
  parseAnanasPdfStatus
} from '../integrations/chaoxing/cookie-api/ananas-pdf'
import { ANANAS_PDF_REFERER, safeAnanasHttpsUrl } from '../integrations/chaoxing/cookie-api/http'
import { isManualRedirectCancelledError } from '../integrations/chaoxing/session-client'
import { errorMessage, UserFacingError } from '../lib/errors'
import { isIsolatedRuntime } from '../lib/runtime-isolation'
import { isPathCanonicallyWithinDir } from '../storage/workspace-path'
import { resolveMaterialDownloadSource } from '../materials/download-source'
import {
  invalidateMissingDownloadLocalFile,
  resolveVerifiedMaterialLocalFile
} from '../materials/local-files'
import type { StudyNextStore } from '../storage/store'
import { partialDownloadPath } from './download-recovery'
import { resolveDownloadFinishState } from './download-state'
import { extractContentDispositionFilename } from './download-filename'
import {
  isAllowedPortalUrl,
  safeDisplayUrl,
  upgradeChaoxingResourceHttpUrl,
  upgradePortalHttpUrl
} from './security'

export { extractContentDispositionFilename } from './download-filename'

export interface DownloadAttachmentMeta {
  taskId: string | null
  objectId: string
  fileName: string
  index?: number | null
}

const ANANAS_DOWNLOADFILE_REFERER =
  'https://mooc1.chaoxing.com/ananas/modules/downloadfile/index.html'
const ANANAS_ORIGINAL_DOWNLOAD_FIELDS = [
  'download',
  'downloadUrl',
  'downloadurl',
  'download_url',
  'http'
] as const
const ATTACHMENT_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const PORTAL_ATTACHMENT_DOWNLOAD_PATH =
  /^\/(?:download|file\/download|ananas\/(?:file\/)?download)(?:\/|$)/

const MAX_FILENAME_LENGTH = 140
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

export function normalizeFilenameKey(
  name: string,
  caseInsensitive = process.platform === 'win32'
): string {
  return caseInsensitive ? name.toLowerCase() : name
}

function stripTrailingDotsAndSpaces(name: string): string {
  return name.replace(/[. ]+$/, '')
}

function filenameCandidate(name: string, index: number): string {
  const suffix = index === 0 ? '' : ` (${index})`
  const maxLength = MAX_FILENAME_LENGTH - suffix.length
  const extension = extname(name).slice(0, maxLength - 2)
  const stem = stripTrailingDotsAndSpaces(name.slice(0, name.length - extname(name).length))
  const shortenedStem =
    stripTrailingDotsAndSpaces(stem.slice(0, maxLength - extension.length)) || '_'
  // Windows also recognizes device names before the first dot (e.g. CON.old.pdf).
  const device = WINDOWS_DEVICE_NAME.test(
    stripTrailingDotsAndSpaces(shortenedStem.split('.')[0] ?? '')
  )
  const safeStem = device
    ? `_${shortenedStem.slice(0, maxLength - extension.length - 1)}`
    : shortenedStem
  return stripTrailingDotsAndSpaces(`${safeStem}${suffix}${extension}`)
}

export function uniqueFilename(
  directory: string,
  raw: string,
  reserved: ReadonlySet<string> = new Set(),
  caseInsensitive = process.platform === 'win32'
): string {
  const trimmed = basename(raw)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim()
  const safe = stripTrailingDotsAndSpaces(trimmed) || `download-${Date.now()}`
  for (let index = 0; ; index += 1) {
    const candidate = filenameCandidate(safe, index)
    if (
      !existsSync(join(directory, candidate)) &&
      !reserved.has(normalizeFilenameKey(candidate, caseInsensitive))
    ) {
      return candidate
    }
  }
}

function publishPartialDownload(
  partPath: string,
  directory: string,
  filename: string,
  reserved: ReadonlySet<string>
): { filename: string; savePath: string } {
  let useCopy = false
  for (let index = 0; ; index += 1) {
    const candidate = filenameCandidate(filename, index)
    if (index > 0 && reserved.has(normalizeFilenameKey(candidate))) continue
    const savePath = join(directory, candidate)
    try {
      if (!useCopy) {
        try {
          linkSync(partPath, savePath)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'ENOSYS') throw error
          useCopy = true
        }
      }
      if (useCopy) copyFileSync(partPath, savePath, constants.COPYFILE_EXCL)
      return { filename: candidate, savePath }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

export function resolveDownloadDirectory(
  store: StudyNextStore,
  { create = true }: { create?: boolean } = {}
): string {
  const configured = store.getSettings().downloadDirectory.trim()
  const isolated = isIsolatedRuntime()
  const dataDir =
    isolated && process.env.STUDYNEXT_TEST_ALLOW_EXTERNAL_DOWNLOAD_DIR !== '1'
      ? app.getPath('userData')
      : null
  const useConfigured =
    isAbsolute(configured) &&
    (dataDir === null ||
      relative(dataDir, configured) === '' ||
      isPathCanonicallyWithinDir(dataDir, configured))
  const directory = useConfigured
    ? configured
    : isolated
      ? app.getPath('downloads')
      : join(app.getPath('downloads'), 'StudyNext')
  if (!useConfigured && dataDir !== null && !isPathCanonicallyWithinDir(dataDir, directory)) {
    throw new UserFacingError('DOWNLOAD_DIRECTORY_INVALID', '测试下载目录必须位于隔离数据目录内。')
  }
  if (create) mkdirSync(directory, { recursive: true })
  return directory
}

export async function chooseDownloadDirectoryDialog(
  window: BrowserWindow | null
): Promise<string | null> {
  const options: { title: string; properties: Array<'openDirectory' | 'createDirectory'> } = {
    title: '选择资料下载目录',
    properties: ['openDirectory', 'createDirectory']
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0] ?? null
}

export function normalizeDownloadUrl(raw: string, options: { allowCdn?: boolean } = {}): string {
  const target =
    (options.allowCdn === true ? upgradeChaoxingResourceHttpUrl(raw) : upgradePortalHttpUrl(raw)) ??
    raw
  const parsed = new URL(target)
  if (!target.startsWith('https://')) {
    throw new UserFacingError('PORTAL_URL_BLOCKED', '仅支持从学习通官方 HTTPS 域名下载')
  }
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    throw new UserFacingError('PORTAL_URL_BLOCKED', '下载地址包含不允许的凭据或端口')
  }
  const host = parsed.hostname.toLowerCase()
  const allowed =
    isAllowedPortalUrl(target) ||
    (options.allowCdn === true && (host === 'cldisk.com' || host.endsWith('.cldisk.com')))
  if (!allowed) {
    throw new UserFacingError('PORTAL_URL_BLOCKED', '仅支持从学习通官方 HTTPS 域名下载')
  }
  return target
}

export function resolveTrackedDownloadPath(
  store: StudyNextStore,
  item: PortalDownload | undefined
): string {
  if (!item) return ''
  return item.savePath ?? join(resolveDownloadDirectory(store), item.filename)
}

export function assertNoActiveDownloadConflict(
  downloads: Iterable<PortalDownload>,
  materialId: string | null,
  attachment?: DownloadAttachmentMeta | null
): void {
  if (materialId) {
    for (const item of downloads) {
      if (item.materialId === materialId && item.state === 'progressing') {
        throw new UserFacingError('DOWNLOAD_BUSY', '该资料正在下载，请等待当前任务完成')
      }
    }
  }
  if (attachment) {
    for (const item of downloads) {
      if (
        (item.attachmentTaskId ?? null) === attachment.taskId &&
        (attachment.taskId !== null || !item.materialId) &&
        item.attachmentObjectId === attachment.objectId &&
        item.state === 'progressing'
      ) {
        throw new UserFacingError('DOWNLOAD_BUSY', '该附件正在下载，请等待当前任务完成')
      }
    }
  }
}

export function buildFinishedDownloadRecord(
  current: PortalDownload,
  state: PortalDownload['state'],
  cancelledByUser: boolean,
  receivedBytes?: number,
  failureReason?: string | null
): PortalDownload {
  const nextState = resolveDownloadFinishState(state, cancelledByUser)
  const sanitizedReason =
    nextState === 'interrupted'
      ? formatDownloadFailureSummary(failureReason ?? current.failureReason)
      : null
  return {
    ...current,
    state: nextState,
    receivedBytes: receivedBytes ?? current.receivedBytes,
    completedAt: new Date().toISOString(),
    failureReason: sanitizedReason
  }
}

export interface NetDownloadTransferOptions {
  id: string
  target: string
  normalizedReferer: string
  directory: string
  filename: string
  cdnReferers: Map<string, string>
  downloadRequests: Map<string, { abort: () => void }>
  reservedFilenames: Set<string>
  getDownload: (id: string) => PortalDownload | undefined
  recordDownload: (item: PortalDownload) => void
  finishDownload: (
    state: 'completed' | 'interrupted',
    receivedBytes: number,
    failureReason: string | null,
    published?: Pick<PortalDownload, 'filename' | 'savePath'>
  ) => void
}

export function startNetDownloadTransfer(options: NetDownloadTransferOptions): void {
  const {
    id,
    target,
    normalizedReferer,
    directory,
    filename,
    cdnReferers,
    downloadRequests,
    reservedFilenames,
    getDownload,
    recordDownload,
    finishDownload
  } = options
  const partPath = partialDownloadPath(directory, id)
  let activeFilename = filename
  let reservation = normalizeFilenameKey(filename)
  let request: ReturnType<typeof net.request> | undefined
  let stream: ReturnType<typeof createWriteStream> | undefined
  let ownsPartial = false
  let written = false
  let settled = false
  let received = 0
  let failureReason: string | null = null

  const finish = (published?: Pick<PortalDownload, 'filename' | 'savePath'>): void => {
    if (settled) return
    settled = true
    if (ownsPartial) {
      try {
        unlinkSync(partPath)
      } catch {
        // The file is closed, but the directory may no longer be writable.
      }
    }
    if (cdnReferers.get(target) === normalizedReferer) cdnReferers.delete(target)
    reservedFilenames.delete(reservation)
    finishDownload(published ? 'completed' : 'interrupted', received, failureReason, published)
  }
  const fail = (reason: string): void => {
    if (settled || failureReason !== null) return
    failureReason = reason
    try {
      request?.abort()
    } catch {
      // Transport may already be closed.
    }
    if (stream && !stream.closed) stream.destroy()
    else finish()
  }
  const failFromError = (error: unknown): void => {
    const classified = classifyDownloadFailure({ error })
    fail(formatDownloadFailureSummary(classified.message))
  }

  try {
    request = net.request({
      url: target,
      session: session.fromPartition(PORTAL_PARTITION),
      useSessionCookies: true,
      redirect: 'follow'
    })
    downloadRequests.set(id, { abort: () => fail('下载请求已中止') })
    request.on('error', failFromError)
    request.on('abort', () => fail('下载请求已中止'))
    request.setHeader(
      'User-Agent',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
    )
    request.setHeader('Accept', '*/*')
    request.setHeader('Accept-Language', 'zh-CN,zh;q=0.9,en;q=0.8')
    if (new URL(target).hostname.toLowerCase().endsWith('cldisk.com')) {
      // Chromium rejects a cross-origin Referer set directly on this request.
      cdnReferers.set(target, normalizedReferer)
    } else {
      request.setHeader('Referer', normalizedReferer)
    }
    request.on('redirect', (_status, _method, redirectUrl) => {
      try {
        normalizeDownloadUrl(redirectUrl, { allowCdn: true })
      } catch (error) {
        failFromError(error)
      }
    })
    request.on('response', (response) => {
      const body = response as unknown as NodeJS.ReadableStream
      response.on('error', failFromError)
      response.on('aborted', () => fail('下载请求已中止'))
      let ended = false
      body.once('end', () => {
        ended = true
      })
      body.once('close', () => {
        if (!ended) fail('下载请求已中止')
      })
      if (settled || failureReason !== null) return
      const status = response.statusCode
      const contentType = String(response.headers['content-type'] ?? '').toLowerCase()
      if (status >= 400 || contentType.includes('text/html')) {
        if (contentType.includes('text/html') && status < 400) {
          fail('登录状态已失效或返回网页内容，请重新登录学习通后重试')
        } else {
          const classified = classifyDownloadFailure({ httpStatus: status })
          fail(formatDownloadFailureSummary(classified.message))
        }
        return
      }
      const total = Number(response.headers['content-length'] ?? 0)
      const current = getDownload(id)
      try {
        const headerFilename = extractContentDispositionFilename(
          response.headers['content-disposition']
        )
        if (
          headerFilename &&
          normalizeFilenameKey(headerFilename) !== reservation &&
          (/^download(?:\s*\(\d+\))?$/i.test(filename) ||
            (!extname(filename) && extname(headerFilename)))
        ) {
          const nextFilename = uniqueFilename(directory, headerFilename, reservedFilenames)
          reservedFilenames.delete(reservation)
          activeFilename = nextFilename
          reservation = normalizeFilenameKey(nextFilename)
          reservedFilenames.add(reservation)
        }
        if (current) {
          recordDownload({
            ...current,
            filename: activeFilename,
            savePath: join(directory, activeFilename),
            totalBytes: total || 0
          })
        }
        if (settled || failureReason !== null) return
        mkdirSync(directory, { recursive: true })
        // Open synchronously so cancellation never races with learning whether we own the file.
        const fd = openSync(partPath, 'wx')
        ownsPartial = true
        try {
          stream = createWriteStream(partPath, { fd, flags: 'wx' })
        } catch (error) {
          closeSync(fd)
          throw error
        }
      } catch (error) {
        failFromError(error)
        return
      }
      let lastEmitted = 0
      response.on('data', (chunk: Buffer) => {
        if (failureReason !== null || settled) return
        received += chunk.length
        if (received - lastEmitted < 256 * 1024) return
        lastEmitted = received
        const item = getDownload(id)
        if (item) recordDownload({ ...item, receivedBytes: received })
      })
      stream.on('error', failFromError)
      stream.on('finish', () => {
        written = true
      })
      // Wait for the descriptor to close before publishing or removing the owned part.
      stream.on('close', () => {
        if (failureReason !== null) {
          finish()
        } else if (!written) {
          fail('下载请求已中止')
        } else {
          let published: Pick<PortalDownload, 'filename' | 'savePath'>
          try {
            published = publishPartialDownload(
              partPath,
              directory,
              activeFilename,
              reservedFilenames
            )
          } catch (error) {
            failFromError(error)
            return
          }
          finish(published)
        }
      })
      body.pipe(stream)
    })
    request.end()
  } catch (error) {
    failFromError(error)
  }
}

function resolveAttachmentDownloadRedirect(location: string, previewUrl: string): string | null {
  try {
    const resolved = new URL(location, previewUrl)
    const normalized = normalizeDownloadUrl(resolved.href, { allowCdn: true })
    const { hostname, pathname } = new URL(normalized)
    const isDownload = hostname.endsWith('.cldisk.com')
      ? pathname.startsWith('/download/')
      : isAllowedPortalUrl(normalized) && PORTAL_ATTACHMENT_DOWNLOAD_PATH.test(pathname)
    return isDownload ? normalized : null
  } catch {
    return null
  }
}

function attachmentPreviewFailure(status: number): UserFacingError {
  return new UserFacingError(
    'ATTACHMENT_PREVIEW_FAILED',
    `附件预览页读取失败（HTTP ${status}），请确认登录状态后重试。`
  )
}

function captureAttachmentDownloadRedirect(
  portalSession: Session,
  previewUrl: string,
  referer: string,
  signal: AbortSignal
): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const request = net.request({
      url: previewUrl,
      session: portalSession,
      credentials: 'include',
      cache: 'no-store',
      headers: { Referer: referer },
      redirect: 'manual'
    })
    const onAbort = (): void => {
      reject(signal.reason)
      request.abort()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    request.once('close', () => signal.removeEventListener('abort', onAbort))
    request.once('error', reject)
    request.once('redirect', (status, _method, location) => {
      const downloadUrl =
        ATTACHMENT_REDIRECT_STATUSES.has(status) &&
        resolveAttachmentDownloadRedirect(location, previewUrl)
      if (downloadUrl) resolve(downloadUrl)
      else reject(attachmentPreviewFailure(status))
      // Never follow the redirect from the preview request.
      request.abort()
    })
    request.once('response', ({ statusCode }) => {
      reject(attachmentPreviewFailure(statusCode))
      request.abort()
    })
    request.end()
  })
}

export async function fetchAttachmentDownloadUrl(
  objectId: string,
  fileName: string,
  referer: string,
  signal?: AbortSignal
): Promise<{ previewUrl: string; downloadUrl: string }> {
  const previewUrl = buildAttachmentPreviewUrl(objectId, fileName)
  const normalizedReferer = normalizeDownloadUrl(referer)
  const portalSession = session.fromPartition(PORTAL_PARTITION)
  let response: Response
  try {
    response = await portalSession.fetch(previewUrl, {
      credentials: 'include',
      cache: 'no-store',
      headers: { Referer: normalizedReferer },
      ...(signal ? { signal, redirect: 'manual' } : {})
    })
  } catch (error) {
    if (!signal || !isManualRedirectCancelledError(error)) throw error
    // Electron 45 can reject manual redirects before exposing Location.
    const downloadUrl = await captureAttachmentDownloadRedirect(
      portalSession,
      previewUrl,
      normalizedReferer,
      signal
    )
    return { previewUrl, downloadUrl }
  }
  if (signal && ATTACHMENT_REDIRECT_STATUSES.has(response.status)) {
    const location = response.headers.get('location')
    void response.body?.cancel().catch(() => undefined)
    const downloadUrl = location && resolveAttachmentDownloadRedirect(location, previewUrl)
    if (downloadUrl) return { previewUrl, downloadUrl }
  }
  if (!response.ok) throw attachmentPreviewFailure(response.status)
  const html = await response.text()
  return { previewUrl, downloadUrl: parseAttachmentDownloadUrl(html) }
}

export async function fetchChapterResourceDownloadUrl(
  objectId: string,
  fileName: string,
  referer: string,
  signal?: AbortSignal
): Promise<{ downloadUrl: string; referer: string }> {
  const statusUrl = buildAnanasStatusUrl(objectId)
  if (!statusUrl) {
    throw new UserFacingError('CHAPTER_RESOURCE_INVALID_OBJECT_ID', '章节附件的平台标识无效。')
  }

  signal?.throwIfAborted()
  const forRequest = () => {
    const timeout = AbortSignal.timeout(10_000)
    return signal ? AbortSignal.any([signal, timeout]) : timeout
  }
  const isPdf = extname(fileName.trim()).toLowerCase() === '.pdf'
  const statusReferer = isPdf ? ANANAS_PDF_REFERER : ANANAS_DOWNLOADFILE_REFERER
  let status: ReturnType<typeof parseAnanasPdfStatus> = null
  let authFailed = false
  try {
    const response = await session.fromPartition(PORTAL_PARTITION).fetch(statusUrl, {
      credentials: 'include',
      cache: 'no-store',
      redirect: 'error',
      signal: forRequest(),
      headers: { Referer: statusReferer }
    })
    authFailed = response.status === 401 || response.status === 403
    if (response.ok) {
      const payload: unknown = await response.json()
      const record =
        payload &&
        typeof payload === 'object' &&
        'data' in payload &&
        payload.data &&
        typeof payload.data === 'object'
          ? payload.data
          : payload
      if (record && typeof record === 'object') {
        const fields = { ...record } as Record<string, unknown>
        // src can be a transcoded preview, not the original file.
        delete fields.src
        const parsed = parseAnanasPdfStatus(fields, objectId)
        if (parsed?.objectId === objectId) {
          status = parsed
          for (const field of ANANAS_ORIGINAL_DOWNLOAD_FIELDS) {
            const raw = fields[field]
            if (typeof raw !== 'string' || !raw.trim()) continue
            const downloadUrl = safeAnanasHttpsUrl(upgradeChaoxingResourceHttpUrl(raw) ?? raw)
            if (downloadUrl && (isPdf || downloadUrl !== status.pdfUrl)) {
              return { downloadUrl, referer: statusReferer }
            }
          }
        }
      }
    }
  } catch {
    // Older chapter attachments may only expose the download on the preview page.
  }
  try {
    signal?.throwIfAborted()
    const attachment = await fetchAttachmentDownloadUrl(objectId, fileName, referer, forRequest())
    return {
      downloadUrl: normalizeDownloadUrl(attachment.downloadUrl, { allowCdn: true }),
      referer: attachment.previewUrl
    }
  } catch (error) {
    authFailed ||=
      error instanceof UserFacingError &&
      error.code === 'ATTACHMENT_PREVIEW_FAILED' &&
      /HTTP (401|403)\b/.test(error.message)
  }
  signal?.throwIfAborted()
  if (status?.pdfUrl && isPdf) {
    return {
      downloadUrl: normalizeDownloadUrl(status.pdfUrl, { allowCdn: true }),
      referer: ANANAS_PDF_REFERER
    }
  }
  throw new UserFacingError(
    'CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE',
    authFailed
      ? '章节附件下载签发被拒绝，请确认学习通登录状态后重试。'
      : status?.status === 'converting'
        ? '章节附件正在转码，暂未提供原文件下载，请稍后重试。'
        : '学习通暂未提供该章节附件的原文件下载。'
  )
}

export async function openVerifiedMaterialLocalFile(
  store: StudyNextStore,
  materialId: string,
  onMissing: () => void
): Promise<void> {
  const local = resolveVerifiedMaterialLocalFile(store, resolveDownloadDirectory(store), materialId)
  if (!local) {
    onMissing()
    throw new UserFacingError('DOWNLOAD_FILE_MISSING', '文件已被移动或删除，请重新下载')
  }
  const error = await shell.openPath(local.savePath)
  if (error) throw new UserFacingError('DOWNLOAD_OPEN_FAILED', error)
}

export function revealVerifiedMaterialLocalFile(
  store: StudyNextStore,
  materialId: string,
  onMissing: () => void
): void {
  const local = resolveVerifiedMaterialLocalFile(store, resolveDownloadDirectory(store), materialId)
  if (!local) {
    onMissing()
    throw new UserFacingError('DOWNLOAD_FILE_MISSING', '文件已被移动或删除，请重新下载')
  }
  shell.showItemInFolder(local.savePath)
}

export async function openLocalDownloadFile(
  store: StudyNextStore,
  item: PortalDownload | undefined,
  path: string,
  onInvalidated: () => void
): Promise<void> {
  if (!item) throw new UserFacingError('DOWNLOAD_NOT_FOUND', '下载记录不存在')
  if (item.state !== 'completed') {
    throw new UserFacingError('DOWNLOAD_NOT_READY', '文件尚未下载完成')
  }
  if (!existsSync(path)) {
    if (invalidateMissingDownloadLocalFile(store, resolveDownloadDirectory(store), item, path)) {
      onInvalidated()
    }
    throw new UserFacingError('DOWNLOAD_FILE_MISSING', '文件已被移动或删除，请重新下载')
  }
  const error = await shell.openPath(path)
  if (error) throw new UserFacingError('DOWNLOAD_OPEN_FAILED', error)
}

export function revealLocalDownloadFile(
  store: StudyNextStore,
  item: PortalDownload | undefined,
  path: string,
  onInvalidated: () => void
): void {
  if (!item) throw new UserFacingError('DOWNLOAD_NOT_FOUND', '下载记录不存在')
  if (existsSync(path)) {
    shell.showItemInFolder(path)
    return
  }
  if (invalidateMissingDownloadLocalFile(store, resolveDownloadDirectory(store), item, path)) {
    onInvalidated()
  }
  throw new UserFacingError('DOWNLOAD_FILE_MISSING', '文件已被移动或删除，请重新下载')
}

export type ResolvedRetryDownloadTarget =
  | {
      kind: 'file'
      url: string
      filename: string
      referer: string
      materialId: string | null
    }
  | {
      kind: 'attachment'
      taskId: string
      index: number
      objectId: string
      fileName: string
      referer: string
    }
  | {
      kind: 'chapter_resource'
      objectId: string
      fileName: string
      filename: string
      referer: string
    }

export function resolveRetryDownloadTarget(
  store: StudyNextStore,
  item: PortalDownload | undefined,
  downloadRetryUrls: ReadonlyMap<string, string>,
  downloadRetryReferers: ReadonlyMap<string, string>
): ResolvedRetryDownloadTarget {
  if (!item) throw new UserFacingError('DOWNLOAD_NOT_FOUND', '下载记录不存在')
  if (item.state === 'progressing') {
    throw new UserFacingError('DOWNLOAD_BUSY', '该下载仍在进行中')
  }
  if (item.materialId) {
    // Retry / download-again resolves a fresh source from the current
    // account workspace. Temporary signed URLs are never persisted and are
    // not required after the original attempt or an application restart.
    const source = resolveMaterialDownloadSource(store, item.materialId)
    return {
      kind: 'file',
      url: source.url,
      filename: item.filename,
      referer: source.referer,
      materialId: source.materialId
    }
  }
  if (item.attachmentTaskId) {
    if (!item.attachmentObjectId) {
      throw new UserFacingError(
        'ATTACHMENT_SOURCE_UNVERIFIABLE',
        '此下载记录缺少可验证的附件来源，请从任务详情重新发起下载。'
      )
    }
    const source = resolveTaskAttachmentSource(
      store.getTask(item.attachmentTaskId),
      item.attachmentObjectId
    )
    if (!source) {
      throw new UserFacingError(
        'ATTACHMENT_SOURCE_EXPIRED',
        '原附件已不存在或来源已变更，请返回任务详情重新选择附件。'
      )
    }
    return {
      kind: 'attachment',
      taskId: source.taskId,
      index: source.index,
      objectId: source.objectId,
      fileName: source.fileName,
      referer: source.referer
    }
  }
  if (item.attachmentObjectId) {
    for (const chapter of store.listChapters()) {
      if (chapter.source !== 'chaoxing') continue
      for (const section of chapter.sections) {
        const resource = section.resources.find(
          (entry) => entry.objectId === item.attachmentObjectId
        )
        if (!resource?.objectId) continue
        return {
          kind: 'chapter_resource',
          objectId: resource.objectId,
          fileName: resource.name,
          filename: item.filename,
          referer: section.sourceUrl ?? chapter.sourceUrl ?? ANANAS_PDF_REFERER
        }
      }
    }
    throw new UserFacingError(
      'CHAPTER_RESOURCE_NOT_FOUND',
      '原章节附件已不存在，请刷新课程后重试。'
    )
  }
  const target = downloadRetryUrls.get(item.id)
  if (!target) {
    throw new UserFacingError(
      'DOWNLOAD_EXPIRED',
      '该历史下载记录没有关联资料，且原下载地址已失效，请从资料中心重新下载'
    )
  }
  const referer = downloadRetryReferers.get(item.id) ?? 'https://pan-yz.chaoxing.com/'
  return {
    kind: 'file',
    url: target,
    filename: item.filename,
    referer,
    materialId: null
  }
}

export interface BatchRetryExecutionOptions {
  store: StudyNextStore
  allDownloads: PortalDownload[]
  localFiles: MaterialLocalFile[]
  courseId?: string | null | undefined
  downloadIds?: string[] | undefined
  retryOne: (id: string) => Promise<PortalDownload | null>
}

export async function executeBatchRetryDownloads(
  options: BatchRetryExecutionOptions
): Promise<BatchRetryResult> {
  const courseId = options.courseId?.trim() || null
  const materials = options.store.listMaterials()
  const { allDownloads, localFiles } = options
  const requestedIds = options.downloadIds ? new Set(options.downloadIds) : undefined

  const eligible = selectRetryableFailedDownloads(allDownloads, localFiles, {
    courseId,
    materials,
    requestedIds
  })
  const eligibleIdSet = new Set(eligible.map((item) => item.id))

  const skipped: BatchRetryResult['skipped'] = []
  if (requestedIds) {
    const materialById = new Map(materials.map((item) => [item.id, item]))
    const localMaterialIds = new Set(localFiles.map((item) => item.materialId))
    const activeSources = new Set(
      allDownloads
        .filter((item) => item.state === 'progressing')
        .map((item) => downloadSourceKey(item))
    )
    const eligibleSources = new Set(eligible.map((item) => downloadSourceKey(item)))
    for (const reqId of requestedIds) {
      if (eligibleIdSet.has(reqId)) continue
      const record = allDownloads.find((item) => item.id === reqId)
      if (!record || record.state !== 'interrupted') {
        skipped.push({ id: reqId, reason: 'out_of_scope' })
        continue
      }
      if (courseId) {
        const mat = record.materialId ? materialById.get(record.materialId) : null
        if (!mat || mat.courseId !== courseId) {
          skipped.push({ id: reqId, reason: 'out_of_scope' })
          continue
        }
      }
      const key = downloadSourceKey(record)
      if (activeSources.has(key)) {
        skipped.push({ id: reqId, reason: 'in_progress' })
        continue
      }
      if (record.materialId && localMaterialIds.has(record.materialId)) {
        skipped.push({ id: reqId, reason: 'already_local' })
        continue
      }
      if (eligibleSources.has(key)) {
        skipped.push({ id: reqId, reason: 'duplicate_source' })
        continue
      }
      skipped.push({ id: reqId, reason: 'already_recovered' })
    }
  }

  const startedDownloadIds: string[] = []
  const startedMaterialIds: string[] = []
  const startedItems: BatchRetryResult['startedItems'] = []
  const failed: BatchRetryResult['failed'] = []
  const retriedSources = new Set<string>()

  for (const item of eligible) {
    const key = downloadSourceKey(item)
    if (retriedSources.has(key)) {
      skipped.push({ id: item.id, reason: 'duplicate_source' })
      continue
    }
    retriedSources.add(key)
    try {
      const created = await options.retryOne(item.id)
      if (created) {
        startedDownloadIds.push(created.id)
        if (created.materialId) startedMaterialIds.push(created.materialId)
        startedItems.push({
          downloadId: created.id,
          materialId: created.materialId ?? null,
          filename: created.filename
        })
      }
    } catch (error) {
      failed.push({
        id: item.id,
        filename: item.filename,
        materialId: item.materialId ?? null,
        error: errorMessage(error)
      })
    }
  }

  return { startedDownloadIds, startedMaterialIds, startedItems, skipped, failed }
}

export interface SessionWillDownloadDeps {
  canStart: () => boolean
  resolveDirectory: () => string
  reservedFilenames: Set<string>
  downloads: Map<string, PortalDownload>
  downloadItems: Map<string, Electron.DownloadItem>
  cancelledDownloads: Set<string>
  recordDownload: (item: PortalDownload) => void
}

export function attachSessionWillDownloadHandler(
  portalSession: Electron.Session,
  deps: SessionWillDownloadDeps
): () => void {
  const onWillDownload = (event: Electron.Event, item: Electron.DownloadItem): void => {
    if (!deps.canStart()) {
      event.preventDefault()
      return
    }
    const directory = deps.resolveDirectory()
    const filename = uniqueFilename(directory, item.getFilename(), deps.reservedFilenames)
    const reservation = normalizeFilenameKey(filename)
    const savePath = join(directory, filename)
    item.setSavePath(savePath)
    deps.reservedFilenames.add(reservation)
    const id = randomUUID()
    const record: PortalDownload = {
      id,
      filename,
      url: safeDisplayUrl(item.getURL()),
      state: 'progressing',
      receivedBytes: item.getReceivedBytes(),
      totalBytes: item.getTotalBytes(),
      startedAt: new Date().toISOString(),
      completedAt: null,
      savePath
    }
    deps.downloadItems.set(id, item)
    item.on('updated', (_event, state) => {
      const current = deps.downloads.get(id)
      if (!current) return
      const next: PortalDownload = {
        ...current,
        state: state === 'progressing' ? 'progressing' : 'interrupted',
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes()
      }
      deps.recordDownload(next)
    })
    item.once('done', (_event, state) => {
      const current = deps.downloads.get(id)
      const cancelledByUser = deps.cancelledDownloads.delete(id)
      deps.downloadItems.delete(id)
      deps.reservedFilenames.delete(reservation)
      if (!current) return
      const next: PortalDownload = {
        ...current,
        state: resolveDownloadFinishState(
          state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted',
          cancelledByUser
        ),
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        completedAt: new Date().toISOString()
      }
      deps.recordDownload(next)
    })
    deps.recordDownload(record)
  }
  portalSession.on('will-download', onWillDownload)
  return () => portalSession.removeListener('will-download', onWillDownload)
}
