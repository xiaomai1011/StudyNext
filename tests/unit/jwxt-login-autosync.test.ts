import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { JwxtOpenLoginOptions } from '@shared/types'
import { JwxtAuthExpiredError } from '../../src/main/integrations/jwxt/adapter'
import { JwxtSessionService } from '../../src/main/integrations/jwxt/service'
import { StudyNextStore } from '../../src/main/storage/store'
import { registerIpc } from '../../src/main/ipc'
import { SyncService } from '../../src/main/integrations/sync'

const mock = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  return {
    handlers,
    probeSession: vi.fn(async () => {}),
    pullAll: vi.fn()
  }
})

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      mock.handlers.set(channel, handler),
    on: vi.fn()
  },
  app: {},
  Notification: { isSupported: () => false },
  shell: {},
  dialog: {}
}))

vi.mock('../../src/main/integrations/jwxt/adapters/zfsoft', () => ({
  zfsoftAdapter: {
    kind: 'zfsoft',
    probeSession: mock.probeSession,
    pullAll: mock.pullAll
  }
}))

const BASE = 'http://jw.example.edu/jwglxt'
const ENTRY = 'https://ids.example.edu/login?service=http://jw.example.edu/sso/callback'
const NOW = '2026-12-08T08:00:00.000Z'

const EMPTY_PAYLOAD = {
  schedule: { state: 'empty' as const },
  grades: { state: 'empty' as const },
  exams: { state: 'empty' as const },
  academicProgress: { state: 'empty' as const },
  notices: { state: 'empty' as const },
  profile: { state: 'empty' as const }
}

const cleanup: Array<() => void> = []

beforeEach(() => {
  vi.clearAllMocks()
  mock.handlers.clear()
  vi.useFakeTimers()
  mock.probeSession.mockResolvedValue(undefined)
  mock.pullAll.mockResolvedValue(EMPTY_PAYLOAD)
})

afterEach(() => {
  vi.useRealTimers()
  for (const dispose of cleanup.splice(0).reverse()) dispose()
})

function openStore(filePath = ':memory:', readOnly = false): StudyNextStore {
  const store = new StudyNextStore(filePath, { readOnly })
  cleanup.push(() => store.close())
  return store
}

function portalMock() {
  return {
    openLogin: vi.fn(
      async (_options?: boolean | { authenticated?: boolean; forceLogin?: boolean }) => {}
    ),
    closeLogin: vi.fn(),
    approveTrustedDomainAndResume: vi.fn(),
    fetchInSession: vi.fn(async () => ({
      status: 200,
      url: BASE,
      contentType: 'text/html',
      text: ''
    })),
    captureActivePageHtml: vi.fn(async () => ({ url: BASE, html: '' })),
    clearSession: vi.fn(async () => {}),
    suspend: vi.fn(),
    resume: vi.fn()
  }
}

function serviceFixture(store = openStore()) {
  const portal = portalMock()
  const onFocusMainWindow = vi.fn()
  const onDataUpdated = vi.fn()
  const service = new JwxtSessionService({
    store,
    portal,
    onFocusMainWindow,
    onDataUpdated,
    now: () => NOW,
    loginSettleMs: 0
  })
  return { store, portal, service, onFocusMainWindow, onDataUpdated }
}

async function settleAutoSync(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  for (let index = 0; index < 100; index++) await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

it('forces a portal-first relogin on cold start despite persisted authentication', async () => {
  const first = serviceFixture()
  first.service.configure(BASE, ENTRY)
  await first.service.checkSession()
  expect(first.store.getJwxtSnapshot().status.authState).toBe('authenticated')

  const portal = portalMock()
  const onFocusMainWindow = vi.fn()
  const service = new JwxtSessionService({
    store: first.store,
    portal,
    onFocusMainWindow,
    now: () => NOW,
    loginSettleMs: 0
  })
  await service.openLogin()
  expect(portal.openLogin).toHaveBeenCalledExactlyOnceWith({
    authenticated: false,
    forceLogin: false
  })

  service.handleLoginDetected()
  expect(first.store.getJwxtSnapshot().status).toMatchObject({
    authState: 'authenticated',
    message: '已检测到教务系统登录成功，正在自动同步教务数据…'
  })
  await settleAutoSync()
  expect(portal.closeLogin).toHaveBeenCalledOnce()
  expect(onFocusMainWindow).toHaveBeenCalledOnce()
  expect(mock.pullAll).toHaveBeenCalledOnce()
  expect(first.store.getJwxtSnapshot().status).toMatchObject({
    authState: 'authenticated',
    lastOutcome: 'success'
  })
})

it('prioritizes the login entry and auto syncs once on explicit forceLogin', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()

  await service.openLogin({ forceLogin: true })
  expect(portal.openLogin).toHaveBeenCalledExactlyOnceWith({
    authenticated: false,
    forceLogin: true
  })
  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).toHaveBeenCalledOnce()
  expect(onFocusMainWindow).toHaveBeenCalledOnce()
  expect(mock.pullAll).toHaveBeenCalledOnce()
  expect(store.getJwxtSnapshot().status.lastOutcome).toBe('success')
})

