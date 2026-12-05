import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { ChaoxingCredentialStatus, ChaoxingSessionStatus } from '@shared/types'
import { registerIpc } from '../../src/main/ipc'
import { ChaoxingCredentialStore } from '../../src/main/integrations/chaoxing/credentials'
import { ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'
import { StudyNextStore } from '../../src/main/storage/store'
import { openStartupWorkspace } from '../../src/main/startup-workspace'
import {
  sessionAccountIdForPlatformUid,
  WorkspaceManager,
  type WorkspaceAccount
} from '../../src/main/storage/workspaces'

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    on: vi.fn()
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8')
  },
  Notification: { isSupported: () => false },
  app: {},
  shell: {}
}))

const PLATFORM_UID = '10000123'
const WEB_ACCOUNT = { id: sessionAccountIdForPlatformUid(PLATFORM_UID), platformUid: PLATFORM_UID }
const TASK_ID = 'a730553f-20f7-40e5-b929-1d266b5a60bf'
const SOURCE_URL = 'https://mooc1.chaoxing.com/mooc2/work/task?workId=1'
let directory: string
let workspaces: WorkspaceManager
let credentials: ChaoxingCredentialStore
let store: StudyNextStore

beforeEach(() => {
  handlers.clear()
  directory = mkdtempSync(join(tmpdir(), 'studynext-ipc-login-'))
  workspaces = new WorkspaceManager(directory)
  credentials = new ChaoxingCredentialStore(directory)
  store = new StudyNextStore(':memory:')
})

afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

function invoke(channel: string, args: unknown[] = [], senderId = 1): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`missing handler: ${channel}`)
  return Promise.resolve(handler({ sender: { id: senderId } }, ...args))
}

function install(
  options: {
    workspace?: 'account' | 'local' | 'readonly'
    liveUid?: string | null
    cachedUid?: string
    credentialStatus?: ChaoxingCredentialStatus
  } = {}
) {
  const workspace =
    options.workspace === 'account'
      ? workspaces.ensureWorkspaceForAccount(WEB_ACCOUNT)
      : workspaces.ensureLocalWorkspace()
  workspaces.setActive(workspace.id)
  const storeContext = {
    id: workspace.id,
    accountId: workspace.accountId,
    readOnly: options.workspace === 'readonly'
  }
  if (storeContext.readOnly) {
    storeContext.id = 'legacy-test'
    storeContext.accountId = 'legacy-readonly'
  }
  if (options.cachedUid) {
    store.setMeta(
      'chaoxing_session_status',
      JSON.stringify({ authState: 'authenticated', studentId: options.cachedUid })
    )
  }
  const adapter = {
    checkSession: vi.fn(async () => ({
      authState: 'authenticated' as const,
      message: '已登录',
      profile: {
        uid: options.liveUid === undefined ? PLATFORM_UID : options.liveUid,
        name: '扫码账号',
        school: null,
        fid: null
      },
      transport: 'session_fetch' as const,
      httpStatus: 200,
      cookieDomainCount: 1
    })),
    pull: vi.fn(async () => ({
      courses: [],
      tasks: [],
      errors: [],
      warnings: [],
      checkedAt: new Date().toISOString()
    }))
  }
  const chaoxing = new ChaoxingSessionService(store, adapter)
  const refreshTaskDetail = vi.fn(
    async (_id: string, config: { beforePull: (signal: AbortSignal) => Promise<void> }) => {
      await config.beforePull(new AbortController().signal)
      return { id: TASK_ID }
    }
  )
  const portal = {
    clearSession: vi.fn(),
    downloadAttachment: vi.fn(),
    canSwitchAccount: () => ({ ok: true })
  }
  const requestRestartForVerifiedAccount = vi.fn(async (account: WorkspaceAccount) => {
    chaoxing.beginAccountSwitch()
    const target = workspaces.beginAccountSwitch(account)
    workspaces.setActive(target.id)
  })
  const requestRestartToSafeWorkspace = vi.fn()
  const persistSessionCookies = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  registerIpc({
    store: {
      workspaceId: storeContext.id,
      accountId: storeContext.accountId,
      readOnly: storeContext.readOnly,
      getTask: () => ({
        id: TASK_ID,
        source: 'chaoxing',
        sourceUrl: SOURCE_URL,
        attachments: [{ name: '题目.pdf', objectId: 'attachment-1' }]
      })
    },
    scheduler: { refresh: vi.fn() },
    sync: {},
    chaoxing: {
      getStatus: () => chaoxing.getStatus(),
      beginOwnedOperation: chaoxing.beginOwnedOperation.bind(chaoxing),
      finishOwnedOperation: chaoxing.finishOwnedOperation.bind(chaoxing),
      checkLiveIdentity: chaoxing.checkLiveIdentity.bind(chaoxing),
      checkWithOperation: chaoxing.checkWithOperation.bind(chaoxing),
      refreshTaskDetail,
      sync: chaoxing.sync.bind(chaoxing)
    },
    credentials: options.credentialStatus
      ? { status: async () => options.credentialStatus }
      : credentials,
    workspaces,
    portal,
    appInfo: {},
    notices: [],
    isSwitchingAccount: () => false,
    getWindow: () => ({ isDestroyed: () => false, webContents: { id: 1 } }),
    requestRestartForVerifiedAccount,
    requestRestartToSafeWorkspace,
    persistSessionCookies
  } as never)
  return {
    adapter,
    portal,
    requestRestartForVerifiedAccount,
    requestRestartToSafeWorkspace,
    persistSessionCookies,
    refreshTaskDetail
  }
}

