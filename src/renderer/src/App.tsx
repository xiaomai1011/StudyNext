import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type JSX,
  type SetStateAction
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Atom,
  BellRing,
  BookOpen,
  LayoutDashboard,
  ListChecks,
  LogIn,
  Maximize2,
  Minimize2,
  Minus,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  X
} from 'lucide-react'
import type {
  AppNotice,
  AppSettings,
  AppUpdateState,
  BootstrapData,
  ChaoxingSessionStatus,
  Course,
  Exam,
  HomeworkStageResult,
  Material,
  NavigateTarget,
  StudyNote,
  StudyPoint,
  SyncStatus,
  Task,
  TaskUpsertInput
} from '@shared/types'
import { UI_ZOOM_MAX, UI_ZOOM_MIN, UI_ZOOM_STEP } from '@shared/constants'
import { getCourseOfficialUrl } from '@shared/course-context'
import { isTaskActionable } from '@shared/task-state'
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
import { Dashboard } from './pages/Dashboard'
import { CourseWorkspace, type CourseWorkspaceTab } from './pages/CourseWorkspace'
import { Tasks } from './pages/Tasks'
import { Notices } from './pages/Notices'
import { Portal } from './pages/Portal'
import { Settings } from './pages/Settings'
import { AppUpdateBanner } from './components/AppUpdateBanner'
import { TaskEditor } from './components/TaskEditor'
import { TaskDetail } from './components/TaskDetail'
import { HomeworkSubmissionModal } from './components/HomeworkSubmissionModal'
import { ConfirmDialog } from './components/ConfirmDialog'
import { LoginDialog } from './components/LoginDialog'
import { Modal } from './components/Modal'
import { PdfPreviewModal, type PdfPreviewTarget } from './components/PdfPreviewModal'
import { QuickStartGuide } from './components/QuickStartGuide'
import { CommandPalette } from './components/CommandPalette'
import { TopbarAccountMenu, TopbarZoomMenu } from './components/TopbarMenus'
import { hasOpenModal } from './components/modal-focus'
import { ToastStack, type ToastItem, type ToastKind } from './components/ToastStack'
import {
  errorMessage,
  formatDateTime,
  formatTime,
  relativeTime,
  reminderOffsetLabel
} from './lib/format'

type NavItem = { id: NavigateTarget; label: string; icon: typeof LayoutDashboard }

