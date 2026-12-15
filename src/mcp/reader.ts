import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { DEFAULT_SETTINGS } from '@shared/constants'
import type {
  AppNotice,
  AppSettings,
  ChaoxingSessionStatus,
  Chapter,
  Course,
  CourseActivityDto,
  CourseActivityHealthDto,
  CourseActivityScanDto,
  CourseScoreOverviewDto,
  Exam,
  Material,
  MaterialLocalFile,
  PortalDownload,
  StudyNote,
  StudyPoint,
  Task,
  TaskChange,
  UnipusSessionStatus
} from '@shared/types'
import { z } from 'zod'
import { activityCourseFromCourse } from '../main/integrations/chaoxing/activities/course'
import { CourseActivityRepository } from '../main/integrations/chaoxing/activities/repository'
import { hasTable } from '../main/storage/domain/common'
import { listChapters, listCourses, listStudyPoints } from '../main/storage/domain/courses'
import {
  listDownloads,
  listMaterialLocalFiles,
  listMaterials
} from '../main/storage/domain/materials-downloads'
import { NO_JWXT_ACADEMIC_ACCESS, readJwxtAcademicSummary } from '../main/storage/domain/jwxt'
import { getMeta } from '../main/storage/domain/meta'
import { listExams, listNotices, listStudyNotes } from '../main/storage/domain/notes-notices-exams'
import { listCourseScoreOverviews } from '../main/storage/domain/score-overviews'
import { getSettings } from '../main/storage/domain/settings'
import { listTasks } from '../main/storage/domain/tasks'
import { readCachedUnipusSession } from '../main/storage/domain/unipus'
import { isPathCanonicallyWithinDir } from '../main/storage/workspace-path'
import { mapCourseRow, mapTaskChangeRow, mapTaskRow } from '../main/storage/mappers'
import type { CourseRow, TaskChangeRow, TaskRow } from '../main/storage/rows'
import type { ResolvedWorkspace } from './workspace'

import {
  getMaterialTextCache,
  getMaterialTextPages,
  listMaterialTextCaches,
  searchMaterialText,
  type MaterialTextSearch
} from '../main/storage/domain/material-text'

export class WorkspaceReadError extends Error {}

export interface DraftSummary {
  updatedAt: string
  answerCount: number
  lastProbedAt: string | null
  lastStagedAt: string | null
}

const count = z.int().nonnegative().catch(0)
const sessionSchema = z.object({
  authState: z.enum(['unknown', 'logged_out', 'authenticated', 'expired']).optional(),
  userDisconnected: z.boolean().catch(false),
  lastSyncAt: z.string().nullish(),
  lastCompleteSyncAt: z.string().nullish(),
  lastOutcome: z
    .enum(['success', 'partial', 'failure', 'not_configured', 'cancelled', 'too_late'])
    .nullish(),
  syncedCourses: count,
  syncedTasks: count,
  syncedChapters: count,
  syncedExams: count,
  syncedNotices: count,
  syncedMaterials: count
})

type SyncCounts = Pick<
  ChaoxingSessionStatus,
  | 'syncedCourses'
  | 'syncedTasks'
  | 'syncedChapters'
  | 'syncedExams'
  | 'syncedNotices'
  | 'syncedMaterials'
>

export type CachedSession = SyncCounts &
  Required<
    Pick<ChaoxingSessionStatus, 'authState' | 'lastSyncAt' | 'lastCompleteSyncAt' | 'lastOutcome'>
  >

export type CachedUnipusSession = SyncCounts &
  Pick<
    UnipusSessionStatus,
    'authState' | 'accountBound' | 'lastSyncAt' | 'lastCompleteSyncAt' | 'lastOutcome' | 'warnings'
  >

export interface ActivitySnapshot {
  activities: CourseActivityDto[]
  activityScans: CourseActivityScanDto[]
  ignoredCourseKeys: string[]
  health: CourseActivityHealthDto
}

export interface WorkspaceSnapshot extends Omit<ActivitySnapshot, 'health'> {
  courses: Course[]
  chapters: Chapter[]
  studyPoints: StudyPoint[]
  tasks: Task[]
  exams: Exam[]
  materials: Material[]
  materialLocalFiles: MaterialLocalFile[]
  downloads: PortalDownload[]
  notices: AppNotice[]
  studyNotes: StudyNote[]
  settings: Omit<AppSettings, 'jwxtLoginEntryUrl'>
  scoreOverviews: Map<string, CourseScoreOverviewDto>
  homeworkDraftByTaskId: Map<string, DraftSummary>
  taskChangeLog: TaskChange[]
  session: CachedSession
  unipusSession: CachedUnipusSession
}

