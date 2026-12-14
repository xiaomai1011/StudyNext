import { describe, expect, it } from 'vitest'
import {
  anchorNoteBaseRevision,
  createNoteDraftStore,
  draftEqualsNote,
  draftFromNote,
  forgetNoteBaseRevision,
  isNoteConflictError,
  mergeDraftIntoNote,
  NOTE_CONFLICT_MESSAGE,
  NOTE_CONTENT_MAX_LENGTH,
  noteRevisionPayload,
  overlayDirtyDrafts,
  readNoteBaseRevision,
  resolveConflictDraft,
  shouldReanchorNoteBaseRevision,
  type NoteBaseRevisions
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

describe('CourseNotebook 笔记并发保存冲突（NOTE_CONFLICT）', () => {
  it('常规保存透传基准版本，强制覆盖与无效基准不携带 expectedRevision', () => {
    expect(noteRevisionPayload(3)).toEqual({ expectedRevision: 3 })
    // 用户明确选择「以我的编辑覆盖保存」时不携带，由主进程无条件写入。
    expect(noteRevisionPayload(3, true)).toEqual({})
    // 快照没有 revision（旧数据 / 演示数据）时不携带，避免主进程校验失败。
    expect(noteRevisionPayload(undefined)).toEqual({})
    expect(noteRevisionPayload(0)).toEqual({})
    expect(noteRevisionPayload(1.5)).toEqual({})
    expect(noteRevisionPayload(Number.NaN)).toEqual({})
  })

  it('精确识别主进程抛出的 NOTE_CONFLICT 错误，不误报其它失败', () => {
    const wrapped = new Error(
      "Error invoking remote method 'notes:update': [SN_ERR:NOTE_CONFLICT] 该笔记已被其他操作更新，请先刷新或确认后再保存。"
    )
    expect(isNoteConflictError(wrapped)).toBe(true)
    expect(isNoteConflictError(new Error('[SN_ERR:NOTE_NOT_FOUND] 笔记不存在或已被删除'))).toBe(
      false
    )
    expect(isNoteConflictError(new Error('保存失败'))).toBe(false)
    expect(isNoteConflictError(undefined)).toBe(false)
  })

  it('冲突失败后保留用户草稿，覆盖保存成功后清除脏草稿', async () => {
    const store = createNoteDraftStore()
    const base = note({ revision: 4 })
    const edited = { ...draftFromNote(base), content: '我正在输入的正文' }
    const revision = store.record(base.id, course.id, edited)

    const conflict = new Error('[SN_ERR:NOTE_CONFLICT] 该笔记已被其他操作更新')
    await expect(
      store.save(base.id, revision, async () => {
        throw conflict
      })
    ).rejects.toThrow('NOTE_CONFLICT')

    // 冲突不得丢草稿：按 noteId 保留为 failed，切换笔记后仍可恢复。
    const preserved = store.get(base.id)
    expect(preserved).toMatchObject({ failed: true, saving: false })
    expect(preserved?.draft.content).toBe('我正在输入的正文')
    expect(isNoteConflictError(conflict)).toBe(true)
    expect(NOTE_CONFLICT_MESSAGE).toContain('未覆盖你的编辑')

    // 「以我的编辑覆盖保存」：以脏草稿为准（而不是可能过期的快照），且不带 expectedRevision。
    const forced = resolveConflictDraft(preserved, draftFromNote(base))
    expect(forced?.content).toBe('我正在输入的正文')
    const forcedRevision = store.record(base.id, course.id, forced!)
    const payload = { ...forced!, ...noteRevisionPayload(base.revision, true) }
    expect(payload).not.toHaveProperty('expectedRevision')
    await expect(
      store.save(base.id, forcedRevision, async () => {
        expect(noteRevisionPayload(base.revision, true)).toEqual({})
      })
    ).resolves.toBe(true)
    expect(store.has(base.id)).toBe(false)
  })

  it('冲突后普通重试仍带旧基准版本，强制覆盖才放行', async () => {
    const store = createNoteDraftStore()
    const base = note({ revision: 7 })
    const edited = { ...draftFromNote(base), content: '外部更新后我继续编辑' }
    // 首次编辑已被外部更新打断：草稿登记在仓库中，随后按「重试 / 强制覆盖」两种方式保存。
    store.record(base.id, course.id, edited)
    const sent: Array<number | undefined> = []

    const attempt = async (forceOverwrite: boolean): Promise<boolean> => {
      const current = store.get(base.id)
      const nextDraft = resolveConflictDraft(current, null)
      expect(nextDraft).not.toBeNull()
      const nextRevision = store.record(base.id, course.id, nextDraft!)
      return store.save(base.id, nextRevision, async () => {
        const payload = noteRevisionPayload(base.revision, forceOverwrite)
        sent.push(payload.expectedRevision)
        if (payload.expectedRevision !== undefined) {
          throw new Error('[SN_ERR:NOTE_CONFLICT] 该笔记已被其他操作更新')
        }
      })
    }

    // 普通保存/重试：仍携带旧基准版本 → 继续冲突，草稿保留。
    await expect(attempt(false)).rejects.toThrow('NOTE_CONFLICT')
    expect(sent).toEqual([7])
    expect(store.get(base.id)).toMatchObject({ failed: true })
    expect(store.get(base.id)?.draft.content).toBe('外部更新后我继续编辑')

    // 强制覆盖：不携带 expectedRevision → 写入成功并清除冲突态。
    await expect(attempt(true)).resolves.toBe(true)
    expect(sent).toEqual([7, undefined])
    expect(store.has(base.id)).toBe(false)
  })

  it('「载入最新版本」丢弃脏草稿后，编辑器回到最新快照', () => {
    const store = createNoteDraftStore()
    const stale = note({ revision: 2, content: '旧正文' })
    const latest = note({
      revision: 3,
      content: 'MCP 写入的新正文',
      updatedAt: '2026-11-02T00:00:00.000Z'
    })
    const edited = { ...draftFromNote(stale), content: '我的未保存编辑' }
    const revision = store.record(stale.id, course.id, edited)
    expect(store.markFailed(stale.id, revision)).toBe(true)

    // 用户选择载入最新：清除脏草稿，编辑器草稿取最新快照。
    store.delete(stale.id)
    const reloaded = draftFromNote(latest)
    expect(store.has(stale.id)).toBe(false)
    expect(draftEqualsNote(reloaded, latest)).toBe(true)
    expect(reloaded.content).toBe('MCP 写入的新正文')
  })
})

describe('CourseNotebook 基准版本按 noteId 隔离', () => {
  it('冲突笔记切走再切回不会重锚到最新远端 revision，普通保存仍带旧基准', () => {
    const store = createNoteDraftStore()
    const baseRevisions: NoteBaseRevisions = new Map()
    const stale = note({ revision: 1 })
    anchorNoteBaseRevision(baseRevisions, stale)

    // 用户编辑触发 NOTE_CONFLICT：远端已升到 revision 2，本地保留脏草稿与冲突态。
    const revision = store.record(stale.id, course.id, {
      ...draftFromNote(stale),
      content: '我的未保存编辑'
    })
    expect(store.markFailed(stale.id, revision)).toBe(true)
    const remote = note({ revision: 2, content: '外部写入的新正文' })

    // 切到笔记 B 再切回笔记 A：冲突未解决且仍有未确认草稿 → 禁止重锚。
    const reanchor = shouldReanchorNoteBaseRevision({
      inConflict: true,
      hasUnconfirmedDraft: store.has(stale.id)
    })
    expect(reanchor).toBe(false)
    if (reanchor) anchorNoteBaseRevision(baseRevisions, remote)

    // 基准仍是旧版本：下一次常规保存必须继续被主进程判冲突，绝不静默覆盖外部修改。
    expect(readNoteBaseRevision(baseRevisions, stale.id)).toBe(1)
    expect(noteRevisionPayload(readNoteBaseRevision(baseRevisions, stale.id))).toEqual({
      expectedRevision: 1
    })
  })

  it('存在未确认草稿时切入同样保留原基准；冲突与草稿都清除后才重新锚定', () => {
    const store = createNoteDraftStore()
    const baseRevisions: NoteBaseRevisions = new Map()
    const stale = note({ revision: 3 })
    anchorNoteBaseRevision(baseRevisions, stale)
    store.record(stale.id, course.id, { ...draftFromNote(stale), content: '未确认草稿' })
    const remote = note({ revision: 4 })

    expect(
      shouldReanchorNoteBaseRevision({
        inConflict: false,
        hasUnconfirmedDraft: store.has(stale.id)
      })
    ).toBe(false)
    expect(
      shouldReanchorNoteBaseRevision({
        inConflict: true,
        hasUnconfirmedDraft: false
      })
    ).toBe(false)

    // 用户选择「载入最新版本」：草稿与冲突都清除后，允许重新锚定。
    store.delete(stale.id)
    expect(
      shouldReanchorNoteBaseRevision({
        inConflict: false,
        hasUnconfirmedDraft: store.has(stale.id)
      })
    ).toBe(true)
    anchorNoteBaseRevision(baseRevisions, remote)
    expect(readNoteBaseRevision(baseRevisions, stale.id)).toBe(4)
  })

  it('在途保存完成只更新本篇基准，不会覆盖当前打开的其它笔记', () => {
    const baseRevisions: NoteBaseRevisions = new Map()
    const noteA = note({ revision: 1 })
    const noteB = note({ id: 'note-b', title: '笔记 B', revision: 5 })
    anchorNoteBaseRevision(baseRevisions, noteA)
    anchorNoteBaseRevision(baseRevisions, noteB)

    // 笔记 A 的在途保存完成时用户已切到笔记 B：只更新 A 的基准。
    anchorNoteBaseRevision(baseRevisions, { ...noteA, revision: 2 })

    expect(readNoteBaseRevision(baseRevisions, noteA.id)).toBe(2)
    expect(readNoteBaseRevision(baseRevisions, noteB.id)).toBe(5)
  })

  it('删除笔记后丢弃其基准版本，其它笔记不受影响', () => {
    const baseRevisions: NoteBaseRevisions = new Map()
    const noteA = note({ revision: 1 })
    const noteB = note({ id: 'note-b', revision: 5 })
    anchorNoteBaseRevision(baseRevisions, noteA)
    anchorNoteBaseRevision(baseRevisions, noteB)

    forgetNoteBaseRevision(baseRevisions, noteA.id)

    expect(readNoteBaseRevision(baseRevisions, noteA.id)).toBeUndefined()
    expect(readNoteBaseRevision(baseRevisions, noteB.id)).toBe(5)
  })

  it('冲突态继续打字只登记草稿，不再排队常规保存', async () => {
    const store = createNoteDraftStore()
    const base = note({ revision: 2 })
    let writes = 0
    const first = store.record(base.id, course.id, {
      ...draftFromNote(base),
      content: '第一次编辑'
    })
    await expect(
      store.save(base.id, first, async () => {
        writes += 1
        throw new Error('[SN_ERR:NOTE_CONFLICT] 该笔记已被其他操作更新')
      })
    ).rejects.toThrow('NOTE_CONFLICT')
    expect(store.get(base.id)).toMatchObject({ failed: true, saving: false })

    // 冲突未解决时继续打字：只登记脏草稿保护输入，不排队常规保存。
    const next = store.record(base.id, course.id, {
      ...draftFromNote(base),
      content: '冲突期间继续输入'
    })
    expect(next).toBeGreaterThan(first)
    expect(store.get(base.id)?.draft.content).toBe('冲突期间继续输入')
    // 没有排队保存 → 切走/失焦时不会在后台重复碰 NOTE_CONFLICT。
    expect(store.hasInFlight(base.id)).toBe(false)
    expect(writes).toBe(1)
  })
})
