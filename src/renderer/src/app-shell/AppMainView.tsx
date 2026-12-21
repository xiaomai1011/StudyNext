import { useRef, useState, type ComponentProps, type JSX } from 'react'
import { getCourseOfficialUrl } from '@shared/course-context'
import { resolveUnipusPortalTargetUrl } from '@shared/portal-url'
import { mergeEffectiveScheduleAdjustments } from '@shared/jwxt-url'
import { dataSourceLabel, isExternalConnectorId } from '@shared/platform-connector'
import type {
  AppSettings,
  AppUpdateState,
  BootstrapData,
  ChaoxingSessionStatus,
  Course,
  NavigateTarget,
  StudyNextApi,
  StudyPoint,
  SyncStatus,
  UnipusSessionStatus
} from '@shared/types'
import type {
  ManualSyncResult,
  SyncCoordinatorSnapshot,
  SyncRunResult
} from '@shared/sync-controller'
import type { TopbarSyncIndicator } from '@shared/sync-feedback'
import type { TopbarSyncButtonMeta, UnifiedSyncOverlayState } from '@shared/platform-sync'
import type { ToastKind } from '../components/ToastStack'
import type { useAccountMenu } from '../hooks/useAccountMenu'
import type { UseActivitiesAndScoresResult } from '../hooks/useActivitiesAndScores'
import type { UsePortalAndDownloadsResult } from '../hooks/usePortalAndDownloads'
import type { UseStudyNotesWorkflowResult } from '../hooks/useStudyNotesWorkflow'
import type { ExternalConnectorsActions } from '../hooks/useExternalConnectors'
import type { WorkspaceCapabilities } from '../lib/workspace-capabilities'
import { createNoteDraftStore } from '../lib/note-drafts'
import { errorMessage } from '../lib/format'
import { Dashboard } from '../pages/Dashboard'
import { CourseWorkspace, type CourseWorkspaceTab } from '../pages/CourseWorkspace'
import { Tasks } from '../pages/Tasks'
import { Notices } from '../pages/Notices'
import { Settings } from '../pages/Settings'
import type { JwxtConnectorActions } from '../pages/settings/JwxtConnectorCard'
import type { AppPanels, AppTaskActions } from './AppModals'
import type { AppUpdateActions } from './AppTopbar'

/** 主导航顺序：决定顶层路由切换时的方向感（向前 / 向后 / 淡入）。 */
const PRIMARY_ROUTE_ORDER = ['dashboard', 'courses', 'tasks', 'notices', 'settings'] as const

type PrimaryRoute = (typeof PRIMARY_ROUTE_ORDER)[number]

type RouteDirection = 'forward' | 'backward' | 'fade'

/**
 * 把细粒度路由折叠成一级路由。只有一级路由真正变化时才切换过渡 key，
 * 因此 `courses` / `study` / `materials` 内部切课或切子标签绝不会重挂载 CourseWorkspace。
 */
function resolvePrimaryRoute(
  route: NavigateTarget,
  isCourseRoute: boolean,
  isTasksRoute: boolean
): PrimaryRoute {
  if (route === 'dashboard' || route === 'calendar') return 'dashboard'
  if (isCourseRoute) return 'courses'
  if (isTasksRoute) return 'tasks'
  if (route === 'notices') return 'notices'
  return 'settings'
}

export interface AppNavigation {
  route: NavigateTarget
  navigate: (target: NavigateTarget) => void
  isCourseRoute: boolean
  isTasksRoute: boolean
}

export interface AppSync {
  effectiveSyncStatus: SyncStatus
  lastCompleteSyncAt: string | null
  autoSyncError: string | null
  isSyncingNow: boolean
  syncSnapshot: Pick<SyncCoordinatorSnapshot, 'progress' | 'cancelling'>
  topbarSyncIndicator: TopbarSyncIndicator
  handleTopSync: () => void
  handleSyncRun: (options?: { silent?: boolean }) => Promise<SyncRunResult>
  handleChaoxingCheck: () => Promise<ChaoxingSessionStatus>
  handleChaoxingSync: (force?: boolean, options?: { silent?: boolean }) => Promise<ManualSyncResult>
  handleCancelSync: () => Promise<boolean>
  /** 顶栏「取消同步」：同时取消学习通、U校园与教务系统（仅取消进行中的那一侧）。 */
  handleTopCancelSync: () => void
  /** 多平台统一同步浮层状态（学习通 + U校园 + 教务系统）。 */
  syncOverlay?: UnifiedSyncOverlayState | undefined
  /** 顶栏同步按钮的标签与提示（含多平台信息）。 */
  topbarSyncMeta?: TopbarSyncButtonMeta | undefined
}

