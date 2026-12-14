import { type BrowserWindow, WebContentsView, session, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type {
  BatchRetryResult,
  MaterialLocalFile,
  PlatformId,
  PortalDownload,
  PortalNavigationEvent,
  PortalState,
  PortalUploadEvent
} from '@shared/types'
import { PORTAL_PARTITION } from '@shared/constants'
import { IPC } from '@shared/ipc'
import {
  isPortalLoginUrl,
  isUnipusAuthInterruptionUrl,
  matchesUnipusHomeworkUrl,
  unipusHomeworkPath
} from '@shared/portal-url'
import { redactDiagnosticText } from '@shared/diagnostics'
import type {
  UnipusAuthContext,
  UnipusCourseContentObservation
} from '../integrations/unipus/types'
import type { StudyNextStore } from '../storage/store'
import { errorMessage, UserFacingError } from '../lib/errors'
import {
  buildPortalSecurityState,
  buildPortalWebPreferences,
  denyPortalPermissions,
  detectPortalPlatform,
  extractPortalDownloadFilename,
  isAllowedChaoxingSubframeUrl,
  isAllowedPortalUrl,
  isPortalNavigationAllowed,
  isTrustedSsoUrl,
  portalPartition,
  resolveChaoxingPortalDownloadHandoffUrl,
  safeDisplayUrl,
  upgradeChaoxingResourceHttpUrl,
  upgradePortalHttpUrl
} from './security'
import { describeUploadCompletion, describeUploadError } from './upload-events'
import { recoverDownloads } from './download-recovery'
import { isProtectedWorkUrl } from './guards'
import { resolvePortalNavigation } from './navigation'
import {
  readVerifiedLocalFileSize,
  recordCompletedMaterialLocalFile,
  resolveVerifiedMaterialLocalFile,
  resolveVerifiedMaterialLocalFiles
} from '../materials/local-files'
import {
  classifyHomeworkLanding,
  extractSubmitDetectedIds,
  isChaoxingLoginUrl,
  isSyncGeneratedPage,
  isUploadUrl,
  isWorkPromptPageUrl,
  isWorkSaveOrSubmitUrl
} from './url-anchor'
import {
  delay,
  EXAM_LIST_FETCH_SCRIPT,
  NOTICE_LIST_FETCH_SCRIPT,
  pollEntryPageScript,
  SCHEDULE_FETCH_SCRIPT,
  scrapeAvatarDataUrl,
  scrapeChapterHtmlFromContents,
  scrapeCoursePageHtml,
  scrapeMaterialHtmlFromContents,
  throwIfAborted,
  waitWithSignal
} from './page-scrapers'
import {
  assertNoActiveDownloadConflict,
  attachSessionWillDownloadHandler,
  buildFinishedDownloadRecord,
  chooseDownloadDirectoryDialog,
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
import { isHomeworkOperationActive } from './homework-staging'
import { waitForPortalSessionCookiePersistence } from './session-cookies'
import {
  UnipusPortalController,
  type UnipusRestoreResult,
  type UnipusViewSessionKind
} from './unipus-portal'

export {
  collectAssignmentIdentityParams,
  findAssignmentIdentityConflict,
  findAssignmentIdentityDrift,
  isCompatibleHomeworkPath,
  normalizePortalPathname,
  parsePortalUrlAnchor,
  type PortalUrlAnchor
} from './url-anchor'

const SYNC_RESTORE_TIMEOUT_MS = 5_000

/** 云端草稿保存窗口关闭后，仍视为“保存导航”的保护时长。 */
const CLOUD_DRAFT_SAVE_GRACE_MS = 3_000

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SyncNavigationResult {
  restored: boolean
  message: string | null
}

export interface SyncNavigationGuard {
  begin: (operationId?: string) => Promise<void>
  end: (operationId?: string) => Promise<SyncNavigationResult>
}

const IDLE_STATE: PortalState = {
  entryId: null,
  url: '',
  displayUrl: '',
  title: '',
  state: 'idle',
  canGoBack: false,
  canGoForward: false,
  loggedIn: null,
  loginState: 'unknown',
  navigationLog: [],
  error: null
}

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

function waitForLoadingToSettle(contents: Electron.WebContents, timeout: number): Promise<void> {
  if (contents.isDestroyed() || !contents.isLoading()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      contents.removeListener('did-stop-loading', done)
      contents.removeListener('did-finish-load', done)
      contents.removeListener('destroyed', done)
      resolve()
    }
    const timer = setTimeout(done, timeout)
    contents.once('did-stop-loading', done)
    contents.once('did-finish-load', done)
    contents.once('destroyed', done)
  })
}

export class PortalService {
  private view: WebContentsView | null = null
  private viewPlatform: PlatformId = 'chaoxing'
  private readonly unipusPortal: UnipusPortalController
  private state: PortalState = { ...IDLE_STATE }
  private userNavigationVersion = 0
  private lastUserNavigationAt = 0

  private userNavigationRecent(): boolean {
    return this.viewPlatform === 'unipus' || Date.now() - this.lastUserNavigationAt < 8000
  }

  /**
   * Every user-driven view change (opening an entry, switching away, closing the
   * overlay, or using the in-page navigation controls) advances the navigation
   * version so that an in-flight sync read can never restore a page the user has
   * already left. Hidden sync reads intentionally do not call this.
   */
  private noteUserNavigation(): void {
    this.userNavigationVersion += 1
    this.lastUserNavigationAt = Date.now()
  }

  private bounds: Rect = { x: 0, y: 0, width: 0, height: 0 }
  private portalSurfaceActive = false
  private sessionConfigured = false
  private unipusDownloadHandlerAttached = false
  private readonly detachSessionDownloadHandlers: Array<() => void> = []
  private currentUrl = ''
  private readonly downloads = new Map<string, PortalDownload>()
  private readonly downloadListeners = new Set<(item: PortalDownload) => void>()
  private readonly downloadItems = new Map<string, Electron.DownloadItem>()
  private readonly downloadRequests = new Map<string, { abort: () => void }>()
  private readonly queuedDownloadStarts = new Map<string, () => void>()
  private readonly maxActiveNetworkDownloads: number
  private readonly cancelledDownloads = new Set<string>()
  private readonly downloadRetryUrls = new Map<string, string>()
  private readonly cdnReferers = new Map<string, string>()
  private readonly downloadRetryReferers = new Map<string, string>()
  private readonly reservedFilenames = new Set<string>()
  private readonly resolvingChapterResources = new Set<string>()
  private downloadsHydrated = false
  private lastSubmitDetectedAt = 0
  private syncNavigationSnapshot: string | null = null
  private syncNavigationActive = false
  private syncNavigationOwner: string | null = null
  private syncNavigationStartedAt = 0
  private syncNavigationVersion = 0
  private syncUserInteracted = false
  private readonly activeUploadRequestIds = new Set<number>()
  private writesSuspended = false
  private chapterResourceWorkspace = new AbortController()
  private activeUploadCapture: ActiveUploadCapture | null = null
  private activeCloudDraftSaveWindow = false
  private cloudDraftSaveRequestIds = new Set<number>()
  private cloudDraftSaveObservedCount = 0
  private activeCloudDraftCapture: ActiveCloudDraftCapture | null = null
  private lastCloudDraftSaveWindowEndedAt = 0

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

