import type { CourseSession } from '@shared/types'
import { detectPortalPlatform, normalizePortalTargetUrl } from '@shared/portal-url'
import {
  detectLoginState,
  type ChaoxingCourseRecord,
  type ChaoxingMaterialRecord
} from '../parsers'
import type { SessionHttpClient, SessionHttpResponse } from '../session-client'
import { lessonToSession, normalizeCourseName, type ChaoxingSchedule } from '../schedule'
import type { ConcurrencyLimiter } from '../concurrency'
import type { ChaoxingCookieTransport } from '../cookie-api'
import {
  CHAPTER_LIST_URL,
  COURSE_LIST_HTTP_URL,
  COURSE_MIDDLE_URL,
  ChaoxingAccessError,
  MATERIAL_FOLDER_LIST_URL,
  ROOT_MATERIAL_LIST_URL,
  WORK_LIST_URL,
  type ChaoxingCourseBundle,
  type ChaoxingCourseChapters,
  type ChaoxingMaterialsGroup,
  type ChaoxingTaskRecord,
  type CoursePageTokens,
  type CoursePipelineResult,
  type PullContext,
  type RunState
} from './types'

export function cancelledError(): Error {
  return new ChaoxingAccessError('CANCELLED', '同步已取消')
}

export function toCookieTransport(client: SessionHttpClient): ChaoxingCookieTransport {
  return {
    async get(url, options) {
      const response = await client.request({
        url,
        method: 'GET',
        ...(options?.accept ? { accept: options.accept } : {}),
        ...(options?.referer ? { referer: options.referer } : {}),
        ...(options?.signal ? { signal: options.signal } : {})
      })
      return {
        ok: response.status >= 200 && response.status < 400,
        status: response.status,
        url: response.finalUrl,
        body: response.body
      }
    },
    async postForm(url, form, options) {
      const response = await client.request({
        url,
        method: 'POST',
        form,
        ...(options?.accept ? { accept: options.accept } : {}),
        ...(options?.referer ? { referer: options.referer } : {}),
        ...(options?.signal ? { signal: options.signal } : {})
      })
      return {
        ok: response.status >= 200 && response.status < 400,
        status: response.status,
        url: response.finalUrl,
        body: response.body
      }
    }
  }
}

/**
 * 把 HTTP 客户端的每个请求都塞进同一轮同步的全局限流器。
 * Cookie 接口（`gas/clazz`、`nodeJobStatus`）也必须共用同一个上限。
 */
export function createLimitedClient(
  client: SessionHttpClient,
  limiter: ConcurrencyLimiter,
  signal: AbortSignal
): SessionHttpClient {
  return {
    countCookieDomains: () => client.countCookieDomains(),
    request: (input) =>
      limiter.run(() => client.request({ ...input, signal }), signal, cancelledError)
  }
}

export function createRunState(signal?: AbortSignal): RunState {
  const controller = new AbortController()
  const external = signal ?? null
  const forward = (): void => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', forward, { once: true })
  }
  return {
    controller,
    externalSignal: external,
    dispose: () => external?.removeEventListener('abort', forward)
  }
}

export function throwIfCancelled(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw cancelledError()
}

export function describeError(error: unknown, fallback = '读取失败'): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * 致命错误的“形状”判定（不看运行信号）：安全验证 / 未登录 / 登录失效。
 * 取消与 AbortError 不算在内，因为熔断后兄弟分支会大量抛后者。
 */
export function isFatalShape(error: unknown): boolean {
  return (
    error instanceof ChaoxingAccessError &&
    (error.code === 'BLOCKED' || error.code === 'NOT_LOGGED_IN' || error.code === 'EXPIRED')
  )
}

