import { describe, expect, it } from 'vitest'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import type { Task } from '@shared/types'
import {
  dashboardOpenCandidates,
  dashboardOverdueCount,
  dashboardPendingReviewCount,
  dashboardPreviewTasks,
  dashboardReviewSummary,
  dashboardReviewTasks,
  dashboardVisibleTasks
} from '@shared/dashboard-tasks'
import { pickNextUrgentTask } from '@shared/task-workflow'

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: '作业',
    description: '',
    courseId: 'course-1',
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: '2026-11-19T10:01:00.000Z',
    completedAt: null,
    completionSource: null,
    source: 'chaoxing',
    externalId: 'ext-1',
    sourceUpdatedAt: null,
    sourceUrl: null,
    platformStatus: '未交',
    platformStatusKind: 'not_submitted',
    submittedAt: null,
    score: null,
    fullScore: null,
    teacherFeedback: null,
    attachments: [],
    manualFields: [],
    fieldSources: {},
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    reminders: [],
    ...overrides
  }
}

describe('dashboard task time selection', () => {
  it('keeps missed deadlines in the actionable open queue while visible-now excludes them', () => {
    const tasks = [task()]
    const before = new Date('2026-11-19T10:00:00.000Z')
    const after = new Date('2026-11-19T10:02:00.000Z')

    expect(dashboardOpenCandidates(tasks, before)).toHaveLength(1)
    expect(dashboardVisibleTasks(tasks, before)).toHaveLength(1)
    expect(dashboardOpenCandidates(tasks, after)).toHaveLength(1)
    expect(dashboardVisibleTasks(tasks, after)).toHaveLength(0)
  })

  it('keeps future tasks and excludes platform-processed tasks from the open set', () => {
    const tasks = [
      task({ id: 'future', dueAt: '2026-11-20T10:00:00.000Z' }),
      task({ id: 'pending', platformStatusKind: 'pending_review' }),
      task({ id: 'submitted', platformStatusKind: 'submitted' })
    ]
    const now = new Date('2026-11-19T10:00:00.000Z')
    expect(dashboardOpenCandidates(tasks, now).map((item) => item.id)).toEqual(['future'])
    expect(dashboardVisibleTasks(tasks, now)).toHaveLength(3)
  })

  it('counts only real pending-review homework and excludes reviewed and done', () => {
    const tasks = [
      task({ id: 'submitted', platformStatusKind: 'submitted' }),
      task({ id: 'pending', platformStatusKind: 'pending_review' }),
      task({ id: 'pending-2', platformStatusKind: 'pending_review' }),
      task({ id: 'unipus-pending', source: 'unipus', platformStatusKind: 'pending_review' }),
      task({ id: 'reviewed', platformStatusKind: 'reviewed' }),
      task({ id: 'done', platformStatusKind: 'done' })
    ]

    expect(dashboardReviewTasks(tasks).map((item) => item.id)).toEqual([
      'submitted',
      'pending',
      'pending-2'
    ])
    expect(dashboardPendingReviewCount(tasks)).toBe(2)
  })

  it('待审核徽标计数与渲染列表来自同一次计算', () => {
    const tasks = [
      task({ id: 'submitted', platformStatusKind: 'submitted' }),
      task({ id: 'pending', platformStatusKind: 'pending_review' }),
      task({ id: 'pending-2', platformStatusKind: 'pending_review' }),
      task({ id: 'unipus-pending', source: 'unipus', platformStatusKind: 'pending_review' }),
      task({ id: 'reviewed', platformStatusKind: 'reviewed' })
    ]

    const summary = dashboardReviewSummary(tasks)
    expect(summary.reviewTasks.map((item) => item.id)).toEqual([
      'submitted',
      'pending',
      'pending-2'
    ])
    expect(summary.pendingReviewCount).toBe(
      summary.reviewTasks.filter((item) => item.platformStatusKind === 'pending_review').length
    )
    // 传入同一次计算的结果时，计数不会再次遍历 tasks
    expect(dashboardPendingReviewCount(tasks, summary.reviewTasks)).toBe(summary.pendingReviewCount)
    expect(dashboardPendingReviewCount(tasks)).toBe(summary.pendingReviewCount)
  })

  it('prioritizes upcoming deadlines over old overdue tasks without losing open/overdue counts', () => {
    const now = new Date('2026-11-24T10:00:00.000Z')
    const tasks = [
      task({ id: 'ov-1', dueAt: '2026-10-01T10:00:00.000Z' }),
      task({ id: 'ov-2', dueAt: '2026-10-05T10:00:00.000Z' }),
      task({ id: 'ov-3', dueAt: '2026-10-10T10:00:00.000Z' }),
      task({ id: 'ov-4', dueAt: '2026-10-15T10:00:00.000Z' }),
      task({ id: 'ov-5', dueAt: '2026-11-20T10:00:00.000Z' }),
      task({ id: 'ov-6', dueAt: '2026-11-24T09:30:00.000Z' }),
      task({ id: 'due-15m', dueAt: '2026-11-24T10:15:00.000Z' }),
      task({ id: 'due-2d', dueAt: '2026-11-26T10:00:00.000Z' }),
      task({ id: 'unknown-due', dueAt: UNKNOWN_DUE_AT })
    ]

    expect(dashboardOpenCandidates(tasks, now)).toHaveLength(9)
    expect(dashboardOverdueCount(tasks, now)).toBe(6)
    expect(dashboardPreviewTasks(tasks, now, 6).map((item) => item.id)).toEqual([
      'due-15m',
      'due-2d',
      'ov-6',
      'ov-5',
      'ov-4',
      'ov-3'
    ])
  })

  it('fills preview with most recently overdue tasks when no upcoming tasks exist and puts unknown due last', () => {
    const now = new Date('2026-11-24T10:00:00.000Z')
    const tasks = [
      task({ id: 'unknown', dueAt: UNKNOWN_DUE_AT }),
      task({ id: 'ov-old', dueAt: '2026-10-01T10:00:00.000Z' }),
      task({ id: 'ov-recent', dueAt: '2026-11-24T09:00:00.000Z' })
    ]

    expect(dashboardPreviewTasks(tasks, now, 6).map((item) => item.id)).toEqual([
      'ov-recent',
      'ov-old',
      'unknown'
    ])
    expect(dashboardOverdueCount(tasks, now)).toBe(2)
  })

  it('excludes platform-closed and user-archived overdue tasks from dashboard open candidates and overdue count', () => {
    const now = new Date('2026-11-24T10:00:00.000Z')
    const tasks = [
      task({ id: 'ov-open', dueAt: '2026-11-20T10:00:00.000Z' }),
      task({ id: 'ov-closed', dueAt: '2026-11-01T07:02:00.000Z', submissionClosed: true }),
      task({
        id: 'ov-archived',
        dueAt: '2026-11-02T07:02:00.000Z',
        archivedAt: '2026-11-23T10:00:00.000Z'
      })
    ]

    expect(dashboardOpenCandidates(tasks, now).map((item) => item.id)).toEqual(['ov-open'])
    expect(dashboardPreviewTasks(tasks, now, 6).map((item) => item.id)).toEqual(['ov-open'])
    expect(dashboardOverdueCount(tasks, now)).toBe(1)
  })
})

