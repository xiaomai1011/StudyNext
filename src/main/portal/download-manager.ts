import { session, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type {
  BatchRetryResult,
  MaterialLocalFile,
  PlatformId,
  PortalDownload,
  PortalUploadEvent
} from '@shared/types'
import { PORTAL_PARTITION } from '@shared/constants'
import { IPC } from '@shared/ipc'
import { UserFacingError } from '../lib/errors'
import type { StudyNextStore } from '../storage/store'
import { chooseDownloadDirectoryDialog } from './download-helpers'
import {
  assertNoActiveDownloadConflict,
  attachSessionWillDownloadHandler,
  buildFinishedDownloadRecord,
  executeBatchRetryDownloads,
  fetchAttachmentDownloadUrl,
  fetchChapterResourceDownloadUrl,
  normalizeDownloadUrl,
  normalizeFilenameKey,
  openLocalDownloadFile,
  openVerifiedMaterialLocalFile,
  resolveDownloadDirectory,
  resolveRetryDownloadTarget,
  resolveTrackedDownloadPath,
  revealLocalDownloadFile,
  revealVerifiedMaterialLocalFile,
  startNetDownloadTransfer,
  uniqueFilename
} from './download-helpers'
import {
  readVerifiedLocalFileSize,
  recordCompletedMaterialLocalFile,
  resolveVerifiedMaterialLocalFile,
  resolveVerifiedMaterialLocalFiles
} from '../materials/local-files'
import { describeUploadCompletion, describeUploadError } from './upload-events'
import {
  extractSubmitDetectedIds,
  isUploadUrl,
  isWorkPromptPageUrl,
  isWorkSaveOrSubmitUrl
} from './url-anchor'
import {
  denyPortalPermissions,
  isAllowedPortalUrl,
  safeDisplayUrl,
  upgradeChaoxingResourceHttpUrl
} from './security'
import { recoverDownloads } from './download-recovery'
import { delay } from './page-scrapers'

/** 云端草稿保存窗口关闭后，仍视为“保存导航”的保护时长。 */
const CLOUD_DRAFT_SAVE_GRACE_MS = 3_000

export interface PortalUploadCaptureHandle {
  waitForCompletion: (timeoutMs?: number) => Promise<PortalUploadEvent | null>
  cancel: () => void
}

interface ActiveUploadCapture {
  requestIds: Set<number>
  settled: boolean
  result: PortalUploadEvent | null
  resolve: ((event: PortalUploadEvent | null) => void) | null
  timer: NodeJS.Timeout | null
}

interface ActiveCloudDraftCapture {
  requestIds: Set<number>
  settled: boolean
  resolve: ((info: { statusCode: number; ok: boolean } | null) => void) | null
  timer: NodeJS.Timeout | null
}

export interface PortalDownloadFileOptions {
  allowCdn?: boolean
  chapterResource?: { objectId: string; fileName: string } | null
  attachment?: {
    taskId: string
    objectId: string
    fileName: string
    index?: number | null
  } | null
}

export interface PortalDownloadManagerDeps {
  maxActiveNetworkDownloads: number
  preloadEntryHome: () => void
  configureUnipusSession: () => Electron.Session
  getView: () => Electron.WebContentsView | null
  getViewPlatform: () => PlatformId
  emitUpload: (event: PortalUploadEvent) => void
  downloadFile: (
    url: string,
    suggestedName: string,
    referer: string,
    materialId: string | null,
    options: PortalDownloadFileOptions
  ) => Promise<PortalDownload>
  downloadAttachment: (
    taskId: string,
    attachmentIndex: number,
    objectId: string,
    fileName: string,
    referer: string
  ) => Promise<PortalDownload>
  downloadChapterResource: (
    objectId: string,
    fileName: string,
    referer: string,
    suggestedName?: string
  ) => Promise<PortalDownload>
}

export class PortalDownloadManager {
  readonly downloads = new Map<string, PortalDownload>()
  readonly downloadListeners = new Set<(item: PortalDownload) => void>()
  readonly downloadItems = new Map<string, Electron.DownloadItem>()
  readonly downloadRequests = new Map<string, { abort: () => void }>()
  private readonly queuedDownloadStarts = new Map<string, () => void>()
  private readonly maxActiveNetworkDownloads: number
  readonly cancelledDownloads = new Set<string>()
  private readonly downloadRetryUrls = new Map<string, string>()
  readonly cdnReferers = new Map<string, string>()
  private readonly downloadRetryReferers = new Map<string, string>()
  readonly reservedFilenames = new Set<string>()
  private readonly resolvingChapterResources = new Set<string>()
  private downloadsHydrated = false
  private unipusDownloadHandlerAttached = false
  private readonly detachSessionDownloadHandlers: Array<() => void> = []
  private sessionConfigured = false
  private writesSuspended = false
  private chapterResourceWorkspace = new AbortController()
  private activeUploadCapture: ActiveUploadCapture | null = null
  private activeCloudDraftSaveWindow = false
  private cloudDraftSaveRequestIds = new Set<number>()
  private cloudDraftSaveObservedCount = 0
  private activeCloudDraftCapture: ActiveCloudDraftCapture | null = null
  private lastCloudDraftSaveWindowEndedAt = 0
  private readonly activeUploadRequestIds = new Set<number>()
  private lastSubmitDetectedAt = 0

  constructor(
    private readonly store: StudyNextStore,
    private readonly getWindow: () => BrowserWindow | null,
    private readonly deps: PortalDownloadManagerDeps
  ) {
    this.maxActiveNetworkDownloads = Number.isFinite(deps.maxActiveNetworkDownloads)
      ? Math.max(1, Math.trunc(deps.maxActiveNetworkDownloads))
      : 2
    this.hydrateDownloads()
  }

  /**
   * Freeze Portal-side persistence while the current workspace is being closed.
   */
  suspendWritesForAccountSwitch(): void {
    this.writesSuspended = true
    this.chapterResourceWorkspace.abort(
      new UserFacingError('ACCOUNT_SWITCHING', '下载期间切换了学习通账号，已停止下载')
    )
    this.cancelUploadTracking()
    for (const id of this.queuedDownloadStarts.keys()) this.cancelDownload(id)
    for (const request of this.downloadRequests.values()) {
      try {
        request.abort()
      } catch {
        // The request may already have completed.
      }
    }
    for (const item of this.downloadItems.values()) {
      try {
        item.cancel()
      } catch {
        // The item may already have completed.
      }
    }
    this.downloadItems.clear()
    this.cancelledDownloads.clear()
    this.downloads.clear()
  }

  resumeWritesAfterAccountSwitch(): void {
    if (this.chapterResourceWorkspace.signal.aborted)
      this.chapterResourceWorkspace = new AbortController()
    this.writesSuspended = false
    this.downloadsHydrated = false
  }

  hasActiveUploads(): boolean {
    return this.activeUploadRequestIds.size > 0
  }

  detachSessionHandlers(): void {
    for (const detach of this.detachSessionDownloadHandlers.splice(0)) detach()
  }

  listDownloads(): PortalDownload[] {
    this.hydrateDownloads()
    return [...this.downloads.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  onDownloadUpdate(listener: (item: PortalDownload) => void): () => void {
    this.downloadListeners.add(listener)
    return () => {
      this.downloadListeners.delete(listener)
    }
  }

  getDownloadDirectoryPath(): string {
    return this.resolveDownloadDirectory()
  }

  async chooseDownloadDirectory(): Promise<string | null> {
    return chooseDownloadDirectoryDialog(this.getWindow())
  }

  async download(url: string): Promise<void> {
    const target = normalizeDownloadUrl(url)
    const contents = this.deps.getView()?.webContents
    if (this.deps.getViewPlatform() === 'chaoxing' && contents && !contents.isDestroyed()) {
      contents.downloadURL(target)
      return
    }
    session.fromPartition(PORTAL_PARTITION).downloadURL(target)
  }

  async downloadFile(
    url: string,
    suggestedName: string,
    referer = 'https://pan-yz.chaoxing.com/',
    materialId: string | null = null,
    options: PortalDownloadFileOptions = {}
  ): Promise<PortalDownload> {
    if (this.writesSuspended) {
      throw new UserFacingError('ACCOUNT_SWITCHING', '正在切换学习通账号，已停止下载')
    }
    this.hydrateDownloads()
    const attachment = options.chapterResource
      ? { ...options.chapterResource, taskId: null, index: null }
      : options.attachment
    assertNoActiveDownloadConflict(this.downloads.values(), materialId, attachment)
    const target = normalizeDownloadUrl(url, { allowCdn: options.allowCdn === true })
    const normalizedReferer = normalizeDownloadUrl(referer)
    // 学习通下载接口依赖 Portal 分区内的登录 Cookie。入口预热不能阻塞下载
    // 任务的创建：网络较慢或处于离线状态时，等待页面加载会让用户看不到任何
    // 进度。会话 Cookie 本身已持久化，预热只是补充页面上下文。
    this.deps.preloadEntryHome()
    const directory = this.resolveDownloadDirectory()
    // 初始化阶段必须在创建下载记录前完成；失败直接向 IPC 传播，避免 UI
    // 显示“已开始下载”但队列里没有记录。
    mkdirSync(directory, { recursive: true })
    const filename = uniqueFilename(directory, suggestedName || 'download', this.reservedFilenames)
    const reservation = normalizeFilenameKey(filename)
    this.reservedFilenames.add(reservation)
    const savePath = join(directory, filename)
    const id = randomUUID()
    const record: PortalDownload = {
      id,
      filename,
      url: safeDisplayUrl(target),
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: 0,
      startedAt: new Date().toISOString(),
      completedAt: null,
      savePath,
      materialId,
      ...(attachment
        ? {
            attachmentTaskId: attachment.taskId,
            attachmentObjectId: attachment.objectId,
            attachmentFileName: attachment.fileName,
            attachmentIndex: attachment.index ?? null
          }
        : {})
    }
    this.queuedDownloadStarts.set(id, () =>
      startNetDownloadTransfer({
        id,
        target,
        normalizedReferer,
        directory,
        filename,
        cdnReferers: this.cdnReferers,
        downloadRequests: this.downloadRequests,
        reservedFilenames: this.reservedFilenames,
        getDownload: (downloadId) => this.downloads.get(downloadId),
        recordDownload: (item) => this.recordDownload(item),
        finishDownload: (state, receivedBytes, failureReason, published) =>
          this.finishDownload(id, state, receivedBytes, failureReason, published)
      })
    )
    this.downloadRetryUrls.set(id, target)
    this.downloadRetryReferers.set(id, normalizedReferer)
    try {
      this.recordDownload(record)
    } catch (error) {
      this.queuedDownloadStarts.delete(id)
      this.reservedFilenames.delete(reservation)
      this.downloadRetryUrls.delete(id)
      this.downloadRetryReferers.delete(id)
      this.downloads.delete(id)
      throw error
    }
    this.startQueuedDownloads()
    return record
  }

  private startQueuedDownloads(): void {
    while (!this.writesSuspended && this.downloadRequests.size < this.maxActiveNetworkDownloads) {
      const next = this.queuedDownloadStarts.entries().next()
      if (next.done) return
      const [id, start] = next.value
      this.queuedDownloadStarts.delete(id)
      start()
    }
  }

  /**
   * 作业附件下载。先通过 Portal 会话读取官方预览页，再解析平台签发的
   * cldisk 下载链接；公开下载接口仍受 Portal 域名白名单约束。
   */
  async downloadAttachment(
    taskId: string,
    attachmentIndex: number,
    objectId: string,
    fileName: string,
    referer: string
  ): Promise<PortalDownload> {
    const { previewUrl, downloadUrl } = await fetchAttachmentDownloadUrl(
      objectId,
      fileName,
      referer
    )
    // downloadFile 只创建并返回下载记录；网络传输由共享下载队列执行。
    return await this.deps.downloadFile(downloadUrl, fileName, previewUrl, null, {
      allowCdn: true,
      attachment: {
        taskId,
        objectId,
        fileName,
        index: attachmentIndex
      }
    })
  }

  async downloadChapterResource(
    objectId: string,
    fileName: string,
    referer: string,
    suggestedName?: string
  ): Promise<PortalDownload> {
    if (this.writesSuspended) {
      throw new UserFacingError('ACCOUNT_SWITCHING', '正在切换学习通账号，已停止下载')
    }
    this.hydrateDownloads()
    if (this.resolvingChapterResources.has(objectId)) {
      throw new UserFacingError('DOWNLOAD_BUSY', '该章节附件正在准备下载')
    }
    assertNoActiveDownloadConflict(this.downloads.values(), null, {
      taskId: null,
      objectId,
      fileName
    })
    const { signal } = this.chapterResourceWorkspace
    this.resolvingChapterResources.add(objectId)
    try {
      const source = await fetchChapterResourceDownloadUrl(objectId, fileName, referer, signal)
      signal.throwIfAborted()
      return await this.deps.downloadFile(
        source.downloadUrl,
        suggestedName || fileName,
        source.referer,
        null,
        {
          allowCdn: true,
          chapterResource: { objectId, fileName }
        }
      )
    } finally {
      this.resolvingChapterResources.delete(objectId)
    }
  }

  getChapterResourceLocalFile(
    objectId: string
  ): { filename: string; savePath: string; fileSize: number } | null {
    const verify = (item: PortalDownload | null) => {
      if (!item?.savePath || !isAbsolute(item.savePath)) return null
      const fileSize = readVerifiedLocalFileSize(item.savePath)
      return fileSize !== null && fileSize > 0
        ? { filename: item.filename, savePath: item.savePath, fileSize }
        : null
    }
    const cached = [...this.downloads.values()]
      .filter(
        (item) =>
          item.state === 'completed' &&
          !item.materialId &&
          item.attachmentTaskId == null &&
          item.attachmentObjectId === objectId
      )
      .sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''))
    for (const item of cached) {
      const local = verify(item)
      if (local) return local
    }
    return verify(this.store.getCompletedChapterResourceDownload(objectId))
  }

  listMaterialLocalFiles(): MaterialLocalFile[] {
    return resolveVerifiedMaterialLocalFiles(
      this.store,
      resolveDownloadDirectory(this.store, { create: false })
    )
  }

  getMaterialLocalFile(materialId: string): MaterialLocalFile | null {
    return resolveVerifiedMaterialLocalFile(
      this.store,
      resolveDownloadDirectory(this.store, { create: false }),
      materialId
    )
  }

  async openMaterialLocalFile(materialId: string): Promise<void> {
    await openVerifiedMaterialLocalFile(this.store, materialId, () => this.emitMaterialLocalFiles())
  }

  async revealMaterialLocalFile(materialId: string): Promise<void> {
    revealVerifiedMaterialLocalFile(this.store, materialId, () => this.emitMaterialLocalFiles())
  }

  async openDownload(id: string): Promise<void> {
    const item = this.downloads.get(id)
    await openLocalDownloadFile(this.store, item, this.downloadPath(id), () =>
      this.emitMaterialLocalFiles()
    )
  }

  async revealDownload(id: string): Promise<void> {
    const item = this.downloads.get(id)
    revealLocalDownloadFile(this.store, item, this.downloadPath(id), () =>
      this.emitMaterialLocalFiles()
    )
  }

  cancelDownload(id: string): void {
    if (this.queuedDownloadStarts.delete(id)) {
      const current = this.downloads.get(id)
      if (current) this.reservedFilenames.delete(normalizeFilenameKey(current.filename))
      this.finishDownload(id, 'cancelled')
      return
    }
    const item = this.downloadItems.get(id)
    const request = this.downloadRequests.get(id)
    if (!item && !request) return
    // Both Electron DownloadItem.cancel() and net.request.abort() may report
    // as interrupted. Remember the explicit user intent so the final record is
    // persisted as cancelled rather than as a failed download.
    this.cancelledDownloads.add(id)
    if (item) item.cancel()
    if (request) request.abort()
  }

  async retryDownload(id: string): Promise<PortalDownload | null> {
    const item =
      this.downloads.get(id) ?? this.store.listDownloads().find((entry) => entry.id === id)
    const resolved = resolveRetryDownloadTarget(
      this.store,
      item,
      this.downloadRetryUrls,
      this.downloadRetryReferers
    )
    if (resolved.kind === 'attachment') {
      return await this.deps.downloadAttachment(
        resolved.taskId,
        resolved.index,
        resolved.objectId,
        resolved.fileName,
        resolved.referer
      )
    }
    if (resolved.kind === 'chapter_resource') {
      return await this.deps.downloadChapterResource(
        resolved.objectId,
        resolved.fileName,
        resolved.referer,
        resolved.filename
      )
    }
    return await this.deps.downloadFile(
      resolved.url,
      resolved.filename,
      resolved.referer,
      resolved.materialId,
      {}
    )
  }

  /**
   * Main-process enforced batch retry for failed downloads:
   * - Respects optional `courseId` scope strictly.
   * - Deduplicates by source so the same material/attachment is retried at most once.
   * - Excludes sources already progressing, already having a verified local file on disk,
   *   or already recovered by a newer completed download.
   */
  async retryFailedDownloads(
    options: {
      courseId?: string | null | undefined
      downloadIds?: string[] | undefined
    } = {}
  ): Promise<BatchRetryResult> {
    this.hydrateDownloads()
    return executeBatchRetryDownloads({
      store: this.store,
      allDownloads: this.listDownloads(),
      localFiles: this.listMaterialLocalFiles(),
      courseId: options.courseId,
      downloadIds: options.downloadIds,
      retryOne: (id) => this.retryDownload(id)
    })
  }

  deleteDownload(id: string): void {
    const item = this.downloads.get(id)
    if (item?.state === 'progressing' || this.isLiveDownload(id)) {
      throw new UserFacingError('DOWNLOAD_BUSY', '该下载仍在进行中，不能删除记录')
    }
    this.downloads.delete(id)
    this.cancelledDownloads.delete(id)
    this.downloadRetryUrls.delete(id)
    this.downloadRetryReferers.delete(id)
    this.store.deleteDownload(id)
  }

  private isLiveDownload(id: string): boolean {
    return (
      this.downloadItems.has(id) ||
      this.downloadRequests.has(id) ||
      this.queuedDownloadStarts.has(id)
    )
  }

  clearDownloads(): void {
    const removable: string[] = []
    for (const [id, item] of this.downloads) {
      if (item.state === 'progressing' || this.isLiveDownload(id)) continue
      this.downloads.delete(id)
      this.cancelledDownloads.delete(id)
      this.downloadRetryUrls.delete(id)
      this.downloadRetryReferers.delete(id)
      removable.push(id)
    }
    this.store.deleteFinishedDownloads(removable)
  }

  private downloadPath(id: string): string {
    return resolveTrackedDownloadPath(this.store, this.downloads.get(id))
  }

  private resolveDownloadDirectory(): string {
    return resolveDownloadDirectory(this.store)
  }

  private hydrateDownloads(): void {
    if (this.downloadsHydrated) return
    this.downloadsHydrated = true
    this.downloads.clear()
    this.cancelledDownloads.clear()
    for (const [id, record] of recoverDownloads(this.store)) {
      this.downloads.set(id, record)
    }
  }

  recordDownload(item: PortalDownload): void {
    if (this.writesSuspended) return
    this.downloads.set(item.id, item)
    if (!this.store.readOnly) this.store.upsertDownload(item)
    this.emitDownload(item)
  }

  private emitDownload(item: PortalDownload): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC.portalDownloadEvent, item)
    }
    for (const listener of this.downloadListeners) {
      try {
        listener(item)
      } catch {
        // A subscriber cannot interrupt download processing or other listeners.
      }
    }
  }

  private emitMaterialLocalFiles(): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC.materialsLocalFilesEvent, this.listMaterialLocalFiles())
    }
  }

  /**
   * Scoped upload capture. A single capture handle replaces the previous global
   * waiter broadcast: only the network requests observed after this call can
   * settle it, so a late completion from a previous file can never be mistaken
   * for the upload that is currently being staged.
   */
  beginUploadCapture(): PortalUploadCaptureHandle {
    if (this.activeUploadCapture) {
      this.finishUploadCapture(this.activeUploadCapture, null)
    }
    const capture: ActiveUploadCapture = {
      requestIds: new Set<number>(),
      settled: false,
      result: null,
      resolve: null,
      timer: null
    }
    this.activeUploadCapture = capture
    return {
      waitForCompletion: (timeoutMs = 60_000) => {
        if (capture.settled) return Promise.resolve(capture.result)
        return new Promise<PortalUploadEvent | null>((resolve) => {
          if (capture.settled) {
            resolve(capture.result)
            return
          }
          capture.resolve = resolve
          capture.timer = setTimeout(() => {
            this.finishUploadCapture(capture, null)
          }, timeoutMs)
        })
      },
      cancel: () => {
        this.finishUploadCapture(capture, null)
      }
    }
  }

  private finishUploadCapture(capture: ActiveUploadCapture, event: PortalUploadEvent | null): void {
    if (capture.settled) return
    capture.settled = true
    capture.result = event
    if (capture.timer !== null) {
      clearTimeout(capture.timer)
      capture.timer = null
    }
    if (this.activeUploadCapture === capture) this.activeUploadCapture = null
    const resolve = capture.resolve
    capture.resolve = null
    resolve?.(event)
  }

  private finishCloudDraftCapture(
    capture: ActiveCloudDraftCapture,
    info: { statusCode: number; ok: boolean } | null
  ): void {
    if (capture.settled) return
    capture.settled = true
    if (capture.timer !== null) {
      clearTimeout(capture.timer)
      capture.timer = null
    }
    if (this.activeCloudDraftCapture === capture) this.activeCloudDraftCapture = null
    const resolve = capture.resolve
    capture.resolve = null
    resolve?.(info)
  }

  /**
   * Runs the page-side “暂时保存” trigger while classifying the resulting
   * `addStudentWorkNewWeb` POST as a cloud draft save. Only a freshly observed
   * save request that answers 2xx is reported as acknowledged.
   */
  async runWithCloudDraftSaveTracking<T>(
    work: () => Promise<T>,
    waitTimeoutMs = 8_000
  ): Promise<{ result: T; statusCode: number | null; observedSaveRequest: boolean }> {
    this.activeCloudDraftSaveWindow = true
    // 每次调用都有独立的捕获对象：上一轮超时后才完成的保存响应绝不能
    // 把本轮保存标记为成功。不清空 cloudDraftSaveRequestIds：上一轮的迟到
    // 请求仍留在集合中，其完成事件必须继续被归类为“云端草稿保存”。
    if (this.activeCloudDraftCapture) {
      this.finishCloudDraftCapture(this.activeCloudDraftCapture, null)
    }
    this.cloudDraftSaveObservedCount = 0
    const capture: ActiveCloudDraftCapture = {
      requestIds: new Set<number>(),
      settled: false,
      resolve: null,
      timer: null
    }
    this.activeCloudDraftCapture = capture
    const waitForSave = new Promise<{ statusCode: number; ok: boolean } | null>((resolve) => {
      if (capture.settled) {
        resolve(null)
        return
      }
      capture.resolve = resolve
      capture.timer = setTimeout(() => {
        this.finishCloudDraftCapture(capture, null)
      }, waitTimeoutMs)
    })
    try {
      const result = await work()
      const ack = await waitForSave
      return {
        result,
        statusCode: ack?.statusCode ?? null,
        observedSaveRequest: this.cloudDraftSaveObservedCount > 0
      }
    } finally {
      this.finishCloudDraftCapture(capture, null)
      await delay(150)
      // A save request that finishes after the wait timed out is still tracked:
      // the id stays in cloudDraftSaveRequestIds so its completion can never be
      // reported as a real user submission.
      this.activeCloudDraftSaveWindow = false
      this.lastCloudDraftSaveWindowEndedAt = Date.now()
    }
  }

  /**
   * Resolves the active upload capture only when the completed request was
   * observed after `beginUploadCapture()`. A late completion belonging to a
   * previous file therefore can never satisfy the current upload.
   */
  private resolveUploadCapture(requestId: number, event: PortalUploadEvent): void {
    const capture = this.activeUploadCapture
    if (!capture || capture.settled) return
    if (!capture.requestIds.delete(requestId)) return
    this.finishUploadCapture(capture, event)
  }

  /**
   * Classifies an `addStudentWorkNewWeb` completion. Requests tracked by the
   * cloud draft save window are never reported as a real submission, even when
   * they finish after the tracking call has already timed out.
   */
  private handleWorkSaveOrSubmitCompletion(
    requestId: number,
    url: string,
    statusCode: number
  ): void {
    if (this.cloudDraftSaveRequestIds.delete(requestId)) {
      const capture = this.activeCloudDraftCapture
      // 只有本轮捕获亲自登记过的请求才能结算本轮：上一轮的迟到响应绝不能
      // 把本轮的“暂时保存”标记为成功。
      if (capture && !capture.settled && capture.requestIds.delete(requestId)) {
        this.finishCloudDraftCapture(capture, {
          statusCode,
          ok: statusCode >= 200 && statusCode < 300
        })
      }
      return
    }
    // 手工提交只有在网络请求真正成功（2xx/3xx）时才算提交成功：网络错误
    // （statusCode === 0）与 4xx/5xx 绝不能让界面提示“已提交”。
    if (statusCode >= 200 && statusCode < 400) {
      this.maybeEmitSubmitDetected(url, true)
    }
  }

  private finishDownload(
    id: string,
    state: PortalDownload['state'],
    receivedBytes?: number,
    failureReason?: string | null,
    published?: Pick<PortalDownload, 'filename' | 'savePath'>
  ): void {
    const current = this.downloads.get(id)
    const cancelledByUser = this.cancelledDownloads.delete(id)
    if (this.downloadRequests.delete(id) && !this.writesSuspended) {
      queueMicrotask(() => this.startQueuedDownloads())
    }
    if (!current || this.writesSuspended) return
    if (state === 'completed' || state === 'cancelled' || cancelledByUser) {
      this.downloadRetryUrls.delete(id)
      this.downloadRetryReferers.delete(id)
    }
    const next = buildFinishedDownloadRecord(
      published ? { ...current, ...published } : current,
      state,
      cancelledByUser,
      receivedBytes,
      failureReason
    )
    this.recordDownload(next)
    if (next.state === 'completed' && next.materialId) {
      recordCompletedMaterialLocalFile(this.store, next)
      this.emitMaterialLocalFiles()
    }
  }

  private cancelUploadTracking(): void {
    this.activeUploadRequestIds.clear()
    this.cloudDraftSaveRequestIds.clear()
    this.activeCloudDraftSaveWindow = false
    if (this.activeUploadCapture) this.finishUploadCapture(this.activeUploadCapture, null)
    if (this.activeCloudDraftCapture)
      this.finishCloudDraftCapture(this.activeCloudDraftCapture, null)
  }

  configureSession(): void {
    if (this.sessionConfigured) return
    this.sessionConfigured = true
    const portalSession = session.fromPartition(PORTAL_PARTITION)
    denyPortalPermissions(portalSession)
    // Electron 的 webRequest.onCompleted / onErrorOccurred 只允许一个监听器：
    // 作业保存、云端草稿与附件上传必须共用同一个派发器，否则后注册的监听器
    // 会静默覆盖前一个，导致提交检测或上传结果全部失效。
    const workSaveOrSubmitUrlPattern = 'https://*.chaoxing.com/mooc-ans/work/addStudentWorkNewWeb*'
    const workAndUploadUrls = [
      workSaveOrSubmitUrlPattern,
      'https://*.chaoxing.com/upload-ans/ueditorupload/*',
      'https://*.chaoxing.com/upload-ans/*'
    ]
    const httpResourceUrls = ['chaoxing.com', 'xuexitong.com', 'cldisk.com'].flatMap((host) => [
      `http://${host}/*`,
      `http://*.${host}/*`
    ])
    // Like the completion hooks, onBeforeRequest has only one listener per session.
    portalSession.webRequest.onBeforeRequest(
      { urls: [...workAndUploadUrls, ...httpResourceUrls] },
      (details, callback) => {
        if (details.url.startsWith('http:')) {
          const upgraded = upgradeChaoxingResourceHttpUrl(details.url)
          callback(upgraded ? { redirectURL: upgraded } : {})
          return
        }
        if (
          !this.writesSuspended &&
          details.url.startsWith('https://') &&
          details.method === 'POST'
        ) {
          if (isWorkSaveOrSubmitUrl(details.url)) {
            // 只有“暂时保存”窗口内发起的 POST 才属于云端草稿保存；窗口外的
            // 同 URL 请求仍是用户手动提交，必须继续触发提交检测。
            if (this.activeCloudDraftSaveWindow) {
              this.cloudDraftSaveRequestIds.add(details.id)
              this.cloudDraftSaveObservedCount += 1
              this.activeCloudDraftCapture?.requestIds.add(details.id)
            }
          } else if (isUploadUrl(details.url) && !this.activeUploadRequestIds.has(details.id)) {
            this.activeUploadRequestIds.add(details.id)
            this.activeUploadCapture?.requestIds.add(details.id)
            this.deps.emitUpload({
              state: 'started',
              url: safeDisplayUrl(details.url),
              statusCode: null,
              message: '附件上传中…',
              detectedAt: new Date().toISOString()
            })
          }
        }
        callback({})
      }
    )
    // Redirects can change both the URL and HTTP method, but keep the request ID.
    const terminalFilter = { urls: ['*://*/*'] }
    portalSession.webRequest.onCompleted(terminalFilter, (details) => {
      if (this.writesSuspended) return
      if (this.activeUploadRequestIds.delete(details.id)) {
        const outcome = describeUploadCompletion(details.statusCode)
        const event: PortalUploadEvent = {
          state: outcome.state,
          url: safeDisplayUrl(details.url),
          statusCode: details.statusCode,
          message: outcome.message,
          detectedAt: new Date().toISOString()
        }
        this.deps.emitUpload(event)
        this.resolveUploadCapture(details.id, event)
      } else if (
        this.cloudDraftSaveRequestIds.has(details.id) ||
        (details.method === 'POST' && isWorkSaveOrSubmitUrl(details.url))
      ) {
        this.handleWorkSaveOrSubmitCompletion(details.id, details.url, details.statusCode)
      }
    })
    portalSession.webRequest.onErrorOccurred(terminalFilter, (details) => {
      if (this.writesSuspended) return
      if (this.activeUploadRequestIds.delete(details.id)) {
        const outcome = describeUploadError(details.error)
        const event: PortalUploadEvent = {
          state: outcome.state,
          url: safeDisplayUrl(details.url),
          statusCode: null,
          message: outcome.message,
          detectedAt: new Date().toISOString()
        }
        this.deps.emitUpload(event)
        this.resolveUploadCapture(details.id, event)
      } else if (
        this.cloudDraftSaveRequestIds.has(details.id) ||
        (details.method === 'POST' && isWorkSaveOrSubmitUrl(details.url))
      ) {
        this.handleWorkSaveOrSubmitCompletion(details.id, details.url, 0)
      }
    })
    portalSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://cldisk.com/*', 'https://*.cldisk.com/*'] },
      (details, callback) => {
        const referer = this.cdnReferers.get(details.url)
        const refererKeys = Object.keys(details.requestHeaders).filter(
          (key) => key.toLowerCase() === 'referer'
        )
        if (
          referer !== undefined ||
          !refererKeys.some((key) => details.requestHeaders[key]?.trim())
        ) {
          for (const key of refererKeys) delete details.requestHeaders[key]
          details.requestHeaders.Referer = referer ?? 'https://mooc1.chaoxing.com/'
        }
        callback({ requestHeaders: details.requestHeaders })
      }
    )
    this.attachNativeDownloads(portalSession)
  }

  private attachNativeDownloads(portalSession: Electron.Session): void {
    const detach = attachSessionWillDownloadHandler(portalSession, {
      canStart: () => !this.writesSuspended,
      resolveDirectory: () => {
        this.hydrateDownloads()
        return this.resolveDownloadDirectory()
      },
      reservedFilenames: this.reservedFilenames,
      downloads: this.downloads,
      downloadItems: this.downloadItems,
      cancelledDownloads: this.cancelledDownloads,
      recordDownload: (item) => this.recordDownload(item)
    })
    this.detachSessionDownloadHandlers.push(detach)
  }

  ensureUnipusDownloadHandler(): void {
    if (this.unipusDownloadHandlerAttached) return
    this.attachNativeDownloads(this.deps.configureUnipusSession())
    this.unipusDownloadHandlerAttached = true
  }

  maybeEmitSubmitDetected(url: string, isSubmitPost = false): void {
    const isPromptPage = isWorkPromptPageUrl(url)
    if (!isPromptPage && !isSubmitPost) return
    if (isSubmitPost && url.includes('saveStatus=1')) return
    const now = Date.now()
    if (isPromptPage) {
      // 云端草稿保存窗口内的导航绝不算真实提交。
      if (this.activeCloudDraftSaveWindow) return
      // 已跟踪但尚未完成的保存请求（含窗口超时后才完成的）：平台延迟的
      // /work/prompt 跳转仍可能来自这次保存，绝不能误报成用户提交。
      if (this.cloudDraftSaveRequestIds.size > 0) return
      // 保存窗口刚结束时，若本轮确实观察到保存请求，给延迟导航一个短暂余窗。
      if (
        this.cloudDraftSaveObservedCount > 0 &&
        this.lastCloudDraftSaveWindowEndedAt > 0 &&
        now - this.lastCloudDraftSaveWindowEndedAt < CLOUD_DRAFT_SAVE_GRACE_MS
      ) {
        return
      }
    }
    if (now - this.lastSubmitDetectedAt < 5000) return
    this.lastSubmitDetectedAt = now
    const { platformCourseId, platformClazzId, platformWorkId } = extractSubmitDetectedIds(url)
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC.portalSubmitDetected, {
        url: safeDisplayUrl(url),
        platformCourseId,
        platformClazzId,
        platformWorkId,
        detectedAt: new Date().toISOString()
      })
    }
  }
}

