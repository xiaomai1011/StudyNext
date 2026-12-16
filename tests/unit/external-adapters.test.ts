import { describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import {
  clearExternalSourceData,
  decryptConnectorSecret,
  encryptConnectorSecret,
  persistExternalConnectorPayload,
  readAllExternalConnectorSnapshots,
  readExternalConnectorState,
  saveExternalConnectorState,
  type ConnectorSafeStorage
} from '../../src/main/storage/domain/external-connectors'
import {
  EXTERNAL_PLATFORM_ADAPTERS,
  getExternalPlatformAdapter,
  listExternalPlatformAdapters
} from '../../src/main/integrations/external/registry'
import {
  ExternalAuthExpiredError,
  type ExternalHttpFetcher,
  type ExternalHttpResponse,
  type ExternalPullContext
} from '../../src/main/integrations/external/types'
import { YUKETANG_PRESETS } from '../../src/shared/platform-connector'
import { UNKNOWN_DUE_AT } from '../../src/shared/constants'

const NOW = '2026-09-02T05:00:00.000Z'
const ok = (url: string, body: unknown, status = 200): ExternalHttpResponse => ({
  url,
  status,
  contentType: typeof body === 'string' ? 'text/html' : 'application/json',
  text: typeof body === 'string' ? body : JSON.stringify(body)
})

function makeFetcher(
  id: keyof typeof EXTERNAL_PLATFORM_ADAPTERS,
  config: { baseUrl?: string; presetId?: string },
  handler: (url: string, path: string, parsed: URL) => ExternalHttpResponse | undefined
) {
  const adapter = EXTERNAL_PLATFORM_ADAPTERS[id]
  const calls: Array<{ url: string; init: Parameters<ExternalHttpFetcher>[1] }> = []
  const fetcher: ExternalHttpFetcher = async (url, init) => {
    const parsed = new URL(url)
    expect(adapter.isReadOnlyRequest(parsed, init, config)).toBe(true)
    calls.push({ url, init })
    return handler(url, parsed.pathname, parsed) ?? ok(url, 'not found', 404)
  }
  return { fetcher, calls }
}

const context = (
  baseUrl: string,
  fetcher: ExternalHttpFetcher,
  extra: Partial<ExternalPullContext> = {}
): ExternalPullContext => ({ baseUrl, fetcher, nowIso: NOW, delayMs: 0, ...extra })

function fakeStorage(available = true): ConnectorSafeStorage {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`stub:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const text = buf.toString('utf8')
      if (!text.startsWith('stub:')) throw new Error('bad cipher')
      return text.slice(5)
    }
  }
}

const ro = (
  id: keyof typeof EXTERNAL_PLATFORM_ADAPTERS,
  value: string,
  method: string,
  cfg: { baseUrl?: string; presetId?: string } = {}
): boolean => EXTERNAL_PLATFORM_ADAPTERS[id].isReadOnlyRequest(new URL(value), { method }, cfg)

describe('external platform registry', () => {
  it('registers all five adapters in stable order', () => {
    const adapters = listExternalPlatformAdapters()
    expect(adapters.map((a) => a.id)).toEqual([
      'yuketang',
      'canvas',
      'mooc',
      'zhihuishu',
      'ics_subscription'
    ])
    for (const adapter of adapters) {
      expect(getExternalPlatformAdapter(adapter.id)).toBe(adapter)
      expect(adapter.manifest.id).toBe(adapter.id)
    }
  })
})

describe('read-only whitelist boundaries', () => {
  it('blocks POST, check-in, video, answer and unauthorized origins', () => {
    const yktCfg = { presetId: 'changjiang', baseUrl: YUKETANG_PRESETS.changjiang.baseUrl }
    const yktBase = 'https://changjiang.yuketang.cn'
    expect(ro('yuketang', `${yktBase}/v2/api/web/courses/list?identity=2`, 'GET', yktCfg)).toBe(
      true
    )
    expect(ro('yuketang', `${yktBase}/v2/api/web/courses/list`, 'POST', yktCfg)).toBe(false)
    expect(ro('yuketang', `${yktBase}/v2/api/web/checkin/create`, 'GET', yktCfg)).toBe(false)
    expect(ro('yuketang', 'https://evil.example.com/v2/api/web/userinfo', 'GET', yktCfg)).toBe(
      false
    )
    expect(ro('yuketang', 'https://169.254.169.254/v2/api/web/userinfo', 'GET', yktCfg)).toBe(false)
    const canvasCfg = { baseUrl: 'https://oc.sjtu.edu.cn' }
    for (const path of [
      '/api/v1/users/self',
      '/api/v1/courses?enrollment_state=active',
      '/api/v1/courses/101/assignments?per_page=50',
      '/api/v1/announcements?context_codes[]=course_101',
      '/api/v1/calendar_events'
    ])
      expect(ro('canvas', `https://oc.sjtu.edu.cn${path}`, 'GET', canvasCfg), path).toBe(true)
    expect(
      ro('canvas', 'https://oc.sjtu.edu.cn/api/v1/courses/101/assignments', 'POST', canvasCfg)
    ).toBe(false)
    expect(
      ro('canvas', 'https://oc.sjtu.edu.cn/api/v1/courses/101/submissions', 'GET', canvasCfg)
    ).toBe(false)
    expect(ro('canvas', 'https://evil.example.edu/api/v1/courses', 'GET', canvasCfg)).toBe(false)
    const rpc = 'https://www.icourse163.org/web/j/courseBean.getMyLearnedCoursePanelList.rpc'
    expect(ro('mooc', rpc, 'GET')).toBe(true)
    expect(
      ro('mooc', 'https://www.icourse163.org/web/j/mocCourseV2RpcBean.submitAnswer.rpc', 'GET')
    ).toBe(false)
    expect(ro('mooc', rpc, 'POST')).toBe(false)
    expect(ro('mooc', 'http://www.icourse163.org/home.htm', 'GET')).toBe(false)
    for (const item of [
      'https://onlineweb.zhihuishu.com/onlineweb/student/studentCourseList',
      'https://studyservice.zhihuishu.com/exam/queryExamList',
      'https://onlineservice-api.zhihuishu.com/gateway/t/v1/student/queryStudentCourseList'
    ])
      expect(ro('zhihuishu', item, 'GET'), item).toBe(true)
    for (const item of [
      'https://studyservice.zhihuishu.com/learning/videoList',
      'https://onlineservice-api.zhihuishu.com/gateway/heartbeat/saveStudyTime',
      'https://onlineweb.zhihuishu.com/exam/submitAnswer',
      'https://passport.zhihuishu.com/login'
    ])
      expect(ro('zhihuishu', item, 'GET'), item).toBe(false)
    const icsUrl = 'https://moodle.example.edu/calendar/export.php?token=abc'
    const icsCfg = { baseUrl: icsUrl }
    expect(ro('ics_subscription', icsUrl, 'GET', icsCfg)).toBe(true)
    expect(ro('ics_subscription', icsUrl, 'POST', icsCfg)).toBe(false)
    expect(
      ro(
        'ics_subscription',
        'https://moodle.example.edu/calendar/export.php?token=other',
        'GET',
        icsCfg
      )
    ).toBe(false)
    expect(
      ro('ics_subscription', 'https://169.254.169.254/latest/meta-data', 'GET', {
        baseUrl: 'https://169.254.169.254/latest/meta-data'
      })
    ).toBe(false)
    expect(() =>
      EXTERNAL_PLATFORM_ADAPTERS.ics_subscription.resolveBaseUrl({
        baseUrl: 'https://user:pass@moodle.example.edu/cal.ics'
      })
    ).toThrow()
  })
})

