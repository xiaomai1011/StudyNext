import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PERSONAL_BACKUP_FORMAT,
  parsePersonalBackupJson,
  serializePersonalBackup
} from '../../src/shared/backup'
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

  it('restores original v1 identities and keeps them stable across edits and multiple devices', () => {
    const a = createTempStore()
    const b = createTempStore()
    const c = createTempStore()
    const note = {
      courseId: null,
      title: 'Source note',
      content: 'First draft',
      kind: 'draft' as const,
      tags: []
    }
    const task: TaskUpsertInput = {
      courseId: null,
      title: 'Source task',
      description: '',
      kind: 'homework',
      priority: 'medium',
      dueAt: '2026-12-28T10:00:00.000Z',
      reminderOffsets: []
    }
    try {
      const initialNote = a.createStudyNote(note)
      const initialTask = a.createTask(task)
      const original = a.exportPersonalBackup('0.6.0')
      // Old v1 backups carried only the local id.
      const legacy = JSON.stringify({
        ...original,
        notes: original.notes.map(
          ({
            portableId: _portable,
            chapterExternalId: _chapter,
            taskExternalId: _task,
            examExternalId: _exam,
            materialExternalId: _material,
            ...item
          }) => item
        ),
        manualTasks: original.manualTasks.map(({ portableId: _portableId, ...item }) => item)
      })
      expect(b.importPersonalBackup(legacy)).toMatchObject({ importedNotes: 1, importedTasks: 1 })
      const localNote = b.listStudyNotes()[0]!
      const localTask = b.listTasks()[0]!
      expect(localNote.id).not.toBe(initialNote.id)
      expect(localNote.portableId).toBe(initialNote.id)
      expect(localTask.id).not.toBe(initialTask.id)

      b.updateStudyNote(localNote.id, { ...note, title: 'Edited on B' })
      b.updateTask(localTask.id, { ...task, title: 'Edited on B' })
      const backupB = b.exportPersonalBackup('0.6.0')
      const jsonB = serializePersonalBackup(backupB)
      expect(c.importPersonalBackup(jsonB)).toMatchObject({ importedNotes: 1, importedTasks: 1 })
      expect(c.listStudyNotes()[0]).toMatchObject({
        title: 'Edited on B',
        portableId: initialNote.id
      })
      expect(c.listTasks()[0]?.title).toBe('Edited on B')
      const backupC = c.exportPersonalBackup('0.6.0')
      expect(backupC.manualTasks[0]?.portableId).toBe(backupB.manualTasks[0]?.portableId)

      a.updateStudyNote(initialNote.id, { ...note, content: 'Edited on A' })
      a.updateTask(initialTask.id, { ...task, title: 'Edited on A' })
      const jsonA = serializePersonalBackup(a.exportPersonalBackup('0.6.0'))
      for (const target of [b, c]) {
        const result = target.importPersonalBackup(jsonA)
        expect(result).toMatchObject({
          importedNotes: 0,
          importedTasks: 0,
          skippedNotes: 1,
          skippedTasks: 1
        })
        expect(result.warnings.join(' ')).toContain('同源笔记未覆盖')
        expect(target.listStudyNotes()[0]?.title).toBe('Edited on B')
        expect(target.listTasks()).toHaveLength(1)
      }
      expect(a.importPersonalBackup(serializePersonalBackup(backupC))).toMatchObject({
        importedNotes: 0,
        importedTasks: 0,
        skippedNotes: 1,
        skippedTasks: 1
      })
      expect(a.getStudyNote(initialNote.id)?.content).toBe('Edited on A')
    } finally {
      a.close()
      b.close()
      c.close()
    }
  })

  it('restores course-scoped links and retains notes when related entities are absent', () => {
    const a = createTempStore()
    const b = createTempStore()
    const unsynced = createTempStore()
    const task: TaskUpsertInput = {
      courseId: null,
      title: '作业',
      description: '',
      priority: 'medium',
      kind: 'homework',
      dueAt: '2026-12-28T10:00:00.000Z',
      reminderOffsets: []
    }
    const setup = (store: StudyNextStore) => {
      const { course } = store.upsertProviderCourse({
        externalId: 'course-1',
        name: '算法',
        teacher: '',
        sourceUrl: null
      })
      const { course: otherCourse } = store.upsertProviderCourse({
        externalId: 'course-2',
        name: '数据结构',
        teacher: '',
        sourceUrl: null
      })
      const addChapter = (courseId: string, externalId: string) =>
        store.upsertSnapshotChapter(
          {
            courseId,
            externalId,
            title: externalId,
            sortOrder: 1,
            progress: 0
          },
          'chaoxing'
        ).chapter.id
      addChapter(otherCourse.id, 'chapter-1')
      const chapterId = addChapter(course.id, 'chapter-1')
      const anotherChapterId = addChapter(course.id, 'chapter-2')
      const taskId = store.createTask(
        { ...task, courseId: course.id },
        {
          source: 'chaoxing',
          externalId: 'work-1'
        }
      ).id
      const examId = store.upsertProviderExam({
        externalId: 'exam-1',
        title: '期末',
        courseName: course.name
      }).exam.id
      const providerMaterial = { externalId: 'material-1', name: '讲义', kind: 'file' as const }
      store.replaceProviderMaterials(otherCourse.id, [providerMaterial])
      store.replaceProviderMaterials(course.id, [providerMaterial])
      const materialId = store
        .listMaterials()
        .find((material) => material.courseId === course.id)!.id
      return { courseId: course.id, chapterId, anotherChapterId, taskId, examId, materialId }
    }
    try {
      const { anotherChapterId, ...src } = setup(a)
      const { anotherChapterId: otherTargetChapterId, ...dest } = setup(b)
      const fields = { title: '复习', content: '相同正文', kind: 'review' as const, tags: [] }
      a.createStudyNote({ ...src, ...fields })
      a.createStudyNote({ ...src, ...fields, chapterId: anotherChapterId })
      a.createStudyNote({ ...fields, courseId: null, title: 'a|b', content: 'c' })
      a.createStudyNote({ ...fields, courseId: null, title: 'a', content: 'b|c' })
      const backup = a.exportPersonalBackup('0.6.0')
      expect(backup.notes).toContainEqual(
        expect.objectContaining({
          chapterExternalId: 'chapter-1',
          taskExternalId: 'work-1',
          examExternalId: 'exam-1',
          materialExternalId: 'material-1'
        })
      )
      const raw = serializePersonalBackup(backup)
      expect(b.importPersonalBackup(raw)).toMatchObject({ importedNotes: 4, warnings: [] })
      expect(b.listStudyNotes()).toContainEqual(expect.objectContaining(dest))
      expect(b.listStudyNotes()).toContainEqual(
        expect.objectContaining({ ...dest, chapterId: otherTargetChapterId })
      )
      const missing = unsynced.importPersonalBackup(raw)
      expect(missing.importedNotes).toBe(4)
      expect(missing.warnings.join(' ')).toContain('有 2 条笔记的章节/作业/考试/资料关联尚未')
      expect(unsynced.listStudyNotes().filter((item) => item.title === fields.title)).toEqual(
        Array.from({ length: 2 }, () =>
          expect.objectContaining({
            courseId: null,
            chapterId: null,
            taskId: null,
            examId: null,
            materialId: null,
            content: fields.content
          })
        )
      )
    } finally {
      a.close()
      b.close()
      unsynced.close()
    }
  })

  it('redacts credentials on export and import without changing normal study text', () => {
    const source = createTempStore()
    const target = createTempStore()
    try {
      const academic =
        '密码：定义，手机号：校验，临时账号：示例。\n`ticket=T&password=p&passwd=q&pwd=r&rt=42`'
      source.createStudyNote({
        courseId: null,
        title: '密码：习题',
        content: `${academic}\nCookie: session=fake-cookie`,
        kind: 'review',
        tags: ['rt=42']
      })
      const backup = source.exportPersonalBackup('0.6.0')
      const note = backup.notes[0]!
      expect(note).toMatchObject({
        title: '密码：习题',
        content: `${academic}\nCookie: [REDACTED]`,
        tags: ['rt=42']
      })
      // Import can receive a file created by an older or third-party exporter.
      note.content = `${academic}\nCookie: session=fake-cookie\nu-openid=fake-user`
      target.importPersonalBackup(serializePersonalBackup(backup))
      expect(target.listStudyNotes()[0]?.content).toBe(
        `${academic}\nCookie: [REDACTED]\nu-openid=[REDACTED]`
      )
    } finally {
      source.close()
      target.close()
    }
  })

  it('only serializes restorable exports, enforcing strict schema, item count and UTF-8 byte limits', () => {
    const store = createTempStore()
    try {
      store.createStudyNote({
        courseId: null,
        title: '备份',
        content: '',
        kind: 'lecture',
        tags: []
      })
      const backup = store.exportPersonalBackup('0.6.0')
      const note = backup.notes[0]!
      expect(parsePersonalBackupJson(serializePersonalBackup(backup))).toEqual(backup)
      expect(() => serializePersonalBackup({ ...backup, notes: Array(2001).fill(note) })).toThrow(
        /格式不匹配/
      )
      expect(() =>
        serializePersonalBackup({
          ...backup,
          notes: Array.from({ length: 36 }, () => ({ ...note, content: '课'.repeat(100_000) }))
        })
      ).toThrow(/超过 10 MB/)
      const invalid = { ...backup, notes: [{ ...note, unexpected: true }] }
      expect(() => serializePersonalBackup(invalid)).toThrow(/格式不匹配/)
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
