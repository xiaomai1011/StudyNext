import { describe, expect, it } from 'vitest'
import { UNKNOWN_DUE_AT } from '../../src/shared/constants'
import { isDueAtUnknown, toDateTimeLocalValue } from '../../src/shared/domain'
import {
  getTaskEditorDueAt,
  getTaskEditorInitialDueLocal
} from '../../src/renderer/src/lib/task-editor-due'
import {
  overdueTaskFilterSession,
  readTaskFilterSession,
  saveTaskFilterSession
} from '../../src/renderer/src/lib/task-filter-session'

describe('任务截止时间编辑', () => {
  it('隐藏未知截止时间的输入值，未编辑时保留哨兵值', () => {
    expect(getTaskEditorInitialDueLocal(UNKNOWN_DUE_AT)).toBe('')
    const saved = getTaskEditorDueAt(UNKNOWN_DUE_AT, '', false)
    expect(saved).toBe(UNKNOWN_DUE_AT)
    expect(isDueAtUnknown(saved ?? '')).toBe(true)
  })

  it('备注编辑不截断已知截止时间的秒和毫秒', () => {
    const dueAt = '2026-12-11T20:01:37.415Z'
    expect(getTaskEditorDueAt(dueAt, getTaskEditorInitialDueLocal(dueAt), false)).toBe(dueAt)
  })

  it('只在实际编辑后解析新的本地时间，并拒绝空值', () => {
    const target = new Date(2026, 11, 12, 16, 45).toISOString()
    expect(getTaskEditorDueAt(UNKNOWN_DUE_AT, toDateTimeLocalValue(target), true)).toBe(target)
    expect(getTaskEditorDueAt(UNKNOWN_DUE_AT, '', true)).toBeNull()
  })
})

describe('作业筛选会话', () => {
  it('跨页面恢复六个筛选条件，且不同工作区互不污染', () => {
    const filters = {
      status: 'todo',
      deadline: 'overdue',
      courseId: 'course-a',
      priority: 'high',
      sortMode: 'priority',
      source: 'unipus'
    } as const
    saveTaskFilterSession('workspace-a', filters)
    expect(readTaskFilterSession('workspace-a')).toEqual(filters)
    expect(readTaskFilterSession('workspace-b')).toEqual({
      status: 'all',
      deadline: 'all',
      courseId: 'all',
      priority: 'all',
      sortMode: 'due',
      source: 'all'
    })
  })

  it('今天页的逾期跳转不受上一次平台或课程筛选影响', () => {
    const overdue = overdueTaskFilterSession()
    expect(overdue).toEqual({
      ...readTaskFilterSession('workspace-dashboard'),
      status: 'todo',
      deadline: 'overdue'
    })
  })
})
