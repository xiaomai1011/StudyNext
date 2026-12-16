import { BrowserWindow, net, session, type Session } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { JWXT_PORTAL_PARTITION } from '@shared/constants'
import type { JwxtUntrustedDomain } from '@shared/jwxt-contract'
import type { JwxtAdapterKind } from '@shared/types'
import {
  isJwxtSamePortalOriginOrTrustedWebVpn,
  isJwxtUrlAllowed,
  normalizeJwxtBaseUrl,
  normalizeJwxtTrustedDomains,
  parseHttpUrl,
  resolveEffectiveJwxtAdapterKind
} from '@shared/jwxt-url'
import {
  assertJwxtResponse,
  isJwxtAuthUrl,
  JwxtAuthExpiredError,
  type JwxtHttpFetcher
} from '../integrations/jwxt/adapter'
import { isJwxtReadRequest } from '../integrations/jwxt/endpoints'
import { getJwxtAdapterPaths } from '../integrations/jwxt/registry'
import { errorMessage, UserFacingError } from '../lib/errors'
import {
  MULTI_FRAME_LOGIN_GATE_SCRIPT,
  parseLoginGateInspectionResult
} from './login-session-watcher'
import { buildPortalWebPreferences, denyPortalPermissions } from './security'

interface PortalOptions {
  getParentWindow: () => BrowserWindow | null
  getConfig: () => {
    baseUrl: string
    loginEntryUrl?: string
    trustedDomains: readonly string[]
    adapterOverride?: JwxtAdapterKind | null
  }
  // Persist the owner separately from cookies so a workspace switch (even after
  // a restart/crash) cannot reuse another workspace's academic login.
  ownerPath: string
  workspaceId: string
  onUntrustedDomain?: (event: JwxtUntrustedDomain) => void
  onLoginDetected?: (url: string, htmlSnippet?: string) => void
  onAuthGateSeen?: () => void
  /** Fired when the user or the OS closes the last remaining login window. */
  onAllLoginWindowsClosed?: () => void
}

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_CHILD_WINDOWS = 4

function normalizePathname(url: URL): string {
  return url.pathname.replace(/\/+$/, '') || '/'
}

function isSameUrlPath(a: URL, b: URL): boolean {
  return a.origin === b.origin && normalizePathname(a) === normalizePathname(b)
}

function isJwxtPortalHomeUrl(
  rawUrl: string,
  baseUrl: string,
  loginEntryUrl: string | undefined,
  trustedDomains: readonly string[]
): boolean {
  if (!isJwxtSamePortalOriginOrTrustedWebVpn(rawUrl, baseUrl, trustedDomains)) return false
  const url = parseHttpUrl(rawUrl)
  if (!url) return false
  const base = parseHttpUrl(baseUrl)
  if (base && base.hostname === url.hostname && base.port === url.port) {
    const prefix = base.pathname.replace(/\/$/, '')
    if (prefix && url.pathname !== prefix && !url.pathname.startsWith(prefix + '/')) return false
  }
  // A configured login entry can live under the portal base. It is never the home page.
  const entry = loginEntryUrl ? parseHttpUrl(loginEntryUrl) : null
  if (entry && isSameUrlPath(entry, url)) return false
  return !isJwxtAuthUrl(rawUrl) && !/\/sso(?:\/|$)/i.test(url.pathname)
}

function resolveJwxtHomeUrl(
  baseUrl: string,
  homePath: string,
  loginEntryUrl: string | undefined
): string {
  if (!homePath) return ''
  const candidate = baseUrl + homePath
  if (!loginEntryUrl) return candidate
  const entry = parseHttpUrl(loginEntryUrl)
  const home = parseHttpUrl(candidate)
  if (entry && home && isSameUrlPath(entry, home)) return ''
  return candidate === loginEntryUrl ? '' : candidate
}

function classifyLoadFailure(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  const detail = `${typeof code === 'string' ? code : ''} ${errorMessage(error)}`
  if (/ERR_CERT_|ERR_SSL_/i.test(detail))
    return '教务网站 HTTPS 证书不受信任或已过期，请检查校园网或尝试通过校内统一认证入口访问。'
  if (
    /ERR_NAME_NOT_RESOLVED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_TIMED_OUT|ERR_INTERNET_DISCONNECTED/i.test(
      detail
    )
  )
    return '无法连接教务系统，请确认已连接校园网或校内 VPN，并核对教务地址。'
  return '无法打开教务系统，请检查校园网络或地址。'
}

export class JwxtPortalController {
  private loginWindow: BrowserWindow | null = null
  private readonly childWindows = new Set<BrowserWindow>()
  private loginGeneration = 0
  private pendingUntrustedUrl: string | null = null
  private partition: Session | null = null
  private ownerCheck: Promise<void> | null = null
  private closing = new AbortController()
  private readonly entryStartupWindows = new WeakSet<BrowserWindow>()
  private suppressClosedNotice = false

  constructor(private readonly options: PortalOptions) {}

