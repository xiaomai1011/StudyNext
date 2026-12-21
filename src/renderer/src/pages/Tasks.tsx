import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent
} from 'react'
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Bell,
  CalendarDays,
  Check,
  Clock3,
  Download,
  ExternalLink,
  FolderOpen,
  MessageSquareText,
  NotebookPen,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2
} from 'lucide-react'
import type {
  ChaoxingSessionStatus,
  Course,
  Exam,
  HomeworkDraftSummary,
  JwxtSnapshot,
  Material,
  MaterialLocalFile,
  PortalDownload,
  SyncStatus,
  Task,
  TaskPriority
} from '@shared/types'
import { formatRemainingCompact, isDueAtUnknown } from '@shared/domain'
import { TASK_KIND_LABEL } from '@shared/constants'
import { getCourseClassLabel } from '@shared/course-identity'
import {
  isChaoxingSecurityBlocked,
  isDataFreshnessStale,
  isSecurityBlockedMessage,
  resolveLastCompleteSyncAt,
  summarizeSyncIssueDetail
} from '@shared/sync-feedback'
import {
  canArchiveOverdueTask,
  formatDraftSummaryLabel,
  getTaskPortalAction,
  getTaskScoreView,
  getTaskStatusView,
  isPlatformTask,
  isTaskActionable,
  isTaskClosedOrArchived
} from '@shared/task-state'
import {
  buildTaskDeadlineGroups,
  filterAndSortWorkflowTasks,
  formatTaskRowDueCaption,
  formatUnknownDueLabel,
  isTaskActionableOverdue,
  isTaskCompleted,
  matchesTaskDeadlineFilter,
  parseNormalizedScore,
  pickNextUrgentTask,
  summarizeTaskWorkflow,
  type TaskDeadlineFilter,
  type TaskSortMode,
  type TaskStatusFilter
} from '@shared/task-workflow'
import { formatMidnightBoundaryHint } from '@shared/today-schedule'
import { useMinuteClock } from '../hooks/useMinuteClock'
import {
  ddlBurnDown,
  formatDateTime,
  formatDueAt,
  priorityLabel,
  relativeTime
} from '../lib/format'
import { Records } from './Records'
import { Exams } from './Exams'
import { Badge, Button, DdlBurnLine, EmptyState, TaskCheckMark } from '../ui/primitives'
import { platformStatusTone } from '../ui/status'
import { DownloadQueue } from '../components/DownloadQueue'
import { READ_ONLY_WORKSPACE_HINT, type WorkspaceCapabilities } from '../lib/workspace-capabilities'
import { SourceFilterPills, SourcePill } from '../components/SourceBadges'
import {
  DEFAULT_SOURCE_FILTER,
  filterBySource,
  shouldShowSourceFilter
} from '../lib/platform-filter'

import {
  overdueTaskFilterSession,
  readTaskFilterSession,
  saveTaskFilterSession
} from '../lib/task-filter-session'

type SortMode = TaskSortMode
type TaskFilter = TaskStatusFilter
export type TasksHubView = 'list' | 'records' | 'exams' | 'downloads'

/** 作业枢纽页签顺序：与下方 tablist 按钮顺序严格一致，供方向键导航使用。 */
const HUB_TAB_VIEWS: readonly TasksHubView[] = ['list', 'records', 'exams', 'downloads']

interface SliderRect {
  left: number
  top: number
  width: number
  height: number
}

/** 测量分段器内当前激活按钮的位置，驱动共享滑动指示器（纯装饰，aria-hidden）。 */
function measureActiveThumb(root: HTMLElement): SliderRect | null {
  const active = root.querySelector<HTMLElement>('button.active')
  if (!active) return null
  const width = active.offsetWidth
  const height = active.offsetHeight
  const maxLeft = Math.max(0, root.clientWidth - width)
  const maxTop = Math.max(0, root.clientHeight - height)
  return {
    left: Math.min(Math.max(0, active.offsetLeft - root.scrollLeft), maxLeft),
    top: Math.min(Math.max(0, active.offsetTop - root.scrollTop), maxTop),
    width,
    height
  }
}

function sameRect(current: SliderRect | null, next: SliderRect | null): boolean {
  if (current === next) return true
  if (!current || !next) return false
  return (
    current.left === next.left &&
    current.top === next.top &&
    current.width === next.width &&
    current.height === next.height
  )
}

interface TasksProps {
  workspaceId: string
  openOverdue?: boolean
  onOverdueHandled?: () => void
  tasks: Task[]
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  courses: Course[]
  exams?: Exam[]
  authenticated?: boolean
  readOnly?: boolean
  capabilities?: WorkspaceCapabilities
  dataUpdatedAt?: string | null
  syncStatus?: SyncStatus | null
  chaoxing?: ChaoxingSessionStatus | null
  autoSyncError?: string | null
  autoRefreshMinutes?: number
  focusCourseId?: string | null
  focusedExamId?: string | null | undefined
  onConsumeFocusedExam?: (() => void) | undefined
  initialView?: TasksHubView
  onViewChange?: (view: TasksHubView) => void
  onFocusHandled?: () => void
  /** 教务系统快照（只读）；无成绩时「作业记录」页不渲染任何额外元素。 */
  jwxt?: JwxtSnapshot | undefined
  hideGrades?: boolean
  onToggleHideGrades?: ((hidden: boolean) => void) | undefined
  onCreate: () => void
  onOpen: (task: Task) => void
  onOpenInPortal?: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onOpenCourse?: (course: Course) => void
  onOpenExamReviewNote?: ((exam: Exam, course: Course | null) => void) | undefined
  noteCountByExamId?: ReadonlyMap<string, number> | undefined
  onConnectChaoxing?: () => void
  onQuickSync?: () => void
  onOpenChaoxingHome?: () => void
  /** 打开学习通验证页面并在 Portal 内展示安全验证引导条。 */
  onOpenChaoxingVerification?: (() => void) | undefined
  onEdit: (task: Task) => void
  onToggle: (task: Task) => void
  onArchive?: ((task: Task, archived: boolean) => void) | undefined
  onDelete: (task: Task) => void
  /** 统一下载管理：作业页内置的整页下载队列。 */
  downloads: PortalDownload[]
  materialLocalFiles: readonly MaterialLocalFile[]
  materials: readonly Material[]
  downloadDirectory: string | null
  onLocateMaterial: (courseId: string, materialId: string) => void
  onRetryAllFailedDownloads: (courseId: string | null, failedDownloads: PortalDownload[]) => void
  onOpenDownload: (download: PortalDownload) => void
  onRevealDownload: (download: PortalDownload) => void
  onCancelDownload: (download: PortalDownload) => void
  onRetryDownload: (download: PortalDownload) => void
  onDeleteDownload: (download: PortalDownload) => void
  onClearDownloads: () => void
  onOpenDownloadDirectory: () => void
}