describe('yuketang adapter', () => {
  it('resolves presets and custom HTTPS, rejecting HTTP and link-local', () => {
    const ykt = EXTERNAL_PLATFORM_ADAPTERS.yuketang
    expect(ykt.resolveBaseUrl({ presetId: 'changjiang' })).toBe(YUKETANG_PRESETS.changjiang.baseUrl)
    expect(ykt.resolveBaseUrl({ presetId: 'hetang' })).toBe(YUKETANG_PRESETS.hetang.baseUrl)
    expect(ykt.resolveBaseUrl({ presetId: 'custom', baseUrl: 'https://ykt.school.edu.cn/' })).toBe(
      'https://ykt.school.edu.cn'
    )
    for (const bad of ['http://ykt.school.edu.cn', 'https://169.254.1.1', ''])
      expect(() => ykt.resolveBaseUrl({ presetId: 'custom', baseUrl: bad })).toThrow()
  })

  it('parses courses and homework/exam/courseware/notice logs', async () => {
    const base = YUKETANG_PRESETS.changjiang.baseUrl
    const cfg = { presetId: 'changjiang', baseUrl: base }
    const { fetcher } = makeFetcher('yuketang', cfg, (u, path) => {
      if (path === '/v2/api/web/userinfo') return ok(u, { errcode: 0, data: { name: '张三' } })
      if (path === '/v2/api/web/courses/list')
        return ok(u, {
          errcode: 0,
          data: {
            list: [
              {
                course_id: 'c1',
                classroom_id: 'r1',
                course: { name: '数据结构' },
                teacher: { name: '王老师' }
              }
            ]
          }
        })
      if (path.startsWith('/v2/api/web/logs/learn/'))
        return ok(u, {
          errcode: 0,
          data: {
            logs: [
              { id: 'l1', type: 'homework', title: '实验一', deadline: '2026-10-01T12:00:00.000Z' },
              {
                id: 'l2',
                type: 'exam',
                title: '期中考试',
                start_time: '2026-10-10T01:00:00.000Z',
                end_time: '2026-10-10T03:00:00.000Z'
              },
              {
                id: 'l3',
                type: 'courseware',
                title: '课件第一章',
                url: 'https://changjiang.yuketang.cn/c27/online_courseware/1'
              },
              {
                id: 'l4',
                type: 'notice',
                title: '课程公告',
                content: '请按时提交',
                publish_time: '2026-09-20T00:00:00.000Z'
              }
            ]
          }
        })
      return undefined
    })
    const ctx = context(base, fetcher, { presetId: 'changjiang' })
    expect(await EXTERNAL_PLATFORM_ADAPTERS.yuketang.probeSession(ctx)).toEqual({
      authenticated: true,
      accountLabel: '张三'
    })
    const payload = await EXTERNAL_PLATFORM_ADAPTERS.yuketang.pullAll(ctx)
    expect(payload.courses[0]).toMatchObject({
      name: '数据结构',
      teacher: '王老师',
      clazzId: 'r1',
      externalId: 'c1'
    })
    expect(payload.tasks[0]).toMatchObject({
      title: '实验一',
      dueAt: '2026-10-01T12:00:00.000Z',
      kind: 'homework',
      courseExternalId: 'c1'
    })
    expect(payload.exams[0]).toMatchObject({
      title: '期中考试',
      startAt: '2026-10-10T01:00:00.000Z',
      endAt: '2026-10-10T03:00:00.000Z'
    })
    expect(payload.materials[0]).toMatchObject({ name: '课件第一章', kind: 'link' })
    expect(payload.notices[0]).toMatchObject({ title: '课程公告', body: '请按时提交' })
  })

  it('aborts on 401 and errcode 50000 auth failures', async () => {
    const base = YUKETANG_PRESETS.changjiang.baseUrl
    const cfg = { presetId: 'changjiang', baseUrl: base }
    const { fetcher } = makeFetcher('yuketang', cfg, (u, path) => {
      if (path === '/v2/api/web/courses/list') return ok(u, { errcode: 50000 })
      if (path === '/v2/api/web/userinfo') return ok(u, 'denied', 401)
      return undefined
    })
    const ctx = context(base, fetcher, { presetId: 'changjiang' })
    await expect(EXTERNAL_PLATFORM_ADAPTERS.yuketang.probeSession(ctx)).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
    await expect(EXTERNAL_PLATFORM_ADAPTERS.yuketang.pullAll(ctx)).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
  })
})

