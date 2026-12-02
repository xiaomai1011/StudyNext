import type { DatabaseSync } from 'node:sqlite'
import type {
  CourseActivity,
  CourseActivityDraft,
  CourseActivityHealthSummary,
  CourseActivityKind,
  CourseActivityParticipation,
  CourseActivityQuery,
  CourseActivityScan,
  CourseActivityStatus
} from './types'

interface ActivityRow {
  id: string
  external_id: string
  course_key: string
  course_id: string
  class_id: string
  course_name: string | null
  active_id: string
  title: string
  kind: string
  status: string
  participation: string
  participation_label: string | null
  requirements_json: string
  start_at: string | null
  end_at: string | null
  completed_at: string | null
  source_url: string
  source: string
  platform_type: number | null
  platform_other_id: number | null
  first_seen_at: string
  last_seen_at: string
  updated_at: string
}

interface ScanRow {
  course_key: string
  course_name: string | null
  status: string
  checked_at: string
  message: string | null
  activity_count: number
}

const STATUS_VALUES = new Set<CourseActivityStatus>(['scheduled', 'active', 'ended', 'unknown'])
const KIND_VALUES = new Set<CourseActivityKind>([
  'ordinary',
  'photo',
  'qr',
  'gesture',
  'position',
  'code',
  'other',
  'unknown'
])
const PARTICIPATION_VALUES = new Set<CourseActivityParticipation>([
  'completed',
  'not_completed',
  'unknown'
])

function asStatus(value: string): CourseActivityStatus {
  return STATUS_VALUES.has(value as CourseActivityStatus)
    ? (value as CourseActivityStatus)
    : 'unknown'
}

function asParticipation(value: string): CourseActivityParticipation {
  return PARTICIPATION_VALUES.has(value as CourseActivityParticipation)
    ? (value as CourseActivityParticipation)
    : 'unknown'
}

function asKind(value: string): CourseActivityKind {
  return KIND_VALUES.has(value as CourseActivityKind) ? (value as CourseActivityKind) : 'unknown'
}

function normalizeCourseKey(value: string): string {
  const key = value.trim()
  if (!key) throw new Error('课程标识不能为空。')
  return key
}

function normalizeWarningDetail(value: string | null): string | null {
  const text = value
    ?.replace(/\s+/g, ' ')
    .trim()
    .replace(/[。.!！?？]+$/, '')
  if (!text) return null
  return text.length > 160 ? `${text.slice(0, 159)}…` : text
}

function parseRequirements(value: string): CourseActivity['requirements'] {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (item): item is CourseActivity['requirements'][number] =>
        typeof item === 'string' &&
        ['photo', 'location', 'face', 'qr', 'code', 'unknown'].includes(item)
    )
  } catch {
    return []
  }
}

/**
 * 课程活动的独立持久化层。只新增 `course_activities` / `course_activity_scans`
 * / `course_activity_ignored` 三张表，不修改现有表结构；调用方传入 StudyStore 已打开的
 * DatabaseSync。
 */
export interface CourseActivityRepositoryOptions {
  /** 测试/调度注入的时钟，用于忽略时间。 */
  now?: () => Date
  /** 只读历史工作区不执行建表写操作，缺表时返回空结果。 */
  readOnly?: boolean
}

export class CourseActivityRepository {
  private readonly now: () => Date
  private readonly readOnly: boolean

  constructor(
    private readonly db: DatabaseSync,
    options: CourseActivityRepositoryOptions = {}
  ) {
    this.now = options.now ?? (() => new Date())
    this.readOnly = options.readOnly === true
    if (!this.readOnly) {
      this.ensureSchema()
    }
  }

