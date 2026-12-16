import { describe, expect, it } from 'vitest'
import type { AppNotice, Course, Exam, ScheduleAdjustment, Task } from '@shared/types'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import {
  buildCourseDisplayMap,
  buildDayAgenda,
  buildDaySessions,
  classifyExamBucket,
  findNextUpcomingClass,
  formatMidnightBoundaryHint,
  formatScheduleDayHeading,
  getSessionsForDate,
  getUpcomingDashboardExams,
  groupExamsByLocalDay,
  groupTasksByLocalDay,
  hasRealExamScore,
  normalizeExamScore,
  prioritizeDashboardNotices,
  resolveDefaultCalendarSemesterKey,
  resolveEffectiveCalendarSemesterKey,
  selectCalendarSemesterCourses,
  selectCoursesActiveAt,
  sliceMonthCellEvents
} from '@shared/today-schedule'

// These clock times are local to the test process, as are the course session times.
const WED_MORNING = new Date('2026-11-25T09:10:00')
const WED_EVENING = new Date('2026-11-25T21:30:00')

function makeCourse(overrides: Partial<Course> = {}): Course {
  return {
    id: 'course-1',
    externalId: 'cx-1',
    name: '数据结构',
    code: 'CS201',
    teacher: '张老师',
    semester: '2026秋',
    category: '专业必修',
    color: '#2563eb',
    favorite: false,
    clazzId: '1001',
    className: '计科2301班',
    semesterStart: '2026-09-07',
    maxWeek: 18,
    schedule: [],
    source: 'chaoxing',
    sourceUrl: 'https://mooc1.chaoxing.com/course/1001.html',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...overrides
  }
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: '实验报告',
    description: '',
    courseId: 'course-1',
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: new Date('2026-11-25T23:59:00').toISOString(),
    completedAt: null,
    completionSource: null,
    source: 'chaoxing',
    externalId: 'cx-work-1',
    sourceUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId=1',
    sourceUpdatedAt: null,
    platformStatus: '未交',
    platformStatusKind: 'not_submitted',
    submittedAt: null,
    score: null,
    fullScore: '100',
    teacherFeedback: null,
    attachments: [],
    reminders: [],
    manualFields: [],
    fieldSources: {},
    createdAt: '2026-11-20T00:00:00.000Z',
    updatedAt: '2026-11-24T00:00:00.000Z',
    ...overrides
  }
}

function makeExam(overrides: Partial<Exam> = {}): Exam {
  return {
    id: 'exam-1',
    externalId: 'cx-exam-1',
    title: '数据结构期中考试',
    courseName: '数据结构',
    startAt: new Date('2026-11-27T14:00:00').toISOString(),
    endAt: new Date('2026-11-27T16:00:00').toISOString(),
    durationMinutes: 120,
    examStatus: '未开始',
    answerStatus: '',
    score: null,
    mode: '线上考试',
    source: 'chaoxing',
    sourceUrl: 'https://mooc1.chaoxing.com/exam/1',
    updatedAt: '2026-11-24T00:00:00.000Z',
    ...overrides
  }
}

function makeNotice(overrides: Partial<AppNotice> = {}): AppNotice {
  return {
    id: 'notice-1',
    title: '作业截止提醒',
    body: '请按时提交',
    category: 'course',
    courseName: '数据结构',
    sender: '张老师',
    publishedAt: '2026-11-24T10:00:00+08:00',
    url: null,
    read: true,
    isDemo: false,
    source: 'chaoxing',
    ...overrides
  }
}

