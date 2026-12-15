import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type JSX,
  type SetStateAction
} from 'react'
import { X } from 'lucide-react'
import type {
  AppNotice,
  AppSettings,
  AppUpdateState,
  BootstrapData,
  ChaoxingSessionStatus,
  Course,
  CourseScoreOverviewDto,
  Exam,
  HomeworkDraftSummary,
  HomeworkStageResult,
  JwxtAuthState,
  JwxtOpenLoginOptions,
  JwxtSnapshot,
  JwxtStatus,
  Material,
  NavigateTarget,
  StudyPoint,
  SyncProgressEvent,
  SyncStatus,
  Task,
  TaskUpsertInput,
  UnipusSessionStatus
} from '@shared/types'
import { UI_ZOOM_MAX, UI_ZOOM_MIN, UI_ZOOM_STEP } from '@shared/constants'
import { addLocalDays, startOfLocalDay } from '@shared/domain'
import { hasIpcErrorCode } from '@shared/ipc-error'
import { isPlatformTask, isTaskActionable } from '@shared/task-state'
import { formatTaskCompletionWhisper, isDueBefore } from '@shared/today-delight'
import type { NoticeTaskDraft } from '@shared/notes'
import { resolveLastCompleteSyncAt, resolveTopbarSyncIndicator } from '@shared/sync-feedback'
import {
  SyncController,
  type ManualSyncResult,
  type SyncCoordinatorSnapshot,
  type SyncRunResult
} from '@shared/sync-controller'
import { useAccountMenu } from './hooks/useAccountMenu'
import { useActivitiesAndScores } from './hooks/useActivitiesAndScores'
import { usePortalAndDownloads } from './hooks/usePortalAndDownloads'
import { useStudyNotesWorkflow } from './hooks/useStudyNotesWorkflow'
import { useSyncScheduler } from './hooks/useSyncScheduler'
import { useJwxt } from './hooks/useJwxt'
import { AppMainView } from './app-shell/AppMainView'
import {
  AppModals,
  type HomeworkSubmissionSelection,
  type PortalStagedBanner,
  type TaskEditorState
} from './app-shell/AppModals'
import { AppTopbar } from './app-shell/AppTopbar'
import { handleCommandPaletteShortcut, hasOpenModal } from './components/modal-focus'
import type { PdfPreviewTarget } from './components/PdfPreviewModal'
import type { JwxtModalsProps } from './components/JwxtModals'
import type { JwxtConnectorActions } from './pages/settings/JwxtConnectorCard'
import type { ToastItem, ToastKind } from './components/ToastStack'
import {
  createBootstrapRefreshQueue,
  type IncrementalRefreshResult
} from '@shared/bootstrap-refresh'
import { errorMessage, relativeTime, reminderOffsetLabel } from './lib/format'
import { workspaceCapabilities, READ_ONLY_WORKSPACE_HINT } from './lib/workspace-capabilities'
import type { TasksHubView } from './pages/Tasks'
import type { CourseWorkspaceTab } from './pages/CourseWorkspace'

const ROUTE_TITLE: Record<NavigateTarget, string> = {
  dashboard: '今天',
  study: '课程',
  courses: '课程',
  tasks: '作业',
  exams: '作业',
  materials: '课程',
  records: '作业',
  notices: '通知',
  calendar: '今天',
  settings: '设置'
}

const UNIPUS_BUSY_WAIT_MESSAGE = '正在自动识别 U校园 登录，请稍候，无需重复点击。'

/** 教务会话态 → 账号菜单胶囊：已配置但从未登录时是平静的「未登录」，而不是「已过期」。 */
function jwxtSecondaryStatus(authState: JwxtAuthState): 'connected' | 'expired' | 'idle' {
  if (authState === 'authenticated') return 'connected'
  if (authState === 'expired') return 'expired'
  return 'idle'
}

interface FocusableActivityLike {
  id?: string | undefined
  externalId?: string | undefined
  activeId?: string | undefined
  courseKey: string
  title?: string | undefined
  startAt?: string | null | undefined
}

function snapshotIdentity(snapshot: BootstrapData | null): string | null {
  if (!snapshot) return null
  const workspaceId = snapshot.appInfo.workspace.id
  const accountId = snapshot.appInfo.workspace.accountId ?? ''
  const studentId = snapshot.chaoxing.studentId ?? ''
  if (!workspaceId && !accountId && !studentId) return null
  return `${workspaceId}|${accountId}|${studentId}`
}

