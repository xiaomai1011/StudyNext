import { BrowserWindow, net, session, type Session } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import type { ExternalConnectorId } from '@shared/platform-connector'
import { UserFacingError } from '../../lib/errors'
import * as gateWatcher from '../../portal/login-session-watcher'
import { buildPortalWebPreferences, denyPortalPermissions } from '../../portal/security'
import { isTrustedSsoUrl } from '../../portal/security'
import { getExternalPlatformAdapter } from './registry'
import { ExternalAuthExpiredError, externalUrl, looksLikeLoginPage } from './types'
import type { ExternalAdapterConfig, ExternalHttpInit, ExternalHttpResponse } from './types'
const MAX_BYTES = 8 * 1024 * 1024
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024
const MAX_REDIRECTS = 6
const TIMEOUT_MS = 20_000
const POLL_MS = 1200
const WECHAT_QR_HOSTS = new Set(['open.weixin.qq.com', 'mp.weixin.qq.com', 'res.wx.qq.com'])
/** 严禁扩展平台放行学习通 / U校园域名，避免串分区复用主平台登录态。 */
const CROSS_PARTITION = /(?:^|\.)(?:chaoxing\.com|unipus\.cn)$/i
const labelOf = (id: ExternalConnectorId): string => getExternalPlatformAdapter(id).manifest.label
const requestBlocked = (): UserFacingError =>
  new UserFacingError('CONNECTOR_REQUEST_BLOCKED', '请求不在只读白名单内。')
const pageChanged = (): UserFacingError =>
  new UserFacingError('CONNECTOR_PAGE_CHANGED', '页面过大或已经变化，请重新读取。')
const redirectBlocked = (): UserFacingError =>
  new UserFacingError('CONNECTOR_REDIRECT_BLOCKED', '已阻止跳转到非只读地址。')
