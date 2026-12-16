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
const DEFAULT_BASE = 'https://www.icourse163.org'
const EXACT_PATHS = new Set(
  '/web/j/courseBean.getMyLearnedCoursePanelList.rpc /web/j/mocCourseV2RpcBean.getCourseInfo.rpc /web/j/mocTermDtoBean.getTermInfo.rpc /home.htm'.split(
    ' '
  )
)
const QUIZ_KEYS = new Set(
  'quizList quizzes chapterQuizzes testList tests homeworkList assignments works homeworks'.split(
    ' '
  )
)
const PEER_KEYS = new Set(
  'evaluations mutualEvaluations peerReviews evaluationList mutualList peerList'.split(' ')
)
const EXAM_KEYS = new Set(['examList', 'exams', 'finalExams'])
const NOTICE_KEYS = new Set(
  'announcements notices noticeList courseNotices announcementList'.split(' ')
)
const QUIZ_TIME_KEYS =
  'quizEndTime testEndTime examEndTime closeTime deadline ddl endTime end_time'.split(' ')
const PEER_TIME_KEYS =
  'evaluationEndTime mutualEndTime peerEndTime reviewEndTime evaluateEndTime mutualDeadline peerDeadline deadline ddl endTime end_time'.split(
    ' '
  )
const firstTimestamp = (item: Record<string, unknown>, keys: string[]): string | null =>
  keys.map((key) => externalTimestamp(item[key])).find(Boolean) ?? null
