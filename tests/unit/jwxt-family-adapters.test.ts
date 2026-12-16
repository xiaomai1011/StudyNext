import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  JwxtAuthExpiredError,
  type JwxtFetchInit,
  type JwxtHttpFetcher
} from '../../src/main/integrations/jwxt/adapter'
import { eamsAdapter, weeksFromEamsBitmap } from '../../src/main/integrations/jwxt/adapters/eams'
import { kingosoftAdapter } from '../../src/main/integrations/jwxt/adapters/kingosoft'
import { qzdataAdapter } from '../../src/main/integrations/jwxt/adapters/qzdata'
import { isJwxtReadRequest } from '../../src/main/integrations/jwxt/endpoints'
import { buildRedactedJwxtSkeleton } from '../../src/main/integrations/jwxt/skeleton-redactor'
import { JwxtSessionService } from '../../src/main/integrations/jwxt/service'
import { StudyNextStore } from '../../src/main/storage/store'
import { detectJwxtAdapterHintFromPath, normalizeJwxtBaseUrl } from '../../src/shared/jwxt-url'

const NOW = '2026-09-02T05:00:00.000Z'
const STUDENT_ID = '202401010123'
const MASKED_ID = '2024****0123'

function response(url: string, value: unknown, status = 200) {
  return {
    url,
    status,
    contentType: typeof value === 'string' ? 'text/html' : 'application/json',
    text: typeof value === 'string' ? value : JSON.stringify(value)
  }
}

type RouteHandler = (
  url: string,
  parsed: URL,
  init: JwxtFetchInit | undefined
) => ReturnType<typeof response> | undefined

function checkedFetcher(base: string, handler: RouteHandler) {
  const calls: Array<{ url: string; init: JwxtFetchInit | undefined }> = []
  const fetcher: JwxtHttpFetcher = async (url, init) => {
    expect(isJwxtReadRequest(base, new URL(url), init ?? {})).toBe(true)
    calls.push({ url, init })
    const parsed = new URL(url)
    return handler(url, parsed, init) ?? response(url, '', 404)
  }
  return { fetcher, calls }
}

const stores: StudyNextStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

const QZ_BASE = 'http://jw.example.edu/jsxsd'
const QZ_SCHEDULE_HTML = `
<select id="xnxq01id">
  <option value="2025-2026-2">2025-2026-2</option>
  <option value="2026-2027-1" selected>2026-2027-1</option>
</select>
<table id="kbtable">
  <tr>
    <th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th>
    <th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th>
  </tr>
  <tr>
    <td>第1-2节</td><td></td>
    <td>高等数学<br>教师：张老师<br>教室：教学楼A101<br>1-16周</td>
    <td></td><td></td><td></td><td></td><td></td>
  </tr>
</table>`
const QZ_GRADES_HTML = `
<table>
  <tr>
    <th>序号</th><th>课程号</th><th>课程名称</th><th>成绩</th><th>学分</th>
    <th>绩点</th><th>学期</th><th>课程性质</th><th>考试性质</th>
  </tr>
  <tr>
    <td>1</td><td>M1</td><td>高等数学</td><td>92.5</td><td>4</td>
    <td>4.1</td><td>2026-2027-1</td><td>必修</td><td>正常考试</td>
  </tr>
</table>`
const QZ_EXAMS_HTML = `
<table>
  <tr><th>课程名称</th><th>考试时间</th><th>考场</th><th>座位号</th><th>考试方式</th><th>校区</th></tr>
  <tr>
    <td>高等数学</td><td>2026-12-28 09:00-11:00</td>
    <td>A101</td><td>8</td><td>闭卷</td><td>东校区</td>
  </tr>
</table>`
const QZ_PROGRESS_HTML = `
<table>
  <tr><th>类别</th><th>应修学分</th><th>已修学分</th><th>在修学分</th><th>欠缺学分</th></tr>
  <tr><td>专业必修</td><td>55</td><td>31.5</td><td>3</td><td>20.5</td></tr>
</table>`
const QZ_NOTICES_HTML = `
<ul>
  <li><a href="notice/1.html">教务通知</a><span>2026-09-01</span></li>
  <li><a href="javascript:alert(1)">非法链接</a></li>
  <li><a href="https://evil.example/notice">外链</a></li>
</ul>`
const QZ_PROFILE_HTML = `
<table>
  <tr><th>姓名</th><td>测试同学</td><th>学号</th><td>${STUDENT_ID}</td></tr>
  <tr><th>学院</th><td>计算机学院</td><th>专业</th><td>软件工程</td></tr>
  <tr><th>班级</th><td>软工1班</td><th>年级</th><td>2024</td></tr>
  <tr><th>学籍状态</th><td>在读</td></tr>
</table>`

const QZ_RESPONSES: Record<string, string> = {
  '/jsxsd/framework/xsMain.jsp': '<html><body>强智教务</body></html>',
  '/jsxsd/xskb/xskb_list.do': QZ_SCHEDULE_HTML,
  '/jsxsd/kscj/cjcx_list': QZ_GRADES_HTML,
  '/jsxsd/xsks/xsksap_list': QZ_EXAMS_HTML,
  '/jsxsd/pyfa/topyfamx': QZ_PROGRESS_HTML,
  '/jsxsd/ggly/ysgg_query': QZ_NOTICES_HTML,
  '/jsxsd/grxx/xsxx': QZ_PROFILE_HTML
}

