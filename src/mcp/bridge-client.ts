import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import type { CourseActivitiesSnapshot, CourseScoreOverviewDto, StudyNote } from '@shared/types'
import type { ResolvedWorkspace } from './workspace'
import type {
  AgentBridgeActivitiesRequest,
  AgentBridgeBatchDownloadRequest,
  AgentBridgeBatchDownloadResult,
  AgentBridgeChapterResourceBatchDownloadRequest,
  AgentBridgeChapterResourceBatchDownloadResult,
  AgentBridgeChapterResourceDownloadResult,
  AgentBridgeExtractResult,
  AgentBridgeDiscovery,
  AgentBridgeDownloadResult,
  AgentBridgeHealth,
  AgentBridgeSyncRequest,
  AgentBridgeSyncResult,
  AgentBridgeTaskDetailRequest,
  AgentBridgeTaskSummary,
  AgentBridgeUnipusSyncRequest,
  AgentBridgeUnipusSyncResult
} from '../main/agent-bridge/types'

const discoverySchema = z.object({
  version: z.literal(1),
  pid: z.int().positive(),
  port: z.int().min(1).max(65535),
  token: z.string().regex(/^[a-f0-9]{64}$/i),
  workspaceId: z.string().min(1),
  startedAt: z.iso.datetime()
})
const platformHealthSchema = z.object({
  authState: z.enum(['unknown', 'logged_out', 'authenticated', 'expired']),
  lastSyncAt: z.string().nullable(),
  lastCompleteSyncAt: z.string().nullable(),
  lastOutcome: z.string().nullable(),
  syncInProgress: z.boolean()
})
const healthSchema = platformHealthSchema.extend({
  ok: z.literal(true),
  version: z.string(),
  workspaceId: z.string(),
  workspaceMode: z.enum(['account', 'local', 'readonly']),
  readOnly: z.boolean(),
  agentNoteWriteEnabled: z.boolean().default(false),
  unipus: platformHealthSchema.extend({ accountBound: z.boolean() }).optional()
}) satisfies z.ZodType<AgentBridgeHealth>
const bridgeErrorSchema = z.object({ error: z.string().regex(/^[A-Z0-9_]{1,80}$/) })
const transportErrorSchema = z.enum(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'])
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export interface BridgeFailure {
  ok: false
  status: number | null
  errorCode: string
}

export type BridgeResult<T> = { ok: true; status: number; data: T } | BridgeFailure

export type BridgeConnection =
  | { connected: true; health: AgentBridgeHealth }
  | { connected: false; reason: string }

function failure(errorCode: string, status: number | null = null): BridgeFailure {
  return { ok: false, status, errorCode }
}

function send(
  discovery: AgentBridgeDiscovery,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  timeoutMs: number,
  body?: object,
  signal?: AbortSignal
): Promise<BridgeResult<unknown>> {
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return new Promise((resolve) => {
    const deadline = AbortSignal.timeout(timeoutMs)
    const req = request(
      {
        hostname: '127.0.0.1',
        port: discovery.port,
        path,
        method,
        agent: false,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: {
          Authorization: `Bearer ${discovery.token}`,
          ...(payload === undefined
            ? {}
            : {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload)
              })
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        let length = 0
        const status = res.statusCode ?? 0
        res.once('error', () => resolve(failure('BRIDGE_RESPONSE_INTERRUPTED', status)))
        res.on('data', (chunk: Buffer) => {
          length += chunk.length
          if (length > MAX_RESPONSE_BYTES) {
            resolve(failure('BRIDGE_RESPONSE_TOO_LARGE', status))
            res.destroy()
            return
          }
          chunks.push(chunk)
        })
        res.once('end', () => {
          let data: unknown
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            resolve(failure('BRIDGE_INVALID_RESPONSE', status))
            return
          }
          if (status >= 200 && status < 300) {
            resolve({ ok: true, status, data })
            return
          }
          const error = bridgeErrorSchema.safeParse(data)
          resolve(failure(error.success ? error.data.error : 'BRIDGE_HTTP_ERROR', status))
        })
      }
    )
    req.once('error', (error: NodeJS.ErrnoException) => {
      const transport = transportErrorSchema.safeParse(error.code)
      const errorCode = signal?.aborted
        ? 'BRIDGE_CANCELLED'
        : deadline.aborted
          ? 'ETIMEDOUT'
          : transport.success
            ? transport.data
            : 'BRIDGE_UNAVAILABLE'
      resolve(failure(errorCode))
    })
    req.end(payload)
  })
}

export class AgentBridgeClient {
  constructor(
    private readonly dataDir: string,
    private readonly expectedWorkspace?: Pick<ResolvedWorkspace, 'workspaceId' | 'workspaceMode'>,
    private readonly signal?: AbortSignal
  ) {}

