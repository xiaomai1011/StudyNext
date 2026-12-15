import { normalizeStudyNoteTags } from '@shared/notes'
import type {
  Chapter,
  ChapterLearningStrategy,
  ChapterSection,
  Course,
  CourseLearningProgress,
  CourseSession,
  DataSource,
  Exam,
  Material,
  OfficialEntry,
  PlatformStatusKind,
  PortalDownload,
  ReminderRule,
  StudyNote,
  StudyNoteKind,
  StudyNoteReviewState,
  StudyPoint,
  StudyPointKind,
  Task,
  TaskAttachment,
  TaskChange,
  TaskCompletionSource,
  TaskField
} from '@shared/types'
import type {
  ChapterRow,
  CourseRow,
  DeliveryFailureRow,
  DownloadRow,
  EntryRow,
  ExamRow,
  MaterialRow,
  ReminderRow,
  StudyNoteRow,
  StudyPointRow,
  TaskChangeRow,
  TaskRow
} from './rows'

/**
 * A persisted notification delivery failure. The retry policy lives in the
 * scheduler; the store only keeps the bounded backoff state.
 */
export interface NotificationDeliveryFailure {
  dedupeKey: string
  taskId: string
  ruleId: string
  dueAt: string
  scheduledFor: string
  attemptCount: number
  lastError: string
  lastAttemptAt: string
  nextRetryAt: string | null
}

export function mapDeliveryFailure(row: DeliveryFailureRow): NotificationDeliveryFailure {
  return {
    dedupeKey: row.dedupe_key,
    taskId: row.task_id,
    ruleId: row.rule_id,
    dueAt: row.due_at,
    scheduledFor: row.scheduled_for,
    attemptCount: row.attempt_count,
    lastError: row.last_error,
    lastAttemptAt: row.last_attempt_at,
    nextRetryAt: row.next_retry_at
  }
}

export function mapCourseRow(row: CourseRow): Course {
  let schedule: CourseSession[] = []
  try {
    const parsed: unknown = JSON.parse(row.schedule_json)
    if (Array.isArray(parsed)) schedule = parsed as CourseSession[]
  } catch {
    schedule = []
  }
  return {
    id: row.id,
    externalId: row.external_id,
    name: row.name,
    code: row.code,
    teacher: row.teacher,
    semester: row.semester,
    category: row.category,
    color: row.color,
    favorite: row.favorite === 1,
    clazzId: row.clazz_id,
    className: row.class_name,
    schedule,
    semesterStart: row.semester_start,
    maxWeek: row.max_week,
    credit: row.credit ?? null,
    courseNature: row.course_nature ?? null,
    scheduleSource: DATA_SOURCES.includes(row.schedule_source as DataSource)
      ? (row.schedule_source as DataSource)
      : null,
    ...optionalStoredObject('learningProgress', row.learning_progress_json),
    source: row.source as DataSource,
    sourceUrl: row.source_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function mapExamRow(row: ExamRow): Exam {
  return {
    id: row.id,
    externalId: row.external_id,
    title: row.title,
    courseName: row.course_name,
    startAt: row.start_at,
    endAt: row.end_at,
    durationMinutes: row.duration_minutes,
    examStatus: row.exam_status,
    answerStatus: row.answer_status,
    score: row.score,
    mode: row.mode,
    sourceUrl: row.source_url,
    ...(row.list_url ? { listUrl: row.list_url } : {}),
    location: row.location ?? null,
    seatNumber: row.seat_number ?? null,
    campus: row.campus ?? null,
    source: row.source as DataSource,
    updatedAt: row.updated_at
  }
}

export function mapMaterialRow(row: MaterialRow): Material {
  return {
    id: row.id,
    courseId: row.course_id,
    externalId: row.external_id,
    name: row.name,
    kind: row.kind === 'folder' || row.kind === 'link' ? row.kind : 'file',
    fileType: row.file_type,
    size: row.size,
    url: row.url,
    sourceUrl: row.source_url,
    ...(row.folder_path ? { folderPath: row.folder_path } : {}),
    ...(row.parent_external_id ? { parentExternalId: row.parent_external_id } : {}),
    ...(row.folder_data_id ? { folderDataId: row.folder_data_id } : {}),
    ...(row.object_id ? { objectId: row.object_id } : {}),
    source: row.source as DataSource,
    updatedAt: row.updated_at
  }
}

/** Full download history row, including attachment and failure metadata. */
export function mapDownloadRow(row: DownloadRow): PortalDownload {
  return {
    id: row.id,
    filename: row.filename,
    url: row.url,
    state: row.state as PortalDownload['state'],
    receivedBytes: row.received_bytes,
    totalBytes: row.total_bytes,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    ...(row.save_path ? { savePath: row.save_path } : {}),
    ...(row.material_id ? { materialId: row.material_id } : {}),
    ...(row.attachment_task_id
      ? {
          attachmentTaskId: row.attachment_task_id,
          attachmentObjectId: row.attachment_object_id,
          attachmentFileName: row.attachment_file_name,
          attachmentIndex: row.attachment_index
        }
      : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {})
  }
}

/** Completed material downloads expose only the local-file projection. */
export function mapMaterialDownloadRow(row: DownloadRow): PortalDownload {
  return {
    id: row.id,
    filename: row.filename,
    url: row.url,
    state: row.state as PortalDownload['state'],
    receivedBytes: row.received_bytes,
    totalBytes: row.total_bytes,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    ...(row.save_path ? { savePath: row.save_path } : {}),
    ...(row.material_id ? { materialId: row.material_id } : {})
  }
}

export const ALL_TASK_FIELDS: TaskField[] = [
  'title',
  'description',
  'courseId',
  'priority',
  'kind',
  'status',
  'dueAt',
  'reminders'
]

const DATA_SOURCES: DataSource[] = ['demo', 'manual', 'import', 'chaoxing', 'unipus', 'jwxt']

export function fieldSourcesFor(source: DataSource): Partial<Record<TaskField, DataSource>> {
  return Object.fromEntries(ALL_TASK_FIELDS.map((field) => [field, source])) as Partial<
    Record<TaskField, DataSource>
  >
}

function parseTaskFields(value: string): TaskField[] {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is TaskField => ALL_TASK_FIELDS.includes(item as TaskField))
  } catch {
    return []
  }
}