it('keeps a runtime-verified browsing login open without auto syncing', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin()
  expect(portal.openLogin).toHaveBeenCalledExactlyOnceWith({
    authenticated: true,
    forceLogin: false
  })
  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
  expect(store.getJwxtSnapshot().status).toMatchObject({
    authState: 'authenticated',
    message: '教务会话有效。'
  })
})

it('auto syncs once when a browsing window crosses an auth gate after being kicked out', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin()
  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()

  service.handleAuthGateSeen()
  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).toHaveBeenCalledOnce()
  expect(onFocusMainWindow).toHaveBeenCalledOnce()
  expect(mock.pullAll).toHaveBeenCalledOnce()
  expect(store.getJwxtSnapshot().status.lastOutcome).toBe('success')
})

it('disarms auto sync after a forced relogin window closes without signing in', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin({ forceLogin: true })
  service.handleLoginWindowsClosed()

  await service.openLogin()
  expect(portal.openLogin).toHaveBeenLastCalledWith({ authenticated: true, forceLogin: false })
  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
  expect(store.getJwxtSnapshot().status).toMatchObject({ authState: 'authenticated' })
})

it('drains a deferred post-login auto sync once a concurrent operation releases the lock', async () => {
  const store = openStore()
  const portal = portalMock()
  const onFocusMainWindow = vi.fn()
  const service = new JwxtSessionService({
    store,
    portal,
    onFocusMainWindow,
    now: () => NOW,
    loginSettleMs: 800
  })
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin({ forceLogin: true })
  service.handleLoginDetected()

  let release: () => void = () => {}
  mock.probeSession.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  const checking = service.checkSession()
  await vi.advanceTimersByTimeAsync(800)
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()

  release()
  await checking
  await settleAutoSync()
  expect(portal.closeLogin).toHaveBeenCalledOnce()
  expect(onFocusMainWindow).toHaveBeenCalledOnce()
  expect(mock.pullAll).toHaveBeenCalledOnce()
  expect(store.getJwxtSnapshot().status).toMatchObject({
    authState: 'authenticated',
    lastOutcome: 'success'
  })
})

it('cancels the pending post-login auto sync when the session turns out expired', async () => {
  const store = openStore()
  const portal = portalMock()
  const onFocusMainWindow = vi.fn()
  const service = new JwxtSessionService({
    store,
    portal,
    onFocusMainWindow,
    now: () => NOW,
    loginSettleMs: 800
  })
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin({ forceLogin: true })
  service.handleLoginDetected()
  mock.probeSession.mockRejectedValueOnce(new JwxtAuthExpiredError())
  await expect(service.checkSession()).resolves.toMatchObject({ authState: 'expired' })
  await vi.advanceTimersByTimeAsync(800)
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
})

it('keeps the login window open when the adapter turns generic during post-login settle', async () => {
  const store = openStore()
  const portal = portalMock()
  const onFocusMainWindow = vi.fn()
  const service = new JwxtSessionService({
    store,
    portal,
    onFocusMainWindow,
    now: () => NOW,
    loginSettleMs: 800
  })
  service.configure(BASE, ENTRY)
  await service.checkSession()
  portal.openLogin.mockClear()
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()

  await service.openLogin({ forceLogin: true })
  service.handleLoginDetected()
  // An external settings update switches the workspace to generic during settle.
  store.updateSettings({ jwxtAdapterOverride: 'generic' })
  expect(store.getJwxtSnapshot().status.adapterKind).toBe('generic')
  await vi.advanceTimersByTimeAsync(800)
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
})

