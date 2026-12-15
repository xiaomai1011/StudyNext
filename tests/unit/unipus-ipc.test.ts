import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { hasIpcErrorCode } from '@shared/ipc-error'
import type {
  AppSettings,
  BootstrapData,
  HomeworkStageRequest,
  JwxtSnapshot,
  TaskUpsertInput,
  UnipusLoginDetectedEvent
} from '@shared/types'
import { registerIpc, sendUnipusLoginDetected } from '../../src/main/ipc'
import { readUnipusSessionStatus } from '../../src/main/integrations/unipus/service'
import { SyncService } from '../../src/main/integrations/sync'
import { StudyNextStore } from '../../src/main/storage/store'
import { UserFacingError } from '../../src/main/lib/errors'
import { errorMessage } from '../../src/renderer/src/lib/format'

const { handlers, stage, probe } = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  stage: vi.fn(),
  probe: vi.fn()
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    on: vi.fn()
  },
  app: {},
  Notification: { isSupported: () => false },
  shell: {}
}))
vi.mock('../../src/main/portal/unipus-staging', () => ({
  probeUnipusHomeworkPage: probe,
  stageUnipusHomework: stage
}))

let store: StudyNextStore
const status = readUnipusSessionStatus(null)

beforeEach(() => {
  store = new StudyNextStore(':memory:')
  handlers.clear()
  vi.clearAllMocks()
})
afterEach(() => store.close())

function install(targetStore: StudyNextStore = store) {
  const unipus = {
    getStatus: vi.fn(() => status),
    checkAuth: vi.fn(() => status),
    openLoginWindow: vi.fn(),
    completeWebLogin: vi.fn(() => ({ status, accountBound: false })),
    syncWithAuthCheck: vi.fn(() => status),
    cancel: vi.fn(() => status),
    logout: vi.fn(() => ({ status, clearedLocalData: false })),
    courseScoreOverview: vi.fn(() => ({ courseKey: 'unipus:course:42' })),
    assertHomeworkAccount: vi.fn(async () => undefined)
  }
  const chaoxing = {
    getStatus: vi.fn(() => ({ authState: 'logged_out' })),
    fetchCourseScoreOverview: vi.fn()
  }
  registerIpc({
    store: targetStore,
    sync: new SyncService(store),
    unipus,
    chaoxing,
    jwxt: {
      getSnapshot: vi.fn((stored?: JwxtSnapshot) => stored ?? targetStore.getJwxtSnapshot()),
      updateSettings: vi.fn((patch: Partial<AppSettings>) => targetStore.updateSettings(patch))
    },
    workspaces: {},
    scheduler: { getStartupCatchUpCount: () => 0, getNextReminderAt: () => null, refresh: vi.fn() },
    systemReminder: null,
    portal: {},
    isSwitchingAccount: () => false,
    isInstallingUpdate: () => false,
    getWindow: () => ({ isDestroyed: () => false, webContents: { id: 1 } }),
    notices: [],
    appInfo: {},
    onSettingsChanged: vi.fn()
  } as never)
  return { unipus, chaoxing }
}

async function invoke(channel: string, args: unknown[] = [], sender = 1): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`Missing IPC channel ${channel}`)
  return handler({ sender: { id: sender } }, ...args)
}

