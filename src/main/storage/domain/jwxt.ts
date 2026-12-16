import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { z } from 'zod'
import type { JwxtModulePayload, JwxtModuleResult } from '@shared/jwxt-contract'
export type { JwxtModulePayload } from '@shared/jwxt-contract'
import { redactDiagnosticText } from '@shared/diagnostics'
import { sanitizeTextForAgent } from '@shared/agent-text'
import {
  computeJwxtGpaSummary,
  maskStudentId,
  normalizeJwxtBaseUrl,
  resolveEffectiveJwxtAdapterKind
} from '@shared/jwxt-url'
import type {
  AppSettings,
  JwxtAcademicProgressItem,
  JwxtCourse,
  JwxtCourseLink,
  JwxtExam,
  JwxtGrade,
  JwxtModuleStatus,
  JwxtNotice,
  JwxtProfile,
  JwxtScheduleAdjustment,
  JwxtSnapshot,
  JwxtStatus
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import { hasTable, type TransactionRunner } from './common'
import { getMeta, setMeta } from './meta'

export const JWXT_SESSION_STATUS_KEY = 'jwxt_session_status'

const modules = ['schedule', 'grades', 'exams', 'academicProgress', 'notices', 'profile'] as const
const emptyModule = (): JwxtModuleStatus => ({
  state: 'unread',
  count: 0,
  updatedAt: null,
  message: null
})
const emptyModules = (): JwxtStatus['modules'] => ({
  schedule: emptyModule(),
  grades: emptyModule(),
  exams: emptyModule(),
  academicProgress: emptyModule(),
  notices: emptyModule(),
  profile: emptyModule()
})

const instant = z.iso.datetime({ offset: true }).nullable().catch(null)
const statusMessage = z.string().transform(redactDiagnosticText)
const moduleSchema = z
  .object({
    state: z.enum(['unread', 'valid', 'empty', 'unavailable', 'error']).catch('unread'),
    count: z.number().int().nonnegative().catch(0),
    updatedAt: instant,
    message: statusMessage.nullable().catch(null)
  })
  .catch(emptyModule())
const jwxtStatusSchema = z.object({
  baseUrl: z
    .string()
    .nullable()
    .catch(null)
    .transform((value) => {
      const url = normalizeJwxtBaseUrl(value ?? '')
      return url.ok ? url.baseUrl : null
    }),
  adapterKind: z.enum(['zfsoft', 'qzdata', 'kingosoft', 'eams', 'generic']).catch('generic'),
  authState: z.enum(['unknown', 'logged_out', 'authenticated', 'expired']).catch('unknown'),
  syncState: z
    .enum(['not_configured', 'syncing', 'success', 'partial', 'failure'])
    .catch('not_configured'),
  message: statusMessage.catch(''),
  checkedAt: instant,
  lastSyncAt: instant,
  lastCompleteSyncAt: instant,
  lastOutcome: z.enum(['success', 'partial', 'failure', 'cancelled']).nullable().catch(null),
  modules: z
    .object({
      schedule: moduleSchema,
      grades: moduleSchema,
      exams: moduleSchema,
      academicProgress: moduleSchema,
      notices: moduleSchema,
      profile: moduleSchema
    })
    .catch(emptyModules()),
  warnings: z.array(statusMessage).catch([])
})

export function createEmptyJwxtStatus(
  settings: Pick<AppSettings, 'jwxtBaseUrl' | 'jwxtAdapterOverride'>
): JwxtStatus {
  const url = normalizeJwxtBaseUrl(settings.jwxtBaseUrl ?? '')
  return {
    configured: url.ok,
    baseUrl: url.ok ? url.baseUrl : null,
    isHttp: url.ok && url.isHttp,
    adapterKind: resolveEffectiveJwxtAdapterKind(
      url.ok ? url.baseUrl : null,
      settings.jwxtAdapterOverride
    ),
    authState: 'unknown',
    syncState: 'not_configured',
    message: url.ok ? '教务系统尚未同步' : '尚未配置教务系统',
    checkedAt: null,
    lastSyncAt: null,
    lastCompleteSyncAt: null,
    lastOutcome: null,
    modules: emptyModules(),
    warnings: []
  }
}

export function readJwxtStatus(
  db: DatabaseSync,
  settings: Pick<AppSettings, 'jwxtBaseUrl' | 'jwxtAdapterOverride'>
): JwxtStatus {
  const initial = createEmptyJwxtStatus(settings)
  if (!hasTable(db, 'app_meta')) return initial
  const raw = getMeta(db, JWXT_SESSION_STATUS_KEY)
  if (!raw) return initial
  try {
    const parsed = jwxtStatusSchema.safeParse(JSON.parse(raw))
    if (parsed.success && parsed.data.baseUrl === initial.baseUrl) {
      return {
        ...initial,
        ...parsed.data,
        adapterKind: resolveEffectiveJwxtAdapterKind(
          settings.jwxtBaseUrl,
          settings.jwxtAdapterOverride,
          parsed.data.adapterKind
        )
      }
    }
  } catch {
    // Corrupt metadata must not prevent the workspace from loading.
  }
  return initial
}

export function saveJwxtStatus(db: DatabaseSync, status: JwxtStatus): void {
  const parsed = jwxtStatusSchema.safeParse(status)
  if (parsed.success) setMeta(db, JWXT_SESSION_STATUS_KEY, JSON.stringify(parsed.data))
}

/** Protect standalone JWXT writes when the caller does not provide a transaction. */
export function withJwxtSavepoint<T>(db: DatabaseSync, work: () => T): T {
  db.exec('SAVEPOINT studynext_jwxt')
  try {
    const result = work()
    db.exec('RELEASE SAVEPOINT studynext_jwxt')
    return result
  } catch (error) {
    db.exec('ROLLBACK TO SAVEPOINT studynext_jwxt; RELEASE SAVEPOINT studynext_jwxt')
    throw error
  }
}

type JwxtTable =
  | 'jwxt_profile'
  | 'jwxt_courses'
  | 'jwxt_course_links'
  | 'jwxt_grades'
  | 'jwxt_academic_progress'
  | 'jwxt_exams'
  | 'jwxt_notices'
  | 'jwxt_schedule_adjustments'

function replaceRows<T>(
  db: DatabaseSync,
  table: JwxtTable,
  columns: string,
  rows: readonly T[],
  bind: (row: T) => SQLInputValue[]
): number {
  db.exec(`DELETE FROM ${table}`)
  const values = columns
    .split(',')
    .map(() => '?')
    .join(', ')
  const insert = db.prepare(`INSERT INTO ${table} (${columns}) VALUES (${values})`)
  for (const row of rows) insert.run(...bind(row))
  return rows.length
}

function safeStudentIdMasked(raw: string | null): string | null {
  if (
    raw &&
    /^(?:\*{3}|[\p{L}\p{N}]{1,2}\*{3}[\p{L}\p{N}]{1,2}|[\p{L}\p{N}]{3,4}\*{4}[\p{L}\p{N}]{3,4})$/u.test(
      raw
    )
  )
    return raw
  return maskStudentId(raw)
}

function persistModule<T>(
  module: JwxtModuleResult<T> | undefined,
  nowIso: string,
  write: (value: T | null) => number
): JwxtModuleStatus | undefined {
  if (!module) return undefined
  const message = module.message === undefined ? null : redactDiagnosticText(module.message)
  const count =
    module.state === 'valid' ? write(module.data) : module.state === 'empty' ? write(null) : 0
  return { state: module.state, count, updatedAt: nowIso, message }
}

export function persistJwxtModulePayload(
  db: DatabaseSync,
  payload: JwxtModulePayload,
  nowIso = new Date().toISOString(),
  runWithTx: TransactionRunner = (work) => withJwxtSavepoint(db, work)
): Partial<JwxtStatus['modules']> {
  return runWithTx(() => {
    const results = {
      schedule: persistModule(payload.schedule, nowIso, (value) => {
        if (value === null || value.adjustments !== undefined) {
          replaceRows(
            db,
            'jwxt_schedule_adjustments',
            'id, date, kind, label, source_weekday, updated_at',
            value?.adjustments ?? [],
            (r) => [r.id, r.date, r.kind, r.label, r.sourceWeekday ?? null, r.updatedAt]
          )
        }
        return replaceRows(
          db,
          'jwxt_courses',
          'course_key, code, name, teacher, semester, class_name, credit, course_nature, schedule_json, semester_start, max_week, updated_at',
          value?.courses ?? [],
          (r) => [
            r.courseKey,
            r.code,
            r.name,
            r.teacher,
            r.semester,
            r.className,
            r.credit,
            r.courseNature,
            JSON.stringify(r.schedule),
            r.semesterStart,
            r.maxWeek,
            r.updatedAt
          ]
        )
      }),
      grades: persistModule(payload.grades, nowIso, (value) =>
        replaceRows(
          db,
          'jwxt_grades',
          'id, semester, course_code, course_name, credit, score, numeric_score, gpa, course_nature, exam_nature, passed, retake, components_json, teacher, updated_at',
          value ?? [],
          (r) => [
            r.id,
            r.semester,
            r.courseCode,
            r.courseName,
            r.credit,
            r.score,
            r.numericScore,
            r.gpa,
            r.courseNature,
            r.examNature,
            r.passed === null ? null : Number(r.passed),
            Number(r.retake),
            JSON.stringify(r.components),
            r.teacher,
            r.updatedAt
          ]
        )
      ),
      exams: persistModule(payload.exams, nowIso, (value) =>
        replaceRows(
          db,
          'jwxt_exams',
          'id, semester, course_name, title, start_at, end_at, location, campus, seat_number, mode, updated_at',
          value ?? [],
          (r) => [
            r.id,
            r.semester,
            r.courseName,
            r.title,
            r.startAt,
            r.endAt,
            r.location,
            r.campus,
            r.seatNumber,
            r.mode,
            r.updatedAt
          ]
        )
      ),
      academicProgress: persistModule(payload.academicProgress, nowIso, (value) =>
        replaceRows(
          db,
          'jwxt_academic_progress',
          'id, category, required_credits, earned_credits, in_progress_credits, remaining_credits, sort_order, updated_at',
          value ?? [],
          (r) => [
            r.id,
            r.category,
            r.requiredCredits,
            r.earnedCredits,
            r.inProgressCredits,
            r.remainingCredits,
            r.sortOrder,
            r.updatedAt
          ]
        )
      ),
      notices: persistModule(payload.notices, nowIso, (value) =>
        replaceRows(
          db,
          'jwxt_notices',
          'id, title, body, published_at, url, updated_at',
          value ?? [],
          (r) => [r.id, r.title, r.body, r.publishedAt, r.url, r.updatedAt]
        )
      ),
      profile: persistModule(payload.profile, nowIso, (value) =>
        replaceRows(
          db,
          'jwxt_profile',
          'id, student_name, student_id_masked, college, major, class_name, grade_year, current_term, status_label, updated_at',
          value ? [value] : [],
          (r) => [
            'singleton',
            r.studentName,
            safeStudentIdMasked(r.studentIdMasked),
            r.college,
            r.major,
            r.className,
            r.gradeYear,
            r.currentTerm,
            r.statusLabel,
            r.updatedAt
          ]
        )
      )
    }
    const statuses: Partial<JwxtStatus['modules']> = {}
    for (const name of modules) {
      const result = results[name]
      if (result) statuses[name] = result
    }
    return statuses
  })
}

function query<T>(db: DatabaseSync, table: JwxtTable, projection: string, order = ''): T[] {
  if (!hasTable(db, table)) return []
  return db.prepare(`SELECT ${projection} FROM ${table} ${order}`).all() as unknown as T[]
}

const weekdaySchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
  z.literal(6),
  z.literal(7)
])
const scheduleSchema = z.array(
  z.object({
    id: z.string(),
    weekday: weekdaySchema,
    startTime: z.string(),
    endTime: z.string(),
    location: z.string(),
    weeks: z.string(),
    timeSource: z.enum(['official', 'default']).optional()
  })
)
const componentsSchema = z.array(
  z.object({
    label: z.string(),
    score: z.string(),
    weight: z.string().nullable()
  })
)

