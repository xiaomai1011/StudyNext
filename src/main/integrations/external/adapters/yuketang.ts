import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { EXTERNAL_CONNECTOR_MANIFESTS, YUKETANG_PRESETS } from '@shared/platform-connector'
import type { YuketangPresetId } from '@shared/platform-connector'
import { UserFacingError } from '../../../lib/errors'
import type {
  ExternalSyncPayload,
  ExternalSyncTaskInput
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
const ALLOWED_PATHS =
  '/v2/api/web/courses/list /mooc-api/v1/lms/user/user-courses/ /v2/api/web/logs/learn/ /c27/online_courseware/ /v2/api/web/userinfo'.split(
    ' '
  )
type Bag = Record<string, unknown>
const bag = (value: unknown): Bag =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Bag) : {}
const str = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : ''
const hashId = (parts: string[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24)
function pathAllowed(pathname: string): boolean {
  return ALLOWED_PATHS.some((allowed) =>
    allowed.endsWith('/')
      ? pathname.startsWith(allowed)
      : pathname === allowed || pathname.startsWith(`${allowed}/`)
  )
}
function resolveBase(config: ExternalAdapterConfig): string {
  const presetId = config.presetId?.trim() ?? ''
  const preset =
    presetId && Object.hasOwn(YUKETANG_PRESETS, presetId)
      ? YUKETANG_PRESETS[presetId as YuketangPresetId]
      : null
  const raw = preset && preset.id !== 'custom' ? preset.baseUrl : (config.baseUrl?.trim() ?? '')
  const url = externalUrl(raw)
  if (!url || url.protocol !== 'https:') {
    throw new UserFacingError(
      'CONNECTOR_INVALID_URL',
      '请输入有效的 HTTPS 雨课堂地址（拒绝 HTTP 与链路本地地址）。'
    )
  }
  const path = url.pathname.replace(/\/+$/, '')
  return path ? `${url.origin}${path}` : url.origin
}
function isAllowedOrigin(urlRaw: URL | string, config?: ExternalAdapterConfig): boolean {
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.protocol !== 'https:') return false
  let base: URL
  try {
    base = new URL(resolveBase(config ?? {}))
  } catch {
    return false
  }
  return parsed.origin === base.origin && !parsed.username && !parsed.password
}
function isReadOnlyRequest(
  urlRaw: URL | string,
  init: ExternalHttpInit | undefined,
  config?: ExternalAdapterConfig
): boolean {
  if (!isGetOnly(init)) return false
  if (!isAllowedOrigin(urlRaw, config)) return false
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.hash) return false
  return pathAllowed(parsed.pathname)
}
function authLabel(data: unknown): string | null {
  const queue: unknown[] = [data]
  for (let depth = 0; depth < 3 && queue.length > 0; depth += 1) {
    const current = bag(queue.shift())
    const keys = 'name nickname nickName userName username realName displayName loginName'.split(
      ' '
    )
    for (const key of keys) {
      const value = str(current[key])
      if (value) return value
    }
    for (const key of ['data', 'result', 'user', 'userInfo', 'profile']) {
      if (current[key]) queue.push(current[key])
    }
    if (Array.isArray(current.list) && current.list[0]) queue.push(current.list[0])
  }
  return null
}
function checkAuthJson(text: string): unknown {
  const parsed = parseExternalJson(text)
  const root = bag(parsed)
  const nested = bag(root.data)
  const authFailure =
    root.errcode === 50000 ||
    root.errcode === '50000' ||
    root.success === false ||
    nested.errcode === 50000 ||
    nested.success === false
  if (authFailure) throw new ExternalAuthExpiredError('雨课堂登录状态已失效，请重新登录。')
  return parsed
}
function extractList(value: unknown, keys: string[]): unknown[] {
  if (Array.isArray(value)) return value
  const obj = bag(value)
  for (const key of keys) if (Array.isArray(obj[key])) return obj[key] as unknown[]
  if (obj.data !== undefined) return extractList(obj.data, keys)
  if (obj.result !== undefined) return extractList(obj.result, keys)
  return []
}
async function request(
  ctx: ExternalPullContext,
  url: string,
  headers: Record<string, string> = {}
): Promise<ExternalHttpResponse> {
  ctx.signal?.throwIfAborted?.()
  const token = ctx.apiToken?.trim()
  const init: ExternalHttpInit = {
    method: 'GET',
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    ...(ctx.signal ? { signal: ctx.signal } : {})
  }
  if (!isReadOnlyRequest(url, init, ctx)) throw new Error('雨课堂只读请求被拒绝')
  const response = await ctx.fetcher(url, init)
  ctx.signal?.throwIfAborted?.()
  assertExternalAuth(response.status, response.url || url, response.text)
  if (response.status >= 200 && response.status < 300) checkAuthJson(response.text)
  return response
}
function mapLog(
  ctx: ExternalPullContext,
  payload: ExternalSyncPayload,
  course: { externalId: string; name: string },
  entryRaw: unknown
): void {
  const entry = bag(entryRaw)
  const nested = bag(entry.leaf)
  const item = Object.keys(nested).length > 0 ? { ...nested, ...entry } : entry
  const title =
    str(item.title ?? item.name ?? item.leaf_title ?? item.content_title ?? item.description) ||
    '未命名内容'
  const rawType = str(
    item.type ?? item.kind ?? item.category ?? item.log_type ?? item.leaf_type ?? item.activity_type
  )
  const hint = `${rawType} ${title}`.toLowerCase()
  const id =
    str(item.id ?? item.log_id ?? item.leaf_id ?? item.external_id) ||
    hashId([course.externalId, rawType, title, str(item.start_time)])
  const due = externalTimestamp(
    item.deadline ??
      item.ddl ??
      item.due_at ??
      item.dueAt ??
      item.dead_time ??
      item.expire_time ??
      item.finish_time ??
      item.end_time ??
      item.endTime
  )
  const url =
    str(item.url ?? item.link ?? item.detail_url ?? item.play_url ?? item.tiny_url) || null
  const nowIso = ctx.nowIso ?? new Date().toISOString()
  if (/exam|考试|测验|quiz|测试|试卷/.test(hint)) {
    const start =
      externalTimestamp(item.start_time ?? item.startTime ?? item.begin_time) ?? due ?? null
    payload.exams.push({
      externalId: `${course.externalId}:exam:${id}`,
      courseExternalId: course.externalId,
      courseName: course.name,
      title,
      startAt: start,
      endAt: due ?? start,
      sourceUrl: url,
      examStatus: str(item.status ?? item.exam_status),
      answerStatus: '',
      mode: str(item.mode ?? item.exam_mode) || null,
      listUrl: null
    })
    return
  }
  if (/notice|通知|公告|announcement/.test(hint)) {
    payload.notices.push({
      externalId: `${course.externalId}:notice:${id}`,
      courseExternalId: course.externalId,
      courseName: course.name,
      title,
      body: str(item.content ?? item.body ?? item.description ?? ''),
      category: 'course',
      sender: str(item.sender ?? item.publisher ?? item.teacher_name) || null,
      publishedAt:
        externalTimestamp(
          item.publish_time ?? item.published_at ?? item.create_time ?? item.time
        ) ?? nowIso,
      url
    })
    return
  }
  if (/courseware|课件|ppt|slide|material|resource|资料|板书|回放/.test(hint)) {
    payload.materials.push({
      courseExternalId: course.externalId,
      externalId: `${course.externalId}:material:${id}`,
      name: title,
      kind: url ? 'link' : 'file',
      fileType: str(item.file_type ?? item.fileType ?? item.ext) || null,
      url,
      sourceUrl: url ?? str(item.source_url) ?? null
    })
    return
  }
  if (/homework|作业|assignment|exercise|习题|实验|讨论/.test(hint) || due) {
    const task: ExternalSyncTaskInput = {
      externalId: `${course.externalId}:task:${id}`,
      courseExternalId: course.externalId,
      courseName: course.name,
      title,
      description: str(item.description ?? item.content ?? ''),
      kind: /exam|考试|测验|quiz|测试/.test(hint) ? 'exam' : 'homework',
      dueAt: due ?? UNKNOWN_DUE_AT,
      sourceUrl: url
    }
    payload.tasks.push(task)
  }
}
async function probeSession(ctx: ExternalPullContext) {
  const base = resolveBase(ctx)
  let response = await request(ctx, `${base}/v2/api/web/userinfo`)
  if ([404, 405, 501].includes(response.status)) {
    response = await request(ctx, `${base}/v2/api/web/courses/list?identity=2`)
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`雨课堂会话校验失败（HTTP ${response.status}）`)
  }
  const parsed = checkAuthJson(response.text)
  return { authenticated: true as const, accountLabel: authLabel(parsed) }
}
async function pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload> {
  const base = resolveBase(ctx)
  const response = await request(ctx, `${base}/v2/api/web/courses/list?identity=2`)
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`读取雨课堂课程列表失败（HTTP ${response.status}）`)
  }
  const parsed = checkAuthJson(response.text)
  const rawCourses = extractList(parsed, ['list', 'courses', 'courseList', 'items'])
  const payload: ExternalSyncPayload = {
    accountLabel: authLabel(parsed),
    courses: [],
    tasks: [],
    exams: [],
    notices: [],
    materials: [],
    warnings: []
  }
  const seen = new Set<string>()
  const delayMs = ctx.delayMs ?? 250
  let requested = false
  for (let index = 0; index < rawCourses.length; index += 1) {
    const raw = bag(rawCourses[index])
    const nestedCourse = bag(raw.course)
    const teacher = bag(raw.teacher)
    const classroomId = str(raw.classroom_id ?? raw.classroomId ?? raw.classId ?? raw.id)
    const courseId = str(
      raw.course_id ?? raw.courseId ?? nestedCourse.id ?? nestedCourse.course_id ?? classroomId
    )
    const name =
      str(raw.name ?? raw.course_name ?? nestedCourse.name ?? nestedCourse.title ?? raw.title) ||
      '未命名课程'
    const teacherName =
      str(teacher.name ?? raw.teacher_name ?? raw.teacherName ?? raw.teacher) || '未知教师'
    const externalId = courseId || classroomId || hashId([name, teacherName])
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const course = { externalId, name, teacher: teacherName }
    payload.courses.push({
      externalId,
      name,
      teacher: teacherName,
      sourceUrl: null,
      clazzId: classroomId || null,
      className: str(raw.class_name ?? raw.className) || null,
      code: courseId
    })
    ctx.onProgress?.({
      message: `正在同步雨课堂课程「${name}」…`,
      current: index + 1,
      total: rawCourses.length
    })
    const logsUrl = `${base}/v2/api/web/logs/learn/${encodeURIComponent(classroomId || courseId || externalId)}?course_id=${encodeURIComponent(courseId || externalId)}&classroom_id=${encodeURIComponent(classroomId || externalId)}`
    try {
      if (requested && delayMs > 0)
        await delay(delayMs, undefined, ctx.signal ? { signal: ctx.signal } : undefined)
      requested = true
      const logResponse = await request(ctx, logsUrl)
      if (logResponse.status === 404) continue
      if (logResponse.status < 200 || logResponse.status >= 300) {
        throw new Error(`HTTP ${logResponse.status}`)
      }
      const logs = extractList(parseExternalJson(logResponse.text), [
        'logs',
        'list',
        'items',
        'records'
      ])
      for (const entry of logs) mapLog(ctx, payload, course, entry)
    } catch (error) {
      if (error instanceof ExternalAuthExpiredError) throw error
      if (ctx.signal?.aborted) throw error
      payload.warnings?.push(
        `读取雨课堂课程「${name}」日志失败：${error instanceof Error ? error.message : '未知错误'}`
      )
    }
  }
  return payload
}
export const yuketangAdapter: ExternalPlatformAdapter = {
  id: 'yuketang',
  manifest: EXTERNAL_CONNECTOR_MANIFESTS.yuketang,
  resolveBaseUrl: resolveBase,
  resolveLoginUrl: (config) => `${resolveBase(config)}/login`,
  isAllowedOrigin,
  isReadOnlyRequest,
  probeSession,
  pullAll
}
