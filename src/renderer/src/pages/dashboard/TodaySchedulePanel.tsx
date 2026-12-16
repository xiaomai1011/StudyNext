import { Fragment, useMemo, useState, type CSSProperties, type JSX } from 'react'
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths
} from 'date-fns'
import { ChevronLeft, ChevronRight, Clock3, MapPin } from 'lucide-react'
import type { Course, CourseSession, Exam, NavigateTarget, Task } from '@shared/types'
import { addLocalDays, startOfLocalDay } from '@shared/domain'
import { isTaskActionable } from '@shared/task-state'
import { compareActionableTasksByUrgency } from '@shared/task-workflow'
import {
  buildDaySessions,
  formatLocalDateKey,
  formatMidnightBoundaryHint,
  formatScheduleDayHeading,
  getSessionsForDate,
  groupExamsByLocalDay,
  groupTasksByLocalDay,
  type DayExamItem,
  type ScheduledCourseSession
} from '@shared/today-schedule'
import { buildWeekPeriods, sessionMatchesPeriod } from '@shared/week-timetable'
import { formatWeekParityBadge, type ScheduleAdjustment } from '@shared/schedule-rules'
import { SessionStatePill } from '../../ui/primitives'
import { SourcePill } from '../../components/SourceBadges'
import { useCourseDisplayTools } from './course-display'
import { formatClockLabel } from './OpalHeroArtwork'

const WEEKDAY_MINI = ['日', '一', '二', '三', '四', '五', '六']
/** 截止 / 考试圆点的固定语义色（与完整月视图保持一致）。 */
const OPAL_TASK_DOT = '#E07046'
const OPAL_EXAM_DOT = '#D98A1A'
/** 首页课表预览面板的三种模式。 */
type SchedulePreviewView = 'today' | 'week' | 'month'

interface TodaySchedulePanelProps {
  courses: Course[]
  tasks: Task[]
  exams: Exam[]
  now: Date
  weekStartsOn: 0 | 1
  scheduleAdjustments?: readonly ScheduleAdjustment[] | undefined
  todayActiveCourses: Course[]
  todaySessions: ScheduledCourseSession[]
  nowMinutes: number
  currentWeek: number | null
  onOpenCourse: (course: Course) => void
  onOpenTask: (task: Task) => void
  onNavigate: (target: NavigateTarget) => void
  requestCalendarView: (view: 'timetable' | 'month') => void
}

/**
 * 首页左栏：今日时间轴 / 简略本周课表 / 简略月历三种模式的课表预览面板。
 * 视图切换、周条选中与月历游标都是本面板的本地状态，不向父级泄漏。
 */