export function isCancellation(error: unknown, ctx?: PullContext): boolean {
  return (
    ctx?.signal.aborted === true ||
    (error instanceof ChaoxingAccessError && error.code === 'CANCELLED') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

/**
 * 致命错误：必须立即停止整轮同步（安全验证 / 未登录 / 登录失效 / 取消），
 * 而不是降级成一条警告。
 *
 * 唯一的例外是 `stu-datalist` 子目录返回 403（单目录无权限），它在
 * `get()` 里已经被归一成非致命 `NETWORK`，保留父级资料并给出警告。
 */
export function isFatal(error: unknown, ctx?: PullContext): boolean {
  if (isCancellation(error, ctx)) return true
  return isFatalShape(error)
}

export function toBundle(course: ChaoxingCourseRecord): ChaoxingCourseBundle {
  const externalId = `${course.courseId}:${course.clazzId}`
  return {
    externalId,
    courseId: course.courseId,
    clazzId: course.clazzId,
    cpi: course.cpi,
    name: course.name || '未命名课程',
    teacher: course.teacher,
    ...(course.className ? { className: course.className } : {}),
    schedule: [],
    sourceUrl: `${COURSE_MIDDLE_URL}?courseid=${encodeURIComponent(
      course.courseId
    )}&clazzid=${encodeURIComponent(course.clazzId)}&cpi=${encodeURIComponent(
      course.cpi
    )}&vc=1&ismooc2=1&v=2`
  }
}

/** 按课程顺序汇总结果，警告按作业、章节、资料的顺序合并。 */
export function collectCourseResults(courseResults: CoursePipelineResult[]): {
  tasks: ChaoxingTaskRecord[]
  chapters: ChaoxingCourseChapters[]
  materials: ChaoxingMaterialsGroup[]
  errors: string[]
  warnings: string[]
} {
  const tasks: ChaoxingTaskRecord[] = []
  const chapters: ChaoxingCourseChapters[] = []
  const materials: ChaoxingMaterialsGroup[] = []
  const errors: string[] = []
  const taskWarnings: string[] = []
  const chapterWarnings: string[] = []
  const materialWarnings: string[] = []
  for (const result of courseResults) {
    tasks.push(...result.tasks)
    errors.push(...result.taskErrors)
    taskWarnings.push(...result.taskWarnings)
    if (result.chapters) chapters.push(result.chapters)
    chapterWarnings.push(...result.chapterWarnings)
    if (result.materials) materials.push(result.materials)
    materialWarnings.push(...result.materialWarnings)
  }
  return {
    tasks,
    chapters,
    materials,
    errors,
    warnings: [...taskWarnings, ...chapterWarnings, ...materialWarnings]
  }
}

export function inferStudyPointKind(
  title: string
): 'video' | 'reading' | 'quiz' | 'discussion' | 'assignment' | 'other' {
  if (/视频|讲解|录播|微课/.test(title)) return 'video'
  if (/讨论/.test(title)) return 'discussion'
  if (/测验|练习|测试/.test(title)) return 'quiz'
  if (/作业|任务/.test(title)) return 'assignment'
  if (/阅读|文档|资料|课件/.test(title)) return 'reading'
  return 'other'
}

export function sessionsForCourse(
  schedule: ChaoxingSchedule,
  course: ChaoxingCourseBundle
): CourseSession[] {
  const target = normalizeCourseName(course.name)
  let matches = schedule.lessons.filter(
    (lesson) =>
      (lesson.courseId && lesson.courseId === course.courseId) ||
      normalizeCourseName(lesson.name) === target
  )
  if (matches.length === 0) {
    matches = schedule.lessons.filter((lesson) => {
      const name = normalizeCourseName(lesson.name)
      return (
        name.length >= 2 && target.length >= 2 && (name.includes(target) || target.includes(name))
      )
    })
  }
  return matches
    .map((lesson) => lessonToSession(lesson, schedule.sections))
    .filter((session): session is CourseSession => session !== null)
}

export function buildWorkListUrl(
  course: ChaoxingCourseBundle,
  enc: string,
  openc: string,
  workEnc: string
): string {
  const params = new URLSearchParams({
    courseId: course.courseId,
    classId: course.clazzId,
    cpi: course.cpi,
    ut: 's',
    openc,
    enc: workEnc,
    t: String(Date.now()),
    stuenc: enc,
    isdisplaytable: '2'
  })
  return `${WORK_LIST_URL}?${params.toString()}`
}

export function matchJsValue(html: string, name: string): string | null {
  const pattern = new RegExp(`${name}\\s*[:=]\\s*['"]([^'"]+)['"]`, 'i')
  return pattern.exec(html)?.[1] ?? null
}

export function isBlockedBody(body: string): boolean {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? ''
  if (
    body.includes('【9010】') ||
    body.includes('操作异常，请输入图片中的验证码') ||
    /id\s*=\s*["']antispider/i.test(body) ||
    /安全验证|请输入验证码/.test(title)
  ) {
    return true
  }
  if (!/antispiderShowVerify/i.test(body)) return false
  const withoutScripts = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  if (/antispiderShowVerify/i.test(withoutScripts)) return true
  const hasBusinessDom =
    /\b(?:name|id)\s*=\s*["'](?:workEnc|frame_content)["']|\bdata-workid\b|class\s*=\s*["'][^"']*(?:chapter_item|course-list|ulDiv)\b/i.test(
      body
    )
  if (!hasBusinessDom) return true
  return /(?:location(?:\.href)?\s*=|location\.(?:replace|assign)\s*\(|window\.open\s*\()[^\n;]{0,200}antispiderShowVerify/i.test(
    body
  )
}

export function isBlockedResponse(
  response: Pick<SessionHttpResponse, 'finalUrl' | 'body'>
): boolean {
  return /antispiderShowVerify/i.test(response.finalUrl) || isBlockedBody(response.body)
}

function safeChaoxingUrl(raw: string | null | undefined, base?: string): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let resolved: string
  try {
    resolved = base ? new URL(trimmed, base).toString() : new URL(trimmed).toString()
  } catch {
    return null
  }
  const normalized = normalizePortalTargetUrl(resolved)
  if (!normalized || detectPortalPlatform(normalized) !== 'chaoxing') return null
  return normalized
}

function extractExplicitChallengeUrl(body: string, baseUrl: string): string | null {
  const patterns = [
    /\b(?:action|href|src)\s*=\s*(?:"([^"]*antispiderShowVerify[^"]*)"|'([^']*antispiderShowVerify[^']*)'|([^\s"'<>]*antispiderShowVerify[^\s"'<>]*))/gi,
    /(?:window\.)?location(?:\.href)?\s*=\s*['"]([^'"]*antispiderShowVerify[^'"]*)['"]/gi,
    /(?:window\.)?location\.(?:replace|assign)\s*\(\s*['"]([^'"]*antispiderShowVerify[^'"]*)['"]/gi,
    /window\.open\s*\(\s*['"]([^'"]*antispiderShowVerify[^'"]*)['"]/gi
  ]
  for (const pattern of patterns) {
    for (const match of body.matchAll(pattern)) {
      const candidate = (match[1] ?? match[2] ?? match[3])?.replace(/&amp;/gi, '&').trim()
      if (!candidate) continue
      const safe = safeChaoxingUrl(candidate, baseUrl)
      if (safe) return safe
    }
  }
  return null
}

export function resolveBlockedChallengeUrl(
  response: Pick<SessionHttpResponse, 'finalUrl' | 'body'>,
  fallbackPageUrl: string
): string | null {
  if (/antispiderShowVerify|captcha|verify/i.test(response.finalUrl)) {
    const direct = safeChaoxingUrl(response.finalUrl)
    if (direct) return direct
  }
  const explicit = extractExplicitChallengeUrl(response.body, response.finalUrl || fallbackPageUrl)
  if (explicit) return explicit
  return safeChaoxingUrl(fallbackPageUrl) ?? safeChaoxingUrl(response.finalUrl)
}

export function validateHtmlResponse(
  response: SessionHttpResponse,
  url: string
): SessionHttpResponse {
  if (isBlockedResponse(response)) {
    throw new ChaoxingAccessError(
      'BLOCKED',
      '学习通返回安全验证页，请本人在 Portal 完成验证后重试',
      resolveBlockedChallengeUrl(response, response.finalUrl || url)
    )
  }
  if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
    throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
  }
  if (response.status === 401) {
    throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
  }
  if (response.status === 403) {
    if (isMaterialSubfolderUrl(url)) {
      throw new ChaoxingAccessError('NETWORK', '子目录返回 403 无权访问')
    }
    throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
  }
  if (response.status >= 500) {
    throw new ChaoxingAccessError('NETWORK', `学习通服务返回 ${response.status}`)
  }
  return response
}

/** 安全验证页 / 登录页 / 无权访问页：不能当成“页面明确为空”。 */
function isBlockedOrLoginPage(html: string): boolean {
  if (isBlockedBody(html)) return true
  if (detectLoginState('', html).state === 'logged_out') return true
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? ''
  return /没有此页面访问权限|访问受限|登录/.test(title)
}

/**
 * 章节页是否“明确为空”。
 *
 * 只认章节语境下的明确文案（或章节 DOM 上下文 + 暂无内容），
 * 绝不因为页面里出现一个裸“暂无”就把解析失败当成空章节。
 */
export function looksLikeExplicitlyEmptyChapterPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (
    /暂无(?:章节|目录|学习内容|课程内容)|没有(?:章节|目录)|课程暂无章节|empty\s*(?:chapter|catalog)/i.test(
      html
    )
  ) {
    return true
  }
  return (
    /(?:chapter|catalog|studentcourse|coursetree)/i.test(html) &&
    /暂无(?:内容|数据)|没有内容/i.test(html)
  )
}

/** 资料页是否“明确为空”：只认资料语境，裸“暂无”不算。 */
export function looksLikeExplicitlyEmptyMaterialPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (/暂无(?:资料|课件|文件)|没有(?:资料|课件|文件)|无资料|无需资料/i.test(html)) {
    return true
  }
  return (
    /(?:dataBody|coursedata|stu-datalist)/i.test(html) && /暂无(?:内容|数据)|没有内容/i.test(html)
  )
}

/** `stu-datalist` 子目录请求（403 只代表该目录无权访问，不代表登录失效）。 */
function isMaterialSubfolderUrl(url: string): boolean {
  if (!/\/coursedata\/stu-datalist/i.test(url)) return false
  try {
    const dataId = new URL(url).searchParams.get('dataId')
    // 根目录现在也走 stu-datalist，但用的是 dataId=0：它的 403 仍是登录/权限问题。
    return dataId !== null && dataId !== '0'
  } catch {
    return false
  }
}

/**
 * 考试页是否“明确为空”：只认考试语境。
 *
 * live 探测：0 考试时 `examlist?status=-1` 返回 200 + `<title>考试列表</title>`
 * 与“暂无符合条件的考试”，这是平台的明确空态，不需要再开 WebContentsView。
 */
export function looksLikeExplicitlyEmptyExamPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (!/(?:考试列表|dataTable)/i.test(html)) return false
  return /暂无符合条件的考试|没有(?:符合条件的)?考试/.test(html)
}

/** 通知页回退是否真的给出了 `notices.list` 数组（空数组也是有效结果）。 */
export function hasNoticeListPayload(raw: string): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object') return false
  const notices = (parsed as { notices?: unknown }).notices
  if (!notices || typeof notices !== 'object') return false
  return Array.isArray((notices as { list?: unknown }).list)
}

/** 从 Portal 课表页返回的 JSON 中读取失败的周次（可为缺省）。 */
export function readFailedWeeks(raw: string): number[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const value = (parsed as { failedWeeks?: unknown }).failedWeeks
  if (!Array.isArray(value)) return []
  const weeks: number[] = []
  for (const item of value) {
    const week = Number(item)
    if (Number.isFinite(week) && week >= 1) weeks.push(Math.trunc(week))
  }
  return [...new Set(weeks)].sort((a, b) => a - b)
}

/**
 * 根资料页是否分页。纯 HTTP 只拿第一页，一旦页面出现第 2 页入口
 * （`goPage(2)`、laypage/pagination 控件）或“当前页共 N 个”与已解析条目数
 * 不一致，就必须回退 Portal 视图，避免多页资料被静默截断。
 */
export function hasMaterialPagination(html: string, rootItemCount: number): boolean {
  if (!html) return false
  if (/goPage\(\s*(?:[2-9]|\d{2,})\s*\)/i.test(html)) return true
  if (
    /class=["'][^"']*\b(?:pagination|pager|pageNum|page_num|layui-laypage|laypage)\b[^"']*["']/i.test(
      html
    )
  ) {
    return true
  }
  const declared = /当前页共\s*(\d+)\s*个/.exec(html)
  if (declared) {
    const total = Number(declared[1])
    if (Number.isFinite(total) && total > rootItemCount) return true
  }
  return false
}

/** 课表接口是否真的给出了学期周次（缺失时解析器会兜底成默认值，不能当真）。 */
export function hasScheduleSemester(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const data = (payload as { data?: unknown }).data
  if (!data || typeof data !== 'object') return false
  const curriculum = (data as { curriculum?: unknown }).curriculum
  if (!curriculum || typeof curriculum !== 'object') return false
  const maxWeek = (curriculum as { maxWeek?: unknown }).maxWeek
  const value = typeof maxWeek === 'string' ? Number(maxWeek) : maxWeek
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

export function buildCourseListUrl(): string {
  const url = new URL(COURSE_LIST_HTTP_URL)
  url.searchParams.set('v', String(Date.now()))
  url.searchParams.set('rss', '1')
  url.searchParams.set('start', '0')
  url.searchParams.set('size', '500')
  url.searchParams.set('catalogId', '0')
  url.searchParams.set('searchname', '')
  url.searchParams.set('courseType', '1')
  return url.toString()
}

/** 根资料目录（`stu-datalist?dataId=0`）：只带 `enc`，不带 `t`/`openc`。 */
export function buildRootMaterialUrl(bundle: ChaoxingCourseBundle, enc: string | null): string {
  const url = new URL(ROOT_MATERIAL_LIST_URL)
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  url.searchParams.set('type', '1')
  // 根目录 = dataId 0（live 探测：不传 dataId 的 /coursedata 是死页面）。
  url.searchParams.set('dataId', '0')
  if (enc) url.searchParams.set('enc', enc)
  return url.toString()
}

export function buildChapterListUrl(
  bundle: ChaoxingCourseBundle,
  tokens: CoursePageTokens | null
): string {
  const url = new URL(CHAPTER_LIST_URL)
  // 必须是小写 `courseid`：live 探测确认 camelCase `courseId` 直接返回 403。
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  if (tokens?.t) url.searchParams.set('t', tokens.t)
  if (tokens?.enc) url.searchParams.set('enc', tokens.enc)
  if (tokens?.openc) url.searchParams.set('openc', tokens.openc)
  return url.toString()
}

export function buildMaterialFolderUrl(
  bundle: ChaoxingCourseBundle,
  record: ChaoxingMaterialRecord
): string {
  const url = new URL(MATERIAL_FOLDER_LIST_URL)
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  url.searchParams.set('type', '1')
  if (record.folderDataId) url.searchParams.set('dataId', record.folderDataId)
  if (record.folderEnc) url.searchParams.set('enc', record.folderEnc)
  return url.toString()
}

export function describeCourseError(course: ChaoxingCourseBundle, error: unknown): string {
  if (error instanceof ChaoxingAccessError) {
    return `${course.name}：${error.message}`
  }
  return `${course.name}：${error instanceof Error ? error.message : '请求失败'}`
}