  private allowed(raw: string): boolean {
    if (this.closing.signal.aborted) return false
    const { baseUrl, loginEntryUrl, trustedDomains } = this.options.getConfig()
    return Boolean(baseUrl) && isJwxtUrlAllowed(raw, baseUrl, trustedDomains, loginEntryUrl)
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

  async openLogin(
    options?: boolean | { authenticated?: boolean; forceLogin?: boolean }
  ): Promise<void> {
    const authenticated = typeof options === 'boolean' ? options : options?.authenticated === true
    const forceLogin = typeof options === 'boolean' ? false : options?.forceLogin === true
    const lifetime = this.closing.signal
    const opening = ++this.loginGeneration
    const { baseUrl, loginEntryUrl, adapterOverride } = this.options.getConfig()
    if (!baseUrl) throw new UserFacingError('JWXT_NOT_CONFIGURED', '请先配置教务系统地址。')
    const adapterKind = resolveEffectiveJwxtAdapterKind(baseUrl, adapterOverride)
    const { loginPath, homePath } = getJwxtAdapterPaths(adapterKind)
    const defaultZfsoftPaths =
      adapterKind === 'zfsoft' && (/\/jwglxt$/i.test(baseUrl) || adapterOverride === 'zfsoft')
    const directLogin = defaultZfsoftPaths && loginPath ? baseUrl + loginPath : baseUrl
    const entryUrl = loginEntryUrl || directLogin
    const homeUrl = resolveJwxtHomeUrl(baseUrl, homePath, loginEntryUrl)
    const url = !forceLogin && authenticated && homeUrl ? homeUrl : entryUrl
    const activeWindow = this.activeWindow()
    if (!forceLogin && activeWindow) {
      activeWindow.focus()
      return
    }
    if (forceLogin) {
      // Destroying popups while reopening must not look like the user closed everything.
      this.withoutClosedNotice(() => {
        for (const child of this.childWindows) {
          if (!child.isDestroyed()) child.destroy()
        }
        this.childWindows.clear()
      })
      const loginWindow = this.loginWindow
      if (loginWindow && !loginWindow.isDestroyed()) {
        this.pendingUntrustedUrl = null
        if (loginEntryUrl && url === loginEntryUrl) this.entryStartupWindows.add(loginWindow)
        await this.load(loginWindow, url)
        if (!loginWindow.isDestroyed()) loginWindow.focus()
        return
      }
      // Only popups survived: fall through and rebuild a fresh main login window.
    }
    await this.prepareSession()
    lifetime.throwIfAborted()
    if (opening !== this.loginGeneration) return
    const parent = this.options.getParentWindow()
    const window = new BrowserWindow({
      ...this.loginWindowOptions(),
      ...(parent && !parent.isDestroyed() ? { parent } : {})
    })
    window.setMenuBarVisibility?.(false)
    this.loginWindow = window
    window.on('closed', () => {
      if (this.loginWindow === window) {
        this.loginWindow = null
        this.pendingUntrustedUrl = null
      }
      this.notifyAllLoginWindowsClosed()
    })
    if (loginEntryUrl && url === loginEntryUrl) this.entryStartupWindows.add(window)
    this.attachWindowGuards(window)
    await this.load(window, url)
  }

  private withoutClosedNotice(run: () => void): void {
    const previous = this.suppressClosedNotice
    this.suppressClosedNotice = true
    try {
      run()
    } finally {
      this.suppressClosedNotice = previous
    }
  }

  private notifyAllLoginWindowsClosed(): void {
    if (this.closing.signal.aborted || this.suppressClosedNotice) return
    if (this.loginWindow && !this.loginWindow.isDestroyed()) return
    if (this.childWindows.size > 0) return
    this.options.onAllLoginWindowsClosed?.()
  }

  private isAuthGateUrl(rawUrl: string, window?: BrowserWindow): boolean {
    if (window && this.entryStartupWindows.delete(window)) return true
    const url = parseHttpUrl(rawUrl)
    if (!url) return false
    if (isJwxtAuthUrl(rawUrl)) return true
    if (/\/sso(?:\/|$)/i.test(url.pathname)) return true
    const { loginEntryUrl } = this.options.getConfig()
    const entry = loginEntryUrl ? parseHttpUrl(loginEntryUrl) : null
    return Boolean(entry && isSameUrlPath(entry, url))
  }

  private notifyAuthGate(window: BrowserWindow, rawUrl: string): void {
    if (this.closing.signal.aborted) return
    if (!this.isAuthGateUrl(rawUrl, window)) return
    this.options.onAuthGateSeen?.()
  }

  private loginWindowOptions(): Electron.BrowserWindowConstructorOptions {
    return {
      width: 1120,
      height: 820,
      title: 'StudyNext · 教务系统',
      autoHideMenuBar: true,
      webPreferences: buildPortalWebPreferences({
        partition: JWXT_PORTAL_PARTITION,
        allowDevTools: false
      })
    }
  }

  private activeWindow(): BrowserWindow | undefined {
    const windows = [this.loginWindow, ...this.childWindows].filter(
      (window): window is BrowserWindow => window !== null && !window.isDestroyed()
    )
    return windows.find((window) => window.isFocused()) ?? windows.at(-1)
  }

  private attachWindowGuards(window: BrowserWindow): void {
    const contents = window.webContents
    const guard = (details: { url: string; preventDefault(): void }, mainFrame: boolean) => {
      if (this.allowed(details.url)) return true
      details.preventDefault()
      if (mainFrame) this.notifyUntrusted(details.url)
      return false
    }
    contents.on('will-navigate', (details) => {
      if (guard(details, true)) this.notifyAuthGate(window, details.url)
    })
    contents.on('will-frame-navigate', (details) => {
      if (!details.isMainFrame && details.url !== 'about:blank' && details.url !== 'about:srcdoc')
        guard(details, false)
    })
    contents.on('will-redirect', (details) => {
      if (guard(details, details.isMainFrame) && details.isMainFrame)
        this.notifyAuthGate(window, details.url)
    })
    const detectLogin = async (url: string): Promise<void> => {
      const closing = this.closing.signal
      const { baseUrl, loginEntryUrl, trustedDomains } = this.options.getConfig()
      if (closing.aborted || window.isDestroyed()) return
      if (!isJwxtPortalHomeUrl(url, baseUrl, loginEntryUrl, trustedDomains ?? [])) return

      // Some schools serve their login form at the portal root or inside frames.
      let rawInspection: unknown
      try {
        rawInspection = await contents.executeJavaScript(MULTI_FRAME_LOGIN_GATE_SCRIPT)
      } catch {
        return
      }
      if (window.isDestroyed() || closing.aborted) return
      const inspection = parseLoginGateInspectionResult(rawInspection)
      if (inspection.isLoginGate) {
        this.options.onAuthGateSeen?.()
        return
      }
      const currentUrl = contents.getURL()
      if (
        currentUrl === url &&
        isJwxtPortalHomeUrl(currentUrl, baseUrl, loginEntryUrl, trustedDomains ?? [])
      )
        this.options.onLoginDetected?.(url, inspection.htmlSnippet)
    }
    contents.on('did-finish-load', () => {
      const url = contents.getURL()
      this.notifyAuthGate(window, url)
      void detectLogin(url)
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return
      this.notifyAuthGate(window, url)
      void detectLogin(url)
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (url !== 'about:blank' && !this.allowed(url)) {
        this.notifyUntrusted(url)
        return { action: 'deny' }
      }
      if (this.closing.signal.aborted || this.childWindows.size >= MAX_CHILD_WINDOWS)
        return { action: 'deny' }
      // Electron handles the original navigation, including a form's POST body.
      return { action: 'allow', overrideBrowserWindowOptions: this.loginWindowOptions() }
    })
    contents.on('did-create-window', (child) => {
      if (this.closing.signal.aborted || this.childWindows.size >= MAX_CHILD_WINDOWS) {
        child.destroy()
        return
      }
      child.setMenuBarVisibility?.(false)
      this.childWindows.add(child)
      child.once('closed', () => {
        this.childWindows.delete(child)
        this.notifyAllLoginWindowsClosed()
      })
      this.attachWindowGuards(child)
    })
  }

  private async load(window: BrowserWindow, url: string): Promise<void> {
    if (!this.allowed(url) || window.isDestroyed()) return
    try {
      await window.loadURL(url)
    } catch (error) {
      if (this.pendingUntrustedUrl || window.isDestroyed()) return
      throw new UserFacingError('JWXT_PORTAL_LOAD_FAILED', classifyLoadFailure(error))
    }
  }

  approveTrustedDomainAndResume(hostname: string): void {
    const pending = this.pendingUntrustedUrl
    const window = this.activeWindow()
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
    this.withoutClosedNotice(() => {
      for (const child of this.childWindows) {
        if (!child.isDestroyed()) child.destroy()
      }
      this.childWindows.clear()
      if (window && !window.isDestroyed()) window.destroy()
    })
  }

  suspend(): void {
    this.closing.abort()
    this.closeLogin()
  }

  resume(): void {
    if (this.closing.signal.aborted) this.closing = new AbortController()
  }

  readonly fetchInSession: JwxtHttpFetcher = async (raw, init = {}) => {
    const { baseUrl, loginEntryUrl } = this.options.getConfig()
    const isReadRequest = (rawUrl: string) => {
      if (!baseUrl || !this.allowed(rawUrl)) return false
      const url = new URL(rawUrl)
      return url.href !== loginEntryUrl && isJwxtReadRequest(baseUrl, url, init)
    }
    if (!isReadRequest(raw))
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
          nextMethod !== method ||
          !isReadRequest(nextUrl) ||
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
    const window = this.activeWindow()
    if (!window) throw new UserFacingError('JWXT_PORTAL_CLOSED', '请先打开教务页面。')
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
      (this.loginWindow !== window && !this.childWindows.has(window)) ||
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
