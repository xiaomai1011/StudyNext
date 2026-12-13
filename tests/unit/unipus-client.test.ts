import { describe, expect, it, vi } from 'vitest'
import { UnipusClient, type UnipusFetch } from '../../src/main/integrations/unipus/client'
import type { UnipusAuthContext } from '../../src/main/integrations/unipus/types'

const auth: UnipusAuthContext = {
  authorization: 'Bearer fixture.header.signature',
  openId: 'fixture-openid',
  schoolId: 'fixture-school',
  displayName: null,
  schoolName: null,
  jwtExpire: null
}
const signal = new AbortController().signal

describe('Unipus HTTPS client', () => {
  it('only issues named read requests with the raw authorization value and module headers', async () => {
    const fetch = vi
      .fn<UnipusFetch>()
      .mockImplementation(async () => Response.json({ code: 1, data: {} }))
    const client = new UnipusClient(fetch)
    const detail = {
      courseResourceId: 'CR',
      courseId: 'C',
      resourceId: 'R',
      courseInstanceId: 'I',
      strategyId: 'S'
    }
    await client.check(auth, signal)
    await client.courses(auth, signal)
    await client.strategy(auth, signal, 'S', 'CR')
    await client.detail(auth, signal, detail)
    await client.score(auth, signal, 'I', 'K')
    await client.materials(auth, signal, 'C?&', 'K')
    await client.homework(auth, signal, 0, 1, 50)
    await client.homeworkAggregation(auth, signal)
    await client.exams(auth, signal)
    await client.notices(auth, signal, 2, 50)
    expect(
      fetch.mock.calls.map(([url, init]) => [
        new URL(url).pathname,
        init.method,
        init.body && JSON.parse(String(init.body))
      ])
    ).toEqual([
      ['/api/portal_api/modules/platform', 'GET', undefined],
      ['/api/cmgt/course/getCourseListByStudent', 'GET', undefined],
      ['/api/tla/courseStudyStrategy/detail', 'POST', { id: 'S', courseResourceId: 'CR' }],
      ['/api/tla/courseStudy/courseDetail', 'POST', detail],
      ['/api/lsa-sc/student/score/user-score', 'POST', { courseInstanceId: 'I', classId: 'K' }],
      ['/api/cmgt/course/external-file/user/classCourseFile', 'GET', undefined],
      ['/api/hwucs/student/work/list', 'POST', { pageNum: 1, pageSize: 50, status: 0 }],
      ['/api/portal/v1/homework/student-aggregation', 'GET', undefined],
      ['/api/portal/v1/exam/student-exams', 'GET', undefined],
      ['/api/nca/notification/searchMessageList', 'POST', { pageNum: 2, pageSize: 50 }]
    ])
    expect(new URL(fetch.mock.calls[5]?.[0] ?? '').searchParams.get('courseId')).toBe('C?&')
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toMatch(/^https:\/\/(uai|ucloud)\.unipus\.cn\//)
      expect(init).toMatchObject({
        redirect: 'manual',
        cache: 'no-store',
        credentials: 'omit',
        signal: expect.any(AbortSignal)
      })
      const headers = new Headers(init.headers)
      expect(headers.get('Authorization')).toBe('fixture.header.signature')
      expect(headers.get('Cookie')).toBeNull()
      expect(headers.get('u-openid')).toBe(auth.openId)
      expect(headers.get('u-school')).toBe(auth.schoolId)
      expect(headers.get('u-app-id')).toBe(url.includes('/hwucs/') ? '34' : '39')
      expect(headers.get('u-platform')).toBe('2')
    }
  })

  it.each(['rs', 'data', 'root'])(
    'refreshes only through official SSO and parses %s',
    async (envelope) => {
      const result = {
        jwt: 'refreshed.jwt.signature',
        jwtExpire: 2_000_000_000,
        rt: 'fixture-rotated-rt',
        rtExpire: 2_100_000_000_000
      }
      const fetch = vi.fn<UnipusFetch>(async () =>
        Response.json(envelope === 'root' ? result : { code: 0, [envelope]: result })
      )
      await expect(new UnipusClient(fetch).refreshJwt('fixture-rt', signal)).resolves.toEqual({
        ...result,
        status: 'ok',
        jwtExpire: 2_000_000_000_000
      })
      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        'https://sso.unipus.cn/sso/4.0/sso/refresh_jwt',
        {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          body: '{"rt":"fixture-rt"}',
          redirect: 'manual',
          credentials: 'omit',
          cache: 'no-store',
          signal: expect.any(AbortSignal)
        }
      )
    }
  )

  it.each([
    ['HTTP auth rejection', () => new Response(null, { status: 401 }), 'rejected'],
    ['HTTP server failure', () => new Response(null, { status: 503 }), 'retryable'],
    [
      'explicit rejection in HTTP 400',
      () => Response.json({ code: 'token_invalid' }, { status: 400 }),
      'rejected'
    ],
    ['non-auth JSON error', () => Response.json({ code: 'busy', success: false }), 'retryable'],
    ['missing JWT', () => Response.json({ rs: { rt: 'fixture-rt' } }), 'retryable'],
    ['invalid JWT', () => Response.json({ jwt: 'not-a-jwt' }), 'retryable'],
    [
      'authentication failure with a JWT',
      () => Response.json({ rs: { jwt: 'old.jwt.signature', code: 'token_expired' } }),
      'rejected'
    ],
    [
      'transport failure',
      () => {
        throw new Error('rt=fixture-secret')
      },
      'retryable'
    ]
  ] as const)(
    'classifies %s without returning credentials or retrying',
    async (_label, respond, status) => {
      const fetch = vi.fn<UnipusFetch>(async () => respond())
      await expect(new UnipusClient(fetch).refreshJwt('fixture-rt', signal)).resolves.toEqual({
        status
      })
      expect(fetch).toHaveBeenCalledOnce()
    }
  )

  it.each([
    () => new Response(null, { status: 307, headers: { Location: '/sso/login' } }),
    () => new Response(null, { status: 307, headers: { Location: 'https://fixture.invalid/' } }),
    () => Response.json({ error: { message: 'Geetest required' } }, { status: 403 }),
    () => Response.json({ data: { jwt: 'old.jwt.signature', event: 'kick-v2' } }),
    () => {
      throw new Error('Redirect was cancelled')
    }
  ])(
    'reports interactive refresh failures without following redirects or returning credentials',
    async (respond) => {
      const fetch = vi.fn<UnipusFetch>(async () => respond())
      await expect(new UnipusClient(fetch).refreshJwt('fixture-rt', signal)).resolves.toEqual({
        status: 'interactive'
      })
      expect(fetch).toHaveBeenCalledOnce()
    }
  )

  it('bounds the refresh request to 15 seconds and honors caller cancellation', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const fetch = vi.fn<UnipusFetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
    )
    try {
      const client = new UnipusClient(fetch)
      const timedOut = client.refreshJwt('fixture-rt', signal)
      expect(timeout).toHaveBeenCalledExactlyOnceWith(15_000)
      deadline.abort()
      await expect(timedOut).resolves.toEqual({ status: 'retryable' })

      timeout.mockReturnValue(new AbortController().signal)
      const caller = new AbortController()
      const cancelled = client.refreshJwt('fixture-rt', caller.signal)
      caller.abort()
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      timeout.mockRestore()
    }
  })

  it('only sends courseware credentials to the fixed HTTPS GET endpoints with encoded path segments', async () => {
    const fetch = vi.fn<UnipusFetch>(async () => Response.json({ code: 0 }))
    const client = new UnipusClient(fetch)
    const instance = 'course-v3:fixture+book'
    const account = { ...auth, openId: 'fixture@openid' }
    await expect(client.courseOutline(account, signal, instance)).resolves.toEqual({ code: 0 })
    await expect(client.courseProgress(account, signal, instance)).resolves.toEqual({ code: 0 })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://ucontent.unipus.cn/course/api/course/course-v3%3Afixture%2Bbook/default',
      'https://ucontent.unipus.cn/course/api/v2/course_progress/course-v3%3Afixture%2Bbook/fixture%40openid/default/'
    ])
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' })
      expect(init.body).toBeUndefined()
      expect(init.headers).toMatchObject({
        Authorization: 'fixture.header.signature',
        'u-openid': account.openId,
        'u-school': account.schoolId,
        'u-app-id': '39',
        'u-platform': '2'
      })
    }
  })

  it.each([
    ['HTTP 401', () => new Response(null, { status: 401 })],
    ['HTTP 403', () => new Response(null, { status: 403 })],
    [
      'logout redirect',
      () => new Response(null, { status: 302, headers: { Location: '/?logout=true' } })
    ],
    [
      'SSO redirect',
      () => new Response(null, { status: 302, headers: { Location: 'https://sso.unipus.cn/cas' } })
    ],
    [
      'Geetest redirect',
      () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'https://api.geetest.com/validate' }
        })
    ],
    [
      'unknown redirect',
      () => new Response(null, { status: 307, headers: { Location: 'https://example.invalid/' } })
    ],
    [
      'API auth code',
      () => Response.json({ code: 'token_expired', message: 'fixture private details' })
    ],
    ['kick-v2 payload', () => Response.json({ code: 1, value: { event: 'kick-v2' } })],
    ['verification HTML', () => new Response('<html><h1>安全验证</h1></html>')]
  ] as const)('treats %s as expired and makes a single request', async (_label, response) => {
    const fetch = vi.fn<UnipusFetch>().mockImplementation(async () => response())
    await expect(new UnipusClient(fetch).check(auth, signal)).rejects.toMatchObject({
      code: 'UNIPUS_AUTH_EXPIRED',
      message: expect.not.stringContaining('fixture')
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not treat a non-auth check response as an expired session', async () => {
    const fetch = vi.fn<UnipusFetch>(async () => Response.json({ code: 'busy', success: false }))
    await expect(new UnipusClient(fetch).check(auth, signal)).rejects.toMatchObject({
      code: 'UNIPUS_RESPONSE'
    })
  })

  it('classifies Electron manual redirects and redacts other network errors', async () => {
    const fetch = vi
      .fn<UnipusFetch>()
      .mockRejectedValueOnce(new TypeError('Redirect was cancelled'))
      .mockRejectedValueOnce(new Error('Authorization: fixture-secret'))
    const client = new UnipusClient(fetch)
    await expect(client.courses(auth, signal)).rejects.toMatchObject({
      code: 'UNIPUS_AUTH_EXPIRED'
    })
    await expect(client.courses(auth, signal)).rejects.toMatchObject({
      code: 'UNIPUS_NETWORK',
      message: expect.not.stringContaining('fixture-secret')
    })
  })

  it('forwards abort and rejects credentials that have already expired', async () => {
    const controller = new AbortController()
    const fetch = vi.fn<UnipusFetch>().mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        })
    )
    const client = new UnipusClient(fetch)
    await expect(client.check({ ...auth, jwtExpire: 1 }, signal)).rejects.toMatchObject({
      code: 'UNIPUS_AUTH_EXPIRED'
    })
    expect(fetch).not.toHaveBeenCalled()
    const pending = client.courses(auth, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
