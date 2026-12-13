import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import type {
  SessionHttpClient,
  SessionHttpRequest,
  SessionHttpResponse
} from '../../src/main/integrations/chaoxing/session-client'
import { ChaoxingActivityClient } from '../../src/main/integrations/chaoxing/activities/client'
import { CourseActivityRepository } from '../../src/main/integrations/chaoxing/activities/repository'
import { ChaoxingActivityService } from '../../src/main/integrations/chaoxing/activities/service'
import type {
  CourseActivityCourse,
  CourseActivityDraft
} from '../../src/main/integrations/chaoxing/activities/types'

const course: CourseActivityCourse = {
  courseKey: '200003001:100003001',
  courseId: '200003001',
  clazzId: '100003001',
  courseName: '专业认知实习',
  entryUrl: null
}

const fixedNow = new Date('2026-11-26T04:00:00.000Z')

class FakeSession implements SessionHttpClient {
  readonly requests: SessionHttpRequest[] = []

  constructor(private readonly handler: (request: SessionHttpRequest) => SessionHttpResponse) {}

  async request(input: SessionHttpRequest): Promise<SessionHttpResponse> {
    this.requests.push(input)
    return this.handler(input)
  }

  async countCookieDomains(): Promise<number> {
    return 1
  }
}

function json(body: unknown, status = 200): SessionHttpResponse {
  return {
    status,
    finalUrl: 'https://mobilelearn.chaoxing.com/v2/apis/active/student/activelist',
    body: JSON.stringify(body),
    transport: 'session_fetch'
  }
}

function listResponse(): SessionHttpResponse {
  return json({
    result: 1,
    data: {
      activeList: [
        {
          activeId: '9001',
          nameOne: '课堂签到',
          activeType: 2,
          otherId: 0,
          ifphoto: 0,
          startTime: 1795664400,
          endTime: 1795668000,
          status: 1
        }
      ]
    }
  })
}

function detailResponse(): SessionHttpResponse {
  return json({
    result: 1,
    data: {
      activeId: '9001',
      courseId: 200003001,
      classId: 100003001,
      activeType: 2,
      otherId: 0,
      ifphoto: 1,
      ifopenAddress: 0,
      openCheckFaceFlag: 0,
      starttime: 1795664400,
      endtime: 1795668000,
      nowTime: 1795665600
    }
  })
}

function historyResponse(): SessionHttpResponse {
  return json({
    result: 1,
    data: {
      total: 1,
      list: [
        {
          activeid: '9001',
          activeType: 2,
          other_id: 0,
          userStatus: 1,
          name: '课堂签到',
          submittime: '2026-11-26 12:20:00'
        }
      ]
    }
  })
}

function createService(handler: (request: SessionHttpRequest) => SessionHttpResponse): {
  service: ChaoxingActivityService
  repository: CourseActivityRepository
  session: FakeSession
} {
  const session = new FakeSession(handler)
  const client = new ChaoxingActivityClient(session, { requestGapMs: 0 })
  const repository = new CourseActivityRepository(new DatabaseSync(':memory:'))
  const service = new ChaoxingActivityService(client, repository, { now: () => fixedNow })
  return { service, repository, session }
}

function storedDraft(overrides: Partial<CourseActivityDraft> = {}): CourseActivityDraft {
  return {
    externalId: '200003001:100003001:9001',
    courseKey: course.courseKey,
    courseId: course.courseId,
    clazzId: course.clazzId,
    courseName: course.courseName,
    activeId: '9001',
    title: '旧签到',
    kind: 'ordinary',
    status: 'active',
    participation: 'unknown',
    participationLabel: null,
    requirements: ['unknown'],
    startAt: '2026-11-26T03:40:00.000Z',
    endAt: '2026-11-26T04:40:00.000Z',
    completedAt: null,
    sourceUrl:
      'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200003001&clazzid=100003001',
    source: 'chaoxing',
    platformType: 2,
    platformOtherId: 0,
    ...overrides
  }
}

