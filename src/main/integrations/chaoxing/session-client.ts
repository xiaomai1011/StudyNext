import { net, session } from 'electron'
import type { Session } from 'electron'
import { PORTAL_PARTITION } from '@shared/constants'
import { isAllowedPortalUrl } from '../../portal/security'
import { abortableDelay } from './concurrency'

export type SessionTransport = 'session_fetch' | 'net_request'

export interface SessionHttpRequest {
  url: string
  method?: 'GET' | 'POST'
  form?: Record<string, string>
  /** JSON 请求体；仅在未设置 `form` 时生效，用于平台 PC Web 的 JSON 只读接口。 */
  jsonBody?: unknown
  referer?: string
  accept?: string
  transport?: SessionTransport
  signal?: AbortSignal
}

export interface SessionHttpResponse {
  status: number
  finalUrl: string
  body: string
  transport: SessionTransport
}

export class SessionRequestTimeoutError extends Error {
  override readonly name = 'SessionRequestTimeoutError'

  constructor() {
    super('请求超时')
  }
}

/**
 * 初始地址或任意一跳重定向目标不在学习通白名单内。
 *
 * 这类错误绝不能重试，也不能回退到 `net_request`，否则等于绕过白名单。
 */
export class PortalUrlBlockedError extends Error {
  override readonly name = 'PortalUrlBlockedError'
}

export interface SessionHttpClient {
  request(input: SessionHttpRequest): Promise<SessionHttpResponse>
  countCookieDomains(): Promise<number>
}

const MAX_BODY_BYTES = 5 * 1024 * 1024
const REQUEST_TIMEOUT_MS = 20_000
/** 手动跟随重定向的最大跳数；超过即视为重定向环/异常跳转。 */
const MAX_REDIRECTS = 10

/**
 * 用 Portal 的持久 Session 发只读请求。
 *
 * 关键点：请求与 Portal WebContentsView 共用 `persist:studynext-portal`，
 * 因此用户本人在 Portal 里登录后，主进程不需要接触账号密码，也不需要把
 * Cookie 复制到 defaultSession。`session.fetch` 与 `net.request` 都显式
 * 要求携带 session 凭据（credentials: 'include'），并用 `useSessionCookies`
 * 作为兜底路径。
 */
export class PortalSessionHttpClient implements SessionHttpClient {
  constructor(
    private readonly getSession: () => Session = () => session.fromPartition(PORTAL_PARTITION)
  ) {}