export function Tasks({
  workspaceId,
  openOverdue = false,
  onOverdueHandled,
  tasks,
  homeworkDraftSummaries,
  courses,
  exams = [],
  authenticated = false,
  capabilities,
  readOnly = capabilities?.readOnly ?? false,
  dataUpdatedAt,
  syncStatus = null,
  chaoxing = null,
  autoSyncError = null,
  autoRefreshMinutes = 5,
  focusCourseId,
  focusedExamId,
  onConsumeFocusedExam,
  initialView = 'list',
  onViewChange,
  onFocusHandled,
  jwxt,
  hideGrades = false,
  onToggleHideGrades,
  onCreate,
  onOpen,
  onOpenInPortal,
  onOpenSubmissionWorkbench,
  onOpenCourse,
  onOpenExamReviewNote,
  noteCountByExamId,
  onConnectChaoxing,
  onQuickSync,
  onOpenChaoxingHome,
  onOpenChaoxingVerification,
  onEdit,
  onToggle,
  onArchive,
  onDelete,
  downloads,
  materialLocalFiles,
  materials,
  downloadDirectory,
  onLocateMaterial,
  onRetryAllFailedDownloads,
  onOpenDownload,
  onRevealDownload,
  onCancelDownload,
  onRetryDownload,
  onDeleteDownload,
  onClearDownloads,
  onOpenDownloadDirectory
}: TasksProps) {
  const [hubView, setHubView] = useState<TasksHubView>(initialView)
  const hubTablistRef = useRef<HTMLDivElement>(null)
  const statusTabsRef = useRef<HTMLDivElement>(null)
  const [hubSlider, setHubSlider] = useState<SliderRect | null>(null)
  const [statusSlider, setStatusSlider] = useState<SliderRect | null>(null)
  const [justCompletedId, setJustCompletedId] = useState<string | null>(null)
  const celebrateTimerRef = useRef<number | null>(null)
  const hubViewIndex = HUB_TAB_VIEWS.indexOf(hubView)
  const prevHubIndexRef = useRef(hubViewIndex)
  const [hubDirection, setHubDirection] = useState<'next' | 'prev' | 'none'>('none')
  const [query, setQuery] = useState('')
  const [initialFilters] = useState(() =>
    openOverdue ? overdueTaskFilterSession() : readTaskFilterSession(workspaceId)
  )
  const [status, setStatus] = useState(initialFilters.status)
  const [deadlineFilter, setDeadlineFilter] = useState(initialFilters.deadline)
  const [courseId, setCourseId] = useState(initialFilters.courseId)
  const [priority, setPriority] = useState(initialFilters.priority)
  const [sortMode, setSortMode] = useState<SortMode>(initialFilters.sortMode)
  const [sourceFilter, setSourceFilter] = useState(initialFilters.source)

  useEffect(() => {
    saveTaskFilterSession(workspaceId, {
      status,
      deadline: deadlineFilter,
      courseId,
      priority,
      sortMode,
      source: sourceFilter
    })
  }, [workspaceId, status, deadlineFilter, courseId, priority, sortMode, sourceFilter])
  const now = useMinuteClock()

  useEffect(() => {
    setHubView(initialView)
  }, [initialView])
  useEffect(() => {
    onViewChange?.(hubView)
  }, [hubView, onViewChange])

  useEffect(() => {
    const previous = prevHubIndexRef.current
    prevHubIndexRef.current = hubViewIndex
    if (hubViewIndex === previous) return
    setHubDirection(hubViewIndex > previous ? 'next' : 'prev')
  }, [hubViewIndex])

  useEffect(() => {
    return () => {
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current)
    }
  }, [])

  /**
   * 手动完成本地任务时的克制微庆祝：仅附加 `is-celebrating` 类，由纯 CSS 触发涟漪与微光点；
   * 平台任务永远不参与，避免任何「本地完成」误标。
   */
  const handleToggleTask = (task: Task): void => {
    if (!isPlatformTask(task) && task.status !== 'done') {
      setJustCompletedId(task.id)
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current)
      celebrateTimerRef.current = window.setTimeout(() => {
        setJustCompletedId(null)
        celebrateTimerRef.current = null
      }, 450)
    }
    onToggle(task)
  }

  /**
   * WAI-ARIA Tabs 键盘模型：左右方向键循环切换，Home/End 跳首尾，焦点跟随选中项。
   * 不改变任何点击行为与测试选择器。
   */
  const handleHubTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const count = HUB_TAB_VIEWS.length
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % count
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + count) % count
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = count - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const target = HUB_TAB_VIEWS[nextIndex]
    if (!target) return
    setHubView(target)
    const buttons = hubTablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[nextIndex]?.focus()
  }

  useEffect(() => {
    if (!focusedExamId) return
    setHubView('exams')
  }, [focusedExamId])

  useEffect(() => {
    if (!focusCourseId) return
    setCourseId(focusCourseId)
    setQuery('')
    setStatus('all')
    setDeadlineFilter('all')
    onFocusHandled?.()
  }, [focusCourseId, onFocusHandled])

  useEffect(() => {
    if (!openOverdue) return
    const filters = overdueTaskFilterSession()
    setHubView('list')
    setQuery('')
    setStatus(filters.status)
    setDeadlineFilter(filters.deadline)
    setCourseId(filters.courseId)
    setPriority(filters.priority)
    setSortMode(filters.sortMode)
    setSourceFilter(filters.source)
    onOverdueHandled?.()
  }, [openOverdue, onOverdueHandled])

  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses])
  const activeDownloadCount = useMemo(
    () => downloads.filter((item) => item.state === 'progressing').length,
    [downloads]
  )
  const failedDownloadCount = useMemo(
    () =>
      downloads.filter((item) => item.state === 'interrupted' || item.state === 'cancelled').length,
    [downloads]
  )

  // 视图分段器共享滑动指示器：useLayoutEffect + ResizeObserver 保证首帧与缩放都不越界。
  useLayoutEffect(() => {
    const root = hubTablistRef.current
    if (!root) return
    const measure = (): void => {
      const next = measureActiveThumb(root)
      setHubSlider((current) => (sameRect(current, next) ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const child of Array.from(root.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [hubView, exams.length, activeDownloadCount, failedDownloadCount, downloads.length])
  const duplicateCourseNames = useMemo(() => {
    const seen = new Map<string, number>()
    for (const course of courses) {
      seen.set(course.name, (seen.get(course.name) ?? 0) + 1)
    }
    return new Set([...seen.entries()].filter(([, count]) => count > 1).map(([name]) => name))
  }, [courses])
  const courseDisplayLabel = (course: Course): string =>
    duplicateCourseNames.has(course.name)
      ? `${course.name}（${course.className?.trim() || getCourseClassLabel(course)}）`
      : course.name

  const showSourceFilter = useMemo(
    () => shouldShowSourceFilter(tasks, sourceFilter),
    [tasks, sourceFilter]
  )
  const sourceScopedTasks = useMemo(
    () => filterBySource(tasks, sourceFilter),
    [tasks, sourceFilter]
  )
  /**
   * 统计范围与列表范围完全对齐（M04 / M05）：先按来源 + 课程收窄，再统计状态计数、
   * 截止胶囊与 Hero 推荐，筛选某课程或某平台时三者永远指向同一个集合。
   */
  const scopedSummaryTasks = useMemo(
    () =>
      courseId === 'all'
        ? sourceScopedTasks
        : sourceScopedTasks.filter((task) => task.courseId === courseId),
    [sourceScopedTasks, courseId]
  )
  const workflowSummary = useMemo(
    () => summarizeTaskWorkflow(scopedSummaryTasks, now),
    [scopedSummaryTasks, now]
  )
  const counts = useMemo(
    () => ({
      all: workflowSummary.total,
      todo: workflowSummary.actionableTotal,
      done: workflowSummary.completed,
      review: workflowSummary.pendingReview,
      submitted: workflowSummary.submitted,
      reviewed: workflowSummary.reviewed,
      archived: workflowSummary.archivedCount
    }),
    [workflowSummary]
  )
  const overdueCount = workflowSummary.overdueActionable
  /** 历史终态页签下不再推荐任何任务，让视野直达目标列表。 */
  const isHistoricalStatus = status === 'done' || status === 'reviewed' || status === 'archived'
  /** 截止快筛激活时，Hero 只在匹配该截止桶的任务中挑选，绝不指向列表之外的任务。 */
  const heroPool = useMemo(
    () =>
      deadlineFilter === 'all'
        ? scopedSummaryTasks
        : scopedSummaryTasks.filter((task) => matchesTaskDeadlineFilter(task, deadlineFilter, now)),
    [scopedSummaryTasks, deadlineFilter, now]
  )
  const nextTask = useMemo(
    () => (isHistoricalStatus ? null : pickNextUrgentTask(heroPool, now)),
    [heroPool, isHistoricalStatus, now]
  )
  const nextCourse = nextTask?.courseId ? courseById.get(nextTask.courseId) : null
  const nextOverdue = nextTask ? isTaskActionableOverdue(nextTask, now) : false
  const nextDueLabel = nextTask ? formatDueAt(nextTask.dueAt) : ''
  const nextMidnightHint = nextTask ? formatMidnightBoundaryHint(nextTask.dueAt) : null
  const nextPortal = nextTask ? getTaskPortalAction(nextTask, nextCourse) : null
  /** 同截止时刻的并行紧迫任务数：在 Hero 右侧轻声标注，避免「只看到一项」的误判。 */
  const sameDuePeers = useMemo(() => {
    if (!nextTask || isDueAtUnknown(nextTask.dueAt)) return 0
    const dueAt = nextTask.dueAt
    return heroPool.filter(
      (task) =>
        task.id !== nextTask.id &&
        isTaskActionable(task) &&
        !isDueAtUnknown(task.dueAt) &&
        task.dueAt === dueAt
    ).length
  }, [heroPool, nextTask])

  const selectStatusFilter = (next: TaskFilter): void => {
    setStatus(next)
    setDeadlineFilter('all')
  }

  const toggleDeadlineFilter = (next: TaskDeadlineFilter): void => {
    if (deadlineFilter === next) {
      setDeadlineFilter('all')
      return
    }
    if (status !== 'all' && status !== 'todo') {
      setStatus('todo')
    }
    setDeadlineFilter(next)
  }

  const hasActiveFilters =
    query.trim() !== '' ||
    status !== 'all' ||
    deadlineFilter !== 'all' ||
    courseId !== 'all' ||
    priority !== 'all' ||
    sourceFilter !== 'all'

  const resetAllFilters = (): void => {
    setQuery('')
    setStatus('all')
    setDeadlineFilter('all')
    setCourseId('all')
    setPriority('all')
    setSourceFilter(DEFAULT_SOURCE_FILTER)
  }

  const filtered = useMemo(
    () =>
      filterAndSortWorkflowTasks(
        sourceScopedTasks,
        {
          query,
          status,
          deadline: deadlineFilter,
          courseId,
          priority,
          sortMode
        },
        now
      ),
    [sourceScopedTasks, query, status, deadlineFilter, courseId, priority, sortMode, now]
  )

  const groups = useMemo(() => {
    if (sortMode !== 'due') return null
    return buildTaskDeadlineGroups(filtered, now, {
      prioritizeOverdue: status === 'todo' || deadlineFilter === 'overdue'
    })
  }, [filtered, sortMode, now, status, deadlineFilter])

  const renderRow = (task: Task): JSX.Element => {
    const course = task.courseId ? courseById.get(task.courseId) : null
    const statusView = getTaskStatusView(task, now)
    const { platformLabel, platformClass, localLabel, showLocalPill } = statusView
    const actionableOverdue = isTaskActionableOverdue(task, now)
    const closedOrArchived = isTaskClosedOrArchived(task)
    const canArchive = canArchiveOverdueTask(task, now)
    const dueLabel = formatDueAt(task.dueAt)
    const completed = isTaskCompleted(task)
    const dueCaption = formatTaskRowDueCaption(task, statusView, now)
    const pendingReview = task.platformStatusKind === 'pending_review'
    const showTaskCheck = statusView.canToggleLocal
    const platform = isPlatformTask(task)
    const actionable = isTaskActionable(task)
    const draftSummary = actionable ? homeworkDraftSummaries?.[task.id] : undefined
    const hasStatusBadges = Boolean(
      platformLabel || closedOrArchived || (showLocalPill && platform) || draftSummary
    )
    const scoreView = getTaskScoreView(task)
    const scoreMetric =
      scoreView.state === 'graded' ? parseNormalizedScore(task.score, task.fullScore) : null
    const scoreTier =
      scoreMetric === null
        ? 'neutral'
        : scoreMetric.percent >= 85
          ? 'emerald'
          : scoreMetric.percent >= 70
            ? 'cobalt'
            : 'amber'
    const feedbackPreview = task.teacherFeedback?.trim() ?? ''
    const burn = ddlBurnDown(task, now)
    /** 仅可执行待交任务的提醒才有意义：已提交/已批阅/已归档不再渲染提醒噪点。 */
    const enabledReminderCount = actionable
      ? task.reminders.filter((rule) => rule.enabled).length
      : 0
    const midnightHint = actionable ? formatMidnightBoundaryHint(task.dueAt) : null
    /** 平台任务状态槽语义化：彻底告别像「坏掉的复选框」的灰空心圆。 */
    const slotKind: 'archived' | 'review' | 'done' | 'submitted' | 'todo' = closedOrArchived
      ? 'archived'
      : pendingReview
        ? 'review'
        : task.platformStatusKind === 'submitted'
          ? 'submitted'
          : completed ||
              task.platformStatusKind === 'reviewed' ||
              task.platformStatusKind === 'done'
            ? 'done'
            : 'todo'
    return (
      <div
        className={[
          'task-row',
          'b2-task-row',
          completed ? 'done' : '',
          pendingReview ? 'is-pending-review' : '',
          actionableOverdue ? 'is-overdue' : '',
          closedOrArchived ? 'is-archived' : '',
          hasStatusBadges ? 'has-status' : 'no-status'
        ]
          .filter(Boolean)
          .join(' ')}
        key={task.id}
      >
        {showTaskCheck ? (
          <button
            type="button"
            className={[
              'task-check',
              task.status === 'done' ? 'checked' : '',
              task.id === justCompletedId ? 'is-celebrating' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            aria-label={task.status === 'done' ? '标记为待完成' : '标记为完成'}
            aria-pressed={task.status === 'done'}
            onClick={() => handleToggleTask(task)}
            disabled={readOnly}
            title={readOnly ? READ_ONLY_WORKSPACE_HINT : undefined}
          >
            <TaskCheckMark />
            {task.id === justCompletedId ? (
              <span className="task-check-burst" aria-hidden="true" />
            ) : null}
          </button>
        ) : (
          <span
            className={['task-status-slot', `is-${slotKind}`, actionableOverdue ? 'is-overdue' : '']
              .filter(Boolean)
              .join(' ')}
            aria-hidden="true"
          >
            {slotKind === 'todo' ? <span className="task-status-dot is-ring" /> : null}
            {slotKind === 'review' ? <Clock3 size={13} /> : null}
            {slotKind === 'done' || slotKind === 'submitted' ? <Check size={13} /> : null}
            {slotKind === 'archived' ? <Archive size={13} /> : null}
          </span>
        )}
        <button type="button" className="task-row-main b2-task-main" onClick={() => onOpen(task)}>
          <span className="task-row-title b2-task-title">{task.title}</span>
          <span className="task-row-meta b2-task-meta">
            {task.priority !== 'medium' ? (
              <span className={`priority-badge ${task.priority}`}>
                {priorityLabel(task.priority)}
              </span>
            ) : null}
            {course ? (
              <span
                className="course-chip"
                style={{ ['--chip-color' as string]: course.color }}
                title={courseDisplayLabel(course)}
              >
                {courseDisplayLabel(course)}
              </span>
            ) : (
              <span>未关联课程</span>
            )}
            <span className="dot-separator" />
            <span>{TASK_KIND_LABEL[task.kind]}</span>
            <SourcePill source={task.source} />
            {scoreView.state === 'graded' ? (
              <span
                className={`n7-row-score is-${scoreTier}`}
                data-score-state={scoreView.state}
                data-score-tier={scoreTier}
                title={`平台成绩：${scoreView.text}`}
              >
                {scoreView.text}
              </span>
            ) : null}
            {feedbackPreview ? (
              <span className="n7-row-feedback" title={feedbackPreview}>
                <MessageSquareText size={11} aria-hidden="true" />
                <span>{feedbackPreview}</span>
              </span>
            ) : null}
            {task.attachments.length > 0 ? (
              <span className="b2-attachment-count" title={`${task.attachments.length} 个附件`}>
                <Paperclip size={11} aria-hidden="true" /> {task.attachments.length}
              </span>
            ) : null}
            {enabledReminderCount > 0 ? (
              <span
                className="reminder-count is-tag"
                aria-label={`已设置 ${enabledReminderCount} 条提醒`}
                title={`已设置 ${enabledReminderCount} 条截止提醒`}
              >
                <Bell aria-hidden="true" /> {enabledReminderCount} 条提醒
              </span>
            ) : null}
          </span>
        </button>
        <span className="b2-task-due">
          {dueLabel ? (
            <>
              <span className={actionableOverdue ? 'b2-due-value overdue' : 'b2-due-value'}>
                {dueLabel}
              </span>
              {dueCaption ? (
                <span className="b2-due-caption">
                  <DdlBurnLine burn={burn} />
                  {dueCaption}
                </span>
              ) : null}
              {midnightHint ? (
                <span className="b2-due-midnight" title={midnightHint.fullHint}>
                  {midnightHint.shortHint}
                </span>
              ) : null}
            </>
          ) : (
            <span className="b2-due-caption is-unknown">{formatUnknownDueLabel(task)}</span>
          )}
        </span>
        <span className="b2-task-status">
          {draftSummary ? (
            onOpenSubmissionWorkbench ? (
              <button
                type="button"
                className={`draft-stage-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}
                onClick={(event) => {
                  event.stopPropagation()
                  onOpenSubmissionWorkbench(task)
                }}
                title={
                  draftSummary.lastStagedAt
                    ? '已填入提交区，点击打开作业准备区继续核对或提交'
                    : '本地已有未提交草稿，点击打开作业准备区继续编辑'
                }
              >
                <NotebookPen size={11} aria-hidden="true" />
                <span>{formatDraftSummaryLabel(draftSummary)}</span>
              </button>
            ) : (
              <span className={`draft-stage-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}>
                <NotebookPen size={11} aria-hidden="true" />
                <span>{formatDraftSummaryLabel(draftSummary)}</span>
              </span>
            )
          ) : null}
          {platformLabel ? (
            <Badge
              tone={platformStatusTone(platformClass ?? 'unknown')}
              className={`platform-tag ${platformClass ?? 'unknown'}`}
            >
              {pendingReview ? <Clock3 size={11} /> : null}
              {platformLabel}
            </Badge>
          ) : null}
          {closedOrArchived && statusView.closedLabel ? (
            <Badge tone="neutral" className="b2-archived-badge">
              {statusView.closedLabel}
            </Badge>
          ) : null}
          {showLocalPill && platform ? (
            <Badge tone={task.status === 'done' ? 'success' : 'danger'} className="b2-local-badge">
              {localLabel}
            </Badge>
          ) : null}
        </span>
        <div className="task-row-actions">
          {(() => {
            const portalAction = getTaskPortalAction(task, course)
            if (!onOpenInPortal || (!isPlatformTask(task) && !portalAction.target)) return null
            return (
              <button
                type="button"
                className={
                  portalAction.kind === 'answer'
                    ? 'today-go-btn'
                    : portalAction.disabled
                      ? 'today-go-btn subtle is-disabled'
                      : 'today-go-btn subtle'
                }
                onClick={() => onOpenInPortal(task)}
                disabled={portalAction.disabled}
                aria-disabled={portalAction.disabled}
                title={portalAction.title}
              >
                {portalAction.label} <ExternalLink size={11} />
              </button>
            )
          })()}
          {!readOnly && onArchive && closedOrArchived ? (
            <button
              type="button"
              className="task-row-action"
              onClick={() => onArchive(task, false)}
              title="恢复到待交清单"
              aria-label="恢复到待交"
            >
              <ArchiveRestore />
            </button>
          ) : !readOnly && onArchive && canArchive ? (
            <button
              type="button"
              className="task-row-action"
              onClick={() => onArchive(task, true)}
              title="已截止无法作答？归档移出待交"
              aria-label="归档已截止作业"
            >
              <Archive />
            </button>
          ) : null}
          <button
            type="button"
            className="task-row-action"
            onClick={() => onEdit(task)}
            aria-label="编辑任务"
            disabled={readOnly}
          >
            <Pencil />
          </button>
          {/* 平台任务不可本地删除：不再渲染永久禁用的灰色垃圾桶，避免 40+ 处无效视觉噪音。 */}
          {platform ? null : (
            <button
              type="button"
              className="task-row-action danger"
              onClick={() => onDelete(task)}
              disabled={readOnly}
              title="删除任务"
              aria-label="删除任务"
            >
              <Trash2 />
            </button>
          )}
        </div>
      </div>
    )
  }

  const tabs: Array<{ value: TaskFilter; label: string; count: number }> = [
    { value: 'all', label: '全部', count: counts.all },
    { value: 'todo', label: '待完成', count: counts.todo },
    { value: 'review', label: '待审核', count: counts.review },
    { value: 'submitted', label: '已提交', count: counts.submitted },
    { value: 'reviewed', label: '已批阅', count: counts.reviewed },
    { value: 'done', label: '已完成', count: counts.done },
    ...(counts.archived > 0 || status === 'archived'
      ? [{ value: 'archived' as const, label: '已截止归档', count: counts.archived }]
      : [])
  ]

  /** 紧凑内联截止快筛：计数与当前统计范围（来源 + 课程）完全对齐，0 计数胶囊低调弱化。 */
  const deadlinePills: Array<{
    value: TaskDeadlineFilter
    label: string
    count: number
    tone?: 'tone-danger' | 'tone-warning' | 'tone-accent'
  }> = [
    {
      value: 'overdue',
      label: '已逾期',
      count: workflowSummary.overdueActionable,
      tone: 'tone-danger'
    },
    {
      value: 'today',
      label: '今天截止',
      count: workflowSummary.dueTodayActionable,
      tone: 'tone-warning'
    },
    {
      value: 'three_days',
      label: '3 天内',
      count: workflowSummary.dueThreeDaysActionable,
      tone: 'tone-accent'
    },
    { value: 'week', label: '7 天内', count: workflowSummary.dueWeekActionable },
    ...(workflowSummary.noDueActionable > 0 || deadlineFilter === 'no_due'
      ? [{ value: 'no_due' as const, label: '无截止', count: workflowSummary.noDueActionable }]
      : [])
  ]

  // 状态筛选分段条共享滑动指示器：换行/缩放时自动重测，且不越界。
  useLayoutEffect(() => {
    const root = statusTabsRef.current
    if (!root) return
    const measure = (): void => {
      const next = measureActiveThumb(root)
      setStatusSlider((current) => (sameRect(current, next) ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const child of Array.from(root.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [status, tabs.length, hubView])

  const lastCompleteSyncAt =
    syncStatus && chaoxing
      ? resolveLastCompleteSyncAt(syncStatus, chaoxing)
      : (dataUpdatedAt ?? null)
  const syncIssueDetail = summarizeSyncIssueDetail(
    autoSyncError ?? syncStatus?.detail ?? chaoxing?.lastOutcomeDetail ?? chaoxing?.detail,
    100
  )
  const syncState = syncStatus?.state ?? null
  const isSyncing = syncState === 'syncing'
  const syncFailed = !isSyncing && (syncState === 'failure' || Boolean(autoSyncError))
  const syncPartial = !isSyncing && !syncFailed && syncState === 'partial'
  const syncExpired = !isSyncing && !syncFailed && chaoxing?.authState === 'expired'
  const syncStale =
    !isSyncing &&
    !syncFailed &&
    !syncPartial &&
    !syncExpired &&
    authenticated &&
    isDataFreshnessStale(lastCompleteSyncAt, autoRefreshMinutes)
  const securityBlocked =
    isChaoxingSecurityBlocked(chaoxing) ||
    isSecurityBlockedMessage(
      autoSyncError ?? syncStatus?.message ?? chaoxing?.message,
      syncIssueDetail
    )

  return (
    <div
      className={
        hubView === 'records' || hubView === 'exams' || hubView === 'downloads'
          ? 'studio-page studio-records-wrap'
          : 'studio-page tasks-page b2-tasks-page'
      }
    >
      <header className="studio-page-head">
        <div className="studio-tasks-title-group">
          <h1 className="page-title">作业</h1>
          <div
            className={`segmented tasks-hub-tabs${hubSlider ? ' is-slider-ready' : ''}`}
            role="tablist"
            aria-label="作业视图切换"
            ref={hubTablistRef}
          >
            <button
              type="button"
              role="tab"
              id="tasks-hub-tab-list"
              aria-controls="tasks-hub-panel"
              tabIndex={hubView === 'list' ? 0 : -1}
              aria-selected={hubView === 'list'}
              className={hubView === 'list' ? 'active' : ''}
              onClick={() => setHubView('list')}
              onKeyDown={(event) => handleHubTabKeyDown(event, 0)}
            >
              作业清单
            </button>
            <button
              type="button"
              role="tab"
              id="tasks-hub-tab-records"
              aria-controls="tasks-hub-panel"
              tabIndex={hubView === 'records' ? 0 : -1}
              aria-selected={hubView === 'records'}
              className={hubView === 'records' ? 'active' : ''}
              onClick={() => setHubView('records')}
              onKeyDown={(event) => handleHubTabKeyDown(event, 1)}
            >
              成绩与批语
            </button>
            <button
              type="button"
              role="tab"
              id="tasks-hub-tab-exams"
              aria-controls="tasks-hub-panel"
              tabIndex={hubView === 'exams' ? 0 : -1}
              aria-selected={hubView === 'exams'}
              className={hubView === 'exams' ? 'active' : ''}
              onClick={() => setHubView('exams')}
              onKeyDown={(event) => handleHubTabKeyDown(event, 2)}
            >
              考试安排{exams.length > 0 ? ` (${exams.length})` : ''}
            </button>
            <button
              type="button"
              role="tab"
              id="tasks-hub-tab-downloads"
              aria-controls="tasks-hub-panel"
              tabIndex={hubView === 'downloads' ? 0 : -1}
              aria-selected={hubView === 'downloads'}
              className={hubView === 'downloads' ? 'active' : ''}
              onClick={() => setHubView('downloads')}
              onKeyDown={(event) => handleHubTabKeyDown(event, 3)}
            >
              <Download size={13} aria-hidden="true" />
              <span>下载管理</span>
              {activeDownloadCount > 0 ? (
                <span className="tasks-downloads-tab-badge is-active">
                  {activeDownloadCount} 进行中
                </span>
              ) : failedDownloadCount > 0 ? (
                <>
                  <span className="tasks-downloads-tab-count">({downloads.length})</span>
                  <span className="tasks-downloads-tab-dot" aria-hidden="true" />
                </>
              ) : downloads.length > 0 ? (
                <span className="tasks-downloads-tab-count">({downloads.length})</span>
              ) : null}
            </button>
            {hubSlider ? (
              <span
                className="tasks-hub-slider"
                aria-hidden="true"
                style={{
                  transform: `translate3d(${hubSlider.left}px, ${hubSlider.top}px, 0)`,
                  width: `${hubSlider.width}px`,
                  height: `${hubSlider.height}px`
                }}
              />
            ) : null}
          </div>
          {hubView === 'list' && overdueCount > 0 ? (
            <button
              type="button"
              className="studio-overdue-hint"
              aria-pressed={deadlineFilter === 'overdue'}
              onClick={() => toggleDeadlineFilter('overdue')}
              title="点击直接筛选已逾期的未提交任务"
            >
              已逾期 {overdueCount}
            </button>
          ) : null}
          {hubView === 'list' &&
          lastCompleteSyncAt &&
          !syncFailed &&
          !syncPartial &&
          !syncExpired ? (
            <span
              className={syncStale ? 'studio-freshness-pill warn' : 'studio-freshness-pill'}
              title={`上次完整同步：${formatDateTime(lastCompleteSyncAt)}`}
            >
              <Clock3 size={11} aria-hidden="true" />
              {syncStale
                ? `已过 ${relativeTime(lastCompleteSyncAt).replace(/前$/, '')}未更新`
                : `更新于 ${relativeTime(lastCompleteSyncAt)}`}
            </span>
          ) : null}
        </div>
        {hubView === 'list' ? (
          <div className="header-actions">
            {onQuickSync && authenticated ? (
              <Button variant="secondary" size="sm" onClick={onQuickSync} disabled={isSyncing}>
                <RefreshCw size={13} className={isSyncing ? 'spin' : undefined} />
                {isSyncing ? '同步中…' : '刷新作业'}
              </Button>
            ) : null}
            {/* 只读工作区：保持可点击，由上层 openNewTaskEditor 给出诚实提示（不打开编辑器、不泄露 IPC 原文）。 */}
            <Button variant="primary" size="sm" onClick={onCreate}>
              <Plus size={14} /> 新建任务
            </Button>
          </div>
        ) : null}
        {hubView === 'downloads' ? (
          <div className="header-actions">
            <Button variant="secondary" size="sm" onClick={onOpenDownloadDirectory}>
              <FolderOpen size={13} /> 打开下载文件夹
            </Button>
          </div>
        ) : null}
      </header>

      {hubView === 'list' && (syncFailed || syncPartial || syncExpired || syncStale) ? (
        <div
          className={`today-sync-strip tone-${syncFailed ? 'danger' : 'warning'}`}
          role={syncFailed ? 'alert' : 'status'}
        >
          <div className="today-sync-strip-main">
            <span className="today-sync-strip-icon" aria-hidden="true">
              {syncStale ? <Clock3 size={14} /> : <AlertTriangle size={14} />}
            </span>
            <strong className="today-sync-strip-label">
              {syncFailed
                ? '最近同步失败，作业列表可能不是最新'
                : syncPartial
                  ? '部分平台数据未更新'
                  : syncExpired
                    ? '学习通登录已过期'
                    : '作业列表已较久未同步'}
            </strong>
            <span className="today-sync-strip-detail">
              {syncFailed
                ? `${syncIssueDetail ? `${syncIssueDetail} · ` : ''}${lastCompleteSyncAt ? `保留上次完整同步（${formatDateTime(lastCompleteSyncAt)}）` : '尚未完成过完整同步'}`
                : syncPartial
                  ? `${syncIssueDetail ? `${syncIssueDetail} · ` : ''}${lastCompleteSyncAt ? `上次完整同步：${formatDateTime(lastCompleteSyncAt)}` : '请以学习通官方页面为准'}`
                  : syncExpired
                    ? '本地已有作业仍可查看，重新登录后可恢复实时同步'
                    : lastCompleteSyncAt
                      ? `上次完整同步于 ${formatDateTime(lastCompleteSyncAt)}，可能已有新作业或截止调整`
                      : ''}
            </span>
          </div>
          <div className="today-sync-strip-actions">
            {securityBlocked && (onOpenChaoxingVerification || onOpenChaoxingHome) ? (
              <>
                <button
                  type="button"
                  className="studio-strip-cta"
                  onClick={() => (onOpenChaoxingVerification ?? onOpenChaoxingHome)?.()}
                >
                  去学习通处理验证
                </button>
                {onQuickSync ? (
                  <button
                    type="button"
                    className="text-link"
                    onClick={onQuickSync}
                    disabled={isSyncing}
                  >
                    重试同步
                  </button>
                ) : null}
              </>
            ) : syncExpired && onConnectChaoxing ? (
              <button type="button" className="studio-strip-cta" onClick={onConnectChaoxing}>
                重新登录
              </button>
            ) : onQuickSync ? (
              <button
                type="button"
                className="text-link"
                onClick={onQuickSync}
                disabled={isSyncing}
              >
                {syncFailed ? '重试同步' : '立即同步'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {hubView === 'records' ? (
        <div
          className="tasks-hub-panel"
          id="tasks-hub-panel"
          role="tabpanel"
          key={hubView}
          data-hub-dir={hubDirection}
          aria-labelledby="tasks-hub-tab-records"
        >
          <Records
            tasks={tasks}
            courses={courses}
            dataUpdatedAt={lastCompleteSyncAt}
            jwxt={jwxt}
            hideGrades={hideGrades}
            onToggleHideGrades={onToggleHideGrades}
            onOpenTask={onOpen}
            onOpenInPortal={onOpenInPortal ?? onOpen}
            embedded
          />
        </div>
      ) : hubView === 'exams' ? (
        <div
          className="tasks-hub-panel"
          id="tasks-hub-panel"
          role="tabpanel"
          key={hubView}
          data-hub-dir={hubDirection}
          aria-labelledby="tasks-hub-tab-exams"
        >
          <Exams
            exams={exams}
            courses={courses}
            authenticated={authenticated}
            noteCountByExamId={noteCountByExamId}
            focusedExamId={focusedExamId}
            onConsumeFocusedExam={onConsumeFocusedExam}
            {...(onConnectChaoxing ? { onConnectChaoxing } : {})}
            embedded
            onOpenCourse={(course) => onOpenCourse?.(course)}
            onOpenExamReviewNote={onOpenExamReviewNote}
          />
        </div>
      ) : hubView === 'downloads' ? (
        <div
          className="tasks-hub-panel"
          id="tasks-hub-panel"
          role="tabpanel"
          key={hubView}
          data-hub-dir={hubDirection}
          aria-labelledby="tasks-hub-tab-downloads"
        >
          <div className="studio-downloads-page-card">
            <DownloadQueue
              readOnly={readOnly}
              downloads={downloads}
              localFiles={materialLocalFiles}
              courses={courses}
              materials={materials}
              downloadDirectory={downloadDirectory}
              onLocateMaterial={onLocateMaterial}
              onRetryAllFailed={onRetryAllFailedDownloads}
              onOpen={onOpenDownload}
              onReveal={onRevealDownload}
              onCancel={onCancelDownload}
              onRetry={onRetryDownload}
              onDelete={onDeleteDownload}
              onClear={onClearDownloads}
            />
          </div>
        </div>
      ) : (
        <div
          className="tasks-hub-panel"
          id="tasks-hub-panel"
          role="tabpanel"
          key={hubView}
          data-hub-dir={hubDirection}
          aria-labelledby="tasks-hub-tab-list"
        >
          {nextTask ? (
            <div
              className={`n7-ddl-next${nextOverdue ? ' is-overdue' : ''}`}
              style={
                nextCourse?.color
                  ? ({ '--focus-accent': nextCourse.color } as CSSProperties)
                  : undefined
              }
            >
              <div className="n7-ddl-next-main">
                <span className="n7-ddl-next-icon" aria-hidden="true">
                  <Clock3 size={17} />
                </span>
                <div className="n7-ddl-next-copy">
                  <div className="n7-ddl-next-kicker-row">
                    <span className="n7-ddl-next-tag">
                      {nextOverdue ? '优先补交' : '下一步优先'}
                    </span>
                    <span className="n7-ddl-next-meta">
                      {nextCourse ? (
                        <span
                          className="today-course-dot"
                          style={{ background: nextCourse.color }}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span>{nextCourse ? courseDisplayLabel(nextCourse) : '未关联课程'}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="n7-ddl-next-title"
                    onClick={() => onOpen(nextTask)}
                    title={nextTask.title}
                  >
                    {nextTask.title}
                  </button>
                </div>
              </div>
              <div className="n7-ddl-next-when">
                <span className="n7-ddl-next-countdown" title={nextDueLabel || undefined}>
                  <DdlBurnLine burn={ddlBurnDown(nextTask, now)} />
                  {nextDueLabel ? formatRemainingCompact(nextTask.dueAt, now) : '无截止时间'}
                </span>
                {nextDueLabel ? (
                  <span className="n7-ddl-next-due">
                    {nextDueLabel}
                    {nextMidnightHint ? (
                      <span className="n7-ddl-next-midnight" title={nextMidnightHint.fullHint}>
                        {nextMidnightHint.shortHint}
                      </span>
                    ) : null}
                  </span>
                ) : (
                  <span className="n7-ddl-next-due is-unknown">
                    {formatUnknownDueLabel(nextTask)}
                  </span>
                )}
                {sameDuePeers > 0 ? (
                  <span className="n7-ddl-next-peers">另有 {sameDuePeers} 项同期截止</span>
                ) : null}
              </div>
              <div className="n7-ddl-next-actions">
                <Button variant="primary" size="sm" onClick={() => onOpen(nextTask)}>
                  详情
                </Button>
                {onOpenInPortal && nextPortal && (isPlatformTask(nextTask) || nextPortal.target) ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onOpenInPortal(nextTask)}
                    disabled={nextPortal.disabled}
                    aria-disabled={nextPortal.disabled}
                    title={nextPortal.title}
                  >
                    {nextPortal.label} <ExternalLink size={11} />
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="task-filter-dock tasks-control-dock">
            {/* 上层主带：状态分段器 + 紧凑内联截止快筛，两层筛选坞瘦身为一条无缝控件带。 */}
            <div className="tasks-dock-primary">
              <div
                className={`b2-status-tabs${statusSlider ? ' is-slider-ready' : ''}`}
                role="group"
                aria-label="按状态筛选"
                ref={statusTabsRef}
              >
                {tabs.map((tab) => (
                  <button
                    key={tab.value}
                    type="button"
                    className={[
                      status === tab.value ? 'active' : '',
                      tab.count === 0 && status !== tab.value ? 'is-zero' : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    aria-pressed={status === tab.value}
                    onClick={() => selectStatusFilter(tab.value)}
                  >
                    <span>{tab.label}</span>
                    <span className="b2-tab-count">{tab.count}</span>
                  </button>
                ))}
                {statusSlider ? (
                  <span
                    className="tasks-status-slider"
                    aria-hidden="true"
                    style={{
                      transform: `translate3d(${statusSlider.left}px, ${statusSlider.top}px, 0)`,
                      width: `${statusSlider.width}px`,
                      height: `${statusSlider.height}px`
                    }}
                  />
                ) : null}
              </div>
              {tasks.length > 0 ? (
                <div className="n7-ddl-pills" role="group" aria-label="按截止时间筛选">
                  {deadlinePills.map((pill) => (
                    <button
                      key={pill.value}
                      type="button"
                      className={[
                        'n7-ddl-pill',
                        pill.tone ?? '',
                        deadlineFilter === pill.value ? 'active' : '',
                        pill.count === 0 && deadlineFilter !== pill.value ? 'is-zero' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-pressed={deadlineFilter === pill.value}
                      onClick={() => toggleDeadlineFilter(pill.value)}
                    >
                      <span>{pill.label}</span>
                      <strong>{pill.count}</strong>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* 下层轻搜索带：透明浅融合栏位，不再套白卡片。 */}
            <section className="b2-task-toolbar tasks-dock-secondary" aria-label="任务筛选">
              <div className="b2-task-filters">
                <label className="search-box">
                  <Search />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="搜索任务标题或备注"
                    aria-label="搜索任务"
                  />
                </label>
                <select
                  className="select"
                  value={courseId}
                  onChange={(event) => setCourseId(event.target.value)}
                  aria-label="按课程筛选"
                >
                  <option value="all">全部课程</option>
                  {courses.map((course) => (
                    <option key={course.id} value={course.id}>
                      {courseDisplayLabel(course)}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  value={priority}
                  onChange={(event) => setPriority(event.target.value as TaskPriority | 'all')}
                  aria-label="按优先级筛选"
                >
                  <option value="all">全部优先级</option>
                  <option value="high">高优先级</option>
                  <option value="medium">普通</option>
                  <option value="low">低优先级</option>
                </select>
                <select
                  className="select"
                  value={sortMode}
                  onChange={(event) => setSortMode(event.target.value as SortMode)}
                  aria-label="排序方式"
                >
                  <option value="due">按 DDL 排序</option>
                  <option value="priority">按优先级排序</option>
                  <option value="created">按创建时间排序</option>
                </select>
                {showSourceFilter ? (
                  <SourceFilterPills
                    items={tasks}
                    value={sourceFilter}
                    onChange={setSourceFilter}
                  />
                ) : null}
                {hasActiveFilters ? (
                  <button type="button" className="n7-reset-filters" onClick={resetAllFilters}>
                    <RotateCcw size={12} /> 清除全部筛选
                  </button>
                ) : null}
              </div>
            </section>
          </div>

          <div className="card task-page-list b2-task-list">
            {filtered.length === 0 ? (
              <EmptyState
                icon={<CalendarDays size={18} />}
                title="没有符合条件的任务"
                description="试试清除搜索或筛选条件，也可以新建一个任务来开始。"
                action={
                  <Button variant="secondary" size="sm" onClick={resetAllFilters}>
                    清除筛选
                  </Button>
                }
              />
            ) : groups ? (
              groups.map((group) => (
                <div
                  key={group.bucket}
                  className={[
                    'task-group',
                    'b2-task-group',
                    group.bucket === 'review' ? 'review-group' : '',
                    group.bucket === 'overdue' ? 'overdue-group' : '',
                    group.bucket === 'done' ? 'done-group' : '',
                    group.bucket === 'archived' ? 'archived-group' : '',
                    ['today', 'soon', 'upcoming'].includes(group.bucket) ? 'open-group' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <div className="group-title b2-group-title">
                    <span>{group.label}</span>
                    <span className="b2-group-count">{group.items.length}</span>
                  </div>
                  {group.items.map(renderRow)}
                </div>
              ))
            ) : (
              filtered.map(renderRow)
            )}
          </div>
        </div>
      )}
    </div>
  )
}
