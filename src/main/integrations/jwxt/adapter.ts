import type { JwxtModulePayload } from '@shared/jwxt-contract'
import type { JwxtAdapterKind, JwxtModuleName, JwxtModuleState } from '@shared/types'
import { attr, htmlText, stripNonContent } from './html'

export interface JwxtFetchInit {
  method?: 'GET' | 'POST'
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
}

export type JwxtHttpFetcher = (
  url: string,
  init?: JwxtFetchInit
) => Promise<{ status: number; url: string; contentType: string; text: string }>

export class JwxtAuthExpiredError extends Error {
  constructor() {
    super('教务会话已失效或需要验证，请在登录窗口手动登录。')
    this.name = 'JwxtAuthExpiredError'
  }
}

export interface JwxtPullOptions {
  signal?: AbortSignal
  nowIso?: string
  delayMs?: number
  onModule?: (module: JwxtModuleName, state: JwxtModuleState) => void
}

export interface JwxtAdapter {
  kind: JwxtAdapterKind
  probeSession(baseUrl: string, fetcher: JwxtHttpFetcher, options?: JwxtPullOptions): Promise<void>
  pullAll(
    baseUrl: string,
    fetcher: JwxtHttpFetcher,
    options?: JwxtPullOptions
  ): Promise<JwxtModulePayload>
}

export function isJwxtAuthUrl(raw: string): boolean {
  try {
    const { hostname, pathname } = new URL(raw)
    return (
      /^(?:cas|authserver|login)\./i.test(hostname) ||
      /(?:^|[/_.-])(?:cas|login|slogin|signin|authserver|captcha|challenge|verify|mfa)(?=[/_.-]|$)/i.test(
        decodeURIComponent(pathname)
      )
    )
  } catch {
    return false
  }
}

export function isJwxtAuthHtml(raw: string, finalUrl: string): boolean {
  if (isJwxtAuthUrl(finalUrl)) return true
  if (!raw.trimStart().startsWith('<')) return false
  const html = stripNonContent(raw)
  const inputs = Array.from(html.matchAll(/<input\b[^>]*>/gi), ([tag]) => tag)
  if (inputs.some((tag) => attr(tag, 'type').toLowerCase() === 'password')) return true
  const input = (pattern: RegExp) =>
    inputs.some((tag) => pattern.test(attr(tag, 'name')) || pattern.test(attr(tag, 'id')))
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    if (attr(tag, 'http-equiv').toLowerCase() !== 'refresh') continue
    const location = /;\s*url\s*=\s*(.+)$/i.exec(attr(tag, 'content'))?.[1]
    if (!location) continue
    try {
      if (isJwxtAuthUrl(new URL(location.replace(/^['"]|['"]$/g, ''), finalUrl).href)) return true
    } catch {
      // Malformed refresh directives are not followed.
    }
  }
  return (
    (input(/^(?:yhm|username)$/i) && input(/^(?:mm|password)$/i)) ||
    input(/^(?:captcha[\w-]*|yzm|verifyCode)$/i) ||
    /<(?:form|iframe|img|div)\b[^>]*(?:\/cdn-cgi\/challenge|\/captcha|cf-challenge|\bid\s*=\s*["']?(?:captcha|yzm)\b)/i.test(
      html
    ) ||
    /统一身份认证|请(?:输入|完成|通过|进行)[^。]{0,12}(?:验证码|人机验证|安全验证)|访问验证|人机验证|just a moment|verify you are human|checking your browser/i.test(
      htmlText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '') +
        ' ' +
        htmlText(html).slice(0, 800)
    )
  )
}

export function assertJwxtResponse(response: Awaited<ReturnType<JwxtHttpFetcher>>): void {
  if (
    response.status === 401 ||
    response.status === 403 ||
    isJwxtAuthHtml(response.text, response.url)
  )
    throw new JwxtAuthExpiredError()
}
