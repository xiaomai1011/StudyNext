import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import {
  getTaskDetailReminderLine,
  isPlaceholderTaskDescription
} from '../../src/shared/task-workflow'
import type { ReminderRule } from '../../src/shared/types'

interface CourseTabsModule {
  formatChapterDisplayTitle: (title: string, index: number) => string
}

let formatChapterDisplayTitle: CourseTabsModule['formatChapterDisplayTitle']

beforeAll(async () => {
  const modulePath = fileURLToPath(
    new URL('../../src/renderer/src/pages/course-workspace/CourseTabs.tsx', import.meta.url)
  )
  const mod = (await import(modulePath)) as CourseTabsModule
  formatChapterDisplayTitle = mod.formatChapterDisplayTitle
})

describe('formatChapterDisplayTitle', () => {
  it('prepends padded chapter number when title has no leading chapter prefix', () => {
    expect(formatChapterDisplayTitle('图论基础', 2)).toBe('第 02 章 图论基础')
    expect(formatChapterDisplayTitle('  ', 1)).toBe('第 01 章')
  })

  it('avoids duplicating existing Chinese or numeric chapter prefixes', () => {
    expect(formatChapterDisplayTitle('第 2 章 图论基础', 2)).toBe('第 2 章 图论基础')
    expect(formatChapterDisplayTitle('第三讲 最小生成树', 3)).toBe('第三讲 最小生成树')
    expect(formatChapterDisplayTitle('Chapter 4 Graphs', 4)).toBe('Chapter 4 Graphs')
    expect(formatChapterDisplayTitle('1. 绪论', 1)).toBe('1. 绪论')
  })
})

describe('StudyNextStore demo data lifecycle', () => {
  let store: StudyNextStore | null = null

  afterEach(() => {
    store?.close()
    store = null
  })

  it('starts clean without demo data and keeps hasDemoData false for manual tasks', () => {
    store = new StudyNextStore(':memory:')
    expect(store.listCourses()).toHaveLength(0)
    expect(store.listTasks()).toHaveLength(0)
    expect(store.listStudyNotes()).toHaveLength(0)
    expect(store.hasDemoData()).toBe(false)

    store.createTask({
      title: '仅本地手动任务',
      description: '不应触发演示数据标记',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2030-06-01T14:00:00.000Z',
      reminderOffsets: [60]
    })

    expect(store.listTasks()).toHaveLength(1)
    expect(store.hasDemoData()).toBe(false)
  })

  it('loads demo data via resetDemoData and clears only demo rows via clearDemoData', () => {
    store = new StudyNextStore(':memory:')
    store.resetDemoData()

    expect(store.hasDemoData()).toBe(true)
    const demoCourseCount = store.listCourses().length
    const demoTaskCount = store.listTasks().length
    expect(demoCourseCount).toBeGreaterThan(0)
    expect(demoTaskCount).toBeGreaterThan(0)
    expect(store.listStudyNotes().length).toBeGreaterThan(0)

    const manualTask = store.createTask({
      title: '需保留的手动任务',
      description: 'clearDemoData 不应删除手动数据',
      courseId: null,
      priority: 'high',
      kind: 'other',
      dueAt: '2030-07-01T12:00:00.000Z',
      reminderOffsets: [180]
    })

    const removed = store.clearDemoData()
    expect(removed).toEqual({ courses: demoCourseCount, tasks: demoTaskCount })
    expect(store.hasDemoData()).toBe(false)
    expect(store.listCourses()).toHaveLength(0)
    expect(store.listStudyNotes()).toHaveLength(0)
    expect(store.listTasks().map((task) => task.id)).toEqual([manualTask.id])

    // Clearing again is a safe no-op that preserves manual data.
    expect(store.clearDemoData()).toEqual({ courses: 0, tasks: 0 })
    expect(store.listTasks().map((task) => task.id)).toEqual([manualTask.id])
  })
})

describe('TaskDetail distilled helpers', () => {
  const mkRule = (offsetMinutes: number, enabled = true): ReminderRule => ({
    id: `r-${offsetMinutes}`,
    taskId: 't-1',
    offsetMinutes,
    enabled,
    createdAt: '2026-11-01T00:00:00.000Z'
  })

  it('filters auto-generated Chaoxing placeholder descriptions while preserving real notes', () => {
    expect(isPlaceholderTaskDescription('')).toBe(true)
    expect(isPlaceholderTaskDescription('   ')).toBe(true)
    expect(isPlaceholderTaskDescription('学习通作业 · 截止 11-01 15:02')).toBe(true)
    expect(isPlaceholderTaskDescription('学习通考试 · 截止 12-10 09:00')).toBe(true)
    expect(isPlaceholderTaskDescription('请提交 PDF 版本实验报告并附源码')).toBe(false)
  })

  it('computes Option C inline reminder line for upcoming tasks and hides it for overdue/settled tasks', () => {
    const now = new Date('2026-12-02T12:00:00+08:00')
    const upcomingDue = new Date('2026-12-04T20:00:00+08:00').toISOString()

    // Upcoming with 3d (already passed), 1d (next -> tomorrow 20:00), 3h, 1h
    const scheduled = getTaskDetailReminderLine(
      {
        status: 'todo',
        platformStatusKind: 'not_submitted',
        dueAt: upcomingDue,
        reminders: [mkRule(4320), mkRule(1440), mkRule(180), mkRule(60)]
      },
      now
    )
    expect(scheduled).not.toBeNull()
    expect(scheduled?.kind).toBe('scheduled')
    expect(scheduled?.label).toBe('下次提醒：明天 20:00（共 4 个）')
    expect(scheduled?.upcomingCount).toBe(3)

    // No enabled reminders
    const off = getTaskDetailReminderLine(
      {
        status: 'todo',
        platformStatusKind: 'not_submitted',
        dueAt: upcomingDue,
        reminders: [mkRule(60, false)]
      },
      now
    )
    expect(off?.kind).toBe('off')
    expect(off?.actionLabel).toBe('开启')

    // All reminder nodes already fired before deadline
    const soonDue = new Date('2026-12-02T12:25:00+08:00').toISOString()
    const exhausted = getTaskDetailReminderLine(
      {
        status: 'todo',
        platformStatusKind: 'not_submitted',
        dueAt: soonDue,
        reminders: [mkRule(60)]
      },
      now
    )
    expect(exhausted?.kind).toBe('exhausted')

    // Overdue task -> hidden (null)
    expect(
      getTaskDetailReminderLine(
        {
          status: 'todo',
          platformStatusKind: 'not_submitted',
          dueAt: new Date('2026-11-01T15:02:00+08:00').toISOString(),
          reminders: [mkRule(1440)]
        },
        now
      )
    ).toBeNull()

    // Already submitted / pending review -> hidden (null)
    expect(
      getTaskDetailReminderLine(
        {
          status: 'todo',
          platformStatusKind: 'pending_review',
          dueAt: upcomingDue,
          reminders: [mkRule(1440)]
        },
        now
      )
    ).toBeNull()
  })
})
