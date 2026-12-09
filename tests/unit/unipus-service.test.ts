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
    readUnipusAuthContext: vi.fn(async (): Promise<UnipusAuthContext | null> => auth),
    readUnipusCookieAuth: vi
      .fn<(schoolId: string | null) => Promise<UnipusAuthContext | null>>()
      .mockResolvedValue(null),
    restoreUnipusSessionViaPortal: vi
      .fn<(schoolId: string | null, signal?: AbortSignal) => Promise<UnipusAuthContext | null>>()
      .mockResolvedValue(null),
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
      continueStudyUrl: `https://ucontent.unipus.cn${continueUrl}`,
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
      sourceUrl: `https://ucontent.unipus.cn${continueUrl}`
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
    const courseware = `https://ucontent.unipus.cn/_explorationpc_default/pc.html?cid=9&appid=116#/${courseInstanceId}/courseware/u5`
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
          sourceUrl: `${courseware}/u5g1`
        },
        {
          title: 'Part III Writing',
          completed: false,
          kind: 'assignment',
          sourceUrl: `${courseware}/u5g2`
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

  it('merges passive progress received before the outline and preserves the capture after a fresh HTTP sync', async () => {
    const { service, fetch, onDataUpdated } = setup()
    await service.completeWebLogin()
    const [strategy] = store.listChapters()
    const requestCount = fetch.mock.calls.length
    onDataUpdated.mockClear()

    service.ingestObservedCourseContent(observedProgress)
    expect(store.listStudyPoints()).toEqual([])
    expect(onDataUpdated).not.toHaveBeenCalled()
    service.ingestObservedCourseContent(observedOutline)

    const [captured] = store.listChapters()
    const points = store.listStudyPoints()
    const link = `https://ucontent.unipus.cn/_explorationpc_default/pc.html?cid=9&appid=116#/${courseInstanceId}/courseware/u5`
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

    // Start a new service to prove preservation doesn't rely on the in-memory observations.
    const restart = setup((url) =>
      url.includes('courseStudyStrategy/detail')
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
    expect(store.listStudyPoints()).toEqual(points)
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

  it('does not renew in memory or open a portal when the RT is known to have expired', async () => {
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
    fetch.mockClear()
    await expect(service.checkAuth()).resolves.toMatchObject({ authState: 'expired' })
    expect(fetch).not.toHaveBeenCalled()
    expect(portal.restoreUnipusSessionViaPortal).not.toHaveBeenCalled()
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
    fetch.mockClear()
    vi.setSystemTime(jwtExpire + 1)
    await expect(service.checkAuth()).rejects.toMatchObject({ code: 'UNIPUS_WORKSPACE_MISMATCH' })
    expect(fetch).toHaveBeenCalledOnce()
    expect(portal.syncUnipusJwtCookie).not.toHaveBeenCalled()
    expect(service.getStatus()).toMatchObject({ authState: 'expired', accountBound: true })
  })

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
        ...auth,
        authorization: jwt,
        jwtExpire,
        refreshToken: rotatedRt,
        refreshTokenExpire: jwtExpire + 86_400_000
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
        ...auth,
        jwtExpire: loginAt - 1,
        refreshToken: initialRt,
        refreshTokenExpire: valid ? jwtExpire : loginAt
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
    let finishRestore: (value: UnipusAuthContext) => void = () => undefined
    portal.restoreUnipusSessionViaPortal.mockReturnValue(
      new Promise((resolve) => {
        finishRestore = resolve
      })
    )
    const pending = service.checkAuth()
    await vi.waitFor(() => expect(portal.restoreUnipusSessionViaPortal).toHaveBeenCalledOnce())
    const logout = service.logout()
    finishRestore({ ...auth, refreshToken: initialRt })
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
      // The silent portal reports no context when it reaches official sign-in.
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
