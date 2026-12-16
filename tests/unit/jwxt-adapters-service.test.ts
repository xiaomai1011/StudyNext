import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  JwxtAuthExpiredError,
  type JwxtAdapter,
  type JwxtHttpFetcher
} from '../../src/main/integrations/jwxt/adapter'
import { parseGenericJwxtPageHtml } from '../../src/main/integrations/jwxt/adapters/generic-page'
import {
  DEFAULT_ZFSOFT_PERIODS,
  candidateTerms,
  formatZfsoftSemester,
  isZfsoftAuthHtml,
  jwxtRowKey,
  normalizeClockTime,
  parseClockRange,
  parseZfsoftAdjustmentsResponse,
  parseZfsoftExamTime,
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftNoticesResponse,
  parseZfsoftPeriodBellTable,
  parseZfsoftPeriods,
  parseZfsoftProfileHtml,
  parseZfsoftProgressResponse,
  parseZfsoftScheduleResponse,
  parseZfsoftWeeks,
  zfsoftAdapter
} from '../../src/main/integrations/jwxt/adapters/zfsoft'
import { isJwxtReadRequest } from '../../src/main/integrations/jwxt/endpoints'
import {
  createJwxtAdapterRegistry,
  getJwxtAdapterPaths,
  getJwxtAdapterRegistration,
  listJwxtAdapters,
  resolveAutoSyncJwxtAdapter,
  supportsJwxtAutoSync,
  type JwxtAdapterRegistration
} from '../../src/main/integrations/jwxt/registry'
import { JwxtSessionService } from '../../src/main/integrations/jwxt/service'
import { upsertProviderCourse } from '../../src/main/storage/domain/courses'
import { StudyNextStore } from '../../src/main/storage/store'
import { createToolRegistry } from '../../src/mcp/tools'
import { parseScheduleWeekNumbers } from '../../src/shared/schedule-rules'
import type { CourseSession, JwxtAdapterKind } from '../../src/shared/types'

const NOW = '2026-09-02T05:00:00.000Z'
const BASE = 'http://jw.example.edu/jwglxt'
const STUDENT_ID = '203345678901'
const TERM_HTML =
  '<select id="xnm"><option value="2025">2025</option><option selected value="2026">2026</option></select><select name="xqm"><option value="3" selected>秋</option></select>'
const PROFILE =
  '<table><tr><th>姓名</th><td>测试同学</td><th>学籍状态</th><td>在读</td></tr></table>'
const SCHEDULE = {
  xsxx: { xm: '测试同学', xh: STUDENT_ID, jgmc: '测试学院', xqkssj: '2026-08-31' },
  kbList: [
    {
      kcmc: '高等数学',
      kch: 'M1',
      jxb_id: 'class-m',
      xm: '测试教师',
      xqj: 2,
      jcs: '1-2',
      zcd: '1-16周',
      cdmc: '教学楼 101'
    },
    {
      kcmc: '高等数学',
      kch: 'M1',
      jxb_id: 'class-m',
      xm: '测试教师',
      xqj: 4,
      jcs: '3-4',
      zcd: '2-16周(双)'
    }
  ]
}
const GRADES = {
  items: [
    { kcmc: '高等数学', kch: 'M1', cj: '91.5', jd: '4.1', xf: '4', xnm: 2026, xqm: 3 },
    { kcmc: '程序设计', cj: '优秀', xf: 2, ksxz: '补考' },
    { kcmc: '大学物理', cj: '不合格', sfzf: '0', ksxz: '重修' },
    { kcmc: '作废成绩', cj: 98, sfzf: '1' }
  ]
}
const EXAMS = {
  items: [
    {
      kcmc: '高等数学',
      kssj: '2026-12-28(09:00-11:00)',
      cdmc: 'A101',
      cdxqmc: '东校区',
      zwh: 8,
      ksfs: '闭卷'
    }
  ]
}
const PROGRESS = { items: [{ xfyqjd_mc: '专业必修', yqzxf: '55', hdxf: '31.5', zxxf: 3 }] }
const NOTICE =
  '<ul><li><a href="news/one.html?token=secret&amp;id=4">教务 &amp; 公告</a></li><li><a href="javascript:alert(1)">脚本</a></li><li><a href="https://elsewhere.example/">外链</a></li></ul>'
const ADJUSTMENTS = {
  items: [
    { kind: 'holiday', date: '2026-10-01', label: '国庆放假' },
    { date: '2026-10-10', kind: 'swap', sourceWeekday: 5, label: '补周五课' }
  ]
}
const GRADE_PAGE =
  '<script>example()</script><table><tr><th>课程名称</th><th>总评成绩</th><th>学分</th><th>绩点</th></tr><tr><td>数据 &amp; 科学</td><td>90</td><td>3</td><td>4</td></tr></table>'
const EXAM_PAGE =
  '<table><tr><th>科目</th><th>考试时间</th><th>考场</th><th>座位号</th></tr><tr><td>力学</td><td>2026/12/28 14:30-16:30</td><td>A202</td><td>03</td></tr></table>'
const PROGRESS_PAGE =
  '<table><tr><th>模块类别</th><th>应修学分</th><th>已获学分</th><th>在修学分</th></tr><tr><td>公共必修</td><td>10</td><td>5.5</td><td>2</td></tr></table>'
const GRID_PAGE =
  '<table><tr><th>节次</th>' +
  ['一', '二', '三', '四', '五', '六', '日'].map((day) => '<th>周' + day + '</th>').join('') +
  '</tr><tr><th>第1-2节</th><td></td><td>数据科学<br>教师：测试教师<br>地点：A202<br>1-15周(单)</td><td colspan="5"></td></tr></table>'

function result(url: string, value: unknown, status = 200) {
  return {
    url,
    status,
    contentType: typeof value === 'string' ? 'text/html' : 'application/json',
    text: typeof value === 'string' ? value : JSON.stringify(value)
  }
}
function portalFixture() {
  const overrides = new Map<string, Awaited<ReturnType<JwxtHttpFetcher>>>()
  const fetchInSession = vi.fn<JwxtHttpFetcher>(async (url, init) => {
    expect(isJwxtReadRequest(BASE, new URL(url), init ?? {})).toBe(true)
    const path = new URL(url).pathname.split('/').at(-1) ?? ''
    const response = overrides.get(path)
    if (response) return response
    const responses: Record<string, unknown> = {
      'xskbcx_cxXskbcxIndex.html': TERM_HTML,
      'xskbcx_cxXsgrkb.html': SCHEDULE,
      'cjcx_cxXsgrcj.html': GRADES,
      'kscx_cxXsksxxIndex.html': EXAMS,
      'xsxyqk_cxXsxyqkIndex.html': PROGRESS,
      'index_cxNews.html': NOTICE,
      'xskbcx_cxXstkxx.html': ADJUSTMENTS,
      'xsgrxxwh_cxXsgrxx.html': PROFILE
    }
    return path in responses ? result(url, responses[path]) : result(url, '', 404)
  })
  return {
    overrides,
    portal: {
      fetchInSession,
      openLogin: vi.fn(async () => {}),
      closeLogin: vi.fn(),
      captureActivePageHtml: vi.fn(async () => ({ url: BASE + '/grades', html: GRADE_PAGE })),
      clearSession: vi.fn(async () => {}),
      approveTrustedDomainAndResume: vi.fn(),
      suspend: vi.fn(),
      resume: vi.fn()
    }
  }
}

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose()
})

function serviceFixture(db = ':memory:', options: { loginSettleMs?: number } = {}) {
  const store = new StudyNextStore(db)
  cleanup.push(() => store.close())
  const { portal, overrides } = portalFixture()
  const onProgress = vi.fn()
  const onDataUpdated = vi.fn()
  const onFocusMainWindow = vi.fn()
  const service = new JwxtSessionService({
    store,
    portal,
    onProgress,
    onDataUpdated,
    onFocusMainWindow,
    now: () => NOW,
    delayMs: 0,
    ...(options.loginSettleMs === undefined ? {} : { loginSettleMs: options.loginSettleMs })
  })
  expect(service.configure(BASE + '/xtgl/index_initMenu.html?token=omit').status).toMatchObject({
    baseUrl: BASE,
    adapterKind: 'zfsoft',
    isHttp: true
  })
  return { store, portal, overrides, service, onProgress, onDataUpdated, onFocusMainWindow }
}