function parseArray<T>(json: string, schema: z.ZodType<T[]>): T[] {
  try {
    const result = schema.safeParse(JSON.parse(json))
    return result.success ? result.data : []
  } catch {
    return []
  }
}

export function readJwxtCourses(db: DatabaseSync): JwxtCourse[] {
  return query<Omit<JwxtCourse, 'schedule'> & { scheduleJson: string }>(
    db,
    'jwxt_courses',
    `
    course_key AS courseKey, code, name, teacher, semester, class_name AS className,
    credit, course_nature AS courseNature, schedule_json AS scheduleJson,
    semester_start AS semesterStart, max_week AS maxWeek, updated_at AS updatedAt
  `,
    'ORDER BY course_key'
  ).map(({ scheduleJson, ...row }) => ({
    ...row,
    schedule: parseArray(scheduleJson, scheduleSchema)
  }))
}

export function readJwxtExams(db: DatabaseSync): JwxtExam[] {
  return query<JwxtExam>(
    db,
    'jwxt_exams',
    `
    id, semester, course_name AS courseName, title, start_at AS startAt, end_at AS endAt,
    location, campus, seat_number AS seatNumber, mode, updated_at AS updatedAt
  `,
    'ORDER BY start_at, id'
  )
}

export function readJwxtNotices(db: DatabaseSync): JwxtNotice[] {
  return query<JwxtNotice>(
    db,
    'jwxt_notices',
    'id, title, body, published_at AS publishedAt, url, updated_at AS updatedAt',
    'ORDER BY published_at DESC, id'
  )
}

