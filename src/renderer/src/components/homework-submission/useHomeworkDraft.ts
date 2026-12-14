import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import {
  createEmptyDefaultQuestionAnswer,
  DEFAULT_HOMEWORK_QUESTION_KEY
} from '@shared/homework-submission'
import type {
  HomeworkDraftQuestionAnswer,
  HomeworkDraftSummary,
  HomeworkPageProbeResult,
  HomeworkSubmissionDraftUpsertInput,
  StudyNote
} from '@shared/types'
import { summarizeHomeworkDraft } from '@shared/task-state'
import { errorMessage } from '../../lib/format'
import { clearDraftTransaction, clearQuestionAnswer, flushDraftWrites } from './draft-writes'
import { buildClearedAnswers, buildHydratedDraftState, hasAnswerPayload } from './reconcile'

export interface LatestDraftSnapshot {
  taskId: string
  answers: HomeworkDraftQuestionAnswer[]
  autoSaveCloudDraft: boolean
  sourceNoteId: string | null
  readOnly: boolean
}

export interface UseHomeworkDraftOptions {
  taskId: string
  initialImportNote: StudyNote | null
  readOnly: boolean
  notify: (type: 'success' | 'error' | 'info', text: string) => void
  onResetTaskState: () => void
  onDraftSummaryChange?:
    | ((taskId: string, summary: HomeworkDraftSummary | null) => void)
    | undefined
}

export interface UseHomeworkDraftResult {
  answers: HomeworkDraftQuestionAnswer[]
  setAnswers: Dispatch<SetStateAction<HomeworkDraftQuestionAnswer[]>>
  autoSaveCloudDraft: boolean
  setAutoSaveCloudDraft: Dispatch<SetStateAction<boolean>>
  sourceNoteId: string | null
  setSourceNoteId: Dispatch<SetStateAction<string | null>>
  activeQuestionKey: string
  setActiveQuestionKey: Dispatch<SetStateAction<string>>
  savingLocal: boolean
  savedHint: string | null
  lastStagedAt: string | null
  setLastStagedAt: Dispatch<SetStateAction<string | null>>
  hydrated: boolean
  loadError: string | null
  pendingImportNote: StudyNote | null
  setPendingImportNote: Dispatch<SetStateAction<StudyNote | null>>
  unmatchedAnswers: HomeworkDraftQuestionAnswer[]
  setUnmatchedAnswers: Dispatch<SetStateAction<HomeworkDraftQuestionAnswer[]>>
  visibleSavedAnswers: HomeworkDraftQuestionAnswer[]
  activeAnswer: HomeworkDraftQuestionAnswer
  hasAnyDraftContent: boolean
  totalStagedFiles: number
  latestDraftRef: MutableRefObject<LatestDraftSnapshot>
  markDirty: () => void
  reloadDraft: () => void
  persistDraftNow: (silent: boolean) => Promise<boolean>
  clearLocalDraft: (probe: HomeworkPageProbeResult | null, onCleared: () => void) => Promise<void>
  clearing: boolean
  clearingRef: MutableRefObject<boolean>
  canUndoClear: boolean
  clearCurrentQuestion: (key: string) => void
  undoClear: () => void
  flushPendingDraftForClose: () => Promise<boolean>
}

