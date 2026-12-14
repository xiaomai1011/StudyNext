import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type JSX
} from 'react'
import {
  Bold,
  BookMarked,
  Check,
  CheckCircle2,
  CheckSquare,
  Code2,
  Columns2,
  Download,
  Eye,
  FileCode2,
  FileText,
  Folder,
  Heading2,
  ListChecks,
  NotebookPen,
  Pencil,
  Pin,
  Plus,
  Quote,
  Search,
  Sparkles,
  Table2,
  Tag,
  Trash2,
  UploadCloud,
  X
} from 'lucide-react'
import type {
  Chapter,
  Course,
  Exam,
  Material,
  StudyNote,
  StudyNoteKind,
  StudyNoteReviewState,
  StudyNoteUpsertInput,
  Task
} from '@shared/types'
import {
  countMarkdownCheckboxes,
  extractMarkdownPlainText,
  toggleMarkdownCheckbox
} from '@shared/markdown'
import {
  buildCourseReviewOutlineTemplate,
  filterAndSortStudyNotes,
  formatCourseNotesExportMarkdown,
  formatNoteExportMarkdown,
  normalizeStudyNoteTags,
  STUDY_NOTE_KIND_LABEL,
  STUDY_NOTE_REVIEW_LABEL,
  type StudyNoteFilterKind,
  type StudyNoteReviewFilter
} from '@shared/notes'
import { errorMessage, relativeTime } from '../lib/format'
import {
  isNoteContentTooLong,
  NOTE_CONTENT_MAX_LENGTH,
  anchorNoteBaseRevision,
  draftEqualsNote,
  draftFromNote,
  forgetNoteBaseRevision,
  isNoteConflictError,
  mergeDraftIntoNote,
  NOTE_CONFLICT_MESSAGE,
  noteRevisionPayload,
  overlayDirtyDrafts,
  readNoteBaseRevision,
  resolveConflictDraft,
  shouldReanchorNoteBaseRevision,
  type NoteBaseRevisions,
  type NoteDraft,
  type NoteDraftStore
} from '../lib/note-drafts'
import { Button, EmptyState } from '../ui/primitives'
import { ConfirmDialog } from './ConfirmDialog'
import { MarkdownView } from './MarkdownView'
import { isUnclaimedEscape } from './modal-focus'
import type { ToastKind } from './ToastStack'

type EditorMode = 'edit' | 'split' | 'preview'

interface CourseNotebookProps {
  course: Course
  chapters: Chapter[]
  tasks: Task[]
  exams: Exam[]
  materials: Material[]
  notes: StudyNote[]
  dirtyDrafts: NoteDraftStore
  readOnly?: boolean | undefined
  focusNoteId?: string | null | undefined
  onFocusNoteHandled?: (() => void) | undefined
  onCreateNote: (input: StudyNoteUpsertInput) => Promise<StudyNote>
  onUpdateNote: (id: string, input: StudyNoteUpsertInput) => Promise<StudyNote>
  onDeleteNote: (id: string) => Promise<void>
  onExportMarkdown: (suggestedName: string, content: string) => Promise<void>
  onJumpChapter: (chapterId: string) => void
  onJumpTask: (task: Task) => void
  onJumpMaterial: (material: Material) => void
  onSendNoteToHomeworkSubmission?: ((task: Task, note: StudyNote) => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

interface PendingNoteSave {
  noteId: string
  courseId: string
  draft: NoteDraft
  note: StudyNote
  revision: number
}

const SHORT_KIND_LABEL: Record<StudyNoteKind, string> = {
  lecture: '课堂',
  review: '复习',
  draft: '草稿',
  mistake: '批语'
}

const AGENT_MANAGED_TOOLTIP = '由本机 MCP 接口写入；你手动编辑后将转为个人笔记，外部 Agent 不再覆盖'

function isDraftClean(draft: NoteDraft, note: StudyNote | null): boolean {
  return note !== null && draftEqualsNote(draft, note)
}

export function CourseNotebook({
  course,
  chapters,
  tasks,
  exams,
  materials,
  notes,
  dirtyDrafts,
  readOnly = false,
  focusNoteId = null,
  onFocusNoteHandled,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onExportMarkdown,
  onJumpChapter,
  onJumpTask,
  onJumpMaterial,
  onSendNoteToHomeworkSubmission,
  notify
}: CourseNotebookProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<StudyNoteFilterKind>('all')
  const [reviewFilter, setReviewFilter] = useState<StudyNoteReviewFilter>('all')
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(
    () =>
      dirtyDrafts
        .entries()
        .reverse()
        .find(([, entry]) => entry.courseId === course.id)?.[0] ?? null
  )
  const [mode, setMode] = useState<EditorMode>('split')
  const [draft, setDraft] = useState<NoteDraft | null>(null)
  const [savedDraft, setSavedDraft] = useState<NoteDraft | null>(null)
  const [isFocused, setIsFocused] = useState(false)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmDeleteNote, setConfirmDeleteNote] = useState<StudyNote | null>(null)
  const [tagInput, setTagInput] = useState('')
  const [tagInputOpen, setTagInputOpen] = useState(false)
  // 冲突按 noteId 记忆：切换到其它笔记再切回来仍能看到冲突条，直到用户做出选择。
  const [conflictNoteIds, setConflictNoteIds] = useState<readonly string[]>([])
  const conflictIdsRef = useRef<ReadonlySet<string>>(new Set<string>())

  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const autoSaveTimerRef = useRef<number | null>(null)
  const selectedIdRef = useRef<string | null>(null)
  const pendingSaveRef = useRef<PendingNoteSave | null>(null)
  // 各笔记的基准版本：按 noteId 隔离，打开/切入/成功保存/载入最新时重新锚定。
  const baseRevisionsRef = useRef<NoteBaseRevisions>(new Map())
  const isMountedRef = useRef(true)

  const markConflict = useCallback((noteId: string): void => {
    if (conflictIdsRef.current.has(noteId)) return
    const next = new Set(conflictIdsRef.current)
    next.add(noteId)
    conflictIdsRef.current = next
    setConflictNoteIds([...next])
  }, [])

  const clearConflict = useCallback((noteId: string): void => {
    if (!conflictIdsRef.current.has(noteId)) return
    const next = new Set(conflictIdsRef.current)
    next.delete(noteId)
    conflictIdsRef.current = next
    setConflictNoteIds([...next])
  }, [])

  const anchorBaseRevision = useCallback((note: StudyNote | null): void => {
    if (!note) return
    anchorNoteBaseRevision(baseRevisionsRef.current, note)
  }, [])

  useEffect(() => {
    if (!isFocused) return
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (isUnclaimedEscape(event)) setIsFocused(false)
    }
    window.addEventListener('keydown', onEscape)
    return () => window.removeEventListener('keydown', onEscape)
  }, [isFocused])