type GuardDetails = { url: string; isMainFrame: boolean; preventDefault(): void }
type CapturedPage = { url?: unknown; html?: unknown; frames?: unknown }
export interface ExternalPlatformPortalOptions {
  getConfig: (id: ExternalConnectorId) => ExternalAdapterConfig
  getTrustedSsoDomains: () => readonly string[]
  ownerPath: (id: ExternalConnectorId) => string
  workspaceId: string
  onCandidateLogin?: (id: ExternalConnectorId) => void | Promise<void>
  pollIntervalMs?: number
}
export class ExternalPlatformPortal {
  private readonly windows = new Map<ExternalConnectorId, Set<BrowserWindow>>()
  private readonly timers = new Map<ExternalConnectorId, ReturnType<typeof setInterval>>()
  private readonly sessions = new Map<ExternalConnectorId, Session>()
  private readonly ownerChecks = new Map<ExternalConnectorId, Promise<void>>()
  private readonly inspected = new Map<ExternalConnectorId, string>()
  private readonly inspecting = new Set<ExternalConnectorId>()
  private closing = new AbortController()
  constructor(private readonly options: ExternalPlatformPortalOptions) {}
  private active(id: ExternalConnectorId): BrowserWindow | undefined {
    const list = [...(this.windows.get(id) ?? [])].filter((item) => !item.isDestroyed())
    return list.find((item) => item.isFocused()) ?? list.at(-1)
  }
  private allowed(id: ExternalConnectorId, raw: string): boolean {
    if (this.closing.signal.aborted) return false
    const url = externalUrl(raw)
    if (!url || url.protocol !== 'https:' || url.username || url.password) return false
    if (CROSS_PARTITION.test(url.hostname.replace(/\.$/, ''))) return false
    const adapter = getExternalPlatformAdapter(id)
    if (adapter.isAllowedOrigin(url, this.options.getConfig(id))) return true
    if (WECHAT_QR_HOSTS.has(url.hostname)) return adapter.manifest.authModes.includes('qr_scan')
    return isTrustedSsoUrl(raw, this.options.getTrustedSsoDomains())
  }
  private getSession(id: ExternalConnectorId): Session | null {
    const name = getExternalPlatformAdapter(id).manifest.partition
    if (!name) return null
    const cached = this.sessions.get(id)
    if (cached) return cached
    const partition = session.fromPartition(name, { cache: false })
    denyPortalPermissions(partition)
    partition.on('will-download', (event) => event.preventDefault())
    this.sessions.set(id, partition)
    return partition
  }
  private async prepareSession(id: ExternalConnectorId): Promise<Session> {
    const partition = this.getSession(id)
    if (!partition) throw new UserFacingError('CONNECTOR_NO_LOGIN', '该连接器不支持隔离登录窗。')
    const closing = this.closing.signal
    closing.throwIfAborted()
    const ownerPath = this.options.ownerPath(id)
    const { presetId = '', baseUrl = '' } = this.options.getConfig(id)
    const owner = JSON.stringify([this.options.workspaceId, id, presetId, baseUrl])
    let check = this.ownerChecks.get(id)
    if (!check) {
      check = (async () => {
        let existing: string | null = null
        try {
          existing = readFileSync(ownerPath, 'utf8')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
        if (existing === owner) return
        await partition.clearStorageData()
        await partition.closeAllConnections()
        closing.throwIfAborted()
        writeFileSync(ownerPath, owner, { encoding: 'utf8', mode: 0o600 })
      })().finally(() => this.ownerChecks.delete(id))
      this.ownerChecks.set(id, check)
    }
    await check
    closing.throwIfAborted()
    return partition
  }
  private windowOptions(id: ExternalConnectorId, partition: string) {
    const webPreferences = buildPortalWebPreferences({ partition, allowDevTools: false })
    const title = `StudyNext · ${labelOf(id)}`
    return { width: 1120, height: 820, title, autoHideMenuBar: true, webPreferences }
  }
  async openLogin(id: ExternalConnectorId): Promise<void> {
    const adapter = getExternalPlatformAdapter(id)
    const partition = adapter.manifest.partition
    if (!partition) throw new UserFacingError('CONNECTOR_NO_LOGIN', '该连接器不支持隔离登录窗。')
    this.closing.signal.throwIfAborted()
    const loginUrl = adapter.resolveLoginUrl(this.options.getConfig(id))
    const active = this.active(id)
    if (active) return void active.focus()
    await this.prepareSession(id)
    this.closing.signal.throwIfAborted()
    const window = new BrowserWindow(this.windowOptions(id, partition))
    window.setMenuBarVisibility?.(false)
    this.trackWindow(id, window)
    this.startPolling(id)
    if (!this.allowed(id, loginUrl)) return
    try {
      await window.loadURL(loginUrl)
    } catch {
      if (window.isDestroyed()) return
      throw new UserFacingError(
        'CONNECTOR_PORTAL_LOAD_FAILED',
        `无法打开${labelOf(id)}登录页，请检查网络或地址。`
      )
    }
  }
  private trackWindow(id: ExternalConnectorId, window: BrowserWindow): void {
    const set = this.windows.get(id) ?? new Set<BrowserWindow>()
    this.windows.set(id, set)
    set.add(window)
    this.attachGuards(id, window)
  }
  private attachGuards(id: ExternalConnectorId, window: BrowserWindow): void {
    const contents = window.webContents
    const guard = (details: GuardDetails): void => {
      const blank = !details.isMainFrame && /^about:(?:blank|srcdoc)$/.test(details.url)
      if (!blank && !this.allowed(id, details.url)) details.preventDefault()
    }
    contents.on('will-navigate', (details) => guard(details))
    contents.on('will-redirect', (details) => guard(details))
    contents.on('will-frame-navigate', (details) => guard(details))
    contents.on('did-finish-load', () => void this.inspectPage(id, window))
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) void this.inspectPage(id, window)
    })
    contents.setWindowOpenHandler(({ url }) => {
      const partition = getExternalPlatformAdapter(id).manifest.partition
      const ok = url === 'about:blank' || this.allowed(id, url)
      if (!partition || this.closing.signal.aborted || !ok) return { action: 'deny' }
      return { action: 'allow', overrideBrowserWindowOptions: this.windowOptions(id, partition) }
    })
    contents.on('did-create-window', (child) => {
      if (this.closing.signal.aborted) return void child.destroy()
      child.setMenuBarVisibility?.(false)
      this.trackWindow(id, child)
    })
    window.once('closed', () => {
      const set = this.windows.get(id)
      set?.delete(window)
      if (set && set.size > 0) return
      this.windows.delete(id)
      this.stopPolling(id)
    })
  }
  private startPolling(id: ExternalConnectorId): void {
    this.stopPolling(id)
    const timer = setInterval(() => {
      for (const window of this.windows.get(id) ?? [])
        if (!window.isDestroyed()) void this.inspectPage(id, window)
    }, this.options.pollIntervalMs ?? POLL_MS)
    timer.unref?.()
    this.timers.set(id, timer)
  }
  private stopPolling(id: ExternalConnectorId): void {
    const timer = this.timers.get(id)
    if (!timer) return
    clearInterval(timer)
    this.timers.delete(id)
  }
  private async inspectPage(id: ExternalConnectorId, window: BrowserWindow): Promise<void> {
    if (this.closing.signal.aborted || this.inspecting.has(id) || window.isDestroyed()) return
    const contents = window.webContents
    const url = contents.getURL()
    const adapter = getExternalPlatformAdapter(id)
    if (!adapter.isAllowedOrigin(url, this.options.getConfig(id))) return
    if (looksLikeLoginPage(url, '')) return
    this.inspecting.add(id)
    try {
      const raw: unknown = await contents
        .executeJavaScript(gateWatcher.MULTI_FRAME_LOGIN_GATE_SCRIPT)
        .catch(() => undefined)
      if (raw === undefined || this.closing.signal.aborted) return
      if (window.isDestroyed() || contents.isDestroyed() || contents.getURL() !== url) return
      const gate = gateWatcher.parseLoginGateInspectionResult(raw).isLoginGate
      const key = `${url}|${gate ? 'gate' : 'app'}`
      if (this.inspected.get(id) === key) return
      this.inspected.set(id, key)
      if (!gate) await this.options.onCandidateLogin?.(id)
    } finally {
      this.inspecting.delete(id)
    }
  }
  closeLogin(id: ExternalConnectorId): void {
    this.stopPolling(id)
    this.inspected.delete(id)
    const set = this.windows.get(id)
    this.windows.delete(id)
    for (const window of set ?? []) if (!window.isDestroyed()) window.destroy()
  }
  suspend(): void {
    this.closing.abort()
    for (const id of new Set([...this.windows.keys(), ...this.timers.keys()])) this.closeLogin(id)
    this.inspecting.clear()
  }
  resume(): void {
    if (this.closing.signal.aborted) this.closing = new AbortController()
  }
  async fetchInSession(id: ExternalConnectorId, raw: string, init: ExternalHttpInit = {}) {
    const adapter = getExternalPlatformAdapter(id)
    const config = this.options.getConfig(id)
    const isRead = (candidate: string): boolean => {
      const url = externalUrl(candidate)
      return url !== null && adapter.isReadOnlyRequest(url, init, config)
    }
    if (!isRead(raw)) throw requestBlocked()
    const signals = [this.closing.signal, AbortSignal.timeout(TIMEOUT_MS)]
    if (init.signal) signals.push(init.signal)
    const signal = AbortSignal.any(signals)
    signal.throwIfAborted()
    const partition = adapter.manifest.partition ? await this.prepareSession(id) : null
    signal.throwIfAborted()
    const method = init.method ?? 'GET'
    return new Promise<ExternalHttpResponse>((resolve, reject) => {
      let url = raw
      let redirects = 0
      let settled = false
      const request = net.request({
        url,
        method,
        credentials: partition ? 'include' : 'omit',
        redirect: 'manual',
        ...(partition ? { session: partition, useSessionCookies: true } : {})
      })
      const cleanup = (): void => void signal.removeEventListener('abort', abort)
      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        cleanup()
        request.abort()
        reject(error)
      }
      const abort = (): void => fail(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      request.setHeader('Cache-Control', 'no-cache')
      for (const [name, value] of Object.entries(init.headers ?? {})) {
        if (/[\r\n]/.test(name) || /[\r\n]/.test(value)) return fail(requestBlocked())
        request.setHeader(name, value)
      }
      if (init.body !== undefined)
        request.setHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8')
      request.on('error', fail)
      request.on('abort', () => fail(new Error('扩展平台请求已取消')))
      request.on('redirect', (_status, nextMethod, nextUrl) => {
        if (settled) return
        if (looksLikeLoginPage(nextUrl, '')) return fail(new ExternalAuthExpiredError())
        const downgrade = url.startsWith('https:') && !nextUrl.startsWith('https:')
        const blocked = ++redirects > MAX_REDIRECTS || nextMethod !== method || !isRead(nextUrl)
        if (blocked || downgrade) return fail(redirectBlocked())
        url = nextUrl
        request.followRedirect()
      })
      request.on('response', (response) => {
        if (settled) return
        const status = response.statusCode
        const header = response.headers['content-type']
        const contentType = Array.isArray(header) ? (header[0] ?? '') : (header ?? '')
        const chunks: Buffer[] = []
        let size = 0
        response.on('error', fail)
        response.on('data', (chunk: Buffer) => {
          if (settled) return
          size += chunk.length
          if (size > MAX_BYTES) fail(new Error('扩展平台响应过大'))
          else chunks.push(chunk)
        })
        response.on('end', () => {
          if (settled) return
          settled = true
          cleanup()
          const charset = /charset\s*=\s*["']?(gb2312|gbk|gb18030)\b/i.exec(contentType)?.[1]
          const text = new TextDecoder(charset ?? 'utf-8').decode(Buffer.concat(chunks, size))
          resolve({ status, url, contentType, text })
        })
      })
      try {
        if (init.body !== undefined) request.write(init.body)
        request.end()
      } catch (error) {
        fail(error)
      }
    })
  }
  async captureActivePageHtml(id: ExternalConnectorId): Promise<{ url: string; html: string }> {
    const window = this.active(id)
    if (!window)
      throw new UserFacingError('CONNECTOR_PORTAL_CLOSED', '请先打开登录窗并进入目标页面。')
    const frame = window.webContents.mainFrame
    const expectedUrl = frame.url
    if (!this.allowed(id, expectedUrl))
      throw new UserFacingError('CONNECTOR_PAGE_BLOCKED', '无法读取当前页面。')
    if (looksLikeLoginPage(expectedUrl, '')) throw new ExternalAuthExpiredError()
    const script = `(() => {
  const url = location.href, html = document.documentElement.outerHTML, frames = [], max = ${MAX_CAPTURE_BYTES}, enc = new TextEncoder();
  const tooLarge = { url, html: null, frames: [] };
  let bytes = enc.encode(html).byteLength;
  if (bytes > max) return tooLarge;
  for (const iframe of document.querySelectorAll('iframe')) {
    let frameUrl, frameHtml;
    try { const w = iframe.contentWindow; if (!w || w.location.origin !== location.origin) continue; frameUrl = w.location.href; frameHtml = iframe.contentDocument?.documentElement?.outerHTML; } catch { continue; }
    if (!frameHtml) continue;
    bytes += 1 + enc.encode(frameHtml).byteLength;
    if (bytes > max) return tooLarge;
    frames.push({ url: frameUrl, html: frameHtml });
  }
  return { url, html, frames };
})()`
    const page = (await frame.executeJavaScript(script)) as CapturedPage | null
    if (!page || page.url !== expectedUrl || typeof page.html !== 'string') throw pageChanged()
    if (!Array.isArray(page.frames) || window.isDestroyed()) throw pageChanged()
    if (window.webContents.mainFrame !== frame || frame.url !== expectedUrl) throw pageChanged()
    if (!this.allowed(id, expectedUrl)) throw pageChanged()
    const origin = new URL(expectedUrl).origin
    const parts = [page.html]
    let bytes = Buffer.byteLength(page.html)
    for (const sub of page.frames as Array<{ url?: unknown; html?: unknown } | null>) {
      if (typeof sub?.url !== 'string' || typeof sub.html !== 'string' || !sub.html) continue
      if (!this.allowed(id, sub.url) || new URL(sub.url).origin !== origin) continue
      if (looksLikeLoginPage(sub.url, '')) throw new ExternalAuthExpiredError()
      bytes += 1 + Buffer.byteLength(sub.html)
      if (bytes > MAX_CAPTURE_BYTES) throw pageChanged()
      parts.push(sub.html)
    }
    return { url: expectedUrl, html: parts.join('\n') }
  }
  async clearSession(id: ExternalConnectorId): Promise<void> {
    this.closeLogin(id)
    await this.ownerChecks.get(id)?.catch(() => undefined)
    const partition = this.getSession(id)
    if (!partition) return
    await partition.clearStorageData()
    await partition.closeAllConnections()
  }
}
