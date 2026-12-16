import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JwxtAuthExpiredError } from '../../src/main/integrations/jwxt/adapter'
import { MULTI_FRAME_LOGIN_GATE_SCRIPT } from '../../src/main/portal/login-session-watcher'
import { JwxtPortalController } from '../../src/main/portal/jwxt-portal'

const mock = vi.hoisted(() => {
  const partition = {
    clearStorageData: vi.fn(async () => {}),
    closeAllConnections: vi.fn(async () => {}),
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    on: vi.fn()
  }
  return { fromPartition: vi.fn(() => partition), partition, request: vi.fn(), window: vi.fn() }
})

vi.mock('electron', () => ({
  app: { isPackaged: true },
  session: { fromPartition: mock.fromPartition },
  net: { request: mock.request },
  BrowserWindow: class {
    constructor(options: unknown) {
      return mock.window(options)
    }
  }
}))

const baseUrl = 'http://campus.example.edu/jwglxt'
const term = baseUrl + '/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151'
const mainMenu = baseUrl + '/xtgl/index_initMenu.html'
const loginPage = baseUrl + '/xtgl/login_slogin.html'
const loginEntryUrl =
  'https://ids.example.edu/lyuapServer/login?service=http://campus.example.edu/sso/lyiotlogin'
let directory: string

beforeEach(() => {
  vi.clearAllMocks()
  directory = mkdtempSync(join(tmpdir(), 'studynext-jwxt-portal-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function controller(workspaceId = 'first', entry = '', portalBaseUrl = baseUrl) {
  const trustedDomains: string[] = []
  const onUntrustedDomain = vi.fn()
  const onLoginDetected = vi.fn()
  const onAuthGateSeen = vi.fn()
  const onAllLoginWindowsClosed = vi.fn()
  return {
    portal: new JwxtPortalController({
      getParentWindow: () => null,
      getConfig: () => ({ baseUrl: portalBaseUrl, loginEntryUrl: entry, trustedDomains }),
      ownerPath: join(directory, 'owner.json'),
      workspaceId,
      onUntrustedDomain,
      onLoginDetected,
      onAuthGateSeen,
      onAllLoginWindowsClosed
    }),
    onUntrustedDomain,
    onLoginDetected,
    onAuthGateSeen,
    onAllLoginWindowsClosed,
    trustedDomains
  }
}

function simulatedRequest(end: (client: EventEmitter) => void) {
  const client = Object.assign(new EventEmitter(), {
    setHeader: vi.fn(),
    write: vi.fn(),
    abort: vi.fn(),
    followRedirect: vi.fn(),
    end: () => end(client)
  })
  mock.request.mockReturnValueOnce(client)
  return client
}

function simulatedWindow(
  mainFrame?: {
    url: string
    executeJavaScript: (code: string) => unknown
  },
  asPopup = false
) {
  const webContents = Object.assign(new EventEmitter(), {
    mainFrame,
    getURL: vi.fn(() => mainFrame?.url ?? 'about:blank'),
    executeJavaScript: vi.fn<(code: string) => Promise<unknown>>().mockResolvedValue(false),
    setWindowOpenHandler: vi.fn()
  })
  const browser = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    focus: vi.fn(),
    setMenuBarVisibility: vi.fn(),
    loadURL: vi.fn(async () => {}),
    destroy: vi.fn(() => {
      browser.isDestroyed.mockReturnValue(true)
      browser.emit('closed')
    })
  })
  if (!asPopup) mock.window.mockReturnValueOnce(browser)
  return browser
}

const shellHtml = '<html><body>教务菜单<iframe></iframe></body></html>'
const tableHtml = '<html><body><table><tr><td>课表</td></tr></table></body></html>'

function iframeDocument(url: string, html: string) {
  return {
    contentWindow: { location: new URL(url) },
    contentDocument: { documentElement: { outerHTML: html } }
  }
}

function simulatedPage(iframes: unknown[]) {
  const frame = {
    url: mainMenu,
    executeJavaScript: vi.fn((code: string): unknown =>
      runInNewContext(code, {
        location: new URL(mainMenu),
        document: {
          documentElement: { outerHTML: shellHtml },
          querySelectorAll: (selector: string) => (selector === 'iframe' ? iframes : [])
        },
        TextEncoder
      })
    )
  }
  simulatedWindow(frame)
  return frame
}

it('decodes real GBK response bytes using the Content-Type charset', async () => {
  const { portal } = controller()
  simulatedRequest((client) => {
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: { 'content-type': 'text/html; charset=gbk' }
    })
    client.emit('response', response)
    response.emit('data', Buffer.from([0xbf, 0xce, 0xb1, 0xed]))
    response.emit('end')
  })
  await expect(portal.fetchInSession(term)).resolves.toMatchObject({ text: '课表' })
})

