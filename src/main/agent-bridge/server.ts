import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import { sanitizeMaterialText } from '@shared/agent-text'
import type {
  ChaoxingSessionStatus,
  CourseActivitiesSnapshot,
  StudyNote,
  Task
} from '@shared/types'
import {
  activityCourseKeySchema,
  studyNotePatchSchema,
  studyNoteUpsertSchema,
  unipusSyncSchema
} from '@shared/validation'
import { DOCUMENT_EXTRACTOR_VERSION, extractDocumentText } from '../materials/document-extractor'
import { readVerifiedLocalFileStat } from '../materials/local-files'
import { activityCoursesFromCourses } from '../integrations/chaoxing/activities/course'
import type { ChaoxingActivityService } from '../integrations/chaoxing/activities/service'
import { OBJECT_ID_PATTERN } from '../integrations/chaoxing/cookie-api/http'
import type { ChaoxingSessionService } from '../integrations/chaoxing/service'
import type { UnipusSessionService } from '../integrations/unipus/service'
import { UserFacingError } from '../lib/errors'
import type { NotificationScheduler } from '../notifications/scheduler'
import {
  isHomeworkOperationActive,
  probeHomeworkPage,
  type HomeworkProbeDeps
} from '../portal/homework-staging'
import { describeMaterialTextCache } from '../storage/domain/material-text'
import type { StudyNextStore } from '../storage/store'
import {
  downloadBatchChapterResources,
  downloadBatchMaterials,
  downloadChapterResource,
  downloadMaterial,
  downloadTaskAttachment,
  requireWritableWorkspace,
  type BridgeDownloadServices
} from './downloads'
import { MaterialExtractionQueue } from './extraction-queue'
import { sanitizeBridgeText, stripUrlQuery } from './redaction'
import type {
  AgentBridgeActivitiesRequest,
  AgentBridgeDiscovery,
  AgentBridgeExtractResult,
  AgentBridgeHealth,
  AgentBridgeSyncRequest,
  AgentBridgeSyncResult,
  AgentBridgeTaskDetailRequest,
  AgentBridgeTaskSummary,
  AgentBridgeUnipusSyncRequest,
  AgentBridgeUnipusSyncResult
} from './types'

const LOOPBACK = '127.0.0.1'
const MAX_BODY_BYTES = 64 * 1024
const MAX_NOTE_BODY_BYTES = 384 * 1024
const NOTE_PATH = /^\/v1\/notes\/([^/]+)$/
const entityIdSchema = z.string().trim().min(1).max(120)
const syncSchema = z.strictObject({
  force: z.boolean().optional(),
  courseId: z.string().trim().min(1).max(200).optional()
})
const activitiesSchema = z.strictObject({ courseKey: activityCourseKeySchema.optional() })
const taskDetailSchema = z.strictObject({ probeIfEmpty: z.boolean().optional() })
const downloadSchema = z.strictObject({ waitTimeoutMs: z.number().optional() })
const batchDownloadSchema = z.strictObject({
  courseId: entityIdSchema.optional(),
  folderPath: z.string().trim().max(1000).optional(),
  includeSubfolders: z.boolean().optional(),
  materialIds: z.array(entityIdSchema).max(50).optional(),
  extensions: z
    .array(
      z
        .string()
        .trim()
        .regex(/^\.?[a-z0-9]+$/i)
        .max(20)
    )
    .max(20)
    .optional(),
  limit: z.int().min(1).max(50).optional(),
  waitTimeoutMs: z.int().min(0).max(60_000).optional()
})
const chapterObjectIdSchema = z.string().regex(OBJECT_ID_PATTERN)
const chapterDownloadSchema = downloadSchema.extend({ skipExisting: z.boolean().optional() })
const chapterBatchDownloadSchema = batchDownloadSchema
  .pick({ extensions: true, limit: true, waitTimeoutMs: true })
  .extend({
    objectIds: z.array(chapterObjectIdSchema).max(50).optional(),
    skipExisting: z.boolean().optional()
  })
const extractSchema = z.strictObject({ force: z.boolean().optional() })
const createNoteSchema = studyNoteUpsertSchema.omit({ expectedRevision: true }).extend({
  courseId: studyNoteUpsertSchema.shape.courseId.default(null)
})
const attachmentIndexSchema = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(0))

