import { createHash } from 'node:crypto'
import { EXTERNAL_CONNECTOR_MANIFESTS } from '@shared/platform-connector'
import { UserFacingError } from '../../../lib/errors'
import { parseIcsTasks } from '../../import'
import type {
  ExternalSyncExamInput,
  ExternalSyncPayload,
  ExternalSyncTaskInput
} from '../../../storage/domain/external-connectors'
import type { ProviderCourseInput } from '../../../storage/domain/courses'
import {
  assertExternalAuth,
  externalUrl,
  isGetOnly,
  type ExternalAdapterConfig,
  type ExternalHttpInit,
  type ExternalHttpResponse,
  type ExternalPlatformAdapter,
  type ExternalPullContext
} from '../types'
const hashId = (parts: string[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24)
const isOk = (status: number): boolean => status >= 200 && status < 300
function resolveBase(config: ExternalAdapterConfig): string {
  const url = externalUrl(config.baseUrl?.trim() ?? '')
  if (!url) {
    throw new UserFacingError(
      'CONNECTOR_INVALID_URL',
      '请输入有效的 .ics 订阅地址（支持 HTTPS 或校内 HTTP，拒绝带账号密码与链路本地地址）。'
    )
  }
  url.hash = ''
  return url.href
}
function isAllowedOrigin(urlRaw: URL | string, config?: ExternalAdapterConfig): boolean {
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.username || parsed.password) return false
  let base: URL
  try {
    base = new URL(resolveBase(config ?? {}))
  } catch {
    return false
  }
  return parsed.protocol === base.protocol && parsed.origin === base.origin
}
function isReadOnlyRequest(
  urlRaw: URL | string,
  init: ExternalHttpInit | undefined,
  config?: ExternalAdapterConfig
): boolean {
  if (!isGetOnly(init) || !isAllowedOrigin(urlRaw, config)) return false
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.hash) return false
  return parsed.href === resolveBase(config ?? {})
}
function request(ctx: ExternalPullContext, url: string): Promise<ExternalHttpResponse> {
  ctx.signal?.throwIfAborted?.()
  const init: ExternalHttpInit = {
    method: 'GET',
    headers: { Accept: 'text/calendar, text/plain, */*' },
    ...(ctx.signal ? { signal: ctx.signal } : {})
  }
  if (!isReadOnlyRequest(url, init, ctx)) return Promise.reject(new Error('日历订阅只读请求被拒绝'))
  return ctx.fetcher(url, init).then((response) => {
    ctx.signal?.throwIfAborted?.()
    assertExternalAuth(
      response.status,
      response.url || url,
      response.text,
      '日历订阅地址需要登录或登录状态已失效，请更新订阅链接或登录官方网页。'
    )
    return response
  })
}
function assertCalendar(response: ExternalHttpResponse): string {
  if (!isOk(response.status)) {
    throw new Error(`读取 .ics 日历订阅失败（HTTP ${response.status}）`)
  }
  if (!/BEGIN:VCALENDAR/i.test(response.text)) {
    throw new Error('订阅地址未返回有效的 .ics 日历内容（缺少 BEGIN:VCALENDAR）')
  }
  return response.text
}
async function probeSession(ctx: ExternalPullContext) {
  const url = resolveBase(ctx)
  const response = await request(ctx, url)
  assertCalendar(response)
  return { authenticated: true as const, accountLabel: null }
}
async function pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload> {
  const url = resolveBase(ctx)
  const response = await request(ctx, url)
  const content = assertCalendar(response)
  const outcome = parseIcsTasks(content, [], 'ics_subscription')
  if (outcome.fatal) throw new Error(outcome.fatal)
  const courses: ProviderCourseInput[] = []
  const courseIds = new Map<string, string>()
  const tasks: ExternalSyncTaskInput[] = []
  const exams: ExternalSyncExamInput[] = []
  for (const parsed of outcome.tasks) {
    const courseName = parsed.courseName?.trim() || null
    let courseExternalId: string | null = null
    if (courseName) {
      const key = `ics-course:${hashId([courseName])}`
      courseExternalId = key
      if (!courseIds.has(key)) {
        courseIds.set(key, courseName)
        courses.push({
          externalId: key,
          name: courseName,
          teacher: '日历订阅',
          sourceUrl: null
        })
      }
    }
    tasks.push({
      externalId: parsed.externalId,
      courseExternalId,
      courseName,
      title: parsed.title,
      description: parsed.description,
      kind: parsed.kind,
      priority: parsed.priority,
      dueAt: parsed.dueAt.toISOString(),
      sourceUrl: null,
      reminderOffsets: parsed.reminderOffsets
    })
    if (parsed.kind === 'exam') {
      exams.push({
        externalId: `ics-exam:${hashId([parsed.externalId])}`,
        courseExternalId,
        courseName,
        title: parsed.title,
        startAt: parsed.dueAt.toISOString(),
        endAt: null,
        sourceUrl: null,
        examStatus: 'scheduled',
        answerStatus: ''
      })
    }
  }
  return {
    accountLabel: null,
    courses,
    tasks,
    exams,
    notices: [],
    materials: [],
    warnings: [...outcome.warnings]
  }
}
export const icsSubscriptionAdapter: ExternalPlatformAdapter = {
  id: 'ics_subscription',
  manifest: EXTERNAL_CONNECTOR_MANIFESTS.ics_subscription,
  resolveBaseUrl: resolveBase,
  resolveLoginUrl: resolveBase,
  isAllowedOrigin,
  isReadOnlyRequest,
  probeSession,
  pullAll
}
