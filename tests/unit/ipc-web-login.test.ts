import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { ChaoxingSessionStatus, CourseScoreOverviewDto } from '@shared/types'
import { registerIpc } from '../../src/main/ipc'
import { logoutToSafeWorkspace } from '../../src/main/logout-workspace'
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
  Notification: { isSupported: () => false },
  app: {},
  shell: {}
}))

const PLATFORM_UID = '10000123'
const WEB_ACCOUNT = { id: sessionAccountIdForPlatformUid(PLATFORM_UID), platformUid: PLATFORM_UID }
const LEGACY_ACCOUNT_ID = '4a410d8f-9de8-4f39-acb5-849624ad4187'
const TASK_ID = 'a730553f-20f7-40e5-b929-1d266b5a60bf'
const SOURCE_URL = 'https://mooc1.chaoxing.com/mooc2/work/task?workId=1'
const overview = {
  courseKey: '123:456',
  availability: 'ok',
  checkedAt: '2026-12-09T00:00:00.000Z',
  overallScore: 90,
  maxScore: 100,
  progressPercent: null,
  weights: [],
  warnings: []
} satisfies CourseScoreOverviewDto
let directory: string
let workspaces: WorkspaceManager
let store: StudyNextStore

beforeEach(() => {
  handlers.clear()
  directory = mkdtempSync(join(tmpdir(), 'studynext-ipc-login-'))
  workspaces = new WorkspaceManager(directory)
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
    storedAccountId?: string
    liveUid?: string | null
    cachedUid?: string
  } = {}
) {
  const workspace =
    options.workspace === 'account'
      ? workspaces.ensureWorkspaceForAccount({
          ...WEB_ACCOUNT,
          id: options.storedAccountId ?? WEB_ACCOUNT.id
        })
      : workspaces.ensureLocalWorkspace()
  workspaces.setActive(workspace.id)
  const readOnly = options.workspace === 'readonly'
  const storeContext = {
    workspaceId: readOnly ? 'legacy-test' : workspace.id,
    accountId: readOnly ? 'legacy-readonly' : workspace.accountId,
    readOnly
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
    fetchCourseScoreOverview: vi.fn(async () => overview),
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
    clearSession: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    suspendWritesForAccountSwitch: vi.fn(),
    resumeWritesAfterAccountSwitch: vi.fn(),
    downloadAttachment: vi.fn(),
    canSwitchAccount: vi.fn(
      (): ReturnType<
        import('../../src/main/portal/service').PortalService['canSwitchAccount']
      > => ({ ok: true, reason: null })
    )
  }
  const scheduler = { refresh: vi.fn(), start: vi.fn(() => 0), stop: vi.fn() }
  const requestRestartForVerifiedAccount = vi.fn((account: WorkspaceAccount) => {
    chaoxing.beginAccountSwitch()
    const target = workspaces.beginAccountSwitch(account)
    workspaces.setActive(target.id)
  })
  let switching = false
  const scheduleRelaunch = vi.fn()
  const persistSessionCookies = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  registerIpc({
    store: {
      ...storeContext,
      getCourse: store.getCourse.bind(store),
      getTask: () => ({
        id: TASK_ID,
        source: 'chaoxing',
        sourceUrl: SOURCE_URL,
        attachments: [{ name: '题目.pdf', objectId: 'attachment-1' }]
      })
    },
    scheduler,
    sync: {},
    chaoxing: {
      getStatus: () => chaoxing.getStatus(),
      beginOwnedOperation: chaoxing.beginOwnedOperation.bind(chaoxing),
      finishOwnedOperation: chaoxing.finishOwnedOperation.bind(chaoxing),
      checkLiveIdentity: chaoxing.checkLiveIdentity.bind(chaoxing),
      checkWithOperation: chaoxing.checkWithOperation.bind(chaoxing),
      refreshTaskDetail,
      fetchCourseScoreOverview: chaoxing.fetchCourseScoreOverview.bind(chaoxing),
      sync: chaoxing.sync.bind(chaoxing)
    },
    workspaces,
    portal,
    appInfo: {},
    notices: [],
    isSwitchingAccount: () => switching,
    isInstallingUpdate: () => false,
    getWindow: () => ({ isDestroyed: () => false, webContents: { id: 1 } }),
    requestRestartForVerifiedAccount,
    requestLogoutToSafeWorkspace: () =>
      logoutToSafeWorkspace({
        store: storeContext,
        workspaces,
        portal,
        chaoxing,
        scheduler,
        legacyPath: join(directory, 'studynext.sqlite'),
        setSwitchingAccount: (value) => {
          switching = value
        },
        scheduleRelaunch
      }),
    persistSessionCookies
  } as never)
  return {
    adapter,
    chaoxing,
    portal,
    requestRestartForVerifiedAccount,
    scheduleRelaunch,
    scheduler,
    persistSessionCookies,
    refreshTaskDetail
  }
}

