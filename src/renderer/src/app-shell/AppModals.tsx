import type { ComponentProps, JSX } from 'react'
import { FolderOpen } from 'lucide-react'
import type { NoticeTaskDraft } from '@shared/notes'
import type { FeedbackEnvironmentContext } from '@shared/feedback'
import type { ManualSyncResult } from '@shared/sync-controller'
import type {
  AppNotice,
  BootstrapData,
  Course,
  Exam,
  HomeworkDraftSummary,
  HomeworkStageResult,
  Material,
  StudyNote,
  Task,
  TaskUpsertInput
} from '@shared/types'
import { CommandPalette } from '../components/CommandPalette'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { DownloadQueue } from '../components/DownloadQueue'
import { FeedbackModal } from '../components/FeedbackModal'
import { HomeworkSubmissionModal } from '../components/HomeworkSubmissionModal'
import { JwxtModals, type JwxtModalsProps } from '../components/JwxtModals'
import { LoginDialog } from '../components/LoginDialog'
import { Modal } from '../components/Modal'
import { PdfPreviewModal, type PdfPreviewTarget } from '../components/PdfPreviewModal'
import { QuickStartGuide } from '../components/QuickStartGuide'
import { ShortcutsModal } from '../components/ShortcutsModal'
import { TaskDetail } from '../components/TaskDetail'
import { TaskEditor } from '../components/TaskEditor'
import { ToastStack, type ToastItem, type ToastKind } from '../components/ToastStack'
import { UnipusLoginDialog } from '../components/UnipusLoginDialog'
import { UnipusLogoutDialog } from '../components/UnipusLogoutDialog'
import type { useAccountMenu } from '../hooks/useAccountMenu'
import type { UseActivitiesAndScoresResult } from '../hooks/useActivitiesAndScores'
import type { UsePortalAndDownloadsResult } from '../hooks/usePortalAndDownloads'
import type { UseStudyNotesWorkflowResult } from '../hooks/useStudyNotesWorkflow'
import type { WorkspaceCapabilities } from '../lib/workspace-capabilities'
import { formatDateTime, formatTime } from '../lib/format'
import { Portal } from '../pages/Portal'
import type { AppNavigation, CourseFocusProps } from './AppMainView'

export interface TaskEditorState {
  task: Task | null
  defaultCourseId?: string | null
  initialDraft?: NoticeTaskDraft | null
}

export interface HomeworkSubmissionSelection {
  taskId: string
  initialImportNote?: StudyNote | null
}

export type PortalStagedBanner = NonNullable<ComponentProps<typeof Portal>['stagedBanner']> & {
  taskId: string
}

export interface AppPanels {
  commandOpen: boolean
  setCommandOpen: (open: boolean) => void
  quickStartOpen: boolean
  setQuickStartOpen: (open: boolean) => void
  feedbackOpen: boolean
  setFeedbackOpen: (open: boolean) => void
  shortcutsOpen: boolean
  setShortcutsOpen: (open: boolean) => void
  materialDownloadsOpen: boolean
  setMaterialDownloadsOpen: (open: boolean) => void
  pdfPreviewTarget: PdfPreviewTarget | null
  setPdfPreviewTarget: (target: PdfPreviewTarget | null) => void
}

export interface AppTaskActions {
  setSelectedTaskId: (id: string | null) => void
  setEditor: (editor: TaskEditorState | null) => void
  setSubmissionModal: (selection: HomeworkSubmissionSelection | null) => void
  openNewTaskEditor: (options?: { defaultCourseId?: string | null }) => void
  handleToggleTask: (task: Task) => Promise<void>
  handleArchiveTask: (task: Task, archived: boolean) => Promise<void>
  requestDelete: (task: Task) => void
}

export interface UnipusLoginDialogState {
  open: boolean
  opening: boolean
  busy: boolean
  error: string | null
  onClose: () => void
  onReopenLoginWindow: () => void
  onComplete: () => void
}