it('updates generic logins without closing the window or auto syncing', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  const genericBase = 'http://jw.example.edu/custom-jw'
  service.configure(genericBase)
  portal.closeLogin.mockClear()

  await service.openLogin()
  expect(portal.openLogin).toHaveBeenCalledExactlyOnceWith({
    authenticated: false,
    forceLogin: false
  })
  service.handleLoginDetected()
  expect(store.getJwxtSnapshot().status).toMatchObject({
    adapterKind: 'generic',
    authState: 'authenticated',
    checkedAt: NOW,
    message: '已检测到教务系统登录成功，可在教务页面使用「抓取当前页」导入。'
  })
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()

  store.saveJwxtStatus({ ...store.getJwxtSnapshot().status, authState: 'expired' })
  portal.openLogin.mockClear()
  await service.openLogin({ forceLogin: true })
  expect(portal.openLogin).toHaveBeenCalledExactlyOnceWith({
    authenticated: false,
    forceLogin: true
  })
  service.handleLoginDetected()
  expect(store.getJwxtSnapshot().status.authState).toBe('authenticated')
  await settleAutoSync()
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
})

it('validates jwxtOpenLogin options and blocks read-only workspaces', async () => {
  const store = openStore()
  const registered = installIpc(store)
  await invokeIpc(IPC.jwxtOpenLogin)
  expect(registered.jwxt.openLogin.mock.calls).toEqual([[undefined]])
  await invokeIpc(IPC.jwxtOpenLogin, [{ forceLogin: true }])
  expect(registered.jwxt.openLogin).toHaveBeenLastCalledWith({ forceLogin: true })
  await expect(invokeIpc(IPC.jwxtOpenLogin, [{ extra: 1 }])).rejects.toMatchObject({
    code: 'VALIDATION'
  })
  await expect(invokeIpc(IPC.jwxtOpenLogin, [{ forceLogin: 'true' }])).rejects.toMatchObject({
    code: 'VALIDATION'
  })
  await expect(invokeIpc(IPC.jwxtOpenLogin, [{ forceLogin: true }, 'extra'])).rejects.toMatchObject(
    { code: 'VALIDATION' }
  )
  expect(registered.jwxt.openLogin).toHaveBeenCalledTimes(2)

  mock.handlers.clear()
  const readOnly = installIpc({ readOnly: true } as StudyNextStore, openStore())
  await expect(invokeIpc(IPC.jwxtOpenLogin)).rejects.toMatchObject({
    code: 'WORKSPACE_READ_ONLY'
  })
  await expect(invokeIpc(IPC.jwxtOpenLogin, [{ forceLogin: true }])).rejects.toMatchObject({
    code: 'WORKSPACE_READ_ONLY'
  })
  expect(readOnly.jwxt.openLogin).not.toHaveBeenCalled()
})

it('keeps the login window open and re-arms verification when probeSession expires', async () => {
  const { store, portal, service, onFocusMainWindow } = serviceFixture()
  service.configure(BASE, ENTRY)
  portal.closeLogin.mockClear()
  onFocusMainWindow.mockClear()
  mock.pullAll.mockClear()
  mock.probeSession.mockRejectedValueOnce(new JwxtAuthExpiredError())

  service.handleLoginDetected()
  await settleAutoSync()
  expect(mock.probeSession).toHaveBeenCalledWith(
    BASE,
    portal.fetchInSession,
    expect.objectContaining({ signal: expect.any(AbortSignal) })
  )
  expect(portal.closeLogin).not.toHaveBeenCalled()
  expect(onFocusMainWindow).not.toHaveBeenCalled()
  expect(mock.pullAll).not.toHaveBeenCalled()
  expect(store.getJwxtSnapshot().status).toMatchObject({
    authState: 'unknown',
    message: '请继续在教务窗口完成登录验证…'
  })

  service.handleLoginDetected()
  await settleAutoSync()
  expect(portal.closeLogin).toHaveBeenCalledOnce()
  expect(onFocusMainWindow).toHaveBeenCalledOnce()
  expect(mock.pullAll).toHaveBeenCalledOnce()
  expect(store.getJwxtSnapshot().status).toMatchObject({
    authState: 'authenticated',
    lastOutcome: 'success'
  })
})