async function saveAccount(uid: string): Promise<string> {
  const { activeAccountId } = await credentials.save('student@example.invalid', 'test-password')
  if (!activeAccountId) throw new Error('missing saved account')
  await credentials.bindIdentityAndActivate(activeAccountId, '已保存账号', null, uid)
  return activeAccountId
}

describe('Web 登录 IPC', () => {
  it.each(['local', 'readonly'] as const)(
    '从 %s 使用无密码登录后进入独立工作区',
    async (workspace) => {
      const { portal, requestRestartForVerifiedAccount, persistSessionCookies } = install({
        workspace
      })
      let finishPersistence!: () => void
      persistSessionCookies.mockReturnValue(
        new Promise<void>((resolve) => {
          finishPersistence = resolve
        })
      )
      const login = invoke(IPC.chaoxingCompleteWebLogin)
      try {
        await setImmediate()
        expect(persistSessionCookies).toHaveBeenCalledExactlyOnceWith()
        expect(requestRestartForVerifiedAccount).not.toHaveBeenCalled()
      } finally {
        finishPersistence()
      }
      expect(await login).toMatchObject({
        status: { authState: 'authenticated' },
        accountBound: true,
        workspaceRestarting: true,
        platformUid: PLATFORM_UID
      })
      expect(requestRestartForVerifiedAccount).toHaveBeenCalledWith(
        expect.objectContaining(WEB_ACCOUNT)
      )
      expect(portal.clearSession).not.toHaveBeenCalled()
      expect((await credentials.status()).saved).toBe(false)
      const startup = await openStartupWorkspace(directory)
      try {
        expect(startup.workspace).toMatchObject({
          id: WEB_ACCOUNT.id,
          accountId: WEB_ACCOUNT.id,
          status: 'active'
        })
        expect(startup.store.filePath).toBe(
          join(directory, 'workspaces', `${WEB_ACCOUNT.id}.sqlite`)
        )
        expect(startup.workspaces.getPendingSwitch()).toBeNull()
      } finally {
        startup.store.close()
      }
    }
  )

  it('匹配工作区立即绑定，不重启', async () => {
    const { requestRestartForVerifiedAccount, persistSessionCookies } = install({
      workspace: 'account'
    })
    expect(await invoke(IPC.chaoxingCompleteWebLogin)).toMatchObject({
      accountBound: true,
      workspaceRestarting: false
    })
    expect(persistSessionCookies).toHaveBeenCalledExactlyOnceWith()
    expect(requestRestartForVerifiedAccount).not.toHaveBeenCalled()
  })

  it('匹配 UID 时复用已保存账号 ID', async () => {
    const id = await saveAccount(PLATFORM_UID)
    install()
    await invoke(IPC.chaoxingCompleteWebLogin)
    expect(workspaces.getActiveVerifiedAccount()).toMatchObject({
      id,
      platformUid: PLATFORM_UID,
      displayName: '扫码账号'
    })
    expect((await credentials.status()).activeAccountId).toBe(id)
  })

  it('不同 UID 的凭据保留，普通重启仍使用已绑定的 Web 工作区', async () => {
    const saved = await saveAccount('10000456')
    const { requestRestartToSafeWorkspace } = install()
    await invoke(IPC.chaoxingCompleteWebLogin)
    expect(await credentials.status()).toMatchObject({
      saved: true,
      activeAccountId: null,
      accounts: [{ id: saved, platformUid: '10000456' }]
    })
    workspaces.clearPendingSwitch()
    const startup = await openStartupWorkspace(directory)
    try {
      expect(startup.workspace.accountId).toBe(WEB_ACCOUNT.id)
    } finally {
      startup.store.close()
    }
    await invoke(IPC.chaoxingCredentialsClear)
    expect(requestRestartToSafeWorkspace).not.toHaveBeenCalled()
  })

  it('拒绝缓存 UID、错误发送者和多余参数', async () => {
    const { adapter, requestRestartForVerifiedAccount, persistSessionCookies } = install({
      liveUid: null,
      cachedUid: PLATFORM_UID
    })
    await expect(invoke(IPC.chaoxingCompleteWebLogin, [], 9)).rejects.toThrow('请求来源无效')
    await expect(invoke(IPC.chaoxingCompleteWebLogin, [PLATFORM_UID])).rejects.toThrow()
    expect(adapter.checkSession).not.toHaveBeenCalled()
    expect(await invoke(IPC.chaoxingCompleteWebLogin)).toMatchObject({
      accountBound: false,
      workspaceRestarting: false,
      platformUid: null
    })
    expect(persistSessionCookies).not.toHaveBeenCalled()
    expect(requestRestartForVerifiedAccount).not.toHaveBeenCalled()
  })
})

