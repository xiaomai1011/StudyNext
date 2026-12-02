import { describe, expect, it } from 'vitest'
import {
  buildStat2JobUrl,
  buildStat2ScoreUrl,
  buildStat2SignUrl,
  buildStat2StudyDataIndexUrl,
  buildStat2WorkUrl,
  ChaoxingCookieApiClient,
  extractStat2PEnc,
  parseStat2ScoreJson,
  parseStat2StudySummary
} from '../../src/main/integrations/chaoxing/cookie-api'
import type {
  ChaoxingCookieHttpResponse,
  ChaoxingCookieRequestOptions,
  ChaoxingCookieTransport
} from '../../src/main/integrations/chaoxing/cookie-api'

// ---------------------------------------------------------------------------
// 夹具：真实 PC 会话返回结构的脱敏副本（2026-11-27 实测）
// ---------------------------------------------------------------------------

const PENC = '9f2c1ab34de5f60718293a4b5c6d7e8f'

const INDEX_HTML = `<!DOCTYPE html><html><body><form id="form1">
<input type="hidden" name="courseid" value="200003001" />
<input type="hidden" id="pEnc" value="${PENC}" />
</form></body></html>`

const scoreFixture = {
  status: true,
  data: {
    showScore: true,
    score: {
      score: '24.25',
      work: 24.25,
      video: 0,
      ceyan: 0,
      test: 0,
      attend: 0,
      bbs: 0,
      visitTime: 0,
      readTime: 0,
      active: 0,
      offline: 0,
      pbl: 0,
      liveTime: 0,
      cxClass: 0,
      videoTest: 0,
      topic: 0,
      aiEvaluate: 0,
      taskEngineScore: 0
    },
    weight: {
      weightCount: 100,
      video: 40,
      ceyan: 20,
      work: 25,
      test: 15,
      attend: 0,
      bbs: 0,
      visitTime: 0,
      readTime: 0,
      active: 0,
      offline: 0,
      offlineName: '线下成绩',
      pbl: 0,
      liveTime: 0,
      onlineTime: 0,
      aiEvaluate: 0,
      taskEngine: 0,
      customWeightList: [],
      offlineWeights: []
    },
    weightList: [
      { name: '章节任务点', value: 0 },
      { name: '章节测验', value: 0 },
      { name: '作业', value: 24.25 },
      { name: '考试', value: 0 }
    ]
  }
}

const jobFixture = {
  status: true,
  data: {
    studentCount: 46,
    jobRank: 1,
    publishJobNum: 5,
    jobPer: 60,
    jobFinishRate: 0.6,
    job: 3
  }
}

const workFixture = {
  status: true,
  data: { receivedNum: 3, finishPer: 100.0, finishCount: 3, workScore: '97' }
}

const signFixture = {
  attendanceCount: 8,
  absenceCount: 1,
  lateCount: 0,
  earlyCount: 0,
  signPer: 88.89,
  allCount: 9,
  sickCount: 0,
  overdueCount: 0
}

function jsonResponse(body: unknown, status = 200): ChaoxingCookieHttpResponse {
  return {
    ok: status < 400,
    status,
    url: 'https://stat2-ans.chaoxing.com/',
    body: JSON.stringify(body)
  }
}

function htmlResponse(body: string, status = 200): ChaoxingCookieHttpResponse {
  return { ok: status < 400, status, url: 'https://stat2-ans.chaoxing.com/study-data/index', body }
}

interface RecordedCall {
  url: string
  form?: Record<string, string>
  options?: ChaoxingCookieRequestOptions
}

class FakeTransport implements ChaoxingCookieTransport {
  readonly calls: RecordedCall[] = []

  constructor(private readonly handler: (call: RecordedCall) => ChaoxingCookieHttpResponse) {}

