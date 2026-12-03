import {
  createEmptyDefaultQuestionAnswer,
  DEFAULT_HOMEWORK_QUESTION_KEY,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  MAX_HOMEWORK_FILES_PER_QUESTION
} from '@shared/homework-submission'
import type {
  HomeworkDraftLocalFile,
  HomeworkDraftQuestionAnswer,
  HomeworkPageProbeResult,
  HomeworkStageRequest,
  HomeworkStageReviewReason,
  HomeworkSubmissionDraft,
  StudyNote
} from '@shared/types'
import { relativeTime } from '../../lib/format'

export interface CarryoverDraftSnapshot {
  contentMarkdown: string
  files: HomeworkDraftLocalFile[]
}

export interface StageFailureDetails {
  message: string
  failedFiles: Array<{ name: string; reason: string }>
  warnings: string[]
}

export interface ReconcileProbeResult {
  answers: HomeworkDraftQuestionAnswer[]
  unmatchedAnswers: HomeworkDraftQuestionAnswer[]
  activeQuestionKey: string
  carryover: CarryoverDraftSnapshot | null
}

export interface MergeLocalFilesResult {
  next: HomeworkDraftLocalFile[]
  addedCount: number
  duplicateCount: number
  truncatedCount: number
}

export interface AnswerMergePlan {
  appendedContent: string
  mergedFiles: MergeLocalFilesResult
  textFits: boolean
  filesFit: boolean
  fitsFully: boolean
}

export interface HydratedDraftState {
  answers: HomeworkDraftQuestionAnswer[]
  unmatchedAnswers: HomeworkDraftQuestionAnswer[]
  autoSaveCloudDraft: boolean
  sourceNoteId: string | null
  lastStagedAt: string | null
  activeQuestionKey: string
  pendingImportNote: StudyNote | null
  savedHint: string | null
  markDirtyOnLoad: boolean
}

export const MAX_HOMEWORK_CONTENT_LENGTH = 100_000

export const LOGIN_ERROR_RE =
  /未登录|重新登录|登录已过期|登录已失效|登录状态已失效|请先登录|登录学习通|会话已过期|login/i

export function clampAnswerContent(value: string): string {
  return value.length > MAX_HOMEWORK_CONTENT_LENGTH
    ? value.slice(0, MAX_HOMEWORK_CONTENT_LENGTH)
    : value
}

export function normalizePathKey(filePath: string): string {
  return filePath.trim().toLowerCase()
}

export function sameFileSet(
  left: HomeworkDraftLocalFile[],
  right: HomeworkDraftLocalFile[]
): boolean {
  if (left.length !== right.length) return false
  const leftKeys = left.map((file) => normalizePathKey(file.filePath)).sort()
  const rightKeys = right.map((file) => normalizePathKey(file.filePath)).sort()
  return leftKeys.every((key, index) => key === rightKeys[index])
}

export function hasAnswerPayload(answer: HomeworkDraftQuestionAnswer | undefined): boolean {
  if (!answer) return false
  return answer.contentMarkdown.trim().length > 0 || answer.files.length > 0
}

export function appendMarkdown(existing: string, incoming: string): string {
  const left = existing.trimEnd()
  const right = incoming.trim()
  if (!left) return right
  if (!right) return existing
  return `${left}\n\n${right}`
}

