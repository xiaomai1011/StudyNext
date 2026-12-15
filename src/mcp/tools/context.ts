import { z } from 'zod'
import { dueBucket, isDueAtUnknown } from '@shared/domain'
import { isTaskActionable, isTaskClosedOrArchived } from '@shared/task-state'
import { formatLocalDateKey } from '@shared/today-schedule'
import type { Course, CourseActivityDto, CourseActivityHealthDto, Task } from '@shared/types'
import type { MaterialTextCache, MaterialTextSearch } from '../../main/storage/domain/material-text'
import {
  AgentBridgeClient,
  type BridgeConnection,
  type BridgeFailure,
  type BridgeResult
} from '../bridge-client'
import {
  byIdOrQuery,
  courseName,
  courseRef,
  includesText,
  matchesCourse,
  visibleSnapshot,
  type SourceFilter,
  type VisibleSnapshot
} from '../records'
import {
  EMPTY_SESSION,
  EMPTY_UNIPUS_SESSION,
  readActivitySnapshot,
  readMaterialText,
  readMaterialTextCaches,
  readMaterialTextSearch,
  readWorkspaceAcademicSummary,
  readWorkspaceSessions,
  readWorkspaceSnapshot,
  type WorkspaceSnapshot
} from '../reader'
import { bridgeMatchesWorkspace, buildFreshness, type Freshness } from '../sanitize'
import { resolveWorkspace, type ResolvedWorkspace } from '../workspace'
import type { taskScope } from './schemas'

export const OFFLINE_REFRESH =
  'StudyNext 桌面端当前未运行，无法主动刷新平台数据。请打开 StudyNext 后重试，或直接查询本地缓存。'
export const LOGIN_REQUIRED = '学习通登录会话已过期或未登录，请在 StudyNext 内重新登录后再刷新。'
export const UNIPUS_LOGIN_REQUIRED = 'U校园登录会话已过期或未登录，请在 StudyNext 内登录后再刷新。'
export const WORKSPACE_MISMATCH = '桌面端与当前查询工作区不一致，实时操作不可用。'

export interface ToolOptions {
  dataDir: string
  now?: () => Date
}

export interface ToolContext {
  now: Date
  snapshot(source?: SourceFilter): VisibleSnapshot
  academicSummary(): ReturnType<typeof readWorkspaceAcademicSummary>
  sessions(): Pick<WorkspaceSnapshot, 'session' | 'unipusSession'>
  activities(
    query: string | undefined,
    excludeIgnored: boolean,
    source?: SourceFilter
  ): ReturnType<typeof readActivitySnapshot>
  materialText(
    materialId: string,
    pageStart: number,
    pageEnd: number
  ): ReturnType<typeof readMaterialText>
  materialTextCaches(): MaterialTextCache[]
  searchMaterialText(options: MaterialTextSearch): ReturnType<typeof readMaterialTextSearch>
  connection(): Promise<BridgeConnection>
  live<T>(
    operation: (client: AgentBridgeClient) => Promise<BridgeResult<T>>
  ): Promise<BridgeResult<T>>
  warn(message: string): void
  freshness(): Promise<Freshness>
}