it.each([
  ['zfsoft', '<a href="xtgl/index_initMenu.html">首页</a>'],
  ['qzdata', '<table id="kbtable"></table><form action="framework/xsMain.jsp"></form>']
] as const)(
  'upgrades a root generic login to %s from the detected html fingerprint',
  (kind, htmlSnippet) => {
    const { store, service } = serviceFixture()
    const genericBase = 'http://jw.example.edu/custom-jw'
    service.configure(genericBase)
    expect(store.getJwxtSnapshot().status.adapterKind).toBe('generic')

    service.handleLoginDetected(genericBase, htmlSnippet)
    expect(store.getSettings().jwxtAdapterOverride).toBeNull()
    expect(store.getJwxtSnapshot().status.adapterKind).toBe(kind)
    expect(store.getJwxtSnapshot().status.authState).toBe('authenticated')
    service.closeLogin()
  }
)

it('recomputes adapter kind on jwxtAdapterOverride changes without clearing cached data', () => {
  const { store, service, onDataUpdated } = serviceFixture()
  const genericBase = 'http://jw.example.edu/custom-jw'
  service.configure(genericBase, '', 'zfsoft')
  expect(store.getSettings().jwxtAdapterOverride).toBe('zfsoft')
  expect(store.getJwxtSnapshot().status.adapterKind).toBe('zfsoft')
  expect(() => service.configure(genericBase, '', 'invalid' as never)).toThrowError(
    expect.objectContaining({ code: 'JWXT_INVALID_ADAPTER' })
  )
  onDataUpdated.mockClear()
  const before = store.getJwxtSnapshot()

  service.updateSettings({ jwxtAdapterOverride: 'qzdata' })
  expect(store.getSettings().jwxtAdapterOverride).toBe('qzdata')
  expect(store.getJwxtSnapshot().status.adapterKind).toBe('qzdata')
  expect(store.getJwxtSnapshot().courses).toEqual(before.courses)
  expect(store.getJwxtSnapshot().grades).toEqual(before.grades)
  expect(onDataUpdated).toHaveBeenCalledOnce()

  service.updateSettings({ jwxtAdapterOverride: null })
  expect(store.getSettings().jwxtAdapterOverride).toBeNull()
  expect(store.getJwxtSnapshot().status.adapterKind).toBe('generic')
  expect(onDataUpdated).toHaveBeenCalledTimes(2)
})

function installIpc(store: StudyNextStore, syncStore: StudyNextStore = store) {
  const jwxt = {
    getSnapshot: vi.fn(
      (snapshot?: ReturnType<StudyNextStore['getJwxtSnapshot']>) =>
        snapshot ?? store.getJwxtSnapshot()
    ),
    updateSettings: vi.fn((patch: Parameters<StudyNextStore['updateSettings']>[0]) =>
      store.updateSettings(patch)
    ),
    openLogin: vi.fn(async (_options?: JwxtOpenLoginOptions) => {})
  }
  registerIpc({
    store,
    sync: new SyncService(syncStore),
    unipus: {
      getStatus: vi.fn(() => ({})),
      checkAuth: vi.fn(),
      openLoginWindow: vi.fn(),
      completeWebLogin: vi.fn(),
      syncWithAuthCheck: vi.fn(),
      cancel: vi.fn(),
      logout: vi.fn(),
      courseScoreOverview: vi.fn(),
      assertHomeworkAccount: vi.fn()
    },
    chaoxing: {
      getStatus: vi.fn(() => ({ authState: 'logged_out' })),
      fetchCourseScoreOverview: vi.fn()
    },
    jwxt,
    workspaces: {},
    scheduler: {
      getStartupCatchUpCount: () => 0,
      getNextReminderAt: () => null,
      refresh: vi.fn()
    },
    systemReminder: null,
    portal: {},
    isSwitchingAccount: () => false,
    isInstallingUpdate: () => false,
    getWindow: () => ({ isDestroyed: () => false, webContents: { id: 1 } }),
    notices: [],
    appInfo: {},
    onSettingsChanged: vi.fn()
  } as never)
  return { jwxt }
}

async function invokeIpc(channel: string, args: unknown[] = []): Promise<unknown> {
  const handler = mock.handlers.get(channel)
  if (!handler) throw new Error(`Missing IPC channel ${channel}`)
  return handler({ sender: { id: 1 } }, ...args)
}
