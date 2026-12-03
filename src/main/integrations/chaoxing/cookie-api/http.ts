import { isAllowedPortalUrl } from '@shared/portal-url'
import { asRecord, readFirstString } from './parse-utils'
import type {
  ChaoxingCookieApiClientOptions,
  ChaoxingCookieCallOptions,
  ChaoxingCookieHttpResponse,
  ChaoxingCookieRequestOptions,
  ChaoxingCookieResult,
  ChaoxingCookieTransport
} from './types'

/**
 * 主机白名单校验、安全 HTTPS URL 构造、WAF / 权限拒绝识别、
 * 以及带限频与取消保护的底层只读 HTTP 执行器。
 */

export const DEFAULT_REFERER = 'https://mooc1.chaoxing.com/'
export const ANANAS_PDF_REFERER = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
export const DEFAULT_ACCEPT = 'application/json, text/plain, */*'

export const WAF_BODY_PATTERN =
  /antispider|安全验证|请输入验证码|操作过于频繁|访问过于频繁|请求过于频繁|9010/i
export const LOGIN_PAGE_PATTERN = /passport2?\.chaoxing\.com|用户登录|新用户注册|id="loginBtn"/i
export const PERMISSION_DENIED_MSG_PATTERN = /无效权限|没有权限|无权限|未开放|人班关系/

// ---------------------------------------------------------------------------
// 通用校验与安全 URL
// ---------------------------------------------------------------------------

const NUMERIC_ID_PATTERN = /^\d{1,20}$/
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const OBJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/

export function isNumericId(value: string): boolean {
  return NUMERIC_ID_PATTERN.test(value)
}

export function isPlatformToken(value: string): boolean {
  return TOKEN_PATTERN.test(value)
}

export function isAllowedHost(host: string): boolean {
  if (!host || host.includes('/') || host.includes('@') || host.includes(':')) return false
  return isAllowedPortalUrl(`https://${host}/`)
}

export function isSafeHttpsUrl(rawUrl: string): boolean {
  return isAllowedPortalUrl(rawUrl)
}

export function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    if (!isSafeHttpsUrl(url.toString())) return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * 学习通 ananas 文档预览/下载链接常托管在官方 CDN 域名 `*.cldisk.com`
 * （如 `https://s3.cldisk.com/...`），仍严格要求 HTTPS 且禁止凭据与非白名单域。
 */
export function safeAnanasHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return null
    if (url.port !== '') return null
    if (url.username || url.password) return null
    const host = url.hostname.toLowerCase()
    const isCldiskCdn = host.endsWith('.cldisk.com')
    if (!isCldiskCdn && !isSafeHttpsUrl(url.toString())) return null
    return url.toString()
  } catch {
    return null
  }
}

export function buildChaoxingUrl(
  host: string,
  path: string,
  params: Array<[string, string | null | undefined]>
): string | null {
  if (!isAllowedHost(host)) return null
  let url: URL
  try {
    url = new URL(path.startsWith('/') ? path : `/${path}`, `https://${host}`)
  } catch {
    return null
  }
  url.search = ''
  for (const [key, value] of params) {
    if (value === null || value === undefined || value === '') continue
    url.searchParams.set(key, value)
  }
  const finalUrl = url.toString()
  return isSafeHttpsUrl(finalUrl) ? finalUrl : null
}

// ---------------------------------------------------------------------------
// 响应结果、告警与中断辅助
// ---------------------------------------------------------------------------

export function emptyResult<T>(warnings: string[]): ChaoxingCookieResult<T> {
  return { ok: false, status: null, url: null, value: null, warnings }
}

export function mergeWarnings(...groups: Array<readonly string[]>): string[] {
  const merged: string[] = []
  for (const group of groups) {
    for (const warning of group) {
      const trimmed = warning.trim()
      if (trimmed && !merged.includes(trimmed)) merged.push(trimmed)
    }
  }
  return merged
}

export function httpFailureWarning(status: number): string {
  if (status === 401 || status === 403) return `学习通返回 ${status}，登录状态可能已失效`
  if (status === 404) return '学习通接口不存在或已改版（HTTP 404）'
  if (status === 429) return '学习通限流（HTTP 429），请稍后再试'
  return `学习通接口返回 HTTP ${status}`
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const error = new Error('操作已取消')
  error.name = 'AbortError'
  throw error
}

export function extractPermissionDeniedMessage(payload: unknown): string | null {
  const record = asRecord(payload)
  if (!record) return null
  const explicitlyDenied =
    record.result === 0 || record.result === '0' || record.status === false || record.code === 403
  if (!explicitlyDenied) return null
  const msg = readFirstString(record, ['msg', 'message', 'errorMsg', 'errMsg'])
  if (!msg || !PERMISSION_DENIED_MSG_PATTERN.test(msg)) return null
  return msg
}