  constructor(
    private readonly store: StudyNextStore,
    private readonly getWindow: () => BrowserWindow | null,
    { maxActiveNetworkDownloads = 2 }: { maxActiveNetworkDownloads?: number } = {}
  ) {
    this.maxActiveNetworkDownloads = Number.isFinite(maxActiveNetworkDownloads)
      ? Math.max(1, Math.trunc(maxActiveNetworkDownloads))
      : 2
    this.unipusPortal = new UnipusPortalController(getWindow)
    this.hydrateDownloads()
  }

  getState(): PortalState {
    return { ...this.state, navigationLog: [...this.state.navigationLog] }
  }

  /**
   * Account switching may clear the isolated session, so it must never run
   * while the user is editing/submitting a homework page or uploading a file.
   */
  canSwitchAccount(): { ok: boolean; reason: string | null } {
    if (isHomeworkOperationActive()) {
      return { ok: false, reason: '正在处理作业提交区，请等待操作完成后再切换账号。' }
    }
    const contents = this.view?.webContents
    const url = contents && !contents.isDestroyed() ? contents.getURL() : ''
    if (isProtectedWorkUrl(url)) {
      return {
        ok: false,
        reason: '当前正在作业页面，可能有未保存内容；请先保存或离开作业页后再切换账号。'
      }
    }
    // 作业编辑器可能在跨域 iframe 中，顶层 URL 不能代表编辑状态。
    // 无法证明安全时按未保存处理，避免静默中断用户正在编辑的内容。
    const frames = contents && !contents.isDestroyed() ? contents.mainFrame.framesInSubtree : []
    if (frames.some((frame) => isProtectedWorkUrl(frame.url))) {
      return {
        ok: false,
        reason: '当前页面包含官方作业编辑器，可能有未保存内容；请先保存或离开作业页后再切换账号。'
      }
    }
    if (this.activeUploadRequestIds.size > 0) {
      return { ok: false, reason: '当前有附件正在上传，请等待上传完成后再切换账号。' }
    }
    return { ok: true, reason: null }
  }

  /**
   * Records the page the user is on before a background sync starts. The
   * restore step only runs when the sync left the Portal on a known sync page;
   * if the user navigated somewhere meaningful, their page is left untouched.
   */
  createSyncNavigationGuard(): SyncNavigationGuard {
    return {
      begin: async (operationId?: string) => {
        const contents = this.view?.webContents
        this.syncNavigationSnapshot = contents && !contents.isDestroyed() ? contents.getURL() : null
        this.syncNavigationActive = true
        this.syncNavigationOwner = operationId ?? null
        this.syncNavigationStartedAt = Date.now()
        this.syncNavigationVersion = this.userNavigationVersion
        this.syncUserInteracted = false
      },
      end: async (operationId?: string) => {
        const owner = this.syncNavigationOwner
        if (owner && operationId && owner !== operationId) {
          return { restored: false, message: '旧同步操作已结束，未恢复当前页面' }
        }
        const snapshot = this.syncNavigationSnapshot
        const startedAt = this.syncNavigationStartedAt
        const navigationVersion = this.syncNavigationVersion
        const userInteracted =
          this.syncUserInteracted || navigationVersion !== this.userNavigationVersion
        const clear = (): void => {
          this.syncNavigationSnapshot = null
          this.syncNavigationActive = false
          this.syncNavigationOwner = null
          this.syncNavigationStartedAt = 0
          this.syncUserInteracted = false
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
        const contents = this.view?.webContents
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
        if (!this.isSyncGeneratedPage(current)) {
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
          if (!this.syncNavigationActive) return false
          if (contents.isDestroyed()) return false
          if (this.userNavigationVersion !== navigationVersion) return false
          if (this.syncUserInteracted || this.userNavigationRecent()) return false
          if (operationId && this.syncNavigationOwner !== operationId) return false
          if (owner && this.syncNavigationOwner && this.syncNavigationOwner !== owner) return false
          const now = contents.getURL()
          return now === snapshot || this.isSyncGeneratedPage(now)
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
            this.userNavigationVersion !== navigationVersion ||
            this.syncUserInteracted ||
            (operationId && this.syncNavigationOwner && this.syncNavigationOwner !== operationId)
          ) {
            return { restored: false, message: '同步期间页面已切换，未覆盖当前页面' }
          }
          return { restored: true, message: null }
        } finally {
          if (this.syncNavigationOwner === owner) clear()
        }
      }
    }
  }