export const EMPTY_SESSION: CachedSession = {
  authState: 'unknown',
  lastSyncAt: null,
  lastCompleteSyncAt: null,
  lastOutcome: null,
  syncedCourses: 0,
  syncedTasks: 0,
  syncedChapters: 0,
  syncedExams: 0,
  syncedNotices: 0,
  syncedMaterials: 0
}

export const EMPTY_UNIPUS_SESSION: CachedUnipusSession = {
  ...EMPTY_SESSION,
  lastOutcome: null,
  accountBound: false,
  warnings: []
}

const EMPTY_SESSIONS = { session: EMPTY_SESSION, unipusSession: EMPTY_UNIPUS_SESSION }

function snapshotSettings(settings: AppSettings): WorkspaceSnapshot['settings'] {
  const { jwxtLoginEntryUrl: _loginEntryUrl, ...visibleSettings } = settings
  return visibleSettings
}

function emptySnapshot(): WorkspaceSnapshot {
  return {
    courses: [],
    chapters: [],
    studyPoints: [],
    tasks: [],
    exams: [],
    materials: [],
    materialLocalFiles: [],
    downloads: [],
    notices: [],
    studyNotes: [],
    settings: snapshotSettings(DEFAULT_SETTINGS),
    activities: [],
    activityScans: [],
    ignoredCourseKeys: [],
    scoreOverviews: new Map(),
    homeworkDraftByTaskId: new Map(),
    taskChangeLog: [],
    ...EMPTY_SESSIONS
  }
}

function readSessions(db: DatabaseSync): Pick<WorkspaceSnapshot, 'session' | 'unipusSession'> {
  if (!hasTable(db, 'app_meta')) return EMPTY_SESSIONS
  return { session: readChaoxingSession(db), unipusSession: readCachedUnipusSession(db) }
}

function readChaoxingSession(db: DatabaseSync): CachedSession {
  const raw = getMeta(db, 'chaoxing_session_status')
  if (!raw) return EMPTY_SESSION
  try {
    const { authState, userDisconnected, lastSyncAt, lastCompleteSyncAt, lastOutcome, ...counts } =
      sessionSchema.parse(JSON.parse(raw))
    return {
      ...counts,
      authState: userDisconnected ? 'logged_out' : (authState ?? 'unknown'),
      lastSyncAt: lastSyncAt ?? null,
      lastCompleteSyncAt: lastCompleteSyncAt ?? null,
      lastOutcome: lastOutcome ?? null
    }
  } catch {
    return EMPTY_SESSION
  }
}

function readTasks(db: DatabaseSync): Task[] {
  if (!hasTable(db, 'tasks')) return []
  const tasks = hasTable(db, 'task_reminders')
    ? listTasks(db)
    : (db.prepare('SELECT * FROM tasks ORDER BY due_at ASC').all() as unknown as TaskRow[]).map(
        (row) => mapTaskRow(row, [])
      )
  // Account databases from before the workflow migration used `pending`.
  return tasks.map((task) =>
    String(task.platformStatusKind) === 'pending'
      ? { ...task, platformStatusKind: 'not_submitted' }
      : task
  )
}

function readDraftSummaries(db: DatabaseSync): WorkspaceSnapshot['homeworkDraftByTaskId'] {
  if (!hasTable(db, 'homework_submission_drafts')) return new Map()
  const rows = db
    .prepare(
      `SELECT task_id, updated_at, last_probed_at, last_staged_at,
              CASE WHEN json_valid(answers_json) THEN CASE WHEN json_type(answers_json) = 'array'
                THEN json_array_length(answers_json) ELSE 0 END ELSE 0 END AS answer_count
         FROM homework_submission_drafts`
    )
    .all() as Array<{
    task_id: string
    updated_at: string
    last_probed_at: string | null
    last_staged_at: string | null
    answer_count: number
  }>
  return new Map(
    rows.map((row) => [
      row.task_id,
      {
        updatedAt: row.updated_at,
        answerCount: row.answer_count,
        lastProbedAt: row.last_probed_at,
        lastStagedAt: row.last_staged_at
      }
    ])
  )
}

