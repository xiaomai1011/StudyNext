import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PERSONAL_BACKUP_FORMAT, parsePersonalBackupJson } from '../../src/shared/backup'
import type { TaskUpsertInput } from '../../src/shared/types'
import { StudyNextStore } from '../../src/main/storage/store'

const tempDirs: string[] = []

function createTempStore(): StudyNextStore {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-backup-test-'))
  tempDirs.push(dir)
  return new StudyNextStore(join(dir, 'studynext.sqlite'))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('personal data backup export & non-destructive merge import', () => {
  it('exports notes, manual tasks, archived overdue platform externalIds, and portable settings without secrets or demo notes', () => {
    const store = createTempStore()
    try {
      const { course } = store.upsertProviderCourse({
        externalId: 'cx-course-101',
        name: '操作系统',
        teacher: '林老师',
        semester: '2026秋',
        sourceUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=101'
      })

      store.createStudyNote({
        courseId: course.id,
        title: '虚拟内存页表笔记',
        content: '多级页表 + TLB 命中率分析',
        kind: 'lecture',
        tags: ['期末重点'],
        pinned: true,
        reviewState: 'to_review'
      })

      store.createTask({
        title: '手写实验报告草稿',
        description: '整理实验三数据图',
        courseId: course.id,
        priority: 'high',
        kind: 'homework',
        status: 'todo',
        dueAt: '2026-12-20T12:00:00.000Z',
        reminderOffsets: [60, 1440]
      })

      const overduePlatform = store.createTask(
        {
          title: '第一章旧作业',
          description: '已过期未交',
          courseId: course.id,
          priority: 'medium',
          kind: 'homework',
          status: 'todo',
          dueAt: '2026-01-10T12:00:00.000Z',
          reminderOffsets: []
        },
        {
          source: 'chaoxing',
          externalId: 'cx-work-overdue-1',
          submissionClosed: true
        }
      )
      store.setTaskArchived(overduePlatform.id, true)

      store.updateSettings({
        theme: 'dark',
        uiZoom: 1.1,
        trustedSsoDomains: ['sso.secret-university.edu.cn'],
        scheduleAdjustments: [
          {
            id: 'adj-holiday-1',
            date: '2026-10-01',
            kind: 'holiday',
            label: '国庆放假'
          }
        ]
      })

      const exported = store.exportPersonalBackup('0.5.0')
      const json = JSON.stringify(exported)

      expect(exported.format).toBe(PERSONAL_BACKUP_FORMAT)
      expect(exported.notes).toHaveLength(1)
      expect(exported.notes[0]?.courseExternalId).toBe('cx-course-101')
      expect(exported.manualTasks).toHaveLength(1)
      expect(exported.archivedPlatformTaskExternalIds).toEqual(['cx-work-overdue-1'])
      expect(exported.settings.theme).toBe('dark')
      expect(exported.settings.scheduleAdjustments).toHaveLength(1)
      // Must never leak machine-specific SSO allowlist or secrets
      expect(json).not.toContain('sso.secret-university.edu.cn')
      expect(json).not.toContain('cookie')
      expect(json).not.toContain('password')
    } finally {
      store.close()
    }
  })

  it('restores same-title, same-deadline manual tasks in different courses without duplicates', () => {
    const source = createTempStore()
    const target = createTempStore()
    const task: TaskUpsertInput = {
      title: 'Weekly report',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2026-12-28T10:00:00.000Z',
      reminderOffsets: []
    }
    try {
      const targetCourseIds = ['Biology', 'Chemistry'].map((name) => {
        const srcCourse = source.createImportedCourse(name)
        source.createTask({ ...task, courseId: srcCourse.id })
        return target.createImportedCourse(name).id
      })
      const backup = JSON.stringify(source.exportPersonalBackup('0.5.0'))
      expect(target.importPersonalBackup(backup)).toMatchObject({
        importedTasks: 2,
        skippedTasks: 0
      })
      const restored = target.listTasks()
      expect(restored.map(({ courseId }) => courseId).sort()).toEqual(targetCourseIds.sort())
      expect(target.importPersonalBackup(backup)).toMatchObject({
        importedTasks: 0,
        skippedTasks: 2
      })

      const edited = restored[0]
      if (!edited) throw new Error('Missing restored task')
      target.updateTask(edited.id, {
        ...task,
        title: 'Edited after restore',
        courseId: edited.courseId
      })
      expect(target.importPersonalBackup(backup)).toMatchObject({
        importedTasks: 0,
        skippedTasks: 2
      })
      expect(target.listTasks()).toHaveLength(2)
    } finally {
      source.close()
      target.close()
    }
  })

  it('merges backup into a target store idempotently and restores overdue archive state without faking done', () => {
    const source = createTempStore()
    const target = createTempStore()
    try {
      const { course: srcCourse } = source.upsertProviderCourse({
        externalId: 'cx-course-202',
        name: '计算机网络',
        teacher: '王老师',
        semester: '2026秋',
        sourceUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=101'
      })
      source.createStudyNote({
        courseId: srcCourse.id,
        title: 'TCP 拥塞控制',
        content: '慢启动、拥塞避免、快重传、快恢复',
        kind: 'review',
        tags: ['TCP'],
        pinned: false,
        reviewState: 'mastered'
      })
      source.createTask({
        title: '抓包实验复盘',
        description: 'Wireshark 过滤规则汇总',
        courseId: srcCourse.id,
        priority: 'medium',
        kind: 'other',
        status: 'todo',
        dueAt: '2026-12-28T10:00:00.000Z',
        reminderOffsets: [120]
      })
      const srcOverdue = source.createTask(
        {
          title: '已关闭旧测验',
          description: '',
          courseId: srcCourse.id,
          priority: 'low',
          kind: 'homework',
          status: 'todo',
          dueAt: '2026-02-01T12:00:00.000Z',
          reminderOffsets: []
        },
        {
          source: 'chaoxing',
          externalId: 'cx-work-closed-99',
          submissionClosed: true
        }
      )
      source.setTaskArchived(srcOverdue.id, true)
      source.updateSettings({
        theme: 'light',
        autoCheckUpdates: false,
        scheduleAdjustments: [
          {
            id: 'adj-swap-1',
            date: '2026-10-10',
            kind: 'swap',
            sourceWeekday: 5,
            label: '补周五课'
          }
        ]
      })

      const rawJson = JSON.stringify(source.exportPersonalBackup('0.5.0'))

      // Prepare target with same synced course & platform task (not yet archived) + existing adjustment
      const { course: dstCourse } = target.upsertProviderCourse({
        externalId: 'cx-course-202',
        name: '计算机网络',
        teacher: '王老师',
        semester: '2026秋',
        sourceUrl: 'https://mooc1.chaoxing.com/mycourse/studentstudy?courseId=101'
      })
      const dstOverdue = target.createTask(
        {
          title: '已关闭旧测验',
          description: '',
          courseId: dstCourse.id,
          priority: 'low',
          kind: 'homework',
          status: 'todo',
          dueAt: '2026-02-01T12:00:00.000Z',
          reminderOffsets: []
        },
        {
          source: 'chaoxing',
          externalId: 'cx-work-closed-99',
          submissionClosed: true
        }
      )
      target.updateSettings({
        scheduleAdjustments: [
          {
            id: 'adj-existing-1',
            date: '2026-09-20',
            kind: 'holiday',
            label: '中秋放假'
          }
        ]
      })

      const first = target.importPersonalBackup(rawJson)
      expect(first.importedNotes).toBe(1)
      expect(first.importedTasks).toBe(1)
      expect(first.restoredArchives).toBe(1)
      expect(first.mergedAdjustments).toBe(1)
      expect(first.settingsApplied).toBe(true)

      const notes = target.listStudyNotes()
      expect(notes).toHaveLength(1)
      expect(notes[0]?.courseId).toBe(dstCourse.id)

      const updatedPlatform = target.listTasks().find((t) => t.id === dstOverdue.id)
      expect(updatedPlatform?.archivedAt).toBeTruthy()
      expect(updatedPlatform?.status).toBe('todo')

      expect(target.getSettings().scheduleAdjustments).toHaveLength(2)
      expect(target.getSettings().autoCheckUpdates).toBe(false)

      // Importing the exact same backup a second time must be idempotent (0 duplicates)
      const second = target.importPersonalBackup(rawJson)
      expect(second.importedNotes).toBe(0)
      expect(second.skippedNotes).toBe(1)
      expect(second.importedTasks).toBe(0)
      expect(second.skippedTasks).toBe(1)
      expect(second.restoredArchives).toBe(0)
      expect(second.mergedAdjustments).toBe(0)
    } finally {
      source.close()
      target.close()
    }
  })

  it('defaults older v1 backups to checking for updates on startup', () => {
    const store = createTempStore()
    try {
      const backup = store.exportPersonalBackup('0.5.0')
      expect(store.getSettings().autoCheckUpdates).toBe(true)
      const legacy = { ...backup, settings: { ...backup.settings, autoCheckUpdates: undefined } }
      const json = JSON.stringify(legacy)
      expect(parsePersonalBackupJson(json).settings.autoCheckUpdates).toBe(true)
      store.updateSettings({ autoCheckUpdates: false })
      store.importPersonalBackup(json)
      expect(store.getSettings().autoCheckUpdates).toBe(true)
    } finally {
      store.close()
    }
  })

  it('ignores the legacy Agent write permission on import and never exports it', () => {
    const store = createTempStore()
    try {
      const backup = store.exportPersonalBackup('0.6.0')
      const legacy = { ...backup, settings: { ...backup.settings, agentNoteWriteEnabled: true } }
      store.importPersonalBackup(JSON.stringify(legacy))
      expect(store.getSettings().agentNoteWriteEnabled).toBe(false)

      store.updateSettings({ agentNoteWriteEnabled: true })
      expect(store.exportPersonalBackup('0.6.0').settings).not.toHaveProperty(
        'agentNoteWriteEnabled'
      )
      store.importPersonalBackup(
        JSON.stringify({
          ...legacy,
          settings: { ...legacy.settings, agentNoteWriteEnabled: false }
        })
      )
      expect(store.getSettings().agentNoteWriteEnabled).toBe(true)
    } finally {
      store.close()
    }
  })

  it('rejects malformed or unknown-format backup JSON cleanly', () => {
    expect(() => parsePersonalBackupJson('{not valid json')).toThrow(/JSON/)
    expect(() => parsePersonalBackupJson(JSON.stringify({ format: 'wrong-v99' }))).toThrow(
      /格式不匹配/
    )
  })
})
