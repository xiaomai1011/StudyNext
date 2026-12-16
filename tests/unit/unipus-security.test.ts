import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PORTAL_PARTITION,
  UNIPUS_BUILTIN_ENTRIES,
  UNIPUS_LOGIN_URL,
  UNIPUS_PORTAL_PARTITION,
  UNIPUS_PORTAL_URL
} from '@shared/constants'
import { redactDiagnosticText } from '@shared/diagnostics'
import {
  detectPortalPlatform,
  isAllowedPortalUrl,
  matchesUnipusHomeworkUrl,
  normalizePortalTargetUrl
} from '@shared/portal-url'
import { sanitizeBridgeText } from '../../src/main/agent-bridge/redaction'
import { sanitizeAgentResult } from '../../src/mcp/sanitize'
import {
  buildPortalSecurityState,
  buildPortalWebPreferences,
  denyPortalPermissions,
  isPortalNavigationAllowed,
  portalPartition
} from '../../src/main/portal/security'
import {
  isUnipusAuthContextPage,
  parseUnipusAuthSnapshot,
  parseUnipusCookieAuth
} from '../../src/main/portal/unipus-auth'
import { UnipusPortalController } from '../../src/main/portal/unipus-portal'

const { createBrowserWindow, fromPartition } = vi.hoisted(() => ({
  createBrowserWindow: vi.fn<(options: Electron.BrowserWindowConstructorOptions) => object>(),
  fromPartition: vi.fn<(name: string, options?: Electron.FromPartitionOptions) => object>()
}))

vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: function (options: Electron.BrowserWindowConstructorOptions) {
    return createBrowserWindow(options)
  },
  session: { fromPartition }
}))

afterEach(() => vi.useRealTimers())

const ucloud = UNIPUS_PORTAL_URL
const work = 'https://uai.unipus.cn/app/homework/my-homework/do/123'