describe('canvas adapter', () => {
  it('normalizes base URL and parses courses, assignments, announcements and events', async () => {
    const cfg = { baseUrl: 'https://oc.sjtu.edu.cn/' }
    const canvas = EXTERNAL_PLATFORM_ADAPTERS.canvas
    expect(canvas.resolveBaseUrl(cfg)).toBe('https://oc.sjtu.edu.cn')
    expect(canvas.resolveBaseUrl({ baseUrl: 'https://oc.sjtu.edu.cn/courses' })).toBe(
      'https://oc.sjtu.edu.cn'
    )
    const { fetcher, calls } = makeFetcher('canvas', cfg, (u, path, parsed) => {
      if (path === '/api/v1/users/self') return ok(u, { name: '李同学', short_name: '李' })
      if (path === '/api/v1/courses')
        return ok(u, [
          {
            id: 101,
            name: '操作系统',
            course_code: 'CS101',
            workflow_state: 'available',
            teachers: [{ display_name: '赵老师' }],
            html_url: 'https://oc.sjtu.edu.cn/courses/101'
          }
        ])
      if (path === '/api/v1/courses/101/assignments')
        return ok(u, [
          {
            id: 501,
            name: '作业1',
            description: '说明',
            due_at: '2026-10-01T15:59:59Z',
            html_url: 'https://oc.sjtu.edu.cn/courses/101/assignments/501',
            submission: { workflow_state: 'submitted', score: 95 },
            points_possible: 100,
            is_quiz_assignment: false
          },
          {
            id: 502,
            name: '随堂测验',
            due_at: null,
            is_quiz_assignment: true,
            submission: { workflow_state: 'unsubmitted' }
          }
        ])
      if (path === '/api/v1/announcements') {
        expect(parsed.searchParams.get('context_codes[]')).toBe('course_101')
        return ok(u, [
          {
            id: 601,
            title: '公告1',
            message: '内容',
            posted_at: '2026-09-01T00:00:00.000Z',
            html_url: 'https://oc.sjtu.edu.cn/courses/101/announcements/601',
            author: { display_name: '助教' }
          }
        ])
      }
      if (path === '/api/v1/calendar_events')
        return ok(u, [
          {
            id: 701,
            title: '期末考试',
            start_at: '2026-12-20T01:00:00.000Z',
            end_at: '2026-12-20T03:00:00.000Z',
            html_url: 'https://oc.sjtu.edu.cn/calendar/701'
          },
          {
            id: 702,
            title: '课程答疑',
            start_at: '2026-10-05T08:00:00.000Z',
            end_at: '2026-10-05T09:00:00.000Z'
          }
        ])
      return undefined
    })
    const ctx = context(cfg.baseUrl, fetcher, { apiToken: 'tok-secret' })
    expect(await canvas.probeSession(ctx)).toEqual({ authenticated: true, accountLabel: '李同学' })
    expect(calls[0]?.init?.headers?.Authorization).toBe('Bearer tok-secret')
    const payload = await canvas.pullAll(ctx)
    expect(payload.courses[0]).toMatchObject({ name: '操作系统', teacher: '赵老师' })
    expect(payload.tasks.find((t) => t.externalId === 'canvas-assignment:501')).toMatchObject({
      title: '作业1',
      dueAt: '2026-10-01T15:59:59.000Z',
      platformStatus: 'submitted',
      platformStatusKind: 'submitted',
      status: 'done',
      score: '95',
      fullScore: '100',
      sourceUrl: 'https://oc.sjtu.edu.cn/courses/101/assignments/501'
    })
    expect(payload.tasks.find((t) => t.externalId === 'canvas-assignment:502')).toMatchObject({
      kind: 'exam',
      dueAt: UNKNOWN_DUE_AT,
      platformStatusKind: 'not_submitted'
    })
    expect(payload.notices[0]).toMatchObject({ title: '公告1', sender: '助教' })
    expect(payload.exams[0]).toMatchObject({
      title: '期末考试',
      startAt: '2026-12-20T01:00:00.000Z',
      endAt: '2026-12-20T03:00:00.000Z'
    })
    expect(payload.tasks.some((t) => t.title === '课程答疑' && t.kind === 'activity')).toBe(true)
    expect(payload.warnings).toEqual([])
  })

  it('aborts pullAll on 401 auth failure', async () => {
    const cfg = { baseUrl: 'https://canvas.example.edu' }
    const { fetcher } = makeFetcher('canvas', cfg, (u, path) =>
      path === '/api/v1/courses' ? ok(u, 'unauthorized', 401) : undefined
    )
    await expect(
      EXTERNAL_PLATFORM_ADAPTERS.canvas.pullAll(context(cfg.baseUrl, fetcher, { apiToken: 'tok' }))
    ).rejects.toBeInstanceOf(ExternalAuthExpiredError)
  })
})