  async get(
    url: string,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse> {
    const call = options ? { url, options } : { url }
    this.calls.push(call)
    return this.handler(call)
  }

  async postForm(
    url: string,
    form: Record<string, string>,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse> {
    const call = options ? { url, form, options } : { url, form }
    this.calls.push(call)
    return this.handler(call)
  }
}

function pathOf(call: RecordedCall): string {
  return new URL(call.url).pathname
}

function routeStudyData(
  call: RecordedCall,
  overrides: Partial<Record<string, () => ChaoxingCookieHttpResponse>> = {}
): ChaoxingCookieHttpResponse {
  const override = overrides[pathOf(call)]
  if (override) return override()
  switch (pathOf(call)) {
    case '/study-data/index':
      return htmlResponse(INDEX_HTML)
    case '/stat2/study-data/score':
      return jsonResponse(scoreFixture)
    case '/stat2/study-data/job':
      return jsonResponse(jobFixture)
    case '/stat2/study-data/work':
      return jsonResponse(workFixture)
    case '/stat2/study-data/sign':
      return jsonResponse(signFixture)
    default:
      return jsonResponse({ status: false, msg: '未预期的地址' }, 404)
  }
}

function clientFor(
  transport: ChaoxingCookieTransport,
  now: () => number = () => Date.parse('2026-11-27T02:00:00.000Z')
): ChaoxingCookieApiClient {
  return new ChaoxingCookieApiClient(transport, { requestGapMs: 0, now })
}

const scope = {
  courseId: '200003001',
  clazzId: '100003001',
  cpi: 'cpi123',
  t: 't123',
  stuenc: 'enc123'
}

// ---------------------------------------------------------------------------
// 1. pEnc 提取
// ---------------------------------------------------------------------------

describe('extractStat2PEnc', () => {
  it('reads the hidden pEnc input by id', () => {
    expect(extractStat2PEnc(INDEX_HTML)).toBe(PENC)
  })

  it('reads the hidden pEnc input by name regardless of attribute order', () => {
    const html = `<input value="${PENC}" type="hidden" name="pEnc">`
    expect(extractStat2PEnc(html)).toBe(PENC)
  })

  it('falls back to an inline script assignment', () => {
    expect(extractStat2PEnc(`<script>var pEnc = '${PENC}';</script>`)).toBe(PENC)
    expect(extractStat2PEnc(`<script>window.cfg = { pEnc: "${PENC}" }</script>`)).toBe(PENC)
  })

  it('returns null for missing or non-hex values instead of guessing', () => {
    expect(extractStat2PEnc('<html><body>无权限</body></html>')).toBeNull()
    expect(extractStat2PEnc('')).toBeNull()
    expect(extractStat2PEnc('<input id="pEnc" value="not-a-hex-token" />')).toBeNull()
    expect(extractStat2PEnc('<input id="pEnc" value="" />')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 2. 成绩 JSON
// ---------------------------------------------------------------------------

describe('parseStat2ScoreJson', () => {
  it('maps the measured weight/score payload without inventing values', () => {
    const parsed = parseStat2ScoreJson(scoreFixture)
    expect(parsed).not.toBeNull()
    expect(parsed?.showScore).toBe(true)
    expect(parsed?.overallScore).toBe(24.25)
    expect(parsed?.maxScore).toBe(100)
    expect(parsed?.weights.map((weight) => weight.label)).toEqual([
      '章节任务点',
      '章节测验',
      '作业',
      '考试'
    ])
    expect(parsed?.weights.map((weight) => weight.weightPercent)).toEqual([40, 20, 25, 15])
    expect(parsed?.weights.map((weight) => weight.earnedScore)).toEqual([0, 0, 24.25, 0])
    expect(parsed?.weights.map((weight) => weight.fullScore)).toEqual([40, 20, 25, 15])
    expect(parsed?.weights.map((weight) => weight.key)).toEqual([
      'stat2:video',
      'stat2:ceyan',
      'stat2:work',
      'stat2:test'
    ])
  })

  it('keeps configured weights but hides the overall score when the teacher did not publish it', () => {
    const hidden = {
      status: true,
      data: { ...scoreFixture.data, showScore: false }
    }
    const parsed = parseStat2ScoreJson(hidden)
    expect(parsed?.showScore).toBe(false)
    expect(parsed?.overallScore).toBeNull()
    expect(parsed?.weights).toHaveLength(4)
  })

  it('includes custom and offline weights with clear Chinese labels', () => {
    const custom = {
      status: true,
      data: {
        showScore: true,
        score: { score: '81', offline: 12, taskEngineScore: 7 },
        weight: {
          weightCount: 100,
          offline: 20,
          offlineName: '实验报告',
          taskEngine: 10,
          customWeightList: [{ name: '课堂展示', value: 5 }],
          offlineWeights: [{ name: '实验成绩', value: 8 }]
        }
      }
    }
    const parsed = parseStat2ScoreJson(custom)
    expect(parsed?.overallScore).toBe(81)
    const labels = parsed?.weights.map((weight) => weight.label) ?? []
    expect(labels).toEqual(['实验报告', '任务引擎', '课堂展示', '实验成绩'])
    const byLabel = new Map(parsed?.weights.map((weight) => [weight.label, weight]) ?? [])
    expect(byLabel.get('实验报告')?.earnedScore).toBe(12)
    expect(byLabel.get('任务引擎')?.earnedScore).toBe(7)
    expect(byLabel.get('课堂展示')?.weightPercent).toBe(5)
    expect(byLabel.get('实验成绩')?.weightPercent).toBe(8)
  })

  it('scales full scores proportionally when the course total is not 100', () => {
    const parsed = parseStat2ScoreJson({
      status: true,
      data: {
        showScore: true,
        score: { score: '18', video: 18 },
        weight: { weightCount: 50, video: 40 }
      }
    })
    expect(parsed?.maxScore).toBe(50)
    expect(parsed?.weights[0]?.weightPercent).toBe(40)
    expect(parsed?.weights[0]?.fullScore).toBe(20)
  })

  it('falls back to weightList scores without fabricating weight percentages and preserves real 0 scores', () => {
    const parsed = parseStat2ScoreJson({
      status: true,
      data: {
        showScore: false,
        score: { score: '0' },
        weight: { weightCount: 100, video: 0, work: 0 },
        weightList: [
          { name: '章节任务点', value: 0 },
          { name: '作业', value: 24.25 }
        ]
      }
    })
    expect(parsed?.weights).toHaveLength(2)
    expect(parsed?.weights[0]?.label).toBe('章节任务点')
    expect(parsed?.weights[0]?.earnedScore).toBe(0)
    expect(parsed?.weights[0]?.weightPercent).toBeNull()
    expect(parsed?.weights[1]?.label).toBe('作业')
    expect(parsed?.weights[1]?.earnedScore).toBe(24.25)
    expect(parsed?.weights[1]?.weightPercent).toBeNull()
    expect(parsed?.weights[1]?.detail).toContain('未返回权重比例')
  })

  it('preserves explicit showScore:false even when weights and scores are empty', () => {
    const parsed = parseStat2ScoreJson({
      status: true,
      data: { showScore: false, score: {}, weight: {} }
    })
    expect(parsed).toEqual({
      weights: [],
      overallScore: null,
      maxScore: null,
      showScore: false
    })
  })

  it('returns null for unrecognised or explicitly denied payloads', () => {
    expect(parseStat2ScoreJson(null)).toBeNull()
    expect(parseStat2ScoreJson('<html></html>')).toBeNull()
    expect(parseStat2ScoreJson({})).toBeNull()
    expect(parseStat2ScoreJson({ status: false, msg: '无效权限的用户' })).toBeNull()
    expect(
      parseStat2ScoreJson({ status: true, data: { showScore: true, score: {}, weight: {} } })
    ).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 3. 学习数据汇总
// ---------------------------------------------------------------------------

describe('parseStat2StudySummary', () => {
  it('never reports fake progress for a course without any task point', () => {
    const parsed = parseStat2StudySummary({
      job: {
        status: true,
        data: {
          studentCount: 46,
          jobRank: 1,
          publishJobNum: 0,
          jobPer: 0,
          jobFinishRate: 0.0,
          job: 0
        }
      },
      work: { status: true, data: workFixture.data },
      sign: signFixture
    })
    expect(parsed).not.toBeNull()
    expect(parsed?.progressPercent).toBeNull()
    expect(parsed?.summary.jobTotal).toBe(0)
    expect(parsed?.summary.jobDone).toBe(0)
  })

  it('computes progress only when jobs were actually published', () => {
    const parsed = parseStat2StudySummary({
      job: { status: true, data: jobFixture.data }
    })
    expect(parsed?.progressPercent).toBe(60)
    expect(parsed?.summary.jobTotal).toBe(5)
    expect(parsed?.summary.jobDone).toBe(3)
  })

  it('accepts a ratio jobFinishRate when jobPer is absent', () => {
    const parsed = parseStat2StudySummary({
      job: { status: true, data: { publishJobNum: 4, jobFinishRate: 0.25 } }
    })
    expect(parsed?.progressPercent).toBe(25)
  })

  it('extracts attendance and homework metrics from the measured payloads', () => {
    const parsed = parseStat2StudySummary({
      work: { status: true, data: workFixture.data },
      sign: signFixture
    })
    expect(parsed?.summary).toEqual({
      attendanceCount: 8,
      absenceCount: 1,
      totalSignCount: 9,
      attendanceRate: 88.89,
      homeworkDone: 3,
      homeworkTotal: 3,
      homeworkAvgScore: 97,
      jobDone: null,
      jobTotal: null,
      jobRank: null,
      studentCount: null
    })
  })

  it('drops the homework average when no work was received', () => {
    const parsed = parseStat2StudySummary({
      work: { status: true, data: { receivedNum: 0, finishCount: 0, workScore: '88' } }
    })
    expect(parsed?.summary.homeworkTotal).toBe(0)
    expect(parsed?.summary.homeworkDone).toBe(0)
    expect(parsed?.summary.homeworkAvgScore).toBeNull()
  })

  it('returns null when every sub payload is missing or denied', () => {
    expect(parseStat2StudySummary({})).toBeNull()
    expect(
      parseStat2StudySummary({ job: { status: false, msg: '无效权限的用户' }, sign: null })
    ).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 4. URL 构造器
// ---------------------------------------------------------------------------

describe('stat2-ans URL builders', () => {
  it('builds the study-data index URL with the course page t/enc tokens', () => {
    const url = buildStat2StudyDataIndexUrl(
      scope.courseId,
      scope.clazzId,
      scope.cpi,
      scope.t,
      scope.stuenc
    )
    expect(url).toBeTruthy()
    const parsed = new URL(url ?? '')
    expect(parsed.origin).toBe('https://stat2-ans.chaoxing.com')
    expect(parsed.pathname).toBe('/study-data/index')
    expect(parsed.searchParams.get('courseid')).toBe('200003001')
    expect(parsed.searchParams.get('clazzid')).toBe('100003001')
    expect(parsed.searchParams.get('cpi')).toBe('cpi123')
    expect(parsed.searchParams.get('ut')).toBe('s')
    expect(parsed.searchParams.get('t')).toBe('t123')
    expect(parsed.searchParams.get('stuenc')).toBe('enc123')
  })

  it('rejects invalid identifiers and injected tokens', () => {
    expect(buildStat2StudyDataIndexUrl('abc', '2', 'cpi')).toBeNull()
    expect(buildStat2StudyDataIndexUrl('1', '2', 'bad cpi')).toBeNull()
    expect(buildStat2StudyDataIndexUrl('1', '2', '', 'bad token')).toBeNull()
    expect(buildStat2StudyDataIndexUrl('1', '2', '', null, 'bad token')).toBeNull()
    expect(buildStat2ScoreUrl('1', '2', '', 'not-hex')).toBeNull()
    expect(buildStat2JobUrl('1', '2', '', 'not-hex')).toBeNull()
    expect(buildStat2WorkUrl('1', '2', '', 'not-hex')).toBeNull()
  })

  it('builds the score/job/work URLs with pEnc and ut=s', () => {
    const scoreUrl = new URL(buildStat2ScoreUrl('1', '2', 'cpi9', PENC) ?? '')
    expect(scoreUrl.pathname).toBe('/stat2/study-data/score')
    expect(scoreUrl.searchParams.get('clazzid')).toBe('2')
    expect(scoreUrl.searchParams.get('courseid')).toBe('1')
    expect(scoreUrl.searchParams.get('cpi')).toBe('cpi9')
    expect(scoreUrl.searchParams.get('ut')).toBe('s')
    expect(scoreUrl.searchParams.get('pEnc')).toBe(PENC)
    expect(scoreUrl.searchParams.get('fromData')).toBe('1')

    const jobUrl = new URL(buildStat2JobUrl('1', '2', '', PENC) ?? '')
    expect(jobUrl.pathname).toBe('/stat2/study-data/job')
    expect(jobUrl.searchParams.get('pEnc')).toBe(PENC)
    expect(jobUrl.searchParams.get('cpi')).toBeNull()

    const workUrl = new URL(buildStat2WorkUrl('1', '2', '', PENC) ?? '')
    expect(workUrl.pathname).toBe('/stat2/study-data/work')
    expect(workUrl.searchParams.get('pEnc')).toBe(PENC)

    expect(buildStat2SignUrl()).toBe('https://stat2-ans.chaoxing.com/stat2/study-data/sign')
  })
})

// ---------------------------------------------------------------------------
// 5. 客户端端到端（假传输）
// ---------------------------------------------------------------------------

describe('ChaoxingCookieApiClient.fetchPcStudyDataOverview', () => {
  it('reads index -> pEnc -> score/job/work/sign with a same-origin referer', async () => {
    const transport = new FakeTransport((call) => routeStudyData(call))
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)

    expect(overview).not.toBeNull()
    expect(overview?.courseKey).toBe('200003001:100003001')
    expect(overview?.checkedAt).toBe('2026-11-27T02:00:00.000Z')
    expect(overview?.availability).toBe('ok')
    expect(overview?.overallScore).toBe(24.25)
    expect(overview?.maxScore).toBe(100)
    expect(overview?.progressPercent).toBe(60)
    expect(overview?.warnings).toEqual([])
    expect(overview?.weights).toHaveLength(4)
    expect(overview?.studySummary).toEqual({
      attendanceCount: 8,
      absenceCount: 1,
      totalSignCount: 9,
      attendanceRate: 88.89,
      homeworkDone: 3,
      homeworkTotal: 3,
      homeworkAvgScore: 97,
      jobDone: 3,
      jobTotal: 5,
      jobRank: 1,
      studentCount: 46
    })

    expect(transport.calls).toHaveLength(5)
    const indexUrl = transport.calls[0]?.url ?? ''
    expect(indexUrl).toContain('https://stat2-ans.chaoxing.com/study-data/index')
    const subCalls = transport.calls.slice(1)
    expect(subCalls.map(pathOf)).toEqual([
      '/stat2/study-data/score',
      '/stat2/study-data/job',
      '/stat2/study-data/work',
      '/stat2/study-data/sign'
    ])
    for (const call of subCalls) {
      expect(call.options?.referer).toBe(indexUrl)
    }

    const signCall = subCalls.find((call) => pathOf(call) === '/stat2/study-data/sign')
    expect(signCall?.form).toEqual({
      clazzid: '100003001',
      courseid: '200003001',
      cpi: 'cpi123',
      ut: 's',
      pEnc: PENC
    })
    expect(signCall?.form).not.toHaveProperty('inf_enc')
    expect(signCall?.form).not.toHaveProperty('cxsign')
  })

  it('isolates a failing sub endpoint and keeps the others', async () => {
    const transport = new FakeTransport((call) =>
      routeStudyData(call, {
        '/stat2/study-data/score': () => jsonResponse({ status: false }, 500)
      })
    )
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)

    expect(overview).not.toBeNull()
    expect(overview?.availability).toBe('partial')
    expect(overview?.overallScore).toBeNull()
    expect(overview?.weights).toEqual([])
    expect(overview?.progressPercent).toBe(60)
    expect(overview?.studySummary?.attendanceCount).toBe(8)
    expect(overview?.studySummary?.homeworkAvgScore).toBe(97)
    expect(overview?.warnings).toContain('学习通接口返回 HTTP 500')
    expect(overview?.warnings).toContain('课程总评成绩暂未获取')
    expect(transport.calls).toHaveLength(5)
  })

  it('keeps weights but reports the hidden overall score honestly', async () => {
    const transport = new FakeTransport((call) =>
      routeStudyData(call, {
        '/stat2/study-data/score': () =>
          jsonResponse({ status: true, data: { ...scoreFixture.data, showScore: false } })
      })
    )
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)

    expect(overview?.overallScore).toBeNull()
    expect(overview?.weights).toHaveLength(4)
    expect(overview?.availability).toBe('partial')
    expect(overview?.warnings).toContain('教师暂未向学生公开本课程总评分数')
    expect(overview?.studySummary?.jobRank).toBe(1)
  })

  it('returns null and stops when the index page has no pEnc', async () => {
    const transport = new FakeTransport(() =>
      htmlResponse('<html><body>无权限的用户</body></html>')
    )
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)
    expect(overview).toBeNull()
    expect(transport.calls).toHaveLength(1)
  })

  it('returns null without any request when the scope is invalid', async () => {
    const transport = new FakeTransport((call) => routeStudyData(call))
    const overview = await clientFor(transport).fetchPcStudyDataOverview({
      courseId: 'not-a-number',
      clazzId: '100003001'
    })
    expect(overview).toBeNull()
    expect(transport.calls).toHaveLength(0)
  })

  it('reports a missing POST transport for sign without discarding other data', async () => {
    const calls: RecordedCall[] = []
    const getOnly: ChaoxingCookieTransport = {
      get: async (url, options) => {
        const call = options ? { url, options } : { url }
        calls.push(call)
        return routeStudyData(call)
      }
    }
    const overview = await clientFor(getOnly).fetchPcStudyDataOverview(scope)

    expect(overview).not.toBeNull()
    expect(overview?.studySummary?.attendanceCount).toBeNull()
    expect(overview?.studySummary?.homeworkDone).toBe(3)
    expect(overview?.warnings).toContain('签到统计需要 POST 表单请求，当前会话传输不支持')
    expect(overview?.availability).toBe('partial')
    expect(calls.map(pathOf)).not.toContain('/stat2/study-data/sign')
  })

  it('marks a zero-job course as no fake progress and warns honestly', async () => {
    const transport = new FakeTransport((call) =>
      routeStudyData(call, {
        '/stat2/study-data/job': () =>
          jsonResponse({
            status: true,
            data: {
              studentCount: 46,
              jobRank: 1,
              publishJobNum: 0,
              jobPer: 0,
              jobFinishRate: 0.0,
              job: 0
            }
          })
      })
    )
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)

    expect(overview?.progressPercent).toBeNull()
    expect(overview?.studySummary?.jobTotal).toBe(0)
    expect(overview?.warnings).toContain('本课程暂无任务点，学习进度不适用')
    expect(overview?.availability).toBe('partial')
  })

  it('preserves scoreHidden when showScore:false arrives without any other stats', async () => {
    const transport = new FakeTransport((call) =>
      routeStudyData(call, {
        '/stat2/study-data/score': () =>
          jsonResponse({ status: true, data: { showScore: false, score: {}, weight: {} } }),
        '/stat2/study-data/job': () => jsonResponse({ status: false, msg: '无数据' }),
        '/stat2/study-data/work': () => jsonResponse({ status: false, msg: '无数据' }),
        '/stat2/study-data/sign': () => jsonResponse({ status: false, msg: '无数据' })
      })
    )
    const overview = await clientFor(transport).fetchPcStudyDataOverview(scope)
    expect(overview?.scoreHidden).toBe(true)
    expect(overview?.overallScore).toBeNull()
    expect(overview?.availability).toBe('partial')
    expect(overview?.warnings).toContain('教师暂未向学生公开本课程总评分数')
  })

  it('propagates AbortError instead of returning partial data when aborted mid-fetch', async () => {
    const controller = new AbortController()
    const transport = new FakeTransport((call) => {
      if (pathOf(call) === '/stat2/study-data/score') {
        controller.abort()
      }
      return routeStudyData(call)
    })
    await expect(
      clientFor(transport).fetchPcStudyDataOverview(scope, { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