describe('ZFSoft read-only parsers', () => {
  it('parses decorated and disjoint weeks, periods, academic terms and calendar-valid China-time exams', () => {
    expect(parseZfsoftWeeks('1-16周')).toEqual({ weeks: '1-16', maxWeek: 16 })
    expect(parseZfsoftWeeks('1-15周(单)')).toEqual({ weeks: '1-15(单)', maxWeek: 15 })
    expect(parseZfsoftWeeks('2-16周（双）')).toEqual({ weeks: '2-16(双)', maxWeek: 16 })
    expect(parseZfsoftWeeks('1-8周,10-16周')).toEqual({ weeks: '1-8,10-16', maxWeek: 16 })
    expect(parseZfsoftWeeks('第3周')).toEqual({ weeks: '3', maxWeek: 3 })
    expect(parseScheduleWeekNumbers(parseZfsoftWeeks('1-3周,4-8周(双)').weeks)).toEqual([
      1, 2, 3, 4, 6, 8
    ])
    expect(parseZfsoftPeriods('1-2')).toEqual({ startTime: '08:00', endTime: '09:40' })
    expect(parseZfsoftPeriods('第5节')).toEqual({ startTime: '14:00', endTime: '14:45' })
    expect(parseZfsoftPeriods('9-12')).toEqual({ startTime: '19:00', endTime: '22:20' })
    expect(parseZfsoftPeriods('7-2').startTime).toBe('')
    expect([3, 12, 16].map((code) => formatZfsoftSemester(2026, code))).toEqual([
      '2026-2027-1',
      '2026-2027-2',
      '2026-2027-3'
    ])
    for (const raw of ['2026-12-28(09:00-11:00)', '2026-12-28 09:00~11:00'])
      expect(parseZfsoftExamTime(raw)).toEqual({
        startAt: '2026-12-28T01:00:00.000Z',
        endAt: '2026-12-28T03:00:00.000Z'
      })
    expect(parseZfsoftExamTime('2026/12/28 14:30-16:30').endAt).toBe('2026-12-28T08:30:00.000Z')
    expect(parseZfsoftExamTime('2026-02-30(09:00-11:00)').startAt).toBeNull()
  })

  it('keeps January in the autumn term of the previous academic year when guessing terms', () => {
    expect(candidateTerms(null, '2027-01-10T04:00:00.000Z')).toEqual([
      { xnm: '2026', xqm: '3' },
      { xnm: '2025', xqm: '12' }
    ])
  })

  it('parses all modules without retaining the raw student ID or unsafe notice URLs', () => {
    const schedule = parseZfsoftScheduleResponse(SCHEDULE, NOW)
    expect(schedule.courses).toHaveLength(1)
    expect(schedule.courses[0]).toMatchObject({
      maxWeek: 16,
      semesterStart: '2026-08-31',
      schedule: [
        { weekday: 2, weeks: '1-16' },
        { weekday: 4, weeks: '2-16(双)' }
      ]
    })
    expect(schedule.fallbackProfile?.studentIdMasked).toBe('2033****8901')
    const grades = parseZfsoftGradesResponse(GRADES, NOW)
    expect(grades).toMatchObject([
      { numericScore: 91.5, gpa: 4.1, passed: true, retake: false },
      { score: '优秀', numericScore: null, passed: true, retake: true },
      { score: '不合格', passed: false, retake: true }
    ])
    expect(parseZfsoftExamsResponse(EXAMS, NOW)[0]).toMatchObject({
      location: 'A101',
      campus: '东校区',
      seatNumber: '8',
      mode: '闭卷'
    })
    expect(parseZfsoftProgressResponse(PROGRESS, NOW)[0]).toMatchObject({
      requiredCredits: 55,
      earnedCredits: 31.5,
      inProgressCredits: 3,
      remainingCredits: 23.5
    })
    expect(parseZfsoftProgressResponse(PROGRESS_PAGE, NOW)[0]?.category).toBe('公共必修')
    expect(parseZfsoftNoticesResponse(NOTICE, BASE, NOW)).toMatchObject([
      { url: BASE + '/news/one.html', title: '教务 & 公告' }
    ])
    expect(
      parseZfsoftNoticesResponse(
        { items: [{ bt: '通知', fbrq: '2026-09-01', url: 'https://user:pass@jw.example.edu/' }] },
        BASE,
        NOW
      )[0]
    ).toMatchObject({
      url: null,
      publishedAt: '2026-08-31T16:00:00.000Z'
    })
    expect(parseZfsoftAdjustmentsResponse(ADJUSTMENTS, NOW)).toMatchObject([
      { kind: 'holiday', date: '2026-10-01' },
      { kind: 'swap', sourceWeekday: 5 }
    ])
    expect(
      parseZfsoftProfileHtml(PROFILE + '<label>学号</label><input value="' + STUDENT_ID + '">', NOW)
    ).toMatchObject({
      studentName: '测试同学',
      studentIdMasked: '2033****8901',
      statusLabel: '在读'
    })
  })

  it('recognizes redirects and login/challenge HTML but not script strings on a timetable page', () => {
    for (const url of [
      BASE + '/xtgl/login_slogin.html',
      'https://sso.example.edu/cas/login',
      'https://sso.example.edu/authserver/verify'
    ]) {
      expect(isZfsoftAuthHtml('', url)).toBe(true)
    }
    for (const html of [
      '<form><input id="yhm"><input id="mm"></form>',
      '<html><title>统一身份认证</title></html>',
      '<input name="captchaCode">',
      '<form>请完成安全验证</form>'
    ])
      expect(isZfsoftAuthHtml(html, BASE)).toBe(true)
    expect(isZfsoftAuthHtml('<script>"<input id=yzm>"</script><p>课表</p>', BASE)).toBe(false)
  })

  it('rejects write-shaped targets and parameters independently of adapter orchestration', () => {
    const url = new URL(BASE + '/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151')
    expect(isJwxtReadRequest(BASE, url, { method: 'POST', body: 'xnm=2026&xqm=3&kzlx=ck' })).toBe(
      true
    )
    for (const body of [
      'kzlx=save',
      'kzlx=ck&kzlx=save',
      'kzlx=ck&password=value',
      'kzlx=ck&__proto__=x'
    ])
      expect(isJwxtReadRequest(BASE, url, { method: 'POST', body })).toBe(false)
    expect(isJwxtReadRequest(BASE, new URL(BASE + '/xk/save.html'), {})).toBe(false)
  })

  it('allows only the four read-only bell-time endpoints and blocks write-shaped bodies', () => {
    const bellPost = new URL(BASE + '/kbcx/xskbcx_cxRjc.html?gnmkdm=N2151')
    const bellGet = new URL(BASE + '/kbcx/xskbcx_cxRjc.html?gnmkdm=N2151')
    const fallbackPost = new URL(BASE + '/kbcx/cxRjc.html?gnmkdm=N2151')
    const fallbackGet = new URL(BASE + '/kbcx/cxRjc.html?gnmkdm=N2151')
    expect(
      isJwxtReadRequest(BASE, bellPost, { method: 'POST', body: 'xnm=2026&xqm=3&kzlx=ck' })
    ).toBe(true)
    expect(isJwxtReadRequest(BASE, bellGet, { method: 'GET' })).toBe(true)
    expect(
      isJwxtReadRequest(BASE, fallbackPost, { method: 'POST', body: 'xnm=2026&xqm=12&kzlx=ck' })
    ).toBe(true)
    expect(isJwxtReadRequest(BASE, fallbackGet, { method: 'GET' })).toBe(true)
    for (const body of ['kzlx=save', 'kzlx=ck&password=value', 'xnm=2026&xqm=3'])
      expect(isJwxtReadRequest(BASE, bellPost, { method: 'POST', body })).toBe(false)
    expect(isJwxtReadRequest(BASE, bellGet, { method: 'GET', body: 'kzlx=ck' })).toBe(false)
    expect(isJwxtReadRequest(BASE, fallbackGet, { method: 'GET', body: 'kzlx=ck' })).toBe(false)
  })

  it('uses fallback endpoints and paces sequential, abortable read-only queries', async () => {
    const { portal, overrides } = portalFixture()
    overrides.set('xskbcx_cxXsgrkb.html', result(BASE, '', 404))
    overrides.set('xskbcx_cxXsKb.html', result(BASE, SCHEDULE))
    overrides.set('cjcx_cxXsgrcj.html', result(BASE, { error: 'unknown payload' }))
    overrides.set('cjcx_cxDgXscj.html', result(BASE, GRADES))
    expect(
      await zfsoftAdapter.pullAll(BASE, portal.fetchInSession, { nowIso: NOW, delayMs: 0 })
    ).toMatchObject({ grades: { state: 'valid' }, schedule: { state: 'valid' } })
    expect(
      portal.fetchInSession.mock.calls.find(([url]) => url.includes('cxXsKb'))?.[1]?.body
    ).toBe('xnm=2026&xqm=3&kzlx=ck')
  })

  it('falls back across candidate terms when the portal defaults to next semester', async () => {
    const indexHtml =
      '<select id="xnm"><option value="2026" selected>2026</option></select><select id="xqm"><option value="12" selected>春</option><option value="3">秋</option></select>'
    const fetchInSession = vi.fn<JwxtHttpFetcher>(async (url, init) => {
      expect(isJwxtReadRequest(BASE, new URL(url), init ?? {})).toBe(true)
      const path = new URL(url).pathname.split('/').at(-1) ?? ''
      const form = new URLSearchParams(init?.body ?? '')
      const term = `${form.get('xnm') ?? ''}/${form.get('xqm') ?? ''}`
      switch (path) {
        case 'xskbcx_cxXskbcxIndex.html':
          return result(url, indexHtml)
        case 'xskbcx_cxXsgrkb.html':
          return result(
            url,
            form.get('xqm') === '12'
              ? { xsxx: { xm: '回退同学', xh: STUDENT_ID }, kbList: [] }
              : SCHEDULE
          )
        case 'xskbcx_cxXstkxx.html':
          return result(url, ADJUSTMENTS)
        case 'cjcx_cxXsgrcj.html':
          return result(url, GRADES)
        case 'kscx_cxXsksxxIndex.html':
          return result(url, term === '2026/3' ? EXAMS : { items: [] })
        case 'xsxyqk_cxXsxyqkIndex.html':
          return result(url, PROGRESS)
        case 'index_cxNews.html':
          return result(url, NOTICE)
        default:
          return result(url, '', 404)
      }
    })
    const pulled = await zfsoftAdapter.pullAll(BASE, fetchInSession, { nowIso: NOW, delayMs: 0 })
    expect(pulled.schedule).toMatchObject({
      state: 'valid',
      data: { courses: [{ name: '高等数学' }] }
    })
    expect(pulled.exams).toMatchObject({
      state: 'valid',
      data: [{ semester: '2026-2027-1' }]
    })
    expect(pulled.profile).toMatchObject({
      state: 'valid',
      data: {
        studentName: '回退同学',
        studentIdMasked: '2033****8901',
        currentTerm: '2026-2027-1'
      }
    })
    expect(
      fetchInSession.mock.calls
        .filter(([url]) => url.includes('cxXsgrkb'))
        .map(([, init]) => init?.body)
    ).toEqual(['xnm=2026&xqm=12&kzlx=ck', 'xnm=2026&xqm=3&kzlx=ck'])
  })

  it('falls back to all-term and alternate exam endpoints when a term query is empty or missing', async () => {
    const empty = { items: [] }
    const baseResponses: Record<string, unknown> = {
      'xskbcx_cxXskbcxIndex.html': TERM_HTML,
      'xskbcx_cxXsgrkb.html': SCHEDULE,
      'xskbcx_cxXstkxx.html': ADJUSTMENTS,
      'cjcx_cxXsgrcj.html': GRADES,
      'xsxyqk_cxXsxyqkIndex.html': PROGRESS,
      'index_cxNews.html': NOTICE,
      'xsgrxxwh_cxXsgrxx.html': PROFILE
    }
    const fetchAllTerms = vi.fn<JwxtHttpFetcher>(async (url, init) => {
      expect(isJwxtReadRequest(BASE, new URL(url), init ?? {})).toBe(true)
      const parsedUrl = new URL(url)
      const path = parsedUrl.pathname.split('/').at(-1) ?? ''
      const form = new URLSearchParams(init?.body ?? '')
      if (path === 'kscx_cxXsksxxIndex.html')
        return result(
          url,
          parsedUrl.searchParams.get('gnmkdm') === 'N358105' &&
            form.get('xnm') === '' &&
            form.get('xqm') === ''
            ? EXAMS
            : empty
        )
      return path in baseResponses ? result(url, baseResponses[path]) : result(url, '', 404)
    })
    const pulled = await zfsoftAdapter.pullAll(BASE, fetchAllTerms, { nowIso: NOW, delayMs: 0 })
    expect(pulled.exams).toMatchObject({ state: 'valid' })
    expect(
      fetchAllTerms.mock.calls
        .filter(([url]) => url.includes('kscx_cxXsksxxIndex.html'))
        .map(([url, init]) => [new URL(url).searchParams.get('gnmkdm'), init?.body])
    ).toEqual([
      ['N358105', 'xnm=2026&xqm=3&_search=false&queryModel.showCount=100&queryModel.currentPage=1'],
      ['N358105', 'xnm=&xqm=&_search=false&queryModel.showCount=100&queryModel.currentPage=1']
    ])

    const fetchAlt = vi.fn<JwxtHttpFetcher>(async (url, init) => {
      expect(isJwxtReadRequest(BASE, new URL(url), init ?? {})).toBe(true)
      const parsedUrl = new URL(url)
      const path = parsedUrl.pathname.split('/').at(-1) ?? ''
      if (path === 'kscx_cxXsksxxIndex.html') {
        if (parsedUrl.searchParams.get('gnmkdm') === 'N358110') return result(url, EXAMS)
        return result(url, '', 404)
      }
      return path in baseResponses ? result(url, baseResponses[path]) : result(url, '', 404)
    })
    const alternate = await zfsoftAdapter.pullAll(BASE, fetchAlt, { nowIso: NOW, delayMs: 0 })
    expect(alternate.exams).toMatchObject({ state: 'valid' })
    expect(fetchAlt.mock.calls.some(([url]) => url.includes('gnmkdm=N358110'))).toBe(true)
  })

  it('parses real ZFSoft exam time variants and separate date/time fields', () => {
    const expected = {
      startAt: '2026-12-28T01:00:00.000Z',
      endAt: '2026-12-28T03:00:00.000Z'
    }
    for (const raw of [
      '2026-12-28 星期一 09:00-11:00',
      '2026-12-28(周一) 09:00-11:00',
      '第18周 周一 2026-12-28 09:00-11:00',
      '2026-12-28 09:00 至 2026-12-28 11:00',
      '星期一 2026年12月28日 09:00-11:00'
    ])
      expect(parseZfsoftExamTime(raw)).toEqual(expected)
    expect(parseZfsoftExamTime('2026-12-28(14:30:00-16:30:00)')).toEqual({
      startAt: '2026-12-28T06:30:00.000Z',
      endAt: '2026-12-28T08:30:00.000Z'
    })
    expect(parseZfsoftExamTime('2026-02-30(09:00-11:00)')).toEqual({
      startAt: null,
      endAt: null
    })
    expect(parseZfsoftExamTime('2026-12-28 25:00-26:00')).toEqual({
      startAt: null,
      endAt: null
    })
    const [exam] = parseZfsoftExamsResponse(
      {
        items: [
          {
            kcmc: '力学',
            ksrq: '2026-12-28',
            kssjd: '14:30-16:30',
            jsmc: 'B202',
            ksxqmc: '西校区',
            zwxh: '12',
            khfs: '开卷'
          }
        ]
      },
      NOW
    )
    expect(exam).toMatchObject({
      startAt: '2026-12-28T06:30:00.000Z',
      endAt: '2026-12-28T08:30:00.000Z',
      location: 'B202',
      campus: '西校区',
      seatNumber: '12',
      mode: '开卷'
    })
  })

  it('prefixes generic ZFSoft exam batch titles with the course name once', () => {
    const parsed = parseZfsoftExamsResponse(
      {
        items: [
          { kcmc: '程序设计基础', ksmc: '期末考', kssj: '2026-12-28(09:00-11:00)' },
          { kcmc: '高等数学', ksmc: '高等数学期末考试', kssj: '2026-12-29(09:00-11:00)' },
          { kcmc: '大学物理', kssj: '2026-12-30(09:00-11:00)' }
        ]
      },
      NOW
    )
    expect(parsed.map((exam) => exam.title)).toEqual([
      '程序设计基础 · 期末考',
      '高等数学期末考试',
      '大学物理'
    ])
  })

  it('keeps exam ids stable when display titles add the course-name prefix', () => {
    const [exam] = parseZfsoftExamsResponse(
      {
        items: [
          {
            kcmc: '高等数学',
            ksmc: '期末考',
            kssj: '2026-12-28(09:00-11:00)',
            cdmc: 'A101',
            ksfs: '闭卷'
          }
        ]
      },
      NOW,
      '2026-2027-1'
    )
    expect(exam?.title).toBe('高等数学 · 期末考')
    expect(exam?.id).toBe(
      jwxtRowKey('2026-2027-1', '高等数学', '期末考', '2026-12-28T01:00:00.000Z', 'A101', '闭卷')
    )
  })

  it('parses ZFSoft 9.x Bootstrap profile markup and col_* fields with masked student ID', () => {
    const bootstrap = `
      <div class="form-group"><label class="col-sm-4 control-label">姓名：</label><div class="col-sm-8"><p class="form-control-static">王小明</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">学号：</label><div class="col-sm-8"><p class="form-control-static">${STUDENT_ID}</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">学院：</label><div class="col-sm-8"><p class="form-control-static">信息学院</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">专业：</label><div class="col-sm-8"><p class="form-control-static">软件工程</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">班级：</label><div class="col-sm-8"><p class="form-control-static">软工2301</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">年级：</label><div class="col-sm-8"><p class="form-control-static">2023</p></div></div>
      <div class="form-group"><label class="col-sm-4 control-label">学籍状态：</label><div class="col-sm-8"><p class="form-control-static">在读</p></div></div>
    `
    const bootstrapProfile = parseZfsoftProfileHtml(bootstrap, NOW)
    expect(bootstrapProfile).toMatchObject({
      studentName: '王小明',
      studentIdMasked: '2033****8901',
      college: '信息学院',
      major: '软件工程',
      className: '软工2301',
      gradeYear: '2023',
      statusLabel: '在读'
    })
    expect(JSON.stringify(bootstrapProfile)).not.toContain(STUDENT_ID)
    const columnProfile = parseZfsoftProfileHtml(
      `<div class="row">
        <div class="col-sm-8" id="col_xm"><p class="form-control-static">李同学</p></div>
        <span id="col_xh">${STUDENT_ID}</span>
        <div id="col_jg_id">理学院</div>
        <p id="col_zyh_id">数学</p>
        <span id="col_bh_id">数学2301</span>
        <span id="col_njdm_id">2023</span>
        <span id="col_xjztdm">在读</span>
      </div>`,
      NOW
    )
    expect(columnProfile).toMatchObject({
      studentName: '李同学',
      studentIdMasked: '2033****8901',
      college: '理学院',
      major: '数学',
      className: '数学2301',
      gradeYear: '2023',
      statusLabel: '在读'
    })
    expect(JSON.stringify(columnProfile)).not.toContain(STUDENT_ID)
  })

  it('filters ZFSoft notice navigation links and extracts dates from HTML notices', () => {
    const notices = parseZfsoftNoticesResponse(
      `<ul>
        <li><a href="xwck_cxMoreXwList.html">更多</a></li>
        <li><a href="/jwglxt/xtgl/notice1.html">【通知】选课安排 2026-09-10</a></li>
        <li><a href="/jwglxt/xtgl/notice2.html">考试安排</a><span class="time">2026-09-11</span></li>
        <li><a href="/jwglxt/xtgl/notice3.html">查看更多</a></li>
      </ul>`,
      BASE,
      NOW
    )
    expect(notices).toHaveLength(2)
    expect(notices).toMatchObject([
      {
        title: '【通知】选课安排',
        url: BASE + '/xtgl/notice1.html',
        publishedAt: '2026-09-09T16:00:00.000Z'
      },
      {
        title: '考试安排',
        url: BASE + '/xtgl/notice2.html',
        publishedAt: '2026-09-10T16:00:00.000Z'
      }
    ])
  })

  it('normalizes clock ranges and parses official bell tables from JSON and HTML', () => {
    expect(DEFAULT_ZFSOFT_PERIODS).toHaveLength(12)
    expect(DEFAULT_ZFSOFT_PERIODS[0]).toEqual(['08:00', '08:45'])
    expect(normalizeClockTime('8:5')).toBe('08:05')
    expect(normalizeClockTime(' 23:59 ')).toBe('23:59')
    expect(normalizeClockTime('24:00')).toBe('')
    expect(normalizeClockTime('12:60')).toBe('')
    expect(parseClockRange('8:30-9:15')).toEqual({ startTime: '08:30', endTime: '09:15' })
    expect(parseClockRange('08:30~09:15')).toEqual({ startTime: '08:30', endTime: '09:15' })
    expect(parseClockRange('第1节 08:30—09:15')).toEqual({
      startTime: '08:30',
      endTime: '09:15'
    })
    expect(parseClockRange('10:00-09:00')).toEqual({ startTime: '', endTime: '' })
    expect(parseClockRange('25:00-26:00')).toEqual({ startTime: '', endTime: '' })
    expect(
      parseZfsoftPeriods(
        '1-2',
        new Map([
          [1, ['08:20', '09:05']],
          [2, ['09:15', '10:00']]
        ])
      )
    ).toEqual({ startTime: '08:20', endTime: '10:00' })

    const jcList = [
      { jcdm: '1', kssj: '08:20', jssj: '09:05' },
      { jcdm: '2', kssj: '09:15', jssj: '10:00' },
      { jcdm: '3', kssj: '10:20', jssj: '11:05' },
      { jcdm: '4', kssj: '11:15', jssj: '12:00' }
    ]
    expect(parseZfsoftPeriodBellTable({ jcList }).get(2)).toEqual(['09:15', '10:00'])
    expect(
      parseZfsoftPeriodBellTable({
        sjdList: [
          { jc: 1, sjd: '08:20-09:05' },
          { jc: 2, sjd: '09:15-10:00' },
          { jc: 3, sjd: '10:20-11:05' },
          { jc: 4, sjd: '11:15-12:00' }
        ]
      }).get(1)
    ).toEqual(['08:20', '09:05'])
    expect(
      parseZfsoftPeriodBellTable({
        skjcList: [
          { xh: '1', jcsj: '08:20-09:05' },
          { xh: '2', jcsj: '09:15-10:00' },
          { xh: '3', jcsj: '10:20-11:05' },
          { xh: '4', jcsj: '11:15-12:00' }
        ]
      }).size
    ).toBe(4)
    const htmlTable = `<table>
      <tr><th>节次</th><th>时间</th></tr>
      <tr><td>第1节</td><td>08:30-09:15</td></tr>
      <tr><td>2</td><td>09:25</td><td>10:10</td></tr>
      <tr><td>第3节</td><td>10:30-11:15</td></tr>
      <tr><td>4</td><td>11:25-12:10</td></tr>
    </table>`
    const htmlBell = parseZfsoftPeriodBellTable(htmlTable)
    expect([...htmlBell.entries()]).toEqual([
      [1, ['08:30', '09:15']],
      [2, ['09:25', '10:10']],
      [3, ['10:30', '11:15']],
      [4, ['11:25', '12:10']]
    ])
    for (const dirty of [
      `<table>
        <tr><td>1</td><td>08:30-09:15</td></tr>
        <tr><td>2</td><td>08:20-09:05</td></tr>
        <tr><td>3</td><td>10:30-11:15</td></tr>
        <tr><td>4</td><td>11:25-12:10</td></tr>
      </table>`,
      `<table>
        <tr><td>1</td><td>08:30-09:15</td></tr>
        <tr><td>2</td><td>09:25-10:10</td></tr>
        <tr><td>3</td><td>10:30-11:15</td></tr>
      </table>`,
      `<table>
        <tr><td>1</td><td>08:30-09:15</td></tr>
        <tr><td>2</td><td>25:00-26:00</td></tr>
        <tr><td>3</td><td>10:30-11:15</td></tr>
        <tr><td>4</td><td>11:25-12:10</td></tr>
      </table>`,
      `<table>
        <tr><td>1</td><td>08:30-08:40</td></tr>
        <tr><td>2</td><td>09:25-10:10</td></tr>
        <tr><td>3</td><td>10:30-11:15</td></tr>
        <tr><td>4</td><td>11:25-12:10</td></tr>
      </table>`,
      `<table>
        <tr><td>1</td><td>08:00-11:00</td></tr>
        <tr><td>2</td><td>11:25-12:10</td></tr>
        <tr><td>3</td><td>14:00-14:45</td></tr>
        <tr><td>4</td><td>15:00-15:45</td></tr>
      </table>`
    ])
      expect(parseZfsoftPeriodBellTable(dirty).size).toBe(0)
  })

  it('keeps HTML bell tables independent and rejects overlapping or conflicting periods', () => {
    const html = `<table>
      <tr><th>节次</th><th>上课时间</th></tr>
      <tr><td>1</td><td>08:30-09:15</td></tr>
      <tr><td>2</td><td>09:25-10:10</td></tr>
      <tr><td>3</td><td>10:30-11:15</td></tr>
      <tr><td>4</td><td>11:25-12:10</td></tr>
    </table>
    <table>
      <tr><td>通知</td></tr>
      <tr><td>1</td><td>08:00-09:00</td></tr>
    </table>`
    expect([...parseZfsoftPeriodBellTable(html).entries()]).toEqual([
      [1, ['08:30', '09:15']],
      [2, ['09:25', '10:10']],
      [3, ['10:30', '11:15']],
      [4, ['11:25', '12:10']]
    ])
    const overlapping = `<table>
      <tr><th>节次</th><th>时间</th></tr>
      <tr><td>1</td><td>08:00-09:10</td></tr>
      <tr><td>2</td><td>09:00-09:45</td></tr>
      <tr><td>3</td><td>10:00-10:45</td></tr>
      <tr><td>4</td><td>11:00-11:45</td></tr>
    </table>`
    expect(parseZfsoftPeriodBellTable(overlapping).size).toBe(0)
    const conflicting = `<table>
      <tr><th>节次</th><th>时间</th></tr>
      <tr><td>1</td><td>08:00-08:45</td></tr>
      <tr><td>1</td><td>08:05-08:50</td></tr>
      <tr><td>2</td><td>08:55-09:40</td></tr>
      <tr><td>3</td><td>10:00-10:45</td></tr>
      <tr><td>4</td><td>10:55-11:40</td></tr>
    </table>`
    expect(parseZfsoftPeriodBellTable(conflicting).size).toBe(0)
  })

  it('parses wrapped and flat key-value bell tables and inline script arrays strictly', () => {
    const flat = {
      '1': '08:30-09:15',
      '2': '09:25-10:10',
      '3': '10:30-11:15',
      '4': '11:25-12:10'
    }
    const expected = [
      [1, ['08:30', '09:15']],
      [2, ['09:25', '10:10']],
      [3, ['10:30', '11:15']],
      [4, ['11:25', '12:10']]
    ]
    expect([...parseZfsoftPeriodBellTable(flat).entries()]).toEqual(expected)
    expect([...parseZfsoftPeriodBellTable({ data: flat }).entries()]).toEqual(expected)
    expect([...parseZfsoftPeriodBellTable(JSON.stringify(flat)).entries()]).toEqual(expected)
    expect(parseZfsoftPeriodBellTable({ ...flat, '2': '09:10-09:55' }).size).toBe(0)
    const rows = [
      { jcdm: '1', kssj: '08:20', jssj: '09:05' },
      { jcdm: '2', kssj: '09:15', jssj: '10:00' },
      { jcdm: '3', kssj: '10:20', jssj: '11:05' },
      { jcdm: '4', kssj: '11:15', jssj: '12:00' }
    ]
    for (const wrapped of [{ items: rows }, { rows }, { list: rows }, { data: rows }])
      expect(parseZfsoftPeriodBellTable(wrapped).get(2)).toEqual(['09:15', '10:00'])
    const scriptHtml = `<html><body><script>
      var jcList = [
        {jcdm: '1', kssj: '08:30', jssj: '09:15'},
        {jc: 2, sjd: '09:25-10:10'},
        {"jcdm":"3","kssj":"10:30","jssj":"11:15"},
        {jcdm: '4', kssj: '11:25', jssj: '12:10'}
      ];
    </script></body></html>`
    expect([...parseZfsoftPeriodBellTable(scriptHtml).entries()]).toEqual(expected)
    const overlappingScript = `<script>var bell = [
      {jcdm:'1',kssj:'08:30',jssj:'09:20'},
      {jcdm:'2',kssj:'09:15',jssj:'10:00'},
      {jcdm:'3',kssj:'10:30',jssj:'11:15'},
      {jcdm:'4',kssj:'11:25',jssj:'12:10'}
    ];</script>`
    expect(parseZfsoftPeriodBellTable(overlappingScript).size).toBe(0)
  })

  it('never merges bell periods across JSON containers or separate script arrays', () => {
    const early = [
      { jcdm: '1', kssj: '08:00', jssj: '08:45' },
      { jcdm: '2', kssj: '08:55', jssj: '09:40' }
    ]
    const late = [
      { jcdm: '3', kssj: '10:00', jssj: '10:45' },
      { jcdm: '4', kssj: '10:55', jssj: '11:40' }
    ]
    // jcList 只有 1-2 节、data.rows 只有 3-4 节：各自独立不足 4 节，必须全部拒绝。
    expect(parseZfsoftPeriodBellTable({ jcList: early, data: { rows: late } }).size).toBe(0)
    expect(parseZfsoftPeriodBellTable({ jcList: early, rows: late }).size).toBe(0)
    expect(
      parseZfsoftPeriodBellTable(JSON.stringify({ jcList: early, data: { rows: late } })).size
    ).toBe(0)
    // 平面键值映射同样不跨对象累加节次。
    expect(
      parseZfsoftPeriodBellTable({
        '1': '08:00-08:45',
        '2': '08:55-09:40',
        data: { '3': '10:00-10:45', '4': '10:55-11:40' }
      }).size
    ).toBe(0)
    // 两个独立 <script> 各 2 节：拒绝混拼成 4 节官方表。
    const splitScripts = `<script>var jcList = [
      {jcdm:'1',kssj:'08:00',jssj:'08:45'},
      {jcdm:'2',kssj:'08:55',jssj:'09:40'}
    ];</script><script>var rows = [
      {jcdm:'3',kssj:'10:00',jssj:'10:45'},
      {jcdm:'4',kssj:'10:55',jssj:'11:40'}
    ];</script>`
    expect(parseZfsoftPeriodBellTable(splitScripts).size).toBe(0)
    // 同一个 <script> 内的两个数组也不混拼：只采用自身足够 4 节的那一个数组。
    const twoArrays = `<script>var partial = [
      {jcdm:'1',kssj:'08:00',jssj:'08:45'},
      {jcdm:'2',kssj:'08:55',jssj:'09:40'}
    ]; var full = [
      {jcdm:'1',kssj:'08:30',jssj:'09:15'},
      {jcdm:'2',kssj:'09:25',jssj:'10:10'},
      {jcdm:'3',kssj:'10:30',jssj:'11:15'},
      {jcdm:'4',kssj:'11:25',jssj:'12:10'}
    ];</script>`
    expect([...parseZfsoftPeriodBellTable(twoArrays).entries()]).toEqual([
      [1, ['08:30', '09:15']],
      [2, ['09:25', '10:10']],
      [3, ['10:30', '11:15']],
      [4, ['11:25', '12:10']]
    ])
  })

  it('falls back to full default periods when an official table misses either boundary', () => {
    const partialOfficial = new Map<number, readonly [string, string]>([
      [1, ['08:00', '08:45']],
      [2, ['08:55', '09:40']],
      [3, ['10:00', '10:45']],
      [4, ['15:00', '16:30']]
    ])
    expect(parseZfsoftPeriods('4-5', partialOfficial)).toEqual({
      startTime: '10:55',
      endTime: '14:45'
    })
    const parsed = parseZfsoftScheduleResponse(
      {
        jcList: [
          { jcdm: '1', kssj: '08:00', jssj: '08:45' },
          { jcdm: '2', kssj: '08:55', jssj: '09:40' },
          { jcdm: '3', kssj: '10:00', jssj: '10:45' },
          { jcdm: '4', kssj: '15:00', jssj: '16:30' }
        ],
        kbList: [
          { kcmc: '缺端课程', kch: 'P1', jxb_id: 'p1', xqj: 1, jcs: '4-5', zcd: '1-16周' },
          { kcmc: '完整官方课程', kch: 'P2', jxb_id: 'p2', xqj: 2, jcs: '1-4', zcd: '1-16周' }
        ]
      },
      NOW
    )
    expect(parsed.courses.find((row) => row.code === 'P1')?.schedule[0]).toMatchObject({
      startTime: '10:55',
      endTime: '14:45',
      timeSource: 'default'
    })
    expect(parsed.courses.find((row) => row.code === 'P2')?.schedule[0]).toMatchObject({
      startTime: '08:00',
      endTime: '16:30',
      timeSource: 'official'
    })
  })

  it('tags schedule sessions with their official or default clock source', () => {
    const official = parseZfsoftScheduleResponse(
      {
        jcList: [
          { jcdm: '1', kssj: '08:00', jssj: '08:45' },
          { jcdm: '2', kssj: '08:55', jssj: '09:40' },
          { jcdm: '3', kssj: '10:00', jssj: '10:45' },
          { jcdm: '4', kssj: '10:55', jssj: '11:40' }
        ],
        kbList: [
          { kcmc: '官方钟点课程', kch: 'S1', jxb_id: 's1', xqj: 1, jcs: '1-2', zcd: '1-16周' },
          {
            kcmc: '行内钟点课程',
            kch: 'S2',
            jxb_id: 's2',
            xqj: 2,
            jcs: '1-2',
            zcd: '1-16周',
            kssj: '08:00',
            jssj: '09:40'
          }
        ]
      },
      NOW
    )
    expect(official.courses.find((row) => row.code === 'S1')?.schedule[0]).toMatchObject({
      startTime: '08:00',
      endTime: '09:40',
      timeSource: 'official'
    })
    expect(official.courses.find((row) => row.code === 'S2')?.schedule[0]).toMatchObject({
      startTime: '08:00',
      endTime: '09:40',
      timeSource: 'official'
    })
    const fallback = parseZfsoftScheduleResponse(SCHEDULE, NOW)
    expect(fallback.courses[0]?.schedule[0]).toMatchObject({ timeSource: 'default' })
  })

  it('uses JSON official bell tables and inline row clocks in schedule responses', () => {
    const jcList = [
      { jcdm: '1', kssj: '08:20', jssj: '09:05' },
      { jcdm: '2', kssj: '09:15', jssj: '10:00' },
      { jcdm: '3', kssj: '10:20', jssj: '11:05' },
      { jcdm: '4', kssj: '11:15', jssj: '12:00' }
    ]
    const kbList = [
      { kcmc: '官方作息课程', kch: 'B1', jxb_id: 'b1', xqj: 1, jcs: '1-2', zcd: '1-16周' },
      {
        kcmc: '行内起止课程',
        kch: 'B2',
        jxb_id: 'b2',
        xqj: 2,
        jcs: '1-2',
        zcd: '1-16周',
        kssj: '08:30',
        jssj: '10:05'
      },
      {
        kcmc: '行内区间课程',
        kch: 'B3',
        jxb_id: 'b3',
        xqj: 3,
        jcs: '3-4',
        zcd: '1-16周',
        sksj: '10:25-12:00'
      },
      {
        kcmc: '行内节次时间课程',
        kch: 'B4',
        jxb_id: 'b4',
        xqj: 4,
        jcs: '5-6',
        zcd: '1-16周',
        jcsj: '14:30-16:05'
      },
      {
        kcmc: '行内前缀字段课程',
        kch: 'B5',
        jxb_id: 'b5',
        xqj: 5,
        jcs: '9-10',
        zcd: '1-16周',
        qssj: '19:30',
        skjssj: '21:05'
      }
    ]
    const official = parseZfsoftScheduleResponse({ jcList, kbList }, NOW)
    expect(official.courses.find((row) => row.code === 'B1')?.schedule[0]).toMatchObject({
      startTime: '08:20',
      endTime: '10:00'
    })
    expect(official.courses.find((row) => row.code === 'B2')?.schedule[0]).toMatchObject({
      startTime: '08:30',
      endTime: '10:05'
    })
    expect(official.courses.find((row) => row.code === 'B3')?.schedule[0]).toMatchObject({
      startTime: '10:25',
      endTime: '12:00'
    })
    expect(official.courses.find((row) => row.code === 'B4')?.schedule[0]).toMatchObject({
      startTime: '14:30',
      endTime: '16:05'
    })
    expect(official.courses.find((row) => row.code === 'B5')?.schedule[0]).toMatchObject({
      startTime: '19:30',
      endTime: '21:05'
    })
    const htmlFallback = new Map<number, readonly [string, string]>([
      [1, ['07:00', '07:45']],
      [2, ['07:55', '08:40']],
      [3, ['08:50', '09:35']],
      [4, ['09:45', '10:30']]
    ])
    const overridden = parseZfsoftScheduleResponse(
      { jcList, kbList: [kbList[0]!] },
      NOW,
      '',
      htmlFallback
    )
    expect(overridden.courses[0]?.schedule[0]).toMatchObject({
      startTime: '08:20',
      endTime: '10:00'
    })
  })
})