interface AgentBridgeOptions extends BridgeDownloadServices {
  dataPath: string
  version: string
  workspaceId: string
  workspaceMode: AgentBridgeHealth['workspaceMode']
  store: BridgeDownloadServices['store'] &
    HomeworkProbeDeps['store'] &
    Pick<
      StudyNextStore,
      | 'listCourses'
      | 'getSettings'
      | 'getJwxtAcademicSummary'
      | 'getMaterial'
      | 'getMaterialTextCache'
      | 'upsertMaterialTextCache'
      | 'createAgentStudyNote'
      | 'updateAgentStudyNote'
    >
  portal: BridgeDownloadServices['portal'] & HomeworkProbeDeps['portal']
  chaoxing: Pick<
    ChaoxingSessionService,
    | 'getStatus'
    | 'isSyncInProgress'
    | 'syncWithAuthCheck'
    | 'retryCourse'
    | 'fetchCourseScoreOverview'
    | 'refreshTaskDetail'
  >
  unipus?: Pick<
    UnipusSessionService,
    'getStatus' | 'isSyncInProgress' | 'syncWithAuthCheck' | 'courseScoreOverview'
  >
  activities: Pick<
    ChaoxingActivityService,
    | 'refreshCourse'
    | 'refreshAll'
    | 'getActivities'
    | 'listScans'
    | 'getScanHealth'
    | 'getIgnoredCourseKeys'
  >
  scheduler: Pick<NotificationScheduler, 'refresh'>
  onStudyNotesChanged?: () => void
  onUnexpectedError?: (error: unknown, context: { method: string; path: string }) => void
  isSwitchingAccount: () => boolean
  isInstallingUpdate: () => boolean
  persistAuthenticatedSessionCookies: (status: ChaoxingSessionStatus) => Promise<void>
}

interface BridgeRun {
  server: Server
  token: string
  controller: AbortController
  started: Promise<void>
}

class BridgeRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string
  ) {
    super(code)
  }
}

function bridgeError(error: unknown): BridgeRequestError {
  if (error instanceof BridgeRequestError) return error
  if (!(error instanceof UserFacingError)) return new BridgeRequestError(500, 'INTERNAL_ERROR')
  const { code } = error
  if (code.endsWith('_NOT_FOUND') || code === 'MATERIAL_NOT_LOCAL')
    return new BridgeRequestError(404, code)
  if (
    code.endsWith('_BUSY') ||
    code === 'WORKSPACE_READ_ONLY' ||
    code === 'TASK_DETAIL_CHANGED' ||
    code === 'NOTE_CONFLICT'
  ) {
    return new BridgeRequestError(409, code)
  }
  if (code === 'ACCOUNT_SWITCHING' || code === 'UPDATE_INSTALLING') {
    return new BridgeRequestError(503, 'APP_BUSY')
  }
  if (
    code === 'AGENT_NOTE_WRITE_DISABLED' ||
    code === 'AGENT_NOTE_MANUAL_PROTECTED' ||
    code === 'CHAOXING_NOT_AUTHENTICATED' ||
    code.startsWith('CHAOXING_IDENTITY_') ||
    code === 'CHAOXING_WORKSPACE_MISMATCH' ||
    code === 'UNIPUS_WORKSPACE_MISMATCH'
  ) {
    return new BridgeRequestError(403, code)
  }
  return new BridgeRequestError(422, code)
}

function sendJson(response: ServerResponse, status: number, data: unknown): void {
  if (response.destroyed) return
  const body = JSON.stringify(data)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close'
  })
  response.end(body)
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) throw new BridgeRequestError(400, 'INVALID_REQUEST')
  return result.data
}

function parsePathParameter(schema: z.ZodType<string>, value: string | undefined): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(value ?? '')
  } catch {
    throw new BridgeRequestError(400, 'INVALID_REQUEST')
  }
  return parseInput(schema, decoded)
}

