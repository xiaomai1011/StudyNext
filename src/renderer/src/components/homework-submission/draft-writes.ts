import type { HomeworkDraftQuestionAnswer } from '@shared/types'

type Ref<T> = { current: T }

/** The caller holds the clear lock for the whole transaction. */
export async function clearDraftTransaction(
  dirty: Ref<boolean>,
  pendingSave: Promise<boolean> | null,
  clear: () => Promise<void>
): Promise<void> {
  const wasDirty = dirty.current
  try {
    await pendingSave
    await clear()
  } catch (error) {
    dirty.current ||= wasDirty
    throw error
  }
  dirty.current = false
}

export type DraftFlushResult = 'clean' | 'previous-save-failed' | 'save-failed' | 'pending'

export async function flushDraftWrites(
  dirty: Ref<boolean>,
  inFlight: Ref<Promise<boolean> | null>,
  writable: boolean,
  save: () => Promise<boolean>
): Promise<DraftFlushResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (inFlight.current && !(await inFlight.current)) return 'previous-save-failed'
    if (writable && dirty.current && !(await save())) return 'save-failed'
    if (!inFlight.current && (!writable || !dirty.current)) return 'clean'
  }
  return 'pending'
}

export function clearQuestionAnswer(
  answers: readonly HomeworkDraftQuestionAnswer[],
  key: string
): HomeworkDraftQuestionAnswer[] {
  return answers.map((answer) =>
    answer.questionKey === key ? { ...answer, contentMarkdown: '', files: [] } : answer
  )
}