function readJwxtGrades(db: DatabaseSync): JwxtGrade[] {
  return query<
    Omit<JwxtGrade, 'passed' | 'retake' | 'components'> & {
      passed: number | null
      retake: number
      componentsJson: string
    }
  >(
    db,
    'jwxt_grades',
    `
    id, semester, course_code AS courseCode, course_name AS courseName, credit, score, numeric_score AS numericScore,
    gpa, course_nature AS courseNature, exam_nature AS examNature, passed, retake,
    components_json AS componentsJson, teacher, updated_at AS updatedAt
  `,
    'ORDER BY semester, course_name, id'
  ).map(({ passed, retake, componentsJson, ...row }) => ({
    ...row,
    passed: passed === null ? null : passed === 1,
    retake: retake === 1,
    components: parseArray(componentsJson, componentsSchema)
  }))
}

function readJwxtProgress(db: DatabaseSync): JwxtAcademicProgressItem[] {
  return query<JwxtAcademicProgressItem>(
    db,
    'jwxt_academic_progress',
    `
      id, category, required_credits AS requiredCredits, earned_credits AS earnedCredits,
      in_progress_credits AS inProgressCredits, remaining_credits AS remainingCredits,
      sort_order AS sortOrder, updated_at AS updatedAt
    `,
    'ORDER BY sort_order, id'
  )
}

