import type { ExternalConnectorId, PlatformManifest } from '@shared/platform-connector'
import { parseHttpUrl } from '@shared/jwxt-url'
import type { ExternalSyncPayload } from '../../storage/domain/external-connectors'

export class ExternalAuthExpiredError extends Error {
  constructor(message = '登录会话已失效或需要人工验证，请重新登录。') {
    super(message)
    this.name = 'ExternalAuthExpiredError'
  }
}

export interface ExternalAdapterConfig {
  baseUrl?: string
  presetId?: string
  apiToken?: string | null
}

export interface ExternalHttpInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: AbortSignal
  redirect?: 'manual' | 'follow' | 'error'
}

export interface ExternalHttpResponse {
  status: number
  url: string
  text: string
  contentType?: string
  headers?: Record<string, string>
}

export type ExternalHttpFetcher = (
  url: string,
  init?: ExternalHttpInit
) => Promise<ExternalHttpResponse>

export interface ExternalPullProgress {
  message: string
  current: number
  total: number
}

export interface ExternalPullContext extends ExternalAdapterConfig {
  baseUrl: string
  fetcher: ExternalHttpFetcher
  signal?: AbortSignal
  nowIso?: string
  delayMs?: number
  onProgress?: (progress: ExternalPullProgress) => void
}

export interface ExternalProbeResult {
  authenticated: true
  accountLabel?: string | null
}

export interface ExternalPlatformAdapter {
  id: ExternalConnectorId
  manifest: PlatformManifest
  resolveBaseUrl(config: ExternalAdapterConfig): string
  resolveLoginUrl(config: ExternalAdapterConfig): string
  isAllowedOrigin(url: URL | string, config?: ExternalAdapterConfig): boolean
  isReadOnlyRequest(
    url: URL | string,
    init: ExternalHttpInit | undefined,
    config?: ExternalAdapterConfig
  ): boolean
  probeSession(ctx: ExternalPullContext): Promise<ExternalProbeResult>
  pullAll(ctx: ExternalPullContext): Promise<ExternalSyncPayload>
}

export function externalUrl(value: URL | string): URL | null {
  try {
    return parseHttpUrl(typeof value === 'string' ? value : value.href)
  } catch {
    return null
  }
}

export function isGetOnly(init: ExternalHttpInit | undefined): boolean {
  if (init?.method !== undefined && init.method.toUpperCase() !== 'GET') return false
  return !init?.body
}

export function looksLikeLoginPage(url: string, text: string): boolean {
  let host = ''
  let pathname = ''
  try {
    const parsed = new URL(url)
    host = parsed.hostname
    pathname = parsed.pathname
  } catch {
    // Fall through to content inspection.
  }
  if (/(?:^|\/)(?:login|signin|sign_in|passport|sso|cas)(?:\/|\.|$)/i.test(pathname)) return true
  if (/^(?:passport|cas|login|auth)\./i.test(host)) return true
  const value = text ?? ''
  if (/<input\b[^>]*type\s*=\s*["']?password/i.test(value)) return true
  return /请(?:先)?登录|登录(?:已)?(?:失效|过期)|重新登录|立即登录|扫码登录|统一身份认证/i.test(
    value.slice(0, 4000)
  )
}

export function looksLikeRiskControl(text: string): boolean {
  return /滑块验证|人机验证|安全验证|访问验证|风控|请求过于频繁|操作过于频繁|verify you are human|captcha/i.test(
    (text ?? '').slice(0, 4000)
  )
}

export function assertExternalAuth(
  status: number,
  url: string,
  text: string,
  message?: string
): void {
  if (status === 401 || status === 403 || looksLikeLoginPage(url, text))
    throw new ExternalAuthExpiredError(message)
}

export function parseExternalJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

export function externalTimestamp(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const millis = Math.abs(raw) < 1e12 ? raw * 1000 : raw
    const date = new Date(millis)
    return Number.isFinite(date.getTime()) ? date.toISOString() : null
  }
  if (typeof raw === 'string') {
    const value = raw.trim()
    if (!value) return null
    if (/^\d{10,13}$/.test(value)) return externalTimestamp(Number(value))
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
  }
  return null
}