function qzFetcher(overrides: Record<string, ReturnType<typeof response>> = {}) {
  return checkedFetcher(QZ_BASE, (url, parsed) => {
    if (overrides[parsed.pathname]) return overrides[parsed.pathname]
    const body = QZ_RESPONSES[parsed.pathname]
    return body === undefined ? undefined : response(url, body)
  })
}

describe('normalizeJwxtBaseUrl family detection', () => {
  it('detects all five adapter families and strips subpaths precisely', () => {
    expect(
      normalizeJwxtBaseUrl('http://jw.example.edu/jwglxt/xtgl/index_initMenu.html')
    ).toMatchObject({ ok: true, baseUrl: 'http://jw.example.edu/jwglxt', adapterHint: 'zfsoft' })
    expect(
      normalizeJwxtBaseUrl('http://jw.example.edu/jsxsd/xskb/xskb_list.do?xnxq01id=1')
    ).toMatchObject({ ok: true, baseUrl: 'http://jw.example.edu/jsxsd', adapterHint: 'qzdata' })
    expect(
      normalizeJwxtBaseUrl('http://jw.example.edu/jwweb/znpk/Pri_StuSel_rpt.aspx')
    ).toMatchObject({ ok: true, baseUrl: 'http://jw.example.edu/jwweb', adapterHint: 'kingosoft' })
    expect(
      normalizeJwxtBaseUrl('http://jw.example.edu/eams/courseTableForStd.action')
    ).toMatchObject({ ok: true, baseUrl: 'http://jw.example.edu/eams', adapterHint: 'eams' })
    expect(normalizeJwxtBaseUrl('http://jw.example.edu/custom-jw')).toMatchObject({
      ok: true,
      baseUrl: 'http://jw.example.edu/custom-jw',
      adapterHint: 'generic'
    })
    expect(detectJwxtAdapterHintFromPath('/jsxsd/kscj/cjcx_list')).toBe('qzdata')
    expect(detectJwxtAdapterHintFromPath('/jwweb/xscj/Stu_MyScore_rpt.aspx')).toBe('kingosoft')
    expect(detectJwxtAdapterHintFromPath('/eams/stdDetail.action')).toBe('eams')
  })
})

describe('isJwxtReadRequest vendor whitelist', () => {
  it('allows QZData read endpoints and rejects write routes or forged forms', () => {
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xskb/xskb_list.do'), {})).toBe(true)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/kscj/cjcx_list'), {})).toBe(true)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xsks/xsksap_list'), {})).toBe(true)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/pyfa/topyfamx'), {})).toBe(true)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/ggly/ysgg_query'), {})).toBe(true)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/grxx/xsxx'), {})).toBe(true)
    expect(
      isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xskb/xskb_list.do'), {
        method: 'POST',
        body: 'xnxq01id=2026-2027-1'
      })
    ).toBe(true)
    for (const body of [
      'xnxq01id=2026-2027-1&kcmc=高等数学',
      'xnxq01id=2026-2027-1&xnxq01id=2025-2026-2',
      'xnxq01id=2026-2027-9'
    ])
      expect(
        isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xskb/xskb_list.do'), {
          method: 'POST',
          body
        })
      ).toBe(false)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xsxk/save'), {})).toBe(false)
    expect(isJwxtReadRequest(QZ_BASE, new URL(QZ_BASE + '/xspj/save'), {})).toBe(false)
    expect(
      isJwxtReadRequest(QZ_BASE, new URL('http://other.example.edu/jsxsd/kscj/cjcx_list'), {})
    ).toBe(false)
  })

  it('allows Kingosoft report endpoints and rejects write-shaped requests', () => {
    const base = 'http://jw.example.edu/jwweb'
    for (const path of [
      '/MAINFRM.aspx',
      '/sys/menu.aspx',
      '/znpk/Pri_StuSel_rpt.aspx',
      '/xscj/Stu_MyScore_rpt.aspx',
      '/KSSW/stu_ksap_rpt.aspx',
      '/xsxj/Stu_MyInfo_RPT.aspx'
    ])
      expect(isJwxtReadRequest(base, new URL(base + path), {})).toBe(true)
    expect(
      isJwxtReadRequest(base, new URL(base + '/znpk/Pri_StuSel_rpt.aspx'), {
        method: 'POST',
        body: 'Sel_XNXQ=20261&rad=0&px=0&SJ=0&txt_yzm='
      })
    ).toBe(true)
    for (const body of ['Sel_XNXQ=20261&rad=0&px=0&SJ=0&txt_yzm=x', 'Sel_XNXQ=20261&xk=1'])
      expect(
        isJwxtReadRequest(base, new URL(base + '/znpk/Pri_StuSel_rpt.aspx'), {
          method: 'POST',
          body
        })
      ).toBe(false)
    expect(isJwxtReadRequest(base, new URL(base + '/wsxk/xk.aspx'), {})).toBe(false)
    expect(
      isJwxtReadRequest(base, new URL('http://other.example.edu/jwweb/xscj/Stu_MyScore_rpt.aspx'), {
        method: 'GET'
      })
    ).toBe(false)
  })

  it('allows EAMS read endpoints and blocks form tampering', () => {
    const base = 'http://jw.example.edu/eams'
    expect(isJwxtReadRequest(base, new URL(base + '/homeExt.action'), {})).toBe(true)
    expect(isJwxtReadRequest(base, new URL(base + '/home.action'), {})).toBe(true)
    expect(isJwxtReadRequest(base, new URL(base + '/courseTableForStd.action'), {})).toBe(true)
    expect(isJwxtReadRequest(base, new URL(base + '/stdDetail.action'), {})).toBe(true)
    expect(
      isJwxtReadRequest(
        base,
        new URL(base + '/teach/grade/course/person!historyCourseGrade.action?projectType=MAJOR'),
        {}
      )
    ).toBe(true)
    expect(
      isJwxtReadRequest(base, new URL(base + '/courseTableForStd!courseTable.action'), {
        method: 'POST',
        body: 'ignoreHead=1&setting.kind=std&semester.id=20261&ids=12345'
      })
    ).toBe(true)
    for (const body of [
      'ignoreHead=1&setting.kind=std&semester.id=20261&ids=12345&extra=1',
      'ignoreHead=0&setting.kind=std&semester.id=20261&ids=12345',
      'ignoreHead=1&setting.kind=std&semester.id=20261&ids=abc',
      'ignoreHead=1&setting.kind=std&semester.id=abc&ids=12345',
      'ignoreHead=1&setting.kind=std&semester.id=20261&ids=1&ids=2'
    ])
      expect(
        isJwxtReadRequest(base, new URL(base + '/courseTableForStd!courseTable.action'), {
          method: 'POST',
          body
        })
      ).toBe(false)
    expect(
      isJwxtReadRequest(base, new URL(base + '/courseTableForStd!courseTable.action'), {
        method: 'GET'
      })
    ).toBe(false)
    expect(isJwxtReadRequest(base, new URL(base + '/xsxk/save.action'), {})).toBe(false)
    expect(isJwxtReadRequest(base, new URL('http://evil.example/eams/stdDetail.action'), {})).toBe(
      false
    )
  })
})

