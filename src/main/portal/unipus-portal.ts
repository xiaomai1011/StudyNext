import { BrowserWindow, session } from 'electron'
import { UNIPUS_LOGIN_URL, UNIPUS_PORTAL_PARTITION, UNIPUS_PORTAL_URL } from '@shared/constants'
import {
  isUnipusAuthInterruptionUrl,
  isUnipusHardAuthInterruptionUrl,
  isValidDnsHostname
} from '@shared/portal-url'
import { isUnipusJwt, UNIPUS_RESTORE_JWT_MARGIN_MS } from '../integrations/unipus/tokens'
import type {
  UnipusAuthContext,
  UnipusCourseContentObservation
} from '../integrations/unipus/types'
import { UserFacingError } from '../lib/errors'
import {
  buildPortalWebPreferences,
  denyPortalPermissions,
  isAllowedPortalUrl,
  isTrustedSsoUrl
} from './security'
import {
  isUnipusAuthContextPage,
  parseUnipusAuthSnapshot,
  parseUnipusCookieAuth,
  UNIPUS_AUTH_SNAPSHOT_SCRIPT
} from './unipus-auth'
import { observeUnipusCourseContent } from './unipus-course-observer'

const BLANK_POPUP_TIMEOUT_MS = 3_000
const LOGIN_POLL_INTERVAL_MS = 800
const RESTORE_POLL_INTERVAL_MS = 400
const RESTORE_TIMEOUT_MS = 8_000
const VIEW_SSO_SETTLE_MS = 2_500

function isBlankPopupUrl(url: string): boolean {
  return url === '' || url === 'about:blank'
}

function upgradeUnipusHttpUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    const host = url.hostname
    if (
      url.protocol !== 'http:' ||
      url.username ||
      url.password ||
      url.port ||
      !isValidDnsHostname(host) ||
      (host !== 'unipus.cn' && !host.endsWith('.unipus.cn'))
    )
      return null
    url.protocol = 'https:'
    return url.href
  } catch {
    return null
  }
}

function isAllowedUnipusSubframe(url: string): boolean {
  return (
    url === 'about:blank' ||
    url === 'about:srcdoc' ||
    (url.startsWith('blob:https://') && isAllowedPortalUrl(url.slice('blob:'.length), 'unipus'))
  )
}