export const NO_JWXT_ACADEMIC_ACCESS = {
  allowed: false,
  message:
    '未授权本机 Agent 读取教务成绩与学业进度，可在 StudyNext「设置 → 账号与同步 → 教务系统」中手动开启。'
} as const

function academicText(value: string): string {
  return sanitizeTextForAgent(value.normalize('NFKC'))
    .replace(/(?:https?:)?\/\/[^\s<>"'，。；）】]+/giu, '')
    .replace(/(?:学号|student[ _-]?id)\s*[:=：]?\s*[\w*.-]+/giu, '[REDACTED]')
    .replace(/\d{6,}|[\p{L}\p{N}]*\*{3,}[\p{L}\p{N}]*/gu, '[REDACTED]')
    .trim()
    .slice(0, 240)
}

export function readJwxtAcademicSummary(
  db: DatabaseSync,
  settings: Pick<AppSettings, 'jwxtAllowAgentAcademicRead'>
) {
  if (settings.jwxtAllowAgentAcademicRead !== true) return NO_JWXT_ACADEMIC_ACCESS
  const grades = readJwxtGrades(db)
  const academicProgress = readJwxtProgress(db)
  // Select only the term: no student name, ID, profile fields or portal session
  // metadata enters an Agent result, even when access is enabled.
  const [profile] = query<{ currentTerm: string | null }>(
    db,
    'jwxt_profile',
    'current_term AS currentTerm'
  )
  const gpaSummary = computeJwxtGpaSummary(grades)
  return {
    allowed: true as const,
    gpaSummary: {
      ...gpaSummary,
      bySemester: gpaSummary.bySemester.map((row) => ({
        ...row,
        semester: academicText(row.semester)
      }))
    },
    grades: grades.map((row) => ({
      semester: academicText(row.semester),
      courseName: academicText(row.courseName),
      score: academicText(row.score),
      numericScore: row.numericScore,
      credit: row.credit,
      gpa: row.gpa,
      passed: row.passed,
      retake: row.retake
    })),
    academicProgress: academicProgress.map((row) => ({
      category: academicText(row.category),
      requiredCredits: row.requiredCredits,
      earnedCredits: row.earnedCredits,
      inProgressCredits: row.inProgressCredits,
      remainingCredits: row.remainingCredits
    })),
    currentTerm: profile?.currentTerm ? academicText(profile.currentTerm) || null : null
  }
}

export function readJwxtSnapshot(
  db: DatabaseSync,
  settings: Pick<AppSettings, 'jwxtBaseUrl' | 'jwxtAdapterOverride'>
): JwxtSnapshot {
  const [profile] = query<JwxtProfile>(
    db,
    'jwxt_profile',
    `
    student_name AS studentName, student_id_masked AS studentIdMasked, college, major,
    class_name AS className, grade_year AS gradeYear, current_term AS currentTerm,
    status_label AS statusLabel, updated_at AS updatedAt
  `
  )

  const adjustments = query<
    Omit<JwxtScheduleAdjustment, 'sourceWeekday'> & { weekday: number | null }
  >(
    db,
    'jwxt_schedule_adjustments',
    'id, date, kind, label, source_weekday AS weekday, updated_at AS updatedAt',
    'ORDER BY date, id'
  ).map(({ weekday, ...row }) => {
    const day = weekdaySchema.safeParse(weekday)
    return day.success ? { ...row, sourceWeekday: day.data } : row
  })
  return {
    status: readJwxtStatus(db, settings),
    profile: profile
      ? { ...profile, studentIdMasked: safeStudentIdMasked(profile.studentIdMasked) }
      : null,
    courses: readJwxtCourses(db),
    links: query<JwxtCourseLink>(
      db,
      'jwxt_course_links',
      'jwxt_course_key AS jwxtCourseKey, target_course_id AS targetCourseId, match_mode AS matchMode, updated_at AS updatedAt',
      'ORDER BY jwxt_course_key'
    ),
    grades: readJwxtGrades(db),
    academicProgress: readJwxtProgress(db),
    exams: readJwxtExams(db),
    notices: readJwxtNotices(db),
    adjustments
  }
}

export interface JwxtCourseLinkRow {
  jwxt_course_key: string
  target_course_id: string | null
  match_mode: JwxtCourseLink['matchMode']
  previous_schedule_json: string | null
  previous_semester_start: string | null
  previous_max_week: number | null
}

export function restoreJwxtCourseLink(db: DatabaseSync, link: JwxtCourseLinkRow): void {
  if (link.target_course_id === null) return
  db.prepare(
    `
    UPDATE courses SET
      schedule_json = CASE WHEN schedule_source = 'jwxt' THEN COALESCE(?, schedule_json) ELSE schedule_json END,
      semester_start = CASE WHEN schedule_source = 'jwxt' AND ? IS NOT NULL THEN ? ELSE semester_start END,
      max_week = CASE WHEN schedule_source = 'jwxt' THEN COALESCE(?, max_week) ELSE max_week END,
      schedule_source = CASE WHEN schedule_source = 'jwxt' AND ? IS NOT NULL THEN NULL ELSE schedule_source END,
      credit = NULL, course_nature = NULL
    WHERE id = ? AND source <> 'jwxt'
  `
  ).run(
    link.previous_schedule_json,
    link.previous_schedule_json,
    link.previous_semester_start,
    link.previous_max_week,
    link.previous_schedule_json,
    link.target_course_id
  )
  db.prepare(
    `
    UPDATE jwxt_course_links SET previous_schedule_json = NULL, previous_semester_start = NULL, previous_max_week = NULL
    WHERE jwxt_course_key = ?
  `
  ).run(link.jwxt_course_key)
}

export function setJwxtCourseLink(
  db: DatabaseSync,
  jwxtCourseKey: string,
  targetCourseId: string | null,
  matchMode: JwxtCourseLink['matchMode'],
  nowIso = new Date().toISOString(),
  runWithTx: TransactionRunner = (work) => withJwxtSavepoint(db, work)
): void {
  runWithTx(() => {
    if (
      matchMode === 'manual' &&
      (!targetCourseId ||
        !db.prepare("SELECT id FROM courses WHERE id = ? AND source <> 'jwxt'").get(targetCourseId))
    ) {
      throw new UserFacingError('JWXT_COURSE_NOT_FOUND', '找不到要关联的课程。')
    }
    if (
      !db.prepare('SELECT course_key FROM jwxt_courses WHERE course_key = ?').get(jwxtCourseKey)
    ) {
      throw new UserFacingError('JWXT_COURSE_NOT_FOUND', '找不到教务系统课程。')
    }
    const target = matchMode === 'manual' ? targetCourseId : null
    if (
      target &&
      db
        .prepare(
          `
      SELECT 1 FROM jwxt_course_links
      WHERE target_course_id = ? AND match_mode = 'manual' AND jwxt_course_key <> ?
    `
        )
        .get(target, jwxtCourseKey)
    ) {
      throw new UserFacingError(
        'JWXT_COURSE_ALREADY_LINKED',
        '该课程已手动关联到另一门教务系统课程。'
      )
    }
    const old = db
      .prepare('SELECT * FROM jwxt_course_links WHERE jwxt_course_key = ?')
      .get(jwxtCourseKey) as unknown as JwxtCourseLinkRow | undefined
    if (old && old.target_course_id !== target) restoreJwxtCourseLink(db, old)
    db.prepare(
      `
      INSERT INTO jwxt_course_links (jwxt_course_key, target_course_id, match_mode, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(jwxt_course_key) DO UPDATE SET
        target_course_id = excluded.target_course_id, match_mode = excluded.match_mode, updated_at = excluded.updated_at
    `
    ).run(jwxtCourseKey, target, matchMode, nowIso)
  })
}

export function clearJwxtExamEnrichment(db: DatabaseSync): void {
  db.exec(`
    UPDATE exams SET location = NULL, campus = NULL, seat_number = NULL, jwxt_exam_id = NULL
    WHERE jwxt_exam_id IS NOT NULL AND source <> 'jwxt'
  `)
}

export function clearJwxtData(
  db: DatabaseSync,
  runWithTx: TransactionRunner = (work) => withJwxtSavepoint(db, work)
): void {
  runWithTx(() => {
    for (const link of query<JwxtCourseLinkRow>(db, 'jwxt_course_links', '*'))
      restoreJwxtCourseLink(db, link)
    clearJwxtExamEnrichment(db)
    // Notes use a soft reference to exams (unlike their course foreign key).
    db.exec(`
      UPDATE study_notes SET exam_id = NULL WHERE exam_id IN (SELECT id FROM exams WHERE source = 'jwxt');
      DELETE FROM exams WHERE source = 'jwxt';
      DELETE FROM app_notices WHERE source = 'jwxt';
      DELETE FROM courses WHERE source = 'jwxt';
      DELETE FROM jwxt_profile;
      DELETE FROM jwxt_courses;
      DELETE FROM jwxt_course_links;
      DELETE FROM jwxt_grades;
      DELETE FROM jwxt_academic_progress;
      DELETE FROM jwxt_exams;
      DELETE FROM jwxt_notices;
      DELETE FROM jwxt_schedule_adjustments;
    `)
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(JWXT_SESSION_STATUS_KEY)
  })
}
