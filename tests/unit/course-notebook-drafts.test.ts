import { describe, expect, it } from 'vitest'
import {
  createNoteDraftStore,
  draftEqualsNote,
  draftFromNote,
  mergeDraftIntoNote,
  NOTE_CONTENT_MAX_LENGTH,
  overlayDirtyDrafts
} from '../../src/renderer/src/lib/note-drafts'
import { formatCourseNotesExportMarkdown } from '../../src/shared/notes'
import type { Course, StudyNote } from '../../src/shared/types'

const course: Course = {
  id: 'course-1',
  externalId: null,
  name: '数据结构与算法',
  code: 'CS201',
  teacher: '王老师',
  semester: '2026-2027-1',
  category: '专业课',
  color: '#3b82f6',
  favorite: false,
  schedule: [],
  source: 'manual',
  sourceUrl: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z'
}

function note(overrides: Partial<StudyNote> = {}): StudyNote {
  return {
    id: 'note-a',
    courseId: course.id,
    chapterId: null,
    taskId: null,
    examId: null,
    materialId: null,
    title: '笔记 A',
    content: 'A 的旧正文',
    kind: 'lecture',
    tags: ['课堂笔记'],
    pinned: false,
    reviewState: 'none',
    source: 'manual',
    agentManaged: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...overrides
  }
}