  private async call<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    timeoutMs: number,
    body?: object
  ): Promise<BridgeResult<T>> {
    let discovery: AgentBridgeDiscovery
    try {
      discovery = discoverySchema.parse(
        JSON.parse(readFileSync(join(this.dataDir, 'agent-bridge.json'), 'utf8'))
      )
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return failure(code === 'ENOENT' ? 'ENOENT' : 'BRIDGE_INVALID_DISCOVERY')
    }
    try {
      if (method !== 'GET' && this.expectedWorkspace) {
        const { workspaceId, workspaceMode } = this.expectedWorkspace
        if (discovery.workspaceId !== workspaceId) return failure('BRIDGE_WORKSPACE_MISMATCH')
        // Pin the health check and POST to the same discovery token. A desktop restart
        // between requests must not redirect a live operation to another workspace.
        const probe = await send(discovery, 'GET', '/v1/health', 2500, undefined, this.signal)
        if (!probe.ok) return probe
        const health = healthSchema.safeParse(probe.data)
        if (!health.success) return failure('BRIDGE_INVALID_RESPONSE', probe.status)
        if (
          health.data.workspaceId !== workspaceId ||
          health.data.workspaceMode !== workspaceMode
        ) {
          return failure('BRIDGE_WORKSPACE_MISMATCH')
        }
      }
      const result = await send(discovery, method, path, timeoutMs, body, this.signal)
      return result.ok ? { ...result, data: result.data as T } : result
    } catch {
      return failure('BRIDGE_UNAVAILABLE')
    }
  }

  async checkHealth(timeoutMs = 2500): Promise<BridgeConnection> {
    const response = await this.call<unknown>('GET', '/v1/health', timeoutMs)
    if (!response.ok) return { connected: false, reason: response.errorCode }
    const health = healthSchema.safeParse(response.data)
    return health.success
      ? { connected: true, health: health.data }
      : { connected: false, reason: 'BRIDGE_INVALID_RESPONSE' }
  }

  refreshSync(req: AgentBridgeSyncRequest, timeoutMs = 120_000) {
    return this.call<AgentBridgeSyncResult>('POST', '/v1/refresh/sync', timeoutMs, req)
  }

  refreshUnipus(req: AgentBridgeUnipusSyncRequest, timeoutMs = 120_000) {
    return this.call<AgentBridgeUnipusSyncResult>('POST', '/v1/unipus/sync', timeoutMs, req)
  }

  refreshActivities(req: AgentBridgeActivitiesRequest, timeoutMs = 60_000) {
    return this.call<CourseActivitiesSnapshot>('POST', '/v1/refresh/activities', timeoutMs, req)
  }

  fetchCourseScoreOverview(courseId: string, timeoutMs = 30_000) {
    return this.call<CourseScoreOverviewDto>(
      'POST',
      `/v1/courses/${encodeURIComponent(courseId)}/score-overview`,
      timeoutMs
    )
  }

  refreshTaskDetail(taskId: string, req: AgentBridgeTaskDetailRequest, timeoutMs = 45_000) {
    return this.call<AgentBridgeTaskSummary>(
      'POST',
      `/v1/tasks/${encodeURIComponent(taskId)}/refresh-detail`,
      timeoutMs,
      req
    )
  }

  downloadCourseMaterials(input: AgentBridgeBatchDownloadRequest) {
    return this.call<AgentBridgeBatchDownloadResult>(
      'POST',
      '/v1/materials/download-batch',
      (input.waitTimeoutMs ?? 15_000) + 60_000,
      input
    )
  }

  downloadChapterResource(courseId: string, objectId: string, waitTimeoutMs = 45_000) {
    return this.call<AgentBridgeChapterResourceDownloadResult>(
      'POST',
      `/v1/courses/${encodeURIComponent(courseId)}/resources/${encodeURIComponent(objectId)}/download`,
      waitTimeoutMs + 30_000,
      { waitTimeoutMs }
    )
  }

  downloadCourseChapterResources(
    courseId: string,
    input: AgentBridgeChapterResourceBatchDownloadRequest
  ) {
    return this.call<AgentBridgeChapterResourceBatchDownloadResult>(
      'POST',
      `/v1/courses/${encodeURIComponent(courseId)}/resources/download-batch`,
      (input.waitTimeoutMs ?? 15_000) + 60_000,
      input
    )
  }

  extractMaterial(materialId: string, force = false) {
    return this.call<AgentBridgeExtractResult>(
      'POST',
      `/v1/materials/${encodeURIComponent(materialId)}/extract`,
      60_000,
      { force }
    )
  }

  upsertStudyNote(noteId: string | undefined, input: object) {
    return noteId === undefined
      ? this.call<StudyNote>('POST', '/v1/notes', 10_000, input)
      : this.call<StudyNote>('PATCH', `/v1/notes/${encodeURIComponent(noteId)}`, 10_000, input)
  }

  downloadMaterial(materialId: string, waitTimeoutMs = 45_000) {
    return this.call<AgentBridgeDownloadResult>(
      'POST',
      `/v1/materials/${encodeURIComponent(materialId)}/download`,
      waitTimeoutMs + 5000,
      { waitTimeoutMs }
    )
  }

  downloadTaskAttachment(taskId: string, attachmentIndex: number, waitTimeoutMs = 45_000) {
    return this.call<AgentBridgeDownloadResult>(
      'POST',
      `/v1/tasks/${encodeURIComponent(taskId)}/attachments/${attachmentIndex}/download`,
      waitTimeoutMs + 5000,
      { waitTimeoutMs }
    )
  }
}
