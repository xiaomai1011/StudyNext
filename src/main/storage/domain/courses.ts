import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { COURSE_COLORS } from '@shared/constants'
import type {
  Chapter,
  ChapterSection,
  Course,
  CourseSession,
  DataSource,
  StudyPoint,
  StudyPointKind
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { ChapterRow, CourseRow, StudyPointRow } from '../rows'
import {
  clampProgress,
  currentSemesterLabel,
  mapChapterRow,
  mapCourseRow,
  mapStudyPointRow,
  parseChapterSections
} from '../mappers'

export interface SnapshotCourseInput {
  externalId: string
  name: string
  code: string
  teacher: string
  category: string
  sourceUrl: string | null
  schedule: CourseSession[]
}

export interface ProviderCourseInput {
  externalId: string
  name: string
  teacher: string
  semester?: string
  sourceUrl: string | null
  clazzId?: string | null
  className?: string | null
  schedule?: CourseSession[]
  semesterStart?: string | null
  maxWeek?: number
}

export interface SnapshotChapterInput {
  courseId: string
  externalId: string
  title: string
  sortOrder: number
  progress: number
  sourceUrl?: string | null
  sections?: ChapterSection[]
}

export interface SnapshotPointInput {
  chapterId: string
  courseId: string
  externalId: string
  title: string
  kind: StudyPointKind
  completed: boolean
  durationMinutes: number | null
  sortOrder: number
}

export function listCourses(db: DatabaseSync): Course[] {
  const rows = db
    .prepare('SELECT * FROM courses ORDER BY favorite DESC, name COLLATE NOCASE ASC')
    .all() as unknown as CourseRow[]
  return rows.map(mapCourseRow)
}

export function getCourse(db: DatabaseSync, id: string): Course | null {
  const row = db.prepare('SELECT * FROM courses WHERE id = ?').get(id) as CourseRow | undefined
  return row ? mapCourseRow(row) : null
}

/** 按来源 + 名称查找课程；用于导入任务时限定在 import 记录内匹配。 */
export function findCourseByName(
  db: DatabaseSync,
  name: string,
  source?: DataSource
): Course | null {
  const row = source
    ? (db
        .prepare('SELECT * FROM courses WHERE name = ? COLLATE NOCASE AND source = ? LIMIT 1')
        .get(name.trim(), source) as CourseRow | undefined)
    : (db
        .prepare('SELECT * FROM courses WHERE name = ? COLLATE NOCASE LIMIT 1')
        .get(name.trim()) as CourseRow | undefined)
  return row ? mapCourseRow(row) : null
}

export function findCourseByExternalId(
  db: DatabaseSync,
  source: DataSource,
  externalId: string
): Course | null {
  const row = db
    .prepare('SELECT * FROM courses WHERE source = ? AND external_id = ? LIMIT 1')
    .get(source, externalId) as CourseRow | undefined
  return row ? mapCourseRow(row) : null
}

export function setCourseFavorite(db: DatabaseSync, id: string, favorite: boolean): Course {
  const now = new Date().toISOString()
  const result = db
    .prepare('UPDATE courses SET favorite = ?, updated_at = ? WHERE id = ?')
    .run(favorite ? 1 : 0, now, id)
  if (Number(result.changes) === 0) {
    throw new UserFacingError('COURSE_NOT_FOUND', '课程不存在')
  }
  const course = getCourse(db, id)
  if (!course) throw new UserFacingError('COURSE_NOT_FOUND', '课程不存在')
  return course
}

/** 快照任务缺少课程引用时的兜底：只复用 import 来源的同名课程，绝不认领平台课程。 */
export function createImportedCourse(db: DatabaseSync, name: string): Course {
  const existing = findCourseByName(db, name, 'import')
  if (existing) return existing
  const id = randomUUID()
  const now = new Date().toISOString()
  const color = COURSE_COLORS[Math.floor(Math.random() * COURSE_COLORS.length)] ?? COURSE_COLORS[0]
  db.prepare(
    `
        INSERT INTO courses
          (id, name, code, teacher, semester, category, color, favorite, schedule_json,
           source, source_url, created_at, updated_at)
        VALUES (?, ?, '', '', ?, '导入', ?, 0, '[]', 'import', NULL, ?, ?)
      `
  ).run(id, name.trim(), currentSemesterLabel(), color, now, now)
  const created = getCourse(db, id)
  if (!created) throw new UserFacingError('COURSE_CREATE_FAILED', '课程创建失败')
  return created
}

export function listChapters(db: DatabaseSync): Chapter[] {
  const rows = db
    .prepare(
      `
        SELECT chapter.* FROM course_chapters chapter
        JOIN courses course ON course.id = chapter.course_id
        ORDER BY course.name COLLATE NOCASE ASC, chapter.sort_order ASC, chapter.title ASC
      `
    )
    .all() as unknown as ChapterRow[]
  return rows.map(mapChapterRow)
}

export function listStudyPoints(db: DatabaseSync): StudyPoint[] {
  const rows = db
    .prepare(
      `
        SELECT point.* FROM study_points point
        JOIN course_chapters chapter ON chapter.id = point.chapter_id
        ORDER BY chapter.sort_order ASC, point.sort_order ASC, point.title ASC
      `
    )
    .all() as unknown as StudyPointRow[]
  return rows.map(mapStudyPointRow)
}

export function getChapter(db: DatabaseSync, id: string): Chapter | null {
  const row = db.prepare('SELECT * FROM course_chapters WHERE id = ?').get(id) as
    | ChapterRow
    | undefined
  return row ? mapChapterRow(row) : null
}

export function getStudyPoint(db: DatabaseSync, id: string): StudyPoint | null {
  const row = db.prepare('SELECT * FROM study_points WHERE id = ?').get(id) as
    | StudyPointRow
    | undefined
  return row ? mapStudyPointRow(row) : null
}

/**
 * 快照导入专用：只按 (source='import', externalId) 去重。
 * 不按名称或平台来源回退匹配，避免把真实学习通课程改写成导入课程。
 * 同名课程允许共存；导入只新增或更新自己的导入记录。
 */
export function upsertSnapshotCourse(
  db: DatabaseSync,
  input: SnapshotCourseInput
): { course: Course; created: boolean } {
  const existing = findCourseByExternalId(db, 'import', input.externalId)
  const now = new Date().toISOString()
  if (existing) {
    db.prepare(
      `
          UPDATE courses SET
            external_id = ?, name = ?, code = ?, teacher = ?, category = ?,
            schedule_json = ?, source = 'import', source_url = ?, updated_at = ?
          WHERE id = ?
        `
    ).run(
      input.externalId,
      input.name.trim(),
      input.code.trim(),
      input.teacher.trim(),
      input.category.trim() || '学习通',
      JSON.stringify(input.schedule),
      input.sourceUrl,
      now,
      existing.id
    )
    const course = getCourse(db, existing.id)
    if (!course) throw new UserFacingError('COURSE_UPDATE_FAILED', '课程更新失败')
    return { course, created: false }
  }
  const id = randomUUID()
  const color = COURSE_COLORS[Math.floor(Math.random() * COURSE_COLORS.length)] ?? COURSE_COLORS[0]
  db.prepare(
    `
        INSERT INTO courses
          (id, external_id, name, code, teacher, semester, category, color, favorite,
           schedule_json, source, source_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'import', ?, ?, ?)
      `
  ).run(
    id,
    input.externalId,
    input.name.trim(),
    input.code.trim(),
    input.teacher.trim(),
    currentSemesterLabel(),
    input.category.trim() || '学习通',
    color,
    JSON.stringify(input.schedule),
    input.sourceUrl,
    now,
    now
  )
  const course = getCourse(db, id)
  if (!course) throw new UserFacingError('COURSE_CREATE_FAILED', '课程创建失败')
  return { course, created: true }
}

/**
 * 平台会话同步专用：按 (source, externalId) 去重写入课程。
 * 只更新平台可提供的字段，保留用户改过的收藏、颜色、分类与本地课表。
 */
export function upsertProviderCourse(
  db: DatabaseSync,
  input: ProviderCourseInput,
  source: DataSource = 'chaoxing'
): { course: Course; created: boolean } {
  const existing = findCourseByExternalId(db, source, input.externalId)
  const now = new Date().toISOString()
  if (existing) {
    const scheduleJson = input.schedule ? JSON.stringify(input.schedule) : existing.schedule
    const scheduleValue =
      typeof scheduleJson === 'string' ? scheduleJson : JSON.stringify(scheduleJson)
    const incomingName = input.name.trim()
    // 绝不用占位名“未命名课程”覆盖数据库中已经存在的真实课程名。
    const nextName =
      incomingName && incomingName !== '未命名课程'
        ? incomingName
        : existing.name.trim() || '未命名课程'
    db.prepare(
      `UPDATE courses SET name = ?, teacher = ?, semester = ?, source_url = ?,
             clazz_id = ?, class_name = ?, schedule_json = ?, semester_start = ?, max_week = ?, updated_at = ?
           WHERE id = ?`
    ).run(
      nextName,
      input.teacher.trim() || existing.teacher,
      input.semester?.trim() || existing.semester,
      input.sourceUrl,
      input.clazzId !== undefined ? input.clazzId : (existing.clazzId ?? null),
      input.className !== undefined ? input.className : (existing.className ?? null),
      scheduleValue,
      input.semesterStart !== undefined ? input.semesterStart : (existing.semesterStart ?? null),
      input.maxWeek !== undefined ? input.maxWeek : (existing.maxWeek ?? 0),
      now,
      existing.id
    )
    const course = getCourse(db, existing.id)
    if (!course) throw new UserFacingError('COURSE_UPDATE_FAILED', '课程更新失败')
    return { course, created: false }
  }
  const id = randomUUID()
  const color = COURSE_COLORS[Math.floor(Math.random() * COURSE_COLORS.length)] ?? COURSE_COLORS[0]
  db.prepare(
    `INSERT INTO courses
          (id, external_id, name, code, teacher, semester, category, color, favorite,
           clazz_id, class_name, schedule_json, semester_start, max_week, source, source_url, created_at, updated_at)
         VALUES (?, ?, ?, '', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.externalId,
    input.name.trim() || '未命名课程',
    input.teacher.trim(),
    input.semester?.trim() || currentSemesterLabel(),
    '学习通',
    color,
    input.clazzId ?? null,
    input.className ?? null,
    JSON.stringify(input.schedule ?? []),
    input.semesterStart ?? null,
    input.maxWeek ?? 0,
    source,
    input.sourceUrl,
    now,
    now
  )
  const course = getCourse(db, id)
  if (!course) throw new UserFacingError('COURSE_CREATE_FAILED', '课程创建失败')
  return { course, created: true }
}

export function upsertSnapshotChapter(
  db: DatabaseSync,
  input: SnapshotChapterInput,
  source: DataSource = 'import'
): { chapter: Chapter; created: boolean } {
  const now = new Date().toISOString()
  const existing = db
    .prepare(
      'SELECT * FROM course_chapters WHERE course_id = ? AND source = ? AND external_id = ? LIMIT 1'
    )
    .get(input.courseId, source, input.externalId) as ChapterRow | undefined
  if (existing) {
    db.prepare(
      `
          UPDATE course_chapters SET course_id = ?, title = ?, sort_order = ?, progress = ?,
            source_url = ?, sections_json = ?, updated_at = ? WHERE id = ?
        `
    ).run(
      input.courseId,
      input.title.trim(),
      input.sortOrder,
      clampProgress(input.progress),
      input.sourceUrl ?? existing.source_url ?? null,
      JSON.stringify(input.sections ?? parseChapterSections(existing.sections_json)),
      now,
      existing.id
    )
    const chapter = getChapter(db, existing.id)
    if (!chapter) throw new UserFacingError('CHAPTER_UPDATE_FAILED', '章节更新失败')
    return { chapter, created: false }
  }
  const id = randomUUID()
  db.prepare(
    `
        INSERT INTO course_chapters
          (id, course_id, external_id, title, sort_order, progress, last_studied_at,
           source_url, sections_json, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
      `
  ).run(
    id,
    input.courseId,
    input.externalId,
    input.title.trim(),
    input.sortOrder,
    clampProgress(input.progress),
    input.sourceUrl ?? null,
    JSON.stringify(input.sections ?? []),
    source,
    now,
    now
  )
  const chapter = getChapter(db, id)
  if (!chapter) throw new UserFacingError('CHAPTER_CREATE_FAILED', '章节创建失败')
  return { chapter, created: true }
}

export function upsertSnapshotPoint(
  db: DatabaseSync,
  input: SnapshotPointInput,
  source: DataSource = 'import'
): { point: StudyPoint; created: boolean } {
  const now = new Date().toISOString()
  const status = input.completed ? 'done' : 'todo'
  const existing = db
    .prepare(
      'SELECT * FROM study_points WHERE course_id = ? AND source = ? AND external_id = ? LIMIT 1'
    )
    .get(input.courseId, source, input.externalId) as StudyPointRow | undefined
  if (existing) {
    db.prepare(
      `
          UPDATE study_points SET chapter_id = ?, course_id = ?, title = ?, kind = ?,
            status = ?, duration_minutes = ?, sort_order = ?, updated_at = ?
          WHERE id = ?
        `
    ).run(
      input.chapterId,
      input.courseId,
      input.title.trim(),
      input.kind,
      status,
      input.durationMinutes,
      input.sortOrder,
      now,
      existing.id
    )
    const point = getStudyPoint(db, existing.id)
    if (!point) throw new UserFacingError('POINT_UPDATE_FAILED', '学习点更新失败')
    return { point, created: false }
  }
  const id = randomUUID()
  db.prepare(
    `
        INSERT INTO study_points
          (id, chapter_id, course_id, external_id, title, kind, status, duration_minutes,
           sort_order, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `
  ).run(
    id,
    input.chapterId,
    input.courseId,
    input.externalId,
    input.title.trim(),
    input.kind,
    status,
    input.durationMinutes,
    input.sortOrder,
    source,
    now,
    now
  )
  const point = getStudyPoint(db, id)
  if (!point) throw new UserFacingError('POINT_CREATE_FAILED', '学习点创建失败')
  return { point, created: true }
}

export function deleteProviderStudyPoints(
  db: DatabaseSync,
  courseId: string,
  source: DataSource = 'chaoxing'
): number {
  const result = db
    .prepare('DELETE FROM study_points WHERE course_id = ? AND source = ?')
    .run(courseId, source)
  return Number(result.changes)
}

export function setStudyPointCompleted(
  db: DatabaseSync,
  id: string,
  completed: boolean
): { point: StudyPoint; chapter: Chapter } {
  const previous = getStudyPoint(db, id)
  if (!previous) throw new UserFacingError('POINT_NOT_FOUND', '学习点不存在')
  const now = new Date().toISOString()
  db.prepare('UPDATE study_points SET status = ?, updated_at = ? WHERE id = ?').run(
    completed ? 'done' : 'todo',
    now,
    id
  )
  const chapter = recalculateChapterProgress(db, previous.chapterId)
  const point = getStudyPoint(db, id)
  if (!point) throw new UserFacingError('POINT_NOT_FOUND', '学习点不存在')
  return { point, chapter }
}

export function recalculateChapterProgress(db: DatabaseSync, chapterId: string): Chapter {
  const counts = db
    .prepare(
      `
        SELECT COUNT(*) AS total,
          SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done
        FROM study_points WHERE chapter_id = ?
      `
    )
    .get(chapterId) as { total: number; done: number | null }
  const total = Number(counts.total)
  const done = Number(counts.done ?? 0)
  const progress = total === 0 ? 0 : Math.round((done / total) * 100)
  const now = new Date().toISOString()
  db.prepare(
    `
        UPDATE course_chapters SET progress = ?,
          last_studied_at = CASE WHEN ? > 0 THEN ? ELSE last_studied_at END,
          updated_at = ?
        WHERE id = ?
      `
  ).run(progress, done, now, now, chapterId)
  const chapter = getChapter(db, chapterId)
  if (!chapter) throw new UserFacingError('CHAPTER_NOT_FOUND', '章节不存在')
  return chapter
}
