import type { DatabaseSync } from 'node:sqlite'
import type { CourseScoreOverviewDto, CourseStudySummaryDto, DataSource } from '@shared/types'
import type { CourseScoreOverviewRow } from '../rows'
import { hasTable } from './common'

function parseStoredJson(value: string | null): unknown {
  if (value === null) return null
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

function mapOverview(row: CourseScoreOverviewRow): CourseScoreOverviewDto {
  const weights = parseStoredJson(row.weights_json)
  const studySummary = parseStoredJson(row.study_summary_json)
  const warnings = parseStoredJson(row.warnings_json)
  return {
    courseKey: row.course_key,
    availability: row.availability,
    checkedAt: row.checked_at,
    overallScore: row.overall_score,
    maxScore: row.max_score,
    progressPercent: row.progress_percent,
    scoreHidden: row.score_hidden === 1,
    weights: Array.isArray(weights) ? (weights as CourseScoreOverviewDto['weights']) : [],
    studySummary:
      studySummary && typeof studySummary === 'object' && !Array.isArray(studySummary)
        ? (studySummary as CourseStudySummaryDto)
        : null,
    warnings: Array.isArray(warnings) ? (warnings as string[]) : []
  }
}

export function upsertCourseScoreOverview(
  db: DatabaseSync,
  courseId: string,
  overview: CourseScoreOverviewDto,
  source: DataSource
): void {
  db.prepare(
    `INSERT INTO course_score_overviews (
       course_id, course_key, availability, checked_at, overall_score, max_score,
       progress_percent, score_hidden, weights_json, study_summary_json, warnings_json, updated_at
     ) SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM courses WHERE id = ? AND source = ?
     ON CONFLICT(course_id) DO UPDATE SET
       course_key = excluded.course_key,
       availability = excluded.availability,
       checked_at = excluded.checked_at,
       overall_score = excluded.overall_score,
       max_score = excluded.max_score,
       progress_percent = excluded.progress_percent,
       score_hidden = excluded.score_hidden,
       weights_json = excluded.weights_json,
       study_summary_json = excluded.study_summary_json,
       warnings_json = excluded.warnings_json,
       updated_at = excluded.updated_at
     WHERE excluded.availability <> 'unavailable'
        OR course_score_overviews.availability NOT IN ('ok', 'partial')`
  ).run(
    overview.courseKey,
    overview.availability,
    overview.checkedAt,
    overview.overallScore,
    overview.maxScore,
    overview.progressPercent,
    overview.scoreHidden ? 1 : 0,
    JSON.stringify(overview.weights),
    overview.studySummary ? JSON.stringify(overview.studySummary) : null,
    JSON.stringify(overview.warnings),
    new Date().toISOString(),
    courseId,
    source
  )
}

export function getCourseScoreOverview(
  db: DatabaseSync,
  readOnly: boolean,
  courseId: string
): CourseScoreOverviewDto | null {
  if (readOnly && !hasTable(db, 'course_score_overviews')) return null
  const row = db
    .prepare('SELECT * FROM course_score_overviews WHERE course_id = ?')
    .get(courseId) as CourseScoreOverviewRow | undefined
  return row ? mapOverview(row) : null
}

export function listCourseScoreOverviews(
  db: DatabaseSync,
  readOnly: boolean
): Array<{ courseId: string; overview: CourseScoreOverviewDto }> {
  if (readOnly && !hasTable(db, 'course_score_overviews')) return []
  const rows = db
    .prepare('SELECT * FROM course_score_overviews ORDER BY course_id')
    .all() as unknown as CourseScoreOverviewRow[]
  return rows.map((row) => ({ courseId: row.course_id, overview: mapOverview(row) }))
}
