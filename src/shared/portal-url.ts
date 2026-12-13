import {
  ALLOWED_PORTAL_HOSTS,
  UNIPUS_ALLOWED_PORTAL_HOSTS,
  UNIPUS_CONTENT_ORIGIN,
  UNIPUS_LEGACY_COURSEWARE_PATH
} from './constants'
import type { PlatformId } from './types'

export function isValidDnsHostname(hostname: string): boolean {
  return (
    hostname.length <= 253 &&
    hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
}

export function isAllowedPortalUrl(rawUrl: string, platform: PlatformId = 'chaoxing'): boolean {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    const hostname = url.hostname.toLocaleLowerCase()
    if (platform === 'unipus') {
      return (
        !url.port &&
        isValidDnsHostname(hostname) &&
        UNIPUS_ALLOWED_PORTAL_HOSTS.some((domain) => hostname.endsWith(`.${domain}`))
      )
    }
    return ALLOWED_PORTAL_HOSTS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    )
  } catch {
    return false
  }
}

export function detectPortalPlatform(rawUrl: string): PlatformId | null {
  if (isAllowedPortalUrl(rawUrl)) return 'chaoxing'
  return isAllowedPortalUrl(rawUrl, 'unipus') ? 'unipus' : null
}

/**
 * Some Chaoxing entry pages still redirect from https to http (for example
 * https://i.chaoxing.com/ -> http://i.chaoxing.com/base). The isolated view only
 * accepts HTTPS, so upgrade the same host/path instead of blocking the login
 * flow. Returns null when the URL is not a Chaoxing host or already HTTPS.
 */
export function upgradePortalHttpUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'http:') return null
    if (url.username || url.password) return null
    const hostname = url.hostname.toLocaleLowerCase()
    const allowed = ALLOWED_PORTAL_HOSTS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    )
    if (!allowed) return null
    url.protocol = 'https:'
    return url.toString()
  } catch {
    return null
  }
}

/**
 * Normalizes a task/course URL against the same strict Portal allowlist used by
 * PortalService.openUrl(): official HTTP Chaoxing/Xuexitong URLs are upgraded
 * to HTTPS, while any non-allowlisted or credentialed URL returns null.
 */
export function normalizePortalTargetUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  const candidate = upgradePortalHttpUrl(trimmed) ?? trimmed
  return detectPortalPlatform(candidate) ? candidate : null
}

/** Recognize obsolete 5.0 destinations even in rows saved before dual-shell support. */
export function isUnipusLegacyV3CoursewareUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return (
      url.origin === UNIPUS_CONTENT_ORIGIN &&
      !url.username &&
      !url.password &&
      url.pathname === UNIPUS_LEGACY_COURSEWARE_PATH &&
      /^#\/course-v3:[^/?#]+(?:\/|$)/.test(decodeURIComponent(url.hash))
    )
  } catch {
    return false
  }
}

export function unipusChapterResourceDetailUrl(
  chapterExternalId: string | null | undefined,
  fallbackCourseUrl: string | null | undefined
): string | null {
  const resourceId = /^unipus:unit:([A-Za-z0-9_-]{1,100}):/.exec(chapterExternalId ?? '')?.[1]
  if (resourceId) return `https://uai.unipus.cn/app/cmgt/resource-detail/${resourceId}`
  const fallback = normalizePortalTargetUrl(fallbackCourseUrl)
  if (!fallback || isUnipusAuthInterruptionUrl(fallback)) return null
  const url = new URL(fallback)
  return url.origin === 'https://uai.unipus.cn' &&
    /^\/app\/cmgt\/resource-detail\/[A-Za-z0-9_-]{1,100}\/?$/.test(url.pathname)
    ? fallback
    : null
}

export function resolveUnipusPortalTargetUrl(
  candidateUrl: string | null | undefined,
  fallbackCourseUrl: string | null | undefined
): string | null {
  const candidate = normalizePortalTargetUrl(candidateUrl)
  if (candidate && isUnipusLegacyV3CoursewareUrl(candidate))
    return unipusChapterResourceDetailUrl(null, fallbackCourseUrl) ?? candidate
  return candidate
}

export function isUnipusAuthInterruptionUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    const path = `${url.pathname}${url.hash}`
    return (
      url.searchParams.get('logout')?.toLowerCase() === 'true' ||
      url.hostname === 'sso.unipus.cn' ||
      /(?:^|\.)geetest(?:\.|$)/i.test(url.hostname) ||
      /(?:^|[?&])logout=true(?:[&#]|$)/i.test(url.hash) ||
      /(?:^|[/#])(?:login|signin|sso|logout|signout|geetest|captcha|kickout|kick-v2|security[-_]?(?:check|challenge))(?:\.html?)?(?=[/#?]|$)/i.test(
        path
      )
    )
  } catch {
    return false
  }
}

/** Login routes can be temporary SSO hops, unlike explicit logout or challenges. */
export function isUnipusHardAuthInterruptionUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    const path = `${url.pathname}${url.hash}`
    return (
      url.searchParams.get('logout')?.toLowerCase() === 'true' ||
      /(?:^|[?&])logout=true(?:[&#]|$)/i.test(url.hash) ||
      /(?:^|\.)geetest(?:\.|$)/i.test(url.hostname) ||
      /(?:^|[/#])(?:logout|signout|geetest|captcha|kickout|kick-v2|security[-_]?(?:check|challenge))(?:\.html?)?(?=[/#?]|$)/i.test(
        path
      )
    )
  } catch {
    return false
  }
}

/** The path identifies the homework. Query parameters select its version and type. */
export function unipusHomeworkPath(rawUrl: string): string | null {
  if (!isAllowedPortalUrl(rawUrl, 'unipus') || isUnipusAuthInterruptionUrl(rawUrl)) return null
  const url = new URL(rawUrl)
  if (url.origin !== 'https://uai.unipus.cn') return null
  const path = url.pathname.replace(/\/$/, '')
  return /^\/app\/homework\/my-homework\/do\/[A-Za-z0-9_-]{1,100}$/.test(path) ? path : null
}

/** Compare the official route and the assignment parameters supplied in the task link. */
export function matchesUnipusHomeworkUrl(actual: string, target: string): boolean {
  const path = unipusHomeworkPath(actual)
  if (!path || path !== unipusHomeworkPath(target)) return false
  const expected = new URL(target)
  const current = new URL(actual)
  return ['workType', 'versionId'].every(
    (key) =>
      !expected.searchParams.has(key) ||
      expected.searchParams.get(key) === current.searchParams.get(key)
  )
}

/**
 * Detects Chaoxing passport or campus SSO login redirect URLs.
 */
export function isPortalLoginUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
    const hostname = parsed.hostname.toLocaleLowerCase()
    const path = parsed.pathname.toLocaleLowerCase()
    return (
      hostname.startsWith('passport') ||
      hostname.includes('login') ||
      /\/login|\/signin|\/cas\/|\/mlogin(\/|$|\.)/i.test(path)
    )
  } catch {
    return false
  }
}