describe('qzdataAdapter', () => {
  it('probes home, falls back to schedule on 404, and surfaces auth expiration', async () => {
    const direct = qzFetcher()
    await expect(qzdataAdapter.probeSession(QZ_BASE, direct.fetcher)).resolves.toBeUndefined()
    const fallback = qzFetcher({
      '/jsxsd/framework/xsMain.jsp': response(
        'http://jw.example.edu/jsxsd/framework/xsMain.jsp',
        '',
        404
      )
    })
    await expect(qzdataAdapter.probeSession(QZ_BASE, fallback.fetcher)).resolves.toBeUndefined()
    expect(fallback.calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/jsxsd/framework/xsMain.jsp',
      '/jsxsd/xskb/xskb_list.do'
    ])
    const auth = qzFetcher({
      '/jsxsd/framework/xsMain.jsp': response(
        'http://jw.example.edu/jsxsd/framework/xsMain.jsp',
        '',
        401
      )
    })
    await expect(qzdataAdapter.probeSession(QZ_BASE, auth.fetcher)).rejects.toBeInstanceOf(
      JwxtAuthExpiredError
    )
  })

  it('pulls all six read-only modules, keeps raw student IDs out, and paces requests', async () => {
    const { fetcher, calls } = qzFetcher()
    const modules: string[] = []
    const pulled = await qzdataAdapter.pullAll(QZ_BASE, fetcher, {
      nowIso: NOW,
      delayMs: 0,
      onModule: (module) => modules.push(module)
    })
    expect(pulled.schedule).toMatchObject({
      state: 'valid',
      data: {
        courses: [
          {
            name: '高等数学',
            teacher: '张老师',
            semester: '2026-2027-1',
            schedule: [
              expect.objectContaining({
                weekday: 2,
                startTime: '08:00',
                endTime: '09:40',
                weeks: '1-16',
                location: '教学楼A101'
              })
            ]
          }
        ]
      }
    })
    expect(pulled.grades).toMatchObject({
      state: 'valid',
      data: [
        {
          courseName: '高等数学',
          score: '92.5',
          numericScore: 92.5,
          credit: 4,
          gpa: 4.1,
          semester: '2026-2027-1',
          courseNature: '必修',
          examNature: '正常考试'
        }
      ]
    })
    expect(pulled.exams).toMatchObject({
      state: 'valid',
      data: [
        expect.objectContaining({
          courseName: '高等数学',
          location: 'A101',
          campus: '东校区',
          seatNumber: '8',
          mode: '闭卷'
        })
      ]
    })
    expect(pulled.academicProgress).toMatchObject({
      state: 'valid',
      data: [expect.objectContaining({ category: '专业必修', requiredCredits: 55 })]
    })
    expect(pulled.notices).toMatchObject({
      state: 'valid',
      data: [{ title: '教务通知', url: QZ_BASE + '/notice/1.html' }]
    })
    const profile = pulled.profile
    expect(profile).toMatchObject({
      state: 'valid',
      data: {
        studentName: '测试同学',
        studentIdMasked: MASKED_ID,
        college: '计算机学院',
        major: '软件工程',
        className: '软工1班',
        gradeYear: '2024',
        currentTerm: '2026-2027-1'
      }
    })
    expect(JSON.stringify(pulled)).not.toContain(STUDENT_ID)
    expect(modules).toEqual([
      'schedule',
      'grades',
      'exams',
      'academicProgress',
      'notices',
      'profile'
    ])
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/jsxsd/xskb/xskb_list.do',
      '/jsxsd/kscj/cjcx_list',
      '/jsxsd/xsks/xsksap_list',
      '/jsxsd/pyfa/topyfamx',
      '/jsxsd/ggly/ysgg_query',
      '/jsxsd/grxx/xsxx'
    ])
  })

  it('aborts on late auth expiration and isolates non-auth module failures', async () => {
    const baseResponses: Record<string, ReturnType<typeof response>> = {
      '/jsxsd/xskb/xskb_list.do': response(QZ_BASE + '/xskb/xskb_list.do', QZ_SCHEDULE_HTML),
      '/jsxsd/kscj/cjcx_list': response(QZ_BASE + '/kscj/cjcx_list', '', 401),
      '/jsxsd/xsks/xsksap_list': response(QZ_BASE + '/xsks/xsksap_list', QZ_EXAMS_HTML),
      '/jsxsd/pyfa/topyfamx': response(QZ_BASE + '/pyfa/topyfamx', QZ_PROGRESS_HTML),
      '/jsxsd/ggly/ysgg_query': response(QZ_BASE + '/ggly/ysgg_query', QZ_NOTICES_HTML),
      '/jsxsd/grxx/xsxx': response(QZ_BASE + '/grxx/xsxx', QZ_PROFILE_HTML)
    }
    const auth = checkedFetcher(QZ_BASE, (_url, parsed) => baseResponses[parsed.pathname])
    await expect(
      qzdataAdapter.pullAll(QZ_BASE, auth.fetcher, { nowIso: NOW, delayMs: 0 })
    ).rejects.toBeInstanceOf(JwxtAuthExpiredError)

    const partial = checkedFetcher(QZ_BASE, (url, parsed) => {
      if (parsed.pathname === '/jsxsd/framework/xsMain.jsp') return response(url, '', 404)
      if (parsed.pathname === '/jsxsd/xskb/xskb_list.do') return response(url, QZ_SCHEDULE_HTML)
      if (parsed.pathname === '/jsxsd/kscj/cjcx_list') return response(url, '', 500)
      if (parsed.pathname === '/jsxsd/xsks/xsksap_list') return response(url, '', 404)
      if (parsed.pathname === '/jsxsd/pyfa/topyfamx') return response(url, QZ_PROGRESS_HTML)
      if (parsed.pathname === '/jsxsd/ggly/ysgg_query') return response(url, QZ_NOTICES_HTML)
      if (parsed.pathname === '/jsxsd/grxx/xsxx') return response(url, QZ_PROFILE_HTML)
      return undefined
    })
    const pulled = await qzdataAdapter.pullAll(QZ_BASE, partial.fetcher, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(pulled.schedule?.state).toBe('valid')
    expect(pulled.grades?.state).toBe('error')
    expect(pulled.exams?.state).toBe('unavailable')
    expect(pulled.academicProgress?.state).toBe('valid')
  })
})