const PRIMARY_NAV: NavItem[] = [
  { id: 'dashboard', label: '今天', icon: LayoutDashboard },
  { id: 'courses', label: '课程', icon: BookOpen },
  { id: 'tasks', label: '作业', icon: ListChecks }
]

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
  const [submissionModal, setSubmissionModal] = useState<{
    taskId: string
    initialImportNote?: StudyNote | null
  } | null>(null)
  const [portalStagedBanner, setPortalStagedBanner] = useState<{
    taskId: string
    taskTitle: string
    message: string
    cloudDraftSaved: boolean
    uploadedCount: number
    failedCount: number
    tone?: 'success' | 'warning' | undefined
    failedFiles?: Array<{ name: string; reason: string }> | undefined
    warnings?: string[] | undefined
  } | null>(null)
  const [editor, setEditor] = useState<{
    task: Task | null
    defaultCourseId?: string | null
    initialDraft?: NoticeTaskDraft | null
  } | null>(null)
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
  const [pdfPreviewTarget, setPdfPreviewTarget] = useState<PdfPreviewTarget | null>(null)
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false)
  const [courseFocusId, setCourseFocusId] = useState<string | null>(null)
  const [courseFocusTab, setCourseFocusTab] = useState<CourseWorkspaceTab | null>(null)
  const [courseFocusNoteId, setCourseFocusNoteId] = useState<string | null>(null)
  const [courseFocusMaterialId, setCourseFocusMaterialId] = useState<string | null>(null)
  const [courseFocusActivityId, setCourseFocusActivityId] = useState<string | null>(null)
  const [materialFocusCourseId, setMaterialFocusCourseId] = useState<string | null>(null)
  const [materialDownloadsOpen, setMaterialDownloadsOpen] = useState(false)
  const [taskFocusCourseId, setTaskFocusCourseId] = useState<string | null>(null)
  const [focusedExamId, setFocusedExamId] = useState<string | null>(null)
  const [focusedNoticeId, setFocusedNoticeId] = useState<string | null>(null)
  const [studyCourseId, setStudyCourseId] = useState<string | null>(null)
  const [studyFocusCourseId, setStudyFocusCourseId] = useState<string | null>(null)
  const [studyFocusChapterId, setStudyFocusChapterId] = useState<string | null>(null)
  const [noticeFocusCourseName, setNoticeFocusCourseName] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)

  const routeHistoryRef = useRef<NavigateTarget[]>([])
  const mainScrollRef = useRef<HTMLDivElement | null>(null)
  const scrollPositionsRef = useRef<Partial<Record<NavigateTarget, number>>>({})
  const courseReturnFocusRef = useRef<string | null>(null)
  const zoomMenuRef = useRef<HTMLDivElement | null>(null)
  const toastSeq = useRef(0)
  const toastTimers = useRef<number[]>([])
  const dataRef = useRef<BootstrapData | null>(null)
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

  const refreshBootstrapIncremental = useCallback(async (): Promise<void> => {
    const startRevision = dataRevisionRef.current
    const startIdentity = snapshotIdentity(dataRef.current)
    const next = await api.bootstrap()
    // 中途切片刷新期间若发生了正式刷新、切号或本地修改（收藏/缩放等），丢弃陈旧中间快照。
    if (startRevision !== dataRevisionRef.current) return
    if (startIdentity && snapshotIdentity(next) !== startIdentity) return
    dataRevisionRef.current += 1
    setDataState(next)
  }, [api])

  const handleBeforePortalOpen = useCallback(async (): Promise<void> => {
    syncSuspendUntilRef.current = Date.now() + 60_000
    await syncControllerRef.current?.cancelForPortalOpen()
  }, [])

  const {
    downloads,
    setDownloads,
    materialLocalFiles,
    portalLaunch,
    setPortalLaunch,
    portalOverlayOpen,
    setPortalOverlayOpen,
    portalOverlayOpenRef,
    lastOpenedTaskRef,
    refreshMaterialLocalFiles,
    recordTrackedDownload,
    closePortal,
    openPortal,
    handleLaunchHandled,
    handleMaterialDownload,
    handleDownloadAction,
    openPortalUrlWithFeedback,
    handlePreviewMaterial,
    handleOpenTaskInPortal,
    handleOpenChapterInPortal,
    handleOpenResourceInPortal
  } = usePortalAndDownloads({
    api,
    dataRef,
    notify,
    onBeforePortalOpen: handleBeforePortalOpen,
    onCloseTaskDetail: () => setSelectedTaskId(null)
  })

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

  const {
    accountMenuOpen,
    setAccountMenuOpen,
    accountBusy,
    accountBusyRef,
    loginDialogOpen,
    setLoginDialogOpen,
    accountMenuRef,
    loginDialogOpenRef,
    handleOpenChaoxingHome,
    handleStartLogin,
    handleLogout,
    handleLoginAuthenticated
  } = useAccountMenu({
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
    activitiesSnapshot,
    activitiesLoading,
    scoreOverviewByCourse,
    scoreLoadingCourseId,
    handleRefreshActivities,
    handleToggleCourseActivityIgnored,
    handleRefreshCourseScore,
    handleExportScheduleIcs
  } = useActivitiesAndScores({ api, notify })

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
        routeHistoryRef.current = [...routeHistoryRef.current.slice(-19), current]
        setCanGoBack(true)
      }
      routeRef.current = target
      setRoute(target)
      setPortalLaunch(null)
      if (target === 'courses') courseReturnFocusRef.current = null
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
    routeRef.current = previous
    setRoute(previous)
    setCanGoBack(routeHistoryRef.current.length > 0)
    setPortalLaunch(null)
    if (previous === 'courses' && courseReturnFocusRef.current) {
      setCourseFocusId(courseReturnFocusRef.current)
      courseReturnFocusRef.current = null
    }
  }, [closePortal, portalOverlayOpenRef, setPortalLaunch])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandOpen((open) => !open)
        return
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        const target = event.target as HTMLElement | null
        const inEditable =
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target instanceof HTMLSelectElement ||
          Boolean(target?.isContentEditable)
        if (!inEditable && !hasOpenModal()) {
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
        const currentZoom = dataRef.current?.settings.uiZoom ?? 1
        if (event.key === '=' || event.key === '+') {
          event.preventDefault()
          const next = Math.min(UI_ZOOM_MAX, Math.round((currentZoom + UI_ZOOM_STEP) * 100) / 100)
          if (Math.abs(next - currentZoom) > 0.001) {
            void api.settings
              .update({ uiZoom: next })
              .then((updated) => {
                setData((current) => (current ? { ...current, settings: updated } : current))
              })
              .catch(() => undefined)
          }
        } else if (event.key === '-') {
          event.preventDefault()
          const next = Math.max(UI_ZOOM_MIN, Math.round((currentZoom - UI_ZOOM_STEP) * 100) / 100)
          if (Math.abs(next - currentZoom) > 0.001) {
            void api.settings
              .update({ uiZoom: next })
              .then((updated) => {
                setData((current) => (current ? { ...current, settings: updated } : current))
              })
              .catch(() => undefined)
          }
        } else if (event.key === '0') {
          event.preventDefault()
          if (Math.abs(currentZoom - 1) > 0.001) {
            void api.settings
              .update({ uiZoom: 1 })
              .then((updated) => {
                setData((current) => (current ? { ...current, settings: updated } : current))
              })
              .catch(() => undefined)
          }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [api, navigate, openNewTaskEditor, setData])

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

  useEffect(() => {
    let alive = true
    void api
      .bootstrap()
      .then((next) => {
        if (!alive) return
        setData(next)
        setLoading(false)
      })
      .catch((error: unknown) => {
        if (!alive) return
        setFatal(errorMessage(error))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [api, setData])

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
    if (!portalOverlayOpen) {
      setPortalStagedBanner(null)
    }
  }, [portalOverlayOpen])

  const theme = data?.settings.theme
  useEffect(() => {
    if (!theme) return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = (): void => {
      const resolved = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
      document.documentElement.dataset.theme = resolved
    }
    apply()
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])

  useEffect(() => {
    if (!selectedTaskId || !data) return
    if (!data.tasks.some((task) => task.id === selectedTaskId)) setSelectedTaskId(null)
  }, [data, selectedTaskId])

  const {
    handleCreateNote,
    handleUpdateNote,
    handleDeleteNote,
    handleExportNoteMarkdown,
    focusNoteInWorkspace,
    handleOpenChapterNote,
    handleOpenMaterialNote,
    handleCreateTaskNote,
    handleOpenExamReviewNote,
    handleCreateTaskFromNotice,
    handleSaveNoticeAsNote,
    handlePaletteCreateNote
  } = useStudyNotesWorkflow({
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
    if (task.source === 'chaoxing') {
      notify('info', '学习通任务的完成状态由平台同步，本地不能直接勾选。')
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
      notify('success', updated.status === 'done' ? '任务已标记为完成' : '任务已恢复为待完成')
      void refreshBootstrap().catch(() => undefined)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleArchiveTask = async (task: Task, archived: boolean): Promise<void> => {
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
    if (!editor) return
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

  const requestDelete = (task: Task): void => {
    if (task.source === 'chaoxing') {
      notify('info', '平台任务不能本地删除；请在平台处理，或保留记录等待平台更新。')
      return
    }
    setSelectedTaskId(null)
    setConfirmTask(task)
  }

  const confirmDelete = async (): Promise<void> => {
    if (!confirmTask) return
    if (confirmTask.source === 'chaoxing') {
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
    const next = await api.settings.update(patch)
    setData((current) => (current ? { ...current, settings: next } : current))
  }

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
    if (target) {
      setStudyCourseId(target.id)
      setCourseFocusId(target.id)
      setCourseFocusTab('activities')
    }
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

  const handleSetUiZoom = (nextZoom: number): void => {
    const clamped = Math.min(UI_ZOOM_MAX, Math.max(UI_ZOOM_MIN, Math.round(nextZoom * 100) / 100))
    const current = dataRef.current?.settings.uiZoom ?? 1
    if (Math.abs(clamped - current) < 0.001) return
    void handleSettingsUpdate({ uiZoom: clamped })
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

  const selectedTask = selectedTaskId
    ? (data.tasks.find((task) => task.id === selectedTaskId) ?? null)
    : null
  const selectedCourse = selectedTask?.courseId
    ? (data.courses.find((course) => course.id === selectedTask.courseId) ?? null)
    : null

  const openCount = data.tasks.filter(isTaskActionable).length

  const accountAuthenticated = data.chaoxing.authState === 'authenticated'
  const accountName = data.chaoxing.displayName?.trim() || '学习通账号'
  const accountSchool = data.chaoxing.school?.trim() ?? ''
  const accountId = data.chaoxing.studentId?.trim() || null
  const chaoxingConnected = accountAuthenticated
  const syncProgress = syncSnapshot.progress
  const cancellingSync = syncSnapshot.cancelling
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
  const isWorkspaceReadOnly = data.appInfo.workspace.mode === 'readonly'
  const portalSuspended =
    commandOpen ||
    quickStartOpen ||
    accountMenuOpen ||
    zoomMenuOpen ||
    Boolean(pdfPreviewTarget) ||
    Boolean(editor) ||
    Boolean(selectedTask) ||
    Boolean(submissionModal) ||
    Boolean(confirmTask) ||
    loginDialogOpen
  const noteCountByExamId = new Map<string, number>()
  for (const note of data.studyNotes) {
    if (!note.examId) continue
    noteCountByExamId.set(note.examId, (noteCountByExamId.get(note.examId) ?? 0) + 1)
  }
  const selectedTaskLinkedNotes = selectedTask
    ? data.studyNotes.filter((note) => note.taskId === selectedTask.id)
    : []
  const submissionTask = submissionModal
    ? (data.tasks.find((task) => task.id === submissionModal.taskId) ?? null)
    : null
  const submissionCourse = submissionTask?.courseId
    ? (data.courses.find((course) => course.id === submissionTask.courseId) ?? null)
    : null
  const submissionLinkedNotes = submissionTask
    ? data.studyNotes.filter((note) => note.taskId === submissionTask.id)
    : []
  const activePrimaryNav: NavigateTarget | null =
    route === 'dashboard' || route === 'calendar'
      ? 'dashboard'
      : isCourseRoute
        ? 'courses'
        : isTasksRoute
          ? 'tasks'
          : null
  const unreadNoticeCount = data.notices.filter((notice) => notice.read === false).length

  const handleTopSync = (): void => {
    if (chaoxingConnected) {
      void handleChaoxingSync(true).catch(() => undefined)
    } else {
      void handleStartLogin()
    }
  }

  const page: JSX.Element =
    route === 'dashboard' || route === 'calendar' ? (
      <Dashboard
        courses={data.courses}
        tasks={data.tasks}
        exams={data.exams}
        studyNotes={data.studyNotes}
        notices={data.notices}
        activitiesSnapshot={activitiesSnapshot}
        activitiesLoading={activitiesLoading}
        readOnly={isWorkspaceReadOnly}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        autoSyncError={autoSyncError}
        autoRefreshMinutes={data.settings.autoRefreshMinutes}
        weekStartsOn={data.settings.calendarWeekStartsOn}
        theme={data.settings.theme}
        scheduleAdjustments={data.settings.scheduleAdjustments}
        onOpenTask={(task) => setSelectedTaskId(task.id)}
        onOpenTaskInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenCourse={handlePaletteCourse}
        onOpenCourseByKey={handleOpenCourseByActivityKey}
        onOpenActivity={handleOpenActivity}
        onOpenNote={focusNoteInWorkspace}
        onToggleTask={(task) => void handleToggleTask(task)}
        onArchiveTask={(task, archived) => void handleArchiveTask(task, archived)}
        onCreateTask={() => openNewTaskEditor()}
        onQuickSync={handleTopSync}
        onRefreshActivities={() => void handleRefreshActivities()}
        onOpenActivityOfficial={(url) =>
          void openPortalUrlWithFeedback(url, '已在官方页面打开课堂活动')
        }
        onExportScheduleIcs={() => void handleExportScheduleIcs()}
        onConnectChaoxing={() => void handleStartLogin()}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onToggleTheme={handlePaletteTheme}
        onOpenChaoxingHome={() => void handleOpenChaoxingHome()}
        onNavigate={navigate}
      />
    ) : isCourseRoute ? (
      <CourseWorkspace
        courses={data.courses}
        chapters={data.chapters}
        points={data.studyPoints}
        tasks={data.tasks}
        materials={data.materials}
        studyNotes={data.studyNotes}
        exams={data.exams}
        notices={data.notices}
        downloads={downloads}
        readOnly={isWorkspaceReadOnly}
        authenticated={chaoxingConnected}
        onConnectChaoxing={() => void handleStartLogin()}
        onQuickSync={handleTopSync}
        localFiles={materialLocalFiles}
        onOpenLocalMaterial={(materialId) =>
          void handleDownloadAction('已打开文件', () => api.materials.openLocal(materialId))
        }
        onRevealLocalMaterial={(materialId) =>
          void handleDownloadAction('已在文件夹中定位', () => api.materials.revealLocal(materialId))
        }
        onRefreshLocalFiles={refreshMaterialLocalFiles}
        onRecordDownload={recordTrackedDownload}
        selectedCourseId={studyCourseId}
        onSelectCourse={setStudyCourseId}
        focusCourseId={courseFocusId ?? studyFocusCourseId ?? materialFocusCourseId}
        focusChapterId={studyFocusChapterId}
        focusTab={courseFocusTab ?? (route === 'materials' ? 'materials' : null)}
        focusNoteId={courseFocusNoteId}
        focusMaterialId={courseFocusMaterialId}
        focusActivityId={courseFocusActivityId}
        onFocusHandled={() => {
          setCourseFocusId(null)
          setStudyFocusCourseId(null)
          setMaterialFocusCourseId(null)
        }}
        onFocusChapterHandled={() => setStudyFocusChapterId(null)}
        onFocusTabHandled={() => setCourseFocusTab(null)}
        onFocusNoteHandled={() => setCourseFocusNoteId(null)}
        onFocusMaterialHandled={() => setCourseFocusMaterialId(null)}
        onFocusActivityHandled={() => setCourseFocusActivityId(null)}
        downloadPanelOpen={materialDownloadsOpen}
        onDownloadPanelHandled={() => setMaterialDownloadsOpen(false)}
        onToggleFavorite={(course) => handleToggleFavorite(course.id, course.favorite)}
        onOpenOfficial={(course) => {
          const url = getCourseOfficialUrl(course)
          if (!url) {
            notify('error', '该课程暂无可靠的学习通官方入口')
            return
          }
          void openPortalUrlWithFeedback(
            url,
            `已在学习通打开「${course.name}」课程页`,
            '学习通登录状态已失效，已跳转至登录页；请先登录后再进入课程页'
          )
        }}
        onOpenPortalUrl={(url, message) => {
          void openPortalUrlWithFeedback(url, message ?? '已在学习通官方页面打开')
        }}
        onRetryCourse={handleChaoxingRetryCourse}
        onTogglePoint={handleTogglePoint}
        onOpenChapter={handleOpenChapterInPortal}
        onOpenResource={handleOpenResourceInPortal}
        onOpenTask={(task) => setSelectedTaskId(task.id)}
        onOpenTaskInPortal={(task) => void handleOpenTaskInPortal(task)}
        onToggleTask={(task) => void handleToggleTask(task)}
        onArchiveTask={(task, archived) => void handleArchiveTask(task, archived)}
        onDownloadMaterial={handleMaterialDownload}
        onPreviewMaterial={(material) => void handlePreviewMaterial(material)}
        onOpenPdfPreview={(target) => setPdfPreviewTarget(target)}
        onOpenDownload={(download) =>
          void handleDownloadAction('已打开文件', () => api.portal.openDownload(download.id))
        }
        onRevealDownload={(download) =>
          void handleDownloadAction('已在文件夹中定位', () =>
            api.portal.revealDownload(download.id)
          )
        }
        onCancelDownload={(download) =>
          void handleDownloadAction('已取消下载', async () =>
            api.portal.cancelDownload(download.id)
          )
        }
        onRetryDownload={(download) => {
          notify('info', '正在重新发起下载')
          void api.portal.retryDownload(download.id).catch((error: unknown) => {
            notify('error', errorMessage(error))
          })
        }}
        onDeleteDownload={(download) =>
          void handleDownloadAction('已删除下载记录', async () => {
            await api.portal.deleteDownload(download.id)
            setDownloads((previous) => previous.filter((item) => item.id !== download.id))
          })
        }
        onClearDownloads={() =>
          void handleDownloadAction('已清除未进行中的下载记录', async () => {
            await api.portal.clearDownloads()
            setDownloads((previous) => previous.filter((item) => item.state === 'progressing'))
          })
        }
        onCreateTaskForCourse={(courseId) => openNewTaskEditor({ defaultCourseId: courseId })}
        onCreateNote={handleCreateNote}
        onUpdateNote={handleUpdateNote}
        onDeleteNote={handleDeleteNote}
        onExportNoteMarkdown={handleExportNoteMarkdown}
        onOpenChapterNote={handleOpenChapterNote}
        onOpenMaterialNote={handleOpenMaterialNote}
        onOpenExamReviewNote={handleOpenExamReviewNote}
        onSendNoteToHomeworkSubmission={(task, note) =>
          setSubmissionModal({ taskId: task.id, initialImportNote: note })
        }
        onCreateTaskFromNotice={handleCreateTaskFromNotice}
        onSaveNoticeAsNote={handleSaveNoticeAsNote}
        onViewAllExams={() => navigate('exams')}
        onViewAllNotices={() => navigate('notices')}
        activitiesSnapshot={activitiesSnapshot}
        activitiesLoading={activitiesLoading}
        onRefreshActivities={(courseKey) => void handleRefreshActivities(courseKey)}
        onToggleCourseActivityIgnored={(courseKey, ignored) =>
          void handleToggleCourseActivityIgnored(courseKey, ignored)
        }
        scoreOverviewByCourse={scoreOverviewByCourse}
        scoreLoadingCourseId={scoreLoadingCourseId}
        onRefreshCourseScore={(course) => void handleRefreshCourseScore(course)}
        notify={notify}
      />
    ) : isTasksRoute ? (
      <Tasks
        tasks={data.tasks}
        courses={data.courses}
        exams={data.exams}
        authenticated={chaoxingConnected}
        readOnly={isWorkspaceReadOnly}
        dataUpdatedAt={lastCompleteSyncAt}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        autoSyncError={autoSyncError}
        autoRefreshMinutes={data.settings.autoRefreshMinutes}
        focusCourseId={taskFocusCourseId}
        focusedExamId={focusedExamId}
        initialView={route === 'records' ? 'records' : route === 'exams' ? 'exams' : 'list'}
        onFocusHandled={() => setTaskFocusCourseId(null)}
        onConsumeFocusedExam={() => setFocusedExamId(null)}
        onCreate={() => openNewTaskEditor()}
        onOpen={(task) => setSelectedTaskId(task.id)}
        onOpenInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenCourse={handlePaletteCourse}
        onOpenExamReviewNote={handleOpenExamReviewNote}
        noteCountByExamId={noteCountByExamId}
        onConnectChaoxing={() => void handleStartLogin()}
        onQuickSync={handleTopSync}
        onOpenChaoxingHome={() => void handleOpenChaoxingHome()}
        onEdit={(task) => setEditor({ task })}
        onToggle={(task) => void handleToggleTask(task)}
        onArchive={(task, archived) => void handleArchiveTask(task, archived)}
        onDelete={requestDelete}
      />
    ) : route === 'notices' ? (
      <Notices
        notices={data.notices}
        courses={data.courses}
        authenticated={chaoxingConnected}
        onConnectChaoxing={() => void handleStartLogin()}
        onQuickSync={handleTopSync}
        focusCourseName={noticeFocusCourseName}
        focusedNoticeId={focusedNoticeId}
        onFocusHandled={() => setNoticeFocusCourseName(null)}
        onConsumeFocusedNotice={() => setFocusedNoticeId(null)}
        onOpenCourse={handlePaletteCourse}
        onCreateTaskFromNotice={handleCreateTaskFromNotice}
        onSaveNoticeAsNote={handleSaveNoticeAsNote}
      />
    ) : (
      <Settings
        settings={data.settings}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        appInfo={data.appInfo}
        reminderRuntime={data.reminderRuntime}
        updateState={updateState}
        onCheckUpdate={handleCheckUpdate}
        onDownloadUpdate={handleDownloadUpdate}
        onCancelUpdateDownload={handleCancelUpdateDownload}
        onInstallUpdate={handleInstallUpdate}
        onOpenUpdateRelease={handleOpenUpdateRelease}
        onUpdateSettings={handleSettingsUpdate}
        onSyncRun={() => handleSyncRun({ silent: true })}
        onChaoxingCheck={handleChaoxingCheck}
        onChaoxingSync={(force) => handleChaoxingSync(force, { silent: true })}
        onCancelSync={handleCancelSync}
        accountBusy={accountBusy}
        onConnectChaoxing={() => void handleStartLogin()}
        onLogout={() => void handleLogout()}
        onOpenChaoxingHome={handleOpenChaoxingHome}
        onImported={async () => {
          await refreshBootstrap()
        }}
        onOpenQuickStart={() => setQuickStartOpen(true)}
        notify={notify}
      />
    )

  return (
    <div className="app-shell c3-shell studio-shell" data-route={route}>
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
            <span className="studio-brand-mark">
              <Atom size={13} />
            </span>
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

        <nav className="studio-pill-nav" aria-label="主导航">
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
            {unreadNoticeCount > 0 ? <span className="studio-status-dot unread" /> : null}
          </button>

          <button
            type="button"
            className="studio-icon-btn titlebar-status"
            onClick={handleTopSync}
            disabled={isSyncingNow}
            aria-label={topbarSyncIndicator.label}
            title={topbarSyncIndicator.tooltip}
          >
            <RefreshCw size={13} className={isSyncingNow ? 'spin' : undefined} />
            <span className={`studio-status-dot ${topbarSyncIndicator.tone}`} />
          </button>

          <TopbarZoomMenu
            uiZoom={data.settings.uiZoom}
            open={zoomMenuOpen}
            menuRef={zoomMenuRef}
            onToggleOpen={() => setZoomMenuOpen((open) => !open)}
            onSetUiZoom={handleSetUiZoom}
          />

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
              setMaterialDownloadsOpen(true)
              navigate('courses')
            }}
            onOpenQuickStart={() => {
              setAccountMenuOpen(false)
              setQuickStartOpen(true)
            }}
            onToggleTheme={handlePaletteTheme}
            onOpenExternalHome={() => {
              setAccountMenuOpen(false)
              void window.studynext.app.openExternal('https://i.chaoxing.com/base')
            }}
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

      {isSyncingNow ? (
        <div className="studio-sync-progress-bar" role="status" aria-live="polite">
          <span className="studio-sync-progress-main">
            <RefreshCw size={12} className="spin" aria-hidden="true" />
            <span>{syncProgress?.message || '正在后台同步学习通数据，你可继续浏览页面…'}</span>
            {syncProgress && syncProgress.total > 0 ? (
              <span className="studio-sync-progress-step">
                {syncProgress.current}/{syncProgress.total}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            className="studio-sync-progress-cancel"
            onClick={() => void handleCancelSync()}
            disabled={cancellingSync}
          >
            {cancellingSync ? '正在取消…' : '取消同步'}
          </button>
        </div>
      ) : null}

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

      <main className="main-scroll studio-main" ref={mainScrollRef} aria-label={ROUTE_TITLE[route]}>
        {page}
      </main>

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        courses={data.courses}
        tasks={data.tasks}
        exams={data.exams}
        materials={data.materials}
        notes={data.studyNotes}
        notices={data.notices}
        activities={activitiesSnapshot?.activities}
        chapters={data.chapters}
        onNavigate={navigate}
        onOpenTask={(task) => setSelectedTaskId(task.id)}
        onOpenCourse={handlePaletteCourse}
        onOpenChapter={(courseId, chapterId) => {
          setStudyCourseId(courseId)
          setCourseFocusId(courseId)
          setStudyFocusChapterId(chapterId)
          setCourseFocusTab('chapters')
          navigate('courses')
        }}
        onOpenMaterial={handlePaletteMaterial}
        onOpenNote={focusNoteInWorkspace}
        onOpenNotice={handlePaletteNotice}
        onOpenExam={handlePaletteExam}
        onOpenActivity={handleOpenActivity}
        onCreateTask={() => openNewTaskEditor()}
        onCreateNote={handlePaletteCreateNote}
        onOpenDownloads={() => {
          setMaterialDownloadsOpen(true)
          navigate('courses')
        }}
        onRefresh={() => void handleChaoxingSync(true).catch(() => undefined)}
        onExportIcs={() => void handleExportScheduleIcs()}
        onRefreshActivities={() => void handleRefreshActivities()}
        onOpenQuickStart={() => setQuickStartOpen(true)}
        onToggleTheme={handlePaletteTheme}
        onZoomIn={() => handleSetUiZoom((dataRef.current?.settings.uiZoom ?? 1) + UI_ZOOM_STEP)}
        onZoomOut={() => handleSetUiZoom((dataRef.current?.settings.uiZoom ?? 1) - UI_ZOOM_STEP)}
        onZoomReset={() => handleSetUiZoom(1)}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {portalOverlayOpen ? (
        <div className="portal-overlay studio-portal-overlay">
          <Portal
            entries={data.officialEntries}
            launchEntryId={portalLaunch}
            uiZoom={data.settings.uiZoom}
            suspended={portalSuspended}
            stagedBanner={portalStagedBanner}
            onDismissStagedBanner={() => setPortalStagedBanner(null)}
            onLaunchHandled={handleLaunchHandled}
            onClose={() => {
              setPortalStagedBanner(null)
              closePortal()
            }}
            onLogout={handleLogout}
            notify={notify}
          />
        </div>
      ) : null}

      {loginDialogOpen ? (
        <LoginDialog
          onClose={() => setLoginDialogOpen(false)}
          onAuthenticated={handleLoginAuthenticated}
          busy={accountBusy}
          notify={notify}
        />
      ) : null}

      {editor ? (
        <TaskEditor
          key={
            editor.task?.id ??
            `new-task-${editor.defaultCourseId ?? 'none'}-${editor.initialDraft?.title ?? ''}`
          }
          task={editor.task}
          defaultCourseId={editor.defaultCourseId ?? null}
          initialDraft={editor.initialDraft ?? null}
          courses={data.courses}
          defaultReminderOffsets={data.settings.defaultReminderOffsets}
          onClose={() => setEditor(null)}
          onSubmit={handleSaveTask}
        />
      ) : null}

      {selectedTask ? (
        <TaskDetail
          key={selectedTask.id}
          task={selectedTask}
          onTaskRefreshed={handleTaskRefreshed}
          course={selectedCourse}
          linkedNotes={selectedTaskLinkedNotes}
          readOnly={isWorkspaceReadOnly}
          onClose={() => setSelectedTaskId(null)}
          onOpenInPortal={() => void handleOpenTaskInPortal(selectedTask)}
          onOpenSubmissionWorkbench={(task) => {
            setSelectedTaskId(null)
            setSubmissionModal({ taskId: task.id })
          }}
          onOpenNote={focusNoteInWorkspace}
          onCreateTaskNote={isWorkspaceReadOnly ? undefined : handleCreateTaskNote}
          onOpenCourse={
            selectedCourse
              ? () => {
                  setSelectedTaskId(null)
                  setCourseFocusId(selectedCourse.id)
                  navigate('courses')
                }
              : undefined
          }
          onEdit={() => {
            setEditor({ task: selectedTask })
            setSelectedTaskId(null)
          }}
          onDelete={() => requestDelete(selectedTask)}
          onToggle={() => handleToggleTask(selectedTask)}
          onArchive={(archived) => handleArchiveTask(selectedTask, archived)}
        />
      ) : null}

      {submissionTask ? (
        <HomeworkSubmissionModal
          task={submissionTask}
          course={submissionCourse}
          linkedNotes={submissionLinkedNotes}
          {...(submissionModal?.initialImportNote
            ? { initialImportNote: submissionModal.initialImportNote }
            : {})}
          readOnly={isWorkspaceReadOnly}
          onClose={() => setSubmissionModal(null)}
          onStaged={(result: HomeworkStageResult, task: Task) => {
            setSubmissionModal(null)
            setSelectedTaskId(null)
            setPortalLaunch(null)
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
                const warningSuffix =
                  warnings.length > 0 ? `；另有提示：${warnings.join('；')}` : ''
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
          }}
          onNeedsLogin={() => {
            setSubmissionModal(null)
            handleStartLogin()
          }}
          onRefreshTasks={() => void refreshBootstrap().catch(() => undefined)}
          notify={notify}
        />
      ) : null}

      {confirmTask ? (
        <ConfirmDialog
          title="删除任务？"
          message={`“${confirmTask.title}”及其提醒规则将被永久删除，此操作无法撤销。`}
          warning={`截止时间：${formatDateTime(confirmTask.dueAt)}（${formatTime(confirmTask.dueAt)}）`}
          confirmLabel="删除任务"
          danger
          busy={deleting}
          onCancel={() => setConfirmTask(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}

      {pdfPreviewTarget ? (
        <PdfPreviewModal target={pdfPreviewTarget} onClose={() => setPdfPreviewTarget(null)} />
      ) : null}

      {quickStartOpen ? (
        <Modal
          wide
          title="快速开始 · StudyNext"
          subtitle="5 步掌握核心功能 · 随时可从账号菜单、设置或 Ctrl+K 重新打开"
          onClose={() => setQuickStartOpen(false)}
        >
          <QuickStartGuide
            mode="modal"
            context={{
              authenticated: chaoxingConnected,
              courseCount: data.courses.length,
              taskCount: data.tasks.length,
              noteCount: data.studyNotes.length
            }}
            theme={data.settings.theme}
            onConnectChaoxing={() => void handleStartLogin()}
            onCreateTask={() => {
              setQuickStartOpen(false)
              openNewTaskEditor()
            }}
            onNavigate={navigate}
            onOpenCommandPalette={() => setCommandOpen(true)}
            onToggleTheme={handlePaletteTheme}
            onClose={() => setQuickStartOpen(false)}
          />
        </Modal>
      ) : null}
    </div>
  )
}