export interface UnipusActions {
  handleStartLogin: () => void
  handleOpenPortal: () => void
  handleSync: (force?: boolean) => Promise<void>
  handleCancel: () => void
  handleCheck: () => Promise<void>
  handleOpenLogout: () => void
  handleLogout: (options: { clearLocalData: boolean }) => Promise<void>
  syncing: boolean
  cancelling: boolean
}

export interface CourseFocusProps {
  studyCourseId: string | null
  setStudyCourseId: (id: string | null) => void
  courseFocusId: string | null
  setCourseFocusId: (id: string | null) => void
  studyFocusCourseId: string | null
  setStudyFocusCourseId: (id: string | null) => void
  materialFocusCourseId: string | null
  setMaterialFocusCourseId: (id: string | null) => void
  studyFocusChapterId: string | null
  setStudyFocusChapterId: (id: string | null) => void
  courseFocusTab: CourseWorkspaceTab | null
  setCourseFocusTab: (tab: CourseWorkspaceTab | null) => void
  courseFocusNoteId: string | null
  setCourseFocusNoteId: (id: string | null) => void
  courseFocusMaterialId: string | null
  setCourseFocusMaterialId: (id: string | null) => void
  courseFocusActivityId: string | null
  setCourseFocusActivityId: (id: string | null) => void
}

interface AppMainViewProps {
  data: BootstrapData
  navigation: AppNavigation
  capabilities: WorkspaceCapabilities
  onCourseViewChange: NonNullable<ComponentProps<typeof CourseWorkspace>['onViewContextChange']>
  onTaskViewChange: NonNullable<ComponentProps<typeof Tasks>['onViewChange']>
  restoredTaskView: ComponentProps<typeof Tasks>['initialView'] | null
  focusUnipusSettings: boolean
  onUnipusSettingsFocused: () => void
  focusJwxtSettings?: boolean
  onJwxtSettingsFocused?: () => void
  /** 教务系统（只读）连接器操作；缺省时不渲染连接器卡片。 */
  jwxtActions?: JwxtConnectorActions | undefined
  /** 扩展平台连接器（雨课堂 / Canvas / MOOC / 智慧树 / 日历订阅）操作；暂由 Package E4 接入 Settings。 */
  externalConnectors?: ExternalConnectorsActions | undefined
  handleOpenExam: NonNullable<ComponentProps<typeof Dashboard>['onOpenExam']>
  unipus: UnipusSessionStatus
  unipusActions: UnipusActions
  /** 本次会话内用户已主动忽略 U校园 过期提示。 */
  unipusExpiredDismissed: boolean
  onDismissUnipusExpired: () => void
  sync: Pick<
    AppSync,
    | 'effectiveSyncStatus'
    | 'lastCompleteSyncAt'
    | 'autoSyncError'
    | 'handleTopSync'
    | 'handleSyncRun'
    | 'handleChaoxingCheck'
    | 'handleChaoxingSync'
    | 'handleCancelSync'
  >
  activities: UseActivitiesAndScoresResult
  notes: Omit<UseStudyNotesWorkflowResult, 'handleCreateTaskNote' | 'handlePaletteCreateNote'>
  account: Pick<
    ReturnType<typeof useAccountMenu>,
    'accountBusy' | 'handleStartLogin' | 'handleOpenChaoxingHome' | 'handleLogout'
  >
  portal: Pick<
    UsePortalAndDownloadsResult,
    | 'downloads'
    | 'materialLocalFiles'
    | 'recordTrackedDownload'
    | 'refreshMaterialLocalFiles'
    | 'handleDownloadAction'
    | 'handleOpenDownloadDirectory'
    | 'handleOpenDownload'
    | 'handleRevealDownload'
    | 'handleCancelDownload'
    | 'handleRetryDownload'
    | 'handleRetryAllFailedDownloads'
    | 'handleDeleteDownload'
    | 'handleClearDownloads'
    | 'handleMaterialDownload'
    | 'openPortalUrlWithFeedback'
    | 'handlePreviewMaterial'
    | 'handleOpenTaskInPortal'
    | 'handleOpenChapterInPortal'
    | 'handleOpenResourceInPortal'
    | 'invalidateChapterResourceIntent'
    | 'handleOpenChaoxingVerification'
  >
  api: Pick<StudyNextApi, 'app' | 'materials' | 'portal'>
  updateActions: AppUpdateActions
  handleCheckUpdate: () => void
  updateState: AppUpdateState | null
  courseFocus: CourseFocusProps
  panels: Pick<
    AppPanels,
    | 'materialDownloadsOpen'
    | 'setMaterialDownloadsOpen'
    | 'setPdfPreviewTarget'
    | 'setCommandOpen'
    | 'setQuickStartOpen'
    | 'setFeedbackOpen'
  >
  taskFocusCourseId: string | null
  setTaskFocusCourseId: (id: string | null) => void
  focusedExamId: string | null
  setFocusedExamId: (id: string | null) => void
  noticeFocusCourseName: string | null
  setNoticeFocusCourseName: (name: string | null) => void
  focusedNoticeId: string | null
  setFocusedNoticeId: (id: string | null) => void
  taskActions: AppTaskActions
  handlePaletteCourse: (course: Course) => void
  handleOpenCourseByActivityKey: (courseKey: string) => void
  handleOpenActivity: NonNullable<ComponentProps<typeof Dashboard>['onOpenActivity']>
  handleToggleFavorite: (id: string, current: boolean) => Promise<void>
  handleChaoxingRetryCourse: (course: Course) => Promise<void>
  handleTogglePoint: (point: StudyPoint, completed: boolean) => Promise<void>
  /** 单条通知标记已读（主进程持久化）。 */
  onMarkNoticeRead?: ((id: string) => Promise<void>) | undefined
  /** 批量 / 全部通知标记已读；传入 ids 时只标记这些通知。 */
  onMarkAllNoticesRead?: ((ids?: string[]) => Promise<void>) | undefined
  handlePaletteTheme: () => void
  handleSettingsUpdate: (patch: Partial<AppSettings>) => Promise<void>
  refreshBootstrap: () => Promise<BootstrapData>
  notify: (kind: ToastKind, message: string) => void
}