it('成功检查学习通会话后持久化 Cookie', async () => {
  const { persistSessionCookies } = install({ workspace: 'account' })
  await expect(invoke(IPC.chaoxingCheck)).resolves.toMatchObject({ authState: 'authenticated' })
  expect(persistSessionCookies).toHaveBeenCalledExactlyOnceWith()
})

describe('作业附件工作区权限 IPC', () => {
  it('允许实时 UID 匹配的 Web 工作区同步、刷新和下载', async () => {
    const { adapter, portal, persistSessionCookies, refreshTaskDetail } = install({
      workspace: 'account'
    })
    await expect(invoke(IPC.chaoxingSync)).resolves.toMatchObject({
      lastOutcome: 'success'
    } satisfies Partial<ChaoxingSessionStatus>)
    expect(adapter.pull).toHaveBeenCalledTimes(1)
    expect(persistSessionCookies).toHaveBeenCalledExactlyOnceWith()
    await expect(invoke(IPC.tasksRefreshDetail, ['invalid-id'])).rejects.toThrow()
    expect(refreshTaskDetail).not.toHaveBeenCalled()
    await expect(invoke(IPC.tasksRefreshDetail, [TASK_ID])).resolves.toEqual({ id: TASK_ID })
    await invoke(IPC.tasksDownloadAttachment, [TASK_ID, 0])
    expect(portal.downloadAttachment).toHaveBeenCalledWith(
      TASK_ID,
      0,
      'attachment-1',
      '题目.pdf',
      SOURCE_URL
    )
  })

  it.each(['local', 'readonly'] as const)('拒绝 %s 工作区下载与刷新', async (workspace) => {
    const { portal } = install({ workspace })
    const message = workspace === 'local' ? '当前尚未绑定学习通账号工作区' : '只读历史工作区'
    await expect(invoke(IPC.tasksRefreshDetail, [TASK_ID])).rejects.toThrow(message)
    await expect(invoke(IPC.tasksDownloadAttachment, [TASK_ID, 0])).rejects.toThrow(message)
    expect(portal.downloadAttachment).not.toHaveBeenCalled()
  })

  it.each(['10000456', null])('实时 UID 为 %s 时拒绝平台写入', async (liveUid) => {
    const { adapter, portal } = install({ workspace: 'account', liveUid, cachedUid: PLATFORM_UID })
    await expect(invoke(IPC.chaoxingSync)).rejects.toThrow('登录身份与目标账号不一致')
    expect(adapter.pull).not.toHaveBeenCalled()
    await expect(invoke(IPC.tasksDownloadAttachment, [TASK_ID, 0])).rejects.toThrow(
      '登录身份与目标账号不一致'
    )
    expect(portal.downloadAttachment).not.toHaveBeenCalled()
  })

  it('活动凭据和工作区的 UID 冲突时阻止鉴权和写入', async () => {
    await saveAccount('10000456')
    const { adapter } = install({ workspace: 'account' })
    await expect(invoke(IPC.tasksRefreshDetail, [TASK_ID])).rejects.toThrow(
      '当前数据库不属于该学习通账号'
    )
    expect(adapter.checkSession).not.toHaveBeenCalled()
  })
})