const KG_BASE = 'http://jw.example.edu/jwweb'
const KG_SCHEDULE_HTML = `
<html>
<head><title>2026-2027学年第一学期学生课表</title></head>
<body>
<table>
  <tr>
    <th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th>
    <th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th>
  </tr>
  <tr>
    <td>第1-2节</td><td></td>
    <td>大学英语<br>教师：李老师<br>地点：B202<br>1-16周</td>
    <td></td><td></td><td></td><td></td><td></td>
  </tr>
</table>
</body>
</html>`
const KG_GRADES_HTML = `
<table>
  <tr><th>课程</th><th>学分</th><th>成绩</th><th>绩点</th><th>类别</th></tr>
  <tr><td>大学英语</td><td>3</td><td>88</td><td>3.7</td><td>必修</td></tr>
</table>`
const KG_EXAMS_HTML = `
<table>
  <tr><th>考试课程</th><th>考试时间</th><th>考场</th><th>座位号</th></tr>
  <tr><td>大学英语</td><td>2026-12-29 14:30-16:30</td><td>B202</td><td>12</td></tr>
</table>`
const KG_PROFILE_HTML = `
<table>
  <tr><th>学号</th><td>${STUDENT_ID}</td><th>姓名</th><td>青果同学</td></tr>
  <tr><th>学院</th><td>外国语学院</td><th>专业</th><td>英语</td></tr>
  <tr><th>班级</th><td>英语1班</td><th>年级</th><td>2023</td></tr>
</table>`

