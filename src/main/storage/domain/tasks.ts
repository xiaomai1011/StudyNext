import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { REMINDER_MAX_MINUTES } from '@shared/constants'
import { isDueAtUnknown, isPlatformTaskSubmitted, normalizeReminderOffsets } from '@shared/domain'
import { normalizeHomeworkPromptSummary } from '@shared/homework-submission'
import { dataSourceLabel } from '@shared/platform-connector'
import { isPlatformTask } from '@shared/task-state'
import type {
  DataSource,
  PlatformStatusKind,
  Task,
  TaskAttachment,
  TaskChange,
  TaskCompletionSource,
  TaskField,
  TaskUpsertInput
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { ReminderRow, TaskChangeRow, TaskRow } from '../rows'
import {
  ALL_TASK_FIELDS,
  fieldSourcesFor,
  mapReminderRow,
  mapTaskChangeRow,
  mapTaskRow,
  mergeTaskFields,
  taskFieldValueMap
} from '../mappers'
import type { TransactionRunner } from './common'

export interface ImportedTaskUpsertResult {
  task: Task
  action: 'created' | 'updated' | 'unchanged'
  deadlineChanged: boolean
  conflicts: TaskField[]
}

export interface CreateTaskOptions {
  source?: DataSource
  externalId?: string | null
  sourceUpdatedAt?: string | null
  completionSource?: TaskCompletionSource | null
  platformStatus?: string | null
  platformStatusKind?: PlatformStatusKind
  submissionClosed?: boolean
  archivedAt?: string | null
  submittedAt?: string | null
  score?: string | null
  fullScore?: string | null
  teacherFeedback?: string | null
  promptSummary?: string | null
  attachments?: TaskAttachment[]
  fieldSources?: Partial<Record<TaskField, DataSource>>
  manualFields?: TaskField[]
}

export interface UpsertImportedTaskOptions {
  externalId: string
  source?: DataSource
  sourceUpdatedAt?: string | null
  platformStatus?: string | null
  platformStatusKind?: PlatformStatusKind
  submissionClosed?: boolean
  submittedAt?: string | null
  score?: string | null
  fullScore?: string | null
  teacherFeedback?: string | null
  promptSummary?: string | null
  attachments?: TaskAttachment[]
}

export function listTasks(db: DatabaseSync): Task[] {
  const tasks = db.prepare('SELECT * FROM tasks ORDER BY due_at ASC').all() as unknown as TaskRow[]
  const reminders = db
    .prepare('SELECT * FROM task_reminders ORDER BY offset_minutes DESC')
    .all() as unknown as ReminderRow[]
  const grouped = new Map<string, Task['reminders']>()
  for (const row of reminders) {
    const list = grouped.get(row.task_id) ?? []
    list.push(mapReminderRow(row))
    grouped.set(row.task_id, list)
  }
  return tasks.map((row) => mapTaskRow(row, grouped.get(row.id) ?? []))
}

export function getTask(db: DatabaseSync, id: string): Task | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
  if (!row) return null
  const reminders = db
    .prepare('SELECT * FROM task_reminders WHERE task_id = ? ORDER BY offset_minutes DESC')
    .all(id) as unknown as ReminderRow[]
  return mapTaskRow(row, reminders.map(mapReminderRow))
}

export function findTaskByExternalId(
  db: DatabaseSync,
  source: DataSource,
  externalId: string
): Task | null {
  const row = db
    .prepare('SELECT * FROM tasks WHERE source = ? AND external_id = ? LIMIT 1')
    .get(source, externalId) as TaskRow | undefined
  if (!row) return null
  return getTask(db, row.id)
}

export function listTaskHistory(db: DatabaseSync, taskId: string): TaskChange[] {
  const rows = db
    .prepare('SELECT * FROM task_change_log WHERE task_id = ? ORDER BY changed_at DESC')
    .all(taskId) as unknown as TaskChangeRow[]
  return rows.map(mapTaskChangeRow)
}