  private hasTable(tableName: string): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(tableName) as { name?: string } | undefined
    return row?.name === tableName
  }

  private ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS course_activities (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL UNIQUE,
        course_key TEXT NOT NULL,
        course_id TEXT NOT NULL,
        class_id TEXT NOT NULL,
        course_name TEXT,
        active_id TEXT NOT NULL,
        title TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        participation TEXT NOT NULL,
        participation_label TEXT,
        requirements_json TEXT NOT NULL DEFAULT '[]',
        start_at TEXT,
        end_at TEXT,
        completed_at TEXT,
        source_url TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'chaoxing',
        platform_type REAL,
        platform_other_id REAL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (course_key, active_id)
      );
      CREATE INDEX IF NOT EXISTS idx_course_activities_course
        ON course_activities (course_key, start_at DESC);
      CREATE INDEX IF NOT EXISTS idx_course_activities_status
        ON course_activities (status, participation);
      CREATE TABLE IF NOT EXISTS course_activity_scans (
        course_key TEXT PRIMARY KEY,
        course_name TEXT,
        status TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        message TEXT,
        activity_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS course_activity_ignored (
        course_key TEXT PRIMARY KEY,
        ignored_at TEXT NOT NULL
      );
    `)
  }

  upsertMany(drafts: CourseActivityDraft[], observedAt: string): number {
    if (drafts.length === 0) return 0
    const statement = this.db.prepare(`
      INSERT INTO course_activities (
        id, external_id, course_key, course_id, class_id, course_name, active_id, title,
        kind, status, participation, participation_label, requirements_json,
        start_at, end_at, completed_at, source_url, source, platform_type,
        platform_other_id, first_seen_at, last_seen_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(external_id) DO UPDATE SET
        course_name = COALESCE(excluded.course_name, course_activities.course_name),
        title = excluded.title,
        kind = CASE
          WHEN excluded.kind = 'unknown' AND course_activities.kind <> 'unknown'
            THEN course_activities.kind
          ELSE excluded.kind
        END,
        status = CASE
          WHEN excluded.status = 'unknown' AND course_activities.status <> 'unknown'
            THEN course_activities.status
          ELSE excluded.status
        END,
        participation = CASE
          WHEN excluded.participation = 'unknown' THEN course_activities.participation
          ELSE excluded.participation
        END,
        participation_label = COALESCE(
          excluded.participation_label,
          course_activities.participation_label
        ),
        requirements_json = CASE
          WHEN excluded.requirements_json = '["unknown"]'
            THEN course_activities.requirements_json
          ELSE excluded.requirements_json
        END,
        start_at = COALESCE(excluded.start_at, course_activities.start_at),
        end_at = COALESCE(excluded.end_at, course_activities.end_at),
        completed_at = COALESCE(excluded.completed_at, course_activities.completed_at),
        source_url = excluded.source_url,
        platform_type = COALESCE(excluded.platform_type, course_activities.platform_type),
        platform_other_id = COALESCE(
          excluded.platform_other_id,
          course_activities.platform_other_id
        ),
        last_seen_at = excluded.last_seen_at,
        updated_at = excluded.updated_at
    `)
    for (const draft of drafts) {
      statement.run(
        draft.externalId,
        draft.externalId,
        draft.courseKey,
        draft.courseId,
        draft.clazzId,
        draft.courseName,
        draft.activeId,
        draft.title,
        draft.kind,
        draft.status,
        draft.participation,
        draft.participationLabel,
        JSON.stringify(draft.requirements),
        draft.startAt,
        draft.endAt,
        draft.completedAt,
        draft.sourceUrl,
        draft.source,
        draft.platformType,
        draft.platformOtherId,
        observedAt,
        observedAt,
        observedAt
      )
    }
    return drafts.length
  }

  getByExternalId(externalId: string): CourseActivity | null {
    const row = this.db
      .prepare('SELECT * FROM course_activities WHERE external_id = ?')
      .get(externalId) as ActivityRow | undefined
    return row ? this.toActivity(row) : null
  }

  list(query: CourseActivityQuery = {}): CourseActivity[] {
    if (this.readOnly && !this.hasTable('course_activities')) return []
    const clauses: string[] = []
    const params: (string | number)[] = []
    if (query.courseKey) {
      clauses.push('course_key = ?')
      params.push(query.courseKey)
    }
    if (query.status) {
      clauses.push('status = ?')
      params.push(query.status)
    }
    if (query.participation) {
      clauses.push('participation = ?')
      params.push(query.participation)
    }
    if (query.excludeIgnored && (!this.readOnly || this.hasTable('course_activity_ignored'))) {
      clauses.push('course_key NOT IN (SELECT course_key FROM course_activity_ignored)')
    }
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 1000)
    const offset = Math.max(query.offset ?? 0, 0)
    params.push(limit, offset)
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(
        `SELECT * FROM course_activities ${where}
         ORDER BY COALESCE(start_at, last_seen_at) DESC, external_id ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params) as unknown as ActivityRow[]
    return rows.map((row) => this.toActivity(row))
  }

  countByCourse(courseKey: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS count FROM course_activities WHERE course_key = ?')
      .get(courseKey) as { count: number } | undefined
    return row ? Number(row.count) : 0
  }

  recordScan(scan: CourseActivityScan): void {
    this.db
      .prepare(
        `INSERT INTO course_activity_scans (course_key, course_name, status, checked_at, message, activity_count)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(course_key) DO UPDATE SET
           course_name = COALESCE(excluded.course_name, course_activity_scans.course_name),
           status = excluded.status,
           checked_at = excluded.checked_at,
           message = excluded.message,
           activity_count = excluded.activity_count`
      )
      .run(
        scan.courseKey,
        scan.courseName,
        scan.status,
        scan.checkedAt,
        scan.message,
        scan.activityCount
      )
  }

  getScan(courseKey: string): CourseActivityScan | null {
    const row = this.db
      .prepare('SELECT * FROM course_activity_scans WHERE course_key = ?')
      .get(courseKey) as ScanRow | undefined
    return row ? this.toScan(row) : null
  }

  listScans(): CourseActivityScan[] {
    if (this.readOnly && !this.hasTable('course_activity_scans')) return []
    const rows = this.db
      .prepare('SELECT * FROM course_activity_scans ORDER BY checked_at DESC')
      .all() as unknown as ScanRow[]
    return rows.map((row) => this.toScan(row))
  }

  /** 返回已忽略课程标识，最新忽略的排在最前。 */
  listIgnoredCourseKeys(): string[] {
    if (this.readOnly && !this.hasTable('course_activity_ignored')) return []
    const rows = this.db
      .prepare(
        'SELECT course_key FROM course_activity_ignored ORDER BY ignored_at DESC, course_key ASC'
      )
      .all() as unknown as Array<{ course_key: string }>
    return rows.map((row) => row.course_key)
  }

  /** 设置/取消课程活动提醒忽略，返回更新后的完整忽略列表。 */
  setCourseIgnored(courseKey: string, ignored: boolean): string[] {
    const key = normalizeCourseKey(courseKey)
    if (ignored) {
      this.db
        .prepare(
          `INSERT INTO course_activity_ignored (course_key, ignored_at)
           VALUES (?, ?)
           ON CONFLICT(course_key) DO UPDATE SET ignored_at = excluded.ignored_at`
        )
        .run(key, this.now().toISOString())
    } else {
      this.db.prepare('DELETE FROM course_activity_ignored WHERE course_key = ?').run(key)
    }
    return this.listIgnoredCourseKeys()
  }

  isCourseIgnored(courseKey: string): boolean {
    const key = courseKey.trim()
    if (!key) return false
    const row = this.db
      .prepare('SELECT 1 AS ignored FROM course_activity_ignored WHERE course_key = ?')
      .get(key) as { ignored: number } | undefined
    return row !== undefined
  }

  /**
   * 汇总最近一次扫描健康度。传入 courseKeys 时会把这些课程全部纳入统计：
   * 从未扫描过的课程按 unavailable 计，而不是假装扫描成功。
   */
  getScanHealth(courseKeys?: readonly string[]): CourseActivityHealthSummary {
    const scans = this.listScans()
    const scanByKey = new Map(scans.map((scan) => [scan.courseKey, scan]))
    const requested = courseKeys
      ?.map((key) => key.trim())
      .filter((key, index, keys) => key.length > 0 && keys.indexOf(key) === index)
    const keys = requested ?? scans.map((scan) => scan.courseKey)

    let okCourses = 0
    let partialCourses = 0
    let unavailableCourses = 0
    let latestCheckedAt: string | null = null
    const incompleteCourseKeys: string[] = []
    const warnings: string[] = []

    for (const key of keys) {
      const scan = scanByKey.get(key)
      if (!scan) {
        unavailableCourses += 1
        incompleteCourseKeys.push(key)
        warnings.push(`课程「${key}」尚未扫描，无法确认签到情况。`)
        continue
      }
      if (latestCheckedAt === null || Date.parse(scan.checkedAt) > Date.parse(latestCheckedAt)) {
        latestCheckedAt = scan.checkedAt
      }
      if (scan.status === 'ok') {
        okCourses += 1
        continue
      }
      incompleteCourseKeys.push(key)
      const label = scan.courseName?.trim() || key
      const detail = normalizeWarningDetail(scan.message)
      if (scan.status === 'partial') {
        partialCourses += 1
        warnings.push(`课程「${label}」扫描不完整：${detail ?? '部分活动未能读取'}。`)
      } else {
        unavailableCourses += 1
        warnings.push(`课程「${label}」活动读取失败：${detail ?? '原因未知'}；这不代表没有签到。`)
      }
    }

    return {
      totalScannedCourses: keys.length,
      okCourses,
      partialCourses,
      unavailableCourses,
      hasIncompleteScans: partialCourses + unavailableCourses > 0,
      latestCheckedAt,
      incompleteCourseKeys,
      warnings
    }
  }

  private toActivity(row: ActivityRow): CourseActivity {
    return {
      id: row.id,
      externalId: row.external_id,
      courseKey: row.course_key,
      courseId: row.course_id,
      clazzId: row.class_id,
      courseName: row.course_name,
      activeId: row.active_id,
      title: row.title,
      kind: asKind(row.kind),
      status: asStatus(row.status),
      participation: asParticipation(row.participation),
      participationLabel: row.participation_label,
      requirements: parseRequirements(row.requirements_json),
      startAt: row.start_at,
      endAt: row.end_at,
      completedAt: row.completed_at,
      sourceUrl: row.source_url,
      source: 'chaoxing',
      platformType: row.platform_type === null ? null : Number(row.platform_type),
      platformOtherId: row.platform_other_id === null ? null : Number(row.platform_other_id),
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
      updatedAt: row.updated_at
    }
  }

  private toScan(row: ScanRow): CourseActivityScan {
    const status =
      row.status === 'ok' || row.status === 'partial' || row.status === 'unavailable'
        ? row.status
        : 'unavailable'
    return {
      courseKey: row.course_key,
      courseName: row.course_name,
      status,
      checkedAt: row.checked_at,
      message: row.message,
      activityCount: Number(row.activity_count)
    }
  }
}
