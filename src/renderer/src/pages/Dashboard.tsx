import { useEffect, useId, useMemo, useState, type CSSProperties, type JSX } from 'react'
import { differenceInCalendarDays } from 'date-fns'
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarClock,
  Clock3,
  CloudOff,
  ExternalLink,
  LogIn,
  MapPin,
  Plus,
  RefreshCw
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
import { addLocalDays, isDueAtUnknown, startOfLocalDay } from '@shared/domain'
import { getSemesterWindow } from '@shared/semesters'
import {
  dashboardOpenCandidates,
  dashboardOverdueCount,
  dashboardPreviewTasks
} from '@shared/dashboard-tasks'
import { getDashboardEmptyCopy, type DashboardEmptyCopy } from '@shared/dashboard-empty'
import {
  isChaoxingSecurityBlocked,
  isDataFreshnessStale,
  isSecurityBlockedMessage,
  resolveLastCompleteSyncAt,
  summarizeSyncIssueDetail
} from '@shared/sync-feedback'
import {
  buildDaySessions,
  classifyExamBucket,
  findNextUpcomingClass,
  getSessionsForDate,
  formatLocalDateKey,
  getUpcomingDashboardExams,
  selectCoursesActiveAt
} from '@shared/today-schedule'
import { findAdjustmentForDate, type ScheduleAdjustment } from '@shared/schedule-rules'
import {
  buildClearDayMessages,
  buildDeskGreetingWhisper,
  buildWeeklyRhythm
} from '@shared/today-delight'
import { useMinuteClock } from '../hooks/useMinuteClock'
import { formatDateTime, relativeTime } from '../lib/format'
import type { WorkspaceCapabilities } from '../lib/workspace-capabilities'
import { Button } from '../ui/primitives'
import { Calendar } from './Calendar'
import { QuickStartGuide } from '../components/QuickStartGuide'
import { type CourseActivityItem } from '../components/TodayActivitiesCard'
import { UnipusExpiredBanner, type UnipusExpiredBannerProps } from '../components/SourceBadges'
import { useCourseDisplayTools } from './dashboard/course-display'
import { buildHeroMetaItems, OpalHeroArtwork, syncBannerTone } from './dashboard/OpalHeroArtwork'
import { TodaySchedulePanel } from './dashboard/TodaySchedulePanel'
import { TodayWorkColumn } from './dashboard/TodayWorkColumn'
import { TodayBottomShelf } from './dashboard/TodayBottomShelf'

