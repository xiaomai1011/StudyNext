import { MAX_JWXT_TRUSTED_DOMAINS } from './constants'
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

export function normalizeJwxtBaseUrl(raw: string): JwxtBaseUrlResult {
  const url = parseHttpUrl(raw)
  if (!url) return { ok: false, error: '请输入有效的教务系统 HTTP 或 HTTPS 地址' }
  const path = url.pathname
  const adapterHint = /\/jwglxt(?:\/|$)|\/(?:index_initMenu|login_slogin)\.html(?:\/|$)/i.test(path)
    ? 'zfsoft'
    : 'generic'
  const routeIndex = path.search(ZFSOFT_ROUTE)
  const context = (routeIndex === -1 ? path : path.slice(0, routeIndex)).replace(/\/+$/, '')
  return {
    ok: true,
    baseUrl: url.origin + context,
    origin: url.origin,
    hostname: url.hostname,
    isHttp: url.protocol === 'http:',
    adapterHint
  }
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
