import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import '../ui/today-tasks-polish.css'
import { differenceInCalendarDays } from 'date-fns'
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  BellRing,
  BookOpen,
  CalendarClock,
  CheckCircle2,
  Circle,
  Clock3,
  CloudOff,
  ExternalLink,
  ListChecks,
  LogIn,
  MapPin,
  Megaphone,
  NotebookPen,
  Pin,
  Plus,
  RefreshCw,
  X
} from 'lucide-react'
import type {
  AppNotice,
  ChaoxingSessionStatus,
  Course,
  CourseActivitiesSnapshot,
  Exam,
  HomeworkDraftSummary,
  NavigateTarget,
  StudyNote,
  SyncStatus,
  Task,
  ThemeMode
} from '@shared/types'
import {
  addLocalDays,
  dueBucket,
  formatRemainingCompact,
  isDueAtUnknown,
  startOfLocalDay
} from '@shared/domain'
import { countMarkdownCheckboxes } from '@shared/markdown'
import { selectDashboardReviewNotes, STUDY_NOTE_KIND_LABEL } from '@shared/notes'
import { TASK_KIND_LABEL } from '@shared/constants'
import {
  canArchiveOverdueTask,
  formatDraftSummaryLabel,
  getTaskPortalAction,
  getTaskStatusView,
  isPlatformTask
} from '@shared/task-state'
import { getSemesterWindow } from '@shared/semesters'
import {
  dashboardOpenCandidates,
  dashboardOverdueCount,
  dashboardPreviewTasks,
  dashboardReviewSummary
} from '@shared/dashboard-tasks'
import {
  getDashboardEmptyCopy,
  type DashboardDataCondition,
  type DashboardEmptyCopy
} from '@shared/dashboard-empty'
import {
  isDataFreshnessStale,
  isSecurityBlockedMessage,
  resolveLastCompleteSyncAt,
  summarizeSyncIssueDetail
} from '@shared/sync-feedback'
import {
  buildCourseDisplayMap,
  buildDaySessions,
  classifyExamBucket,
  findNextUpcomingClass,
  findTaskClassConflict,
  formatLocalDateKey,
  getSessionsForDate,
  getUpcomingDashboardExams,
  prioritizeDashboardNotices,
  selectCoursesActiveAt
} from '@shared/today-schedule'
import {
  findAdjustmentForDate,
  formatWeekParityBadge,
  type ScheduleAdjustment
} from '@shared/schedule-rules'
import {
  buildClearDayMessages,
  buildDeskGreetingWhisper,
  buildUpcomingWorkloadForecast,
  buildWeeklyRhythm,
  findRecentGradedEcho
} from '@shared/today-delight'
import { useMinuteClock } from '../hooks/useMinuteClock'
import { dismissScoreEchoId, readDismissedScoreEchoIds } from '../lib/desk-state'
import { ddlBurnDown, formatDateTime, relativeTime } from '../lib/format'
import type { BadgeTone } from '../ui/primitives'
import {
  Badge,
  Button,
  DdlBurnLine,
  EmptyState,
  SessionStatePill,
  TaskCheckMark
} from '../ui/primitives'
import { READ_ONLY_WORKSPACE_HINT, type WorkspaceCapabilities } from '../lib/workspace-capabilities'
import { Calendar } from './Calendar'
import { TodayActivitiesCard, type CourseActivityItem } from '../components/TodayActivitiesCard'
import { isUnclaimedEscape } from '../components/modal-focus'
import { TodayRhythmCard } from '../components/TodayRhythmCard'
import { QuickStartGuide } from '../components/QuickStartGuide'
import {
  SourcePill,
  UnipusExpiredBanner,
  type UnipusExpiredBannerProps
} from '../components/SourceBadges'

interface DashboardProps {
  workspaceId?: string | undefined
  courses: Course[]
  tasks: Task[]
  exams?: Exam[]
  studyNotes?: StudyNote[]
  notices: AppNotice[]
  activitiesSnapshot?: CourseActivitiesSnapshot | null | undefined
  activitiesLoading?: boolean | undefined
  readOnly?: boolean | undefined
  capabilities?: WorkspaceCapabilities
  syncStatus: SyncStatus
  unipusConnected?: boolean
  chaoxing: ChaoxingSessionStatus
  autoSyncError: string | null
  autoRefreshMinutes?: number
  weekStartsOn: 0 | 1
  theme?: ThemeMode | undefined
  scheduleAdjustments?: readonly ScheduleAdjustment[] | undefined
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  unipusExpiredBanner?: UnipusExpiredBannerProps | null | undefined
  onOpenExam?: ((exam: Exam) => void) | undefined
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onOpenCourse: (course: Course) => void
  onOpenCourseByKey?: ((courseKey: string) => void) | undefined
  onOpenActivity?: ((activity: CourseActivityItem) => void) | undefined
  onOpenNote?: ((note: StudyNote) => void) | undefined
  onToggleTask: (task: Task) => void
  onArchiveTask?: ((task: Task, archived: boolean) => void) | undefined
  onCreateTask: () => void
  onQuickSync: () => void
  onRefreshActivities?: (() => void) | undefined
  onOpenActivityOfficial?: ((url: string) => void) | undefined
  onExportScheduleIcs?: ((semester: string | null) => void) | undefined
  onOpenOverdueTasks: () => void
  onConnectChaoxing?: () => void
  onOpenCommandPalette?: (() => void) | undefined
  onToggleTheme?: (() => void) | undefined
  onOpenChaoxingHome: () => void
  onNavigate: (target: NavigateTarget) => void
}

const WEEKDAY_SHORT = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_TOTAL_WEEKS = 16