export default function App(): JSX.Element {
  const [data, setDataState] = useState<BootstrapData | null>(null)
  const dataRevisionRef = useRef(0)
  const setData = useCallback<Dispatch<SetStateAction<BootstrapData | null>>>((updater) => {
    dataRevisionRef.current += 1
    setDataState(updater)
  }, [])
  const [loading, setLoading] = useState(true)
  const [fatal, setFatal] = useState<string | null>(null)
  const [route, setRoute] = useState<NavigateTarget>('dashboard')
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const [submissionModal, setSubmissionModal] = useState<HomeworkSubmissionSelection | null>(null)
  const [portalStagedBanner, setPortalStagedBanner] = useState<PortalStagedBanner | null>(null)
  const [editor, setEditor] = useState<TaskEditorState | null>(null)
  const [confirmTask, setConfirmTask] = useState<Task | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null)
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null)
  const [autoSyncError, setAutoSyncError] = useState<string | null>(null)
  const [syncSnapshot, setSyncSnapshot] = useState<SyncCoordinatorSnapshot>({
    isSyncing: false,
    activeKind: null,
    progress: null,
    cancelling: false
  })
  const [maximized, setMaximized] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [quickStartOpen, setQuickStartOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [pdfPreviewTarget, setPdfPreviewTarget] = useState<PdfPreviewTarget | null>(null)
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false)
  const [courseFocusId, setCourseFocusId] = useState<string | null>(null)
  const [courseFocusTab, setCourseFocusTab] = useState<CourseWorkspaceTab | null>(null)
  const [courseFocusNoteId, setCourseFocusNoteId] = useState<string | null>(null)
  const [courseFocusMaterialId, setCourseFocusMaterialId] = useState<string | null>(null)
  const [courseFocusActivityId, setCourseFocusActivityId] = useState<string | null>(null)
  const [materialFocusCourseId, setMaterialFocusCourseId] = useState<string | null>(null)
  const [materialDownloadsOpen, setMaterialDownloadsOpen] = useState(false)
  // 统一下载管理：全局弹窗（任何页面可用）与 Portal 内置抽屉（原生视图下不被遮挡）。
  const [globalDownloadsOpen, setGlobalDownloadsOpen] = useState(false)
  const [portalDownloadsOpen, setPortalDownloadsOpen] = useState(false)
  const [taskFocusCourseId, setTaskFocusCourseId] = useState<string | null>(null)
  const [focusedExamId, setFocusedExamId] = useState<string | null>(null)
  const [focusedNoticeId, setFocusedNoticeId] = useState<string | null>(null)
  const [studyCourseId, setStudyCourseId] = useState<string | null>(null)
  const [studyFocusCourseId, setStudyFocusCourseId] = useState<string | null>(null)
  const [studyFocusChapterId, setStudyFocusChapterId] = useState<string | null>(null)
  const [noticeFocusCourseName, setNoticeFocusCourseName] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [unipusProgress, setUnipusProgress] = useState<SyncProgressEvent | null>(null)
  const [unipusSyncing, setUnipusSyncing] = useState(false)
  const [unipusCancelling, setUnipusCancelling] = useState(false)
  const [unipusLoginOpen, setUnipusLoginOpen] = useState(false)
  const [unipusLoginOpening, setUnipusLoginOpening] = useState(false)
  const [unipusLoginBusy, setUnipusLoginBusy] = useState(false)
  const [unipusLoginError, setUnipusLoginError] = useState<string | null>(null)
  const [unipusLogoutOpen, setUnipusLogoutOpen] = useState(false)
  const [unipusLogoutBusy, setUnipusLogoutBusy] = useState(false)
  // 低噪：U校园 过期提示只在「今天」页出现一次，用户可本次会话内忽略。
  const [unipusExpiredDismissed, setUnipusExpiredDismissed] = useState(false)
  const unipusBusyRef = useRef(false)
  const unipusLoginOpenRef = useRef(unipusLoginOpen)

  const courseViewRef = useRef<{ courseId: string | null; tab: CourseWorkspaceTab }>({
    courseId: null,
    tab: 'chapters'
  })
  const taskViewRef = useRef<TasksHubView>('list')
  const [restoredTaskView, setRestoredTaskView] = useState<TasksHubView | null>(null)
  const [focusUnipusSettings, setFocusUnipusSettings] = useState(false)
  const [focusJwxtSettings, setFocusJwxtSettings] = useState(false)
  const onCourseViewChange = useCallback((courseId: string | null, tab: CourseWorkspaceTab) => {
    courseViewRef.current = { courseId, tab }
  }, [])
  const onTaskViewChange = useCallback((view: TasksHubView) => {
    taskViewRef.current = view
  }, [])
  const routeHistoryRef = useRef<
    Array<{
      route: NavigateTarget
      scrollTop: number
      course: typeof courseViewRef.current
      taskView: TasksHubView
    }>
  >([])
  const mainScrollRef = useRef<HTMLDivElement | null>(null)
  const scrollPositionsRef = useRef<Partial<Record<NavigateTarget, number>>>({})
  const zoomMenuRef = useRef<HTMLDivElement | null>(null)
  const toastSeq = useRef(0)
  const toastTimers = useRef<number[]>([])
  const dataRef = useRef<BootstrapData | null>(null)
  const commandOpenRef = useRef(commandOpen)
  const routeRef = useRef<NavigateTarget>(route)
  const syncSuspendUntilRef = useRef(0)
  const pendingMissingFocusRef = useRef<string | null>(null)
  const verificationTimers = useRef<number[]>([])
  const syncControllerRef = useRef<SyncController | null>(null)
  const incrementalRefreshInFlightRef = useRef(false)
  const incrementalRefreshQueuedRef = useRef(false)
  const api = window.studynext

  useEffect(() => {
    dataRef.current = data
  }, [data])

  useEffect(() => {
    commandOpenRef.current = commandOpen
  }, [commandOpen])

  useEffect(() => {
    unipusLoginOpenRef.current = unipusLoginOpen
  }, [unipusLoginOpen])

  // 会话恢复有效后重置忽略状态：下一次过期仍会提醒一次。
  const unipusAuthState = data?.unipus.authState
  useEffect(() => {
    if (unipusAuthState !== 'authenticated') return
    setUnipusExpiredDismissed(false)
  }, [unipusAuthState])

  const dismissToast = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }, [])

  const notify = useCallback((kind: ToastKind, message: string): void => {
    const id = ++toastSeq.current
    setToasts((current) => [...current.slice(-3), { id, kind, message }])
    const timer = window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
    }, 5000)
    toastTimers.current.push(timer)
  }, [])

  const handleCheckUpdate = (): void => {
    void api.app.update.check().catch((error: unknown) => notify('error', errorMessage(error)))
  }
  const handleDownloadUpdate = (): void => {
    setDismissedUpdateVersion(null)
    void api.app.update
      .download()
      .then((next) => {
        if (next.stage === 'error') notify('error', next.message)
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }
  const handleCancelUpdateDownload = (): void => {
    void api.app.update.cancel().catch((error: unknown) => notify('error', errorMessage(error)))
  }
  const handleInstallUpdate = (): void => {
    void api.app.update
      .installAndRestart()
      .then((result) => {
        if (!result.ok) notify('error', result.message)
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }
  const handleOpenUpdateRelease = (): void => {
    if (!updateState?.releaseUrl) return
    void api.app
      .openExternal(updateState.releaseUrl)
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }

  const openNewTaskEditor = useCallback(
    (options?: {
      defaultCourseId?: string | null
      initialDraft?: NoticeTaskDraft | null
    }): void => {
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，请先登录学习通进入独立工作区后再新建任务。')
        return
      }
      setEditor({
        task: null,
        ...(options?.defaultCourseId !== undefined
          ? { defaultCourseId: options.defaultCourseId }
          : {}),
        ...(options?.initialDraft !== undefined ? { initialDraft: options.initialDraft } : {})
      })
    },
    [notify]
  )

  useEffect(() => {
    const timers = toastTimers.current
    const verTimers = verificationTimers.current
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
      for (const timer of verTimers) window.clearTimeout(timer)
    }
  }, [])

  const refreshBootstrap = useCallback(async (): Promise<BootstrapData> => {
    const requestRevision = ++dataRevisionRef.current
    const next = await api.bootstrap()
    // 只有在此期间没有更新的快照或本地修改发生时才覆盖，防止慢请求回卷界面状态。
    if (requestRevision === dataRevisionRef.current) {
      setDataState(next)
    }
    return next
  }, [api])

  const refreshBootstrapIncremental = useCallback(async (): Promise<IncrementalRefreshResult> => {
    const startRevision = dataRevisionRef.current
    const startIdentity = snapshotIdentity(dataRef.current)
    try {
      const next = await api.bootstrap()
      // 切号后不能提交旧工作区快照，也不能为旧工作区安排重试。
      if (
        snapshotIdentity(dataRef.current) !== startIdentity ||
        (startIdentity !== null && snapshotIdentity(next) !== startIdentity)
      )
        return 'failed'
      // 本地修改或正式刷新使中间快照过时；允许同工作区的通知重试。
      if (startRevision !== dataRevisionRef.current) return 'discarded'
      dataRevisionRef.current += 1
      setDataState(next)
      return 'applied'
    } catch {
      return 'failed'
    }
  }, [api])

  const handleBeforePortalOpen = useCallback(async (): Promise<void> => {
    syncSuspendUntilRef.current = Date.now() + 60_000
    await syncControllerRef.current?.cancelForPortalOpen()
  }, [])

  const invalidateChapterResourceIntentRef = useRef<() => void>(() => {})
  // 打开或关闭 PDF 预览都会作废在途的章节附件请求，避免慢请求随后覆盖当前界面。
  const openPdfPreviewTarget = useCallback((target: PdfPreviewTarget | null): void => {
    invalidateChapterResourceIntentRef.current()
    setPdfPreviewTarget(target)
  }, [])

  const portal = usePortalAndDownloads({
    api,
    dataRef,
    notify,
    onBeforePortalOpen: handleBeforePortalOpen,
    onCloseTaskDetail: () => setSelectedTaskId(null),
    onOpenPdfPreview: openPdfPreviewTarget
  })
  useEffect(() => {
    invalidateChapterResourceIntentRef.current = portal.invalidateChapterResourceIntent
  }, [portal.invalidateChapterResourceIntent])
  // 离开当前路由时同样作废在途的章节附件预览请求。
  useEffect(() => {
    invalidateChapterResourceIntentRef.current()
  }, [route])
  const {
    setPortalLaunch,
    portalOverlayOpen,
    setPortalOverlayOpen,
    portalOverlayOpenRef,
    lastOpenedTaskRef,
    closePortal,
    openPortal
  } = portal

  const handleChaoxingSync = useCallback(
    (force = true, options?: { silent?: boolean }): Promise<ManualSyncResult> =>
      syncControllerRef.current!.runManualSync(force, options),
    []
  )
  const handleInitialSyncRequested = useCallback((): void => {
    void handleChaoxingSync(false, { silent: false }).catch(() => undefined)
  }, [handleChaoxingSync])
  const handleTaskRefreshed = useCallback(
    (task: Task): void => {
      setData((current) =>
        current
          ? { ...current, tasks: current.tasks.map((item) => (item.id === task.id ? task : item)) }
          : current
      )
    },
    [setData]
  )

  const account = useAccountMenu({
    api,
    data,
    setData,
    commandOpen,
    setAutoSyncError,
    refreshBootstrap,
    openPortal,
    notify,
    onInitialSyncRequested: handleInitialSyncRequested
  })
  const {
    accountMenuOpen,
    setAccountMenuOpen,
    accountBusyRef,
    loginDialogOpen,
    loginDialogOpenRef,
    handleStartLogin
  } = account

  const applyCourseScore = useCallback(
    (courseId: string, overview: CourseScoreOverviewDto): void => {
      setData((current) => {
        if (!current?.courses.some((course) => course.id === courseId)) return current
        const cached = current.scoreOverviews[courseId]
        if (
          cached &&
          (cached.checkedAt > overview.checkedAt ||
            (cached.availability !== 'unavailable' && overview.availability === 'unavailable'))
        ) {
          return current
        }
        return { ...current, scoreOverviews: { ...current.scoreOverviews, [courseId]: overview } }
      })
    },
    [setData]
  )
  const activities = useActivitiesAndScores({
    api,
    notify,
    onCourseScoreUpdated: applyCourseScore,
    initialScoreOverviews: data?.scoreOverviews
  })

  const applyUnipusStatus = useCallback(
    (status: UnipusSessionStatus): void => {
      setData((previous) => (previous ? { ...previous, unipus: status } : previous))
    },
    [setData]
  )

  const handleUnipusSync = useCallback(
    async (force = true): Promise<void> => {
      if (unipusBusyRef.current) return
      unipusBusyRef.current = true
      setUnipusSyncing(true)
      try {
        const status = await api.unipus.sync({ force })
        applyUnipusStatus(status)
        await refreshBootstrap()
        if (status.authState !== 'authenticated') {
          notify('info', status.message || 'U校园 登录已失效，请重新登录')
        } else if (status.lastOutcome === 'failure') {
          notify('error', status.warnings[0] ?? status.message)
        } else if (status.lastOutcome === 'partial') {
          notify('info', status.warnings[0] ?? status.message)
        } else {
          notify('success', status.message)
        }
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        unipusBusyRef.current = false
        setUnipusSyncing(false)
        setUnipusProgress(null)
      }
    },
    [api, applyUnipusStatus, notify, refreshBootstrap]
  )

  const handleUnipusCancel = useCallback((): void => {
    setUnipusCancelling(true)
    void api.unipus
      .cancel()
      .then((status) => {
        applyUnipusStatus(status)
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
      .finally(() => setUnipusCancelling(false))
  }, [api, applyUnipusStatus, notify])

  const handleUnipusCheck = useCallback(async (): Promise<void> => {
    try {
      const status = await api.unipus.check()
      applyUnipusStatus(status)
      notify(
        status.authState === 'authenticated' ? 'success' : 'info',
        status.authState === 'authenticated'
          ? `已确认 U校园 登录态${status.displayName ? `：${status.displayName}` : ''}`
          : status.message
      )
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }, [api, applyUnipusStatus, notify])

  const openUnipusLoginWindow = useCallback((): void => {
    setUnipusLoginOpening(true)
    setUnipusLoginError(null)
    void api.unipus
      .openLogin()
      .catch((error: unknown) => setUnipusLoginError(errorMessage(error)))
      .finally(() => setUnipusLoginOpening(false))
  }, [api])

  const handleStartUnipusLogin = useCallback((): void => {
    setAccountMenuOpen(false)
    setUnipusLoginError(null)
    setUnipusLoginOpen(true)
    openUnipusLoginWindow()
  }, [openUnipusLoginWindow, setAccountMenuOpen])

  const finishUnipusLogin = useCallback(
    (status: UnipusSessionStatus): void => {
      setUnipusLoginOpen(false)
      setUnipusLoginError(null)
      void refreshBootstrap().catch((error: unknown) => notify('error', errorMessage(error)))
      if (status.syncState === 'success') {
        notify('success', 'U校园 登录成功，已完成首次同步')
      } else {
        const kind =
          status.syncState === 'failure' && status.lastOutcome !== 'cancelled' ? 'error' : 'info'
        notify(kind, `U校园 登录成功。${status.message}`)
      }
    },
    [notify, refreshBootstrap]
  )

  const handleUnipusCompleteLogin = useCallback(async (): Promise<void> => {
    if (unipusLoginBusy) return
    setUnipusLoginBusy(true)
    setUnipusLoginError(null)
    try {
      const result = await api.unipus.completeWebLogin()
      applyUnipusStatus(result.status)
      if (!result.accountBound || result.status.authState !== 'authenticated') {
        setUnipusLoginError(result.status.message || '未能确认 U校园 账号身份，请重试。')
        return
      }
      finishUnipusLogin(result.status)
    } catch (error) {
      // 自动识别进行中（或刚完成）时主进程返回忙碌态：给出等待提示，由登录识别事件收尾。
      if (hasIpcErrorCode(error, 'UNIPUS_BUSY')) {
        notify('info', UNIPUS_BUSY_WAIT_MESSAGE)
        return
      }
      setUnipusLoginError(errorMessage(error))
    } finally {
      setUnipusLoginBusy(false)
    }
  }, [api, applyUnipusStatus, finishUnipusLogin, notify, unipusLoginBusy])

  useEffect(() => {
    return api.unipus?.onLoginDetected?.((event) => {
      applyUnipusStatus(event.status)
      if (event.source === 'view') {
        setUnipusExpiredDismissed(false)
        return
      }
      if (event.outcome === 'authenticated') {
        setUnipusLoginOpen(false)
        setUnipusLoginError(null)
        setUnipusExpiredDismissed(false)
        void refreshBootstrap().catch(() => undefined)
        notify(
          'success',
          event.status.lastOutcome === 'success'
            ? '已自动识别 U校园 登录并完成同步'
            : '已自动识别 U校园 登录'
        )
        return
      }
      const message = event.error || event.status.message || 'U校园 登录识别失败'
      if (unipusLoginOpenRef.current) setUnipusLoginError(message)
      notify('error', message)
    })
  }, [api, applyUnipusStatus, notify, refreshBootstrap])

  const handleUnipusLogoutConfirm = useCallback(
    async (options: { clearLocalData: boolean }): Promise<void> => {
      setUnipusLogoutBusy(true)
      try {
        const result = await api.unipus.logout({ clearLocalData: options.clearLocalData })
        applyUnipusStatus(result.status)
        setUnipusLogoutOpen(false)
        await refreshBootstrap()
        notify(
          'success',
          result.clearedLocalData ? '已退出 U校园 登录并清理本地缓存' : '已退出 U校园 登录'
        )
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setUnipusLogoutBusy(false)
      }
    },
    [api, applyUnipusStatus, notify, refreshBootstrap]
  )

  const handleOpenUnipusLogout = useCallback((): void => {
    setAccountMenuOpen(false)
    setUnipusLogoutOpen(true)
  }, [setAccountMenuOpen])

  const handleOpenUnipusPortal = useCallback((): void => {
    setAccountMenuOpen(false)
    openPortal('entry-unipus-home')
  }, [openPortal, setAccountMenuOpen])

  useEffect(() => {
    return api.unipus.onSyncProgress((event) => {
      setUnipusProgress(event.phase === 'done' || event.phase === 'failed' ? null : event)
    })
  }, [api])

  useEffect(() => {
    const refresh = createBootstrapRefreshQueue(refreshBootstrapIncremental, () =>
      snapshotIdentity(dataRef.current)
    )
    const unsubscribe = api.unipus.onSyncDataUpdated(refresh.request)
    const unsubscribeNotes = api.notes.onUpdated(refresh.request)
    return () => {
      refresh.dispose()
      unsubscribe()
      unsubscribeNotes()
    }
  }, [api, refreshBootstrapIncremental])

  useEffect(() => {
    routeRef.current = route
    setAccountMenuOpen(false)
    const frame = window.requestAnimationFrame(() => {
      if (!mainScrollRef.current) return
      mainScrollRef.current.scrollTop = scrollPositionsRef.current[route] ?? 0
    })
    return () => window.cancelAnimationFrame(frame)
  }, [route, setAccountMenuOpen])

  const navigate = useCallback(
    (target: NavigateTarget): void => {
      closePortal()
      const current = routeRef.current
      if (current && current !== target) {
        scrollPositionsRef.current[current] = mainScrollRef.current?.scrollTop ?? 0
        routeHistoryRef.current = [
          ...routeHistoryRef.current.slice(-19),
          {
            route: current,
            scrollTop: scrollPositionsRef.current[current] ?? 0,
            course: courseViewRef.current,
            taskView: taskViewRef.current
          }
        ]
        setCanGoBack(true)
      }
      routeRef.current = target
      setRoute(target)
      setPortalLaunch(null)
      setRestoredTaskView(null)
    },
    [closePortal, setPortalLaunch]
  )

  const goBack = useCallback((): void => {
    if (portalOverlayOpenRef.current) {
      closePortal()
      return
    }
    const previous = routeHistoryRef.current.pop()
    if (!previous) return
    scrollPositionsRef.current[routeRef.current] = mainScrollRef.current?.scrollTop ?? 0
    routeRef.current = previous.route
    scrollPositionsRef.current[previous.route] = previous.scrollTop
    setRoute(previous.route)
    setCanGoBack(routeHistoryRef.current.length > 0)
    setPortalLaunch(null)
    if (
      previous.route === 'courses' ||
      previous.route === 'study' ||
      previous.route === 'materials'
    ) {
      setStudyCourseId(previous.course.courseId)
      setCourseFocusTab(previous.course.tab)
    }
    setRestoredTaskView(previous.taskView)
  }, [closePortal, portalOverlayOpenRef, setPortalLaunch])

  const zoomTargetRef = useRef<number | null>(null)
  const zoomWriteRef = useRef(Promise.resolve())
  const applyUiZoom = useCallback(
    (update: (current: number) => number): void => {
      if (!workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canWriteSettings) return
      const current = zoomTargetRef.current ?? dataRef.current?.settings.uiZoom ?? 1
      const next = Math.min(
        UI_ZOOM_MAX,
        Math.max(UI_ZOOM_MIN, Math.round(update(current) * 100) / 100)
      )
      if (next === current) return
      zoomTargetRef.current = next
      const write = zoomWriteRef.current
        .then(async () => {
          if (zoomTargetRef.current !== next) return
          const updated = await api.settings.update({ uiZoom: next })
          setData((snapshot) =>
            snapshot
              ? { ...snapshot, settings: { ...snapshot.settings, uiZoom: updated.uiZoom } }
              : snapshot
          )
        })
        .catch((error: unknown) => notify('error', errorMessage(error)))
        .finally(() => {
          if (zoomWriteRef.current === write) zoomTargetRef.current = null
        })
      zoomWriteRef.current = write
    },
    [api.settings, notify, setData]
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (handleCommandPaletteShortcut(event, () => setCommandOpen((open) => !open))) return
      const target = event.target as HTMLElement | null
      const inEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable)
      if (
        (event.key === '?' || (event.key === '/' && event.shiftKey)) &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !inEditable &&
        !hasOpenModal() &&
        !commandOpenRef.current
      ) {
        event.preventDefault()
        setShortcutsOpen(true)
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (!event.shiftKey && !inEditable && !hasOpenModal()) {
          if (event.key === '1') {
            event.preventDefault()
            navigate('dashboard')
            return
          }
          if (event.key === '2') {
            event.preventDefault()
            navigate('courses')
            return
          }
          if (event.key === '3') {
            event.preventDefault()
            navigate('tasks')
            return
          }
          if (event.key.toLowerCase() === 'n') {
            event.preventDefault()
            openNewTaskEditor()
            return
          }
        }
        if (event.key === '=' || event.key === '+' || event.code === 'NumpadAdd') {
          event.preventDefault()
          applyUiZoom((current) => current + UI_ZOOM_STEP)
        } else if (event.key === '-' || event.code === 'NumpadSubtract') {
          event.preventDefault()
          applyUiZoom((current) => current - UI_ZOOM_STEP)
        } else if (!event.shiftKey && event.key === '0') {
          event.preventDefault()
          applyUiZoom(() => 1)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [applyUiZoom, navigate, openNewTaskEditor])

  useEffect(() => {
    if (!zoomMenuOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(event.target as Node)) {
        setZoomMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || hasOpenModal() || commandOpen) return
      event.preventDefault()
      event.stopPropagation()
      setZoomMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [zoomMenuOpen, commandOpen])

  if (!syncControllerRef.current) {
    syncControllerRef.current = new SyncController({
      api: {
        check: (operationId?: string) => api.chaoxing.check(operationId),
        sync: (force?: boolean, operationId?: string) => api.chaoxing.sync(force, operationId),
        retryCourse: (courseId: string, operationId?: string) =>
          api.chaoxing.retryCourse(courseId, operationId),
        cancel: (operationId?: string) => api.chaoxing.cancel(operationId)
      },
      getData: () => dataRef.current,
      setChaoxingStatus: (status) => {
        setData((previous) => (previous ? { ...previous, chaoxing: status } : previous))
      },
      refreshBootstrap,
      setAutoSyncError,
      notify,
      errorMessage,
      canRunAutoSync: () => {
        const snapshot = dataRef.current
        return (
          Boolean(snapshot) &&
          !accountBusyRef.current &&
          !snapshot?.chaoxing.userDisconnected &&
          snapshot?.chaoxing.authState === 'authenticated' &&
          !portalOverlayOpenRef.current &&
          !loginDialogOpenRef.current &&
          document.visibilityState === 'visible' &&
          Date.now() >= syncSuspendUntilRef.current
        )
      },
      getRecentOpenedTask: () => lastOpenedTaskRef.current,
      delay: (ms: number) =>
        new Promise((resolve) => {
          const timer = window.setTimeout(resolve, ms)
          verificationTimers.current.push(timer)
        }),
      onStateChange: setSyncSnapshot
    })
  }

  useEffect(() => {
    return api.chaoxing.onSyncProgress((event) => {
      syncControllerRef.current?.handleProgressEvent(event)
    })
  }, [api])

  // 同步中途的切片落库信号：静默刷新 bootstrap（不动 loading，界面不闪骨架屏）。
  // 单飞 + 尾随合并：任何时刻最多一个 bootstrap() 在途，期间的信号合并成一次补刷；
  // 中间刷新的瞬时错误静默忽略，最终同步完成仍会走原有的正式刷新。
  useEffect(() => {
    let mounted = true
    const runCoalescedRefresh = (): void => {
      if (incrementalRefreshInFlightRef.current) {
        incrementalRefreshQueuedRef.current = true
        return
      }
      incrementalRefreshInFlightRef.current = true
      void refreshBootstrapIncremental()
        .catch(() => undefined)
        .finally(() => {
          incrementalRefreshInFlightRef.current = false
          if (!mounted || !incrementalRefreshQueuedRef.current) return
          incrementalRefreshQueuedRef.current = false
          runCoalescedRefresh()
        })
    }
    // 旧版 preload 或最小测试 mock 可能没有该订阅：可选链保证不会崩。
    const unsubscribe = api.chaoxing.onSyncDataUpdated?.(() => {
      runCoalescedRefresh()
    })
    return () => {
      mounted = false
      unsubscribe?.()
    }
  }, [api, refreshBootstrapIncremental])

  useEffect(() => {
    return api.chaoxing.onAvatarUpdated((event) => {
      setData((previous) => {
        if (!previous || previous.chaoxing.studentId !== event.uid) return previous
        return {
          ...previous,
          chaoxing: { ...previous.chaoxing, avatarUrl: event.avatarUrl }
        }
      })
    })
  }, [api, setData])

  const runAutoSync = useCallback(
    (reason: 'startup' | 'interval' | 'resume'): Promise<boolean> =>
      syncControllerRef.current!.runAutoSync(reason),
    []
  )

  useSyncScheduler({
    enabled: Boolean(data) && (data?.settings.autoRefreshMinutes ?? 0) > 0,
    intervalMinutes: data?.settings.autoRefreshMinutes ?? 0,
    getLastSyncAt: () => dataRef.current?.chaoxing.lastSyncAt ?? null,
    canRun: () => {
      const snapshot = dataRef.current
      return (
        Boolean(snapshot) &&
        !accountBusyRef.current &&
        !snapshot?.chaoxing.userDisconnected &&
        snapshot?.chaoxing.authState === 'authenticated' &&
        !portalOverlayOpen &&
        !loginDialogOpenRef.current &&
        document.visibilityState === 'visible' &&
        !(syncControllerRef.current?.isBusy() ?? false) &&
        Date.now() >= syncSuspendUntilRef.current
      )
    },
    run: runAutoSync
  })

  // U校园 后台自动刷新：与学习通完全独立，不受当前平台视图影响；
  // 会话过期或被踢下线后立即停止，直到用户重新登录。
  useSyncScheduler({
    enabled:
      Boolean(data) &&
      (data?.settings.unipusAutoSyncEnabled ?? false) &&
      (data?.settings.autoRefreshMinutes ?? 0) > 0 &&
      data?.appInfo.workspace.mode !== 'readonly' &&
      data?.unipus.authState === 'authenticated' &&
      !(data?.unipus.userDisconnected ?? true),
    intervalMinutes: data?.settings.autoRefreshMinutes ?? 0,
    getLastSyncAt: () => dataRef.current?.unipus.lastSyncAt ?? null,
    canRun: () => {
      const snapshot = dataRef.current
      return (
        snapshot?.settings.unipusAutoSyncEnabled === true &&
        !unipusBusyRef.current &&
        !unipusLoginOpenRef.current &&
        snapshot?.unipus.authState === 'authenticated' &&
        !snapshot?.unipus.userDisconnected &&
        document.visibilityState === 'visible'
      )
    },
    run: async (): Promise<boolean> => {
      const snapshot = dataRef.current
      if (
        !snapshot ||
        snapshot.unipus.authState !== 'authenticated' ||
        snapshot.unipus.userDisconnected
      ) {
        return false
      }
      unipusBusyRef.current = true
      try {
        const status = await api.unipus.sync({ reason: 'auto' })
        applyUnipusStatus(status)
        void refreshBootstrapIncremental().catch(() => undefined)
        return status.authState === 'authenticated'
      } catch {
        return false
      } finally {
        unipusBusyRef.current = false
      }
    }
  })

  useEffect(() => {
    let alive = true
    void api
      .bootstrap()
      .then((next) => {
        if (!alive) return
        setData(next)
        setLoading(false)
        // 启动竞态：主进程在窗口就绪后异步恢复 U校园 持久会话（unipus.checkAuth()），
        // bootstrap() 可能先返回待检查状态。复用主进程的会话检查，
        // 以便顶栏、设置页和自动同步调度及时收到验证结果。
        if (
          next.unipus.accountBound &&
          !next.unipus.userDisconnected &&
          next.unipus.authState !== 'authenticated'
        ) {
          const pending = api.unipus?.check?.()
          if (pending) {
            void pending
              .then((status) => {
                if (!alive) return
                applyUnipusStatus(status)
              })
              .catch(() => undefined)
          }
        }
      })
      .catch((error: unknown) => {
        if (!alive) return
        setFatal(errorMessage(error))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [api, applyUnipusStatus, setData])

  useEffect(() => {
    let useInitialState = true
    const unsubscribe = api.app.update.onState((next) => {
      useInitialState = false
      setUpdateState(next)
    })
    void api.app.update
      .state()
      .then((initial) => {
        if (useInitialState) setUpdateState(initial)
      })
      .catch(() => undefined)
    return () => {
      useInitialState = false
      unsubscribe()
    }
  }, [api])

  useEffect(() => {
    const unsubNavigate = api.app.onNavigate((target) => {
      setRoute(target)
      setPortalLaunch(null)
    })
    const unsubReminder = api.app.onReminder((event) => {
      notify('info', `DDL 提醒：${event.taskTitle}（${reminderOffsetLabel(event.offsetMinutes)}）`)
    })
    const unsubFocus = api.app.onFocusTask((taskId) => {
      setRoute('tasks')
      setSelectedTaskId(taskId)
      pendingMissingFocusRef.current = taskId
    })
    const unsubMaximized = api.window.onMaximized((event) => setMaximized(event.maximized))
    void api.window
      .isMaximized()
      .then(setMaximized)
      .catch(() => undefined)
    // Tell main the listeners are live. A notification can arrive before
    // React has mounted its subscriptions; main keeps the task ID pending
    // until this handshake instead of sending it into the void.
    api.app.rendererReady()
    return () => {
      unsubNavigate()
      unsubReminder()
      unsubFocus()
      unsubMaximized()
    }
  }, [api, notify, setPortalLaunch])

  useEffect(() => {
    const taskId = pendingMissingFocusRef.current
    if (!taskId || !data) return
    if (data.tasks.some((task) => task.id === taskId)) {
      pendingMissingFocusRef.current = null
      return
    }
    pendingMissingFocusRef.current = null
    setSelectedTaskId(null)
    notify('info', '这条提醒对应的任务已删除或不存在')
  }, [data, selectedTaskId, notify])

  useEffect(() => {
    return api.portal.onSubmitDetected((event) => {
      setPortalStagedBanner(null)
      void syncControllerRef.current?.handleSubmitDetected(event)
    })
  }, [api])

  useEffect(() => {
    if (portalOverlayOpen) {
      // 内嵌官方页面使用原生 WebContentsView，DOM 弹窗会被遮挡：统一切到 Portal 内置抽屉。
      setGlobalDownloadsOpen(false)
      return
    }
    setPortalStagedBanner(null)
    setPortalDownloadsOpen(false)
  }, [portalOverlayOpen])

  const toggleDownloadManager = useCallback((): void => {
    if (portalOverlayOpen) {
      setPortalDownloadsOpen((open) => !open)
      return
    }
    setGlobalDownloadsOpen((open) => !open)
  }, [portalOverlayOpen])

  const theme = data?.settings.theme
  // 顶栏「显示」胶囊需要知道当前**实际生效**的明暗（跟随系统时要实时反映系统偏好），
  // 这样一键翻转才能保证每次点击都有可见变化，不会出现 dark → system(dark) 的失灵感。
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light'
  )
  useEffect(() => {
    if (!theme) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => {
      const resolved = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
      document.documentElement.dataset.theme = resolved
      setResolvedTheme(resolved)
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  useEffect(() => {
    if (!selectedTaskId || !data) return
    if (!data.tasks.some((task) => task.id === selectedTaskId)) setSelectedTaskId(null)
  }, [data, selectedTaskId])

  const notes = useStudyNotesWorkflow({
    api,
    dataRef,
    setData,
    studyCourseId,
    notify,
    onFocusNote: (targetCourseId, noteId) => {
      if (targetCourseId) {
        setStudyCourseId(targetCourseId)
        setCourseFocusId(targetCourseId)
      }
      setCourseFocusTab('notes')
      setCourseFocusNoteId(noteId)
      setSelectedTaskId(null)
      navigate('courses')
    },
    onOpenNoticeTaskEditor: (draft) => {
      openNewTaskEditor({ defaultCourseId: draft.courseId, initialDraft: draft })
    }
  })

  const handleToggleTask = async (task: Task): Promise<void> => {
    if (!workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canEditTask) return
    if (isPlatformTask(task)) {
      notify('info', '平台任务的完成状态由官方同步，本地不能直接勾选。')
      return
    }
    try {
      const updated = await api.tasks.setCompleted(task.id, task.status !== 'done')
      setData((current) =>
        current
          ? {
              ...current,
              tasks: current.tasks.map((item) => (item.id === updated.id ? updated : item))
            }
          : current
      )
      const now = new Date()
      const tomorrowStartMs = startOfLocalDay(addLocalDays(now, 1)).getTime()
      const remainingTodayCount = (dataRef.current?.tasks ?? []).filter((item) => {
        const candidate = item.id === updated.id ? updated : item
        return isTaskActionable(candidate) && isDueBefore(candidate.dueAt, tomorrowStartMs)
      }).length
      notify(
        'success',
        updated.status === 'done'
          ? formatTaskCompletionWhisper(updated, remainingTodayCount, now)
          : '任务已恢复为待完成'
      )
      void refreshBootstrap().catch(() => undefined)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleArchiveTask = async (task: Task, archived: boolean): Promise<void> => {
    if (!workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canEditTask) return
    try {
      const updated = await api.tasks.setArchived(task.id, archived)
      setData((current) =>
        current
          ? {
              ...current,
              tasks: current.tasks.map((item) => (item.id === updated.id ? updated : item))
            }
          : current
      )
      notify(
        archived ? 'info' : 'success',
        archived
          ? '已移出待交并归档（保留“未提交”记录，可在「作业 → 已截止归档」随时恢复）'
          : '已恢复到待交清单'
      )
      void refreshBootstrap().catch(() => undefined)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleSaveTask = async (input: TaskUpsertInput): Promise<void> => {
    if (!editor || !workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canEditTask)
      return
    try {
      const saved = editor.task
        ? await api.tasks.update(editor.task.id, input)
        : await api.tasks.create(input)
      setData((current) =>
        current
          ? {
              ...current,
              tasks: editor.task
                ? current.tasks.map((task) => (task.id === saved.id ? saved : task))
                : [...current.tasks, saved]
            }
          : current
      )
      setEditor(null)
      notify('success', editor.task ? '任务修改已保存，提醒已重新调度' : '任务已创建')
      void refreshBootstrap().catch(() => undefined)
    } catch (error) {
      notify('error', errorMessage(error))
      throw error
    }
  }

  const handleDraftSummaryChange = useCallback(
    (taskId: string, summary: HomeworkDraftSummary | null): void => {
      setData((current) => {
        if (!current) return current
        const nextSummaries = { ...(current.homeworkDraftSummaries ?? {}) }
        if (summary) {
          nextSummaries[taskId] = summary
        } else {
          delete nextSummaries[taskId]
        }
        return { ...current, homeworkDraftSummaries: nextSummaries }
      })
    },
    [setData]
  )

  const handleSubmissionStaged = (result: HomeworkStageResult, task: Task): void => {
    setSubmissionModal(null)
    setSelectedTaskId(null)
    setPortalLaunch(null)
    void refreshBootstrap().catch(() => undefined)
    const failedFiles = result.failedFiles.map((file) => ({
      name: file.name,
      reason: file.reason
    }))
    const hasFailedFiles = failedFiles.length > 0
    const warnings = [...result.warnings]
    const hasIssues = result.status === 'partial' || hasFailedFiles || warnings.length > 0
    setPortalStagedBanner({
      taskId: task.id,
      taskTitle: task.title,
      message: result.message,
      cloudDraftSaved: result.cloudDraftSaved,
      uploadedCount: result.uploadedFiles.length,
      failedCount: failedFiles.length,
      tone: hasIssues ? 'warning' : 'success',
      ...(hasFailedFiles ? { failedFiles } : {}),
      ...(warnings.length > 0 ? { warnings } : {})
    })
    setPortalOverlayOpen(true)
    // Never claim success when attachments failed or the body fill / cloud
    // save reported warnings: surface the exact details instead.
    if (hasIssues) {
      if (hasFailedFiles) {
        const preview = failedFiles
          .slice(0, 3)
          .map((file) => `${file.name}（${file.reason}）`)
          .join('、')
        const warningSuffix = warnings.length > 0 ? `；另有提示：${warnings.join('；')}` : ''
        notify(
          'error',
          `已填入 ${result.uploadedFiles.length} 个附件，${failedFiles.length} 个附件上传失败：${preview}${
            failedFiles.length > 3 ? ` 等 ${failedFiles.length} 个文件` : ''
          }${warningSuffix}`
        )
      } else {
        const detail =
          warnings.length > 0
            ? warnings.join('；')
            : result.message || '本次上传仅部分完成，请前往学习通核对'
        notify('info', `提交区仅部分填入，请核对：${detail}`)
      }
    } else {
      notify('success', result.message)
    }
  }

  const requestDelete = (task: Task): void => {
    if (!workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canEditTask) return
    if (isPlatformTask(task)) {
      notify('info', '平台任务不能本地删除；请在平台处理，或保留记录等待平台更新。')
      return
    }
    setSelectedTaskId(null)
    setConfirmTask(task)
  }

  const confirmDelete = async (): Promise<void> => {
    if (!confirmTask) return
    if (isPlatformTask(confirmTask)) {
      setConfirmTask(null)
      notify('info', '平台任务不能本地删除。')
      return
    }
    setDeleting(true)
    try {
      await api.tasks.remove(confirmTask.id)
      setData((current) =>
        current
          ? { ...current, tasks: current.tasks.filter((task) => task.id !== confirmTask.id) }
          : current
      )
      notify('success', '任务已删除')
      setConfirmTask(null)
      void refreshBootstrap().catch(() => undefined)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const handleToggleFavorite = async (courseId: string, current: boolean): Promise<void> => {
    try {
      const updated = await api.courses.setFavorite(courseId, !current)
      setData((state) =>
        state
          ? {
              ...state,
              courses: state.courses.map((course) => (course.id === updated.id ? updated : course))
            }
          : state
      )
      notify('success', updated.favorite ? '已收藏课程' : '已取消收藏')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleTogglePoint = async (point: StudyPoint, completed: boolean): Promise<void> => {
    const result = await api.study.setPointCompleted(point.id, completed)
    setData((current) =>
      current
        ? {
            ...current,
            studyPoints: current.studyPoints.map((item) =>
              item.id === result.point.id ? result.point : item
            ),
            chapters: current.chapters.map((chapter) =>
              chapter.id === result.chapter.id ? result.chapter : chapter
            )
          }
        : current
    )
  }

  const handleSettingsUpdate = async (patch: Partial<AppSettings>): Promise<void> => {
    if (!workspaceCapabilities(dataRef.current?.appInfo.workspace.mode).canWriteSettings)
      throw new Error(READ_ONLY_WORKSPACE_HINT)
    const next = await api.settings.update(patch)
    setData((current) => (current ? { ...current, settings: next } : current))
  }

  const applyJwxtSnapshot = useCallback(
    (snapshot: JwxtSnapshot): void => {
      setData((current) => (current ? { ...current, jwxt: snapshot } : current))
    },
    [setData]
  )

  const applyJwxtStatus = useCallback((status: JwxtStatus): void => {
    // 这是主进程异步推送的进度回调，不能走会自增 dataRevisionRef 的 setData，
    // 否则会打断进行中的 refreshBootstrap 并丢弃最新的完整 BootstrapData。
    setDataState((current) =>
      current && current.jwxt ? { ...current, jwxt: { ...current.jwxt, status } } : current
    )
  }, [])

  const jwxt = useJwxt({
    api,
    refreshBootstrap,
    updateSettings: handleSettingsUpdate,
    notify,
    onJwxtSnapshot: applyJwxtSnapshot,
    onJwxtStatus: applyJwxtStatus
  })

  const handleSyncRun = async (options?: { silent?: boolean }): Promise<SyncRunResult> => {
    return syncControllerRef.current!.runSyncRun(
      (operationId) => api.sync.run(operationId),
      options
    )
  }

  const handleChaoxingCheck = async (): Promise<ChaoxingSessionStatus> => {
    const next = await api.chaoxing.check()
    setData((current) => (current ? { ...current, chaoxing: next } : current))
    return next
  }

  const handleCancelSync = useCallback(async (): Promise<boolean> => {
    return (await syncControllerRef.current?.requestCancel()) ?? false
  }, [])

  const handleChaoxingRetryCourse = async (course: Course): Promise<void> => {
    await syncControllerRef.current!.runCourseRetry(course)
  }

  const handlePaletteCourse = (course: Course): void => {
    setStudyCourseId(course.id)
    setCourseFocusId(course.id)
    setCourseFocusTab('chapters')
    navigate('courses')
  }

  const handlePaletteMaterial = (material: Material): void => {
    setStudyCourseId(material.courseId)
    setCourseFocusId(material.courseId)
    setCourseFocusTab('materials')
    setCourseFocusMaterialId(material.id)
    navigate('courses')
  }

  const handlePaletteExam = (exam: Exam): void => {
    setFocusedExamId(exam.id)
    navigate('exams')
  }

  const handlePaletteNotice = (notice: AppNotice): void => {
    setFocusedNoticeId(notice.id)
    navigate('notices')
  }

  // 通知已读状态由主进程持久化（同步后仍保持已读）；这里只负责即时回写本地快照，
  // 让顶栏未读角标、「今天」内联通知与通知中心同一帧内一起更新。
  const handleMarkNoticeRead = async (id: string): Promise<void> => {
    try {
      const next = await api.notices?.markRead(id)
      if (!next) throw new Error('当前版本不支持通知已读状态')
      setData((current) => (current ? { ...current, notices: next } : current))
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleMarkAllNoticesRead = async (ids?: string[]): Promise<void> => {
    try {
      const next = await api.notices?.markAllRead(ids)
      if (!next) throw new Error('当前版本不支持通知已读状态')
      setData((current) => (current ? { ...current, notices: next } : current))
      notify(
        'success',
        ids && ids.length > 0 ? '已将当前筛选的未读通知标为已读' : '已将全部未读通知标为已读'
      )
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const resolveCourseByActivityKey = (courseKey: string): Course | null => {
    const courses = dataRef.current?.courses ?? []
    return (
      courses.find((course) => {
        if (course.externalId === courseKey) return true
        const [courseId, clazzId] = courseKey.split(':')
        return (
          course.externalId?.split(':')[0] === courseId &&
          (course.clazzId === clazzId || course.externalId?.split(':')[1] === clazzId)
        )
      }) ?? null
    )
  }

  const handleOpenCourseByActivityKey = (courseKey: string): void => {
    const target = resolveCourseByActivityKey(courseKey)
    if (!target) {
      notify('info', '当前工作区没有这门活动课程')
      return
    }
    setStudyCourseId(target.id)
    setCourseFocusId(target.id)
    setCourseFocusTab('activities')
    navigate('courses')
  }

  const handleOpenActivity = (activity: FocusableActivityLike): void => {
    const target = resolveCourseByActivityKey(activity.courseKey)
    const activityKey =
      activity.id ??
      activity.externalId ??
      `${activity.courseKey}:${activity.activeId ?? activity.title ?? ''}:${activity.startAt ?? ''}`
    if (target) {
      setStudyCourseId(target.id)
      setCourseFocusId(target.id)
      setCourseFocusTab('activities')
      setCourseFocusActivityId(activityKey)
    }
    navigate('courses')
  }

  const handlePaletteTheme = (): void => {
    const current = dataRef.current?.settings.theme ?? 'system'
    const next = current === 'system' ? 'light' : current === 'light' ? 'dark' : 'system'
    void handleSettingsUpdate({ theme: next })
  }

  /** 顶栏一键翻转：始终基于当前实际生效主题翻到相反的明确主题（不经过 system）。 */
  const handleQuickToggleTheme = (): void => {
    const next = resolvedTheme === 'dark' ? 'light' : 'dark'
    void handleSettingsUpdate({ theme: next }).catch((error: unknown) => {
      notify('error', errorMessage(error))
    })
  }

  const handleSetUiZoom = (nextZoom: number): void => {
    applyUiZoom(() => nextZoom)
  }

  if (fatal) {
    return (
      <div className="fatal-screen">
        <div className="card fatal-card">
          <div className="empty-icon" style={{ margin: '0 auto 12px' }}>
            <X />
          </div>
          <h1>应用初始化失败</h1>
          <p>{fatal}</p>
          <button type="button" className="btn primary" onClick={() => window.location.reload()}>
            重新加载界面
          </button>
        </div>
      </div>
    )
  }

  if (loading || !data) {
    return (
      <div className="loading-screen">
        <div className="loading-card">
          <div className="spinner" />
          <div>正在载入本地课程与任务…</div>
        </div>
      </div>
    )
  }

  // 统一工作区：所有平台的数据（学习通 + U校园 + 本地 + 导入）合并展示，不再按平台切页。
  const viewData: BootstrapData = data
  const selectedTask = selectedTaskId
    ? (viewData.tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null
  const accountAuthenticated = data.chaoxing.authState === 'authenticated'
  const chaoxingConnected = accountAuthenticated
  const unipusAuthenticated = data.unipus.authState === 'authenticated'
  const unipusConnected =
    unipusAuthenticated || data.unipus.authState === 'expired' || Boolean(data.unipus.accountBound)
  // 顶栏「立即同步」同时驱动学习通与已接入的 U校园（仅在会话有效且未在同步时）。
  const unipusSyncEligible = unipusAuthenticated && !data.unipus.userDisconnected && !unipusSyncing
  const syncProgress = syncSnapshot.progress
  const isSyncingNow = syncSnapshot.isSyncing || data.syncStatus.state === 'syncing'
  const effectiveSyncStatus: SyncStatus = isSyncingNow
    ? {
        ...data.syncStatus,
        state: 'syncing',
        message: syncProgress?.message ?? '正在同步学习通数据…'
      }
    : data.syncStatus
  const lastCompleteSyncAt = resolveLastCompleteSyncAt(effectiveSyncStatus, data.chaoxing)
  const topbarSyncIndicator = resolveTopbarSyncIndicator({
    syncStatus: effectiveSyncStatus,
    chaoxing: data.chaoxing,
    autoSyncError,
    isSyncing: isSyncingNow,
    syncProgress,
    lastCompleteLabel: lastCompleteSyncAt ? relativeTime(lastCompleteSyncAt) : null
  })

  const isCourseRoute = route === 'courses' || route === 'study' || route === 'materials'
  const isTasksRoute = route === 'tasks' || route === 'records' || route === 'exams'
  const downloadCounts = {
    activeDownloadCount: portal.downloads.filter((item) => item.state === 'progressing').length,
    failedDownloadCount: portal.downloads.filter(
      (item) => item.state === 'interrupted' || item.state === 'cancelled'
    ).length,
    totalDownloadCount: portal.downloads.length
  }
  const capabilities = workspaceCapabilities(data.appInfo.workspace.mode)
  const isWorkspaceReadOnly = capabilities.readOnly
  const portalSuspended =
    commandOpen ||
    shortcutsOpen ||
    quickStartOpen ||
    accountMenuOpen ||
    zoomMenuOpen ||
    Boolean(pdfPreviewTarget) ||
    globalDownloadsOpen ||
    Boolean(editor) ||
    Boolean(selectedTask) ||
    Boolean(submissionModal) ||
    Boolean(confirmTask) ||
    loginDialogOpen ||
    unipusLoginOpen ||
    unipusLogoutOpen ||
    jwxt.captureModalOpen ||
    jwxt.logoutOpen ||
    jwxt.untrustedDomain !== null
  const handleTopSync = (): void => {
    if (chaoxingConnected) {
      void handleChaoxingSync(true).catch(() => undefined)
    } else {
      void handleStartLogin()
    }
    // 低噪：U校园 未登录/已过期时顶栏刷新只同步学习通，不触发 U校园 同步，也不弹任何 U校园 错误提示。
    if (unipusSyncEligible) {
      void handleUnipusSync(true)
    }
  }
  const handleTopCancelSync = (): void => {
    if (syncSnapshot.isSyncing) void handleCancelSync()
    if (unipusSyncing) handleUnipusCancel()
  }
  const unipusTopbar = {
    status: data.unipus,
    syncing: unipusSyncing,
    cancelling: unipusCancelling,
    progress: unipusProgress,
    handleCancelSync: handleUnipusCancel,
    handleStartLogin: handleStartUnipusLogin,
    handleOpenPortal: handleOpenUnipusPortal,
    handleOpenSettings: () => {
      setAccountMenuOpen(false)
      navigate('settings')
    }
  }

  const updateActions = {
    handleDownloadUpdate,
    handleCancelUpdateDownload,
    handleInstallUpdate,
    handleOpenUpdateRelease
  }

  // 教务系统：仅在已配置时出现在账号菜单；未接入时零痕迹。
  const jwxtStatus = data.jwxt?.status
  const jwxtProfile = data.jwxt?.profile ?? null
  const jwxtSecondary = jwxtStatus?.configured
    ? {
        label: '教务系统',
        status: jwxtSecondaryStatus(jwxtStatus.authState),
        detail: jwxtProfile
          ? [jwxtProfile.college, jwxtProfile.major, jwxtProfile.studentIdMasked]
              .filter(Boolean)
              .join(' · ') || null
          : null,
        onOpenPortal: () => {
          setAccountMenuOpen(false)
          void jwxt.handleOpenLogin()
        },
        onRelogin: () => {
          setAccountMenuOpen(false)
          void jwxt.handleOpenLogin({ forceLogin: true })
        },
        onOpenSettings: () => {
          setAccountMenuOpen(false)
          navigate('settings')
          setFocusJwxtSettings(true)
        },
        openLabel: '打开教务',
        reloginLabel: '重新登录',
        settingsLabel: '教务设置'
      }
    : undefined

  const jwxtConnectorActions: JwxtConnectorActions = {
    syncing: jwxt.syncing,
    cancelling: jwxt.cancelling,
    busy: jwxt.busy,
    liveModuleStates: jwxt.liveModuleStates,
    handleConfigure: (baseUrl, loginEntryUrl) => void jwxt.handleConfigure(baseUrl, loginEntryUrl),
    handleOpenLogin: (options?: JwxtOpenLoginOptions) => void jwxt.handleOpenLogin(options),
    handleCheck: () => void jwxt.handleCheck(),
    handleSync: () => void jwxt.handleSync(),
    handleCancel: () => void jwxt.handleCancel(),
    handleOpenCapture: () => jwxt.handleOpenCapture(),
    handleOpenLogout: () => jwxt.setLogoutOpen(true),
    handleTrustDomain: (hostname) => void jwxt.handleTrustDomain(hostname),
    handleRemoveTrustedDomain: (hostname) => void jwxt.handleRemoveTrustedDomain(hostname),
    handleSetCourseLink: (jwxtCourseKey, targetCourseId, matchMode) =>
      void jwxt.handleSetCourseLink(jwxtCourseKey, targetCourseId, matchMode),
    handleToggleHideGrades: jwxt.handleToggleHideGrades
  }

  const jwxtModals: JwxtModalsProps = {
    untrustedDomain: jwxt.untrustedDomain,
    onDismissUntrustedDomain: () => jwxt.setUntrustedDomain(null),
    onTrustDomain: (hostname) => void jwxt.handleTrustDomain(hostname),
    trustBusy: jwxt.busy,
    captureOpen: jwxt.captureModalOpen,
    captureKind: jwxt.captureKind,
    capturePreview: jwxt.capturePreview,
    captureLoading: jwxt.captureLoading,
    captureCommitting: jwxt.captureCommitting,
    captureError: jwxt.captureError,
    onCloseCapture: () => jwxt.setCaptureModalOpen(false),
    onSelectCaptureKind: (kind) => void jwxt.handleRunCapturePreview(kind),
    onConfirmCapture: () => void jwxt.handleConfirmCapture(),
    onOpenJwxtPage: () => void jwxt.handleOpenLogin(),
    logoutOpen: jwxt.logoutOpen,
    logoutBusy: jwxt.busy,
    onCloseLogout: () => jwxt.setLogoutOpen(false),
    onConfirmLogout: (options) => void jwxt.handleLogout(options)
  }
  const courseFocus = {
    studyCourseId,
    setStudyCourseId,
    courseFocusId,
    setCourseFocusId,
    studyFocusCourseId,
    setStudyFocusCourseId,
    materialFocusCourseId,
    setMaterialFocusCourseId,
    studyFocusChapterId,
    setStudyFocusChapterId,
    courseFocusTab,
    setCourseFocusTab,
    courseFocusNoteId,
    setCourseFocusNoteId,
    courseFocusMaterialId,
    setCourseFocusMaterialId,
    courseFocusActivityId,
    setCourseFocusActivityId
  }

  const navigation = { route, navigate, goBack, canGoBack, isCourseRoute, isTasksRoute }
  const sync = {
    effectiveSyncStatus,
    lastCompleteSyncAt,
    autoSyncError,
    isSyncingNow,
    syncSnapshot,
    topbarSyncIndicator,
    handleTopSync,
    handleSyncRun,
    handleChaoxingCheck,
    handleChaoxingSync,
    handleCancelSync,
    handleTopCancelSync
  }
  const panels = {
    commandOpen,
    setCommandOpen,
    quickStartOpen,
    setQuickStartOpen,
    shortcutsOpen,
    setShortcutsOpen,
    materialDownloadsOpen,
    setMaterialDownloadsOpen,
    pdfPreviewTarget,
    setPdfPreviewTarget: openPdfPreviewTarget
  }
  const taskActions = {
    setSelectedTaskId,
    setEditor,
    setSubmissionModal,
    openNewTaskEditor,
    handleToggleTask,
    handleArchiveTask,
    requestDelete
  }

  return (
    <div className="app-shell c3-shell studio-shell" data-route={route}>
      <AppTopbar
        data={viewData}
        api={api}
        navigation={navigation}
        portalOverlayOpen={portalOverlayOpen}
        panels={panels}
        downloads={downloadCounts}
        downloadsOpen={portalOverlayOpen ? portalDownloadsOpen : globalDownloadsOpen}
        onToggleDownloads={toggleDownloadManager}
        account={account}
        accountAuthenticated={accountAuthenticated}
        handlePaletteTheme={handlePaletteTheme}
        resolvedTheme={resolvedTheme}
        handleQuickToggleTheme={handleQuickToggleTheme}
        maximized={maximized}
        zoomMenu={{ zoomMenuOpen, zoomMenuRef, setZoomMenuOpen, handleSetUiZoom }}
        sync={sync}
        unipus={unipusTopbar}
        {...(jwxtSecondary ? { jwxtSecondary } : {})}
        isWorkspaceReadOnly={isWorkspaceReadOnly}
        updateActions={updateActions}
        updateState={updateState}
        dismissedUpdateVersion={dismissedUpdateVersion}
        setDismissedUpdateVersion={setDismissedUpdateVersion}
      />

      <main className="main-scroll studio-main" ref={mainScrollRef} aria-label={ROUTE_TITLE[route]}>
        <AppMainView
          key={viewData.appInfo.workspace.id}
          data={viewData}
          navigation={navigation}
          capabilities={capabilities}
          onCourseViewChange={onCourseViewChange}
          onTaskViewChange={onTaskViewChange}
          restoredTaskView={restoredTaskView}
          focusUnipusSettings={focusUnipusSettings}
          onUnipusSettingsFocused={() => setFocusUnipusSettings(false)}
          focusJwxtSettings={focusJwxtSettings}
          onJwxtSettingsFocused={() => setFocusJwxtSettings(false)}
          jwxtActions={jwxtConnectorActions}
          handleOpenExam={handlePaletteExam}
          unipus={data.unipus}
          unipusExpiredDismissed={unipusExpiredDismissed}
          onDismissUnipusExpired={() => setUnipusExpiredDismissed(true)}
          unipusActions={{
            handleStartLogin: handleStartUnipusLogin,
            handleOpenPortal: handleOpenUnipusPortal,
            handleSync: handleUnipusSync,
            handleCancel: handleUnipusCancel,
            handleCheck: handleUnipusCheck,
            handleOpenLogout: handleOpenUnipusLogout,
            handleLogout: handleUnipusLogoutConfirm,
            syncing: unipusSyncing,
            cancelling: unipusCancelling
          }}
          sync={sync}
          activities={activities}
          notes={notes}
          account={account}
          portal={portal}
          api={api}
          updateActions={updateActions}
          handleCheckUpdate={handleCheckUpdate}
          updateState={updateState}
          courseFocus={courseFocus}
          panels={panels}
          taskFocusCourseId={taskFocusCourseId}
          setTaskFocusCourseId={setTaskFocusCourseId}
          focusedExamId={focusedExamId}
          setFocusedExamId={setFocusedExamId}
          noticeFocusCourseName={noticeFocusCourseName}
          setNoticeFocusCourseName={setNoticeFocusCourseName}
          focusedNoticeId={focusedNoticeId}
          setFocusedNoticeId={setFocusedNoticeId}
          taskActions={taskActions}
          handlePaletteCourse={handlePaletteCourse}
          handleOpenCourseByActivityKey={handleOpenCourseByActivityKey}
          handleOpenActivity={handleOpenActivity}
          handleToggleFavorite={handleToggleFavorite}
          handleChaoxingRetryCourse={handleChaoxingRetryCourse}
          handleTogglePoint={handleTogglePoint}
          onMarkNoticeRead={handleMarkNoticeRead}
          onMarkAllNoticesRead={handleMarkAllNoticesRead}
          handlePaletteTheme={handlePaletteTheme}
          handleSettingsUpdate={handleSettingsUpdate}
          refreshBootstrap={refreshBootstrap}
          notify={notify}
        />
      </main>

      <AppModals
        data={viewData}
        activities={activities}
        account={account}
        notes={notes}
        portal={portal}
        portalSuspended={portalSuspended}
        portalStagedBanner={portalStagedBanner}
        setPortalStagedBanner={setPortalStagedBanner}
        globalDownloadsOpen={globalDownloadsOpen}
        setGlobalDownloadsOpen={setGlobalDownloadsOpen}
        portalDownloadsOpen={portalDownloadsOpen}
        setPortalDownloadsOpen={setPortalDownloadsOpen}
        panels={panels}
        capabilities={capabilities}
        onOpenAccountSettings={() => {
          navigate('settings')
          setFocusUnipusSettings(true)
        }}
        chaoxingConnected={chaoxingConnected}
        unipusConnected={unipusConnected}
        isWorkspaceReadOnly={isWorkspaceReadOnly}
        toasts={toasts}
        dismissToast={dismissToast}
        editor={editor}
        selectedTask={selectedTask}
        submissionModal={submissionModal}
        confirmTask={confirmTask}
        setConfirmTask={setConfirmTask}
        deleting={deleting}
        taskActions={taskActions}
        courseFocus={courseFocus}
        navigation={navigation}
        handlePaletteCourse={handlePaletteCourse}
        handlePaletteMaterial={handlePaletteMaterial}
        handlePaletteNotice={handlePaletteNotice}
        handlePaletteExam={handlePaletteExam}
        handleOpenActivity={handleOpenActivity}
        handlePaletteTheme={handlePaletteTheme}
        onZoomIn={() => applyUiZoom((current) => current + UI_ZOOM_STEP)}
        onZoomOut={() => applyUiZoom((current) => current - UI_ZOOM_STEP)}
        onZoomReset={() => handleSetUiZoom(1)}
        handleChaoxingSync={handleChaoxingSync}
        handleSaveTask={handleSaveTask}
        handleTaskRefreshed={handleTaskRefreshed}
        handleDraftSummaryChange={handleDraftSummaryChange}
        handleSubmissionStaged={handleSubmissionStaged}
        refreshBootstrap={refreshBootstrap}
        confirmDelete={confirmDelete}
        unipusLogin={{
          open: unipusLoginOpen,
          opening: unipusLoginOpening,
          busy: unipusLoginBusy,
          error: unipusLoginError,
          onClose: () => setUnipusLoginOpen(false),
          onReopenLoginWindow: openUnipusLoginWindow,
          onComplete: () => void handleUnipusCompleteLogin()
        }}
        unipusLogout={{
          open: unipusLogoutOpen,
          busy: unipusLogoutBusy,
          onClose: () => setUnipusLogoutOpen(false),
          onConfirm: (options) => void handleUnipusLogoutConfirm(options)
        }}
        jwxtModals={jwxtModals}
        notify={notify}
      />
    </div>
  )
}