describe('mooc adapter', () => {
  const cfg = { baseUrl: 'https://www.icourse163.org' }
  const mooc = EXTERNAL_PLATFORM_ADAPTERS.mooc

  it('parses selected courses, quiz/peer deadlines and announcements', async () => {
    expect(mooc.resolveLoginUrl(cfg)).toBe('https://www.icourse163.org/member/login.htm')
    const { fetcher } = makeFetcher('mooc', cfg, (u, path) => {
      if (path === '/home.htm')
        return ok(u, "<html><script>var nickName = '慕课同学';</script><div>我的课程</div></html>")
      if (path === '/web/j/courseBean.getMyLearnedCoursePanelList.rpc')
        return ok(u, {
          result: {
            list: [
              { courseId: 'm1', courseName: '人工智能导论', schoolName: '某大学', termId: 't1' }
            ]
          }
        })
      if (path === '/web/j/mocCourseV2RpcBean.getCourseInfo.rpc')
        return ok(u, {
          result: {
            quizzes: [
              {
                id: 'q1',
                name: '章节测验1',
                quizEndTime: '2026-10-01T15:00:00.000Z',
                evaluationEndTime: '2026-10-08T15:00:00.000Z'
              }
            ],
            announcements: [
              {
                id: 'a1',
                title: '开课通知',
                content: '欢迎学习',
                publishTime: '2026-09-01T00:00:00.000Z'
              }
            ]
          }
        })
      return undefined
    })
    const ctx = context(cfg.baseUrl, fetcher)
    expect(await mooc.probeSession(ctx)).toEqual({ authenticated: true, accountLabel: '慕课同学' })
    const payload = await mooc.pullAll(ctx)
    expect(payload.courses[0]).toMatchObject({ name: '人工智能导论', teacher: '某大学' })
    expect(payload.tasks).toHaveLength(2)
    const quiz = payload.tasks.find((t) => t.externalId === 'mooc-quiz:q1')
    const peer = payload.tasks.find((t) => t.externalId === 'mooc-peer:q1')
    expect(quiz).toMatchObject({
      dueAt: '2026-10-01T15:00:00.000Z',
      kind: 'exam',
      courseExternalId: 'mooc-course:m1'
    })
    expect(quiz?.title).toContain('测验')
    expect(peer).toMatchObject({ dueAt: '2026-10-08T15:00:00.000Z', kind: 'homework' })
    expect(peer?.title).toContain('互评')
    expect(payload.notices[0]).toMatchObject({ title: '开课通知', body: '欢迎学习' })
  })

  it('degrades with skeleton guidance and aborts on login/risk control', async () => {
    const changed = makeFetcher('mooc', cfg, (u, path) => {
      if (path === '/web/j/courseBean.getMyLearnedCoursePanelList.rpc')
        return ok(u, { result: { list: [{ courseId: 'm1', courseName: '课程A' }] } })
      if (path === '/web/j/mocCourseV2RpcBean.getCourseInfo.rpc')
        return ok(u, { result: { unexpected: true } })
      return undefined
    })
    const payload = await mooc.pullAll(context(cfg.baseUrl, changed.fetcher))
    expect(payload.warnings?.some((w) => w.includes('导出脱敏骨架'))).toBe(true)
    const login = makeFetcher('mooc', cfg, (u, path) =>
      path === '/home.htm' ? ok(u, '<html><div>请登录后继续</div></html>') : undefined
    )
    await expect(mooc.probeSession(context(cfg.baseUrl, login.fetcher))).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
    const risk = makeFetcher('mooc', cfg, (u, path) =>
      path === '/web/j/courseBean.getMyLearnedCoursePanelList.rpc'
        ? ok(u, '<html>滑块验证</html>')
        : undefined
    )
    await expect(mooc.pullAll(context(cfg.baseUrl, risk.fetcher))).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
  })
})