describe('Web 登录 IPC', () => {
  it.each(['local', 'readonly'] as const)(
    '从 %s 使用官方登录后进入独立工作区',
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
      const startup = openStartupWorkspace(directory)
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

  it('匹配工作区立即绑定，无需重启', async () => {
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

  it('同一 UID 复用旧 UUID 对应的数据库并更新账号 ID', async () => {
    install({ workspace: 'account', storedAccountId: LEGACY_ACCOUNT_ID })
    const previous = workspaces.getActive()
    expect(previous?.accountId).toBe(LEGACY_ACCOUNT_ID)
    await expect(invoke(IPC.tasksRefreshDetail, [TASK_ID])).resolves.toEqual({ id: TASK_ID })
    await expect(invoke(IPC.chaoxingCompleteWebLogin)).resolves.toMatchObject({
      accountBound: true,
      workspaceRestarting: true
    })
    expect(workspaces.getActive()).toMatchObject({
      id: previous?.id,
      filePath: previous?.filePath,
      accountId: WEB_ACCOUNT.id,
      platformUid: PLATFORM_UID,
      displayName: '扫码账号'
    })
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

describe('退出登录 IPC', () => {
  it('从账号工作区退出会立即取消旧操作，清理会话并重启至本机工作区', async () => {
    const { chaoxing, portal, scheduleRelaunch, scheduler } = install({
      workspace: 'account',
      cachedUid: PLATFORM_UID
    })
    workspaces.beginAccountSwitch(WEB_ACCOUNT)
    let finishClearing!: () => void
    portal.clearSession.mockReturnValue(
      new Promise<void>((resolve) => {
        finishClearing = resolve
      })
    )
    const op = chaoxing.beginOwnedOperation('auth_check')
    const logout = invoke(IPC.chaoxingLogout)
    try {
      expect(op.signal.aborted).toBe(true)
      expect(scheduler.stop).toHaveBeenCalledOnce()
      expect(portal.suspendWritesForAccountSwitch).toHaveBeenCalledBefore(portal.clearSession)
      expect(portal.clearSession).toHaveBeenCalledOnce()
      expect(workspaces.getActive()?.id).toBe(WEB_ACCOUNT.id)
      expect(scheduleRelaunch).not.toHaveBeenCalled()
      await expect(invoke(IPC.chaoxingCompleteWebLogin)).rejects.toThrow('正在切换学习通账号')
      await expect(chaoxing.check()).rejects.toThrow('正在清除学习通会话')
    } finally {
      finishClearing()
    }
    await expect(logout).resolves.toMatchObject({
      workspaceRestarting: true,
      status: { authState: 'logged_out', userDisconnected: true, studentId: null }
    })
    expect(workspaces.getActive()?.id).toBe('local-default')
    expect(workspaces.getPendingSwitch()).toBeNull()
    expect(portal.suspendWritesForAccountSwitch).toHaveBeenCalledOnce()
    expect(portal.resumeWritesAfterAccountSwitch).not.toHaveBeenCalled()
    expect(scheduleRelaunch).toHaveBeenCalledOnce()
    expect(scheduler.start).not.toHaveBeenCalled()
  })

  it('本机工作区退出后无需重启，立即可以重新登录', async () => {
    const { portal, scheduleRelaunch, scheduler } = install({ cachedUid: PLATFORM_UID })
    await expect(invoke(IPC.chaoxingLogout)).resolves.toMatchObject({
      workspaceRestarting: false,
      status: { authState: 'logged_out', userDisconnected: true, studentId: null }
    })
    expect(portal.clearSession).toHaveBeenCalledOnce()
    expect(workspaces.getActive()?.id).toBe('local-default')
    expect(portal.suspendWritesForAccountSwitch).not.toHaveBeenCalled()
    expect(scheduleRelaunch).not.toHaveBeenCalled()
    expect(scheduler.stop).toHaveBeenCalledOnce()
    expect(scheduler.start).toHaveBeenCalledOnce()
    await expect(invoke(IPC.chaoxingCompleteWebLogin)).resolves.toMatchObject({
      accountBound: true
    })
  })

  it('作业暂存期间或 IPC 参数无效时拒绝退出且不改变会话或工作区', async () => {
    const { chaoxing, portal, scheduleRelaunch, scheduler } = install({
      workspace: 'account',
      cachedUid: PLATFORM_UID
    })
    portal.canSwitchAccount.mockReturnValue({ ok: false, reason: '正在处理作业提交区' })
    await expect(invoke(IPC.chaoxingLogout, [WEB_ACCOUNT.id])).rejects.toThrow()
    await expect(invoke(IPC.chaoxingLogout, [], 9)).rejects.toThrow('请求来源无效')
    expect(portal.canSwitchAccount).not.toHaveBeenCalled()
    await expect(invoke(IPC.chaoxingLogout)).rejects.toThrow('正在处理作业提交区')
    expect(portal.clearSession).not.toHaveBeenCalled()
    expect(portal.suspendWritesForAccountSwitch).not.toHaveBeenCalled()
    expect(scheduleRelaunch).not.toHaveBeenCalled()
    expect(scheduler.stop).not.toHaveBeenCalled()
    expect(workspaces.getActive()?.id).toBe(WEB_ACCOUNT.id)
    expect(chaoxing.getStatus().authState).toBe('authenticated')
  })

  it('清理会话失败时仍可重试退出', async () => {
    const { portal, scheduleRelaunch, scheduler } = install({ workspace: 'account' })
    portal.clearSession.mockRejectedValueOnce(new Error('会话清理失败'))
    await expect(invoke(IPC.chaoxingLogout)).rejects.toThrow('会话清理失败')
    expect(workspaces.getActive()?.id).toBe(WEB_ACCOUNT.id)
    expect(portal.suspendWritesForAccountSwitch).toHaveBeenCalledOnce()
    expect(portal.resumeWritesAfterAccountSwitch).toHaveBeenCalledOnce()
    expect(scheduleRelaunch).not.toHaveBeenCalled()
    expect(scheduler.start).toHaveBeenCalledOnce()
    await expect(invoke(IPC.chaoxingLogout)).resolves.toMatchObject({ workspaceRestarting: true })
  })
})

it('成功检查学习通会话后持久化 Cookie', async () => {
  const { persistSessionCookies } = install({ workspace: 'account' })
  await expect(invoke(IPC.chaoxingCheck)).resolves.toMatchObject({ authState: 'authenticated' })
  expect(persistSessionCookies).toHaveBeenCalledExactlyOnceWith()
})

describe('课程成绩工作区权限 IPC', () => {
  function seedCourse() {
    return store.upsertProviderCourse({
      externalId: overview.courseKey,
      name: '课程成绩',
      teacher: '',
      sourceUrl: null
    }).course
  }

  it('rejects a different live UID before fetching or caching scores', async () => {
    const { adapter } = install({
      workspace: 'account',
      liveUid: '10000456',
      cachedUid: PLATFORM_UID
    })
    const course = seedCourse()
    await expect(invoke(IPC.chaoxingCourseScoreOverview, [course.id])).rejects.toMatchObject({
      code: 'CHAOXING_IDENTITY_MISMATCH'
    })
    expect(adapter.checkSession).toHaveBeenCalledOnce()
    expect(adapter.fetchCourseScoreOverview).not.toHaveBeenCalled()
    expect(store.getCourseScoreOverview(course.id)).toBeNull()
  })

  it('rejects an active workspace mismatch without using the old database', async () => {
    const { adapter } = install({ workspace: 'account' })
    const course = seedCourse()
    const other = workspaces.ensureWorkspaceForAccount({
      id: 'another-account',
      platformUid: '10000456'
    })
    workspaces.setActive(other.id)
    await expect(invoke(IPC.chaoxingCourseScoreOverview, [course.id])).rejects.toMatchObject({
      code: 'CHAOXING_WORKSPACE_MISMATCH'
    })
    expect(adapter.fetchCourseScoreOverview).not.toHaveBeenCalled()
    expect(store.getCourseScoreOverview(course.id)).toBeNull()
  })

  it('does not persist a score response that arrives during a workspace switch', async () => {
    const { adapter, chaoxing } = install({ workspace: 'account' })
    const course = seedCourse()
    adapter.fetchCourseScoreOverview.mockImplementationOnce(async () => {
      chaoxing.beginAccountSwitch()
      return overview
    })
    await expect(invoke(IPC.chaoxingCourseScoreOverview, [course.id])).rejects.toThrow(
      '课程成绩查询已取消'
    )
    expect(adapter.fetchCourseScoreOverview).toHaveBeenCalledOnce()
    expect(store.getCourseScoreOverview(course.id)).toBeNull()
  })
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

  it('活动工作区变更时阻止旧数据库的鉴权和写入', async () => {
    const { adapter } = install({ workspace: 'account' })
    const other = workspaces.ensureWorkspaceForAccount({
      id: 'another-account',
      platformUid: '10000456'
    })
    workspaces.setActive(other.id)
    await expect(invoke(IPC.tasksRefreshDetail, [TASK_ID])).rejects.toThrow(
      '当前数据库不属于该学习通账号'
    )
    expect(adapter.checkSession).not.toHaveBeenCalled()
  })
})
