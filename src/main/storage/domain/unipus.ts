import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { redactDiagnosticText } from '@shared/diagnostics'
import { UserFacingError } from '../../lib/errors'
import { getMeta, setMeta } from './meta'

export const UNIPUS_BOUND_ACCOUNT_KEY = 'unipus_bound_openid'
export const UNIPUS_SESSION_STATUS_KEY = 'unipus_session_status'

const instant = z.iso.datetime().nullable().catch(null)
const count = z.number().int().nonnegative().catch(0)
export const unipusSchoolCodeSchema = z
  .string()
  .regex(/^(?!1[3-9]\d{9}$)\d{1,20}$/)
  .nullable()
  .catch(null)

export const unipusSessionMetadataSchema = z.object({
  authState: z.enum(['unknown', 'logged_out', 'authenticated', 'expired']).catch('unknown'),
  userDisconnected: z.boolean().catch(false),
  schoolId: unipusSchoolCodeSchema,
  checkedAt: instant,
  lastAttemptAt: instant,
  lastSyncAt: instant,
  lastCompleteSyncAt: instant,
  lastOutcome: z.enum(['success', 'partial', 'failure', 'cancelled']).nullable().catch(null),
  consecutiveFailures: count,
  nextRetryAt: instant,
  syncedCourses: count,
  syncedTasks: count,
  syncedChapters: count,
  syncedExams: count,
  syncedNotices: count,
  syncedMaterials: count,
  failedSections: count,
  warnings: z
    .array(z.string())
    .catch([])
    .transform((warnings) => warnings.map(redactDiagnosticText))
})

export function readUnipusSessionMetadata(raw: string | null) {
  try {
    const result = unipusSessionMetadataSchema.safeParse(raw ? JSON.parse(raw) : {})
    if (result.success) return result.data
  } catch {
    // A corrupt or legacy value can be replaced by the next operation.
  }
  return unipusSessionMetadataSchema.parse({})
}

export function hasUnipusAccountBinding(db: DatabaseSync): boolean {
  return (
    db
      .prepare('SELECT 1 FROM app_meta WHERE key = ? AND value IS NOT NULL')
      .get(UNIPUS_BOUND_ACCOUNT_KEY) !== undefined
  )
}

export function readCachedUnipusSession(db: DatabaseSync) {
  const saved = readUnipusSessionMetadata(getMeta(db, UNIPUS_SESSION_STATUS_KEY))
  return {
    authState: saved.userDisconnected ? ('logged_out' as const) : saved.authState,
    accountBound: hasUnipusAccountBinding(db),
    lastSyncAt: saved.lastSyncAt,
    lastCompleteSyncAt: saved.lastCompleteSyncAt,
    lastOutcome: saved.lastOutcome,
    syncedCourses: saved.syncedCourses,
    syncedTasks: saved.syncedTasks,
    syncedChapters: saved.syncedChapters,
    syncedExams: saved.syncedExams,
    syncedNotices: saved.syncedNotices,
    syncedMaterials: saved.syncedMaterials,
    warnings: saved.warnings
  }
}

export function assertUnipusAccount(db: DatabaseSync, openId: string): string {
  if (!openId.trim()) {
    throw new UserFacingError('UNIPUS_AUTH_EXPIRED', '无法确认 U校园账号，请重新登录。')
  }
  const hash = createHash('sha256').update(openId, 'utf8').digest('hex')
  const bound = getMeta(db, UNIPUS_BOUND_ACCOUNT_KEY)
  if (bound !== null && bound !== hash) {
    throw new UserFacingError(
      'UNIPUS_WORKSPACE_MISMATCH',
      '当前工作区已绑定另一 U校园账号。请先退出登录并清理本地 U校园数据，再切换账号。'
    )
  }
  return hash
}

/** Must run in the same transaction as the first write for the verified account. */
export function bindUnipusAccount(db: DatabaseSync, openId: string): void {
  const hash = assertUnipusAccount(db, openId)
  setMeta(db, UNIPUS_BOUND_ACCOUNT_KEY, hash)
}

export function clearUnipusData(db: DatabaseSync): void {
  // Reject a corrupt cross-source hierarchy before SQLite can cascade its rows.
  const mixedHierarchy = db
    .prepare(
      `
    SELECT 1 FROM course_chapters chapter JOIN courses course ON course.id = chapter.course_id
      WHERE chapter.source <> 'unipus' AND course.source = 'unipus'
    UNION ALL
    SELECT 1 FROM study_points point
      JOIN courses course ON course.id = point.course_id
      JOIN course_chapters chapter ON chapter.id = point.chapter_id
      WHERE point.source <> 'unipus' AND (course.source = 'unipus' OR chapter.source = 'unipus')
    LIMIT 1
  `
    )
    .get()
  if (mixedHierarchy) {
    throw new UserFacingError(
      'LEARNING_SOURCE_MISMATCH',
      '无法清理 U校园数据：存在关联到 U校园课程的其他来源章节或学习点。'
    )
  }
  db.exec(`
    DELETE FROM material_local_files WHERE material_id IN (SELECT id FROM materials WHERE source = 'unipus');
    DELETE FROM materials WHERE source = 'unipus';
    DELETE FROM app_notices WHERE source = 'unipus';
    DELETE FROM exams WHERE source = 'unipus';
    DELETE FROM tasks WHERE source = 'unipus';
    DELETE FROM study_points WHERE source = 'unipus';
    DELETE FROM course_chapters WHERE source = 'unipus';
    DELETE FROM courses WHERE source = 'unipus';
  `)
  db.prepare('DELETE FROM app_meta WHERE key IN (?, ?)').run(
    UNIPUS_BOUND_ACCOUNT_KEY,
    UNIPUS_SESSION_STATUS_KEY
  )
}
