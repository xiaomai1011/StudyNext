import { isUnipusAuthInterruptionUrl } from '@shared/portal-url'
import { UserFacingError } from '../../lib/errors'
import { isUnipusJwt, readUnipusRefreshToken, unipusTokenExpiry } from './tokens'
import type { UnipusAuthContext, UnipusCourseDetailRequest, UnipusHomeworkStatus } from './types'

const UCLOUD = 'https://ucloud.unipus.cn'
const UAI = 'https://uai.unipus.cn'
const UCONTENT = 'https://ucontent.unipus.cn'
const REFRESH_JWT_URL = 'https://sso.unipus.cn/sso/4.0/sso/refresh_jwt'
const REQUEST_TIMEOUT_MS = 15_000
const CONTENT_TIMEOUT_MS = 5_000

export type UnipusRefreshResult =
  | {
      status: 'ok'
      jwt: string
      jwtExpire: number | null
      rt: string | null
      rtExpire: number | null
    }
  | { status: 'interactive' | 'rejected' | 'retryable' }

export type UnipusFetch = (url: string, init: RequestInit) => Promise<Response>

class UnipusInteractiveAuthError extends UserFacingError {}

export function unipusAuthExpired(interactive = false): UserFacingError {
  const ErrorType = interactive ? UnipusInteractiveAuthError : UserFacingError
  return new ErrorType('UNIPUS_AUTH_EXPIRED', 'U校园登录已过期或需要安全验证，请重新登录。')
}

export function isUnipusAuthInterrupted(error: unknown): boolean {
  return error instanceof UnipusInteractiveAuthError
}

const AUTH_FAILURE =
  /^(?:401\d{0,4}|403\d{0,4}|unauthorized|forbidden|not[_ -]?(?:logged[_ -]?in|authenticated)|login[_ -]?required|(?:auth|session)[_ -]?expired|token[_ -]?(?:invalid|expired)|(?:invalid|expired)[_ -]?token)$/i
const AUTH_MESSAGE =
  /未登录|登录(?:已)?(?:过期|失效)|重新登录|unauthori[sz]ed|forbidden|(?:invalid|expired)[ _-]+(?:jwt|token)|(?:jwt|token)[ _-]+(?:is[ _-]+)?(?:invalid|expired)/i
const INTERACTIVE_CODE = /^(?:kick(?:ed)?[_ -]?(?:out|v2)|geetest|captcha|challenge)$/i
const INTERACTIVE_MESSAGE =
  /异地登录|被踢下线|验证码|安全验证|风控|kick[_ -]?(?:out|v2)|captcha|geetest/i