  async request(input: SessionHttpRequest): Promise<SessionHttpResponse> {
    if (!isAllowedPortalUrl(input.url)) {
      throw new PortalUrlBlockedError('请求地址不在学习通白名单内')
    }
    const method = input.method ?? 'GET'
    const maxAttempts = method === 'GET' ? 2 : 1
    let lastError: unknown = null
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (input.signal?.aborted) throw abortError()
      try {
        const response = await this.requestOnce(input)
        if (method === 'GET' && response.status >= 500 && attempt + 1 < maxAttempts) {
          if (input.signal?.aborted) throw abortError()
          await abortableDelay(400, input.signal, abortError)
          continue
        }
        return response
      } catch (error) {
        // 白名单拦截是安全策略，不重试、不回退到另一条传输通道。
        if (error instanceof PortalUrlBlockedError) throw error
        lastError = error
        if (input.signal?.aborted) throw abortError()
        if (attempt + 1 >= maxAttempts) break
        await abortableDelay(400, input.signal, abortError)
      }
    }
    throw lastError instanceof Error ? lastError : new Error('学习通请求失败')
  }

  private async requestOnce(input: SessionHttpRequest): Promise<SessionHttpResponse> {
    const transport = input.transport ?? 'session_fetch'
    if (transport === 'net_request') {
      return this.requestWithNet(input)
    }
    try {
      return await this.requestWithFetch(input)
    } catch (error) {
      // 白名单拦截（含重定向目标）不允许换一条传输通道重试。
      if (input.signal?.aborted || error instanceof PortalUrlBlockedError) {
        throw error
      }
      // Electron 45 实测：`session.fetch(url, { redirect: 'manual' })` 只要遇到 3xx
      // 就直接抛 `TypeError: Redirect was cancelled`，拿不到可手动跟随的响应。
      // `net.request({ redirect: 'manual' })` 的 'redirect' 事件可以逐跳白名单校验
      // 后再 followRedirect()，因此这里必须无条件换通道（即使调用方点名了
      // session_fetch），否则每一门课程页都会白丢一次 RTT。
      if (isManualRedirectCancelledError(error)) {
        return this.requestWithNet(input)
      }
      // 显式指定 transport 的调用方要求单一通道，不静默换道。
      if (input.transport) throw error
      // Chromium 偶尔会把跨子域 iframe 请求判为 blocked-by-client；
      // 同一 Session 的 net.request 走网络栈的另一条路径，作为只读兜底。
      return this.requestWithNet(input)
    }
  }

  /**
   * 只统计“有多少个 chaoxing/xuexitong 域下有 Cookie”，用于判断登录态是否
   * 跨子域生效；不读取、不返回任何 Cookie 值。
   */
  async countCookieDomains(): Promise<number> {
    const portalSession = this.getSession()
    const domains = new Set<string>()
    for (const filter of [{ domain: 'chaoxing.com' }, { domain: 'xuexitong.com' }]) {
      const cookies = await portalSession.cookies.get(filter)
      for (const cookie of cookies) {
        const domain = (cookie.domain ?? '').replace(/^\./, '').toLowerCase()
        if (domain === 'chaoxing.com' || domain.endsWith('.chaoxing.com')) domains.add(domain)
        if (domain === 'xuexitong.com' || domain.endsWith('.xuexitong.com')) domains.add(domain)
      }
    }
    return domains.size
  }

  /**
   * `session.fetch` 的请求实现：手动跟随重定向，**每一跳**都做白名单校验，
   * 并按标准 HTTP 语义处理 301/302/303 与 307/308 的方法/请求体切换。
   *
   * `redirect: 'follow'` 会静默跟随到任何目标（包括非学习通域），因此这里
   * 只能使用 `manual`，否则无法保证“任意一跳都受白名单约束”。
   */
  private async requestWithFetch(input: SessionHttpRequest): Promise<SessionHttpResponse> {
    const portalSession = this.getSession()
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    const abortFromInput = (): void => controller.abort()
    if (input.signal?.aborted) controller.abort()
    else input.signal?.addEventListener('abort', abortFromInput, { once: true })
    try {
      let currentUrl = input.url
      let currentMethod: 'GET' | 'POST' = input.method ?? 'GET'
      let keepBody = true
      let finalUrl = currentUrl
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const response = await portalSession.fetch(
          currentUrl,
          this.buildRequestInit(
            portalSession,
            input,
            currentUrl,
            currentMethod,
            keepBody,
            controller
          )
        )
        finalUrl = response.url || currentUrl
        if (!isRedirectStatus(response.status)) {
          const body = await readLimitedBody(response)
          return {
            status: response.status,
            finalUrl,
            body,
            transport: 'session_fetch'
          }
        }
        const location = response.headers.get('location')
        if (!location) {
          // 3xx 但没有 Location：没有可跟随的目标，按平台实际响应返回。
          const body = await readLimitedBody(response)
          return {
            status: response.status,
            finalUrl,
            body,
            transport: 'session_fetch'
          }
        }
        const nextUrl = resolveRedirectUrl(location, currentUrl)
        if (!isAllowedPortalUrl(nextUrl)) {
          throw new PortalUrlBlockedError('重定向地址不在学习通白名单内')
        }
        if (hop === MAX_REDIRECTS) throw new Error('重定向次数过多')
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && currentMethod === 'POST')
        ) {
          currentMethod = 'GET'
          keepBody = false
        }
        currentUrl = nextUrl
      }
      throw new Error('重定向次数过多')
    } catch (error) {
      if (timedOut) throw new SessionRequestTimeoutError()
      throw error
    } finally {
      clearTimeout(timer)
      input.signal?.removeEventListener('abort', abortFromInput)
    }
  }

  private buildRequestInit(
    portalSession: Session,
    input: SessionHttpRequest,
    url: string,
    method: 'GET' | 'POST',
    keepBody: boolean,
    controller: AbortController
  ): RequestInit {
    const hopInput: SessionHttpRequest = {
      url,
      method,
      ...(input.referer ? { referer: input.referer } : {}),
      ...(input.accept ? { accept: input.accept } : {}),
      ...(keepBody && input.form ? { form: input.form } : {}),
      ...(keepBody && input.jsonBody !== undefined ? { jsonBody: input.jsonBody } : {})
    }
    return {
      method,
      headers: this.buildHeaders(portalSession, hopInput),
      ...(hopInput.form
        ? { body: new URLSearchParams(hopInput.form).toString() }
        : hopInput.jsonBody !== undefined
          ? { body: JSON.stringify(hopInput.jsonBody) }
          : {}),
      redirect: 'manual',
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal
    }
  }

  private requestWithNet(input: SessionHttpRequest): Promise<SessionHttpResponse> {
    const portalSession = this.getSession()
    return new Promise<SessionHttpResponse>((resolve, reject) => {
      let currentUrl = input.url
      let redirectCount = 0
      const request = net.request({
        url: input.url,
        method: input.method ?? 'GET',
        session: portalSession,
        credentials: 'include',
        useSessionCookies: true,
        // 手动跟随重定向：每一跳都要先过白名单，才能决定是否 followRedirect()。
        redirect: 'manual'
      })
      const headers = this.buildHeaders(portalSession, input)
      for (const [key, value] of Object.entries(headers)) request.setHeader(key, value)
      let settled = false
      const cleanup = (): void => {
        clearTimeout(timer)
        input.signal?.removeEventListener('abort', onAbort)
      }
      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      }
      const succeed = (response: SessionHttpResponse): void => {
        if (settled) return
        settled = true
        cleanup()
        resolve(response)
      }
      const onAbort = (): void => {
        request.abort()
        fail(abortError())
      }
      const timer = setTimeout(() => {
        request.abort()
        fail(new SessionRequestTimeoutError())
      }, REQUEST_TIMEOUT_MS)
      if (input.signal?.aborted) {
        onAbort()
        return
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })
      request.on('redirect', (_status, _method, redirectUrl) => {
        if (settled) return
        let nextUrl: string
        try {
          nextUrl = resolveRedirectUrl(redirectUrl, currentUrl)
        } catch (error) {
          request.abort()
          fail(error)
          return
        }
        if (!isAllowedPortalUrl(nextUrl)) {
          request.abort()
          fail(new PortalUrlBlockedError('重定向地址不在学习通白名单内'))
          return
        }
        redirectCount += 1
        if (redirectCount > MAX_REDIRECTS) {
          request.abort()
          fail(new Error('重定向次数过多'))
          return
        }
        currentUrl = nextUrl
        request.followRedirect()
      })
      request.on('response', (response) => {
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size <= MAX_BODY_BYTES) chunks.push(chunk)
        })
        response.on('end', () => {
          succeed({
            status: response.statusCode,
            finalUrl: currentUrl,
            body: Buffer.concat(chunks).toString('utf8'),
            transport: 'net_request'
          })
        })
        response.on('error', fail)
      })
      request.on('error', fail)
      if (input.form) {
        request.write(new URLSearchParams(input.form).toString())
      } else if (input.jsonBody !== undefined) {
        request.write(JSON.stringify(input.jsonBody))
      }
      request.end()
    })
  }

  private buildHeaders(portalSession: Session, input: SessionHttpRequest): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: input.accept ?? 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'User-Agent': portalSession.getUserAgent()
    }
    if (input.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    } else if (input.jsonBody !== undefined) {
      headers['Content-Type'] = 'application/json; charset=UTF-8'
    }
    // Chromium/Electron 的 session.fetch 与 net.request 对跨源手动 Referer 会直接返回
    // net::ERR_BLOCKED_BY_CLIENT（例如 mooc1.chaoxing.com -> mooc2-ans.chaoxing.com）；
    // 仅在同源时附带显式 Referer，跨子域请求由会话 Cookie 独立鉴权。
    if (
      input.referer &&
      isAllowedPortalUrl(input.referer) &&
      isSameOrigin(input.referer, input.url)
    ) {
      headers.Referer = input.referer
    }
    return headers
  }
}

