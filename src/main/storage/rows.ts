/**
 * Physical SQLite row shapes. Every interface mirrors the column names of one
 * table exactly; camelCase domain objects are produced by `mappers.ts`.
 *
 * The optional columns are the ones added by `migrations.ts`: a read-only
 * workspace may predate them, so code must tolerate `undefined` as well as
 * `null` from `SELECT *`.
 */

export interface CourseRow {
  id: string
  external_id: string | null
  name: string
  code: string
  teacher: string
  semester: string
  category: string
  color: string
  favorite: number
  clazz_id: string | null
  class_name: string | null
  schedule_json: string
  semester_start: string | null
  max_week: number
  learning_progress_json?: string | null
  credit?: number | null
  course_nature?: string | null
  schedule_source?: string | null
  source: string
  source_url: string | null
  created_at: string
  updated_at: string
}

export interface CourseScoreOverviewRow {
  course_id: string
  course_key: string
  availability: 'ok' | 'partial' | 'unavailable'
  checked_at: string
  overall_score: number | null
  max_score: number | null
  progress_percent: number | null
  score_hidden: number
  weights_json: string
  study_summary_json: string | null
  warnings_json: string
  updated_at: string
}

export interface ChapterRow {
  id: string
  course_id: string
  external_id: string | null
  title: string
  sort_order: number
  progress: number
  last_studied_at: string | null
  source_url: string | null
  sections_json: string
  learning_strategy_json?: string | null
  source: string
  created_at: string
  updated_at: string
}

export interface StudyPointRow {
  id: string
  chapter_id: string
  course_id: string
  external_id: string | null
  title: string
  kind: string
  status: string
  duration_minutes: number | null
  sort_order: number
  source: string
  created_at: string
  updated_at: string
}

export interface TaskRow {
  id: string
  title: string
  description: string
  course_id: string | null
  priority: string
  kind: string
  status: string
  due_at: string
  completed_at: string | null
  completion_source: string | null
  source: string
  external_id: string | null
  source_updated_at: string | null
  source_url: string | null
  platform_status: string | null
  platform_status_kind: string
  submission_closed?: number | null
  archived_at?: string | null
  submitted_at: string | null
  score: string | null
  full_score: string | null
  teacher_feedback: string | null
  prompt_summary?: string | null
  attachments_json: string
  manual_fields_json: string
  field_sources_json: string
  created_at: string
  updated_at: string
}

export interface TaskChangeRow {
  id: string
  task_id: string
  changed_at: string
  origin: string
  summary: string
  changes_json: string
}

export interface ReminderRow {
  id: string
  task_id: string
  offset_minutes: number
  enabled: number
  created_at: string
}

export interface ExamRow {
  id: string
  external_id: string
  title: string
  course_name: string | null
  start_at: string | null
  end_at: string | null
  duration_minutes: number | null
  exam_status: string
  answer_status: string
  score: string | null
  mode: string | null
  source_url: string | null
  list_url?: string | null
  location?: string | null
  seat_number?: string | null
  campus?: string | null
  jwxt_exam_id?: string | null
  source: string
  updated_at: string
}

export interface MaterialRow {
  id: string
  course_id: string
  external_id: string
  name: string
  kind: string
  file_type: string | null
  size: string | null
  url: string | null
  source_url: string | null
  folder_path?: string | null
  parent_external_id?: string | null
  folder_data_id?: string | null
  object_id?: string | null
  source: string
  updated_at: string
}

export interface DownloadRow {
  id: string
  filename: string
  url: string
  state: string
  received_bytes: number
  total_bytes: number
  started_at: string
  completed_at: string | null
  save_path: string | null
  material_id: string | null
  attachment_task_id: string | null
  attachment_object_id: string | null
  attachment_file_name: string | null
  attachment_index: number | null
  failure_reason?: string | null
}

export interface MaterialLocalFileRow {
  material_id: string
  course_id: string
  download_id: string | null
  filename: string
  save_path: string
  file_size: number
  downloaded_at: string
}

export interface NoticeRow {
  id: string
  title: string
  body: string
  category: string
  sender: string | null
  course_name: string | null
  published_at: string
  is_read: number | null
  url: string | null
  source: string
}

export interface DeliveryFailureRow {
  dedupe_key: string
  task_id: string
  rule_id: string
  due_at: string
  scheduled_for: string
  attempt_count: number
  last_error: string
  last_attempt_at: string
  next_retry_at: string | null
}

export interface EntryRow {
  id: string
  label: string
  description: string
  url: string
  kind: string
  enabled: number
  sort_order: number
  is_builtin: number
}

export interface StudyNoteRow {
  id: string
  course_id: string | null
  chapter_id: string | null
  task_id: string | null
  exam_id: string | null
  material_id: string | null
  title: string
  content: string
  kind: string
  tags_json: string
  pinned: number
  review_state: string
  agent_managed?: number
  revision?: number
  portable_id?: string | null
  source: string
  created_at: string
  updated_at: string
}

export interface SettingRow {
  key: string
  value: string
}

export interface MetaRow {
  key: string
  value: string
}
