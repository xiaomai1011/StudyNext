import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type JSX,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  BellRing,
  BookOpen,
  Download,
  LayoutDashboard,
  ListChecks,
  LogIn,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sun,
  X
} from 'lucide-react'
import type {
  AppUpdateState,
  BootstrapData,
  NavigateTarget,
  StudyNextApi,
  SyncProgressEvent,
  UnipusSessionStatus
} from '@shared/types'
import { isTaskActionable } from '@shared/task-state'
import { AppUpdateBanner } from '../components/AppUpdateBanner'
import { BrandMark } from '../components/BrandMark'
import {
  TopbarAccountMenu,
  TopbarZoomMenu,
  type TopbarSecondaryAccount
} from '../components/TopbarMenus'
import type { useAccountMenu } from '../hooks/useAccountMenu'
import type { AppNavigation, AppSync } from './AppMainView'
import type { AppPanels } from './AppModals'

export interface AppUpdateActions {
  handleDownloadUpdate: () => void
  handleCancelUpdateDownload: () => void
  handleInstallUpdate: () => void
  handleOpenUpdateRelease: () => void
}

export interface UnipusTopbarState {
  status: UnipusSessionStatus
  syncing: boolean
  cancelling: boolean
  progress: SyncProgressEvent | null
  handleCancelSync: () => void
  handleStartLogin: () => void
  handleOpenPortal: () => void
  handleOpenSettings: () => void
}

interface AppTopbarProps {
  data: Pick<BootstrapData, 'tasks' | 'notices' | 'chaoxing' | 'unipus' | 'settings'>
  api: Pick<StudyNextApi, 'window'>
  navigation: AppNavigation & {
    canGoBack: boolean
    goBack: () => void
  }
  portalOverlayOpen: boolean
  panels: Pick<AppPanels, 'setCommandOpen' | 'setQuickStartOpen' | 'setFeedbackOpen'>
  /** 顶栏下载管理入口的实时计数（进行中 / 失败或中断 / 总记录数）。 */
  downloads: {
    activeDownloadCount: number
    failedDownloadCount: number
    totalDownloadCount: number
  }
  /** 统一下载管理当前是否展开（Portal 内置抽屉或全局弹窗）。 */
  downloadsOpen: boolean
  onToggleDownloads: () => void
  account: Pick<
    ReturnType<typeof useAccountMenu>,
    | 'accountMenuOpen'
    | 'setAccountMenuOpen'
    | 'accountMenuRef'
    | 'accountBusy'
    | 'handleStartLogin'
    | 'handleLogout'
  >
  accountAuthenticated: boolean
  handlePaletteTheme: () => void
  /** 当前实际生效的明暗（跟随系统时已解析为系统偏好）。 */
  resolvedTheme: 'light' | 'dark'
  /** 顶栏一键翻转深/浅色：总是翻到与当前生效主题相反的明确主题。 */
  handleQuickToggleTheme: () => void
  maximized: boolean
  zoomMenu: {
    zoomMenuOpen: boolean
    zoomMenuRef: RefObject<HTMLDivElement | null>
    setZoomMenuOpen: Dispatch<SetStateAction<boolean>>
    handleSetUiZoom: (nextZoom: number) => void
  }
  sync: Pick<
    AppSync,
    | 'isSyncingNow'
    | 'syncSnapshot'
    | 'topbarSyncIndicator'
    | 'handleTopSync'
    | 'handleTopCancelSync'
    | 'syncOverlay'
    | 'topbarSyncMeta'
  >
  unipus: UnipusTopbarState
  /** 教务系统（只读）账号菜单块；仅在已配置时传入。 */
  jwxtSecondary?: TopbarSecondaryAccount | undefined
  isWorkspaceReadOnly: boolean
  updateActions: AppUpdateActions
  updateState: AppUpdateState | null
  dismissedUpdateVersion: string | null
  setDismissedUpdateVersion: (version: string | null) => void
}

type NavItem = { id: NavigateTarget; label: string; icon: typeof LayoutDashboard }

const PRIMARY_NAV: NavItem[] = [
  { id: 'dashboard', label: '今天', icon: LayoutDashboard },
  { id: 'courses', label: '课程', icon: BookOpen },
  { id: 'tasks', label: '作业', icon: ListChecks }
]