function fixtureJwt(claims: object): string {
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'HS256' })}.${encode(claims)}.fixture-signature`
}

function windowFixture(getTrustedSsoDomains?: () => readonly string[]) {
  createBrowserWindow.mockClear()
  fromPartition.mockClear()
  const cookies = {
    get: vi.fn<() => Promise<Partial<Electron.Cookie>[]>>().mockResolvedValue([]),
    set: vi
      .fn<(cookie: Electron.CookiesSetDetails) => Promise<void>>()
      .mockResolvedValue(undefined),
    flushStore: vi.fn(async () => undefined)
  }
  const portalSession = Object.assign(new EventEmitter(), {
    cookies,
    webRequest: {
      onBeforeRequest:
        vi.fn<
          (
            filter: Electron.WebRequestFilter,
            listener: (
              details: { url: string },
              callback: (response: Electron.CallbackResponse) => void
            ) => void
          ) => void
        >()
    },
    isPersistent: vi.fn(() => true),
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    closeAllConnections: vi.fn(async () => undefined),
    clearStorageData: vi.fn(async () => undefined),
    clearAuthCache: vi.fn(async () => undefined),
    clearCache: vi.fn(async () => undefined)
  })
  fromPartition.mockReturnValue(portalSession)
  let url = ''
  let destroyed = false
  let debuggerAttached = false
  const cdp = Object.assign(new EventEmitter(), {
    isAttached: () => debuggerAttached,
    attach: vi.fn(() => {
      debuggerAttached = true
    }),
    detach: vi.fn(() => {
      debuggerAttached = false
      cdp.emit('detach')
    }),
    sendCommand: vi
      .fn<(method: string, params?: object) => Promise<unknown>>()
      .mockResolvedValue({})
  })
  const contents = Object.assign(new EventEmitter(), {
    debugger: cdp,
    getURL: () => url,
    isDestroyed: () => destroyed,
    setWindowOpenHandler: vi.fn<Electron.WebContents['setWindowOpenHandler']>(),
    mainFrame: { executeJavaScript: vi.fn<() => Promise<unknown>>().mockResolvedValue(null) },
    session: portalSession
  })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => destroyed,
    setMenuBarVisibility: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    loadURL: vi.fn(async (next: string) => {
      url = next
      contents.emit('did-navigate', {}, next)
      contents.emit('did-finish-load')
    }),
    destroy: () => {
      destroyed = true
      contents.emit('destroyed')
      window.emit('closed')
    }
  })
  Object.assign(contents, { loadURL: window.loadURL })
  createBrowserWindow.mockReturnValue(window)
  const controller = new UnipusPortalController(
    () => ({ isDestroyed: () => false }) as Electron.BrowserWindow,
    getTrustedSsoDomains
  )
  return {
    controller,
    window,
    contents,
    cdp,
    portalSession,
    snapshot: contents.mainFrame.executeJavaScript,
    navigateInPage: (next: string) => {
      url = next
      contents.emit('did-navigate-in-page', {}, next, true)
    }
  }
}

const resourcePage = 'https://uai.unipus.cn/app/cmgt/resource-detail/fixture-book'
const textbookOrigin = 'https://ucontent.unipus.cn'
const instanceId = 'course-v3:fixture+book'
const outlineUrl = `${textbookOrigin}/course/api/course/${encodeURIComponent(instanceId)}/default`
const progressUrl = `${textbookOrigin}/course/api/v2/course_progress/${instanceId}`
const courseProgressUrl = `${progressUrl}/fixture%40account/default/`
const unitProgressUrl = `${progressUrl}/u5/fixture%40account/default/`

function emitNetwork(cdp: EventEmitter, event: string, params: object): void {
  cdp.emit('message', {}, `Network.${event}`, params, '')
}

function finishResponse(
  cdp: EventEmitter,
  requestId: string,
  url: string,
  { method = 'GET', status = 200, length = 40 } = {}
): void {
  emitNetwork(cdp, 'requestWillBeSent', { requestId, request: { method, url } })
  emitNetwork(cdp, 'responseReceived', { requestId, response: { url, status } })
  emitNetwork(cdp, 'loadingFinished', { requestId, encodedDataLength: length })
}

describe('Unipus portal security', () => {
  it('permits the textbook subframes without relaxing top-level navigation', () => {
    const { controller, contents } = windowFixture()
    const blocked = vi.fn()
    const subframeBlocked = vi.fn()
    controller.guardNavigation(
      contents as unknown as Electron.WebContents,
      'view',
      blocked,
      subframeBlocked
    )
    const internalFrames = ['about:blank', 'about:srcdoc', `blob:${textbookOrigin}/fixture`]
    for (const eventName of ['will-frame-navigate', 'will-redirect']) {
      for (const url of internalFrames) {
        const preventDefault = vi.fn()
        contents.emit(eventName, { url, isMainFrame: false, preventDefault })
        expect(preventDefault).not.toHaveBeenCalled()
        contents.emit(eventName, { url, isMainFrame: true, preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
      }
      for (const url of [
        'https://evil.example/',
        'blob:https://ucontent.unipus.cn.evil.example/fixture',
        'blob:http://ucontent.unipus.cn/fixture',
        'blob:https://ucontent.unipus.cn:404/fixture',
        'data:text/html,test'
      ]) {
        const preventDefault = vi.fn()
        contents.emit(eventName, { url, isMainFrame: false, preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
      }
    }
    expect(blocked).toHaveBeenCalledTimes(internalFrames.length * 2)
    expect(subframeBlocked).toHaveBeenCalledTimes(10)
  })

  it('upgrades Unipus resources in its partition and never replaces the page for subframes', () => {
    const { controller, window, contents, portalSession } = windowFixture()
    controller.configureSession()
    controller.configureSession()
    const beforeRequest = portalSession.webRequest.onBeforeRequest
    expect(beforeRequest).toHaveBeenCalledOnce()
    expect(beforeRequest.mock.lastCall?.[0]).toEqual({
      urls: ['http://*.unipus.cn/*', 'http://unipus.cn/*']
    })
    const listener = beforeRequest.mock.lastCall?.[1]
    if (!listener) throw new Error('Missing request listener')
    const results = new Map([
      [
        'http://ucontent.unipus.cn:80/image.png',
        { redirectURL: 'https://ucontent.unipus.cn/image.png' }
      ],
      ['http://unipus.cn/root', { redirectURL: 'https://unipus.cn/root' }],
      ['http://ucontent.unipus.cn:81/image.png', {}],
      ['http://user@ucontent.unipus.cn/image.png', {}],
      ['http://insecure-unipus.cn/image.png', {}]
    ])
    for (const [url, expected] of results) {
      const callback = vi.fn()
      listener({ url }, callback)
      expect(callback).toHaveBeenCalledExactlyOnceWith(expected)
    }
    const blocked = vi.fn()
    const subframeBlocked = vi.fn()
    controller.guardNavigation(
      contents as unknown as Electron.WebContents,
      'view',
      blocked,
      subframeBlocked
    )
    const url = 'http://ucontent.unipus.cn/courseware'
    const preventDefault = vi.fn()
    contents.emit('will-frame-navigate', { isMainFrame: false, url, preventDefault })
    expect(subframeBlocked).toHaveBeenCalledExactlyOnceWith(url)
    expect(window.loadURL).not.toHaveBeenCalled()
    contents.emit('will-redirect', { isMainFrame: true, url, preventDefault })
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith('https://ucontent.unipus.cn/courseware')
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(blocked).not.toHaveBeenCalled()
  })

  it.each([
    ['', 'will-navigate'],
    ['about:blank', 'will-redirect'],
    ['', 'did-navigate']
  ])(
    'hands off a %s popup on %s and destroys it before loading in the parent',
    (blank, eventName) => {
      vi.useFakeTimers()
      const parent = windowFixture()
      const child = windowFixture()
      const blocked = vi.fn()
      parent.controller.guardNavigation(
        parent.contents as unknown as Electron.WebContents,
        'view',
        blocked
      )
      const onOpen = parent.contents.setWindowOpenHandler.mock.lastCall?.[0]
      expect(onOpen?.({ url: blank } as Electron.HandlerDetails)).toEqual({
        action: 'allow',
        overrideBrowserWindowOptions: {
          show: false,
          webPreferences: buildPortalWebPreferences({ partition: UNIPUS_PORTAL_PARTITION })
        }
      })
      parent.contents.emit('did-create-window', child.window)
      const target = `${textbookOrigin}/textbook`
      const preventDefault = vi.fn()
      parent.window.loadURL.mockImplementationOnce(async () => {
        expect(child.window.isDestroyed()).toBe(true)
      })
      child.contents.emit(
        eventName,
        { url: 'about:blank', isMainFrame: true, preventDefault },
        'about:blank'
      )
      expect(child.window.isDestroyed()).toBe(false)
      child.contents.emit(eventName, { url: target, isMainFrame: true, preventDefault }, target)
      expect(preventDefault).toHaveBeenCalledTimes(eventName === 'did-navigate' ? 0 : 1)
      expect(child.window.isDestroyed()).toBe(true)
      expect(parent.window.loadURL).toHaveBeenCalledExactlyOnceWith(target)
      expect(blocked).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('rejects an external popup redirect and keeps direct official links in the view', () => {
    vi.useFakeTimers()
    const parent = windowFixture()
    const child = windowFixture()
    const blocked = vi.fn()
    parent.controller.guardNavigation(
      parent.contents as unknown as Electron.WebContents,
      'view',
      blocked
    )
    const onOpen = parent.contents.setWindowOpenHandler.mock.lastCall?.[0]
    expect(onOpen?.({ url: textbookOrigin } as Electron.HandlerDetails)).toEqual({ action: 'deny' })
    expect(parent.window.loadURL).toHaveBeenCalledExactlyOnceWith(textbookOrigin)

    parent.contents.emit('did-create-window', child.window)
    expect(
      child.contents.setWindowOpenHandler.mock.lastCall?.[0]({} as Electron.HandlerDetails)
    ).toEqual({
      action: 'deny'
    })
    const preventDefault = vi.fn()
    child.contents.emit('will-navigate', { url: 'https://evil.example/', preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(blocked).toHaveBeenCalledOnce()
    expect(child.window.isDestroyed()).toBe(true)
    expect(parent.window.loadURL).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['timeout', 'closed', 'opener', 'controller'] as const)(
    'cleans up a blank popup on %s without leaking a window or timer',
    (on) => {
      vi.useFakeTimers()
      const parent = windowFixture()
      const child = windowFixture()
      parent.controller.guardNavigation(parent.contents as unknown as Electron.WebContents, 'view')
      const originalDestroyedListeners = parent.contents.listenerCount('destroyed')
      parent.contents.emit('did-create-window', child.window)
      vi.advanceTimersByTime(2999)
      expect(child.window.isDestroyed()).toBe(false)
      if (on === 'timeout') vi.advanceTimersByTime(1)
      if (on === 'closed') child.window.destroy()
      if (on === 'opener') parent.window.destroy()
      if (on === 'controller') parent.controller.destroy()
      expect(child.window.isDestroyed()).toBe(true)
      expect(parent.window.loadURL).not.toHaveBeenCalled()
      expect(parent.contents.listenerCount('destroyed')).toBe(
        on === 'opener' ? 0 : originalDestroyedListeners
      )
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('does not open blank popup handoffs or start course observation in the login window', async () => {
    const { controller, contents, cdp } = windowFixture()
    controller.setCourseContentObservedHandler(vi.fn())
    await controller.openLoginWindow()
    expect(
      contents.setWindowOpenHandler.mock.lastCall?.[0]({ url: '' } as Electron.HandlerDetails)
    ).toEqual({
      action: 'deny'
    })
    expect(contents.listenerCount('did-create-window')).toBe(0)
    expect(cdp.attach).not.toHaveBeenCalled()
    controller.destroy()
  })

  it('passively reads a completed official GET and its course route once', async () => {
    const { controller, contents, window, cdp } = windowFixture()
    const observed = vi.fn()
    controller.setCourseContentObservedHandler(observed)
    await window.loadURL(resourcePage)
    controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
    controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
    expect(cdp.attach).toHaveBeenCalledExactlyOnceWith('1.3')
    const body = { code: 0, course: { units: [] } }
    cdp.sendCommand.mockResolvedValueOnce({ body: JSON.stringify(body) })

    emitNetwork(cdp, 'requestWillBeSent', {
      requestId: 'outline',
      request: { method: 'GET', url: outlineUrl }
    })
    emitNetwork(cdp, 'responseReceived', {
      requestId: 'outline',
      response: { url: outlineUrl, status: 200 }
    })
    expect(cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable'])
    emitNetwork(cdp, 'loadingFinished', { requestId: 'outline', encodedDataLength: 100 })
    emitNetwork(cdp, 'loadingFinished', { requestId: 'outline', encodedDataLength: 100 })
    await vi.waitFor(() =>
      expect(observed).toHaveBeenCalledExactlyOnceWith({
        kind: 'outline',
        courseInstanceId: instanceId,
        courseResourceId: 'fixture-book',
        coursewareBaseUrl: null,
        payload: body
      })
    )
    expect(cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual([
      'Network.enable',
      'Network.getResponseBody'
    ])
    controller.destroy()
  })

  it('reads course and unit progress, decoding route identifiers and base64 safely', async () => {
    const { controller, contents, window, cdp } = windowFixture()
    const observed = vi.fn()
    controller.setCourseContentObservedHandler(observed)
    const coursewareBaseUrl = `${textbookOrigin}/_ipublishpc_default/pc.html?cid=9&theme=3264FA&courseResourceId=fixture-book`
    await window.loadURL(
      `${coursewareBaseUrl}&token=fixture-not-stored#/${instanceId}/courseware/u5`
    )
    controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
    const body = { code: 0, rt: { leafs: {} } }
    cdp.sendCommand.mockResolvedValue({
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
      base64Encoded: true
    })
    finishResponse(cdp, 'course', courseProgressUrl + '?version=5')
    finishResponse(cdp, 'unit', unitProgressUrl + '?source=cloud')
    await vi.waitFor(() =>
      expect(observed.mock.calls).toEqual([
        [
          {
            kind: 'course_progress',
            courseInstanceId: instanceId,
            courseResourceId: 'fixture-book',
            coursewareBaseUrl,
            openId: 'fixture@account',
            classId: '9',
            payload: body
          }
        ],
        [
          {
            kind: 'unit_progress',
            courseInstanceId: instanceId,
            courseResourceId: 'fixture-book',
            coursewareBaseUrl,
            openId: 'fixture@account',
            unitId: 'u5',
            classId: '9',
            payload: body
          }
        ]
      ])
    )
    controller.destroy()
  })

  it('never reads unrelated, redirected, failed, non-GET, or oversized responses', async () => {
    const { controller, contents, window, cdp } = windowFixture()
    const observed = vi.fn()
    controller.setCourseContentObservedHandler(observed)
    await window.loadURL(resourcePage)
    controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
    for (const [index, url] of [
      outlineUrl.replace('ucontent.unipus.cn', 'ucontent.unipus.cn.evil.example'),
      outlineUrl.replace('https:', 'http:'),
      outlineUrl.replace('https://', 'https://fixture@'),
      outlineUrl + '?jwt=fixture',
      outlineUrl + '?api_secret=fixture',
      unitProgressUrl + '?cookie=fixture',
      `${textbookOrigin}/course/api/result`,
      `${progressUrl}/not%2Fa%2Funit/account/default/`,
      courseProgressUrl.slice(0, -1)
    ].entries())
      finishResponse(cdp, `ignore-${index}`, url)
    finishResponse(cdp, 'post', outlineUrl, { method: 'POST' })
    finishResponse(cdp, 'forbidden', outlineUrl, { status: 403 })
    finishResponse(cdp, 'too-large', outlineUrl, { length: 4 * 1024 * 1024 + 1 })
    emitNetwork(cdp, 'requestWillBeSent', {
      requestId: 'redirect',
      request: { method: 'GET', url: outlineUrl }
    })
    finishResponse(cdp, 'redirect', 'https://evil.example/redirect')
    expect(cdp.sendCommand.mock.calls.map(([method]) => method)).toEqual(['Network.enable'])

    cdp.sendCommand.mockResolvedValueOnce({ body: JSON.stringify('界'.repeat(1_400_000)) })
    finishResponse(cdp, 'large-decoded', outlineUrl)
    cdp.sendCommand.mockResolvedValueOnce({ body: '{not JSON' })
    finishResponse(cdp, 'malformed', outlineUrl)
    await Promise.resolve()
    expect(observed).not.toHaveBeenCalled()
    controller.destroy()
  })

  it.each(['destroyed', 'clearSession', 'detach', 'hidden', 'navigation', 'sign-out URL'] as const)(
    'discards late bodies on %s',
    async (reason) => {
      const { controller, contents, window, cdp, navigateInPage } = windowFixture()
      const observed = vi.fn()
      controller.setCourseContentObservedHandler(observed)
      await window.loadURL(resourcePage)
      controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
      let finish = (_body: unknown): void => undefined
      cdp.sendCommand.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        })
      )
      finishResponse(cdp, 'outline', outlineUrl)
      expect(cdp.sendCommand).toHaveBeenLastCalledWith('Network.getResponseBody', {
        requestId: 'outline'
      })
      if (reason === 'destroyed') window.destroy()
      if (reason === 'clearSession') await controller.clearSession(() => window.destroy())
      if (reason === 'detach') cdp.detach()
      if (reason === 'hidden') controller.stopObservingCourseContent()
      if (reason === 'navigation') navigateInPage(resourcePage + '-other')
      if (reason === 'sign-out URL') navigateInPage(resourcePage + '?logout=true')
      finish({ body: '{}' })
      await Promise.resolve()
      expect(observed).not.toHaveBeenCalled()
      controller.destroy()
      expect(cdp.detach).toHaveBeenCalledOnce()
      expect(cdp.listenerCount('message')).toBe(0)
      expect(cdp.listenerCount('detach')).toBe(0)
    }
  )

  it('continues browsing when the debugger cannot attach', async () => {
    const { controller, contents, window, cdp } = windowFixture()
    cdp.attach.mockImplementationOnce(() => {
      throw new Error('DevTools unavailable')
    })
    controller.setCourseContentObservedHandler(vi.fn())
    controller.guardNavigation(contents as unknown as Electron.WebContents, 'view')
    expect(() =>
      controller.observeVisibleCourseContent(contents as unknown as Electron.WebContents)
    ).not.toThrow()
    await window.loadURL(resourcePage)
    expect(contents.getURL()).toBe(resourcePage)
    expect(cdp.sendCommand).not.toHaveBeenCalled()
  })

  it('allows the exact official login entry but never reads auth context there', () => {
    expect(UNIPUS_LOGIN_URL).toBe('https://ucloud.unipus.cn/portal/sso/login')
    expect(isAllowedPortalUrl(UNIPUS_LOGIN_URL, 'unipus')).toBe(true)
    expect(isAllowedPortalUrl(UNIPUS_LOGIN_URL, 'chaoxing')).toBe(false)
    expect(isUnipusAuthContextPage(UNIPUS_LOGIN_URL)).toBe(false)
    expect(isUnipusAuthContextPage('https://sso.unipus.cn/login')).toBe(false)
    expect(isUnipusAuthContextPage(ucloud)).toBe(true)
  })

  it('polls only after leaving SSO, waits for session readiness, and reports one detection', async () => {
    vi.useFakeTimers()
    const { controller, window, contents, snapshot, navigateInPage } = windowFixture()
    const onDetected = vi.fn()
    const onInterrupted = vi.fn()
    let ready = false
    controller.setLoginDetectedHandler(onDetected, () => ready)
    controller.setAuthInterruptedHandler(onInterrupted)

    await controller.openLoginWindow('32')
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(UNIPUS_LOGIN_URL)
    await window.loadURL('https://sso.unipus.cn/login')
    expect(onInterrupted).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(snapshot).not.toHaveBeenCalled()

    await window.loadURL(ucloud)
    expect(vi.getTimerCount()).toBe(1)
    expect(snapshot).not.toHaveBeenCalled()
    ready = true
    await vi.advanceTimersByTimeAsync(800)
    expect(snapshot).toHaveBeenCalledOnce()
    expect(onDetected).not.toHaveBeenCalled()

    navigateInPage(UNIPUS_LOGIN_URL)
    expect(vi.getTimerCount()).toBe(0)
    expect(onInterrupted).not.toHaveBeenCalled()
    navigateInPage(ucloud)
    snapshot.mockResolvedValue({ url: ucloud, token: fixtureJwt({ sub: 'account-1' }) })
    await vi.advanceTimersByTimeAsync(800)
    expect(onDetected).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    navigateInPage(`${ucloud}#courses`)
    contents.emit('did-finish-load')
    await vi.advanceTimersByTimeAsync(1600)
    expect(onDetected).toHaveBeenCalledOnce()

    window.destroy()
  })

  it.each([
    'https://uai.unipus.cn/app/kickout',
    'https://geetest.unipus.cn/',
    'https://uai.unipus.cn/app/logout',
    'https://uai.unipus.cn/app?logout=TrUe',
    'https://uai.unipus.cn/app#/courses?logout=true&other=1',
    'https://uai.unipus.cn/app#/security-challenge.html'
  ])('immediately reports hard interruptions at %s', async (url) => {
    vi.useFakeTimers()
    const { controller, contents, window } = windowFixture()
    const onInterrupted = vi.fn()
    controller.setAuthInterruptedHandler(onInterrupted)
    controller.guardNavigation(contents as unknown as Electron.WebContents, 'view')
    await window.loadURL(UNIPUS_LOGIN_URL)
    expect(onInterrupted).not.toHaveBeenCalled()

    contents.emit('will-frame-navigate', { url, isMainFrame: true, preventDefault: vi.fn() })
    expect(onInterrupted).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    window.destroy()
  })

  it.each(['navigation', 'in-page'] as const)(
    'allows a brief cross-subdomain SSO bounce and reports the ready view on %s',
    async (returnType) => {
      vi.useFakeTimers()
      const { controller, contents, window, navigateInPage } = windowFixture()
      const onInterrupted = vi.fn()
      const onReady = vi.fn()
      controller.setAuthInterruptedHandler(onInterrupted)
      controller.setViewSessionReadyHandler(onReady)
      controller.guardNavigation(contents as unknown as Electron.WebContents, 'view')
      const course = 'https://uai.unipus.cn/app/cmgt/resource-detail/123'
      const login = `https://sso.unipus.cn/sso/login?service=${encodeURIComponent(course)}`
      await window.loadURL(course)
      contents.emit('will-redirect', { url: login, isMainFrame: true, preventDefault: vi.fn() })
      await window.loadURL(login)
      await vi.advanceTimersByTimeAsync(800)
      expect(onInterrupted).not.toHaveBeenCalled()
      expect(onReady).not.toHaveBeenCalled()

      contents.emit('will-redirect', { url: course, isMainFrame: true, preventDefault: vi.fn() })
      expect(onReady).not.toHaveBeenCalled()
      if (returnType === 'in-page') navigateInPage(course)
      else await window.loadURL(course)
      expect(onReady).toHaveBeenCalledExactlyOnceWith('auth_context')
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(2500)
      expect(onInterrupted).not.toHaveBeenCalled()
      window.destroy()
    }
  )

  it.each([
    [ucloud, 'auth_context'],
    ['https://ucontent.unipus.cn/_ipublishpc_default/pc.html?cid=9#/book/courseware/u5', 'content']
  ])('reports one settled interruption, then readiness at %s', async (landing, kind) => {
    vi.useFakeTimers()
    const { controller, contents, window, navigateInPage } = windowFixture()
    const onInterrupted = vi.fn()
    const onReady = vi.fn()
    controller.setAuthInterruptedHandler(onInterrupted)
    controller.setViewSessionReadyHandler(onReady)
    controller.guardNavigation(contents as unknown as Electron.WebContents, 'view')
    const login = 'https://sso.unipus.cn/sso/login'
    await window.loadURL(login)
    await vi.advanceTimersByTimeAsync(2499)
    expect(onInterrupted).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onInterrupted).toHaveBeenCalledOnce()
    navigateInPage(`${login}#login`)
    await vi.advanceTimersByTimeAsync(2500)
    expect(onInterrupted).toHaveBeenCalledOnce()
    expect(onReady).not.toHaveBeenCalled()

    await window.loadURL(landing)
    expect(onReady).toHaveBeenCalledExactlyOnceWith(kind)
    await window.loadURL(login)
    window.destroy()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(2500)
    expect(onInterrupted).toHaveBeenCalledOnce()
  })

  it('clears polling and discards a pending snapshot when the window is destroyed', async () => {
    vi.useFakeTimers()
    const { controller, window, snapshot } = windowFixture()
    const onDetected = vi.fn()
    controller.setLoginDetectedHandler(onDetected)
    let finishRead = (_data: unknown): void => {}
    snapshot.mockReturnValueOnce(
      new Promise((resolve) => {
        finishRead = resolve
      })
    )

    await controller.openLoginWindow()
    await window.loadURL(ucloud)
    expect(snapshot).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(1)
    window.destroy()
    expect(vi.getTimerCount()).toBe(0)
    finishRead({ url: ucloud, token: fixtureJwt({ sub: 'account-1', schId: 32 }) })
    await vi.advanceTimersByTimeAsync(800)
    expect(onDetected).not.toHaveBeenCalled()
  })

  it.each([
    'https://fixture.invalid/captcha',
    'https://fixture.invalid/?logout=true',
    'https://api.geetest.com/'
  ])('blocks %s without expiring the view session', async (url) => {
    vi.useFakeTimers()
    const { controller, contents, window } = windowFixture()
    const interrupted = vi.fn()
    const preventDefault = vi.fn()
    controller.setAuthInterruptedHandler(interrupted)
    controller.guardNavigation(contents as unknown as Electron.WebContents, 'view')
    contents.emit('will-redirect', { url, isMainFrame: true, preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2_500)
    expect(interrupted).not.toHaveBeenCalled()
    window.destroy()
  })

  it('allows configured campus HTTPS SSO only in the Unipus login window', () => {
    const trusted = ['school.edu.cn', 'chaoxing.com']
    const { controller, contents } = windowFixture(() => trusted)
    const blocked = vi.fn()
    const subframeBlocked = vi.fn()
    controller.guardNavigation(
      contents as unknown as Electron.WebContents,
      'login',
      blocked,
      subframeBlocked
    )
    for (const url of [
      'https://cas.school.edu.cn/login?service=https%3A%2F%2Fucloud.unipus.cn',
      'https://sso.school.edu.cn/auth/login'
    ]) {
      const preventDefault = vi.fn()
      contents.emit('will-frame-navigate', { url, isMainFrame: true, preventDefault })
      expect(preventDefault).not.toHaveBeenCalled()
    }
    for (const url of [
      'http://cas.school.edu.cn/login',
      'https://mooc1.chaoxing.com/',
      'https://chaoxing.com/'
    ]) {
      const preventDefault = vi.fn()
      contents.emit('will-frame-navigate', { url, isMainFrame: true, preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
    }
    expect(blocked).toHaveBeenCalledTimes(3)
    const subframePrevent = vi.fn()
    contents.emit('will-frame-navigate', {
      url: 'https://cas.school.edu.cn/login',
      isMainFrame: false,
      preventDefault: subframePrevent
    })
    expect(subframePrevent).toHaveBeenCalledOnce()
    expect(subframeBlocked).toHaveBeenCalledOnce()

    const view = windowFixture(() => trusted)
    const viewBlocked = vi.fn()
    view.controller.guardNavigation(
      view.contents as unknown as Electron.WebContents,
      'view',
      viewBlocked
    )
    const viewPrevent = vi.fn()
    view.contents.emit('will-frame-navigate', {
      url: 'https://cas.school.edu.cn/login',
      isMainFrame: true,
      preventDefault: viewPrevent
    })
    expect(viewPrevent).toHaveBeenCalledOnce()
    expect(viewBlocked).toHaveBeenCalledOnce()
    expect(isPortalNavigationAllowed('https://cas.school.edu.cn/login', trusted, 'unipus')).toBe(
      false
    )
  })

  it('does not use a cookie as proof of the embedded view identity', async () => {
    const { controller, contents, snapshot, portalSession, window } = windowFixture()
    await window.loadURL(ucloud)
    snapshot.mockResolvedValue({ url: ucloud })
    portalSession.cookies.get.mockResolvedValue([{ value: fixtureJwt({ sub: 'account-1' }) }])
    await expect(
      controller.readAuthContext('view', contents as unknown as Electron.WebContents, '32')
    ).resolves.toBeNull()
    expect(portalSession.cookies.get).not.toHaveBeenCalled()
    window.destroy()
  })

  it('polls for refreshed official portal storage and destroys the sandboxed window on success', async () => {
    vi.useFakeTimers()
    const { controller, window, snapshot, portalSession, contents } = windowFixture()
    const now = Date.now()
    const jwt = fixtureJwt({ sub: 'account-1', exp: (now + 3600_000) / 1000 })
    snapshot.mockResolvedValueOnce({
      url: ucloud,
      token: { jwt: fixtureJwt({ sub: 'account-1', exp: (now - 4000) / 1000 }), rt: 'fixture-rt' }
    })
    const checking = controller.restoreUnipusSessionViaPortal('32')
    expect(fromPartition).toHaveBeenCalledExactlyOnceWith(UNIPUS_PORTAL_PARTITION, { cache: false })
    expect(createBrowserWindow).toHaveBeenCalledExactlyOnceWith({
      show: false,
      webPreferences: buildPortalWebPreferences({
        partition: UNIPUS_PORTAL_PARTITION,
        allowDevTools: false
      })
    })
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(ucloud)
    await vi.advanceTimersByTimeAsync(400)
    expect(window.isDestroyed()).toBe(false)
    snapshot.mockResolvedValue({
      url: ucloud,
      token: { jwt, rt: 'fixture-rotated-rt', rtExpire: now + 86_400_000 }
    })
    const handlePopup = contents.setWindowOpenHandler.mock.calls[0]?.[0]
    expect(handlePopup?.({ url: work } as Electron.HandlerDetails)).toEqual({ action: 'deny' })
    await vi.advanceTimersByTimeAsync(400)
    await expect(checking).resolves.toMatchObject({
      status: 'ok',
      auth: {
        authorization: jwt,
        schoolId: '32',
        refreshToken: 'fixture-rotated-rt',
        refreshTokenExpire: now + 86_400_000
      }
    })
    expect(snapshot).toHaveBeenCalledTimes(2)
    expect(window.isDestroyed()).toBe(true)
    expect(portalSession.listenerCount('will-download')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    [UNIPUS_LOGIN_URL, 'interactive'],
    ['https://sso.unipus.cn/sso/login', 'interactive'],
    ['https://ucloud.unipus.cn/portal#/captcha', 'interactive'],
    [work, 'retryable'],
    ['https://ucloud.unipus.cn/portal#/do/42', 'retryable'],
    ['http://ucloud.unipus.cn/portal', 'retryable'],
    ['https://fixture.invalid/captcha', 'retryable']
  ])('blocks hidden main-frame redirects to %s without reading storage', async (url, status) => {
    vi.useFakeTimers()
    const { controller, window, contents, snapshot } = windowFixture()
    const checking = controller.restoreUnipusSessionViaPortal('32')
    const preventDefault = vi.fn()
    contents.emit('will-redirect', { url, isMainFrame: true, preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    await expect(checking).resolves.toEqual({ status })
    expect(window.isDestroyed()).toBe(true)
    expect(snapshot).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['subframe', 'download', 'load-error'] as const)(
    'treats an interrupted hidden restore (%s) as retryable',
    async (reason) => {
      const { controller, contents, window, portalSession } = windowFixture()
      if (reason === 'load-error') window.loadURL.mockRejectedValueOnce(new Error('ERR_FAILED'))
      const restore = controller.restoreUnipusSessionViaPortal('32')
      await expect(controller.restoreUnipusSessionViaPortal('32')).resolves.toEqual({
        status: 'retryable'
      })
      const preventDefault = vi.fn()
      if (reason === 'subframe') {
        contents.emit('will-redirect', {
          url: 'https://fixture.invalid/frame',
          isMainFrame: false,
          preventDefault
        })
      } else if (reason === 'download') {
        portalSession.emit('will-download', { preventDefault }, {}, contents)
      }
      if (reason !== 'load-error') expect(preventDefault).toHaveBeenCalledOnce()
      await expect(restore).resolves.toEqual({ status: 'retryable' })
      expect(window.isDestroyed()).toBe(true)
    }
  )

  it('discards a stale RT if the SPA navigates in-page to sign-in', async () => {
    vi.useFakeTimers()
    const { controller, window, snapshot, navigateInPage } = windowFixture()
    snapshot.mockResolvedValue({
      url: ucloud,
      token: { jwt: fixtureJwt({ sub: 'account-1', exp: 1 }), rt: 'fixture-rt' }
    })
    const checking = controller.restoreUnipusSessionViaPortal('32')
    await vi.advanceTimersByTimeAsync(400)
    expect(window.isDestroyed()).toBe(false)
    navigateInPage(UNIPUS_LOGIN_URL)
    await expect(checking).resolves.toEqual({ status: 'interactive' })
    expect(window.isDestroyed()).toBe(true)
  })

  it('stops at the first snapshot whose RT has expired', async () => {
    vi.useFakeTimers()
    const { controller, window, snapshot } = windowFixture()
    snapshot.mockResolvedValue({
      url: ucloud,
      token: { jwt: fixtureJwt({ sub: 'account-1', exp: 1 }), rt: 'fixture-rt', rtExpire: 2 }
    })
    const checking = controller.restoreUnipusSessionViaPortal('32')
    await vi.advanceTimersByTimeAsync(400)
    await expect(checking).resolves.toEqual({ status: 'retryable' })
    expect(window.isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([true, false])(
    'enforces the 8s deadline even if snapshot execution hangs (%s)',
    async (stalled) => {
      vi.useFakeTimers()
      const { controller, window, snapshot } = windowFixture()
      snapshot.mockReturnValue(
        stalled
          ? new Promise(() => undefined)
          : Promise.resolve({
              url: ucloud,
              token: { jwt: fixtureJwt({ sub: 'account-1', exp: 1 }), rt: 'fixture-rt' }
            })
      )
      const checking = controller.restoreUnipusSessionViaPortal('32')
      await vi.advanceTimersByTimeAsync(7999)
      expect(window.isDestroyed()).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      await expect(checking).resolves.toEqual({ status: 'retryable' })
      expect(window.isDestroyed()).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    }
  )

  it('destroys a cancelled restore without waiting for navigation', async () => {
    vi.useFakeTimers()
    const { controller, window } = windowFixture()
    window.loadURL.mockReturnValue(new Promise(() => undefined))
    const abort = new AbortController()
    const checking = controller.restoreUnipusSessionViaPortal('32', abort.signal)
    abort.abort()
    await expect(checking).rejects.toMatchObject({ name: 'AbortError' })
    expect(window.isDestroyed()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not open a hidden portal during visible sign-in or without persistent storage', async () => {
    const { controller, window, portalSession } = windowFixture()
    portalSession.isPersistent.mockReturnValueOnce(false)
    await expect(controller.restoreUnipusSessionViaPortal('32')).resolves.toEqual({
      status: 'retryable'
    })
    expect(createBrowserWindow).not.toHaveBeenCalled()
    await controller.openLoginWindow('32')
    await expect(controller.restoreUnipusSessionViaPortal('32')).resolves.toEqual({
      status: 'retryable'
    })
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(UNIPUS_LOGIN_URL)
    controller.destroy()
  })

  it('writes only a verified JWT cookie to the isolated partition and waits before clearing it', async () => {
    const { controller, portalSession } = windowFixture()
    const expiry = Date.now() + 3600_000
    const jwt = fixtureJwt({ sub: 'account-1', exp: expiry / 1000 })
    let finishWrite = (): void => undefined
    portalSession.cookies.set.mockReturnValueOnce(
      new Promise((resolve) => {
        finishWrite = resolve
      })
    )
    const writing = controller.syncUnipusJwtCookie(jwt, expiry)
    await Promise.resolve()
    expect(portalSession.cookies.set).toHaveBeenCalledExactlyOnceWith({
      url: ucloud,
      domain: '.unipus.cn',
      name: 'jwt',
      value: jwt,
      path: '/',
      secure: true,
      expirationDate: expiry / 1000
    })
    const clearing = controller.clearSession(vi.fn())
    expect(portalSession.clearStorageData).not.toHaveBeenCalled()
    await expect(controller.restoreUnipusSessionViaPortal('32')).resolves.toEqual({
      status: 'retryable'
    })
    await controller.syncUnipusJwtCookie(jwt, expiry)
    expect(portalSession.cookies.set).toHaveBeenCalledOnce()
    finishWrite()
    await Promise.all([writing, clearing])
    expect(portalSession.cookies.flushStore).toHaveBeenCalledTimes(2)
    expect(portalSession.clearStorageData).toHaveBeenCalledOnce()
  })

  it('preserves a matching or newer shared JWT cookie', async () => {
    const { controller, portalSession } = windowFixture()
    const expiry = Date.now() + 3600_000
    const older = fixtureJwt({ sub: 'account-1', exp: expiry / 1000 })
    const newer = fixtureJwt({ sub: 'account-1', exp: (expiry + 60_000) / 1000 })
    portalSession.cookies.get.mockResolvedValue([{ domain: '.unipus.cn', path: '/', value: newer }])
    await controller.syncUnipusJwtCookie(older, expiry)
    await controller.syncUnipusJwtCookie(newer, expiry + 60_000)
    expect(portalSession.cookies.set).not.toHaveBeenCalled()
  })

  it('redacts opaque refresh credentials from diagnostics, Bridge and MCP output', () => {
    const text =
      'rt=fixture-opaque-1; {"refresh_jwt":"fixture-opaque-2","refreshToken":"fixture-opaque-3"}'
    expect(redactDiagnosticText(text)).not.toContain('fixture-opaque')
    expect(sanitizeBridgeText(text)).not.toContain('fixture-opaque')
    expect(
      sanitizeAgentResult({
        rt: 'fixture-opaque-4',
        refresh_jwt: 'fixture-opaque-5',
        refreshToken: 'fixture-opaque-6',
        warning: text
      })
    ).toEqual({ warning: expect.not.stringContaining('fixture-opaque') })
  })

  it('routes official Unipus HTTPS subdomains independently', () => {
    for (const { url } of UNIPUS_BUILTIN_ENTRIES) {
      expect(detectPortalPlatform(url)).toBe('unipus')
      expect(isAllowedPortalUrl(url)).toBe(false)
      expect(isPortalNavigationAllowed(url, [], 'unipus')).toBe(true)
      expect(isPortalNavigationAllowed(url, ['unipus.cn'])).toBe(false)
    }
    expect(detectPortalPlatform('https://i.chaoxing.com:8443/base')).toBe('chaoxing')
    expect(isPortalNavigationAllowed('https://sso.school.example', ['school.example'])).toBe(true)
    expect(
      isPortalNavigationAllowed('https://sso.school.example', ['school.example'], 'unipus')
    ).toBe(false)
    expect(normalizePortalTargetUrl('http://i.chaoxing.com/base')).toBe(
      'https://i.chaoxing.com/base'
    )
    expect(normalizePortalTargetUrl('http://uai.unipus.cn/')).toBeNull()
  })

  it.each([
    'http://uai.unipus.cn/',
    'https://unipus.cn/',
    'https://xunipus.cn/',
    'https://uai.unipus.cn.evil.invalid/',
    'https://user:pass@uai.unipus.cn/',
    'https://uai.unipus.cn:8443/',
    'file:///unipus.cn',
    'https://uai.unipus.cn./',
    'https://uai.unipus.cn@attacker.invalid/',
    'javascript:void(0)'
  ])('blocks %s', (url) => {
    expect(detectPortalPlatform(url)).toBeNull()
    expect(isAllowedPortalUrl(url, 'unipus')).toBe(false)
  })

  it('uses a separate persistent runtime partition with locked-down preferences', () => {
    expect(UNIPUS_PORTAL_PARTITION).toBe('persist:studynext-unipus')
    const partition = portalPartition('unipus')
    expect(partition).toBe(UNIPUS_PORTAL_PARTITION)
    expect(partition).not.toBe(PORTAL_PARTITION)
    expect(buildPortalWebPreferences({ partition, allowDevTools: false })).toMatchObject({
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      devTools: false
    })
    expect(buildPortalSecurityState(partition)).toMatchObject({ hasPreload: false, partition })
    expect(buildPortalWebPreferences().partition).toBe(PORTAL_PARTITION)
  })

  it('denies permission checks and requests, including camera, microphone, location, and notifications', () => {
    const target = {
      setPermissionRequestHandler: vi.fn<Electron.Session['setPermissionRequestHandler']>(),
      setPermissionCheckHandler: vi.fn<Electron.Session['setPermissionCheckHandler']>()
    }
    denyPortalPermissions(target)
    const request = target.setPermissionRequestHandler.mock.calls[0]?.[0]
    const check = target.setPermissionCheckHandler.mock.calls[0]?.[0]
    expect(request).toBeTypeOf('function')
    expect(check).toBeTypeOf('function')
    for (const permission of [
      'media',
      'mediaKeySystem',
      'geolocation',
      'notifications',
      'display-capture'
    ] as const) {
      const reply = vi.fn()
      request?.({} as Electron.WebContents, permission, reply, {} as never)
      expect(reply).toHaveBeenCalledExactlyOnceWith(false)
      expect(
        check?.({} as Electron.WebContents, permission, 'https://uai.unipus.cn', {} as never)
      ).toBe(false)
    }
  })

  it('reads only official live auth snapshots and rejects inconsistent account IDs', () => {
    const authorization = fixtureJwt({ ssoId: 'account-1', schId: 32, exp: 2_000_000_000 })
    const state = {
      ssoId: 'account-1',
      schId: 32,
      tokenInfo: { jwt: authorization },
      name: '测试同学',
      schName: '测试院校'
    }
    const snapshot = { url: ucloud, portal: JSON.stringify({ state }) }
    expect(parseUnipusAuthSnapshot(snapshot)).toEqual({
      authorization,
      openId: 'account-1',
      schoolId: '32',
      displayName: '测试同学',
      schoolName: '测试院校',
      jwtExpire: 2_000_000_000_000,
      refreshToken: null,
      refreshTokenExpire: null
    })
    expect(
      parseUnipusAuthSnapshot({ url: work, token: JSON.stringify(authorization) })?.openId
    ).toBe('account-1')
    expect(parseUnipusAuthSnapshot({ url: ucloud }, authorization)?.schoolId).toBe('32')
    expect(parseUnipusAuthSnapshot({ ...snapshot, url: `${ucloud}?logout=true` })).toBeNull()
    expect(parseUnipusAuthSnapshot({ ...snapshot, url: 'https://sso.unipus.cn/login' })).toBeNull()
    expect(
      parseUnipusAuthSnapshot({ ...snapshot, portal: { ...state, ssoId: 'other' } })
    ).toBeNull()
  })

  it('extracts official rotated JWT and RT from portal or __token ahead of legacy Authorization', () => {
    const jwt = fixtureJwt({ sub: 'account-1', schId: 32 })
    const tokenInfo = {
      jwt,
      jwtExpire: 2_000_000_000,
      rt: 'fixture-rotated',
      rtExpire: 2_100_000_000
    }
    const token = JSON.stringify({
      ...tokenInfo,
      rt: 'fixture-token-record',
      rtExpire: 2_200_000_000_000
    })
    const state = { Authorization: 'legacy.jwt.signature', ssoId: 'account-1', tokenInfo }
    expect(parseUnipusAuthSnapshot({ url: ucloud, portal: { state }, token })).toMatchObject({
      authorization: jwt,
      jwtExpire: 2_000_000_000_000,
      refreshToken: 'fixture-rotated',
      refreshTokenExpire: 2_100_000_000_000
    })
    expect(parseUnipusAuthSnapshot({ url: ucloud, token })).toMatchObject({
      authorization: jwt,
      refreshToken: 'fixture-token-record',
      refreshTokenExpire: 2_200_000_000_000
    })
    expect(
      parseUnipusAuthSnapshot({
        url: ucloud,
        token,
        portal: { state: { ...state, tokenInfo: { jwt, rtExpire: 'invalid' } } }
      })
    ).toMatchObject({
      refreshToken: 'fixture-token-record',
      refreshTokenExpire: 2_200_000_000_000
    })
  })

  it('decodes a browser cookie without page state and prefers the earlier expiry', () => {
    const value = fixtureJwt({ openId: 'account-1', sub: 'alternate-id', exp: 2_000_000_000 })
    expect(parseUnipusCookieAuth({ value, expirationDate: 1_900_000_000 }, '32')).toEqual({
      authorization: value,
      openId: 'account-1',
      schoolId: '32',
      displayName: null,
      schoolName: null,
      jwtExpire: 1_900_000_000_000
    })
    expect(parseUnipusCookieAuth({ value }, null)).toBeNull()
    expect(parseUnipusCookieAuth({ value: fixtureJwt({ exp: 2_000_000_000 }) }, '32')).toBeNull()
    expect(
      parseUnipusCookieAuth({ value: fixtureJwt({ ssoId: 'account-1', schId: 9 }) }, '32')
    ).toMatchObject({ schoolId: '9' })
  })

  it.each(['sub', 'userId', 'uid'])('accepts %s as a fallback account claim', (claim) => {
    const value = fixtureJwt({ [claim]: 'account-1', exp: 2_000_000_000 })
    const expected = { openId: 'account-1', schoolId: '32', jwtExpire: 2_000_000_000_000 }
    expect(parseUnipusCookieAuth({ value }, '32')).toMatchObject(expected)
    expect(parseUnipusAuthSnapshot({ url: ucloud }, value, '32')).toMatchObject(expected)
    expect(
      parseUnipusAuthSnapshot({ url: ucloud, portal: { ssoId: 'other' } }, value, '32')
    ).toBeNull()
  })

  it('requires the exact homework host and assignment/version on both probe and write', () => {
    const expected = `${work}?versionId=138&workType=1`
    expect(matchesUnipusHomeworkUrl(`${work}/?workType=1&versionId=138&tab=1`, expected)).toBe(true)
    expect(matchesUnipusHomeworkUrl(`${work}?versionId=139&workType=1`, expected)).toBe(false)
    expect(matchesUnipusHomeworkUrl(work, expected)).toBe(false)
    expect(matchesUnipusHomeworkUrl(expected.replace('uai.', 'ucloud.'), expected)).toBe(false)
  })
})