function kgFetcher(overrides: Record<string, ReturnType<typeof response>> = {}) {
  return checkedFetcher(KG_BASE, (url, parsed) => {
    if (overrides[parsed.pathname]) return overrides[parsed.pathname]
    const bodies: Record<string, string> = {
      '/jwweb/MAINFRM.aspx': '<html><body>青果教务</body></html>',
      '/jwweb/sys/menu.aspx': '<html><body>青果菜单</body></html>',
      '/jwweb/znpk/Pri_StuSel_rpt.aspx': KG_SCHEDULE_HTML,
      '/jwweb/xscj/Stu_MyScore_rpt.aspx': KG_GRADES_HTML,
      '/jwweb/KSSW/stu_ksap_rpt.aspx': KG_EXAMS_HTML,
      '/jwweb/xsxj/Stu_MyInfo_RPT.aspx': KG_PROFILE_HTML
    }
    return bodies[parsed.pathname] === undefined
      ? undefined
      : response(url, bodies[parsed.pathname])
  })
}

describe('kingosoftAdapter', () => {
  it('probes home with menu fallback and rejects auth HTML', async () => {
    const direct = kgFetcher()
    await expect(kingosoftAdapter.probeSession(KG_BASE, direct.fetcher)).resolves.toBeUndefined()
    const fallback = kgFetcher({
      '/jwweb/MAINFRM.aspx': response('http://jw.example.edu/jwweb/MAINFRM.aspx', '', 404)
    })
    await expect(kingosoftAdapter.probeSession(KG_BASE, fallback.fetcher)).resolves.toBeUndefined()
    expect(fallback.calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/jwweb/MAINFRM.aspx',
      '/jwweb/sys/menu.aspx'
    ])
    const auth = kgFetcher({
      '/jwweb/MAINFRM.aspx': response(
        'http://jw.example.edu/jwweb/MAINFRM.aspx',
        '<form><input type="password" name="pwd"></form>'
      )
    })
    await expect(kingosoftAdapter.probeSession(KG_BASE, auth.fetcher)).rejects.toBeInstanceOf(
      JwxtAuthExpiredError
    )
  })

  it('parses schedule, grades, exams, masked profile and closed modules', async () => {
    const { fetcher, calls } = kgFetcher()
    const pulled = await kingosoftAdapter.pullAll(KG_BASE, fetcher, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(pulled.schedule).toMatchObject({
      state: 'valid',
      data: {
        courses: [
          {
            name: '大学英语',
            teacher: '李老师',
            semester: '2026-2027-1',
            schedule: [expect.objectContaining({ weekday: 2, weeks: '1-16', location: 'B202' })]
          }
        ]
      }
    })
    expect(pulled.grades).toMatchObject({
      state: 'valid',
      data: [
        {
          courseName: '大学英语',
          score: '88',
          credit: 3,
          gpa: 3.7,
          courseNature: '必修',
          semester: '2026-2027-1'
        }
      ]
    })
    expect(pulled.exams).toMatchObject({
      state: 'valid',
      data: [
        expect.objectContaining({ courseName: '大学英语', location: 'B202', seatNumber: '12' })
      ]
    })
    expect(pulled.profile).toMatchObject({
      state: 'valid',
      data: {
        studentName: '青果同学',
        studentIdMasked: MASKED_ID,
        college: '外国语学院',
        major: '英语',
        className: '英语1班',
        gradeYear: '2023'
      }
    })
    expect(pulled.academicProgress).toEqual({
      state: 'unavailable',
      message: '青果教务暂未开放此模块自动读取，可尝试抓取当前页。'
    })
    expect(pulled.notices).toEqual({
      state: 'unavailable',
      message: '青果教务暂未开放此模块自动读取，可尝试抓取当前页。'
    })
    expect(JSON.stringify(pulled)).not.toContain(STUDENT_ID)
    expect(calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/jwweb/znpk/Pri_StuSel_rpt.aspx',
      '/jwweb/xscj/Stu_MyScore_rpt.aspx',
      '/jwweb/KSSW/stu_ksap_rpt.aspx',
      '/jwweb/xsxj/Stu_MyInfo_RPT.aspx'
    ])
  })

  it('throws on auth interruption in any module', async () => {
    const { fetcher } = kgFetcher({
      '/jwweb/xscj/Stu_MyScore_rpt.aspx': response(
        'http://jw.example.edu/jwweb/xscj/Stu_MyScore_rpt.aspx',
        '',
        403
      )
    })
    await expect(
      kingosoftAdapter.pullAll(KG_BASE, fetcher, { nowIso: NOW, delayMs: 0 })
    ).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  })
})

