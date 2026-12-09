import type { ComponentProps, JSX } from 'react'
import type { NoticeTaskDraft } from '@shared/notes'
import type { ManualSyncResult } from '@shared/sync-controller'
import type {
  AppNotice,
  BootstrapData,
  Course,
  Exam,
  HomeworkStageResult,
  Material,
  StudyNote,
  Task,
  TaskUpsertInput
} from '@shared/types'
import { CommandPalette } from '../components/CommandPalette'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { HomeworkSubmissionModal } from '../components/HomeworkSubmissionModal'
import { LoginDialog } from '../components/LoginDialog'
import { Modal } from '../components/Modal'
import { PdfPreviewModal, type PdfPreviewTarget } from '../components/PdfPreviewModal'
import { QuickStartGuide } from '../components/QuickStartGuide'
import { TaskDetail } from '../components/TaskDetail'
import { TaskEditor } from '../components/TaskEditor'
import { ToastStack, type ToastItem, type ToastKind } from '../components/ToastStack'
import { UnipusLoginDialog } from '../components/UnipusLoginDialog'
import { UnipusLogoutDialog } from '../components/UnipusLogoutDialog'
import type { useAccountMenu } from '../hooks/useAccountMenu'
import type { UseActivitiesAndScoresResult } from '../hooks/useActivitiesAndScores'
import type { UsePortalAndDownloadsResult } from '../hooks/usePortalAndDownloads'
import type { UseStudyNotesWorkflowResult } from '../hooks/useStudyNotesWorkflow'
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
    | 'closePortal'
    | 'handleOpenTaskInPortal'
    | 'openPortalUrlWithFeedback'
  >
  portalSuspended: boolean
  portalStagedBanner: PortalStagedBanner | null
  setPortalStagedBanner: (banner: PortalStagedBanner | null) => void
  panels: Omit<AppPanels, 'materialDownloadsOpen'>
  chaoxingConnected: boolean
  unipusConnected: boolean
  isWorkspaceReadOnly: boolean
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
    'setStudyCourseId' | 'setCourseFocusId' | 'setStudyFocusChapterId' | 'setCourseFocusTab'
  >
  navigation: Pick<AppNavigation, 'navigate'>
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
  handleSubmissionStaged: (result: HomeworkStageResult, task: Task) => void
  refreshBootstrap: () => Promise<BootstrapData>
  confirmDelete: () => Promise<void>
  unipusLogin: UnipusLoginDialogState
  unipusLogout: UnipusLogoutDialogState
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
    closePortal,
    handleOpenTaskInPortal,
    openPortalUrlWithFeedback
  },
  portalSuspended,
  portalStagedBanner,
  setPortalStagedBanner,
  panels: {
    commandOpen,
    setCommandOpen,
    quickStartOpen,
    setQuickStartOpen,
    setMaterialDownloadsOpen,
    pdfPreviewTarget,
    setPdfPreviewTarget
  },
  chaoxingConnected,
  unipusConnected,
  isWorkspaceReadOnly,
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
  courseFocus: { setStudyCourseId, setCourseFocusId, setStudyFocusChapterId, setCourseFocusTab },
  navigation: { navigate },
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
  handleSubmissionStaged,
  refreshBootstrap,
  confirmDelete,
  unipusLogin,
  unipusLogout,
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
        onOpenOfficialUrl={(url, message) => void openPortalUrlWithFeedback(url, message)}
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
            unipusConnected={unipusConnected}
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
    </>
  )
}