export function AppTopbar({
  data,
  api,
  navigation: { route, navigate, isCourseRoute, isTasksRoute, canGoBack, goBack },
  portalOverlayOpen,
  panels: { setCommandOpen, setQuickStartOpen, setFeedbackOpen },
  downloads: { activeDownloadCount, failedDownloadCount, totalDownloadCount },
  downloadsOpen,
  onToggleDownloads,
  account: {
    accountMenuOpen,
    setAccountMenuOpen,
    accountMenuRef,
    accountBusy,
    handleStartLogin,
    handleLogout
  },
  accountAuthenticated,
  handlePaletteTheme,
  resolvedTheme,
  handleQuickToggleTheme,
  maximized,
  zoomMenu: { zoomMenuOpen, zoomMenuRef, setZoomMenuOpen, handleSetUiZoom },
  sync: {
    isSyncingNow,
    syncSnapshot: { progress: syncProgress, cancelling: cancellingSync },
    topbarSyncIndicator,
    handleTopSync,
    handleTopCancelSync,
    syncOverlay,
    topbarSyncMeta
  },
  unipus,
  jwxtSecondary,
  isWorkspaceReadOnly,
  updateActions: {
    handleDownloadUpdate,
    handleCancelUpdateDownload,
    handleInstallUpdate,
    handleOpenUpdateRelease
  },
  updateState,
  dismissedUpdateVersion,
  setDismissedUpdateVersion
}: AppTopbarProps): JSX.Element {
  const openCount = data.tasks.filter(isTaskActionable).length
  const unreadNoticeCount = data.notices.filter((notice) => notice.read === false).length
  const accountName = data.chaoxing.displayName?.trim() || '学习通账号'
  const accountSchool = data.chaoxing.school?.trim() ?? ''
  const accountId = data.chaoxing.studentId?.trim() || null
  const activePrimaryNav: NavigateTarget | null =
    route === 'dashboard' || route === 'calendar'
      ? 'dashboard'
      : isCourseRoute
        ? 'courses'
        : isTasksRoute
          ? 'tasks'
          : null
  const downloadsTooltip =
    activeDownloadCount > 0
      ? `下载管理（${activeDownloadCount} 项进行中）`
      : failedDownloadCount > 0
        ? `下载管理（${failedDownloadCount} 项失败或中断）`
        : totalDownloadCount > 0
          ? `下载管理（共 ${totalDownloadCount} 项记录）`
          : '下载管理'

  // U校园 只是可选连接器：未接入时顶栏不出现任何 U校园 痕迹。
  const unipusAuthenticated = unipus.status.authState === 'authenticated'
  const unipusExpired = unipus.status.authState === 'expired'
  const unipusConnected =
    unipusAuthenticated || unipusExpired || Boolean(unipus.status.accountBound)
  const unipusBusy = unipus.syncing
  // 多平台统一态（学习通 + U校园 + 教务系统）由 App 侧解析后传入；缺省时退回单平台推导，
  // 保证单独渲染顶栏的既有行为与文案不变。
  const syncBusy = syncOverlay ? syncOverlay.syncBusy : isSyncingNow || unipusBusy
  const syncButtonLabel = topbarSyncMeta
    ? topbarSyncMeta.label
    : syncBusy
      ? '正在同步平台数据'
      : topbarSyncIndicator.label
  const syncButtonTooltip = topbarSyncMeta
    ? topbarSyncMeta.tooltip
    : unipusBusy
      ? (unipus.progress?.message ?? '正在后台同步 U校园 数据…')
      : unipusConnected
        ? `${topbarSyncIndicator.tooltip}${unipusAuthenticated ? ' · 同时同步 U校园' : ''}`
        : topbarSyncIndicator.tooltip

  const navRef = useRef<HTMLElement | null>(null)
  const [slider, setSlider] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false
  })

  // 主题翻转的克制回弹：重置后重新触发，保证连续点击也能看到完整过渡。
  const [themePopping, setThemePopping] = useState(false)
  const themePopTimerRef = useRef<number | null>(null)
  const themePopFrameRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (themePopTimerRef.current !== null) window.clearTimeout(themePopTimerRef.current)
      if (themePopFrameRef.current !== null) window.cancelAnimationFrame(themePopFrameRef.current)
    }
  }, [])

  const triggerThemePop = (): void => {
    setThemePopping(false)
    if (themePopTimerRef.current !== null) window.clearTimeout(themePopTimerRef.current)
    if (themePopFrameRef.current !== null) window.cancelAnimationFrame(themePopFrameRef.current)
    themePopFrameRef.current = window.requestAnimationFrame(() => {
      themePopFrameRef.current = null
      setThemePopping(true)
    })
    themePopTimerRef.current = window.setTimeout(() => {
      themePopTimerRef.current = null
      setThemePopping(false)
    }, 300)
  }

  // 同步极光带：进行时常亮，完成后柔和消退，给等待以生命感。
  const [auroraActive, setAuroraActive] = useState(false)
  useEffect(() => {
    if (syncBusy) {
      setAuroraActive(true)
      return
    }
    const timer = window.setTimeout(() => setAuroraActive(false), 420)
    return () => window.clearTimeout(timer)
  }, [syncBusy])

  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const measure = (): void => {
      const active = nav.querySelector<HTMLElement>('.studio-pill-item.active')
      if (!active) {
        setSlider((prev) => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const left = active.offsetLeft
      const width = active.offsetWidth
      setSlider((prev) =>
        prev.ready && prev.left === left && prev.width === width
          ? prev
          : { left, width, ready: true }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(nav)
    nav.querySelectorAll('.studio-pill-item').forEach((item) => observer.observe(item))
    return () => observer.disconnect()
  }, [activePrimaryNav])

  const onTopSyncClick = (): void => {
    handleTopSync()
  }

  const onCancelSyncClick = (): void => {
    handleTopCancelSync()
  }

  const onQuickToggleThemeClick = (): void => {
    handleQuickToggleTheme()
    triggerThemePop()
    // 主题翻转后立即收起缩放弹层，避免两个浮层同时停留在顶栏上。
    if (zoomMenuOpen) setZoomMenuOpen(false)
  }

  const themeToggleLabel = resolvedTheme === 'dark' ? '切换为浅色主题' : '切换为深色主题'
  const themeToggleTitle = `${themeToggleLabel}（当前：${
    resolvedTheme === 'dark' ? '深色' : '浅色'
  }${data.settings.theme === 'system' ? ' · 跟随系统' : ''}）`

  const fallbackProgressEvent = unipusBusy ? unipus.progress : syncProgress
  const syncProgressMessage =
    syncOverlay?.message ||
    (unipusBusy
      ? unipus.progress?.message || '正在后台同步 U校园 数据，你可继续浏览页面…'
      : syncProgress?.message || '正在后台同步学习通数据，你可继续浏览页面…')
  const syncProgressCurrent = syncOverlay
    ? syncOverlay.current
    : (fallbackProgressEvent?.current ?? 0)
  const syncProgressTotal = syncOverlay ? syncOverlay.total : (fallbackProgressEvent?.total ?? 0)
  const syncCancelling = syncOverlay ? syncOverlay.cancelling : cancellingSync || unipus.cancelling
  // 同时有多个平台在途时才显示平台徽标；未接入的平台不会出现在 activeLabels 里。
  const syncPlatformBadge =
    syncOverlay && syncOverlay.activeLabels.length > 1 ? syncOverlay.activeLabels.join(' · ') : null

  // 账号菜单底部的已接入平台：U校园 在前、教务系统在后；未接入的平台不出现任何痕迹。
  const secondaryAccounts: TopbarSecondaryAccount[] = []
  if (unipusConnected) {
    secondaryAccounts.push({
      label: 'U校园 AI 版',
      status: unipusAuthenticated ? 'connected' : 'expired',
      detail: unipus.status.displayName?.trim() || unipus.status.school?.trim() || null,
      onOpenPortal: unipus.handleOpenPortal,
      onRelogin: unipus.handleStartLogin,
      onOpenSettings: unipus.handleOpenSettings
    })
  }
  if (jwxtSecondary) secondaryAccounts.push(jwxtSecondary)

  return (
    <>
      <header
        className="titlebar studio-topbar"
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) api.window.toggleMaximize()
        }}
      >
        <div className="studio-topbar-left">
          <button
            type="button"
            className="titlebar-brand studio-brand"
            onClick={() => navigate('dashboard')}
            title="回到今天"
          >
            <BrandMark size={22} className="studio-brand-mark" />
            <span>StudyNext</span>
          </button>
          {canGoBack || portalOverlayOpen ? (
            <button
              type="button"
              className="titlebar-back studio-back-btn"
              onClick={goBack}
              aria-label={portalOverlayOpen ? '返回应用' : '返回上一页'}
              title={portalOverlayOpen ? '关闭内嵌页面并返回' : '返回上一页'}
            >
              <ArrowLeft size={14} />
            </button>
          ) : null}
        </div>

        <nav className="studio-pill-nav" aria-label="主导航" ref={navRef}>
          <span
            className={slider.ready ? 'studio-pill-slider is-ready' : 'studio-pill-slider'}
            style={{ transform: `translateX(${slider.left}px)`, width: `${slider.width}px` }}
            aria-hidden="true"
          />
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon
            const active = activePrimaryNav === item.id
            return (
              <button
                key={item.id}
                type="button"
                className={
                  active ? 'nav-item studio-pill-item active' : 'nav-item studio-pill-item'
                }
                onClick={() => navigate(item.id)}
                aria-current={active ? 'page' : undefined}
              >
                <Icon size={13} />
                <span>{item.label}</span>
                {item.id === 'tasks' && openCount > 0 ? (
                  <span className="studio-pill-badge">{openCount}</span>
                ) : null}
              </button>
            )
          })}
        </nav>

        <div className="studio-topbar-right">
          <button
            type="button"
            className="sidebar-search-trigger studio-search-btn"
            onClick={() => setCommandOpen(true)}
            aria-label="全局搜索与命令"
            title="全局搜索与命令（Ctrl K）"
          >
            <Search size={13} />
            <span>搜索</span>
            <kbd>Ctrl K</kbd>
          </button>

          <button
            type="button"
            className={route === 'notices' ? 'studio-icon-btn active' : 'studio-icon-btn'}
            onClick={() => navigate('notices')}
            aria-label="通知收件箱"
            title={
              unreadNoticeCount > 0 ? `通知收件箱（${unreadNoticeCount} 条未读）` : '通知收件箱'
            }
          >
            <BellRing size={14} />
            {unreadNoticeCount > 0 ? (
              <span className="studio-icon-badge studio-unread-badge">
                {unreadNoticeCount > 99 ? '99+' : unreadNoticeCount}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            className={
              downloadsOpen
                ? 'studio-icon-btn studio-downloads-btn active'
                : activeDownloadCount > 0
                  ? 'studio-icon-btn studio-downloads-btn is-busy'
                  : 'studio-icon-btn studio-downloads-btn'
            }
            onClick={onToggleDownloads}
            aria-label="下载管理"
            aria-expanded={downloadsOpen}
            title={downloadsTooltip}
          >
            <Download size={14} />
            {activeDownloadCount > 0 ? (
              <span className="studio-icon-badge">{activeDownloadCount}</span>
            ) : failedDownloadCount > 0 ? (
              <span className="studio-status-dot danger" />
            ) : null}
          </button>

          <button
            type="button"
            className={
              syncBusy
                ? 'studio-icon-btn titlebar-status is-syncing'
                : 'studio-icon-btn titlebar-status'
            }
            onClick={onTopSyncClick}
            disabled={syncBusy}
            aria-label={syncButtonLabel}
            title={syncButtonTooltip}
          >
            <RefreshCw size={13} className={syncBusy ? 'spin' : undefined} />
            {/* 同步中用旋转图标表达状态，不再复用与未读通知相同的 6px 蓝点。 */}
            {syncBusy ? null : <span className={`studio-status-dot ${topbarSyncIndicator.tone}`} />}
          </button>

          <div className="titlebar-display-group" role="group" aria-label="外观与缩放">
            <button
              type="button"
              className={[
                'titlebar-theme-trigger',
                resolvedTheme === 'dark' ? 'is-dark' : 'is-light',
                themePopping ? 'is-popping' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={onQuickToggleThemeClick}
              aria-label={themeToggleLabel}
              title={themeToggleTitle}
            >
              <Sun size={13} className="titlebar-theme-icon sun" aria-hidden="true" />
              <Moon size={13} className="titlebar-theme-icon moon" aria-hidden="true" />
            </button>
            <span className="titlebar-display-sep" aria-hidden="true" />
            <TopbarZoomMenu
              uiZoom={data.settings.uiZoom}
              open={zoomMenuOpen}
              menuRef={zoomMenuRef}
              onToggleOpen={() => setZoomMenuOpen((open) => !open)}
              onSetUiZoom={handleSetUiZoom}
            />
          </div>

          <TopbarAccountMenu
            open={accountMenuOpen}
            menuRef={accountMenuRef}
            authenticated={accountAuthenticated}
            avatarUrl={data.chaoxing.avatarUrl}
            displayName={data.chaoxing.displayName}
            accountName={accountName}
            accountSchool={accountSchool}
            accountId={accountId}
            theme={data.settings.theme}
            accountBusy={accountBusy}
            onToggleOpen={() => setAccountMenuOpen((open) => !open)}
            onStartLogin={() => void handleStartLogin()}
            onLogout={() => void handleLogout()}
            onOpenDownloads={() => {
              setAccountMenuOpen(false)
              if (!downloadsOpen) onToggleDownloads()
            }}
            onOpenQuickStart={() => {
              setAccountMenuOpen(false)
              setQuickStartOpen(true)
            }}
            onOpenFeedback={() => {
              setAccountMenuOpen(false)
              setFeedbackOpen(true)
            }}
            onToggleTheme={handlePaletteTheme}
            onOpenExternalHome={() => {
              setAccountMenuOpen(false)
              void window.studynext.app.openExternal('https://i.chaoxing.com/base')
            }}
            secondaryAccounts={secondaryAccounts}
          />

          <button
            type="button"
            className={route === 'settings' ? 'studio-icon-btn active' : 'studio-icon-btn'}
            onClick={() => navigate('settings')}
            aria-label="设置"
            title="设置"
          >
            <SettingsIcon size={14} />
          </button>

          <span className="studio-topbar-sep" aria-hidden="true" />

          <div className="window-controls">
            <button
              type="button"
              className="window-control"
              aria-label="最小化"
              onClick={() => api.window.minimize()}
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="window-control"
              aria-label={maximized ? '还原窗口' : '最大化'}
              onClick={() => api.window.toggleMaximize()}
            >
              {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
            <button
              type="button"
              className="window-control close"
              aria-label="关闭"
              onClick={() => api.window.close()}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <span
          className={auroraActive ? 'topbar-sync-aurora is-active' : 'topbar-sync-aurora'}
          aria-hidden="true"
        />

        {syncBusy ? (
          <>
            <div className="studio-sync-progress-bar" role="status" aria-live="polite">
              <span className="studio-sync-progress-main">
                <RefreshCw size={12} className="spin" aria-hidden="true" />
                {syncPlatformBadge ? (
                  <span className="studio-sync-progress-step">{syncPlatformBadge}</span>
                ) : null}
                <span>{syncProgressMessage}</span>
                {syncProgressTotal > 0 ? (
                  <span className="studio-sync-progress-step">
                    {syncProgressCurrent}/{syncProgressTotal}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="studio-sync-progress-cancel"
                onClick={onCancelSyncClick}
                disabled={syncCancelling}
              >
                {syncCancelling ? '正在取消…' : '取消同步'}
              </button>
            </div>
          </>
        ) : null}
      </header>

      {updateState?.latestVersion &&
        (updateState.latestVersion !== dismissedUpdateVersion ||
          updateState.stage === 'installing') && (
          <AppUpdateBanner
            state={updateState}
            onDownload={handleDownloadUpdate}
            onCancel={handleCancelUpdateDownload}
            onInstall={handleInstallUpdate}
            onOpenRelease={handleOpenUpdateRelease}
            onDismiss={() => setDismissedUpdateVersion(updateState.latestVersion)}
          />
        )}

      {isWorkspaceReadOnly ? (
        <div className="readonly-workspace-banner" role="status" aria-live="polite">
          <div className="readonly-workspace-banner-main">
            <AlertTriangle size={14} aria-hidden="true" />
            <strong>只读历史工作区</strong>
            <span>
              当前仅可浏览历史数据，无法新建或修改任务、笔记、提醒与设置；登录学习通后将进入独立可写工作区。
            </span>
          </div>
          <button
            type="button"
            className="studio-strip-cta"
            onClick={() => void handleStartLogin()}
          >
            <LogIn size={12} /> 登录学习通
          </button>
        </div>
      ) : null}
    </>
  )
}
