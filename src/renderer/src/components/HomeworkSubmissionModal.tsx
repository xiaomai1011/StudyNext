import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  FileSearch,
  FileText,
  Info,
  Loader2,
  NotebookPen,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  UploadCloud,
  X
} from 'lucide-react'
import { formatRemainingCompact } from '@shared/domain'
import {
  createEmptyDefaultQuestionAnswer,
  DEFAULT_HOMEWORK_QUESTION_KEY,
  formatAttachmentBytes,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  MAX_HOMEWORK_FILES_PER_QUESTION
} from '@shared/homework-submission'
import { STUDY_NOTE_KIND_LABEL } from '@shared/notes'
import type {
  Course,
  HomeworkDraftLocalFile,
  HomeworkDraftQuestionAnswer,
  HomeworkDraftWriteMode,
  HomeworkPageProbeResult,
  HomeworkProbedQuestion,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  HomeworkStageResult,
  HomeworkStageReviewReason,
  HomeworkSubmissionDraftUpsertInput,
  StudyNote,
  Task
} from '@shared/types'
import { errorMessage, formatDueAt, relativeTime } from '../lib/format'
import { Badge, Button } from '../ui/primitives'
import { MarkdownView } from './MarkdownView'
import { Modal } from './Modal'

export interface HomeworkSubmissionModalProps {
  task: Task
  course: Course | null
  linkedNotes: StudyNote[]
  initialImportNote?: StudyNote | null | undefined
  readOnly?: boolean | undefined
  onClose: () => void
  onStaged: (result: HomeworkStageResult, task: Task) => void
  onNeedsLogin: () => void
  onRefreshTasks?: (() => void) | undefined
  notify: (type: 'success' | 'error' | 'info', text: string) => void
}

interface CarryoverDraftSnapshot {
  contentMarkdown: string
  files: HomeworkDraftLocalFile[]
}

interface StageFailureDetails {
  message: string
  failedFiles: Array<{ name: string; reason: string }>
  warnings: string[]
}

const MAX_HOMEWORK_CONTENT_LENGTH = 100_000

const LOGIN_ERROR_RE =
  /未登录|重新登录|登录已过期|登录已失效|登录状态已失效|请先登录|登录学习通|会话已过期|login/i

function clampAnswerContent(value: string): string {
  return value.length > MAX_HOMEWORK_CONTENT_LENGTH
    ? value.slice(0, MAX_HOMEWORK_CONTENT_LENGTH)
    : value
}

function normalizePathKey(filePath: string): string {
  return filePath.trim().toLowerCase()
}

function sameFileSet(left: HomeworkDraftLocalFile[], right: HomeworkDraftLocalFile[]): boolean {
  if (left.length !== right.length) return false
  const leftKeys = left.map((file) => normalizePathKey(file.filePath)).sort()
  const rightKeys = right.map((file) => normalizePathKey(file.filePath)).sort()
  return leftKeys.every((key, index) => key === rightKeys[index])
}

function hasAnswerPayload(answer: HomeworkDraftQuestionAnswer | undefined): boolean {
  if (!answer) return false
  return answer.contentMarkdown.trim().length > 0 || answer.files.length > 0
}

function appendMarkdown(existing: string, incoming: string): string {
  const left = existing.trimEnd()
  const right = incoming.trim()
  if (!left) return right
  if (!right) return existing
  return `${left}\n\n${right}`
}

function deriveReviewReasonsFromProbe(probe: HomeworkPageProbeResult): HomeworkStageReviewReason[] {
  if (probe.questions.length === 0) {
    return ['no_subjective_questions']
  }
  const reasons: HomeworkStageReviewReason[] = []
  if (probe.questions.length > 1) {
    reasons.push('multiple_questions')
  }
  if (
    probe.questions.some(
      (question) => question.hasExistingContent || question.existingAttachments.length > 0
    )
  ) {
    reasons.push('existing_content')
  }
  return reasons
}

function reconcileAnswersWithProbe(
  currentAnswers: HomeworkDraftQuestionAnswer[],
  probe: HomeworkPageProbeResult
): {
  answers: HomeworkDraftQuestionAnswer[]
  unmatchedAnswers: HomeworkDraftQuestionAnswer[]
  activeQuestionKey: string
  carryover: CarryoverDraftSnapshot | null
} {
  if (probe.questions.length === 0) {
    const safeAnswers =
      currentAnswers.length > 0 ? currentAnswers : [createEmptyDefaultQuestionAnswer()]
    return {
      answers: safeAnswers,
      unmatchedAnswers: [],
      activeQuestionKey: safeAnswers[0]?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY,
      carryover: null
    }
  }

  const defaultEntry = currentAnswers.find(
    (item) => item.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY
  )
  const defaultHasPayload = hasAnswerPayload(defaultEntry)

  const existingByKey = new Map<string, HomeworkDraftQuestionAnswer>()
  for (const item of currentAnswers) {
    if (item.questionKey !== DEFAULT_HOMEWORK_QUESTION_KEY) {
      existingByKey.set(item.questionKey, item)
    }
  }

  const anyProbedAlreadyFilled = probe.questions.some((question) =>
    hasAnswerPayload(existingByKey.get(question.questionKey))
  )

  let carryover: CarryoverDraftSnapshot | null = null
  let defaultMappedIntoFirstQuestion = false

  const nextAnswers: HomeworkDraftQuestionAnswer[] = probe.questions.map((question, index) => {
    const existing = existingByKey.get(question.questionKey)
    if (existing) {
      const existingHasData = hasAnswerPayload(existing)
      return {
        questionKey: question.questionKey,
        questionIndex: question.questionIndex,
        contentMarkdown: existing.contentMarkdown,
        writeMode: existingHasData
          ? existing.writeMode
          : question.hasExistingContent
            ? 'append'
            : existing.writeMode,
        files: existing.files
      }
    }

    if (index === 0 && defaultHasPayload && !anyProbedAlreadyFilled && defaultEntry) {
      defaultMappedIntoFirstQuestion = true
      if (probe.questions.length > 1) {
        carryover = {
          contentMarkdown: defaultEntry.contentMarkdown,
          files: defaultEntry.files.map((file) => ({ ...file }))
        }
      }
      return {
        questionKey: question.questionKey,
        questionIndex: question.questionIndex,
        contentMarkdown: defaultEntry.contentMarkdown,
        writeMode: question.hasExistingContent ? 'append' : defaultEntry.writeMode,
        files: defaultEntry.files
      }
    }

    return {
      questionKey: question.questionKey,
      questionIndex: question.questionIndex,
      contentMarkdown: '',
      writeMode: question.hasExistingContent ? 'append' : 'replace',
      files: []
    }
  })

  // Preserve any previously saved answer that no longer matches a probed question.
  // These are never dropped silently: they stay in the draft and are surfaced in
  // the recoverable "unmatched" banner so the user can merge or ignore them.
  const probedKeys = new Set(probe.questions.map((question) => question.questionKey))
  // A populated __default__ draft that could not be mapped into Q1 (because the
  // probed questions already carry answers) is preserved as an unmatched draft
  // instead of being silently dropped on re-probe.
  const orphanedDefaultAnswer: HomeworkDraftQuestionAnswer | null =
    defaultEntry && defaultHasPayload && !defaultMappedIntoFirstQuestion
      ? {
          ...defaultEntry,
          files: defaultEntry.files.map((file) => ({ ...file }))
        }
      : null
  const unmatchedAnswers = [
    ...(orphanedDefaultAnswer ? [orphanedDefaultAnswer] : []),
    ...currentAnswers
      .filter(
        (item) =>
          item.questionKey !== DEFAULT_HOMEWORK_QUESTION_KEY &&
          !probedKeys.has(item.questionKey) &&
          hasAnswerPayload(item)
      )
      .map((item) => ({
        ...item,
        files: item.files.map((file) => ({ ...file }))
      }))
  ]

  return {
    answers: [...nextAnswers, ...unmatchedAnswers.map((item) => ({ ...item }))],
    unmatchedAnswers,
    activeQuestionKey: probe.questions[0]?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY,
    carryover
  }
}