describe('Unipus IPC contract', () => {
  it('sends validated login results only to live app contents and exposes no inbound channel', () => {
    install()
    expect(handlers.has(IPC.unipusLoginDetected)).toBe(false)

    const send = vi.fn()
    const isDestroyed = vi.fn(() => false)
    const window = {
      isDestroyed: () => false,
      webContents: { isDestroyed, send }
    } as unknown as Electron.BrowserWindow
    const event: UnipusLoginDetectedEvent = {
      outcome: 'error',
      status,
      accountBound: status.accountBound,
      error: '无法确认 U校园登录'
    }
    const input = { ...event, status: { ...status, authorization: 'fixture.auth.signature' } }
    sendUnipusLoginDetected(null, event)
    sendUnipusLoginDetected(window, { ...event, status: { ...status, checkedAt: 'invalid' } })
    expect(send).not.toHaveBeenCalled()

    sendUnipusLoginDetected(window, input)
    expect(send).toHaveBeenCalledExactlyOnceWith('event:unipus-login-detected', event)
    const recovered: UnipusLoginDetectedEvent = {
      source: 'view',
      outcome: 'authenticated',
      accountBound: true,
      status: { ...status, authState: 'authenticated', accountBound: true }
    }
    sendUnipusLoginDetected(window, recovered)
    expect(send).toHaveBeenLastCalledWith('event:unipus-login-detected', recovered)

    isDestroyed.mockReturnValue(true)
    sendUnipusLoginDetected(window, event)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it.each([
    [IPC.unipusStatus, 'getStatus'],
    [IPC.unipusCheck, 'checkAuth'],
    [IPC.unipusOpenLogin, 'openLoginWindow'],
    [IPC.unipusCompleteWebLogin, 'completeWebLogin'],
    [IPC.unipusCancel, 'cancel']
  ] as const)('checks sender and rejects arguments for %s', async (channel, name) => {
    const { unipus } = install()
    await expect(invoke(channel, [], 2)).rejects.toThrow('请求来源无效')
    await expect(invoke(channel, ['unexpected'])).rejects.toThrow()
    expect(unipus[name]).not.toHaveBeenCalled()
    await invoke(channel)
    expect(unipus[name]).toHaveBeenCalledExactlyOnceWith()
  })

  it('preserves the busy error code for direct calls and over the Electron wire', async () => {
    const { unipus } = install()
    const message = '正在自动识别 U校园 登录，请稍后再试'
    unipus.completeWebLogin.mockImplementationOnce(() => {
      throw new UserFacingError('UNIPUS_BUSY', message)
    })

    const result = invoke(IPC.unipusCompleteWebLogin)
    const wireMessage = `[SN_ERR:UNIPUS_BUSY] ${message}`
    await expect(result).rejects.toMatchObject({ code: 'UNIPUS_BUSY', message: wireMessage })
    const error: unknown = await result.catch((reason: unknown) => reason)
    expect(error).toBeInstanceOf(UserFacingError)
    const wrapped = new Error(
      `Error invoking remote method 'unipus:complete-web-login': ${String(error)}`
    )
    for (const input of [error, wrapped]) {
      expect(hasIpcErrorCode(input, 'UNIPUS_BUSY')).toBe(true)
      expect(errorMessage(input)).toBe(message)
    }
  })

  it('validates sync, logout and course score inputs strictly', async () => {
    const { unipus } = install()
    await expect(invoke(IPC.unipusSync, [{ force: 'true' }])).rejects.toThrow()
    await expect(invoke(IPC.unipusSync, [{ reason: 'unexpected' }])).rejects.toThrow()
    await expect(invoke(IPC.unipusSync, [{ force: true }, 'extra'])).rejects.toThrow()
    await expect(invoke(IPC.unipusLogout, [{ clearLocalData: 1 }])).rejects.toThrow()
    await expect(invoke(IPC.unipusCourseScoreOverview, [null])).rejects.toThrow()
    expect(unipus.syncWithAuthCheck).not.toHaveBeenCalled()
    expect(unipus.logout).not.toHaveBeenCalled()
    expect(unipus.courseScoreOverview).not.toHaveBeenCalled()
    await invoke(IPC.unipusSync)
    await invoke(IPC.unipusSync, [{ force: true }])
    await invoke(IPC.unipusSync, [{ reason: 'auto' }])
    await invoke(IPC.unipusLogout, [{ clearLocalData: true }])
    await invoke(IPC.unipusCourseScoreOverview, ['course-id'])
    expect(unipus.syncWithAuthCheck.mock.calls).toEqual([
      [{ force: false }],
      [{ force: true }],
      [{ force: false, reason: 'auto' }]
    ])
    expect(unipus.logout).toHaveBeenCalledExactlyOnceWith({ clearLocalData: true })
    expect(unipus.courseScoreOverview).toHaveBeenCalledExactlyOnceWith('course-id')
  })

  it('includes Unipus in bootstrap, updates settings, and serves Unipus scores via the existing IPC', async () => {
    const { unipus, chaoxing } = install()
    const data = (await invoke(IPC.bootstrap)) as BootstrapData
    expect(data.unipus).toEqual(status)
    expect(data.scoreOverviews).toEqual({})
    expect(data.settings.unipusAutoSyncEnabled).toBe(false)
    expect(data.officialEntries).toContainEqual(
      expect.objectContaining({ id: 'entry-unipus-home' })
    )
    await expect(
      invoke(IPC.settingsUpdate, [{ unipusAutoSyncEnabled: true }])
    ).resolves.toMatchObject({ unipusAutoSyncEnabled: true })
    const { course } = store.upsertProviderCourse(
      { externalId: 'unipus:course:42', name: '测试课', teacher: '', sourceUrl: null },
      'unipus'
    )
    await expect(invoke(IPC.chaoxingCourseScoreOverview, [course.id])).resolves.toEqual({
      courseKey: 'unipus:course:42'
    })
    expect(chaoxing.fetchCourseScoreOverview).not.toHaveBeenCalled()
    expect(unipus.courseScoreOverview).toHaveBeenCalledWith(course.id)
  })

  it('preloads persisted score overviews for both sources keyed by local course ID', async () => {
    const { unipus, chaoxing } = install()
    const entries = (['unipus', 'chaoxing'] as const).map((source, index) => {
      const { course } = store.upsertProviderCourse(
        { externalId: `${source}:42`, name: '测试课', teacher: '', sourceUrl: null },
        source
      )
      store.upsertCourseScoreOverview(
        course.id,
        {
          courseKey: `${source}:42`,
          availability: 'ok',
          checkedAt: '2026-12-08T08:00:00.000Z',
          overallScore: 80 + index,
          maxScore: 100,
          progressPercent: null,
          weights: [],
          warnings: []
        },
        source
      )
      return [course.id, store.getCourseScoreOverview(course.id)]
    })
    const data = (await invoke(IPC.bootstrap)) as BootstrapData
    expect(data.scoreOverviews).toEqual(Object.fromEntries(entries))
    expect(unipus.courseScoreOverview).not.toHaveBeenCalled()
    expect(chaoxing.fetchCourseScoreOverview).not.toHaveBeenCalled()
  })

  it('dispatches Unipus homework calls by stored task source', async () => {
    const { unipus } = install()
    const input: TaskUpsertInput = {
      title: '作业',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2026-12-31',
      reminderOffsets: [],
      sourceUrl: 'https://uai.unipus.cn/app/homework/my-homework/do/42'
    }
    const task = store.upsertImportedTask(input, {
      externalId: 'unipus:uai:work:42',
      source: 'unipus'
    }).task
    const request: HomeworkStageRequest = {
      taskId: task.id,
      autoSaveCloudDraft: false,
      answers: [{ questionKey: 'draft', contentMarkdown: '正文', writeMode: 'replace' }]
    }
    probe.mockResolvedValue({ taskId: task.id })
    stage.mockResolvedValue({ status: 'staged' })
    await expect(invoke(IPC.homeworkProbePage, [task.id])).resolves.toEqual({ taskId: task.id })
    await expect(invoke(IPC.homeworkStageToPortal, [request])).resolves.toEqual({
      status: 'staged'
    })
    const deps = probe.mock.calls[0]?.[0] as { verifyAccount: () => Promise<void> }
    expect(probe).toHaveBeenCalledWith(deps, task)
    expect(stage).toHaveBeenCalledWith(deps, task, request, expect.any(Function))
    await deps.verifyAccount()
    expect(unipus.assertHomeworkAccount).toHaveBeenCalledOnce()
  })

  it('blocks writing operations in a read-only workspace', async () => {
    const { unipus } = install({ readOnly: true } as StudyNextStore)
    await expect(invoke(IPC.unipusOpenLogin)).rejects.toMatchObject({ code: 'WORKSPACE_READ_ONLY' })
    await expect(invoke(IPC.unipusCompleteWebLogin)).rejects.toMatchObject({
      code: 'WORKSPACE_READ_ONLY'
    })
    await expect(invoke(IPC.unipusSync)).rejects.toMatchObject({ code: 'WORKSPACE_READ_ONLY' })
    expect(unipus.openLoginWindow).not.toHaveBeenCalled()
    await expect(invoke(IPC.unipusStatus)).resolves.toEqual(status)
  })
})
