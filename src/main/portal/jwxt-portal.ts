import { BrowserWindow, net, session, type Session } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { JWXT_PORTAL_PARTITION } from '@shared/constants'
import type { JwxtUntrustedDomain } from '@shared/jwxt-contract'
import {
  isJwxtUrlAllowed,
  normalizeJwxtBaseUrl,
  normalizeJwxtTrustedDomains
} from '@shared/jwxt-url'
import {
  assertJwxtResponse,
  isJwxtAuthUrl,
  JwxtAuthExpiredError,
  type JwxtHttpFetcher
} from '../integrations/jwxt/adapter'
import { isJwxtReadRequest } from '../integrations/jwxt/endpoints'
import { UserFacingError } from '../lib/errors'
import { buildPortalWebPreferences, denyPortalPermissions } from './security'

interface PortalOptions {
  getParentWindow: () => BrowserWindow | null
  getConfig: () => { baseUrl: string; trustedDomains: readonly string[] }
  // Persist the owner separately from cookies so a workspace switch (even after
  // a restart/crash) cannot reuse another workspace's academic login.
  ownerPath: string
  workspaceId: string
  onUntrustedDomain?: (event: JwxtUntrustedDomain) => void
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export class JwxtPortalController {
  private loginWindow: BrowserWindow | null = null
  private loginGeneration = 0
  private pendingUntrustedUrl: string | null = null
  private partition: Session | null = null
  private ownerCheck: Promise<void> | null = null
  private closing = new AbortController()

  constructor(private readonly options: PortalOptions) {}

  private allowed(raw: string): boolean {
    if (this.closing.signal.aborted) return false
    const { baseUrl, trustedDomains } = this.options.getConfig()
    return Boolean(baseUrl) && isJwxtUrlAllowed(raw, baseUrl, trustedDomains)
  }

  private notifyUntrusted(raw: string): void {
    if (this.closing.signal.aborted) return
    const normalized = normalizeJwxtBaseUrl(raw)
    if (!normalized.ok || !normalizeJwxtTrustedDomains([normalized.hostname]).length) return
    const { baseUrl } = this.options.getConfig()
    const base = normalizeJwxtBaseUrl(baseUrl)
    if (!base.ok || base.hostname === normalized.hostname) return
    this.pendingUntrustedUrl = raw
    const { origin, hostname } = normalized
    // Paths can also contain WebVPN/SSO tokens, so expose only the origin.
    this.options.onUntrustedDomain?.({ origin, hostname, displayUrl: origin })
  }

  private getSession(): Session {
    if (!this.partition) {
      const partition = session.fromPartition(JWXT_PORTAL_PARTITION, { cache: false })
      denyPortalPermissions(partition)
      partition.on('will-download', (event) => event.preventDefault())
      partition.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
        (details, done) => {
          // Covers frames, resources and form submissions, not just top-level navigation.
          if (this.allowed(details.url)) {
            done({})
            return
          }
          if (details.resourceType === 'mainFrame') this.notifyUntrusted(details.url)
          done({ cancel: true })
        }
      )
      this.partition = partition
    }
    return this.partition
  }