function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(request.headers['content-length'] ?? 0)
  if (declaredLength > maxBytes)
    return Promise.reject(new BridgeRequestError(413, 'BODY_TOO_LARGE'))
  return new Promise((resolve, reject) => {
    let bytes = 0
    const chunks: Buffer[] = []
    const onData = (chunk: Buffer): void => {
      bytes += chunk.length
      if (bytes > maxBytes) {
        request.off('data', onData)
        chunks.length = 0
        reject(new BridgeRequestError(413, 'BODY_TOO_LARGE'))
      } else {
        chunks.push(chunk)
      }
    }
    request.on('data', onData)
    request.once('error', reject)
    request.once('end', () => {
      if (bytes > maxBytes) return
      if (bytes === 0) {
        resolve(undefined)
        return
      }
      try {
        const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          Buffer.concat(chunks, bytes)
        )
        resolve(JSON.parse(body) as unknown)
      } catch {
        reject(new BridgeRequestError(400, 'INVALID_JSON'))
      }
    })
  })
}

function hasValidToken(authorization: string | undefined, token: string): boolean {
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(authorization ?? '')
  const value = match?.[1]
  if (!value) return false
  const actual = Buffer.from(value, 'ascii')
  const expected = Buffer.from(token, 'ascii')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function syncResult(status: ChaoxingSessionStatus, isCourseRetry: boolean): AgentBridgeSyncResult {
  const needsLogin = status.authState !== 'authenticated' || status.userDisconnected === true
  const outcome = isCourseRetry ? status.lastCourseRetryOutcome : status.lastOutcome
  const state =
    status.lastOperationState ?? (needsLogin ? 'not_configured' : (outcome ?? 'failure'))
  return {
    ok:
      !needsLogin &&
      (state === 'success' || state === 'partial' || state === 'cached' || state === 'too_late'),
    state,
    authState: status.authState,
    needsLogin,
    message: sanitizeBridgeText(status.message),
    ...(isCourseRetry
      ? {
          checkedAt: status.checkedAt,
          ...(state === 'partial' && status.detail
            ? { warnings: [sanitizeBridgeText(status.detail)] }
            : {})
        }
      : {}),
    lastSyncAt: status.lastSyncAt,
    lastCompleteSyncAt: status.lastCompleteSyncAt ?? null,
    syncedCourses: status.syncedCourses,
    syncedTasks: status.syncedTasks,
    syncedChapters: status.syncedChapters,
    syncedExams: status.syncedExams,
    syncedNotices: status.syncedNotices,
    syncedMaterials: status.syncedMaterials
  }
}

function taskSummary(task: Task): AgentBridgeTaskSummary {
  const {
    id,
    title,
    dueAt,
    platformStatus,
    platformStatusKind,
    score,
    fullScore,
    teacherFeedback,
    promptSummary,
    submissionClosed
  } = task
  return {
    id,
    title: sanitizeBridgeText(title),
    dueAt,
    platformStatus: platformStatus === null ? null : sanitizeBridgeText(platformStatus),
    platformStatusKind,
    score: score === null ? null : sanitizeBridgeText(score),
    fullScore: fullScore === null ? null : sanitizeBridgeText(fullScore),
    teacherFeedback: teacherFeedback === null ? null : sanitizeBridgeText(teacherFeedback),
    promptSummary: promptSummary ? sanitizeBridgeText(promptSummary) : null,
    attachments: task.attachments.map(({ name, size, objectId }) => ({
      name: sanitizeBridgeText(name),
      size: size === null ? null : sanitizeBridgeText(size),
      objectId: objectId === null ? null : sanitizeBridgeText(objectId)
    })),
    submissionClosed: submissionClosed === true
  }
}

export class AgentBridgeService {
  private readonly discoveryPath: string
  private readonly extractions = new MaterialExtractionQueue()
  private run: BridgeRun | null = null
  private stopping: Promise<void> | null = null

  constructor(private readonly options: AgentBridgeOptions) {
    this.discoveryPath = join(options.dataPath, 'agent-bridge.json')
  }

  start(): Promise<void> {
    if (this.run) return this.run.started
    const token = randomBytes(32).toString('hex')
    const controller = new AbortController()
    let expectedHost: string | null = null
    const server = createServer(
      // Handle missing Host in the same guard as invalid Host, including on HTTP/1.1.
      { requestTimeout: 15_000, headersTimeout: 10_000, requireHostHeader: false },
      (request, response) => {
        void this.handleRequest(request, response, expectedHost, token, controller.signal)
      }
    )
    const started = new Promise<void>((resolve, reject) => {
      server.on('error', reject)
      server.once('close', resolve)
      server.listen({ host: LOOPBACK, port: 0 }, () => {
        try {
          if (!controller.signal.aborted) {
            const address = server.address()
            if (!address || typeof address === 'string') {
              throw new Error('Agent bridge address unavailable')
            }
            expectedHost = `${LOOPBACK}:${address.port}`
            this.publishDiscovery(address.port, token)
          }
          resolve()
        } catch (error) {
          reject(error)
        }
      })
    }).catch(async (error: unknown) => {
      if (this.run?.server === server) await this.stop()
      throw error
    })
    this.run = { server, token, controller, started }
    return started
  }

  stop(): Promise<void> {
    const run = this.run
    if (!run) return this.stopping ?? Promise.resolve()
    this.run = null
    run.controller.abort(new BridgeRequestError(503, 'APP_BUSY'))
    const closed = new Promise<void>((resolve) => run.server.close(() => resolve()))
    run.server.closeAllConnections()
    const stopping = closed.finally(() => {
      if (this.stopping === stopping) this.stopping = null
    })
    this.stopping = stopping
    // Electron's before-quit handler cannot wait for the HTTP server to close.
    this.removeDiscovery(run.token)
    return this.stopping
  }

  private publishDiscovery(port: number, token: string): void {
    const descriptor: AgentBridgeDiscovery = {
      version: 1,
      pid: process.pid,
      port,
      token,
      workspaceId: this.options.workspaceId,
      startedAt: new Date().toISOString()
    }
    const temporary = `${this.discoveryPath}.tmp-${randomBytes(8).toString('hex')}`
    let written = false
    try {
      writeFileSync(temporary, JSON.stringify(descriptor, null, 2), {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx'
      })
      written = true
      renameSync(temporary, this.discoveryPath)
    } catch (error) {
      if (written || (error as NodeJS.ErrnoException).code !== 'EEXIST') {
        rmSync(temporary, { force: true })
      }
      throw error
    }
  }

  private removeDiscovery(token: string): void {
    try {
      const descriptor = JSON.parse(
        readFileSync(this.discoveryPath, 'utf8')
      ) as Partial<AgentBridgeDiscovery> | null
      if (descriptor?.pid === process.pid && descriptor.token === token)
        unlinkSync(this.discoveryPath)
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return
      console.warn('[agent-bridge] Could not remove the discovery file')
    }
  }

  private requireAvailable(signal: AbortSignal): void {
    signal.throwIfAborted()
    if (this.options.isSwitchingAccount() || this.options.isInstallingUpdate()) {
      throw new BridgeRequestError(503, 'APP_BUSY')
    }
  }

  private async handleRequest(
    request: IncomingMessage,
    response: ServerResponse,
    expectedHost: string | null,
    token: string,
    lifetime: AbortSignal
  ): Promise<void> {
    const disconnected = new AbortController()
    response.once('close', () => disconnected.abort())
    const signal = AbortSignal.any([lifetime, disconnected.signal])
    const path = (request.url ?? '').split('?')[0] ?? ''
    try {
      if (request.headers.origin !== undefined)
        throw new BridgeRequestError(403, 'ORIGIN_FORBIDDEN')
      if (request.headers.host?.trim().toLowerCase() !== expectedHost)
        throw new BridgeRequestError(403, 'HOST_FORBIDDEN')
      if (!hasValidToken(request.headers.authorization, token))
        throw new BridgeRequestError(401, 'UNAUTHORIZED')
      this.requireAvailable(signal)
      const isNoteWrite =
        (request.method === 'POST' && path === '/v1/notes') ||
        (request.method === 'PATCH' && NOTE_PATH.test(path))
      const body = await readJsonBody(request, isNoteWrite ? MAX_NOTE_BODY_BYTES : MAX_BODY_BYTES)
      this.requireAvailable(signal)
      const data = await this.dispatch(request.method, path, body, signal)
      this.requireAvailable(signal)
      sendJson(response, 200, data)
    } catch (error) {
      const { status, code } = bridgeError(error)
      if (code === 'INTERNAL_ERROR' && !signal.aborted) {
        try {
          this.options.onUnexpectedError?.(error, { method: request.method ?? '', path })
        } catch {
          // Diagnostics must not interfere with the HTTP response.
        }
      }
      sendJson(response, status, { error: code })
    }
  }

  private async dispatch(
    method: string | undefined,
    path: string,
    body: unknown,
    signal: AbortSignal
  ): Promise<unknown> {
    if (method === 'GET' && path === '/v1/health') return this.health()
    if (method === 'GET' && path === '/v1/academic-summary') {
      parseInput(z.strictObject({}), body ?? {})
      return this.options.store.getJwxtAcademicSummary()
    }
    const input = body === undefined ? {} : body
    const note = method === 'PATCH' ? NOTE_PATH.exec(path) : null
    if (note) {
      const id = parsePathParameter(entityIdSchema, note[1])
      this.requireNoteWrite()
      return this.notifyNoteChanged(
        this.options.store.updateAgentStudyNote(id, parseInput(studyNotePatchSchema, input))
      )
    }
    if (method !== 'POST') throw new BridgeRequestError(404, 'NOT_FOUND')
    if (path === '/v1/notes') {
      this.requireNoteWrite()
      const { chapterId, taskId, examId, materialId, pinned, reviewState, ...fields } = parseInput(
        createNoteSchema,
        input
      )
      return this.notifyNoteChanged(
        this.options.store.createAgentStudyNote({
          ...fields,
          ...(chapterId === undefined ? {} : { chapterId }),
          ...(taskId === undefined ? {} : { taskId }),
          ...(examId === undefined ? {} : { examId }),
          ...(materialId === undefined ? {} : { materialId }),
          ...(pinned === undefined ? {} : { pinned }),
          ...(reviewState === undefined ? {} : { reviewState })
        })
      )
    }
    if (path === '/v1/materials/download-batch')
      return downloadBatchMaterials(this.options, parseInput(batchDownloadSchema, input), signal)
    const chapterBatch = /^\/v1\/courses\/([^/]+)\/resources\/download-batch$/.exec(path)
    if (chapterBatch) {
      return downloadBatchChapterResources(
        this.options,
        parsePathParameter(entityIdSchema, chapterBatch[1]),
        parseInput(chapterBatchDownloadSchema, input),
        signal
      )
    }
    const chapterResource = /^\/v1\/courses\/([^/]+)\/resources\/([^/]+)\/download$/.exec(path)
    if (chapterResource) {
      return downloadChapterResource(
        this.options,
        parsePathParameter(entityIdSchema, chapterResource[1]),
        parsePathParameter(chapterObjectIdSchema, chapterResource[2]),
        parseInput(chapterDownloadSchema, input),
        signal
      )
    }
    const extraction = /^\/v1\/materials\/([^/]+)\/extract$/.exec(path)
    if (extraction)
      return this.extractMaterial(
        parsePathParameter(entityIdSchema, extraction[1]),
        parseInput(extractSchema, input).force === true,
        signal
      )
    if (path === '/v1/refresh/sync') return this.refreshSync(parseInput(syncSchema, input), signal)
    if (path === '/v1/unipus/sync')
      return this.refreshUnipus(parseInput(unipusSyncSchema, input) ?? {}, signal)
    if (path === '/v1/refresh/activities')
      return this.refreshActivities(parseInput(activitiesSchema, input), signal)
    const score = /^\/v1\/courses\/([^/]+)\/score-overview$/.exec(path)
    if (score) return this.scoreOverview(parsePathParameter(entityIdSchema, score[1]), signal)
    const detail = /^\/v1\/tasks\/([^/]+)\/(?:detail|refresh-detail)$/.exec(path)
    if (detail)
      return this.refreshTaskDetail(
        parsePathParameter(entityIdSchema, detail[1]),
        parseInput(taskDetailSchema, input),
        signal
      )
    const material = /^\/v1\/materials\/([^/]+)\/download$/.exec(path)
    if (material)
      return downloadMaterial(
        this.options,
        parsePathParameter(entityIdSchema, material[1]),
        parseInput(downloadSchema, input),
        signal
      )
    const attachment = /^\/v1\/tasks\/([^/]+)\/attachments\/([^/]+)\/download$/.exec(path)
    if (attachment) {
      return downloadTaskAttachment(
        this.options,
        parsePathParameter(entityIdSchema, attachment[1]),
        parseInput(attachmentIndexSchema, attachment[2]),
        parseInput(downloadSchema, input),
        signal
      )
    }
    throw new BridgeRequestError(404, 'NOT_FOUND')
  }

  private requireNoteWrite(): void {
    const { store } = this.options
    requireWritableWorkspace(store)
    if (!store.getSettings().agentNoteWriteEnabled)
      throw new BridgeRequestError(403, 'AGENT_NOTE_WRITE_DISABLED')
  }

  private notifyNoteChanged(note: StudyNote): StudyNote {
    this.options.onStudyNotesChanged?.()
    return {
      ...note,
      title: sanitizeBridgeText(note.title),
      content: sanitizeBridgeText(note.content),
      tags: note.tags.map(sanitizeBridgeText)
    }
  }

  private async extractMaterial(
    materialId: string,
    force: boolean,
    signal: AbortSignal
  ): Promise<AgentBridgeExtractResult> {
    const { store, portal } = this.options
    const material = store.getMaterial(materialId)
    if (!material) throw new BridgeRequestError(404, 'MATERIAL_NOT_FOUND')
    const file = portal.getMaterialLocalFile
      ? portal.getMaterialLocalFile(material.id)
      : portal.listMaterialLocalFiles().find((entry) => entry.materialId === material.id)
    const stat = readVerifiedLocalFileStat(file?.savePath)
    if (!file || !stat) throw new BridgeRequestError(404, 'MATERIAL_NOT_LOCAL')
    const cache = store.getMaterialTextCache(materialId)
    if (
      !force &&
      cache &&
      cache.extractorVersion === DOCUMENT_EXTRACTOR_VERSION &&
      cache.filePath === file.savePath &&
      cache.fileSize === stat.size &&
      cache.fileMtimeMs === stat.mtimeMs
    ) {
      return describeMaterialTextCache(cache)
    }
    this.requireAvailable(signal)
    const key = JSON.stringify([file.savePath, stat.size, stat.mtimeMs, material.name])
    const result = await this.extractions.extract(
      key,
      (sharedSignal) => {
        this.requireAvailable(sharedSignal)
        return extractDocumentText(file.savePath, {
          filenameHint: material.name,
          signal: sharedSignal
        })
      },
      signal
    )
    this.requireAvailable(signal)
    if (result.status === 'file_not_found') throw new BridgeRequestError(404, 'MATERIAL_NOT_LOCAL')
    if (result.status === 'transient_error') {
      return {
        status: 'transient_error',
        materialId,
        format: result.format ?? null,
        pageCount: 0,
        totalChars: 0,
        cached: false,
        extractedAt: null,
        reason: result.reason
      }
    }
    const latest = readVerifiedLocalFileStat(file.savePath)
    if (!latest) throw new BridgeRequestError(404, 'MATERIAL_NOT_LOCAL')
    if (
      latest.size !== stat.size ||
      latest.mtimeMs !== stat.mtimeMs ||
      ('fileSize' in result &&
        (latest.size !== result.fileSize || latest.mtimeMs !== result.fileMtimeMs))
    ) {
      throw new BridgeRequestError(409, 'MATERIAL_FILE_CHANGED')
    }
    const extractedAt = new Date().toISOString()
    const metadata = {
      materialId,
      filePath: file.savePath,
      fileSize: stat.size,
      fileMtimeMs: stat.mtimeMs,
      extractedAt
    }
    if (result.status === 'ok') {
      const counts = store.readOnly
        ? {
            pageCount: result.pages.length,
            totalChars: result.pages.reduce(
              (sum, page) => sum + sanitizeMaterialText(page.text).length,
              0
            )
          }
        : store.upsertMaterialTextCache({ ...metadata, ...result })
      return {
        status: 'ok',
        materialId,
        format: result.format,
        pageCount: counts.pageCount,
        totalChars: counts.totalChars,
        cached: false,
        extractedAt
      }
    }
    const format = result.format ?? null
    if (!store.readOnly)
      store.upsertMaterialTextCache({ ...metadata, status: result.status, format })
    return {
      status: result.status,
      materialId,
      format,
      pageCount: 0,
      totalChars: 0,
      cached: false,
      extractedAt: store.readOnly ? null : extractedAt,
      reason: result.reason
    }
  }

  private health(): AgentBridgeHealth {
    const { version, workspaceId, workspaceMode, store, chaoxing, unipus } = this.options
    const status = chaoxing.getStatus()
    const unipusStatus = unipus?.getStatus()
    return {
      ok: true,
      version,
      workspaceId,
      workspaceMode,
      readOnly: store.readOnly,
      agentNoteWriteEnabled: store.getSettings().agentNoteWriteEnabled,
      authState: status.authState,
      lastSyncAt: status.lastSyncAt,
      lastCompleteSyncAt: status.lastCompleteSyncAt ?? null,
      lastOutcome: status.lastOutcome ?? null,
      syncInProgress: chaoxing.isSyncInProgress(),
      ...(unipusStatus && unipus
        ? {
            unipus: {
              authState: unipusStatus.authState,
              lastSyncAt: unipusStatus.lastSyncAt,
              lastCompleteSyncAt: unipusStatus.lastCompleteSyncAt,
              lastOutcome: unipusStatus.lastOutcome,
              syncInProgress: unipus.isSyncInProgress(),
              accountBound: unipusStatus.accountBound
            }
          }
        : {})
    }
  }

  private async refreshUnipus(
    { force }: AgentBridgeUnipusSyncRequest,
    signal: AbortSignal
  ): Promise<AgentBridgeUnipusSyncResult> {
    const { store, unipus } = this.options
    requireWritableWorkspace(store)
    if (!unipus) throw new BridgeRequestError(404, 'NOT_FOUND')
    const status = await unipus.syncWithAuthCheck({ force: force === true })
    this.requireAvailable(signal)
    const needsLogin = status.authState !== 'authenticated' || status.userDisconnected
    return {
      ok: !needsLogin && (status.syncState === 'success' || status.syncState === 'partial'),
      authState: status.authState,
      syncState: status.syncState,
      needsLogin,
      message: sanitizeBridgeText(status.message),
      lastSyncAt: status.lastSyncAt,
      lastCompleteSyncAt: status.lastCompleteSyncAt,
      syncedCourses: status.syncedCourses,
      syncedTasks: status.syncedTasks,
      syncedChapters: status.syncedChapters,
      syncedExams: status.syncedExams,
      syncedNotices: status.syncedNotices,
      syncedMaterials: status.syncedMaterials
    }
  }

  private async refreshSync(
    { force, courseId }: AgentBridgeSyncRequest,
    signal: AbortSignal
  ): Promise<AgentBridgeSyncResult> {
    const {
      store,
      chaoxing,
      requireVerifiedActiveAccount,
      scheduler,
      persistAuthenticatedSessionCookies
    } = this.options
    requireWritableWorkspace(store)
    const options = { beforePull: requireVerifiedActiveAccount }
    let status: ChaoxingSessionStatus
    try {
      status = courseId
        ? await chaoxing.retryCourse(courseId, options)
        : await chaoxing.syncWithAuthCheck(force === true, options)
    } catch (error) {
      if (!(error instanceof UserFacingError) || error.code !== 'CHAOXING_NOT_AUTHENTICATED') {
        throw error
      }
      const current = chaoxing.getStatus()
      status = {
        ...current,
        authState: current.authState === 'authenticated' ? 'unknown' : current.authState,
        message: error.message,
        lastOperationState: 'not_configured'
      }
    }
    this.requireAvailable(signal)
    if (
      status.authState === 'authenticated' &&
      status.lastOperationState !== 'not_configured' &&
      status.lastOperationState !== 'cancelled' &&
      !status.userDisconnected
    ) {
      scheduler.refresh()
      await persistAuthenticatedSessionCookies(status)
    }
    return syncResult(status, courseId !== undefined)
  }

  private async refreshActivities(
    { courseKey }: AgentBridgeActivitiesRequest,
    signal: AbortSignal
  ): Promise<CourseActivitiesSnapshot> {
    const { store, activities } = this.options
    requireWritableWorkspace(store)
    const courses = activityCoursesFromCourses(store.listCourses())
    if (courseKey) {
      const course = courses.find((item) => item.courseKey === courseKey)
      if (!course) throw new BridgeRequestError(404, 'ACTIVITY_COURSE_NOT_FOUND')
      await activities.refreshCourse(course, { signal })
    } else if (courses.length > 0) {
      await activities.refreshAll(courses, { skipIgnored: true, signal })
    }
    this.requireAvailable(signal)
    const health = activities.getScanHealth(
      courseKey ? [courseKey] : courses.map((item) => item.courseKey)
    )
    return {
      activities: activities.getActivities(courseKey ? { courseKey } : {}).map((activity) => ({
        ...activity,
        title: sanitizeBridgeText(activity.title),
        courseName: activity.courseName === null ? null : sanitizeBridgeText(activity.courseName),
        participationLabel:
          activity.participationLabel === null
            ? null
            : sanitizeBridgeText(activity.participationLabel),
        sourceUrl: stripUrlQuery(activity.sourceUrl)
      })),
      scans: activities
        .listScans()
        .filter((scan) => !courseKey || scan.courseKey === courseKey)
        .map((scan) => ({
          ...scan,
          courseName: scan.courseName === null ? null : sanitizeBridgeText(scan.courseName),
          message: scan.message === null ? null : sanitizeBridgeText(scan.message)
        })),
      health: { ...health, warnings: health.warnings.map(sanitizeBridgeText) },
      ignoredCourseKeys: activities.getIgnoredCourseKeys(),
      checkedAt: health.latestCheckedAt
    }
  }

  private async scoreOverview(courseId: string, signal: AbortSignal) {
    const { store, chaoxing, unipus, requireVerifiedActiveAccount } = this.options
    const course = store.getCourse(courseId)
    if (course?.source === 'unipus' && !unipus) throw new BridgeRequestError(404, 'NOT_FOUND')
    const overview =
      course?.source === 'unipus' && unipus
        ? unipus.courseScoreOverview(courseId)
        : await chaoxing.fetchCourseScoreOverview(courseId, {
            beforePull: (requestSignal) => requireVerifiedActiveAccount(requestSignal),
            signal
          })
    return {
      ...overview,
      courseKey: sanitizeBridgeText(overview.courseKey),
      warnings: overview.warnings.map(sanitizeBridgeText),
      weights: overview.weights.map((weight) => ({
        ...weight,
        key: sanitizeBridgeText(weight.key),
        label: sanitizeBridgeText(weight.label),
        detail: weight.detail === null ? null : sanitizeBridgeText(weight.detail)
      }))
    }
  }

  private async refreshTaskDetail(
    taskId: string,
    { probeIfEmpty }: AgentBridgeTaskDetailRequest,
    signal: AbortSignal
  ): Promise<AgentBridgeTaskSummary> {
    const { store, portal, chaoxing, requireVerifiedActiveAccount, scheduler } = this.options
    const cached = store.getTask(taskId)
    if (cached?.source === 'unipus') {
      return {
        ...taskSummary(cached),
        ...(probeIfEmpty && !cached.promptSummary?.trim()
          ? { warnings: ['打开 U校园作答页可能开始计时，已返回本地任务摘要。'] }
          : {})
      }
    }
    requireWritableWorkspace(store)
    let task = await chaoxing.refreshTaskDetail(taskId, {
      beforePull: requireVerifiedActiveAccount
    })
    this.requireAvailable(signal)
    scheduler.refresh()
    if (probeIfEmpty && !task.promptSummary?.trim() && !isHomeworkOperationActive()) {
      await probeHomeworkPage({ store, portal }, taskId)
      this.requireAvailable(signal)
      task = store.getTask(taskId) ?? task
    }
    return taskSummary(task)
  }
}