describe('zhihuishu adapter', () => {
  const cfg = { baseUrl: 'https://onlineweb.zhihuishu.com' }
  const zhs = EXTERNAL_PLATFORM_ADAPTERS.zhihuishu

  it('parses courses, meeting schedule and exam deadlines with forced delay', async () => {
    expect(zhs.resolveLoginUrl(cfg)).toBe('https://passport.zhihuishu.com/login')
    const { fetcher, calls } = makeFetcher('zhihuishu', cfg, (u, path) => {
      if (path === '/gateway/t/v1/student/queryStudentCourseList')
        return ok(u, {
          code: 0,
          data: {
            nickname: '学生甲',
            list: [{ courseId: 'z1', courseName: '大学英语', teacherName: '张老师' }]
          }
        })
      if (path === '/onlineweb/student/queryOnlineMeetingList')
        return ok(u, {
          code: 0,
          data: {
            list: [
              {
                id: 'mt1',
                title: '见面课1',
                startTime: '2026-10-02T08:00:00.000Z',
                endTime: '2026-10-02T10:00:00.000Z'
              }
            ]
          }
        })
      if (path === '/studyservice/student/queryExamList')
        return ok(u, {
          code: 0,
          data: {
            list: [
              {
                id: 'ex1',
                title: '期末考试',
                startTime: '2026-12-20T01:00:00.000Z',
                endTime: '2026-12-20T03:00:00.000Z'
              }
            ]
          }
        })
      return undefined
    })
    const ctx = context(cfg.baseUrl, fetcher)
    expect(await zhs.probeSession(ctx)).toEqual({ authenticated: true, accountLabel: '学生甲' })
    const started = Date.now()
    const payload = await zhs.pullAll(ctx)
    expect(Date.now() - started).toBeGreaterThanOrEqual(600)
    expect(calls.length).toBeGreaterThanOrEqual(3)
    expect(payload.courses[0]).toMatchObject({ name: '大学英语', teacher: '张老师' })
    expect(payload.tasks.find((t) => t.externalId === 'zhihuishu-meeting:mt1')).toMatchObject({
      kind: 'activity',
      dueAt: '2026-10-02T10:00:00.000Z'
    })
    expect(payload.tasks.find((t) => t.externalId === 'zhihuishu-exam:ex1:deadline')).toMatchObject(
      { kind: 'exam', dueAt: '2026-12-20T03:00:00.000Z' }
    )
    expect(payload.exams[0]).toMatchObject({ title: '期末考试' })
  })

  it('aborts on risk-control HTML and login pages', async () => {
    const risk = makeFetcher('zhihuishu', cfg, (u, path) =>
      path === '/gateway/t/v1/student/queryStudentCourseList'
        ? ok(u, '<html>滑块验证，请稍后重试</html>')
        : undefined
    )
    await expect(zhs.probeSession(context(cfg.baseUrl, risk.fetcher))).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
    const login = makeFetcher('zhihuishu', cfg, (u, path) =>
      path === '/gateway/t/v1/student/queryStudentCourseList'
        ? ok(u, '<html><input type="password" name="pwd"></html>')
        : undefined
    )
    await expect(zhs.probeSession(context(cfg.baseUrl, login.fetcher))).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
  })
})