describe('dashboard 预览与作业页优先级契约一致', () => {
  const NOW = new Date('2026-12-01T10:00:00.000Z')
  const SHARED_DUE_AT = '2026-12-17T16:00:00.000Z'

  function sameDuePair(): [Task, Task] {
    return [
      task({
        id: 'task-lab-8',
        title: '实验8',
        dueAt: SHARED_DUE_AT,
        priority: 'medium'
      }),
      task({
        id: 'task-lab-7',
        title: '实验7',
        dueAt: SHARED_DUE_AT,
        priority: 'medium'
      })
    ]
  }

  it('同截止时间同优先级时无论输入顺序如何都返回 实验7 在 实验8 之前', () => {
    const [lab8, lab7] = sameDuePair()

    for (const input of [
      [lab8, lab7],
      [lab7, lab8]
    ]) {
      expect(dashboardPreviewTasks(input, NOW, 6).map((item) => item.title)).toEqual([
        '实验7',
        '实验8'
      ])
      expect(pickNextUrgentTask(input, NOW)?.title).toBe('实验7')
    }
  })

  it('预览首项与 pickNextUrgentTask 指向同一任务', () => {
    const tasks = [
      ...sameDuePair(),
      task({
        id: 'task-later',
        title: '实验9',
        dueAt: '2026-12-20T16:00:00.000Z',
        priority: 'high'
      })
    ]

    const preview = dashboardPreviewTasks(tasks, NOW, 6)
    expect(preview.map((item) => item.title)).toEqual(['实验7', '实验8', '实验9'])
    expect(pickNextUrgentTask(tasks, NOW)?.title).toBe(preview[0]?.title)
  })

  it('逾期任务在相同逾期时间与优先级时同样使用稳定排序', () => {
    const overdueDueAt = '2026-11-30T16:00:00.000Z'
    const tasks = [
      task({ id: 'ov-lab-8', title: '实验8', dueAt: overdueDueAt, priority: 'low' }),
      task({ id: 'ov-lab-7', title: '实验7', dueAt: overdueDueAt, priority: 'low' })
    ]

    expect(dashboardPreviewTasks(tasks, NOW, 6).map((item) => item.title)).toEqual([
      '实验7',
      '实验8'
    ])
    expect(pickNextUrgentTask(tasks, NOW)?.title).toBe('实验7')
  })

  it('未知截止时间在相同优先级时同样使用稳定排序', () => {
    const tasks = [
      task({ id: 'unknown-lab-8', title: '实验8', dueAt: UNKNOWN_DUE_AT, priority: 'high' }),
      task({ id: 'unknown-lab-7', title: '实验7', dueAt: UNKNOWN_DUE_AT, priority: 'high' })
    ]

    expect(dashboardPreviewTasks(tasks, NOW, 6).map((item) => item.title)).toEqual([
      '实验7',
      '实验8'
    ])
  })
})
