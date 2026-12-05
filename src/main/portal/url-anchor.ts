import { isPortalLoginUrl } from '@shared/portal-url'
import { isAllowedPortalUrl, isTrustedSsoUrl } from './security'

export function isChaoxingLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:') return false
    const hostname = parsed.hostname.toLowerCase()
    if (hostname !== 'chaoxing.com' && !hostname.endsWith('.chaoxing.com')) return false
    return hostname.startsWith('passport') || /(^|\/)(login|signin)(\/|$)/i.test(parsed.pathname)
  } catch {
    return false
  }
}

/** 作业身份参数：同一作业页的任何跳转都必须保持这些取值一致。 */
const ASSIGNMENT_IDENTITY_PARAM_NAMES = new Set([
  'workid',
  'answerid',
  'courseid',
  'clazzid',
  'classid',
  'taskrefid',
  'workanswerid'
])

/**
 * 用于导航/上传前核验的 URL 锚点。`origin` 保留协议、主机与显式端口；
 * 默认端口（80/443）由 `URL.origin` 规范化为同一形式，两端比较口径一致。
 */
export interface PortalUrlAnchor {
  origin: string
  path: string
  assignmentIds: Map<string, string>
}

export function normalizePortalPathname(pathname: string): string {
  const lowered = pathname.toLocaleLowerCase()
  const trimmed = lowered.replace(/\/+$/, '')
  return trimmed === '' ? '/' : trimmed
}

export function collectAssignmentIdentityParams(
  searchParams: URLSearchParams
): Map<string, string> {
  const identities = new Map<string, string>()
  for (const [key, value] of searchParams.entries()) {
    const name = key.toLocaleLowerCase()
    if (!ASSIGNMENT_IDENTITY_PARAM_NAMES.has(name)) continue
    const trimmed = value.trim()
    if (!trimmed || identities.has(name)) continue
    identities.set(name, trimmed)
  }
  return identities
}

export function parsePortalUrlAnchor(rawUrl: string): PortalUrlAnchor | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    return {
      origin: parsed.origin.toLocaleLowerCase(),
      path: normalizePortalPathname(parsed.pathname),
      assignmentIds: collectAssignmentIdentityParams(parsed.searchParams)
    }
  } catch {
    return null
  }
}

/**
 * 只在双方都携带同一作业参数时比较：返回第一个取值冲突的参数名。
 * 平台重定向可能丢掉部分查询参数，缺失本身不视为冲突。
 */
export function findAssignmentIdentityConflict(
  current: PortalUrlAnchor,
  expected: PortalUrlAnchor
): string | null {
  for (const [name, value] of expected.assignmentIds) {
    const currentValue = current.assignmentIds.get(name)
    if (currentValue !== undefined && currentValue !== value) return name
  }
  return null
}

/**
 * 更严格的漂移检查：目标锚点携带的作业参数必须在当前页面存在且完全一致。
 * 用于“即将写入/上传”前的最后一次核对。
 */
export function findAssignmentIdentityDrift(
  current: PortalUrlAnchor,
  expected: PortalUrlAnchor
): string | null {
  for (const [name, value] of expected.assignmentIds) {
    if (current.assignmentIds.get(name) !== value) return name
  }
  return null
}

/**
 * 学习通作业入口 URL 通常是分发路径 `/mooc-ans/mooc2/work/task`，携带有效会话打开后
 * 服务端会 302 跳转到同源、同作业 ID 的 `/mooc-ans/mooc2/work/dowork`（可作答）或
 * `/mooc-ans/mooc2/work/view`（只读查看/已截止/已提交）或旧版 `/work/doHomeWorkNew`。
 */
const CHAOXING_HOMEWORK_DISPATCH_PATHS = new Set([
  '/mooc-ans/mooc2/work/task',
  '/mooc2/work/task',
  '/mooc-ans/work/task',
  '/work/task',
  '/mooc-ans/mooc2/work/dowork',
  '/mooc2/work/dowork',
  '/mooc-ans/work/dohomeworknew',
  '/work/dohomeworknew'
])

const CHAOXING_HOMEWORK_TARGET_PATHS = new Set([
  '/mooc-ans/mooc2/work/task',
  '/mooc2/work/task',
  '/mooc-ans/work/task',
  '/work/task',
  '/mooc-ans/mooc2/work/dowork',
  '/mooc2/work/dowork',
  '/mooc-ans/mooc2/work/view',
  '/mooc2/work/view',
  '/mooc-ans/work/dohomeworknew',
  '/work/dohomeworknew',
  '/mooc-ans/work/selectworkquestionyipiyue',
  '/work/selectworkquestionyipiyue'
])

const SPECIFIC_ASSIGNMENT_ID_KEYS = ['workid', 'answerid', 'workanswerid', 'taskrefid'] as const

