import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import { searchCommandPalette } from '../../src/shared/command-search'
import {
  buildChapterNoteTemplate,
  buildExamReviewTemplate,
  buildNoticeNoteTemplate,
  buildNoticeTaskDraft,
  buildTaskNoteTemplate,
  filterAndSortStudyNotes,
  formatCourseNotesExportMarkdown,
  formatNoteExportMarkdown,
  sanitizeExportFilename,
  selectDashboardReviewNotes
} from '../../src/shared/notes'
import {
  studyNoteExportSchema,
  studyNotePatchSchema,
  studyNoteUpsertSchema
} from '../../src/shared/validation'
import type { AppNotice, Exam, StudyNote } from '../../src/shared/types'

describe('课程学习笔记存储、校验与领域模板', () => {
  it('allows partial Agent updates until a regular edit claims the note', () => {
    const store = new StudyNextStore(':memory:')
    try {
      const fields = {
        courseId: null,
        title: 'Agent note',
        content: 'original',
        kind: 'review' as const,
        tags: ['keep']
      }
      expect(store.getSettings().agentNoteWriteEnabled).toBe(false)
      store.updateSettings({ agentNoteWriteEnabled: true })
      expect(store.getSettings().agentNoteWriteEnabled).toBe(true)
      const note = store.createAgentStudyNote(fields)
      expect(note).toMatchObject({ agentManaged: true, source: 'manual' })
      expect(store.updateAgentStudyNote(note.id, { pinned: true, content: '' })).toMatchObject({
        agentManaged: true,
        title: 'Agent note',
        revision: 2,
        pinned: true,
        content: '',
        tags: ['keep']
      })
      expect(
        store.updateStudyNote(note.id, { ...fields, title: 'Manual revision' }).agentManaged
      ).toBe(false)
      expect(() => store.updateAgentStudyNote(note.id, { title: 'blocked' })).toThrow(
        expect.objectContaining({
          code: 'AGENT_NOTE_MANUAL_PROTECTED'
        })
      )
      expect(store.getStudyNote(note.id)?.title).toBe('Manual revision')
      expect(() => store.updateAgentStudyNote('missing', { title: 'missing' })).toThrow(
        expect.objectContaining({
          code: 'NOTE_NOT_FOUND'
        })
      )
    } finally {
      store.close()
    }
  })

  it('guards against stale writes across connections and increments revisions for legacy writers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-note-revision-'))
    const file = join(dir, 'notes.sqlite')
    const first = new StudyNextStore(file)
    const second = new StudyNextStore(file)
    try {
      const fields = {
        courseId: null,
        title: 'Initial',
        content: '',
        kind: 'review' as const,
        tags: []
      }
      const created = first.createStudyNote(fields)
      expect(created).toMatchObject({ revision: 1, portableId: created.id })
      const snapshot = second.getStudyNote(created.id)
      expect(snapshot?.revision).toBe(1)
      expect(
        first.updateStudyNote(created.id, { ...fields, title: 'First edit', expectedRevision: 1 })
      ).toMatchObject({ title: 'First edit', revision: 2, portableId: created.id })
      expect(() =>
        second.updateStudyNote(created.id, { ...fields, title: 'Stale edit', expectedRevision: 1 })
      ).toThrow(expect.objectContaining({ code: 'NOTE_CONFLICT' }))
      expect(second.getStudyNote(created.id)).toMatchObject({ revision: 2, title: 'First edit' })
      expect(second.updateStudyNote(created.id, { ...fields, title: 'Legacy edit' })).toMatchObject(
        { title: 'Legacy edit', revision: 3 }
      )
    } finally {
      first.close()
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('validates revisions without treating a revision-only patch as a content update', () => {
    expect(
      studyNoteUpsertSchema.parse({ courseId: null, title: '笔记', expectedRevision: 2 })
        .expectedRevision
    ).toBe(2)
    for (const expectedRevision of [0, 1.5, '2']) {
      expect(studyNotePatchSchema.safeParse({ title: '笔记', expectedRevision }).success).toBe(
        false
      )
    }
    expect(studyNotePatchSchema.safeParse({ expectedRevision: 2 }).success).toBe(false)
    expect(studyNotePatchSchema.safeParse({ expectedRevision: 2, content: '' }).success).toBe(true)
  })

  it('adds agent_managed idempotently without losing older notes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-legacy-note-owner-'))
    const file = join(dir, 'legacy.sqlite')
    try {
      const initial = new StudyNextStore(file)
      const note = initial.createStudyNote({
        courseId: null,
        title: 'Old note',
        content: '',
        tags: [],
        kind: 'review'
      })
      initial.db.exec('ALTER TABLE study_notes DROP COLUMN agent_managed')
      initial.close()
      const ro = new StudyNextStore(file, { readOnly: true })
      try {
        expect(ro.getStudyNote(note.id)?.agentManaged).toBe(false)
      } finally {
        ro.close()
      }
      for (let i = 0; i < 2; i++) {
        const migrated = new StudyNextStore(file)
        try {
          expect(migrated.getStudyNote(note.id)).toMatchObject({
            title: 'Old note',
            agentManaged: false
          })
          expect(
            migrated.db
              .prepare('PRAGMA table_info(study_notes)')
              .all()
              .filter(({ name }) => name === 'agent_managed')
          ).toHaveLength(1)
        } finally {
          migrated.close()
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  it('SQLite 支持笔记增删改查、重启持久化与外键删除保护', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-notes-'))
    const dbFile = join(dir, 'workspace.db')
    try {
      const store = new StudyNextStore(dbFile)
      let createdId = ''
      try {
        store.resetDemoData()
        const demoNotes = store.listStudyNotes()
        expect(demoNotes.length).toBe(3)

        const course = store.listCourses()[0]!
        const chapter = store.listChapters().find((item) => item.courseId === course.id)!
        const task = store.listTasks().find((item) => item.courseId === course.id)!

        const created = store.createStudyNote({
          courseId: course.id,
          chapterId: chapter.id,
          taskId: task.id,
          title: '动态规划状态转移总结',
          content: '## 核心思路\n- [ ] 推导背包问题方程',
          kind: 'review',
          tags: ['算法', '算法', '期中'],
          pinned: true,
          reviewState: 'to_review'
        })
        createdId = created.id
        expect(created.source).toBe('manual')
        expect(created.tags).toEqual(['算法', '期中'])
        expect(created.pinned).toBe(true)
        expect(created.reviewState).toBe('to_review')

        const updated = store.updateStudyNote(created.id, {
          courseId: course.id,
          chapterId: chapter.id,
          taskId: task.id,
          title: '动态规划状态转移总结（已修订）',
          content: '## 核心思路\n- [x] 推导背包问题方程',
          kind: 'review',
          tags: ['算法'],
          pinned: true,
          reviewState: 'mastered'
        })
        expect(updated.title).toBe('动态规划状态转移总结（已修订）')
        expect(updated.reviewState).toBe('mastered')

        // Removing a linked task must NOT delete the user's note (ON DELETE SET NULL).
        store.deleteTask(task.id)
        const afterTaskDelete = store.getStudyNote(created.id)
        expect(afterTaskDelete).not.toBeNull()
        expect(afterTaskDelete?.taskId).toBeNull()

        // clearDemoData deletes demo notes while preserving manual notes.
        store.clearDemoData()
        const remaining = store.listStudyNotes()
        expect(remaining.map((item) => item.id)).toEqual([created.id])
      } finally {
        store.close()
      }

      // Reopen and verify persistence
      const reopened = new StudyNextStore(dbFile)
      try {
        expect(reopened.getStudyNote(createdId)?.title).toBe('动态规划状态转移总结（已修订）')
        reopened.deleteStudyNote(createdId)
        expect(reopened.getStudyNote(createdId)).toBeNull()
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('只读打开缺少 study_notes 表的旧版本数据库时安全降级为空列表', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-legacy-notes-'))
    const dbFile = join(dir, 'legacy.db')
    try {
      const legacy = new DatabaseSync(dbFile)
      legacy.exec(`
        CREATE TABLE courses (id TEXT PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      `)
      legacy.close()

      const roStore = new StudyNextStore(dbFile, { readOnly: true })
      expect(roStore.listStudyNotes()).toEqual([])
      expect(roStore.getStudyNote('any-id')).toBeNull()
      roStore.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Zod 校验拦截非法笔记输入与超限标签', () => {
    expect(
      studyNoteUpsertSchema.safeParse({
        courseId: null,
        title: '   ',
        content: '',
        kind: 'lecture',
        tags: []
      }).success
    ).toBe(false)

    expect(
      studyNoteUpsertSchema.safeParse({
        courseId: null,
        title: '有效标题',
        content: '正文',
        kind: 'review',
        tags: Array.from({ length: 13 }, (_, idx) => `标签${idx}`)
      }).success
    ).toBe(false)

    expect(
      studyNoteExportSchema.safeParse({
        suggestedName: '复习提纲',
        content: '# 复习提纲'
      }).success
    ).toBe(true)
  })

  it('章节/作业/考试/通知模板与通知转任务解析符合真实学习场景', () => {
    const store = new StudyNextStore(':memory:')
    try {
      store.resetDemoData()
      const course = store.listCourses()[0]!
      const chapter = store.listChapters().find((item) => item.courseId === course.id)!
      const points = store.listStudyPoints().filter((pt) => pt.chapterId === chapter.id)
      const task = store.listTasks().find((item) => item.courseId === course.id)!

      const chapterTpl = buildChapterNoteTemplate(course, chapter, points)
      expect(chapterTpl.chapterId).toBe(chapter.id)
      expect(chapterTpl.content).toContain(chapter.title)
      expect(chapterTpl.content).toContain('- [')

      const draftTpl = buildTaskNoteTemplate(task, course)
      expect(draftTpl.kind).toBe('draft')
      expect(draftTpl.taskId).toBe(task.id)
      expect(draftTpl.content).toContain('提交前自查')

      const gradedTask = {
        ...task,
        score: '88',
        fullScore: '100',
        teacherFeedback: '边界条件处理不完整，注意负权环场景。'
      }
      const mistakeTpl = buildTaskNoteTemplate(gradedTask, course)
      expect(mistakeTpl.kind).toBe('mistake')
      expect(mistakeTpl.reviewState).toBe('to_review')
      expect(mistakeTpl.content).toContain('边界条件处理不完整')
      expect(mistakeTpl.content).toContain('88 / 100')

      const exam: Exam = {
        id: 'exam-1',
        externalId: 'exam:1',
        title: '数据结构期末考试',
        courseName: course.name,
        startAt: '2026-12-20T09:00:00+08:00',
        endAt: '2026-12-20T11:00:00+08:00',
        durationMinutes: 120,
        examStatus: '待考',
        answerStatus: '未作答',
        score: null,
        mode: '线下闭卷',
        sourceUrl: null,
        source: 'chaoxing',
        updatedAt: '2026-11-26T00:00:00.000Z'
      }
      const examTpl = buildExamReviewTemplate(exam, course, store.listChapters())
      expect(examTpl.kind).toBe('review')
      expect(examTpl.pinned).toBe(true)
      expect(examTpl.reviewState).toBe('to_review')
      expect(examTpl.content).toContain('- [ ] 第 1 章')

      const notice: AppNotice = {
        id: 'notice-1',
        title: '关于 12月5日 提交课程实验报告的通知',
        body: '请大家在 12月5日 前将实验四代码与报告打包提交。',
        category: 'course',
        publishedAt: '2026-11-26T08:00:00+08:00',
        isDemo: false,
        sender: '王老师',
        courseName: course.name
      }
      const taskDraft = buildNoticeTaskDraft(notice, course, new Date('2026-11-26T10:00:00+08:00'))
      expect(taskDraft.kind).toBe('homework')
      expect(taskDraft.priority).toBe('high')
      expect(taskDraft.courseId).toBe(course.id)
      expect(new Date(taskDraft.dueAt).getMonth() + 1).toBe(12)
      expect(new Date(taskDraft.dueAt).getDate()).toBe(5)

      const noticeNote = buildNoticeNoteTemplate(notice, course)
      expect(noticeNote.courseId).toBe(course.id)
      expect(noticeNote.content).toContain('实验四代码与报告')
    } finally {
      store.close()
    }
  })

  it('筛选排序、导出格式化、文件名清洗与命令面板笔记搜索正常工作', () => {
    const store = new StudyNextStore(':memory:')
    try {
      store.resetDemoData()
      const courses = store.listCourses()
      const chapters = store.listChapters()
      const tasks = store.listTasks()
      const notes = store.listStudyNotes()

      const reviewPick = selectDashboardReviewNotes(notes, 4)
      expect(reviewPick.toReviewCount).toBe(2)
      expect(reviewPick.items.length).toBe(2)

      const filtered = filterAndSortStudyNotes(notes, { query: 'Dijkstra' })
      expect(filtered).toHaveLength(1)
      expect(filtered[0]?.title).toContain('最短路径')

      const exportedSingle = formatNoteExportMarkdown(filtered[0] as StudyNote, {
        courses,
        chapters,
        tasks
      })
      expect(exportedSingle).toContain('title: "最短路径算法对比与实验草稿"')
      expect(exportedSingle).toContain('course: "数据结构与算法"')

      const exportedCourse = formatCourseNotesExportMarkdown(courses[0]!, notes, {
        courses,
        chapters,
        tasks
      })
      expect(exportedCourse).toContain('# 数据结构与算法 · 课程学习笔记汇总')
      expect(sanitizeExportFilename('实验三: 图/路径?*.md')).toBe('实验三- 图-路径-.md')

      const palette = searchCommandPalette({
        query: '公式纸',
        scope: 'all',
        courses,
        tasks,
        exams: [],
        materials: [],
        notes,
        notices: [],
        chapters,
        availableActions: { 'create-note': true }
      })
      expect(palette.countsByScope.note).toBe(1)
      expect(palette.items.some((item) => item.target.kind === 'note')).toBe(true)
    } finally {
      store.close()
    }
  })
})
