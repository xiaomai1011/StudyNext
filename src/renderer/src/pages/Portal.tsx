import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Globe2,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  UploadCloud,
  X
} from 'lucide-react'
import type {
  OfficialEntry,
  PlatformId,
  PortalDownload,
  PortalSecurityState,
  PortalState,
  PortalUploadEvent
} from '@shared/types'
import { UNIPUS_BUILTIN_ENTRIES, UNIPUS_PORTAL_PARTITION } from '@shared/constants'
import { detectPortalPlatform } from '@shared/portal-url'
import type { ToastKind } from '../components/ToastStack'
import { PortalVerificationBanner } from '../components/PortalVerificationBanner'
import { hasOpenModal } from '../components/modal-focus'
import type { PortalVerificationBanner as PortalVerificationBannerState } from '../hooks/usePortalAndDownloads'
import { openPortalDownloadDirectory } from '../lib/download-directory'
import { errorMessage, formatBytes } from '../lib/format'

interface PortalProps {
  entries: OfficialEntry[]
  launchEntryId: string | null
  uiZoom?: number
  suspended?: boolean
  readOnly?: boolean
  onOpenAccountSettings?: () => void
  /** U校园 已接入（已绑定或会话有效）时，在工具栏展示学习通 / U校园 快速切换。 */
  unipusConnected?: boolean | undefined
  stagedBanner?:
    | {
        taskTitle: string
        message: string
        cloudDraftSaved: boolean
        uploadedCount: number
        failedCount: number
        tone?: 'success' | 'warning' | undefined
        failedFiles?: Array<{ name: string; reason: string }> | undefined
        warnings?: string[] | undefined
      }
    | null
    | undefined
  onDismissStagedBanner?: (() => void) | undefined
  /** 学习通安全验证引导条（出现/收起时都会重新同步 Portal 视口边界）。 */
  verificationBanner?: PortalVerificationBannerState | null | undefined
  onDismissVerificationBanner?: (() => void) | undefined
  onRetrySyncFromVerification?: (() => void) | undefined
  onLaunchHandled: (entryId: string) => void
  onSuspend?: () => void
  onClose: () => void
  onLogout: () => Promise<void>
  /** 受控的下载抽屉开关；省略时回退到组件内部状态。 */
  downloadsOpen?: boolean | undefined
  onDownloadsOpenChange?: ((open: boolean) => void) | undefined
  /** Portal 内下载记录发生增删后通知外部（顶栏角标依赖它保持最新）。 */
  onDownloadsChanged?: (() => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

const EMPTY_STATE: PortalState = {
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

const NAV_ACTION_LABEL: Record<string, string> = {
  open: '打开',
  navigate: '跳转',
  blocked: '拦截',
  popup: '弹窗'
}

export function Portal({
  entries,
  launchEntryId,
  uiZoom = 1,
  suspended = false,
  readOnly = false,
  onOpenAccountSettings,
  unipusConnected = false,
  stagedBanner = null,
  onDismissStagedBanner,
  verificationBanner = null,
  onDismissVerificationBanner,
  onRetrySyncFromVerification,
  onLaunchHandled,
  onSuspend,
  onClose,
  onLogout,
  downloadsOpen,
  onDownloadsOpenChange,
  onDownloadsChanged,
  notify
}: PortalProps): JSX.Element {
  const [state, setState] = useState<PortalState>(EMPTY_STATE)
  const [security, setSecurity] = useState<PortalSecurityState | null>(null)
  const [boundsReady, setBoundsReady] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  const [busy, setBusy] = useState(false)
  const [downloads, setDownloads] = useState<PortalDownload[]>([])
  const [localShowDownloads, setLocalShowDownloads] = useState(false)
  const [showTools, setShowTools] = useState(false)
  const [uploadStatus, setUploadStatus] = useState<PortalUploadEvent | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const api = window.studynext
  const showDownloads = downloadsOpen ?? localShowDownloads
  // 已知的下载 ID：仅对首次出现的新下载做「已接管」提示，历史记录永不打扰。
  const knownDownloadIdsRef = useRef<Set<string>>(new Set())
  const initialDownloadsLoadedRef = useRef(false)
  const onDownloadsOpenChangeRef = useRef(onDownloadsOpenChange)
  const onDownloadsChangedRef = useRef(onDownloadsChanged)
  const notifyRef = useRef(notify)
  onDownloadsOpenChangeRef.current = onDownloadsOpenChange
  onDownloadsChangedRef.current = onDownloadsChanged
  notifyRef.current = notify

  const applyDownloadsOpen = useCallback((open: boolean): void => {
    setLocalShowDownloads(open)
    onDownloadsOpenChangeRef.current?.(open)
  }, [])

  const refreshDownloads = (): void => {
    void api.portal
      .downloads()
      .then((items) => {
        for (const item of items) knownDownloadIdsRef.current.add(item.id)
        setDownloads(items)
        onDownloadsChangedRef.current?.()
      })
      .catch((error: unknown) => notifyRef.current('error', errorMessage(error)))
  }

  useEffect(() => {
    let alive = true
    void api.portal
      .state()
      .then((next) => {
        if (alive) setState(next)
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
    void api.portal
      .securityState()
      .then((next) => {
        if (alive) setSecurity(next)
      })
      .catch(() => undefined)
    const unsubscribe = api.portal.onState((next) => setState(next))
    const unsubscribeDownload = api.portal.onDownload((item) => {
      setDownloads((current) => {
        const next = current.filter((entry) => entry.id !== item.id)
        return [item, ...next]
      })
      const isBrandNew = !knownDownloadIdsRef.current.has(item.id)
      knownDownloadIdsRef.current.add(item.id)
      // 首次加载完成前的事件不打扰用户；只有真正新接管的进行中下载才提示并自动展开。
      if (!isBrandNew || !initialDownloadsLoadedRef.current) return
      if (item.state !== 'progressing') return
      notifyRef.current('info', `已接管下载：${item.filename}`)
      setShowTools(false)
      applyDownloadsOpen(true)
    })
    const unsubscribeUpload = api.portal.onUpload((event) => setUploadStatus(event))
    void api.portal
      .downloads()
      .then((items) => {
        for (const item of items) knownDownloadIdsRef.current.add(item.id)
        if (alive) setDownloads(items)
      })
      .catch(() => undefined)
      .finally(() => {
        initialDownloadsLoadedRef.current = true
      })
    return () => {
      alive = false
      unsubscribe()
      unsubscribeDownload()
      unsubscribeUpload()
      void api.portal.hide()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (suspended) return
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (hasOpenModal()) return
      if (confirmClear) {
        event.preventDefault()
        event.stopPropagation()
        setConfirmClear(false)
        return
      }
      if (showDownloads) {
        event.preventDefault()
        event.stopPropagation()
        applyDownloadsOpen(false)
        return
      }
      if (showTools) {
        event.preventDefault()
        event.stopPropagation()
        setShowTools(false)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      void api.portal.hide()
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [api.portal, applyDownloadsOpen, confirmClear, onClose, showDownloads, showTools, suspended])

  useEffect(() => {
    if (!uploadStatus || uploadStatus.state === 'started') return
    const timer = window.setTimeout(() => setUploadStatus(null), 4000)
    return () => window.clearTimeout(timer)
  }, [uploadStatus])

  useLayoutEffect(() => {
    if (suspended) {
      onSuspend?.()
      void api.portal.hide().catch(() => undefined)
      return
    }
    const node = stageRef.current
    if (!node) {
      setBoundsReady(false)
      return
    }
    const syncBounds = (): void => {
      const rect = node.getBoundingClientRect()
      if (rect.width < 8 || rect.height < 8) return
      setBoundsReady(true)
      void api.portal
        .setBounds({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        })
        .catch(() => undefined)
    }
    syncBounds()
    const frame = window.requestAnimationFrame(syncBounds)
    const retryTimer = window.setTimeout(syncBounds, 260)
    const observer = new ResizeObserver(syncBounds)
    observer.observe(node)
    window.addEventListener('resize', syncBounds)
    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(retryTimer)
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
    }
  }, [
    api.portal,
    state.url,
    showDownloads,
    showTools,
    uploadStatus,
    stagedBanner,
    verificationBanner,
    uiZoom,
    suspended,
    onSuspend
  ])

  useEffect(() => {
    if (!launchEntryId || !boundsReady || suspended) return
    onLaunchHandled(launchEntryId)
  }, [launchEntryId, boundsReady, suspended, onLaunchHandled])

  const active = state.url.length > 0 && state.state !== 'idle'
  // 实际平台始终以当前 URL 为准：*.unipus.cn 自动展示 U校园 内置入口，否则展示学习通入口。
  const activePlatform: PlatformId = state.url
    ? (detectPortalPlatform(state.url) ?? 'chaoxing')
    : 'chaoxing'
  const isUnipus = activePlatform === 'unipus'
  const visibleEntries: readonly OfficialEntry[] = isUnipus
    ? UNIPUS_BUILTIN_ENTRIES
    : entries.filter((entry) => detectPortalPlatform(entry.url) !== 'unipus')
  const activeEntry = visibleEntries.find((entry) => entry.id === state.entryId)
  const platformLabel = isUnipus ? 'U校园' : '学习通'
  const isLoading = state.state === 'loading'
  const activeDownloadCount = downloads.filter((item) => item.state === 'progressing').length
  // Warnings / failed attachments must always be visible, even if a caller marked
  // the banner as a success.
  const stagedFailedFiles = stagedBanner?.failedFiles ?? []
  const stagedWarnings = stagedBanner?.warnings ?? []
  const stagedHasIssues = stagedFailedFiles.length > 0 || stagedWarnings.length > 0
  const stagedIsWarning = stagedBanner?.tone === 'warning' || stagedHasIssues

  const openEntry = async (entry: OfficialEntry): Promise<void> => {
    setBusy(true)
    setShowTools(false)
    try {
      await api.portal.open(entry.id)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const runAction = async (action: () => Promise<void>): Promise<void> => {
    onSuspend?.()
    setBusy(true)
    try {
      await action()
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusy(false)
      setConfirmClear(false)
    }
  }

  const handleClose = (): void => {
    void api.portal.hide()
    onClose()
  }

  const loginLabel =
    state.loginState === 'logged_in' || state.loggedIn === true
      ? '已登录'
      : state.loginState === 'logged_out' || state.loggedIn === false
        ? '未登录'
        : null

  const cleanUrl = (state.displayUrl || '').replace(/^https?:\/\//i, '')

  return (
    <div className="studio-portal">
      <div className="studio-portal-bar">
        <button
          type="button"
          className="portal-return-btn"
          onClick={handleClose}
          title="返回 StudyNext（Esc）"
        >
          <ArrowLeft size={14} />
          <span>返回应用</span>
        </button>

        <span className="studio-portal-sep" aria-hidden="true" />

        <div className="studio-portal-nav-group" role="group" aria-label="页面导航">
          <button
            type="button"
            className="studio-portal-icon"
            onClick={() => void runAction(() => api.portal.back())}
            disabled={!active || !state.canGoBack || busy}
            title="后退"
            aria-label="后退"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            className="studio-portal-icon"
            onClick={() => void runAction(() => api.portal.forward())}
            disabled={!active || !state.canGoForward || busy}
            title="前进"
            aria-label="前进"
          >
            <ChevronRight size={15} />
          </button>
          <button
            type="button"
            className="studio-portal-icon"
            onClick={() => void runAction(() => api.portal.reload())}
            disabled={!active || busy}
            title="刷新页面"
            aria-label="刷新"
          >
            <RefreshCw size={13} className={isLoading ? 'spin' : undefined} />
          </button>
        </div>

        {unipusConnected ? (
          <div className="studio-portal-platform-switch" role="group" aria-label="平台快速切换">
            <button
              type="button"
              className={
                isUnipus ? 'studio-portal-platform-item' : 'studio-portal-platform-item active'
              }
              onClick={() => void runAction(() => api.portal.open('entry-home'))}
              disabled={busy}
              title="切换到学习通官方页面"
            >
              学习通
            </button>
            <button
              type="button"
              className={
                isUnipus ? 'studio-portal-platform-item active' : 'studio-portal-platform-item'
              }
              onClick={() => void runAction(() => api.portal.open('entry-unipus-home'))}
              disabled={busy}
              title="切换到 U校园官方页面"
            >
              U校园
            </button>
          </div>
        ) : null}

        {onOpenAccountSettings ? (
          <button type="button" className="text-link" onClick={onOpenAccountSettings}>
            账号与同步
          </button>
        ) : null}
        <div className="studio-portal-omnibox" title={state.url || `${platformLabel}隔离会话`}>
          <ShieldCheck
            size={13}
            className={
              state.state === 'error' || state.state === 'blocked'
                ? 'omnibox-lock error'
                : 'omnibox-lock'
            }
          />
          {state.title ? <span className="omnibox-title">{state.title}</span> : null}
          {state.title && cleanUrl ? <span className="omnibox-sep">·</span> : null}
          <span className="omnibox-url">{cleanUrl || `正在准备${platformLabel}官方页面…`}</span>
          {isLoading ? (
            <span className="omnibox-pill loading">加载中</span>
          ) : state.state === 'blocked' ? (
            <span className="omnibox-pill danger">已拦截</span>
          ) : state.state === 'error' ? (
            <span className="omnibox-pill danger">加载失败</span>
          ) : loginLabel ? (
            <span className={loginLabel === '已登录' ? 'omnibox-pill ok' : 'omnibox-pill'}>
              {loginLabel}
            </span>
          ) : null}
          <span className="omnibox-pill platform" title="当前内嵌视图运行的隔离分区">
            {isUnipus ? UNIPUS_PORTAL_PARTITION : (security?.partition ?? '隔离会话')}
          </span>
        </div>

        <div className="studio-portal-actions">
          <button
            type="button"
            className={showDownloads ? 'studio-portal-btn active' : 'studio-portal-btn'}
            onClick={() => {
              applyDownloadsOpen(!showDownloads)
              setShowTools(false)
            }}
            aria-expanded={showDownloads}
            title="下载管理器"
          >
            <Download size={13} />
            <span>下载</span>
            {activeDownloadCount > 0 ? (
              <span className="studio-pill-badge">{activeDownloadCount}</span>
            ) : null}
          </button>

          <button
            type="button"
            className="studio-portal-btn"
            onClick={() => void runAction(() => api.portal.openInitialInBrowser())}
            disabled={!active || busy}
            title="在系统默认浏览器中打开当前页面"
          >
            <ExternalLink size={13} />
            <span>浏览器打开</span>
          </button>

          <button
            type="button"
            className={showTools ? 'studio-portal-icon active' : 'studio-portal-icon'}
            onClick={() => {
              setShowTools((open) => !open)
              applyDownloadsOpen(false)
            }}
            aria-expanded={showTools}
            aria-label="页面入口与会话诊断"
            title="快捷入口与会话诊断"
          >
            <SlidersHorizontal size={14} />
          </button>
        </div>

        {isLoading ? <span className="studio-portal-progress" aria-hidden="true" /> : null}
      </div>

      {stagedBanner ? (
        <div
          className={stagedIsWarning ? 'portal-staged-banner is-warning' : 'portal-staged-banner'}
          role={stagedIsWarning ? 'alert' : 'status'}
          aria-live="polite"
        >
          <div className="portal-staged-banner-main">
            {stagedIsWarning ? (
              <AlertTriangle size={15} aria-hidden="true" />
            ) : (
              <CheckCircle2 size={15} aria-hidden="true" />
            )}
            <span>
              <strong>
                {stagedIsWarning ? '已部分填入' : '已填入'}「{stagedBanner.taskTitle}」提交区
                {stagedBanner.cloudDraftSaved ? '并暂时保存' : ''}（未提交）
              </strong>{' '}
              {stagedBanner.message}
              {stagedBanner.failedCount > 0
                ? ` — 其中 ${stagedBanner.failedCount} 个附件未能上传。`
                : ' —'}{' '}
              请核对下方正文与附件无误后，手动点击{platformLabel}页面的「提交」按钮。
            </span>
          </div>

          {onDismissStagedBanner ? (
            <button
              type="button"
              className="portal-staged-banner-close"
              aria-label="关闭提交准备提示"
              onClick={onDismissStagedBanner}
            >
              <X size={13} />
            </button>
          ) : null}

          {stagedHasIssues ? (
            <div className="portal-staged-banner-detail">
              {stagedFailedFiles.length > 0 ? (
                <ul className="portal-staged-banner-failures">
                  {stagedFailedFiles.map((file, idx) => (
                    <li key={`staged-failure-${idx}-${file.name}`}>
                      <span className="portal-staged-banner-file">{file.name}</span>
                      <span className="portal-staged-banner-reason">{file.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              {stagedWarnings.length > 0 ? (
                <div className="portal-staged-banner-warnings">
                  {stagedWarnings.map((warning, idx) => (
                    <span key={`staged-warning-${idx}`}>· {warning}</span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {verificationBanner ? (
        <PortalVerificationBanner
          banner={verificationBanner}
          onRetrySync={() => onRetrySyncFromVerification?.()}
          onOpenCoursesEntry={() => void runAction(() => api.portal.open('entry-courses'))}
          onDismiss={() => onDismissVerificationBanner?.()}
          busy={busy}
        />
      ) : null}

      {uploadStatus ? (
        <div className={`studio-portal-banner ${uploadStatus.state}`}>
          <UploadCloud size={14} />
          <span>
            <strong>
              {uploadStatus.state === 'started'
                ? '附件上传中'
                : uploadStatus.state === 'completed'
                  ? '附件上传成功'
                  : '附件上传失败'}
            </strong>{' '}
            {uploadStatus.message}
          </span>
        </div>
      ) : null}

      {state.error ? (
        <div
          className={
            state.state === 'error' || state.state === 'blocked'
              ? 'studio-portal-banner error'
              : 'studio-portal-banner'
          }
        >
          <LockKeyhole size={14} />
          <span>
            {state.state === 'blocked' ? (
              <strong>已阻止不安全跳转：</strong>
            ) : state.state === 'error' ? (
              <strong>官方页面未能完成加载：</strong>
            ) : null}
            {state.error}
          </span>
          {state.state === 'error' ? (
            <button
              type="button"
              className="studio-action-pill"
              onClick={() => void runAction(() => api.portal.openInitialInBrowser())}
            >
              改用系统浏览器
            </button>
          ) : null}
        </div>
      ) : null}

      {showDownloads ? (
        <section className="studio-portal-drawer">
          <div className="studio-portal-drawer-head">
            <div>
              <strong>下载管理</strong>
              <span>文件保存在系统下载目录 / StudyNext，携带当前隔离会话登录态。</span>
            </div>
            <div className="studio-portal-drawer-actions">
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  void openPortalDownloadDirectory(api.portal, downloads)
                    .then(() => notify('success', '已打开下载文件夹'))
                    .catch((error: unknown) => notify('error', errorMessage(error)))
                }}
                title="在系统文件管理器中打开下载保存目录"
              >
                打开目录
              </button>
              <button
                type="button"
                className="text-link"
                disabled={readOnly || downloads.every((item) => item.state === 'progressing')}
                title="不删除本地文件"
                onClick={() => {
                  void api.portal
                    .clearDownloads()
                    .then(refreshDownloads)
                    .catch((error: unknown) => notify('error', errorMessage(error)))
                }}
              >
                清除全部已结束记录（{downloads.length - activeDownloadCount}）
              </button>
              <button
                type="button"
                className="studio-portal-icon"
                aria-label="关闭下载面板"
                onClick={() => applyDownloadsOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
          {downloads.length === 0 ? (
            <div className="studio-portal-drawer-empty">暂无下载任务。</div>
          ) : (
            <div className="portal-download-list">
              {downloads.map((item) => {
                const percent =
                  item.totalBytes > 0
                    ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100))
                    : null
                return (
                  <div className="portal-download-row" key={item.id}>
                    <div className="portal-download-name" title={item.filename}>
                      {item.filename}
                    </div>
                    <div className="portal-download-state">
                      {item.state === 'progressing'
                        ? percent === null
                          ? formatBytes(item.receivedBytes)
                          : `${percent}% · ${formatBytes(item.receivedBytes)} / ${formatBytes(item.totalBytes)}`
                        : item.state === 'completed'
                          ? `已完成 · ${formatBytes(item.receivedBytes)}`
                          : item.state === 'cancelled'
                            ? '已取消'
                            : '中断'}
                      {item.state !== 'progressing' &&
                      item.state !== 'completed' &&
                      item.failureReason ? (
                        <span className="portal-download-reason" title={item.failureReason}>
                          {item.failureReason}
                        </span>
                      ) : null}
                    </div>
                    <div className="portal-download-actions">
                      {item.state === 'completed' ? (
                        <>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() =>
                              void api.portal
                                .openDownload(item.id)
                                .catch((error: unknown) => notify('error', errorMessage(error)))
                            }
                          >
                            打开
                          </button>
                          <button
                            type="button"
                            className="text-link"
                            onClick={() =>
                              void api.portal
                                .revealDownload(item.id)
                                .catch((error: unknown) => notify('error', errorMessage(error)))
                            }
                          >
                            文件夹
                          </button>
                        </>
                      ) : item.state === 'progressing' ? (
                        <button
                          type="button"
                          className="text-link"
                          disabled={readOnly}
                          onClick={() =>
                            void api.portal
                              .cancelDownload(item.id)
                              .catch((error: unknown) => notify('error', errorMessage(error)))
                          }
                        >
                          取消
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="text-link"
                          disabled={readOnly}
                          onClick={() => {
                            void api.portal
                              .retryDownload(item.id)
                              .then(refreshDownloads)
                              .catch((error: unknown) => notify('error', errorMessage(error)))
                          }}
                        >
                          重试
                        </button>
                      )}
                      {item.state !== 'progressing' ? (
                        <button
                          type="button"
                          className="text-link danger-link"
                          disabled={readOnly}
                          onClick={() => {
                            void api.portal
                              .deleteDownload(item.id)
                              .then(refreshDownloads)
                              .catch((error: unknown) => notify('error', errorMessage(error)))
                          }}
                        >
                          删除
                        </button>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      ) : null}

      {showTools ? (
        <section className="studio-portal-drawer">
          <div className="studio-portal-drawer-head">
            <div>
              <strong>快捷入口与会话安全</strong>
              <span>
                隔离分区：
                {isUnipus
                  ? UNIPUS_PORTAL_PARTITION
                  : (security?.partition ?? 'persist:studynext-portal')}{' '}
                · 仅允许{platformLabel}官方及可信校园域名
              </span>
            </div>
            <div className="studio-portal-drawer-actions">
              {isUnipus ? (
                <span className="studio-portal-drawer-note">
                  U校园 会话请在「设置 → U校园 AI 版」中退出或清理。
                </span>
              ) : confirmClear ? (
                <>
                  <button
                    type="button"
                    className="btn small danger"
                    onClick={() => void runAction(onLogout)}
                    disabled={busy}
                  >
                    确认退出登录
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => setConfirmClear(false)}
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn small"
                  disabled={readOnly}
                  onClick={() => setConfirmClear(true)}
                >
                  <Trash2 size={12} /> 退出登录 / 切换账号
                </button>
              )}
              <button
                type="button"
                className="studio-portal-icon"
                aria-label="关闭工具面板"
                onClick={() => setShowTools(false)}
              >
                <X size={14} />
              </button>
            </div>
          </div>

          <div className="studio-portal-quick-entries">
            {visibleEntries
              .filter((entry) => entry.enabled)
              .map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={
                    state.entryId === entry.id ? 'studio-action-pill primary' : 'studio-action-pill'
                  }
                  onClick={() => void openEntry(entry)}
                  disabled={busy}
                >
                  <Globe2 size={12} /> {entry.label}
                </button>
              ))}
          </div>

          {state.navigationLog.length > 0 ? (
            <div className="studio-portal-log">
              <div className="studio-portal-log-head">
                <span>最近跳转（{state.navigationLog.length}）</span>
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    void api.portal
                      .clearNavigationLog()
                      .then(() => api.portal.state())
                      .then(setState)
                      .catch((error: unknown) => notify('error', errorMessage(error)))
                  }}
                >
                  清空记录
                </button>
              </div>
              {state.navigationLog.slice(0, 6).map((item) => (
                <div className={`portal-audit-row ${item.allowed ? '' : 'blocked'}`} key={item.id}>
                  <span className="portal-audit-action">
                    {NAV_ACTION_LABEL[item.action] ?? item.action}
                  </span>
                  <span className="portal-audit-url" title={item.displayUrl}>
                    {item.displayUrl}
                  </span>
                  <span className="portal-audit-state">
                    {item.allowed ? '允许' : `拦截：${item.reason ?? '未授权'}`}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </section>
      ) : null}

      <div className="studio-portal-stage" ref={stageRef}>
        <div className="portal-placeholder">
          <Globe2 size={24} />
          <div className="portal-placeholder-title">
            {activeEntry?.label ?? state.title ?? `${platformLabel}官方页面`}
          </div>
          <div className="portal-placeholder-sub">
            {isLoading ? `正在加载${platformLabel}官方页面…` : '页面视图准备就绪'}
          </div>
        </div>
      </div>
    </div>
  )
}