it.each([
  [true, mainMenu],
  [false, loginPage]
])('opens the correct ZFSoft entry point when authenticated is %s', async (authenticated, url) => {
  const { portal } = controller()
  const window = simulatedWindow()
  await portal.openLogin(authenticated)
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(url)
})

it.each([
  [false, loginEntryUrl],
  [true, mainMenu]
])(
  'selects the unified login or JWXT home based on authentication (%s)',
  async (authenticated, url) => {
    const { portal } = controller('first', loginEntryUrl)
    const window = simulatedWindow()
    await portal.openLogin(authenticated)
    expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(url)
  }
)

it('hides the default Electron menu bar on the login window and every SSO popup', async () => {
  const { portal } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin()
  expect(mock.window).toHaveBeenCalledWith(expect.objectContaining({ autoHideMenuBar: true }))
  expect(window.setMenuBarVisibility).toHaveBeenCalledExactlyOnceWith(false)
  const open = window.webContents.setWindowOpenHandler.mock.calls[0]?.[0]
  expect(open({ url: loginEntryUrl })).toMatchObject({
    action: 'allow',
    overrideBrowserWindowOptions: { autoHideMenuBar: true }
  })
  const child = simulatedWindow(undefined, true)
  window.webContents.emit('did-create-window', child)
  expect(child.setMenuBarVisibility).toHaveBeenCalledExactlyOnceWith(false)
})

it('allows native SSO popups in the same sandbox and caps the number of children', async () => {
  const { portal, onUntrustedDomain } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin()
  const open = window.webContents.setWindowOpenHandler.mock.calls[0]?.[0]
  for (const url of ['about:blank', loginEntryUrl, mainMenu]) {
    const action = open({ url })
    expect(action).toMatchObject({
      action: 'allow',
      overrideBrowserWindowOptions: mock.window.mock.calls[0]?.[0]
    })
    expect(action.overrideBrowserWindowOptions.webPreferences).not.toHaveProperty('preload')
  }
  const untrusted = 'https://untrusted.example.edu/path'
  expect(open({ url: untrusted })).toEqual({ action: 'deny' })
  expect(onUntrustedDomain).toHaveBeenCalledOnce()
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(loginEntryUrl)

  const children = Array.from({ length: 4 }, () => {
    const child = simulatedWindow(undefined, true)
    window.webContents.emit('did-create-window', child)
    expect(child.webContents.setWindowOpenHandler).toHaveBeenCalledOnce()
    return child
  })
  expect(open({ url: mainMenu })).toEqual({ action: 'deny' })
  const preventDefault = vi.fn()
  children[0]?.webContents.emit('will-redirect', {
    isMainFrame: true,
    url: untrusted,
    preventDefault
  })
  expect(preventDefault).toHaveBeenCalledOnce()
  children[0]?.destroy()
  expect(open({ url: mainMenu }).action).toBe('allow')
  portal.suspend()
  for (const child of children) expect(child.destroy).toHaveBeenCalledOnce()
  expect(window.destroy).toHaveBeenCalledOnce()
})