function parseTaskAttachments(value: string): TaskAttachment[] {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
      .map((item) => ({
        name: typeof item.name === 'string' ? item.name : '',
        size: typeof item.size === 'string' ? item.size : null,
        objectId: typeof item.objectId === 'string' ? item.objectId : null
      }))
      .filter((item) => item.name.length > 0)
  } catch {
    return []
  }
}

function parseTaskFieldSources(value: string): Partial<Record<TaskField, DataSource>> {
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const result: Partial<Record<TaskField, DataSource>> = {}
    for (const [key, source] of Object.entries(parsed)) {
      if (
        ALL_TASK_FIELDS.includes(key as TaskField) &&
        DATA_SOURCES.includes(source as DataSource)
      ) {
        result[key as TaskField] = source as DataSource
      }
    }
    return result
  } catch {
    return {}
  }
}

/** Manual-field protection only ever grows; nothing is silently dropped. */
export function mergeTaskFields(current: TaskField[], next: TaskField[]): TaskField[] {
  return [...new Set([...current, ...next])]
}

export function taskFieldValueMap(task: Task): Record<TaskField, string> {
  return {
    title: task.title,
    description: task.description,
    courseId: task.courseId ?? '',
    priority: task.priority,
    kind: task.kind,
    status: task.status,
    dueAt: task.dueAt,
    reminders: task.reminders
      .map((rule) => rule.offsetMinutes)
      .sort((a, b) => a - b)
      .join(',')
  }
}

export function mapTaskRow(row: TaskRow, reminders: ReminderRule[]): Task {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    courseId: row.course_id,
    priority: row.priority as Task['priority'],
    kind: row.kind as Task['kind'],
    status: row.status as Task['status'],
    dueAt: row.due_at,
    completedAt: row.completed_at,
    completionSource: (row.completion_source as TaskCompletionSource | null) ?? null,
    source: row.source as DataSource,
    externalId: row.external_id,
    sourceUpdatedAt: row.source_updated_at,
    sourceUrl: row.source_url ?? null,
    platformStatus: row.platform_status ?? null,
    platformStatusKind: (row.platform_status_kind as PlatformStatusKind) ?? 'unknown',
    submissionClosed: row.submission_closed === 1,
    archivedAt: row.archived_at ?? null,
    submittedAt: row.submitted_at ?? null,
    score: row.score ?? null,
    fullScore: row.full_score ?? null,
    teacherFeedback: row.teacher_feedback ?? null,
    promptSummary: row.prompt_summary ?? null,
    attachments: parseTaskAttachments(row.attachments_json),
    manualFields: parseTaskFields(row.manual_fields_json),
    fieldSources: parseTaskFieldSources(row.field_sources_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    reminders
  }
}

export function mapTaskChangeRow(row: TaskChangeRow): TaskChange {
  let changes: TaskChange['changes'] = []
  try {
    const parsed: unknown = JSON.parse(row.changes_json)
    if (Array.isArray(parsed)) {
      changes = parsed.filter(
        (item): item is TaskChange['changes'][number] =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as { field?: unknown }).field === 'string'
      )
    }
  } catch {
    changes = []
  }
  return {
    id: row.id,
    taskId: row.task_id,
    changedAt: row.changed_at,
    origin: row.origin as TaskChange['origin'],
    summary: row.summary,
    changes
  }
}