  const courseNotes = useMemo(
    () => filterAndSortStudyNotes(notes, { courseId: course.id }),
    [course.id, notes]
  )

  const filteredNotes = useMemo(
    () =>
      filterAndSortStudyNotes(courseNotes, {
        kind: kindFilter,
        review: reviewFilter,
        query
      }),
    [courseNotes, kindFilter, query, reviewFilter]
  )

  const toReviewCount = useMemo(
    () => courseNotes.filter((note) => note.reviewState === 'to_review').length,
    [courseNotes]
  )

  const chapterById = useMemo(
    () => new Map(chapters.map((chapter) => [chapter.id, chapter])),
    [chapters]
  )
  const taskById = useMemo(() => new Map(tasks.map((task) => [task.id, task])), [tasks])
  const examById = useMemo(() => new Map(exams.map((exam) => [exam.id, exam])), [exams])
  const materialById = useMemo(
    () => new Map(materials.map((material) => [material.id, material])),
    [materials]
  )

  const activeNote = useMemo(() => {
    if (selectedNoteId) {
      const exact = courseNotes.find((note) => note.id === selectedNoteId)
      if (exact) return exact
    }
    return filteredNotes[0] ?? courseNotes[0] ?? null
  }, [courseNotes, filteredNotes, selectedNoteId])

  const activeNoteId = activeNote?.id ?? null
  const entry = useSyncExternalStore(dirtyDrafts.subscribe, () =>
    activeNoteId === null ? undefined : dirtyDrafts.get(activeNoteId)
  )
  const saveState = entry?.failed
    ? 'error'
    : entry?.saving
      ? 'saving'
      : entry
        ? 'dirty'
        : draft && draft === savedDraft
          ? 'saved'
          : 'idle'
  const hasConflict = activeNoteId !== null && conflictNoteIds.includes(activeNoteId)

  useEffect(() => {
    selectedIdRef.current = activeNoteId
  }, [activeNoteId])

  const persistNote = useCallback(
    async (
      noteId: string,
      courseId: string,
      nextDraft: NoteDraft,
      revision: number,
      options?: { forceOverwrite?: boolean }
    ): Promise<boolean> => {
      if (readOnly) return false
      const title = nextDraft.title.trim() || '未命名笔记'
      const forceOverwrite = options?.forceOverwrite === true
      const revisionPayload = noteRevisionPayload(
        readNoteBaseRevision(baseRevisionsRef.current, noteId),
        forceOverwrite
      )
      const written: { note: StudyNote | null } = { note: null }
      try {
        const saved = await dirtyDrafts.save(noteId, revision, async () => {
          written.note = await onUpdateNote(noteId, {
            courseId,
            chapterId: nextDraft.chapterId,
            taskId: nextDraft.taskId,
            examId: nextDraft.examId,
            materialId: nextDraft.materialId,
            title,
            content: nextDraft.content,
            kind: nextDraft.kind,
            tags: normalizeStudyNoteTags(nextDraft.tags),
            pinned: nextDraft.pinned,
            reviewState: nextDraft.reviewState,
            ...revisionPayload
          })
          return written.note
        })
        const updated = written.note
        if (updated) {
          // 保存成功：只以主进程返回的版本重新锚定本篇笔记的基准，并解除冲突态。
          anchorBaseRevision(updated)
          if (lastSyncedNoteRef.current?.id === noteId && updated.revision !== undefined) {
            lastSyncedNoteRef.current = { ...lastSyncedNoteRef.current, revision: updated.revision }
          }
          clearConflict(noteId)
        }
        if (saved && isMountedRef.current && selectedIdRef.current === noteId) {
          setSavedDraft(nextDraft)
        }
        return saved
      } catch (error) {
        if (isNoteConflictError(error)) {
          // 冲突：脏草稿已保留在 dirtyDrafts 中（failed），绝不丢弃用户正在输入的内容。
          markConflict(noteId)
          if (forceOverwrite) {
            notify('error', '这篇笔记仍在被外部更新，暂时无法覆盖保存；请稍后重试或载入最新版本。')
          }
          return false
        }
        notify('error', errorMessage(error))
        return false
      }
    },
    [anchorBaseRevision, clearConflict, dirtyDrafts, markConflict, notify, onUpdateNote, readOnly]
  )

