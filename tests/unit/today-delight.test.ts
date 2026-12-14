import { describe, expect, it } from 'vitest'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import {
  buildClearDayMessages,
  buildDeskGreetingWhisper,
  buildUpcomingWorkloadForecast,
  buildWeeklyRhythm,
  findRecentGradedEcho,
  formatTaskCompletionWhisper,
  scoreEchoSignature
} from '@shared/today-delight'
import type { Course, Exam, StudyNote, Task } from '@shared/types'

const NOW = new Date('2026-12-13T15:00:00')

function makeCourse(overrides: Partial<Course> = {}): Course {
  return {
    id: 'course-1',
    externalId: 'cx-1',
    name: '数据结构与算法',
    code: 'CS201',
    teacher: '张老师',
    semester: '2026秋',
    category: '专业必修',
    color: '#2563eb',
    favorite: false,
    schedule: [],
    source: 'chaoxing',
    sourceUrl: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  }
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: '实验三：图的最短路径',
    description: '',
    courseId: 'course-1',
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: '2026-12-17T23:59:00',
    completedAt: null,
    completionSource: null,
    source: 'manual',
    externalId: null,
    sourceUrl: null,
    sourceUpdatedAt: null,
    platformStatus: null,
    platformStatusKind: 'not_submitted',
    submittedAt: null,
    score: null,
    fullScore: '100',
    teacherFeedback: null,
    attachments: [],
    reminders: [],
    manualFields: [],
    fieldSources: {},
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  }
}

function makeNote(overrides: Partial<StudyNote> = {}): StudyNote {
  return {
    id: 'note-1',
    courseId: 'course-1',
    chapterId: null,
    taskId: null,
    materialId: null,
    examId: null,
    title: '最短路径复盘',
    content: '# 要点',
    kind: 'review',
    tags: [],
    pinned: false,
    reviewState: 'none',
    source: 'manual',
    agentManaged: false,
    createdAt: '2026-12-10T10:00:00.000Z',
    updatedAt: '2026-12-11T20:30:00',
    ...overrides
  }
}

function makeExam(overrides: Partial<Exam> = {}): Exam {
  return {
    id: 'exam-1',
    externalId: 'cx-exam-1',
    title: '数据结构期中考试',
    courseName: '数据结构与算法',
    startAt: '2026-12-17T14:00:00',
    endAt: '2026-12-17T16:00:00',
    durationMinutes: 120,
    examStatus: '未开始',
    answerStatus: '',
    score: null,
    mode: '线上考试',
    source: 'chaoxing',
    sourceUrl: null,
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides
  }
}

describe('today-delight — weekly rhythm & insights', () => {
  it('computes 7-day completion rhythm, delta vs previous week, lead hours, and peak window', () => {
    const tasks: Task[] = [
      // Two tasks completed this week around 20:00-21:00, early by 16h and 24h
      makeTask({
        id: 't-done-1',
        title: '习题 4.1',
        status: 'done',
        platformStatusKind: 'done',
        dueAt: '2026-12-12T12:30:00',
        completedAt: '2026-12-11T20:30:00'
      }),
      makeTask({
        id: 't-done-2',
        title: '习题 4.2',
        status: 'done',
        platformStatusKind: 'done',
        dueAt: '2026-12-13T21:00:00',
        completedAt: '2026-12-12T21:00:00'
      }),
      // One task completed last week
      makeTask({
        id: 't-prev-1',
        title: '上周实验',
        status: 'done',
        platformStatusKind: 'done',
        dueAt: '2026-12-06T23:59:00',
        completedAt: '2026-12-05T18:00:00'
      }),
      // Actionable task must not count as completed
      makeTask({ id: 't-open', status: 'todo' })
    ]

    const rhythm = buildWeeklyRhythm(tasks, [makeNote()], NOW)
    expect(rhythm.days).toHaveLength(7)
    expect(rhythm.totalCompleted).toBe(2)
    expect(rhythm.prevWeekCompleted).toBe(1)
    expect(rhythm.delta).toBe(1)
    expect(rhythm.avgLeadHours).toBe(20)
    expect(rhythm.earlyStreak).toBe(2)
    expect(rhythm.peakHourWindow).toBe('20:00–22:00')
    expect(rhythm.summaryLine).toContain('提前项平均提前 20 小时')
  })

  it('degrades gracefully when no tasks have been completed yet and ignores sync-only updatedAt', () => {
    const syncedLegacyDone = makeTask({
      id: 'synced-old',
      status: 'done',
      platformStatusKind: 'reviewed',
      completedAt: null,
      submittedAt: null,
      updatedAt: '2026-12-13T12:00:00',
      sourceUpdatedAt: '2026-12-13T12:00:00'
    })
    const rhythm = buildWeeklyRhythm([syncedLegacyDone], [], NOW)
    expect(rhythm.totalCompleted).toBe(0)
    expect(rhythm.avgLeadHours).toBeNull()
    expect(rhythm.peakHourWindow).toBeNull()
    expect(rhythm.summaryLine).toContain('已完成任务 0 项 · 更新笔记 0 篇')
  })
})