export function createTask(
  db: DatabaseSync,
  tx: TransactionRunner,
  input: TaskUpsertInput,
  options: CreateTaskOptions = {}
): Task {
  const id = randomUUID()
  const now = new Date().toISOString()
  const status = input.status ?? 'todo'
  const dueAt = new Date(input.dueAt).toISOString()
  const source = options.source ?? 'manual'
  const externalId = options.externalId ?? null
  const completionSource =
    status === 'done'
      ? (options.completionSource ?? (source === 'manual' ? 'local' : 'platform'))
      : null
  const fieldSources = options.fieldSources ?? fieldSourcesFor(source)
  const manualFields = options.manualFields ?? (source === 'manual' ? [...ALL_TASK_FIELDS] : [])
  tx(() => {
    db.prepare(
      `
          INSERT INTO tasks
            (id, title, description, course_id, priority, kind, status, due_at, completed_at,
             completion_source, source, external_id, source_updated_at, source_url, platform_status,
             platform_status_kind, submission_closed, archived_at, submitted_at, score, full_score,
             teacher_feedback, prompt_summary, attachments_json, manual_fields_json,
             field_sources_json, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `
    ).run(
      id,
      input.title.trim(),
      input.description.trim(),
      input.courseId,
      input.priority,
      input.kind,
      status,
      dueAt,
      status === 'done' ? now : null,
      completionSource,
      source,
      externalId,
      options.sourceUpdatedAt ?? (source === 'import' ? now : null),
      input.sourceUrl ?? null,
      options.platformStatus ?? null,
      options.platformStatusKind ?? 'unknown',
      options.submissionClosed ? 1 : 0,
      options.archivedAt ?? null,
      options.submittedAt ?? null,
      options.score ?? null,
      options.fullScore ?? null,
      options.teacherFeedback ?? null,
      normalizeHomeworkPromptSummary(options.promptSummary),
      JSON.stringify(options.attachments ?? []),
      JSON.stringify(manualFields),
      JSON.stringify(fieldSources),
      now,
      now
    )
    syncReminderRules(db, id, input.reminderOffsets, now)
    recordTaskChange(db, id, source, source === 'import' ? '导入任务' : '创建任务', [
      { field: 'title', from: null, to: input.title.trim() },
      { field: 'dueAt', from: null, to: dueAt }
    ])
  })
  const task = getTask(db, id)
  if (!task) throw new UserFacingError('TASK_CREATE_FAILED', '任务创建失败')
  return task
}