export interface UnipusLogoutDialogState {
  open: boolean
  busy: boolean
  onClose: () => void
  onConfirm: (options: { clearLocalData: boolean }) => void
}

interface AppModalsProps {
  data: BootstrapData
  activities: Pick<
    UseActivitiesAndScoresResult,
    'activitiesSnapshot' | 'handleExportScheduleIcs' | 'handleRefreshActivities'
  >
  account: Pick<
    ReturnType<typeof useAccountMenu>,
    | 'accountBusy'
    | 'loginDialogOpen'
    | 'setLoginDialogOpen'
    | 'handleLoginAuthenticated'
    | 'handleStartLogin'
    | 'handleLogout'
  >
  notes: Pick<
    UseStudyNotesWorkflowResult,
    'focusNoteInWorkspace' | 'handleCreateTaskNote' | 'handlePaletteCreateNote'
  >
  portal: Pick<
    UsePortalAndDownloadsResult,
    | 'portalLaunch'
    | 'portalOverlayOpen'
    | 'handleLaunchHandled'
    | 'invalidatePendingPortal'
    | 'closePortal'
    | 'handleOpenTaskInPortal'
    | 'openPortalUrlWithFeedback'
    | 'downloads'
    | 'materialLocalFiles'
    | 'refreshDownloads'
    | 'handleOpenDownloadDirectory'
    | 'handleOpenDownload'
    | 'handleRevealDownload'
    | 'handleCancelDownload'
    | 'handleRetryDownload'
    | 'handleRetryAllFailedDownloads'
    | 'handleDeleteDownload'
    | 'handleClearDownloads'
    | 'portalVerificationBanner'
    | 'setPortalVerificationBanner'
  >
  portalSuspended: boolean
  portalStagedBanner: PortalStagedBanner | null
  setPortalStagedBanner: (banner: PortalStagedBanner | null) => void
  /** 统一下载管理：全局弹窗开关（Portal 打开时始终为关闭）。 */
  globalDownloadsOpen: boolean
  setGlobalDownloadsOpen: (open: boolean) => void
  /** Portal 内置下载抽屉开关（由 App 持有，保证顶栏状态同步）。 */
  portalDownloadsOpen: boolean
  setPortalDownloadsOpen: (open: boolean) => void
  panels: Omit<AppPanels, 'materialDownloadsOpen'>
  chaoxingConnected: boolean
  unipusConnected: boolean
  isWorkspaceReadOnly: boolean
  capabilities: WorkspaceCapabilities
  onOpenAccountSettings: () => void
  toasts: ToastItem[]
  dismissToast: (id: number) => void
  editor: TaskEditorState | null
  selectedTask: Task | null
  submissionModal: HomeworkSubmissionSelection | null
  confirmTask: Task | null
  setConfirmTask: (task: Task | null) => void
  deleting: boolean
  taskActions: AppTaskActions
  courseFocus: Pick<
    CourseFocusProps,
    | 'studyCourseId'
    | 'courseFocusId'
    | 'setStudyCourseId'
    | 'setCourseFocusId'
    | 'setCourseFocusMaterialId'
    | 'setStudyFocusChapterId'
    | 'setCourseFocusTab'
  >
  navigation: Pick<AppNavigation, 'navigate' | 'isCourseRoute'>
  handlePaletteCourse: (course: Course) => void
  handlePaletteMaterial: (material: Material) => void
  handlePaletteNotice: (notice: AppNotice) => void
  handlePaletteExam: (exam: Exam) => void
  handleOpenActivity: NonNullable<ComponentProps<typeof CommandPalette>['onOpenActivity']>
  handlePaletteTheme: () => void
  onZoomIn: () => void
  onZoomOut: () => void
  onZoomReset: () => void
  handleChaoxingSync: (force: boolean) => Promise<ManualSyncResult>
  handleSaveTask: (input: TaskUpsertInput) => Promise<void>
  handleTaskRefreshed: (task: Task) => void
  handleDraftSummaryChange: (taskId: string, summary: HomeworkDraftSummary | null) => void
  handleSubmissionStaged: (result: HomeworkStageResult, task: Task) => void
  refreshBootstrap: () => Promise<BootstrapData>
  confirmDelete: () => Promise<void>
  unipusLogin: UnipusLoginDialogState
  unipusLogout: UnipusLogoutDialogState
  /** 教务系统（只读）的三个确认弹窗；三个弹窗都未打开时不渲染任何 DOM。 */
  jwxtModals: JwxtModalsProps
  /** 未配置教务时，从反馈弹窗跳到设置页并聚焦教务连接器卡片。 */
  onOpenJwxtSettings?: (() => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

export function AppModals({
  data,
  activities: { activitiesSnapshot, handleExportScheduleIcs, handleRefreshActivities },
  account: {
    accountBusy,
    loginDialogOpen,
    setLoginDialogOpen,
    handleLoginAuthenticated,
    handleStartLogin,
    handleLogout
  },
  notes: { focusNoteInWorkspace, handleCreateTaskNote, handlePaletteCreateNote },
  portal: {
    portalLaunch,
    portalOverlayOpen,
    handleLaunchHandled,
    invalidatePendingPortal,
    closePortal,
    handleOpenTaskInPortal,
    openPortalUrlWithFeedback,
    downloads,
    materialLocalFiles,
    refreshDownloads,
    handleOpenDownloadDirectory,
    handleOpenDownload,
    handleRevealDownload,
    handleCancelDownload,
    handleRetryDownload,
    handleRetryAllFailedDownloads,
    handleDeleteDownload,
    handleClearDownloads,
    portalVerificationBanner,
    setPortalVerificationBanner
  },
  portalSuspended,
  portalStagedBanner,
  setPortalStagedBanner,
  globalDownloadsOpen,
  setGlobalDownloadsOpen,
  portalDownloadsOpen,
  setPortalDownloadsOpen,
  panels: {
    commandOpen,
    setCommandOpen,
    quickStartOpen,
    setQuickStartOpen,
    feedbackOpen,
    setFeedbackOpen,
    shortcutsOpen,
    setShortcutsOpen,
    pdfPreviewTarget,
    setPdfPreviewTarget
  },
  chaoxingConnected,
  unipusConnected,
  isWorkspaceReadOnly,
  capabilities,
  onOpenAccountSettings,
  toasts,
  dismissToast,
  editor,
  selectedTask,
  submissionModal,
  confirmTask,
  setConfirmTask,
  deleting,
  taskActions: {
    setSelectedTaskId,
    setEditor,
    setSubmissionModal,
    openNewTaskEditor,
    handleToggleTask,
    handleArchiveTask,
    requestDelete
  },
  courseFocus: {
    studyCourseId,
    courseFocusId,
    setStudyCourseId,
    setCourseFocusId,
    setCourseFocusMaterialId,
    setStudyFocusChapterId,
    setCourseFocusTab
  },
  navigation: { navigate, isCourseRoute },
  handlePaletteCourse,
  handlePaletteMaterial,
  handlePaletteNotice,
  handlePaletteExam,
  handleOpenActivity,
  handlePaletteTheme,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  handleChaoxingSync,
  handleSaveTask,
  handleTaskRefreshed,
  handleDraftSummaryChange,
  handleSubmissionStaged,
  refreshBootstrap,
  confirmDelete,
  unipusLogin,
  unipusLogout,
  jwxtModals,
  onOpenJwxtSettings,
  notify
}: AppModalsProps): JSX.Element {
  const selectedCourse = selectedTask?.courseId
    ? (data.courses.find((course) => course.id === selectedTask.courseId) ?? null)
    : null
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

  // ── 统一下载管理（任意页面可用）───────────────────────────────────────────
  const downloadActiveCount = downloads.filter((item) => item.state === 'progressing').length
  const downloadFailedCount = downloads.filter(
    (item) => item.state === 'interrupted' || item.state === 'cancelled'
  ).length
  const downloadManagerSubtitle =
    downloads.length === 0
      ? '暂无下载记录；文件默认保存在系统下载目录 / StudyNext'
      : `共 ${downloads.length} 项记录 · ${downloadActiveCount} 项进行中 · ${downloadFailedCount} 项失败或中断`
  const downloadManagerCourseId = isCourseRoute ? (courseFocusId ?? studyCourseId) : null

  const openDownloadManager = (): void => {
    if (portalOverlayOpen) {
      setPortalDownloadsOpen(true)
      return
    }
    setGlobalDownloadsOpen(true)
  }

  // ── 问题反馈与提 Issue：实时脱敏环境（零隐私枚举）───────────────────────
  const jwxtConfigured = Boolean(data.jwxt?.status.configured)
  const feedbackEnv: FeedbackEnvironmentContext = {
    appVersion: data.appInfo.version,
    platform: data.appInfo.platform,
    theme: data.settings.theme,
    uiZoom: data.settings.uiZoom,
    workspaceMode: data.appInfo.workspace.mode,
    chaoxingConnected,
    unipusConnected,
    jwxtAdapterKind: jwxtConfigured ? (data.jwxt?.status.adapterKind ?? 'none') : 'none'
  }
  const openFeedbackJwxtSkeleton = (): void => {
    if (jwxtConfigured) {
      jwxtModals.onOpenSkeleton()
      return
    }
    navigate('settings')
    onOpenJwxtSettings?.()
  }

  return (
    <>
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
        studyPoints={data.studyPoints}
        homeworkDraftSummaries={data.homeworkDraftSummaries ?? {}}
        workspaceId={data.appInfo.workspace.id}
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
        scheduleAdjustments={data.settings.scheduleAdjustments}
        onOpenTaskInPortal={(task) => void handleOpenTaskInPortal(task)}
        onOpenSubmissionWorkbench={(task) => setSubmissionModal({ taskId: task.id })}
        onToggleTask={(task) => void handleToggleTask(task)}
        onOpenOfficialUrl={(url, message) => void openPortalUrlWithFeedback(url, message)}
        onCreateTask={() => openNewTaskEditor()}
        onCreateNote={handlePaletteCreateNote}
        onOpenDownloads={openDownloadManager}
        onRefresh={() => void handleChaoxingSync(true).catch(() => undefined)}
        onExportIcs={() => void handleExportScheduleIcs()}
        onRefreshActivities={() => void handleRefreshActivities()}
        onOpenQuickStart={() => setQuickStartOpen(true)}
        onOpenFeedback={() => setFeedbackOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onToggleTheme={handlePaletteTheme}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onZoomReset={onZoomReset}
      />

      <ToastStack toasts={toasts} onDismiss={dismissToast} />

      {portalOverlayOpen ? (
        <div className="portal-overlay studio-portal-overlay">
          <Portal
            entries={data.officialEntries}
            launchEntryId={portalLaunch}
            uiZoom={data.settings.uiZoom}
            suspended={portalSuspended}
            onOpenAccountSettings={onOpenAccountSettings}
            readOnly={!capabilities.canDownload}
            unipusConnected={unipusConnected}
            stagedBanner={portalStagedBanner}
            onDismissStagedBanner={() => setPortalStagedBanner(null)}
            verificationBanner={portalVerificationBanner}
            onDismissVerificationBanner={() => setPortalVerificationBanner(null)}
            onRetrySyncFromVerification={() => {
              setPortalVerificationBanner(null)
              closePortal()
              void handleChaoxingSync(true).catch(() => undefined)
            }}
            onLaunchHandled={handleLaunchHandled}
            onSuspend={invalidatePendingPortal}
            downloadsOpen={portalDownloadsOpen}
            onDownloadsOpenChange={setPortalDownloadsOpen}
            onDownloadsChanged={refreshDownloads}
            onClose={() => {
              setPortalStagedBanner(null)
              closePortal()
            }}
            onLogout={handleLogout}
            notify={notify}
          />
        </div>
      ) : null}

      {globalDownloadsOpen && !portalOverlayOpen ? (
        <Modal
          wide
          title="下载管理"
          subtitle={downloadManagerSubtitle}
          onClose={() => setGlobalDownloadsOpen(false)}
          footer={
            <div className="download-manager-footer">
              <button
                type="button"
                className="btn subtle"
                onClick={handleOpenDownloadDirectory}
                title="在系统文件管理器中打开下载保存目录"
              >
                <FolderOpen size={13} /> 打开下载文件夹
              </button>
              <button type="button" className="btn" onClick={() => setGlobalDownloadsOpen(false)}>
                完成
              </button>
            </div>
          }
        >
          <DownloadQueue
            downloads={downloads}
            readOnly={!capabilities.canDownload}
            localFiles={materialLocalFiles}
            courses={data.courses}
            materials={data.materials}
            activeCourseId={downloadManagerCourseId}
            downloadDirectory={data.settings.downloadDirectory || null}
            onLocateMaterial={(courseId, materialId) => {
              setGlobalDownloadsOpen(false)
              setCourseFocusId(courseId)
              setCourseFocusMaterialId(materialId)
              navigate('courses')
            }}
            onRetryAllFailed={(courseId, items) =>
              void handleRetryAllFailedDownloads(courseId, items)
            }
            onOpen={handleOpenDownload}
            onReveal={handleRevealDownload}
            onCancel={handleCancelDownload}
            onRetry={handleRetryDownload}
            onDelete={handleDeleteDownload}
            onClear={handleClearDownloads}
          />
        </Modal>
      ) : null}

      {loginDialogOpen ? (
        <LoginDialog
          onClose={() => setLoginDialogOpen(false)}
          onAuthenticated={handleLoginAuthenticated}
          busy={accountBusy}
          notify={notify}
        />
      ) : null}

      {unipusLogin.open ? (
        <UnipusLoginDialog
          busy={unipusLogin.busy}
          opening={unipusLogin.opening}
          error={unipusLogin.error}
          onClose={unipusLogin.onClose}
          onReopenLoginWindow={unipusLogin.onReopenLoginWindow}
          onComplete={unipusLogin.onComplete}
        />
      ) : null}

      {unipusLogout.open ? (
        <UnipusLogoutDialog
          busy={unipusLogout.busy}
          displayName={data.unipus.displayName}
          school={data.unipus.school}
          onClose={unipusLogout.onClose}
          onConfirm={unipusLogout.onConfirm}
        />
      ) : null}

      {editor && capabilities.canEditTask ? (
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
          capabilities={capabilities}
          onClose={() => setSelectedTaskId(null)}
          onOpenInPortal={() => void handleOpenTaskInPortal(selectedTask)}
          onOpenSubmissionWorkbench={(task) => {
            setSelectedTaskId(null)
            setSubmissionModal({ taskId: task.id })
          }}
          onOpenNote={focusNoteInWorkspace}
          onCreateTaskNote={capabilities.canManageNotes ? handleCreateTaskNote : undefined}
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
          onDraftSummaryChange={handleDraftSummaryChange}
          onStaged={handleSubmissionStaged}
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
        <PdfPreviewModal
          target={pdfPreviewTarget}
          onClose={() => setPdfPreviewTarget(null)}
          onNotify={notify}
        />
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

      {shortcutsOpen ? <ShortcutsModal onClose={() => setShortcutsOpen(false)} /> : null}

      {feedbackOpen ? (
        <FeedbackModal
          env={feedbackEnv}
          onClose={() => setFeedbackOpen(false)}
          notify={notify}
          jwxtConfigured={jwxtConfigured}
          onOpenJwxtSkeleton={openFeedbackJwxtSkeleton}
        />
      ) : null}

      <JwxtModals {...jwxtModals} />
    </>
  )
}