describe('generic page capture', () => {
  it('detects grades, exams, academic progress, schedule tables and seven-day grids', () => {
    const parse = (html: string) => parseGenericJwxtPageHtml(html, BASE, 'auto', NOW)
    expect(parse(GRADE_PAGE)).toMatchObject({
      detectedKind: 'grades',
      payload: { grades: { data: [{ courseName: '数据 & 科学', numericScore: 90 }] } }
    })
    expect(parse(EXAM_PAGE)).toMatchObject({
      detectedKind: 'exams',
      payload: { exams: { data: [{ seatNumber: '03', startAt: '2026-12-28T06:30:00.000Z' }] } }
    })
    expect(parse(PROGRESS_PAGE)).toMatchObject({
      detectedKind: 'academicProgress',
      payload: { academicProgress: { data: [{ category: '公共必修', inProgressCredits: 2 }] } }
    })
    expect(parse(GRID_PAGE)).toMatchObject({
      detectedKind: 'schedule',
      payload: {
        schedule: {
          data: { courses: [{ name: '数据科学', schedule: [{ weekday: 2, weeks: '1-15(单)' }] }] }
        }
      }
    })
    expect(
      parse(
        '<table><tr><th>课程</th><th>星期</th><th>节次</th><th>周次</th></tr><tr><td>信息学</td><td>星期六</td><td>7-8</td><td>1-12</td></tr></table>'
      )
    ).toMatchObject({
      detectedKind: 'schedule',
      payload: {
        schedule: { data: { courses: [{ schedule: [{ weekday: 6, startTime: '16:00' }] }] } }
      }
    })
    expect(parse('<style>table {}</style><p>成绩：100</p>')).toMatchObject({
      detectedKind: null,
      payload: {}
    })
    expect(parseGenericJwxtPageHtml(GRADE_PAGE, BASE, 'exams', NOW).detectedKind).toBeNull()
    expect(() => parse('<input id="yhm"><input id="mm">')).toThrow(JwxtAuthExpiredError)
  })
})