describe('ics subscription adapter', () => {
  const icsUrl = 'https://moodle.example.edu/calendar/export.php?token=abc'
  const ics = EXTERNAL_PLATFORM_ADAPTERS.ics_subscription
  const content = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:event-1',
    'SUMMARY:期末作业',
    'DTSTART:20261001T120000Z',
    'DESCRIPTION:提交作业',
    'CATEGORIES:现代文学',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:event-2',
    'SUMMARY:期末考试',
    'DTSTART:20261220T010000Z',
    'CATEGORIES:现代文学',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n')

  it('reuses parseIcsTasks to build courses, tasks and exams', async () => {
    const cfg = { baseUrl: icsUrl }
    const { fetcher } = makeFetcher('ics_subscription', cfg, (u) => ok(u, content))
    const ctx = context(icsUrl, fetcher)
    expect(await ics.probeSession(ctx)).toEqual({ authenticated: true, accountLabel: null })
    const payload = await ics.pullAll(ctx)
    expect(payload.courses[0]).toMatchObject({ name: '现代文学' })
    expect(payload.tasks).toHaveLength(2)
    expect(payload.tasks[0]).toMatchObject({
      title: '期末作业',
      kind: 'homework',
      dueAt: '2026-10-01T12:00:00.000Z'
    })
    expect(payload.exams[0]).toMatchObject({ title: '期末考试' })
    expect(payload.warnings).toEqual([])
  })

  it('validates ICS content and auth errors', async () => {
    const cfg = { baseUrl: icsUrl }
    const html = makeFetcher('ics_subscription', cfg, (u) => ok(u, '<html>not ics</html>'))
    await expect(ics.probeSession(context(icsUrl, html.fetcher))).rejects.toThrow(/BEGIN:VCALENDAR/)
    const denied = makeFetcher('ics_subscription', cfg, (u) => ok(u, 'denied', 403))
    await expect(ics.probeSession(context(icsUrl, denied.fetcher))).rejects.toBeInstanceOf(
      ExternalAuthExpiredError
    )
  })
})

