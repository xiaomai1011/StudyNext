import type { StudyNote, StudyNoteKind, StudyNoteReviewState } from '@shared/types'

export const NOTE_CONTENT_MAX_LENGTH = 100_000

export function isNoteContentTooLong(content: string): boolean {
  return content.length > NOTE_CONTENT_MAX_LENGTH
}

/** 编辑器中的笔记草稿（尚未确认写入数据库）。 */
export interface NoteDraft {
  title: string
  content: string
  kind: StudyNoteKind
  chapterId: string | null
  taskId: string | null
  examId: string | null
  materialId: string | null
  tags: string[]
  pinned: boolean
  reviewState: StudyNoteReviewState
}

/** 未被确认写入的草稿：按 noteId 保存，revision 单调递增。 */
export interface DirtyNoteDraft {
  courseId: string
  draft: NoteDraft
  revision: number
  failed: boolean
  saving: boolean
}

export interface NoteDraftStore {
  /** 记录一次新的编辑，返回该次编辑的 revision（此前所有在途保存都会被视为过期）。 */
  record: (noteId: string, courseId: string, draft: NoteDraft) => number
  get: (noteId: string) => DirtyNoteDraft | undefined
  has: (noteId: string) => boolean
  hasInFlight: (noteId: string) => boolean
  subscribe: (listener: () => void) => () => void
  save: (noteId: string, revision: number, write: () => Promise<unknown>) => Promise<boolean>
  /** 仅当 revision 仍是最新时清除；被更新的编辑覆盖时返回 false。 */
  acknowledgeSaved: (noteId: string, revision: number) => boolean
  /** 仅当 revision 仍是最新时标记保存失败；被更新的编辑覆盖时返回 false。 */
  markFailed: (noteId: string, revision: number) => boolean
  delete: (noteId: string) => void
  entries: () => Array<[string, DirtyNoteDraft]>
}

/**
 * 脏草稿仓库：自动保存失败或仍在途时保留用户编辑，切换笔记/课程后再切回来也不会丢。
 * revision 使用仓库级单调递增计数，保证旧的保存完成回调不会清除更新的编辑。
 */
export function createNoteDraftStore(): NoteDraftStore {
  const entries = new Map<string, DirtyNoteDraft>()
  const writes = new Map<string, Promise<boolean>>()
  const listeners = new Set<() => void>()
  const emit = (): void => listeners.forEach((listener) => listener())
  let latestRevision = 0

  const store: NoteDraftStore = {
    record(noteId, courseId, draft) {
      latestRevision += 1
      entries.set(noteId, {
        courseId,
        draft,
        revision: latestRevision,
        failed: false,
        saving: false
      })
      emit()
      return latestRevision
    },
    get: (noteId) => entries.get(noteId),
    has: (noteId) => entries.has(noteId),
    hasInFlight: (noteId) => writes.has(noteId),
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    async save(noteId, revision, write) {
      const current = entries.get(noteId)
      if (!current || current.revision !== revision || current.saving) return false
      if (isNoteContentTooLong(current.draft.content)) {
        store.markFailed(noteId, revision)
        return false
      }
      entries.set(noteId, { ...current, saving: true, failed: false })
      emit()

      const run = async (): Promise<boolean> => {
        if (entries.get(noteId)?.revision !== revision) return false
        try {
          await write()
          return store.acknowledgeSaved(noteId, revision)
        } catch (error) {
          if (store.markFailed(noteId, revision)) throw error
          return false
        }
      }

      // Across remounts, serialize writes to the same note so older responses cannot
      // overwrite a newer revision in storage.
      const previous = writes.get(noteId)
      const pending = previous ? previous.then(run, run) : run()
      writes.set(noteId, pending)
      try {
        return await pending
      } finally {
        if (writes.get(noteId) === pending) writes.delete(noteId)
      }
    },
    acknowledgeSaved(noteId, revision) {
      const current = entries.get(noteId)
      if (!current || current.revision !== revision) return false
      entries.delete(noteId)
      emit()
      return true
    },
    markFailed(noteId, revision) {
      const current = entries.get(noteId)
      if (!current || current.revision !== revision) return false
      entries.set(noteId, { ...current, failed: true, saving: false })
      emit()
      return true
    },
    delete(noteId) {
      if (entries.delete(noteId)) emit()
    },
    entries: () => [...entries.entries()]
  }
  return store
}

export function draftFromNote(note: StudyNote): NoteDraft {
  return {
    title: note.title,
    content: note.content,
    kind: note.kind,
    chapterId: note.chapterId,
    taskId: note.taskId,
    examId: note.examId,
    materialId: note.materialId,
    tags: [...note.tags],
    pinned: note.pinned,
    reviewState: note.reviewState
  }
}

export function draftEqualsNote(draft: NoteDraft, note: StudyNote): boolean {
  return (
    draft.title.trim() === note.title &&
    draft.content === note.content &&
    draft.kind === note.kind &&
    draft.chapterId === note.chapterId &&
    draft.taskId === note.taskId &&
    draft.examId === note.examId &&
    draft.materialId === note.materialId &&
    draft.pinned === note.pinned &&
    draft.reviewState === note.reviewState &&
    draft.tags.length === note.tags.length &&
    draft.tags.every((tag, idx) => tag === note.tags[idx])
  )
}

/** 把编辑器草稿覆盖到已持久化的笔记快照上（导出、发送到作业提交区等场景共用）。 */
export function mergeDraftIntoNote(note: StudyNote, noteDraft: NoteDraft): StudyNote {
  return {
    ...note,
    title: noteDraft.title.trim() || note.title,
    content: noteDraft.content,
    kind: noteDraft.kind,
    chapterId: noteDraft.chapterId,
    taskId: noteDraft.taskId,
    examId: noteDraft.examId,
    materialId: noteDraft.materialId,
    tags: [...noteDraft.tags],
    pinned: noteDraft.pinned,
    reviewState: noteDraft.reviewState
  }
}

/** 导出汇总时把未持久化的脏草稿（以及当前编辑器草稿）覆盖到笔记快照上。 */
export function overlayDirtyDrafts(
  notes: readonly StudyNote[],
  dirtyDrafts: Iterable<readonly [string, DirtyNoteDraft]>,
  liveDraft?: { noteId: string; draft: NoteDraft } | null
): StudyNote[] {
  const draftByNoteId = new Map<string, NoteDraft>()
  for (const [noteId, entry] of dirtyDrafts) {
    draftByNoteId.set(noteId, entry.draft)
  }
  if (liveDraft) draftByNoteId.set(liveDraft.noteId, liveDraft.draft)
  return notes.map((note) => {
    const noteDraft = draftByNoteId.get(note.id)
    return noteDraft ? mergeDraftIntoNote(note, noteDraft) : note
  })
}
