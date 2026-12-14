import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { searchCommandPalette } from '@shared/command-search'
import {
  formatDraftSummaryLabel,
  formatTaskShareText,
  summarizeHomeworkDraft
} from '@shared/task-state'
import { findTaskClassConflict } from '@shared/today-schedule'
import type { Course, HomeworkSubmissionDraft, ScheduleAdjustment, Task } from '@shared/types'
import { StudyNextStore } from '../../src/main/storage/store'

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
    schedule: [
      {
        id: 'sess-1',
        weekday: 3, // Wednesday
        startTime: '10:00',
        endTime: '11:40',
        location: '教三 302',
        weeks: '1-16'
      }
    ],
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
    title: '第五次实验报告',
    description: '',
    courseId: 'course-1',
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: '2026-10-14T10:30:00', // Wednesday week 6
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
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides
  }
}

function makeDraft(overrides: Partial<HomeworkSubmissionDraft> = {}): HomeworkSubmissionDraft {
  return {
    taskId: 't1',
    answers: [],
    autoSaveCloudDraft: true,
    sourceNoteId: null,
    lastProbedAt: null,
    lastStagedAt: null,
    updatedAt: '2026-10-10T08:00:00.000Z',
    ...overrides
  }
}

describe('Tier 1 UX details — homework draft summaries', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('summarizes empty, text-only, files-only, combined, and staged drafts accurately', () => {
    expect(
      summarizeHomeworkDraft(
        makeDraft({
          answers: [
            {
              questionKey: 'q1',
              questionIndex: 0,
              writeMode: 'replace',
              contentMarkdown: '   \n\t ',
              files: []
            }
          ]
        })
      )
    ).toBeNull()

    const textOnly = summarizeHomeworkDraft(
      makeDraft({
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '已完成复杂度分析',
            files: []
          }
        ]
      })
    )
    expect(textOnly).toMatchObject({ hasText: true, fileCount: 0, lastStagedAt: null })
    expect(formatDraftSummaryLabel(textOnly!)).toBe('已保存到本机')

    const filesOnly = summarizeHomeworkDraft(
      makeDraft({
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '',
            files: [
              { id: 'f1', filePath: '/tmp/a.pdf', name: 'a.pdf', sizeBytes: 1200, exists: true }
            ]
          }
        ]
      })
    )
    expect(filesOnly).toMatchObject({ hasText: false, fileCount: 1 })
    expect(formatDraftSummaryLabel(filesOnly!)).toBe('已保存到本机 · 1 个附件')

    const combined = summarizeHomeworkDraft(
      makeDraft({
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '见附件',
            files: [
              { id: 'f1', filePath: '/tmp/a.pdf', name: 'a.pdf', sizeBytes: 1200, exists: true },
              { id: 'f2', filePath: '/tmp/b.zip', name: 'b.zip', sizeBytes: 2400, exists: true }
            ]
          }
        ]
      })
    )
    expect(formatDraftSummaryLabel(combined!)).toBe('已保存到本机 · 2 个附件')

    const staged = summarizeHomeworkDraft(
      makeDraft({
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '已填入提交区',
            files: []
          }
        ],
        lastStagedAt: '2026-10-10T09:00:00.000Z'
      })
    )
    expect(formatDraftSummaryLabel(staged!)).toBe('已填入官方提交区（未提交）')
  })

  it('lists non-empty SQLite draft summaries and updates when cleared', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-draft-summary-'))
    tempDirs.push(dir)
    const store = new StudyNextStore(join(dir, 'workspace.sqlite'))
    try {
      const taskA = store.createTask({
        title: '实验 A',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-10-15T20:00:00.000Z',
        reminderOffsets: []
      })
      const taskB = store.createTask({
        title: '实验 B',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-10-16T20:00:00.000Z',
        reminderOffsets: []
      })
      const taskEmpty = store.createTask({
        title: '空草稿任务',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-10-17T20:00:00.000Z',
        reminderOffsets: []
      })

      store.saveHomeworkSubmissionDraft(taskA.id, {
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '正文内容',
            files: [
              {
                id: 'file-1',
                filePath: 'C:\\fake\\report.pdf',
                name: 'report.pdf',
                sizeBytes: 2048
              }
            ]
          }
        ],
        autoSaveCloudDraft: true
      })
      store.saveHomeworkSubmissionDraft(taskB.id, {
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '已暂存内容',
            files: []
          }
        ],
        autoSaveCloudDraft: true
      })
      store.markHomeworkDraftTimestamps(taskB.id, { lastStagedAt: '2026-10-16T08:00:00.000Z' })
      store.saveHomeworkSubmissionDraft(taskEmpty.id, {
        answers: [
          {
            questionKey: 'q1',
            questionIndex: 0,
            writeMode: 'replace',
            contentMarkdown: '   ',
            files: []
          }
        ],
        autoSaveCloudDraft: true
      })

      const summaries = store.listHomeworkDraftSummaries()
      expect(Object.keys(summaries).sort()).toEqual([taskA.id, taskB.id].sort())
      expect(summaries[taskA.id]).toMatchObject({
        taskId: taskA.id,
        hasText: true,
        fileCount: 1,
        lastStagedAt: null
      })
      expect(summaries[taskB.id]?.lastStagedAt).toBe('2026-10-16T08:00:00.000Z')
      expect(summaries[taskEmpty.id]).toBeUndefined()

      store.clearHomeworkSubmissionDraft(taskA.id)
      const afterClear = store.listHomeworkDraftSummaries()
      expect(afterClear[taskA.id]).toBeUndefined()
      expect(afterClear[taskB.id]).toBeDefined()
    } finally {
      store.close()
    }
  })
})