  /**
   * 章节/资料读取结束后的局部恢复也必须服从中央同步导航所有权：
   * 同一 owner、用户导航版本、5 秒恢复时限，并响应本次操作的 AbortSignal。
   * 不再在调用方 finally 里直接 loadURL 绕过 guard。
   */
  private async restoreSyncPage(previousUrl: string, signal?: AbortSignal): Promise<void> {
    if (!previousUrl || !isAllowedPortalUrl(previousUrl)) return
    if (!this.syncNavigationActive || signal?.aborted) return
    const owner = this.syncNavigationOwner
    const navigationVersion = this.syncNavigationVersion
    if (this.userNavigationVersion !== navigationVersion || this.syncUserInteracted) {
      return
    }
    const contents = this.view?.webContents
    if (!contents || contents.isDestroyed()) return
    const current = contents.getURL()
    if (current === previousUrl) return
    if (!this.isSyncGeneratedPage(current)) return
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
        this.userNavigationVersion !== navigationVersion ||
        this.syncUserInteracted ||
        (owner !== null && this.syncNavigationOwner !== owner) ||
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

  private isSyncGeneratedPage(url: string): boolean {
    return isSyncGeneratedPage(url)
  }

  getSecurityState() {
    return buildPortalSecurityState(portalPartition(this.viewPlatform))
  }

  setBounds(bounds: Rect): void {
    const window = this.getWindow()
    if (!window || window.isDestroyed()) return
    const content = window.getContentBounds()
    const zoom = window.webContents.getZoomFactor() || 1
    const x = clampNumber(Math.round(bounds.x * zoom), 0, Math.max(0, content.width - 1))
    const y = clampNumber(Math.round(bounds.y * zoom), 0, Math.max(0, content.height - 1))
    const width = clampNumber(Math.round(bounds.width * zoom), 0, Math.max(0, content.width - x))
    const height = clampNumber(Math.round(bounds.height * zoom), 0, Math.max(0, content.height - y))
    this.bounds = { x, y, width, height }
    this.portalSurfaceActive = true
    if (this.view) {
      this.view.setBounds(this.bounds)
      this.showPortalView(this.view)
    }
  }

  async readAvatarDataUrl(uid: string): Promise<string | null> {
    return scrapeAvatarDataUrl(uid, () =>
      this.viewPlatform === 'chaoxing' ? this.view?.webContents : undefined
    )
  }

  async openUrl(url: string): Promise<void> {
    const target = upgradePortalHttpUrl(url) ?? url
    const platform = detectPortalPlatform(target)
    if (!platform) {
      throw new UserFacingError('PORTAL_URL_BLOCKED', '仅支持打开学习通或 U校园官方页面')
    }
    if (platform === 'unipus') this.unipusPortal.assertAvailable()
    const view = this.view
    if (!view || this.viewPlatform !== platform || isChaoxingLoginUrl(target)) {
      return this.openPage(target, null, {}, platform)
    }
    this.noteUserNavigation()
    const startNavVersion = this.userNavigationVersion
    const contents = view.webContents
    if (contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方页面尚未打开')
    }
    this.appendNavigation('navigate', target, true, null)
    // openUrl 也常用于从学习中心/课程详情进入官方页面；若此前的 hide()
    // 让视图保持隐藏，这里必须恢复显示，否则会出现“页面标题正确但内容空白”。
    this.portalSurfaceActive = true
    if (this.bounds.width > 0 && this.bounds.height > 0) view.setBounds(this.bounds)
    this.showPortalView(view)
    const superseded = (): boolean =>
      this.userNavigationVersion !== startNavVersion || this.view !== view || contents.isDestroyed()
    const loadFailed = (): UserFacingError =>
      new UserFacingError(
        'PORTAL_LOAD_FAILED',
        platform === 'unipus' ? '无法加载 U校园官方页面。' : '无法加载学习通官方页面。'
      )
    let committedUrl: string | null = null
    const onNavigate = (_event: Electron.Event, url: string): void => {
      committedUrl = url
    }
    const onInPage = (event: Electron.Event, url: string, mainFrame: boolean): void => {
      if (mainFrame) onNavigate(event, url)
    }
    const onFailLoad = (
      _event: Electron.Event,
      code: number,
      _description: string,
      _url: string,
      mainFrame: boolean
    ): void => {
      if (mainFrame && code !== -3) committedUrl = null
    }
    contents.on('did-navigate', onNavigate)
    contents.on('did-navigate-in-page', onInPage)
    contents.on('did-fail-load', onFailLoad)
    try {
      await contents.loadURL(target)
    } catch (error) {
      if (!(error instanceof Error ? error.message : String(error)).includes('ERR_ABORTED')) {
        if (platform === 'unipus') throw loadFailed()
        throw error
      }
      if (superseded()) return
      await waitForLoadingToSettle(contents, 5_000)
      if (superseded()) return
      if (
        committedUrl !== contents.getURL() ||
        !committedUrl ||
        !this.isNavigationAllowed(committedUrl)
      )
        throw loadFailed()
    } finally {
      contents.off('did-navigate', onNavigate)
      contents.off('did-navigate-in-page', onInPage)
      contents.off('did-fail-load', onFailLoad)
    }
    if (superseded()) return
    const landedUrl = contents.getURL()
    if (landedUrl && landedUrl !== this.currentUrl) {
      this.applyNavigatedUrl(landedUrl, 'navigate')
    }
    if (this.portalSurfaceActive && this.bounds.width > 0 && this.bounds.height > 0)
      view.setBounds(this.bounds)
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

  setUnipusAuthInterruptedHandler(handler: () => void): void {
    this.unipusPortal.setAuthInterruptedHandler(handler)
  }

  setUnipusViewSessionReadyHandler(handler: (kind: UnipusViewSessionKind) => void): void {
    this.unipusPortal.setViewSessionReadyHandler(handler)
  }

  setUnipusCourseContentObservedHandler(
    handler: (observation: UnipusCourseContentObservation) => void
  ): void {
    this.unipusPortal.setCourseContentObservedHandler(handler)
    if (this.viewPlatform === 'unipus' && this.portalSurfaceActive && this.view)
      this.showPortalView(this.view)
  }

  setUnipusLoginDetectedHandler(handler: () => void, canHandle?: () => boolean): void {
    this.unipusPortal.setLoginDetectedHandler(handler, canHandle)
  }

  openUnipusLoginWindow(cachedSchoolId?: string | null): Promise<void> {
    return this.unipusPortal.openLoginWindow(cachedSchoolId)
  }

  readUnipusAuthContext(
    target: 'login' | 'view' = 'login',
    cachedSchoolId?: string | null
  ): Promise<UnipusAuthContext | null> {
    const view = this.viewPlatform === 'unipus' ? this.view?.webContents : undefined
    return this.unipusPortal.readAuthContext(target, view, cachedSchoolId)
  }

  readUnipusCookieAuth(cachedSchoolId: string | null): Promise<UnipusAuthContext | null> {
    return this.unipusPortal.readCookieAuth(cachedSchoolId)
  }

  restoreUnipusSessionViaPortal(
    cachedSchoolId: string | null,
    signal?: AbortSignal
  ): Promise<UnipusRestoreResult> {
    return this.unipusPortal.restoreUnipusSessionViaPortal(cachedSchoolId, signal)
  }

  syncUnipusJwtCookie(jwt: string, jwtExpire: number | null): Promise<void> {
    return this.unipusPortal.syncUnipusJwtCookie(jwt, jwtExpire)
  }

  hideUnipusLoginWindow(): void {
    this.unipusPortal.hideLoginWindow()
  }

  closeUnipusLoginWindow(): void {
    this.unipusPortal.closeLoginWindow()
  }

  canClearUnipusSession(): { ok: boolean; reason: string | null } {
    return this.viewPlatform === 'unipus' ? this.canSwitchAccount() : { ok: true, reason: null }
  }

  clearUnipusSession(): Promise<void> {
    return this.unipusPortal.clearSession(() => {
      if (this.viewPlatform === 'unipus') this.close()
    })
  }

  async loadUnipusHomeworkPage(url: string): Promise<Electron.WebContents> {
    const expected = unipusHomeworkPath(url)
    if (!expected)
      throw new UserFacingError('HOMEWORK_URL_MISSING', '该作业没有可用的 U校园主观题作答链接。')
    const current = this.viewPlatform === 'unipus' ? this.view?.webContents : undefined
    if (current && !current.isDestroyed() && matchesUnipusHomeworkUrl(current.getURL(), url)) {
      this.revealCurrentView()
      return current
    }
    await this.openUrl(url)
    const contents = this.viewPlatform === 'unipus' ? this.view?.webContents : undefined
    if (!contents || contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方页面尚未打开')
    }
    return contents
  }

  async loadHomeworkPageForStaging(
    url: string,
    options: { visible?: boolean } = {}
  ): Promise<Electron.WebContents> {
    const target = upgradePortalHttpUrl(url) ?? url
    if (!isAllowedPortalUrl(target)) {
      throw new UserFacingError('PORTAL_URL_BLOCKED', '仅支持在学习通官方页面中打开作业')
    }
    if (this.viewPlatform === 'unipus') this.close()
    this.configureSession()
    if (!this.view || this.view.webContents.isDestroyed()) {
      const window = this.getWindow()
      if (!window || window.isDestroyed()) {
        throw new UserFacingError('WINDOW_NOT_READY', '主窗口尚未就绪')
      }
      this.destroyView()
      const view = new WebContentsView({ webPreferences: buildPortalWebPreferences() })
      this.view = view
      view.webContents.on('before-input-event', (_event, input) => {
        if (!this.syncNavigationActive) return
        if (input.type === 'mouseDown' || input.type === 'keyDown') {
          this.syncUserInteracted = true
        }
      })
      this.attachSecurityHandlers(view)
      window.contentView.addChildView(view)
      const initialBounds =
        this.bounds.width > 0 && this.bounds.height > 0
          ? this.bounds
          : { x: 0, y: 0, width: 1180, height: 760 }
      view.setBounds(initialBounds)
    }
    const view = this.view
    const contents = view.webContents
    if (contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方页面尚未就绪')
    }
    if (options.visible === false) {
      this.portalSurfaceActive = false
      view.setVisible(false)
    } else if (options.visible === true) {
      this.noteUserNavigation()
      this.portalSurfaceActive = true
      if (this.bounds.width > 0 && this.bounds.height > 0) {
        view.setBounds(this.bounds)
      }
      view.setVisible(true)
    }
    this.currentUrl = target
    this.appendNavigation('navigate', target, true, null)
    this.updateState({
      url: safeDisplayUrl(target),
      displayUrl: safeDisplayUrl(target),
      state: 'loading',
      error: null
    })
    // 导航版本只在用户主动操作时推进；在 loadURL 之前捕获基线，才能区分
    // “被其他导航打断”和“重定向链内部正常 abort”。
    const startNavVersion = this.userNavigationVersion
    try {
      await contents.loadURL(target)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '')
      if (!message.includes('ERR_ABORTED')) {
        throw new UserFacingError(
          'HOMEWORK_PAGE_LOAD_FAILED',
          `加载学习通作业页面失败：${errorMessage(error)}`
        )
      }
      // ERR_ABORTED 既可能是重定向链的正常结果，也可能是用户/同步操作抢走了
      // 导航。先等当前加载停稳，再统一核验最终落地点。
      await waitForLoadingToSettle(contents, 15_000)
    }
    if (contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方页面在加载期间已关闭')
    }
    // 正常完成与 ERR_ABORTED 都必须核验落地点：用户/同步导航或跨作业跳转
    // 都可能让当前视图不再属于本次要操作的作业。
    if (this.userNavigationVersion !== startNavVersion) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        '页面被其他导航中断，已停止作业读取/上传'
      )
    }
    const landedUrl = contents.getURL()
    // 落到登录页 / 受信任校园 SSO 时不做任何作业操作，交给调用方按 needsLogin
    // 处理；其它任何不符合目标作业 origin/路径/作业 ID 的页面都必须中断。
    if (this.classifyHomeworkLanding(landedUrl, target) === 'unexpected') {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        '页面被其他导航中断，已停止作业读取/上传'
      )
    }
    if (landedUrl && landedUrl !== this.currentUrl) {
      this.applyNavigatedUrl(landedUrl, 'navigate')
    }
    if (options.visible === false && this.view === view) {
      view.setVisible(false)
    }
    return contents
  }

  private classifyHomeworkLanding(
    landedUrl: string,
    target: string
  ): 'expected' | 'login' | 'unexpected' {
    return classifyHomeworkLanding(landedUrl, target, this.store.getSettings().trustedSsoDomains)
  }

  isCurrentPageLogin(): boolean {
    const contents = this.view?.webContents
    if (!contents || contents.isDestroyed()) return false
    const url = contents.getURL()
    // 校园 SSO / 登录重定向也属于“需要登录”：否则调用方会把登录 frame
    // 当成作业答题区并报 frame 错误，而不是走重新登录流程。
    if (isChaoxingLoginUrl(url) || isPortalLoginUrl(url) || this.isTrustedSsoLoginUrl(url)) {
      return true
    }
    return this.state.loginState === 'logged_out'
  }

  private isTrustedSsoLoginUrl(url: string): boolean {
    return isTrustedSsoUrl(url, this.store.getSettings().trustedSsoDomains)
  }

  revealCurrentView(): void {
    this.noteUserNavigation()
    this.portalSurfaceActive = true
    if (this.view && !this.view.webContents.isDestroyed()) {
      if (this.bounds.width > 0 && this.bounds.height > 0) {
        this.view.setBounds(this.bounds)
      }
      this.showPortalView(this.view)
    }
    this.emit()
  }

  async open(
    entryId: string,
    options: { visible?: boolean; signal?: AbortSignal } = {}
  ): Promise<void> {
    throwIfAborted(options.signal)
    const entry = this.store.getOfficialEntry(entryId)
    if (!entry || !entry.enabled) {
      throw new UserFacingError('ENTRY_NOT_FOUND', '官方入口不存在或已停用')
    }
    const platform = detectPortalPlatform(entry.url)
    if (!platform) {
      throw new UserFacingError('PORTAL_URL_BLOCKED', '该入口不属于学习通或 U校园官方域名')
    }
    return this.openPage(entry.url, entryId, options, platform)
  }

  private async openPage(
    url: string,
    entryId: string | null,
    options: { visible?: boolean; signal?: AbortSignal } = {},
    platform: PlatformId = 'chaoxing'
  ): Promise<void> {
    if (platform === 'unipus') {
      this.unipusPortal.assertAvailable()
      if (options.visible === false)
        throw new UserFacingError('PORTAL_URL_BLOCKED', 'U校园官方页面仅支持主动打开。')
    } else if (options.visible === false && this.viewPlatform === 'unipus') {
      return
    }
    // 用户主动打开快捷入口或切换视图时推进导航版本；后台读取保留当前版本。
    if (options.visible !== false) this.noteUserNavigation()
    const navigationVersion = this.userNavigationVersion
    const window = this.getWindow()
    if (!window || window.isDestroyed()) {
      throw new UserFacingError('WINDOW_NOT_READY', '主窗口尚未就绪')
    }
    this.destroyView()
    if (platform === 'unipus') this.unipusPortal.configureSession()
    else this.configureSession()
    const view = new WebContentsView({
      webPreferences: buildPortalWebPreferences({ partition: portalPartition(platform) })
    })
    this.viewPlatform = platform
    this.view = view
    const showView = options.visible !== false || this.portalSurfaceActive
    if (options.visible !== false) this.portalSurfaceActive = true
    view.webContents.on('before-input-event', (_event, input) => {
      if (!this.syncNavigationActive) return
      if (input.type === 'mouseDown' || input.type === 'keyDown') {
        this.syncUserInteracted = true
      }
    })
    this.attachSecurityHandlers(view)
    window.contentView.addChildView(view)
    if (showView) this.showPortalView(view)
    else view.setVisible(false)
    if (showView && this.bounds.width > 0 && this.bounds.height > 0) {
      view.setBounds(this.bounds)
    } else if (showView && platform === 'unipus') {
      const { width, height } = window.getContentBounds()
      view.setBounds({ x: 0, y: 52, width, height: Math.max(0, height - 52) })
    }
    if (navigationVersion !== this.userNavigationVersion) {
      this.destroyView()
      return
    }
    this.state = {
      ...IDLE_STATE,
      entryId,
      url: this.portalDisplayUrl(url),
      displayUrl: this.portalDisplayUrl(url),
      state: 'loading',
      navigationLog: this.state.navigationLog
    }
    this.currentUrl = url
    this.appendNavigation('open', url, true, null)
    this.emit()
    const signal = options.signal
    let removeAbortListener: () => void = () => undefined
    try {
      const load = view.webContents.loadURL(url)
      if (!signal) {
        await load
      } else {
        const aborted = new Promise<never>((_resolve, reject) => {
          const onAbort = (): void => {
            try {
              view.webContents.stop()
            } catch {
              // The view may already be gone.
            }
            const error = new Error('请求已取消')
            error.name = 'AbortError'
            reject(error)
          }
          if (signal.aborted) {
            onAbort()
            return
          }
          signal.addEventListener('abort', onAbort, { once: true })
          removeAbortListener = () => signal.removeEventListener('abort', onAbort)
        })
        try {
          await Promise.race([load, aborted])
        } finally {
          removeAbortListener()
        }
      }
      throwIfAborted(signal)
    } catch (error) {
      if (signal?.aborted) throwIfAborted(signal)
      const message = error instanceof Error ? error.message : '官方页面加载失败'
      if (this.view === view && !message.includes('ERR_ABORTED')) {
        this.updateState({ state: 'error', error: '官方页面加载失败，可尝试在系统浏览器中打开' })
      }
    }
  }

  private showPortalView(view: WebContentsView): void {
    view.setVisible(true)
    // Only the user-visible embedded view, never the partition or login/restore windows.
    if (this.viewPlatform === 'unipus' && !this.store.readOnly)
      this.unipusPortal.observeVisibleCourseContent(view.webContents)
  }

  hide(): void {
    this.noteUserNavigation()
    this.unipusPortal.stopObservingCourseContent()
    this.portalSurfaceActive = false
    if (this.view && !this.view.webContents.isDestroyed()) {
      this.view.setVisible(false)
    }
  }

  close(): void {
    this.noteUserNavigation()
    this.portalSurfaceActive = false
    this.destroyView()
    this.currentUrl = ''
    this.state = { ...IDLE_STATE, navigationLog: this.state.navigationLog }
    this.emit()
  }

  async openInitialInBrowser(): Promise<void> {
    const target = this.currentUrl || this.store.listOfficialEntries()[0]?.url
    if (!target || !this.isNavigationAllowed(target)) {
      throw new UserFacingError(
        'PORTAL_URL_BLOCKED',
        '当前地址不属于学习通官方域名或已授权的校园 SSO 域名'
      )
    }
    await shell.openExternal(target)
  }

  async back(): Promise<void> {
    const contents = this.view?.webContents
    if (contents?.canGoBack()) {
      this.noteUserNavigation()
      contents.goBack()
    }
  }

  async forward(): Promise<void> {
    const contents = this.view?.webContents
    if (contents?.canGoForward()) {
      this.noteUserNavigation()
      contents.goForward()
    }
  }

  async reload(): Promise<void> {
    if (!this.view) return
    this.noteUserNavigation()
    this.view.webContents.reload()
  }

  /**
   * Reads the course grid from the Portal's own frames. The personal-space
   * page builds the iframe src in JavaScript, and the isolated HTTP client can
   * be blocked by Chromium for that cross-subdomain frame; the visible Portal
   * frame already has the authenticated DOM, so use it as the read-only source.
   */
  async readCoursePageHtml(signal?: AbortSignal): Promise<string | null> {
    throwIfAborted(signal)
    const contents = this.view?.webContents
    if (!contents || contents.isDestroyed()) return null
    return scrapeCoursePageHtml(contents, signal)
  }

  private async ensureSyncBackgroundView(signal?: AbortSignal): Promise<{
    view: WebContentsView
    contents: Electron.WebContents
    navigationVersion: number
    syncOwner: string | null
  } | null> {
    throwIfAborted(signal)
    if (this.userNavigationRecent() || this.syncUserInteracted) return null
    const navigationVersion = this.userNavigationVersion
    const syncOwner = this.syncNavigationOwner
    let view = this.view
    let contents = view?.webContents
    if (!view || !contents || contents.isDestroyed()) {
      const entries = this.store.listOfficialEntries(false)
      const home =
        entries.find((entry) => entry.id === 'entry-home') ??
        entries.find((entry) => entry.url.includes('i.chaoxing.com'))
      if (!home) return null
      if (this.userNavigationRecent() || this.syncUserInteracted) return null
      try {
        await this.open(home.id, { visible: false, ...(signal ? { signal } : {}) })
      } catch {
        throwIfAborted(signal)
        return null
      }
      view = this.view
      contents = view?.webContents
    }
    throwIfAborted(signal)
    if (
      !view ||
      !contents ||
      contents.isDestroyed() ||
      this.view !== view ||
      this.userNavigationVersion !== navigationVersion ||
      this.syncNavigationOwner !== syncOwner ||
      this.syncUserInteracted ||
      this.userNavigationRecent()
    ) {
      return null
    }
    return { view, contents, navigationVersion, syncOwner }
  }

  private isSyncReadStillOwned(guard: {
    view: WebContentsView
    contents: Electron.WebContents
    navigationVersion: number
    syncOwner: string | null
  }): boolean {
    return (
      !guard.contents.isDestroyed() &&
      this.view === guard.view &&
      this.userNavigationVersion === guard.navigationVersion &&
      this.syncNavigationOwner === guard.syncOwner &&
      !this.syncUserInteracted &&
      !this.userNavigationRecent()
    )
  }

  private async readCourseSubpageHtml(
    courseUrl: string,
    scraper: (
      contents: Electron.WebContents,
      isStillOwned: () => boolean,
      signal?: AbortSignal
    ) => Promise<string | null>,
    signal?: AbortSignal
  ): Promise<string | null> {
    throwIfAborted(signal)
    if (this.userNavigationRecent() || this.syncUserInteracted || !isAllowedPortalUrl(courseUrl)) {
      return null
    }
    const guard = await this.ensureSyncBackgroundView(signal)
    if (!guard) return null
    const { contents } = guard
    let previous = ''
    try {
      previous = contents.getURL()
    } catch {
      return null
    }
    throwIfAborted(signal)
    if (!this.isSyncReadStillOwned(guard)) return null
    try {
      await contents.loadURL(courseUrl)
    } catch {
      throwIfAborted(signal)
      return null
    }
    try {
      return await scraper(contents, () => this.isSyncReadStillOwned(guard), signal)
    } finally {
      // 同步会话内的 guard.end() 会统一恢复一次用户原页面；这里只在独立调用时恢复。
      if (this.isSyncReadStillOwned(guard) && guard.syncOwner === null) {
        await this.restoreSyncPage(previous, signal)
      }
    }
  }

  /**
   * 打开某门课程的章节页，读取已渲染的章节目录 DOM。
   * 章节页在 mooc2-ans 子 frame 中，主进程 HTTP 请求会被 Chromium 拦截；
   * 这里只读取 Portal 已经渲染的 frame，不提交、不点击任务点。
   */
  async readChapterHtml(courseUrl: string, signal?: AbortSignal): Promise<string | null> {
    return this.readCourseSubpageHtml(courseUrl, scrapeChapterHtmlFromContents, signal)
  }

  /**
   * 打开课程“资料”页并读取文件列表 DOM。
   * “资料”是课程页里的另一个子 frame，只有点击顶部导航后才会加载；
   * 只读取行内容，不打开、不下载任何文件。
   */
  async readMaterialHtml(courseUrl: string, signal?: AbortSignal): Promise<string | null> {
    return this.readCourseSubpageHtml(courseUrl, scrapeMaterialHtmlFromContents, signal)
  }

  /**
   * 同步时 Portal 可能还没打开，或课程 iframe 仍在加载。这里按需打开个人空间，
   * 轮询等待课程网格渲染完成；只读取 DOM，不注入任何脚本逻辑。
   */
  async ensureCoursePageHtml(signal?: AbortSignal): Promise<string | null> {
    throwIfAborted(signal)
    if (this.userNavigationRecent()) return null
    const existing = await this.readCoursePageHtml(signal)
    if (existing) return existing
    const currentUrl = this.view?.webContents.getURL() ?? ''
    if (this.userNavigationRecent()) return null
    if (!this.view || !currentUrl.startsWith('https://i.chaoxing.com/')) {
      const entries = this.store.listOfficialEntries(false)
      const home =
        entries.find((entry) => entry.id === 'entry-home') ??
        entries.find((entry) => entry.url.includes('i.chaoxing.com'))
      if (!home) return null
      if (this.userNavigationRecent()) return null
      try {
        await this.open(home.id, { visible: false, ...(signal ? { signal } : {}) })
      } catch {
        return null
      }
    }
    // 同样 10 秒预算，250ms 轮询能让已渲染的课程网格更快被读取到。
    for (let attempt = 0; attempt < 40; attempt += 1) {
      throwIfAborted(signal)
      await waitWithSignal(250, signal)
      const html = await this.readCoursePageHtml(signal)
      if (html) return html
    }
    return null
  }

  private readEntryPageWithScript(
    entryId: string,
    isAlreadyOpenUrl: (url: string) => boolean,
    isPollReadyUrl: (url: string) => boolean,
    script: string,
    maxAttempts: number,
    signal?: AbortSignal
  ): Promise<string | null> {
    return pollEntryPageScript({
      entryId,
      isAlreadyOpenUrl,
      isPollReadyUrl,
      script,
      maxAttempts,
      signal,
      listOfficialEntries: () => this.store.listOfficialEntries(false),
      getContents: () => this.view?.webContents,
      isUserNavigationRecent: () => this.userNavigationRecent(),
      openEntry: (id, abortSignal) =>
        this.open(id, { visible: false, ...(abortSignal ? { signal: abortSignal } : {}) })
    })
  }

  /**
   * 课表页与个人空间同属学习通登录态。HTTP 客户端请求 kb.chaoxing.com 会被
   * Chromium 拦截（ERR_BLOCKED_BY_CLIENT），但课表页自身的同源 fetch 可用；
   * 这里在课表页上下文内分块并行逐周拉取，返回不含 Cookie 的 JSON 字符串。
   */
  async readScheduleFromPage(signal?: AbortSignal): Promise<string | null> {
    const isScheduleUrl = (url: string): boolean =>
      url.startsWith('https://kb.chaoxing.com/res/pc/curriculum/schedule.html')
    return this.readEntryPageWithScript(
      'entry-calendar',
      isScheduleUrl,
      isScheduleUrl,
      SCHEDULE_FETCH_SCRIPT,
      30,
      signal
    )
  }

  /**
   * 考试列表页同样依赖登录态与页面上下文。优先在已打开（或按需打开）的
   * 考试列表页内用同源 fetch 读取全量列表（status=-1），返回纯 HTML 字符串。
   * 不点击“进入考试”，不读取或提交任何答案。
   */
  async readExamListFromPage(signal?: AbortSignal): Promise<string | null> {
    const isExamUrl = (url: string): boolean =>
      url.includes('/exam-ans/exam/test/examcode/examlist')
    return this.readEntryPageWithScript(
      'entry-exams',
      isExamUrl,
      isExamUrl,
      EXAM_LIST_FETCH_SCRIPT,
      25,
      signal
    )
  }

  async readNoticeListFromPage(signal?: AbortSignal): Promise<string | null> {
    return this.readEntryPageWithScript(
      'entry-notices',
      (url) => url.includes('notice.chaoxing.com/pc/notice/myNotice'),
      (url) => url.includes('notice.chaoxing.com'),
      NOTICE_LIST_FETCH_SCRIPT,
      25,
      signal
    )
  }

  async clearSession(): Promise<void> {
    if (this.viewPlatform === 'chaoxing') this.close()
    // Stop the old page and its requests before removing the persisted cookies.
    const portalSession = session.fromPartition(PORTAL_PARTITION)
    await portalSession.closeAllConnections()
    await waitForPortalSessionCookiePersistence()
    await portalSession.clearStorageData()
    await portalSession.clearCache()
    await portalSession.cookies.flushStore()
  }

  async clearNavigationLog(): Promise<void> {
    this.updateState({ navigationLog: [] })
  }

  destroy(): void {
    this.suspendWritesForAccountSwitch()
    for (const detach of this.detachSessionDownloadHandlers.splice(0)) detach()
    this.destroyView()
    this.unipusPortal.destroy()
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
    const contents = this.view?.webContents
    if (this.viewPlatform === 'chaoxing' && contents && !contents.isDestroyed()) {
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
    options: {
      allowCdn?: boolean
      chapterResource?: { objectId: string; fileName: string } | null
      attachment?: {
        taskId: string
        objectId: string
        fileName: string
        index?: number | null
      } | null
    } = {}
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
    if (!this.view) {
      void this.open('entry-home', { visible: false }).catch(() => undefined)
    }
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
    return await this.downloadFile(downloadUrl, fileName, previewUrl, null, {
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
      return await this.downloadFile(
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
      return await this.downloadAttachment(
        resolved.taskId,
        resolved.index,
        resolved.objectId,
        resolved.fileName,
        resolved.referer
      )
    }
    if (resolved.kind === 'chapter_resource') {
      return await this.downloadChapterResource(
        resolved.objectId,
        resolved.fileName,
        resolved.referer,
        resolved.filename
      )
    }
    return await this.downloadFile(
      resolved.url,
      resolved.filename,
      resolved.referer,
      resolved.materialId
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

  private recordDownload(item: PortalDownload): void {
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

  private emitUpload(event: PortalUploadEvent): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send(IPC.portalUploadEvent, event)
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

  private configureSession(): void {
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
            this.emitUpload({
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
        this.emitUpload(event)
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
        this.emitUpload(event)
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

  private ensureUnipusDownloadHandler(): void {
    if (this.unipusDownloadHandlerAttached) return
    this.attachNativeDownloads(this.unipusPortal.configureSession())
    this.unipusDownloadHandlerAttached = true
  }

  private attachSecurityHandlers(view: WebContentsView): void {
    const contents = view.webContents
    const platform = this.viewPlatform
    const upgradeHttpNavigation = (url: string): boolean => {
      const upgraded = upgradePortalHttpUrl(url)
      if (!upgraded) return false
      this.appendNavigation('open', upgraded, true, '学习通入口要求使用 HTTPS，已自动升级')
      void contents.loadURL(upgraded)
      return true
    }
    const blockNavigation = (url: string): boolean => {
      if (this.isNavigationAllowed(url)) return false
      this.appendNavigation('blocked', url, false, '非学习通官方域名或未授权的校园 SSO 域名')
      this.updateState({
        state: 'blocked',
        error: '已拦截未授权域名的跳转；可在设置中添加受信任的校园 SSO 域名，或使用系统浏览器'
      })
      return true
    }

    if (platform === 'unipus') {
      this.ensureUnipusDownloadHandler()
      this.unipusPortal.guardNavigation(
        contents,
        'view',
        () => this.updateState({ state: 'blocked', error: '已拦截非 U校园官方域名的跳转。' }),
        (url) => this.appendNavigation('blocked', url, false, '子框架跳转目标不在允许范围内')
      )
    } else {
      const tryTakeoverPortalDownload = (destination: string, referer?: string): boolean => {
        const handoffUrl = resolveChaoxingPortalDownloadHandoffUrl(destination)
        if (!handoffUrl) return false
        const safeReferer =
          [referer, this.currentUrl]
            .map((url) => (url ? (upgradePortalHttpUrl(url) ?? url) : ''))
            .find((url) => isAllowedPortalUrl(url) && !new URL(url).port) ??
          'https://mooc1.chaoxing.com/'
        const suggestedName = extractPortalDownloadFilename(handoffUrl, safeReferer)
        this.appendNavigation('open', handoffUrl, true, '已自动接管至应用内下载管理')
        this.updateState({
          state:
            this.state.state === 'loading' || this.state.state === 'blocked'
              ? 'ready'
              : this.state.state,
          error: null
        })
        void this.downloadFile(handoffUrl, suggestedName, safeReferer, null, {
          allowCdn: true
        }).catch((error) => {
          if (this.view === view) this.updateState({ error: errorMessage(error) })
        })
        return true
      }
      const guardSubframe = (event: Electron.Event, destination: string): void => {
        if (
          isAllowedChaoxingSubframeUrl(destination, this.store.getSettings().trustedSsoDomains) ||
          upgradeChaoxingResourceHttpUrl(destination)
        )
          return
        event.preventDefault()
        this.appendNavigation('blocked', destination, false, '子框架跳转目标不在允许范围内')
      }
      contents.on('will-frame-navigate', (event) => {
        if (!event.isMainFrame) guardSubframe(event, event.url)
      })
      contents.on('will-navigate', (event, url) => {
        const destination = event.url ?? url
        if (
          upgradeHttpNavigation(destination) ||
          tryTakeoverPortalDownload(destination, contents.getURL()) ||
          blockNavigation(destination)
        ) {
          event.preventDefault()
        }
      })
      contents.on('will-redirect', (event, url, _isInPlace, isMainFrameArg) => {
        const mainFrame =
          typeof event.isMainFrame === 'boolean' ? event.isMainFrame : isMainFrameArg !== false
        const destination = event.url ?? url
        if (!mainFrame) {
          guardSubframe(event, destination)
          return
        }
        if (
          upgradeHttpNavigation(destination) ||
          tryTakeoverPortalDownload(destination, contents.getURL()) ||
          blockNavigation(destination)
        ) {
          event.preventDefault()
        }
      })
      contents.on('will-attach-webview', (event) => {
        event.preventDefault()
      })
      contents.setWindowOpenHandler(({ url }) => {
        const upgraded = upgradePortalHttpUrl(url)
        if (upgraded) {
          this.appendNavigation('open', upgraded, true, '学习通入口要求使用 HTTPS，已自动升级')
          void contents.loadURL(upgraded)
        } else if (this.isNavigationAllowed(url)) {
          this.appendNavigation('open', url, true, null)
          void contents.loadURL(url)
        } else if (!tryTakeoverPortalDownload(url, contents.getURL())) {
          this.appendNavigation('blocked', url, false, '弹窗目标域名未授权')
          this.updateState({
            state: 'blocked',
            error: '已拦截未授权弹窗；可使用系统浏览器打开官方入口'
          })
        }
        return { action: 'deny' }
      })
    }
    contents.on('did-start-loading', () => {
      this.updateState({ state: 'loading', error: null })
    })
    contents.on('did-stop-loading', () => {
      if (this.state.state === 'loading') this.updateState({ state: 'ready' })
    })
    contents.on(
      'did-fail-load',
      (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return
        this.currentUrl = validatedUrl
        this.updateState({
          state: 'error',
          url: this.portalDisplayUrl(validatedUrl),
          displayUrl: this.portalDisplayUrl(validatedUrl),
          error: `页面加载失败（${errorDescription || errorCode}），可尝试系统浏览器`
        })
      }
    )
    contents.on('did-navigate', (_event, url) => {
      this.applyNavigatedUrl(url, 'navigate')
      if (platform === 'chaoxing') this.maybeEmitSubmitDetected(url)
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      this.applyNavigatedUrl(url, 'navigate')
      if (platform === 'chaoxing') this.maybeEmitSubmitDetected(url)
    })
    contents.on('page-title-updated', (_event, title) => {
      this.updateState({ title: platform === 'unipus' ? redactDiagnosticText(title) : title })
    })
    contents.on('render-process-gone', (_event, details) => {
      this.updateState({
        state: 'error',
        error: `官方页面进程异常退出（${details.reason}）`
      })
    })
    contents.on('destroyed', () => {
      if (this.view?.webContents === contents) {
        this.view = null
        this.viewPlatform = 'chaoxing'
      }
    })
  }

  private isNavigationAllowed(url: string): boolean {
    return isPortalNavigationAllowed(
      url,
      this.store.getSettings().trustedSsoDomains,
      this.viewPlatform
    )
  }

  private maybeEmitSubmitDetected(url: string, isSubmitPost = false): void {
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

  private applyNavigatedUrl(
    url: string,
    action: PortalNavigationEvent['action'] = 'navigate',
    isMainFrame = true
  ): void {
    if (!this.isNavigationAllowed(url)) {
      if (!isMainFrame) return
      this.appendNavigation('blocked', url, false, '导航离开授权域名')
      this.updateState({
        state: 'blocked',
        error: '已拦截非授权域名的跳转'
      })
      return
    }
    if (this.viewPlatform === 'unipus') {
      if (!isMainFrame) return
      const login = isUnipusAuthInterruptionUrl(url)
      this.appendNavigation(action, url, true, null)
      this.currentUrl = url
      this.updateState({
        url: this.portalDisplayUrl(url),
        displayUrl: this.portalDisplayUrl(url),
        loggedIn: login ? false : null,
        loginState: login ? 'logged_out' : 'unknown',
        error: login ? '请在 U校园官方页面登录。' : null
      })
      return
    }
    const resolution = resolvePortalNavigation(this.state.loginState, url, isMainFrame)
    if (!resolution) return
    this.appendNavigation(action, resolution.url, true, null)
    this.currentUrl = resolution.url
    this.updateState({
      url: safeDisplayUrl(resolution.url),
      displayUrl: safeDisplayUrl(resolution.url),
      loggedIn:
        resolution.loginState === 'logged_in'
          ? true
          : resolution.loginState === 'logged_out'
            ? false
            : null,
      loginState: resolution.loginState,
      canGoBack: this.view?.webContents.canGoBack() ?? false,
      canGoForward: this.view?.webContents.canGoForward() ?? false,
      state: this.state.state === 'blocked' ? 'blocked' : this.state.state,
      error: resolution.isLoginPage
        ? '请在官方登录页手动完成登录；账号、密码和 Cookie 不会写入日志'
        : null
    })
  }

  private appendNavigation(
    action: PortalNavigationEvent['action'],
    url: string,
    allowed: boolean,
    reason: string | null
  ): void {
    const displayUrl = this.portalDisplayUrl(url)
    const event: PortalNavigationEvent = {
      id: randomUUID(),
      at: new Date().toISOString(),
      action,
      url: displayUrl,
      displayUrl,
      allowed,
      reason
    }
    this.state = {
      ...this.state,
      navigationLog: [event, ...this.state.navigationLog].slice(0, 30)
    }
  }

  private portalDisplayUrl(url: string): string {
    const value = safeDisplayUrl(url)
    return this.viewPlatform === 'unipus' ? redactDiagnosticText(value) : value
  }

  private updateState(patch: Partial<PortalState>): void {
    this.state = { ...this.state, ...patch }
    const contents = this.view?.webContents
    if (contents) {
      this.state.canGoBack = contents.canGoBack()
      this.state.canGoForward = contents.canGoForward()
    }
    this.emit()
  }

  private emit(): void {
    const window = this.getWindow()
    if (window && !window.isDestroyed()) {
      window.webContents.send('event:portal-state', this.state)
    }
  }

  private destroyView(): void {
    this.unipusPortal.stopObservingCourseContent()
    if (!this.view) return
    const window = this.getWindow()
    const view = this.view
    this.view = null
    this.viewPlatform = 'chaoxing'
    try {
      if (window && !window.isDestroyed()) {
        window.contentView.removeChildView(view)
      }
    } catch {
      // The window may already be closing.
    }
    if (!view.webContents.isDestroyed()) {
      view.webContents.close()
    }
  }
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(Math.max(Math.round(value), min), max)
}