function readActivityRows(repository: CourseActivityRepository): Omit<ActivitySnapshot, 'health'> {
  const pageSize = 1000
  const activities = repository.list({ limit: pageSize })
  for (let offset = pageSize; activities.length === offset; offset += pageSize) {
    for (const activity of repository.list({ limit: pageSize, offset })) activities.push(activity)
  }
  return {
    activities,
    activityScans: repository.listScans(),
    ignoredCourseKeys: repository.listIgnoredCourseKeys()
  }
}

function readSnapshot(db: DatabaseSync): WorkspaceSnapshot {
  const hasCourses = hasTable(db, 'courses')
  const hasChapters = hasTable(db, 'course_chapters')
  const repository = new CourseActivityRepository(db, { readOnly: true })
  const settings = hasTable(db, 'settings') ? getSettings(db) : DEFAULT_SETTINGS
  const allowJwxt = settings.jwxtAllowAgentAcademicRead === true
  const courses = hasCourses ? listCourses(db) : []
  const providerSchedules =
    !allowJwxt && hasTable(db, 'jwxt_course_links')
      ? new Map(
          (
            db
              .prepare(
                `
        SELECT courses.*, jwxt_course_links.previous_schedule_json AS schedule_json,
          jwxt_course_links.previous_semester_start AS semester_start,
          jwxt_course_links.previous_max_week AS max_week, NULL AS schedule_source
        FROM jwxt_course_links JOIN courses ON courses.id = jwxt_course_links.target_course_id
        WHERE courses.schedule_source = 'jwxt' AND jwxt_course_links.previous_schedule_json IS NOT NULL
      `
              )
              .all() as unknown as CourseRow[]
          ).map((row) => [row.id, mapCourseRow(row)])
        )
      : new Map<string, Course>()
  const changes = hasTable(db, 'task_change_log')
    ? (db
        .prepare('SELECT * FROM task_change_log ORDER BY changed_at DESC')
        .all() as unknown as TaskChangeRow[])
    : []
  return {
    courses: courses.map((course) => ({
      ...(!allowJwxt && course.scheduleSource === 'jwxt' && course.source !== 'jwxt'
        ? (providerSchedules.get(course.id) ?? {
            ...course,
            schedule: [],
            semesterStart: null,
            maxWeek: 0,
            scheduleSource: null
          })
        : course),
      ...(!allowJwxt ? { credit: null, courseNature: null } : {}),
      // Some pre-migration historical course rows have no source URL column.
      sourceUrl: course.sourceUrl ?? null
    })),
    chapters: hasCourses && hasChapters ? listChapters(db) : [],
    studyPoints: hasChapters && hasTable(db, 'study_points') ? listStudyPoints(db) : [],
    tasks: readTasks(db),
    exams: hasTable(db, 'exams')
      ? listExams(db).map((exam) =>
          allowJwxt ? exam : { ...exam, location: null, campus: null, seatNumber: null }
        )
      : [],
    materials: hasTable(db, 'materials') ? listMaterials(db) : [],
    materialLocalFiles: listMaterialLocalFiles(db),
    downloads: hasTable(db, 'downloads') ? listDownloads(db, -1) : [],
    notices: hasCourses && hasTable(db, 'app_notices') ? listNotices(db, -1) : [],
    studyNotes: listStudyNotes(db, true),
    settings: snapshotSettings(settings),
    ...readActivityRows(repository),
    scoreOverviews: new Map(
      listCourseScoreOverviews(db, true).map(({ courseId, overview }) => [courseId, overview])
    ),
    homeworkDraftByTaskId: readDraftSummaries(db),
    taskChangeLog: changes.map(mapTaskChangeRow),
    ...readSessions(db)
  }
}