export function createContext(
  options: ToolOptions,
  demo: boolean,
  signal?: AbortSignal
): ToolContext {
  const now = options.now?.() ?? new Date()
  const workspace = resolveWorkspace(options.dataDir)
  const client = new AgentBridgeClient(workspace.dataDir, workspace, signal)
  let cached: WorkspaceSnapshot | undefined
  const views = new Map<SourceFilter, VisibleSnapshot>()
  let health: Promise<BridgeConnection> | undefined
  const warnings = new Set<string>()
  const connection = (): Promise<BridgeConnection> => (health ??= client.checkHealth())
  const checkWorkspace = (): void => {
    signal?.throwIfAborted()
    const current = resolveWorkspace(options.dataDir)
    if (
      current.workspaceId !== workspace.workspaceId ||
      current.dbPath !== workspace.dbPath ||
      current.workspaceMode !== workspace.workspaceMode
    ) {
      throw new ToolError('WORKSPACE_CHANGED', 'StudyNext 工作区已切换，请重新查询。')
    }
    workspace.exists = current.exists
  }
  const sessions = () => {
    checkWorkspace()
    return cached ?? readWorkspaceSessions(workspace)
  }
  return {
    now,
    snapshot(source = 'all') {
      checkWorkspace()
      const existing = views.get(source)
      if (existing) return existing
      const view = visibleSnapshot((cached ??= readWorkspaceSnapshot(workspace)), demo, source)
      views.set(source, view)
      return view
    },
    sessions,
    academicSummary() {
      checkWorkspace()
      return readWorkspaceAcademicSummary(workspace)
    },
    activities(query, excludeIgnored, source = 'all') {
      checkWorkspace()
      return readActivitySnapshot(
        workspace,
        (name, course) =>
          source !== 'unipus' &&
          (demo || course?.source !== 'demo') &&
          (!query || (course ? matchesCourse(course, query) : includesText(query, name))),
        excludeIgnored
      )
    },
    materialText(materialId, pageStart, pageEnd) {
      checkWorkspace()
      return readMaterialText(workspace, materialId, pageStart, pageEnd)
    },
    materialTextCaches() {
      checkWorkspace()
      return readMaterialTextCaches(workspace)
    },
    searchMaterialText(options) {
      checkWorkspace()
      return readMaterialTextSearch(workspace, options)
    },
    connection,
    async live(operation) {
      checkWorkspace()
      const before = await connection()
      if (!before.connected) return { ok: false, status: null, errorCode: 'BRIDGE_OFFLINE' }
      if (!bridgeMatchesWorkspace(before, workspace)) {
        return { ok: false, status: null, errorCode: 'BRIDGE_WORKSPACE_MISMATCH' }
      }
      checkWorkspace()
      const result = await operation(client)
      checkWorkspace()
      cached = undefined
      views.clear()
      health = undefined
      return result
    },
    warn(message) {
      warnings.add(message)
    },
    async freshness() {
      const current = await connection()
      checkWorkspace()
      let statuses = { session: EMPTY_SESSION, unipusSession: EMPTY_UNIPUS_SESSION }
      try {
        statuses = sessions()
      } catch {
        warnings.add('无法读取本地同步状态。')
      }
      return buildFreshness(
        workspace,
        statuses.session,
        statuses.unipusSession,
        current,
        options.now?.() ?? new Date(),
        [...warnings]
      )
    }
  }
}

export function unavailableFreshness(options: ToolOptions): Freshness {
  let workspace: ResolvedWorkspace
  try {
    workspace = resolveWorkspace(options.dataDir)
  } catch {
    workspace = {
      dataDir: options.dataDir,
      dbPath: '',
      workspaceId: 'unknown',
      workspaceMode: 'local',
      displayName: null,
      school: null,
      exists: false
    }
  }
  return buildFreshness(
    workspace,
    EMPTY_SESSION,
    EMPTY_UNIPUS_SESSION,
    { connected: false, reason: 'WORKSPACE_UNAVAILABLE' },
    options.now?.() ?? new Date(),
    ['当前工作区状态无法确认。']
  )
}

export function needsLogin(error: BridgeFailure): boolean {
  return error.status === 403 && error.errorCode === 'CHAOXING_NOT_AUTHENTICATED'
}

export function bridgeOffline(error: BridgeFailure): boolean {
  return [
    'BRIDGE_OFFLINE',
    'ENOENT',
    'ECONNREFUSED',
    'BRIDGE_INVALID_DISCOVERY',
    'UNAUTHORIZED'
  ].includes(error.errorCode)
}

export function reportBridgeFailure(context: ToolContext, error: BridgeFailure): string {
  const message = needsLogin(error)
    ? LOGIN_REQUIRED
    : error.errorCode === 'BRIDGE_WORKSPACE_MISMATCH'
      ? WORKSPACE_MISMATCH
      : bridgeOffline(error)
        ? OFFLINE_REFRESH
        : `StudyNext 桌面端操作未完成（${error.errorCode}）。`
  context.warn(message)
  return message
}

export function referenceTime(dateKey: string | undefined, now: Date): Date {
  return !dateKey || dateKey === formatLocalDateKey(now) ? now : new Date(`${dateKey}T00:00:00`)
}

export function taskLabels(data: VisibleSnapshot, task: Task): string[] {
  const course = courseName(data, task.courseId)
  return course
    ? [task.title, course, `${course} ${task.title}`, `${task.title} ${course}`]
    : [task.title]
}