/**
 * 判断 `landed` 是否是 `expected`（任务 `sourceUrl`）合法的同作业落地路径：
 * - 路径完全相同；或
 * - `expected` 携带具体作业 ID（workId/answerId/workAnswerId/taskrefId），且双方均为学习通
 *   官方作业分发/答题/查看路径（调用方仍须同步校验 origin 与全量作业 ID 不漂移）。
 */
export function isCompatibleHomeworkPath(
  landed: PortalUrlAnchor,
  expected: PortalUrlAnchor
): boolean {
  if (landed.path === expected.path) return true
  const hasSpecificAssignmentId = SPECIFIC_ASSIGNMENT_ID_KEYS.some((key) =>
    expected.assignmentIds.has(key)
  )
  if (!hasSpecificAssignmentId) return false
  return (
    CHAOXING_HOMEWORK_DISPATCH_PATHS.has(expected.path) &&
    CHAOXING_HOMEWORK_TARGET_PATHS.has(landed.path)
  )
}

/**
 * 判定作业页加载的最终落地点：
 * - `login`：学习通登录页或用户配置的受信任校园 SSO 登录域名，调用方按“需要登录”处理；
 * - `expected`：完整 origin（协议 + 主机 + 端口）与规范化路径一致，且目标作业 URL 携带的
 *   全部作业身份参数（workId/answerId/courseId/clazzId/classId/taskrefId/workAnswerId）
 *   均在落地页完整保留且取值一致；
 * - `unexpected`：其它任何页面（包括丢掉或篡改作业 ID 的跳转），说明当前视图已偏离目标作业。
 */
export function classifyHomeworkLanding(
  landedUrl: string,
  target: string,
  trustedSsoDomains: readonly string[]
): 'expected' | 'login' | 'unexpected' {
  if (!landedUrl) return 'unexpected'
  if (
    isChaoxingLoginUrl(landedUrl) ||
    isPortalLoginUrl(landedUrl) ||
    isTrustedSsoUrl(landedUrl, trustedSsoDomains)
  ) {
    return 'login'
  }
  if (!isAllowedPortalUrl(landedUrl) || !isAllowedPortalUrl(target)) return 'unexpected'
  const landed = parsePortalUrlAnchor(landedUrl)
  const expected = parsePortalUrlAnchor(target)
  if (!landed || !expected) return 'unexpected'
  if (landed.origin !== expected.origin) return 'unexpected'
  if (!isCompatibleHomeworkPath(landed, expected)) return 'unexpected'
  if (findAssignmentIdentityDrift(landed, expected) !== null) return 'unexpected'
  return 'expected'
}

const SYNC_GENERATED_PAGE_PATTERNS = [
  /mooc2-ans\.chaoxing\.com\/mooc2-ans\/mycourse\/stu\b/i,
  /mooc2-ans\.chaoxing\.com\/mooc2-ans\/mycourse\/studentcourse\b/i,
  /kb\.chaoxing\.com\/res\/pc\/curriculum\/schedule\.html/i,
  /exam-ans\/exam\/test\/examcode\/examlist/i,
  /notice\.chaoxing\.com\/pc\/notice\/myNotice/i,
  /mooc2-ans\.chaoxing\.com\/mooc2-ans\/coursedata\/stu-datalist/i,
  /i\.chaoxing\.com\/base/i
]

export function isSyncGeneratedPage(url: string): boolean {
  return SYNC_GENERATED_PAGE_PATTERNS.some((pattern) => pattern.test(url))
}

/** 学习通作业保存/提交接口（暂时保存与真实提交共用同一 URL）。 */
export function isWorkSaveOrSubmitUrl(url: string): boolean {
  return url.includes('/mooc-ans/work/addStudentWorkNewWeb')
}

/** 学习通附件上传接口。 */
export function isUploadUrl(url: string): boolean {
  return url.includes('/upload-ans/')
}

export function isWorkPromptPageUrl(url: string): boolean {
  return url.includes('/mooc-ans/mooc2/work/prompt') || url.includes('/work/prompt')
}

export interface SubmitDetectedIds {
  platformCourseId: string | null
  platformClazzId: string | null
  platformWorkId: string | null
}

export function extractSubmitDetectedIds(url: string): SubmitDetectedIds {
  try {
    const parsed = new URL(url)
    const params = new Map<string, string>()
    for (const [key, value] of parsed.searchParams.entries()) {
      const lower = key.toLowerCase()
      if (!params.has(lower) && value.trim()) params.set(lower, value.trim())
    }
    return {
      platformCourseId: params.get('courseid') ?? null,
      platformClazzId: params.get('clazzid') ?? params.get('classid') ?? null,
      platformWorkId:
        params.get('workid') ??
        params.get('workanswerid') ??
        params.get('answerid') ??
        params.get('taskrefid') ??
        null
    }
  } catch {
    return {
      platformCourseId: null,
      platformClazzId: null,
      platformWorkId: null
    }
  }
}
