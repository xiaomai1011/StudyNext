import type { DatabaseSync } from 'node:sqlite'
import * as electron from 'electron'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { redactDiagnosticText } from '@shared/diagnostics'
import {
  EXTERNAL_CONNECTOR_IDS,
  EXTERNAL_CONNECTOR_MANIFESTS,
  type ExternalConnectorAuthState,
  type ExternalConnectorId,
  type ExternalConnectorSnapshot,
  type ExternalConnectorSyncState
} from '@shared/platform-connector'
import type {
  PlatformStatusKind,
  TaskKind,
  TaskPriority,
  TaskStatus,
  TaskUpsertInput
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import { hasTable, type TransactionRunner } from './common'
import { upsertProviderCourse, type ProviderCourseInput } from './courses'
import { getMeta, setMeta } from './meta'
import {
  upsertProviderExam,
  upsertProviderNotice,
  type ProviderExamInput,
  type ProviderNoticeInput
} from './notes-notices-exams'
import { replaceProviderMaterials, type ProviderMaterialInput } from './materials-downloads'
import { getSettings } from './settings'
import { upsertImportedTask } from './tasks'
export interface ExternalSyncTaskInput {
  externalId: string
  title: string
  courseExternalId?: string | null
  courseName?: string | null
  description?: string
  kind?: TaskKind
  priority?: TaskPriority
  dueAt: string
  sourceUrl?: string | null
  status?: TaskStatus
  reminderOffsets?: number[]
  platformStatus?: string | null
  platformStatusKind?: PlatformStatusKind
  submissionClosed?: boolean
  score?: string | null
  fullScore?: string | null
}
export interface ExternalSyncExamInput extends ProviderExamInput {
  courseExternalId?: string | null
}
export interface ExternalSyncNoticeInput extends ProviderNoticeInput {
  courseExternalId?: string | null
}
export interface ExternalSyncMaterialInput extends ProviderMaterialInput {
  courseExternalId?: string
}
export interface ExternalSyncPayload {
  accountLabel?: string | null
  courses: ProviderCourseInput[]
  tasks: ExternalSyncTaskInput[]
  exams: ExternalSyncExamInput[]
  notices: ExternalSyncNoticeInput[]
  materials: ExternalSyncMaterialInput[]
  warnings?: string[]
}
export interface ExternalConnectorStoredState {
  baseUrl: string
  presetId: string
  label: string
  encryptedApiToken: string | null
  autoSyncEnabled: boolean
  authState: ExternalConnectorAuthState
  syncState: ExternalConnectorSyncState
  accountLabel: string | null
  message: string
  warnings: string[]
  checkedAt: string | null
  lastSyncAt: string | null
  syncedCourses: number
  syncedTasks: number
  syncedExams: number
  syncedNotices: number
  syncedMaterials: number
}
export interface ExternalConnectorStateInput extends Partial<ExternalConnectorStoredState> {
  /** 仅在配置入口瞬时传入的明文令牌；落库前一定被加密，绝不写入 SQLite 明文。 */
  apiToken?: string | null
  apiTokenEncrypted?: string | null
  encryptedToken?: string | null
}
export interface ConnectorSafeStorage {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}
const TOKEN_PREFIX = 'enc:v1:'
const AUTH_STATES = new Set(['unconfigured', 'logged_out', 'authenticated', 'expired', 'unknown'])
const SYNC_STATES = new Set(['idle', 'syncing', 'success', 'partial', 'failure'])
function resolveSafeStorage(storage?: ConnectorSafeStorage): ConnectorSafeStorage | null {
  const s = storage ?? (electron as unknown as { safeStorage?: ConnectorSafeStorage }).safeStorage
  return s && typeof s.isEncryptionAvailable === 'function' ? s : null
}
export function encryptConnectorSecret(plain: string, storage?: ConnectorSafeStorage): string {
  const safe = resolveSafeStorage(storage)
  if (!safe || !safe.isEncryptionAvailable()) {
    throw new UserFacingError(
      'CONNECTOR_ENCRYPTION_UNAVAILABLE',
      '当前系统加密服务不可用，无法安全保存令牌，请改用官方网页登录。'
    )
  }
  return `${TOKEN_PREFIX}${safe.encryptString(plain).toString('base64')}`
}
export function decryptConnectorSecret(
  stored: string | null,
  storage?: ConnectorSafeStorage
): string | null {
  if (!stored || !stored.startsWith(TOKEN_PREFIX)) return null
  const safe = resolveSafeStorage(storage)
  if (!safe || !safe.isEncryptionAvailable()) return null
  try {
    return safe.decryptString(Buffer.from(stored.slice(TOKEN_PREFIX.length), 'base64'))
  } catch {
    return null
  }
}
function emptyState(): ExternalConnectorStoredState {
  return {
    baseUrl: '',
    presetId: '',
    label: '',
    encryptedApiToken: null,
    autoSyncEnabled: false,
    authState: 'unconfigured',
    syncState: 'idle',
    accountLabel: null,
    message: '',
    warnings: [],
    checkedAt: null,
    lastSyncAt: null,
    syncedCourses: 0,
    syncedTasks: 0,
    syncedExams: 0,
    syncedNotices: 0,
    syncedMaterials: 0
  }
}
const text = (v: unknown, fb = ''): string => (typeof v === 'string' ? v.trim() : fb)
const nullableText = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
function normalizeWarnings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => redactDiagnosticText(item.trim()))
    .slice(0, 50)
}
function normalizeState(
  raw: unknown,
  fb: ExternalConnectorStoredState = emptyState()
): ExternalConnectorStoredState {
  const inp = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const token = inp.encryptedApiToken
  return {
    baseUrl: inp.baseUrl === undefined ? fb.baseUrl : text(inp.baseUrl),
    presetId: inp.presetId === undefined ? fb.presetId : text(inp.presetId),
    label: inp.label === undefined ? fb.label : text(inp.label),
    encryptedApiToken: token === undefined ? fb.encryptedApiToken : nullableText(token),
    autoSyncEnabled:
      typeof inp.autoSyncEnabled === 'boolean' ? inp.autoSyncEnabled : fb.autoSyncEnabled,
    authState: AUTH_STATES.has(inp.authState as ExternalConnectorAuthState)
      ? (inp.authState as ExternalConnectorAuthState)
      : fb.authState,
    syncState: SYNC_STATES.has(inp.syncState as ExternalConnectorSyncState)
      ? (inp.syncState as ExternalConnectorSyncState)
      : fb.syncState,
    accountLabel: inp.accountLabel === undefined ? fb.accountLabel : nullableText(inp.accountLabel),
    message: inp.message === undefined ? fb.message : text(inp.message),
    warnings: inp.warnings === undefined ? fb.warnings : normalizeWarnings(inp.warnings),
    checkedAt: inp.checkedAt === undefined ? fb.checkedAt : nullableText(inp.checkedAt),
    lastSyncAt: inp.lastSyncAt === undefined ? fb.lastSyncAt : nullableText(inp.lastSyncAt),
    syncedCourses: inp.syncedCourses === undefined ? fb.syncedCourses : count(inp.syncedCourses),
    syncedTasks: inp.syncedTasks === undefined ? fb.syncedTasks : count(inp.syncedTasks),
    syncedExams: inp.syncedExams === undefined ? fb.syncedExams : count(inp.syncedExams),
    syncedNotices: inp.syncedNotices === undefined ? fb.syncedNotices : count(inp.syncedNotices),
    syncedMaterials:
      inp.syncedMaterials === undefined ? fb.syncedMaterials : count(inp.syncedMaterials)
  }
}
const stateKey = (id: ExternalConnectorId): string => `external_connector:${id}`
export function readExternalConnectorState(
  db: DatabaseSync,
  id: ExternalConnectorId
): ExternalConnectorStoredState {
  if (!hasTable(db, 'app_meta')) return emptyState()
  const raw = getMeta(db, stateKey(id))
  if (!raw) return emptyState()
  try {
    return normalizeState(JSON.parse(raw))
  } catch {
    return emptyState()
  }
}
function tokenFromInput(value: unknown, storage?: ConnectorSafeStorage): string | null {
  const raw = nullableText(value)
  if (!raw) return null
  return raw.startsWith(TOKEN_PREFIX) ? raw : encryptConnectorSecret(raw, storage)
}
export function saveExternalConnectorState(
  db: DatabaseSync,
  id: ExternalConnectorId,
  input: ExternalConnectorStateInput,
  storage?: ConnectorSafeStorage
): ExternalConnectorStoredState {
  const existing = readExternalConnectorState(db, id)
  let encryptedApiToken = existing.encryptedApiToken
  const tokenInputs = [
    input.apiToken,
    input.encryptedApiToken,
    input.apiTokenEncrypted,
    input.encryptedToken
  ]
  const tokenValue = tokenInputs.find((value) => value !== undefined)
  if (tokenValue !== undefined) encryptedApiToken = tokenFromInput(tokenValue, storage)
  const state = normalizeState({ ...existing, ...input, encryptedApiToken }, existing)
  setMeta(db, stateKey(id), JSON.stringify(state))
  return state
}
function snapshotOf(
  id: ExternalConnectorId,
  state: ExternalConnectorStoredState
): ExternalConnectorSnapshot {
  const manifest = EXTERNAL_CONNECTOR_MANIFESTS[id]
  const { encryptedApiToken, ...rest } = state
  const baseUrl = rest.baseUrl.trim()
  return {
    ...rest,
    id,
    manifest,
    configured: baseUrl.length > 0 || encryptedApiToken !== null,
    baseUrl,
    label: rest.label.trim() || manifest.label,
    hasApiToken: Boolean(encryptedApiToken),
    warnings: [...rest.warnings]
  }
}
export function readAllExternalConnectorSnapshots(db: DatabaseSync): ExternalConnectorSnapshot[] {
  return EXTERNAL_CONNECTOR_IDS.map((id) => snapshotOf(id, readExternalConnectorState(db, id)))
}
export function persistExternalConnectorPayload(
  db: DatabaseSync,
  tx: TransactionRunner,
  source: ExternalConnectorId,
  payload: ExternalSyncPayload,
  nowIso: string
): { courses: number; tasks: number; exams: number; notices: number; materials: number } {
  const defaults = getSettings(db).defaultReminderOffsets
  return tx(() => {
    const courseIds = new Map<string, string>()
    const courseNames = new Map<string, string>()
    for (const course of payload.courses) {
      const saved = upsertProviderCourse(db, course, source).course
      courseIds.set(course.externalId, saved.id)
      courseNames.set(course.externalId, saved.name)
    }
    const findCourseId = (raw: string | null | undefined): string | null => {
      const externalId = raw?.trim()
      if (!externalId) return null
      const hit = courseIds.get(externalId)
      if (hit) return hit
      const row = db
        .prepare('SELECT id FROM courses WHERE source = ? AND external_id = ? LIMIT 1')
        .get(source, externalId) as { id?: string } | undefined
      return row?.id ?? null
    }
    const resolveCourse = (
      externalIdRaw: string | null | undefined,
      nameRaw: string | null | undefined
    ): { id: string | null; name: string | null } => {
      const externalId = externalIdRaw?.trim()
      const id = (externalId ? courseIds.get(externalId) : undefined) ?? findCourseId(externalId)
      const mappedName = externalId ? courseNames.get(externalId) : undefined
      return { id: id ?? null, name: mappedName ?? nullableText(nameRaw) }
    }
    let tasks = 0
    for (const task of payload.tasks) {
      const course = resolveCourse(task.courseExternalId, task.courseName)
      const input: TaskUpsertInput = {
        title: task.title,
        description: task.description ?? '',
        courseId: course.id,
        priority: task.priority ?? 'medium',
        kind: task.kind ?? 'homework',
        dueAt: task.dueAt || UNKNOWN_DUE_AT,
        reminderOffsets: task.reminderOffsets?.length ? task.reminderOffsets : defaults,
        status: task.status ?? 'todo',
        sourceUrl: task.sourceUrl ?? null
      }
      upsertImportedTask(db, tx, input, {
        externalId: task.externalId,
        source,
        sourceUpdatedAt: nowIso,
        platformStatus: task.platformStatus ?? null,
        ...(task.platformStatusKind ? { platformStatusKind: task.platformStatusKind } : {}),
        ...(task.submissionClosed !== undefined ? { submissionClosed: task.submissionClosed } : {}),
        score: task.score ?? null,
        fullScore: task.fullScore ?? null
      })
      tasks += 1
    }
    let exams = 0
    for (const exam of payload.exams) {
      const course = resolveCourse(exam.courseExternalId, exam.courseName)
      upsertProviderExam(db, { ...exam, courseName: course.name }, source)
      exams += 1
    }
    let notices = 0
    for (const notice of payload.notices) {
      const course = resolveCourse(notice.courseExternalId, notice.courseName)
      upsertProviderNotice(
        db,
        { ...notice, courseName: course.name, publishedAt: notice.publishedAt || nowIso },
        source
      )
      notices += 1
    }
    const materialsByCourse = new Map<string, ExternalSyncMaterialInput[]>()
    for (const material of payload.materials) {
      const externalId = material.courseExternalId?.trim()
      if (!externalId) continue
      const list = materialsByCourse.get(externalId) ?? []
      list.push(material)
      materialsByCourse.set(externalId, list)
    }
    let materials = 0
    for (const [externalId, items] of materialsByCourse) {
      const courseId = findCourseId(externalId)
      if (courseId) materials += replaceProviderMaterials(db, courseId, items, source)
    }
    return { courses: payload.courses.length, tasks, exams, notices, materials }
  })
}
export function clearExternalSourceData(db: DatabaseSync, source: ExternalConnectorId): void {
  db.prepare(
    'DELETE FROM material_local_files WHERE material_id IN (SELECT id FROM materials WHERE source = ?)'
  ).run(source)
  const tables = 'materials app_notices exams tasks study_points course_chapters courses'.split(' ')
  for (const table of tables) db.prepare(`DELETE FROM ${table} WHERE source = ?`).run(source)
}
export type CId = ExternalConnectorId
export type CStateInput = ExternalConnectorStateInput
export type CPayload = ExternalSyncPayload
export const readState = readExternalConnectorState
export const saveState = saveExternalConnectorState
export const persistPayload = persistExternalConnectorPayload
export const clearData = clearExternalSourceData