export function TodaySchedulePanel({
  courses,
  tasks,
  exams,
  now,
  weekStartsOn,
  scheduleAdjustments,
  todayActiveCourses,
  todaySessions,
  nowMinutes,
  currentWeek,
  onOpenCourse,
  onOpenTask,
  onNavigate,
  requestCalendarView
}: TodaySchedulePanelProps): JSX.Element {
  const { courseById, courseDisplay, courseLabel } = useCourseDisplayTools(courses)

  // 首页课表预览面板：今日 / 本周（简略版）/ 月视图（简略版）
  const [scheduleView, setScheduleView] = useState<SchedulePreviewView>('today')
  const [selectedStripDateKey, setSelectedStripDateKey] = useState<string | null>(null)
  const [monthCursor, setMonthCursor] = useState<Date>(() => startOfMonth(now))
  const [selectedMonthDateKey, setSelectedMonthDateKey] = useState<string | null>(null)

  /* ------------------------------------------------------------------ *
   * 首页课表预览面板（今日时间轴 / 简略版周课表 / 简略版月历）数据源
   * ------------------------------------------------------------------ */
  const todayDateKey = formatLocalDateKey(now)
  const effectiveStripDateKey = selectedStripDateKey ?? todayDateKey
  const tasksByDay = useMemo(() => groupTasksByLocalDay(tasks), [tasks])
  const examsByDay = useMemo(() => groupExamsByLocalDay(exams, courses, now), [exams, courses, now])

  const weekStart = useMemo(() => {
    const diff = (now.getDay() - weekStartsOn + 7) % 7
    return startOfLocalDay(addLocalDays(now, -diff))
  }, [now, weekStartsOn])

  const stripDays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) => {
        const date = addLocalDays(weekStart, index)
        return { date, dateKey: formatLocalDateKey(date) }
      }),
    [weekStart]
  )

  const stripSessionsByKey = useMemo(() => {
    const map = new Map<string, Array<{ course: Course; session: CourseSession }>>()
    for (const day of stripDays) {
      map.set(day.dateKey, getSessionsForDate(courses, day.date, scheduleAdjustments))
    }
    return map
  }, [stripDays, courses, scheduleAdjustments])

  const selectedStripDate = useMemo(
    () =>
      stripDays.find((day) => day.dateKey === effectiveStripDateKey)?.date ?? startOfLocalDay(now),
    [stripDays, effectiveStripDateKey, now]
  )

  const selectedStripSessions = useMemo(
    () =>
      effectiveStripDateKey === todayDateKey
        ? todaySessions
        : buildDaySessions(todayActiveCourses, tasks, selectedStripDate, now, scheduleAdjustments),
    [
      effectiveStripDateKey,
      todayDateKey,
      todaySessions,
      todayActiveCourses,
      tasks,
      selectedStripDate,
      now,
      scheduleAdjustments
    ]
  )

  // 当天全部可执行的待交截止：不再静默截断，课表时间轴与截止面板各取所需。
  const selectedStripAllDeadlines = useMemo(
    () =>
      [...(tasksByDay.get(effectiveStripDateKey) ?? []).filter(isTaskActionable)].sort(
        compareActionableTasksByUrgency
      ),
    [tasksByDay, effectiveStripDateKey]
  )

  // 动态课表标题与无障碍标签：今天 / 明天 / 昨日 / 具体日期。
  const dayHeading = useMemo(
    () => formatScheduleDayHeading(selectedStripDate, now),
    [selectedStripDate, now]
  )

  const compactWeek = useMemo(() => {
    const allSessions: CourseSession[] = []
    const days = stripDays.map((day) => {
      const sessions = stripSessionsByKey.get(day.dateKey) ?? []
      for (const entry of sessions) allSessions.push(entry.session)
      return { date: day.date, dateKey: day.dateKey, sessions }
    })
    const columns = days.filter((day) => {
      const weekday = day.date.getDay()
      if (weekday >= 1 && weekday <= 5) return true
      return day.sessions.length > 0
    })
    const periods = buildWeekPeriods(allSessions).filter((period) =>
      columns.some((day) =>
        day.sessions.some((entry) => sessionMatchesPeriod(entry.session, period))
      )
    )
    const sessionCount = columns.reduce((total, day) => total + day.sessions.length, 0)
    return { columns, periods, sessionCount }
  }, [stripDays, stripSessionsByKey])

  const monthGridDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(monthCursor), { weekStartsOn })
    const end = endOfWeek(endOfMonth(monthCursor), { weekStartsOn })
    return eachDayOfInterval({ start, end })
  }, [monthCursor, weekStartsOn])

  const monthWeekdayLabels = useMemo(
    () => Array.from({ length: 7 }, (_, index) => WEEKDAY_MINI[(index + weekStartsOn) % 7] ?? ''),
    [weekStartsOn]
  )

  const monthDayInfo = useMemo(() => {
    const map = new Map<
      string,
      {
        date: Date
        sessions: Array<{ course: Course; session: CourseSession }>
        tasks: Task[]
        exams: DayExamItem[]
      }
    >()
    for (const date of monthGridDays) {
      const key = formatLocalDateKey(date)
      map.set(key, {
        date,
        sessions: getSessionsForDate(courses, date, scheduleAdjustments),
        tasks: (tasksByDay.get(key) ?? []).filter(isTaskActionable),
        exams: examsByDay.get(key) ?? []
      })
    }
    return map
  }, [monthGridDays, courses, scheduleAdjustments, tasksByDay, examsByDay])

  const effectiveMonthDateKey = selectedMonthDateKey ?? todayDateKey
  const selectedMonthInfo = monthDayInfo.get(effectiveMonthDateKey) ?? null
  const monthSessionCount = useMemo(() => {
    let total = 0
    for (const info of monthDayInfo.values()) total += info.sessions.length
    return total
  }, [monthDayInfo])

  const weekRangeLabel = useMemo(() => {
    const first = stripDays[0]?.date
    const last = stripDays[stripDays.length - 1]?.date
    if (!first || !last) return ''
    return `${first.getMonth() + 1}月${first.getDate()}日 – ${last.getMonth() + 1}月${last.getDate()}日`
  }, [stripDays])

  const stepMiniMonth = (delta: number): void => {
    const next = startOfMonth(delta > 0 ? addMonths(monthCursor, 1) : subMonths(monthCursor, 1))
    setMonthCursor(next)
    setSelectedMonthDateKey(formatLocalDateKey(next))
  }

  const resetMiniMonth = (): void => {
    setMonthCursor(startOfMonth(now))
    setSelectedMonthDateKey(todayDateKey)
  }

  return (
    <section className="opal-schedule-col" aria-label="首页课表预览">
      <div className="opal-schedule-head">
        <div className="opal-schedule-title">
          <h2>
            {scheduleView === 'today'
              ? dayHeading.title
              : scheduleView === 'week'
                ? '本周课表'
                : '本月日程'}
          </h2>
          <span className="opal-count-pill">
            {scheduleView === 'today'
              ? selectedStripSessions.length
              : scheduleView === 'week'
                ? compactWeek.sessionCount
                : monthSessionCount}{' '}
            节
          </span>
          {scheduleView === 'today' && selectedStripAllDeadlines.length > 0 ? (
            <span className="opal-count-pill is-ddl">
              · {selectedStripAllDeadlines.length} 项截止
            </span>
          ) : null}
        </div>
        <div className="opal-schedule-seg" role="tablist" aria-label="首页课表预览模式">
          <button
            type="button"
            role="tab"
            aria-selected={scheduleView === 'today'}
            className={scheduleView === 'today' ? 'is-active' : undefined}
            onClick={() => setScheduleView('today')}
          >
            今日
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scheduleView === 'week'}
            className={scheduleView === 'week' ? 'is-active' : undefined}
            onClick={() => setScheduleView('week')}
          >
            本周
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={scheduleView === 'month'}
            className={scheduleView === 'month' ? 'is-active' : undefined}
            onClick={() => setScheduleView('month')}
          >
            月视图
          </button>
        </div>
      </div>

      {scheduleView === 'today' ? (
        <>
          <div className="opal-week-strip" role="group" aria-label="本周七天">
            {stripDays.map((day) => {
              const sessions = stripSessionsByKey.get(day.dateKey) ?? []
              const colors = Array.from(new Set(sessions.map((entry) => entry.course.color))).slice(
                0,
                3
              )
              const hasTask = (tasksByDay.get(day.dateKey) ?? []).some(isTaskActionable)
              const isSelected = day.dateKey === effectiveStripDateKey
              const isToday = day.dateKey === todayDateKey
              return (
                <button
                  key={day.dateKey}
                  type="button"
                  className={`opal-week-day${isSelected ? ' is-selected' : ''}${
                    isToday ? ' is-today' : ''
                  }`}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedStripDateKey(day.dateKey)}
                  title={`${day.date.getMonth() + 1}月${day.date.getDate()}日 · ${sessions.length} 节课`}
                >
                  <span className="opal-week-day-top">
                    <span className="opal-week-day-char">
                      {WEEKDAY_MINI[day.date.getDay()] ?? ''}
                    </span>
                    <span className="opal-week-day-num">{day.date.getDate()}</span>
                  </span>
                  <span className="opal-week-day-dots" aria-hidden="true">
                    {colors.map((color) => (
                      <i key={color} style={{ background: color }} />
                    ))}
                    {hasTask ? <i style={{ background: OPAL_TASK_DOT }} /> : null}
                  </span>
                </button>
              )
            })}
          </div>

          <section
            className="today-classes-ribbon opal-timeline-ribbon"
            aria-label={dayHeading.ariaLabel}
          >
            <div className="opal-timeline">
              <span className="opal-timeline-axis" aria-hidden="true" />
              {selectedStripSessions.length === 0 ? (
                <div className="opal-timeline-empty">当天无排课</div>
              ) : null}
              {selectedStripSessions.map(
                ({ course, session, state, timeHint, pendingTaskCount }) => {
                  const identity = courseDisplay(course)
                  const parityBadge = formatWeekParityBadge(session.weeks)
                  return (
                    <div key={session.id} className={`opal-timeline-row is-${state}`}>
                      <div className="opal-timeline-time">
                        <strong>{session.startTime}</strong>
                        <span>{session.endTime}</span>
                      </div>
                      <span
                        className="opal-timeline-node"
                        style={{ background: course.color }}
                        aria-hidden="true"
                      />
                      <button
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
                    </div>
                  )
                }
              )}
            </div>
          </section>

          {selectedStripAllDeadlines.length > 0 ? (
            <section
              className="opal-day-deadlines"
              aria-label={effectiveStripDateKey === todayDateKey ? '今日待交截止' : '当日待交截止'}
            >
              <div className="opal-day-deadlines-head">
                <Clock3 size={14} aria-hidden="true" />
                <h3>{effectiveStripDateKey === todayDateKey ? '今日待交截止' : '当日待交截止'}</h3>
                <span className="opal-day-deadlines-count">
                  {selectedStripAllDeadlines.length} 项
                </span>
                <button
                  type="button"
                  className="opal-day-deadlines-link"
                  onClick={() => onNavigate('tasks')}
                >
                  前往作业
                </button>
              </div>
              <div className="opal-day-deadlines-list">
                {selectedStripAllDeadlines.slice(0, 3).map((task) => {
                  const course = task.courseId ? courseById.get(task.courseId) : null
                  const due = new Date(task.dueAt)
                  const midnightHint = formatMidnightBoundaryHint(task.dueAt)
                  return (
                    <button
                      type="button"
                      className="opal-day-deadline-row"
                      key={task.id}
                      onClick={() => onOpenTask(task)}
                    >
                      <span
                        className="opal-day-deadline-dot"
                        style={{ background: course?.color ?? OPAL_TASK_DOT }}
                        aria-hidden="true"
                      />
                      <span className="opal-day-deadline-main">
                        <span className="opal-day-deadline-title">{task.title}</span>
                        <span className="opal-day-deadline-course">
                          {course ? courseLabel(course) : '本地任务'}
                        </span>
                      </span>
                      <span className="opal-day-deadline-time">
                        <strong>
                          {Number.isFinite(due.getTime()) ? formatClockLabel(due) : '--:--'}
                        </strong>
                        <span>截止</span>
                      </span>
                      {midnightHint ? (
                        <span className="opal-day-deadline-boundary" title={midnightHint.fullHint}>
                          {midnightHint.shortHint}
                        </span>
                      ) : null}
                    </button>
                  )
                })}
                {selectedStripAllDeadlines.length > 3 ? (
                  <button
                    type="button"
                    className="opal-day-deadlines-more"
                    onClick={() => onNavigate('tasks')}
                  >
                    查看全部 {selectedStripAllDeadlines.length} 项截止 →
                  </button>
                ) : null}
              </div>
            </section>
          ) : null}
        </>
      ) : null}

      {scheduleView === 'week' ? (
        <div className="opal-compact-week">
          {compactWeek.columns.length === 0 || compactWeek.periods.length === 0 ? (
            <div className="opal-compact-empty">本周暂无排课</div>
          ) : (
            <div
              className="opal-compact-week-grid"
              style={
                {
                  '--opal-week-cols': String(compactWeek.columns.length)
                } as CSSProperties
              }
            >
              <span className="opal-cw-corner" aria-hidden="true" />
              {compactWeek.columns.map((day) => (
                <span
                  key={`head-${day.dateKey}`}
                  className={`opal-cw-day${day.dateKey === todayDateKey ? ' is-today' : ''}`}
                >
                  <span>{WEEKDAY_MINI[day.date.getDay()] ?? ''}</span>
                  <strong>{day.date.getDate()}</strong>
                </span>
              ))}
              {compactWeek.periods.map((period) => (
                <Fragment key={period.key}>
                  <span className="opal-cw-period">
                    <strong>{period.label}</strong>
                    <span>{period.start}</span>
                  </span>
                  {compactWeek.columns.map((day) => {
                    const matches = day.sessions.filter((entry) =>
                      sessionMatchesPeriod(entry.session, period)
                    )
                    return (
                      <span
                        key={`${period.key}-${day.dateKey}`}
                        className={`opal-cw-cell${day.dateKey === todayDateKey ? ' is-today' : ''}`}
                      >
                        {matches.map((entry) => {
                          const identity = courseDisplay(entry.course)
                          return (
                            <button
                              key={entry.session.id}
                              type="button"
                              className="opal-cw-block"
                              style={{ '--course-color': entry.course.color } as CSSProperties}
                              onClick={() => onOpenCourse(entry.course)}
                              title={`${identity.fullLabel} · ${entry.session.startTime}–${entry.session.endTime} · ${entry.session.location || '地点待确认'}`}
                            >
                              <span className="opal-cw-block-title">{identity.title}</span>
                              <span className="opal-cw-block-meta">
                                {entry.session.location || '地点待确认'}
                              </span>
                            </button>
                          )
                        })}
                      </span>
                    )
                  })}
                </Fragment>
              ))}
            </div>
          )}
          <div className="opal-compact-week-foot">
            <span className="opal-compact-foot-note">
              {currentWeek ? `第 ${currentWeek} 周` : '本周'} · {weekRangeLabel}
            </span>
            <button
              type="button"
              className="opal-compact-foot-link"
              onClick={() => requestCalendarView('timetable')}
            >
              展开完整周课表 <span aria-hidden="true">↓</span>
            </button>
          </div>
        </div>
      ) : null}

      {scheduleView === 'month' ? (
        <div className="opal-compact-month">
          <div className="opal-mini-month-head">
            <strong className="opal-mini-month-title">
              {monthCursor.getFullYear()} 年 {monthCursor.getMonth() + 1} 月
            </strong>
            <div className="opal-mini-month-nav">
              <button
                type="button"
                aria-label="上一月"
                title="上一月"
                onClick={() => stepMiniMonth(-1)}
              >
                <ChevronLeft size={13} aria-hidden="true" />
              </button>
              <button type="button" aria-label="回到本月" onClick={resetMiniMonth}>
                本月
              </button>
              <button
                type="button"
                aria-label="下一月"
                title="下一月"
                onClick={() => stepMiniMonth(1)}
              >
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="opal-mini-month-grid">
            {monthWeekdayLabels.map((label, index) => (
              <span key={`${index}-${label}`} className="opal-mini-weekday">
                {label}
              </span>
            ))}
            {monthGridDays.map((date) => {
              const key = formatLocalDateKey(date)
              const info = monthDayInfo.get(key)
              const colors = Array.from(
                new Set((info?.sessions ?? []).map((entry) => entry.course.color))
              ).slice(0, 2)
              const hasTask = (info?.tasks.length ?? 0) > 0
              const hasExam = (info?.exams.length ?? 0) > 0
              const isSelected = key === effectiveMonthDateKey
              return (
                <button
                  key={key}
                  type="button"
                  className={`opal-mini-day${
                    isSameMonth(date, monthCursor) ? '' : ' is-other'
                  }${key === todayDateKey ? ' is-today' : ''}${isSelected ? ' is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedMonthDateKey(key)}
                  title={`${date.getMonth() + 1}月${date.getDate()}日`}
                >
                  <span className="opal-mini-day-num">{date.getDate()}</span>
                  <span className="opal-mini-day-dots" aria-hidden="true">
                    {colors.map((color) => (
                      <i key={color} style={{ background: color }} />
                    ))}
                    {hasTask ? <i style={{ background: OPAL_TASK_DOT }} /> : null}
                    {hasExam ? <i style={{ background: OPAL_EXAM_DOT }} /> : null}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="opal-mini-month-summary">
            <span className="opal-mini-summary-text">
              {selectedMonthInfo
                ? `${selectedMonthInfo.date.getMonth() + 1}月${selectedMonthInfo.date.getDate()}日 · ${selectedMonthInfo.sessions.length} 节课 · ${selectedMonthInfo.tasks.length} 项截止`
                : '请选择日期'}
            </span>
            <div className="opal-mini-summary-chips">
              {(selectedMonthInfo?.sessions ?? []).slice(0, 2).map((entry) => (
                <button
                  key={`chip-session-${entry.session.id}`}
                  type="button"
                  className="opal-mini-chip"
                  onClick={() => onOpenCourse(entry.course)}
                >
                  <span
                    className="today-course-dot"
                    style={{ background: entry.course.color }}
                    aria-hidden="true"
                  />
                  <span>{courseDisplay(entry.course).title}</span>
                </button>
              ))}
              {(selectedMonthInfo?.tasks ?? []).slice(0, 2).map((task) => (
                <button
                  key={`chip-task-${task.id}`}
                  type="button"
                  className="opal-mini-chip is-task"
                  onClick={() => onOpenTask(task)}
                >
                  <span className="today-course-dot" aria-hidden="true" />
                  <span>{task.title}</span>
                </button>
              ))}
            </div>
            <div className="opal-mini-summary-actions">
              {stripDays.some((day) => day.dateKey === effectiveMonthDateKey) ? (
                <button
                  type="button"
                  className="opal-compact-foot-link"
                  onClick={() => {
                    setSelectedStripDateKey(effectiveMonthDateKey)
                    setScheduleView('today')
                  }}
                >
                  查看当日时间轴
                </button>
              ) : null}
              <button
                type="button"
                className="opal-compact-foot-link"
                onClick={() => requestCalendarView('month')}
              >
                展开完整月视图 <span aria-hidden="true">↓</span>
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