// ---------------------------------------------------------------------------
// 带限频的只读 HTTP 请求执行器
// ---------------------------------------------------------------------------

export interface CookieRawRequestOutcome {
  ok: boolean
  status: number | null
  url: string | null
  body: string | null
  warnings: string[]
}

export class ChaoxingCookieHttpRequester {
  private readonly requestGapMs: number
  private readonly nowFn: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private lastRequestAt = 0
  private hasRequested = false

  constructor(
    private readonly transport: ChaoxingCookieTransport,
    options: ChaoxingCookieApiClientOptions = {}
  ) {
    this.requestGapMs = Math.max(0, options.requestGapMs ?? 200)
    this.nowFn = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  now(): number {
    return this.nowFn()
  }

  hasPostForm(): boolean {
    return Boolean(this.transport.postForm)
  }

  async getJson<T>(
    url: string,
    parse: (raw: unknown) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    const response = await this.request(url, undefined, label, options, 'json')
    return this.parseJsonResponse(response, parse, label)
  }

  async postFormJson<T>(
    url: string,
    form: Record<string, string>,
    parse: (raw: unknown) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    if (!this.transport.postForm) {
      return emptyResult([`${label}需要 POST 表单请求，当前会话传输不支持`])
    }
    const response = await this.request(url, form, label, options, 'json')
    return this.parseJsonResponse(response, parse, label)
  }

  async getText<T>(
    url: string,
    parse: (body: string) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    const response = await this.request(url, undefined, label, options, 'text')
    if (!response.ok || response.body === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: response.warnings
      }
    }
    const value = parse(response.body)
    if (value === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [`${label}未解析到条目`])
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url,
      value,
      warnings: response.warnings
    }
  }

  async request(
    url: string,
    form: Record<string, string> | undefined,
    label: string,
    options: ChaoxingCookieCallOptions,
    expect: 'json' | 'text'
  ): Promise<CookieRawRequestOutcome> {
    if (!isSafeHttpsUrl(url)) {
      return {
        ok: false,
        status: null,
        url: null,
        body: null,
        warnings: ['请求地址不在学习通 HTTPS 白名单内，已拒绝']
      }
    }
    if (options.signal?.aborted) {
      return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
    }
    await this.waitForGap()
    if (options.signal?.aborted) {
      return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
    }

    let response: ChaoxingCookieHttpResponse
    try {
      const requestOptions: ChaoxingCookieRequestOptions = {
        accept: DEFAULT_ACCEPT,
        referer: options.referer ?? DEFAULT_REFERER,
        ...(options.signal ? { signal: options.signal } : {})
      }
      const postForm = this.transport.postForm
      if (form && postForm) {
        response = await postForm.call(this.transport, url, form, requestOptions)
      } else {
        response = await this.transport.get(url, requestOptions)
      }
    } catch (error) {
      if (options.signal?.aborted) {
        return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
      }
      const message = error instanceof Error ? error.message : '网络请求失败'
      return {
        ok: false,
        status: null,
        url,
        body: null,
        warnings: [`${label}请求失败：${message}`]
      }
    }

    if (!response.ok || response.status >= 400) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: [httpFailureWarning(response.status)]
      }
    }
    const body = response.body ?? ''
    if (WAF_BODY_PATTERN.test(body)) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: ['学习通返回安全验证页，请本人在 Portal 完成验证后重试']
      }
    }
    if (expect === 'json' && /^\s*</.test(body)) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: [`${label}返回 HTML 页面，可能已被重定向到登录/验证页`]
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url || url,
      body,
      warnings: []
    }
  }

  private parseJsonResponse<T>(
    response: CookieRawRequestOutcome,
    parse: (raw: unknown) => T | null,
    label: string
  ): ChaoxingCookieResult<T> {
    if (!response.ok || response.body === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: response.warnings
      }
    }
    let payload: unknown
    try {
      payload = JSON.parse(response.body)
    } catch {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [`${label}响应不是有效 JSON`])
      }
    }
    const value = parse(payload)
    if (value === null) {
      const deniedMessage = extractPermissionDeniedMessage(payload)
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [
          deniedMessage
            ? `${label}暂未对当前 Web 会话开放（${deniedMessage}），可在官方页面查看`
            : `${label}响应结构未识别`
        ])
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url,
      value,
      warnings: response.warnings
    }
  }

  private async waitForGap(): Promise<void> {
    if (this.requestGapMs <= 0) {
      this.lastRequestAt = this.nowFn()
      return
    }
    const elapsed = this.nowFn() - this.lastRequestAt
    if (this.hasRequested && elapsed < this.requestGapMs) {
      await this.sleep(this.requestGapMs - elapsed)
    }
    this.lastRequestAt = this.nowFn()
    this.hasRequested = true
  }
}