function deferredSave() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('CourseNotebook 脏草稿保留与导出叠加', () => {
  it('卸载旧编辑器后，新订阅者能看到在途保存失败并重试', async () => {
    const store = createNoteDraftStore()
    const draft = { ...draftFromNote(note()), content: '离开笔记页后仍保留' }
    const revision = store.record('note-a', course.id, draft)
    const request = deferredSave()
    const unmount = store.subscribe(() => undefined)
    const firstSave = store.save('note-a', revision, () => request.promise)
    unmount()
    const states: Array<boolean | undefined> = []
    const unsubscribe = store.subscribe(() => states.push(store.get('note-a')?.failed))
    expect(store.get('note-a')).toMatchObject({ draft, saving: true })

    const failure = expect(firstSave).rejects.toThrow('保存失败')
    request.reject(new Error('保存失败'))
    await failure
    expect(store.get('note-a')).toMatchObject({ draft, saving: false, failed: true })
    expect(states).toEqual([true])
    await expect(store.save('note-a', revision, async () => undefined)).resolves.toBe(true)
    expect(store.get('note-a')).toBeUndefined()
    unsubscribe()
  })

  it('重挂载后对同一笔记串行提交，最后保存最新编辑', async () => {
    const store = createNoteDraftStore()
    const draft = draftFromNote(note())
    const revision = store.record('note-a', course.id, draft)
    const request = deferredSave()
    const saved: string[] = []
    const first = store.save('note-a', revision, async () => {
      await request.promise
      saved.push(draft.content)
    })
    const latest = { ...draft, content: '新的正文' }
    const nextRevision = store.record('note-a', course.id, latest)
    const second = store.save('note-a', nextRevision, async () => {
      saved.push(latest.content)
    })
    expect(saved).toEqual([])
    request.resolve()
    await expect(first).resolves.toBe(false)
    await expect(second).resolves.toBe(true)
    expect(saved).toEqual([draft.content, latest.content])
  })

  it('超长草稿不会调用写入接口，删减至上限后可保存', async () => {
    const store = createNoteDraftStore()
    const max = '字'.repeat(NOTE_CONTENT_MAX_LENGTH)
    const draft = { ...draftFromNote(note()), content: max + '字' }
    let writes = 0
    const write = async (): Promise<void> => {
      writes += 1
    }
    const revision = store.record('note-a', course.id, draft)
    await expect(store.save('note-a', revision, write)).resolves.toBe(false)
    expect(writes).toBe(0)
    expect(store.get('note-a')).toMatchObject({ draft, failed: true })

    const trimmed = store.record('note-a', course.id, { ...draft, content: max })
    await expect(store.save('note-a', trimmed, write)).resolves.toBe(true)
    expect(writes).toBe(1)
  })

  it('自动保存失败后按 noteId 保留脏草稿，切换笔记再切回仍可恢复', () => {
    const store = createNoteDraftStore()
    const noteA = note()
    const noteB = note({ id: 'note-b', title: '笔记 B', content: 'B 的正文' })

    const editedDraft = { ...draftFromNote(noteA), content: 'A 的未保存编辑' }
    const revision = store.record(noteA.id, course.id, editedDraft)

    // 保存失败：最新 revision 标记为失败，草稿必须保留。
    expect(store.markFailed(noteA.id, revision)).toBe(true)

    // 切换到笔记 B：笔记 A 的脏草稿不被清空。
    expect(store.has(noteB.id)).toBe(false)
    const preserved = store.get(noteA.id)
    expect(preserved).toMatchObject({ courseId: course.id, revision, failed: true })
    expect(preserved?.draft.content).toBe('A 的未保存编辑')
    // 恢复的是脏草稿而不是可能过期的快照。
    expect(draftEqualsNote(preserved!.draft, noteA)).toBe(false)
  })

  it('只有对应 revision 保存成功才清除脏草稿，旧的完成回调不会清除更新的编辑', () => {
    const store = createNoteDraftStore()
    const firstDraft = { ...draftFromNote(note()), content: '第一次编辑' }
    const secondDraft = { ...draftFromNote(note()), content: '第二次编辑' }

    const first = store.record('note-a', course.id, firstDraft)
    const second = store.record('note-a', course.id, secondDraft)
    expect(second).toBeGreaterThan(first)

    // 旧 revision 的保存完成回调：不得清除更新的编辑。
    expect(store.acknowledgeSaved('note-a', first)).toBe(false)
    expect(store.get('note-a')?.draft.content).toBe('第二次编辑')
    // 旧 revision 的失败回调同样不得覆盖最新状态。
    expect(store.markFailed('note-a', first)).toBe(false)
    expect(store.get('note-a')?.failed).toBe(false)

    // 最新 revision 保存成功后才清除。
    expect(store.acknowledgeSaved('note-a', second)).toBe(true)
    expect(store.has('note-a')).toBe(false)
    // 已清除后，过期回调不应复活任何状态。
    expect(store.acknowledgeSaved('note-a', second)).toBe(false)
  })

  it('删除笔记时清理对应脏草稿', () => {
    const store = createNoteDraftStore()
    store.record('note-a', course.id, draftFromNote(note()))
    store.record('note-b', course.id, draftFromNote(note({ id: 'note-b' })))

    store.delete('note-a')

    expect(store.has('note-a')).toBe(false)
    expect(store.has('note-b')).toBe(true)
  })

  it('合并草稿时去除标题首尾空格并保留快照的兜底标题', () => {
    const base = note()
    const merged = mergeDraftIntoNote(base, {
      ...draftFromNote(base),
      title: '  新标题  ',
      content: '新正文',
      tags: ['标签']
    })
    expect(merged.title).toBe('新标题')
    expect(merged.content).toBe('新正文')
    expect(merged.tags).toEqual(['标签'])
    expect(merged.id).toBe(base.id)

    const blank = mergeDraftIntoNote(base, { ...draftFromNote(base), title: '   ' })
    expect(blank.title).toBe(base.title)
  })

  it('课程汇总导出叠加未持久化的实时草稿与其它笔记的脏草稿', () => {
    const store = createNoteDraftStore()
    const noteA = note()
    const noteB = note({ id: 'note-b', title: '笔记 B', content: 'B 的旧正文' })

    // 笔记 B 有一次尚未确认写入的脏草稿。
    store.record(noteB.id, course.id, {
      ...draftFromNote(noteB),
      content: 'B 的未保存编辑'
    })
    // 笔记 A 是当前打开的笔记，编辑器里的实时草稿优先。
    const liveDraft = {
      ...draftFromNote(noteA),
      title: 'A 的实时标题',
      content: 'A 的实时正文'
    }

    const snapshot = overlayDirtyDrafts([noteA, noteB], store.entries(), {
      noteId: noteA.id,
      draft: liveDraft
    })
    const markdown = formatCourseNotesExportMarkdown(course, snapshot, { courses: [course] })

    expect(markdown).toContain('A 的实时标题')
    expect(markdown).toContain('A 的实时正文')
    expect(markdown).toContain('B 的未保存编辑')
    expect(markdown).not.toContain('A 的旧正文')
    expect(markdown).not.toContain('B 的旧正文')
    // 未被修改的快照保持原样。
    expect(snapshot.map((item) => item.id)).toEqual(['note-a', 'note-b'])
  })
})