export function AppMainView({
  data,
  navigation: { route, navigate, isCourseRoute, isTasksRoute },
  capabilities,
  onCourseViewChange,
  onTaskViewChange,
  restoredTaskView,
  focusUnipusSettings,
  onUnipusSettingsFocused,
  focusJwxtSettings = false,
  onJwxtSettingsFocused,
  jwxtActions,
  externalConnectors,
  handleOpenExam,
  unipus,
  unipusActions,
  unipusExpiredDismissed,
  onDismissUnipusExpired,
  sync: {
    effectiveSyncStatus,
    lastCompleteSyncAt,
    autoSyncError,
    handleTopSync,
    handleSyncRun,
    handleChaoxingCheck,
    handleChaoxingSync,
    handleCancelSync
  },
  activities: {
    activitiesSnapshot,
    activitiesLoading,
    scoreLoadingCourseId,
    scoreOverviewByCourse,
    handleRefreshActivities,
    handleToggleCourseActivityIgnored,
    handleRefreshCourseScore,
    handleExportScheduleIcs
  },
  notes: {
    handleCreateNote,
    handleUpdateNote,
    handleDeleteNote,
    handleExportNoteMarkdown,
    focusNoteInWorkspace,
    handleOpenChapterNote,
    handleOpenMaterialNote,
    handleOpenExamReviewNote,
    handleCreateTaskFromNotice,
    handleSaveNoticeAsNote
  },
  account: { accountBusy, handleStartLogin, handleOpenChaoxingHome, handleLogout },
  portal: {
    downloads,
    materialLocalFiles,
    recordTrackedDownload,
    refreshMaterialLocalFiles,
    handleDownloadAction,
    handleOpenDownloadDirectory,
    handleOpenDownload,
    handleRevealDownload,
    handleCancelDownload,
    handleRetryDownload,
    handleRetryAllFailedDownloads,
    handleDeleteDownload,
    handleClearDownloads,
    handleMaterialDownload,
    openPortalUrlWithFeedback,
    handlePreviewMaterial,
    handleOpenTaskInPortal,
    handleOpenChapterInPortal,
    handleOpenResourceInPortal,
    invalidateChapterResourceIntent,
    handleOpenChaoxingVerification
  },
  api,
  updateActions: {
    handleDownloadUpdate,
    handleCancelUpdateDownload,
    handleInstallUpdate,
    handleOpenUpdateRelease
  },
  handleCheckUpdate,
  updateState,
  courseFocus: {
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
  },
  panels: {
    materialDownloadsOpen,
    setMaterialDownloadsOpen,
    setPdfPreviewTarget,
    setCommandOpen,
    setQuickStartOpen,
    setFeedbackOpen
  },
  taskFocusCourseId,
  setTaskFocusCourseId,
  focusedExamId,
  setFocusedExamId,
  noticeFocusCourseName,
  setNoticeFocusCourseName,
  focusedNoticeId,
  setFocusedNoticeId,
  taskActions: {
    setSelectedTaskId,
    setEditor,
    setSubmissionModal,
    openNewTaskEditor,
    handleToggleTask,
    handleArchiveTask,
    requestDelete
  },
  handlePaletteCourse,
  handleOpenCourseByActivityKey,
  handleOpenActivity,
  handleToggleFavorite,
  handleChaoxingRetryCourse,
  handleTogglePoint,
  onMarkNoticeRead,
  onMarkAllNoticesRead,
  handlePaletteTheme,
  handleSettingsUpdate,
  refreshBootstrap,
  notify
}: AppMainViewProps): JSX.Element {
  const workspaceId = data.appInfo.workspace.id
  // 手动调休规则优先于教务发布的节假日 / 调课规则（同一日期以手动为准）。
  const effectiveScheduleAdjustments = mergeEffectiveScheduleAdjustments(
    data.settings.scheduleAdjustments,
    data.jwxt?.adjustments ?? []
  )
  // App keys this shell by workspace. Page and tab unmounts do not discard drafts.
  const [noteDrafts] = useState(createNoteDraftStore)
  const [openOverdue, setOpenOverdue] = useState(false)
  const noteCountByExamId = new Map<string, number>()
  for (const note of data.studyNotes) {
    if (!note.examId) continue
    noteCountByExamId.set(note.examId, (noteCountByExamId.get(note.examId) ?? 0) + 1)
  }

  const unipusExpired =
    unipus.accountBound && unipus.authState === 'expired' && !unipusExpiredDismissed
  // 仅在 U校园 已绑定且会话过期时展示一条非阻塞提示；未接入时不渲染任何 U校园 元素。
  // 低噪原则：只在「今天」页出现一次，可手动忽略；账号菜单与设置页始终保留诚实的已过期状态。
  const unipusExpiredBanner = unipusExpired
    ? {
        readOnly: capabilities.readOnly,
        onRelogin: unipusActions.handleStartLogin,
        onDismiss: onDismissUnipusExpired
      }
    : null
  const chaoxingConnected = data.chaoxing.authState === 'authenticated'

  const primaryRoute = resolvePrimaryRoute(route, isCourseRoute, isTasksRoute)
  const primaryIndex = PRIMARY_ROUTE_ORDER.indexOf(primaryRoute)
  const previousPrimaryRef = useRef<PrimaryRoute>(primaryRoute)
  const [routeDirection, setRouteDirection] = useState<RouteDirection>('fade')
  if (previousPrimaryRef.current !== primaryRoute) {
    const previousIndex = PRIMARY_ROUTE_ORDER.indexOf(previousPrimaryRef.current)
    previousPrimaryRef.current = primaryRoute
    setRouteDirection(
      previousIndex < 0 || primaryIndex < 0 || previousIndex === primaryIndex
        ? 'fade'
        : primaryIndex > previousIndex
          ? 'forward'
          : 'backward'
    )
  }

  const view =
    route === 'dashboard' || route === 'calendar' ? (
      <Dashboard
        workspaceId={workspaceId}
        courses={data.courses}
        tasks={data.tasks}
        exams={data.exams}
        studyNotes={data.studyNotes}
        notices={data.notices}
        activitiesSnapshot={activitiesSnapshot}
        activitiesLoading={activitiesLoading}
        capabilities={capabilities}
        readOnly={capabilities.readOnly}
        unipusConnected={unipus.authState === 'authenticated'}
        onOpenExam={handleOpenExam}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        autoSyncError={autoSyncError}
        autoRefreshMinutes={data.settings.autoRefreshMinutes}
        weekStartsOn={data.settings.calendarWeekStartsOn}
        theme={data.settings.theme}
        scheduleAdjustments={effectiveScheduleAdjustments}
        homeworkDraftSummaries={data.homeworkDraftSummaries ?? {}}
        unipusExpiredBanner={unipusExpiredBanner}
        onOpenTask={(task) => setSelectedTaskId(task.id)}
        onOpenTaskInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenSubmissionWorkbench={(task) => setSubmissionModal({ taskId: task.id })}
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
        onExportScheduleIcs={(semester) => void handleExportScheduleIcs(semester)}
        onOpenOverdueTasks={() => {
          setTaskFocusCourseId(null)
          setFocusedExamId(null)
          setOpenOverdue(true)
          navigate('tasks')
        }}
        onConnectChaoxing={() => void handleStartLogin()}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onToggleTheme={handlePaletteTheme}
        onOpenChaoxingHome={() => void handleOpenChaoxingHome()}
        onOpenChaoxingVerification={() => void handleOpenChaoxingVerification()}
        onNavigate={navigate}
        onMarkNoticeRead={onMarkNoticeRead}
      />
    ) : isCourseRoute ? (
      <CourseWorkspace
        noteDrafts={noteDrafts}
        courses={data.courses}
        chapters={data.chapters}
        points={data.studyPoints}
        tasks={data.tasks}
        homeworkDraftSummaries={data.homeworkDraftSummaries ?? {}}
        materials={data.materials}
        studyNotes={data.studyNotes}
        exams={data.exams}
        notices={data.notices}
        downloads={downloads}
        academicProgress={data.jwxt?.academicProgress ?? []}
        capabilities={capabilities}
        onViewContextChange={onCourseViewChange}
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
          if (course.source === 'unipus') {
            const target =
              resolveUnipusPortalTargetUrl(
                course.learningProgress?.continueStudyUrl,
                course.sourceUrl
              ) ?? getCourseOfficialUrl(course)
            if (!target) {
              notify('error', '该课程暂无可靠的 U校园 官方入口')
              return
            }
            void openPortalUrlWithFeedback(target, `已在 U校园 打开「${course.name}」`)
            return
          }
          if (course.source === 'jwxt' || isExternalConnectorId(course.source)) {
            const rawUrl = course.sourceUrl?.trim()
            let parsed: URL | null = null
            if (rawUrl) {
              try {
                const candidate = new URL(rawUrl)
                const allowed =
                  candidate.protocol === 'https:' ||
                  (course.source === 'jwxt' && candidate.protocol === 'http:')
                if (allowed && !candidate.username && !candidate.password) parsed = candidate
              } catch {
                parsed = null
              }
            }
            if (!parsed) {
              notify('info', `该${dataSourceLabel(course.source)}课程暂无可直达的官方链接`)
              return
            }
            const label = dataSourceLabel(course.source)
            void api.app
              .openExternal(parsed.href)
              .then(() => notify('success', `已在系统浏览器打开${label}课程「${course.name}」`))
              .catch((error: unknown) => notify('error', errorMessage(error)))
            return
          }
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
          void openPortalUrlWithFeedback(url, message ?? '已在官方页面打开')
        }}
        onRetryCourse={handleChaoxingRetryCourse}
        onTogglePoint={handleTogglePoint}
        onOpenChapter={handleOpenChapterInPortal}
        onOpenResource={handleOpenResourceInPortal}
        onChapterIntentInvalidate={invalidateChapterResourceIntent}
        onOpenTask={(task) => setSelectedTaskId(task.id)}
        onOpenTaskInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenSubmissionWorkbench={(task) => setSubmissionModal({ taskId: task.id })}
        onToggleTask={(task) => void handleToggleTask(task)}
        onArchiveTask={(task, archived) => void handleArchiveTask(task, archived)}
        onDownloadMaterial={handleMaterialDownload}
        onPreviewMaterial={(material) => void handlePreviewMaterial(material)}
        onOpenPdfPreview={(target) => setPdfPreviewTarget(target)}
        onOpenDownload={handleOpenDownload}
        onRevealDownload={handleRevealDownload}
        onCancelDownload={handleCancelDownload}
        onRetryDownload={handleRetryDownload}
        onDeleteDownload={handleDeleteDownload}
        onClearDownloads={handleClearDownloads}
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
        workspaceId={workspaceId}
        openOverdue={openOverdue}
        onOverdueHandled={() => setOpenOverdue(false)}
        tasks={data.tasks}
        homeworkDraftSummaries={data.homeworkDraftSummaries ?? {}}
        courses={data.courses}
        exams={data.exams}
        authenticated={chaoxingConnected}
        capabilities={capabilities}
        jwxt={data.jwxt}
        hideGrades={data.settings.jwxtHideGrades === true}
        onToggleHideGrades={jwxtActions?.handleToggleHideGrades}
        onViewChange={onTaskViewChange}
        dataUpdatedAt={lastCompleteSyncAt}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        autoSyncError={autoSyncError}
        autoRefreshMinutes={data.settings.autoRefreshMinutes}
        focusCourseId={taskFocusCourseId}
        focusedExamId={focusedExamId}
        initialView={
          restoredTaskView ??
          (route === 'records' ? 'records' : route === 'exams' ? 'exams' : 'list')
        }
        onFocusHandled={() => setTaskFocusCourseId(null)}
        onConsumeFocusedExam={() => setFocusedExamId(null)}
        onCreate={() => openNewTaskEditor()}
        onOpen={(task) => setSelectedTaskId(task.id)}
        onOpenInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenSubmissionWorkbench={(task) => setSubmissionModal({ taskId: task.id })}
        onOpenCourse={handlePaletteCourse}
        onOpenExamReviewNote={handleOpenExamReviewNote}
        noteCountByExamId={noteCountByExamId}
        onConnectChaoxing={() => void handleStartLogin()}
        onQuickSync={handleTopSync}
        onOpenChaoxingHome={() => void handleOpenChaoxingHome()}
        onOpenChaoxingVerification={() => void handleOpenChaoxingVerification()}
        onEdit={(task) => setEditor({ task })}
        onToggle={(task) => void handleToggleTask(task)}
        onArchive={(task, archived) => void handleArchiveTask(task, archived)}
        onDelete={requestDelete}
        downloads={downloads}
        materialLocalFiles={materialLocalFiles}
        materials={data.materials}
        downloadDirectory={data.settings.downloadDirectory || null}
        onLocateMaterial={(courseId, materialId) => {
          setCourseFocusId(courseId)
          setCourseFocusMaterialId(materialId)
          navigate('courses')
        }}
        onRetryAllFailedDownloads={(courseId, items) =>
          void handleRetryAllFailedDownloads(courseId, items)
        }
        onOpenDownload={handleOpenDownload}
        onRevealDownload={handleRevealDownload}
        onCancelDownload={handleCancelDownload}
        onRetryDownload={handleRetryDownload}
        onDeleteDownload={handleDeleteDownload}
        onClearDownloads={handleClearDownloads}
        onOpenDownloadDirectory={handleOpenDownloadDirectory}
      />
    ) : route === 'notices' ? (
      <Notices
        notices={data.notices}
        courses={data.courses}
        authenticated={chaoxingConnected}
        readOnly={capabilities.readOnly}
        onMarkNoticeRead={onMarkNoticeRead}
        onMarkAllNoticesRead={onMarkAllNoticesRead}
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
        capabilities={capabilities}
        focusUnipus={focusUnipusSettings}
        onUnipusFocused={onUnipusSettingsFocused}
        focusJwxt={focusJwxtSettings}
        onJwxtFocused={onJwxtSettingsFocused}
        settings={data.settings}
        syncStatus={effectiveSyncStatus}
        chaoxing={data.chaoxing}
        unipus={unipus}
        unipusActions={unipusActions}
        jwxt={data.jwxt}
        courses={data.courses}
        jwxtActions={jwxtActions}
        externalConnectors={externalConnectors}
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
        onOpenChaoxingVerification={() => void handleOpenChaoxingVerification()}
        onImported={async () => {
          await refreshBootstrap()
        }}
        onOpenQuickStart={() => setQuickStartOpen(true)}
        onOpenFeedback={() => setFeedbackOpen(true)}
        notify={notify}
      />
    )

  return (
    <div
      className="studio-route-stage"
      data-route-dir={routeDirection}
      key={primaryRoute}
      data-route={primaryRoute}
    >
      {view}
    </div>
  )
}
