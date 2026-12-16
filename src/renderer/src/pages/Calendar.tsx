import {
  Fragment,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX
} from 'react'
import {
  addDays,
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
  subDays,
  subMonths,
  subWeeks
} from 'date-fns'
import {
  AlertTriangle,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Download,
  ExternalLink,
  MapPin
} from 'lucide-react'
import type { Course, Exam, Task } from '@shared/types'
import { resolveCourseMotif } from '@shared/course-motif'
import { getSemesterWindow, listSemesterOptions } from '@shared/semesters'
import {
  getTaskPortalAction,
  getTaskStatusView,
  isPlatformTask,
  isTaskActionable,
  isTaskClosedOrArchived
} from '@shared/task-state'
import {
  buildCourseDisplayMap,
  buildDayAgenda,
  countActionableTasksByCourse,
  findTaskClassConflict,
  formatLocalDateKey,
  formatMidnightBoundaryHint,
  getSessionsForDate,
  groupExamsByLocalDay,
  groupTasksByLocalDay,
  isCalendarTaskOverdue,
  parseTimeToMinutes,
  resolveEffectiveCalendarSemesterKey,
  selectCalendarSemesterCourses,
  sliceMonthCellEvents,
  type DayExamItem,
  type ExamScheduleBucket
} from '@shared/today-schedule'
import { buildWeekPeriods, sessionMatchesPeriod, weekPeriodKey } from '@shared/week-timetable'
import {
  findAdjustmentForDate,
  formatWeekParityBadge,
  type ScheduleAdjustment
} from '@shared/schedule-rules'
import { useMinuteClock } from '../hooks/useMinuteClock'
import { formatTime, sessionClockState } from '../lib/format'
import { Badge, SessionStatePill } from '../ui/primitives'
import { platformStatusTone } from '../ui/status'
import { CourseMotifArt } from '../components/CourseMotifArt'

interface CalendarProps {
  tasks: Task[]
  courses: Course[]
  exams?: Exam[]
  now?: Date
  weekStartsOn: 0 | 1
  scheduleAdjustments?: readonly ScheduleAdjustment[] | undefined
  embedded?: boolean
  headerBadge?: JSX.Element | null
  /**
   * 非破坏性外部视图请求：首页的简略版课表面板点击「展开完整周课表 / 月视图」时
   * 传入一个带 nonce 的请求，内嵌日历在 effect 中跟随切换到对应视图。
   */
  externalViewRequest?: { view: CalendarView; nonce: number } | undefined
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal?: (task: Task) => void
  onOpenCourse: (course: Course) => void
  onNavigateExams?: ((exam: Exam) => void) | undefined
  onExportIcs?: ((semester: string | null) => void) | undefined
}

type CalendarView = 'timetable' | 'day' | 'month'
/** 课表视图分段器顺序：与下方按钮顺序严格一致，供方向感衔接动效判断前后关系。 */
const CALENDAR_VIEW_ORDER: readonly CalendarView[] = ['timetable', 'day', 'month']
/** 视图切换方向：next / prev 触发方向感入场，none 表示无过渡（首次加载或同视图）。 */
type CalendarViewDir = 'next' | 'prev' | 'none'

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六']

/**
 * 装饰层永远 `aria-hidden`，且是 `.week-session-name` 的兄弟节点，
 * 因此 `.week-session-name` 的文本契约保持 100% 不变。
 * 母题与「我的课程」封面同源（`resolveCourseMotif`），同一门课两处图形一致。
 */
function WeekSessionMotif({ course }: { course: Course }): JSX.Element {
  return (
    <span className="week-session-motif" aria-hidden="true">
      <CourseMotifArt kind={resolveCourseMotif(course)} variant="tile" />
    </span>
  )
}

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

const EXAM_BUCKET_LABEL: Record<ExamScheduleBucket, string> = {
  ongoing: '进行中',
  upcoming: '即将开始',
  past: '已结束',
  unknown: '时间待确认'
}

function taskColor(task: Task, courseById: Map<string, Course>): string {
  if (!task.courseId) return 'var(--warning)'
  return courseById.get(task.courseId)?.color ?? 'var(--warning)'
}

