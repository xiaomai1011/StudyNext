import { setTimeout as delay } from 'node:timers/promises'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { EXTERNAL_CONNECTOR_MANIFESTS } from '@shared/platform-connector'
import type { PlatformStatusKind } from '@shared/types'
import { UserFacingError } from '../../../lib/errors'
import type {
  ExternalSyncExamInput,
  ExternalSyncPayload
} from '../../../storage/domain/external-connectors'
import {
  assertExternalAuth,
  ExternalAuthExpiredError,
  externalTimestamp,
  externalUrl,
  isGetOnly,
  parseExternalJson,
  type ExternalAdapterConfig,
  type ExternalHttpInit,
  type ExternalHttpResponse,
  type ExternalPlatformAdapter,
  type ExternalPullContext
} from '../types'
const bag = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
const isOk = (status: number): boolean => status >= 200 && status < 300
const CANVAS_PATH =
  /^\/api\/v1\/(?:users\/self|courses|courses\/[A-Za-z0-9_-]+\/assignments|announcements|calendar_events)\/?$/
function resolveBase(config: ExternalAdapterConfig): string {
  const url = externalUrl(config.baseUrl?.trim() ?? '')
  if (!url || url.protocol !== 'https:')
    throw new UserFacingError('CONNECTOR_INVALID_URL', '请输入有效的 HTTPS Canvas LMS 地址。')
  return url.origin
}
function baseUrlOf(config?: ExternalAdapterConfig): URL | null {
  try {
    return new URL(resolveBase(config ?? {}))
  } catch {
    return null
  }
}
function isAllowedOrigin(urlRaw: URL | string, config?: ExternalAdapterConfig): boolean {
  const parsed = externalUrl(urlRaw)
  const base = baseUrlOf(config)
  if (!parsed || !base || parsed.protocol !== 'https:') return false
  return parsed.origin === base.origin && !parsed.username && !parsed.password
}
function isReadOnlyRequest(
  urlRaw: URL | string,
  init: ExternalHttpInit | undefined,
  config?: ExternalAdapterConfig
): boolean {
  if (!isGetOnly(init) || !isAllowedOrigin(urlRaw, config)) return false
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.hash) return false
  return CANVAS_PATH.test(parsed.pathname)
}
type AuthCtx = Pick<ExternalPullContext, 'apiToken' | 'fetcher' | 'signal' | 'baseUrl'>
async function request(ctx: AuthCtx, url: string): Promise<ExternalHttpResponse> {
  ctx.signal?.throwIfAborted?.()
  const token = ctx.apiToken?.trim() ?? ''
  if (/[\r\n]/.test(token)) throw new Error('Canvas API Token 格式无效')
  const init: ExternalHttpInit = {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(ctx.signal ? { signal: ctx.signal } : {})
  }
  if (!isReadOnlyRequest(url, init, { baseUrl: ctx.baseUrl }))
    throw new Error('Canvas 只读请求被拒绝')
  const response = await ctx.fetcher(url, init)
  ctx.signal?.throwIfAborted?.()
  assertExternalAuth(
    response.status,
    response.url || url,
    response.text,
    'Canvas 会话已失效，请重新登录或更新 API Token。'
  )
  return response
}
function parseArray(text: string): unknown[] {
  const parsed = parseExternalJson(text)
  if (Array.isArray(parsed)) return parsed
  const obj = bag(parsed)
  for (const key of ['items', 'courses', 'assignments', 'announcements', 'events', 'list']) {
    if (Array.isArray(obj[key])) return obj[key] as unknown[]
  }
  return []
}
async function getArray(ctx: AuthCtx, url: string): Promise<unknown[]> {
  const response = await request(ctx, url)
  if ([404, 405, 501].includes(response.status)) return []
  if (!isOk(response.status)) throw new Error(`Canvas 请求失败（HTTP ${response.status}）`)
  return parseArray(response.text)
}
function canvasStatus(raw: string): PlatformStatusKind {
  const value = raw.trim().toLowerCase()
  if (value === 'submitted') return 'submitted'
  if (value === 'pending_review') return 'pending_review'
  if (value === 'graded') return 'reviewed'
  if (value === 'complete' || value === 'excused') return 'done'
  if (value === 'unsubmitted') return 'not_submitted'
  return 'unknown'
}
function terminal(kind: PlatformStatusKind): boolean {
  return kind === 'submitted' || kind === 'pending_review' || kind === 'reviewed' || kind === 'done'
}
async function probeSession(ctx: ExternalPullContext) {
  ctx = { ...ctx, baseUrl: resolveBase(ctx) }
  const response = await request(ctx, `${ctx.baseUrl}/api/v1/users/self`)
  if (!isOk(response.status)) throw new Error(`Canvas 会话校验失败（HTTP ${response.status}）`)
  const user = bag(parseExternalJson(response.text))
  const label = str(user.name ?? user.short_name ?? user.login_id) || null
  return { authenticated: true as const, accountLabel: label }
}
async function fetchCourses(ctx: ExternalPullContext): Promise<Record<string, unknown>[]> {
  const list: Record<string, unknown>[] = []
  for (let page = 1; page <= 3; page += 1) {
    const response = await request(
      ctx,
      `${ctx.baseUrl}/api/v1/courses?enrollment_state=active&per_page=50&page=${page}`
    )
    if (page > 1 && [404, 405, 501].includes(response.status)) break
    if (!isOk(response.status))
      throw new Error(`读取 Canvas 课程列表失败（HTTP ${response.status}）`)
    const pageItems = parseArray(response.text)
      .map(bag)
      .filter((item) => {
        const state = str(item.workflow_state)
        return !state || state === 'available' || state === 'active'
      })
    list.push(...pageItems)
    if (pageItems.length < 50) break
  }
  return list
}
async function pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload> {
  ctx = { ...ctx, baseUrl: resolveBase(ctx) }
  const nowIso = ctx.nowIso ?? new Date().toISOString()
  const delayMs = ctx.delayMs ?? 150
  const payload: ExternalSyncPayload = {
    accountLabel: null,
    courses: [],
    tasks: [],
    exams: [],
    notices: [],
    materials: [],
    warnings: []
  }
  const rawCourses = await fetchCourses(ctx)
  const courseById = new Map<string, { name: string; externalId: string }>()
  const seenTasks = new Set<string>()
  const seenEvents = new Set<string>()
  for (const item of rawCourses) {
    const id = str(item.id)
    if (!id) continue
    const name = str(item.name ?? item.course_code) || '未命名课程'
    const teachers = Array.isArray(item.teachers) ? item.teachers.map(bag) : []
    const teacher = str(teachers[0]?.display_name ?? item.teacher_name) || '未知教师'
    const externalId = `canvas-course:${id}`
    payload.courses.push({
      externalId,
      name,
      teacher,
      code: str(item.course_code),
      sourceUrl: str(item.html_url) || `${ctx.baseUrl}/courses/${id}`
    })
    courseById.set(id, { name, externalId })
  }
  let requested = false
  for (let index = 0; index < courseById.size; index += 1) {
    const entry = [...courseById.entries()][index]
    if (!entry) continue
    const [courseId, course] = entry
    ctx.onProgress?.({
      message: `正在同步 Canvas 课程「${course.name}」…`,
      current: index + 1,
      total: courseById.size
    })
    try {
      const wait = async () => {
        if (requested && delayMs > 0)
          await delay(delayMs, undefined, ctx.signal ? { signal: ctx.signal } : undefined)
        requested = true
      }
      await wait()
      const assignments = await getArray(
        ctx,
        `${ctx.baseUrl}/api/v1/courses/${courseId}/assignments?per_page=50`
      )
      for (const raw of assignments) {
        const item = bag(raw)
        const aid = str(item.id)
        if (!aid) continue
        const externalId = `canvas-assignment:${aid}`
        if (seenTasks.has(externalId)) continue
        seenTasks.add(externalId)
        const submission = bag(item.submission)
        const workflow = str(submission.workflow_state ?? item.submission_workflow_state)
        const statusKind = canvasStatus(workflow)
        payload.tasks.push({
          externalId,
          courseExternalId: course.externalId,
          courseName: course.name,
          title: str(item.name ?? item.title) || '未命名作业',
          description: str(item.description),
          kind: item.is_quiz_assignment === true ? 'exam' : 'homework',
          dueAt: externalTimestamp(item.due_at ?? item.dueAt) ?? UNKNOWN_DUE_AT,
          sourceUrl: str(item.html_url) || `${ctx.baseUrl}/courses/${courseId}/assignments/${aid}`,
          platformStatus: workflow || null,
          platformStatusKind: statusKind,
          status: terminal(statusKind) ? 'done' : 'todo',
          score: submission.score != null ? String(submission.score) : null,
          fullScore: item.points_possible != null ? String(item.points_possible) : null
        })
      }
      await wait()
      const announcements = await getArray(
        ctx,
        `${ctx.baseUrl}/api/v1/announcements?context_codes[]=course_${encodeURIComponent(courseId)}&per_page=50`
      )
      for (const raw of announcements) {
        const item = bag(raw)
        const id = str(item.id)
        if (!id || payload.notices.some((n) => n.externalId === `canvas-announcement:${id}`))
          continue
        const author = bag(item.author)
        payload.notices.push({
          externalId: `canvas-announcement:${id}`,
          courseExternalId: course.externalId,
          courseName: course.name,
          title: str(item.title) || '未命名公告',
          body: str(item.message ?? item.body),
          category: 'course',
          sender: str(author.display_name ?? item.author_name) || null,
          publishedAt: externalTimestamp(item.posted_at ?? item.created_at) ?? nowIso,
          url: str(item.html_url) || null
        })
      }
      await wait()
      const events = await getArray(
        ctx,
        `${ctx.baseUrl}/api/v1/calendar_events?context_codes[]=course_${encodeURIComponent(courseId)}&per_page=50`
      )
      for (const raw of events) {
        const item = bag(raw)
        const id = str(item.id)
        if (!id || seenEvents.has(id)) continue
        seenEvents.add(id)
        const title = str(item.title ?? item.name) || '未命名日程'
        const description = str(item.description)
        const start = externalTimestamp(item.start_at ?? item.startAt)
        const end = externalTimestamp(item.end_at ?? item.endAt)
        const url = str(item.html_url) || null
        const hint = `${title} ${description} ${str(item.type)}`.toLowerCase()
        if (/exam|考试|测验|quiz|midterm|final|测试/.test(hint) || item.type === 'exam') {
          const exam: ExternalSyncExamInput = {
            externalId: `canvas-event:${id}`,
            courseExternalId: course.externalId,
            courseName: course.name,
            title,
            startAt: start,
            endAt: end,
            sourceUrl: url,
            examStatus: str(item.type) || 'scheduled',
            answerStatus: '',
            mode: str(item.mode) || null,
            listUrl: null
          }
          payload.exams.push(exam)
        } else {
          payload.tasks.push({
            externalId: `canvas-event:${id}`,
            courseExternalId: course.externalId,
            courseName: course.name,
            title,
            description,
            kind: 'activity',
            dueAt: end ?? start ?? UNKNOWN_DUE_AT,
            sourceUrl: url
          })
        }
      }
    } catch (error) {
      if (error instanceof ExternalAuthExpiredError) throw error
      if (ctx.signal?.aborted) throw error
      payload.warnings?.push(
        `读取 Canvas 课程「${course.name}」失败：${error instanceof Error ? error.message : '未知错误'}`
      )
    }
  }
  return payload
}
export const canvasAdapter: ExternalPlatformAdapter = {
  id: 'canvas',
  manifest: EXTERNAL_CONNECTOR_MANIFESTS.canvas,
  resolveBaseUrl: resolveBase,
  resolveLoginUrl: (config) => `${resolveBase(config)}/login`,
  isAllowedOrigin,
  isReadOnlyRequest,
  probeSession,
  pullAll
}