describe('ChaoxingActivityService', () => {
  it('reads list, detail and personal history, then persists an honest merged record', async () => {
    const { service, repository, session } = createService((request) => {
      if (request.url.includes('/student/activelist')) return listResponse()
      if (request.url.includes('/getPPTActiveInfo')) return detailResponse()
      if (request.url.includes('/signStat/getActiveList')) return historyResponse()
      throw new Error(`unexpected URL ${request.url}`)
    })

    const result = await service.refreshCourse(course, {
      includeHistory: true,
      puid: '900001234'
    })

    expect(result.status).toBe('ok')
    expect(result.error).toBeNull()
    expect(result.activities[0]).toMatchObject({
      kind: 'photo',
      status: 'active',
      participation: 'completed',
      participationLabel: '已签到',
      completedAt: '2026-11-26T04:20:00.000Z'
    })
    expect(session.requests).toHaveLength(3)
    expect(repository.getScan(course.courseKey)?.status).toBe('ok')
    expect(repository.getScan(course.courseKey)?.activityCount).toBe(1)
  })

  it('keeps unknown history participation instead of inventing a completed record', async () => {
    const { service, repository } = createService((request) => {
      if (request.url.includes('/student/activelist')) return listResponse()
      if (request.url.includes('/getPPTActiveInfo')) return detailResponse()
      if (request.url.includes('/signStat/getActiveList')) {
        return json({
          result: 1,
          data: {
            total: 1,
            list: [
              {
                activeid: '9001',
                activeType: 2,
                other_id: 0,
                userStatus: 0,
                name: '课堂签到',
                submittime: '2026-11-26 12:20:00'
              }
            ]
          }
        })
      }
      throw new Error(`unexpected URL ${request.url}`)
    })

    const result = await service.refreshCourse(course, {
      includeHistory: true,
      puid: '900001234'
    })
    expect(result.activities[0]).toMatchObject({ participation: 'unknown' })
    expect(repository.getByExternalId('200003001:100003001:9001')?.participation).toBe('unknown')
  })

  it('keeps the activity list when the optional history request fails', async () => {
    const { service, repository } = createService((request) => {
      if (request.url.includes('/student/activelist')) return listResponse()
      if (request.url.includes('/getPPTActiveInfo')) return detailResponse()
      if (request.url.includes('/signStat/getActiveList')) return json({}, 500)
      throw new Error(`unexpected URL ${request.url}`)
    })

    const result = await service.refreshCourse(course, {
      includeHistory: true,
      puid: '900001234'
    })
    expect(result.status).toBe('partial')
    expect(result.activities[0]?.activeId).toBe('9001')
    expect(result.warnings.join(' ')).toContain('个人签到历史读取失败')
    expect(repository.countByCourse(course.courseKey)).toBe(1)
  })

  it.each([
    { stage: 'list', httpStatus: 429, code: 'RATE_LIMITED', hasPrior: false },
    { stage: 'list', httpStatus: 401, code: 'EXPIRED', hasPrior: false },
    { stage: 'history', httpStatus: 429, code: 'RATE_LIMITED', hasPrior: true },
    { stage: 'history', httpStatus: 401, code: 'EXPIRED', hasPrior: true },
    { stage: 'history', httpStatus: 403, code: 'BLOCKED', hasPrior: true }
  ])(
    'stops refreshAll on $code from $stage without scanning later courses',
    async ({ stage, httpStatus, code, hasPrior }) => {
      const otherCourse = (courseId: string): CourseActivityCourse => ({
        ...course,
        courseId,
        courseKey: `${courseId}:${course.clazzId}`
      })
      const prior = otherCourse('200003000')
      const unattempted = [otherCourse('200003002'), otherCourse('200003003')]
      const { service, repository, session } = createService(({ url }) => {
        const route = new URL(url)
        const isHistory = route.pathname.endsWith('/signStat/getActiveList')
        if (
          route.searchParams.get('courseId') === course.courseId &&
          isHistory === (stage === 'history')
        ) {
          return json({}, httpStatus)
        }
        return isHistory ? historyResponse() : listResponse()
      })
      const result = await service.refreshAll(
        [...(hasPrior ? [prior] : []), course, ...unattempted],
        {
          includeHistory: true,
          puid: '900001234',
          detailLimitPerCourse: 0
        }
      )
      expect(result.errors).toEqual([
        { courseKey: course.courseKey, code, message: expect.any(String) }
      ])
      expect(result.results.map(({ status }) => status)).toEqual(
        hasPrior ? ['ok', 'unavailable'] : ['unavailable']
      )
      expect(result.activities.map(({ courseKey }) => courseKey)).toEqual(
        hasPrior ? [prior.courseKey] : []
      )
      expect(session.requests.map(({ url }) => new URL(url).searchParams.get('courseId'))).toEqual(
        hasPrior
          ? [prior.courseId, prior.courseId, course.courseId, course.courseId]
          : [course.courseId]
      )
      for (const later of unattempted) expect(repository.getScan(later.courseKey)).toBeNull()
    }
  )

  it('does not fetch details for non-attendance activity types', async () => {
    const { service, session } = createService((request) => {
      if (request.url.includes('/student/activelist')) {
        return json({
          result: 1,
          data: {
            activeList: [
              { activeId: '5001', name: '课堂讨论', activeType: 5, status: 1, endTime: '' }
            ]
          }
        })
      }
      throw new Error(`unexpected URL ${request.url}`)
    })
    const result = await service.refreshCourse(course)
    expect(result.status).toBe('ok')
    expect(result.activities[0]).toMatchObject({ kind: 'other', status: 'active' })
    expect(session.requests).toHaveLength(1)
  })

  it('keeps the list record and reports partial when one detail fails', async () => {
    const { service, repository } = createService((request) => {
      if (request.url.includes('/student/activelist')) return listResponse()
      if (request.url.includes('/getPPTActiveInfo')) return json({}, 500)
      throw new Error(`unexpected URL ${request.url}`)
    })

    const result = await service.refreshCourse(course)
    expect(result.status).toBe('partial')
    expect(result.warnings.join(' ')).toContain('详情读取失败')
    expect(result.activities[0]?.activeId).toBe('9001')
    expect(repository.getScan(course.courseKey)?.status).toBe('partial')
  })

  it('does not wipe stored activities when the list request fails', async () => {
    const { service, repository } = createService(() => json({}, 401))
    repository.upsertMany([storedDraft()], '2026-11-25T04:00:00.000Z')

    const result = await service.refreshCourse(course)
    expect(result.status).toBe('unavailable')
    expect(result.error?.code).toBe('EXPIRED')
    expect(repository.countByCourse(course.courseKey)).toBe(1)
    expect(repository.getScan(course.courseKey)?.status).toBe('unavailable')
  })

  it('aggregates multiple courses and reports stats without inventing completion', async () => {
    const secondCourse: CourseActivityCourse = {
      courseKey: '200004001:100004001',
      courseId: '200004001',
      clazzId: '100004001',
      courseName: '体育Ⅰ（篮球）',
      entryUrl: null
    }
    const { service } = createService((request) => {
      if (request.url.includes('courseId=200003001')) return listResponse()
      if (request.url.includes('courseId=200004001')) {
        return json({
          result: 1,
          data: { activeList: [{ activeId: '2', name: '问卷', activeType: 5, status: 1 }] }
        })
      }
      throw new Error(`unexpected URL ${request.url}`)
    })
    const result = await service.refreshCourses([course, secondCourse], {
      detailLimitPerCourse: 0
    })
    expect(result.stats.courses).toBe(2)
    expect(result.stats.activities).toBe(2)
    expect(result.stats.completed).toBe(0)
    expect(result.errors).toEqual([])
  })

  it('reports unavailable history instead of treating it as no records', async () => {
    const { service } = createService(() => json({ result: 0, errorMsg: '无此用户数据' }))
    const history = await service.readHistoryForCourse(course, '900001234')
    expect(history.available).toBe(false)
    expect(history.records).toEqual([])
  })
})