const ALL_KEYS = new Set([...QUIZ_KEYS, ...PEER_KEYS, ...EXAM_KEYS, ...NOTICE_KEYS])
const bag = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : ''
const hashId = (parts: string[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24)
const isOk = (status: number): boolean => status >= 200 && status < 300
const warn = (p: ExternalSyncPayload, m: string): void => void p.warnings?.push(m)
function isMoocHost(hostname: string): boolean {
  return hostname === 'icourse163.org' || hostname.endsWith('.icourse163.org')
}
function resolveBase(config: ExternalAdapterConfig): string {
  const raw = config.baseUrl?.trim() || DEFAULT_BASE
  const url = externalUrl(raw)
  if (!url || url.protocol !== 'https:' || !isMoocHost(url.hostname))
    throw new UserFacingError('CONNECTOR_INVALID_URL', '请输入有效的 HTTPS 中国大学MOOC 地址')
  return url.origin
}
function isAllowedOrigin(urlRaw: URL | string): boolean {
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.protocol !== 'https:' || !isMoocHost(parsed.hostname)) return false
  return !parsed.username && !parsed.password
}
function isReadOnlyRequest(urlRaw: URL | string, init: ExternalHttpInit | undefined): boolean {
  if (!isGetOnly(init) || !isAllowedOrigin(urlRaw)) return false
  const parsed = externalUrl(urlRaw)
  if (!parsed || parsed.hash) return false
  return EXACT_PATHS.has(parsed.pathname) || parsed.pathname.startsWith('/learn/')
}
function request(ctx: ExternalPullContext, url: string): Promise<ExternalHttpResponse> {
  ctx.signal?.throwIfAborted?.()
  const token = ctx.apiToken?.trim()
  const init: ExternalHttpInit = {
    method: 'GET',
    headers: {
      Accept: 'application/json, text/html, */*',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(ctx.signal ? { signal: ctx.signal } : {})
  }
  if (!isReadOnlyRequest(url, init)) return Promise.reject(new Error('中国大学MOOC 只读请求被拒绝'))
  return ctx.fetcher(url, init).then((response) => {
    ctx.signal?.throwIfAborted?.()
    const message = '中国大学MOOC 登录状态已失效，请重新登录。'
    assertExternalAuth(response.status, response.url || url, response.text, message)
    if (looksLikeRiskControl(response.text))
      throw new ExternalAuthExpiredError('中国大学MOOC 触发了安全验证，请人工打开官网确认状态。')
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
function hasAnyKey(value: unknown, keys: Set<string>, depth = 0): boolean {
  if (depth > 3 || !value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.entries(value as Record<string, unknown>).some(
    ([key, item]) => keys.has(key) || hasAnyKey(item, keys, depth + 1)
  )
}
function nicknameFrom(data: unknown): string | null {
  const queue: unknown[] = [data]
  for (let depth = 0; depth < 3 && queue.length > 0; depth += 1) {
    const obj = bag(queue.shift())
    for (const key of 'nickName nickname userName realName name displayName'.split(' ')) {
      if (str(obj[key])) return str(obj[key])
    }
    for (const key of 'data result user userInfo profile'.split(' ')) {
      if (obj[key]) queue.push(obj[key])
    }
  }
  return null
}
function nicknameFromHtml(html: string): string | null {
  const match =
    /(?:nickName|nickname|userName|realName|username)\s*[:=]\s*["']([^"']{1,80})["']/i.exec(html) ??
    /class=["'][^"']*nick[^"']*["'][^>]*>\s*([^<]{1,80})</i.exec(html)
  const value = match?.[1]?.trim() ?? ''
  return value && !/^(?:null|undefined)$/i.test(value) ? value : null
}
async function fetchCoursesRaw(ctx: ExternalPullContext, base: string): Promise<unknown> {
  const response = await request(
    ctx,
    `${base}/web/j/courseBean.getMyLearnedCoursePanelList.rpc?pageIndex=1&pageSize=30`
  )
  if (!isOk(response.status))
    throw new Error(`读取中国大学MOOC 课程列表失败（HTTP ${response.status}）`)
  return parseExternalJson(response.text)
}
async function probeSession(ctx: ExternalPullContext) {
  const base = resolveBase(ctx)
  const response = await request(ctx, `${base}/home.htm`)
  let label: string | null = null
  if (isOk(response.status)) {
    const parsed = parseExternalJson(response.text)
    label = parsed ? nicknameFrom(parsed) : nicknameFromHtml(response.text)
  } else if (![404, 405, 501].includes(response.status)) {
    throw new Error(`中国大学MOOC 会话校验失败（HTTP ${response.status}）`)
  }
  if (!label) label = nicknameFrom(await fetchCoursesRaw(ctx, base))
  return { authenticated: true as const, accountLabel: label }
}
function pushDeadlineTask(
  payload: ExternalSyncPayload,
  course: { id: string; name: string },
  item: Record<string, unknown>,
  stage: 'quiz' | 'peer',
  due: string | null,
  index: number
): void {
  const title = str(item.title ?? item.name ?? item.quizName ?? item.testName ?? item.workName)
  const baseTitle = title || (stage === 'quiz' ? '章节测验' : '互评作业')
  const baseId = str(item.id ?? item.quizId ?? item.testId ?? item.workId ?? item.evaluationId)
  const fallback = hashId([course.id, stage, baseTitle, due ?? '', String(index)])
  payload.tasks.push({
    externalId: `mooc-${stage}:${baseId || fallback}`,
    courseExternalId: `mooc-course:${course.id}`,
    courseName: course.name,
    title: `${baseTitle}（${stage === 'quiz' ? '测验' : '互评'}截止）`,
    description: str(item.description ?? item.content ?? ''),
    kind: stage === 'quiz' ? 'exam' : 'homework',
    dueAt: due ?? UNKNOWN_DUE_AT,
    sourceUrl: str(item.url ?? item.webUrl ?? item.quizUrl) || null
  })
}
async function pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload> {
  const base = resolveBase(ctx)
  const nowIso = ctx.nowIso ?? new Date().toISOString()
  const delayMs = ctx.delayMs ?? 300
  const payload: ExternalSyncPayload = {
    accountLabel: null,
    courses: [],
    tasks: [],
    exams: [],
    notices: [],
    materials: [],
    warnings: []
  }
  const courseRaw = await fetchCoursesRaw(ctx, base)
  if (!courseRaw) {
    warn(
      payload,
      '中国大学MOOC 课程列表接口字段可能已调整，请使用「导出脱敏骨架」反馈给适配维护者。'
    )
    return payload
  }
  const courseKeys = new Set('list courseList courses panelList items records'.split(' '))
  const courses = collectByKeys(courseRaw, courseKeys).map(bag)
  if (courses.length === 0 && Array.isArray(courseRaw)) {
    for (const item of courseRaw) courses.push(bag(item))
  }
  const seen = new Set<string>()
  let requested = false
  const wait = async () => {
    if (requested && delayMs > 0)
      await delay(delayMs, undefined, ctx.signal ? { signal: ctx.signal } : undefined)
    requested = true
  }
  for (let index = 0; index < courses.length; index += 1) {
    const courseItem = courses[index] ?? {}
    const rawId = str(
      courseItem.courseId ??
        courseItem.course_id ??
        courseItem.id ??
        courseItem.mocCourseId ??
        courseItem.termId
    )
    if (!rawId) continue
    const courseKey = `mooc-course:${rawId}`
    if (seen.has(courseKey)) continue
    seen.add(courseKey)
    const name = str(courseItem.courseName ?? courseItem.name ?? courseItem.title) || '未命名课程'
    const teacher =
      str(courseItem.teacherName ?? courseItem.schoolName ?? courseItem.teacher) || '未知教师'
    const termId = str(courseItem.termId ?? courseItem.term_id ?? rawId)
    payload.courses.push({
      externalId: courseKey,
      name,
      teacher,
      sourceUrl: `${DEFAULT_BASE}/learn/${encodeURIComponent(termId)}/${encodeURIComponent(rawId)}`
    })
    ctx.onProgress?.({
      message: `正在同步中国大学MOOC 课程「${name}」…`,
      current: index + 1,
      total: courses.length
    })
    const course = { id: rawId, name }
    try {
      await wait()
      const infoRes = await request(
        ctx,
        `${base}/web/j/mocCourseV2RpcBean.getCourseInfo.rpc?courseId=${encodeURIComponent(rawId)}&termId=${encodeURIComponent(termId)}`
      )
      if ([404, 405, 501].includes(infoRes.status)) continue
      if (!isOk(infoRes.status)) throw new Error(`HTTP ${infoRes.status}`)
      const parsed = parseExternalJson(infoRes.text)
      if (!parsed || typeof parsed !== 'object') {
        warn(
          payload,
          `中国大学MOOC 课程「${name}」接口字段可能已调整，请使用「导出脱敏骨架」反馈给适配维护者。`
        )
        continue
      }
      const recognized = hasAnyKey(parsed, ALL_KEYS)
      if (!recognized) {
        warn(
          payload,
          `中国大学MOOC 课程「${name}」未识别到测验/互评/公告字段，接口可能已变动，请使用「导出脱敏骨架」反馈。`
        )
      }
      let quizIndex = 0
      for (const raw of collectByKeys(parsed, QUIZ_KEYS)) {
        const item = bag(raw)
        const due = firstTimestamp(item, QUIZ_TIME_KEYS)
        const peerDue = firstTimestamp(item, PEER_TIME_KEYS)
        if (due) pushDeadlineTask(payload, course, item, 'quiz', due, quizIndex)
        if (peerDue) pushDeadlineTask(payload, course, item, 'peer', peerDue, quizIndex)
        quizIndex += 1
      }
      let peerIndex = 0
      for (const raw of collectByKeys(parsed, PEER_KEYS)) {
        const item = bag(raw)
        const due = firstTimestamp(item, PEER_TIME_KEYS)
        if (due) pushDeadlineTask(payload, course, item, 'peer', due, peerIndex)
        peerIndex += 1
      }
      for (const raw of collectByKeys(parsed, EXAM_KEYS)) {
        const item = bag(raw)
        const id = str(item.id ?? item.examId ?? item.testId) || hashId([rawId, str(item.name)])
        const title = str(item.title ?? item.name ?? item.examName) || '考试'
        payload.exams.push({
          externalId: `mooc-exam:${id}`,
          courseExternalId: courseKey,
          courseName: name,
          title,
          startAt: externalTimestamp(item.startTime ?? item.start_time ?? item.beginTime),
          endAt: externalTimestamp(item.endTime ?? item.end_time ?? item.deadline ?? item.ddl),
          sourceUrl: str(item.url) || null,
          examStatus: str(item.status) || 'scheduled',
          answerStatus: '',
          mode: str(item.mode) || null,
          listUrl: null
        })
      }
      for (const raw of collectByKeys(parsed, NOTICE_KEYS)) {
        const item = bag(raw)
        const id =
          str(item.id ?? item.noticeId ?? item.announcementId) || hashId([rawId, str(item.title)])
        const title = str(item.title ?? item.name) || '课程公告'
        payload.notices.push({
          externalId: `mooc-notice:${id}`,
          courseExternalId: courseKey,
          courseName: name,
          title,
          body: str(item.content ?? item.body ?? item.description ?? ''),
          category: 'course',
          sender: str(item.sender ?? item.publisher) || null,
          publishedAt:
            externalTimestamp(
              item.publishTime ?? item.publishedAt ?? item.createdAt ?? item.createTime ?? item.time
            ) ?? nowIso,
          url: str(item.url ?? item.link) || null
        })
      }
    } catch (error) {
      if (error instanceof ExternalAuthExpiredError) throw error
      if (ctx.signal?.aborted) throw error
      warn(
        payload,
        `读取中国大学MOOC 课程「${name}」失败：${error instanceof Error ? error.message : '未知错误'}；可尝试使用「导出脱敏骨架」反馈。`
      )
    }
  }
  return payload
}
export const moocAdapter: ExternalPlatformAdapter = {
  id: 'mooc',
  manifest: EXTERNAL_CONNECTOR_MANIFESTS.mooc,
  resolveBaseUrl: resolveBase,
  resolveLoginUrl: () => 'https://www.icourse163.org/member/login.htm',
  isAllowedOrigin: (url) => isAllowedOrigin(url),
  isReadOnlyRequest: (url, init) => isReadOnlyRequest(url, init),
  probeSession,
  pullAll
}