export function mapReminderRow(row: ReminderRow): ReminderRule {
  return {
    id: row.id,
    taskId: row.task_id,
    offsetMinutes: row.offset_minutes,
    enabled: row.enabled === 1,
    createdAt: row.created_at
  }
}

export function mapEntryRow(row: EntryRow): OfficialEntry {
  return {
    id: row.id,
    label: row.label,
    description: row.description,
    url: row.url,
    kind: row.kind as OfficialEntry['kind'],
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
    isBuiltin: row.is_builtin === 1
  }
}

export function mapChapterRow(row: ChapterRow): Chapter {
  return {
    id: row.id,
    courseId: row.course_id,
    externalId: row.external_id,
    title: row.title,
    sortOrder: row.sort_order,
    progress: row.progress,
    lastStudiedAt: row.last_studied_at,
    sourceUrl: row.source_url ?? null,
    sections: parseChapterSections(row.sections_json),
    ...optionalStoredObject('learningStrategy', row.learning_strategy_json),
    source: row.source as DataSource,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

interface StoredLearningObjects {
  learningProgress: CourseLearningProgress
  learningStrategy: ChapterLearningStrategy
}

function optionalStoredObject<K extends keyof StoredLearningObjects>(
  key: K,
  value: string | null | undefined
): Partial<Pick<StoredLearningObjects, K>> {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? ({ [key]: parsed } as Pick<StoredLearningObjects, K>)
      : {}
  } catch {
    return {}
  }
}

export function parseChapterSections(value: string | null | undefined): ChapterSection[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        number: typeof item.number === 'string' ? item.number : '',
        title: typeof item.title === 'string' ? item.title : '',
        completed: item.completed === true,
        pendingCount: typeof item.pendingCount === 'number' ? item.pendingCount : 0,
        locked: item.locked === true,
        ...(isStudyPointKind(item.kind) ? { kind: item.kind } : {}),
        chapterId: typeof item.chapterId === 'string' ? item.chapterId : null,
        sourceUrl: typeof item.sourceUrl === 'string' ? item.sourceUrl : null,
        resources: Array.isArray(item.resources)
          ? item.resources
              .filter(
                (resource): resource is Record<string, unknown> =>
                  Boolean(resource) && typeof resource === 'object'
              )
              .map((resource) => ({
                name: typeof resource.name === 'string' ? resource.name : '',
                size: typeof resource.size === 'string' ? resource.size : null,
                type: typeof resource.type === 'string' ? resource.type : null,
                url: typeof resource.url === 'string' ? resource.url : null,
                objectId: typeof resource.objectId === 'string' ? resource.objectId : null
              }))
              .filter((resource) => resource.name.length > 0)
          : []
      }))
      .filter((item) => item.title.length > 0)
  } catch {
    return []
  }
}

function isStudyPointKind(value: unknown): value is StudyPointKind {
  return (
    value === 'video' ||
    value === 'reading' ||
    value === 'quiz' ||
    value === 'discussion' ||
    value === 'assignment' ||
    value === 'other'
  )
}

export function mapStudyPointRow(row: StudyPointRow): StudyPoint {
  return {
    id: row.id,
    chapterId: row.chapter_id,
    courseId: row.course_id,
    externalId: row.external_id,
    title: row.title,
    kind: row.kind as StudyPointKind,
    status: row.status as StudyPoint['status'],
    durationMinutes: row.duration_minutes,
    sortOrder: row.sort_order,
    source: row.source as DataSource,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function mapStudyNoteRow(row: StudyNoteRow): StudyNote {
  let tags: string[] = []
  try {
    const parsed: unknown = JSON.parse(row.tags_json)
    if (Array.isArray(parsed)) {
      tags = normalizeStudyNoteTags(
        parsed.filter((item): item is string => typeof item === 'string')
      )
    }
  } catch {
    tags = []
  }
  const kind: StudyNoteKind =
    row.kind === 'lecture' ||
    row.kind === 'review' ||
    row.kind === 'draft' ||
    row.kind === 'mistake'
      ? row.kind
      : 'lecture'
  const reviewState: StudyNoteReviewState =
    row.review_state === 'to_review' || row.review_state === 'mastered' ? row.review_state : 'none'
  return {
    id: row.id,
    revision:
      typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision >= 1
        ? row.revision
        : 1,
    portableId: row.portable_id ?? null,
    courseId: row.course_id,
    chapterId: row.chapter_id,
    taskId: row.task_id,
    examId: row.exam_id,
    materialId: row.material_id,
    title: row.title,
    content: row.content,
    kind,
    tags,
    pinned: row.pinned === 1,
    reviewState,
    source: row.source === 'demo' ? 'demo' : 'manual',
    agentManaged: row.agent_managed === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

export function currentSemesterLabel(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  return month >= 8 ? `${year}-${year + 1} 秋季学期` : `${year - 1}-${year} 春季学期`
}