it('detects login landings and captures the focused or latest alive popup', async () => {
  const { portal, onLoginDetected } = controller('first', loginEntryUrl)
  const window = simulatedWindow({
    url: term,
    executeJavaScript: () => ({ url: term, html: tableHtml, frames: [] })
  })
  await portal.openLogin()
  const child = simulatedWindow(
    {
      url: mainMenu,
      executeJavaScript: () => ({ url: mainMenu, html: shellHtml, frames: [] })
    },
    true
  )
  window.webContents.emit('did-create-window', child)
  for (const url of [
    loginEntryUrl,
    loginPage,
    baseUrl + '/sso/lyiotlogin',
    'http://campus.example.edu/sso/lyiotlogin',
    'http://campus.example.edu/other/page',
    baseUrl + '-other/page',
    'https://other.example.edu/jwglxt/xtgl/index_initMenu.html',
    'http://campus.example.edu:8080/jwglxt/xtgl/index_initMenu.html'
  ]) {
    child.webContents.getURL.mockReturnValue(url)
    child.webContents.emit('did-finish-load')
  }
  child.webContents.emit('did-navigate-in-page', {}, mainMenu, false)
  expect(child.webContents.executeJavaScript).not.toHaveBeenCalled()

  window.webContents.getURL.mockReturnValue(mainMenu)
  child.webContents.getURL.mockReturnValue(mainMenu)
  window.webContents.emit('did-finish-load')
  child.webContents.emit('did-finish-load')
  await Promise.resolve()
  child.webContents.getURL.mockReturnValue(mainMenu + '#tab')
  child.webContents.emit('did-navigate-in-page', {}, mainMenu + '#tab', true)
  await Promise.resolve()
  expect(onLoginDetected.mock.calls).toEqual([
    [mainMenu, undefined],
    [mainMenu, undefined],
    [mainMenu + '#tab', undefined]
  ])

  await expect(portal.captureActivePageHtml()).resolves.toMatchObject({ url: mainMenu })
  window.isFocused.mockReturnValue(true)
  await expect(portal.captureActivePageHtml()).resolves.toMatchObject({ url: term })
  portal.closeLogin()
  await expect(portal.captureActivePageHtml()).rejects.toMatchObject({ code: 'JWXT_PORTAL_CLOSED' })
})

it('waits for a loaded generic portal page without a password input before detecting login', async () => {
  const genericBaseUrl = 'http://campus.example.edu/jsxsd'
  const { portal, onLoginDetected } = controller('first', '', genericBaseUrl)
  const { webContents } = simulatedWindow()
  await portal.openLogin()

  const loginUrl = genericBaseUrl + '/'
  webContents.getURL.mockReturnValue(loginUrl)
  webContents.emit('did-navigate', {}, loginUrl)
  expect(webContents.executeJavaScript).not.toHaveBeenCalled()

  webContents.executeJavaScript.mockResolvedValueOnce(true)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(webContents.executeJavaScript).toHaveBeenCalledExactlyOnceWith(
    MULTI_FRAME_LOGIN_GATE_SCRIPT
  )
  expect(onLoginDetected).not.toHaveBeenCalled()

  const homeUrl = genericBaseUrl + '/framework/xsMain.jsp'
  webContents.getURL.mockReturnValue(homeUrl)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith(homeUrl, undefined)
})

it('ignores failed or stale DOM checks after navigation or window closure', async () => {
  const { portal, onLoginDetected } = controller()
  const { webContents } = simulatedWindow()
  await portal.openLogin()

  webContents.getURL.mockReturnValue(mainMenu)
  webContents.executeJavaScript.mockRejectedValueOnce(new Error('Navigation interrupted the check'))
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onLoginDetected).not.toHaveBeenCalled()

  webContents.emit('did-finish-load')
  webContents.getURL.mockReturnValue(term)
  await Promise.resolve()
  expect(onLoginDetected).not.toHaveBeenCalled()

  webContents.emit('did-finish-load')
  portal.closeLogin()
  await Promise.resolve()
  expect(onLoginDetected).not.toHaveBeenCalled()
})

