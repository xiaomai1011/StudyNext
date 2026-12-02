import { describe, expect, it } from 'vitest'
import type {
  SessionHttpClient,
  SessionHttpRequest,
  SessionHttpResponse
} from '../../src/main/integrations/chaoxing/session-client'
import {
  ChaoxingActivityClient,
  CourseActivityRequestError
} from '../../src/main/integrations/chaoxing/activities/client'
import type { CourseActivityCourse } from '../../src/main/integrations/chaoxing/activities/types'

const course: CourseActivityCourse = {
  courseKey: '200003001:100003001',
  courseId: '200003001',
  clazzId: '100003001',
  courseName: '专业认知实习',
  entryUrl: null
}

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

function response(body: string, overrides: Partial<SessionHttpResponse> = {}): SessionHttpResponse {
  return {
    status: 200,
    finalUrl: 'https://mobilelearn.chaoxing.com/v2/apis/active/student/activelist',
    body,
    transport: 'session_fetch',
    ...overrides
  }
}

function createClient(handler: (request: SessionHttpRequest) => SessionHttpResponse): {
  client: ChaoxingActivityClient
  session: FakeSession
} {
  const session = new FakeSession(handler)
  return { client: new ChaoxingActivityClient(session, { requestGapMs: 0 }), session }
}

describe('ChaoxingActivityClient', () => {
  it('requests the activity list with a read-only GET and returns parsed JSON', async () => {
    const { client, session } = createClient(() =>
      response(JSON.stringify({ result: 1, data: { activeList: [] } }))
    )
    const payload = await client.fetchActivityList(course)
    expect(payload).toEqual({ result: 1, data: { activeList: [] } })
    expect(session.requests).toHaveLength(1)
    expect(session.requests[0]?.method).toBe('GET')
    expect(session.requests[0]?.url).toContain('courseId=200003001')
    expect(session.requests[0]?.url).toContain('classId=100003001')
  })

  it('maps 401 to EXPIRED and login redirects to NOT_LOGGED_IN', async () => {
    const expired = createClient(() => response('', { status: 401 })).client
    await expect(expired.fetchActivityList(course)).rejects.toMatchObject({ code: 'EXPIRED' })

    const login = createClient(() =>
      response('{}', { finalUrl: 'https://passport2.chaoxing.com/login?refer=x' })
    ).client
    await expect(login.fetchActivityList(course)).rejects.toMatchObject({ code: 'NOT_LOGGED_IN' })
  })

  it('stops on security-verification pages and rate-limiting messages', async () => {
    const blocked = createClient(() => response('<html>安全验证</html>')).client
    await expect(blocked.fetchActivityList(course)).rejects.toMatchObject({ code: 'BLOCKED' })

    const frequent = createClient(() => response('操作过于频繁，请稍后再试')).client
    await expect(frequent.fetchActivityList(course)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('does not treat activity titles containing security words as a blocked page', async () => {
    const { client } = createClient(() =>
      response(
        JSON.stringify({
          result: 1,
          data: { activeList: [{ id: '1', nameOne: '请勿泄露验证码', activeType: 5 }] }
        })
      )
    )
    await expect(client.fetchActivityList(course)).resolves.toMatchObject({ result: 1 })
  })

  it('treats data:null as rate limited instead of an empty activity list', async () => {
    const { client } = createClient(() => response(JSON.stringify({ result: 1, data: null })))
    await expect(client.fetchActivityList(course)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })

  it('rejects non-JSON responses and invalid activity ids', async () => {
    const { client } = createClient(() => response('<html>oops</html>'))
    await expect(client.fetchActivityList(course)).rejects.toBeInstanceOf(
      CourseActivityRequestError
    )
    await expect(client.fetchActivityDetail('abc')).rejects.toMatchObject({ code: 'PARSE' })
    await expect(client.fetchAttendanceHistory(course, 'abc')).rejects.toMatchObject({
      code: 'PARSE'
    })
  })

  it('uses the attendance history endpoint with pageSize=9999', async () => {
    const { client, session } = createClient(() =>
      response(JSON.stringify({ result: 1, data: { total: 0, list: [] } }))
    )
    await client.fetchAttendanceHistory(course, '900001234')
    expect(session.requests[0]?.url).toContain('/v2/apis/signStat/getActiveList?')
    expect(session.requests[0]?.url).toContain('puid=900001234')
    expect(session.requests[0]?.url).toContain('pageSize=9999')
  })
})