describe('external connector persistence and secret encryption', () => {
  it('encrypts tokens at rest, masks snapshots and refuses unavailable encryption', () => {
    const storage = fakeStorage()
    const cipher = encryptConnectorSecret('secret-token-123', storage)
    expect(cipher.startsWith('enc:v1:')).toBe(true)
    expect(decryptConnectorSecret(cipher, storage)).toBe('secret-token-123')
    expect(decryptConnectorSecret(null, storage)).toBeNull()
    expect(() => encryptConnectorSecret('other', fakeStorage(false))).toThrow(
      '当前系统加密服务不可用，无法安全保存令牌，请改用官方网页登录。'
    )
    const store = new StudyNextStore(':memory:')
    try {
      saveExternalConnectorState(
        store.db,
        'canvas',
        {
          baseUrl: 'https://canvas.example.edu',
          label: '我的 Canvas',
          autoSyncEnabled: true,
          apiToken: 'secret-token-123',
          authState: 'authenticated'
        },
        storage
      )
      const raw = store.db
        .prepare("SELECT value FROM app_meta WHERE key = 'external_connector:canvas'")
        .get() as { value?: string } | undefined
      expect(raw?.value).not.toContain('secret-token-123')
      expect(raw?.value).toContain('enc:v1:')
      const state = readExternalConnectorState(store.db, 'canvas')
      expect(state.encryptedApiToken?.startsWith('enc:v1:')).toBe(true)
      expect(decryptConnectorSecret(state.encryptedApiToken, storage)).toBe('secret-token-123')
      expect(state.label).toBe('我的 Canvas')
      const snapshots = readAllExternalConnectorSnapshots(store.db)
      expect(snapshots).toHaveLength(5)
      const canvas = snapshots.find((s) => s.id === 'canvas')
      expect(canvas?.hasApiToken).toBe(true)
      expect(canvas?.label).toBe('我的 Canvas')
      expect(canvas).not.toHaveProperty('encryptedApiToken')
      expect(JSON.stringify(canvas)).not.toContain('secret-token-123')
      expect(JSON.stringify(canvas)).not.toContain('enc:v1:')
      saveExternalConnectorState(store.db, 'canvas', { apiToken: null })
      expect(readExternalConnectorState(store.db, 'canvas').encryptedApiToken).toBeNull()
      expect(
        readAllExternalConnectorSnapshots(store.db).find((s) => s.id === 'canvas')?.hasApiToken
      ).toBe(false)
    } finally {
      store.close()
    }
  })

  it('persists payloads per source and clears only the target source', () => {
    const store = new StudyNextStore(':memory:')
    try {
      const cxCourse = store.upsertProviderCourse(
        { externalId: 'cx-course', name: '学习通课程', teacher: '甲', sourceUrl: null },
        'chaoxing'
      ).course
      const upCourse = store.upsertProviderCourse(
        { externalId: 'up-course', name: 'U校园课程', teacher: '乙', sourceUrl: null },
        'unipus'
      ).course
      const baseTask = {
        description: '',
        priority: 'medium' as const,
        kind: 'homework' as const,
        reminderOffsets: [60]
      }
      const cxTask = store.createTask(
        {
          ...baseTask,
          title: '学习通任务',
          courseId: cxCourse.id,
          dueAt: '2026-10-01T00:00:00.000Z'
        },
        { source: 'chaoxing', externalId: 'cx-task' }
      )
      const upTask = store.createTask(
        {
          ...baseTask,
          title: 'U校园任务',
          courseId: upCourse.id,
          dueAt: '2026-10-02T00:00:00.000Z'
        },
        { source: 'unipus', externalId: 'up-task' }
      )
      const manualTask = store.createTask({
        ...baseTask,
        title: '本地任务',
        courseId: null,
        kind: 'other',
        dueAt: '2026-10-03T00:00:00.000Z'
      })
      const payload = {
        courses: [{ externalId: 'c1', name: 'Canvas 课程', teacher: '王老师', sourceUrl: null }],
        tasks: [
          {
            externalId: 'ct1',
            title: 'Canvas 作业',
            courseExternalId: 'c1',
            dueAt: '2026-10-05T00:00:00.000Z',
            kind: 'homework' as const
          }
        ],
        exams: [
          {
            externalId: 'ce1',
            title: 'Canvas 考试',
            courseExternalId: 'c1',
            startAt: '2026-12-20T01:00:00.000Z'
          }
        ],
        notices: [{ externalId: 'cn1', title: 'Canvas 公告', body: '内容', publishedAt: NOW }],
        materials: [
          {
            courseExternalId: 'c1',
            externalId: 'cm1',
            name: '课件.pdf',
            kind: 'file' as const,
            url: 'https://canvas.example.edu/files/1'
          }
        ]
      }
      const counts = store.persistExternalConnectorPayload('canvas', payload, NOW)
      expect(counts).toEqual({ courses: 1, tasks: 1, exams: 1, notices: 1, materials: 1 })
      persistExternalConnectorPayload(
        store.db,
        (work) => store.runInTransaction(work),
        'yuketang',
        {
          courses: [{ externalId: 'yc1', name: '雨课堂课程', teacher: '丙', sourceUrl: null }],
          tasks: [],
          exams: [],
          notices: [],
          materials: []
        },
        NOW
      )
      const canvasCourse = store.listCourses().find((c) => c.source === 'canvas')
      expect(canvasCourse).toMatchObject({ name: 'Canvas 课程', category: 'Canvas LMS' })
      const canvasTask = store.findTaskByExternalId('canvas', 'ct1')
      expect(canvasTask).toMatchObject({
        title: 'Canvas 作业',
        courseId: canvasCourse?.id,
        kind: 'homework'
      })
      expect(canvasTask?.reminders.map((r) => r.offsetMinutes).sort()).toEqual(
        [...store.getSettings().defaultReminderOffsets].sort()
      )
      expect(store.listNotices().some((n) => n.source === 'canvas')).toBe(true)
      expect(store.listExams().some((e) => e.source === 'canvas')).toBe(true)
      expect(store.listMaterials().some((m) => m.source === 'canvas')).toBe(true)
      store.clearExternalSourceData('canvas')
      expect(store.listCourses().some((c) => c.source === 'canvas')).toBe(false)
      expect(store.findTaskByExternalId('canvas', 'ct1')).toBeNull()
      expect(store.listNotices().some((n) => n.source === 'canvas')).toBe(false)
      expect(store.listExams().some((e) => e.source === 'canvas')).toBe(false)
      expect(store.listMaterials().some((m) => m.source === 'canvas')).toBe(false)
      expect(store.listCourses().some((c) => c.id === cxCourse.id)).toBe(true)
      expect(store.listCourses().some((c) => c.id === upCourse.id)).toBe(true)
      expect(store.listCourses().some((c) => c.source === 'yuketang')).toBe(true)
      expect(store.findTaskByExternalId('chaoxing', 'cx-task')?.id).toBe(cxTask.id)
      expect(store.findTaskByExternalId('unipus', 'up-task')?.id).toBe(upTask.id)
      expect(store.listTasks().some((t) => t.id === manualTask.id)).toBe(true)
      clearExternalSourceData(store.db, 'canvas')
      expect(store.listCourses().some((c) => c.source === 'canvas')).toBe(false)
    } finally {
      store.close()
    }
  })
})
