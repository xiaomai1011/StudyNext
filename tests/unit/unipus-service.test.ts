import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '@shared/constants'
import type { UnipusLoginDetectedEvent } from '@shared/types'
import { UnipusClient, type UnipusFetch } from '../../src/main/integrations/unipus/client'
import { UnipusSessionService } from '../../src/main/integrations/unipus/service'
import type {
  UnipusAuthContext,
  UnipusCourseContentObservation
} from '../../src/main/integrations/unipus/types'
import { parseUnipusCookieAuth } from '../../src/main/portal/unipus-auth'
import type { UnipusRestoreResult } from '../../src/main/portal/unipus-portal'
import { StudyNextStore } from '../../src/main/storage/store'

const auth: UnipusAuthContext = {
  authorization: 'fixture.auth.signature',
  openId: 'fixture-unipus-person',
  schoolId: '32',
  displayName: '测试姓名',
  schoolName: '测试院校',
  jwtExpire: null
}
const checkedAt = '2026-12-08T08:00:00.000Z'
const loginAt = Date.parse(checkedAt)
const initialRt = 'fixture-original-rt'
const rotatedRt = 'fixture-rotated-rt'
const refreshPath = '/sso/4.0/sso/refresh_jwt'

function fixtureJwt(expires: number, sub = auth.openId): string {
  const claims = Buffer.from(JSON.stringify({ sub, exp: expires / 1000 })).toString('base64url')
  return `eyJhbGciOiJIUzI1NiJ9.${claims}.fixture-signature`
}

function expectNoStoredCredentials(...secrets: string[]): void {
  const metadata = JSON.stringify(store.db.prepare('SELECT * FROM app_meta').all())
  for (const secret of secrets) expect(metadata).not.toContain(secret)
  expect(metadata).not.toMatch(/"jwt"|"rt"|refreshToken|Authorization|Cookie/)
}
const resourceId = 'course-v3:Unipus+xsldxyyzhdxjc1+20260506'
const courseInstanceId = 'course-v3:fixture+xsldxyyzhdxjc1+20260506'
const continueUrl = `/_explorationpc_default/pc.html?cid=42&appid=116#/${resourceId}/courseware/u5/u5g565`
const resourcePage = 'https://uai.unipus.cn/app/cmgt/resource-detail/book'
const ipublishBase =
  'https://ucontent.unipus.cn/_ipublishpc_default/pc.html?cid=9&theme=3264FA&source=cloud&courseResourceId=book'
const legacyBase = 'https://ucontent.unipus.cn/_explorationpc_default/pc.html?cid=9&appid=116'
const observedOutline = {
  kind: 'outline',
  courseInstanceId,
  courseResourceId: 'book',
  payload: {
    code: 0,
    course: {
      units: [
        {
          id: 'u5',
          title: 'Unit 5',
          nodes: [
            {
              id: 'u5g1',
              title: 'Part I Lead-in',
              groups: [
                { id: 'u5g2', title: 'Global reading', tab_type: 'text' },
                { id: 'u5g3', title: 'Part III Writing', tab_type: 'writing' }
              ]
            }
          ]
        }
      ]
    },
    ignored: 'fixture-unrelated-response-data'
  }
} satisfies UnipusCourseContentObservation
const observedProgress = {
  kind: 'unit_progress',
  courseInstanceId,
  courseResourceId: 'book',
  openId: auth.openId,
  unitId: 'u5',
  payload: {
    code: 0,
    rt: {
      leafs: {
        u5g2: { state: { pass: 0, pass2: 1 }, strategies: { required: true } },
        u5g3: { state: { pass: 0, pass2: 0 }, strategies: { required: false } }
      }
    }
  }
} satisfies UnipusCourseContentObservation
let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})
afterEach(() => {
  store.close()
  vi.useRealTimers()
})

function payload(url: string, init: RequestInit): unknown {
  const path = new URL(url).pathname
  switch (path) {
    case '/api/portal_api/modules/platform':
      return { modules: [{ code: 'UCAMPUS' }] }
    case '/api/cmgt/course/getCourseListByStudent':
      return {
        courseList: [
          {
            id: 12,
            schCourseId: 42,
            classId: 9,
            name: '测试课程',
            courseResourceList: [
              {
                id: 'book',
                resourceId,
                instanceId: courseInstanceId,
                strategyId: 'strategy',
                finishPointNum: 1,
                totalPointNum: 9
              }
            ]
          }
        ]
      }
    case '/api/tla/courseStudy/courseDetail':
      return {
        continueStudyData: { courseId: 12, groupId: 'u5g565', path: 'u5/u5g565', url: continueUrl }
      }
    case '/api/tla/courseStudyStrategy/detail':
      return {
        courseUnitStrategyList: [
          { unitId: 'u5', unitName: '第五单元', requiredTask: ['u5g1', 'u5g2'] }
        ]
      }
    case '/api/lsa-sc/student/score/user-score':
      return { templateScoreList: [{ name: '总分', score: 90 }] }
    case '/api/cmgt/course/external-file/user/classCourseFile':
      return [{ id: 22, fileName: '讲义' }]
    case '/api/hwucs/student/work/list': {
      const input = JSON.parse(String(init.body)) as { status: number }
      return {
        total: input.status === 0 ? 2 : 0,
        dataList:
          input.status === 0
            ? [
                { id: 'unmatched', name: '其他班作业', courseId: 12, teacherName: '其他班教师' },
                {
                  id: 'homework',
                  name: '测试作业',
                  courseId: 42,
                  teacherName: ' 测试教师 ',
                  endTime: '2026-12-20'
                }
              ]
            : null
      }
    }
    case '/api/portal/v1/homework/student-aggregation':
      return { homework: { items: [] } }
    case '/api/portal/v1/exam/student-exams':
      return { items: [{ id: 1, name: '考试' }] }
    case '/api/nca/notification/searchMessageList':
      return [{ messageId: 1, name: '通知', createdTime: checkedAt }]
    default:
      throw new Error('Unexpected endpoint')
  }
}

function setup(
  override?: (url: string, init: RequestInit) => Response | null | Promise<Response | null>
) {
  const fetch = vi.fn<UnipusFetch>(async (url, init) => {
    const response = await override?.(url, init)
    if (response) return response
    const { hostname } = new URL(url)
    if (hostname === 'ucontent.unipus.cn') return new Response(null, { status: 404 })
    const key = hostname === 'uai.unipus.cn' ? 'value' : 'data'
    return Response.json({ code: 1, msg: 'SUCCESS', success: true, [key]: payload(url, init) })
  })
  const portal = {
    openUnipusLoginWindow: vi.fn(async () => undefined),
    readUnipusAuthContext: vi.fn(
      async (
        target: 'view' | 'login',
        _schoolId?: string | null
      ): Promise<UnipusAuthContext | null> => (target === 'login' ? auth : null)
    ),
    readUnipusCookieAuth: vi
      .fn<(schoolId: string | null) => Promise<UnipusAuthContext | null>>()
      .mockResolvedValue(null),
    restoreUnipusSessionViaPortal: vi
      .fn<(schoolId: string | null, signal?: AbortSignal) => Promise<UnipusRestoreResult>>()
      .mockResolvedValue({ status: 'interactive' }),
    syncUnipusJwtCookie: vi
      .fn<(jwt: string, jwtExpire: number | null) => Promise<void>>()
      .mockResolvedValue(undefined),
    closeUnipusLoginWindow: vi.fn(),
    canClearUnipusSession: () => ({ ok: true, reason: null }),
    clearUnipusSession: vi.fn(async () => undefined)
  }
  const onDataUpdated = vi.fn()
  const onProgress = vi.fn()
  const onLoginDetected = vi.fn<(event: UnipusLoginDetectedEvent) => void>()
  const service = new UnipusSessionService({
    store,
    portal,
    client: new UnipusClient(fetch),
    onDataUpdated,
    onProgress,
    onLoginDetected
  })
  return { fetch, service, portal, onDataUpdated, onProgress, onLoginDetected }
}