const SYNC_RESTORE_TIMEOUT_MS = 5_000

export interface PortalSyncNavigationState {
  snapshot: string | null
  active: boolean
  owner: string | null
  startedAt: number
  version: number
  userInteracted: boolean
}

export function createPortalSyncNavigationState(): PortalSyncNavigationState {
  return {
    snapshot: null,
    active: false,
    owner: null,
    startedAt: 0,
    version: 0,
    userInteracted: false
  }
}

export interface PortalSyncNavigationResult {
  restored: boolean
  message: string | null
}

export interface PortalSyncNavigationGuard {
  begin: (operationId?: string) => Promise<void>
  end: (operationId?: string) => Promise<PortalSyncNavigationResult>
}

export interface PortalSyncNavigationDeps {
  state: PortalSyncNavigationState
  getContents: () => Electron.WebContents | undefined
  getUserNavigationVersion: () => number
  userNavigationRecent: () => boolean
  isSyncGeneratedPage: (url: string) => boolean
}

export function createPortalSyncNavigationGuard(
  deps: PortalSyncNavigationDeps
): PortalSyncNavigationGuard {
  const { state } = deps
  return {
    begin: async (operationId?: string) => {
      const contents = deps.getContents()
      state.snapshot = contents && !contents.isDestroyed() ? contents.getURL() : null
      state.active = true
      state.owner = operationId ?? null
      state.startedAt = Date.now()
      state.version = deps.getUserNavigationVersion()
      state.userInteracted = false
    },
    end: async (operationId?: string) => {
      const owner = state.owner
      if (owner && operationId && owner !== operationId) {
        return { restored: false, message: '旧同步操作已结束，未恢复当前页面' }
      }
      const snapshot = state.snapshot
      const startedAt = state.startedAt
      const navigationVersion = state.version
      const userInteracted =
        state.userInteracted || navigationVersion !== deps.getUserNavigationVersion()
      const clear = (): void => {
        state.snapshot = null
        state.active = false
        state.owner = null
        state.startedAt = 0
        state.userInteracted = false
      }
      if (!snapshot) {
        clear()
        return { restored: true, message: null }
      }
      if (Date.now() - startedAt > 60_000) {
        clear()
        return { restored: false, message: '同步超过恢复时限，未自动恢复原页面' }
      }
      if (userInteracted) {
        clear()
        return { restored: false, message: '同步期间检测到你的页面操作，未自动恢复原页面' }
      }
      const contents = deps.getContents()
      if (!contents || contents.isDestroyed()) {
        clear()
        return { restored: false, message: '官方页面已关闭，未恢复同步前页面' }
      }
      const current = contents.getURL()
      if (current === snapshot) {
        clear()
        return { restored: true, message: null }
      }
      if (/passport|login|signin/i.test(current)) {
        clear()
        return { restored: false, message: '登录状态已过期，未恢复同步前页面；请重新登录学习通' }
      }
      if (!deps.isSyncGeneratedPage(current)) {
        clear()
        return { restored: false, message: '同步期间页面已被切换，未自动恢复原页面' }
      }
      if (!isAllowedPortalUrl(snapshot)) {
        clear()
        return { restored: false, message: '同步前页面不属于学习通官方域名，未恢复' }
      }
      /**
       * 单次有界恢复尝试：每次尝试独立计时。返回 timeout 表示用户/页面已超时，
       * error 表示 loadURL 瞬时失败（例如恢复瞬间页面仍在跳转），可再做一次有界重试。
       */
      const attemptRestore = async (): Promise<'loaded' | 'timeout' | 'error'> => {
        let timer: ReturnType<typeof setTimeout> | null = null
        try {
          const timeout = new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => resolve('timeout'), SYNC_RESTORE_TIMEOUT_MS)
          })
          return await Promise.race([
            contents.loadURL(snapshot).then(() => 'loaded' as const),
            timeout
          ])
        } catch {
          return 'error'
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      const stopLoading = (): void => {
        try {
          contents.stop()
        } catch {
          // The view may have been destroyed while the timeout fired.
        }
      }
      // 重试前必须重新验证所有权：操作槽仍属于本次同步、用户没有接管页面、
      // 当前页面仍是同步生成的页面，才允许第二次 loadURL。
      const stillOwnedForRetry = (): boolean => {
        if (!state.active) return false
        if (contents.isDestroyed()) return false
        if (deps.getUserNavigationVersion() !== navigationVersion) return false
        if (state.userInteracted || deps.userNavigationRecent()) return false
        if (operationId && state.owner !== operationId) return false
        if (owner && state.owner && state.owner !== owner) return false
        const now = contents.getURL()
        return now === snapshot || deps.isSyncGeneratedPage(now)
      }
      try {
        let outcome = await attemptRestore()
        if (outcome === 'error' && stillOwnedForRetry()) {
          outcome = await attemptRestore()
        }
        if (outcome === 'timeout') {
          stopLoading()
          return { restored: false, message: '同步原页面恢复超时，已停止恢复' }
        }
        if (outcome === 'error') {
          return { restored: false, message: '同步完成，但原页面恢复失败' }
        }
        // 恢复期间用户可能已经导航或开始新操作；迟到结果不得覆盖新页面。
        if (
          deps.getUserNavigationVersion() !== navigationVersion ||
          state.userInteracted ||
          (operationId && state.owner && state.owner !== operationId)
        ) {
          return { restored: false, message: '同步期间页面已切换，未覆盖当前页面' }
        }
        return { restored: true, message: null }
      } finally {
        if (state.owner === owner) clear()
      }
    }
  }
}

