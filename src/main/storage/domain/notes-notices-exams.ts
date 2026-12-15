import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { resolveNoticeCourseName } from '@shared/notice-course'
import { normalizeStudyNoteTags } from '@shared/notes'
import type {
  AppNotice,
  DataSource,
  Exam,
  StudyNote,
  StudyNoteReviewState,
  StudyNoteUpsertInput
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { ExamRow, NoticeRow, StudyNoteRow } from '../rows'
import { mapExamRow, mapStudyNoteRow } from '../mappers'
import { hasTable } from './common'

export interface ProviderNoticeInput {
  externalId: string
  title: string
  body: string
  category?: 'course' | 'system' | 'notice'
  sender?: string | null
  courseName?: string | null
  publishedAt: string
  read?: boolean | null
  url?: string | null
}

export interface ProviderExamInput {
  externalId: string
  title: string
  courseName?: string | null
  startAt?: string | null
  endAt?: string | null
  durationMinutes?: number | null
  examStatus?: string
  answerStatus?: string
  score?: string | null
  mode?: string | null
  sourceUrl?: string | null
  listUrl?: string | null
}

export function listExams(db: DatabaseSync): Exam[] {
  const rows = db
    .prepare(
      `SELECT * FROM exams
         ORDER BY CASE WHEN start_at IS NULL THEN 1 ELSE 0 END ASC, start_at DESC, title ASC`
    )
    .all() as unknown as ExamRow[]
  return rows.map(mapExamRow)
}

export function listStudyNotes(db: DatabaseSync, readOnly: boolean): StudyNote[] {
  if (readOnly && !hasTable(db, 'study_notes')) {
    return []
  }
  const rows = db
    .prepare(
      `SELECT * FROM study_notes
         ORDER BY pinned DESC, updated_at DESC, created_at DESC`
    )
    .all() as unknown as StudyNoteRow[]
  return rows.map(mapStudyNoteRow)
}

export function getStudyNote(db: DatabaseSync, readOnly: boolean, id: string): StudyNote | null {
  if (readOnly && !hasTable(db, 'study_notes')) {
    return null
  }
  const row = db.prepare('SELECT * FROM study_notes WHERE id = ? LIMIT 1').get(id) as
    | StudyNoteRow
    | undefined
  return row ? mapStudyNoteRow(row) : null
}

export function createStudyNote(
  db: DatabaseSync,
  input: StudyNoteUpsertInput,
  portableId?: string | null
): StudyNote {
  return insertNote(db, input, false, portableId)
}

export function createAgentStudyNote(db: DatabaseSync, input: StudyNoteUpsertInput): StudyNote {
  return insertNote(db, input, true)
}

function insertNote(
  db: DatabaseSync,
  input: StudyNoteUpsertInput,
  agentManaged: boolean,
  portableId?: string | null
): StudyNote {
  const now = new Date().toISOString()
  const id = randomUUID()
  const courseId = resolveExistingForeignId(db, 'courses', input.courseId)
  const chapterId = resolveExistingForeignId(db, 'course_chapters', input.chapterId ?? null)
  const taskId = resolveExistingForeignId(db, 'tasks', input.taskId ?? null)
  if (agentManaged) validateAgentNoteLinks(db, input)
  const examId = input.examId ?? null
  const materialId = input.materialId ?? null
  const tags = normalizeStudyNoteTags(input.tags)
  const pinned = input.pinned === true ? 1 : 0
  const reviewState: StudyNoteReviewState = input.reviewState ?? 'none'

  db.prepare(
    `INSERT INTO study_notes
          (id, course_id, chapter_id, task_id, exam_id, material_id, title, content, kind,
           tags_json, pinned, review_state, agent_managed, revision, portable_id, source, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'manual', ?, ?)`
  ).run(
    id,
    courseId,
    chapterId,
    taskId,
    examId,
    materialId,
    input.title.trim(),
    input.content,
    input.kind,
    JSON.stringify(tags),
    pinned,
    reviewState,
    Number(agentManaged),
    portableId === undefined ? id : portableId,
    now,
    now
  )
  return getStudyNote(db, false, id)!
}

export function updateStudyNote(
  db: DatabaseSync,
  id: string,
  input: StudyNoteUpsertInput
): StudyNote {
  return updateNote(db, id, input, false)
}

export type StudyNotePatchInput = {
  [K in keyof StudyNoteUpsertInput]?: StudyNoteUpsertInput[K] | undefined
}

export function updateAgentStudyNote(
  db: DatabaseSync,
  id: string,
  input: StudyNotePatchInput
): StudyNote {
  return updateNote(db, id, input, true)
}

function updateNote(
  db: DatabaseSync,
  id: string,
  input: StudyNotePatchInput,
  agentManaged: boolean
): StudyNote {
  const existing = getStudyNote(db, false, id)
  if (!existing) {
    throw new UserFacingError('NOTE_NOT_FOUND', '笔记不存在或已被删除')
  }
  if (agentManaged && !existing.agentManaged) {
    throw new UserFacingError(
      'AGENT_NOTE_MANUAL_PROTECTED',
      '该笔记由用户手动创建或已手动编辑，禁止外部 Agent 覆盖。'
    )
  }
  const { expectedRevision } = input
  if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
    throw noteConflict()
  }
  const now = new Date().toISOString()
  const courseId =
    input.courseId === undefined
      ? existing.courseId
      : resolveExistingForeignId(db, 'courses', input.courseId)
  const chapterId =
    input.chapterId !== undefined
      ? resolveExistingForeignId(db, 'course_chapters', input.chapterId)
      : existing.chapterId
  const taskId =
    input.taskId !== undefined
      ? resolveExistingForeignId(db, 'tasks', input.taskId)
      : existing.taskId
  if (agentManaged) validateAgentNoteLinks(db, input)
  const examId = input.examId !== undefined ? input.examId : existing.examId
  const materialId = input.materialId !== undefined ? input.materialId : existing.materialId
  const tags = input.tags === undefined ? existing.tags : normalizeStudyNoteTags(input.tags)
  const pinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : existing.pinned ? 1 : 0
  const reviewState: StudyNoteReviewState = input.reviewState ?? existing.reviewState

  const result = db
    .prepare(
      `UPDATE study_notes
         SET course_id = ?, chapter_id = ?, task_id = ?, exam_id = ?, material_id = ?,
             title = ?, content = ?, kind = ?, tags_json = ?, pinned = ?, review_state = ?,
             source = 'manual', agent_managed = ?, updated_at = ?, revision = revision + 1
         WHERE id = ?${expectedRevision === undefined ? '' : ' AND revision = ?'}`
    )
    .run(
      courseId,
      chapterId,
      taskId,
      examId,
      materialId,
      input.title?.trim() ?? existing.title,
      input.content ?? existing.content,
      input.kind ?? existing.kind,
      JSON.stringify(tags),
      pinned,
      reviewState,
      Number(agentManaged),
      now,
      id,
      ...(expectedRevision === undefined ? [] : [expectedRevision])
    )
  if (expectedRevision !== undefined && result.changes === 0) {
    throw noteConflict()
  }
  return getStudyNote(db, false, id)!
}