export function useHomeworkDraft({
  taskId,
  initialImportNote,
  readOnly,
  notify,
  onResetTaskState,
  onDraftSummaryChange
}: UseHomeworkDraftOptions): UseHomeworkDraftResult {
  const [answers, setAnswers] = useState<HomeworkDraftQuestionAnswer[]>(() => [
    createEmptyDefaultQuestionAnswer()
  ])
  const [autoSaveCloudDraft, setAutoSaveCloudDraft] = useState(true)
  const [sourceNoteId, setSourceNoteId] = useState<string | null>(null)
  const [activeQuestionKey, setActiveQuestionKey] = useState<string>(DEFAULT_HOMEWORK_QUESTION_KEY)
  const [savingLocal, setSavingLocal] = useState(false)
  const [savedHint, setSavedHint] = useState<string | null>(null)
  const [lastStagedAt, setLastStagedAt] = useState<string | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [draftReloadToken, setDraftReloadToken] = useState(0)
  const [pendingImportNote, setPendingImportNote] = useState<StudyNote | null>(null)
  const [unmatchedAnswers, setUnmatchedAnswers] = useState<HomeworkDraftQuestionAnswer[]>([])

  const [clearing, setClearing] = useState(false)
  const clearingRef = useRef(false)
  const [undoSnapshot, setUndoSnapshot] = useState<
    | (LatestDraftSnapshot & {
        unmatched: HomeworkDraftQuestionAnswer[]
        lastStagedAt: string | null
        activeQuestionKey: string
      })
    | null
  >(null)
  const aliveRef = useRef(true)
  const saveTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  // Monotonic edit counter: a save may only clear `dirtyRef` when no edit happened
  // while it was in flight, otherwise freshly typed content would be marked clean.
  const editVersionRef = useRef(0)
  // The currently running save (if any) so close/stage can await it instead of
  // racing a second write that could resurrect stale content.
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null)
  const initialNoteHandledRef = useRef(false)
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  const latestDraftRef = useRef<LatestDraftSnapshot>({
    taskId,
    answers,
    autoSaveCloudDraft,
    sourceNoteId,
    readOnly
  })
  latestDraftRef.current = {
    taskId,
    answers,
    autoSaveCloudDraft,
    sourceNoteId,
    readOnly
  }

  const fallbackAnswer = useMemo(() => createEmptyDefaultQuestionAnswer(), [])
  const unmatchedKeySet = useMemo(
    () => new Set(unmatchedAnswers.map((item) => item.questionKey)),
    [unmatchedAnswers]
  )
  const visibleSavedAnswers = useMemo(
    () => answers.filter((item) => !unmatchedKeySet.has(item.questionKey)),
    [answers, unmatchedKeySet]
  )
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
  const hasAnyDraftContent = useMemo(
    () => answers.some((item) => hasAnswerPayload(item)),
    [answers]
  )
  const totalStagedFiles = useMemo(
    () => answers.reduce((sum, item) => sum + item.files.length, 0),
    [answers]
  )

  const markDirty = useCallback((): void => {
    dirtyRef.current = true
    editVersionRef.current += 1
  }, [])

  const reloadDraft = useCallback((): void => {
    setLoadError(null)
    setDraftReloadToken((value) => value + 1)
  }, [])

  const persistDraftNow = useCallback(
    async (silent: boolean): Promise<boolean> => {
      if (latestDraftRef.current.readOnly) return true
      // Serialize writes: a newer payload must never overtake an in-flight one.
      while (!clearingRef.current && inFlightSaveRef.current) {
        await inFlightSaveRef.current
      }
      if (clearingRef.current || !aliveRef.current) return false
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
          const saved = await window.studynext.homeworkSubmission.saveDraft(
            snapshot.taskId,
            payload
          )
          onDraftSummaryChange?.(snapshot.taskId, summarizeHomeworkDraft(saved))
          // Only mark the draft clean when nothing was edited during the save.
          if (!clearingRef.current && editVersionRef.current === versionAtStart) {
            dirtyRef.current = false
          }
          setSavedHint(silent ? '草稿已自动保存到本机' : '草稿已保存到本机')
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
    [notify, onDraftSummaryChange]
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
    onResetTaskState()
    setPendingImportNote(null)
    setSavedHint(null)
    setUnmatchedAnswers([])
    setUndoSnapshot(null)

    void window.studynext.homeworkSubmission
      .getDraft(taskId)
      .then((draft) => {
        if (!alive) return
        const noteToImport =
          initialImportNote && !initialNoteHandledRef.current ? initialImportNote : null
        if (noteToImport) {
          initialNoteHandledRef.current = true
        }
        const hydratedState = buildHydratedDraftState(draft, noteToImport, readOnly)
        if (hydratedState.markDirtyOnLoad) {
          dirtyRef.current = true
        }
        setAnswers(hydratedState.answers)
        setUnmatchedAnswers(hydratedState.unmatchedAnswers)
        setAutoSaveCloudDraft(hydratedState.autoSaveCloudDraft)
        setSourceNoteId(hydratedState.sourceNoteId)
        setLastStagedAt(hydratedState.lastStagedAt)
        setActiveQuestionKey(hydratedState.activeQuestionKey)
        setPendingImportNote(hydratedState.pendingImportNote)
        setSavedHint(hydratedState.savedHint)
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
  }, [taskId, initialImportNote, readOnly, notify, draftReloadToken, onResetTaskState])

  // Debounced auto-save after edits (500ms)
  useEffect(() => {
    if (!hydrated || readOnly || clearing || !dirtyRef.current) return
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
  }, [answers, autoSaveCloudDraft, sourceNoteId, hydrated, readOnly, clearing, persistDraftNow])

  // Flush unsaved draft on unmount
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      const snapshot = latestDraftRef.current
      if (dirtyRef.current && !snapshot.readOnly && !clearingRef.current) {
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

  const clearLocalDraft = useCallback(
    async (probe: HomeworkPageProbeResult | null, onCleared: () => void): Promise<void> => {
      if (readOnly || clearingRef.current) return
      clearingRef.current = true
      setClearing(true)
      const snapshot = {
        ...latestDraftRef.current,
        unmatched: unmatchedAnswers,
        lastStagedAt,
        activeQuestionKey
      }
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      // Let an in-flight autosave finish first, otherwise it could re-create the
      // row after clearDraft deleted it.
      try {
        await clearDraftTransaction(dirtyRef, inFlightSaveRef.current, () =>
          window.studynext.homeworkSubmission.clearDraft(taskId)
        )
        editVersionRef.current += 1
        if (!aliveRef.current) return
        setUndoSnapshot(snapshot)
        setLastStagedAt(null)
        onDraftSummaryChange?.(taskId, null)
        const cleared = buildClearedAnswers(probe)
        setAnswers(cleared.answers)
        setActiveQuestionKey(cleared.activeQuestionKey)
        setSourceNoteId(null)
        setPendingImportNote(null)
        setUnmatchedAnswers([])
        onCleared()
        setSavedHint('已清空整份作业本地草稿')
        notify('info', '已清空整份作业本地草稿')
      } catch (error) {
        notify('error', errorMessage(error))
        if (!aliveRef.current && dirtyRef.current) {
          const { answers, autoSaveCloudDraft, sourceNoteId } = snapshot
          await window.studynext.homeworkSubmission
            .saveDraft(taskId, { answers, autoSaveCloudDraft, sourceNoteId })
            .catch((saveError: unknown) => notify('error', errorMessage(saveError)))
        }
      } finally {
        clearingRef.current = false
        if (aliveRef.current) setClearing(false)
      }
    },
    [
      notify,
      onDraftSummaryChange,
      taskId,
      readOnly,
      unmatchedAnswers,
      lastStagedAt,
      activeQuestionKey
    ]
  )

  const clearCurrentQuestion = (key: string): void => {
    if (readOnly || clearingRef.current) return
    setUndoSnapshot({
      ...latestDraftRef.current,
      unmatched: unmatchedAnswers,
      lastStagedAt,
      activeQuestionKey
    })
    markDirty()
    setAnswers((current) => clearQuestionAnswer(current, key))
    setSavedHint('已清空本题本地草稿')
    notify('info', '已清空本题本地草稿')
  }

  const undoClear = (): void => {
    if (!undoSnapshot || readOnly || clearingRef.current) return
    markDirty()
    setAnswers(undoSnapshot.answers)
    setUnmatchedAnswers(undoSnapshot.unmatched)
    setActiveQuestionKey(undoSnapshot.activeQuestionKey)
    setLastStagedAt(undoSnapshot.lastStagedAt)
    setAutoSaveCloudDraft(undoSnapshot.autoSaveCloudDraft)
    setSourceNoteId(undoSnapshot.sourceNoteId)
    setUndoSnapshot(null)
    notify('info', '已恢复清空前的本地草稿')
  }

  const flushPendingDraftForClose = useCallback(async (): Promise<boolean> => {
    if (clearingRef.current) return false
    // The modal locks editing before it flushes.
    const result = await flushDraftWrites(dirtyRef, inFlightSaveRef, !readOnly && hydrated, () =>
      persistDraftNow(true)
    )
    if (result === 'clean') return true
    notify(
      'error',
      result === 'pending'
        ? '本地草稿仍有未落盘的更改，已阻止关闭；请稍后重试'
        : '本地草稿保存失败，已阻止关闭以避免丢失作答；请重试保存或先复制内容'
    )
    return false
  }, [hydrated, notify, persistDraftNow, readOnly])

  return {
    answers,
    setAnswers,
    autoSaveCloudDraft,
    setAutoSaveCloudDraft,
    sourceNoteId,
    setSourceNoteId,
    activeQuestionKey,
    setActiveQuestionKey,
    savingLocal,
    savedHint,
    lastStagedAt,
    setLastStagedAt,
    hydrated,
    loadError,
    pendingImportNote,
    setPendingImportNote,
    unmatchedAnswers,
    setUnmatchedAnswers,
    visibleSavedAnswers,
    activeAnswer,
    hasAnyDraftContent,
    totalStagedFiles,
    latestDraftRef,
    markDirty,
    reloadDraft,
    persistDraftNow,
    clearLocalDraft,
    clearing,
    clearingRef,
    canUndoClear: undoSnapshot !== null,
    clearCurrentQuestion,
    undoClear,
    flushPendingDraftForClose
  }
}