describe('today-delight — upcoming workload forecast & recent score echo', () => {
  it('identifies crowded peak day across actionable tasks and upcoming exams', () => {
    const tasks = [
      makeTask({ id: 'a', title: '作业 A', dueAt: '2026-12-17T12:00:00' }),
      makeTask({ id: 'b', title: '作业 B', dueAt: '2026-12-17T20:00:00' }),
      makeTask({ id: 'c', title: '作业 C', dueAt: '2026-12-17T23:00:00' }),
      makeTask({ id: 'done', status: 'done', dueAt: '2026-12-17T22:00:00' })
    ]
    const forecast = buildUpcomingWorkloadForecast(tasks, [makeExam()], NOW)
    expect(forecast.days).toHaveLength(7)
    expect(forecast.peakDay?.dateKey).toBe('2026-12-17')
    expect(forecast.peakDay?.totalCount).toBe(4)
    expect(forecast.peakDay?.level).toBe('crowded')
    expect(forecast.triggerLabel).toBe('周四 4 项')
    expect(forecast.hint).toContain('3 项作业截止和 1 场考试开始')
  })

  it('surfaces recent graded/feedback echo and respects dismissed set', () => {
    const graded = makeTask({
      id: 'graded-1',
      title: '实验三',
      source: 'chaoxing',
      status: 'done',
      platformStatusKind: 'reviewed',
      score: '95',
      fullScore: '100',
      teacherFeedback: '思路清晰，边界处理很稳',
      sourceUpdatedAt: '2026-12-12T10:00:00'
    })
    const echo = findRecentGradedEcho([graded], [makeCourse()], new Set(), NOW)
    expect(echo).not.toBeNull()
    expect(echo?.pillLabel).toBe('近期成绩 · 95')
    expect(echo?.isHighScore).toBe(true)
    expect(echo?.feedback).toBe('思路清晰，边界处理很稳')

    const dismissed = findRecentGradedEcho(
      [graded],
      [makeCourse()],
      new Set([scoreEchoSignature(graded)]),
      NOW
    )
    expect(dismissed).toBeNull()
  })
})