describe('UnipusSessionService', () => {
  it('completes an automatically detected login once, including the initial sync', async () => {
    let unblock = (): void => {}
    const blocking = new Promise<null>((resolve) => {
      unblock = () => resolve(null)
    })
    const { service, fetch, portal, onLoginDetected } = setup((url) =>
      url.includes('/getCourseListByStudent') ? blocking : null
    )
    const complete = vi.spyOn(service, 'completeWebLogin')

    const detection = service.handleAutoLoginDetected()
    await service.handleAutoLoginDetected()
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/getCourseListByStudent'),
        expect.anything()
      )
    )
    await service.handleAutoLoginDetected()
    expect(complete).toHaveBeenCalledOnce()
    expect(portal.closeUnipusLoginWindow).toHaveBeenCalledOnce()
    expect(onLoginDetected).not.toHaveBeenCalled()
    unblock()
    await detection

    expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith({
      outcome: 'authenticated',
      status: expect.objectContaining({
        authState: 'authenticated',
        syncState: 'success',
        syncedCourses: 1
      }),
      accountBound: true
    })
    expect(JSON.stringify(onLoginDetected.mock.calls)).not.toContain(auth.authorization)
  })

  it('leaves automatic detection available after a running session check', async () => {
    const { service, portal, onLoginDetected } = setup()
    const pendingCheck = service.checkAuth()
    expect(service.canHandleAutoLogin()).toBe(false)
    await service.handleAutoLoginDetected()
    expect(portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(onLoginDetected).not.toHaveBeenCalled()

    await pendingCheck
    expect(service.canHandleAutoLogin()).toBe(true)
    await service.handleAutoLoginDetected()
    expect(onLoginDetected).toHaveBeenCalledOnce()
  })

  it('reports a workspace mismatch without syncing or replacing the previous account data', async () => {
    await setup().service.completeWebLogin()
    const previous = {
      binding: store.getMeta('unipus_bound_openid'),
      courses: store.listCourses(),
      tasks: store.listTasks()
    }
    const { service, fetch, portal, onLoginDetected } = setup()
    portal.readUnipusAuthContext.mockResolvedValue({ ...auth, openId: 'fixture-different-account' })

    await service.handleAutoLoginDetected()

    expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith({
      outcome: 'error',
      status: expect.objectContaining({ authState: 'expired', accountBound: true }),
      accountBound: true,
      error: expect.stringContaining('当前工作区已绑定另一 U校园账号')
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(portal.closeUnipusLoginWindow).toHaveBeenCalledOnce()
    expect(store.getMeta('unipus_bound_openid')).toBe(previous.binding)
    expect(store.listCourses()).toEqual(previous.courses)
    expect(store.listTasks()).toEqual(previous.tasks)
  })

  it('leaves manual completion available after a recoverable auto-login failure', async () => {
    const { service, fetch, portal, onLoginDetected } = setup()
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }))
    await service.handleAutoLoginDetected()

    expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith({
      outcome: 'error',
      status: expect.objectContaining({ authState: 'logged_out', accountBound: false }),
      accountBound: false,
      error: expect.stringContaining('HTTP 503')
    })
    expect(portal.closeUnipusLoginWindow).not.toHaveBeenCalled()
    expect(service.canHandleAutoLogin()).toBe(true)
    await expect(service.completeWebLogin()).resolves.toMatchObject({
      accountBound: true,
      status: { authState: 'authenticated', syncState: 'success' }
    })
    expect(onLoginDetected).toHaveBeenCalledOnce()
  })

  it('does not report a fresh login when a previously authenticated session loses its login-page snapshot', async () => {
    const { service, portal, onLoginDetected } = setup()
    await service.completeWebLogin()
    portal.readUnipusAuthContext.mockResolvedValueOnce(null)

    await service.handleAutoLoginDetected()

    expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith({
      outcome: 'error',
      status: expect.objectContaining({ authState: 'authenticated' }),
      accountBound: true,
      error: expect.stringContaining('请在官方页面完成 U校园登录')
    })
  })

  it('binds only a hash and commits all parsed data using HTTPS without opening pages or entering homework', async () => {
    const { service, fetch, portal, onDataUpdated } = setup()
    await service.openLoginWindow()
    expect(portal.openUnipusLoginWindow).toHaveBeenCalledOnce()
    const login = await service.completeWebLogin()
    expect(login).toMatchObject({
      accountBound: true,
      status: {
        authState: 'authenticated',
        syncState: 'success',
        lastCompleteSyncAt: expect.any(String),
        syncedCourses: 1,
        syncedTasks: 2,
        syncedChapters: 1,
        syncedExams: 1,
        syncedNotices: 1,
        syncedMaterials: 1
      }
    })
    const [course] = store.listCourses()
    expect(course).toMatchObject({ source: 'unipus', teacher: '测试教师' })
    expect(course?.learningProgress).toEqual({
      finishedPoints: 1,
      totalPoints: 9,
      continueStudyUrl: null,
      courseInstanceId,
      courseResourceInstances: { book: courseInstanceId }
    })
    expect(
      store.listTasks().find((task) => task.externalId === 'unipus:uai:work:homework')
    ).toMatchObject({
      courseId: course?.id,
      source: 'unipus',
      fieldSources: { title: 'unipus' }
    })
    expect(store.listChapters()[0]).toMatchObject({
      learningStrategy: { requirement: 'required', requiredTaskCount: 2, electiveTaskCount: null },
      source: 'unipus',
      sourceUrl: resourcePage
    })
    expect(store.listStudyPoints()).toEqual([])
    expect(service.courseScoreOverview(course?.id ?? '')).toMatchObject({ overallScore: 90 })
    expect(onDataUpdated).toHaveBeenCalledWith(expect.objectContaining({ phase: 'tasks' }))
    expect(store.getMeta('unipus_bound_openid')).toBe(
      createHash('sha256').update(auth.openId).digest('hex')
    )
    const saved = JSON.stringify(store.db.prepare('SELECT * FROM app_meta').all())
    expect(JSON.parse(store.getMeta('unipus_session_status') ?? '{}')).toMatchObject({
      schoolId: '32'
    })
    for (const value of [auth.openId, auth.authorization, auth.displayName, auth.schoolName]) {
      if (value) expect(saved).not.toContain(value)
    }
    expect(fetch.mock.calls.map(([url]) => url).join('\n')).not.toMatch(/\/work\/enter|kick-v2/)
    const detail = fetch.mock.calls.find(([url]) => url.includes('courseStudy/courseDetail'))
    expect(JSON.parse(String(detail?.[1].body))).toMatchObject({ resourceId, courseInstanceId })
    expect(portal.openUnipusLoginWindow).toHaveBeenCalledOnce()
    expect(portal.readUnipusAuthContext).toHaveBeenCalledTimes(2)
    expect(setup().service.getStatus()).toMatchObject({
      authState: 'unknown',
      accountBound: true,
      displayName: null
    })
  })

  it.each([401, 403, 500])(
    'keeps the verified session and strategy chapters on UCONTENT HTTP %s',
    async (status) => {
      const { service, fetch } = setup((url) =>
        new URL(url).hostname === 'ucontent.unipus.cn' ? new Response(null, { status }) : null
      )
      await expect(service.completeWebLogin()).resolves.toMatchObject({
        status: {
          authState: 'authenticated',
          syncState: 'success',
          failedSections: 0,
          warnings: []
        }
      })
      expect(
        fetch.mock.calls.filter(([url]) => new URL(url).hostname === 'ucontent.unipus.cn')
      ).toHaveLength(2)
      expect(store.listChapters()).toMatchObject([{ learningStrategy: { requiredTaskCount: 2 } }])
      expect(store.listStudyPoints()).toEqual([])
    }
  )

  it('treats a courseware deadline as an optional miss', async () => {
    const nativeTimeout = AbortSignal.timeout
    const timeout = vi
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation((milliseconds) =>
        nativeTimeout(milliseconds === 15_000 ? milliseconds : 1)
      )
    try {
      const { service } = setup((url, { signal }) =>
        new URL(url).hostname === 'ucontent.unipus.cn'
          ? new Promise((_resolve, reject) => {
              signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
            })
          : null
      )
      await expect(service.completeWebLogin()).resolves.toMatchObject({
        status: {
          authState: 'authenticated',
          syncState: 'success',
          failedSections: 0,
          warnings: []
        }
      })
    } finally {
      timeout.mockRestore()
    }
  })

  it('refreshes the same courseware chapter and keeps measured data if HTTP returns only an outline or strategy', async () => {
    let outcome: 'ok' | 'outline_only' | 'missing' = 'ok'
    const { service, fetch } = setup((url) => {
      const { hostname, pathname } = new URL(url)
      if (hostname !== 'ucontent.unipus.cn') return null
      if (outcome === 'missing') return new Response(null, { status: 403 })
      if (pathname.includes('/course_progress/')) {
        return outcome === 'ok'
          ? Response.json({ code: 0, data: { u5g1: { pass: 1 }, u5g2: { pass: 0 } } })
          : new Response(null, { status: 500 })
      }
      return Response.json({
        code: 0,
        course: JSON.stringify({
          units: [
            {
              id: 'u5',
              title: 'Unit 5',
              nodes: [
                { id: 'u5g1', title: 'Global reading', tab_type: 'text' },
                { id: 'u5g2', title: 'Part III Writing', tab_type: 'writing' }
              ]
            }
          ]
        })
      })
    })
    await expect(service.completeWebLogin()).resolves.toMatchObject({ status: { warnings: [] } })
    const courseware = resourcePage
    const [chapter] = store.listChapters()
    expect(chapter).toMatchObject({
      title: 'Unit 5',
      progress: 50,
      sourceUrl: courseware,
      learningStrategy: { requiredTaskCount: 2 },
      sections: [
        {
          title: 'Global reading',
          completed: true,
          kind: 'reading',
          sourceUrl: courseware
        },
        {
          title: 'Part III Writing',
          completed: false,
          kind: 'assignment',
          sourceUrl: courseware
        }
      ]
    })
    const points = store.listStudyPoints()
    expect(points).toMatchObject([
      { title: 'Global reading', kind: 'reading', status: 'done' },
      { title: 'Part III Writing', kind: 'assignment', status: 'todo' }
    ])
    const contentUrls = fetch.mock.calls
      .filter(([url]) => new URL(url).hostname === 'ucontent.unipus.cn')
      .map(([url]) => url)
    expect(contentUrls).toEqual([
      `https://ucontent.unipus.cn/course/api/course/${encodeURIComponent(courseInstanceId)}/default`,
      `https://ucontent.unipus.cn/course/api/v2/course_progress/${encodeURIComponent(courseInstanceId)}/${auth.openId}/default/`
    ])
    await service.syncWithAuthCheck({ force: true })
    expect(store.listStudyPoints().map((point) => point.id)).toEqual(
      points.map((point) => point.id)
    )
    outcome = 'outline_only'
    await expect(service.syncWithAuthCheck({ force: true })).resolves.toMatchObject({
      syncState: 'success',
      warnings: []
    })
    expect(store.listChapters()).toMatchObject([
      {
        id: chapter?.id,
        sourceUrl: courseware,
        sections: [{ completed: true }, { completed: false }],
        progress: 50
      }
    ])
    const lastPoints = store.listStudyPoints()
    outcome = 'missing'
    await service.syncWithAuthCheck({ force: true })
    expect(store.listChapters()).toMatchObject([
      { id: chapter?.id, sourceUrl: courseware, sections: chapter?.sections, progress: 50 }
    ])
    expect(store.listStudyPoints()).toEqual(lastPoints)
  })

  it.each(['valid', 'class mismatch', 'instance mismatch', 'invalid callback'])(
    'uses a courseware-root launch for V3 units only when validated: %s',
    async (scenario) => {
      const base =
        scenario === 'class mismatch'
          ? ipublishBase.replace('cid=9', 'cid=10')
          : scenario === 'invalid callback'
            ? `${ipublishBase}&sourceCallBackUrl=https%3A%2F%2Finvalid.example`
            : ipublishBase
      const instance = scenario === 'instance mismatch' ? resourceId : courseInstanceId
      const { service } = setup((url) => {
        if (url.endsWith('/courseDetail')) {
          return Response.json({
            data: { continueStudyData: { path: 'u5', url: `${base}#/${instance}/courseware` } }
          })
        }
        return url.includes('/course/api/course/') ? Response.json(observedOutline.payload) : null
      })
      await service.completeWebLogin()
      const learning = store.listCourses()[0]?.learningProgress
      expect(learning?.continueStudyUrl).toBeNull()
      expect(learning?.courseResourceCoursewareUrls).toEqual(
        scenario === 'valid' ? { book: ipublishBase } : undefined
      )
      expect(store.listChapters()[0]?.sourceUrl).toBe(
        scenario === 'valid' ? `${ipublishBase}#/${courseInstanceId}/courseware/u5` : resourcePage
      )
    }
  )

  it('stops on a repeated homework page without advancing lastCompleteSyncAt', async () => {
    vi.setSystemTime(loginAt)
    const pages: number[] = []
    let repeat = false
    const items = Array.from({ length: 50 }, (_, index) => ({
      assignmentId: `work-${index}`,
      name: `Homework ${index}`,
      courseId: 42
    }))
    const { service } = setup((url, init) => {
      if (!repeat || !url.endsWith('/student/work/list')) return null
      const { status, pageNum } = JSON.parse(String(init.body)) as {
        status: number
        pageNum: number
      }
      if (status !== 0) return null
      pages.push(pageNum)
      return Response.json({
        value: {
          total: 100,
          dataList: pageNum === 1 ? items : items.map((item) => ({ ...item, name: 'Repeat' }))
        }
      })
    })
    await service.completeWebLogin()
    const completeAt = service.getStatus().lastCompleteSyncAt
    expect(completeAt).toBe(checkedAt)
    repeat = true
    vi.setSystemTime(loginAt + 60_000)
    const status = await service.syncWithAuthCheck({ force: true })
    expect(status).toMatchObject({
      syncState: 'partial',
      warnings: ['作业列表分页未读完'],
      syncedTasks: 50,
      lastCompleteSyncAt: completeAt
    })
    expect(pages).toEqual([1, 2])
  })

  it('completes an empty notice list without a total and advances lastCompleteSyncAt', async () => {
    vi.setSystemTime(loginAt)
    let emptyNotices = false
    const { service } = setup((url) =>
      emptyNotices && url.endsWith('/notification/searchMessageList')
        ? Response.json({ code: 1, value: [] })
        : null
    )
    const { status } = await service.completeWebLogin()
    expect(status).toMatchObject({ syncState: 'success', lastCompleteSyncAt: checkedAt })

    emptyNotices = true
    const nextSyncAt = new Date(loginAt + 60_000)
    vi.setSystemTime(nextSyncAt)
    await expect(service.syncWithAuthCheck({ force: true })).resolves.toMatchObject({
      syncState: 'success',
      warnings: [],
      lastCompleteSyncAt: nextSyncAt.toISOString()
    })
  })

  it.each([null, 100])(
    'detects a short duplicate-only notice page with total %s, even with reordered keys',
    async (total) => {
      const pages: number[] = []
      const { service } = setup((url, init) => {
        if (!url.endsWith('/notification/searchMessageList')) return null
        const { pageNum } = JSON.parse(String(init.body)) as { pageNum: number }
        pages.push(pageNum)
        const items = Array.from({ length: pageNum === 1 ? 50 : 1 }, (_, index) =>
          pageNum === 1
            ? { title: `Notice ${index}`, content: 'Example' }
            : { content: 'Example', title: `Notice ${index}` }
        )
        return Response.json({ value: items, total })
      })
      const login = await service.completeWebLogin()
      expect(login.status).toMatchObject({
        syncState: 'partial',
        warnings: ['通知列表分页未读完'],
        lastCompleteSyncAt: null
      })
      expect(pages).toEqual([1, 2])
    }
  )

  it('takes a fresh same-shell API route over the DB, but retains a route observed mid-sync', async () => {
    const oldBase = ipublishBase
    const apiBase = ipublishBase.replace('3264FA', 'api-theme')
    const liveBase = ipublishBase.replace('3264FA', 'live-theme')
    let launch = oldBase
    let waitForDetail = (): Promise<void> => Promise.resolve()
    const { service, fetch } = setup(async (url) => {
      if (url.endsWith('/courseDetail')) {
        await waitForDetail()
        return Response.json({
          data: {
            continueStudyData: {
              courseId: 12,
              groupId: 'u5g565',
              path: 'u5/u5g565',
              url: `${launch}#/${courseInstanceId}/courseware/u5/u5g565`
            }
          }
        })
      }
      return url.includes('/course/api/course/') ? Response.json(observedOutline.payload) : null
    })
    await service.completeWebLogin()
    launch = apiBase
    await service.syncWithAuthCheck({ force: true })
    const expectRoute = (base: string): void => {
      expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toEqual({
        book: base
      })
      expect(store.listChapters()[0]?.sourceUrl).toBe(`${base}#/${courseInstanceId}/courseware/u5`)
    }
    expectRoute(apiBase)

    let release = (): void => undefined
    const holdDetail = new Promise<void>((resolve) => {
      release = resolve
    })
    waitForDetail = () => holdDetail
    fetch.mockClear()
    launch = oldBase
    const syncing = service.syncWithAuthCheck({ force: true })
    await vi.waitFor(() =>
      expect(fetch.mock.calls.some(([url]) => url.endsWith('/courseDetail'))).toBe(true)
    )
    service.ingestObservedCourseContent({ ...observedOutline, coursewareBaseUrl: liveBase })
    expectRoute(liveBase)
    release()
    await syncing
    expectRoute(liveBase)
  })

  it('merges passive progress received before the outline and preserves the capture after a fresh HTTP sync', async () => {
    const { service, fetch, onDataUpdated } = setup()
    await service.completeWebLogin()
    const [strategy] = store.listChapters()
    const requestCount = fetch.mock.calls.length
    onDataUpdated.mockClear()

    service.ingestObservedCourseContent(observedProgress)
    expect(store.listStudyPoints()).toEqual([])
    expect(onDataUpdated).not.toHaveBeenCalled()
    service.ingestObservedCourseContent({
      ...observedOutline,
      coursewareBaseUrl: `${ipublishBase}&token=fixture-not-stored`
    })

    const [captured] = store.listChapters()
    const points = store.listStudyPoints()
    const link = `${ipublishBase}#/${courseInstanceId}/courseware/u5`
    expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toEqual({
      book: ipublishBase
    })
    expect(captured).toMatchObject({
      id: strategy?.id,
      title: 'Unit 5',
      sourceUrl: link,
      progress: 50,
      learningStrategy: strategy?.learningStrategy,
      sections: [
        { title: 'Part I Lead-in', sourceUrl: `${link}/u5g1` },
        { title: 'Global reading', completed: true, sourceUrl: `${link}/u5g1/u5g2` },
        { title: 'Part III Writing', completed: false, sourceUrl: `${link}/u5g1/u5g3` }
      ]
    })
    expect(points).toMatchObject([
      { title: 'Global reading', kind: 'reading', status: 'done' },
      { title: 'Part III Writing', kind: 'assignment', status: 'todo' }
    ])
    expect(JSON.stringify({ captured, points })).not.toContain('fixture-unrelated-response-data')
    expect(onDataUpdated).toHaveBeenCalledExactlyOnceWith({ phase: 'chapters' })
    expect(fetch).toHaveBeenCalledTimes(requestCount)

    service.ingestObservedCourseContent({ ...observedOutline, coursewareBaseUrl: legacyBase })
    expect(store.listChapters()[0]?.sourceUrl).toBe(link)
    expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toEqual({
      book: ipublishBase
    })

    const pointsBeforeSync = store.listStudyPoints()
    // Start a new service to prove preservation doesn't rely on the in-memory observations.
    let includeOutline = false
    const restart = setup((url) =>
      includeOutline && url.includes('/course/api/course/')
        ? Response.json(observedOutline.payload)
        : url.includes('courseStudyStrategy/detail')
          ? Response.json({
              value: {
                courseUnitStrategyList: [
                  {
                    unitId: 'u5',
                    unitName: 'Updated strategy title',
                    caption: '本周学习要求',
                    sort: 3,
                    requiredTask: ['u5g2'],
                    studyEndTime: '2026-12-20',
                    progress: 5
                  }
                ]
              }
            })
          : null
    )
    restart.portal.readUnipusCookieAuth.mockResolvedValue(auth)
    await expect(restart.service.syncWithAuthCheck({ force: true })).resolves.toMatchObject({
      syncState: 'success'
    })
    expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toEqual({
      book: ipublishBase
    })
    expect(store.listChapters()).toMatchObject([
      {
        id: captured?.id,
        title: 'Updated strategy title',
        sortOrder: 3,
        sourceUrl: link,
        progress: 50,
        sections: captured?.sections,
        learningStrategy: {
          caption: '本周学习要求',
          requirement: 'required',
          requiredTaskCount: 1,
          studyEndAt: '2026-12-19T16:00:00.000Z'
        }
      }
    ])
    expect(store.listStudyPoints()).toEqual(pointsBeforeSync)
    includeOutline = true
    await restart.service.syncWithAuthCheck({ force: true })
    expect(store.listChapters()[0]).toMatchObject({ sourceUrl: link, sections: captured?.sections })
    expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toEqual({
      book: ipublishBase
    })
  })

  it('ignores a legacy shell observed for a 5.0 resource without an ipublish route', async () => {
    const { service } = setup()
    await service.completeWebLogin()
    service.ingestObservedCourseContent({ ...observedOutline, coursewareBaseUrl: legacyBase })

    expect(store.listCourses()[0]?.learningProgress?.courseResourceCoursewareUrls).toBeUndefined()
    expect(store.listChapters()).toMatchObject([
      {
        sourceUrl: resourcePage,
        sections: [
          { sourceUrl: resourcePage },
          { sourceUrl: resourcePage },
          { sourceUrl: resourcePage }
        ]
      }
    ])
  })

  it('drops a previously saved legacy base for 5.0 during sync without discarding a v2 base', async () => {
    const { service } = setup((url) =>
      url.includes('/course/api/course/') ? Response.json(observedOutline.payload) : null
    )
    await service.completeWebLogin()
    const [course] = store.listCourses()
    if (!course?.learningProgress) throw new Error('missing fixture course progress')
    store.updateUnipusCourseLearningProgress(course.id, {
      ...course.learningProgress,
      courseResourceInstances: { book: courseInstanceId, olderBook: 'course-v2:older' },
      courseResourceCoursewareUrls: { book: legacyBase, olderBook: legacyBase }
    })

    await expect(service.syncWithAuthCheck({ force: true })).resolves.toMatchObject({
      syncState: 'success'
    })
    expect(store.getCourse(course.id)?.learningProgress?.courseResourceCoursewareUrls).toEqual({
      olderBook: legacyBase
    })
    expect(store.listChapters(course.id)[0]).toMatchObject({
      sourceUrl: resourcePage,
      sections: [
        { sourceUrl: resourcePage },
        { sourceUrl: resourcePage },
        { sourceUrl: resourcePage }
      ]
    })
  })

  it.each([
    observedProgress,
    {
      kind: 'course_progress',
      courseInstanceId,
      courseResourceId: 'book',
      openId: auth.openId,
      payload: { code: 0, data: { u5g2: { pass: 0 }, u5g3: { pass: 1 } } }
    } satisfies UnipusCourseContentObservation
  ])('updates stored chapter routes on $kind without an in-memory outline', async (observation) => {
    const previous = setup()
    await previous.service.completeWebLogin()
    previous.service.ingestObservedCourseContent(observedOutline)
    previous.service.ingestObservedCourseContent(observedProgress)
    const [chapter] = store.listChapters()
    if (!chapter) throw new Error('missing fixture chapter')
    const legacyLink = `${legacyBase}#/${courseInstanceId}/courseware/u5`
    store.db
      .prepare('UPDATE course_chapters SET source_url = ?, sections_json = ? WHERE id = ?')
      .run(
        legacyLink,
        JSON.stringify(
          chapter.sections.map((section, index) => ({
            ...section,
            pendingCount: index,
            sourceUrl: `${legacyLink}/${section.chapterId?.split(':content:u5/')[1]}`
          }))
        ),
        chapter.id
      )
    const storedChapter = store.getChapter(chapter.id)
    if (!storedChapter) throw new Error('missing stored fixture chapter')
    const strategyOnly = store.upsertUnipusChapter({
      courseId: chapter.courseId,
      externalId: 'unipus:unit:book:u6',
      title: 'Strategy-only unit',
      sortOrder: 1,
      progress: 75,
      sourceUrl: resourcePage,
      points: [
        {
          externalId: 'unipus:unit:book:u6:point:one',
          title: 'Reading task',
          kind: 'reading',
          completed: true,
          durationMinutes: null,
          sortOrder: 0
        }
      ]
    })
    const otherResource = store.upsertUnipusChapter({
      courseId: chapter.courseId,
      externalId: 'unipus:unit:other-book:u5',
      title: 'Other resource',
      sortOrder: 2,
      progress: 0,
      sourceUrl: 'https://uai.unipus.cn/app/cmgt/resource-detail/other-book',
      points: []
    })
    const points = store.listStudyPoints()
    expect(points).toHaveLength(3)

    const { service, onDataUpdated, fetch } = setup()
    service.ingestObservedCourseContent({ ...observation, coursewareBaseUrl: ipublishBase })

    const link = `${ipublishBase}#/${courseInstanceId}/courseware/u5`
    expect(store.getChapter(chapter.id)).toMatchObject({
      id: chapter.id,
      progress: 50,
      learningStrategy: storedChapter.learningStrategy,
      sourceUrl: link,
      sections: storedChapter.sections.map((section) => ({
        ...section,
        sourceUrl: section.sourceUrl?.replace(legacyBase, ipublishBase)
      }))
    })
    expect(store.getChapter(strategyOnly.id)).toMatchObject({
      progress: 75,
      sourceUrl: `${ipublishBase}#/${courseInstanceId}/courseware/u6`,
      sections: []
    })
    expect(store.getChapter(otherResource.id)).toEqual(otherResource)
    expect(store.listStudyPoints()).toEqual(points)
    expect(
      store.getCourse(chapter.courseId)?.learningProgress?.courseResourceCoursewareUrls
    ).toEqual({
      book: ipublishBase
    })
    expect(onDataUpdated).toHaveBeenCalledExactlyOnceWith({ phase: 'chapters' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('matches direct textbook visits by stored instance and rejects other accounts or mismatched resources', async () => {
    const { service, onDataUpdated } = setup()
    await service.completeWebLogin()
    onDataUpdated.mockClear()
    service.ingestObservedCourseContent({ ...observedOutline, courseInstanceId: 'different-book' })
    service.ingestObservedCourseContent({ ...observedProgress, openId: 'different-account' })
    expect(store.listChapters()[0]?.sections).toEqual([])
    expect(onDataUpdated).not.toHaveBeenCalled()

    const direct = { courseResourceId: null, classId: '9' }
    service.ingestObservedCourseContent({ ...observedOutline, ...direct })
    expect(store.listChapters()[0]?.sections).toHaveLength(3)
    expect(store.listStudyPoints()).toEqual([])
    service.ingestObservedCourseContent({
      kind: 'course_progress',
      courseInstanceId,
      openId: auth.openId,
      ...direct,
      payload: { code: 0, data: { u5g2: { pass: 1 }, u5g3: { pass: 0 } } }
    })
    expect(store.listStudyPoints().map((point) => point.status)).toEqual(['done', 'todo'])
    service.ingestObservedCourseContent({ ...observedProgress, ...direct })
    expect(onDataUpdated).toHaveBeenCalledTimes(3)
    const points = store.listStudyPoints()
    expect(points.map((point) => point.status)).toEqual(['done', 'todo'])
    expectNoStoredCredentials(auth.openId, auth.authorization)

    service.ingestObservedCourseContent({
      ...observedProgress,
      ...direct,
      openId: 'different-account',
      payload: { code: 0, rt: { leafs: { u5g2: { state: { pass: 0 } } } } }
    })
    expect(onDataUpdated).toHaveBeenCalledTimes(3)
    expect(store.listStudyPoints()).toEqual(points)
  })

  it('learns a primary resource instance from the matching page and does not guess between classes', async () => {
    await setup().service.completeWebLogin()
    const [course] = store.listCourses()
    if (!course) throw new Error('missing course')
    store.db.prepare('UPDATE courses SET learning_progress_json = NULL WHERE id = ?').run(course.id)
    const other = store.upsertProviderCourse(
      {
        externalId: 'unipus:course:other-class',
        name: 'Another class',
        teacher: '',
        clazzId: '13',
        sourceUrl: 'https://uai.unipus.cn/app/cmgt/resource-detail/other-book',
        learningProgress: {
          courseInstanceId,
          finishedPoints: null,
          totalPoints: null,
          continueStudyUrl: null
        }
      },
      'unipus'
    ).course

    const { service } = setup()
    service.ingestObservedCourseContent(observedOutline)
    expect(store.getCourse(course.id)?.learningProgress).toMatchObject({ courseInstanceId })
    const next = setup().service
    next.ingestObservedCourseContent({ ...observedProgress, courseResourceId: null })
    expect(store.listStudyPoints()).toEqual([])
    next.ingestObservedCourseContent({ ...observedProgress, courseResourceId: null, classId: '9' })
    next.ingestObservedCourseContent({ ...observedOutline, courseResourceId: null, classId: '9' })
    expect(store.listStudyPoints().map((point) => point.courseId)).toEqual([course.id, course.id])
    expect(store.listChapters(other.id)).toEqual([])
  })

  it('does not write during suspend, logout or in a read-only workspace', async () => {
    const { service, portal, onDataUpdated } = setup()
    await service.completeWebLogin()
    onDataUpdated.mockClear()

    service.suspend()
    service.ingestObservedCourseContent(observedOutline)
    service.resume()
    Object.defineProperty(store, 'readOnly', { value: true, configurable: true })
    service.ingestObservedCourseContent(observedOutline)
    Object.defineProperty(store, 'readOnly', { value: false })
    portal.clearUnipusSession.mockImplementationOnce(async () => {
      service.ingestObservedCourseContent(observedOutline)
    })
    await service.logout()
    service.ingestObservedCourseContent(observedOutline)
    expect(store.listChapters()[0]?.sections).toEqual([])
    expect(onDataUpdated).not.toHaveBeenCalled()
  })

  it('preserves an explicitly supplied course teacher', async () => {
    const { service } = setup((url) =>
      url.includes('getCourseListByStudent')
        ? Response.json({
            code: 1,
            value: { courseList: [{ schCourseId: 42, name: '测试课程', teacherName: '课程教师' }] }
          })
        : null
    )
    await service.completeWebLogin()
    expect(store.listCourses()).toMatchObject([{ teacher: '课程教师' }])
  })

  it('restores the signed-in account on restart using the cookie and cached school code', async () => {
    await setup().service.completeWebLogin()
    const { service, portal, fetch } = setup()
    const claim = Buffer.from(JSON.stringify({ sub: auth.openId, exp: 2_400_000_000 })).toString(
      'base64url'
    )
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${claim}.fixture-signature`
    portal.readUnipusCookieAuth.mockImplementation(async (schoolId) =>
      parseUnipusCookieAuth({ value: jwt }, schoolId)
    )
    const checking = service.checkAuth()
    const syncing = service.syncWithAuthCheck({ force: true })
    await expect(checking).resolves.toMatchObject({
      authState: 'authenticated',
      accountBound: true
    })
    await expect(syncing).resolves.toMatchObject({
      authState: 'authenticated',
      syncState: 'success'
    })
    expect(portal.readUnipusCookieAuth).toHaveBeenCalledExactlyOnceWith('32')
    expect(portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(portal.openUnipusLoginWindow).not.toHaveBeenCalled()
    const [firstRequest] = fetch.mock.calls
    expect(firstRequest?.[0]).toBe('https://ucloud.unipus.cn/api/portal_api/modules/platform')
    expect(new Headers(firstRequest?.[1].headers).get('u-school')).toBe('32')
    expect(new Headers(firstRequest?.[1].headers).get('authorization')).toBe(jwt)
    expect(store.getMeta('unipus_session_status')).not.toContain(jwt)
  })

  it.each([90_000, 130_000])(
    'renews a near-expiry or expired in-memory JWT after %i ms and uses the rotated RT next',
    async (elapsed) => {
      vi.setSystemTime(loginAt)
      const jwtExpire = loginAt + 120_000
      const firstRenewalExpiry = loginAt + 3_600_000
      const secondRenewalExpiry = loginAt + 7_200_000
      const originalJwt = fixtureJwt(jwtExpire)
      const firstJwt = fixtureJwt(firstRenewalExpiry)
      const secondJwt = fixtureJwt(secondRenewalExpiry)
      const { service, portal, fetch } = setup((url, init) => {
        if (!url.endsWith(refreshPath)) return null
        const first = init.body === JSON.stringify({ rt: initialRt })
        expect(init.body).toBe(JSON.stringify({ rt: first ? initialRt : rotatedRt }))
        return Response.json({
          rs: first
            ? { jwt: firstJwt, rt: rotatedRt, rtExpire: (loginAt + 86_400_000) / 1000 }
            : { jwt: secondJwt, jwtExpire: secondRenewalExpiry }
        })
      })
      portal.readUnipusAuthContext.mockResolvedValue({
        ...auth,
        authorization: originalJwt,
        jwtExpire,
        refreshToken: initialRt,
        refreshTokenExpire: loginAt + 180_000
      })
      await expect(service.completeWebLogin()).resolves.toMatchObject({
        status: { authState: 'authenticated', syncState: 'success' }
      })
      expect(portal.syncUnipusJwtCookie).toHaveBeenCalledExactlyOnceWith(originalJwt, jwtExpire)
      expect(portal.closeUnipusLoginWindow.mock.invocationCallOrder[0]).toBeLessThan(
        portal.syncUnipusJwtCookie.mock.invocationCallOrder[0] ?? 0
      )

      portal.syncUnipusJwtCookie.mockClear()
      fetch.mockClear()
      vi.setSystemTime(loginAt + elapsed)
      await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'authenticated' })
      expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
        refreshPath,
        '/api/portal_api/modules/platform'
      ])
      expect(new Headers(fetch.mock.calls[1]?.[1].headers).get('Authorization')).toBe(firstJwt)
      expect(portal.syncUnipusJwtCookie).toHaveBeenCalledExactlyOnceWith(
        firstJwt,
        firstRenewalExpiry
      )
      expect(fetch.mock.invocationCallOrder[1]).toBeLessThan(
        portal.syncUnipusJwtCookie.mock.invocationCallOrder[0] ?? 0
      )

      vi.setSystemTime(firstRenewalExpiry + 1)
      fetch.mockClear()
      await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'authenticated' })
      expect(fetch.mock.calls[0]?.[1].body).toBe(JSON.stringify({ rt: rotatedRt }))
      expect(portal.syncUnipusJwtCookie).toHaveBeenLastCalledWith(secondJwt, secondRenewalExpiry)
      expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
      expectNoStoredCredentials(originalJwt, firstJwt, secondJwt, initialRt, rotatedRt)
    }
  )

  it('attempts renewal once after a recoverable JWT rejection', async () => {
    let expired = false
    const jwt = fixtureJwt(loginAt + 3_600_000)
    vi.setSystemTime(loginAt)
    const { service, fetch, portal } = setup((url, init) => {
      if (url.endsWith(refreshPath)) return Response.json({ jwt })
      return expired && new Headers(init.headers).get('Authorization') === auth.authorization
        ? new Response(null, { status: 401 })
        : null
    })
    portal.readUnipusAuthContext.mockResolvedValue({ ...auth, refreshToken: initialRt })
    await service.completeWebLogin()
    expired = true
    fetch.mockClear()
    await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'authenticated' })
    expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/api/portal_api/modules/platform',
      refreshPath,
      '/api/portal_api/modules/platform'
    ])
  })

  it.each([
    [
      'SSO redirect',
      () => new Response(null, { status: 302, headers: { Location: '/sso/login' } })
    ],
    ['CAPTCHA', () => Response.json({ code: 403, message: 'Geetest required' }, { status: 403 })],
    ['kick-v2', () => Response.json({ data: { event: 'kick-v2' } })]
  ] as const)(
    'stops on %s without attempting renewal or loading the portal',
    async (_label, response) => {
      let interrupted = false
      const { service, portal, fetch } = setup(() => (interrupted ? response() : null))
      portal.readUnipusAuthContext.mockResolvedValue({ ...auth, refreshToken: initialRt })
      const { status } = await service.completeWebLogin()
      portal.syncUnipusJwtCookie.mockClear()
      interrupted = true
      fetch.mockClear()
      await expect(service.checkAuth()).resolves.toMatchObject({
        authState: 'expired',
        accountBound: true,
        lastCompleteSyncAt: status.lastCompleteSyncAt
      })
      expect(fetch).toHaveBeenCalledOnce()
      expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
      expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
      expect(store.listCourses()).toHaveLength(1)
    }
  )

  it('does not send a known expired RT but checks the portal for newer credentials', async () => {
    vi.setSystemTime(loginAt)
    const { service, portal, fetch } = setup()
    const jwtExpire = loginAt + 120_000
    portal.readUnipusAuthContext.mockResolvedValue({
      ...auth,
      jwtExpire,
      refreshToken: initialRt,
      refreshTokenExpire: jwtExpire + 10_000
    })
    await service.completeWebLogin()
    vi.setSystemTime(jwtExpire + 10_000)
    portal.syncUnipusJwtCookie.mockClear()
    fetch.mockClear()
    await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'expired' })
    expect(fetch).not.toHaveBeenCalled()
    expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledOnce()
    expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
    expect(store.listCourses()).toHaveLength(1)
  })

  it('refuses a renewed JWT belonging to a different account before check or cookie writes', async () => {
    vi.setSystemTime(loginAt)
    const jwtExpire = loginAt + 120_000
    const { service, portal, fetch } = setup((url) =>
      url.endsWith(refreshPath)
        ? Response.json({ jwt: fixtureJwt(loginAt + 3_600_000, 'different-fixture-account') })
        : null
    )
    portal.readUnipusAuthContext.mockResolvedValue({ ...auth, jwtExpire, refreshToken: initialRt })
    await service.completeWebLogin()
    portal.syncUnipusJwtCookie.mockClear()
    portal.readUnipusAuthContext.mockClear()
    fetch.mockClear()
    vi.setSystemTime(jwtExpire + 1)
    await expect(service.checkAuth()).rejects.toMatchObject({ code: 'UNIPUS_WORKSPACE_MISMATCH' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
    expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
    expect(service.getStatus()).toMatchObject({ authState: 'expired', accountBound: true })
  })

  it.each(['view', 'restore'] as const)(
    'recovers from a rotated in-memory RT through %s',
    async (source) => {
      vi.setSystemTime(loginAt)
      const jwtExpire = loginAt + 120_000
      const renewedJwt = fixtureJwt(loginAt + 3_600_000)
      const staleViewJwt = fixtureJwt(loginAt + 2_400_000)
      const { service, portal, fetch } = setup((url, init) => {
        if (url.endsWith(refreshPath))
          return init.body === JSON.stringify({ rt: rotatedRt })
            ? Response.json({ jwt: renewedJwt })
            : new Response(null, { status: 401 })
        if (new Headers(init.headers).get('Authorization') === staleViewJwt)
          return new Response(null, { status: 401 })
        return null
      })
      portal.readUnipusAuthContext.mockResolvedValue({
        ...auth,
        jwtExpire,
        refreshToken: initialRt
      })
      await service.completeWebLogin()
      vi.setSystemTime(jwtExpire + 1)
      fetch.mockClear()
      portal.readUnipusAuthContext.mockClear()
      const updated = { ...auth, jwtExpire, refreshToken: rotatedRt }
      portal.readUnipusAuthContext.mockResolvedValue(
        source === 'view'
          ? updated
          : { ...auth, authorization: staleViewJwt, jwtExpire: loginAt + 2_400_000 }
      )
      if (source === 'restore')
        portal.restoreUnipusSessionViaPortal.mockResolvedValue({ status: 'ok', auth: updated })

      await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'authenticated' })
      expect(portal.readUnipusAuthContext).toHaveBeenCalledExactlyOnceWith('view', '32')
      expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledTimes(source === 'view' ? 0 : 1)
      expect(
        fetch.mock.calls.filter(([url]) => url.endsWith(refreshPath)).map(([, init]) => init.body)
      ).toEqual([JSON.stringify({ rt: initialRt }), JSON.stringify({ rt: rotatedRt })])
      expect(portal.syncUnipusJwtCookie).toHaveBeenLastCalledWith(renewedJwt, loginAt + 3_600_000)
      expectNoStoredCredentials(renewedJwt, initialRt, rotatedRt)
    }
  )

  it.each(['retryable', 'rejected'] as const)(
    'handles a %s refresh without confusing transient and definitive failures',
    async (outcome) => {
      vi.setSystemTime(loginAt)
      const jwtExpire = loginAt + 120_000
      const { service, portal } = setup((url) =>
        url.endsWith(refreshPath)
          ? new Response(null, { status: outcome === 'retryable' ? 503 : 403 })
          : null
      )
      portal.readUnipusAuthContext.mockResolvedValue({
        ...auth,
        jwtExpire,
        refreshToken: initialRt
      })
      await service.completeWebLogin()
      vi.setSystemTime(jwtExpire + 1)
      await expect(service.checkAuth()).resolves.toMatchObject({
        authState: outcome === 'retryable' ? 'authenticated' : 'expired'
      })
      expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledTimes(
        outcome === 'retryable' ? 0 : 1
      )
    }
  )

  it('preserves cold-start auth state when the hidden browser cannot restore the session', async () => {
    await setup().service.completeWebLogin()
    const { service, portal } = setup()
    portal.restoreUnipusSessionViaPortal.mockResolvedValue({ status: 'retryable' })
    await expect(service.checkAuth()).resolves.toMatchObject({
      authState: 'unknown',
      message: '暂时无法验证 U校园登录状态，请稍后重试。'
    })
    expect(setup().service.getStatus().authState).toBe('unknown')
  })

  it('does not revive cold-start auth when an interruption aborts a pending cookie check', async () => {
    await setup().service.completeWebLogin()
    let release = (): void => undefined
    const checkGate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { service, portal, fetch } = setup(async () => {
      await checkGate
      return null
    })
    portal.readUnipusCookieAuth.mockResolvedValue(auth)
    const checking = service.checkAuth()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    service.expireSession()
    release()
    await expect(checking).resolves.toMatchObject({ authState: 'expired' })
    expect(fetch.mock.calls[0]?.[1].signal?.aborted).toBe(true)
    expect(setup().service.getStatus().authState).toBe('expired')
  })

  it('coalesces content returns during a cancelled check, then rechecks the bound account', async () => {
    await setup().service.completeWebLogin()
    let release = (): void => undefined
    const firstRead = new Promise<UnipusAuthContext>((resolve) => {
      release = () => resolve(auth)
    })
    const { service, portal, onLoginDetected } = setup()
    portal.readUnipusCookieAuth.mockReturnValueOnce(firstRead).mockResolvedValue(auth)
    const checking = service.checkAuth()
    await vi.waitFor(() => expect(portal.readUnipusCookieAuth).toHaveBeenCalledOnce())
    service.expireSession()
    service.handleViewSessionReady('content')
    service.handleViewSessionReady('content')
    release()
    await expect(checking).resolves.toMatchObject({ authState: 'expired' })
    await vi.waitFor(() => expect(service.getStatus().authState).toBe('authenticated'))
    expect(portal.readUnipusCookieAuth).toHaveBeenCalledTimes(2)
    expect(portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ source: 'view', outcome: 'authenticated' })
    )
  })

  it.each(['missing', 'before', 'after'] as const)(
    'does not accept the shared cookie when view identity is %s',
    async (change) => {
      const { service, portal, fetch, onLoginDetected } = setup()
      await service.completeWebLogin()
      // The mismatch path also runs when the old in-memory session is authenticated.
      if (change === 'missing') service.expireSession()
      onLoginDetected.mockClear()
      fetch.mockClear()
      const otherAccount = { ...auth, openId: 'fixture-other-view' }
      portal.readUnipusAuthContext
        .mockClear()
        .mockResolvedValueOnce(
          change === 'missing' ? null : change === 'before' ? otherAccount : auth
        )
        .mockResolvedValueOnce(otherAccount)
      portal.readUnipusCookieAuth.mockResolvedValue(auth)
      service.handleViewSessionReady()
      await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'expired' })
      expect(portal.readUnipusCookieAuth).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledTimes(change === 'after' ? 1 : 0)
      expect(onLoginDetected).not.toHaveBeenCalled()
      if (change !== 'missing') expect(service.getStatus().message).toContain('账号')
    }
  )

  it('re-verifies a rotated login-page JWT and publishes only the verified newer token', async () => {
    const { service, portal, fetch } = setup()
    const current = { ...auth, authorization: fixtureJwt(Date.now() + 3_600_000) }
    portal.readUnipusAuthContext.mockResolvedValueOnce(auth).mockResolvedValue(current)
    await expect(service.completeWebLogin()).resolves.toMatchObject({
      status: { authState: 'authenticated' }
    })
    const checked = fetch.mock.calls
      .filter(([url]) => url.endsWith('/modules/platform'))
      .map(([, init]) => new Headers(init.headers).get('Authorization'))
    expect(checked).toEqual([auth.authorization, current.authorization, current.authorization])
    expect(portal.syncUnipusJwtCookie).toHaveBeenCalledExactlyOnceWith(
      current.authorization,
      current.jwtExpire
    )
  })

  it('does not attempt portal recovery after an interactive refresh failure', async () => {
    vi.setSystemTime(loginAt)
    const jwtExpire = loginAt + 120_000
    const { service, portal, fetch } = setup((url) =>
      url.endsWith(refreshPath)
        ? Response.json({ message: 'Geetest required' }, { status: 403 })
        : null
    )
    portal.readUnipusAuthContext.mockResolvedValue({ ...auth, jwtExpire, refreshToken: initialRt })
    await service.completeWebLogin()
    vi.setSystemTime(jwtExpire + 1)
    portal.readUnipusAuthContext.mockClear()
    fetch.mockClear()

    await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'expired' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
  })

  it.each(['expired', 'unknown'] as const)(
    're-verifies a bound %s session once when the embedded view returns from SSO',
    async (authState) => {
      const original = setup()
      await original.service.completeWebLogin()
      const { service, portal, fetch, onLoginDetected } =
        authState === 'expired' ? original : setup()
      if (authState === 'expired') service.expireSession()
      expect(service.getStatus().authState).toBe(authState)
      portal.readUnipusAuthContext.mockClear().mockResolvedValue(auth)
      fetch.mockClear()
      service.handleViewSessionReady()

      await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'authenticated' })
      expect(portal.readUnipusAuthContext.mock.calls).toEqual([
        ['view', '32'],
        ['view', '32']
      ])
      expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
      expect(fetch).toHaveBeenCalledOnce()
      expect(onLoginDetected).toHaveBeenCalledExactlyOnceWith({
        source: 'view',
        outcome: 'authenticated',
        accountBound: true,
        status: expect.objectContaining({
          authState: 'authenticated',
          message: 'U校园登录状态有效。'
        })
      })
    }
  )

  it.each(['missing', 'expired', 'rejected'])(
    'coalesces restart restoration when the JWT cookie is %s',
    async (cookie) => {
      vi.setSystemTime(loginAt)
      await setup().service.completeWebLogin()
      const jwtExpire = loginAt + 3_600_000
      const jwt = fixtureJwt(jwtExpire)
      const { service, portal, fetch } = setup((_url, init) =>
        cookie === 'rejected' &&
        new Headers(init.headers).get('Authorization') === auth.authorization
          ? new Response(null, { status: 401 })
          : null
      )
      if (cookie !== 'missing') {
        portal.readUnipusCookieAuth.mockResolvedValue({
          ...auth,
          jwtExpire: cookie === 'expired' ? loginAt - 1000 : jwtExpire
        })
      }
      portal.restoreUnipusSessionViaPortal.mockResolvedValue({
        status: 'ok',
        auth: {
          ...auth,
          authorization: jwt,
          jwtExpire,
          refreshToken: rotatedRt,
          refreshTokenExpire: jwtExpire + 86_400_000
        }
      })
      const first = service.checkAuth()
      expect(service.checkAuth()).toBe(first)
      const syncing = service.syncWithAuthCheck({ force: true })
      await expect(first).resolves.toMatchObject({ authState: 'authenticated', accountBound: true })
      await expect(syncing).resolves.toMatchObject({
        authState: 'authenticated',
        syncState: 'success'
      })
      expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledExactlyOnceWith(
        '32',
        expect.any(AbortSignal)
      )
      expect(portal.openUnipusLoginWindow).not.toHaveBeenCalled()
      expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
      expect(fetch.mock.calls.some(([url]) => url.endsWith(refreshPath))).toBe(false)
      expectNoStoredCredentials(jwt, rotatedRt)
    }
  )

  it.each([true, false])(
    'uses the portal fallback RT only when valid (%s) and never records it in app_meta',
    async (valid) => {
      vi.setSystemTime(loginAt)
      await setup().service.completeWebLogin()
      const jwtExpire = loginAt + 3_600_000
      const jwt = fixtureJwt(jwtExpire)
      const { service, portal, fetch } = setup((url) =>
        url.endsWith(refreshPath) ? Response.json({ data: { jwt, rt: rotatedRt } }) : null
      )
      portal.restoreUnipusSessionViaPortal.mockResolvedValue({
        status: 'ok',
        auth: {
          ...auth,
          jwtExpire: loginAt - 1,
          refreshToken: initialRt,
          refreshTokenExpire: valid ? jwtExpire : loginAt
        }
      })
      await expect(service.checkAuth()).resolves.toMatchObject({
        authState: valid ? 'authenticated' : 'expired',
        accountBound: true
      })
      expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(
        valid ? [refreshPath, '/api/portal_api/modules/platform'] : []
      )
      if (valid) expect(portal.syncUnipusJwtCookie).toHaveBeenCalledExactlyOnceWith(jwt, jwtExpire)
      else expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
      expectNoStoredCredentials(jwt, initialRt, rotatedRt)
    }
  )

  it('discards a restoration result that arrives after logout starts', async () => {
    await setup().service.completeWebLogin()
    const { service, portal, fetch } = setup()
    let finishRestore: (value: UnipusRestoreResult) => void = () => undefined
    portal.restoreUnipusSessionViaPortal.mockReturnValue(
      new Promise((resolve) => {
        finishRestore = resolve
      })
    )
    const pending = service.checkAuth()
    await vi.waitFor(() => expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledOnce())
    const logout = service.logout()
    finishRestore({ status: 'ok', auth: { ...auth, refreshToken: initialRt } })
    await logout
    await expect(pending).resolves.toMatchObject({
      authState: 'logged_out',
      userDisconnected: true
    })
    expect(portal.restoreUnipusSessionViaPortal.mock.calls[0]?.[1]?.aborted).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
    expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
  })

  it('restores on manual sync when a cookie is available in an unbound workspace', async () => {
    const absent = setup()
    await expect(absent.service.syncWithAuthCheck()).resolves.toMatchObject({
      authState: 'logged_out',
      syncState: 'not_configured'
    })
    expect(absent.fetch).not.toHaveBeenCalled()
    const current = setup()
    current.portal.readUnipusCookieAuth.mockResolvedValue(auth)
    await expect(current.service.syncWithAuthCheck()).resolves.toMatchObject({
      authState: 'authenticated',
      syncState: 'success',
      accountBound: true
    })
    expect(current.portal.readUnipusAuthContext).not.toHaveBeenCalled()
  })

  it.each(['missing', 'expired'])(
    'reports a %s cookie for a bound account after restart',
    async (cookie) => {
      const { status: previous } = await setup().service.completeWebLogin()
      store.updateSettings({ unipusAutoSyncEnabled: true })
      const { service, portal, fetch } = setup()
      if (cookie === 'expired') {
        portal.readUnipusCookieAuth.mockResolvedValue({ ...auth, jwtExpire: 1 })
      }

      await expect(
        service.syncWithAuthCheck({ reason: 'auto', force: true })
      ).resolves.toMatchObject({
        authState: 'unknown',
        accountBound: true,
        userDisconnected: false
      })
      expect(portal.readUnipusCookieAuth).not.toHaveBeenCalled()
      // Reaching official sign-in is a definitive interactive interruption.
      const checking = service.checkAuth()
      const syncing = service.syncWithAuthCheck({ force: true })
      await expect(checking).resolves.toMatchObject({
        authState: 'expired',
        syncState: 'not_configured',
        accountBound: true,
        userDisconnected: false,
        lastCompleteSyncAt: previous.lastCompleteSyncAt,
        message: 'U校园登录已过期或需要安全验证，请重新登录。'
      })
      await expect(syncing).resolves.toMatchObject({ authState: 'expired' })
      await expect(
        service.syncWithAuthCheck({ reason: 'auto', force: true })
      ).resolves.toMatchObject({
        authState: 'expired'
      })
      expect(portal.readUnipusCookieAuth).toHaveBeenCalledExactlyOnceWith('32')
      expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledExactlyOnceWith(
        '32',
        expect.any(AbortSignal)
      )
      expect(fetch).not.toHaveBeenCalled()
    }
  )

  it('rejects a different cookie account before making any HTTPS request', async () => {
    store.bindUnipusAccount('fixture-previous-account')
    const { service, portal, fetch } = setup()
    portal.readUnipusCookieAuth.mockResolvedValue(auth)
    await expect(service.checkAuth()).rejects.toMatchObject({ code: 'UNIPUS_WORKSPACE_MISMATCH' })
    expect(fetch).not.toHaveBeenCalled()
    expect(service.getStatus()).toMatchObject({ authState: 'expired', accountBound: true })
  })

  it('rejects a different openId before requests or writes and requires clearing the old account', async () => {
    const { service, fetch, portal } = setup()
    store.bindUnipusAccount('fixture-previous-account')
    await expect(service.completeWebLogin()).rejects.toMatchObject({
      code: 'UNIPUS_WORKSPACE_MISMATCH',
      message: expect.stringContaining('清理')
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(store.listCourses()).toEqual([])
    expect(portal.closeUnipusLoginWindow).not.toHaveBeenCalled()
    await expect(service.logout({ clearLocalData: true })).resolves.toMatchObject({
      clearedLocalData: true,
      status: { accountBound: false, userDisconnected: true }
    })
    await expect(service.completeWebLogin()).resolves.toMatchObject({ accountBound: true })
  })

  it('keeps the binding on logout and never reads the portal or fetches in a disconnected workspace', async () => {
    const { service, fetch } = setup()
    await service.completeWebLogin()
    await expect(service.logout()).resolves.toMatchObject({
      clearedLocalData: false,
      status: { authState: 'logged_out', userDisconnected: true, accountBound: true }
    })
    expect(store.listCourses()).toHaveLength(1)
    fetch.mockClear()
    const next = setup()
    await service.syncWithAuthCheck({ force: true })
    await next.service.syncWithAuthCheck({ reason: 'auto' })
    await next.service.checkAuth()
    expect(next.service.getStatus()).toMatchObject({
      authState: 'logged_out',
      userDisconnected: true,
      accountBound: true
    })
    expect(JSON.parse(store.getMeta('unipus_session_status') ?? '{}')).toMatchObject({
      schoolId: null
    })
    expect(next.portal.readUnipusCookieAuth).not.toHaveBeenCalled()
    expect(next.portal.readUnipusAuthContext).not.toHaveBeenCalled()
    expect(next.portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
    expect(next.fetch).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stops on auth expiry during a pull, preserving the previous SQLite snapshot', async () => {
    const { service, fetch } = setup((url) =>
      url.includes('/student/work/list') ? new Response(null, { status: 403 }) : null
    )
    const result = await service.completeWebLogin()
    expect(result.status).toMatchObject({
      authState: 'expired',
      syncState: 'failure',
      lastCompleteSyncAt: null,
      nextRetryAt: null
    })
    expect(store.listCourses()).toHaveLength(0)
    const requests = fetch.mock.calls.map(([url]) => new URL(url).pathname)
    expect(requests.at(-1)).toBe('/api/hwucs/student/work/list')
    expect(requests.filter((path) => path.includes('/student/work/list'))).toHaveLength(1)
    await service.syncWithAuthCheck({ force: true })
    expect(fetch).toHaveBeenCalledTimes(requests.length)
  })

  it('joins a running sync and cancels the request before any late writes', async () => {
    let block = false
    const { service, fetch } = setup((url, init) =>
      block && url.includes('getCourseListByStudent')
        ? new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true
            })
          )
        : null
    )
    await service.completeWebLogin()
    const prior = service.getStatus().lastCompleteSyncAt
    block = true
    fetch.mockClear()
    const first = service.syncWithAuthCheck({ force: true })
    const second = service.syncWithAuthCheck({ force: true })
    expect(second).toBe(first)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    expect(service.cancel()).toMatchObject({ lastOutcome: 'cancelled' })
    await expect(first).resolves.toMatchObject({
      lastOutcome: 'cancelled',
      lastCompleteSyncAt: prior
    })
    expect(store.listTasks()).toHaveLength(2)
  })

  it('defaults to manual sync even with an authenticated session', async () => {
    expect(DEFAULT_SETTINGS.unipusAutoSyncEnabled).toBe(false)
    expect(store.getSettings().unipusAutoSyncEnabled).toBe(false)
    const { service, fetch } = setup()
    await service.completeWebLogin()
    fetch.mockClear()
    await expect(service.syncWithAuthCheck({ reason: 'auto', force: true })).resolves.toMatchObject(
      {
        authState: 'authenticated',
        syncState: 'success'
      }
    )
    expect(fetch).not.toHaveBeenCalled()
    await service.syncWithAuthCheck({ reason: 'manual', force: true })
    expect(fetch).toHaveBeenCalled()
  })

  it('backs off after partial reads and honors the auto-sync setting', async () => {
    vi.setSystemTime(new Date(checkedAt))
    store.updateSettings({ unipusAutoSyncEnabled: true })
    let broken = true
    const { service, fetch } = setup((url) =>
      broken && url.includes('/student-exams') ? new Response(null, { status: 503 }) : null
    )
    const first = await service.completeWebLogin()
    expect(first.status).toMatchObject({
      syncState: 'partial',
      failedSections: 1,
      nextRetryAt: '2026-12-08T08:01:00.000Z',
      lastCompleteSyncAt: null
    })
    fetch.mockClear()
    await service.syncWithAuthCheck({ reason: 'auto' })
    expect(fetch).not.toHaveBeenCalled()
    vi.setSystemTime(new Date('2026-12-08T08:02:00.000Z'))
    store.updateSettings({ unipusAutoSyncEnabled: false })
    await service.syncWithAuthCheck({ reason: 'auto' })
    expect(fetch).not.toHaveBeenCalled()
    store.updateSettings({ unipusAutoSyncEnabled: true })
    broken = false
    await expect(service.syncWithAuthCheck({ reason: 'auto' })).resolves.toMatchObject({
      syncState: 'success',
      consecutiveFailures: 0,
      nextRetryAt: null
    })
  })
})