function platformTone(kind: Task['platformStatusKind']): BadgeTone {
  switch (kind) {
    case 'pending_review':
      return 'warning'
    case 'submitted':
      return 'info'
    case 'reviewed':
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

function syncBannerTone(
  condition: DashboardDataCondition
): 'danger' | 'warning' | 'neutral' | 'info' {
  switch (condition) {
    case 'failure':
      return 'danger'
    case 'partial':
    case 'expired':
      return 'warning'
    case 'syncing':
      return 'info'
    default:
      return 'neutral'
  }
}

export function Dashboard({
  workspaceId = 'default',
  courses,
  tasks,
  exams = [],
  studyNotes = [],
  notices,
  activitiesSnapshot = null,
  activitiesLoading = false,
  capabilities,
  readOnly = capabilities?.readOnly ?? false,
  syncStatus,
  chaoxing,
  unipusConnected = false,
  autoSyncError,
  autoRefreshMinutes = 5,
  weekStartsOn,
  theme = 'light',
  scheduleAdjustments,
  homeworkDraftSummaries,
  unipusExpiredBanner = null,
  onOpenExam,
  onOpenTask,
  onOpenTaskInPortal,
  onOpenSubmissionWorkbench,
  onOpenCourse,
  onOpenCourseByKey,
  onOpenActivity,
  onOpenNote,
  onToggleTask,
  onArchiveTask,
  onCreateTask,
  onQuickSync,
  onRefreshActivities,
  onOpenActivityOfficial,
  onExportScheduleIcs,
  onOpenOverdueTasks,
  onConnectChaoxing,
  onOpenCommandPalette,
  onToggleTheme,
  onOpenChaoxingHome,
  onNavigate
}: DashboardProps): JSX.Element {
  const now = useMinuteClock()
  const semesterTipId = useId()
  const [semesterTipDismissed, setSemesterTipDismissed] = useState(false)
  const [clearQuoteIndex, setClearQuoteIndex] = useState(0)
  const forecastTriggerRef = useRef<HTMLButtonElement>(null)
  const [forecastOpen, setForecastOpen] = useState(false)
  const [selectedForecastKey, setSelectedForecastKey] = useState<string | null>(null)
  const [scoreEchoOpen, setScoreEchoOpen] = useState(false)
  const [justCompletedId, setJustCompletedId] = useState<string | null>(null)
  const celebrateTimerRef = useRef<number | null>(null)
  const [dismissedEchoIds, setDismissedEchoIds] = useState<Set<string>>(() =>
    readDismissedScoreEchoIds(workspaceId)
  )

  useEffect(() => {
    return () => {
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current)
    }
  }, [])

  /**
   * 手动完成本地任务时的克制微庆祝：只给该行复选框挂一个 `is-celebrating` 类，
   * 纯 CSS 触发涟漪环与微光点；平台任务永远不参与（状态由官方同步）。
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
    onToggleTask(task)
  }

  useEffect(() => {
    setDismissedEchoIds(readDismissedScoreEchoIds(workspaceId))
    setForecastOpen(false)
    setScoreEchoOpen(false)
  }, [workspaceId])

  useEffect(() => {
    const dismissTip = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSemesterTipDismissed(true)
    }
    window.addEventListener('keydown', dismissTip)
    return () => window.removeEventListener('keydown', dismissTip)
  }, [])

  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses])

  const courseDisplayMap = useMemo(() => buildCourseDisplayMap(courses), [courses])

  const courseDisplay = (course: Course) =>
    courseDisplayMap.get(course.id) ?? {
      title: course.name,
      classTag: null,
      fullLabel: course.name
    }

  const courseLabel = (course: Course): string => courseDisplay(course).fullLabel

  const todayActiveCourses = useMemo(() => selectCoursesActiveAt(courses, now), [courses, now])

  const todayWeekday = now.getDay() === 0 ? 7 : now.getDay()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  const semesterWindow = useMemo(
    () => getSemesterWindow(todayActiveCourses, now),
    [todayActiveCourses, now]
  )
  const currentWeek = semesterWindow.currentWeek
  const totalWeeks = Math.max(
    Math.round(semesterWindow.maxWeek) || DEFAULT_TOTAL_WEEKS,
    currentWeek ?? 1
  )

  const examWeekInfo = useMemo(() => {
    let nextExamDays: number | null = null
    for (const exam of exams) {
      if (!exam.startAt) continue
      const start = new Date(exam.startAt)
      if (!Number.isFinite(start.getTime()) || start < now) continue
      const days = differenceInCalendarDays(start, now)
      if (nextExamDays === null || days < nextExamDays) nextExamDays = days
    }
    return { nextExamDays }
  }, [exams, now])

  const todaySessions = useMemo(
    () => buildDaySessions(todayActiveCourses, tasks, now, now, scheduleAdjustments),
    [todayActiveCourses, tasks, now, scheduleAdjustments]
  )

  const nextClass = useMemo(
    () => findNextUpcomingClass(courses, now, 7, scheduleAdjustments),
    [courses, now, scheduleAdjustments]
  )

  const todayAdjustment = useMemo(
    () => findAdjustmentForDate(scheduleAdjustments, formatLocalDateKey(now)),
    [scheduleAdjustments, now]
  )

  const upcomingExams = useMemo(
    () => getUpcomingDashboardExams(exams, courses, now, { windowDays: 14, limit: 3 }),
    [exams, courses, now]
  )

  const openCandidates = useMemo(() => dashboardOpenCandidates(tasks, now), [tasks, now])
  const openTasks = useMemo(() => dashboardPreviewTasks(tasks, now, 6), [tasks, now])
  const openCount = openCandidates.length
  const overdueCount = useMemo(() => dashboardOverdueCount(tasks, now), [tasks, now])

  // 徽标计数与渲染列表来自同一次计算，避免两处规则漂移。
  const { reviewTasks, pendingReviewCount } = useMemo(() => dashboardReviewSummary(tasks), [tasks])
  const visibleReviewTasks = reviewTasks.slice(0, 4)

  const prioritizedNotices = useMemo(() => prioritizeDashboardNotices(notices, 5), [notices])
  const recentNotices = prioritizedNotices.items
  const reviewNotes = useMemo(() => selectDashboardReviewNotes(studyNotes, 3), [studyNotes])
  const dateHeading = `${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAY_SHORT[todayWeekday]}`
  const isSyncing = syncStatus.state === 'syncing'
  const authenticated = chaoxing.authState === 'authenticated'
  const platformName = '学习通'
  const isCleanLoginOnboarding =
    !authenticated &&
    !readOnly &&
    !isSyncing &&
    courses.length === 0 &&
    tasks.length === 0 &&
    exams.length === 0 &&
    studyNotes.length === 0 &&
    notices.length === 0

  const emptyContext = useMemo(
    () => ({ syncStatus, chaoxing, autoSyncError }),
    [syncStatus, chaoxing, autoSyncError]
  )
  const platformAuthenticated = authenticated
  const todoEmpty: DashboardEmptyCopy = useMemo(
    () => getDashboardEmptyCopy('todo', emptyContext),
    [emptyContext]
  )
  const reviewEmpty: DashboardEmptyCopy = useMemo(
    () => getDashboardEmptyCopy('review', emptyContext),
    [emptyContext]
  )
  const noticesEmpty: DashboardEmptyCopy = useMemo(
    () => getDashboardEmptyCopy('notices', emptyContext),
    [emptyContext]
  )
  const dataCondition = todoEmpty.condition
  const lastCompleteSyncAt = resolveLastCompleteSyncAt(syncStatus, chaoxing)
  const syncIssueDetail = summarizeSyncIssueDetail(
    syncStatus.detail ?? chaoxing.lastOutcomeDetail ?? chaoxing.detail,
    110
  )
  const securityBlocked = isSecurityBlockedMessage(
    autoSyncError ?? syncStatus.message ?? chaoxing.message,
    syncIssueDetail
  )
  const isStaleSuccess =
    dataCondition === 'success' &&
    isDataFreshnessStale(lastCompleteSyncAt, autoRefreshMinutes, now.getTime())

  const showSyncStatusStrip =
    dataCondition === 'failure' ||
    dataCondition === 'partial' ||
    dataCondition === 'expired' ||
    dataCondition === 'not_connected' ||
    dataCondition === 'import' ||
    dataCondition === 'not_synced' ||
    dataCondition === 'unknown' ||
    isStaleSuccess

  const syncStripDetail = (() => {
    if (dataCondition === 'failure') {
      const reason = autoSyncError || syncIssueDetail || syncStatus.message
      const staleHint = lastCompleteSyncAt
        ? `保留上次完整同步数据（${formatDateTime(lastCompleteSyncAt)}），但可能不是最新`
        : '当前没有可确认的完整平台同步结果'
      return reason ? `${reason} · ${staleHint}` : staleHint
    }
    if (dataCondition === 'partial') {
      const baseHint = lastCompleteSyncAt
        ? `部分平台数据未更新（上次完整同步：${formatDateTime(lastCompleteSyncAt)}），旧数据仍可查看`
        : '部分平台数据未更新（尚未完成过完整同步），请以学习通为准'
      return syncIssueDetail ? `${syncIssueDetail} · ${baseHint}` : baseHint
    }
    if (dataCondition === 'expired') {
      return '学习通会话已失效；本地已有课程与任务仍可用，重新登录后恢复同步'
    }
    if (dataCondition === 'not_connected') {
      return '当前仅展示本地数据；登录学习通后可自动同步课程、作业、考试与通知'
    }
    if (dataCondition === 'import') {
      return '当前数据来自本地快照导入，不含实时平台状态'
    }
    if (dataCondition === 'not_synced') {
      return '学习通已连接，点击「立即同步」拉取最新课程、作业与通知'
    }
    if (isStaleSuccess && lastCompleteSyncAt) {
      return `上次完整同步于 ${formatDateTime(lastCompleteSyncAt)}（${relativeTime(lastCompleteSyncAt)}），可能已有新作业或截止变更`
    }
    return '当前仅展示本地已有记录，无法确认平台是否有新任务或状态变更'
  })()

  const liveClassBadge = nextClass ? (
    <button
      type="button"
      className={
        nextClass.kind === 'live'
          ? 'today-next-class-pill live'
          : nextClass.kind === 'upcoming_day'
            ? 'today-next-class-pill upcoming'
            : 'today-next-class-pill'
      }
      onClick={() => onOpenCourse(nextClass.course)}
    >
      <span className="today-next-class-dot" />
      {nextClass.kind === 'live'
        ? `上课中 ${nextClass.session.startTime}`
        : nextClass.kind === 'next_today'
          ? `下一节 ${nextClass.session.startTime}`
          : `下节 · ${nextClass.timeHint}`}{' '}
      · {courseLabel(nextClass.course)}
      {nextClass.session.location ? ` · ${nextClass.session.location}` : ''}
      {nextClass.kind !== 'upcoming_day' ? ` · ${nextClass.timeHint}` : ''}
    </button>
  ) : null

  const todoEmptyAction = (() => {
    if (
      dataCondition === 'failure' ||
      dataCondition === 'partial' ||
      dataCondition === 'not_synced'
    ) {
      return (
        <Button variant="secondary" size="sm" onClick={onQuickSync} disabled={isSyncing}>
          <RefreshCw size={13} className={isSyncing ? 'spin' : undefined} />
          {dataCondition === 'failure' ? '重试同步' : '立即同步'}
        </Button>
      )
    }
    if (dataCondition === 'not_connected' || dataCondition === 'expired') {
      return (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (onConnectChaoxing ? onConnectChaoxing() : onNavigate('settings'))}
        >
          连接学习通
        </Button>
      )
    }
    return (
      <Button variant="secondary" size="sm" onClick={() => onNavigate('courses')}>
        <BookOpen size={13} /> 进入课程空间
      </Button>
    )
  })()

  const todoEmptyIcon =
    dataCondition === 'failure' ? (
      <AlertTriangle size={18} />
    ) : dataCondition === 'not_connected' || dataCondition === 'expired' ? (
      <CloudOff size={18} />
    ) : dataCondition === 'partial' ||
      dataCondition === 'not_synced' ||
      dataCondition === 'unknown' ? (
      <Clock3 size={18} />
    ) : (
      <CheckCircle2 size={18} />
    )

  const tomorrow = startOfLocalDay(addLocalDays(now, 1))
  const hasDeadlineThroughToday = openCandidates.some(
    (task) => !isDueAtUnknown(task.dueAt) && Date.parse(task.dueAt) < tomorrow.getTime()
  )
  const weeklyRhythm = useMemo(
    () => buildWeeklyRhythm(tasks, studyNotes, now),
    [tasks, studyNotes, now]
  )
  const workloadForecast = useMemo(
    () => buildUpcomingWorkloadForecast(tasks, exams, now),
    [tasks, exams, now]
  )
  const closeForecast = (): void => {
    setForecastOpen(false)
    forecastTriggerRef.current?.focus()
  }
  useEffect(() => {
    if (workloadForecast.triggerLabel) return
    setForecastOpen(false)
    setSelectedForecastKey(null)
  }, [workloadForecast.triggerLabel])
  useEffect(() => {
    if (!forecastOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isUnclaimedEscape(event)) return
      event.preventDefault()
      closeForecast()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [forecastOpen])
  const activeForecastDay =
    workloadForecast.days.find((day) => day.dateKey === selectedForecastKey) ??
    workloadForecast.peakDay ??
    workloadForecast.days[0] ??
    null
  const gradedEcho = useMemo(
    () => findRecentGradedEcho(tasks, courses, dismissedEchoIds, now),
    [tasks, courses, dismissedEchoIds, now]
  )
  const unfinishedTodayExamCount = exams.filter((exam) => {
    const start = exam.startAt ? Date.parse(exam.startAt) : Number.NaN
    const bucket = classifyExamBucket(exam, now.getTime())
    return (
      (bucket === 'ongoing' && (!exam.endAt || Date.parse(exam.endAt) > now.getTime())) ||
      (start >= startOfLocalDay(now).getTime() &&
        start < tomorrow.getTime() &&
        bucket !== 'past' &&
        (!exam.endAt || Date.parse(exam.endAt) > now.getTime()))
    )
  }).length
  const deskGreetingWhisper = buildDeskGreetingWhisper({
    now,
    todaySessionCount: todaySessions.length,
    openCount,
    overdueCount,
    hasDeadlineToday: hasDeadlineThroughToday,
    isHoliday: todayAdjustment?.kind === 'holiday',
    syncState:
      syncStatus.source === 'import' && syncStatus.state === 'success'
        ? 'not_configured'
        : syncStatus.state,
    chaoxingConnected: chaoxing.authState === 'authenticated',
    unipusConnected,
    unfinishedTodayExamCount
  })
  const completedTodayCount = weeklyRhythm.days[weeklyRhythm.days.length - 1]?.taskCount ?? 0
  const clearDayMessages = useMemo(
    () =>
      buildClearDayMessages({
        now,
        completedTodayCount,
        isWeekend: now.getDay() === 0 || now.getDay() === 6
      }),
    [now, completedTodayCount]
  )
  const activeClearMessage =
    clearDayMessages[clearQuoteIndex % clearDayMessages.length] ?? clearDayMessages[0] ?? ''

  const sereneClearHint = ((): string | null => {
    if (
      dataCondition !== 'success' ||
      hasDeadlineThroughToday ||
      unfinishedTodayExamCount > 0 ||
      openCount > 0
    )
      return null
    const nextDdl = openTasks.find((task) => !isDueAtUnknown(task.dueAt))
    if (nextDdl) return `下一项截止：${nextDdl.title} · ${formatDateTime(nextDdl.dueAt)}`
    const firstClassTomorrow = getSessionsForDate(courses, tomorrow, scheduleAdjustments)[0]
    if (firstClassTomorrow) {
      const { course, session } = firstClassTomorrow
      return `明天第一节：${session.startTime} · ${courseLabel(course)}${session.location ? ` · ${session.location}` : ''}`
    }
    const nextExam = upcomingExams.items.find((item) => item.bucket === 'upcoming')
    return nextExam
      ? `下一场考试：${nextExam.exam.title} · ${nextExam.countdownLabel}`
      : '本地记录中暂无近期截止'
  })()

  return (
    <div
      className={
        isCleanLoginOnboarding
          ? 'studio-page studio-today is-onboarding'
          : 'studio-page studio-today'
      }
    >
      {unipusExpiredBanner ? <UnipusExpiredBanner {...unipusExpiredBanner} /> : null}

      {!isCleanLoginOnboarding ? (
        <header className="today-hero">
          <div className="today-hero-copy">
            <div className="today-date-line">
              <h1 className="page-title today-title">{dateHeading}</h1>
              {currentWeek ? <span className="today-week-pill">第 {currentWeek} 周</span> : null}
              {currentWeek ? (
                <div
                  className={`semester-pulse${semesterTipDismissed ? ' is-tip-dismissed' : ''}`}
                  role="group"
                  tabIndex={0}
                  aria-label="学期进度"
                  aria-describedby={semesterTipId}
                  onFocus={() => setSemesterTipDismissed(false)}
                  onMouseEnter={() => setSemesterTipDismissed(false)}
                >
                  <span
                    className="semester-pulse-bar"
                    style={
                      {
                        '--semester-ratio': `${Math.min(100, Math.max(6, Math.round((currentWeek / totalWeeks) * 100)))}%`
                      } as CSSProperties
                    }
                    aria-hidden="true"
                  >
                    <span className="semester-pulse-fill" />
                  </span>
                  <span className="semester-pulse-ratio" aria-hidden="true">
                    {currentWeek}/{totalWeeks}
                  </span>
                  {examWeekInfo.nextExamDays !== null ? (
                    <span className="semester-pulse-exam-dot" aria-hidden="true" />
                  ) : null}
                  <span className="semester-pulse-tip" id={semesterTipId} role="tooltip">
                    第 {currentWeek} / {totalWeeks} 周
                    {semesterWindow.maxWeek <= 0 ? '（预计）' : ''}
                    {examWeekInfo.nextExamDays === null
                      ? ' · 暂无近期考试'
                      : examWeekInfo.nextExamDays === 0
                        ? ' · 今天有考试'
                        : ` · 距最近考试 ${examWeekInfo.nextExamDays} 天`}
                  </span>
                </div>
              ) : null}
              {todayAdjustment ? (
                <span
                  className={`today-week-pill today-adjustment-pill is-${todayAdjustment.kind}`}
                  title={todayAdjustment.label}
                >
                  {todayAdjustment.kind === 'holiday' ? '放假停课' : '调休'} ·{' '}
                  {todayAdjustment.label}
                </span>
              ) : null}
            </div>
            <p className="today-summary">
              <span>
                {todaySessions.length > 0 ? `今日 ${todaySessions.length} 节课` : '今日无排课'}
              </span>
              <span className="today-summary-dot" aria-hidden="true">
                ·
              </span>
              <span className={openCount > 0 ? 'today-summary-strong' : undefined}>
                {openCount > 0 ? `${openCount} 项待交作业` : todoEmpty.summary}
              </span>
              {reviewTasks.length > 0 ? (
                <>
                  <span className="today-summary-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="today-summary-review">
                    {pendingReviewCount > 0
                      ? `${pendingReviewCount} 项待审核`
                      : `${reviewTasks.length} 项已提交`}
                  </span>
                </>
              ) : null}
              {upcomingExams.withinSevenDaysCount > 0 ? (
                <>
                  <span className="today-summary-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="today-summary-exam">
                    {upcomingExams.ongoingCount > 0
                      ? `${upcomingExams.ongoingCount} 场考试进行中`
                      : `${upcomingExams.withinSevenDaysCount} 场近期考试`}
                  </span>
                </>
              ) : null}
              {dataCondition === 'success' && lastCompleteSyncAt ? (
                <>
                  <span className="today-summary-dot" aria-hidden="true">
                    ·
                  </span>
                  <span className="today-summary-muted">
                    已同步 {relativeTime(lastCompleteSyncAt)}
                  </span>
                </>
              ) : null}
            </p>
            <p className="today-chill-whisper">{deskGreetingWhisper}</p>
          </div>

          <div className="today-hero-actions">
            {platformAuthenticated ? (
              <>
                <Button variant="secondary" size="sm" onClick={onQuickSync} disabled={isSyncing}>
                  <RefreshCw size={13} className={isSyncing ? 'spin' : undefined} />
                  {isSyncing ? '同步中…' : '立即同步'}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => onOpenChaoxingHome()}>
                  <ExternalLink size={13} /> {platformName}
                </Button>
              </>
            ) : null}
            <Button
              variant="primary"
              size="sm"
              onClick={onCreateTask}
              disabled={readOnly}
              {...(readOnly ? { title: '只读历史工作区不可新建任务，请先登录学习通' } : {})}
            >
              <Plus size={13} /> 新建任务
            </Button>
          </div>
        </header>
      ) : null}

      {showSyncStatusStrip && !isCleanLoginOnboarding ? (
        <div
          className={`today-sync-strip tone-${isStaleSuccess ? 'warning' : syncBannerTone(dataCondition)}`}
          role={dataCondition === 'failure' ? 'alert' : 'status'}
        >
          <div className="today-sync-strip-main">
            <span className="today-sync-strip-icon" aria-hidden="true">
              {dataCondition === 'failure' ||
              dataCondition === 'partial' ||
              dataCondition === 'expired' ? (
                <AlertTriangle size={14} />
              ) : isStaleSuccess ? (
                <Clock3 size={14} />
              ) : (
                <CloudOff size={14} />
              )}
            </span>
            <strong className="today-sync-strip-label">
              {isStaleSuccess ? '本地数据已较久未更新' : todoEmpty.summary}
            </strong>
            <span className="today-sync-strip-detail">{syncStripDetail}</span>
          </div>
          <div className="today-sync-strip-actions">
            {securityBlocked ? (
              <button type="button" className="studio-strip-cta" onClick={onOpenChaoxingHome}>
                <ExternalLink size={12} /> 去学习通处理验证
              </button>
            ) : dataCondition === 'not_connected' ||
              dataCondition === 'expired' ||
              (!authenticated && dataCondition === 'unknown') ? (
              <button
                type="button"
                className="studio-strip-cta"
                onClick={() => (onConnectChaoxing ? onConnectChaoxing() : onNavigate('settings'))}
              >
                <LogIn size={12} /> 登录学习通
              </button>
            ) : (
              <>
                {dataCondition === 'failure' || dataCondition === 'partial' ? (
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => onNavigate('settings')}
                  >
                    查看详情
                  </button>
                ) : null}
                <button
                  type="button"
                  className="text-link"
                  onClick={onQuickSync}
                  disabled={isSyncing}
                >
                  {dataCondition === 'failure' ? '重试同步' : '立即同步'} <ArrowRight size={12} />
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {isCleanLoginOnboarding ? (
        <QuickStartGuide
          mode="embedded"
          context={{
            authenticated,
            courseCount: courses.length,
            taskCount: tasks.length,
            noteCount: studyNotes.length
          }}
          theme={theme}
          onConnectChaoxing={() =>
            onConnectChaoxing ? onConnectChaoxing() : onNavigate('settings')
          }
          onCreateTask={onCreateTask}
          onNavigate={onNavigate}
          {...(onOpenCommandPalette ? { onOpenCommandPalette } : {})}
          {...(onToggleTheme ? { onToggleTheme } : {})}
        />
      ) : (
        <>
          {todaySessions.length > 0 ? (
            <section
              className="today-classes-ribbon"
              aria-label="今日排课"
              data-session-count={todaySessions.length <= 3 ? String(todaySessions.length) : 'many'}
            >
              <div className="today-ribbon-label">
                <span className="today-ribbon-kicker">今日课程</span>
                <span className="today-ribbon-count">{todaySessions.length} 节</span>
              </div>
              <div className="today-ribbon-cards">
                {todaySessions.map(({ course, session, state, timeHint, pendingTaskCount }) => {
                  const identity = courseDisplay(course)
                  const parityBadge = formatWeekParityBadge(session.weeks)
                  return (
                    <button
                      key={session.id}
                      type="button"
                      className={[
                        'today-ribbon-card',
                        `is-${state}`,
                        state === 'live' ? 'is-ongoing' : '',
                        state === 'next' || state === 'later' ? 'is-upcoming' : '',
                        state === 'done' ? 'is-ended' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ '--course-color': course.color } as CSSProperties}
                      onClick={() => onOpenCourse(course)}
                      title={identity.fullLabel}
                    >
                      <span className="today-ribbon-card-top">
                        <span className="today-ribbon-time">
                          {session.startTime}–{session.endTime}
                        </span>
                        {parityBadge ? (
                          <span className="week-parity-badge">{parityBadge}</span>
                        ) : null}
                        <SessionStatePill
                          session={session}
                          state={state}
                          timeHint={timeHint}
                          nowMinutes={nowMinutes}
                        />
                      </span>
                      <span className="today-ribbon-name">
                        <span
                          className="today-course-dot"
                          style={{ background: course.color }}
                          aria-hidden="true"
                        />
                        <span>{identity.title}</span>
                        <SourcePill source={course.source} />
                      </span>
                      {identity.classTag ? (
                        <span className="today-class-tag">{identity.classTag}</span>
                      ) : null}
                      <span className="today-ribbon-foot">
                        <span className="today-ribbon-place">
                          <MapPin size={11} aria-hidden="true" />
                          <span>{session.location || '地点待确认'}</span>
                        </span>
                        {pendingTaskCount > 0 ? (
                          <span className="today-ribbon-pending">{pendingTaskCount} 项待交</span>
                        ) : null}
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>
          ) : null}

          <div className="today-grid today-grid-compact">
            <section className="today-column today-work-col" aria-label="待交作业与等待批阅">
              <div className="studio-section-head">
                <div className="studio-section-title">
                  <h2>待交作业</h2>
                  {openCount > 0 ? <span className="studio-count-pill">{openCount}</span> : null}
                  {overdueCount > 0 ? (
                    <button
                      type="button"
                      className="studio-count-pill overdue studio-count-pill-btn"
                      title="查看已逾期的待交作业"
                      onClick={onOpenOverdueTasks}
                    >
                      逾期 {overdueCount}
                    </button>
                  ) : null}
                </div>
                <div className="today-work-head-actions">
                  {workloadForecast.triggerLabel ? (
                    <button
                      type="button"
                      className={`today-whisper-trigger is-forecast${forecastOpen ? ' is-open' : ''}`}
                      onClick={() => {
                        setForecastOpen((open) => !open)
                        setScoreEchoOpen(false)
                      }}
                      ref={forecastTriggerRef}
                      aria-expanded={forecastOpen}
                      title="展开未来 7 天作业截止与考试安排"
                    >
                      <span className="today-whisper-dot" aria-hidden="true" />
                      <span>{workloadForecast.triggerLabel}</span>
                    </button>
                  ) : null}
                  {gradedEcho ? (
                    <button
                      type="button"
                      className={`today-whisper-trigger is-score${scoreEchoOpen ? ' is-open' : ''}`}
                      onClick={() => {
                        setScoreEchoOpen((open) => !open)
                        setForecastOpen(false)
                      }}
                      aria-expanded={scoreEchoOpen}
                      title="查看近期出分与老师批语"
                    >
                      <span className="today-whisper-dot" aria-hidden="true" />
                      <span>{gradedEcho.pillLabel}</span>
                    </button>
                  ) : null}
                  <button type="button" className="text-link" onClick={() => onNavigate('tasks')}>
                    全部作业与成绩 <ArrowRight size={12} />
                  </button>
                </div>
              </div>

              {forecastOpen && workloadForecast.triggerLabel ? (
                <div
                  className="today-forecast-drawer"
                  role="region"
                  aria-label="未来 7 天作业截止与考试安排"
                >
                  <div className="today-forecast-head">
                    <span className="today-forecast-title">未来 7 天截止与考试</span>
                    <button
                      type="button"
                      className="today-forecast-close"
                      onClick={closeForecast}
                      aria-label="关闭预测"
                      title="关闭预测（Esc）"
                    >
                      <X size={13} aria-hidden="true" />
                      <span>关闭</span>
                    </button>
                  </div>
                  <div className="today-forecast-days">
                    {workloadForecast.days.map((day) => {
                      const isSelected = activeForecastDay?.dateKey === day.dateKey
                      return (
                        <button
                          key={day.dateKey}
                          type="button"
                          className={`today-forecast-day is-${day.level}${isSelected ? ' is-selected' : ''}`}
                          aria-pressed={isSelected}
                          onClick={() => setSelectedForecastKey(day.dateKey)}
                        >
                          <span className="today-forecast-dots" aria-hidden="true">
                            {day.totalCount === 0 ? (
                              <span className="today-forecast-dot is-empty" />
                            ) : (
                              Array.from({ length: Math.min(4, day.totalCount) }, (_, idx) => (
                                <span key={idx} className="today-forecast-dot" />
                              ))
                            )}
                          </span>
                          <span className="today-forecast-label">{day.weekdayLabel}</span>
                        </button>
                      )
                    })}
                  </div>
                  <div className="today-forecast-detail">
                    {activeForecastDay && activeForecastDay.items.length > 0 ? (
                      <>
                        <strong>
                          {activeForecastDay.weekdayLabel}（{activeForecastDay.shortDate}）·{' '}
                          {activeForecastDay.totalCount} 项
                        </strong>
                        <ul>
                          {activeForecastDay.items.map((item) => (
                            <li key={`${item.kind}:${item.id}`}>
                              <button
                                type="button"
                                className={`today-forecast-item is-${item.kind}`}
                                onClick={() => {
                                  closeForecast()
                                  if (item.kind === 'exam') {
                                    const exam = exams.find((entry) => entry.id === item.id)
                                    if (exam && onOpenExam) onOpenExam(exam)
                                    else onNavigate('exams')
                                  } else {
                                    const task = tasks.find((entry) => entry.id === item.id)
                                    if (task) onOpenTask(task)
                                  }
                                }}
                              >
                                <span className="today-forecast-item-kind">
                                  {item.kind === 'exam' ? '考试' : '作业'}
                                </span>
                                <span className="today-forecast-item-time">{item.timeLabel}</span>
                                <span className="today-forecast-item-title">{item.title}</span>
                                <span className="today-forecast-item-hint">
                                  {item.kind === 'exam' ? '考试开始' : '作业截止'}
                                </span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <span>{'当天没有待交作业截止或未结束考试。'}</span>
                    )}
                  </div>
                </div>
              ) : null}

              {scoreEchoOpen && gradedEcho ? (
                <div className="today-score-echo-slip" role="region" aria-label="近期出分与批语">
                  <div className="today-score-echo-main">
                    <div className="today-score-echo-head">
                      <span className="today-score-echo-kicker">
                        {gradedEcho.isHighScore ? '稳稳高分' : '批阅回响'}
                      </span>
                      <strong className="today-score-echo-title">
                        {gradedEcho.courseName ? `${gradedEcho.courseName} · ` : ''}
                        {gradedEcho.task.title}
                      </strong>
                      {gradedEcho.scoreText ? (
                        <span className="today-score-echo-grade">{gradedEcho.scoreText}</span>
                      ) : null}
                    </div>
                    {gradedEcho.feedback ? (
                      <p className="today-score-echo-quote">老师批语：“{gradedEcho.feedback}”</p>
                    ) : null}
                  </div>
                  <div className="today-score-echo-actions">
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => onOpenTask(gradedEcho.task)}
                    >
                      查看详情
                    </button>
                    <button
                      type="button"
                      className="today-score-echo-dismiss"
                      onClick={() => {
                        setDismissedEchoIds(dismissScoreEchoId(workspaceId, gradedEcho.signature))
                        setScoreEchoOpen(false)
                      }}
                      title="收起这条出分回响"
                      aria-label="收起出分回响"
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="today-work-list">
                {sereneClearHint ? (
                  <div
                    className={`today-clear-state today-clear-serene${openTasks.length > 0 ? ' is-inline' : ''}`}
                    role="status"
                  >
                    <svg
                      className="today-clear-crest"
                      viewBox="0 0 48 48"
                      fill="none"
                      aria-hidden="true"
                    >
                      <circle className="today-clear-ring-outer" cx="24" cy="24" r="21" />
                      <circle className="today-clear-ring" cx="24" cy="24" r="17" />
                      <path className="today-clear-tick" d="M16 24.5 21.5 30 32.5 18.5" />
                    </svg>
                    <div className="today-clear-copy">
                      <div className="today-clear-headline">
                        <p className="today-clear-title">今日 DDL 已清空</p>
                        <span className="today-clear-hint">{sereneClearHint}</span>
                      </div>
                      <p className="today-clear-whisper">{activeClearMessage}</p>
                    </div>
                    <button
                      type="button"
                      className="today-clear-cycle-btn"
                      onClick={() => setClearQuoteIndex((index) => index + 1)}
                    >
                      换一句
                    </button>
                  </div>
                ) : null}
                {openTasks.length === 0 && !sereneClearHint ? (
                  <div className={`today-clear-state tone-${syncBannerTone(dataCondition)}`}>
                    <EmptyState
                      compact
                      icon={todoEmptyIcon}
                      title={todoEmpty.title}
                      description={todoEmpty.description}
                      action={todoEmptyAction}
                    />
                  </div>
                ) : (
                  openTasks.map((task) => {
                    const course = task.courseId ? courseById.get(task.courseId) : null
                    const bucket = dueBucket(task, now)
                    const dueMs = new Date(task.dueAt).getTime() - now.getTime()
                    const isUrgentToday =
                      bucket === 'today' &&
                      Number.isFinite(dueMs) &&
                      dueMs > 0 &&
                      dueMs <= 6 * 3_600_000
                    const statusView = getTaskStatusView(task, now)
                    const burn = ddlBurnDown(task, now)
                    const portalAction = getTaskPortalAction(task, course)
                    const draftSummary = homeworkDraftSummaries?.[task.id]
                    const classConflict = findTaskClassConflict(task, courses, scheduleAdjustments)
                    const showPortalAction = isPlatformTask(task) || portalAction.target !== null
                    const portalClass =
                      portalAction.kind === 'answer'
                        ? 'today-go-btn'
                        : portalAction.disabled
                          ? 'today-go-btn subtle is-disabled'
                          : 'today-go-btn subtle'
                    return (
                      <div
                        className={`today-task-row${bucket === 'overdue' ? ' is-overdue' : isUrgentToday ? ' is-urgent' : ''}`}
                        key={task.id}
                      >
                        {statusView.canToggleLocal ? (
                          <button
                            type="button"
                            className={`task-check${task.id === justCompletedId ? ' is-celebrating' : ''}`}
                            aria-label="标记为完成"
                            aria-pressed={false}
                            disabled={readOnly}
                            title={readOnly ? READ_ONLY_WORKSPACE_HINT : undefined}
                            onClick={() => handleToggleTask(task)}
                          >
                            <TaskCheckMark />
                            {task.id === justCompletedId ? (
                              <span className="task-check-burst" aria-hidden="true" />
                            ) : null}
                          </button>
                        ) : (
                          <span
                            className="task-check is-static"
                            title="学习通作业状态由平台同步"
                            aria-label="学习通作业"
                          >
                            <Circle />
                          </span>
                        )}

                        <button
                          type="button"
                          className="today-task-main"
                          onClick={() => onOpenTask(task)}
                        >
                          <span className="today-task-title">{task.title}</span>
                          <span className="today-task-meta">
                            {course ? (
                              <span
                                className="today-course-dot"
                                style={{ background: course.color }}
                                aria-hidden="true"
                              />
                            ) : null}
                            <span>
                              {course ? courseLabel(course) : '本地任务'} ·{' '}
                              {TASK_KIND_LABEL[task.kind]}
                            </span>
                            <SourcePill source={task.source} />
                          </span>
                        </button>

                        <div className="today-task-tail">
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
                              <span
                                className={`draft-stage-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}
                              >
                                <NotebookPen size={11} aria-hidden="true" />
                                <span>{formatDraftSummaryLabel(draftSummary)}</span>
                              </span>
                            )
                          ) : null}
                          {classConflict ? (
                            <span
                              className="ddl-class-conflict-pill"
                              title={
                                classConflict.kind === 'during_class'
                                  ? `截止时间与「${classConflict.courseName}」（${classConflict.startTime}–${classConflict.endTime}）上课重合，建议提前提交`
                                  : `下课后 15 分钟内截止（${classConflict.courseName} ${classConflict.startTime}–${classConflict.endTime}），建议提前准备`
                              }
                            >
                              <AlertTriangle size={11} aria-hidden="true" />
                              <span>
                                {classConflict.kind === 'during_class'
                                  ? '上课时截止'
                                  : '下课即截止'}
                              </span>
                            </span>
                          ) : null}
                          <span className={`studio-due-pill ${isUrgentToday ? 'urgent' : bucket}`}>
                            <DdlBurnLine burn={burn} />
                            {formatRemainingCompact(task.dueAt, now)}
                          </span>
                          {!readOnly && onArchiveTask && canArchiveOverdueTask(task, now) ? (
                            <button
                              type="button"
                              className="today-archive-btn"
                              onClick={() => onArchiveTask(task, true)}
                              title="已截止无法作答？移出待交并归档（保留“未提交”原貌，随时可恢复）"
                              aria-label="已截止无法作答，移出待交并归档"
                            >
                              <Archive size={12} aria-hidden="true" />
                              <span>归档</span>
                            </button>
                          ) : null}
                          {showPortalAction ? (
                            <button
                              type="button"
                              className={portalClass}
                              onClick={() => onOpenTaskInPortal(task)}
                              disabled={portalAction.disabled}
                              aria-disabled={portalAction.disabled}
                              title={portalAction.title}
                            >
                              {portalAction.label} <ExternalLink size={11} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                    )
                  })
                )}
              </div>

              {reviewTasks.length > 0 ? (
                <div className="today-review-block" aria-label="已提交待审核">
                  <div className="studio-section-head today-review-head">
                    <div className="studio-section-title today-review-title-group">
                      <span className="today-review-indicator" aria-hidden="true" />
                      <span className="today-review-heading">
                        <h3>等待批阅</h3>
                        <span className="today-review-heading-note">已提交 · 等待老师处理</span>
                      </span>
                      {pendingReviewCount > 0 ? (
                        <span
                          className="today-review-pending"
                          aria-label={`${pendingReviewCount} 项待审核`}
                        >
                          <strong>{pendingReviewCount}</strong>
                          <span>项待审核</span>
                        </span>
                      ) : null}
                      {pendingReviewCount === 0 || reviewTasks.length > pendingReviewCount ? (
                        <span className="studio-count-pill review" title="已提交和待审核总数">
                          {pendingReviewCount > 0
                            ? `共 ${reviewTasks.length} 项`
                            : `${reviewTasks.length} 项`}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => onNavigate('records')}
                    >
                      查看全部提交 <ArrowRight size={12} />
                    </button>
                  </div>
                  <div className="today-review-list">
                    {visibleReviewTasks.map((task) => {
                      const course = task.courseId ? courseById.get(task.courseId) : null
                      const isPending = task.platformStatusKind === 'pending_review'
                      return (
                        <button
                          key={task.id}
                          type="button"
                          className={`today-review-row${isPending ? ' is-pending' : ''}`}
                          onClick={() => onOpenTask(task)}
                        >
                          <span
                            className="today-course-dot"
                            style={{ background: course?.color ?? 'var(--ds-warning)' }}
                            aria-hidden="true"
                          />
                          <span className="today-review-copy">
                            <span className="today-review-title">{task.title}</span>
                            <span className="today-review-course">
                              {course ? courseLabel(course) : '未关联课程'}
                              <SourcePill source={task.source} />
                            </span>
                          </span>
                          <Badge
                            tone={platformTone(task.platformStatusKind)}
                            className={`today-review-badge platform-tag ${task.platformStatusKind}`}
                          >
                            <Clock3 size={11} aria-hidden="true" />
                            {getTaskStatusView(task, now).platformLabel}
                          </Badge>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ) : dataCondition === 'failure' ||
                dataCondition === 'partial' ||
                dataCondition === 'expired' ? (
                <div className="today-review-uncertain">
                  <Clock3 size={13} aria-hidden="true" />
                  <span>
                    {reviewEmpty.title}：{reviewEmpty.description}
                  </span>
                </div>
              ) : null}
            </section>

            <aside className="today-column today-side-col" aria-label="节拍、书桌一隅与通知">
              <TodayRhythmCard rhythm={weeklyRhythm} />

              {upcomingExams.items.length > 0 ? (
                <div
                  className={`today-side-block today-exam-block${upcomingExams.ongoingCount > 0 ? ' has-ongoing' : ''}`}
                  aria-label="近期考试"
                >
                  <div className="studio-section-head">
                    <div className="studio-section-title">
                      <CalendarClock size={13} aria-hidden="true" />
                      <h2>近期考试</h2>
                      <span className="studio-count-pill">{upcomingExams.items.length}</span>
                    </div>
                    <button
                      type="button"
                      className="today-exam-all-link"
                      onClick={() => onNavigate('exams')}
                    >
                      全部考试 <ArrowRight size={12} />
                    </button>
                  </div>
                  <div className="today-exam-list">
                    {upcomingExams.items.map(({ exam, bucket, course, countdownLabel }) => (
                      <button
                        key={exam.id}
                        type="button"
                        className="today-exam-row"
                        onClick={() => (course ? onOpenCourse(course) : onNavigate('exams'))}
                        title={course ? `进入课程「${course.name}」` : '查看考试安排'}
                      >
                        <span className="today-exam-copy">
                          <span className="today-exam-title">{exam.title}</span>
                          <span className="today-exam-meta">
                            {exam.courseName || '课程未标注'}
                            {exam.startAt ? ` · ${formatDateTime(exam.startAt)}` : ''}
                          </span>
                        </span>
                        <span
                          className={`today-exam-pill${bucket === 'ongoing' ? ' is-ongoing' : ''}`}
                        >
                          {countdownLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              <div className="today-desk-surface" aria-label="笔记与通知">
                {reviewNotes.items.length > 0 && onOpenNote ? (
                  <div
                    className="today-desk-section today-notes-block"
                    aria-label="待复习与置顶笔记"
                  >
                    <div className="studio-section-head">
                      <div className="studio-section-title">
                        <NotebookPen size={13} aria-hidden="true" />
                        <h2>待复习笔记</h2>
                        {reviewNotes.toReviewCount > 0 ? (
                          <span className="studio-count-pill review">
                            {reviewNotes.toReviewCount}
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className="today-notes-all-link"
                        onClick={() => onNavigate('courses')}
                      >
                        课程空间 <ArrowRight size={12} />
                      </button>
                    </div>
                    <div className="today-notes-list">
                      {reviewNotes.items.map((note) => {
                        const course = note.courseId ? courseById.get(note.courseId) : null
                        const checklist = countMarkdownCheckboxes(note.content)
                        return (
                          <button
                            key={note.id}
                            type="button"
                            className="today-note-row"
                            onClick={() => onOpenNote(note)}
                          >
                            <span
                              className="today-course-dot"
                              style={{ background: course?.color ?? 'var(--ds-accent)' }}
                              aria-hidden="true"
                            />
                            <span className="today-note-copy">
                              <span className="today-note-title">
                                {note.pinned ? <Pin size={10} aria-hidden="true" /> : null}
                                <span>{note.title}</span>
                              </span>
                              <span className="today-note-meta">
                                {course ? courseLabel(course) : '未关联课程'} ·{' '}
                                {STUDY_NOTE_KIND_LABEL[note.kind]}
                                {checklist.total > 0 ? (
                                  <span className="today-note-check">
                                    <ListChecks size={10} aria-hidden="true" />
                                    {checklist.checked}/{checklist.total}
                                  </span>
                                ) : null}
                              </span>
                            </span>
                            {note.reviewState === 'to_review' ? (
                              <span className="nb-review-dot is-to_review">待复习</span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : null}

                <div className="today-desk-section today-notices-inline">
                  <div className="studio-section-head">
                    <div className="studio-section-title">
                      <h2>最新通知</h2>
                      {prioritizedNotices.unreadCount > 0 ? (
                        <span className="today-notice-unread-pill">
                          未读 {prioritizedNotices.unreadCount}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => onNavigate('notices')}
                    >
                      收件箱 <ArrowRight size={12} />
                    </button>
                  </div>

                  {recentNotices.length > 0 && recentNotices.every((notice) => notice.isDemo) ? (
                    <p className="today-notice-provenance">本地演示通知，不代表学习通平台数据</p>
                  ) : null}

                  {recentNotices.length === 0 ? (
                    <div className="today-notice-empty">
                      <BellRing size={15} aria-hidden="true" />
                      <div className="today-notice-empty-copy">
                        <strong>{noticesEmpty.title}</strong>
                        <span>{noticesEmpty.description}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="today-notice-list">
                      {recentNotices.map((notice) => (
                        <button
                          key={notice.id}
                          type="button"
                          className="today-notice-row notice-item"
                          aria-label={`查看通知：${notice.title}`}
                          onClick={() => onNavigate('notices')}
                        >
                          <span className="today-notice-icon" aria-hidden="true">
                            <Megaphone size={12} />
                          </span>
                          <span className="today-notice-main">
                            <span className="today-notice-title">
                              {notice.read === false ? <span className="today-unread-dot" /> : null}
                              {notice.title}
                              <SourcePill source={notice.source} />
                            </span>
                            <span className="today-notice-meta">
                              <Clock3 size={10} />
                              {relativeTime(notice.publishedAt)} ·{' '}
                              {notice.isDemo
                                ? '演示通知'
                                : notice.courseName || notice.sender || platformName}
                            </span>
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </aside>
          </div>

          <Calendar
            embedded
            tasks={tasks}
            courses={courses}
            exams={exams}
            now={now}
            weekStartsOn={weekStartsOn}
            scheduleAdjustments={scheduleAdjustments}
            headerBadge={liveClassBadge}
            onOpenTask={onOpenTask}
            onOpenTaskInPortal={onOpenTaskInPortal}
            onOpenCourse={onOpenCourse}
            onNavigateExams={(exam) => (onOpenExam ? onOpenExam(exam) : onNavigate('exams'))}
            onExportIcs={onExportScheduleIcs}
          />

          {activitiesSnapshot &&
          (activitiesSnapshot.activities.length > 0 ||
            activitiesSnapshot.health.hasIncompleteScans) ? (
            <section
              className="today-activities-section today-activities-block"
              aria-label="课堂活动监测"
            >
              <TodayActivitiesCard
                activities={activitiesSnapshot.activities}
                scans={activitiesSnapshot.scans}
                health={activitiesSnapshot.health}
                ignoredCourseKeys={activitiesSnapshot.ignoredCourseKeys}
                loading={activitiesLoading}
                readOnly={readOnly}
                lastCheckedAt={activitiesSnapshot.checkedAt}
                now={now}
                onRefresh={onRefreshActivities}
                onOpenCourse={onOpenCourseByKey}
                onOpenActivity={onOpenActivity}
                onOpenOfficialUrl={
                  onOpenActivityOfficial
                    ? (activity) => {
                        if (activity.sourceUrl) onOpenActivityOfficial(activity.sourceUrl)
                      }
                    : undefined
                }
                onOpenAll={onOpenCourseByKey}
              />
            </section>
          ) : null}
        </>
      )}
    </div>
  )
}
