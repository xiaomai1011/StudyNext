import { MAX_JWXT_TRUSTED_DOMAINS } from './constants'
import { JWXT_ADAPTER_CATALOG } from './jwxt-contract'
import { jwxtSemesterKey } from './jwxt-semester'
import type {
  JwxtAdapterKind,
  JwxtGpaSummary,
  JwxtGrade,
  JwxtScheduleAdjustment,
  ScheduleAdjustment
} from './types'

const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/
const ZFSOFT_ROUTE =
  /\/(?:xtgl|kbcx|cjcx|kwgl|xsxy|xsxxxggl)(?=\/|$)|\/(?:index_initMenu|login_slogin)\.html(?=\/|$)/i
const QZDATA_ROUTE =
  /\/(?:framework|xskb|kscj|xsks|pyfa|ggly|grxx|xsmain|xk|jxzl)(?=\/|$)|\/xsmain\.jsp(?=\/|$)/i
const KINGOSOFT_ROUTE =
  /\/(?:znpk|xscj|kssw|xsxj|wsxk|_data|sys)(?=\/|$)|\/(?:mainfrm|default|login_home)\.aspx(?=\/|$)/i
const EAMS_ROUTE =
  /\/(?:homeExt|home|loginExt|login|courseTableForStd|stdExamTable|stdDetail|myPlanCompl)(?:![^/]+)?\.action(?=\/|$)|\/teach(?=\/|$)/i
const WEBVPN_PATH_PREFIX = /^(\/https?\/[a-z0-9_-]+)(?=\/|$)/i
const WEBVPN_PROXY_PATH = /^\/https?\/[a-z0-9_-]+(?:\/|$)/i
const JWXT_ADAPTER_KINDS: ReadonlySet<string> = new Set(Object.keys(JWXT_ADAPTER_CATALOG))
const JWXT_HTML_SCAN_LIMIT = 400_000
const ZFSOFT_HTML_SIGNATURE =
  /\/jwglxt\/|xskbcx_cxXsgrkb|cjcx_cxXsgrcj|gnmkdm=N\d+|xtgl\/index_initMenu/i