export function Calendar({
  tasks,
  courses,
  exams = [],
  now: externalNow,
  weekStartsOn,
  scheduleAdjustments,
  embedded = false,
  headerBadge = null,
  externalViewRequest,
  onOpenTask,
  onOpenTaskInPortal,
  onOpenCourse,
  onNavigateExams,
  onExportIcs
}: CalendarProps): JSX.Element {
  const [view, setView] = useState<CalendarView>('timetable')
  const [viewDir, setViewDir] = useState<CalendarViewDir>('none')
  const viewTabsRef = useRef<HTMLDivElement>(null)
  const [viewSlider, setViewSlider] = useState<SliderRect | null>(null)
  const [sliderIsInitial, setSliderIsInitial] = useState(true)
  const [hoveredCourseId, setHoveredCourseId] = useState<string | null>(null)
  const [focusedCourseId, setFocusedCourseId] = useState<string | null>(null)
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null)
  const spotlightCourseId = hoveredCourseId ?? focusedCourseId
  // null = auto-follow live `now` (including across midnight / semester transitions)
  const [manualDate, setManualDate] = useState<Date | null>(null)
  const fallbackNow = useMinuteClock(externalNow === undefined)
  // undefined = auto mode (follows active semester at `selectedDate`); null = user chose all; string = manual semester
  const [manualSemesterKey, setManualSemesterKey] = useState<string | null | undefined>(undefined)

  const now = externalNow ?? fallbackNow
  const selectedDate = manualDate ?? now
  const anchor = selectedDate

  const semesterOptions = useMemo(() => listSemesterOptions(courses), [courses])
  const semesterKey = useMemo(
    () => resolveEffectiveCalendarSemesterKey(courses, manualSemesterKey, selectedDate),
    [courses, manualSemesterKey, selectedDate]
  )

  const semesterCourses = useMemo(
    () => selectCalendarSemesterCourses(courses, semesterKey, manualSemesterKey === undefined),
    [courses, semesterKey, manualSemesterKey]
  )
  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses])
  const courseDisplayMap = useMemo(() => buildCourseDisplayMap(courses), [courses])
  const courseDisplay = (course: Course) =>
    courseDisplayMap.get(course.id) ?? {
      title: course.name,
      classTag: null,
      fullLabel: course.name
    }
  const courseLabel = (course: Course): string => courseDisplay(course).fullLabel
  const pendingByCourse = useMemo(() => countActionableTasksByCourse(tasks), [tasks])

  const tasksByDay = useMemo(() => groupTasksByLocalDay(tasks), [tasks])
  const examsByDay = useMemo(() => groupExamsByLocalDay(exams, courses, now), [exams, courses, now])

  const openExamItem = (item: DayExamItem): void => {
    onNavigateExams?.(item.exam)
  }

  const resolveViewDir = (nextView: CalendarView): CalendarViewDir => {
    const from = CALENDAR_VIEW_ORDER.indexOf(view)
    const to = CALENDAR_VIEW_ORDER.indexOf(nextView)
    if (from === to) return 'none'
    return to > from ? 'next' : 'prev'
  }

  /** Unified date navigation helper keeping selectedDate & anchor synchronized across views. */
  const focusDate = (nextDate: Date, nextView?: CalendarView): void => {
    setManualDate(nextDate)
    if (nextView) {
      setViewDir(resolveViewDir(nextView))
      setView(nextView)
    }
  }

  const switchView = (nextView: CalendarView): void => {
    setViewDir(resolveViewDir(nextView))
    setView(nextView)
  }

  // 跟随首页简略版面板的展开请求；nonce 幂等保护保证同一次点击只生效一次。
  const externalNonceRef = useRef<number | null>(null)
  useEffect(() => {
    const request = externalViewRequest
    if (!request || externalNonceRef.current === request.nonce) return
    externalNonceRef.current = request.nonce
    const from = CALENDAR_VIEW_ORDER.indexOf(view)
    const to = CALENDAR_VIEW_ORDER.indexOf(request.view)
    setViewDir(from === to ? 'none' : to > from ? 'next' : 'prev')
    setView(request.view)
  }, [externalViewRequest, view])

  // 三视图分段器共享滑动指示器：useLayoutEffect + ResizeObserver 保证首帧与缩放都不越界。
  useLayoutEffect(() => {
    const root = viewTabsRef.current
    if (!root) return
    const measure = (): void => {
      const next = measureActiveThumb(root)
      setViewSlider((current) => (sameRect(current, next) ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    for (const child of Array.from(root.children)) observer.observe(child)
    return () => observer.disconnect()
  }, [view])

  // 首帧以 is-initial（无 transition）静默落位；待该帧绘制完成后解除，
  // 之后（含用户第一次点击）每次切换都走顺滑过渡。
  useEffect(() => {
    if (!viewSlider || !sliderIsInitial) return
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setSliderIsInitial(false))
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [viewSlider, sliderIsInitial])

  const openDayView = (date: Date): void => {
    focusDate(date, 'day')
  }

  const monthDays = useMemo(() => {
    const start = startOfWeek(startOfMonth(anchor), { weekStartsOn })
    const end = endOfWeek(endOfMonth(anchor), { weekStartsOn })
    return eachDayOfInterval({ start, end })
  }, [anchor, weekStartsOn])

  const monthLegendCourses = useMemo(() => {
    const scheduled = semesterCourses.filter((course) => course.schedule.length > 0)
    return {
      visible: scheduled.slice(0, 8),
      overflow: Math.max(0, scheduled.length - 8)
    }
  }, [semesterCourses])

  const weekDays = useMemo(() => {
    const start = startOfWeek(anchor, { weekStartsOn })
    return eachDayOfInterval({ start, end: addWeeks(start, 1) }).slice(0, 7)
  }, [anchor, weekStartsOn])

  const weekdayHeaders = useMemo(() => {
    const start = startOfWeek(new Date(), { weekStartsOn })
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(start)
      day.setDate(start.getDate() + index)
      return WEEKDAY_NAMES[day.getDay()]
    })
  }, [weekStartsOn])

  const selectedAgenda = useMemo(
    () =>
      buildDayAgenda(
        selectedDate,
        semesterCourses,
        tasksByDay,
        examsByDay,
        tasks,
        now,
        scheduleAdjustments
      ),
    [selectedDate, semesterCourses, tasksByDay, examsByDay, tasks, now, scheduleAdjustments]
  )

  // 日视图计数口径：待交（可执行）与含历史总数分开统计，两者不同时才展示差异。
  const dayActionableCount = useMemo(
    () => selectedAgenda.tasks.filter(isTaskActionable).length,
    [selectedAgenda]
  )

  const title =
    view === 'month'
      ? `${anchor.getFullYear()} 年 ${anchor.getMonth() + 1} 月`
      : view === 'day'
        ? `${format(selectedDate, 'M月d日')} · 周${WEEKDAY_NAMES[selectedDate.getDay()]}`
        : `${format(weekDays[0] ?? anchor, 'M月d日')} – ${format(weekDays[6] ?? anchor, 'M月d日')}`

  const anchorSemesterWindow = getSemesterWindow(semesterCourses, selectedDate)
  const activeWeekNumber =
    semesterKey === null && semesterOptions.length > 1 ? null : anchorSemesterWindow.currentWeek

  const todayWeekday = now.getDay() === 0 ? 7 : now.getDay()
  const isCurrentWeekAnchor = isSameDay(
    startOfWeek(anchor, { weekStartsOn }),
    startOfWeek(now, { weekStartsOn })
  )

  const timetableDays = useMemo(() => {
    return weekDays.map((date) => {
      const dayWeekday = date.getDay() || 7
      const key = formatLocalDateKey(date)
      return {
        weekday: dayWeekday,
        date,
        dateKey: key,
        adjustment: findAdjustmentForDate(scheduleAdjustments, key),
        sessions: getSessionsForDate(semesterCourses, date, scheduleAdjustments),
        tasks: tasksByDay.get(key) ?? [],
        exams: examsByDay.get(key) ?? []
      }
    })
  }, [weekDays, semesterCourses, tasksByDay, examsByDay, scheduleAdjustments])

  const hasTimetableAgenda = useMemo(
    () => timetableDays.some((day) => day.tasks.length > 0 || day.exams.length > 0),
    [timetableDays]
  )

  const timetablePeriods = useMemo(
    () =>
      buildWeekPeriods(timetableDays.flatMap((day) => day.sessions.map((item) => item.session))),
    [timetableDays]
  )
  const nowMinutes = now.getHours() * 60 + now.getMinutes()

  /** 当前时间落入的节次行；不在任何节次内（课间/晚间）时无当前时段指示。 */
  const activePeriod = useMemo(() => {
    if (!isCurrentWeekAnchor) return null
    const liveSession = timetableDays
      .find((day) => day.weekday === todayWeekday)
      ?.sessions.find(({ session }) => sessionClockState(session, nowMinutes) === 'ongoing')
    const livePeriodKey = liveSession ? weekPeriodKey(liveSession.session) : null
    const period = livePeriodKey
      ? timetablePeriods.find(({ key }) => key === livePeriodKey)
      : timetablePeriods.find(
          ({ start, end }) =>
            nowMinutes >= parseTimeToMinutes(start) && nowMinutes < parseTimeToMinutes(end)
        )
    if (!period) return null
    const start = parseTimeToMinutes(period.start)
    const end = parseTimeToMinutes(period.end)
    return { key: period.key, ratio: (nowMinutes - start) / (end - start) }
  }, [isCurrentWeekAnchor, nowMinutes, timetableDays, timetablePeriods, todayWeekday])

  const spotlightHandlers = (courseId: string | null | undefined) => ({
    onMouseEnter: () => setHoveredCourseId(courseId ?? null),
    onMouseLeave: () => setHoveredCourseId(null),
    onFocus: () => {
      setHoveredCourseId(null)
      setFocusedCourseId(courseId ?? null)
    },
    onBlur: () => setFocusedCourseId(null)
  })

  const isSpotlightMatch = (courseId: string | null | undefined): boolean =>
    spotlightCourseId !== null && spotlightCourseId === courseId
  const isEmptyWeekday = (weekday: number): boolean => {
    const day = timetableDays.find((entry) => entry.weekday === weekday)
    return !day || day.sessions.length + day.tasks.length + day.exams.length === 0
  }
  const satEmpty = isEmptyWeekday(6)
  const sunEmpty = isEmptyWeekday(7)
  /** 仅以周一为周首时周末列才参与收窄（周日起始时周末在首尾，保持完整列宽）。 */
  const narrowWeekend = weekStartsOn === 1
  /**
   * 语义类：没有任何课程/截止/考试的周末表头。
   * 与列位置无关，因此 weekStartsOn === 1 与 0 两种场景都由 CSS 统一纵向排布，不会溢出。
   */
  const isEmptyWeekendDay = (weekday: number): boolean =>
    (weekday === 6 || weekday === 7) && isEmptyWeekday(weekday)

  const move = (direction: -1 | 1): void => {
    const base = selectedDate
    const next =
      view === 'month'
        ? direction < 0
          ? subMonths(base, 1)
          : addMonths(base, 1)
        : view === 'day'
          ? direction < 0
            ? subDays(base, 1)
            : addDays(base, 1)
          : direction < 0
            ? subWeeks(base, 1)
            : addWeeks(base, 1)
    focusDate(next)
  }

  const goToday = (): void => {
    setManualDate(null)
  }

  const renderTimetable = (): JSX.Element => (
    <section className="studio-timetable-wrap">
      <div className="studio-timetable-bar">
        <div className="studio-timetable-nav">
          <div className="studio-timetable-stepper">
            <button
              type="button"
              className="btn icon-only small"
              onClick={() => move(-1)}
              aria-label="上一周"
            >
              <ChevronLeft size={14} />
            </button>
            <button type="button" className="btn small" onClick={goToday}>
              本周
            </button>
            <button
              type="button"
              className="btn icon-only small"
              onClick={() => move(1)}
              aria-label="下一周"
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <span className="studio-timetable-range">
            {timetableDays[0] && timetableDays[6]
              ? `${format(timetableDays[0].date, 'M月d日')} – ${format(timetableDays[6].date, 'M月d日')}`
              : title}
          </span>
          {activeWeekNumber ? (
            <span className="today-week-pill">第 {activeWeekNumber} 周</span>
          ) : null}
        </div>
        <span className="studio-timetable-hint">点击日期看当日日程，点击课程进入课程空间</span>
      </div>

      <div
        className={`week-table studio-full-week-table${spotlightCourseId ? ' has-spotlight' : ''}`}
        data-sat-empty={narrowWeekend && satEmpty ? 'true' : 'false'}
        data-sun-empty={narrowWeekend && sunEmpty ? 'true' : 'false'}
      >
        <div className="week-table-corner" />
        {timetableDays.map((day) => {
          const dayLabel = ['一', '二', '三', '四', '五', '六', '日'][day.weekday - 1]
          const isDayToday = isCurrentWeekAnchor && day.weekday === todayWeekday
          const actionableTaskCount = day.tasks.filter(isTaskActionable).length
          const isEmptyWeekend = isEmptyWeekendDay(day.weekday)
          return (
            <button
              type="button"
              className={`week-table-day${isDayToday ? ' today' : ''}${isEmptyWeekend ? ' is-empty-weekend' : ''}`}
              key={day.weekday}
              onClick={() => openDayView(day.date)}
              title={`查看周${dayLabel}（${day.date.getMonth() + 1}/${day.date.getDate()}）完整日程${day.adjustment ? ` · ${day.adjustment.label}` : ''}`}
            >
              <span className="week-table-day-top">
                <strong>周{dayLabel}</strong>
                <span>
                  {day.date.getMonth() + 1}/{day.date.getDate()}
                </span>
              </span>
              {day.exams.length > 0 || actionableTaskCount > 0 || day.adjustment ? (
                <span className="week-table-day-badges">
                  {day.adjustment ? (
                    <span
                      className={`week-table-day-badge schedule-adj-badge ${day.adjustment.kind === 'holiday' ? 'holiday is-holiday' : 'swap is-makeup'}`}
                      title={`来自本地调休规则：${day.adjustment.label}`}
                    >
                      {day.adjustment.kind === 'holiday' ? '停课' : '调休'}
                    </span>
                  ) : null}
                  {day.exams.length > 0 ? (
                    <span className="week-table-day-badge exam">考 {day.exams.length}</span>
                  ) : null}
                  {actionableTaskCount > 0 ? (
                    <span
                      className="week-table-day-badge task"
                      title={
                        actionableTaskCount === day.tasks.length
                          ? `${actionableTaskCount} 项待交截止`
                          : `${actionableTaskCount} 项待交截止（含历史共 ${day.tasks.length} 项）`
                      }
                    >
                      截 {actionableTaskCount}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </button>
          )
        })}

        {hasTimetableAgenda ? (
          <>
            <div className="week-table-agenda-label">
              <span>截止</span>
              <span>与考试</span>
            </div>
            {timetableDays.map((day) => {
              const isDayToday = isCurrentWeekAnchor && day.weekday === todayWeekday
              const {
                visibleExams: shownExams,
                visibleTasks: shownTasks,
                hiddenCount
              } = sliceMonthCellEvents(day.exams, day.tasks, 2)
              const matchesSpotlight =
                shownExams.some((item) => isSpotlightMatch(item.course?.id)) ||
                shownTasks.some((task) => isSpotlightMatch(task.courseId))
              return (
                <div
                  className={`week-table-agenda-cell${isDayToday ? ' today' : ''}${matchesSpotlight ? ' is-spotlight-match' : ''}`}
                  key={`agenda-${day.dateKey}`}
                >
                  {shownExams.map((item) => (
                    <button
                      type="button"
                      key={item.exam.id}
                      className={`week-agenda-chip is-exam${isSpotlightMatch(item.course?.id) ? ' is-spotlight-match' : ''}`}
                      onClick={() => openExamItem(item)}
                      title={`考试：${item.exam.title}${item.exam.startAt ? ` · ${formatTime(item.exam.startAt)}` : ''}`}
                      {...spotlightHandlers(item.course?.id)}
                    >
                      考 · {item.exam.title}
                    </button>
                  ))}
                  {shownTasks.map((task) => {
                    const overdue = isCalendarTaskOverdue(task, now)
                    const closedOrArchived = isTaskClosedOrArchived(task)
                    const settled = !isTaskActionable(task) && !closedOrArchived
                    const classConflict = findTaskClassConflict(
                      task,
                      semesterCourses,
                      scheduleAdjustments
                    )
                    return (
                      <button
                        type="button"
                        key={task.id}
                        className={[
                          'week-agenda-chip',
                          overdue ? 'is-overdue' : '',
                          settled ? 'is-done' : '',
                          closedOrArchived ? 'is-archived' : '',
                          classConflict ? 'has-class-conflict' : '',
                          isSpotlightMatch(task.courseId) ? 'is-spotlight-match' : ''
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={{ ['--chip-color' as string]: taskColor(task, courseById) }}
                        onClick={() => onOpenTask(task)}
                        title={
                          classConflict
                            ? `${task.title} · ${formatTime(task.dueAt)} 截止（${
                                classConflict.kind === 'during_class'
                                  ? `与「${classConflict.courseName}」${classConflict.startTime}–${classConflict.endTime} 上课重合`
                                  : `「${classConflict.courseName}」下课后 15 分钟内截止`
                              }）`
                            : `${task.title} · ${formatTime(task.dueAt)} 截止`
                        }
                        {...spotlightHandlers(task.courseId)}
                      >
                        {formatTime(task.dueAt)} {task.title}
                        {classConflict ? (
                          <span className="ddl-class-conflict-pill is-compact">
                            {classConflict.kind === 'during_class' ? '上课时截止' : '下课即截止'}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                  {hiddenCount > 0 ? (
                    <button
                      type="button"
                      className="week-agenda-more"
                      onClick={() => openDayView(day.date)}
                    >
                      +{hiddenCount} 项日程
                    </button>
                  ) : null}
                </div>
              )
            })}
          </>
        ) : null}

        {timetablePeriods.map((period) => {
          const isCurrentPeriod = activePeriod?.key === period.key
          return (
            <Fragment key={period.key}>
              <div className={`week-table-time${isCurrentPeriod ? ' is-current-period' : ''}`}>
                {period.fixed ? (
                  <>
                    <strong>{period.label}</strong>
                    <span>
                      {period.start}–{period.end}
                    </span>
                  </>
                ) : (
                  <>
                    <strong>{period.start}</strong>
                    <span>{period.end}</span>
                  </>
                )}
                {isCurrentPeriod ? (
                  <span
                    className="week-period-now-pill"
                    aria-label={`当前时间 ${format(now, 'HH:mm')}`}
                  >
                    <span className="week-period-now-dot" aria-hidden="true" />
                    {format(now, 'HH:mm')}
                  </span>
                ) : null}
              </div>
              {timetableDays.map((day) => {
                const isDayToday = isCurrentWeekAnchor && day.weekday === todayWeekday
                const entries = day.sessions.filter((item) =>
                  sessionMatchesPeriod(item.session, period)
                )
                const matchesSpotlight = entries.some(({ course }) => isSpotlightMatch(course.id))
                return (
                  <div
                    className={`week-table-cell${isDayToday ? ' today' : ''}${matchesSpotlight ? ' is-spotlight-match' : ''}`}
                    key={day.dateKey}
                  >
                    {entries.map((entry) => {
                      const pendingCount = pendingByCourse.get(entry.course.id) ?? 0
                      const identity = courseDisplay(entry.course)
                      const parityBadge = formatWeekParityBadge(entry.session.weeks)
                      const clock = isDayToday ? sessionClockState(entry.session, nowMinutes) : null
                      // 进度基于课程自身的真实起止时间（可能跨非标准节次），绝不用 period 代替。
                      const startMin = parseTimeToMinutes(entry.session.startTime)
                      const endMin = parseTimeToMinutes(entry.session.endTime)
                      const ratio =
                        endMin > startMin
                          ? Math.min(1, Math.max(0, (nowMinutes - startMin) / (endMin - startMin)))
                          : 0
                      return (
                        <button
                          type="button"
                          className={[
                            'week-session',
                            isSpotlightMatch(entry.course.id) ? 'is-spotlight-match' : '',
                            clock === 'ongoing' ? 'is-ongoing' : ''
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          key={entry.session.id}
                          onClick={() => onOpenCourse(entry.course)}
                          style={
                            {
                              '--course-color': entry.course.color,
                              ...(clock === 'ongoing'
                                ? { '--ongoing-progress': `${Math.round(ratio * 100)}%` }
                                : {})
                            } as CSSProperties
                          }
                          title={`${identity.fullLabel} · ${entry.session.startTime}-${entry.session.endTime}${entry.session.location ? ` · ${entry.session.location}` : ''}${pendingCount > 0 ? ` · ${pendingCount} 项待交作业` : ''}`}
                          {...spotlightHandlers(entry.course.id)}
                        >
                          <WeekSessionMotif course={entry.course} />
                          <span className="week-session-head">
                            <span className="week-session-title-wrap">
                              <span className="week-session-dot" aria-hidden="true" />
                              <span className="week-session-name">{identity.title}</span>
                            </span>
                            <span className="week-session-tags">
                              {clock === 'ongoing' ? (
                                <span className="week-session-live">
                                  <span className="week-session-live-dot" aria-hidden="true" />
                                  上课中
                                </span>
                              ) : null}
                              {parityBadge ? (
                                <span className="week-parity-badge">{parityBadge}</span>
                              ) : null}
                              {pendingCount > 0 ? (
                                <span className="week-session-pending">{pendingCount} 待交</span>
                              ) : null}
                            </span>
                          </span>
                          {identity.classTag ? (
                            <span className="week-session-class">{identity.classTag}</span>
                          ) : null}
                          <span className="week-session-meta">
                            <span className="week-session-place">
                              {entry.session.location || '地点待确认'}
                            </span>
                            {entry.session.startTime !== period.start ||
                            entry.session.endTime !== period.end ? (
                              <span className="week-session-time">
                                {entry.session.startTime}–{entry.session.endTime}
                              </span>
                            ) : null}
                          </span>
                          {clock === 'ongoing' ? (
                            <span className="week-session-progress" aria-hidden="true">
                              <span className="week-session-progress-fill" />
                            </span>
                          ) : null}
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </Fragment>
          )
        })}
      </div>
    </section>
  )

  const renderDay = (): JSX.Element => (
    <section className="studio-day-wrap" aria-label="当日学习日程">
      <div className="studio-timetable-bar">
        <div className="studio-timetable-nav">
          <div className="studio-timetable-stepper">
            <button
              type="button"
              className="btn icon-only small"
              onClick={() => move(-1)}
              aria-label="上一天"
            >
              <ChevronLeft size={14} />
            </button>
            <button type="button" className="btn small" onClick={goToday}>
              今天
            </button>
            <button
              type="button"
              className="btn icon-only small"
              onClick={() => move(1)}
              aria-label="下一天"
            >
              <ChevronRight size={14} />
            </button>
          </div>
          <span className="studio-timetable-range">
            {format(selectedDate, 'yyyy年M月d日')} · 周{WEEKDAY_NAMES[selectedDate.getDay()]}
          </span>
          {activeWeekNumber ? (
            <span className="today-week-pill">第 {activeWeekNumber} 周</span>
          ) : null}
          {selectedAgenda.adjustment ? (
            <span
              className={`day-adjustment-pill is-${selectedAgenda.adjustment.kind}`}
              title={selectedAgenda.adjustment.label}
            >
              {selectedAgenda.adjustment.kind === 'holiday' ? '放假停课' : '调休补课'} ·{' '}
              {selectedAgenda.adjustment.label}
            </span>
          ) : null}
        </div>
        <span className="studio-timetable-hint">
          {selectedAgenda.sessions.length} 节课 ·{' '}
          {dayActionableCount === selectedAgenda.tasks.length
            ? `${selectedAgenda.tasks.length} 项截止`
            : `待交 ${dayActionableCount} 项截止（含历史共 ${selectedAgenda.tasks.length} 项）`}
          {selectedAgenda.exams.length > 0 ? ` · ${selectedAgenda.exams.length} 场考试` : ''}
        </span>
      </div>

      <div className="studio-day-grid">
        <div className="studio-day-col">
          <div className="studio-day-section-head">
            <h3>课程安排（{selectedAgenda.sessions.length}）</h3>
          </div>
          {selectedAgenda.sessions.length === 0 ? (
            <div className="studio-day-empty">
              {selectedAgenda.adjustment?.kind === 'holiday'
                ? `当天已设为放假停课（${selectedAgenda.adjustment.label}）。`
                : '当天没有排课，可用来推进待交作业或复习章节。'}
            </div>
          ) : (
            <div className="studio-day-list">
              {selectedAgenda.sessions.map(
                ({ course, session, state, timeHint, pendingTaskCount }) => {
                  const identity = courseDisplay(course)
                  const parityBadge = formatWeekParityBadge(session.weeks)
                  return (
                    <button
                      type="button"
                      key={`${course.id}-${session.id}`}
                      className={`studio-day-session is-${state}`}
                      style={{ '--course-color': course.color } as CSSProperties}
                      onClick={() => onOpenCourse(course)}
                    >
                      <span className="studio-day-time">
                        <strong>{session.startTime}</strong>
                        <span>{session.endTime}</span>
                      </span>
                      <span className="studio-day-session-main">
                        <span className="studio-day-session-title-row">
                          <span className="week-session-dot" aria-hidden="true" />
                          <span className="studio-day-session-title">{identity.title}</span>
                        </span>
                        {identity.classTag ? (
                          <span className="today-class-tag">{identity.classTag}</span>
                        ) : null}
                        <span className="studio-day-session-sub">
                          <MapPin size={11} aria-hidden="true" />
                          <span>{session.location || '地点待确认'}</span>
                          {parityBadge ? (
                            <span className="week-parity-badge">{parityBadge}</span>
                          ) : null}
                          <SessionStatePill
                            session={session}
                            state={state}
                            timeHint={timeHint}
                            nowMinutes={nowMinutes}
                          />
                          {pendingTaskCount > 0 ? (
                            <span className="today-ribbon-pending">{pendingTaskCount} 项待交</span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  )
                }
              )}
            </div>
          )}
        </div>

        <div className="studio-day-col">
          {selectedAgenda.exams.length > 0 ? (
            <>
              <div className="studio-day-section-head">
                <h3>考试安排（{selectedAgenda.exams.length}）</h3>
              </div>
              <div className="studio-day-list">
                {selectedAgenda.exams.map((item) => (
                  <button
                    type="button"
                    key={item.exam.id}
                    className="studio-day-task-row"
                    onClick={() => openExamItem(item)}
                  >
                    <span className="studio-day-time">
                      <strong>{item.exam.startAt ? formatTime(item.exam.startAt) : '--:--'}</strong>
                      <span>{item.exam.endAt ? formatTime(item.exam.endAt) : '考试'}</span>
                    </span>
                    <span className="studio-day-task-main">
                      <span className="studio-day-task-title">{item.exam.title}</span>
                      <span className="studio-day-task-meta">
                        <CalendarClock size={11} aria-hidden="true" />
                        <span>{item.exam.courseName || '课程未标注'}</span>
                      </span>
                    </span>
                    <span
                      className={`today-exam-pill${item.bucket === 'ongoing' ? ' is-ongoing' : ''}`}
                    >
                      {EXAM_BUCKET_LABEL[item.bucket]}
                    </span>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <div className="studio-day-section-head">
            <h3>
              {dayActionableCount === selectedAgenda.tasks.length
                ? `当日截止任务（${selectedAgenda.tasks.length}）`
                : `当日截止任务（待交 ${dayActionableCount} · 共 ${selectedAgenda.tasks.length}）`}
            </h3>
          </div>
          {selectedAgenda.tasks.length === 0 ? (
            <div className="studio-day-empty">当天没有任务截止。</div>
          ) : (
            <div className="studio-day-list">
              {selectedAgenda.tasks.map((task) => {
                const course = task.courseId ? courseById.get(task.courseId) : null
                const statusView = getTaskStatusView(task, now)
                const overdue = isCalendarTaskOverdue(task, now)
                const portalAction = getTaskPortalAction(task, course)
                const classConflict = findTaskClassConflict(
                  task,
                  semesterCourses,
                  scheduleAdjustments
                )
                const showPortalAction =
                  Boolean(onOpenTaskInPortal) &&
                  (isPlatformTask(task) || portalAction.target !== null)
                const midnightHint = formatMidnightBoundaryHint(task.dueAt)
                return (
                  <div
                    key={task.id}
                    className={`studio-day-task-row${overdue ? ' is-overdue' : ''}`}
                  >
                    <button
                      type="button"
                      className="studio-day-task-main"
                      onClick={() => onOpenTask(task)}
                    >
                      <span className="studio-day-task-title">{task.title}</span>
                      <span className="studio-day-task-meta">
                        <Clock3 size={11} aria-hidden="true" />
                        <span>{formatTime(task.dueAt)} 截止</span>
                        {midnightHint ? (
                          <span className="studio-day-midnight-hint" title={midnightHint.fullHint}>
                            {midnightHint.shortHint}
                          </span>
                        ) : null}
                        <span>· {course ? courseLabel(course) : '本地任务'}</span>
                      </span>
                    </button>
                    <div className="studio-day-task-actions">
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
                            {classConflict.kind === 'during_class' ? '上课时截止' : '下课即截止'}
                          </span>
                        </span>
                      ) : null}
                      {statusView.platformLabel ? (
                        <Badge
                          tone={platformStatusTone(statusView.platformClass ?? 'unknown')}
                          className={`platform-tag ${statusView.platformClass ?? 'unknown'}`}
                        >
                          {statusView.platformLabel}
                        </Badge>
                      ) : null}
                      {showPortalAction && onOpenTaskInPortal ? (
                        <button
                          type="button"
                          className={
                            portalAction.kind === 'answer'
                              ? 'today-go-btn'
                              : portalAction.disabled
                                ? 'today-go-btn subtle is-disabled'
                                : 'today-go-btn subtle'
                          }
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
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  )

  const renderMonth = (): JSX.Element => (
    <>
      {monthLegendCourses.visible.length > 0 ? (
        <div className="calendar-course-legend" aria-label="课程色点图例">
          {monthLegendCourses.visible.map((course) => (
            <button
              type="button"
              key={course.id}
              className="calendar-legend-item"
              onClick={() => onOpenCourse(course)}
              title={`点击打开课程「${courseLabel(course)}」`}
            >
              <span
                className="calendar-legend-dot"
                style={{ background: course.color }}
                aria-hidden="true"
              />
              <span className="calendar-legend-name">{courseDisplay(course).title}</span>
            </button>
          ))}
          {monthLegendCourses.overflow > 0 ? (
            <span className="calendar-legend-overflow">+{monthLegendCourses.overflow} 门</span>
          ) : null}
        </div>
      ) : null}
      <div className="calendar-weekdays">
        {weekdayHeaders.map((label, index) => (
          <div className="calendar-weekday" key={`${label}-${index}`}>
            周{label}
          </div>
        ))}
      </div>
      <div className="calendar-month-grid">
        {monthDays.map((day, dayIndex) => {
          const key = formatLocalDateKey(day)
          const dayTasks = tasksByDay.get(key) ?? []
          const dayExams = examsByDay.get(key) ?? []
          const adjustment = findAdjustmentForDate(scheduleAdjustments, key)
          const sessions = getSessionsForDate(semesterCourses, day, scheduleAdjustments)
          const hasHoverContent =
            sessions.length > 0 || dayTasks.length > 0 || dayExams.length > 0 || Boolean(adjustment)
          const showHoverCard = hasHoverContent && hoveredDayKey === key
          const alignRight = dayIndex % 7 >= 4
          const alignTop =
            Math.floor(dayIndex / 7) >= Math.max(2, Math.floor(monthDays.length / 7) - 2)
          const { visibleExams, visibleTasks, hiddenCount } = sliceMonthCellEvents(
            dayExams,
            dayTasks,
            3
          )
          return (
            <div
              key={key}
              data-date-key={key}
              className={[
                'calendar-day',
                !isSameMonth(day, anchor) ? 'other-month' : '',
                isToday(day) ? 'today' : '',
                isSameDay(day, selectedDate) ? 'selected' : '',
                showHoverCard ? 'is-hovered' : ''
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => focusDate(day)}
              onMouseEnter={() => {
                if (hasHoverContent) setHoveredDayKey(key)
              }}
              onMouseLeave={() => {
                setHoveredDayKey((current) => (current === key ? null : current))
              }}
              role="presentation"
            >
              <div className="calendar-day-head">
                <button
                  type="button"
                  className="calendar-day-number"
                  onFocus={() => {
                    if (hasHoverContent) setHoveredDayKey(key)
                  }}
                  onBlur={() => {
                    setHoveredDayKey((current) => (current === key ? null : current))
                  }}
                  onClick={(event) => {
                    event.stopPropagation()
                    focusDate(day)
                  }}
                >
                  {day.getDate()}
                </button>
                {adjustment ? (
                  <span
                    className={`schedule-adj-badge ${adjustment.kind === 'holiday' ? 'is-holiday' : 'is-makeup'}`}
                    title={`来自本地调休规则：${adjustment.label}`}
                  >
                    {adjustment.kind === 'holiday' ? '停课' : '调休'}
                  </span>
                ) : null}
                <div className="calendar-session-dots">
                  {sessions.slice(0, 4).map(({ course, session }) => (
                    <span
                      key={`${course.id}-${session.id}`}
                      className="calendar-session-dot"
                      style={{ ['--dot-color' as string]: course.color }}
                      title={`${courseLabel(course)} ${session.startTime}`}
                    />
                  ))}
                </div>
              </div>
              {visibleExams.map((item) => (
                <button
                  type="button"
                  key={item.exam.id}
                  className="calendar-exam-event"
                  title={`考试：${item.exam.title}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    openExamItem(item)
                  }}
                >
                  考 · {item.exam.title}
                </button>
              ))}
              {visibleTasks.map((task) => {
                const closedOrArchived = isTaskClosedOrArchived(task)
                const settled = !isTaskActionable(task) && !closedOrArchived
                return (
                  <button
                    type="button"
                    key={task.id}
                    className={closedOrArchived ? 'calendar-event is-archived' : 'calendar-event'}
                    style={{ ['--event-color' as string]: taskColor(task, courseById) }}
                    title={closedOrArchived ? `${task.title}（已截止归档）` : task.title}
                    onClick={(event) => {
                      event.stopPropagation()
                      onOpenTask(task)
                    }}
                  >
                    {settled ? '✓ ' : ''}
                    {task.title}
                  </button>
                )
              })}
              {hiddenCount > 0 ? (
                <span className="calendar-more">还有 {hiddenCount} 项</span>
              ) : null}
              {showHoverCard ? (
                <div
                  className={[
                    'calendar-month-hover-card',
                    alignRight ? 'is-align-right' : '',
                    alignTop ? 'is-align-top' : ''
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  role="tooltip"
                >
                  <div className="calendar-hover-head">
                    <strong>
                      {format(day, 'M月d日')} · 周{WEEKDAY_NAMES[day.getDay()]}
                    </strong>
                    {adjustment ? (
                      <span
                        className={`schedule-adj-badge ${adjustment.kind === 'holiday' ? 'is-holiday' : 'is-makeup'}`}
                      >
                        {adjustment.kind === 'holiday' ? '停课' : '调休'}
                      </span>
                    ) : null}
                  </div>
                  {adjustment ? (
                    <div className="calendar-hover-adj-note">{adjustment.label}</div>
                  ) : null}
                  {sessions.length > 0 ? (
                    <div className="calendar-hover-section">
                      <div className="calendar-hover-label">课程（{sessions.length}）</div>
                      {sessions.slice(0, 3).map(({ course, session }) => (
                        <div className="calendar-hover-row" key={`${course.id}-${session.id}`}>
                          <span
                            className="calendar-legend-dot"
                            style={{ background: course.color }}
                            aria-hidden="true"
                          />
                          <span className="calendar-hover-time">{session.startTime}</span>
                          <span className="calendar-hover-title">
                            {courseDisplay(course).title}
                          </span>
                        </div>
                      ))}
                      {sessions.length > 3 ? (
                        <div className="calendar-hover-more">另有 {sessions.length - 3} 节课</div>
                      ) : null}
                    </div>
                  ) : null}
                  {dayExams.length > 0 || dayTasks.length > 0 ? (
                    <div className="calendar-hover-section">
                      <div className="calendar-hover-label">
                        截止与考试（{dayExams.length + dayTasks.length}）
                      </div>
                      {dayExams.slice(0, 2).map((item) => (
                        <div className="calendar-hover-row is-exam" key={item.exam.id}>
                          <span className="calendar-hover-time">
                            {item.exam.startAt ? formatTime(item.exam.startAt) : '考试'}
                          </span>
                          <span className="calendar-hover-title">考 · {item.exam.title}</span>
                        </div>
                      ))}
                      {dayTasks.slice(0, Math.max(1, 3 - Math.min(2, dayExams.length))).map((t) => (
                        <div className="calendar-hover-row" key={t.id}>
                          <span
                            className="calendar-legend-dot"
                            style={{ background: taskColor(t, courseById) }}
                            aria-hidden="true"
                          />
                          <span className="calendar-hover-time">{formatTime(t.dueAt)}</span>
                          <span className="calendar-hover-title">{t.title}</span>
                        </div>
                      ))}
                      {dayExams.length + dayTasks.length > 3 ? (
                        <div className="calendar-hover-more">
                          点击查看全部 {dayExams.length + dayTasks.length} 项
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </>
  )

  const controls = (
    <div className="header-actions">
      {semesterOptions.length > 1 ? (
        <select
          className="semester-select"
          aria-label="选择课表学期"
          value={semesterKey ?? 'all'}
          onChange={(event) => {
            const value = event.target.value
            setManualSemesterKey(value === 'all' ? null : value)
          }}
        >
          <option value="all">全部学期</option>
          {semesterOptions.map((option) => (
            <option value={option.key} key={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      ) : null}
      {onExportIcs && semesterCourses.some((course) => course.schedule.length > 0) ? (
        <button
          type="button"
          className="btn small"
          onClick={() => onExportIcs(semesterKey)}
          title="将当前课表导出为标准 .ics 日历文件（可导入手机或系统日历）"
        >
          <Download size={13} aria-hidden="true" /> 导出 .ics
        </button>
      ) : null}
      <div
        className={`segmented calendar-view-tabs${viewSlider ? ' is-slider-ready' : ''}`}
        ref={viewTabsRef}
      >
        <button
          type="button"
          className={view === 'timetable' ? 'active' : ''}
          onClick={() => switchView('timetable')}
        >
          周课表
        </button>
        <button
          type="button"
          className={view === 'day' ? 'active' : ''}
          onClick={() => switchView('day')}
        >
          日视图
        </button>
        <button
          type="button"
          className={view === 'month' ? 'active' : ''}
          onClick={() => switchView('month')}
        >
          月视图
        </button>
        {viewSlider ? (
          <span
            className={`calendar-view-slider${sliderIsInitial ? ' is-initial' : ''}`}
            aria-hidden="true"
            style={{
              transform: `translate3d(${viewSlider.left}px, ${viewSlider.top}px, 0)`,
              width: `${viewSlider.width}px`,
              height: `${viewSlider.height}px`
            }}
          />
        ) : null}
      </div>
    </div>
  )

  const body =
    view === 'timetable' ? (
      renderTimetable()
    ) : view === 'day' ? (
      renderDay()
    ) : (
      <div className="calendar-layout">
        <section className="card calendar-shell">
          <div className="calendar-toolbar">
            <div className="studio-timetable-stepper">
              <button
                type="button"
                className="btn icon-only small"
                onClick={() => move(-1)}
                aria-label="上一页"
              >
                <ChevronLeft size={14} />
              </button>
              <button type="button" className="btn small" onClick={goToday}>
                今天
              </button>
              <button
                type="button"
                className="btn icon-only small"
                onClick={() => move(1)}
                aria-label="下一页"
              >
                <ChevronRight size={14} />
              </button>
            </div>
            <div className="calendar-title">{title}</div>
            <span className="spacer" style={{ flex: 1 }} />
            <span style={{ color: 'var(--text-faint)', fontSize: 10 }}>
              课程以圆点显示，红标为考试
            </span>
          </div>
          {renderMonth()}
        </section>

        <aside className="card agenda-panel">
          <div className="agenda-head-row">
            <div className="agenda-date">{format(selectedDate, 'yyyy 年 M 月 d 日')}</div>
            <button type="button" className="agenda-day-link" onClick={() => switchView('day')}>
              日视图
            </button>
          </div>
          <div className="agenda-sub">
            周{WEEKDAY_NAMES[selectedDate.getDay()]} · {selectedAgenda.sessions.length} 节课 ·{' '}
            {selectedAgenda.tasks.length} 项任务
            {selectedAgenda.exams.length > 0 ? ` · ${selectedAgenda.exams.length} 场考试` : ''}
          </div>

          <div className="agenda-section-title">课程安排</div>
          {selectedAgenda.sessions.length === 0 ? (
            <div className="mini-empty" style={{ padding: '10px 0' }}>
              当天没有课程。
            </div>
          ) : (
            selectedAgenda.sessions.map(({ course, session }) => (
              <button
                type="button"
                className="agenda-item agenda-course-item"
                key={`${course.id}-${session.id}`}
                onClick={() => onOpenCourse(course)}
              >
                <span className="agenda-time">{session.startTime}</span>
                <span className="agenda-main">
                  {courseLabel(course)}
                  <span
                    className="agenda-location"
                    style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                  >
                    <MapPin size={9} /> {session.location || '地点待确认'} · {session.endTime}
                  </span>
                </span>
              </button>
            ))
          )}

          {selectedAgenda.exams.length > 0 ? (
            <>
              <div className="agenda-section-title">考试安排</div>
              {selectedAgenda.exams.map((item) => (
                <button
                  type="button"
                  className="agenda-item"
                  key={item.exam.id}
                  onClick={() => openExamItem(item)}
                >
                  <span className="agenda-time">
                    {item.exam.startAt ? formatTime(item.exam.startAt) : '--:--'}
                  </span>
                  <div className="agenda-main">
                    {item.exam.title}
                    <div className="agenda-location">
                      {item.exam.courseName || '课程未标注'} · {EXAM_BUCKET_LABEL[item.bucket]}
                    </div>
                  </div>
                </button>
              ))}
            </>
          ) : null}

          <div className="agenda-section-title">截止任务</div>
          {selectedAgenda.tasks.length === 0 ? (
            <div className="mini-empty" style={{ padding: '10px 0' }}>
              当天没有任务截止。
            </div>
          ) : (
            selectedAgenda.tasks.map((task) => {
              const statusView = getTaskStatusView(task, now)
              const overdue = isCalendarTaskOverdue(task, now)
              const closedOrArchived = isTaskClosedOrArchived(task)
              const settled = !isTaskActionable(task) && !closedOrArchived
              const course = task.courseId ? courseById.get(task.courseId) : null
              const classConflict = findTaskClassConflict(
                task,
                semesterCourses,
                scheduleAdjustments
              )
              return (
                <button
                  type="button"
                  className="agenda-item"
                  key={task.id}
                  onClick={() => onOpenTask(task)}
                >
                  <span
                    className="agenda-time"
                    style={{ display: 'flex', alignItems: 'center', gap: 3 }}
                  >
                    <Clock3 size={9} /> {formatTime(task.dueAt)}
                  </span>
                  <div
                    className="agenda-main"
                    style={{
                      textDecoration: settled ? 'line-through' : 'none',
                      opacity: closedOrArchived ? 0.72 : undefined
                    }}
                  >
                    {task.title}
                    <div className="agenda-location">
                      {course ? courseLabel(course) : '未关联课程'}
                      {classConflict ? (
                        <>
                          {' '}
                          <span
                            className="ddl-class-conflict-pill is-compact"
                            title={
                              classConflict.kind === 'during_class'
                                ? `与「${classConflict.courseName}」${classConflict.startTime}–${classConflict.endTime} 上课重合`
                                : `「${classConflict.courseName}」下课后 15 分钟内截止`
                            }
                          >
                            {classConflict.kind === 'during_class' ? '上课时截止' : '下课即截止'}
                          </span>
                        </>
                      ) : null}
                      {statusView.platformLabel ? (
                        <>
                          {' '}
                          <span className={`agenda-status-chip${overdue ? ' is-overdue' : ''}`}>
                            {statusView.platformLabel}
                            {closedOrArchived && statusView.closedLabel
                              ? ` · ${statusView.closedLabel}`
                              : ''}
                          </span>
                        </>
                      ) : closedOrArchived ? (
                        <>
                          {' '}
                          <span className="agenda-status-chip">已归档</span>
                        </>
                      ) : overdue ? (
                        <>
                          {' '}
                          <span className="agenda-status-chip is-overdue">已逾期</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                </button>
              )
            })
          )}

          <div
            style={{
              marginTop: 16,
              paddingTop: 12,
              borderTop: '1px solid var(--border)',
              color: 'var(--text-faint)',
              fontSize: 9.5,
              lineHeight: 1.6
            }}
          >
            课程按学习通课表的周次显示；单双周按 weeks 字段过滤，调休与放假以设置中的本地规则优先。
          </div>
        </aside>
      </div>
    )

  /** 视图主体：key={view} 触发方向感衔接动效（data-view-dir 决定入场方向）。 */
  const stagedBody = (
    <div className="calendar-view-stage" key={view} data-view-dir={viewDir}>
      {body}
    </div>
  )

  if (embedded) {
    return (
      <section className="today-timetable-section" id="today-week-timetable" aria-label="本周课表">
        <div className="today-timetable-head">
          <div className="today-timetable-title-group">
            <h2>{view === 'timetable' ? '本周课表' : view === 'day' ? '日视图' : '月视图'}</h2>
            {headerBadge}
          </div>
          {controls}
        </div>
        {stagedBody}
      </section>
    )
  }

  return (
    <div className="studio-page studio-calendar-page">
      <header className="studio-page-head">
        <div>
          <h1 className="page-title">课表与日历</h1>
        </div>
        {controls}
      </header>
      {stagedBody}
    </div>
  )
}
