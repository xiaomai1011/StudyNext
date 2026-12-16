import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExternalPlatformPortal } from '../../src/main/integrations/external/portal'
import { ExternalConnectorManager } from '../../src/main/integrations/external/service'
import type {
  ExternalHttpInit,
  ExternalHttpResponse
} from '../../src/main/integrations/external/types'
import { StudyNextStore } from '../../src/main/storage/store'
import type {
  ExternalConnectorId,
  ExternalConnectorProgressEvent,
  ExternalConnectorSnapshot
} from '../../src/shared/platform-connector'

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`stub:${plain}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^stub:/, '')
  },
  BrowserWindow: class {},
  net: { request: vi.fn() },
  session: { fromPartition: vi.fn() }
}))

const NOW = '2026-12-01T08:00:00.000Z'

type RouteHandler = (
  id: ExternalConnectorId,
  url: string,
  init?: ExternalHttpInit
) => ExternalHttpResponse

const okJson = (url: string, body: unknown, status = 200): ExternalHttpResponse => ({
  url,
  status,
  contentType: 'application/json',
  text: JSON.stringify(body)
})

const okText = (url: string, text: string, contentType: string): ExternalHttpResponse => ({
  url,
  status: 200,
  contentType,
  text
})

const cleanup: Array<() => void> = []

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose()
})

function openStore(readOnly = false): StudyNextStore {
  const store = new StudyNextStore(':memory:', { readOnly })
  cleanup.push(() => {
    if (store.db.isOpen) store.close()
  })
  return store
}

function portalMock(handler: RouteHandler) {
  return {
    openLogin: vi.fn(async (_id: ExternalConnectorId) => {}),
    closeLogin: vi.fn((_id: ExternalConnectorId) => {}),
    fetchInSession: vi.fn(async (id: ExternalConnectorId, url: string, init?: ExternalHttpInit) =>
      handler(id, url, init)
    ),
    captureActivePageHtml: vi.fn(async (_id: ExternalConnectorId) => ({
      url: 'https://canvas.example.edu/courses',
      html: '<html><body></body></html>'
    })),
    clearSession: vi.fn(async (_id: ExternalConnectorId) => {}),
    suspend: vi.fn(),
    resume: vi.fn()
  }
}

function fixture(handler: RouteHandler, store = openStore()) {
  const portal = portalMock(handler)
  const onFocusMainWindow = vi.fn()
  const onDataSynced = vi.fn()
  const onUpdated = vi.fn<(snapshots: ExternalConnectorSnapshot[]) => void>()
  const progress: ExternalConnectorProgressEvent[] = []
  const manager = new ExternalConnectorManager({
    store,
    portal: portal as unknown as ExternalPlatformPortal,
    onFocusMainWindow,
    onDataSynced,
    onUpdated,
    onProgress: (event) => progress.push(event),
    loginSettleMs: 0,
    now: () => NOW,
    delayMs: 0
  })
  return { store, portal, manager, onFocusMainWindow, onDataSynced, onUpdated, progress }
}

function snapshotOf(manager: ExternalConnectorManager, id: ExternalConnectorId) {
  const snapshot = manager.listSnapshots().find((item) => item.id === id)
  expect(snapshot).toBeDefined()
  return snapshot as ExternalConnectorSnapshot
}

const canvasRoute: RouteHandler = (_id, url, init) => {
  expect(init?.headers?.Authorization).toBe('Bearer canvas-secret-token-123')
  if (url.includes('/api/v1/users/self')) return okJson(url, { id: 7, name: 'Canvas 同学' })
  if (url.includes('/api/v1/courses') && url.includes('/assignments'))
    return okJson(url, [
      {
        id: 501,
        name: '矩阵作业',
        due_at: '2026-12-08T12:00:00Z',
        submission: { workflow_state: 'unsubmitted' }
      }
    ])
  if (url.includes('/api/v1/courses'))
    return okJson(url, [
      { id: 42, name: '线性代数', course_code: 'MATH101', workflow_state: 'available' }
    ])
  if (url.includes('/api/v1/announcements')) return okJson(url, [])
  if (url.includes('/api/v1/calendar_events')) return okJson(url, [])
  return okJson(url, {}, 404)
}

describe('ExternalConnectorManager', () => {
  it('auto-detects web login, probes positively, closes window, focuses main window and syncs once', async () => {
    const handler: RouteHandler = (_id, url) => {
      if (url.endsWith('/v2/api/web/userinfo')) return okJson(url, { data: { userName: '张同学' } })
      if (url.includes('/v2/api/web/courses/list'))
        return okJson(url, {
          data: {
            list: [
              {
                classroom_id: 'c1',
                course_id: 'course-1',
                name: '高等数学',
                teacher_name: '李老师'
              }
            ]
          }
        })
      if (url.includes('/v2/api/web/logs/learn/'))
        return okJson(url, {
          data: {
            logs: [
              {
                id: 'log-1',
                type: 'homework',
                title: '第一章作业',
                deadline: '2026-12-05T00:00:00Z'
              }
            ]
          }
        })
      return okJson(url, {}, 404)
    }
    const { manager, portal, store, onFocusMainWindow, onDataSynced, progress } = fixture(handler)
    await manager.configure('yuketang', { presetId: 'standard' })
    await manager.openLogin('yuketang')
    expect(portal.openLogin).toHaveBeenCalledWith('yuketang')
    portal.closeLogin.mockClear()

    await manager.handleCandidateLogin('yuketang')

    expect(portal.closeLogin).toHaveBeenCalledWith('yuketang')
    expect(onFocusMainWindow).toHaveBeenCalledTimes(1)
    const snapshot = snapshotOf(manager, 'yuketang')
    expect(snapshot.authState).toBe('authenticated')
    expect(snapshot.syncState).toBe('success')
    expect(snapshot.accountLabel).toBe('张同学')
    expect(snapshot.syncedCourses).toBe(1)
    expect(snapshot.syncedTasks).toBe(1)
    const tasks = store.listTasks().filter((task) => task.source === 'yuketang')
    expect(tasks.map((task) => task.title)).toEqual(['第一章作业'])
    expect(onDataSynced).toHaveBeenCalled()
    expect(progress.length).toBeGreaterThan(0)
  })

  it('never closes the window or syncs when the positive probe reports an expired session', async () => {
    let authorized = false
    const handler: RouteHandler = (_id, url) => {
      if (url.endsWith('/v2/api/web/userinfo')) {
        if (!authorized)
          return { url, status: 401, contentType: 'application/json', text: '{"errcode":401}' }
        return okJson(url, { data: { userName: '李同学' } })
      }
      if (url.includes('/v2/api/web/courses/list')) return okJson(url, { data: { list: [] } })
      return okJson(url, {}, 404)
    }
    const { manager, portal, store, onFocusMainWindow } = fixture(handler)
    await manager.configure('yuketang', { presetId: 'standard' })
    await manager.openLogin('yuketang')
    portal.closeLogin.mockClear()

    await manager.handleCandidateLogin('yuketang')

    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(store.listTasks()).toHaveLength(0)
    const waiting = snapshotOf(manager, 'yuketang')
    expect(waiting.authState).toBe('expired')
    expect(waiting.syncState).not.toBe('syncing')
    expect(waiting.message).toContain('请继续在登录窗完成雨课堂登录验证')

    authorized = true
    await manager.handleCandidateLogin('yuketang')
    expect(portal.closeLogin).toHaveBeenCalledWith('yuketang')
    expect(onFocusMainWindow).toHaveBeenCalledTimes(1)
    expect(snapshotOf(manager, 'yuketang').authState).toBe('authenticated')
  })

  it('treats a default-domain web login as configured even when baseUrl is empty', async () => {
    const handler: RouteHandler = (_id, url) => {
      if (url.endsWith('/home.htm')) return okJson(url, { nickName: '慕课同学' })
      if (url.includes('/web/j/courseBean.getMyLearnedCoursePanelList.rpc'))
        return okJson(url, { list: [] })
      return okJson(url, {}, 404)
    }
    const { manager, store, portal } = fixture(handler)
    const before = snapshotOf(manager, 'mooc')
    expect(before.baseUrl).toBe('')
    expect(before.configured).toBe(false)

    await manager.openLogin('mooc')
    await manager.handleCandidateLogin('mooc')

    const snapshot = snapshotOf(manager, 'mooc')
    expect(portal.openLogin).toHaveBeenCalledWith('mooc')
    expect(snapshot.baseUrl).toBe('')
    expect(snapshot.authState).toBe('authenticated')
    expect(snapshot.configured).toBe(true)
    expect(snapshot.syncState).toBe('success')
    expect(snapshot.accountLabel).toBe('慕课同学')
    expect(store.getExternalConnectorState('mooc').baseUrl).toBe('')
  })

  it('returns configured to false after logout when no custom baseUrl or token is stored', async () => {
    const handler: RouteHandler = (_id, url) => {
      if (url.endsWith('/home.htm')) return okJson(url, { nickName: '慕课同学' })
      if (url.includes('/web/j/courseBean.getMyLearnedCoursePanelList.rpc'))
        return okJson(url, { list: [] })
      return okJson(url, {}, 404)
    }
    const { manager } = fixture(handler)
    await manager.openLogin('mooc')
    await manager.handleCandidateLogin('mooc')
    expect(snapshotOf(manager, 'mooc').configured).toBe(true)

    const snapshot = await manager.logout('mooc')

    expect(snapshot.baseUrl).toBe('')
    expect(snapshot.hasApiToken).toBe(false)
    expect(snapshot.authState).toBe('unconfigured')
    expect(snapshot.configured).toBe(false)
  })

  it('verifies and performs the first sync after configuring a Canvas personal access token without storing plaintext', async () => {
    const { manager, store, portal } = fixture(canvasRoute)
    const snapshot = await manager.configure('canvas', {
      baseUrl: 'https://canvas.example.edu',
      apiToken: 'canvas-secret-token-123',
      autoSyncEnabled: true
    })

    expect(snapshot.hasApiToken).toBe(true)
    expect(snapshot.authState).toBe('authenticated')
    expect(snapshot.syncState).toBe('success')
    expect(snapshot.accountLabel).toBe('Canvas 同学')
    expect(snapshot.syncedCourses).toBe(1)
    expect(snapshot.syncedTasks).toBe(1)
    expect(portal.fetchInSession).toHaveBeenCalled()
    const task = store.listTasks().find((item) => item.source === 'canvas')
    expect(task?.title).toBe('矩阵作业')
    const stored = store.getExternalConnectorState('canvas')
    expect(stored.encryptedApiToken?.startsWith('enc:v1:')).toBe(true)
    const raw = store.getMeta('external_connector:canvas')
    expect(raw).toBeTruthy()
    expect(raw).not.toContain('canvas-secret-token-123')
    expect(raw).toContain('enc:v1:')
  })

  it('verifies and pulls tasks after configuring an online .ics subscription URL', async () => {
    const feed = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ics-event-1',
      'DTSTAMP:20261201T000000Z',
      'DTSTART:20261210T090000Z',
      'SUMMARY:期末考试',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n')
    const handler: RouteHandler = (_id, url) => {
      if (url === 'https://calendar.example.edu/feed.ics')
        return okText(url, feed, 'text/calendar; charset=utf-8')
      return okText(url, 'not found', 'text/plain')
    }
    const { manager, store, portal } = fixture(handler)
    const snapshot = await manager.configure('ics_subscription', {
      baseUrl: 'https://calendar.example.edu/feed.ics',
      autoSyncEnabled: true
    })

    expect(snapshot.authState).toBe('authenticated')
    expect(snapshot.syncState).toBe('success')
    expect(snapshot.syncedTasks).toBe(1)
    expect(portal.fetchInSession).toHaveBeenCalled()
    const task = store.listTasks().find((item) => item.source === 'ics_subscription')
    expect(task?.title).toBe('期末考试')
    expect(task?.kind).toBe('exam')
  })

  it('logout with clearLocalData clears the isolated session, encrypted token and only that platform data', async () => {
    const store = openStore()
    store.upsertProviderCourse(
      { externalId: 'cx-course', name: '学习通课程', teacher: '王老师', sourceUrl: null },
      'chaoxing'
    )
    store.upsertProviderCourse(
      { externalId: 'up-course', name: 'U校园课程', teacher: '李老师', sourceUrl: null },
      'unipus'
    )
    store.createTask(
      {
        title: '学习通作业',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-12-09T00:00:00.000Z',
        reminderOffsets: []
      },
      { source: 'chaoxing', externalId: 'cx-task' }
    )
    store.createTask(
      {
        title: 'U校园作业',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-12-09T00:00:00.000Z',
        reminderOffsets: []
      },
      { source: 'unipus', externalId: 'up-task' }
    )
    const { manager, portal } = fixture(canvasRoute, store)
    await manager.configure('canvas', {
      baseUrl: 'https://canvas.example.edu',
      apiToken: 'canvas-secret-token-123'
    })
    expect(store.listTasks().some((item) => item.source === 'canvas')).toBe(true)
    portal.closeLogin.mockClear()
    portal.clearSession.mockClear()

    const snapshot = await manager.logout('canvas', { clearLocalData: true })

    expect(portal.closeLogin).toHaveBeenCalledWith('canvas')
    expect(portal.clearSession).toHaveBeenCalledWith('canvas')
    expect(snapshot.hasApiToken).toBe(false)
    expect(snapshot.authState).toBe('logged_out')
    expect(snapshot.syncState).toBe('idle')
    expect(snapshot.syncedCourses).toBe(0)
    expect(snapshot.syncedTasks).toBe(0)
    const stored = store.getExternalConnectorState('canvas')
    expect(stored.encryptedApiToken).toBeNull()
    const taskSources = store.listTasks().map((item) => item.source)
    expect(taskSources).toContain('chaoxing')
    expect(taskSources).toContain('unipus')
    expect(taskSources).not.toContain('canvas')
    const courseSources = store.listCourses().map((item) => item.source)
    expect(courseSources).toContain('chaoxing')
    expect(courseSources).toContain('unipus')
    expect(courseSources).not.toContain('canvas')
  })

  it('exportSkeleton strips the configured host and account label and returns a zero-PII report', async () => {
    const { manager, portal } = fixture(canvasRoute)
    await manager.configure('canvas', {
      baseUrl: 'https://canvas.example.edu',
      apiToken: 'canvas-secret-token-123'
    })
    portal.captureActivePageHtml.mockResolvedValue({
      url: 'https://canvas.example.edu/courses',
      html: [
        '<html><head><title>Canvas 同学 的课程 - canvas.example.edu</title></head>',
        '<body><div class="profile">Canvas 同学</div>',
        '<p>来源主机 canvas.example.edu</p>',
        '<input type="password" value="secret-password" /></body></html>'
      ].join('')
    })

    const report = await manager.exportSkeleton('canvas')

    expect(report.schemaVersion).toBe(1)
    expect(report.pagePath).toBe('/courses')
    const serialized = JSON.stringify(report)
    expect(serialized).not.toContain('canvas.example.edu')
    expect(serialized).not.toContain('Canvas 同学')
    expect(report.pageTitleRedacted).not.toContain('Canvas 同学')
    const markdown = report.issueMarkdown
    expect(markdown).not.toContain('canvas.example.edu')
    expect(markdown).not.toContain('Canvas 同学')
    await expect(manager.exportSkeleton('ics_subscription')).rejects.toThrow('不支持导出脱敏骨架')
  })

  it('lists snapshots safely in read-only workspaces and normalizes crashed syncing state', () => {
    const readOnly = openStore(true)
    const readOnlyManager = new ExternalConnectorManager({
      store: readOnly,
      portal: portalMock(canvasRoute) as unknown as ExternalPlatformPortal
    })
    expect(readOnlyManager.listSnapshots()).toHaveLength(5)
    expect(readOnlyManager.listSnapshots().every((item) => item.syncState === 'idle')).toBe(true)

    const store = openStore()
    store.saveExternalConnectorState('mooc', {
      baseUrl: 'https://www.icourse163.org',
      syncState: 'syncing'
    })
    const manager = new ExternalConnectorManager({
      store,
      portal: portalMock(canvasRoute) as unknown as ExternalPlatformPortal
    })
    const snapshot = snapshotOf(manager, 'mooc')
    expect(snapshot.syncState).toBe('failure')
    expect(snapshot.message).toBe('上次同步已中断。')
  })
})