  private async prepareSession(): Promise<Session> {
    const partition = this.getSession()
    const closing = this.closing.signal
    closing.throwIfAborted()
    const { ownerPath, workspaceId } = this.options
    const owner = JSON.stringify([workspaceId, this.options.getConfig().baseUrl])
    this.ownerCheck ??= (async () => {
      let existing: string | null = null
      try {
        existing = readFileSync(ownerPath, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      if (existing !== owner) {
        await partition.clearStorageData()
        await partition.closeAllConnections()
        closing.throwIfAborted()
        writeFileSync(ownerPath, owner, { encoding: 'utf8', mode: 0o600 })
      }
    })().finally(() => {
      this.ownerCheck = null
    })
    await this.ownerCheck
    closing.throwIfAborted()
    return partition
  }

  async openLogin(authenticated = false): Promise<void> {
    const lifetime = this.closing.signal
    const opening = ++this.loginGeneration
    const { baseUrl } = this.options.getConfig()
    if (!baseUrl) throw new UserFacingError('JWXT_NOT_CONFIGURED', '请先配置教务系统地址。')
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.focus()
      return
    }
    await this.prepareSession()
    lifetime.throwIfAborted()
    if (opening !== this.loginGeneration) return
    const parent = this.options.getParentWindow()
    const window = new BrowserWindow({
      width: 1120,
      height: 820,
      title: 'StudyNext · 教务系统',
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      webPreferences: buildPortalWebPreferences({
        partition: JWXT_PORTAL_PARTITION,
        allowDevTools: false
      })
    })
    this.loginWindow = window
    window.on('closed', () => {
      if (this.loginWindow === window) {
        this.loginWindow = null
        this.pendingUntrustedUrl = null
      }
    })
    const guard = (details: { url: string; preventDefault(): void }, mainFrame: boolean) => {
      if (this.allowed(details.url)) return
      details.preventDefault()
      if (mainFrame) this.notifyUntrusted(details.url)
    }
    window.webContents.on('will-navigate', (details) => guard(details, true))
    window.webContents.on('will-frame-navigate', (details) => {
      if (!details.isMainFrame && details.url !== 'about:blank' && details.url !== 'about:srcdoc')
        guard(details, false)
    })
    window.webContents.on('will-redirect', (details) => guard(details, details.isMainFrame))
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (!this.allowed(url)) this.notifyUntrusted(url)
      else void this.load(window, url).catch(() => undefined)
      return { action: 'deny' }
    })
    await this.load(
      window,
      /\/jwglxt$/i.test(baseUrl)
        ? baseUrl + (authenticated ? '/xtgl/index_initMenu.html' : '/xtgl/login_slogin.html')
        : baseUrl
    )
  }

  private async load(window: BrowserWindow, url: string): Promise<void> {
    if (!this.allowed(url) || window.isDestroyed()) return
    try {
      await window.loadURL(url)
    } catch {
      if (this.pendingUntrustedUrl || window.isDestroyed()) return
      throw new UserFacingError(
        'JWXT_PORTAL_LOAD_FAILED',
        '无法打开教务系统，请检查校园网络或地址。'
      )
    }
  }

  approveTrustedDomainAndResume(hostname: string): void {
    const pending = this.pendingUntrustedUrl
    const window = this.loginWindow
    if (!pending || !window || !this.allowed(pending) || new URL(pending).hostname !== hostname)
      return
    this.pendingUntrustedUrl = null
    void this.load(window, pending).catch(() => undefined)
  }

  closeLogin(): void {
    this.loginGeneration++
    this.pendingUntrustedUrl = null
    const window = this.loginWindow
    this.loginWindow = null
    if (window && !window.isDestroyed()) window.destroy()
  }

  suspend(): void {
    this.closing.abort()
    this.closeLogin()
  }

  resume(): void {
    if (this.closing.signal.aborted) this.closing = new AbortController()
  }

  readonly fetchInSession: JwxtHttpFetcher = async (raw, init = {}) => {
    const { baseUrl } = this.options.getConfig()
    if (!baseUrl || !this.allowed(raw) || !isJwxtReadRequest(baseUrl, new URL(raw), init))
      throw new UserFacingError('JWXT_REQUEST_BLOCKED', '教务请求不在只读白名单内。')
    const signals = [this.closing.signal, AbortSignal.timeout(20_000)]
    if (init.signal) signals.push(init.signal)
    const signal = AbortSignal.any(signals)
    const partition = await this.prepareSession()
    signal.throwIfAborted()
    // Electron's session.fetch does not expose manual 3xx Location reliably.
    // net.request pauses before following a redirect and exposes the next method.
    return new Promise((resolve, reject) => {
      let url = raw
      let redirects = 0
      let settled = false
      const method = init.method ?? 'GET'
      const request = net.request({
        url,
        method,
        session: partition,
        credentials: 'include',
        useSessionCookies: true,
        redirect: 'manual'
      })
      request.setHeader('Cache-Control', 'no-cache')
      if (init.body !== undefined)
        request.setHeader('Content-Type', 'application/x-www-form-urlencoded; charset=UTF-8')
      const cleanup = () => signal.removeEventListener('abort', abort)
      const fail = (error: unknown) => {
        if (settled) return
        settled = true
        cleanup()
        request.abort()
        reject(error)
      }
      const abort = () => fail(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      request.on('error', fail)
      request.on('abort', () => fail(new Error('JWXT request aborted')))
      request.on('redirect', (_status, nextMethod, nextUrl) => {
        if (settled) return
        if (isJwxtAuthUrl(nextUrl)) {
          fail(new JwxtAuthExpiredError())
          return
        }
        if (
          ++redirects > 6 ||
          !this.allowed(nextUrl) ||
          nextMethod !== method ||
          !isJwxtReadRequest(baseUrl, new URL(nextUrl), init) ||
          (url.startsWith('https:') && !nextUrl.startsWith('https:'))
        ) {
          fail(new UserFacingError('JWXT_REDIRECT_BLOCKED', '已阻止教务请求跳转到非只读地址。'))
          return
        }
        url = nextUrl
        request.followRedirect()
      })
      request.on('response', (response) => {
        if (settled) return
        const status = response.statusCode
        if (status === 401 || status === 403) {
          fail(new JwxtAuthExpiredError())
          return
        }
        const header = response.headers['content-type']
        const contentType = Array.isArray(header) ? (header[0] ?? '') : (header ?? '')
        const chunks: Buffer[] = []
        let size = 0
        response.on('error', fail)
        response.on('data', (chunk: Buffer) => {
          if (settled) return
          size += chunk.length
          if (size > MAX_RESPONSE_BYTES) fail(new Error('JWXT response too large'))
          else chunks.push(chunk)
        })
        response.on('end', () => {
          if (settled) return
          const charset = /charset\s*=\s*["']?(gb2312|gbk|gb18030)\b/i.exec(contentType)?.[1]
          const text = new TextDecoder(charset ?? 'utf-8').decode(Buffer.concat(chunks, size))
          const result = { status, url, contentType, text }
          try {
            assertJwxtResponse(result)
          } catch (error) {
            fail(error)
            return
          }
          settled = true
          cleanup()
          resolve(result)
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

  async captureActivePageHtml(): Promise<{ url: string; html: string }> {
    const window = this.loginWindow
    if (!window || window.isDestroyed())
      throw new UserFacingError('JWXT_PORTAL_CLOSED', '请先打开教务页面。')
    const frame = window.webContents.mainFrame
    const expectedUrl = frame.url
    if (!this.allowed(expectedUrl))
      throw new UserFacingError('JWXT_PAGE_BLOCKED', '无法读取当前教务页面。')
    if (isJwxtAuthUrl(expectedUrl)) throw new JwxtAuthExpiredError()
    // ZFSoft can render the actual table in an iframe within the menu shell.
    const result: unknown = await frame.executeJavaScript(`(() => {
      const url = location.href;
      const html = document.documentElement.outerHTML;
      const frames = [];
      const maxBytes = ${MAX_RESPONSE_BYTES};
      const encoder = new TextEncoder();
      const tooLarge = { url, html: null, frames: [] };
      if (html.length > maxBytes) return tooLarge;
      let bytes = encoder.encode(html).byteLength;
      if (bytes > maxBytes) return tooLarge;

      for (const iframe of document.querySelectorAll('iframe')) {
        let frameUrl;
        let frameHtml;
        try {
          const child = iframe.contentWindow;
          if (!child || child.location.origin !== location.origin) continue;
          frameUrl = child.location.href;
          frameHtml = iframe.contentDocument?.documentElement?.outerHTML;
        } catch {
          // Cross-origin or sandboxed frame; its DOM is not readable.
          continue;
        }
        if (!frameHtml) continue;
        if (bytes + 1 + frameHtml.length > maxBytes) return tooLarge;
        bytes += 1 + encoder.encode(frameHtml).byteLength;
        if (bytes > maxBytes) return tooLarge;
        frames.push({ url: frameUrl, html: frameHtml });
      }
      return { url, html, frames };
    })()`)
    const page = result as { url?: unknown; html?: unknown; frames?: unknown } | null
    if (
      !page ||
      page.url !== expectedUrl ||
      typeof page.html !== 'string' ||
      !Array.isArray(page.frames) ||
      this.loginWindow !== window ||
      window.isDestroyed() ||
      window.webContents.mainFrame !== frame ||
      frame.url !== expectedUrl ||
      !this.allowed(expectedUrl)
    )
      throw new UserFacingError('JWXT_PAGE_CHANGED', '页面过大或已经变化，请重新读取。')
    // Recheck returned frame URLs in the main process. Trusting a navigation
    // domain does not make it same-origin for DOM capture.
    const origin = new URL(expectedUrl).origin
    const parts = [page.html]
    let bytes = Buffer.byteLength(page.html)
    for (const sub of page.frames as Array<{ url?: unknown; html?: unknown } | null>) {
      if (
        typeof sub?.url !== 'string' ||
        !this.allowed(sub.url) ||
        new URL(sub.url).origin !== origin
      )
        continue
      if (isJwxtAuthUrl(sub.url)) throw new JwxtAuthExpiredError()
      if (typeof sub.html !== 'string' || !sub.html) continue
      bytes += 1 + Buffer.byteLength(sub.html)
      if (bytes > MAX_RESPONSE_BYTES) break
      parts.push(sub.html)
    }
    if (bytes > MAX_RESPONSE_BYTES)
      throw new UserFacingError('JWXT_PAGE_CHANGED', '页面过大或已经变化，请重新读取。')
    return { url: expectedUrl, html: parts.join('\n') }
  }

  async clearSession(): Promise<void> {
    this.closeLogin()
    await this.ownerCheck?.catch(() => undefined)
    const partition = this.getSession()
    await partition.clearStorageData()
    await partition.closeAllConnections()
  }
}