export function updateTask(
  db: DatabaseSync,
  tx: TransactionRunner,
  id: string,
  input: TaskUpsertInput
): Task {
  const previous = getTask(db, id)
  if (!previous) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (isPlatformTask(previous) && input.status !== undefined && input.status !== previous.status) {
    throw new UserFacingError(
      'TASK_PLATFORM_STATUS_LOCKED',
      `${dataSourceLabel(previous.source)}任务的完成状态由平台同步，不能通过本地编辑修改。`
    )
  }
  const now = new Date().toISOString()
  const status = input.status ?? previous.status
  const dueAt = new Date(input.dueAt).toISOString()
  const title = input.title.trim()
  const description = input.description.trim()
  const nextReminders = normalizeReminderOffsets(input.reminderOffsets).join(',')
  const previousReminders = previous.reminders
    .map((rule) => rule.offsetMinutes)
    .sort((a, b) => a - b)
    .join(',')
  const changes: Array<{ field: TaskField; from: string | null; to: string | null }> = []
  if (previous.title !== title) changes.push({ field: 'title', from: previous.title, to: title })
  if (previous.description !== description) {
    changes.push({ field: 'description', from: previous.description, to: description })
  }
  if (previous.courseId !== input.courseId) {
    changes.push({ field: 'courseId', from: previous.courseId, to: input.courseId })
  }
  if (previous.priority !== input.priority) {
    changes.push({ field: 'priority', from: previous.priority, to: input.priority })
  }
  if (previous.kind !== input.kind) {
    changes.push({ field: 'kind', from: previous.kind, to: input.kind })
  }
  if (previous.dueAt !== dueAt) {
    changes.push({ field: 'dueAt', from: previous.dueAt, to: dueAt })
  }
  if (previous.status !== status) {
    changes.push({ field: 'status', from: previous.status, to: status })
  }
  if (previousReminders !== nextReminders) {
    changes.push({
      field: 'reminders',
      from: previousReminders || null,
      to: nextReminders || null
    })
  }
  const manualFields = mergeTaskFields(
    previous.manualFields,
    changes.map((change) => change.field)
  )
  const fieldSources = { ...previous.fieldSources }
  for (const change of changes) fieldSources[change.field] = 'manual'
  const completionSource =
    status === 'done' ? (previous.status === 'done' ? previous.completionSource : 'local') : null
  const dueExtendedToFuture =
    previous.dueAt !== dueAt && !isDueAtUnknown(dueAt) && Date.parse(dueAt) > Date.now()
  const nextSubmissionClosed =
    status === 'done' || dueExtendedToFuture ? 0 : previous.submissionClosed ? 1 : 0
  const nextArchivedAt =
    status === 'done' || dueExtendedToFuture ? null : (previous.archivedAt ?? null)
  tx(() => {
    db.prepare(
      `
          UPDATE tasks SET
            title = ?, description = ?, course_id = ?, priority = ?, kind = ?, status = ?,
            due_at = ?, completed_at = ?, completion_source = ?, submission_closed = ?,
            archived_at = ?, manual_fields_json = ?, field_sources_json = ?, updated_at = ?
          WHERE id = ?
        `
    ).run(
      title,
      description,
      input.courseId,
      input.priority,
      input.kind,
      status,
      dueAt,
      status === 'done' ? (previous.completedAt ?? now) : null,
      completionSource,
      nextSubmissionClosed,
      nextArchivedAt,
      JSON.stringify(manualFields),
      JSON.stringify(fieldSources),
      now,
      id
    )
    if (previous.dueAt !== dueAt) {
      db.prepare('DELETE FROM notification_deliveries WHERE task_id = ?').run(id)
    }
    syncReminderRules(db, id, input.reminderOffsets, now)
    // A retry row is only valid for the task's current deadline and one of
    // its current reminder rules. Editing either field invalidates it even
    // when the failure was recorded for an older schedule.
    if (status === 'done') {
      deleteTaskDeliveryFailures(db, id)
    } else {
      deleteStaleDeliveryFailures(db, id, dueAt)
    }
    if (changes.length > 0) {
      recordTaskChange(db, id, 'manual', '手动编辑任务', changes)
    }
  })
  const task = getTask(db, id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

export function updateTaskPromptSummary(
  db: DatabaseSync,
  readOnly: boolean,
  taskId: string,
  promptSummary: string
): void {
  if (readOnly) return
  const summary = normalizeHomeworkPromptSummary(promptSummary)
  if (!summary) return
  db.prepare(
    'UPDATE tasks SET prompt_summary = ?, updated_at = ? WHERE id = ? AND prompt_summary IS NOT ?'
  ).run(summary, new Date().toISOString(), taskId, summary)
}

export function upsertImportedTask(
  db: DatabaseSync,
  tx: TransactionRunner,
  input: TaskUpsertInput,
  options: UpsertImportedTaskOptions
): ImportedTaskUpsertResult {
  const source = options.source ?? 'import'
  const existing = findTaskByExternalId(db, source, options.externalId)
  const promptSummary = normalizeHomeworkPromptSummary(options.promptSummary)
  if (!existing) {
    return {
      task: createTask(db, tx, input, {
        source,
        externalId: options.externalId,
        ...(options.sourceUpdatedAt !== undefined
          ? { sourceUpdatedAt: options.sourceUpdatedAt }
          : {}),
        ...(options.platformStatus !== undefined ? { platformStatus: options.platformStatus } : {}),
        ...(options.platformStatusKind !== undefined
          ? { platformStatusKind: options.platformStatusKind }
          : {}),
        ...(options.submissionClosed !== undefined
          ? { submissionClosed: options.submissionClosed }
          : {}),
        ...(options.submittedAt !== undefined ? { submittedAt: options.submittedAt } : {}),
        ...(options.score !== undefined ? { score: options.score } : {}),
        ...(options.fullScore !== undefined ? { fullScore: options.fullScore } : {}),
        ...(options.teacherFeedback !== undefined
          ? { teacherFeedback: options.teacherFeedback }
          : {}),
        promptSummary,
        ...(options.attachments !== undefined ? { attachments: options.attachments } : {}),
        fieldSources: fieldSourcesFor(source),
        completionSource: (input.status ?? 'todo') === 'done' ? 'platform' : null
      }),
      action: 'created',
      deadlineChanged: false,
      conflicts: []
    }
  }

  const nextStatus = input.status ?? existing.status
  const nextDueAt = new Date(input.dueAt).toISOString()
  const incoming: Record<TaskField, string> = {
    title: input.title.trim(),
    description: input.description.trim(),
    courseId: input.courseId ?? '',
    priority: input.priority,
    kind: input.kind,
    status: nextStatus,
    dueAt: nextDueAt,
    reminders: normalizeReminderOffsets(input.reminderOffsets).join(',')
  }
  const current = taskFieldValueMap(existing)
  const nextValues = { ...current }
  // Platform-synced tasks own their completion status. Older builds could
  // mark `status` as a manual field after a local toggle; drop that stale
  // protection so the next platform result can repair the local state.
  const platformTask = isPlatformTask(existing)
  const manualFields = platformTask
    ? existing.manualFields.filter((field) => field !== 'status')
    : existing.manualFields
  const manualFieldsDirty = platformTask && existing.manualFields.includes('status')
  const protectedFields = new Set(manualFields)
  const changes: Array<{ field: TaskField; from: string | null; to: string | null }> = []
  const conflicts: TaskField[] = []
  const fieldSources = { ...existing.fieldSources }
  for (const field of ALL_TASK_FIELDS) {
    if (field === 'reminders') continue
    if (current[field] === incoming[field]) continue
    if (protectedFields.has(field)) {
      conflicts.push(field)
      continue
    }
    nextValues[field] = incoming[field]
    changes.push({ field, from: current[field] || null, to: incoming[field] || null })
    fieldSources[field] = source
  }
  if (platformTask) fieldSources.status = source
  const effectiveStatus = nextValues.status as Task['status']
  const effectiveDueAt = new Date(nextValues.dueAt).toISOString()
  const deadlineChanged = changes.some((change) => change.field === 'dueAt')
  const nextPlatformKind = options.platformStatusKind ?? existing.platformStatusKind
  const settledOnPlatform = isPlatformTaskSubmitted(nextPlatformKind) || effectiveStatus === 'done'
  const deadlineExtendedToFuture =
    deadlineChanged && !isDueAtUnknown(effectiveDueAt) && Date.parse(effectiveDueAt) > Date.now()
  const previousSubmissionClosed = Boolean(existing.submissionClosed)
  let nextSubmissionClosed = previousSubmissionClosed
  if (settledOnPlatform || deadlineExtendedToFuture) {
    nextSubmissionClosed = false
  } else if (options.submissionClosed !== undefined) {
    nextSubmissionClosed = options.submissionClosed
  }
  const nextArchivedAt =
    settledOnPlatform || deadlineExtendedToFuture ? null : (existing.archivedAt ?? null)

  if (changes.length === 0 && !manualFieldsDirty) {
    const platformChanged =
      options.platformStatus !== undefined && options.platformStatus !== existing.platformStatus
    const closedStateChanged = nextSubmissionClosed !== previousSubmissionClosed
    db.prepare(
      `UPDATE tasks SET source_updated_at = ?, source_url = ?, platform_status = ?,
             platform_status_kind = ?, submission_closed = ?, archived_at = ?, submitted_at = ?,
             score = ?, full_score = ?, teacher_feedback = ?,
             prompt_summary = COALESCE(?, prompt_summary), attachments_json = ?
           WHERE id = ? AND source = ?`
    ).run(
      options.sourceUpdatedAt ?? new Date().toISOString(),
      input.sourceUrl !== undefined ? input.sourceUrl : existing.sourceUrl,
      options.platformStatus !== undefined ? options.platformStatus : existing.platformStatus,
      nextPlatformKind,
      nextSubmissionClosed ? 1 : 0,
      nextArchivedAt,
      options.submittedAt !== undefined ? options.submittedAt : existing.submittedAt,
      options.score !== undefined ? options.score : existing.score,
      options.fullScore !== undefined ? options.fullScore : existing.fullScore,
      options.teacherFeedback !== undefined ? options.teacherFeedback : existing.teacherFeedback,
      promptSummary,
      JSON.stringify(options.attachments ?? existing.attachments),
      existing.id,
      source
    )
    if (settledOnPlatform || nextSubmissionClosed) {
      deleteTaskDeliveryFailures(db, existing.id)
    }
    if (closedStateChanged && nextSubmissionClosed) {
      recordTaskChange(db, existing.id, source, '学习通已关闭作答，自动移出待交', [])
    } else if (closedStateChanged && !nextSubmissionClosed && !settledOnPlatform) {
      recordTaskChange(db, existing.id, source, '学习通已重新开放作答，恢复待交', [])
    } else if (platformChanged) {
      recordTaskChange(db, existing.id, source, '平台状态更新', [])
    }
    return {
      task: getTask(db, existing.id) ?? existing,
      action: 'unchanged',
      deadlineChanged: false,
      conflicts
    }
  }
  const completionSource =
    effectiveStatus === 'done'
      ? platformTask
        ? 'platform'
        : existing.completionSource === 'local'
          ? 'local'
          : 'platform'
      : null
  const now = new Date().toISOString()
  const reopenedByDeadline =
    deadlineExtendedToFuture && (Boolean(existing.archivedAt) || previousSubmissionClosed)
  tx(() => {
    db.prepare(
      `
          UPDATE tasks SET
            title = ?, description = ?, course_id = ?, priority = ?, kind = ?, status = ?,
            due_at = ?, completed_at = ?, completion_source = ?, source_updated_at = ?,
            source_url = ?, platform_status = ?, platform_status_kind = ?, submission_closed = ?,
            archived_at = ?, field_sources_json = ?, manual_fields_json = ?, submitted_at = ?,
            score = ?, full_score = ?, teacher_feedback = ?,
            prompt_summary = COALESCE(?, prompt_summary), attachments_json = ?, updated_at = ?
          WHERE id = ? AND source = ?
        `
    ).run(
      nextValues.title,
      nextValues.description,
      nextValues.courseId || null,
      nextValues.priority,
      nextValues.kind,
      effectiveStatus,
      effectiveDueAt,
      effectiveStatus === 'done' ? (existing.completedAt ?? now) : null,
      completionSource,
      options.sourceUpdatedAt ?? now,
      input.sourceUrl !== undefined ? input.sourceUrl : existing.sourceUrl,
      options.platformStatus !== undefined ? options.platformStatus : existing.platformStatus,
      nextPlatformKind,
      nextSubmissionClosed ? 1 : 0,
      nextArchivedAt,
      JSON.stringify(fieldSources),
      JSON.stringify(manualFields),
      options.submittedAt !== undefined ? options.submittedAt : existing.submittedAt,
      options.score !== undefined ? options.score : existing.score,
      options.fullScore !== undefined ? options.fullScore : existing.fullScore,
      options.teacherFeedback !== undefined ? options.teacherFeedback : existing.teacherFeedback,
      promptSummary,
      JSON.stringify(options.attachments ?? existing.attachments),
      now,
      existing.id,
      source
    )
    if (deadlineChanged) {
      db.prepare('DELETE FROM notification_deliveries WHERE task_id = ?').run(existing.id)
    }
    // Imported tasks do not rewrite their reminder rules, but a platform
    // deadline change or a completed/closed status still makes an old retry stale.
    if (settledOnPlatform || nextSubmissionClosed) {
      deleteTaskDeliveryFailures(db, existing.id)
    } else if (deadlineChanged) {
      deleteStaleDeliveryFailures(db, existing.id, effectiveDueAt)
    }
    recordTaskChange(
      db,
      existing.id,
      source,
      reopenedByDeadline
        ? '快照更新任务（截止延长，已自动恢复待交）'
        : conflicts.length > 0
          ? '快照更新任务（保留手动字段）'
          : '快照更新任务',
      changes
    )
  })
  const task = getTask(db, existing.id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return { task, action: 'updated', deadlineChanged, conflicts }
}

export function setTaskCompleted(
  db: DatabaseSync,
  tx: TransactionRunner,
  id: string,
  completed: boolean
): Task {
  const previous = getTask(db, id)
  if (!previous) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (isPlatformTask(previous)) {
    throw new UserFacingError(
      'TASK_PLATFORM_STATUS_LOCKED',
      `${dataSourceLabel(previous.source)}任务的完成状态由平台同步，不能在本地勾选或取消。`
    )
  }
  if ((previous.status === 'done') === completed) return previous
  const now = new Date().toISOString()
  const manualFields = mergeTaskFields(previous.manualFields, ['status'])
  const fieldSources = { ...previous.fieldSources, status: 'manual' as const }
  tx(() => {
    db.prepare(
      `UPDATE tasks SET status = ?, completed_at = ?, completion_source = ?,
             submission_closed = CASE WHEN ? = 'done' THEN 0 ELSE submission_closed END,
             archived_at = CASE WHEN ? = 'done' THEN NULL ELSE archived_at END,
             manual_fields_json = ?, field_sources_json = ?, updated_at = ? WHERE id = ?`
    ).run(
      completed ? 'done' : 'todo',
      completed ? now : null,
      completed ? 'local' : null,
      completed ? 'done' : 'todo',
      completed ? 'done' : 'todo',
      JSON.stringify(manualFields),
      JSON.stringify(fieldSources),
      now,
      id
    )
    // A completed task must not keep a retry alive. Reopening starts a fresh
    // reminder lifecycle from the task's current deadline and rules.
    if (completed) deleteTaskDeliveryFailures(db, id)
    recordTaskChange(db, id, 'manual', completed ? '标记为本地完成' : '取消完成', [
      { field: 'status', from: previous.status, to: completed ? 'done' : 'todo' }
    ])
  })
  const task = getTask(db, id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

/**
 * 归档或恢复“已逾期且无法作答”的任务。
 *
 * 原则（CP4B 诚实状态）：
 * - 绝不伪造 `status = 'done'` 或修改 `platform_status_kind`；
 * - 未到截止时间且未被平台确认关闭作答的任务不允许提前归档，防止误隐藏待交 DDL；
 * - 归档仅将任务移出「今天」/ 待交清单与提醒队列，随时可恢复；若平台后续延长截止时间或收到提交，同步会自动恢复/结算。
 */
export function setTaskArchived(
  db: DatabaseSync,
  tx: TransactionRunner,
  id: string,
  archived: boolean,
  nowDate: Date = new Date()
): Task {
  const previous = getTask(db, id)
  if (!previous) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (archived) {
    if (previous.status === 'done' || isPlatformTaskSubmitted(previous.platformStatusKind)) {
      throw new UserFacingError(
        'TASK_ALREADY_SETTLED',
        '该任务已提交或已完成，无需作为逾期未交作业归档。'
      )
    }
    const dueMs = Date.parse(previous.dueAt)
    const pastDue =
      !isDueAtUnknown(previous.dueAt) && Number.isFinite(dueMs) && dueMs < nowDate.getTime()
    if (!pastDue && !previous.submissionClosed) {
      throw new UserFacingError(
        'TASK_NOT_OVERDUE',
        '未到截止时间的任务不能提前归档，仅已逾期或平台已关闭作答的未交作业可移出待交。'
      )
    }
    if (previous.archivedAt) return previous
    const nowIso = nowDate.toISOString()
    tx(() => {
      db.prepare('UPDATE tasks SET archived_at = ?, updated_at = ? WHERE id = ?').run(
        nowIso,
        nowIso,
        id
      )
      deleteTaskDeliveryFailures(db, id)
      recordTaskChange(db, id, 'manual', '归档已截止未交作业（移出待交）', [])
    })
  } else {
    if (!previous.archivedAt && !previous.submissionClosed) return previous
    const nowIso = nowDate.toISOString()
    tx(() => {
      db.prepare(
        'UPDATE tasks SET archived_at = NULL, submission_closed = 0, updated_at = ? WHERE id = ?'
      ).run(nowIso, id)
      recordTaskChange(db, id, 'manual', '恢复为待交作业', [])
    })
  }
  const task = getTask(db, id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

/**
 * 由平台详情同步或提交探测写入“学习通已关闭作答入口”事实标记。
 * 不改动 `status` 与 `platform_status_kind`，保留“未提交”原貌。
 */
export function setTaskSubmissionClosed(
  db: DatabaseSync,
  tx: TransactionRunner,
  id: string,
  closed: boolean
): Task {
  const previous = getTask(db, id)
  if (!previous) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (previous.status === 'done' || isPlatformTaskSubmitted(previous.platformStatusKind)) {
    return previous
  }
  if (Boolean(previous.submissionClosed) === closed) return previous
  const nowIso = new Date().toISOString()
  tx(() => {
    db.prepare('UPDATE tasks SET submission_closed = ?, updated_at = ? WHERE id = ?').run(
      closed ? 1 : 0,
      nowIso,
      id
    )
    if (closed) {
      deleteTaskDeliveryFailures(db, id)
    }
    recordTaskChange(
      db,
      id,
      previous.source === 'chaoxing' ? 'chaoxing' : 'system',
      closed ? '学习通已关闭作答入口，自动移出待交' : '学习通重新开放作答，恢复待交',
      []
    )
  })
  const task = getTask(db, id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

export function deleteTask(db: DatabaseSync, tx: TransactionRunner, id: string): void {
  const previous = getTask(db, id)
  if (!previous) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (isPlatformTask(previous)) {
    throw new UserFacingError(
      'TASK_PLATFORM_DELETE_LOCKED',
      `${dataSourceLabel(previous.source)}任务由平台同步生成，不能通过本地删除。`
    )
  }
  // Explicit cleanup keeps the failure queue correct even before the
  // foreign-key cascade runs, and never touches another task's rows.
  tx(() => {
    deleteTaskDeliveryFailures(db, id)
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
  })
}

function deleteTaskDeliveryFailures(db: DatabaseSync, taskId: string): void {
  db.prepare('DELETE FROM notification_delivery_failures WHERE task_id = ?').run(taskId)
}

function deleteStaleDeliveryFailures(db: DatabaseSync, taskId: string, dueAt: string): void {
  db.prepare(
    `
        DELETE FROM notification_delivery_failures
        WHERE task_id = ?
          AND (
            due_at <> ?
            OR rule_id NOT IN (SELECT id FROM task_reminders WHERE task_id = ?)
          )
      `
  ).run(taskId, dueAt, taskId)
}

function recordTaskChange(
  db: DatabaseSync,
  taskId: string,
  origin: DataSource | 'system',
  summary: string,
  changes: Array<{ field: TaskField; from: string | null; to: string | null }>
): void {
  db.prepare(
    `INSERT INTO task_change_log(id, task_id, changed_at, origin, summary, changes_json)
         VALUES (?, ?, ?, ?, ?, ?)`
  ).run(randomUUID(), taskId, new Date().toISOString(), origin, summary, JSON.stringify(changes))
}

function syncReminderRules(db: DatabaseSync, taskId: string, offsets: number[], now: string): void {
  const normalized = normalizeReminderOffsets(offsets).filter(
    (value) => value <= REMINDER_MAX_MINUTES
  )
  const existing = db
    .prepare('SELECT id, offset_minutes FROM task_reminders WHERE task_id = ?')
    .all(taskId) as unknown as Array<{ id: string; offset_minutes: number }>
  const existingByOffset = new Map(existing.map((row) => [row.offset_minutes, row.id]))
  const wanted = new Set(normalized)
  for (const row of existing) {
    if (!wanted.has(row.offset_minutes)) {
      db.prepare('DELETE FROM task_reminders WHERE id = ?').run(row.id)
    }
  }
  const insert = db.prepare(`
      INSERT INTO task_reminders(id, task_id, offset_minutes, enabled, created_at)
      VALUES (?, ?, ?, 1, ?)
    `)
  for (const offset of normalized) {
    if (!existingByOffset.has(offset)) {
      insert.run(randomUUID(), taskId, offset, now)
    }
  }
}