describe('ChaoxingActivityService ignore and scan health', () => {
  const ignoredCourse: CourseActivityCourse = {
    courseKey: '200004001:100004001',
    courseId: '200004001',
    clazzId: '100004001',
    courseName: '体育Ⅰ（篮球）',
    entryUrl: null
  }

  function listResponseFor(request: { url: string }): SessionHttpResponse {
    if (!request.url.includes('/student/activelist')) {
      throw new Error(`unexpected URL ${request.url}`)
    }
    return listResponse()
  }

  it('skips ignored courses in multi-course refresh but still reads an explicit course', async () => {
    const { service, repository, session } = createService(listResponseFor)
    repository.setCourseIgnored(ignoredCourse.courseKey, true)

    const result = await service.refreshCourses([course, ignoredCourse], {
      detailLimitPerCourse: 0
    })
    expect(result.results.map((item) => item.courseKey)).toEqual([course.courseKey])
    expect(result.stats.courses).toBe(1)
    expect(session.requests).toHaveLength(1)
    expect(repository.getScan(ignoredCourse.courseKey)).toBeNull()

    const explicit = await service.refreshCourse(ignoredCourse, { detailLimitPerCourse: 0 })
    expect(explicit.status).toBe('ok')
    expect(explicit.activities[0]?.courseKey).toBe(ignoredCourse.courseKey)
    expect(repository.getScan(ignoredCourse.courseKey)?.status).toBe('ok')
  })

  it('polls ignored courses again when skipIgnored is explicitly disabled', async () => {
    const { service, repository } = createService(listResponseFor)
    repository.setCourseIgnored(ignoredCourse.courseKey, true)

    const result = await service.refreshAll([course, ignoredCourse], {
      detailLimitPerCourse: 0,
      skipIgnored: false
    })
    expect(result.stats.courses).toBe(2)
    expect(repository.getScan(ignoredCourse.courseKey)?.status).toBe('ok')
  })

  it('filters ignored courses from dashboard queries while course detail still sees them', async () => {
    const { service, repository } = createService(listResponseFor)
    await service.refreshCourse(course, { detailLimitPerCourse: 0 })
    expect(service.getActivities({ excludeIgnored: true })).toHaveLength(1)

    repository.setCourseIgnored(course.courseKey, true)
    expect(service.getActivities({ excludeIgnored: true })).toEqual([])
    expect(service.getActivities({ courseKey: course.courseKey })).toHaveLength(1)
    expect(service.getIgnoredCourseKeys()).toEqual([course.courseKey])
    expect(service.isCourseIgnored(course.courseKey)).toBe(true)

    service.setCourseIgnored(course.courseKey, false)
    expect(service.getActivities({ excludeIgnored: true })).toHaveLength(1)
  })

  it('surfaces failed scans as incomplete health instead of no sign-in', async () => {
    const { service } = createService((request) => {
      if (request.url.includes('courseId=200003001')) return json({}, 401)
      if (request.url.includes('courseId=200004001')) {
        return json({ result: 1, data: { activeList: [] } })
      }
      throw new Error(`unexpected URL ${request.url}`)
    })

    await service.refreshCourses([ignoredCourse, course], { detailLimitPerCourse: 0 })
    const health = service.getScanHealth([course.courseKey, ignoredCourse.courseKey])
    expect(health).toMatchObject({
      totalScannedCourses: 2,
      okCourses: 1,
      partialCourses: 0,
      unavailableCourses: 1,
      hasIncompleteScans: true
    })
    expect(health.incompleteCourseKeys).toEqual([course.courseKey])
    expect(health.warnings.join(' ')).toContain('登录状态已失效')
    expect(health.warnings.join(' ')).toContain('不代表没有签到')
  })
})
