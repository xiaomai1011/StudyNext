import {
  UNIPUS_CONTENT_ORIGIN,
  UNIPUS_IPUBLISH_COURSEWARE_PATH,
  UNIPUS_LEGACY_COURSEWARE_PATH
} from '@shared/constants'
import { redactUnipusCredentialText } from '@shared/diagnostics'
import { isUnipusAuthInterruptionUrl } from '@shared/portal-url'

export { UNIPUS_CONTENT_ORIGIN, UNIPUS_IPUBLISH_COURSEWARE_PATH, UNIPUS_LEGACY_COURSEWARE_PATH }
export const UNIPUS_COURSEWARE_PATH = UNIPUS_LEGACY_COURSEWARE_PATH
export const UNIPUS_RESOURCE_ORIGIN = 'https://uai.unipus.cn'

export const SECRET_LINK_KEY =
  /auth|token|jwt|cookie|secret|credential|api[-_]?key|password|passwd|pwd|ticket|signature|(^|[-_])sign($|[-_])|session|portal_state_persistent|^rt$|ssoid|openid|userid|uid|school|schid|phone|mobile|email|logout/i
export const SECRET_LINK_VALUE =
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:bearer|basic)\s/i
export const NESTED_LINK_VALUE = /:\/\/|[?&][^=]+=/i

const SAFE_ROUTING_ID = /^[A-Za-z0-9_-]{1,100}$/
const ROUTING_PARAMS = [
  'cid',
  'appid',
  'theme',
  'aitutorialId',
  'cloudCurriculaId',
  'source',
  'courseResourceId'
]
const CALLBACK_PARAMS = ['backId', 'courseResourceId']

export function isUnipusCourseInstanceId(value: string): boolean {
  return /^[A-Za-z0-9_.:+-]{1,180}$/.test(value) && value !== '.' && value !== '..'
}

export function isUnipusV3CourseInstanceId(value: string): boolean {
  return isUnipusCourseInstanceId(value) && value.startsWith('course-v3:')
}

export function unipusCourseResourceId(rawUrl: string | null): string | null {
  if (!rawUrl) return null
  try {
    const url = new URL(rawUrl)
    if (url.origin !== UNIPUS_RESOURCE_ORIGIN || url.username || url.password) return null
    return (
      /^\/app\/cmgt\/resource-detail\/([A-Za-z0-9_-]{1,100})\/?$/.exec(url.pathname)?.[1] ?? null
    )
  } catch {
    return null
  }
}

type CoursewareShell = 'ipublish' | 'exploration'

export function unipusCoursewareShell(url: URL): CoursewareShell | null {
  if (url.origin !== UNIPUS_CONTENT_ORIGIN || url.username || url.password) return null
  if (url.pathname === UNIPUS_IPUBLISH_COURSEWARE_PATH) return 'ipublish'
  if (url.pathname === UNIPUS_LEGACY_COURSEWARE_PATH) return 'exploration'
  return null
}

function singleRoutingId(params: URLSearchParams, key: string): string | null {
  const [value, duplicate] = params.getAll(key)
  return value && duplicate === undefined && SAFE_ROUTING_ID.test(value) ? value : null
}

export function sanitizeUnipusCoursewareCallback(raw: string): string | null {
  if (raw.length > 4096) return null
  try {
    const url = new URL(raw)
    if (
      url.origin !== UNIPUS_RESOURCE_ORIGIN ||
      url.username ||
      url.password ||
      url.hash ||
      isUnipusAuthInterruptionUrl(url.href)
    )
      return null
    const path = decodeURIComponent(url.pathname)
    if (
      SECRET_LINK_VALUE.test(path) ||
      redactUnipusCredentialText(path) !== path ||
      NESTED_LINK_VALUE.test(path)
    )
      return null
    for (const [key, value] of url.searchParams) {
      // URLSearchParams already decoded once; reject another encoded nested URL or secret.
      const decoded = decodeURIComponent(value)
      if (
        SECRET_LINK_KEY.test(decodeURIComponent(key)) ||
        SECRET_LINK_VALUE.test(decoded) ||
        NESTED_LINK_VALUE.test(decoded) ||
        redactUnipusCredentialText(decoded) !== decoded ||
        /%[0-9a-f]{2}/i.test(decoded)
      )
        return null
    }
    const safe = new URL(UNIPUS_RESOURCE_ORIGIN)
    // Assigning pathname (rather than resolving it as a URL) is important for //-prefixed paths.
    safe.pathname = url.pathname
    for (const key of CALLBACK_PARAMS) {
      const value = singleRoutingId(url.searchParams, key)
      if (value) safe.searchParams.set(key, value)
    }
    return safe.href
  } catch {
    return null
  }
}

export function parseUnipusCoursewareBaseUrl(rawUrl: string) {
  if (rawUrl.length > 4096) return null
  try {
    const url = new URL(rawUrl)
    const shell = unipusCoursewareShell(url)
    const classId = singleRoutingId(url.searchParams, 'cid')
    if (!shell || !classId) return null
    const base = new URL(url.pathname, UNIPUS_CONTENT_ORIGIN)
    for (const key of ROUTING_PARAMS) {
      const value = singleRoutingId(url.searchParams, key)
      if (value) base.searchParams.set(key, value)
    }
    const [callback, duplicate] = url.searchParams.getAll('sourceCallBackUrl')
    if (callback && duplicate === undefined) {
      const safe = sanitizeUnipusCoursewareCallback(callback)
      if (safe) base.searchParams.set('sourceCallBackUrl', safe)
    }
    return {
      shell,
      classId,
      courseResourceId: singleRoutingId(base.searchParams, 'courseResourceId'),
      baseUrl: base.href
    }
  } catch {
    return null
  }
}

export function unipusCoursewareContext(rawUrl: string) {
  const base = parseUnipusCoursewareBaseUrl(rawUrl)
  if (!base) return null
  try {
    const instance = /^#\/([^/]+)\/courseware(?:\/|$)/.exec(new URL(rawUrl).hash)?.[1]
    const courseInstanceId = instance && decodeURIComponent(instance)
    return courseInstanceId && isUnipusCourseInstanceId(courseInstanceId)
      ? { ...base, courseInstanceId }
      : null
  } catch {
    return null
  }
}

export function buildUnipusCoursewareUrl(
  baseUrl: string,
  courseInstanceId: string,
  path: string
): string | null {
  const base = parseUnipusCoursewareBaseUrl(baseUrl)
  if (
    !base ||
    !isUnipusCourseInstanceId(courseInstanceId) ||
    path.length > 2_000 ||
    !path.split('/').every((segment) => SAFE_ROUTING_ID.test(segment))
  )
    return null
  return `${base.baseUrl}#/${courseInstanceId}/courseware/${path}`
}

export function preferredUnipusCoursewareBaseUrl(
  courseResourceId: string,
  classId: string | null | undefined,
  courseInstanceId: string | null | undefined,
  ...candidates: (string | null | undefined)[]
): string | null {
  const allowLegacy = !courseInstanceId || !isUnipusV3CourseInstanceId(courseInstanceId)
  let legacy: string | null = null
  for (const candidate of candidates) {
    if (!candidate) continue
    const base = parseUnipusCoursewareBaseUrl(candidate)
    if (
      !base ||
      (classId && classId !== base.classId) ||
      (base.courseResourceId && courseResourceId !== base.courseResourceId)
    )
      continue
    if (base.shell === 'ipublish') return base.baseUrl
    if (allowLegacy) legacy ??= base.baseUrl
  }
  return legacy
}