describe('manual-only JWXT service', () => {
  it('normalizes, preserves, and clears the unified login entry through configure', () => {
    const { service, store, portal } = serviceFixture()
    const entry = 'https://ids.example.edu/login?service=http://jw.example.edu/sso/callback'
    portal.closeLogin.mockClear()
    expect(service.configure(BASE, entry + '#fragment').status.configured).toBe(true)
    expect(store.getSettings().jwxtLoginEntryUrl).toBe(entry)
    expect(portal.closeLogin).toHaveBeenCalledOnce()
    service.configure(BASE)
    expect(store.getSettings().jwxtLoginEntryUrl).toBe(entry)
    expect(portal.closeLogin).toHaveBeenCalledOnce()
    expect(() => service.configure(BASE, 'https://user@ids.example.edu')).toThrow()
    expect(store.getSettings().jwxtLoginEntryUrl).toBe(entry)
    service.configure('')
    expect(store.getSettings().jwxtLoginEntryUrl).toBe('')
    service.configure('', entry)
    expect(store.getSettings().jwxtLoginEntryUrl).toBe(entry)
    service.configure(BASE, '')
    expect(store.getSettings().jwxtLoginEntryUrl).toBe('')
  })

  it('records a detected generic login once and keeps the page open for manual capture', () => {
    const { service, store, portal, onProgress, onFocusMainWindow } = serviceFixture()
    service.configure('http://jw.example.edu/custom-jw')
    onProgress.mockClear()
    portal.closeLogin.mockClear()
    service.handleLoginDetected()
    expect(store.getJwxtSnapshot().status).toMatchObject({
      adapterKind: 'generic',
      authState: 'authenticated',
      checkedAt: NOW,
      message: '已检测到教务系统登录成功，可在教务页面使用「抓取当前页」导入。'
    })
    service.handleLoginDetected()
    expect(onProgress).toHaveBeenCalledOnce()
    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(portal.fetchInSession).not.toHaveBeenCalled()
    service.configure('')
    service.handleLoginDetected()
    expect(store.getJwxtSnapshot().status.authState).not.toBe('authenticated')
  })

  it('completes a detected zfsoft login once: closes popups, focuses the main window and syncs', async () => {
    const { service, store, portal, onFocusMainWindow } = serviceFixture()
    vi.useFakeTimers()
    cleanup.push(() => vi.useRealTimers())
    portal.closeLogin.mockClear()
    service.handleLoginDetected()
    expect(store.getJwxtSnapshot().status).toMatchObject({
      adapterKind: 'zfsoft',
      authState: 'authenticated',
      checkedAt: NOW,
      message: '已检测到教务系统登录成功，正在自动同步教务数据…'
    })
    await vi.advanceTimersByTimeAsync(799)
    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(portal.fetchInSession).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    for (
      let tick = 0;
      tick < 500 && store.getJwxtSnapshot().status.lastOutcome !== 'success';
      tick++
    )
      await Promise.resolve()
    expect(store.getJwxtSnapshot().status).toMatchObject({
      authState: 'authenticated',
      syncState: 'success',
      lastOutcome: 'success',
      message: '教务数据已同步。'
    })
    expect(portal.closeLogin).toHaveBeenCalledOnce()
    expect(onFocusMainWindow).toHaveBeenCalledOnce()
    expect(portal.fetchInSession.mock.calls.length).toBeGreaterThan(1)
    expect(portal.closeLogin.mock.invocationCallOrder[0]).toBeLessThan(
      portal.fetchInSession.mock.invocationCallOrder.at(-1) ?? Number.POSITIVE_INFINITY
    )

    // Reopening an already authenticated portal must neither close it nor sync again.
    portal.closeLogin.mockClear()
    onFocusMainWindow.mockClear()
    portal.fetchInSession.mockClear()
    service.handleLoginDetected()
    await vi.advanceTimersByTimeAsync(1000)
    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(portal.fetchInSession).not.toHaveBeenCalled()
  })

  it.each(['suspend', 'logout'] as const)(
    'cancels a pending login auto-sync when %s interrupts it',
    async (interrupt) => {
      const { service, store, portal, onFocusMainWindow } = serviceFixture(undefined, {
        loginSettleMs: 800
      })
      vi.useFakeTimers()
      cleanup.push(() => vi.useRealTimers())
      service.handleLoginDetected()
      if (interrupt === 'suspend') service.suspend()
      else await service.logout()
      portal.closeLogin.mockClear()
      await vi.advanceTimersByTimeAsync(1000)
      expect(portal.closeLogin).not.toHaveBeenCalled()
      expect(onFocusMainWindow).not.toHaveBeenCalled()
      expect(portal.fetchInSession).not.toHaveBeenCalled()
      expect(store.getJwxtSnapshot().status.authState).toBe(
        interrupt === 'suspend' ? 'authenticated' : 'logged_out'
      )
    }
  )

  it.each([
    { label: 'base url', patch: { jwxtBaseUrl: 'http://other.example.edu/jwglxt' } },
    { label: 'login entry', patch: { jwxtLoginEntryUrl: 'https://ids.example.edu/login' } },
    { label: 'trusted domains', patch: { jwxtTrustedDomains: ['sso.example.edu'] } }
  ])('cancels a pending login auto-sync when the $label changes', async ({ patch }) => {
    const { service, portal, onFocusMainWindow } = serviceFixture(undefined, { loginSettleMs: 800 })
    vi.useFakeTimers()
    cleanup.push(() => vi.useRealTimers())
    service.handleLoginDetected()
    service.updateSettings(patch)
    portal.closeLogin.mockClear()
    await vi.advanceTimersByTimeAsync(1000)
    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(portal.fetchInSession).not.toHaveBeenCalled()
  })

  it('drops a pending login auto-sync once the user syncs manually', async () => {
    const { service, store, portal, onFocusMainWindow } = serviceFixture(undefined, {
      loginSettleMs: 800
    })
    vi.useFakeTimers()
    cleanup.push(() => vi.useRealTimers())
    service.handleLoginDetected()
    expect((await service.syncNow()).status.lastOutcome).toBe('success')
    portal.closeLogin.mockClear()
    portal.fetchInSession.mockClear()
    await vi.advanceTimersByTimeAsync(1000)
    expect(portal.closeLogin).not.toHaveBeenCalled()
    expect(onFocusMainWindow).not.toHaveBeenCalled()
    expect(portal.fetchInSession).not.toHaveBeenCalled()
    expect(store.getJwxtSnapshot().status.lastOutcome).toBe('success')
  })

  it('syncs six modules, projects schedules, binds courses, and restores their original schedules on logout', async () => {
    const { store, portal, service, onProgress, onDataUpdated } = serviceFixture()
    const original: CourseSession[] = [
      {
        id: 'original',
        weekday: 1,
        startTime: '10:00',
        endTime: '11:40',
        weeks: '1-9',
        location: '旧地点'
      }
    ]
    const { course: chaoxing } = upsertProviderCourse(store.db, {
      externalId: 'math',
      name: '待绑定数学课',
      teacher: '',
      sourceUrl: null,
      semester: '2026-2027-1',
      schedule: original,
      maxWeek: 9
    })
    expect(portal.fetchInSession).not.toHaveBeenCalled()
    expect((await service.checkSession()).authState).toBe('authenticated')
    const synced = await service.syncNow()
    expect(synced.status.lastOutcome).toBe('success')
    expect(Object.values(synced.status.modules).every(({ state }) => state === 'valid')).toBe(true)
    expect(synced.profile).toMatchObject({
      studentIdMasked: '2033****8901',
      currentTerm: '2026-2027-1',
      statusLabel: '在读'
    })
    expect(synced.adjustments).toHaveLength(2)
    expect(onProgress.mock.calls.some(([event]) => event.module === 'profile')).toBe(true)
    expect(onDataUpdated).toHaveBeenCalledTimes(1)
    const key = synced.courses[0]?.courseKey ?? ''
    expect(service.setCourseLink(key, chaoxing.id, 'manual').links[0]).toMatchObject({
      matchMode: 'manual',
      targetCourseId: chaoxing.id
    })
    expect(store.getCourse(chaoxing.id)?.schedule[0]?.weekday).toBe(2)
    const cleared = await service.logout({ clearLocalData: true })
    expect(portal.clearSession).toHaveBeenCalledOnce()
    expect(cleared).toMatchObject({
      courses: [],
      grades: [],
      profile: null,
      status: { authState: 'logged_out' }
    })
    expect(store.getCourse(chaoxing.id)?.schedule).toEqual(original)
  })

  it('loads official bell times from the dedicated endpoint and falls back from POST to GET', async () => {
    const jcList = [
      { jcdm: '1', kssj: '08:20', jssj: '09:05' },
      { jcdm: '2', kssj: '09:15', jssj: '10:00' },
      { jcdm: '3', kssj: '10:20', jssj: '11:05' },
      { jcdm: '4', kssj: '11:15', jssj: '12:00' }
    ]
    const { portal, overrides } = portalFixture()
    overrides.set('xskbcx_cxRjc.html', result(BASE, { jcList }))
    const pulled = await zfsoftAdapter.pullAll(BASE, portal.fetchInSession, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(pulled.schedule).toMatchObject({ state: 'valid' })
    const scheduleResult = pulled.schedule
    if (!scheduleResult || scheduleResult.state !== 'valid') throw new Error('schedule missing')
    expect(scheduleResult.data.courses[0]?.schedule).toEqual([
      expect.objectContaining({
        weekday: 2,
        startTime: '08:20',
        endTime: '10:00',
        timeSource: 'official'
      }),
      expect.objectContaining({
        weekday: 4,
        startTime: '10:20',
        endTime: '12:00',
        timeSource: 'official'
      })
    ])
    const bellCalls = portal.fetchInSession.mock.calls.filter(([url]) => url.includes('cxRjc'))
    expect(bellCalls).toHaveLength(1)
    expect(bellCalls[0]?.[1]?.method).toBe('POST')
    expect(bellCalls[0]?.[1]?.body).toBe('xnm=2026&xqm=3&kzlx=ck')

    const bellCallsSeen: Array<{ method?: string; body?: string | undefined }> = []
    const fetchFallback = vi.fn<JwxtHttpFetcher>(async (url, init) => {
      expect(isJwxtReadRequest(BASE, new URL(url), init ?? {})).toBe(true)
      const path = new URL(url).pathname.split('/').at(-1) ?? ''
      if (path === 'xskbcx_cxRjc.html') {
        const method = init?.method ?? 'GET'
        bellCallsSeen.push({ method, body: init?.body })
        if (method === 'POST') return result(url, '', 404)
        return result(url, { jcList })
      }
      const responses: Record<string, unknown> = {
        'xskbcx_cxXskbcxIndex.html': TERM_HTML,
        'xskbcx_cxXsgrkb.html': SCHEDULE,
        'cjcx_cxXsgrcj.html': GRADES,
        'kscx_cxXsksxxIndex.html': EXAMS,
        'xsxyqk_cxXsxyqkIndex.html': PROGRESS,
        'index_cxNews.html': NOTICE,
        'xskbcx_cxXstkxx.html': ADJUSTMENTS,
        'xsgrxxwh_cxXsgrxx.html': PROFILE
      }
      return path in responses ? result(url, responses[path]) : result(url, '', 404)
    })
    const fallback = await zfsoftAdapter.pullAll(BASE, fetchFallback, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(fallback.schedule).toMatchObject({ state: 'valid' })
    const fallbackResult = fallback.schedule
    if (!fallbackResult || fallbackResult.state !== 'valid') throw new Error('schedule missing')
    expect(fallbackResult.data.courses[0]?.schedule[0]).toMatchObject({
      startTime: '08:20',
      endTime: '10:00',
      timeSource: 'official'
    })
    expect(bellCallsSeen.slice(0, 2)).toEqual([
      { method: 'POST', body: 'xnm=2026&xqm=3&kzlx=ck' },
      { method: 'GET', body: undefined }
    ])
  })

  it('skips bell-time probing for candidate terms that return no schedule rows', async () => {
    const { portal, overrides } = portalFixture()
    overrides.set('xskbcx_cxXsgrkb.html', result(BASE, { kbList: [] }))
    const pulled = await zfsoftAdapter.pullAll(BASE, portal.fetchInSession, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(pulled.schedule).toEqual({ state: 'empty' })
    const paths = portal.fetchInSession.mock.calls.map(
      ([url]) => new URL(url).pathname.split('/').at(-1) ?? ''
    )
    expect(paths.filter((path) => path.includes('cxRjc'))).toEqual([])
    expect(paths.filter((path) => path === 'xskbcx_cxXsgrkb.html')).toHaveLength(2)
  })

  it('applies campus bell tables from the index page and falls back to default periods on dirty tables', async () => {
    const bellIndex = `${TERM_HTML}<table>
      <tr><th>节次</th><th>时间</th></tr>
      <tr><td>第1节</td><td>08:30-09:15</td></tr>
      <tr><td>第2节</td><td>09:25-10:10</td></tr>
      <tr><td>第3节</td><td>10:30-11:15</td></tr>
      <tr><td>第4节</td><td>11:25-12:10</td></tr>
    </table>`
    const { service, overrides } = serviceFixture()
    overrides.set('xskbcx_cxXskbcxIndex.html', result(BASE, bellIndex))
    const synced = await service.syncNow()
    expect(synced.status.lastOutcome).toBe('success')
    expect(synced.courses[0]?.schedule).toEqual([
      expect.objectContaining({ weekday: 2, startTime: '08:30', endTime: '10:10' }),
      expect.objectContaining({ weekday: 4, startTime: '10:30', endTime: '12:10' })
    ])

    const dirtyIndex = `${TERM_HTML}<table>
      <tr><td>1</td><td>08:30-09:15</td></tr>
      <tr><td>2</td><td>08:20-09:05</td></tr>
      <tr><td>3</td><td>10:30-11:15</td></tr>
      <tr><td>4</td><td>11:25-12:10</td></tr>
    </table>`
    const fallbackFixture = serviceFixture()
    fallbackFixture.overrides.set('xskbcx_cxXskbcxIndex.html', result(BASE, dirtyIndex))
    const fallback = await fallbackFixture.service.syncNow()
    expect(fallback.status.lastOutcome).toBe('success')
    expect(fallback.courses[0]?.schedule).toEqual([
      expect.objectContaining({ weekday: 2, startTime: '08:00', endTime: '09:40' }),
      expect.objectContaining({ weekday: 4, startTime: '10:00', endTime: '11:40' })
    ])
  })

  it('preserves failed modules, and discards every staged module on late 401 or auth redirect', async () => {
    const { portal, service, overrides } = serviceFixture()
    const first = await service.syncNow()
    overrides.set('cjcx_cxXsgrcj.html', result(BASE, '', 500))
    overrides.set('kscx_cxXsksxxIndex.html', result(BASE, '', 404))
    const partial = await service.syncNow()
    expect(partial.status).toMatchObject({
      lastOutcome: 'partial',
      modules: {
        grades: { state: 'error' },
        exams: { state: 'unavailable' }
      }
    })
    expect(partial.grades).toEqual(first.grades)
    expect(partial.exams).toEqual(first.exams)
    overrides.set('xskbcx_cxXsgrkb.html', result(BASE, { kbList: [] }))
    overrides.set('cjcx_cxXsgrcj.html', result(BASE, '', 401))
    portal.fetchInSession.mockClear()
    const expired = await service.syncNow()
    expect(expired.status.authState).toBe('expired')
    expect(expired.courses).toEqual(first.courses)
    expect(expired.adjustments).toEqual(first.adjustments)
    expect(
      portal.fetchInSession.mock.calls.map(([url]) => new URL(url).pathname.split('/').at(-1))
    ).toEqual([
      'xskbcx_cxXskbcxIndex.html',
      'xskbcx_cxXsgrkb.html',
      'xskbcx_cxXsgrkb.html',
      'cjcx_cxXsgrcj.html'
    ])
    overrides.set(
      'xskbcx_cxXskbcxIndex.html',
      result('https://sso.example.edu/cas/login', '<form>login</form>')
    )
    portal.fetchInSession.mockClear()
    expect((await service.syncNow()).status.authState).toBe('expired')
    expect(portal.fetchInSession).toHaveBeenCalledOnce()
  })

  it('rejects overlapping sync, supports cancellation and does not start background reads', async () => {
    const { portal, service } = serviceFixture()
    portal.fetchInSession.mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
        )
    )
    const pull = service.syncNow()
    service.handleLoginDetected()
    expect(service.getSnapshot().status.authState).not.toBe('authenticated')
    await expect(service.syncNow()).rejects.toMatchObject({ code: 'JWXT_BUSY' })
    service.cancelSync()
    expect((await pull).status.lastOutcome).toBe('cancelled')
    expect(portal.fetchInSession).toHaveBeenCalledOnce()
  })

  it('previews without DB mutation, imports additively, and manages trusted domains explicitly', async () => {
    const { portal, service } = serviceFixture()
    await service.syncNow()
    const original = service.getSnapshot().grades
    expect((await service.captureCurrentPage('auto', false)).detectedKind).toBe('grades')
    expect(service.getSnapshot().grades).toEqual(original)
    await service.captureCurrentPage('grades', true)
    expect(service.getSnapshot().grades).toHaveLength(original.length + 1)
    const trusted = service.trustDomain(' SSO.example.edu ')
    expect(trusted.trustedDomains).toEqual(['sso.example.edu'])
    expect(portal.approveTrustedDomainAndResume).toHaveBeenCalledWith('sso.example.edu')
    expect(() => service.trustDomain('https://invalid.example.edu')).toThrow()
    expect(service.removeTrustedDomain('sso.example.edu').trustedDomains).toEqual([])
    expect(service.configure(' ').status.configured).toBe(false)
  })
})

it('gates the standalone MCP academic tool and projects away private profile fields and credentials', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-jwxt-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const { store, service } = serviceFixture(join(dir, 'studynext.sqlite'))
  await service.syncNow()
  const tools = createToolRegistry({ dataDir: dir })
  expect(await tools.call('studynext_get_academic_summary')).toEqual({
    isError: false,
    result: { allowed: false, message: expect.stringContaining('未授权') }
  })
  const snapshot = store.getJwxtSnapshot()
  const grade = snapshot.grades[0]
  expect(grade).toBeDefined()
  if (grade)
    store.persistJwxtSyncAndMerge({
      grades: {
        state: 'valid',
        data: [
          {
            ...grade,
            courseName: '课程 https://jw.example.edu/secret?token=sensitive 学号:' + STUDENT_ID,
            teacher: '隐私教师'
          }
        ]
      }
    })
  store.updateSettings({ jwxtAllowAgentAcademicRead: true })
  const allowed = await tools.call('studynext_get_academic_summary')
  expect(allowed).toMatchObject({
    isError: false,
    result: {
      allowed: true,
      gpaSummary: expect.any(Object),
      grades: expect.any(Array),
      academicProgress: expect.any(Array),
      currentTerm: '2026-2027-1'
    }
  })
  const serialized = JSON.stringify(allowed)
  for (const forbidden of [
    STUDENT_ID,
    '2033****8901',
    'studentName',
    'studentIdMasked',
    '测试同学',
    '隐私教师',
    'sensitive',
    'jw.example.edu'
  ])
    expect(serialized).not.toContain(forbidden)
})