describe('Tier 1 UX details — DDL vs class session conflict detection', () => {
  const course = makeCourse()

  it('detects during_class and right_after_class (<= 15m), and ignores > 15m', () => {
    const during = findTaskClassConflict(makeTask({ dueAt: '2026-10-14T10:30:00' }), [course])
    expect(during).toMatchObject({
      kind: 'during_class',
      courseId: course.id,
      courseName: '数据结构',
      startTime: '10:00',
      endTime: '11:40'
    })

    const rightAfter = findTaskClassConflict(makeTask({ dueAt: '2026-10-14T11:55:00' }), [course])
    expect(rightAfter).toMatchObject({
      kind: 'right_after_class',
      courseName: '数据结构',
      startTime: '10:00',
      endTime: '11:40'
    })

    const safe = findTaskClassConflict(makeTask({ dueAt: '2026-10-14T11:56:00' }), [course])
    expect(safe).toBeNull()
  })

  it('respects holiday and makeup schedule adjustments', () => {
    const holiday: ScheduleAdjustment[] = [
      { id: 'adj-1', date: '2026-10-14', kind: 'holiday', label: '运动会停课' }
    ]
    expect(
      findTaskClassConflict(makeTask({ dueAt: '2026-10-14T10:30:00' }), [course], holiday)
    ).toBeNull()

    // Saturday 2026-10-17 normally has no class, but swap follows Wednesday week 6
    const makeup: ScheduleAdjustment[] = [
      {
        id: 'adj-2',
        date: '2026-10-17',
        kind: 'swap',
        label: '周六补周三课',
        sourceWeekday: 3,
        sourceWeek: 6
      }
    ]
    const saturdayTask = makeTask({ dueAt: '2026-10-17T10:20:00' })
    expect(findTaskClassConflict(saturdayTask, [course])).toBeNull()
    expect(findTaskClassConflict(saturdayTask, [course], makeup)).toMatchObject({
      kind: 'during_class',
      courseName: '数据结构'
    })
  })

  it('returns null for completed, archived, or unknown-due tasks', () => {
    expect(
      findTaskClassConflict(makeTask({ status: 'done', platformStatusKind: 'done' }), [course])
    ).toBeNull()
    expect(
      findTaskClassConflict(makeTask({ archivedAt: '2026-10-10T00:00:00.000Z' }), [course])
    ).toBeNull()
    expect(findTaskClassConflict(makeTask({ dueAt: UNKNOWN_DUE_AT }), [course])).toBeNull()
  })
})

describe('Tier 1 UX details — share reminder text & shortcuts command', () => {
  it('formats concise copyable reminder text for tasks with and without course/deadline', () => {
    const withCourse = formatTaskShareText(
      makeTask({ title: '实验五：二叉树遍历', dueAt: '2026-10-14T23:59:00' }),
      '数据结构'
    )
    expect(withCourse).toBe('【数据结构】实验五：二叉树遍历｜截止 10月14日 23:59')

    const noCourseUnknownDue = formatTaskShareText(
      makeTask({ title: '提交组队名单', courseId: null, dueAt: UNKNOWN_DUE_AT }),
      null
    )
    expect(noCourseUnknownDue).toBe('提交组队名单｜截止时间待确认')
  })

  it('exposes open-shortcuts action in command palette search', () => {
    const result = searchCommandPalette({
      query: '快捷键',
      scope: 'all',
      courses: [],
      tasks: [],
      exams: [],
      materials: [],
      notes: [],
      notices: [],
      chapters: []
    })
    expect(
      result.items.some(
        (item) => item.target.kind === 'action' && item.target.actionId === 'open-shortcuts'
      )
    ).toBe(true)
  })
})