function readDatabase<T>(workspace: ResolvedWorkspace, read: (db: DatabaseSync) => T): T {
  const { dbPath, dataDir } = workspace
  if (!isPathCanonicallyWithinDir(dataDir, dbPath)) {
    throw new WorkspaceReadError('工作区数据库路径无效。')
  }
  let location = dbPath
  // A read-only SQLite open can create WAL and SHM files on a cleanly closed WAL database.
  // Use an immutable URI for that checkpointed snapshot, and a normal lock-aware connection
  // while the app owns both sidecars so uncheckpointed commits are visible.
  if (!existsSync(`${dbPath}-shm`) || !existsSync(`${dbPath}-wal`)) {
    const header = Buffer.alloc(20)
    const file = openSync(dbPath, 'r')
    try {
      readSync(file, header, 0, header.length, 0)
    } finally {
      closeSync(file)
    }
    if (header[18] === 2 || header[19] === 2) {
      const walPath = `${dbPath}-wal`
      if (existsSync(walPath)) {
        if (!existsSync(`${dbPath}-shm`)) {
          throw new WorkspaceReadError('SQLite 缓存需要由 StudyNext 恢复，请启动桌面端后重试。')
        }
      } else {
        const uri = pathToFileURL(dbPath)
        uri.searchParams.set('immutable', '1')
        location = uri.href
      }
    }
  }
  const db = new DatabaseSync(location, { readOnly: true })
  try {
    db.exec(
      'PRAGMA busy_timeout = 5000; PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA temp_store = MEMORY; BEGIN;'
    )
    return read(db)
  } finally {
    db.close()
  }
}

export function readMaterialText(
  workspace: ResolvedWorkspace,
  materialId: string,
  pageStart: number,
  pageEnd: number
) {
  return workspace.exists
    ? readDatabase(workspace, (db) => {
        const cache = getMaterialTextCache(db, true, materialId)
        return cache
          ? { cache, pages: getMaterialTextPages(db, true, materialId, pageStart, pageEnd) }
          : null
      })
    : null
}

export function readMaterialTextCaches(workspace: ResolvedWorkspace) {
  return workspace.exists ? readDatabase(workspace, (db) => listMaterialTextCaches(db, true)) : []
}

export function readMaterialTextSearch(workspace: ResolvedWorkspace, options: MaterialTextSearch) {
  return workspace.exists
    ? readDatabase(workspace, (db) => searchMaterialText(db, true, options))
    : []
}

export function readWorkspaceAcademicSummary(workspace: ResolvedWorkspace) {
  return workspace.exists
    ? readDatabase(workspace, (db) =>
        readJwxtAcademicSummary(db, hasTable(db, 'settings') ? getSettings(db) : DEFAULT_SETTINGS)
      )
    : NO_JWXT_ACADEMIC_ACCESS
}

export function readWorkspaceSessions(workspace: ResolvedWorkspace) {
  return workspace.exists ? readDatabase(workspace, readSessions) : EMPTY_SESSIONS
}

export function readActivitySnapshot(
  workspace: ResolvedWorkspace,
  matches: (courseName: string | null, course?: Course) => boolean,
  excludeIgnored: boolean
): ActivitySnapshot {
  const read = (db: DatabaseSync): ActivitySnapshot => {
    const repository = new CourseActivityRepository(db, { readOnly: true })
    const { activities, activityScans, ignoredCourseKeys } = readActivityRows(repository)
    const courses = hasTable(db, 'courses') ? listCourses(db) : []
    const includedKeys = new Set<string>()
    const knownKeys = new Set<string>()
    for (const course of courses) {
      const reference = activityCourseFromCourse(course)
      if (!reference) continue
      knownKeys.add(reference.courseKey)
      if (matches(course.name, course)) includedKeys.add(reference.courseKey)
    }
    for (const { courseKey, courseName } of [...activities, ...activityScans]) {
      if (!knownKeys.has(courseKey) && matches(courseName)) includedKeys.add(courseKey)
    }
    if (excludeIgnored) {
      for (const courseKey of ignoredCourseKeys) includedKeys.delete(courseKey)
    }
    return {
      activities: activities.filter((item) => includedKeys.has(item.courseKey)),
      activityScans: activityScans.filter((item) => includedKeys.has(item.courseKey)),
      ignoredCourseKeys: ignoredCourseKeys.filter((item) => includedKeys.has(item)),
      health: repository.getScanHealth([...includedKeys])
    }
  }
  if (workspace.exists) return readDatabase(workspace, read)
  return {
    activities: [],
    activityScans: [],
    ignoredCourseKeys: [],
    health: {
      totalScannedCourses: 0,
      okCourses: 0,
      partialCourses: 0,
      unavailableCourses: 0,
      hasIncompleteScans: false,
      latestCheckedAt: null,
      incompleteCourseKeys: [],
      warnings: []
    }
  }
}

export function readWorkspaceSnapshot(workspace: ResolvedWorkspace): WorkspaceSnapshot {
  return workspace.exists ? readDatabase(workspace, readSnapshot) : emptySnapshot()
}
