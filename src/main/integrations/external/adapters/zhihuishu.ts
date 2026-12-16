import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { EXTERNAL_CONNECTOR_MANIFESTS } from '@shared/platform-connector'
import { UserFacingError } from '../../../lib/errors'
import type { ExternalSyncPayload } from '../../../storage/domain/external-connectors'
import {
  assertExternalAuth,
  ExternalAuthExpiredError,
  externalTimestamp,
  externalUrl,
  isGetOnly,
  looksLikeRiskControl,
  parseExternalJson,
  type ExternalAdapterConfig,
  type ExternalHttpInit,
  type ExternalHttpResponse,
  type ExternalPlatformAdapter,
  type ExternalPullContext
} from '../types'
const DEFAULT_BASE = 'https://onlineweb.zhihuishu.com'
const API_HOSTS = new Set([
  'onlineservice-api.zhihuishu.com',
  'studyservice.zhihuishu.com',
  'onlineweb.zhihuishu.com'
])
const ALLOWED_PATH = /(?:course|meeting|exam|quiz|test|deadline|ddl|task|homework|assignment)/i
const FORBIDDEN_PATH =
  /(?:video|play|heartbeat|heart-beat|progress|studytime|study_time|studyduration|watch|click|danmaku|bullet|answer|submit|save|report|autoplay|speed|learn_time)/i