describe('today-schedule', () => {
  it.each([
    ['2026-03-02', '1'],
    ['2026-03-09', '2'],
    ['2026-03-16', '3']
  ])('matches the agenda date, Monday, and teaching week on %s', (day, week) => {
    const date = new Date(`${day}T00:00:00`)
    const course = makeCourse({
      semesterStart: '2026-03-02',
      schedule: ['1', '2', '3'].map((weeks) => ({
        id: weeks,
        weekday: 1,
        startTime: '08:20',
        endTime: '10:00',
        location: 'A101',
        weeks
      }))
    })

    expect(date.getDay()).toBe(1)
    const active = selectCoursesActiveAt([course], date)
    expect(active).toEqual([course])
    const agenda = buildDayAgenda(date, active, new Map(), new Map(), [], date)
    expect(agenda.dateKey).toBe(day)
    expect(agenda.sessions.map(({ session }) => session.id)).toEqual([week])
  })

  it('computes live, single immediate next, later, and done states with per-course pending counts', () => {
    const c1 = makeCourse({
      id: 'c1',
      name: '数据结构',
      schedule: [
        {
          id: 's1',
          weekday: 3,
          startTime: '08:20',
          endTime: '10:00',
          location: '一教101',
          weeks: '1-16'
        },
        {
          id: 's2',
          weekday: 3,
          startTime: '10:20',
          endTime: '12:00',
          location: '一教102',
          weeks: '1-16'
        },
        {
          id: 's3',
          weekday: 3,
          startTime: '14:00',
          endTime: '15:40',
          location: '一教103',
          weeks: '1-16'
        }
      ]
    })
    const tasks = [
      makeTask({ id: 't1', courseId: 'c1', platformStatusKind: 'not_submitted' }),
      makeTask({ id: 't2', courseId: 'c1', platformStatusKind: 'submitted' })
    ]

    const sessions = buildDaySessions([c1], tasks, WED_MORNING, WED_MORNING)
    expect(sessions.map((s) => s.state)).toEqual(['live', 'next', 'later'])
    expect(sessions[0]?.timeHint).toContain('上课中')
    expect(sessions[1]?.timeHint).toContain('后上课')
    expect(sessions[2]?.timeHint).toBe('待上课')
    expect(sessions[0]?.pendingTaskCount).toBe(1)
  })

  it('finds next upcoming class across semesters without letting a pre-enrolled future semester mask active courses', () => {
    const currentSemCourse = makeCourse({
      id: 'c-cur',
      name: '数据结构',
      semester: '2026秋',
      semesterStart: '2026-09-07',
      maxWeek: 18,
      schedule: [
        {
          id: 's-fri',
          weekday: 5,
          startTime: '10:20',
          endTime: '12:00',
          location: 'C201',
          weeks: '1-16'
        }
      ]
    })
    const futurePreEnrolledCourse = makeCourse({
      id: 'c-future',
      name: '编译原理',
      semester: '2027春',
      semesterStart: '2027-02-24',
      maxWeek: 18,
      schedule: [
        {
          id: 's-thu',
          weekday: 4,
          startTime: '08:20',
          endTime: '10:00',
          location: 'D101',
          weeks: '1-16'
        }
      ]
    })
    const endedCourse = makeCourse({
      id: 'c-ended',
      name: '已结课课程',
      semester: '2026秋',
      semesterStart: '2026-09-07',
      maxWeek: 8,
      schedule: [
        {
          id: 's-ended',
          weekday: 4,
          startTime: '08:20',
          endTime: '10:00',
          location: 'B101',
          weeks: '1-8'
        }
      ]
    })

    const allCourses = [futurePreEnrolledCourse, endedCourse, currentSemCourse]
    expect(selectCoursesActiveAt(allCourses, WED_EVENING).map((c) => c.id)).toEqual(['c-cur'])
    expect(resolveDefaultCalendarSemesterKey(allCourses, WED_EVENING)).toBe('2026秋')

    const next = findNextUpcomingClass(allCourses, WED_EVENING, 7)
    expect(next?.kind).toBe('upcoming_day')
    expect(next?.dayOffset).toBe(2)
    expect(next?.dayLabel).toBe('后天')
    expect(next?.course.id).toBe('c-cur')
  })

  it('transitions into a new semester starting within the 7-day lookahead window', () => {
    const nextMondayCourse = makeCourse({
      id: 'c-next-sem',
      name: '机器学习',
      semester: '2026冬',
      semesterStart: '2026-11-30',
      maxWeek: 16,
      schedule: [
        {
          id: 's-mon',
          weekday: 1,
          startTime: '08:20',
          endTime: '10:00',
          location: 'E301',
          weeks: '1-16'
        }
      ]
    })

    const next = findNextUpcomingClass([nextMondayCourse], WED_EVENING, 7)
    expect(next?.kind).toBe('upcoming_day')
    expect(next?.dayOffset).toBe(5)
    expect(next?.course.id).toBe('c-next-sem')
  })

  it('excludes historical exams lacking endAt or carrying terminal platform status so real upcoming exams are never crowded out', () => {
    const c1 = makeCourse({ id: 'c1', name: '高等数学', className: '1班' })
    const c2 = makeCourse({ id: 'c2', name: '高等数学', className: '2班' })
    const c3 = makeCourse({ id: 'c3', name: '数据结构' })

    const historicalNoEnd = makeExam({
      id: 'e-old-no-end',
      title: '半年前无结束时间考试',
      courseName: '数据结构',
      startAt: new Date('2026-05-10T09:00:00').toISOString(),
      endAt: null,
      examStatus: '',
      answerStatus: ''
    })
    const historicalTerminalStatus = makeExam({
      id: 'e-terminal',
      title: '已结束但无结束时间',
      courseName: '数据结构',
      startAt: new Date('2026-11-25T08:00:00').toISOString(),
      endAt: null,
      examStatus: '已结束',
      answerStatus: ''
    })
    const submittedEarlyWithFutureEnd = makeExam({
      id: 'e-submitted',
      title: '已交卷考试',
      courseName: '数据结构',
      startAt: new Date('2026-11-25T08:30:00').toISOString(),
      endAt: new Date('2026-11-25T10:30:00').toISOString(),
      examStatus: '进行中',
      answerStatus: '已提交',
      score: '92'
    })
    const explicitOngoingNoEnd = makeExam({
      id: 'e-explicit-live',
      title: '平台明确进行中考试',
      courseName: '数据结构',
      startAt: new Date('2026-11-25T08:30:00').toISOString(),
      endAt: null,
      examStatus: '进行中',
      answerStatus: ''
    })
    const upcoming1 = makeExam({
      id: 'e-up-1',
      title: '高数期中',
      courseName: '高等数学',
      startAt: new Date('2026-11-27T09:00:00').toISOString(),
      endAt: new Date('2026-11-27T11:00:00').toISOString()
    })
    const upcoming2 = makeExam({
      id: 'e-up-2',
      title: '数据结构小测',
      courseName: '数据结构',
      startAt: new Date('2026-11-29T14:00:00').toISOString(),
      endAt: new Date('2026-11-29T15:30:00').toISOString()
    })

    expect(classifyExamBucket(historicalNoEnd, WED_MORNING.getTime())).toBe('unknown')
    expect(classifyExamBucket(historicalTerminalStatus, WED_MORNING.getTime())).toBe('past')
    expect(classifyExamBucket(submittedEarlyWithFutureEnd, WED_MORNING.getTime())).toBe('past')
    expect(classifyExamBucket(explicitOngoingNoEnd, WED_MORNING.getTime())).toBe('ongoing')

    const result = getUpcomingDashboardExams(
      [
        historicalNoEnd,
        historicalTerminalStatus,
        submittedEarlyWithFutureEnd,
        upcoming2,
        upcoming1,
        explicitOngoingNoEnd
      ],
      [c1, c2, c3],
      WED_MORNING,
      { windowDays: 14, limit: 3 }
    )
    expect(result.ongoingCount).toBe(1)
    expect(result.items.map((item) => item.exam.id)).toEqual([
      'e-explicit-live',
      'e-up-1',
      'e-up-2'
    ])
    expect(result.items[0]?.course?.id).toBe('c3')
    expect(result.items[1]?.course).toBeNull() // ambiguous same-name course must not guess
  })

  it('disambiguates same-name teaching classes even when className collides', () => {
    const unique = makeCourse({ id: 'c-uniq', name: '操作系统', className: '1班', clazzId: '5001' })
    const dupA = makeCourse({
      id: 'course-aaaa1111',
      name: '数据结构',
      code: 'CS201',
      className: '1班',
      clazzId: '9001'
    })
    const dupB = makeCourse({
      id: 'course-bbbb2222',
      name: '数据结构',
      code: 'CS201',
      className: '1班',
      clazzId: '9002'
    })
    const identicalMetaA = makeCourse({
      id: 'course-id-alpha01',
      name: '线性代数',
      code: '',
      className: 'A班',
      clazzId: '8888'
    })
    const identicalMetaB = makeCourse({
      id: 'course-id-beta002',
      name: '线性代数',
      code: '',
      className: 'A班',
      clazzId: '8888'
    })

    const map = buildCourseDisplayMap([unique, dupA, dupB, identicalMetaA, identicalMetaB])
    expect(map.get('c-uniq')?.classTag).toBeNull()
    expect(map.get('course-aaaa1111')?.classTag).toContain('9001')
    expect(map.get('course-bbbb2222')?.classTag).toContain('9002')
    expect(map.get('course-aaaa1111')?.fullLabel).not.toBe(map.get('course-bbbb2222')?.fullLabel)
    expect(map.get('course-id-alpha01')?.classTag).not.toBe(map.get('course-id-beta002')?.classTag)
    expect(map.get('course-id-alpha01')?.classTag).toContain('ID ')
  })

  it('computes exact month cell hidden counts for any combination of exams and tasks', () => {
    const ex = ['e1', 'e2', 'e3', 'e4']
    const tk = ['t1', 't2', 't3', 't4']

    // 2 exams, 0 tasks -> both rendered, 0 hidden
    expect(sliceMonthCellEvents(ex.slice(0, 2), [], 3)).toEqual({
      visibleExams: ['e1', 'e2'],
      visibleTasks: [],
      hiddenCount: 0
    })
    // 4 exams, 0 tasks -> 3 exams rendered, 1 hidden
    expect(sliceMonthCellEvents(ex, [], 3)).toEqual({
      visibleExams: ['e1', 'e2', 'e3'],
      visibleTasks: [],
      hiddenCount: 1
    })
    // 2 exams, 1 task -> 2 exams + 1 task rendered, 0 hidden
    expect(sliceMonthCellEvents(ex.slice(0, 2), tk.slice(0, 1), 3)).toEqual({
      visibleExams: ['e1', 'e2'],
      visibleTasks: ['t1'],
      hiddenCount: 0
    })
    // 2 exams, 2 tasks -> 1 exam + 2 tasks rendered, 1 exam hidden
    expect(sliceMonthCellEvents(ex.slice(0, 2), tk.slice(0, 2), 3)).toEqual({
      visibleExams: ['e1'],
      visibleTasks: ['t1', 't2'],
      hiddenCount: 1
    })
    // 3 exams, 2 tasks -> 1 exam + 2 tasks rendered, 2 hidden
    expect(sliceMonthCellEvents(ex.slice(0, 3), tk.slice(0, 2), 3)).toEqual({
      visibleExams: ['e1'],
      visibleTasks: ['t1', 't2'],
      hiddenCount: 2
    })
  })

  it('prioritizes unread notices ahead of newer read notices', () => {
    const readNewest = makeNotice({
      id: 'n-read',
      read: true,
      publishedAt: '2026-11-25T08:00:00+08:00'
    })
    const unreadOlder = makeNotice({
      id: 'n-unread',
      read: false,
      publishedAt: '2026-11-23T12:00:00+08:00'
    })

    const res = prioritizeDashboardNotices([readNewest, unreadOlder], 4)
    expect(res.unreadCount).toBe(1)
    expect(res.items.map((n) => n.id)).toEqual(['n-unread', 'n-read'])
  })

  it('groups tasks (including 23:59 deadlines) and exams by local day', () => {
    const afternoonTask = makeTask({
      id: 't-15',
      dueAt: new Date('2026-11-25T15:00:00').toISOString()
    })
    const midnightTask = makeTask({
      id: 't-2359',
      dueAt: new Date('2026-11-25T23:59:00').toISOString()
    })
    const unknownTask = makeTask({
      id: 't-unknown',
      dueAt: UNKNOWN_DUE_AT
    })

    const byDay = groupTasksByLocalDay([afternoonTask, midnightTask, unknownTask])
    expect(byDay.get('2026-11-25')?.map((t) => t.id)).toEqual(['t-15', 't-2359'])

    const examsByDay = groupExamsByLocalDay([makeExam()], [makeCourse()], WED_MORNING)
    expect(examsByDay.get('2026-11-27')?.length).toBe(1)
  })

  it('invalidates stale ongoing exam snapshots without endAt using fixed clock so tomorrow exams are never crowded out', () => {
    const fixedNow = new Date('2026-11-25T14:00:00+08:00')
    const course = makeCourse({ id: 'c1', name: '数据结构' })

    // Stale ongoing snapshot #1: yesterday 09:00, duration 90m, updated yesterday 09:10
    const staleYesterday = makeExam({
      id: 'e-stale-1',
      title: '昨日陈旧进行中快照',
      startAt: '2026-11-24T09:00:00+08:00',
      endAt: null,
      durationMinutes: 90,
      examStatus: '进行中',
      updatedAt: '2026-11-24T09:10:00+08:00'
    })
    // Stale ongoing snapshot #2: 4h ago, no duration, updated 4h ago
    const staleNoDuration = makeExam({
      id: 'e-stale-2',
      title: '超时无时长进行中快照',
      startAt: '2026-11-25T10:00:00+08:00',
      endAt: null,
      durationMinutes: null,
      examStatus: '进行中',
      updatedAt: '2026-11-25T10:00:00+08:00'
    })
    // Stale ongoing snapshot #3: missing startAt & endAt, updated 4h ago
    const staleNoStart = makeExam({
      id: 'e-stale-3',
      title: '无时间陈旧快照',
      startAt: null,
      endAt: null,
      durationMinutes: null,
      examStatus: '进行中',
      updatedAt: '2026-11-25T10:00:00+08:00'
    })
    // Truly active ongoing exam #1: started 40m ago, duration 120m, synced 20m ago
    const trulyLive = makeExam({
      id: 'e-live-real',
      title: '当前正在进行考试',
      startAt: '2026-11-25T13:20:00+08:00',
      endAt: null,
      durationMinutes: 120,
      examStatus: '进行中',
      updatedAt: '2026-11-25T13:40:00+08:00'
    })
    // Truly active flexible-window exam: started 2 days ago, freshly synced 10m ago
    const freshFlexible = makeExam({
      id: 'e-live-flex',
      title: '刚同步的多日窗口考试',
      startAt: '2026-11-23T08:00:00+08:00',
      endAt: null,
      durationMinutes: 90,
      examStatus: '进行中',
      updatedAt: '2026-11-25T13:50:00+08:00'
    })
    // Real exam starting tomorrow
    const tomorrowExam = makeExam({
      id: 'e-tomorrow',
      title: '明日开考考试',
      startAt: '2026-11-26T09:00:00+08:00',
      endAt: '2026-11-26T11:00:00+08:00',
      examStatus: '待进行',
      score: '--',
      updatedAt: '2026-11-25T12:00:00+08:00'
    })

    expect(classifyExamBucket(staleYesterday, fixedNow.getTime())).toBe('unknown')
    expect(classifyExamBucket(staleNoDuration, fixedNow.getTime())).toBe('unknown')
    expect(classifyExamBucket(staleNoStart, fixedNow.getTime())).toBe('unknown')
    expect(classifyExamBucket(trulyLive, fixedNow.getTime())).toBe('ongoing')
    expect(classifyExamBucket(freshFlexible, fixedNow.getTime())).toBe('ongoing')
    expect(classifyExamBucket(tomorrowExam, fixedNow.getTime())).toBe('upcoming')

    const dashboard = getUpcomingDashboardExams(
      [staleYesterday, staleNoDuration, staleNoStart, tomorrowExam, trulyLive],
      [course],
      fixedNow,
      { windowDays: 14, limit: 3 }
    )
    expect(dashboard.ongoingCount).toBe(1)
    expect(dashboard.items.map((item) => item.exam.id)).toEqual(['e-live-real', 'e-tomorrow'])
  })

  it('distinguishes score placeholders from real scores while preserving zero score', () => {
    for (const placeholder of [
      '--',
      '-',
      '—',
      '——',
      '暂无',
      '未评分',
      '未出分',
      '无',
      'N/A',
      '  '
    ]) {
      expect(normalizeExamScore(placeholder)).toBeNull()
      expect(hasRealExamScore(placeholder)).toBe(false)
    }
    for (const real of ['0', '0.0', '0分', '0 / 100', '95', '88.5', '合格']) {
      expect(normalizeExamScore(real)).toBe(real)
      expect(hasRealExamScore(real)).toBe(true)
    }

    const fixedNow = new Date('2026-11-25T14:00:00+08:00')
    const tomorrowPlaceholder = makeExam({
      id: 'e-tmr-dash',
      startAt: '2026-11-26T14:00:00+08:00',
      endAt: '2026-11-26T16:00:00+08:00',
      examStatus: '待进行',
      answerStatus: '未交',
      score: '--'
    })
    const realZeroGraded = makeExam({
      id: 'e-zero',
      startAt: '2026-11-20T14:00:00+08:00',
      endAt: null,
      examStatus: '',
      answerStatus: '',
      score: '0'
    })

    expect(classifyExamBucket(tomorrowPlaceholder, fixedNow.getTime())).toBe('upcoming')
    expect(classifyExamBucket(realZeroGraded, fixedNow.getTime())).toBe('past')
  })

  it('updates auto semester selection across semester boundaries while preserving manual selection', () => {
    const fallCourse = makeCourse({
      id: 'c-fall',
      name: '数据结构',
      semester: '2026秋',
      semesterStart: '2026-09-07',
      maxWeek: 18
    })
    const springCourse = makeCourse({
      id: 'c-spring',
      name: '编译原理',
      semester: '2027春',
      semesterStart: '2027-02-22',
      maxWeek: 18
    })
    const courses = [fallCourse, springCourse]
    const inFall = new Date('2026-11-25T10:00:00+08:00')
    const inSpring = new Date('2027-02-24T10:00:00+08:00')

    // Auto mode (undefined) transitions automatically from 2026秋 to 2027春
    expect(resolveEffectiveCalendarSemesterKey(courses, undefined, inFall)).toBe('2026秋')
    expect(resolveEffectiveCalendarSemesterKey(courses, undefined, inSpring)).toBe('2027春')

    // Auto mode uses viewed date (manualDate ?? now), so viewing an older Fall date after clock enters Spring keeps Fall
    const pinnedFallDate = new Date('2027-01-10T10:00:00')
    const fallEnding = makeCourse({
      id: 'c-fall-end',
      name: '秋季数据结构',
      semester: '2026秋',
      semesterStart: '2026-09-07',
      maxWeek: 18,
      schedule: [
        {
          id: 's-sun',
          weekday: 7,
          startTime: '10:20',
          endTime: '12:00',
          location: '秋楼101',
          weeks: '1-18'
        }
      ]
    })
    const springNextDay = makeCourse({
      id: 'c-spring-start',
      name: '春季编译原理',
      semester: '2027春',
      semesterStart: '2027-01-11',
      maxWeek: 18,
      schedule: [
        {
          id: 's-mon',
          weekday: 1,
          startTime: '08:20',
          endTime: '10:00',
          location: '春楼202',
          weeks: '1-18'
        }
      ]
    })
    const boundaryCourses = [fallEnding, springNextDay]
    const afterMidnightSpring = new Date('2027-01-11T00:10:00')

    // With manualDate pinned to Jan 10, viewedDate stays Jan 10 -> semester stays 2026秋 and Fall class remains
    const viewedPinned = pinnedFallDate
    const semForPinned = resolveEffectiveCalendarSemesterKey(
      boundaryCourses,
      undefined,
      viewedPinned
    )
    expect(semForPinned).toBe('2026秋')
    const pinnedSessions = buildDaySessions(
      boundaryCourses.filter((c) => c.semester === semForPinned),
      [],
      viewedPinned,
      afterMidnightSpring
    )
    expect(pinnedSessions.map((s) => s.course.id)).toEqual(['c-fall-end'])

    // Without manualDate, viewedDate follows now (Jan 11) -> semester switches to 2027春
    expect(
      resolveEffectiveCalendarSemesterKey(boundaryCourses, undefined, afterMidnightSpring)
    ).toBe('2027春')

    // Manual selection stays pinned across semester transition and viewed dates
    expect(resolveEffectiveCalendarSemesterKey(courses, '2026秋', inSpring)).toBe('2026秋')
    expect(resolveEffectiveCalendarSemesterKey(courses, null, inSpring)).toBeNull()
    expect(resolveEffectiveCalendarSemesterKey(boundaryCourses, '2027春', pinnedFallDate)).toBe(
      '2027春'
    )
    expect(resolveEffectiveCalendarSemesterKey(boundaryCourses, null, pinnedFallDate)).toBeNull()
  })

  it('honors odd/even week notation and holiday/swap schedule adjustments across sessions and next class', () => {
    // 2026-09-07 is Week 1 Monday -> 2026-11-25 (Wed) is Week 12 (even), 2026-11-27 (Fri) is Week 12,
    // 2026-11-28 (Sat) is Week 12, 2026-12-02 (Wed) is Week 13 (odd).
    const oddEvenCourse = makeCourse({
      id: 'c-parity',
      name: '概率论',
      semesterStart: '2026-09-07',
      maxWeek: 18,
      schedule: [
        {
          id: 's-odd',
          weekday: 3,
          startTime: '08:20',
          endTime: '10:00',
          location: '单周教室',
          weeks: '1-16(单)'
        },
        {
          id: 's-even',
          weekday: 3,
          startTime: '10:20',
          endTime: '12:00',
          location: '双周教室',
          weeks: '2-16（双）'
        },
        {
          id: 's-fri',
          weekday: 5,
          startTime: '14:00',
          endTime: '15:40',
          location: '周五教室',
          weeks: '1-16'
        }
      ]
    })

    // Week 12 Wednesday (even): only even session appears
    const week12Wed = new Date('2026-11-25T09:00:00')
    expect(getSessionsForDate([oddEvenCourse], week12Wed).map((s) => s.session.id)).toEqual([
      's-even'
    ])

    // Week 13 Wednesday (odd): only odd session appears
    const week13Wed = new Date('2026-12-02T09:00:00')
    expect(getSessionsForDate([oddEvenCourse], week13Wed).map((s) => s.session.id)).toEqual([
      's-odd'
    ])

    // Holiday on 2026-11-25 suppresses classes; swap on Saturday 2026-11-28 runs Friday classes
    const adjustments: ScheduleAdjustment[] = [
      { id: 'adj-1', date: '2026-11-25', kind: 'holiday', label: '校运会停课' },
      {
        id: 'adj-2',
        date: '2026-11-28',
        kind: 'swap',
        sourceWeekday: 5,
        sourceWeek: null,
        label: '调休补周五课'
      }
    ]
    const holidayAgenda = buildDayAgenda(
      week12Wed,
      [oddEvenCourse],
      new Map(),
      new Map(),
      [],
      week12Wed,
      adjustments
    )
    expect(holidayAgenda.sessions).toEqual([])
    expect(holidayAgenda.adjustment?.kind).toBe('holiday')

    const saturdaySwap = new Date('2026-11-28T09:00:00')
    const swapAgenda = buildDayAgenda(
      saturdaySwap,
      [oddEvenCourse],
      new Map(),
      new Map(),
      [],
      saturdaySwap,
      adjustments
    )
    expect(swapAgenda.sessions.map((s) => s.session.id)).toEqual(['s-fri'])
    expect(swapAgenda.adjustment?.kind).toBe('swap')

    // Next class from holiday Wednesday morning skips Wednesday and finds Friday
    const nextFromHoliday = findNextUpcomingClass([oddEvenCourse], week12Wed, 7, adjustments)
    expect(nextFromHoliday?.kind).toBe('upcoming_day')
    expect(nextFromHoliday?.dayOffset).toBe(2)
    expect(nextFromHoliday?.session.id).toBe('s-fri')
  })

  it('matches undated courses by normalized semester and infers sibling semester starts', () => {
    const datedCourse = makeCourse({
      id: 'dated',
      name: '有日期课程',
      semester: '2026-2027-1',
      semesterStart: '2026-09-07',
      maxWeek: 18,
      schedule: []
    })
    const sameTermUndated = makeCourse({
      id: 'same-term',
      name: '同归一化学期无日期课程',
      semester: '2026-2027 秋季学期',
      semesterStart: null,
      maxWeek: 18
    })
    const otherTermUndated = makeCourse({
      id: 'other-term',
      name: '另一学期无日期课程',
      semester: '2026-2027-2',
      semesterStart: null,
      maxWeek: 18
    })
    expect(
      selectCoursesActiveAt([datedCourse, sameTermUndated, otherTermUndated], WED_EVENING).map(
        (course) => course.id
      )
    ).toEqual(['dated', 'same-term'])

    const endedInternship = makeCourse({
      id: 'internship',
      name: '实习',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 8,
      schedule: [
        {
          id: 'internship-s',
          weekday: 3,
          startTime: '08:00',
          endTime: '17:40',
          location: '',
          weeks: '1-16'
        }
      ]
    })
    const earlyEnded = makeCourse({
      id: 'early',
      name: '早结课',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 18,
      schedule: [
        {
          id: 'early-s',
          weekday: 3,
          startTime: '10:00',
          endTime: '11:40',
          location: '',
          weeks: '1-8'
        }
      ]
    })
    const ongoing = makeCourse({
      id: 'ongoing',
      name: '进行中',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 18,
      schedule: [
        {
          id: 'ongoing-s',
          weekday: 3,
          startTime: '14:00',
          endTime: '15:40',
          location: '',
          weeks: '1-16'
        }
      ]
    })
    const sessions = getSessionsForDate(
      [datedCourse, endedInternship, earlyEnded, ongoing],
      WED_EVENING
    )
    expect(sessions.map(({ session }) => session.id)).toEqual(['ongoing-s'])
  })

  it('keeps inferred semester starts from ended dated siblings when filtering active courses', () => {
    const endedDated = makeCourse({
      id: 'dated-ended',
      name: '早结课有日期',
      semester: '2026-2027-1',
      semesterStart: '2026-08-31',
      maxWeek: 8,
      schedule: [
        {
          id: 'dated-ended-s',
          weekday: 3,
          startTime: '08:00',
          endTime: '09:40',
          location: '',
          weeks: '1-8'
        }
      ]
    })
    const stillActiveUndated = makeCourse({
      id: 'undated-active',
      name: '无日期进行中',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 16,
      schedule: [
        {
          id: 'undated-active-s',
          weekday: 3,
          startTime: '10:00',
          endTime: '11:40',
          location: '',
          weeks: '1-8'
        }
      ]
    })
    const endedUndated = makeCourse({
      id: 'undated-ended',
      name: '无日期早结课',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 8,
      schedule: [
        {
          id: 'undated-ended-s',
          weekday: 3,
          startTime: '14:00',
          endTime: '15:40',
          location: '',
          weeks: '1-8'
        }
      ]
    })
    const week9 = new Date('2026-10-28T09:00:00')
    const active = selectCoursesActiveAt([endedDated, stillActiveUndated, endedUndated], week9)
    expect(active.map((course) => course.id)).toEqual(['undated-active'])
    expect(active[0]?.semesterStart).toBe('2026-08-31')
    expect(getSessionsForDate(active, week9)).toEqual([])
    expect(getSessionsForDate([endedDated, stillActiveUndated], week9)).toEqual([])

    const trulyUndated = makeCourse({
      id: 'truly-undated',
      name: '无同期日期',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 16,
      schedule: []
    })
    const fallback = selectCoursesActiveAt([trulyUndated], week9)
    expect(fallback.map((course) => course.id)).toEqual(['truly-undated'])
    expect(fallback[0]?.semesterStart).toBeNull()
  })

  it('selects calendar semester courses by normalized JWXT term in auto mode only', () => {
    const standalone = makeCourse({
      id: 'jwxt-fall',
      name: '独立教务课程',
      semester: '2026-2027-1',
      semesterStart: '2026-08-31'
    })
    const provider = makeCourse({
      id: 'provider-fall',
      name: '学习通课程',
      semester: '2026-2027 秋季学期',
      semesterStart: '2026-08-31'
    })
    const spring = makeCourse({
      id: 'spring',
      name: '春季课程',
      semester: '2026-2027-2',
      semesterStart: '2027-02-22'
    })
    const courses = [standalone, provider, spring]
    expect(
      selectCalendarSemesterCourses(courses, '2026-2027 秋季学期', true).map((course) => course.id)
    ).toEqual(['jwxt-fall', 'provider-fall'])
    expect(
      selectCalendarSemesterCourses(courses, '2026-2027-1', true).map((course) => course.id)
    ).toEqual(['jwxt-fall', 'provider-fall'])
    expect(
      selectCalendarSemesterCourses(courses, '2026-2027 秋季学期', false).map((course) => course.id)
    ).toEqual(['provider-fall'])
    expect(
      selectCalendarSemesterCourses(courses, '2026-2027-1', false).map((course) => course.id)
    ).toEqual(['jwxt-fall'])
    expect(selectCalendarSemesterCourses(courses, null, true).map((course) => course.id)).toEqual([
      'jwxt-fall',
      'provider-fall',
      'spring'
    ])
  })
})

