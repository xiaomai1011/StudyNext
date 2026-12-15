import type { DatabaseSync } from 'node:sqlite'
import { SCHEMA, STUDY_NOTE_PORTABLE_INDEX_SCHEMA } from './schema'

export const LEGACY_DATA_MIGRATION_VERSION = 1
export const CURRENT_SCHEMA_VERSION = 4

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

function ensureCourseScopedExternalIndex(db: DatabaseSync, name: string, table: string): void {
  const definition = `CREATE UNIQUE INDEX IF NOT EXISTS ${name}
    ON ${table}(course_id, source, external_id) WHERE external_id IS NOT NULL`
  const existing = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(name)?.sql
  const normalize = (sql: string): string =>
    sql
      .toLowerCase()
      .replace(/[\s"`[\]]/g, '')
      .replace('ifnotexists', '')
  if (typeof existing === 'string') {
    if (normalize(existing) === normalize(definition)) return
    db.exec(`DROP INDEX IF EXISTS ${name}`)
  }
  db.exec(definition)
}

/** Initialize or repair the schema. Writable startup calls this under BEGIN IMMEDIATE. */
export function migrateSchema(db: DatabaseSync, runDataMigrations = true): void {
  db.exec(SCHEMA)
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
  ensureColumn(db, 'courses', 'credit', 'REAL')
  ensureColumn(db, 'courses', 'course_nature', 'TEXT')
  ensureColumn(db, 'courses', 'schedule_source', 'TEXT')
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
  const examColumns = db.prepare('PRAGMA table_info(exams)').all()
  if (!examColumns.some((column) => column.name === 'list_url')) {
    db.exec('ALTER TABLE exams ADD COLUMN list_url TEXT')
  }
  ensureColumn(db, 'exams', 'location', 'TEXT')
  ensureColumn(db, 'exams', 'seat_number', 'TEXT')
  ensureColumn(db, 'exams', 'campus', 'TEXT')
  ensureColumn(db, 'exams', 'jwxt_exam_id', 'TEXT')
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
  addTaskColumn('manual_fields_json', "TEXT NOT NULL DEFAULT '[]'")
  addTaskColumn('field_sources_json', "TEXT NOT NULL DEFAULT '{}'")
  const downloadColumns = db.prepare('PRAGMA table_info(downloads)').all() as unknown as Array<{
    name: string
  }>
  if (!downloadColumns.some((column) => column.name === 'material_id')) {
    db.exec('ALTER TABLE downloads ADD COLUMN material_id TEXT')
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_downloads_completed_material
      ON downloads(material_id, COALESCE(completed_at, started_at) DESC, started_at DESC)
      WHERE state = 'completed' AND material_id IS NOT NULL;
  `)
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
  if (runDataMigrations) {
    // Older U校园 syncs generated unnamed task rows from raw strategy IDs.
    db.exec(`
      DELETE FROM study_points
      WHERE source = 'unipus' AND title = '学习任务' AND kind = 'other'
        AND duration_minutes IS NULL AND external_id GLOB 'unipus:unit:*:point:*';
      UPDATE tasks SET platform_status_kind = 'not_submitted' WHERE platform_status_kind = 'pending';
    `)
  }
  ensureCourseScopedExternalIndex(db, 'idx_chapters_external', 'course_chapters')
  ensureCourseScopedExternalIndex(db, 'idx_points_external', 'study_points')
  db.exec(`
    DROP INDEX IF EXISTS idx_materials_external;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_courses_external
      ON courses(source, external_id) WHERE external_id IS NOT NULL;
  `)
  ensureColumn(db, 'notification_deliveries', 'status', "TEXT NOT NULL DEFAULT 'delivered'")
  ensureColumn(db, 'notification_deliveries', 'claim_token', 'TEXT')
  ensureColumn(db, 'notification_deliveries', 'lease_expires_at', 'TEXT')
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_delivery_claimed
      ON notification_deliveries(lease_expires_at) WHERE status = 'claimed';
  `)
  ensureColumn(db, 'material_text_cache', 'status', "TEXT NOT NULL DEFAULT 'ok'")
  ensureColumn(
    db,
    'study_notes',
    'agent_managed',
    'INTEGER NOT NULL DEFAULT 0 CHECK (agent_managed IN (0, 1))'
  )
  ensureColumn(db, 'study_notes', 'revision', 'INTEGER NOT NULL DEFAULT 1')
  ensureColumn(db, 'study_notes', 'portable_id', 'TEXT')
  db.exec(STUDY_NOTE_PORTABLE_INDEX_SCHEMA)
  ensureColumn(db, 'material_text_cache', 'extractor_version', 'INTEGER NOT NULL DEFAULT 1')
}