function noteConflict(): UserFacingError {
  return new UserFacingError('NOTE_CONFLICT', '该笔记已被其他操作更新，请先刷新或确认后再保存。')
}

export function deleteStudyNote(db: DatabaseSync, id: string): void {
  const existing = getStudyNote(db, false, id)
  if (!existing) {
    throw new UserFacingError('NOTE_NOT_FOUND', '笔记不存在或已被删除')
  }
  db.prepare('DELETE FROM study_notes WHERE id = ?').run(id)
}

function validateAgentNoteLinks(
  db: DatabaseSync,
  { examId, materialId }: StudyNotePatchInput
): void {
  if (examId != null && !db.prepare('SELECT 1 FROM exams WHERE id = ?').get(examId)) {
    throw new UserFacingError('EXAM_NOT_FOUND', '关联的考试不存在或已被删除。')
  }
  if (materialId != null && !db.prepare('SELECT 1 FROM materials WHERE id = ?').get(materialId)) {
    throw new UserFacingError('MATERIAL_NOT_FOUND', '关联的资料不存在或已被删除。')
  }
}

function resolveExistingForeignId(
  db: DatabaseSync,
  table: 'courses' | 'course_chapters' | 'tasks',
  id: string | null
): string | null {
  if (!id) return null
  const row = db.prepare(`SELECT id FROM ${table} WHERE id = ? LIMIT 1`).get(id) as
    | { id?: string }
    | undefined
  return row?.id ?? null
}

export function listNotices(db: DatabaseSync, limit = 50): AppNotice[] {
  const rows = db
    .prepare(`SELECT * FROM app_notices ORDER BY published_at DESC, title ASC LIMIT ?`)
    .all(limit) as unknown as NoticeRow[]
  const knownCourseNames = (
    db.prepare('SELECT name FROM courses').all() as unknown as Array<{ name: string }>
  ).map((course) => course.name)
  return rows.map((row) => {
    const courseName = resolveNoticeCourseName({
      title: row.title,
      body: row.body,
      sender: row.sender,
      currentCourseName: row.course_name,
      knownCourseNames
    })
    const category = row.category === 'system' ? 'system' : courseName ? 'course' : 'notice'
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      category,
      publishedAt: row.published_at,
      isDemo: false,
      source: row.source as DataSource,
      sender: row.sender,
      courseName,
      read: row.is_read === null ? null : row.is_read === 1,
      url: row.url
    }
  })
}

