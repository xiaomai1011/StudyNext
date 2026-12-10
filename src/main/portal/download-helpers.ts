import { app, BrowserWindow, dialog, net, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, unlinkSync } from 'node:fs'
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
import { errorMessage, UserFacingError } from '../lib/errors'
import { isIsolatedRuntime } from '../lib/runtime-isolation'
import { isPathCanonicallyWithinDir } from '../storage/workspace-path'
import { resolveMaterialDownloadSource } from '../materials/download-source'
import {
  invalidateMissingDownloadLocalFile,
  resolveVerifiedMaterialLocalFile
} from '../materials/local-files'
import type { StudyNextStore } from '../storage/store'
import { resolveDownloadFinishState } from './download-state'
import { isAllowedPortalUrl, safeDisplayUrl, upgradePortalHttpUrl } from './security'

export interface DownloadAttachmentMeta {
  taskId: string
  objectId: string
  fileName: string
  index?: number | null
}

export function uniqueFilename(
  directory: string,
  raw: string,
  reserved: Set<string> = new Set()
): string {
  const trimmed = basename(raw || `download-${Date.now()}`).replace(
    /[<>:"/\\|?*\u0000-\u001f]/g,
    '_'
  )
  const safe = trimmed.trim().slice(0, 140) || `download-${Date.now()}`
  const extension = extname(safe)
  const stem = extension ? safe.slice(0, -extension.length) : safe
  let candidate = safe
  let index = 1
  while (existsSync(join(directory, candidate)) || reserved.has(candidate)) {
    candidate = `${stem} (${index})${extension}`
    index += 1
  }
  return candidate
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
  const target = upgradePortalHttpUrl(raw) ?? raw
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
        item.attachmentTaskId === attachment.taskId &&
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
  savePath: string
  cdnReferers: Map<string, string>
  downloadRequests: Map<string, { abort: () => void }>
  downloadRetryUrls: Map<string, string>
  downloadRetryReferers: Map<string, string>
  reservedFilenames: Set<string>
  getDownload: (id: string) => PortalDownload | undefined
  recordDownload: (item: PortalDownload) => void
  finishDownload: (
    id: string,
    state: PortalDownload['state'],
    receivedBytes?: number,
    failureReason?: string | null
  ) => void
}

export function startNetDownloadTransfer(options: NetDownloadTransferOptions): void {
  const {
    id,
    target,
    normalizedReferer,
    directory,
    filename,
    savePath,
    cdnReferers,
    downloadRequests,
    downloadRetryUrls,
    downloadRetryReferers,
    reservedFilenames,
    getDownload,
    recordDownload,
    finishDownload
  } = options
  const portalSession = session.fromPartition(PORTAL_PARTITION)
  const request = net.request({
    url: target,
    session: portalSession,
    useSessionCookies: true,
    redirect: 'follow'
  })
  request.setHeader(
    'User-Agent',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
  )
  request.setHeader('Accept', '*/*')
  request.setHeader('Accept-Language', 'zh-CN,zh;q=0.9,en;q=0.8')
  const cdnDownload = new URL(target).hostname.toLowerCase().endsWith('cldisk.com')
  if (cdnDownload) {
    // Electron net.request 直接设置跨源 Referer 会被 Chromium 以
    // ERR_BLOCKED_BY_CLIENT 拒绝；在 session 层注入，既保留防盗链语义，
    // 又不影响其他下载目标。
    cdnReferers.set(target, normalizedReferer)
  } else {
    request.setHeader('Referer', normalizedReferer)
  }
  downloadRequests.set(id, request)
  const completion = new Promise<void>((resolve) => {
    let settled = false
    let received = 0
    let stream: ReturnType<typeof createWriteStream> | null = null
    const fail = (reason?: string | null): void => {
      if (settled) return
      settled = true
      if (stream) stream.destroy()
      if (existsSync(savePath)) {
        try {
          unlinkSync(savePath)
        } catch {
          // 保留原始错误语义：下载失败时只清理临时文件。
        }
      }
      finishDownload(id, 'interrupted', undefined, reason ?? '下载失败或中断')
      resolve()
    }
    request.on('redirect', (_status, _method, redirectUrl) => {
      try {
        normalizeDownloadUrl(redirectUrl, { allowCdn: true })
      } catch (error) {
        request.abort()
        const classified = classifyDownloadFailure({ error })
        fail(formatDownloadFailureSummary(classified.message))
      }
    })
    request.on('response', (response) => {
      const status = response.statusCode
      const contentType = String(response.headers['content-type'] ?? '').toLowerCase()
      if (status >= 400 || contentType.includes('text/html')) {
        ;(response as unknown as { resume: () => void }).resume()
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
      if (current) recordDownload({ ...current, totalBytes: total || 0 })
      if (!existsSync(directory)) mkdirSync(directory, { recursive: true })
      stream = createWriteStream(savePath)
      let lastEmitted = 0
      response.on('data', (chunk: Buffer) => {
        received += chunk.length
        if (received - lastEmitted < 256 * 1024) return
        lastEmitted = received
        const item = getDownload(id)
        if (item) recordDownload({ ...item, receivedBytes: received })
      })
      response.on('error', (error) => {
        const classified = classifyDownloadFailure({ error })
        fail(formatDownloadFailureSummary(classified.message))
      })
      stream.on('error', (error) => {
        const classified = classifyDownloadFailure({ error })
        fail(formatDownloadFailureSummary(classified.message))
      })
      stream.on('finish', () => {
        if (settled) return
        settled = true
        downloadRetryUrls.delete(id)
        downloadRetryReferers.delete(id)
        finishDownload(id, 'completed', received, null)
        resolve()
      })
      ;(response as unknown as NodeJS.ReadableStream).pipe(stream)
    })
    request.on('error', (error) => {
      const classified = classifyDownloadFailure({ error })
      fail(formatDownloadFailureSummary(classified.message))
    })
    request.on('abort', () => fail('下载请求已中止'))
    request.end()
  })
  void completion
    .finally(() => {
      downloadRequests.delete(id)
      reservedFilenames.delete(filename)
      cdnReferers.delete(target)
    })
    .catch(() => undefined)
}

export async function fetchAttachmentDownloadUrl(
  objectId: string,
  fileName: string,
  referer: string
): Promise<{ previewUrl: string; downloadUrl: string }> {
  const previewUrl = buildAttachmentPreviewUrl(objectId, fileName)
  const normalizedReferer = normalizeDownloadUrl(referer)
  const portalSession = session.fromPartition(PORTAL_PARTITION)
  const response = await portalSession.fetch(previewUrl, {
    credentials: 'include',
    cache: 'no-store',
    headers: { Referer: normalizedReferer }
  })
  if (!response.ok) {
    throw new UserFacingError(
      'ATTACHMENT_PREVIEW_FAILED',
      `附件预览页读取失败（HTTP ${response.status}），请确认登录状态后重试。`
    )
  }
  const html = await response.text()
  return { previewUrl, downloadUrl: parseAttachmentDownloadUrl(html) }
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
): void {
  portalSession.on('will-download', (_event, item) => {
    const directory = deps.resolveDirectory()
    const filename = uniqueFilename(directory, item.getFilename(), deps.reservedFilenames)
    deps.reservedFilenames.add(filename)
    const savePath = join(directory, filename)
    item.setSavePath(savePath)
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
    deps.recordDownload(record)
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
      deps.downloadItems.delete(id)
    })
  })
}