it('blocks automated reads to the configured login entry and never follows a redirect there', async () => {
  const { portal } = controller('first', loginEntryUrl)
  await expect(portal.fetchInSession(loginEntryUrl)).rejects.toMatchObject({
    code: 'JWXT_REQUEST_BLOCKED'
  })
  expect(mock.request).not.toHaveBeenCalled()
  const redirect = simulatedRequest((client) => client.emit('redirect', 302, 'GET', loginEntryUrl))
  await expect(portal.fetchInSession(term)).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  expect(redirect.followRedirect).not.toHaveBeenCalled()
  await expect(controller('first', term).portal.fetchInSession(term)).rejects.toMatchObject({
    code: 'JWXT_REQUEST_BLOCKED'
  })
})

it('appends same-origin iframe tables and skips inaccessible frames', async () => {
  const { portal } = controller()
  simulatedPage([
    {
      get contentWindow() {
        throw new Error('Cross-origin frame')
      }
    },
    iframeDocument(term, tableHtml)
  ])
  await portal.openLogin(true)
  await expect(portal.captureActivePageHtml()).resolves.toEqual({
    url: mainMenu,
    html: shellHtml + '\n' + tableHtml
  })
})

it('rejects capture when a same-origin iframe has navigated to login', async () => {
  const { portal } = controller()
  simulatedPage([iframeDocument(term, tableHtml), iframeDocument(loginPage, '<html></html>')])
  await portal.openLogin(true)
  await expect(portal.captureActivePageHtml()).rejects.toBeInstanceOf(JwxtAuthExpiredError)
})

it('discards returned frame HTML outside the main page origin even on a trusted domain', async () => {
  const { portal, trustedDomains } = controller()
  trustedDomains.push('trusted.example.edu')
  const frame = simulatedPage([])
  frame.executeJavaScript.mockResolvedValueOnce({
    url: mainMenu,
    html: shellHtml,
    frames: [
      { url: 'https://trusted.example.edu/grades', html: tableHtml },
      { url: 'https://untrusted.example.edu/grades', html: tableHtml }
    ]
  })
  await portal.openLogin(true)
  await expect(portal.captureActivePageHtml()).resolves.toEqual({ url: mainMenu, html: shellHtml })
})

it('bounds combined capture by UTF-8 bytes, not the number of characters', async () => {
  const { portal } = controller()
  const html = '课'.repeat(2 * 1024 * 1024)
  simulatedPage([iframeDocument(term, html), iframeDocument(term, html)])
  await portal.openLogin(true)
  await expect(portal.captureActivePageHtml()).rejects.toMatchObject({ code: 'JWXT_PAGE_CHANGED' })
})

it('follows a read-only same-host HTTPS upgrade, never following login or external redirects', async () => {
  const { portal } = controller()
  const httpsTerm = term.replace('http:', 'https:')
  const normal = simulatedRequest((client) => {
    client.emit('redirect', 301, 'GET', httpsTerm)
    const response = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headers: { 'content-type': 'text/html' }
    })
    client.emit('response', response)
    response.emit('data', Buffer.from('<p>课表</p>'))
    response.emit('end')
  })
  expect(await portal.fetchInSession(term)).toEqual({
    status: 200,
    url: httpsTerm,
    contentType: 'text/html',
    text: '<p>课表</p>'
  })
  expect(normal.followRedirect).toHaveBeenCalledOnce()
  expect(mock.request).toHaveBeenLastCalledWith(
    expect.objectContaining({
      session: mock.partition,
      redirect: 'manual',
      useSessionCookies: true
    })
  )
  expect(mock.fromPartition).toHaveBeenCalledWith('persist:studynext-jwxt', { cache: false })
  expect(mock.partition.clearStorageData).toHaveBeenCalledOnce()

  const login = simulatedRequest((client) =>
    client.emit('redirect', 302, 'GET', 'https://cas.example.edu/cas/login?ticket=private')
  )
  await expect(portal.fetchInSession(term)).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  expect(login.followRedirect).not.toHaveBeenCalled()
  const external = simulatedRequest((client) =>
    client.emit('redirect', 302, 'GET', term.replace('campus.example.edu', 'other.example.edu'))
  )
  await expect(portal.fetchInSession(term)).rejects.toMatchObject({ code: 'JWXT_REDIRECT_BLOCKED' })
  expect(external.followRedirect).not.toHaveBeenCalled()
  const writes = simulatedRequest((client) =>
    client.emit('redirect', 302, 'GET', baseUrl + '/selection/save.html')
  )
  await expect(portal.fetchInSession(term)).rejects.toMatchObject({ code: 'JWXT_REDIRECT_BLOCKED' })
  expect(writes.followRedirect).not.toHaveBeenCalled()
  expect(mock.partition.clearStorageData).toHaveBeenCalledOnce()
})