export function upsertProviderNotice(
  db: DatabaseSync,
  input: ProviderNoticeInput,
  source: DataSource = 'chaoxing'
): { created: boolean } {
  const existing = db
    .prepare('SELECT id FROM app_notices WHERE source = ? AND external_id = ? LIMIT 1')
    .get(source, input.externalId) as { id: string } | undefined
  const now = new Date().toISOString()
  if (existing) {
    db.prepare(
      `UPDATE app_notices SET title = ?, body = ?, category = ?, sender = ?, course_name = ?,
             published_at = ?, is_read = CASE WHEN is_read = 1 THEN 1 ELSE ? END,
             url = ?, updated_at = ? WHERE id = ? AND source = ?`
    ).run(
      input.title,
      input.body,
      input.category ?? 'notice',
      input.sender ?? null,
      input.courseName ?? null,
      input.publishedAt,
      input.read === undefined || input.read === null ? null : input.read ? 1 : 0,
      input.url ?? null,
      now,
      existing.id,
      source
    )
    return { created: false }
  }
  db.prepare(
    `INSERT INTO app_notices
          (id, external_id, title, body, category, sender, course_name, published_at, is_read, url, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    randomUUID(),
    input.externalId,
    input.title,
    input.body,
    input.category ?? 'notice',
    input.sender ?? null,
    input.courseName ?? null,
    input.publishedAt,
    input.read === undefined || input.read === null ? null : input.read ? 1 : 0,
    input.url ?? null,
    source,
    now
  )
  return { created: true }
}

export function markNoticeRead(db: DatabaseSync, id: string): boolean {
  const now = new Date().toISOString()
  const result = db
    .prepare(
      `UPDATE app_notices
          SET is_read = 1, updated_at = CASE WHEN is_read = 1 THEN updated_at ELSE ? END
        WHERE id = ?`
    )
    .run(now, id)
  return Number(result.changes ?? 0) > 0
}

export function markAllNoticesRead(db: DatabaseSync, ids?: readonly string[]): number {
  const now = new Date().toISOString()
  if (ids !== undefined) {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const raw of ids) {
      if (typeof raw !== 'string') continue
      const id = raw.trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      unique.push(id)
    }
    if (unique.length === 0) return 0
    const placeholders = unique.map(() => '?').join(', ')
    const result = db
      .prepare(
        `UPDATE app_notices SET is_read = 1, updated_at = ?
          WHERE is_read = 0 AND id IN (${placeholders})`
      )
      .run(now, ...unique)
    return Number(result.changes ?? 0)
  }
  const result = db
    .prepare('UPDATE app_notices SET is_read = 1, updated_at = ? WHERE is_read = 0')
    .run(now)
  return Number(result.changes ?? 0)
}

export function upsertProviderExam(
  db: DatabaseSync,
  input: ProviderExamInput,
  source: DataSource = 'chaoxing'
): { exam: Exam; created: boolean } {
  const existing = db
    .prepare('SELECT * FROM exams WHERE source = ? AND external_id = ?')
    .get(source, input.externalId) as ExamRow | undefined
  const now = new Date().toISOString()
  if (existing) {
    db.prepare(
      `UPDATE exams SET title = ?, course_name = ?, start_at = ?, end_at = ?,
             duration_minutes = ?, exam_status = ?, answer_status = ?, score = ?, mode = ?,
             source_url = ?, list_url = ?, updated_at = ?
           WHERE id = ? AND source = ?`
    ).run(
      input.title,
      input.courseName ?? existing.course_name,
      input.startAt !== undefined ? input.startAt : existing.start_at,
      input.endAt !== undefined ? input.endAt : existing.end_at,
      input.durationMinutes !== undefined ? input.durationMinutes : existing.duration_minutes,
      input.examStatus ?? existing.exam_status,
      input.answerStatus ?? existing.answer_status,
      input.score !== undefined ? input.score : existing.score,
      input.mode !== undefined ? input.mode : existing.mode,
      input.sourceUrl !== undefined ? input.sourceUrl : existing.source_url,
      input.listUrl !== undefined ? input.listUrl : (existing.list_url ?? null),
      now,
      existing.id,
      source
    )
    const exam = db
      .prepare('SELECT * FROM exams WHERE id = ?')
      .get(existing.id) as unknown as ExamRow
    return { exam: mapExamRow(exam), created: false }
  }
  const id = randomUUID()
  db.prepare(
    `INSERT INTO exams
          (id, external_id, title, course_name, start_at, end_at, duration_minutes,
           exam_status, answer_status, score, mode, source_url, list_url, source, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.externalId,
    input.title,
    input.courseName ?? null,
    input.startAt ?? null,
    input.endAt ?? null,
    input.durationMinutes ?? null,
    input.examStatus ?? '',
    input.answerStatus ?? '',
    input.score ?? null,
    input.mode ?? null,
    input.sourceUrl ?? null,
    input.listUrl ?? null,
    source,
    now
  )
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(id) as unknown as ExamRow
  return { exam: mapExamRow(exam), created: true }
}