const EAMS_BASE = 'http://jw.example.edu/eams'
const EAMS_INDEX_HTML = `
<html>
<head><title>学生课表</title></head>
<body>
<form>
  <select name="semester.id">
    <option value="20261" selected>2026-2027学年第一学期</option>
  </select>
</form>
<script>
  var unitCount = 6;
  bg.form.addInput(form, "ids", "12345");
  bg.form.addInput(form, "semester.id", "20261");
</script>
</body>
</html>`
const EAMS_TABLE_HTML = `
<script>
  var unitCount = 6;
  index = 0*unitCount+1;
  var a = new TaskActivity("T1","王老师","M1","高等数学","R1","A101","001111111100","");
  index = 1*unitCount+0;
  var b = new TaskActivity("T2","李老师","P1","大学物理","R2","B202","111111111111","");
</script>`
const EAMS_HTML_FALLBACK_INDEX = `
<html>
<head><title>2026-2027学年第二学期</title></head>
<body>
<table>
  <tr>
    <th>节次</th><th>星期一</th><th>星期二</th><th>星期三</th>
    <th>星期四</th><th>星期五</th><th>星期六</th><th>星期日</th>
  </tr>
  <tr>
    <td>第1-2节</td>
    <td>离散数学<br>教师：赵老师<br>地点：C303<br>1-16周</td>
    <td></td><td></td><td></td><td></td><td></td><td></td>
  </tr>
</table>
</body>
</html>`
const EAMS_GRADES_HTML = `
<table>
  <tr>
    <th>学年学期</th><th>课程名称</th><th>课程类别</th><th>学分</th>
    <th>成绩</th><th>绩点</th><th>考试性质</th>
  </tr>
  <tr>
    <td>2026-2027学年第一学期</td><td>高等数学</td><td>必修</td>
    <td>4</td><td>90</td><td>4</td><td>正常考试</td>
  </tr>
</table>`
const EAMS_EXAMS_HTML = `
<table>
  <tr><th>课程名称</th><th>考试时间</th><th>考场</th><th>座位号</th></tr>
  <tr><td>高等数学</td><td>2026-12-30 09:00-11:00</td><td>C303</td><td>6</td></tr>
</table>`
const EAMS_PROGRESS_HTML = `
<table>
  <tr><th>课程类别</th><th>要求学分</th><th>已修学分</th><th>尚需学分</th></tr>
  <tr><td>通识必修</td><td>20</td><td>12</td><td>8</td></tr>
</table>`
const EAMS_PROFILE_HTML = `
<table>
  <tr><th>姓名</th><td>树维同学</td><th>学号</th><td>${STUDENT_ID}</td></tr>
  <tr><th>学院</th><td>数学学院</td><th>专业</th><td>数学</td></tr>
  <tr><th>班级</th><td>数学1班</td><th>年级</th><td>2024</td></tr>
  <tr><th>学籍状态</th><td>在读</td></tr>
</table>`

function eamsFetcher(overrides: Record<string, ReturnType<typeof response>> = {}) {
  return checkedFetcher(EAMS_BASE, (url, parsed, init) => {
    if (overrides[parsed.pathname]) return overrides[parsed.pathname]
    const bodies: Record<string, string> = {
      '/eams/homeExt.action': '<html><body>树维教务</body></html>',
      '/eams/home.action': '<html><body>树维教务首页</body></html>',
      '/eams/courseTableForStd.action': EAMS_INDEX_HTML,
      '/eams/courseTableForStd!courseTable.action': init?.method === 'POST' ? EAMS_TABLE_HTML : '',
      '/eams/teach/grade/course/person!historyCourseGrade.action': EAMS_GRADES_HTML,
      '/eams/stdExamTable!examTable.action': EAMS_EXAMS_HTML,
      '/eams/myPlanCompl.action': EAMS_PROGRESS_HTML,
      '/eams/stdDetail.action': EAMS_PROFILE_HTML
    }
    return bodies[parsed.pathname] === undefined
      ? undefined
      : response(url, bodies[parsed.pathname])
  })
}