describe('today-delight — data quality regressions', () => {
  it('does not count ended today or completed future exams in the forecast', () => {
    const forecast = buildUpcomingWorkloadForecast(
      [],
      [
        makeExam({ id: 'ended', startAt: '2026-12-13T09:00:00', endAt: '2026-12-13T11:00:00' }),
        makeExam({ id: 'graded', score: '0' }),
        makeExam({ id: 'submitted', answerStatus: '已完成' }),
        makeExam({ id: 'active', startAt: '2026-12-13T14:00:00', endAt: '2026-12-13T16:00:00' }),
        makeExam({ id: 'future' })
      ],
      NOW
    )
    expect(forecast.days.flatMap((day) => day.items.map((item) => item.id))).toEqual([
      'active',
      'future'
    ])
  })

  it('renders feedback without a score and only suppresses the exact read version', () => {
    const brief = makeTask({
      platformStatusKind: 'reviewed',
      teacherFeedback: '批语',
      fullScore: '20'
    })
    expect(findRecentGradedEcho([brief], [], new Set(), NOW)).toMatchObject({
      scoreText: null,
      pillLabel: '新批语'
    })
    const version = new Set([scoreEchoSignature(brief)])
    const scored = { ...brief, score: '18' }
    expect(findRecentGradedEcho([scored], [], version, NOW)?.pillLabel).toMatch(
      /近期成绩 · 18\s*\/\s*20/
    )
    expect(findRecentGradedEcho([brief], [], version, NOW)).toBeNull()
    expect(
      findRecentGradedEcho([{ ...brief, teacherFeedback: '新增批语' }], [], version, NOW)
    ).not.toBeNull()
    expect(findRecentGradedEcho([brief], [], new Set([brief.id]), NOW)).not.toBeNull()
  })

  it('counts late tasks in the denominator and keeps note-only days visible', () => {
    const rhythm = buildWeeklyRhythm(
      [
        makeTask({
          id: 'late',
          status: 'done',
          completedAt: '2026-12-13T12:00:00',
          dueAt: '2026-11-01T00:00:00'
        }),
        makeTask({
          id: 'early',
          status: 'done',
          completedAt: '2026-12-13T12:00:00',
          dueAt: '2026-12-13T14:00:00'
        }),
        makeTask({
          id: 'undated',
          status: 'done',
          completedAt: '2026-12-13T12:00:00',
          dueAt: UNKNOWN_DUE_AT
        })
      ],
      [makeNote()],
      NOW
    )
    expect(rhythm).toMatchObject({
      totalCompleted: 3,
      totalNotesUpdated: 1,
      onTimeCompleted: 1,
      timedCompletions: 2,
      avgLeadHours: 2
    })
    expect(rhythm.days.find((day) => day.noteCount > 0)).toMatchObject({
      taskCount: 0,
      activity: 1 / 3
    })
    expect(rhythm.summaryLine).toContain('按时完成 1/2')
  })

  it('only reports clear when the sync is complete and no exam remains', () => {
    const input = {
      now: NOW,
      todaySessionCount: 0,
      openCount: 0,
      overdueCount: 0,
      hasDeadlineToday: false,
      isHoliday: false,
      chaoxingConnected: true,
      unipusConnected: false,
      unfinishedTodayExamCount: 0
    }
    expect(buildDeskGreetingWhisper({ ...input, syncState: 'failure' })).toBe(
      '上次同步未完成，当前仅能确认本地待办。'
    )
    expect(buildDeskGreetingWhisper({ ...input, syncState: 'partial' })).toBe(
      '还有部分课程未更新，以下仅展示已同步待办。'
    )
    expect(
      buildDeskGreetingWhisper({ ...input, syncState: 'not_configured', chaoxingConnected: false })
    ).toBe('本地清单今天没有已知截止任务。')
    expect(
      buildDeskGreetingWhisper({ ...input, syncState: 'success', unfinishedTodayExamCount: 1 })
    ).toContain('还有 1 场考试未结束')
  })
})

describe('today-delight — contextual whispers & completion feedback', () => {
  it('adapts desk greeting whisper to late night, holiday, full-class, and clear states', () => {
    const lateNight = buildDeskGreetingWhisper({
      now: new Date('2026-12-13T23:30:00'),
      todaySessionCount: 0,
      openCount: 2,
      overdueCount: 0,
      hasDeadlineToday: true,
      isHoliday: false,
      syncState: 'success',
      chaoxingConnected: true,
      unipusConnected: false,
      unfinishedTodayExamCount: 0
    })
    expect(lateNight).toContain('夜深了')

    const holiday = buildDeskGreetingWhisper({
      now: NOW,
      todaySessionCount: 0,
      openCount: 1,
      overdueCount: 0,
      hasDeadlineToday: false,
      isHoliday: true,
      syncState: 'success',
      chaoxingConnected: true,
      unipusConnected: false,
      unfinishedTodayExamCount: 0
    })
    expect(holiday).toContain('放假停课')

    const messages = buildClearDayMessages({
      now: NOW,
      completedTodayCount: 3,
      isWeekend: true
    })
    expect(messages.length).toBeGreaterThanOrEqual(3)
    expect(messages[0]).toContain('3 项')
  })

  it('generates grounded completion whispers for all-clear, early, clutch, and unknown-due tasks', () => {
    for (const dueAt of ['2026-12-13T19:00:00', '2026-12-12T19:00:00']) {
      expect(formatTaskCompletionWhisper(makeTask({ title: '习题 4.6', dueAt }), 0, NOW)).toContain(
        '没有其他到期或逾期的待办'
      )
    }
    expect(
      formatTaskCompletionWhisper(
        makeTask({ title: '实验报告', dueAt: '2026-12-15T20:00:00' }),
        0,
        NOW
      )
    ).toContain('提前了 2 天')
    expect(
      formatTaskCompletionWhisper(
        makeTask({ title: '明天的作业', dueAt: '2026-12-14T00:00:00' }),
        0,
        NOW
      )
    ).toContain('提前约 9 小时')
    expect(
      formatTaskCompletionWhisper(
        makeTask({ title: '随堂测验', dueAt: '2026-12-13T15:40:00' }),
        1,
        NOW
      )
    ).toContain('已在截止前完成')
    expect(
      formatTaskCompletionWhisper(makeTask({ title: '读书笔记', dueAt: UNKNOWN_DUE_AT }), 0, NOW)
    ).toContain('已完成「读书笔记」')
  })
})
