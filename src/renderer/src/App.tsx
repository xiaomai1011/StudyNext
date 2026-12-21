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
  AppSettings,
  AppUpdateState,
  BootstrapData,
  ChaoxingSessionStatus,
  Course,
  CourseScoreOverviewDto,
  HomeworkDraftSummary,
  HomeworkStageResult,
  JwxtAuthState,
  JwxtOpenLoginOptions,
  JwxtSnapshot,
  JwxtStatus,
  StudyPoint,
  SyncStatus,
  Task,
  TaskUpsertInput
} from '@shared/types'
import { UI_ZOOM_MAX, UI_ZOOM_MIN, UI_ZOOM_STEP } from '@shared/constants'
import { isJwxtAutoSyncAdapterKind } from '@shared/jwxt-contract'
import { addLocalDays, startOfLocalDay } from '@shared/domain'
import {
  isJwxtEligibleForTopbarSync,
  resolveTopbarSyncButtonMeta,
  resolveUnifiedSyncOverlay
} from '@shared/platform-sync'
import { isPlatformTask, isTaskActionable } from '@shared/task-state'
import { formatTaskCompletionWhisper, isDueBefore } from '@shared/today-delight'
import type { NoticeTaskDraft } from '@shared/notes'
import {
  isChaoxingSecurityBlocked,
  resolveLastCompleteSyncAt,
  resolveTopbarSyncIndicator
} from '@shared/sync-feedback'
import {
  SyncController,
  type ManualSyncResult,
  type SyncCoordinatorSnapshot,
  type SyncRunResult
} from '@shared/sync-controller'
import { useAccountMenu } from './hooks/useAccountMenu'
import { useActivitiesAndScores } from './hooks/useActivitiesAndScores'
import { useAppNavigation } from './hooks/useAppNavigation'
import { usePortalAndDownloads } from './hooks/usePortalAndDownloads'
import { useStudyNotesWorkflow } from './hooks/useStudyNotesWorkflow'
import { useSyncScheduler } from './hooks/useSyncScheduler'
import { useJwxt } from './hooks/useJwxt'
import { useUnipus } from './hooks/useUnipus'
import { useExternalConnectors } from './hooks/useExternalConnectors'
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
import type { IncrementalRefreshResult } from '@shared/bootstrap-refresh'
import { errorMessage, relativeTime, reminderOffsetLabel } from './lib/format'
import { workspaceCapabilities, READ_ONLY_WORKSPACE_HINT } from './lib/workspace-capabilities'
/** 教务会话态 → 账号菜单胶囊：已配置但从未登录时是平静的「未登录」，而不是「已过期」。 */
function jwxtSecondaryStatus(authState: JwxtAuthState): 'connected' | 'expired' | 'idle' {
  if (authState === 'authenticated') return 'connected'
  if (authState === 'expired') return 'expired'
  return 'idle'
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
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [pdfPreviewTarget, setPdfPreviewTarget] = useState<PdfPreviewTarget | null>(null)
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false)
  const [materialDownloadsOpen, setMaterialDownloadsOpen] = useState(false)
  // 统一下载管理：全局弹窗（任何页面可用）与 Portal 内置抽屉（原生视图下不被遮挡）。
  const [globalDownloadsOpen, setGlobalDownloadsOpen] = useState(false)
  const [portalDownloadsOpen, setPortalDownloadsOpen] = useState(false)
  const zoomMenuRef = useRef<HTMLDivElement | null>(null)
  const toastSeq = useRef(0)
  const toastTimers = useRef<number[]>([])
  const dataRef = useRef<BootstrapData | null>(null)
  const commandOpenRef = useRef(commandOpen)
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

  const nav = useAppNavigation({
    api,
    closePortal,
    portalOverlayOpenRef,
    setPortalLaunch,
    setAccountMenuOpen,
    dataRef,
    notify,
    onFocusTask: (taskId) => {
      setSelectedTaskId(taskId)
      pendingMissingFocusRef.current = taskId
    },
    onRouteChange: () => invalidateChapterResourceIntentRef.current()
  })
  const { navigate } = nav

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

  const unipus = useUnipus({
    api,
    data,
    dataRef,
    setData,
    refreshBootstrap,
    refreshBootstrapIncremental,
    getSnapshotIdentity: snapshotIdentity,
    notify,
    setAccountMenuOpen,
    openPortal,
    navigate
  })
  const recoverPendingSession = unipus.recoverPendingSession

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
          !isChaoxingSecurityBlocked(snapshot?.chaoxing) &&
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
        !isChaoxingSecurityBlocked(snapshot?.chaoxing) &&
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
        // 启动竞态：主进程在窗口就绪后异步恢复 U校园 持久会话（unipus.checkAuth()），
        // bootstrap() 可能先返回待检查状态。复用主进程的会话检查，
        // 以便顶栏、设置页和自动同步调度及时收到验证结果。
        recoverPendingSession(next, () => alive)
      })
      .catch((error: unknown) => {
        if (!alive) return
        setFatal(errorMessage(error))
        setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [api, recoverPendingSession, setData])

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
    const unsubReminder = api.app.onReminder((event) => {
      notify('info', `DDL 提醒：${event.taskTitle}（${reminderOffsetLabel(event.offsetMinutes)}）`)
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
      unsubReminder()
      unsubMaximized()
    }
  }, [api, notify])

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
    studyCourseId: nav.studyCourseId,
    notify,
    onFocusNote: (targetCourseId, noteId) => {
      if (targetCourseId) {
        nav.setStudyCourseId(targetCourseId)
        nav.setCourseFocusId(targetCourseId)
      }
      nav.setCourseFocusTab('notes')
      nav.setCourseFocusNoteId(noteId)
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
  const externalConnectors = useExternalConnectors({ api, refreshBootstrap, notify })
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
  const jwxtStatus = data.jwxt?.status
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
  const jwxtSyncEligible = isJwxtEligibleForTopbarSync(jwxtStatus, jwxt.busy, jwxt.syncing)
  const syncOverlay = resolveUnifiedSyncOverlay({
    chaoxing: {
      syncing: isSyncingNow,
      cancelling: syncSnapshot.cancelling,
      progress: syncProgress
    },
    unipus: {
      syncing: unipus.syncing,
      cancelling: unipus.cancelling,
      progress: unipus.progress
    },
    jwxt: {
      syncing: jwxt.syncing,
      cancelling: jwxt.cancelling,
      liveModuleStates: jwxt.liveModuleStates,
      status: jwxtStatus ?? null
    },
    external: externalConnectors.syncChannels
  })
  const topbarSyncMeta = resolveTopbarSyncButtonMeta({
    baseIndicator: topbarSyncIndicator,
    overlay: syncOverlay,
    unipusAuthenticated: unipus.authenticated,
    unipusConnected: unipus.connected,
    jwxtAuthenticated: jwxtStatus?.authState === 'authenticated',
    jwxtAutoSyncSupported: isJwxtAutoSyncAdapterKind(jwxtStatus?.adapterKind),
    extraSyncedLabels: externalConnectors.eligibleLabels
  })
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
    feedbackOpen ||
    accountMenuOpen ||
    zoomMenuOpen ||
    Boolean(pdfPreviewTarget) ||
    globalDownloadsOpen ||
    Boolean(editor) ||
    Boolean(selectedTask) ||
    Boolean(submissionModal) ||
    Boolean(confirmTask) ||
    loginDialogOpen ||
    unipus.loginOpen ||
    unipus.logoutOpen ||
    jwxt.captureModalOpen ||
    jwxt.skeletonModalOpen ||
    jwxt.logoutOpen ||
    jwxt.untrustedDomain !== null
  const handleTopSync = (): void => {
    if (chaoxingConnected) {
      void handleChaoxingSync(true).catch(() => undefined)
    } else {
      void handleStartLogin()
    }
    // 低噪：U校园 未登录/已过期时顶栏刷新只同步学习通，不触发 U校园 同步，也不弹任何 U校园 错误提示。
    if (unipus.syncEligible) {
      void unipus.handleSync(true)
    }
    if (jwxtSyncEligible) {
      void jwxt.handleSync()
    }
    externalConnectors.syncEligible()
  }
  const handleTopCancelSync = (): void => {
    if (syncSnapshot.isSyncing) void handleCancelSync()
    if (unipus.syncing) unipus.handleCancel()
    if (jwxt.syncing) void jwxt.handleCancel()
    externalConnectors.cancelAll()
  }
  const unipusTopbar = unipus.buildTopbar(data.unipus)

  const updateActions = {
    handleDownloadUpdate,
    handleCancelUpdateDownload,
    handleInstallUpdate,
    handleOpenUpdateRelease
  }

  // 教务系统：仅在已配置时出现在账号菜单；未接入时零痕迹。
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
          nav.setFocusJwxtSettings(true)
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
    handleOpenSkeleton: () => jwxt.handleOpenSkeleton(),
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
    onConfirmLogout: (options) => void jwxt.handleLogout(options),
    skeletonOpen: jwxt.skeletonModalOpen,
    skeletonReport: jwxt.skeletonReport,
    skeletonLoading: jwxt.skeletonLoading,
    skeletonSaving: jwxt.skeletonSaving,
    skeletonError: jwxt.skeletonError,
    onCloseSkeleton: () => jwxt.setSkeletonModalOpen(false),
    onOpenSkeleton: () => jwxt.handleOpenSkeleton(),
    onRerunSkeleton: () => void jwxt.handleRunSkeletonCapture(),
    onSaveSkeletonFile: (format) => void jwxt.handleSaveSkeletonFile(format),
    onCopySkeletonIssue: () => void jwxt.handleCopySkeletonIssue()
  }
  const navigation = nav.navigation
  const sync = {
    effectiveSyncStatus,
    lastCompleteSyncAt,
    autoSyncError,
    isSyncingNow,
    syncSnapshot,
    topbarSyncIndicator,
    syncOverlay,
    topbarSyncMeta,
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
    feedbackOpen,
    setFeedbackOpen,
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
    <div className="app-shell c3-shell studio-shell" data-route={nav.route}>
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

      <main className="main-scroll studio-main" ref={nav.mainScrollRef} aria-label={nav.routeTitle}>
        <AppMainView
          key={viewData.appInfo.workspace.id}
          data={viewData}
          navigation={navigation}
          capabilities={capabilities}
          onCourseViewChange={nav.onCourseViewChange}
          onTaskViewChange={nav.onTaskViewChange}
          restoredTaskView={nav.restoredTaskView}
          focusUnipusSettings={unipus.focusUnipusSettings}
          onUnipusSettingsFocused={() => unipus.setFocusUnipusSettings(false)}
          focusJwxtSettings={nav.focusJwxtSettings}
          onJwxtSettingsFocused={() => nav.setFocusJwxtSettings(false)}
          jwxtActions={jwxtConnectorActions}
          externalConnectors={externalConnectors}
          handleOpenExam={nav.handlePaletteExam}
          unipus={data.unipus}
          unipusExpiredDismissed={unipus.expiredDismissed}
          onDismissUnipusExpired={() => unipus.setExpiredDismissed(true)}
          unipusActions={unipus.actions}
          sync={sync}
          activities={activities}
          notes={notes}
          account={account}
          portal={portal}
          api={api}
          updateActions={updateActions}
          handleCheckUpdate={handleCheckUpdate}
          updateState={updateState}
          courseFocus={nav.courseFocus}
          panels={panels}
          taskFocusCourseId={nav.taskFocusCourseId}
          setTaskFocusCourseId={nav.setTaskFocusCourseId}
          focusedExamId={nav.focusedExamId}
          setFocusedExamId={nav.setFocusedExamId}
          noticeFocusCourseName={nav.noticeFocusCourseName}
          setNoticeFocusCourseName={nav.setNoticeFocusCourseName}
          focusedNoticeId={nav.focusedNoticeId}
          setFocusedNoticeId={nav.setFocusedNoticeId}
          taskActions={taskActions}
          handlePaletteCourse={nav.handlePaletteCourse}
          handleOpenCourseByActivityKey={nav.handleOpenCourseByActivityKey}
          handleOpenActivity={nav.handleOpenActivity}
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
          unipus.setFocusUnipusSettings(true)
        }}
        chaoxingConnected={chaoxingConnected}
        unipusConnected={unipus.connected}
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
        courseFocus={nav.courseFocus}
        navigation={navigation}
        handlePaletteCourse={nav.handlePaletteCourse}
        handlePaletteMaterial={nav.handlePaletteMaterial}
        handlePaletteNotice={nav.handlePaletteNotice}
        handlePaletteExam={nav.handlePaletteExam}
        handleOpenActivity={nav.handleOpenActivity}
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
        unipusLogin={unipus.loginDialog}
        unipusLogout={unipus.logoutDialog}
        jwxtModals={jwxtModals}
        onOpenJwxtSettings={() => nav.setFocusJwxtSettings(true)}
        notify={notify}
      />
    </div>
  )
}