function isSilentPortalPage(raw: string): boolean {
  if (!isAllowedPortalUrl(raw, 'unipus') || isUnipusAuthInterruptionUrl(raw)) return false
  try {
    const url = new URL(raw)
    url.hash = decodeURIComponent(url.hash)
    return (
      `${url.origin}${url.pathname.replace(/\/$/, '')}` === UNIPUS_PORTAL_URL &&
      !isUnipusAuthInterruptionUrl(url.href) &&
      !/(?:^|[/#])do(?:[/#?]|$)/i.test(url.hash)
    )
  } catch {
    return false
  }
}

export type UnipusViewSessionKind = 'auth_context' | 'content'

export type UnipusRestoreResult =
  | { status: 'ok'; auth: UnipusAuthContext }
  | { status: 'interactive' | 'retryable' }

export class UnipusPortalController {
  private loginWindow: BrowserWindow | null = null
  private retryLoginDetection: ((cachedSchoolId: string | null) => void) | null = null
  private portalSession: Electron.Session | null = null
  private clearingSession = false
  private stopSilentRestore: (() => void) | null = null
  private jwtCookieWrite: Promise<void> | null = null
  private onAuthInterrupted: (() => void) | null = null
  private onViewSessionReady: ((kind: UnipusViewSessionKind) => void) | null = null
  private onLoginDetected: (() => void) | null = null
  private onCourseContentObserved: ((observation: UnipusCourseContentObservation) => void) | null =
    null
  private courseObserver: { contents: Electron.WebContents; stop: () => void } | null = null
  private closePendingPopup: (() => void) | null = null
  private canHandleLoginDetected = (): boolean => true

  constructor(
    private readonly getParentWindow: () => BrowserWindow | null,
    private readonly getTrustedSsoDomains: () => readonly string[] = () => []
  ) {}

  setAuthInterruptedHandler(handler: () => void): void {
    this.onAuthInterrupted = handler
  }

  setViewSessionReadyHandler(handler: (kind: UnipusViewSessionKind) => void): void {
    this.onViewSessionReady = handler
  }

  setLoginDetectedHandler(handler: () => void, canHandle = (): boolean => true): void {
    this.onLoginDetected = handler
    this.canHandleLoginDetected = canHandle
  }

  setCourseContentObservedHandler(
    handler: (observation: UnipusCourseContentObservation) => void
  ): void {
    this.onCourseContentObserved = handler
  }

  observeVisibleCourseContent(contents: Electron.WebContents): void {
    if (
      this.clearingSession ||
      !this.onCourseContentObserved ||
      this.courseObserver?.contents === contents
    )
      return
    this.stopObservingCourseContent()
    const stop = observeUnipusCourseContent(
      contents,
      (observation) => this.onCourseContentObserved?.(observation),
      () => {
        if (this.courseObserver?.contents === contents) this.courseObserver = null
      }
    )
    if (stop) this.courseObserver = { contents, stop }
  }

  stopObservingCourseContent(): void {
    this.courseObserver?.stop()
    this.courseObserver = null
  }

  assertAvailable(): void {
    if (this.clearingSession) {
      throw new UserFacingError('UNIPUS_BUSY', '正在退出 U校园，请稍后重试。')
    }
  }

  configureSession(): Electron.Session {
    if (!this.portalSession) {
      const portalSession = session.fromPartition(UNIPUS_PORTAL_PARTITION, { cache: false })
      denyPortalPermissions(portalSession)
      portalSession.webRequest.onBeforeRequest(
        { urls: ['http://*.unipus.cn/*', 'http://unipus.cn/*'] },
        (details, callback) => {
          const upgraded = upgradeUnipusHttpUrl(details.url)
          callback(upgraded ? { redirectURL: upgraded } : {})
        }
      )
      this.portalSession = portalSession
    }
    return this.portalSession
  }

  async openLoginWindow(cachedSchoolId: string | null = null): Promise<void> {
    this.assertAvailable()
    this.stopSilentRestore?.()
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.show()
      this.loginWindow.focus()
      this.retryLoginDetection?.(cachedSchoolId)
      return
    }
    const parent = this.getParentWindow()
    if (!parent || parent.isDestroyed()) {
      throw new UserFacingError('WINDOW_NOT_READY', '主窗口尚未就绪')
    }
    this.configureSession()
    const window = new BrowserWindow({
      parent,
      title: '登录 U校园',
      width: 1040,
      height: 760,
      webPreferences: buildPortalWebPreferences({ partition: UNIPUS_PORTAL_PARTITION })
    })
    window.setMenuBarVisibility(false)
    this.loginWindow = window
    this.guardNavigation(window.webContents, 'login')
    this.watchLoginWindow(window, cachedSchoolId)
    try {
      await window.loadURL(UNIPUS_LOGIN_URL)
    } catch {
      if (window.isDestroyed()) return
      const url = window.webContents.getURL()
      if (isAllowedPortalUrl(url, 'unipus')) return
      window.destroy()
      throw new UserFacingError('PORTAL_LOAD_FAILED', '无法加载 U校园登录页面。')
    }
  }

  hideLoginWindow(): void {
    const window = this.loginWindow
    if (window && !window.isDestroyed()) window.hide()
  }

  closeLoginWindow(): void {
    const window = this.loginWindow
    this.loginWindow = null
    this.retryLoginDetection = null
    if (window && !window.isDestroyed()) window.destroy()
  }

  private watchLoginWindow(window: BrowserWindow, cachedSchoolId: string | null): void {
    const contents = window.webContents
    let schoolId = cachedSchoolId
    let timer: ReturnType<typeof setInterval> | null = null
    let checking = false
    let detected = false
    const stopPolling = (): void => {
      if (timer !== null) clearInterval(timer)
      timer = null
    }
    const canCheck = (): boolean =>
      this.onLoginDetected !== null &&
      !detected &&
      this.loginWindow === window &&
      !window.isDestroyed() &&
      !contents.isDestroyed() &&
      isUnipusAuthContextPage(contents.getURL())

    const check = (): void => {
      if (!canCheck()) {
        stopPolling()
        return
      }
      timer ??= setInterval(check, LOGIN_POLL_INTERVAL_MS).unref()
      // An existing check or sync must not consume the window's only detection.
      if (checking || !this.canHandleLoginDetected()) return
      checking = true
      void this.readAuthContext('login', undefined, schoolId)
        .then((auth) => {
          if (!auth || !canCheck() || !this.canHandleLoginDetected()) return
          detected = true
          stopPolling()
          this.onLoginDetected?.()
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false
        })
    }

    this.retryLoginDetection = (nextSchoolId) => {
      // Reopening is an explicit retry; navigation alone must not repeat a failed attempt.
      schoolId = nextSchoolId
      detected = false
      check()
    }
    contents.on('did-navigate', check)
    contents.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
      if (isMainFrame) check()
    })
    contents.on('did-finish-load', check)
    contents.once('destroyed', stopPolling)
    window.once('closed', () => {
      stopPolling()
      if (this.loginWindow !== window) return
      this.loginWindow = null
      this.retryLoginDetection = null
    })
  }

  async readAuthContext(
    target: 'login' | 'view',
    view: Electron.WebContents | undefined,
    cachedSchoolId?: string | null
  ): Promise<UnipusAuthContext | null> {
    const loginWindow = this.loginWindow
    const login = loginWindow && !loginWindow.isDestroyed() ? loginWindow.webContents : undefined
    const contents = target === 'view' ? view : (login ?? view)
    if (!contents || contents.isDestroyed() || !isUnipusAuthContextPage(contents.getURL()))
      return null
    const url = new URL(contents.getURL())
    try {
      const snapshot: unknown = await contents.mainFrame.executeJavaScript(
        UNIPUS_AUTH_SNAPSHOT_SCRIPT
      )
      const current = (): boolean =>
        !contents.isDestroyed() &&
        isUnipusAuthContextPage(contents.getURL()) &&
        new URL(contents.getURL()).origin === url.origin
      if (!current()) return null
      // A shared partition cookie by itself says nothing about the embedded page's account.
      if (target === 'view') return parseUnipusAuthSnapshot(snapshot, undefined, cachedSchoolId)
      const cookie = (await contents.session.cookies.get({ url: url.origin, name: 'jwt' }))[0]
      return current() ? parseUnipusAuthSnapshot(snapshot, cookie?.value, cachedSchoolId) : null
    } catch {
      return null
    }
  }

  async readCookieAuth(cachedSchoolId: string | null): Promise<UnipusAuthContext | null> {
    this.assertAvailable()
    const cookies = await this.configureSession().cookies.get({ domain: 'unipus.cn', name: 'jwt' })
    const forDomain = (host: string) =>
      cookies.find(({ domain }) => domain?.replace(/^\./, '') === host)
    const cookie =
      forDomain('unipus.cn') ?? forDomain('ucloud.unipus.cn') ?? forDomain('uai.unipus.cn')
    return cookie ? parseUnipusCookieAuth(cookie, cachedSchoolId) : null
  }

  async restoreUnipusSessionViaPortal(
    cachedSchoolId: string | null,
    signal?: AbortSignal
  ): Promise<UnipusRestoreResult> {
    signal?.throwIfAborted()
    if (this.clearingSession || this.loginWindow || this.stopSilentRestore)
      return { status: 'retryable' }

    let window: BrowserWindow | undefined
    try {
      const portalSession = this.configureSession()
      if (!portalSession.isPersistent()) return { status: 'retryable' }
      window = new BrowserWindow({
        show: false,
        webPreferences: buildPortalWebPreferences({
          partition: UNIPUS_PORTAL_PARTITION,
          allowDevTools: false
        })
      })
      const auth = await this.waitForPortalRefresh(window, portalSession, cachedSchoolId, signal)
      signal?.throwIfAborted()
      return auth
    } catch {
      signal?.throwIfAborted()
      return { status: 'retryable' }
    } finally {
      if (window && !window.isDestroyed()) window.destroy()
    }
  }

  private async waitForPortalRefresh(
    window: BrowserWindow,
    portalSession: Electron.Session,
    cachedSchoolId: string | null,
    signal?: AbortSignal
  ): Promise<UnipusRestoreResult> {
    const contents = window.webContents
    let done = false
    let polling = false
    let resolveResult: (outcome: UnipusRestoreResult) => void = () => undefined
    const result = new Promise<UnipusRestoreResult>((resolve) => {
      resolveResult = resolve
    })
    const finish = (outcome: UnipusRestoreResult): void => {
      if (done) return
      done = true
      resolveResult(outcome)
    }
    const stop = (): void => finish({ status: 'retryable' })
    const interruption = (url: string): boolean =>
      isAllowedPortalUrl(url, 'unipus') && isUnipusAuthInterruptionUrl(url)
    const finishNavigation = (url: string, mainFrame: boolean): void => {
      if (interruption(url) && (mainFrame || isUnipusHardAuthInterruptionUrl(url))) {
        finish({ status: 'interactive' })
      } else stop()
    }
    const onPortal = (): boolean => !contents.isDestroyed() && isSilentPortalPage(contents.getURL())
    const guard = (
      event: Electron.Event & { url: string; isMainFrame: boolean },
      redirect = false
    ): void => {
      if (event.isMainFrame && isSilentPortalPage(event.url)) return
      // The SPA only needs the main document and its API requests, not embedded pages.
      event.preventDefault()
      if (event.isMainFrame || redirect || interruption(event.url)) {
        finishNavigation(event.url, event.isMainFrame)
      }
    }
    const blockDownload = (
      event: Electron.Event,
      _item: Electron.DownloadItem,
      source: Electron.WebContents
    ): void => {
      if (source !== contents) return
      event.preventDefault()
      stop()
    }
    const poll = async (): Promise<void> => {
      if (done || polling || !onPortal()) return
      polling = true
      try {
        const snapshot: unknown = await contents.mainFrame.executeJavaScript(
          UNIPUS_AUTH_SNAPSHOT_SCRIPT
        )
        if (done || !onPortal()) return
        const auth = parseUnipusAuthSnapshot(snapshot, undefined, cachedSchoolId)
        const now = Date.now()
        if (auth?.refreshTokenExpire != null && auth.refreshTokenExpire <= now) {
          stop()
          return
        }
        if (
          auth &&
          (auth.jwtExpire === null || auth.jwtExpire > now + UNIPUS_RESTORE_JWT_MARGIN_MS)
        ) {
          finish({ status: 'ok', auth })
        }
      } catch {
        // The frame may still be loading. Retry only within the bounded window.
      } finally {
        polling = false
      }
    }

    this.stopSilentRestore = stop
    const timer = setTimeout(stop, RESTORE_TIMEOUT_MS)
    const interval = setInterval(() => void poll(), RESTORE_POLL_INTERVAL_MS)
    try {
      contents.on('will-frame-navigate', (event) => guard(event))
      contents.on('will-navigate', (event) => guard(event))
      contents.on('will-redirect', (event) => guard(event, true))
      contents.on('did-navigate', (_event, url) => {
        if (!isSilentPortalPage(url)) finishNavigation(url, true)
      })
      contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame && !isSilentPortalPage(url)) finishNavigation(url, true)
      })
      contents.on('will-attach-webview', (event) => event.preventDefault())
      contents.setWindowOpenHandler(({ url }) => {
        if (interruption(url)) finishNavigation(url, true)
        return { action: 'deny' }
      })
      contents.once('destroyed', stop)
      portalSession.on('will-download', blockDownload)
      signal?.addEventListener('abort', stop, { once: true })
      if (signal?.aborted) stop()
      else void window.loadURL(UNIPUS_PORTAL_URL).catch(stop)
      return await result
    } finally {
      clearTimeout(timer)
      clearInterval(interval)
      signal?.removeEventListener('abort', stop)
      portalSession.off('will-download', blockDownload)
      this.stopSilentRestore = null
    }
  }

  async syncUnipusJwtCookie(jwt: string, jwtExpire: number | null): Promise<void> {
    if (this.clearingSession || this.loginWindow || this.jwtCookieWrite || !isUnipusJwt(jwt)) return
    if (jwtExpire !== null && (!Number.isFinite(jwtExpire) || jwtExpire <= Date.now())) return
    const portalSession = this.configureSession()
    if (!portalSession.isPersistent()) return
    const write = (async () => {
      const cookies = await portalSession.cookies.get({ domain: 'unipus.cn', name: 'jwt' })
      if (this.clearingSession || this.loginWindow) return
      const auth = parseUnipusCookieAuth({ value: jwt }, '0')
      const shared = cookies.find(({ domain, path }) => domain === '.unipus.cn' && path === '/')
      if (shared?.value === jwt) return
      const newer = shared && parseUnipusCookieAuth(shared, '0')
      if (
        auth &&
        newer &&
        newer.openId === auth.openId &&
        newer.jwtExpire !== null &&
        newer.jwtExpire > Math.max(jwtExpire ?? auth.jwtExpire ?? 0, Date.now())
      )
        return
      await portalSession.cookies.set({
        url: UNIPUS_PORTAL_URL,
        name: 'jwt',
        value: jwt,
        domain: '.unipus.cn',
        path: '/',
        secure: true,
        ...(jwtExpire === null ? {} : { expirationDate: jwtExpire / 1000 })
      })
      await portalSession.cookies.flushStore()
    })()
    this.jwtCookieWrite = write
    try {
      await write
    } finally {
      this.jwtCookieWrite = null
    }
  }

  destroy(): void {
    this.stopObservingCourseContent()
    this.closePendingPopup?.()
    this.stopSilentRestore?.()
    this.closeLoginWindow()
  }

  async clearSession(closeView: () => void): Promise<void> {
    this.clearingSession = true
    try {
      this.destroy()
      closeView()
      const portalSession = this.configureSession()
      // A cookie set already submitted to Chromium must settle before wiping the partition.
      await this.jwtCookieWrite?.catch(() => undefined)
      await portalSession.closeAllConnections()
      await portalSession.clearStorageData()
      await portalSession.cookies.flushStore()
      await portalSession.clearAuthCache()
      await portalSession.clearCache()
    } finally {
      this.clearingSession = false
    }
  }

  guardNavigation(
    contents: Electron.WebContents,
    target: 'login' | 'view',
    onBlocked?: () => void,
    onSubframeBlocked?: (url: string) => void
  ): void {
    let pendingAuthInterruptTimer: ReturnType<typeof setTimeout> | null = null
    let sawSoftAuthUrl = false
    let reportedInterruption: 'hard' | 'soft' | null = null
    const cancelPendingInterrupt = (): void => {
      if (pendingAuthInterruptTimer) clearTimeout(pendingAuthInterruptTimer)
      pendingAuthInterruptTimer = null
    }
    const trackViewAuthNavigation = (url: string, committed: boolean): void => {
      if (target !== 'view' || this.clearingSession || !isAllowedPortalUrl(url, 'unipus')) return
      if (isUnipusHardAuthInterruptionUrl(url)) {
        cancelPendingInterrupt()
        if (reportedInterruption !== 'hard') {
          reportedInterruption = 'hard'
          this.onAuthInterrupted?.()
        }
      } else if (isUnipusAuthInterruptionUrl(url)) {
        sawSoftAuthUrl = true
        // Normal cross-subdomain ticket exchanges leave login before this deadline.
        if (!pendingAuthInterruptTimer && !reportedInterruption) {
          pendingAuthInterruptTimer = setTimeout(() => {
            pendingAuthInterruptTimer = null
            if (!contents.isDestroyed() && !this.clearingSession) {
              const current = contents.getURL()
              if (!isAllowedPortalUrl(current, 'unipus') || !isUnipusAuthInterruptionUrl(current))
                return
              reportedInterruption = 'soft'
              this.onAuthInterrupted?.()
            }
          }, VIEW_SSO_SETTLE_MS)
        }
      } else if (committed) {
        cancelPendingInterrupt()
        reportedInterruption = null
        if (sawSoftAuthUrl) {
          sawSoftAuthUrl = false
          this.onViewSessionReady?.(isUnipusAuthContextPage(url) ? 'auth_context' : 'content')
        }
      }
    }
    const allowed = (url: string, mainFrame: boolean): boolean => {
      if (mainFrame) trackViewAuthNavigation(url, false)
      const loginTrustedSso =
        target === 'login' &&
        mainFrame &&
        isTrustedSsoUrl(url, this.getTrustedSsoDomains()) &&
        !isAllowedPortalUrl(url, 'chaoxing')
      if (
        isAllowedPortalUrl(url, 'unipus') ||
        loginTrustedSso ||
        (!mainFrame && isAllowedUnipusSubframe(url))
      )
        return true
      if (mainFrame) onBlocked?.()
      else onSubframeBlocked?.(url)
      return false
    }
    const openInParent = (url: string): void => {
      if (this.clearingSession || contents.isDestroyed()) return
      const targetUrl = upgradeUnipusHttpUrl(url) ?? url
      if (allowed(targetUrl, true)) void contents.loadURL(targetUrl).catch(() => undefined)
    }
    const guard = (event: Electron.Event & { url: string; isMainFrame: boolean }): void => {
      if (event.isMainFrame && upgradeUnipusHttpUrl(event.url)) {
        event.preventDefault()
        openInParent(event.url)
      } else if (!allowed(event.url, event.isMainFrame)) {
        event.preventDefault()
      }
    }
    contents.on('will-frame-navigate', guard)
    contents.on('will-redirect', guard)
    contents.on('will-attach-webview', (event) => event.preventDefault())
    contents.setWindowOpenHandler(({ url }) => {
      if (target === 'view' && !this.clearingSession && isBlankPopupUrl(url)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: buildPortalWebPreferences({ partition: UNIPUS_PORTAL_PARTITION })
          }
        }
      }
      openInParent(url)
      return { action: 'deny' }
    })
    if (target === 'view') {
      contents.on('did-create-window', (childWindow) =>
        this.guardBlankPopup(contents, childWindow, openInParent)
      )
      contents.on('did-navigate', (_event, url) => trackViewAuthNavigation(url, true))
      contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame) trackViewAuthNavigation(url, true)
      })
      contents.on('did-finish-load', () => trackViewAuthNavigation(contents.getURL(), true))
      contents.once('destroyed', () => {
        cancelPendingInterrupt()
        sawSoftAuthUrl = false
        reportedInterruption = null
      })
    }
  }

  private guardBlankPopup(
    opener: Electron.WebContents,
    childWindow: BrowserWindow,
    openInParent: (url: string) => void
  ): void {
    if (childWindow.isDestroyed()) return
    if (this.clearingSession || opener.isDestroyed()) {
      childWindow.destroy()
      return
    }
    // At most one hidden redirect handoff is needed at a time.
    this.closePendingPopup?.()
    const child = childWindow.webContents
    let finished = false
    const cleanup = (): void => {
      finished = true
      clearTimeout(timer)
      opener.off('destroyed', close)
      if (this.closePendingPopup === close) this.closePendingPopup = null
    }
    const close = (): void => {
      if (finished) return
      cleanup()
      if (!childWindow.isDestroyed()) childWindow.destroy()
    }
    const capture = (url: string, event?: Electron.Event): void => {
      if (finished || isBlankPopupUrl(url)) return
      event?.preventDefault()
      close()
      openInParent(url)
    }
    const timer = setTimeout(close, BLANK_POPUP_TIMEOUT_MS).unref()
    this.closePendingPopup = close
    childWindow.once('closed', cleanup)
    opener.once('destroyed', close)
    child.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.on('will-attach-webview', (event) => event.preventDefault())
    child.on('will-frame-navigate', (event) => {
      if (!event.isMainFrame && !isBlankPopupUrl(event.url)) event.preventDefault()
    })
    child.on('will-navigate', (event) => capture(event.url, event))
    child.on('will-redirect', (event) => {
      if (event.isMainFrame) capture(event.url, event)
      else event.preventDefault()
    })
    // Some navigations may already have committed by the time Electron notifies us.
    child.on('did-navigate', (_event, url) => capture(url))
    capture(child.getURL())
  }
}