/**
 * Electron 45 的 `session.fetch` 在 `redirect: 'manual'` 下遇到 3xx 时抛出的错误。
 *
 * 这个错误只说明“fetch 通道无法把 3xx 交给我们手动跟随”，不是安全验证、
 * 也不是白名单命中，因此可以无缝换到 `net.request` 继续跑同一套逐跳校验。
 */
export function isManualRedirectCancelledError(error: unknown): boolean {
  return error instanceof Error && /redirect\s+was\s+cancelled/i.test(error.message)
}

function isSameOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/** 相对 Location 按当前 hop 解析；非法 Location 直接视为白名单外。 */
function resolveRedirectUrl(location: string, currentUrl: string): string {
  try {
    return new URL(location, currentUrl).toString()
  } catch {
    throw new PortalUrlBlockedError('重定向地址不在学习通白名单内')
  }
}

async function readLimitedBody(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      break
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(size > MAX_BODY_BYTES ? MAX_BODY_BYTES : size)
  let offset = 0
  for (const chunk of chunks) {
    const remaining = merged.length - offset
    if (remaining <= 0) break
    merged.set(chunk.subarray(0, remaining), offset)
    offset += Math.min(chunk.byteLength, remaining)
  }
  return new TextDecoder('utf-8').decode(merged)
}

function abortError(): Error {
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  return error
}