describe('JwxtAdapterRegistry', () => {
  it('registers all five built-in adapters in order', () => {
    expect(listJwxtAdapters().map((item) => item.kind)).toEqual([
      'zfsoft',
      'qzdata',
      'kingosoft',
      'eams',
      'generic'
    ])
    expect(getJwxtAdapterRegistration('zfsoft')).toMatchObject({
      kind: 'zfsoft',
      displayName: '正方新教务（自动 6 模块）',
      supportsAutoSync: true,
      adapter: zfsoftAdapter
    })
    expect(getJwxtAdapterRegistration('qzdata')).toMatchObject({
      kind: 'qzdata',
      displayName: '强智教务（自动读取 · 实验性）',
      supportsAutoSync: true
    })
    expect(getJwxtAdapterRegistration('kingosoft')).toMatchObject({
      kind: 'kingosoft',
      displayName: '青果教务（自动读取 · 实验性）',
      supportsAutoSync: true
    })
    expect(getJwxtAdapterRegistration('eams')).toMatchObject({
      kind: 'eams',
      displayName: '树维 EAMS（自动读取 · 实验性）',
      supportsAutoSync: true
    })
    expect(getJwxtAdapterRegistration('generic')).toMatchObject({
      kind: 'generic',
      displayName: '通用教务网页（当前页只读抓取）',
      supportsAutoSync: false,
      adapter: null
    })
    expect(getJwxtAdapterRegistration('zfsoft')?.adapter).toBe(zfsoftAdapter)
    expect(
      getJwxtAdapterRegistration('generic')?.detectUrl?.(new URL('https://jw.example.edu/custom'))
    ).toBe(true)
    expect(
      getJwxtAdapterRegistration('qzdata')?.detectUrl?.(new URL('https://jw.example.edu/jsxsd'))
    ).toBe(true)
    expect(
      getJwxtAdapterRegistration('eams')?.detectUrl?.(new URL('https://jw.example.edu/eams'))
    ).toBe(true)
  })

  it('exposes per-adapter default login and home paths', () => {
    expect(getJwxtAdapterPaths('zfsoft')).toEqual({
      loginPath: '/xtgl/login_slogin.html',
      homePath: '/xtgl/index_initMenu.html'
    })
    expect(getJwxtAdapterPaths('qzdata')).toEqual({
      loginPath: '',
      homePath: '/framework/xsMain.jsp'
    })
    expect(getJwxtAdapterPaths('kingosoft')).toEqual({
      loginPath: '/_data/login_home.aspx',
      homePath: '/MAINFRM.aspx'
    })
    expect(getJwxtAdapterPaths('eams')).toEqual({
      loginPath: '/login.action',
      homePath: '/homeExt.action'
    })
    expect(getJwxtAdapterPaths('generic')).toEqual({ loginPath: '', homePath: '' })
  })

  it('resolves auto-sync adapters from capabilities instead of hardcoded kinds', () => {
    expect(resolveAutoSyncJwxtAdapter('zfsoft')).toBe(zfsoftAdapter)
    for (const kind of ['qzdata', 'kingosoft', 'eams'] as const) {
      expect(resolveAutoSyncJwxtAdapter(kind)).not.toBeNull()
      expect(supportsJwxtAutoSync(kind)).toBe(true)
    }
    expect(resolveAutoSyncJwxtAdapter('generic')).toBeNull()
    expect(supportsJwxtAutoSync('zfsoft')).toBe(true)
    expect(supportsJwxtAutoSync('generic')).toBe(false)
  })

  it('isolates custom adapters registered in a local registry from the global one', () => {
    const customKind = 'thirdparty' as JwxtAdapterKind
    const customAdapter: JwxtAdapter = {
      kind: customKind,
      probeSession: async () => undefined,
      pullAll: async () => ({})
    }
    const customRegistration: JwxtAdapterRegistration = {
      kind: customKind,
      displayName: '第三方教务',
      supportsAutoSync: true,
      adapter: customAdapter,
      detectUrl: (url) => url.hostname.includes('thirdparty')
    }

    const local = createJwxtAdapterRegistry()
    expect(local.listJwxtAdapters().map((item) => item.kind)).toEqual([
      'zfsoft',
      'qzdata',
      'kingosoft',
      'eams',
      'generic'
    ])
    local.register(customRegistration)
    expect(local.resolveAutoSyncJwxtAdapter(customKind)).toBe(customAdapter)
    expect(local.supportsJwxtAutoSync(customKind)).toBe(true)
    expect(
      local
        .getJwxtAdapterRegistration(customKind)
        ?.detectUrl?.(new URL('https://jw.thirdparty.edu'))
    ).toBe(true)
    expect(local.listJwxtAdapters().map((item) => item.kind)).toEqual([
      'zfsoft',
      'qzdata',
      'kingosoft',
      'eams',
      'generic',
      customKind
    ])

    expect(getJwxtAdapterRegistration(customKind)).toBeNull()
    expect(resolveAutoSyncJwxtAdapter(customKind)).toBeNull()
    expect(supportsJwxtAutoSync(customKind)).toBe(false)
    expect(listJwxtAdapters().map((item) => item.kind)).toEqual([
      'zfsoft',
      'qzdata',
      'kingosoft',
      'eams',
      'generic'
    ])

    const seeded = createJwxtAdapterRegistry([...listJwxtAdapters(), customRegistration])
    expect(seeded.resolveAutoSyncJwxtAdapter(customKind)).toBe(customAdapter)
    expect(resolveAutoSyncJwxtAdapter(customKind)).toBeNull()
  })

  it('does not treat a registration as auto-sync capable without an adapter', () => {
    const local = createJwxtAdapterRegistry([
      { kind: 'generic', displayName: '空适配器', supportsAutoSync: true, adapter: null }
    ])
    expect(local.supportsJwxtAutoSync('generic')).toBe(false)
    expect(local.resolveAutoSyncJwxtAdapter('generic')).toBeNull()
  })
})