const bag = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
const hashId = (parts: string[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24)
const isOk = (status: number): boolean => status >= 200 && status < 300
const warn = (p: ExternalSyncPayload, m: string): void => void p.warnings?.push(m)
function isZhihuishuHost(hostname: string): boolean {
  return hostname === 'zhihuishu.com' || hostname.endsWith('.zhihuishu.com')
}
function resolveBase(config: ExternalAdapterConfig): string {
  const raw = config.baseUrl?.trim() || DEFAULT_BASE
  const url = externalUrl(raw)
  if (!url || url.protocol !== 'https:' || !API_HOSTS.has(url.hostname))
    throw new UserFacingError('CONNECTOR_INVALID_URL', '请输入有效的 HTTPS 智慧树地址')
  return url.origin
}
function isAllowedOrigin(urlRaw: URL | string): boolean {
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.protocol !== 'https:' || !isZhihuishuHost(parsed.hostname)) return false
  return !parsed.username && !parsed.password
}
function isReadOnlyRequest(urlRaw: URL | string, init: ExternalHttpInit | undefined): boolean {
  if (!isGetOnly(init) || !isAllowedOrigin(urlRaw)) return false
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.hash || !API_HOSTS.has(parsed.hostname)) return false
  if (FORBIDDEN_PATH.test(parsed.pathname)) return false
  return ALLOWED_PATH.test(parsed.pathname)
}
function checkRiskJson(text: string): unknown {
  const parsed = parseExternalJson(text)
  const root = bag(parsed)
  const nested = bag(root.data)
  const code = str(root.code ?? root.status ?? nested.code)
  const message = str(root.msg ?? root.message ?? root.error ?? nested.msg)
  if (code === '401' || code === '403' || /登录|失效|未授权/.test(message))
    throw new ExternalAuthExpiredError('智慧树登录状态已失效，请重新登录。')
  if (root.success === false && /验证|风控|频繁|异常/.test(message))
    throw new ExternalAuthExpiredError('智慧树触发了安全验证，请人工打开官网确认状态。')
  return parsed
}
function request(ctx: ExternalPullContext, url: string): Promise<ExternalHttpResponse> {
  ctx.signal?.throwIfAborted?.()
  const token = ctx.apiToken?.trim()
  const init: ExternalHttpInit = {
    method: 'GET',
    headers: {
      Accept: 'application/json, text/plain, */*',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(ctx.signal ? { signal: ctx.signal } : {})
  }
  if (!isReadOnlyRequest(url, init)) return Promise.reject(new Error('智慧树只读请求被拒绝'))
  return ctx.fetcher(url, init).then((response) => {
    ctx.signal?.throwIfAborted?.()
    assertExternalAuth(
      response.status,
      response.url || url,
      response.text,
      '智慧树登录状态已失效，请重新登录。'
    )
    if (looksLikeRiskControl(response.text))
      throw new ExternalAuthExpiredError('智慧树触发了风控或安全验证，请人工打开官网确认状态。')
    if (isOk(response.status)) checkRiskJson(response.text)
    return response
  })
}
function collectByKeys(value: unknown, keys: Set<string>, depth = 0): unknown[] {
  if (depth > 3 || !value || typeof value !== 'object' || Array.isArray(value)) return []
  const out: unknown[] = []
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (keys.has(key) && Array.isArray(item)) out.push(...item)
    else if (item && typeof item === 'object') out.push(...collectByKeys(item, keys, depth + 1))
  }
  return out
}
const LIST_KEYS = new Set(
  'list courseList courses items records data result meetingList meetingScheduleList examList quizList testList taskList'.split(
    ' '
  )
)
function accountLabel(data: unknown): string | null {
  const queue: unknown[] = [data]
  for (let depth = 0; depth < 3 && queue.length > 0; depth += 1) {
    const obj = bag(queue.shift())
    for (const key of 'nickname nickName name userName studentName realName'.split(' ')) {
      if (str(obj[key])) return str(obj[key])
    }
    for (const key of 'data result user userInfo student profile'.split(' ')) {
      if (obj[key]) queue.push(obj[key])
    }
  }
  return null
}
function courseListUrl(base: string): string {
  return `${base}/gateway/t/v1/student/queryStudentCourseList?recruitType=2`
}
async function probeSession(ctx: ExternalPullContext) {
  const base = resolveBase(ctx)
  const response = await request(ctx, courseListUrl(base))
  if (!isOk(response.status)) throw new Error(`智慧树会话校验失败（HTTP ${response.status}）`)
  const parsed = checkRiskJson(response.text)
  return { authenticated: true as const, accountLabel: accountLabel(parsed) }
}
async function pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload> {
  const base = resolveBase(ctx)
  const delayMs = Math.max(ctx.delayMs ?? 400, 350)
  const payload: ExternalSyncPayload = {
    accountLabel: null,
    courses: [],
    tasks: [],
    exams: [],
    notices: [],
    materials: [],
    warnings: []
  }
  let requested = false
  const wait = async () => {
    if (requested && delayMs > 0)
      await delay(delayMs, undefined, ctx.signal ? { signal: ctx.signal } : undefined)
    requested = true
  }
  await wait()
  const listRes = await request(ctx, courseListUrl(base))
  if (!isOk(listRes.status)) throw new Error(`读取智慧树课程列表失败（HTTP ${listRes.status}）`)
  const listParsed = checkRiskJson(listRes.text)
  if (!listParsed) {
    warn(payload, '智慧树课程列表接口字段可能已调整，请使用「导出脱敏骨架」反馈。')
    return payload
  }
  payload.accountLabel = accountLabel(listParsed)
  const rawCourses = Array.isArray(listParsed) ? listParsed : collectByKeys(listParsed, LIST_KEYS)
  const seen = new Set<string>()
  for (let index = 0; index < rawCourses.length; index += 1) {
    const item = bag(rawCourses[index])
    const rawId = str(
      item.courseId ?? item.recruitId ?? item.id ?? item.course_id ?? item.recruit_id
    )
    if (!rawId) continue
    const externalId = `zhihuishu-course:${rawId}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const name = str(item.courseName ?? item.name ?? item.title) || '未命名课程'
    const teacher =
      str(item.teacherName ?? item.schoolName ?? item.teacher ?? item.school) || '未知教师'
    payload.courses.push({ externalId, name, teacher, sourceUrl: null })
    ctx.onProgress?.({
      message: `正在同步智慧树课程「${name}」…`,
      current: index + 1,
      total: rawCourses.length
    })
    const recruitId = str(item.recruitId ?? item.recruit_id ?? rawId)
    try {
      await wait()
      const meetingRes = await request(
        ctx,
        `${base}/onlineweb/student/queryOnlineMeetingList?courseId=${encodeURIComponent(rawId)}&recruitId=${encodeURIComponent(recruitId)}`
      )
      if (isOk(meetingRes.status)) {
        const parsed = checkRiskJson(meetingRes.text)
        for (const raw of collectByKeys(parsed, LIST_KEYS)) {
          const meeting = bag(raw)
          const id =
            str(meeting.id ?? meeting.meetingId ?? meeting.liveId) ||
            hashId([rawId, str(meeting.title ?? meeting.name), str(meeting.startTime)])
          const title = str(meeting.title ?? meeting.name ?? meeting.subject) || '见面课'
          const start = externalTimestamp(
            meeting.startTime ?? meeting.beginTime ?? meeting.meetingTime ?? meeting.start_time
          )
          const end = externalTimestamp(meeting.endTime ?? meeting.end_time ?? meeting.finishTime)
          payload.tasks.push({
            externalId: `zhihuishu-meeting:${id}`,
            courseExternalId: externalId,
            courseName: name,
            title,
            description: str(meeting.location ?? meeting.teacherName ?? meeting.description ?? ''),
            kind: 'activity',
            dueAt: end ?? start ?? UNKNOWN_DUE_AT,
            sourceUrl: str(meeting.url ?? meeting.liveUrl) || null
          })
        }
      } else if (![404, 405, 501].includes(meetingRes.status)) {
        throw new Error(`HTTP ${meetingRes.status}`)
      }
      await wait()
      const examRes = await request(
        ctx,
        `${base}/studyservice/student/queryExamList?courseId=${encodeURIComponent(rawId)}&recruitId=${encodeURIComponent(recruitId)}`
      )
      if (isOk(examRes.status)) {
        const parsed = checkRiskJson(examRes.text)
        for (const raw of collectByKeys(parsed, LIST_KEYS)) {
          const examItem = bag(raw)
          const id =
            str(examItem.id ?? examItem.examId ?? examItem.quizId ?? examItem.testId) ||
            hashId([rawId, str(examItem.title ?? examItem.name), str(examItem.endTime)])
          const title = str(examItem.title ?? examItem.name ?? examItem.examName) || '考试'
          const start = externalTimestamp(
            examItem.startTime ?? examItem.beginTime ?? examItem.start_time
          )
          const deadline = externalTimestamp(
            examItem.endTime ??
              examItem.end_time ??
              examItem.examEndTime ??
              examItem.testEndTime ??
              examItem.quizEndTime ??
              examItem.deadline ??
              examItem.ddl ??
              examItem.limitEndTime
          )
          const url = str(examItem.url ?? examItem.examUrl) || null
          payload.tasks.push({
            externalId: `zhihuishu-exam:${id}:deadline`,
            courseExternalId: externalId,
            courseName: name,
            title,
            description: str(examItem.description ?? ''),
            kind: 'exam',
            dueAt: deadline ?? start ?? UNKNOWN_DUE_AT,
            sourceUrl: url
          })
          payload.exams.push({
            externalId: `zhihuishu-exam:${id}`,
            courseExternalId: externalId,
            courseName: name,
            title,
            startAt: start,
            endAt: deadline,
            sourceUrl: url,
            examStatus: str(examItem.status ?? 'scheduled'),
            answerStatus: '',
            mode: str(examItem.mode) || null,
            listUrl: null
          })
        }
      } else if (![404, 405, 501].includes(examRes.status)) {
        throw new Error(`HTTP ${examRes.status}`)
      }
    } catch (error) {
      if (error instanceof ExternalAuthExpiredError) throw error
      if (ctx.signal?.aborted) throw error
      warn(
        payload,
        `读取智慧树课程「${name}」失败：${error instanceof Error ? error.message : '未知错误'}`
      )
    }
  }
  return payload
}
export const zhihuishuAdapter: ExternalPlatformAdapter = {
  id: 'zhihuishu',
  manifest: EXTERNAL_CONNECTOR_MANIFESTS.zhihuishu,
  resolveBaseUrl: resolveBase,
  resolveLoginUrl: () => 'https://passport.zhihuishu.com/login',
  isAllowedOrigin: (url) => isAllowedOrigin(url),
  isReadOnlyRequest: (url, init) => isReadOnlyRequest(url, init),
  probeSession,
  pullAll
}