const WEEKDAY_SHORT = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_TOTAL_WEEKS = 16
/** 透传给内嵌完整日历的非破坏性视图请求。 */
type CalendarViewRequest = { view: 'timetable' | 'day' | 'month'; nonce: number }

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
  /** 打开学习通验证页面并在 Portal 内展示安全验证引导条。 */
  onOpenChaoxingVerification?: (() => void) | undefined
  onNavigate: (target: NavigateTarget) => void
  /** 单条通知标记已读（主进程持久化，同步后仍保持已读）。 */
  onMarkNoticeRead?: ((id: string) => Promise<void>) | undefined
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
  onOpenChaoxingVerification,
  onNavigate,
  onMarkNoticeRead
}: DashboardProps): JSX.Element {
  const now = useMinuteClock()
  const semesterTipId = useId()
  const [semesterTipDismissed, setSemesterTipDismissed] = useState(false)
  const [clearQuoteIndex, setClearQuoteIndex] = useState(0)
  const [calendarViewRequest, setCalendarViewRequest] = useState<CalendarViewRequest | undefined>(
    undefined
  )

  useEffect(() => {
    const dismissTip = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSemesterTipDismissed(true)
    }
    window.addEventListener('keydown', dismissTip)
    return () => window.removeEventListener('keydown', dismissTip)
  }, [])

  const { courseDisplay, courseLabel } = useCourseDisplayTools(courses)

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
    () => getUpcomingDashboardExams(exams, courses, now, { windowDays: 14, limit: 6 }),
    [exams, courses, now]
  )

  const openCandidates = useMemo(() => dashboardOpenCandidates(tasks, now), [tasks, now])
  const openTasks = useMemo(() => dashboardPreviewTasks(tasks, now, 6), [tasks, now])
  const openCount = openCandidates.length
  const overdueCount = useMemo(() => dashboardOverdueCount(tasks, now), [tasks, now])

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
  const securityBlocked =
    isChaoxingSecurityBlocked(chaoxing) ||
    isSecurityBlockedMessage(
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

  const tomorrow = startOfLocalDay(addLocalDays(now, 1))
  const hasDeadlineThroughToday = openCandidates.some(
    (task) => !isDueAtUnknown(task.dueAt) && Date.parse(task.dueAt) < tomorrow.getTime()
  )
  const weeklyRhythm = useMemo(
    () => buildWeeklyRhythm(tasks, studyNotes, now),
    [tasks, studyNotes, now]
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

  /**
   * Morning Opal 焦点卡的单一事实来源：完全由现有 Dashboard 状态推导，
   * 不引入任何新的数据获取或副作用。
   */
  const heroFocus = (() => {
    const live = todaySessions.find((item) => item.state === 'live')
    const upcoming = live ? null : todaySessions.find((item) => item.state === 'next')
    const later = live || upcoming ? null : todaySessions.find((item) => item.state === 'later')
    const sessionEntry = live ?? upcoming ?? later

    if (sessionEntry) {
      const { course, session, timeHint } = sessionEntry
      const kicker = live
        ? `正在上课 · ${timeHint || '进行中'}`
        : upcoming
          ? `下一节课 · ${timeHint || '即将开始'}`
          : `今日待上 · ${timeHint || session.startTime}`
      return {
        tone: live ? ('live' as const) : ('upcoming' as const),
        kicker,
        title: courseDisplay(course).title,
        metaItems: buildHeroMetaItems(
          `${session.startTime}–${session.endTime}`,
          session.location || '地点待确认',
          course.teacher
        ),
        onPrimary: (): void => onOpenCourse(course)
      }
    }

    if (nextClass) {
      const { course, session } = nextClass
      return {
        tone: 'upcoming' as const,
        kicker: `下一节课 · ${nextClass.dayLabel || '近期排课'}`,
        title: courseDisplay(course).title,
        metaItems: buildHeroMetaItems(
          `${session.startTime}–${session.endTime}`,
          session.location || '地点待确认',
          course.teacher
        ),
        onPrimary: (): void => onOpenCourse(course)
      }
    }

    return {
      tone: 'quiet' as const,
      kicker: '今日学习节奏',
      title: todayAdjustment?.kind === 'holiday' ? '今日放假停课' : '今日暂无待上课程',
      metaItems: [
        {
          key: 'quiet',
          icon: 'time' as const,
          text:
            openCount > 0
              ? `当前有 ${openCount} 项待交作业，适合集中推进`
              : sereneClearHint || activeClearMessage || '可自由安排复习与整理笔记'
        }
      ],
      onPrimary: (): void => onNavigate('courses')
    }
  })()

  /** 展开本周课表：尊重 prefers-reduced-motion，目标节点缺失时静默失败。 */
  const scrollToWeekTimetable = (): void => {
    const target = document.getElementById('today-week-timetable')
    if (!target) return
    const reduceMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' })
  }

  /** 平滑滚动到内嵌完整日历，并请求它切换到指定视图（非破坏性 prop）。 */
  const requestCalendarView = (view: 'timetable' | 'month'): void => {
    setCalendarViewRequest((current) => ({ view, nonce: (current?.nonce ?? 0) + 1 }))
    scrollToWeekTimetable()
  }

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
              <h1 className="page-title today-title">
                <span className="today-h1-word">今天</span>
                <span className="today-h1-date">{dateHeading}</span>
              </h1>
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
              {dataCondition === 'success' && lastCompleteSyncAt ? (
                <span className="today-summary-muted today-summary-sync">
                  <span className="today-summary-dot is-live" aria-hidden="true" />
                  已同步 {relativeTime(lastCompleteSyncAt)}
                </span>
              ) : (
                <span className="today-summary-muted">
                  {todaySessions.length > 0 ? `今日 ${todaySessions.length} 节课` : '今日无排课'}
                  {' · '}
                  {openCount > 0 ? `${openCount} 项待交` : '暂无待交'}
                </span>
              )}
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
              <>
                <button
                  type="button"
                  className="studio-strip-cta"
                  onClick={() => (onOpenChaoxingVerification ?? onOpenChaoxingHome)()}
                >
                  <ExternalLink size={12} /> 去学习通处理验证
                </button>
                <button
                  type="button"
                  className="text-link"
                  onClick={onQuickSync}
                  disabled={isSyncing}
                >
                  重试同步 <ArrowRight size={12} />
                </button>
              </>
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
          <section className={`opal-focus-hero is-${heroFocus.tone}`} aria-label="今日专注">
            <div className="opal-focus-hero-copy">
              <span className="opal-focus-hero-kicker">
                <Clock3 size={13} aria-hidden="true" />
                <span>{heroFocus.kicker}</span>
              </span>
              <h2 className="opal-focus-hero-title">{heroFocus.title}</h2>
              <p className="opal-focus-hero-meta">
                {heroFocus.metaItems.map((item) => (
                  <span key={item.key} className="opal-focus-hero-meta-item">
                    {item.icon === 'time' ? (
                      <CalendarClock size={13} aria-hidden="true" />
                    ) : item.icon === 'place' ? (
                      <MapPin size={13} aria-hidden="true" />
                    ) : (
                      <BookOpen size={13} aria-hidden="true" />
                    )}
                    <span>{item.text}</span>
                  </span>
                ))}
              </p>
              <div className="opal-focus-hero-actions">
                <button
                  type="button"
                  className="opal-focus-hero-cta is-primary"
                  onClick={heroFocus.onPrimary}
                >
                  <span>进入课程空间</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="opal-focus-hero-cta is-secondary"
                  onClick={scrollToWeekTimetable}
                >
                  <CalendarClock size={14} aria-hidden="true" />
                  <span>展开本周课表</span>
                </button>
              </div>
            </div>
            <OpalHeroArtwork />
          </section>

          <div className="opal-mid-grid">
            <TodaySchedulePanel
              courses={courses}
              tasks={tasks}
              exams={exams}
              now={now}
              weekStartsOn={weekStartsOn}
              scheduleAdjustments={scheduleAdjustments}
              todayActiveCourses={todayActiveCourses}
              todaySessions={todaySessions}
              nowMinutes={nowMinutes}
              currentWeek={currentWeek}
              onOpenCourse={onOpenCourse}
              onOpenTask={onOpenTask}
              onNavigate={onNavigate}
              requestCalendarView={requestCalendarView}
            />

            <TodayWorkColumn
              workspaceId={workspaceId}
              courses={courses}
              tasks={tasks}
              exams={exams}
              now={now}
              readOnly={readOnly}
              scheduleAdjustments={scheduleAdjustments}
              homeworkDraftSummaries={homeworkDraftSummaries}
              dataCondition={dataCondition}
              todoEmpty={todoEmpty}
              openCount={openCount}
              overdueCount={overdueCount}
              openTasks={openTasks}
              sereneClearHint={sereneClearHint}
              activeClearMessage={activeClearMessage}
              setClearQuoteIndex={setClearQuoteIndex}
              isSyncing={isSyncing}
              onOpenExam={onOpenExam}
              onOpenTask={onOpenTask}
              onOpenTaskInPortal={onOpenTaskInPortal}
              onOpenSubmissionWorkbench={onOpenSubmissionWorkbench}
              onToggleTask={onToggleTask}
              onArchiveTask={onArchiveTask}
              onOpenOverdueTasks={onOpenOverdueTasks}
              onQuickSync={onQuickSync}
              onConnectChaoxing={onConnectChaoxing}
              onNavigate={onNavigate}
            />
          </div>

          <TodayBottomShelf
            courses={courses}
            todayActiveCourses={todayActiveCourses}
            tasks={tasks}
            studyNotes={studyNotes}
            notices={notices}
            now={now}
            readOnly={readOnly}
            dataCondition={dataCondition}
            reviewEmpty={reviewEmpty}
            noticesEmpty={noticesEmpty}
            weeklyRhythm={weeklyRhythm}
            upcomingExams={upcomingExams}
            activitiesSnapshot={activitiesSnapshot}
            activitiesLoading={activitiesLoading}
            onOpenCourse={onOpenCourse}
            onOpenTask={onOpenTask}
            onOpenNote={onOpenNote}
            onNavigate={onNavigate}
            onMarkNoticeRead={onMarkNoticeRead}
            onOpenCourseByKey={onOpenCourseByKey}
            onOpenActivity={onOpenActivity}
            onRefreshActivities={onRefreshActivities}
            onOpenActivityOfficial={onOpenActivityOfficial}
          >
            <Calendar
              embedded
              tasks={tasks}
              courses={courses}
              exams={exams}
              now={now}
              weekStartsOn={weekStartsOn}
              scheduleAdjustments={scheduleAdjustments}
              externalViewRequest={calendarViewRequest}
              headerBadge={liveClassBadge}
              onOpenTask={onOpenTask}
              onOpenTaskInPortal={onOpenTaskInPortal}
              onOpenCourse={onOpenCourse}
              onNavigateExams={(exam) => (onOpenExam ? onOpenExam(exam) : onNavigate('exams'))}
              onExportIcs={onExportScheduleIcs}
            />
          </TodayBottomShelf>
        </>
      )}
    </div>
  )
}