it('uses hardened web preferences, prompts with only an origin, and resumes only a confirmed navigation', async () => {
  const { portal, onUntrustedDomain, trustedDomains } = controller()
  const browser = simulatedWindow()
  await portal.openLogin()
  expect(browser.loadURL).toHaveBeenCalledExactlyOnceWith(loginPage)
  expect(mock.window).toHaveBeenCalledWith(
    expect.objectContaining({
      webPreferences: expect.objectContaining({
        partition: 'persist:studynext-jwxt',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        devTools: false
      })
    })
  )
  expect(mock.window.mock.calls[0]?.[0].webPreferences).not.toHaveProperty('preload')
  const url = 'https://sso.example.edu/login/secret-path?service=secret-query'
  const preventDefault = vi.fn()
  browser.webContents.emit('will-redirect', { isMainFrame: true, url, preventDefault })
  expect(preventDefault).toHaveBeenCalledOnce()
  expect(onUntrustedDomain).toHaveBeenCalledWith({
    hostname: 'sso.example.edu',
    origin: 'https://sso.example.edu',
    displayUrl: 'https://sso.example.edu'
  })
  portal.approveTrustedDomainAndResume('sso.example.edu')
  expect(browser.loadURL).toHaveBeenCalledTimes(1)
  trustedDomains.push('sso.example.edu')
  portal.approveTrustedDomainAndResume('sso.example.edu')
  expect(browser.loadURL).toHaveBeenCalledWith(url)
  portal.suspend()
  expect(browser.destroy).toHaveBeenCalledOnce()
})

it.each([
  [{ authenticated: true, forceLogin: true }, loginEntryUrl],
  [{ authenticated: false }, loginEntryUrl],
  [{ authenticated: true, forceLogin: false }, mainMenu]
])('selects the login entry before the JWXT menu for %j', async (options, expectedUrl) => {
  const { portal } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin(options)
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(expectedUrl)
})

it('closes popups and navigates an open window back to the login entry on forceLogin', async () => {
  const { portal } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin({ authenticated: true, forceLogin: false })
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(mainMenu)
  const child = simulatedWindow(undefined, true)
  window.webContents.emit('did-create-window', child)
  window.focus.mockClear()
  window.loadURL.mockClear()

  await portal.openLogin({ authenticated: true, forceLogin: true })
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(window.destroy).not.toHaveBeenCalled()
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(loginEntryUrl)
  expect(window.focus).toHaveBeenCalledOnce()
})

it('rebuilds the login window when forceLogin finds only popups left', async () => {
  const { portal, onAllLoginWindowsClosed } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin()
  const child = simulatedWindow(undefined, true)
  window.webContents.emit('did-create-window', child)
  window.destroy()
  expect(child.destroy).not.toHaveBeenCalled()

  const reopened = simulatedWindow()
  await portal.openLogin({ authenticated: true, forceLogin: true })
  expect(child.destroy).toHaveBeenCalledOnce()
  expect(window.loadURL).toHaveBeenCalledExactlyOnceWith(loginEntryUrl)
  expect(reopened.loadURL).toHaveBeenCalledExactlyOnceWith(loginEntryUrl)
  expect(mock.window).toHaveBeenCalledTimes(2)
  expect(onAllLoginWindowsClosed).not.toHaveBeenCalled()
})