describe('eamsAdapter', () => {
  it('converts EAMS 01 week bitmaps into compact ranges', () => {
    expect(weeksFromEamsBitmap('001111111100')).toEqual({ weeks: '3-10', maxWeek: 10 })
    expect(weeksFromEamsBitmap('101010')).toEqual({ weeks: '1,3,5', maxWeek: 5 })
    expect(weeksFromEamsBitmap('000000')).toEqual({ weeks: '', maxWeek: 0 })
    expect(weeksFromEamsBitmap('abc')).toEqual({ weeks: '', maxWeek: 0 })
  })

  it('probes home with fallback and rejects auth expiration', async () => {
    const direct = eamsFetcher()
    await expect(eamsAdapter.probeSession(EAMS_BASE, direct.fetcher)).resolves.toBeUndefined()
    const fallback = eamsFetcher({
      '/eams/homeExt.action': response('http://jw.example.edu/eams/homeExt.action', '', 404)
    })
    await expect(eamsAdapter.probeSession(EAMS_BASE, fallback.fetcher)).resolves.toBeUndefined()
    expect(fallback.calls.map((call) => new URL(call.url).pathname)).toEqual([
      '/eams/homeExt.action',
      '/eams/home.action'
    ])
    const auth = eamsFetcher({
      '/eams/homeExt.action': response('http://jw.example.edu/eams/homeExt.action', '', 401)
    })
    await expect(eamsAdapter.probeSession(EAMS_BASE, auth.fetcher)).rejects.toBeInstanceOf(
      JwxtAuthExpiredError
    )
  })

  it('posts the strict read-only schedule form and parses TaskActivity scripts', async () => {
    const { fetcher, calls } = eamsFetcher()
    const pulled = await eamsAdapter.pullAll(EAMS_BASE, fetcher, {
      nowIso: NOW,
      delayMs: 0
    })
    const post = calls.find((call) => call.init?.method === 'POST')
    expect(post?.init?.body).toBe('ignoreHead=1&setting.kind=std&semester.id=20261&ids=12345')
    expect(pulled.schedule).toMatchObject({
      state: 'valid',
      data: {
        courses: [
          {
            name: '高等数学',
            teacher: '王老师',
            semester: '2026-2027-1',
            maxWeek: 10,
            schedule: [
              expect.objectContaining({
                weekday: 1,
                startTime: '08:55',
                endTime: '09:40',
                weeks: '3-10',
                location: 'A101'
              })
            ]
          },
          {
            name: '大学物理',
            teacher: '李老师',
            semester: '2026-2027-1',
            schedule: [
              expect.objectContaining({
                weekday: 2,
                startTime: '08:00',
                endTime: '08:45',
                weeks: '1-12',
                location: 'B202'
              })
            ]
          }
        ]
      }
    })
    expect(pulled.grades).toMatchObject({
      state: 'valid',
      data: [
        {
          courseName: '高等数学',
          semester: '2026-2027-1',
          courseNature: '必修',
          numericScore: 90,
          gpa: 4
        }
      ]
    })
    expect(pulled.exams).toMatchObject({
      state: 'valid',
      data: [expect.objectContaining({ courseName: '高等数学', location: 'C303', seatNumber: '6' })]
    })
    expect(pulled.academicProgress).toMatchObject({
      state: 'valid',
      data: [expect.objectContaining({ category: '通识必修', requiredCredits: 20 })]
    })
    expect(pulled.profile).toMatchObject({
      state: 'valid',
      data: {
        studentName: '树维同学',
        studentIdMasked: MASKED_ID,
        college: '数学学院',
        major: '数学',
        className: '数学1班',
        gradeYear: '2024',
        currentTerm: '2026-2027-1'
      }
    })
    expect(pulled.notices).toEqual({
      state: 'unavailable',
      message: '树维 EAMS 暂未开放通知自动读取。'
    })
    expect(JSON.stringify(pulled)).not.toContain(STUDENT_ID)
  })

  it('falls back to HTML course tables when ids or semester are missing', async () => {
    const { fetcher, calls } = eamsFetcher({
      '/eams/courseTableForStd.action': response(
        EAMS_BASE + '/courseTableForStd.action',
        EAMS_HTML_FALLBACK_INDEX
      )
    })
    const pulled = await eamsAdapter.pullAll(EAMS_BASE, fetcher, { nowIso: NOW, delayMs: 0 })
    expect(pulled.schedule).toMatchObject({
      state: 'valid',
      data: {
        courses: [
          {
            name: '离散数学',
            semester: '2026-2027-2',
            schedule: [expect.objectContaining({ weekday: 1, location: 'C303' })]
          }
        ]
      }
    })
    expect(calls.some((call) => call.init?.method === 'POST')).toBe(false)
  })

  it('falls back from grade/exam endpoints to unparameterized history endpoints', async () => {
    const fallback = checkedFetcher(EAMS_BASE, (url, parsed) => {
      if (parsed.pathname === '/eams/courseTableForStd.action')
        return response(url, EAMS_INDEX_HTML)
      if (parsed.pathname === '/eams/courseTableForStd!courseTable.action')
        return response(url, EAMS_TABLE_HTML)
      if (parsed.pathname === '/eams/teach/grade/course/person!historyCourseGrade.action') {
        const hasQuery = parsed.searchParams.get('projectType') === 'MAJOR'
        return hasQuery ? response(url, '', 404) : response(url, EAMS_GRADES_HTML)
      }
      if (parsed.pathname === '/eams/stdExamTable!examTable.action') return response(url, '', 404)
      if (parsed.pathname === '/eams/stdExamTable.action') return response(url, EAMS_EXAMS_HTML)
      if (parsed.pathname === '/eams/myPlanCompl.action') return response(url, EAMS_PROGRESS_HTML)
      if (parsed.pathname === '/eams/stdDetail.action') return response(url, EAMS_PROFILE_HTML)
      return undefined
    })
    const pulled = await eamsAdapter.pullAll(EAMS_BASE, fallback.fetcher, {
      nowIso: NOW,
      delayMs: 0
    })
    expect(pulled.grades).toMatchObject({ state: 'valid' })
    expect(pulled.exams).toMatchObject({ state: 'valid' })
    expect(
      fallback.calls.filter((call) =>
        new URL(call.url).pathname.endsWith('historyCourseGrade.action')
      )
    ).toHaveLength(2)
  })

  it('throws on auth interruption in any module', async () => {
    const { fetcher } = eamsFetcher({
      '/eams/myPlanCompl.action': response('http://jw.example.edu/eams/myPlanCompl.action', '', 403)
    })
    await expect(
      eamsAdapter.pullAll(EAMS_BASE, fetcher, { nowIso: NOW, delayMs: 0 })
    ).rejects.toBeInstanceOf(JwxtAuthExpiredError)
  })
})