  const flushPendingSave = useCallback((): void => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    const pending = pendingSaveRef.current
    pendingSaveRef.current = null
    if (!pending || readOnly) return
    if (!dirtyDrafts.hasInFlight(pending.noteId) && draftEqualsNote(pending.draft, pending.note)) {
      dirtyDrafts.acknowledgeSaved(pending.noteId, pending.revision)
      return
    }
    void persistNote(pending.noteId, pending.courseId, pending.draft, pending.revision)
  }, [dirtyDrafts, persistNote, readOnly])

  const flushPendingSaveRef = useRef(flushPendingSave)
  useEffect(() => {
    flushPendingSaveRef.current = flushPendingSave
  }, [flushPendingSave])

  // Reset filters when switching courses
  useEffect(() => {
    flushPendingSaveRef.current()
    setQuery('')
    setKindFilter('all')
    setReviewFilter('all')
    setTagInput('')
    setTagInputOpen(false)
  }, [course.id])

  // Focus a specific note when requested via workflow jump or CommandPalette
  useEffect(() => {
    if (!focusNoteId) return
    flushPendingSaveRef.current()
    setQuery('')
    setKindFilter('all')
    setReviewFilter('all')
    setSelectedNoteId(focusNoteId)
    onFocusNoteHandled?.()
  }, [focusNoteId, onFocusNoteHandled])

  // Sync draft only when activeNote identity changes (never overwrite live edits on autosave)
  const activeNoteRef = useRef(activeNote)
  activeNoteRef.current = activeNote
  const lastSyncedNoteRef = useRef<StudyNote | null>(null)
  useEffect(() => {
    const current = activeNoteRef.current
    if (pendingSaveRef.current && pendingSaveRef.current.noteId !== activeNoteId) {
      flushPendingSaveRef.current()
    }
    lastSyncedNoteRef.current = current
    // 冲突未解决或仍有未确认草稿时保留原基准版本：绝不重锚到最新远端 revision，
    // 否则下一次自动保存会带着最新 revision 静默覆盖外部修改。
    if (
      current &&
      shouldReanchorNoteBaseRevision({
        inConflict: conflictIdsRef.current.has(current.id),
        hasUnconfirmedDraft: dirtyDrafts.has(current.id)
      })
    ) {
      anchorBaseRevision(current)
    }
    if (!current) {
      setDraft(null)
      return
    }
    setTagInput('')
    setTagInputOpen(false)
    // 未确认写入的草稿优先于数据库快照，切回时恢复编辑。
    setDraft(dirtyDrafts.get(current.id)?.draft ?? draftFromNote(current))
  }, [activeNoteId, anchorBaseRevision, dirtyDrafts])

  // Adopt newer snapshots of the open note (e.g. writes coming from the local MCP interface)
  // while never clobbering local typing or an in-flight save.
  useEffect(() => {
    const current = activeNote
    const synced = lastSyncedNoteRef.current
    if (!current || !synced || synced.id !== current.id) return
    if (synced.updatedAt === current.updatedAt) return
    if (pendingSaveRef.current) return
    // 冲突未解决前不重新锚定基准版本，否则会把外部更新当成自己的基准而静默覆盖。
    if (conflictIdsRef.current.has(current.id)) return
    // 存在未确认写入的草稿时，绝不能用外部快照覆盖用户编辑。
    if (dirtyDrafts.has(current.id)) return
    if (saveState === 'dirty' || saveState === 'saving') return
    if (draft && draftEqualsNote(draft, current)) {
      // Draft already matches the newest snapshot (e.g. right after our own save): only re-anchor.
      lastSyncedNoteRef.current = current
      anchorBaseRevision(current)
      return
    }
    if (draft && !isDraftClean(draft, synced)) return
    lastSyncedNoteRef.current = current
    anchorBaseRevision(current)
    setDraft(draftFromNote(current))
  }, [activeNote, anchorBaseRevision, dirtyDrafts, draft, saveState])

  // Flush pending autosave on window close and component unmount
  useEffect(() => {
    isMountedRef.current = true
    const flushLatest = (): void => {
      flushPendingSaveRef.current()
    }
    window.addEventListener('beforeunload', flushLatest)
    return () => {
      isMountedRef.current = false
      window.removeEventListener('beforeunload', flushLatest)
      flushLatest()
    }
  }, [])

  const scheduleAutoSave = useCallback(
    (note: StudyNote, nextDraft: NoteDraft, revision: number) => {
      if (readOnly) return
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
      }
      const targetCourseId = note.courseId ?? course.id
      pendingSaveRef.current = {
        noteId: note.id,
        courseId: targetCourseId,
        draft: nextDraft,
        note,
        revision
      }
      autoSaveTimerRef.current = window.setTimeout(() => {
        autoSaveTimerRef.current = null
        const pending = pendingSaveRef.current
        if (!pending || pending.noteId !== note.id) return
        pendingSaveRef.current = null
        // 脏草稿保留在 dirtyDrafts 中，直到对应 revision 的保存成功。
        void persistNote(pending.noteId, pending.courseId, pending.draft, pending.revision)
      }, 650)
    },
    [course.id, persistNote, readOnly]
  )

  const patchDraft = useCallback(
    (patch: Partial<NoteDraft>, immediate = false): void => {
      if (!activeNote || !draft || readOnly) return
      const next: NoteDraft = { ...draft, ...patch }
      setDraft(next)
      const targetCourseId = activeNote.courseId ?? course.id
      const revision = dirtyDrafts.record(activeNote.id, targetCourseId, next)
      if (conflictIdsRef.current.has(activeNote.id)) {
        // 冲突未解决：保留用户输入并取消排队保存，不在后台重复碰 NOTE_CONFLICT；
        // 等待用户显式选择「以我的编辑覆盖保存」或「载入最新版本」。
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current)
          autoSaveTimerRef.current = null
        }
        if (pendingSaveRef.current?.noteId === activeNote.id) pendingSaveRef.current = null
        return
      }
      if (immediate) {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current)
          autoSaveTimerRef.current = null
        }
        pendingSaveRef.current = null
        void persistNote(activeNote.id, targetCourseId, next, revision)
      } else {
        scheduleAutoSave(activeNote, next, revision)
      }
    },
    [activeNote, course.id, dirtyDrafts, draft, persistNote, readOnly, scheduleAutoSave]
  )

  const selectNote = (noteId: string): void => {
    if (noteId === activeNote?.id) return
    flushPendingSave()
    setSelectedNoteId(noteId)
  }

  const handleCreateQuickNote = async (preset: 'lecture' | 'review' | 'draft'): Promise<void> => {
    if (creating || readOnly) return
    flushPendingSave()
    setCreating(true)
    try {
      let input: StudyNoteUpsertInput
      if (preset === 'review') {
        input = buildCourseReviewOutlineTemplate(course, chapters, tasks)
      } else if (preset === 'draft') {
        input = {
          courseId: course.id,
          title: `${course.name} · 作业草稿`,
          content: [
            `# ${course.name} · 作业草稿`,
            '',
            '## 思路整理',
            '',
            '- ',
            '',
            '## 提交前自查',
            '',
            '- [ ] 核对题目要求与格式',
            '- [ ] 检查附件完整并在学习通提交'
          ].join('\n'),
          kind: 'draft',
          tags: ['作业草稿'],
          pinned: false,
          reviewState: 'none'
        }
      } else {
        const nowLabel = new Intl.DateTimeFormat('zh-CN', {
          month: 'numeric',
          day: 'numeric'
        }).format(new Date())
        input = {
          courseId: course.id,
          title: `${nowLabel} 课堂笔记`,
          content: [
            `# ${course.name} · ${nowLabel} 课堂笔记`,
            '',
            '## 核心要点',
            '',
            '- ',
            '',
            '## 待复习问题',
            '',
            '- [ ] '
          ].join('\n'),
          kind: 'lecture',
          tags: ['课堂笔记'],
          pinned: false,
          reviewState: 'none'
        }
      }
      if (isNoteContentTooLong(input.content)) {
        notify('error', '生成的笔记正文超过 100,000 字。请新建空白笔记，分篇整理课程内容。')
        return
      }
      const created = await onCreateNote(input)
      setKindFilter('all')
      setReviewFilter('all')
      setQuery('')
      setSelectedNoteId(created.id)
      setMode('split')
      window.setTimeout(() => textareaRef.current?.focus(), 40)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setCreating(false)
    }
  }

  const handleConfirmDelete = async (): Promise<void> => {
    if (!confirmDeleteNote || deleting) return
    setDeleting(true)
    try {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      if (pendingSaveRef.current?.noteId === confirmDeleteNote.id) {
        pendingSaveRef.current = null
      }
      dirtyDrafts.delete(confirmDeleteNote.id)
      forgetNoteBaseRevision(baseRevisionsRef.current, confirmDeleteNote.id)
      clearConflict(confirmDeleteNote.id)
      await onDeleteNote(confirmDeleteNote.id)
      setConfirmDeleteNote(null)
      setSelectedNoteId(null)
      setDraft(null)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const handleToggleCheckbox = useCallback(
    (lineIndex: number): void => {
      if (!activeNote || !draft || readOnly) return
      const updated = toggleMarkdownCheckbox(draft.content, lineIndex)
      if (updated === draft.content) return
      patchDraft({ content: updated }, true)
    },
    [activeNote, draft, patchDraft, readOnly]
  )

  const insertSnippet = (prefix: string, suffix = '', placeholder = ''): void => {
    if (!draft || readOnly) return
    const el = textareaRef.current
    if (!el) {
      patchDraft({
        content: `${draft.content}${draft.content ? '\n' : ''}${prefix}${placeholder}${suffix}`
      })
      return
    }
    const start = el.selectionStart
    const end = el.selectionEnd
    const selected = draft.content.slice(start, end) || placeholder
    const nextContent =
      draft.content.slice(0, start) + prefix + selected + suffix + draft.content.slice(end)
    patchDraft({ content: nextContent })
    window.requestAnimationFrame(() => {
      el.focus()
      const cursorStart = start + prefix.length
      el.setSelectionRange(cursorStart, cursorStart + selected.length)
    })
  }

  const handleInsertCourseContext = (): void => {
    if (!draft || readOnly) return
    const linkedChapter = draft.chapterId ? chapterById.get(draft.chapterId) : null
    const linkedTask = draft.taskId ? taskById.get(draft.taskId) : null
    const snippetLines: string[] = []
    if (linkedChapter) {
      snippetLines.push(`## ${linkedChapter.title}`)
      if (linkedChapter.sections.length > 0) {
        for (const section of linkedChapter.sections) {
          const label = `${section.number ? `${section.number} ` : ''}${section.title}`.trim()
          snippetLines.push(`- [${section.completed ? 'x' : ' '}] ${label}`)
        }
      } else {
        snippetLines.push('- [ ] 整理本章关键概念')
      }
    } else if (linkedTask) {
      snippetLines.push(`## 关联作业：${linkedTask.title}`)
      if (linkedTask.description.trim()) snippetLines.push(`> ${linkedTask.description.trim()}`)
      if (linkedTask.teacherFeedback?.trim()) {
        snippetLines.push(`> 教师批语：${linkedTask.teacherFeedback.trim()}`)
      }
    } else if (chapters.length > 0) {
      snippetLines.push(`## ${course.name} 章节目录`)
      for (const chapter of chapters) {
        snippetLines.push(`- [ ] ${chapter.title}`)
      }
    } else {
      notify('info', '当前课程暂无可插入的章节或作业上下文')
      return
    }
    const block = `\n${snippetLines.join('\n')}\n`
    insertSnippet(block)
  }

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (activeNote && draft && !readOnly) {
        if (autoSaveTimerRef.current !== null) {
          window.clearTimeout(autoSaveTimerRef.current)
          autoSaveTimerRef.current = null
        }
        pendingSaveRef.current = null
        const targetCourseId = activeNote.courseId ?? course.id
        const revision = dirtyDrafts.record(activeNote.id, targetCourseId, draft)
        void persistNote(activeNote.id, targetCourseId, draft, revision)
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
      event.preventDefault()
      insertSnippet('**', '**', '重点内容')
      return
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault()
      insertSnippet('  ')
    }
  }

  const handleAddTag = (): void => {
    if (!draft || readOnly) return
    const cleaned = tagInput.trim()
    if (!cleaned) {
      setTagInputOpen(false)
      return
    }
    const nextTags = normalizeStudyNoteTags([...draft.tags, cleaned])
    setTagInput('')
    setTagInputOpen(false)
    patchDraft({ tags: nextTags }, true)
  }

  const handleRemoveTag = (target: string): void => {
    if (!draft || readOnly) return
    patchDraft({ tags: draft.tags.filter((tag) => tag !== target) }, true)
  }

  const cycleReviewState = (): void => {
    if (!draft || readOnly) return
    const next: StudyNoteReviewState =
      draft.reviewState === 'none'
        ? 'to_review'
        : draft.reviewState === 'to_review'
          ? 'mastered'
          : 'none'
    patchDraft({ reviewState: next }, true)
  }

  const handleRetrySave = (): void => {
    if (readOnly || !activeNote) return
    const preserved = dirtyDrafts.get(activeNote.id)
    const nextDraft = preserved?.draft ?? draft
    if (!nextDraft) return
    const targetCourseId = activeNote.courseId ?? course.id
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    pendingSaveRef.current = null
    const revision = dirtyDrafts.record(activeNote.id, targetCourseId, nextDraft)
    void persistNote(activeNote.id, targetCourseId, nextDraft, revision)
  }

  const cancelPendingSave = useCallback((noteId: string): void => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    if (pendingSaveRef.current?.noteId === noteId) {
      pendingSaveRef.current = null
    }
  }, [])

  /** 「载入最新版本」：丢弃本篇未保存草稿与冲突态，把最新快照重新载入编辑器。 */
  const handleReloadLatest = useCallback((): void => {
    const noteId = activeNoteId
    const latest = activeNoteRef.current
    if (readOnly || !noteId || !latest || latest.id !== noteId) return
    cancelPendingSave(noteId)
    dirtyDrafts.delete(noteId)
    clearConflict(noteId)
    const next = draftFromNote(latest)
    lastSyncedNoteRef.current = latest
    anchorBaseRevision(latest)
    setDraft(next)
    setSavedDraft(next)
    notify('info', '已载入最新版本，这篇笔记的未保存编辑已丢弃。')
  }, [
    activeNoteId,
    anchorBaseRevision,
    cancelPendingSave,
    clearConflict,
    dirtyDrafts,
    notify,
    readOnly
  ])

  /** 「以我的编辑覆盖保存」：用户明确拍板，不携带 expectedRevision 强制写入当前草稿。 */
  const handleForceOverwrite = useCallback(async (): Promise<void> => {
    if (readOnly || !activeNote) return
    const noteId = activeNote.id
    const nextDraft = resolveConflictDraft(dirtyDrafts.get(noteId), draft)
    if (!nextDraft) return
    const targetCourseId = activeNote.courseId ?? course.id
    cancelPendingSave(noteId)
    const revision = dirtyDrafts.record(noteId, targetCourseId, nextDraft)
    const saved = await persistNote(noteId, targetCourseId, nextDraft, revision, {
      forceOverwrite: true
    })
    if (saved) {
      clearConflict(noteId)
      notify('success', '已保存你的编辑')
    }
  }, [
    activeNote,
    cancelPendingSave,
    clearConflict,
    course.id,
    dirtyDrafts,
    draft,
    notify,
    persistNote,
    readOnly
  ])

  const handleExportCurrent = async (): Promise<void> => {
    if (!activeNote || !draft) return
    const merged = mergeDraftIntoNote(activeNote, draft)
    const markdown = formatNoteExportMarkdown(merged, {
      courses: [course],
      chapters,
      tasks,
      exams,
      materials
    })
    await onExportMarkdown(`${course.name}-${merged.title}`, markdown)
  }

  const handleExportCourseCompilation = async (): Promise<void> => {
    // 导出前把编辑器中的实时草稿与其它未持久化的脏草稿覆盖到快照上，避免丢编辑。
    const snapshot = overlayDirtyDrafts(
      courseNotes,
      dirtyDrafts.entries(),
      activeNote && draft ? { noteId: activeNote.id, draft } : null
    )
    const markdown = formatCourseNotesExportMarkdown(course, snapshot, {
      courses: [course],
      chapters,
      tasks,
      exams,
      materials
    })
    await onExportMarkdown(`${course.name}-学习笔记汇总`, markdown)
  }

  // 列表派生数据只依赖笔记快照，不依赖编辑器草稿：输入时不再重算整列 Markdown 摘要与清单。
  const noteListMeta = useMemo(() => {
    const meta = new Map<
      string,
      { checklist: { checked: number; total: number }; preview: string }
    >()
    for (const note of filteredNotes) {
      meta.set(note.id, {
        checklist: countMarkdownCheckboxes(note.content),
        preview: extractMarkdownPlainText(note.content, 68)
      })
    }
    return meta
  }, [filteredNotes])

  const activeChecklist = useMemo(
    () => (draft ? countMarkdownCheckboxes(draft.content) : { checked: 0, total: 0 }),
    [draft]
  )

  const linkedChapter = draft?.chapterId ? (chapterById.get(draft.chapterId) ?? null) : null
  const linkedTask = draft?.taskId ? (taskById.get(draft.taskId) ?? null) : null
  const linkedExam = draft?.examId ? (examById.get(draft.examId) ?? null) : null
  const linkedMaterial = draft?.materialId ? (materialById.get(draft.materialId) ?? null) : null

  return (
    <div className="course-notes-pane">
      {courseNotes.length === 0 ? (
        <div className="nb-empty-stage">
          <EmptyState
            icon={<NotebookPen size={20} />}
            title={`还没有「${course.name}」的学习笔记`}
            description="在课程空间内直接记录课堂笔记、整理作业草稿与教师批语，或一键生成按章节排列的备考复习清单。所有笔记保存在本机 SQLite，并支持 Markdown 导出与 Ctrl+K 全局检索。"
            action={
              readOnly ? undefined : (
                <div className="nb-empty-actions">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={creating}
                    onClick={() => void handleCreateQuickNote('lecture')}
                  >
                    <Plus size={13} /> 新建课堂笔记
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={creating}
                    onClick={() => void handleCreateQuickNote('review')}
                  >
                    <Sparkles size={13} /> 生成复习提纲
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={creating}
                    onClick={() => void handleCreateQuickNote('draft')}
                  >
                    <FileText size={13} /> 新建作业草稿
                  </Button>
                </div>
              )
            }
          />
        </div>
      ) : (
        <div className={`nb-shell notebook-shell${isFocused ? ' is-focused' : ''}`}>
          <aside className="nb-list-pane" aria-label="本课学习笔记列表">
            <div className="nb-list-head">
              <Button
                variant="primary"
                size="sm"
                className="nb-new-btn"
                disabled={creating || readOnly}
                title={readOnly ? '只读历史工作区不能新建笔记' : '新建学习笔记'}
                onClick={() => void handleCreateQuickNote('lecture')}
              >
                <Plus size={13} /> 新建笔记
              </Button>
              <button
                type="button"
                className="studio-action-pill icon-only"
                title="导出本课全部笔记为 Markdown 汇总"
                aria-label="导出本课全部笔记"
                onClick={() => void handleExportCourseCompilation()}
              >
                <Download size={12} />
              </button>
            </div>

            <label className="mini-search nb-search">
              <Search size={12} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索笔记标题、正文或标签…"
                aria-label="搜索课程笔记"
              />
              {query ? (
                <button
                  type="button"
                  className="course-rail-clear"
                  aria-label="清除笔记搜索"
                  onClick={() => setQuery('')}
                >
                  <X size={11} />
                </button>
              ) : null}
            </label>

            <div className="nb-filter-row" role="group" aria-label="筛选笔记类型">
              <button
                type="button"
                className={
                  kindFilter === 'all' && reviewFilter === 'all' ? 'rail-pill active' : 'rail-pill'
                }
                aria-pressed={kindFilter === 'all' && reviewFilter === 'all'}
                onClick={() => {
                  setKindFilter('all')
                  setReviewFilter('all')
                }}
              >
                全部 {courseNotes.length}
              </button>
              <button
                type="button"
                className={reviewFilter === 'to_review' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={reviewFilter === 'to_review'}
                onClick={() =>
                  setReviewFilter((prev) => (prev === 'to_review' ? 'all' : 'to_review'))
                }
              >
                待复习 {toReviewCount}
              </button>
              {(['lecture', 'review', 'draft', 'mistake'] as StudyNoteKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={kindFilter === kind ? 'rail-pill active' : 'rail-pill'}
                  aria-pressed={kindFilter === kind}
                  onClick={() => setKindFilter((prev) => (prev === kind ? 'all' : kind))}
                >
                  {SHORT_KIND_LABEL[kind]}
                </button>
              ))}
            </div>

            <div className="nb-note-list" role="listbox" aria-label="笔记列表">
              {filteredNotes.length === 0 ? (
                <div className="nb-list-empty">
                  <p>没有匹配的笔记</p>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() => {
                      setQuery('')
                      setKindFilter('all')
                      setReviewFilter('all')
                    }}
                  >
                    重置筛选
                  </button>
                </div>
              ) : (
                filteredNotes.map((note) => {
                  const isSelected = activeNote?.id === note.id
                  const meta = noteListMeta.get(note.id)
                  const checklist = meta?.checklist ?? { checked: 0, total: 0 }
                  const chapter = note.chapterId ? chapterById.get(note.chapterId) : null
                  const task = note.taskId ? taskById.get(note.taskId) : null
                  const preview = meta?.preview ?? ''
                  return (
                    <button
                      key={note.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-note-id={note.id}
                      className={isSelected ? 'nb-note-item active' : 'nb-note-item'}
                      onClick={() => selectNote(note.id)}
                    >
                      <span className="nb-note-item-top">
                        <span className="nb-note-item-title">
                          {note.pinned ? (
                            <Pin size={10} className="nb-pin-mark" aria-label="已置顶" />
                          ) : null}
                          <span>{note.title}</span>
                        </span>
                        {note.reviewState !== 'none' ? (
                          <span className={`nb-review-dot is-${note.reviewState}`}>
                            {STUDY_NOTE_REVIEW_LABEL[note.reviewState]}
                          </span>
                        ) : null}
                      </span>
                      {preview ? <span className="nb-note-item-excerpt">{preview}</span> : null}
                      <span className="nb-note-item-meta">
                        <span className={`nb-kind-tag kind-${note.kind}`}>
                          {STUDY_NOTE_KIND_LABEL[note.kind]}
                        </span>
                        {note.agentManaged ? (
                          <span className="nb-agent-badge" title={AGENT_MANAGED_TOOLTIP}>
                            MCP
                          </span>
                        ) : null}
                        {checklist.total > 0 ? (
                          <span className="nb-checklist-pill">
                            <ListChecks size={10} aria-hidden="true" />
                            {checklist.checked}/{checklist.total}
                          </span>
                        ) : null}
                        {chapter ? (
                          <span className="nb-link-hint" title={chapter.title}>
                            {chapter.title}
                          </span>
                        ) : task ? (
                          <span className="nb-link-hint" title={task.title}>
                            {task.title}
                          </span>
                        ) : null}
                        <span className="nb-note-item-time">{relativeTime(note.updatedAt)}</span>
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </aside>

          <section className="nb-editor-pane" aria-label="学习笔记编辑区">
            {!activeNote || !draft ? (
              <div className="nb-editor-empty">请选择左侧笔记或新建一篇学习笔记</div>
            ) : (
              <>
                <header className="nb-editor-head">
                  <input
                    className="nb-title-input"
                    value={draft.title}
                    readOnly={readOnly}
                    maxLength={120}
                    placeholder="输入笔记标题…"
                    aria-label="笔记标题"
                    onChange={(event) => patchDraft({ title: event.target.value })}
                    onBlur={() => flushPendingSave()}
                  />
                  <div className="nb-head-actions">
                    {activeNote.agentManaged ? (
                      <span className="nb-agent-badge" title={AGENT_MANAGED_TOOLTIP}>
                        MCP
                      </span>
                    ) : null}
                    <span className={`nb-save-status is-${hasConflict ? 'conflict' : saveState}`}>
                      {readOnly
                        ? '只读'
                        : hasConflict
                          ? '存在版本冲突'
                          : saveState === 'saving'
                            ? '保存中…'
                            : saveState === 'dirty'
                              ? '待保存'
                              : saveState === 'saved'
                                ? '已保存'
                                : saveState === 'error'
                                  ? '保存失败'
                                  : relativeTime(activeNote.updatedAt)}
                    </span>
                    {saveState === 'error' &&
                    !hasConflict &&
                    !readOnly &&
                    !isNoteContentTooLong(draft.content) ? (
                      <button
                        type="button"
                        className="nb-save-retry"
                        title="立即重新保存这篇笔记的未保存修改"
                        onClick={handleRetrySave}
                      >
                        保存失败 · 重试
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="studio-action-pill nb-focus-toggle"
                      aria-label={isFocused ? '退出专注写作' : '专注写作'}
                      aria-pressed={isFocused}
                      onClick={() => setIsFocused((focused) => !focused)}
                    >
                      {isFocused ? '退出专注' : '专注'}
                    </button>

                    <div className="nb-mode-switch" role="group" aria-label="编辑视图切换">
                      <button
                        type="button"
                        className={mode === 'edit' ? 'active' : ''}
                        aria-pressed={mode === 'edit'}
                        title="纯编辑模式"
                        onClick={() => setMode('edit')}
                      >
                        <Pencil size={12} /> 编辑
                      </button>
                      <button
                        type="button"
                        className={mode === 'split' ? 'active' : ''}
                        aria-pressed={mode === 'split'}
                        title="双栏编辑与预览"
                        onClick={() => setMode('split')}
                      >
                        <Columns2 size={12} /> 分栏
                      </button>
                      <button
                        type="button"
                        className={mode === 'preview' ? 'active' : ''}
                        aria-pressed={mode === 'preview'}
                        title="纯阅读与清单勾选模式"
                        onClick={() => setMode('preview')}
                      >
                        <Eye size={12} /> 阅读
                      </button>
                    </div>

                    <button
                      type="button"
                      className={`studio-action-pill nb-review-toggle is-${draft.reviewState}`}
                      disabled={readOnly}
                      title="点击切换复习状态：普通 → 待复习 → 已掌握"
                      onClick={cycleReviewState}
                    >
                      {draft.reviewState === 'mastered' ? (
                        <CheckCircle2 size={12} />
                      ) : (
                        <Check size={12} />
                      )}
                      {draft.reviewState === 'none'
                        ? '标记复习'
                        : STUDY_NOTE_REVIEW_LABEL[draft.reviewState]}
                    </button>

                    <button
                      type="button"
                      className={
                        draft.pinned
                          ? 'studio-action-pill primary icon-only'
                          : 'studio-action-pill icon-only'
                      }
                      disabled={readOnly}
                      aria-pressed={draft.pinned}
                      aria-label={draft.pinned ? '取消置顶' : '置顶笔记'}
                      title={draft.pinned ? '取消置顶' : '置顶笔记'}
                      onClick={() => patchDraft({ pinned: !draft.pinned }, true)}
                    >
                      <Pin size={12} />
                    </button>

                    <button
                      type="button"
                      className="studio-action-pill icon-only"
                      aria-label="导出为 Markdown 文件"
                      title="导出为 Markdown 文件 (.md)"
                      onClick={() => void handleExportCurrent()}
                    >
                      <Download size={12} />
                    </button>

                    <button
                      type="button"
                      className="studio-action-pill icon-only nb-delete-btn"
                      disabled={readOnly}
                      aria-label="删除笔记"
                      title={readOnly ? '只读模式不能删除' : '删除此笔记'}
                      onClick={() => setConfirmDeleteNote(activeNote)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </header>

                {hasConflict ? (
                  <div className="nb-conflict-banner" role="alert">
                    <p className="nb-conflict-text">{NOTE_CONFLICT_MESSAGE}</p>
                    <div className="nb-conflict-actions">
                      <button
                        type="button"
                        className="nb-conflict-btn"
                        onClick={handleReloadLatest}
                      >
                        载入最新版本
                      </button>
                      <button
                        type="button"
                        className="nb-conflict-btn primary"
                        onClick={() => void handleForceOverwrite()}
                      >
                        以我的编辑覆盖保存
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="nb-context-bar" aria-label="笔记分类与课程关联">
                  <select
                    className="nb-meta-select"
                    aria-label="笔记分类"
                    value={draft.kind}
                    disabled={readOnly}
                    onChange={(event) =>
                      patchDraft({ kind: event.target.value as StudyNoteKind }, true)
                    }
                  >
                    {(Object.entries(STUDY_NOTE_KIND_LABEL) as Array<[StudyNoteKind, string]>).map(
                      ([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      )
                    )}
                  </select>

                  <div className="nb-link-group">
                    <BookMarked size={12} aria-hidden="true" />
                    <select
                      className="nb-meta-select"
                      aria-label="关联章节"
                      value={draft.chapterId ?? ''}
                      disabled={readOnly}
                      onChange={(event) =>
                        patchDraft({ chapterId: event.target.value || null }, true)
                      }
                    >
                      <option value="">不关联章节</option>
                      {chapters.map((chapter) => (
                        <option key={chapter.id} value={chapter.id}>
                          {chapter.title}
                        </option>
                      ))}
                    </select>
                    {linkedChapter ? (
                      <button
                        type="button"
                        className="nb-jump-chip"
                        title={`定位到章节：${linkedChapter.title}`}
                        onClick={() => onJumpChapter(linkedChapter.id)}
                      >
                        跳转
                      </button>
                    ) : null}
                  </div>

                  {tasks.length > 0 || linkedTask ? (
                    <div className="nb-link-group">
                      <FileText size={12} aria-hidden="true" />
                      <select
                        className="nb-meta-select"
                        aria-label="关联作业"
                        value={draft.taskId ?? ''}
                        disabled={readOnly}
                        onChange={(event) =>
                          patchDraft({ taskId: event.target.value || null }, true)
                        }
                      >
                        <option value="">不关联作业</option>
                        {tasks.map((task) => (
                          <option key={task.id} value={task.id}>
                            {task.title}
                          </option>
                        ))}
                      </select>
                      {linkedTask ? (
                        <button
                          type="button"
                          className="nb-jump-chip"
                          title={`打开作业详情：${linkedTask.title}`}
                          onClick={() => onJumpTask(linkedTask)}
                        >
                          查看
                        </button>
                      ) : null}
                      {linkedTask && activeNote && draft && onSendNoteToHomeworkSubmission ? (
                        <button
                          type="button"
                          className="nb-link-btn nb-send-hw-btn"
                          title="将当前笔记正文带入该作业的本地提交准备区"
                          onClick={() => {
                            void flushPendingSave()
                            onSendNoteToHomeworkSubmission(
                              linkedTask,
                              mergeDraftIntoNote(activeNote, draft)
                            )
                          }}
                        >
                          <UploadCloud size={12} /> 发送到作业提交区
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {materials.length > 0 || linkedMaterial ? (
                    <div className="nb-link-group">
                      <Folder size={12} aria-hidden="true" />
                      <select
                        className="nb-meta-select"
                        aria-label="关联课件"
                        value={draft.materialId ?? ''}
                        disabled={readOnly}
                        onChange={(event) =>
                          patchDraft({ materialId: event.target.value || null }, true)
                        }
                      >
                        <option value="">不关联课件</option>
                        {materials.map((material) => (
                          <option key={material.id} value={material.id}>
                            {material.name}
                          </option>
                        ))}
                      </select>
                      {linkedMaterial ? (
                        <button
                          type="button"
                          className="nb-jump-chip"
                          title={`打开关联课件：${linkedMaterial.name}`}
                          onClick={() => onJumpMaterial(linkedMaterial)}
                        >
                          打开
                        </button>
                      ) : null}
                    </div>
                  ) : null}

                  {linkedExam ? (
                    <span className="nb-linked-exam-pill" title={linkedExam.title}>
                      关联考试：{linkedExam.title}
                    </span>
                  ) : null}

                  <div className="nb-tags-wrap">
                    {draft.tags.map((tag) => (
                      <span key={tag} className="nb-tag-pill">
                        <Tag size={10} aria-hidden="true" />
                        <span>{tag}</span>
                        {!readOnly ? (
                          <button
                            type="button"
                            className="nb-tag-remove"
                            aria-label={`移除标签 ${tag}`}
                            onClick={() => handleRemoveTag(tag)}
                          >
                            <X size={10} />
                          </button>
                        ) : null}
                      </span>
                    ))}
                    {!readOnly && draft.tags.length < 12 ? (
                      tagInputOpen ? (
                        <input
                          className="nb-tag-input"
                          value={tagInput}
                          maxLength={24}
                          placeholder="输入标签回车"
                          aria-label="添加笔记标签"
                          autoFocus
                          onChange={(event) => setTagInput(event.target.value)}
                          onBlur={handleAddTag}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              handleAddTag()
                            } else if (event.key === 'Escape') {
                              setTagInput('')
                              setTagInputOpen(false)
                            }
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="nb-add-tag-btn"
                          onClick={() => setTagInputOpen(true)}
                        >
                          <Plus size={10} /> 标签
                        </button>
                      )
                    ) : null}
                  </div>
                </div>

                {mode !== 'preview' && !readOnly ? (
                  <div className="nb-toolbar" role="toolbar" aria-label="Markdown 快捷格式">
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="二级标题"
                      onClick={() => insertSnippet('\n## ', '', '小节标题')}
                    >
                      <Heading2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="加粗 (Ctrl+B)"
                      onClick={() => insertSnippet('**', '**', '重点内容')}
                    >
                      <Bold size={13} />
                    </button>
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="待办清单项"
                      onClick={() => insertSnippet('\n- [ ] ', '', '复习项')}
                    >
                      <CheckSquare size={13} />
                    </button>
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="引用块"
                      onClick={() => insertSnippet('\n> ', '', '关键结论或公式说明')}
                    >
                      <Quote size={13} />
                    </button>
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="代码块"
                      onClick={() => insertSnippet('\n```\n', '\n```\n', '// 代码或推导步骤')}
                    >
                      <Code2 size={13} />
                    </button>
                    <button
                      type="button"
                      className="nb-tool-btn"
                      title="对比表格"
                      onClick={() =>
                        insertSnippet(
                          '\n| 概念 | 特点 | 易错点 |\n| --- | --- | --- |\n| ',
                          ' |  |  |\n',
                          '条目'
                        )
                      }
                    >
                      <Table2 size={13} />
                    </button>
                    <span className="nb-toolbar-sep" aria-hidden="true" />
                    <button
                      type="button"
                      className="nb-tool-text-btn"
                      title="将当前关联章节、作业或课程目录插入正文"
                      onClick={handleInsertCourseContext}
                    >
                      <FileCode2 size={12} /> 插入课程上下文
                    </button>
                    <span className="spacer" />
                    {activeChecklist.total > 0 ? (
                      <span className="nb-toolbar-stat">
                        清单 {activeChecklist.checked}/{activeChecklist.total}
                      </span>
                    ) : null}
                    <span className="nb-toolbar-stat">{draft.content.length} 字</span>
                  </div>
                ) : null}

                {isNoteContentTooLong(draft.content) ? (
                  <p className="field-hint" role="alert" id="nb-content-limit">
                    正文最多 {NOTE_CONTENT_MAX_LENGTH.toLocaleString('zh-CN')}{' '}
                    字。请删减超出的内容，删减后会自动保存。
                  </p>
                ) : null}
                <div className={`nb-workspace is-${mode}`}>
                  {mode !== 'preview' ? (
                    <textarea
                      ref={textareaRef}
                      className="nb-textarea"
                      value={draft.content}
                      readOnly={readOnly}
                      spellCheck={false}
                      placeholder="用 Markdown 记录课堂要点、公式推导、作业草稿或复习清单…&#10;&#10;支持 - [ ] 交互式待办清单、代码块、表格与 Ctrl+S 立即保存。"
                      aria-label="笔记正文编辑器"
                      aria-describedby={
                        isNoteContentTooLong(draft.content) ? 'nb-content-limit' : undefined
                      }
                      onChange={(event) => patchDraft({ content: event.target.value })}
                      onKeyDown={handleEditorKeyDown}
                    />
                  ) : null}
                  {mode !== 'edit' ? (
                    <div className="nb-preview-pane" aria-label="笔记渲染预览">
                      <MarkdownView
                        content={draft.content}
                        readOnly={readOnly}
                        onToggleCheckbox={handleToggleCheckbox}
                        onExternalLinkError={(message) => notify('error', message)}
                      />
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </section>
        </div>
      )}

      {confirmDeleteNote ? (
        <ConfirmDialog
          title="删除学习笔记？"
          message={`“${confirmDeleteNote.title}”将被永久删除，此操作无法撤销。`}
          confirmLabel="删除笔记"
          danger
          busy={deleting}
          onCancel={() => setConfirmDeleteNote(null)}
          onConfirm={() => void handleConfirmDelete()}
        />
      ) : null}
    </div>
  )
}