describe('formatScheduleDayHeading', () => {
  const now = new Date(2026, 10, 25, 9, 30, 0)

  it('标识今日、明日与昨日课表标题', () => {
    expect(formatScheduleDayHeading(new Date(2026, 10, 25, 0, 0, 0), now)).toEqual({
      title: '今日课表',
      ariaLabel: '今日排课',
      isToday: true
    })
    expect(formatScheduleDayHeading(new Date(2026, 10, 26, 23, 0, 0), now)).toEqual({
      title: '明日课表',
      ariaLabel: '明日排课',
      isToday: false
    })
    expect(formatScheduleDayHeading(new Date(2026, 10, 24, 8, 0, 0), now)).toEqual({
      title: '昨日课表',
      ariaLabel: '昨日排课',
      isToday: false
    })
  })

  it('其它日期显示月日与星期课表', () => {
    expect(formatScheduleDayHeading(new Date(2026, 10, 27, 10, 0, 0), now)).toEqual({
      title: '11月27日 · 周五课表',
      ariaLabel: '11月27日排课',
      isToday: false
    })
    expect(formatScheduleDayHeading(new Date(2026, 10, 29, 10, 0, 0), now).title).toBe(
      '11月29日 · 周日课表'
    )
  })
})

describe('formatMidnightBoundaryHint', () => {
  it('把本地 00:00 截止提示为前一日晚 24:00', () => {
    const dueAt = new Date(2026, 10, 26, 0, 0, 0).toISOString()
    expect(formatMidnightBoundaryHint(dueAt)).toEqual({
      isMidnight: true,
      shortHint: '11月25日晚截止',
      fullHint: '请在 11月25日 24:00 前提交'
    })
  })

  it('跨年 1 月 1 日 00:00 正确回退到 12 月 31 日', () => {
    const dueAt = new Date(2027, 0, 1, 0, 0, 0).toISOString()
    expect(formatMidnightBoundaryHint(dueAt)).toEqual({
      isMidnight: true,
      shortHint: '12月31日晚截止',
      fullHint: '请在 12月31日 24:00 前提交'
    })
  })

  it('非 00:00、无效时间与未知截止时间返回 null', () => {
    expect(formatMidnightBoundaryHint(new Date(2026, 10, 25, 23, 59, 0).toISOString())).toBeNull()
    expect(formatMidnightBoundaryHint(new Date(2026, 10, 25, 0, 1, 0).toISOString())).toBeNull()
    expect(formatMidnightBoundaryHint(UNKNOWN_DUE_AT)).toBeNull()
    expect(formatMidnightBoundaryHint('not-a-date')).toBeNull()
  })
})