it('reports the last closed login window but not while forceLogin rebuilds windows', async () => {
  const { portal, onAllLoginWindowsClosed } = controller('first', loginEntryUrl)
  const window = simulatedWindow()
  await portal.openLogin()
  const child = simulatedWindow(undefined, true)
  window.webContents.emit('did-create-window', child)
  window.destroy()
  expect(onAllLoginWindowsClosed).not.toHaveBeenCalled()
  child.destroy()
  expect(onAllLoginWindowsClosed).toHaveBeenCalledOnce()

  const reopened = simulatedWindow()
  await portal.openLogin()
  const popup = simulatedWindow(undefined, true)
  reopened.webContents.emit('did-create-window', popup)
  await portal.openLogin({ forceLogin: true })
  expect(popup.destroy).toHaveBeenCalledOnce()
  expect(onAllLoginWindowsClosed).toHaveBeenCalledOnce()
  reopened.destroy()
  expect(onAllLoginWindowsClosed).toHaveBeenCalledTimes(2)
})

it('never detects a login on a configured entry page inside the portal base', async () => {
  const entry = baseUrl + '/portal/qr-entry.html'
  const { portal, onAuthGateSeen, onLoginDetected } = controller('first', entry)
  const { webContents } = simulatedWindow()
  await portal.openLogin()

  webContents.getURL.mockReturnValue(entry)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledTimes(1)
  expect(onLoginDetected).not.toHaveBeenCalled()
  expect(webContents.executeJavaScript).not.toHaveBeenCalled()

  webContents.getURL.mockReturnValue(mainMenu)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith(mainMenu, undefined)
})

it('reports every auth gate category and keeps onLoginDetected at one argument', async () => {
  const { portal, onAuthGateSeen, onLoginDetected } = controller('first', loginEntryUrl)
  const { webContents } = simulatedWindow()
  await portal.openLogin()

  // The main window initially opened at the configured login entry.
  webContents.getURL.mockReturnValue(loginEntryUrl)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledTimes(1)

  webContents.getURL.mockReturnValue(loginPage)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledTimes(2)

  const ssoPath = 'http://campus.example.edu/sso/lyiotlogin'
  webContents.getURL.mockReturnValue(ssoPath)
  webContents.emit('did-navigate-in-page', {}, ssoPath, true)
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledTimes(3)

  webContents.getURL.mockReturnValue(mainMenu)
  webContents.executeJavaScript.mockResolvedValueOnce(true)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledTimes(4)

  webContents.getURL.mockReturnValue(mainMenu)
  webContents.executeJavaScript.mockResolvedValueOnce(false)
  webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith(mainMenu, undefined)
  for (const call of onLoginDetected.mock.calls) expect(call).toHaveLength(2)
})

it('clears isolated portal storage before any requests from a different workspace', async () => {
  const first = controller().portal
  const logout = () =>
    simulatedRequest((client) => {
      const response = Object.assign(new EventEmitter(), { statusCode: 401, headers: {} })
      client.emit('response', response)
    })
  logout()
  await expect(first.fetchInSession(term)).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  first.suspend()
  const second = controller('second').portal
  logout()
  await expect(second.fetchInSession(term)).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  expect(mock.partition.clearStorageData).toHaveBeenCalledTimes(2)
})

