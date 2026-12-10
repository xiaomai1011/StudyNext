import type { DatabaseSync } from 'node:sqlite'
import { COURSE_SCORE_OVERVIEWS_SCHEMA, MATERIAL_TEXT_SCHEMA } from './schema'

function ensureColumn(db: DatabaseSync, table: string, name: string, definition: string): void {
  if (
    !db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .some((column) => column.name === name)
  ) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
  }
}

/**
 * Brings an existing database up to the current column set. Every step is
 * idempotent because the app can open a workspace written by any older build,
 * including a read-only archived one.
 */
export function migrateSchema(db: DatabaseSync): void {
  const columns = db.prepare('PRAGMA table_info(courses)').all() as unknown as Array<{
    name: string
  }>
  if (!columns.some((column) => column.name === 'external_id')) {
    db.exec('ALTER TABLE courses ADD COLUMN external_id TEXT')
  }
  const addCourseColumn = (name: string, definition: string): void => {
    if (!columns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE courses ADD COLUMN ${name} ${definition}`)
    }
  }
  addCourseColumn('semester_start', 'TEXT')
  addCourseColumn('max_week', 'INTEGER NOT NULL DEFAULT 0')
  addCourseColumn('clazz_id', 'TEXT')
  addCourseColumn('class_name', 'TEXT')
  addCourseColumn('learning_progress_json', 'TEXT')
  const chapterColumns = db
    .prepare('PRAGMA table_info(course_chapters)')
    .all() as unknown as Array<{
    name: string
  }>
  const addChapterColumn = (name: string, definition: string): void => {
    if (!chapterColumns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE course_chapters ADD COLUMN ${name} ${definition}`)
    }
  }
  addChapterColumn('source_url', 'TEXT')
  addChapterColumn('sections_json', "TEXT NOT NULL DEFAULT '[]'")
  addChapterColumn('learning_strategy_json', 'TEXT')
  // Older U校园 syncs generated unnamed task rows from raw strategy IDs.
  db.exec(`
    DELETE FROM study_points
    WHERE source = 'unipus' AND title = '学习任务' AND kind = 'other'
      AND duration_minutes IS NULL AND external_id GLOB 'unipus:unit:*:point:*';
  `)
  const examColumns = db.prepare('PRAGMA table_info(exams)').all()
  if (!examColumns.some((column) => column.name === 'list_url')) {
    db.exec('ALTER TABLE exams ADD COLUMN list_url TEXT')
  }
  const taskColumns = db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{
    name: string
  }>
  const addTaskColumn = (name: string, definition: string): void => {
    if (!taskColumns.some((column) => column.name === name)) {
      db.exec(`ALTER TABLE tasks ADD COLUMN ${name} ${definition}`)
    }
  }
  addTaskColumn('completion_source', 'TEXT')
  addTaskColumn('source_updated_at', 'TEXT')
  addTaskColumn('source_url', 'TEXT')
  addTaskColumn('platform_status', 'TEXT')
  addTaskColumn('platform_status_kind', "TEXT NOT NULL DEFAULT 'unknown'")
  addTaskColumn('submission_closed', 'INTEGER NOT NULL DEFAULT 0')
  addTaskColumn('archived_at', 'TEXT')
  addTaskColumn('submitted_at', 'TEXT')
  addTaskColumn('score', 'TEXT')
  addTaskColumn('full_score', 'TEXT')
  addTaskColumn('teacher_feedback', 'TEXT')
  addTaskColumn('prompt_summary', 'TEXT')
  addTaskColumn('attachments_json', "TEXT NOT NULL DEFAULT '[]'")
  // 旧版本把平台状态简化为 pending/done，升级到细粒度状态。
  db.prepare(
    "UPDATE tasks SET platform_status_kind = 'not_submitted' WHERE platform_status_kind = 'pending'"
  ).run()
  addTaskColumn('manual_fields_json', "TEXT NOT NULL DEFAULT '[]'")
  addTaskColumn('field_sources_json', "TEXT NOT NULL DEFAULT '{}'")
  const downloadColumns = db.prepare('PRAGMA table_info(downloads)').all() as unknown as Array<{
    name: string
  }>
  if (!downloadColumns.some((column) => column.name === 'material_id')) {
    db.exec('ALTER TABLE downloads ADD COLUMN material_id TEXT')
  }
  if (!downloadColumns.some((column) => column.name === 'attachment_task_id')) {
    db.exec('ALTER TABLE downloads ADD COLUMN attachment_task_id TEXT')
  }
  if (!downloadColumns.some((column) => column.name === 'attachment_object_id')) {
    db.exec('ALTER TABLE downloads ADD COLUMN attachment_object_id TEXT')
  }
  if (!downloadColumns.some((column) => column.name === 'attachment_file_name')) {
    db.exec('ALTER TABLE downloads ADD COLUMN attachment_file_name TEXT')
  }
  if (!downloadColumns.some((column) => column.name === 'attachment_index')) {
    db.exec('ALTER TABLE downloads ADD COLUMN attachment_index INTEGER')
  }
  if (!downloadColumns.some((column) => column.name === 'failure_reason')) {
    db.exec('ALTER TABLE downloads ADD COLUMN failure_reason TEXT')
  }
  const materialColumns = db.prepare('PRAGMA table_info(materials)').all() as unknown as Array<{
    name: string
  }>
  if (!materialColumns.some((column) => column.name === 'folder_path')) {
    db.exec('ALTER TABLE materials ADD COLUMN folder_path TEXT')
  }
  if (!materialColumns.some((column) => column.name === 'parent_external_id')) {
    db.exec('ALTER TABLE materials ADD COLUMN parent_external_id TEXT')
  }
  if (!materialColumns.some((column) => column.name === 'folder_data_id')) {
    db.exec('ALTER TABLE materials ADD COLUMN folder_data_id TEXT')
  }
  if (!materialColumns.some((column) => column.name === 'object_id')) {
    db.exec('ALTER TABLE materials ADD COLUMN object_id TEXT')
  }
  db.exec(`
      DROP INDEX IF EXISTS idx_chapters_external;
      DROP INDEX IF EXISTS idx_points_external;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_materials_source_external
        ON materials(course_id, source, external_id);
      DROP INDEX IF EXISTS idx_materials_external;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_external
        ON courses(source, external_id) WHERE external_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_chapters_external
        ON course_chapters(course_id, source, external_id) WHERE external_id IS NOT NULL;
      CREATE UNIQUE INDEX idx_points_external
        ON study_points(course_id, source, external_id) WHERE external_id IS NOT NULL;
      ${COURSE_SCORE_OVERVIEWS_SCHEMA}
      ${MATERIAL_TEXT_SCHEMA}
      CREATE TABLE IF NOT EXISTS task_change_log (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        changed_at TEXT NOT NULL,
        origin TEXT NOT NULL,
        summary TEXT NOT NULL,
        changes_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_task_changes_task
        ON task_change_log(task_id, changed_at DESC);
      CREATE TABLE IF NOT EXISTS material_local_files (
        material_id TEXT PRIMARY KEY,
        course_id TEXT NOT NULL,
        download_id TEXT,
        filename TEXT NOT NULL,
        save_path TEXT NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        downloaded_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_material_local_course
        ON material_local_files(course_id);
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
    `)
  ensureColumn(db, 'material_text_cache', 'status', "TEXT NOT NULL DEFAULT 'ok'")
  ensureColumn(
    db,
    'study_notes',
    'agent_managed',
    'INTEGER NOT NULL DEFAULT 0 CHECK (agent_managed IN (0, 1))'
  )
}