const PII = {
  name: '钟嘉扬',
  sid: '202401010123',
  idCard: '440106200501011234',
  phone: '13800138000',
  email: 'zhongjiayang@mysecret-univ.edu.cn',
  password: 'SuperSecret123',
  sessionSecret: 'SECRETSESSIONVALUE9876',
  ticket: 'ST-TICKETVALUE4321',
  host: 'jw.mysecret-univ.edu.cn',
  course: '高等数学',
  score: '98.5'
}
const SKELETON_URL = `https://${PII.host}/jsxsd/xskb/xskb_list.do;jsessionid=${PII.sessionSecret}?ticket=${PII.ticket}&xnxq01id=2026-2027-1`
const SKELETON_HTML = `
<!doctype html>
<html>
<head>
  <title>强智教务 - 学生课表</title>
  <script>
    var session = "${PII.sessionSecret}";
    var name = "${PII.name}";
    var sid = "${PII.sid}";
  </script>
</head>
<body>
  <form id="queryForm" action="/jsxsd/xskb/xskb_list.do?JSESSIONID=${PII.sessionSecret}" method="post">
    <input type="password" name="password" value="${PII.password}">
    <input type="text" name="xh" value="${PII.sid}">
    <input type="text" name="xm" value="${PII.name}">
    <input type="text" name="email" value="${PII.email}">
    <input type="text" name="mobile" value="${PII.phone}">
    <input type="text" name="idcard" value="${PII.idCard}">
    <select id="xnxq01id" name="xnxq01id">
      <option value="2026-2027-1" selected>2026-2027-1</option>
    </select>
  </form>
  <table id="kbtable">
    <tr><th>课程名称</th><th>学分</th><th>成绩</th><th>周次</th><th>教师</th></tr>
    <tr>
      <td>${PII.name}的${PII.course}</td><td>4</td><td>${PII.score}</td>
      <td>1-16周</td><td>${PII.name}</td>
    </tr>
  </table>
  <a href="https://${PII.host}/jsxsd/ggly/ysgg_query?ticket=${PII.ticket}">通知</a>
  <iframe src="https://${PII.host}/jsxsd/grxx/xsxx?id=${PII.sid}&ticket=${PII.ticket}"></iframe>
</body>
</html>`

const SENSITIVE_VALUES = [
  PII.name,
  PII.sid,
  PII.idCard,
  PII.phone,
  PII.email,
  PII.password,
  PII.sessionSecret,
  PII.ticket,
  PII.host,
  PII.course,
  PII.score
]

describe('redacted JWXT DOM skeleton privacy adversarial checks', () => {
  it('strips every PII value while preserving headers, cell shapes, forms and vendor signatures', () => {
    const report = buildRedactedJwxtSkeleton(SKELETON_HTML, SKELETON_URL, {
      nowIso: NOW,
      knownSecrets: [PII.name, PII.host]
    })
    expect(report.detectedVendorHint).toBe('qzdata')
    expect(report.matchedSignatures).toEqual(
      expect.arrayContaining(['url:qzdata', 'html:qzdata-jsxsd'])
    )
    expect(report.pagePath).toBe('/jsxsd/xskb/xskb_list.do')
    expect(report.tables[0]?.headers).toEqual(
      expect.arrayContaining(['课程名称', '学分', '成绩', '周次'])
    )
    expect(report.tables[0]?.sampleRowShapes[0]).toEqual(
      expect.arrayContaining(['<TEXT:mid>', '<NUM>', '<WEEK_RANGE>'])
    )
    expect(report.forms[0]?.actionPath).toBe('/jsxsd/xskb/xskb_list.do')
    expect(report.forms[0]?.fields.map((field) => field.name)).toEqual(
      expect.arrayContaining(['xnxq01id', 'password', 'xh', 'xm'])
    )
    expect(report.redactionSummary.maskedCells).toBeGreaterThan(0)
    expect(report.redactionSummary.strippedInputValues).toBeGreaterThan(0)
    expect(report.redactionSummary.strippedScripts).toBeGreaterThan(0)
    for (const value of SENSITIVE_VALUES) {
      expect(report.skeletonJson).not.toContain(value)
      expect(report.issueMarkdown).not.toContain(value)
    }
  })

  it('also keeps service exportRedactedSkeleton free of PII with known profile secrets', async () => {
    const store = new StudyNextStore(':memory:')
    stores.push(store)
    const portal = {
      openLogin: vi.fn(async () => {}),
      closeLogin: vi.fn(),
      approveTrustedDomainAndResume: vi.fn(),
      fetchInSession: vi.fn<JwxtHttpFetcher>(async (url) => response(url, '')),
      captureActivePageHtml: vi.fn(async () => ({ url: SKELETON_URL, html: SKELETON_HTML })),
      clearSession: vi.fn(async () => {}),
      suspend: vi.fn(),
      resume: vi.fn()
    }
    const service = new JwxtSessionService({
      store,
      portal,
      now: () => NOW,
      delayMs: 0
    })
    expect(
      service.configure(`https://${PII.host}/jsxsd/xskb/xskb_list.do?ticket=old`)
    ).toMatchObject({
      status: { adapterKind: 'qzdata', configured: true }
    })
    store.persistJwxtSyncAndMerge(
      {
        profile: {
          state: 'valid',
          data: {
            studentName: PII.name,
            studentIdMasked: MASKED_ID,
            college: null,
            major: null,
            className: null,
            gradeYear: null,
            currentTerm: null,
            statusLabel: null,
            updatedAt: NOW
          }
        }
      },
      undefined,
      NOW
    )
    const report = await service.exportRedactedSkeleton()
    expect(report.detectedVendorHint).toBe('qzdata')
    expect(service.getLastRedactedSkeleton()).toEqual(report)
    for (const value of SENSITIVE_VALUES) {
      expect(report.skeletonJson).not.toContain(value)
      expect(report.issueMarkdown).not.toContain(value)
    }
  })
})