export function courseMatches(
  data: VisibleSnapshot,
  id: string | undefined,
  query: string | undefined
): Course[] {
  return byIdOrQuery(data.courses, id, query, (course) => [
    course.name,
    course.teacher,
    course.className
  ])
}

export function unmatched<T>(candidates: T[]) {
  return { matched: false, ambiguous: candidates.length > 1, candidates }
}

export function matchesTaskScope(task: Task, scope: z.infer<typeof taskScope>, now: Date): boolean {
  switch (scope) {
    case 'all':
      return true
    case 'actionable':
      return isTaskActionable(task)
    case 'overdue':
      return isTaskActionable(task) && dueBucket(task, now) === 'overdue'
    case 'upcoming':
      return (
        isTaskActionable(task) && !isDueAtUnknown(task.dueAt) && dueBucket(task, now) !== 'overdue'
      )
    case 'submitted':
      return task.platformStatusKind === 'submitted'
    case 'reviewed':
      return task.platformStatusKind === 'reviewed'
    case 'archived':
      return isTaskClosedOrArchived(task)
  }
}

export function activityInfo(activity: CourseActivityDto) {
  const {
    id,
    courseKey,
    title,
    courseName,
    kind,
    status,
    participation,
    participationLabel,
    requirements,
    startAt,
    endAt,
    completedAt,
    source,
    sourceUrl
  } = activity
  return {
    id,
    courseKey,
    title,
    courseName,
    kind,
    status,
    participation,
    participationLabel,
    requirements,
    startAt,
    endAt,
    completedAt,
    source,
    sourceUrl
  }
}

export function isOngoing(activity: CourseActivityDto): boolean {
  return activity.status === 'active' && activity.participation !== 'completed'
}

export function activityScanNeedsLogin(
  scans: ReturnType<typeof readActivitySnapshot>['activityScans']
): boolean {
  return scans.some(
    (scan) =>
      scan.status === 'unavailable' && /未登录学习通|登录状态已失效/.test(scan.message ?? '')
  )
}

export function reportActivityHealth(context: ToolContext, health: CourseActivityHealthDto): void {
  if (health.hasIncompleteScans) context.warn('部分课程活动尚未成功扫描，请查看活动扫描状态。')
}

export type ToolHandler<A extends object, R extends object> = (
  args: A,
  context: ToolContext
) => R | Promise<R>

export type ToolDefinition = ReturnType<typeof defineTool>['definition']

export function defineTool<A extends object, R extends object>(
  name: string,
  description: string,
  schema: z.ZodType<A>,
  handler: ToolHandler<A, R>,
  conditions: Record<string, unknown> = {},
  includeFreshness = true
) {
  const { $schema: _schemaVersion, ...jsonSchema } = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-07'
  })
  return {
    definition: { name, description, inputSchema: { ...jsonSchema, ...conditions } },
    async call(input: unknown, makeContext: (demo: boolean) => ToolContext) {
      const args = schema.safeParse(input === undefined ? {} : input)
      if (!args.success) {
        throw new ToolError(
          'INVALID_ARGUMENTS',
          'Invalid tool arguments.',
          args.error.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            code: issue.code,
            ...(issue.code === 'custom' ? { message: issue.message } : {})
          }))
        )
      }
      const context = makeContext('includeDemo' in args.data && args.data.includeDemo === true)
      const result = await handler(args.data, context)
      return includeFreshness ? { ...result, freshness: await context.freshness() } : result
    }
  }
}

export function resolveTargetCourse(data: VisibleSnapshot, id?: string, query?: string) {
  const candidates = query
    ? data.courses.filter((course) => matchesCourse(course, query))
    : data.courses.filter((course) => course.id === id)
  if (id === undefined && query === undefined) return { id: undefined }
  if (candidates.length === 1 && (!id || candidates[0]?.id === id)) return { id: candidates[0]?.id }
  return {
    error: {
      status: candidates.length > 1 ? 'ambiguous' : 'not_found',
      ...unmatched((candidates.length > 1 ? candidates : []).map(courseRef))
    }
  }
}

export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly issues?: unknown
  ) {
    super(message)
  }
}