function mergeLocalFiles(
  existing: HomeworkDraftLocalFile[],
  incoming: HomeworkDraftLocalFile[]
): {
  next: HomeworkDraftLocalFile[]
  addedCount: number
  duplicateCount: number
  truncatedCount: number
} {
  const seen = new Set(existing.map((file) => normalizePathKey(file.filePath)))
  const next = [...existing]
  let addedCount = 0
  let duplicateCount = 0
  let truncatedCount = 0

  for (const file of incoming) {
    const key = normalizePathKey(file.filePath)
    if (!key) continue
    if (seen.has(key)) {
      duplicateCount += 1
      continue
    }
    if (next.length >= MAX_HOMEWORK_FILES_PER_QUESTION) {
      truncatedCount += 1
      continue
    }
    seen.add(key)
    next.push(file)
    addedCount += 1
  }

  return { next, addedCount, duplicateCount, truncatedCount }
}

function formatPromptLines(promptText: string): string[] {
  return promptText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function HomeworkSubmissionModal({
  task,
  course,
  linkedNotes,
  initialImportNote = null,
  readOnly = false,
  onClose,
  onStaged,
  onNeedsLogin,
  onRefreshTasks,
  notify
}: HomeworkSubmissionModalProps): JSX.Element {
  const [answers, setAnswers] = useState<HomeworkDraftQuestionAnswer[]>(() => [
    createEmptyDefaultQuestionAnswer()
  ])
  const [autoSaveCloudDraft, setAutoSaveCloudDraft] = useState(true)
  const [sourceNoteId, setSourceNoteId] = useState<string | null>(null)
  const [probe, setProbe] = useState<HomeworkPageProbeResult | null>(null)
  const [reviewReasons, setReviewReasons] = useState<HomeworkStageReviewReason[]>([])
  const [activeQuestionKey, setActiveQuestionKey] = useState<string>(DEFAULT_HOMEWORK_QUESTION_KEY)
  const [editorView, setEditorView] = useState<'edit' | 'preview'>('edit')
  const [probing, setProbing] = useState(false)
  const [staging, setStaging] = useState(false)
  const [closing, setClosing] = useState(false)
  const [progress, setProgress] = useState<HomeworkStageProgressEvent | null>(null)
  const [savingLocal, setSavingLocal] = useState(false)
  const [savedHint, setSavedHint] = useState<string | null>(null)
  const [lastStagedAt, setLastStagedAt] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draftReloadToken, setDraftReloadToken] = useState(0)
  const [pendingImportNote, setPendingImportNote] = useState<StudyNote | null>(null)
  const [carryoverDraft, setCarryoverDraft] = useState<CarryoverDraftSnapshot | null>(null)
  const [noteMenuOpen, setNoteMenuOpen] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [unmatchedAnswers, setUnmatchedAnswers] = useState<HomeworkDraftQuestionAnswer[]>([])
  const [stageError, setStageError] = useState<StageFailureDetails | null>(null)

  const noteMenuRef = useRef<HTMLDivElement | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  // Monotonic edit counter: a save may only clear `dirtyRef` when no edit happened
  // while it was in flight, otherwise freshly typed content would be marked clean.
  const editVersionRef = useRef(0)
  // The currently running save (if any) so close/stage can await it instead of
  // racing a second write that could resurrect stale content.
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null)
  const initialNoteHandledRef = useRef(false)
  const stagingLockRef = useRef(false)
  const probingLockRef = useRef(false)
  const closeLockRef = useRef(false)
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  const latestDraftRef = useRef({
    taskId: task.id,
    answers,
    autoSaveCloudDraft,
    sourceNoteId,
    readOnly
  })

  latestDraftRef.current = {
    taskId: task.id,
    answers,
    autoSaveCloudDraft,
    sourceNoteId,
    readOnly
  }

  const busy = probing || staging || closing
  const fallbackAnswer = useMemo(() => createEmptyDefaultQuestionAnswer(), [])
  const unmatchedKeySet = useMemo(
    () => new Set(unmatchedAnswers.map((item) => item.questionKey)),
    [unmatchedAnswers]
  )
  const visibleSavedAnswers = useMemo(
    () => answers.filter((item) => !unmatchedKeySet.has(item.questionKey)),
    [answers, unmatchedKeySet]
  )

  const markDirty = useCallback((): void => {
    dirtyRef.current = true
    editVersionRef.current += 1
  }, [])

  const reloadDraft = useCallback((): void => {
    setLoadError(null)
    setDraftReloadToken((value) => value + 1)
  }, [])

  const activeAnswer = useMemo(
    () =>
      answers.find(
        (item) => item.questionKey === activeQuestionKey && !unmatchedKeySet.has(item.questionKey)
      ) ??
      visibleSavedAnswers[0] ??
      answers[0] ??
      fallbackAnswer,
    [answers, activeQuestionKey, unmatchedKeySet, visibleSavedAnswers, fallbackAnswer]
  )

  const activeProbedQuestion: HomeworkProbedQuestion | null = useMemo(() => {
    if (!probe || probe.questions.length === 0) return null
    return probe.questions.find((item) => item.questionKey === activeAnswer.questionKey) ?? null
  }, [probe, activeAnswer.questionKey])

  const dueLabel = formatDueAt(task.dueAt)
  const remainingLabel = dueLabel ? formatRemainingCompact(task.dueAt) : ''

  const hasAnyDraftContent = useMemo(
    () => answers.some((item) => hasAnswerPayload(item)),
    [answers]
  )

  const totalStagedFiles = useMemo(
    () => answers.reduce((sum, item) => sum + item.files.length, 0),
    [answers]
  )

  const persistDraftNow = useCallback(
    async (silent: boolean): Promise<boolean> => {
      if (latestDraftRef.current.readOnly) return true
      // Serialize writes: a newer payload must never overtake an in-flight one.
      const pending = inFlightSaveRef.current
      if (pending) {
        await pending
      }
      const snapshot = latestDraftRef.current
      if (snapshot.readOnly) return true
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const versionAtStart = editVersionRef.current
      setSavingLocal(true)
      const payload: HomeworkSubmissionDraftUpsertInput = {
        answers: snapshot.answers,
        autoSaveCloudDraft: snapshot.autoSaveCloudDraft,
        sourceNoteId: snapshot.sourceNoteId
      }
      const run = async (): Promise<boolean> => {
        try {
          await window.studynext.homeworkSubmission.saveDraft(snapshot.taskId, payload)
          // Only mark the draft clean when nothing was edited during the save.
          if (editVersionRef.current === versionAtStart) {
            dirtyRef.current = false
          }
          setSavedHint(silent ? '已自动保存本地草稿' : '本地草稿已保存')
          if (!silent) {
            notify('success', '本地作业草稿已保存')
          }
          return true
        } catch (error) {
          dirtyRef.current = true
          setSavedHint('草稿保存失败')
          if (!silent) {
            notify('error', errorMessage(error))
          }
          return false
        } finally {
          setSavingLocal(false)
        }
      }
      const savePromise = run()
      inFlightSaveRef.current = savePromise
      try {
        return await savePromise
      } finally {
        if (inFlightSaveRef.current === savePromise) {
          inFlightSaveRef.current = null
        }
      }
    },
    [notify]
  )

  // Hydrate saved draft on mount or when task changes
  useEffect(() => {
    let alive = true
    initialNoteHandledRef.current = false
    dirtyRef.current = false
    // Invalidate any save started before this task/reload so it cannot mark us clean.
    editVersionRef.current += 1
    setHydrated(false)
    setLoadError(null)
    setProbe(null)
    setReviewReasons([])
    setCarryoverDraft(null)
    setPendingImportNote(null)
    setProgress(null)
    setSavedHint(null)
    setUnmatchedAnswers([])
    setStageError(null)

    void window.studynext.homeworkSubmission
      .getDraft(task.id)
      .then((draft) => {
        if (!alive) return
        const baseAnswers =
          draft && draft.answers.length > 0 ? draft.answers : [createEmptyDefaultQuestionAnswer()]
        let nextAnswers = baseAnswers
        let nextSourceNoteId = draft?.sourceNoteId ?? null
        let nextPendingNote: StudyNote | null = null
        let nextHint: string | null = draft
          ? `已恢复草稿（${relativeTime(draft.updatedAt)}）`
          : null

        if (initialImportNote && !initialNoteHandledRef.current) {
          initialNoteHandledRef.current = true
          const noteContent = initialImportNote.content.trim()
          const target = baseAnswers[0]
          if (noteContent && target) {
            const existingContent = target.contentMarkdown.trim()
            if (!existingContent) {
              nextAnswers = baseAnswers.map((item, idx) =>
                idx === 0 ? { ...item, contentMarkdown: noteContent } : item
              )
              nextSourceNoteId = initialImportNote.id
              dirtyRef.current = !readOnly
              nextHint = `已带入关联笔记《${initialImportNote.title}》`
            } else if (existingContent !== noteContent) {
              nextPendingNote = initialImportNote
            } else {
              nextSourceNoteId = initialImportNote.id
            }
          }
        }

        const hasNamedQuestion = nextAnswers.some(
          (item) => item.questionKey !== DEFAULT_HOMEWORK_QUESTION_KEY
        )
        const restoredUnmatched = hasNamedQuestion
          ? nextAnswers
              .filter(
                (item) =>
                  item.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY && hasAnswerPayload(item)
              )
              .map((item) => ({
                ...item,
                files: item.files.map((file) => ({ ...file }))
              }))
          : []
        const firstVisibleAnswer = hasNamedQuestion
          ? nextAnswers.find((item) => item.questionKey !== DEFAULT_HOMEWORK_QUESTION_KEY)
          : nextAnswers[0]

        setAnswers(nextAnswers)
        setUnmatchedAnswers(restoredUnmatched)
        setAutoSaveCloudDraft(draft ? draft.autoSaveCloudDraft : true)
        setSourceNoteId(nextSourceNoteId)
        setLastStagedAt(draft?.lastStagedAt ?? null)
        setActiveQuestionKey(firstVisibleAnswer?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY)
        setPendingImportNote(nextPendingNote)
        setSavedHint(nextHint)
        setHydrated(true)
      })
      .catch((error: unknown) => {
        if (!alive) return
        // Never enable editing against an empty draft: that would overwrite the
        // real persisted row on the next autosave. Keep the editor locked and
        // offer an explicit retry instead.
        const message = errorMessage(error)
        setAnswers([createEmptyDefaultQuestionAnswer()])
        setActiveQuestionKey(DEFAULT_HOMEWORK_QUESTION_KEY)
        setLoadError(message)
        setHydrated(false)
        notify('error', `${message}（已锁定编辑，请点击「重新加载草稿」重试）`)
      })

    return () => {
      alive = false
    }
  }, [task.id, initialImportNote, readOnly, notify, draftReloadToken])

  // Debounced auto-save after edits (500ms)
  useEffect(() => {
    if (!hydrated || readOnly || !dirtyRef.current) return
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      void persistDraftNow(true)
    }, 500)
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
    }
  }, [answers, autoSaveCloudDraft, sourceNoteId, hydrated, readOnly, persistDraftNow])

  // Flush unsaved draft on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const snapshot = latestDraftRef.current
      if (dirtyRef.current && !snapshot.readOnly) {
        dirtyRef.current = false
        void window.studynext.homeworkSubmission
          .saveDraft(snapshot.taskId, {
            answers: snapshot.answers,
            autoSaveCloudDraft: snapshot.autoSaveCloudDraft,
            sourceNoteId: snapshot.sourceNoteId
          })
          .catch((error: unknown) => {
            notifyRef.current('error', `关闭前保存本地作业草稿失败：${errorMessage(error)}`)
          })
      }
    }
  }, [])

  // Subscribe to staging / probing progress events for this task
  useEffect(() => {
    return window.studynext.homeworkSubmission.onProgress((event) => {
      if (event.taskId !== task.id) return
      setProgress(event)
    })
  }, [task.id])

  // Close linked-note import popover on outside click or Escape
  useEffect(() => {
    if (!noteMenuOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Node && noteMenuRef.current?.contains(target)) return
      setNoteMenuOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setNoteMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [noteMenuOpen])

  const updateActiveAnswer = useCallback(
    (updater: (current: HomeworkDraftQuestionAnswer) => HomeworkDraftQuestionAnswer) => {
      if (readOnly || !hydrated || closeLockRef.current || stagingLockRef.current) return
      markDirty()
      const targetKey = activeAnswer.questionKey
      setAnswers((prev) => {
        const index = prev.findIndex((item) => item.questionKey === targetKey)
        if (index === -1) {
          return [...prev, updater(activeAnswer)]
        }
        return prev.map((item, idx) => (idx === index ? updater(item) : item))
      })
    },
    [activeAnswer, hydrated, markDirty, readOnly]
  )

  const handleContentChange = (value: string) => {
    updateActiveAnswer((current) => ({
      ...current,
      contentMarkdown: clampAnswerContent(value)
    }))
  }

  const handleWriteModeChange = (mode: HomeworkDraftWriteMode) => {
    updateActiveAnswer((current) => ({ ...current, writeMode: mode }))
  }

  const handleLoadTemplateToEditor = () => {
    if (!activeProbedQuestion || readOnly || busy || !hydrated) return
    const templateText = activeProbedQuestion.existingContentText.trim()
    if (!templateText) {
      notify('info', '学习通原答题框中没有可载入的纯文本模板内容')
      return
    }
    updateActiveAnswer((current) => ({
      ...current,
      contentMarkdown: clampAnswerContent(templateText),
      writeMode: 'replace'
    }))
    setEditorView('edit')
    notify('info', '已将学习通模板载入编辑区，已切换为“覆盖原内容”模式')
  }

  const applyNoteToActiveQuestion = (note: StudyNote, mode: 'replace' | 'append') => {
    if (readOnly || !hydrated) return
    const text = note.content.trim()
    if (!text) {
      notify('info', `笔记《${note.title}》暂无正文内容`)
      return
    }
    updateActiveAnswer((current) => {
      const nextContent = mode === 'replace' ? text : appendMarkdown(current.contentMarkdown, text)
      return {
        ...current,
        contentMarkdown: clampAnswerContent(nextContent)
      }
    })
    setSourceNoteId(note.id)
    setNoteMenuOpen(false)
    notify(
      'success',
      mode === 'replace'
        ? `已用笔记《${note.title}》覆盖当前作答`
        : `已将笔记《${note.title}》追加到当前作答`
    )
  }

  const handleApplyPendingImportNote = (mode: 'replace' | 'append') => {
    if (!pendingImportNote) return
    applyNoteToActiveQuestion(pendingImportNote, mode)
    setPendingImportNote(null)
  }

  const handleMoveCarryoverToQuestion = (mode: 'move' | 'copy'): void => {
    if (!carryoverDraft || !probe || probe.questions.length < 2 || readOnly || !hydrated) return
    const firstKey = probe.questions[0]?.questionKey
    const targetKey = activeAnswer.questionKey
    if (!firstKey || targetKey === firstKey) return
    const target = answers.find((item) => item.questionKey === targetKey) ?? activeAnswer
    if (target.questionKey === firstKey) return

    // Compute the would-be merge up front so we can refuse to clear Q1 when the
    // target cannot hold the whole carryover (text truncation / file cap).
    const appendedContent = appendMarkdown(target.contentMarkdown, carryoverDraft.contentMarkdown)
    const merged = mergeLocalFiles(target.files, carryoverDraft.files)
    const targetFileKeys = new Set(target.files.map((file) => normalizePathKey(file.filePath)))
    const uniqueIncomingCount = carryoverDraft.files.filter((file) => {
      const key = normalizePathKey(file.filePath)
      return key.length > 0 && !targetFileKeys.has(key)
    }).length
    const textFits = appendedContent.length <= MAX_HOMEWORK_CONTENT_LENGTH
    const filesFit =
      merged.truncatedCount === 0 &&
      merged.next.length === target.files.length + uniqueIncomingCount &&
      merged.next.length <= MAX_HOMEWORK_FILES_PER_QUESTION
    const fitsFully = textFits && filesFit

    // The saved carryover snapshot may be stale if the user already edited Q1 after
    // probing. Only clear Q1 when it still matches the original snapshot exactly.
    const firstAnswer = answers.find((item) => item.questionKey === firstKey)
    const firstStillMatchesCarryover =
      !firstAnswer ||
      (firstAnswer.contentMarkdown.trim() === carryoverDraft.contentMarkdown.trim() &&
        sameFileSet(firstAnswer.files, carryoverDraft.files))
    const shouldMove = mode === 'move' && firstStillMatchesCarryover && fitsFully

    markDirty()
    setAnswers((prev) =>
      prev.map((item) => {
        if (item.questionKey === targetKey) {
          return {
            ...item,
            contentMarkdown: clampAnswerContent(appendedContent),
            files: merged.next
          }
        }
        if (shouldMove && item.questionKey === firstKey) {
          return {
            ...item,
            contentMarkdown: '',
            files: []
          }
        }
        return item
      })
    )

    if (!fitsFully) {
      // Only part of the draft fit: keep Q1 + the carryover snapshot intact so no
      // content can be lost, and tell the user why nothing was cleared.
      notify(
        'info',
        `第 ${activeAnswer.questionIndex} 题的正文或附件已达上限，本次仅复制了可容纳的部分；第 1 题默认草稿已完整保留，请先精简该题后再转移`
      )
      return
    }
    if (shouldMove) {
      setCarryoverDraft(null)
      notify('success', `已将默认草稿移动到第 ${activeAnswer.questionIndex} 题`)
      return
    }
    if (mode === 'move') {
      notify(
        'info',
        `已将原草稿复制到第 ${activeAnswer.questionIndex} 题；因第 1 题已有新编辑，未清空第 1 题内容`
      )
      return
    }
    notify('success', `已将默认草稿复制到第 ${activeAnswer.questionIndex} 题`)
  }

  const handleMergeUnmatchedAnswer = (entry: HomeworkDraftQuestionAnswer): void => {
    if (readOnly || !hydrated) return
    const target =
      answers.find((item) => item.questionKey === activeAnswer.questionKey) ?? activeAnswer
    if (entry.questionKey === target.questionKey) {
      setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
      return
    }

    const appendedContent = appendMarkdown(target.contentMarkdown, entry.contentMarkdown)
    const merged = mergeLocalFiles(target.files, entry.files)
    const targetFileKeys = new Set(target.files.map((file) => normalizePathKey(file.filePath)))
    const uniqueIncomingCount = entry.files.filter((file) => {
      const key = normalizePathKey(file.filePath)
      return key.length > 0 && !targetFileKeys.has(key)
    }).length
    const textFits = appendedContent.length <= MAX_HOMEWORK_CONTENT_LENGTH
    const filesFit =
      merged.truncatedCount === 0 &&
      merged.next.length === target.files.length + uniqueIncomingCount &&
      merged.next.length <= MAX_HOMEWORK_FILES_PER_QUESTION
    if (!textFits || !filesFit) {
      notify(
        'info',
        `当前题的正文或附件已达上限，未合并原第 ${entry.questionIndex} 题草稿；该草稿仍完整保留，可先精简当前题后重试`
      )
      return
    }

    markDirty()
    // Drop the merged draft from BOTH lists so saving + re-probing can never
    // resurrect an already-merged (or ignored) draft.
    setAnswers((prev) => {
      const rest = prev.filter((item) => item.questionKey !== entry.questionKey)
      const mergedTarget = { ...target, contentMarkdown: appendedContent, files: merged.next }
      if (!rest.some((item) => item.questionKey === target.questionKey)) {
        return [...rest, mergedTarget]
      }
      return rest.map((item) =>
        item.questionKey === target.questionKey ? { ...item, ...mergedTarget } : item
      )
    })
    setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    notify('success', `已将保留的第 ${entry.questionIndex} 题草稿合并到当前题`)
  }

  const handleIgnoreUnmatchedAnswer = (entry: HomeworkDraftQuestionAnswer): void => {
    if (readOnly || !hydrated) return
    markDirty()
    setAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    notify('info', `已忽略保留的第 ${entry.questionIndex} 题草稿，不会写入学习通`)
  }

  const handlePickFiles = async () => {
    if (readOnly || busy || !hydrated) return
    if (activeAnswer.files.length >= MAX_HOMEWORK_FILES_PER_QUESTION) {
      notify('info', `单题最多添加 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个本地附件`)
      return
    }
    try {
      const picked = await window.studynext.homeworkSubmission.pickFiles()
      if (picked.length === 0) return

      const oversized = picked.filter((file) => file.sizeBytes > MAX_HOMEWORK_ATTACHMENT_BYTES)
      const valid = picked.filter((file) => file.sizeBytes <= MAX_HOMEWORK_ATTACHMENT_BYTES)
      if (oversized.length > 0) {
        notify(
          'error',
          `以下文件超过 ${formatAttachmentBytes(MAX_HOMEWORK_ATTACHMENT_BYTES)} 上限，已跳过：${oversized
            .map((file) => file.name)
            .join('、')}`
        )
      }
      if (valid.length === 0) return

      const merged = mergeLocalFiles(activeAnswer.files, valid)
      if (merged.addedCount > 0) {
        updateActiveAnswer((current) => ({ ...current, files: merged.next }))
      }
      if (merged.truncatedCount > 0) {
        notify(
          'info',
          `已添加 ${merged.addedCount} 个附件；单题上限为 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个，超出部分已忽略`
        )
      } else if (merged.duplicateCount > 0 && merged.addedCount === 0) {
        notify('info', '所选文件已在当前题附件列表中')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleRemoveFile = (fileId: string) => {
    if (readOnly || busy) return
    updateActiveAnswer((current) => ({
      ...current,
      files: current.files.filter((file) => file.id !== fileId)
    }))
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (readOnly || busy || !hydrated) return
    if (!dragActive) setDragActive(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragActive(false)
  }

  const handleDropFiles = async (event: DragEvent<HTMLDivElement>): Promise<void> => {
    event.preventDefault()
    setDragActive(false)
    if (readOnly || busy || !hydrated) return

    const dropped = Array.from(event.dataTransfer?.files ?? [])
    if (dropped.length === 0) return

    try {
      // Electron 45 removed `File.path`; resolve real paths through the preload bridge.
      const registered = await window.studynext.homeworkSubmission.registerDroppedFiles(dropped)
      if (registered.length === 0) {
        notify('info', '未识别到本地文件路径，请点击「选择本地文件」按钮添加')
        return
      }

      const oversized = registered.filter((file) => file.sizeBytes > MAX_HOMEWORK_ATTACHMENT_BYTES)
      const valid = registered.filter((file) => file.sizeBytes <= MAX_HOMEWORK_ATTACHMENT_BYTES)
      if (oversized.length > 0) {
        notify(
          'error',
          `以下文件超过 ${formatAttachmentBytes(MAX_HOMEWORK_ATTACHMENT_BYTES)} 上限，已跳过：${oversized
            .map((file) => file.name)
            .join('、')}`
        )
      }
      if (valid.length === 0) return

      const merged = mergeLocalFiles(activeAnswer.files, valid)
      if (merged.addedCount > 0) {
        updateActiveAnswer((current) => ({ ...current, files: merged.next }))
        notify('success', `已添加 ${merged.addedCount} 个本地附件`)
      } else if (merged.duplicateCount > 0) {
        notify('info', '拖入的文件已在附件列表中')
      }

      if (merged.truncatedCount > 0) {
        notify('info', `单题最多支持 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个附件，超出部分已忽略`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleProbePage = async (): Promise<void> => {
    if (!hydrated || probingLockRef.current || stagingLockRef.current) return
    probingLockRef.current = true
    setProbing(true)
    setProgress(null)
    try {
      const result = await window.studynext.homeworkSubmission.probePage(task.id)

      if (result.needsLogin) {
        notify('info', result.warnings[0] ?? '学习通登录状态已失效，请先完成登录后重试')
        onNeedsLogin()
        return
      }

      const reconciled = reconcileAnswersWithProbe(latestDraftRef.current.answers, result)
      const nextReasons = deriveReviewReasonsFromProbe(result)

      setProbe(result)
      setReviewReasons(nextReasons)
      setAnswers(reconciled.answers)
      setUnmatchedAnswers(reconciled.unmatchedAnswers)
      setActiveQuestionKey(reconciled.activeQuestionKey)
      setCarryoverDraft(reconciled.carryover)
      setStageError(null)
      if (!readOnly) {
        markDirty()
      }

      if (result.submissionClosed) {
        onRefreshTasks?.()
        notify('info', '学习通已关闭该作业作答入口，已自动移出「今天」与待交清单（保留未提交记录）')
      } else if (result.questions.length === 0) {
        notify('info', '当前作业页未检测到主观题答题框，请核对说明或前往官方页作答')
      } else {
        const extra =
          result.objectiveQuestionCount > 0
            ? `（另含 ${result.objectiveQuestionCount} 道客观题）`
            : ''
        notify('success', `已读取 ${result.questions.length} 道主观题与模板${extra}`)
      }
    } catch (error) {
      const message = errorMessage(error)
      if (LOGIN_ERROR_RE.test(message)) {
        notify('info', message)
        onNeedsLogin()
      } else {
        notify('error', message)
      }
    } finally {
      probingLockRef.current = false
      setProbing(false)
      setProgress(null)
    }
  }

  const handleClearDraft = async () => {
    if (readOnly || busy || !hydrated) return
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    // Let an in-flight autosave finish first, otherwise it could re-create the
    // row after clearDraft deleted it.
    const pending = inFlightSaveRef.current
    if (pending) {
      await pending
    }
    dirtyRef.current = false
    editVersionRef.current += 1
    setSavingLocal(true)
    try {
      await window.studynext.homeworkSubmission.clearDraft(task.id)
      if (probe && probe.questions.length > 0) {
        setAnswers(
          probe.questions.map((question) => ({
            questionKey: question.questionKey,
            questionIndex: question.questionIndex,
            contentMarkdown: '',
            writeMode: question.hasExistingContent ? 'append' : 'replace',
            files: []
          }))
        )
        setActiveQuestionKey(probe.questions[0]?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY)
      } else {
        setAnswers([createEmptyDefaultQuestionAnswer()])
        setActiveQuestionKey(DEFAULT_HOMEWORK_QUESTION_KEY)
      }
      setSourceNoteId(null)
      setPendingImportNote(null)
      setCarryoverDraft(null)
      setUnmatchedAnswers([])
      setStageError(null)
      setSavedHint('已清空本地草稿')
      notify('info', '已清空本题本地草稿')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSavingLocal(false)
    }
  }

  const handleStageToPortal = async (): Promise<void> => {
    if (readOnly || stagingLockRef.current || probingLockRef.current || !hydrated) return
    // Take the synchronous lock before the first await so double clicks cannot stage twice.
    stagingLockRef.current = true
    setStaging(true)
    setStageError(null)
    setProgress(null)
    try {
      // Validate missing local files before attempting upload
      const firstMissingQuestion = answers.find((item) =>
        item.files.some((file) => file.exists === false)
      )
      if (firstMissingQuestion) {
        const missingNames = answers
          .flatMap((item) => item.files)
          .filter((file) => file.exists === false)
          .map((file) => file.name)
        setActiveQuestionKey(firstMissingQuestion.questionKey)
        notify(
          'error',
          `以下本地附件已移动或删除，请先移除或重新选择：${missingNames.slice(0, 3).join('、')}${
            missingNames.length > 3 ? ` 等 ${missingNames.length} 个文件` : ''
          }`
        )
        return
      }

      // Every preserved draft must be resolved explicitly before staging.
      if (unmatchedAnswers.length > 0) {
        notify(
          'info',
          `还有 ${unmatchedAnswers.length} 条保留的旧草稿未处理，请先「合并到当前题」或「忽略」后再上传`
        )
        return
      }

      // Validate at least one non-empty answer or attachment
      if (!hasAnyDraftContent) {
        notify('info', '请先填写作答正文或添加至少一个本地文件')
        return
      }

      // Flush local draft immediately before staging; abort when the save failed.
      const saved = await persistDraftNow(true)
      if (!saved) {
        notify('error', '本地草稿保存失败，已中止上传以避免丢失作答内容')
        return
      }

      const probedKeys =
        probe && probe.questions.length > 0
          ? new Set(probe.questions.map((question) => question.questionKey))
          : null
      const stagedAnswers = probedKeys
        ? answers.filter((item) => probedKeys.has(item.questionKey))
        : answers
      const reviewedFingerprint = probe?.probeFingerprint
      const confirmedReview = Boolean(probe && probe.questions.length > 0 && !probe.needsLogin)
      const request: HomeworkStageRequest = {
        taskId: task.id,
        confirmedReview,
        ...(reviewedFingerprint ? { reviewedFingerprint } : {}),
        autoSaveCloudDraft,
        answers: stagedAnswers.map((item) => ({
          questionKey: item.questionKey,
          contentMarkdown: item.contentMarkdown,
          writeMode: item.writeMode,
          fileIds: item.files.map((file) => file.id),
          filePaths: item.files.map((file) => file.filePath)
        }))
      }

      const result = await window.studynext.homeworkSubmission.stageToPortal(request)
      switch (result.status) {
        case 'staged':
        case 'partial': {
          setLastStagedAt(new Date().toISOString())
          setCarryoverDraft(null)
          onStaged(result, task)
          break
        }
        case 'needs_review': {
          if (result.probe) {
            const reconciled = reconcileAnswersWithProbe(
              latestDraftRef.current.answers,
              result.probe
            )
            setProbe(result.probe)
            setAnswers(reconciled.answers)
            setUnmatchedAnswers(reconciled.unmatchedAnswers)
            setActiveQuestionKey(reconciled.activeQuestionKey)
            setCarryoverDraft(reconciled.carryover)
            markDirty()
          }
          const reasons =
            result.reviewReasons && result.reviewReasons.length > 0
              ? result.reviewReasons
              : result.probe
                ? deriveReviewReasonsFromProbe(result.probe)
                : []
          setReviewReasons(reasons)
          setStageError(null)
          notify('info', result.message || '已读取学习通题目与模板，请确认后再上传')
          break
        }
        case 'needs_login': {
          notify('info', result.message || '当前学习通会话未登录，请先登录后重试')
          onNeedsLogin()
          break
        }
        case 'failed': {
          const message = result.message || '上传到学习通提交区失败，请稍后重试'
          setStageError({
            message,
            failedFiles: result.failedFiles.map((file) => ({
              name: file.name,
              reason: file.reason
            })),
            warnings: [...result.warnings]
          })
          notify('error', message)
          break
        }
      }
    } catch (error) {
      const message = errorMessage(error)
      setStageError({ message, failedFiles: [], warnings: [] })
      notify('error', message)
    } finally {
      stagingLockRef.current = false
      setStaging(false)
      setProgress(null)
    }
  }

  const handleRequestClose = async (): Promise<void> => {
    if (closeLockRef.current) return
    if (stagingLockRef.current || probingLockRef.current) {
      notify(
        'info',
        stagingLockRef.current ? '正在上传到学习通提交区，请等待完成' : '正在读取作业题目，请稍候'
      )
      return
    }
    closeLockRef.current = true
    setClosing(true)
    try {
      // Lock editing first, then flush any in-flight save and any remaining dirty
      // state until both are clean so no keystroke can be dropped during close.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const inFlight = inFlightSaveRef.current
        if (inFlight) {
          const inFlightOk = await inFlight
          if (!inFlightOk) {
            notify(
              'error',
              '本地草稿上一次自动保存失败，已阻止关闭以避免丢失作答；请重试保存或先复制内容'
            )
            return
          }
        }
        if (!readOnly && hydrated && dirtyRef.current) {
          const ok = await persistDraftNow(true)
          if (!ok) {
            notify('error', '本地草稿保存失败，已阻止关闭以避免丢失作答；请重试保存或先复制内容')
            return
          }
        }
        if (!inFlightSaveRef.current && (readOnly || !hydrated || !dirtyRef.current)) {
          break
        }
      }
      if (inFlightSaveRef.current || (!readOnly && hydrated && dirtyRef.current)) {
        notify('error', '本地草稿仍有未落盘的更改，已阻止关闭；请稍后重试')
        return
      }
      onClose()
    } finally {
      closeLockRef.current = false
      setClosing(false)
    }
  }

  const showProbedTabs = Boolean(probe && probe.questions.length > 1)
  const showSavedMultiTabs = !probe && visibleSavedAnswers.length > 1
  const showCarryoverBar = Boolean(
    carryoverDraft &&
    probe &&
    probe.questions.length > 1 &&
    activeProbedQuestion &&
    activeProbedQuestion.questionKey !== probe.questions[0]?.questionKey
  )
  const showTemplateCard = Boolean(
    activeProbedQuestion &&
    (activeProbedQuestion.hasExistingContent || activeProbedQuestion.existingAttachments.length > 0)
  )
  const promptLines = activeProbedQuestion ? formatPromptLines(activeProbedQuestion.promptText) : []
  const primaryButtonLabel = staging
    ? '正在上传到提交区…'
    : reviewReasons.length > 0 || probe !== null
      ? '确认上传并暂存，去提交'
      : '一键上传到提交区并去确认'

  const progressText =
    progress?.message ||
    (closing
      ? '正在保存本地草稿并关闭…'
      : probing
        ? '正在后台打开学习通作业页并读取题目与模板…'
        : '正在将正文与附件填入学习通提交区，请稍候…')

  const modalSubtitle =
    '在本地整理作答正文与待交附件，一键填入学习通提交区并暂存，最终提交始终由你本人确认'

  return (
    <Modal
      wide
      title="作业准备与一键上传"
      subtitle={modalSubtitle}
      closeOnEscape={!busy && !noteMenuOpen}
      onClose={() => void handleRequestClose()}
      footer={
        <>
          {busy ? (
            <div className="hw-progress-strip hw-progress-bar" role="status" aria-live="polite">
              <Loader2 size={14} className="spin" aria-hidden="true" />
              <span className="hw-progress-text">{progressText}</span>
              {progress?.fileTotal && progress.fileTotal > 0 ? (
                <span className="hw-progress-file-pill">
                  附件 {progress.fileIndex ?? 0}/{progress.fileTotal}
                  {progress.currentFile ? ` · ${progress.currentFile}` : ''}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="hw-footer-row">
            <div className="hw-footer-left">
              <label className="hw-autosave-check">
                <input
                  type="checkbox"
                  checked={autoSaveCloudDraft}
                  disabled={readOnly || busy || !hydrated}
                  onChange={(event) => {
                    markDirty()
                    setAutoSaveCloudDraft(event.target.checked)
                  }}
                />
                <span>上传完成后自动点击一次「暂时保存」（推荐）</span>
              </label>
              {savingLocal || savedHint ? (
                <span className="hw-saved-hint" aria-live="polite">
                  {savingLocal ? '正在保存本地草稿…' : savedHint}
                </span>
              ) : null}
            </div>

            <div className="hw-footer-actions">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleClearDraft()}
                disabled={busy || readOnly || !hydrated}
              >
                清空本地草稿
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void persistDraftNow(false)}
                disabled={busy || readOnly || !hydrated}
              >
                保存草稿
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleStageToPortal()}
                disabled={busy || readOnly || !hydrated}
              >
                {staging ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : (
                  <UploadCloud size={14} aria-hidden="true" />
                )}
                {primaryButtonLabel}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleRequestClose()}
                disabled={savingLocal || closing}
              >
                关闭
              </Button>
            </div>
          </div>
        </>
      }
    >
      <div className="hw-workbench">
        {!hydrated && !loadError ? (
          <div className="hw-loading-strip" role="status" aria-live="polite">
            <Loader2 size={14} className="spin" aria-hidden="true" />
            <span>正在恢复本地草稿、附件与题目状态，恢复完成前暂不可编辑…</span>
          </div>
        ) : null}

        {loadError ? (
          <div className="hw-inline-error" role="alert">
            <div className="hw-inline-error-head">
              <AlertTriangle size={15} aria-hidden="true" />
              <strong>本地草稿读取失败，已锁定编辑</strong>
              <Button variant="secondary" size="sm" onClick={reloadDraft}>
                <RefreshCw size={12} aria-hidden="true" /> 重新加载草稿
              </Button>
            </div>
            <p className="hw-inline-error-message">{loadError}</p>
            <p className="hw-inline-error-message">
              为避免用空白草稿覆盖数据库中已保存的真实内容，恢复成功前不会启用编辑与上传；请点击「重新加载草稿」重试。
            </p>
          </div>
        ) : null}

        {/* Top Summary Bar */}
        <section className="hw-workbench-head" aria-label="作业概要">
          <div className="hw-workbench-meta">
            <h3 className="hw-task-title">{task.title}</h3>
            <div className="hw-task-chips">
              <Badge tone="neutral">
                {course
                  ? course.className
                    ? `${course.name} · ${course.className}`
                    : course.name
                  : '未关联课程'}
              </Badge>
              <span className="hw-meta-pill">
                <Clock size={12} aria-hidden="true" />
                {dueLabel
                  ? `截止 ${dueLabel}${remainingLabel ? ` · ${remainingLabel}` : ''}`
                  : '截止时间待确认'}
              </span>
              {totalStagedFiles > 0 ? (
                <span className="hw-meta-pill">
                  <Paperclip size={12} aria-hidden="true" />
                  已添加 {totalStagedFiles} 个附件
                </span>
              ) : null}
              {lastStagedAt ? (
                <Badge tone="success">
                  <CheckCircle2 size={11} aria-hidden="true" /> 上次暂存{' '}
                  {relativeTime(lastStagedAt)}
                </Badge>
              ) : null}
              {readOnly ? <Badge tone="warning">只读模式</Badge> : null}
            </div>
          </div>

          <div className="hw-workbench-head-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void handleProbePage()}
              disabled={busy || !hydrated}
            >
              {probing ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : probe ? (
                <RefreshCw size={13} aria-hidden="true" />
              ) : (
                <FileSearch size={13} aria-hidden="true" />
              )}
              {probing ? '正在读取题目…' : probe ? '重新读取题目与模板' : '读取作业题目与模板'}
            </Button>
          </div>
        </section>

        {/* Initial Import Note Conflict Banner */}
        {pendingImportNote ? (
          <div className="hw-import-banner" role="region" aria-label="关联笔记导入提示">
            <div className="hw-import-banner-copy">
              <NotebookPen size={14} aria-hidden="true" />
              <span>
                已带入关联笔记《<strong>{pendingImportNote.title || '未命名笔记'}</strong>
                》，当前草稿已有内容，点击覆盖或追加：
              </span>
            </div>
            <div className="hw-import-banner-actions">
              <Button
                variant="secondary"
                size="sm"
                disabled={readOnly || busy || !hydrated}
                onClick={() => handleApplyPendingImportNote('append')}
              >
                追加到末尾
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={readOnly || busy || !hydrated}
                onClick={() => handleApplyPendingImportNote('replace')}
              >
                覆盖当前内容
              </Button>
              <button
                type="button"
                className="hw-icon-dismiss"
                aria-label="忽略导入提示"
                onClick={() => setPendingImportNote(null)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        ) : null}

        {/* Review Banner */}
        {reviewReasons.length > 0 ? (
          <div className="hw-review-banner" role="alert">
            <div className="hw-review-banner-icon" aria-hidden="true">
              <AlertTriangle size={16} />
            </div>
            <div className="hw-review-banner-body">
              <div className="hw-review-banner-title">上传前请先核对学习通题目与模板</div>
              <ul className="hw-review-banner-list">
                {reviewReasons.includes('multiple_questions') ? (
                  <li>
                    检测到该作业共有 {probe?.questions.length ?? 0}{' '}
                    道主观题，已读取并按题号排好版，请逐题核对作答正文与待交文件后点击确认上传。
                  </li>
                ) : null}
                {reviewReasons.includes('existing_content') ? (
                  <li>
                    检测到目标答题框中已有内容（如老师模板或云端草稿），已在下方展示原内容；你可以一键「载入模板到编辑区」或在原内容后「追加」/「覆盖」。
                  </li>
                ) : null}
                {reviewReasons.includes('no_subjective_questions') ? (
                  <li>
                    当前作业页未检测到主观题富文本答题框（可能全为客观题或已截止），建议直接进入官方页面作答。
                  </li>
                ) : null}
              </ul>
              {probe && probe.warnings.length > 0 ? (
                <div className="hw-review-warnings">
                  {probe.warnings.map((warning, idx) => (
                    <span key={`probe-warn-${idx}`} className="hw-review-warning-item">
                      · {warning}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Staging Failure Details (kept open so the user can retry) */}
        {stageError ? (
          <div className="hw-inline-error" role="alert">
            <div className="hw-inline-error-head">
              <AlertTriangle size={15} aria-hidden="true" />
              <strong>本次上传未完成，可修正后重试</strong>
              <button
                type="button"
                className="hw-icon-dismiss"
                aria-label="关闭失败详情"
                onClick={() => setStageError(null)}
              >
                <X size={14} />
              </button>
            </div>
            <p className="hw-inline-error-message">{stageError.message}</p>
            {stageError.failedFiles.length > 0 ? (
              <ul className="hw-inline-error-list">
                {stageError.failedFiles.map((file, idx) => (
                  <li key={`stage-failed-${idx}-${file.name}`}>
                    <span className="hw-inline-error-file">{file.name}</span>
                    <span className="hw-inline-error-reason">{file.reason}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {stageError.warnings.length > 0 ? (
              <div className="hw-inline-error-warnings">
                {stageError.warnings.map((warning, idx) => (
                  <span key={`stage-warn-${idx}`}>· {warning}</span>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Preserved drafts that no longer match a probed question */}
        {unmatchedAnswers.length > 0 ? (
          <section className="hw-unmatched-banner" aria-label="保留的未匹配草稿">
            <div className="hw-unmatched-head">
              <AlertTriangle size={15} aria-hidden="true" />
              <div className="hw-unmatched-head-copy">
                <strong>检测到 {unmatchedAnswers.length} 条未匹配到当前题号的本地草稿</strong>
                <span>
                  已完整保留正文与附件，不会自动删除或写入学习通；请合并到当前题或手动忽略。
                </span>
              </div>
            </div>
            <ul className="hw-unmatched-list">
              {unmatchedAnswers.map((entry) => {
                const snippet = entry.contentMarkdown.trim()
                return (
                  <li key={`unmatched-${entry.questionKey}`} className="hw-unmatched-item">
                    <div className="hw-unmatched-info">
                      <span className="hw-unmatched-label">
                        {entry.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY
                          ? '原默认草稿'
                          : `原第 ${entry.questionIndex} 题`}
                        {entry.files.length > 0 ? ` · ${entry.files.length} 个附件` : ''}
                      </span>
                      <span className="hw-unmatched-snippet">
                        {snippet
                          ? `${snippet.slice(0, 120)}${snippet.length > 120 ? '…' : ''}`
                          : '（仅包含本地附件）'}
                      </span>
                    </div>
                    <div className="hw-unmatched-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={readOnly || busy || !hydrated}
                        onClick={() => handleMergeUnmatchedAnswer(entry)}
                      >
                        合并到当前题
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={readOnly || busy || !hydrated}
                        onClick={() => handleIgnoreUnmatchedAnswer(entry)}
                      >
                        忽略
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {/* Multi-Question Formatted Switcher (Probed) */}
        {showProbedTabs && probe ? (
          <div className="hw-question-tabs" role="tablist" aria-label="主观题列表">
            {probe.questions.map((question) => {
              const matched = answers.find((item) => item.questionKey === question.questionKey)
              const isActive = activeAnswer.questionKey === question.questionKey
              const hasTemplate =
                question.hasExistingContent || question.existingAttachments.length > 0
              const hasFilled = Boolean(matched && matched.contentMarkdown.trim().length > 0)
              const fileCount = matched?.files.length ?? 0

              return (
                <button
                  key={question.questionKey}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={isActive ? 'hw-question-tab is-active' : 'hw-question-tab'}
                  disabled={!hydrated || closing}
                  onClick={() => setActiveQuestionKey(question.questionKey)}
                >
                  <span className="hw-question-tab-label">
                    第 {question.questionIndex} 题 · {question.typeLabel || '主观题'}
                  </span>
                  <span className="hw-question-tab-badges">
                    {hasTemplate ? <span className="hw-q-pill-tag is-template">含模板</span> : null}
                    {hasFilled ? <span className="hw-q-pill-tag is-filled">已填</span> : null}
                    {fileCount > 0 ? (
                      <span className="hw-q-pill-tag is-files">{fileCount} 附件</span>
                    ) : null}
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}

        {/* Saved Multi-Question Switcher (before probing) */}
        {showSavedMultiTabs ? (
          <div className="hw-question-tabs" role="tablist" aria-label="已保存分题草稿">
            {visibleSavedAnswers.map((item) => {
              const isActive = activeAnswer.questionKey === item.questionKey
              const hasFilled = item.contentMarkdown.trim().length > 0
              return (
                <button
                  key={item.questionKey}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={isActive ? 'hw-question-tab is-active' : 'hw-question-tab'}
                  disabled={!hydrated || closing}
                  onClick={() => setActiveQuestionKey(item.questionKey)}
                >
                  <span className="hw-question-tab-label">第 {item.questionIndex} 题</span>
                  <span className="hw-question-tab-badges">
                    {hasFilled ? <span className="hw-q-pill-tag is-filled">已填</span> : null}
                    {item.files.length > 0 ? (
                      <span className="hw-q-pill-tag is-files">{item.files.length} 附件</span>
                    ) : null}
                  </span>
                </button>
              )
            })}
          </div>
        ) : null}

        {/* Objective Questions Summary */}
        {probe && probe.objectiveQuestionCount > 0 ? (
          <div className="hw-objective-hint">
            <Info size={13} aria-hidden="true" />
            <span>
              另含 <strong>{probe.objectiveQuestionCount}</strong>{' '}
              道客观题，上传后可在官方页一并勾选提交。
            </span>
          </div>
        ) : null}

        {/* Carryover Quick Move/Copy for Multi-Question Probed Drafts */}
        {showCarryoverBar && activeProbedQuestion ? (
          <div className="hw-carryover-bar">
            <span>
              读取题目之前编写的默认草稿已保留在第 1 题，可一键移入第{' '}
              {activeProbedQuestion.questionIndex} 题：
            </span>
            <div className="hw-carryover-actions">
              <Button
                variant="secondary"
                size="sm"
                disabled={readOnly || busy || !hydrated}
                onClick={() => handleMoveCarryoverToQuestion('move')}
              >
                移到本题
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={readOnly || busy || !hydrated}
                onClick={() => handleMoveCarryoverToQuestion('copy')}
              >
                复制到本题
              </Button>
              <button
                type="button"
                className="hw-icon-dismiss"
                aria-label="关闭草稿转移提示"
                onClick={() => setCarryoverDraft(null)}
              >
                <X size={13} />
              </button>
            </div>
          </div>
        ) : null}

        {/* Per-Question Prompt Card */}
        {activeProbedQuestion ? (
          <section className="hw-prompt-card" aria-label="题目要求">
            <div className="hw-card-head">
              <div className="hw-card-head-left">
                <span className="hw-card-title">第 {activeProbedQuestion.questionIndex} 题</span>
                <Badge tone="info">{activeProbedQuestion.typeLabel || '主观题'}</Badge>
              </div>
              {!activeProbedQuestion.hasFileUploader ? (
                <Badge tone="neutral">仅支持正文作答</Badge>
              ) : null}
            </div>
            <div className="hw-prompt-body">
              {promptLines.length > 0 ? (
                promptLines.map((line, index) => (
                  <p
                    key={`prompt-line-${index}`}
                    className={line.startsWith('•') ? 'hw-prompt-line is-bullet' : 'hw-prompt-line'}
                  >
                    {line}
                  </p>
                ))
              ) : (
                <p className="hw-prompt-empty">
                  学习通页面未提供可解析的纯文本题干，可对照原页面或模板进行作答。
                </p>
              )}
            </div>
          </section>
        ) : null}

        {/* Existing Template / Cloud Draft Card */}
        {showTemplateCard && activeProbedQuestion ? (
          <section className="hw-template-card" aria-label="学习通已有模板与云端草稿">
            <div className="hw-card-head">
              <div className="hw-card-head-left">
                <span className="hw-card-title">学习通答题框已有内容 / 模板</span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  readOnly || busy || !hydrated || !activeProbedQuestion.existingContentText.trim()
                }
                onClick={handleLoadTemplateToEditor}
              >
                载入模板到编辑区
              </Button>
            </div>

            <div className="hw-template-body">
              {activeProbedQuestion.existingContentText.trim() ? (
                <pre className="hw-template-pre">{activeProbedQuestion.existingContentText}</pre>
              ) : (
                <p className="hw-template-empty">
                  学习通原答题框包含富文本/图片或附件内容，建议核对后再选择写入方式。
                </p>
              )}

              {activeProbedQuestion.existingAttachments.length > 0 ? (
                <div className="hw-cloud-attachments">
                  {activeProbedQuestion.existingAttachments.map((att, idx) => (
                    <span key={`cloud-att-${att.objectId ?? idx}`} className="hw-cloud-att-pill">
                      <Paperclip size={11} aria-hidden="true" />
                      云端已有附件：{att.name}
                      {att.size ? ` (${att.size})` : ''}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="hw-template-mode-row">
              <span className="hw-template-mode-label">正文写入方式</span>
              <div className="hw-mode-switch" role="radiogroup" aria-label="正文写入方式">
                <button
                  type="button"
                  role="radio"
                  aria-checked={activeAnswer.writeMode === 'append'}
                  className={activeAnswer.writeMode === 'append' ? 'active' : ''}
                  disabled={readOnly || busy || !hydrated}
                  onClick={() => handleWriteModeChange('append')}
                >
                  追加到原内容末尾
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={activeAnswer.writeMode === 'replace'}
                  className={activeAnswer.writeMode === 'replace' ? 'active' : ''}
                  disabled={readOnly || busy || !hydrated}
                  onClick={() => handleWriteModeChange('replace')}
                >
                  覆盖原内容
                </button>
              </div>
            </div>
          </section>
        ) : null}

        {/* Local Markdown Editor Card */}
        <section className="hw-editor-card" aria-label="本地作答编辑区">
          <div className="hw-editor-bar">
            <div className="hw-editor-bar-left">
              <span className="hw-card-title">
                作答正文（支持 Markdown，上传时自动转为干净排版）
              </span>
              <span className="hw-char-count">
                {activeAnswer.contentMarkdown.length} / {MAX_HOMEWORK_CONTENT_LENGTH} 字
              </span>
            </div>

            <div className="hw-editor-bar-right">
              {linkedNotes.length > 0 ? (
                <div className="hw-note-picker" ref={noteMenuRef}>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={readOnly || busy || !hydrated}
                    aria-expanded={noteMenuOpen}
                    onClick={() => setNoteMenuOpen((open) => !open)}
                  >
                    <NotebookPen size={12} aria-hidden="true" />
                    从关联笔记导入
                    <ChevronDown size={12} aria-hidden="true" />
                  </Button>

                  {noteMenuOpen ? (
                    <div className="hw-note-popover" role="menu" aria-label="选择要导入的关联笔记">
                      <div className="hw-note-popover-head">
                        选择笔记导入到当前作答（共 {linkedNotes.length} 篇）
                      </div>
                      <div className="hw-note-popover-list">
                        {linkedNotes.map((note) => {
                          const editorHasText = activeAnswer.contentMarkdown.trim().length > 0
                          return (
                            <div key={note.id} className="hw-note-popover-item">
                              <div className="hw-note-popover-info">
                                <span className="hw-note-popover-title">
                                  {note.title || '未命名笔记'}
                                </span>
                                <span className="hw-note-popover-meta">
                                  {STUDY_NOTE_KIND_LABEL[note.kind]} ·{' '}
                                  {relativeTime(note.updatedAt)}
                                </span>
                              </div>
                              <div className="hw-note-popover-ops">
                                {editorHasText ? (
                                  <>
                                    <button
                                      type="button"
                                      className="hw-note-op-btn"
                                      onClick={() => applyNoteToActiveQuestion(note, 'append')}
                                    >
                                      追加
                                    </button>
                                    <button
                                      type="button"
                                      className="hw-note-op-btn is-primary"
                                      onClick={() => applyNoteToActiveQuestion(note, 'replace')}
                                    >
                                      覆盖
                                    </button>
                                  </>
                                ) : (
                                  <button
                                    type="button"
                                    className="hw-note-op-btn is-primary"
                                    onClick={() => applyNoteToActiveQuestion(note, 'replace')}
                                  >
                                    导入
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="hw-mode-switch" role="tablist" aria-label="编辑与预览切换">
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorView === 'edit'}
                  className={editorView === 'edit' ? 'active' : ''}
                  onClick={() => setEditorView('edit')}
                >
                  <Pencil size={11} aria-hidden="true" /> 编辑
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={editorView === 'preview'}
                  className={editorView === 'preview' ? 'active' : ''}
                  onClick={() => setEditorView('preview')}
                >
                  <Eye size={11} aria-hidden="true" /> 预览
                </button>
              </div>
            </div>
          </div>

          {editorView === 'edit' ? (
            <textarea
              className="hw-textarea"
              value={activeAnswer.contentMarkdown}
              readOnly={readOnly}
              disabled={busy || !hydrated}
              maxLength={MAX_HOMEWORK_CONTENT_LENGTH}
              placeholder={
                hydrated
                  ? '在此输入作答正文，支持标题、加粗、列表、引用、代码块与表格；草稿会自动保存在本地…'
                  : '正在恢复本地草稿，请稍候…'
              }
              onChange={(event) => handleContentChange(event.target.value)}
            />
          ) : (
            <div className="hw-preview-box">
              <MarkdownView
                content={activeAnswer.contentMarkdown}
                readOnly
                emptyPlaceholder="暂无作答正文，切换到「编辑」即可开始填写。"
              />
            </div>
          )}
        </section>

        {/* Staged Local Attachments Card */}
        <section className="hw-files-card" aria-label="待交本地附件">
          <div className="hw-card-head">
            <div className="hw-card-head-left">
              <Paperclip size={13} aria-hidden="true" />
              <span className="hw-card-title">待上传到本地提交区的附件</span>
              <span className="hw-count-pill">
                {activeAnswer.files.length} / {MAX_HOMEWORK_FILES_PER_QUESTION}
              </span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={
                readOnly ||
                busy ||
                !hydrated ||
                activeAnswer.files.length >= MAX_HOMEWORK_FILES_PER_QUESTION
              }
              onClick={() => void handlePickFiles()}
            >
              <Plus size={13} aria-hidden="true" /> 选择本地文件
            </Button>
          </div>

          {activeProbedQuestion && !activeProbedQuestion.hasFileUploader ? (
            <div className="hw-inline-info">
              <Info size={13} aria-hidden="true" />
              <span>学习通本题未检测到附件上传框，上传时仅填入正文。</span>
            </div>
          ) : null}

          <div
            className={[
              'hw-dropzone',
              dragActive ? 'is-drag-active' : '',
              readOnly || busy || !hydrated ? 'is-disabled' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            onDragOver={handleDragOver}
            onDragEnter={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDropFiles}
          >
            <UploadCloud size={18} aria-hidden="true" />
            <div className="hw-dropzone-copy">
              <strong>将本地作业文件拖拽到此处</strong>
              <span>
                或点击右上角「选择本地文件」，单文件上限{' '}
                {formatAttachmentBytes(MAX_HOMEWORK_ATTACHMENT_BYTES)}，单题最多{' '}
                {MAX_HOMEWORK_FILES_PER_QUESTION} 个文件
              </span>
            </div>
          </div>

          {activeAnswer.files.length > 0 ? (
            <ul className="hw-file-list">
              {activeAnswer.files.map((file) => {
                const missing = file.exists === false
                return (
                  <li key={file.id} className={missing ? 'hw-file-row is-missing' : 'hw-file-row'}>
                    <span className="hw-file-icon" aria-hidden="true">
                      <FileText size={14} />
                    </span>
                    <div className="hw-file-main">
                      <div className="hw-file-name-row">
                        <span className="hw-file-name" title={file.filePath}>
                          {file.name}
                        </span>
                        {missing ? <Badge tone="danger">文件已移动或删除</Badge> : null}
                      </div>
                      <div className="hw-file-meta">
                        <span>{formatAttachmentBytes(file.sizeBytes)}</span>
                        <span className="hw-file-path" title={file.filePath}>
                          {file.filePath}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="hw-file-remove"
                      disabled={readOnly || busy || !hydrated}
                      aria-label={`移除附件 ${file.name}`}
                      title="移除附件"
                      onClick={() => handleRemoveFile(file.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </section>
      </div>
    </Modal>
  )
}