const LOGIN_FORM = /<form[^>]*["'/](?:login|signin)\b/i
const MANUAL_REDIRECT_ERROR =
  /redirect\s+was\s+cancell?ed|ERR_(?:UNSAFE_REDIRECT|TOO_MANY_REDIRECTS)/i

function responseRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function authFailure(root: Record<string, unknown>): 'expired' | 'interactive' | null {
  let expired = false
  for (const candidate of [root, root.value, root.rs, root.data, root.error].map(responseRecord)) {
    if (!candidate) continue
    const codes = ['code', 'errorCode', 'status', 'type', 'event'].map((key) => candidate[key])
    const messages = ['message', 'msg', 'error', 'detail'].map((key) => candidate[key])
    if (
      codes.some((value) => typeof value === 'string' && INTERACTIVE_CODE.test(value)) ||
      messages.some((value) => typeof value === 'string' && INTERACTIVE_MESSAGE.test(value)) ||
      ['redirect', 'redirectUrl', 'loginUrl', 'url'].some((key) => {
        const value = candidate[key]
        return typeof value === 'string' && isAuthRedirect(value, UCLOUD)
      })
    ) {
      return 'interactive'
    }
    expired ||=
      codes.some(
        (value) =>
          (typeof value === 'number' || typeof value === 'string') &&
          AUTH_FAILURE.test(String(value))
      ) || messages.some((value) => typeof value === 'string' && AUTH_MESSAGE.test(value))
  }
  return expired ? 'expired' : null
}

function responseError(payload: unknown): UserFacingError | null {
  const root = responseRecord(payload)
  if (!root) return null
  const failure = authFailure(root)
  if (failure) return unipusAuthExpired(failure === 'interactive')
  if ((root.code !== undefined && root.code !== 1 && root.code !== '1') || root.success === false) {
    return new UserFacingError('UNIPUS_RESPONSE', 'U校园接口返回了失败状态。')
  }
  return null
}

function isAuthRedirect(location: string, base: string): boolean {
  try {
    return isUnipusAuthInterruptionUrl(new URL(location, base).href)
  } catch {
    return false
  }
}

/** Only fixed official read and refresh endpoints receive credentials. Never follow redirects. */
export class UnipusClient {
  constructor(private readonly fetch: UnipusFetch) {}

  check(auth: UnipusAuthContext, signal: AbortSignal): Promise<unknown> {
    return this.request(
      auth,
      signal,
      `${UCLOUD}/api/portal_api/modules/platform`,
      undefined,
      '39',
      true
    )
  }

  async refreshJwt(rt: string, signal: AbortSignal): Promise<UnipusRefreshResult> {
    signal.throwIfAborted()
    if (!readUnipusRefreshToken(rt)) return { status: 'rejected' }
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    try {
      const response = await this.fetch(REFRESH_JWT_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ rt }),
        signal: requestSignal,
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store'
      })
      requestSignal.throwIfAborted()
      if (
        response.redirected ||
        response.type === 'opaqueredirect' ||
        (response.status >= 300 && response.status < 400) ||
        (response.url && response.url !== REFRESH_JWT_URL)
      ) {
        void response.body?.cancel().catch(() => undefined)
        return { status: 'interactive' }
      }
      const rejected = response.status === 401 || response.status === 403
      if (response.status >= 500) {
        void response.body?.cancel().catch(() => undefined)
        return { status: 'retryable' }
      }

      const body = await response.text()
      requestSignal.throwIfAborted()
      let root: Record<string, unknown> | null
      try {
        root = responseRecord(JSON.parse(body))
      } catch {
        if (INTERACTIVE_MESSAGE.test(body) || LOGIN_FORM.test(body))
          return { status: 'interactive' }
        return { status: rejected ? 'rejected' : 'retryable' }
      }
      const failure = root && authFailure(root)
      if (failure === 'interactive') return { status: 'interactive' }
      if (rejected || failure === 'expired') return { status: 'rejected' }
      if (!response.ok || !root || root.success === false) return { status: 'retryable' }
      const { code } = root
      if (code !== undefined && code !== 0 && code !== '0' && code !== 1 && code !== '1')
        return { status: 'retryable' }
      const result = responseRecord(root.rs ?? root.data ?? root)
      if (!result || result.success === false || !isUnipusJwt(result.jwt))
        return { status: 'retryable' }
      return {
        status: 'ok',
        jwt: result.jwt,
        jwtExpire: unipusTokenExpiry(result.jwtExpire),
        rt: readUnipusRefreshToken(result.rt),
        rtExpire: unipusTokenExpiry(result.rtExpire)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof Error && MANUAL_REDIRECT_ERROR.test(error.message))
        return { status: 'interactive' }
      // Upstream errors may contain request/response credentials; never surface them.
      return { status: 'retryable' }
    }
  }

  courses(auth: UnipusAuthContext, signal: AbortSignal): Promise<unknown> {
    return this.request(auth, signal, `${UAI}/api/cmgt/course/getCourseListByStudent`)
  }

  strategy(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    id: string,
    courseResourceId: string
  ): Promise<unknown> {
    return this.request(auth, signal, `${UAI}/api/tla/courseStudyStrategy/detail`, {
      id,
      courseResourceId
    })
  }

  detail(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    input: UnipusCourseDetailRequest
  ): Promise<unknown> {
    return this.request(auth, signal, `${UAI}/api/tla/courseStudy/courseDetail`, input)
  }

  courseOutline(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    courseInstanceId: string
  ): Promise<unknown> {
    return this.requestContent(
      auth,
      signal,
      `${UCONTENT}/course/api/course/${encodeURIComponent(courseInstanceId)}/default`
    )
  }

  courseProgress(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    courseInstanceId: string
  ): Promise<unknown> {
    return this.requestContent(
      auth,
      signal,
      `${UCONTENT}/course/api/v2/course_progress/${encodeURIComponent(courseInstanceId)}/${encodeURIComponent(auth.openId)}/default/`
    )
  }

  score(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    courseInstanceId: string,
    classId: string
  ): Promise<unknown> {
    return this.request(auth, signal, `${UAI}/api/lsa-sc/student/score/user-score`, {
      courseInstanceId,
      classId
    })
  }

  materials(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    courseId: string,
    classId: string
  ): Promise<unknown> {
    const params = new URLSearchParams({ courseId, classId })
    return this.request(
      auth,
      signal,
      `${UAI}/api/cmgt/course/external-file/user/classCourseFile?${params}`
    )
  }

  homework(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    status: UnipusHomeworkStatus,
    pageNum: number,
    pageSize: number
  ): Promise<unknown> {
    return this.request(
      auth,
      signal,
      `${UAI}/api/hwucs/student/work/list`,
      { pageNum, pageSize, status },
      '34'
    )
  }

  homeworkAggregation(auth: UnipusAuthContext, signal: AbortSignal): Promise<unknown> {
    return this.request(auth, signal, `${UCLOUD}/api/portal/v1/homework/student-aggregation`)
  }

  exams(auth: UnipusAuthContext, signal: AbortSignal): Promise<unknown> {
    return this.request(auth, signal, `${UCLOUD}/api/portal/v1/exam/student-exams`)
  }

  notices(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    pageNum: number,
    pageSize: number
  ): Promise<unknown> {
    return this.request(auth, signal, `${UAI}/api/nca/notification/searchMessageList`, {
      pageNum,
      pageSize
    })
  }

  private send(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    url: string,
    body?: object,
    appId = '39'
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: auth.authorization.replace(/^Bearer\s+/i, ''),
      'u-openid': auth.openId,
      'u-school': auth.schoolId,
      'u-app-id': appId,
      'u-platform': '2'
    }
    if (body) headers['Content-Type'] = 'application/json'
    return this.fetch(url, {
      method: body ? 'POST' : 'GET',
      ...(body ? { body: JSON.stringify(body) } : {}),
      headers,
      signal,
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store'
    })
  }

  /** Courseware authorization failures must stay local to the optional enrichment. */
  private async requestContent(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    url: string
  ): Promise<unknown> {
    signal.throwIfAborted()
    if (auth.jwtExpire !== null && auth.jwtExpire <= Date.now()) return null
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(CONTENT_TIMEOUT_MS)])
    try {
      const response = await this.send(auth, requestSignal, url)
      signal.throwIfAborted()
      if (response.status !== 200 || response.redirected) {
        void response.body?.cancel().catch(() => undefined)
        return null
      }
      const payload: unknown = await response.json()
      requestSignal.throwIfAborted()
      return payload
    } catch {
      signal.throwIfAborted()
      return null
    }
  }

  private async request(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    url: string,
    body?: object,
    appId = '39',
    checkingAuth = false
  ): Promise<unknown> {
    signal.throwIfAborted()
    if (auth.jwtExpire !== null && auth.jwtExpire <= Date.now()) throw unipusAuthExpired()
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const requestSignal = AbortSignal.any([signal, deadline])
    try {
      const response = await this.send(auth, requestSignal, url, body, appId)
      const location = response.headers.get('location')
      if (
        response.redirected ||
        response.type === 'opaqueredirect' ||
        (response.status >= 300 && response.status < 400) ||
        (location && isAuthRedirect(location, url)) ||
        (response.url && isAuthRedirect(response.url, url))
      ) {
        void response.body?.cancel().catch(() => undefined)
        // Chromium can hide the redirect target. Do not attempt silent renewal.
        throw unipusAuthExpired(true)
      }
      const unauthorized = response.status === 401 || response.status === 403
      if (unauthorized && !checkingAuth) {
        void response.body?.cancel().catch(() => undefined)
        throw unipusAuthExpired()
      }
      if (!response.ok && !unauthorized) {
        void response.body?.cancel().catch(() => undefined)
        throw new UserFacingError('UNIPUS_HTTP', `U校园接口请求失败（HTTP ${response.status}）。`)
      }
      const text = await response.text()
      requestSignal.throwIfAborted()
      let payload: unknown
      try {
        payload = JSON.parse(text)
      } catch {
        if (INTERACTIVE_MESSAGE.test(text) || LOGIN_FORM.test(text)) throw unipusAuthExpired(true)
        if (unauthorized || AUTH_MESSAGE.test(text)) throw unipusAuthExpired()
        throw new UserFacingError('UNIPUS_RESPONSE', '无法解析 U校园接口响应。')
      }
      if (unauthorized) {
        const root = responseRecord(payload)
        throw unipusAuthExpired(root !== null && authFailure(root) === 'interactive')
      }
      if (payload === null || typeof payload !== 'object') {
        throw new UserFacingError('UNIPUS_RESPONSE', '无法解析 U校园接口响应。')
      }
      const error = responseError(payload)
      if (error) throw error
      return payload
    } catch (error) {
      signal.throwIfAborted()
      if (deadline.aborted) throw new UserFacingError('UNIPUS_TIMEOUT', 'U校园接口请求超时。')
      if (error instanceof UserFacingError) throw error
      // Electron 45 net.fetch can reject manual 3xx responses before exposing Location.
      if (error instanceof Error && MANUAL_REDIRECT_ERROR.test(error.message))
        throw unipusAuthExpired(true)
      throw new UserFacingError('UNIPUS_NETWORK', '无法连接 U校园，请检查网络后重试。')
    }
  }
}