const QZDATA_HTML_SIGNATURE =
  /\/jsxsd\/|id=["']kbtable["']|xnxq01id|Nsb_r_list|framework\/xsMain\.jsp/i
const KINGOSOFT_HTML_SIGNATURE =
  /\/jwweb\/|Pri_StuSel_rpt|Stu_MyScore_rpt|MAINFRM\.aspx|KINGOSOFT|青果软件/i
const EAMS_HTML_SIGNATURE =
  /new\s+TaskActivity\s*\(|courseTableForStd|\/eams\/|historyCourseGrade\.action|homeExt\.action/i

function validHostname(hostname: string): boolean {
  return hostname.length <= 253 && hostname.split('.').every((label) => HOST_LABEL.test(label))
}

export function parseHttpUrl(raw: string): URL | null {
  // Require an explicit authority; WHATWG otherwise repairs malformed URLs and
  // normalizes ambiguous IPv4 spellings. Reject userinfo even when both fields are empty.
  const value = raw.trim()
  if (/[\u0000-\u0020\u007f\\]/u.test(value)) return null
  const authority = /^https?:\/\/([a-z0-9.-]+)(?::(\d+))?(?=[/?#]|$)/i.exec(value)
  if (!authority?.[1] || (authority[2] !== undefined && Number(authority[2]) === 0)) return null
  try {
    const url = new URL(value)
    if (
      url.hostname !== authority[1].toLowerCase() ||
      !validHostname(url.hostname) ||
      /^169\.254\./.test(url.hostname)
    )
      return null
    return url
  } catch {
    return null
  }
}

export type JwxtBaseUrlResult =
  | { ok: false; error: string }
  | {
      ok: true
      baseUrl: string
      origin: string
      hostname: string
      isHttp: boolean
      adapterHint: JwxtAdapterKind
    }

function splitWebVpnPath(path: string): { prefix: string; innerPath: string } {
  const prefix = WEBVPN_PATH_PREFIX.exec(path)?.[1]
  if (!prefix) return { prefix: '', innerPath: path }
  return { prefix, innerPath: path.slice(prefix.length) || '/' }
}

function detectJwxtAdapterHintInPath(path: string): JwxtAdapterKind {
  if (/\/jwglxt(?:\/|$)|\/(?:index_initMenu|login_slogin)\.html(?:\/|$)/i.test(path)) {
    return 'zfsoft'
  }
  if (/\/jsxsd(?:\/|$)/i.test(path)) {
    return 'qzdata'
  }
  if (
    /\/jwweb(?:\/|$)|\/(?:_data\/login_home|mainfrm|znpk\/Pri_StuSel_rpt|xscj\/Stu_MyScore_rpt)\.aspx(?:\/|$)/i.test(
      path
    )
  ) {
    return 'kingosoft'
  }
  if (
    /\/eams(?:\/|$)|\/(?:homeExt|courseTableForStd|stdExamTable|myPlanCompl)(?:![^/]+)?\.action(?:\/|$)/i.test(
      path
    )
  ) {
    return 'eams'
  }
  return 'generic'
}

export function detectJwxtAdapterHintFromPath(path: string): JwxtAdapterKind {
  const { innerPath } = splitWebVpnPath(path)
  const hint = detectJwxtAdapterHintInPath(innerPath)
  if (hint !== 'generic' || innerPath === path) return hint
  return detectJwxtAdapterHintInPath(path)
}

export function normalizeJwxtBaseUrl(raw: string): JwxtBaseUrlResult {
  const url = parseHttpUrl(raw)
  if (!url) return { ok: false, error: '请输入有效的教务系统 HTTP 或 HTTPS 地址' }
  const path = url.pathname
  const { prefix, innerPath } = splitWebVpnPath(path)
  const adapterHint = detectJwxtAdapterHintFromPath(path)
  const routePattern =
    adapterHint === 'qzdata'
      ? QZDATA_ROUTE
      : adapterHint === 'kingosoft'
        ? KINGOSOFT_ROUTE
        : adapterHint === 'eams'
          ? EAMS_ROUTE
          : ZFSOFT_ROUTE
  const routeIndex = innerPath.search(routePattern)
  const innerContext = (routeIndex === -1 ? innerPath : innerPath.slice(0, routeIndex)).replace(
    /\/+$/,
    ''
  )
  const context = prefix ? `${prefix}${innerContext}`.replace(/\/+$/, '') : innerContext
  return {
    ok: true,
    baseUrl: url.origin + context,
    origin: url.origin,
    hostname: url.hostname,
    isHttp: url.protocol === 'http:',
    adapterHint
  }
}

function jwxtPagePath(pageUrl: string): string {
  const parsed = parseHttpUrl(pageUrl)
  if (parsed) return parsed.pathname
  const trimmed = pageUrl.trim()
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return '/'
  return trimmed.replace(/[?#].*$/, '') || '/'
}

export function detectJwxtAdapterHintFromHtml(
  pageUrl: string,
  rawHtml: string
): { vendor: JwxtAdapterKind; signatures: string[] } {
  const signatures: string[] = []
  const pathHint = detectJwxtAdapterHintFromPath(jwxtPagePath(pageUrl))
  if (pathHint !== 'generic') signatures.push(`url:${pathHint}`)
  const scores: Record<Exclude<JwxtAdapterKind, 'generic'>, number> = {
    zfsoft: pathHint === 'zfsoft' ? 4 : 0,
    qzdata: pathHint === 'qzdata' ? 4 : 0,
    kingosoft: pathHint === 'kingosoft' ? 4 : 0,
    eams: pathHint === 'eams' ? 4 : 0
  }
  const html = rawHtml.slice(0, JWXT_HTML_SCAN_LIMIT)
  if (ZFSOFT_HTML_SIGNATURE.test(html)) {
    scores.zfsoft += 3
    signatures.push('html:zfsoft-route')
  }
  if (QZDATA_HTML_SIGNATURE.test(html)) {
    scores.qzdata += 3
    signatures.push('html:qzdata-jsxsd')
  }
  if (KINGOSOFT_HTML_SIGNATURE.test(html)) {
    scores.kingosoft += 3
    signatures.push('html:kingosoft-aspx')
  }
  if (EAMS_HTML_SIGNATURE.test(html)) {
    scores.eams += 3
    signatures.push('html:eams-action')
  }
  const best = (
    Object.entries(scores) as Array<[Exclude<JwxtAdapterKind, 'generic'>, number]>
  ).reduce<[Exclude<JwxtAdapterKind, 'generic'>, number] | null>((current, entry) => {
    if (!current || entry[1] > current[1]) return entry
    return current
  }, null)
  if (best && best[1] > 0) {
    return { vendor: best[0], signatures: [...new Set(signatures)] }
  }
  return { vendor: 'generic', signatures: [...new Set(signatures)] }
}

function isJwxtAdapterKind(value: unknown): value is JwxtAdapterKind {
  return typeof value === 'string' && JWXT_ADAPTER_KINDS.has(value)
}

export function resolveEffectiveJwxtAdapterKind(
  baseUrl: string | null | undefined,
  override?: JwxtAdapterKind | null,
  detectedKind?: JwxtAdapterKind | null
): JwxtAdapterKind {
  if (isJwxtAdapterKind(override)) return override
  if (baseUrl) {
    const normalized = normalizeJwxtBaseUrl(baseUrl)
    if (normalized.ok && normalized.adapterHint !== 'generic') return normalized.adapterHint
  }
  if (isJwxtAdapterKind(detectedKind) && detectedKind !== 'generic') return detectedKind
  return 'generic'
}

export function isJwxtSamePortalOriginOrTrustedWebVpn(
  candidateUrl: string,
  baseUrl: string,
  trustedDomains: readonly string[]
): boolean {
  const candidate = parseHttpUrl(candidateUrl)
  if (!candidate || candidate.username || candidate.password) return false
  if (candidate.hostname.startsWith('169.254.')) return false
  const base = parseHttpUrl(baseUrl)
  if (base && base.hostname === candidate.hostname && base.port === candidate.port) return true
  const trusted = normalizeJwxtTrustedDomains(trustedDomains).some(
    (domain) => candidate.hostname === domain || candidate.hostname.endsWith(`.${domain}`)
  )
  if (!trusted) return false
  const path = candidate.pathname
  return WEBVPN_PROXY_PATH.test(path) || detectJwxtAdapterHintFromPath(path) !== 'generic'
}

export function normalizeJwxtLoginEntryUrl(
  raw: string
):
  | { ok: true; url: string; origin: string; hostname: string; isHttp: boolean }
  | { ok: false; error: string } {
  const url = /[\u0000-\u001f\u007f]/u.test(raw) ? null : parseHttpUrl(raw)
  if (!url) return { ok: false, error: '请输入有效的教务登录入口 HTTP 或 HTTPS 地址' }
  return {
    ok: true,
    url: url.origin + url.pathname + url.search,
    origin: url.origin,
    hostname: url.hostname,
    isHttp: url.protocol === 'http:'
  }
}

export function normalizeJwxtTrustedDomains(raw: readonly string[]): string[] {
  const domains = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const hostname = item.trim().toLowerCase()
    if (
      validHostname(hostname) &&
      hostname.includes('.') &&
      /\.[a-z][a-z0-9-]*$/.test(hostname) &&
      !IPV4.test(hostname)
    ) {
      domains.add(hostname)
    }
    if (domains.size === MAX_JWXT_TRUSTED_DOMAINS) break
  }
  return [...domains]
}

export function isJwxtUrlAllowed(
  rawUrl: string,
  configuredBaseUrl: string | null,
  trustedDomains: readonly string[],
  configuredLoginEntryUrl?: string | null
): boolean {
  const url = parseHttpUrl(rawUrl)
  if (!url) return false
  const base = configuredBaseUrl ? parseHttpUrl(configuredBaseUrl) : null
  // A configured non-default port must match. Otherwise either scheme's default
  // port is allowed, so an explicitly configured HTTP portal can upgrade to HTTPS.
  if (base && base.hostname === url.hostname && base.port === url.port) return true
  const entry = configuredLoginEntryUrl ? parseHttpUrl(configuredLoginEntryUrl) : null
  if (entry && entry.hostname === url.hostname && entry.port === url.port) return true
  return normalizeJwxtTrustedDomains(trustedDomains).some(
    (domain) => url.hostname === domain || url.hostname.endsWith('.' + domain)
  )
}

export function maskStudentId(raw: string | null | undefined): string | null {
  const value = raw?.trim()
  if (!value) return null
  const chars = [...value]
  if (chars.length <= 3) return '***'
  const visible =
    chars.length >= 8
      ? Math.min(4, Math.floor((chars.length - 1) / 2))
      : Math.floor(chars.length / 3)
  return (
    chars.slice(0, visible).join('') +
    (chars.length >= 8 ? '****' : '***') +
    chars.slice(-visible).join('')
  )
}

function numericScore(grade: JwxtGrade): number | null {
  if (grade.numericScore !== null && Number.isFinite(grade.numericScore)) return grade.numericScore
  const score = grade.score.trim()
  return /^\d+(?:\.\d+)?$/.test(score) ? Number(score) : null
}

function passedGrade(grade: JwxtGrade, score: number | null): boolean | null {
  if (grade.passed !== null) return grade.passed
  if (score !== null) return score >= 60
  const label = grade.score.trim().toUpperCase()
  if (/^[A-D][+-]?$|^P$|^(优秀|良好|中等|及格|合格|通过)$/.test(label)) return true
  if (/^F$|^(不及格|不合格|未通过)$/.test(label)) return false
  return null
}

function summarizeGrades(grades: readonly JwxtGrade[]) {
  let gpaPoints = 0
  let gpaCredits = 0
  let scorePoints = 0
  let scoreCredits = 0
  let totalCredits = 0
  let earnedCredits = 0
  let passedCount = 0
  let failedCount = 0
  let retakeCount = 0
  for (const grade of grades) {
    const credit =
      grade.credit !== null && Number.isFinite(grade.credit) && grade.credit > 0 ? grade.credit : 0
    const score = numericScore(grade)
    const passed = passedGrade(grade, score)
    totalCredits += credit
    if (passed === true) {
      earnedCredits += credit
      passedCount++
    } else if (passed === false) failedCount++
    if (grade.retake) retakeCount++
    if (grade.gpa !== null && Number.isFinite(grade.gpa)) {
      gpaPoints += grade.gpa * credit
      gpaCredits += credit
    }
    if (score !== null && Number.isFinite(score)) {
      scorePoints += score * credit
      scoreCredits += credit
    }
  }
  return {
    weightedGpa: gpaCredits > 0 ? gpaPoints / gpaCredits : null,
    weightedAverageScore: scoreCredits > 0 ? scorePoints / scoreCredits : null,
    totalCredits,
    earnedCredits,
    courseCount: grades.length,
    passedCount,
    failedCount,
    retakeCount
  }
}

export function computeJwxtGpaSummary(grades: readonly JwxtGrade[]): JwxtGpaSummary {
  const semesters = new Map<string, JwxtGrade[]>()
  for (const grade of grades) {
    const group = semesters.get(grade.semester)
    if (group) group.push(grade)
    else semesters.set(grade.semester, [grade])
  }
  const bySemester = [...semesters]
    .sort(([a], [b]) => jwxtSemesterKey(a).localeCompare(jwxtSemesterKey(b)) || a.localeCompare(b))
    .map(([semester, items]) => {
      const { weightedGpa, earnedCredits, courseCount } = summarizeGrades(items)
      return { semester, weightedGpa, earnedCredits, courseCount }
    })
  return { ...summarizeGrades(grades), bySemester }
}

export function mergeEffectiveScheduleAdjustments(
  manual: readonly ScheduleAdjustment[] | undefined,
  jwxt: readonly JwxtScheduleAdjustment[]
): ScheduleAdjustment[] {
  const byDate = new Map<string, ScheduleAdjustment>()
  for (const { updatedAt: _updatedAt, ...rule } of jwxt) byDate.set(rule.date, rule)
  for (const rule of manual ?? []) byDate.set(rule.date, rule)
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}