export function deriveReviewReasonsFromProbe(
  probe: HomeworkPageProbeResult
): HomeworkStageReviewReason[] {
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

export function reconcileAnswersWithProbe(
  currentAnswers: HomeworkDraftQuestionAnswer[],
  probe: HomeworkPageProbeResult
): ReconcileProbeResult {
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

export function mergeLocalFiles(
  existing: HomeworkDraftLocalFile[],
  incoming: HomeworkDraftLocalFile[]
): MergeLocalFilesResult {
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

export function planAnswerMerge(
  target: Pick<HomeworkDraftQuestionAnswer, 'contentMarkdown' | 'files'>,
  incoming: Pick<HomeworkDraftQuestionAnswer, 'contentMarkdown' | 'files'>
): AnswerMergePlan {
  const appendedContent = appendMarkdown(target.contentMarkdown, incoming.contentMarkdown)
  const mergedFiles = mergeLocalFiles(target.files, incoming.files)
  const targetFileKeys = new Set(target.files.map((file) => normalizePathKey(file.filePath)))
  const uniqueIncomingCount = incoming.files.filter((file) => {
    const key = normalizePathKey(file.filePath)
    return key.length > 0 && !targetFileKeys.has(key)
  }).length
  const textFits = appendedContent.length <= MAX_HOMEWORK_CONTENT_LENGTH
  const filesFit =
    mergedFiles.truncatedCount === 0 &&
    mergedFiles.next.length === target.files.length + uniqueIncomingCount &&
    mergedFiles.next.length <= MAX_HOMEWORK_FILES_PER_QUESTION

  return {
    appendedContent,
    mergedFiles,
    textFits,
    filesFit,
    fitsFully: textFits && filesFit
  }
}

export function partitionLocalFilesBySize(files: HomeworkDraftLocalFile[]): {
  oversized: HomeworkDraftLocalFile[]
  valid: HomeworkDraftLocalFile[]
} {
  const oversized = files.filter((file) => file.sizeBytes > MAX_HOMEWORK_ATTACHMENT_BYTES)
  const valid = files.filter((file) => file.sizeBytes <= MAX_HOMEWORK_ATTACHMENT_BYTES)
  return { oversized, valid }
}

export function findMissingLocalFiles(answers: HomeworkDraftQuestionAnswer[]): {
  firstMissingQuestion: HomeworkDraftQuestionAnswer | undefined
  missingNames: string[]
} {
  const firstMissingQuestion = answers.find((item) =>
    item.files.some((file) => file.exists === false)
  )
  const missingNames = firstMissingQuestion
    ? answers
        .flatMap((item) => item.files)
        .filter((file) => file.exists === false)
        .map((file) => file.name)
    : []
  return { firstMissingQuestion, missingNames }
}

export function buildHydratedDraftState(
  draft: HomeworkSubmissionDraft | null,
  initialImportNote: StudyNote | null,
  readOnly: boolean
): HydratedDraftState {
  const baseAnswers =
    draft && draft.answers.length > 0 ? draft.answers : [createEmptyDefaultQuestionAnswer()]
  let nextAnswers = baseAnswers
  let nextSourceNoteId = draft?.sourceNoteId ?? null
  let nextPendingNote: StudyNote | null = null
  let nextHint: string | null = draft ? `已恢复草稿（${relativeTime(draft.updatedAt)}）` : null
  let markDirtyOnLoad = false

  if (initialImportNote) {
    const noteContent = initialImportNote.content.trim()
    const target = baseAnswers[0]
    if (noteContent && target) {
      const existingContent = target.contentMarkdown.trim()
      if (!existingContent) {
        nextAnswers = baseAnswers.map((item, idx) =>
          idx === 0 ? { ...item, contentMarkdown: noteContent } : item
        )
        nextSourceNoteId = initialImportNote.id
        markDirtyOnLoad = !readOnly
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
          (item) => item.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY && hasAnswerPayload(item)
        )
        .map((item) => ({
          ...item,
          files: item.files.map((file) => ({ ...file }))
        }))
    : []
  const firstVisibleAnswer = hasNamedQuestion
    ? nextAnswers.find((item) => item.questionKey !== DEFAULT_HOMEWORK_QUESTION_KEY)
    : nextAnswers[0]

  return {
    answers: nextAnswers,
    unmatchedAnswers: restoredUnmatched,
    autoSaveCloudDraft: draft ? draft.autoSaveCloudDraft : true,
    sourceNoteId: nextSourceNoteId,
    lastStagedAt: draft?.lastStagedAt ?? null,
    activeQuestionKey: firstVisibleAnswer?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY,
    pendingImportNote: nextPendingNote,
    savedHint: nextHint,
    markDirtyOnLoad
  }
}

export function buildClearedAnswers(probe: HomeworkPageProbeResult | null): {
  answers: HomeworkDraftQuestionAnswer[]
  activeQuestionKey: string
} {
  if (probe && probe.questions.length > 0) {
    return {
      answers: probe.questions.map((question) => ({
        questionKey: question.questionKey,
        questionIndex: question.questionIndex,
        contentMarkdown: '',
        writeMode: question.hasExistingContent ? 'append' : 'replace',
        files: []
      })),
      activeQuestionKey: probe.questions[0]?.questionKey ?? DEFAULT_HOMEWORK_QUESTION_KEY
    }
  }
  return {
    answers: [createEmptyDefaultQuestionAnswer()],
    activeQuestionKey: DEFAULT_HOMEWORK_QUESTION_KEY
  }
}

export function buildStageRequest(params: {
  taskId: string
  probe: HomeworkPageProbeResult | null
  answers: HomeworkDraftQuestionAnswer[]
  autoSaveCloudDraft: boolean
}): HomeworkStageRequest {
  const { taskId, probe, answers, autoSaveCloudDraft } = params
  const probedKeys =
    probe && probe.questions.length > 0
      ? new Set(probe.questions.map((question) => question.questionKey))
      : null
  const stagedAnswers = probedKeys
    ? answers.filter((item) => probedKeys.has(item.questionKey))
    : answers
  const reviewedFingerprint = probe?.probeFingerprint
  const confirmedReview = Boolean(probe && probe.questions.length > 0 && !probe.needsLogin)

  return {
    taskId,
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
}

export function formatPromptLines(promptText: string): string[] {
  return promptText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}
