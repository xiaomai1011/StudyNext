import type { Task } from '@shared/types'
import type { StudyNextStore } from '../../../storage/store'
import type { TaskDetailResult } from '../adapter/types'
import { resolveObservedAttachments, resolveObservedField } from '../field-semantics'
import { detectHomeworkSubmissionClosed, resolveDeadline } from '../parsers'

export function persistTaskDetail(
  store: StudyNextStore,
  current: Task,
  externalId: string,
  result: TaskDetailResult
): Task {
  const { detail, checkedAt } = result
  if (current.sourceUpdatedAt && Date.parse(current.sourceUpdatedAt) > Date.parse(checkedAt)) {
    return current
  }
  const now = new Date(checkedAt)
  const dueAt =
    (detail.fields.deadline === 'present' && resolveDeadline(detail.deadlineText, now)) ||
    current.dueAt
  const submissionClosed =
    current.platformStatusKind === 'not_submitted' || current.platformStatusKind === 'unknown'
      ? (result.submissionClosed ??
        detectHomeworkSubmissionClosed({
          listStatus: current.platformStatus,
          finalUrl: result.finalUrl,
          detailHtml: result.body,
          dueAt,
          now
        }))
      : undefined
  const score = resolveObservedField(
    { state: detail.fields.score, value: detail.score },
    current.score
  )
  const fullScore = resolveObservedField(
    {
      state: detail.fields.fullScore,
      value: detail.fullScore === null ? null : String(detail.fullScore)
    },
    current.fullScore
  )
  const submittedAtValue = resolveDeadline(
    detail.submittedAtText?.replace(/(\d{2}:\d{2}):\d{2}$/, '$1') ?? null,
    now
  )
  const submittedAt = resolveObservedField(
    {
      state:
        detail.fields.submittedAt === 'present' && submittedAtValue === null
          ? 'unread'
          : detail.fields.submittedAt,
      value: submittedAtValue
    },
    current.submittedAt
  )
  const teacherFeedback = resolveObservedField(
    { state: detail.fields.teacherFeedback, value: detail.teacherFeedback },
    current.teacherFeedback
  )
  const promptSummary = detail.fields.promptSummary === 'present' ? detail.promptSummary : null
  const attachments = resolveObservedAttachments(
    { state: detail.fields.attachments, value: detail.attachments },
    current.attachments
  )
  return store.upsertImportedTask(
    {
      title: current.title,
      description: current.description,
      courseId: current.courseId,
      priority: current.priority,
      kind: current.kind,
      dueAt,
      reminderOffsets: current.reminders.map((reminder) => reminder.offsetMinutes)
    },
    {
      source: 'chaoxing',
      externalId,
      sourceUpdatedAt: checkedAt,
      ...(submissionClosed !== undefined ? { submissionClosed } : {}),
      ...(score !== undefined ? { score } : {}),
      ...(fullScore !== undefined ? { fullScore } : {}),
      ...(submittedAt !== undefined ? { submittedAt } : {}),
      ...(teacherFeedback !== undefined ? { teacherFeedback } : {}),
      ...(promptSummary ? { promptSummary } : {}),
      ...(attachments !== undefined ? { attachments } : {})
    }
  ).task
}