it('detects a password field inside same-origin frames and framesets in the gate script', () => {
  const origin = 'http://campus.example.edu'
  const frameDocument = {
    body: { innerText: '请输入学号与密码' },
    documentElement: { outerHTML: '<html><body>frame login</body></html>' },
    querySelector: (selector: string) =>
      selector === 'input[type=password]' ? { name: 'password' } : null,
    querySelectorAll: () => []
  }
  const topDocument = {
    body: { innerText: '教务系统' },
    documentElement: { outerHTML: '<html><frameset></frameset></html>' },
    querySelector: () => null,
    querySelectorAll: (selector: string) =>
      selector === 'iframe, frame'
        ? [
            {
              get contentWindow(): unknown {
                throw new Error('cross-origin frame')
              }
            },
            {
              contentWindow: {
                location: { origin },
                document: frameDocument
              }
            }
          ]
        : []
  }
  const result = runInNewContext(MULTI_FRAME_LOGIN_GATE_SCRIPT, {
    document: topDocument,
    location: { origin }
  }) as { isLoginGate: boolean }
  expect(result.isLoginGate).toBe(true)
})

it('blocks a multi-frame login gate result and forwards the html snippet on real landings', async () => {
  const { portal, onAuthGateSeen, onLoginDetected } = controller()
  const window = simulatedWindow()
  await portal.openLogin()

  window.webContents.getURL.mockReturnValue(mainMenu)
  window.webContents.executeJavaScript.mockResolvedValueOnce({
    isLoginGate: true,
    htmlSnippet: '<html><body><iframe>password</iframe></body></html>'
  })
  window.webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onAuthGateSeen).toHaveBeenCalledOnce()
  expect(onLoginDetected).not.toHaveBeenCalled()

  window.webContents.getURL.mockReturnValue(mainMenu)
  window.webContents.executeJavaScript.mockResolvedValueOnce({
    isLoginGate: false,
    htmlSnippet: '<html><body><table id="kbtable"></table></body></html>'
  })
  window.webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith(
    mainMenu,
    '<html><body><table id="kbtable"></table></body></html>'
  )
})

it('detects portal home URLs on WebVPN rewritten paths and trusted school domains', async () => {
  const webvpnBase =
    'https://webvpn.school.edu.cn/https/77726476706e69737468656265737421f3f6/jwglxt'
  const webvpn = controller('first', '', webvpnBase)
  const webvpnWindow = simulatedWindow()
  await webvpn.portal.openLogin()
  const webvpnHome = webvpnBase + '/xtgl/index_initMenu.html'
  webvpnWindow.webContents.getURL.mockReturnValue(webvpnHome)
  webvpnWindow.webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(webvpn.onLoginDetected).toHaveBeenCalledExactlyOnceWith(webvpnHome, undefined)

  const trusted = controller()
  trusted.trustedDomains.push('school.edu.cn')
  const trustedWindow = simulatedWindow()
  await trusted.portal.openLogin()
  const trustedHome = 'https://jw.school.edu.cn/jwglxt/xtgl/index_initMenu.html'
  trustedWindow.webContents.getURL.mockReturnValue(trustedHome)
  trustedWindow.webContents.emit('did-finish-load')
  await Promise.resolve()
  expect(trusted.onLoginDetected).toHaveBeenCalledExactlyOnceWith(trustedHome, undefined)
})

it.each([
  [
    Object.assign(new Error('net::ERR_CERT_AUTHORITY_INVALID'), {
      code: 'ERR_CERT_AUTHORITY_INVALID'
    }),
    '教务网站 HTTPS 证书不受信任或已过期，请检查校园网或尝试通过校内统一认证入口访问。'
  ],
  [
    Object.assign(new Error('net::ERR_NAME_NOT_RESOLVED'), { code: 'ERR_NAME_NOT_RESOLVED' }),
    '无法连接教务系统，请确认已连接校园网或校内 VPN，并核对教务地址。'
  ],
  [
    Object.assign(new Error('net::ERR_CONNECTION_REFUSED'), { code: 'ERR_CONNECTION_REFUSED' }),
    '无法连接教务系统，请确认已连接校园网或校内 VPN，并核对教务地址。'
  ]
])('reports friendly load failures for %s', async (error, message) => {
  const { portal } = controller()
  const window = simulatedWindow()
  window.loadURL.mockRejectedValueOnce(error)
  await expect(portal.openLogin()).rejects.toMatchObject({
    code: 'JWXT_PORTAL_LOAD_FAILED',
    message
  })
})