export async function restorePortalSyncPage(
  deps: PortalSyncNavigationDeps,
  previousUrl: string,
  signal?: AbortSignal
): Promise<void> {
  const { state } = deps
  if (!previousUrl || !isAllowedPortalUrl(previousUrl)) return
  if (!state.active || signal?.aborted) return
  const owner = state.owner
  const navigationVersion = state.version
  if (deps.getUserNavigationVersion() !== navigationVersion || state.userInteracted) {
    return
  }
  const contents = deps.getContents()
  if (!contents || contents.isDestroyed()) return
  const current = contents.getURL()
  if (current === previousUrl) return
  if (!deps.isSyncGeneratedPage(current)) return
  let timer: ReturnType<typeof setTimeout> | null = null
  let timedOut = false
  const stop = (): void => {
    try {
      contents.stop()
    } catch {
      // The view may already be destroyed.
    }
  }
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), SYNC_RESTORE_TIMEOUT_MS)
    })
    const result = await Promise.race([
      contents.loadURL(previousUrl).then(() => 'loaded' as const),
      timeout
    ])
    if (result === 'timeout') {
      timedOut = true
      stop()
      return
    }
    if (
      deps.getUserNavigationVersion() !== navigationVersion ||
      state.userInteracted ||
      (owner !== null && state.owner !== owner) ||
      signal?.aborted
    ) {
      stop()
    }
  } catch {
    if (timedOut) stop()
  } finally {
    if (timer) clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}
