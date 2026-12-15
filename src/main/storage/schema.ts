// Install after migrations have added portable_id to legacy tables.
export const STUDY_NOTE_PORTABLE_INDEX_SCHEMA = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_study_notes_portable_id
  ON study_notes(portable_id) WHERE portable_id IS NOT NULL;
`

export const COURSE_SCORE_OVERVIEWS_SCHEMA = `
CREATE TABLE IF NOT EXISTS course_score_overviews (
  course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  course_key TEXT NOT NULL,
  availability TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  overall_score REAL,
  max_score REAL,
  progress_percent REAL,
  score_hidden INTEGER NOT NULL DEFAULT 0 CHECK (score_hidden IN (0, 1)),
  weights_json TEXT NOT NULL DEFAULT '[]',
  study_summary_json TEXT,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);
`

export const MATERIAL_TEXT_SCHEMA = `
CREATE TABLE IF NOT EXISTS material_text_cache (
  material_id TEXT PRIMARY KEY REFERENCES materials(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_mtime_ms INTEGER NOT NULL,
  format TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  extractor_version INTEGER NOT NULL DEFAULT 1,
  page_count INTEGER NOT NULL,
  total_chars INTEGER NOT NULL,
  extracted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS material_text_pages (
  material_id TEXT NOT NULL REFERENCES material_text_cache(material_id) ON DELETE CASCADE,
  page_number INTEGER NOT NULL,
  text TEXT NOT NULL,
  PRIMARY KEY (material_id, page_number)
);
CREATE VIRTUAL TABLE IF NOT EXISTS material_text_fts
  USING fts5(material_id UNINDEXED, page_number UNINDEXED, text, tokenize='trigram');
CREATE TRIGGER IF NOT EXISTS delete_material_text_fts
  AFTER DELETE ON material_text_cache BEGIN
    DELETE FROM material_text_fts WHERE material_id = OLD.material_id;
  END;
`

export const JWXT_SCHEMA = `
CREATE TABLE IF NOT EXISTS jwxt_profile (
  id TEXT PRIMARY KEY CHECK (id = 'singleton'),
  student_name TEXT,
  student_id_masked TEXT,
  college TEXT,
  major TEXT,
  class_name TEXT,
  grade_year TEXT,
  current_term TEXT,
  status_label TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_courses (
  course_key TEXT PRIMARY KEY,
  code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  teacher TEXT NOT NULL DEFAULT '',
  semester TEXT NOT NULL DEFAULT '',
  class_name TEXT,
  credit REAL,
  course_nature TEXT,
  schedule_json TEXT NOT NULL DEFAULT '[]',
  semester_start TEXT,
  max_week INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_course_links (
  jwxt_course_key TEXT PRIMARY KEY,
  target_course_id TEXT,
  match_mode TEXT NOT NULL CHECK (match_mode IN ('auto', 'manual', 'unlinked')),
  previous_schedule_json TEXT,
  previous_semester_start TEXT,
  previous_max_week INTEGER,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_grades (
  id TEXT PRIMARY KEY,
  semester TEXT NOT NULL DEFAULT '',
  course_code TEXT NOT NULL DEFAULT '',
  course_name TEXT NOT NULL,
  credit REAL,
  score TEXT NOT NULL,
  numeric_score REAL,
  gpa REAL,
  course_nature TEXT,
  exam_nature TEXT,
  passed INTEGER,
  retake INTEGER NOT NULL DEFAULT 0 CHECK (retake IN (0, 1)),
  components_json TEXT NOT NULL DEFAULT '[]',
  teacher TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_academic_progress (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  required_credits REAL NOT NULL DEFAULT 0,
  earned_credits REAL NOT NULL DEFAULT 0,
  in_progress_credits REAL NOT NULL DEFAULT 0,
  remaining_credits REAL NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_exams (
  id TEXT PRIMARY KEY,
  semester TEXT NOT NULL DEFAULT '',
  course_name TEXT NOT NULL,
  title TEXT NOT NULL,
  start_at TEXT,
  end_at TEXT,
  location TEXT,
  campus TEXT,
  seat_number TEXT,
  mode TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_notices (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  url TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS jwxt_schedule_adjustments (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('holiday', 'swap')),
  label TEXT NOT NULL,
  source_weekday INTEGER,
  updated_at TEXT NOT NULL
);
`

/**
 * Base schema for a fresh StudyNext workspace. Legacy columns that are added
 * later by `migrations.ts` are also declared here so new databases are created
 * in their final shape.
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  external_id TEXT,
  name TEXT NOT NULL,
  code TEXT NOT NULL DEFAULT '',
  teacher TEXT NOT NULL DEFAULT '',
  semester TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '其他',
  color TEXT NOT NULL,
  favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1)),
  clazz_id TEXT,
  class_name TEXT,
  schedule_json TEXT NOT NULL DEFAULT '[]',
  semester_start TEXT,
  max_week INTEGER NOT NULL DEFAULT 0,
  learning_progress_json TEXT,
  credit REAL,
  course_nature TEXT,
  schedule_source TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  source_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

${COURSE_SCORE_OVERVIEWS_SCHEMA}

CREATE TABLE IF NOT EXISTS course_chapters (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  external_id TEXT,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  progress REAL NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  last_studied_at TEXT,
  source_url TEXT,
  sections_json TEXT NOT NULL DEFAULT '[]',
  learning_strategy_json TEXT, -- ChapterLearningStrategy JSON, including optional task counts
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chapters_course ON course_chapters(course_id, sort_order);

CREATE TABLE IF NOT EXISTS study_points (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL REFERENCES course_chapters(id) ON DELETE CASCADE,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  external_id TEXT,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other'
    CHECK (kind IN ('video', 'reading', 'quiz', 'discussion', 'assignment', 'other')),
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'done')),
  duration_minutes INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_points_chapter ON study_points(chapter_id, sort_order);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  priority TEXT NOT NULL CHECK (priority IN ('high', 'medium', 'low')),
  kind TEXT NOT NULL CHECK (kind IN ('homework', 'exam', 'reading', 'activity', 'other')),
  status TEXT NOT NULL CHECK (status IN ('todo', 'done')),
  due_at TEXT NOT NULL,
  completed_at TEXT,
  completion_source TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  source_updated_at TEXT,
  source_url TEXT,
  platform_status TEXT,
  platform_status_kind TEXT NOT NULL DEFAULT 'unknown',
  submission_closed INTEGER NOT NULL DEFAULT 0 CHECK (submission_closed IN (0, 1)),
  archived_at TEXT,
  submitted_at TEXT,
  score TEXT,
  full_score TEXT,
  teacher_feedback TEXT,
  prompt_summary TEXT,
  attachments_json TEXT NOT NULL DEFAULT '[]',
  manual_fields_json TEXT NOT NULL DEFAULT '[]',
  field_sources_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_external
  ON tasks(source, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(status, due_at);

CREATE TABLE IF NOT EXISTS exams (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  course_name TEXT,
  start_at TEXT,
  end_at TEXT,
  duration_minutes INTEGER,
  exam_status TEXT NOT NULL DEFAULT '',
  answer_status TEXT NOT NULL DEFAULT '',
  score TEXT,
  mode TEXT,
  source_url TEXT,
  list_url TEXT,
  location TEXT,
  seat_number TEXT,
  campus TEXT,
  jwxt_exam_id TEXT, -- provenance for exam enrichment, not the platform exam identity
  source TEXT NOT NULL DEFAULT 'chaoxing',
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_external ON exams(source, external_id);
CREATE INDEX IF NOT EXISTS idx_exams_start ON exams(start_at);

CREATE TABLE IF NOT EXISTS materials (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file',
  file_type TEXT,
  size TEXT,
  url TEXT,
  source_url TEXT,
  folder_path TEXT,
  parent_external_id TEXT,
  folder_data_id TEXT,
  object_id TEXT,
  source TEXT NOT NULL DEFAULT 'chaoxing',
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_source_external ON materials(course_id, source, external_id);
CREATE INDEX IF NOT EXISTS idx_materials_course ON materials(course_id, kind, name);

CREATE TABLE IF NOT EXISTS downloads (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL,
  received_bytes INTEGER NOT NULL DEFAULT 0,
  total_bytes INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  save_path TEXT,
  material_id TEXT,
  attachment_task_id TEXT,
  attachment_object_id TEXT,
  attachment_file_name TEXT,
  attachment_index INTEGER,
  failure_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_downloads_started ON downloads(started_at DESC);

CREATE TABLE IF NOT EXISTS material_local_files (
  material_id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  download_id TEXT,
  filename TEXT NOT NULL,
  save_path TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  downloaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_material_local_course ON material_local_files(course_id);

CREATE TABLE IF NOT EXISTS app_notices (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'notice',
  sender TEXT,
  course_name TEXT,
  published_at TEXT NOT NULL,
  is_read INTEGER,
  url TEXT,
  source TEXT NOT NULL DEFAULT 'chaoxing',
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notices_external ON app_notices(source, external_id);
CREATE INDEX IF NOT EXISTS idx_notices_published ON app_notices(published_at DESC);

CREATE TABLE IF NOT EXISTS task_change_log (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  changed_at TEXT NOT NULL,
  origin TEXT NOT NULL,
  summary TEXT NOT NULL,
  changes_json TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_task_changes_task ON task_change_log(task_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS task_reminders (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  offset_minutes INTEGER NOT NULL CHECK (offset_minutes >= 5),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(task_id, offset_minutes)
);
CREATE INDEX IF NOT EXISTS idx_task_reminders_task ON task_reminders(task_id);

CREATE TABLE IF NOT EXISTS notification_deliveries (
  dedupe_key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES task_reminders(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  delivered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'delivered',
  claim_token TEXT,
  lease_expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_delivery_task ON notification_deliveries(task_id);

CREATE TABLE IF NOT EXISTS notification_delivery_failures (
  dedupe_key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL REFERENCES task_reminders(id) ON DELETE CASCADE,
  due_at TEXT NOT NULL,
  scheduled_for TEXT NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count >= 1),
  last_error TEXT NOT NULL,
  last_attempt_at TEXT NOT NULL,
  next_retry_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_delivery_failure_retry
  ON notification_delivery_failures(next_retry_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS official_entries (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL,
  kind TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 100,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK (is_builtin IN (0, 1))
);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

${MATERIAL_TEXT_SCHEMA}

${JWXT_SCHEMA}

CREATE TABLE IF NOT EXISTS study_notes (
  id TEXT PRIMARY KEY,
  course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
  chapter_id TEXT REFERENCES course_chapters(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  exam_id TEXT,
  material_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'lecture'
    CHECK (kind IN ('lecture', 'review', 'draft', 'mistake')),
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  review_state TEXT NOT NULL DEFAULT 'none'
    CHECK (review_state IN ('none', 'to_review', 'mastered')),
  agent_managed INTEGER NOT NULL DEFAULT 0 CHECK (agent_managed IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  portable_id TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('demo', 'manual')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_study_notes_course
  ON study_notes(course_id, pinned DESC, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_study_notes_review
  ON study_notes(review_state, updated_at DESC);

CREATE TABLE IF NOT EXISTS homework_submission_drafts (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  answers_json TEXT NOT NULL DEFAULT '[]',
  auto_save_cloud_draft INTEGER NOT NULL DEFAULT 1 CHECK (auto_save_cloud_draft IN (0, 1)),
  source_note_id TEXT REFERENCES study_notes(id) ON DELETE SET NULL,
  last_probed_at TEXT,
  last_staged_at TEXT,
  updated_at TEXT NOT NULL
);
`
