import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { openStartupWorkspace } from '../../src/main/startup-workspace'
import { createToolRegistry } from '../../src/mcp/tools'
import type { CourseSession } from '../../src/shared/types'

const studentId = '203345678901'
const maskedStudentId = '2033****8901'
const studentName = '教务夹具学生'
const math = '高等数学'
const pe = '大学体育'
const cxNotice = '学习通夹具课程公告'
const jwxtNotice = '教务夹具考试通知'
const privacyLabel = '允许本机 Agent / MCP 读取教务成绩与学业进度'
const semester = '2026-2027-1'
const originalSchedule: CourseSession[] = [
  {
    id: 'chaoxing-math-session',
    weekday: 1,
    startTime: '10:00',
    endTime: '11:40',
    weeks: '1-9',
    location: '学习通原教室'
  }
]
const officialMathSession = {
  weekday: 2,
  startTime: '08:00',
  endTime: '09:40',
  weeks: '1-16',
  location: '教务教室 B202'
}

const responses = new Map<string, string | object>([
  [
    'GET /jwglxt/kbcx/xskbcx_cxXskbcxIndex.html?gnmkdm=N2151',
    '<select id="xnm"><option value="2026" selected>2026</option></select>' +
      '<select id="xqm"><option value="3" selected>秋</option></select>'
  ],
  [
    'POST /jwglxt/kbcx/xskbcx_cxXsgrkb.html?gnmkdm=N2151',
    {
      xsxx: { xqkssj: '2026-08-31' },
      kbList: [
        {
          kcmc: math,
          kch: 'M1',
          jxb_id: 'math-1',
          xm: '数学教师',
          xf: '4',
          xqj: 2,
          jcs: '1-2',
          zcd: '1-16周',
          cdmc: officialMathSession.location
        },
        {
          kcmc: pe,
          kch: 'PE1',
          jxb_id: 'pe-1',
          xm: '体育教师',
          xf: '2',
          xqj: 4,
          jcs: '5-6',
          zcd: '1-16周',
          cdmc: '体育馆'
        }
      ]
    }
  ],
  [
    'POST /jwglxt/kbcx/xskbcx_cxRjc.html?gnmkdm=N2151',
    {
      jcList: [
        { jcdm: '1', kssj: '08:00', jssj: '08:45' },
        { jcdm: '2', kssj: '08:55', jssj: '09:40' },
        { jcdm: '3', kssj: '10:00', jssj: '10:45' },
        { jcdm: '4', kssj: '10:55', jssj: '11:40' },
        { jcdm: '5', kssj: '14:00', jssj: '14:45' },
        { jcdm: '6', kssj: '14:55', jssj: '15:40' }
      ]
    }
  ],
  [
    'POST /jwglxt/kbcx/xskbcx_cxXstkxx.html?doType=query&gnmkdm=N2151',
    { items: [{ kind: 'holiday', date: '2026-10-01', label: '夹具停课' }] }
  ],
  [
    'POST /jwglxt/cjcx/cjcx_cxXsgrcj.html?doType=query&gnmkdm=N305005',
    {
      items: [
        { kcmc: math, kch: 'M1', cj: '91.5', jd: '4.5', xf: 4, xnm: 2026, xqm: 3 },
        {
          kcmc: '程序设计',
          kch: 'CS1',
          cj: '82',
          jd: '3.6',
          xf: 2,
          xnm: 2026,
          xqm: 3,
          ksxz: '补考'
        }
      ]
    }
  ],
  [
    'POST /jwglxt/kwgl/kscx_cxXsksxxIndex.html?doType=query&gnmkdm=N358105',
    {
      items: [
        {
          kcmc: math,
          kssj: '2026-12-28(09:00-11:00)',
          cdxqmc: '东校区',
          cdmc: 'A101',
          zwh: 8,
          ksfs: '闭卷'
        }
      ]
    }
  ],
  [
    'GET /jwglxt/xsxy/xsxyqk_cxXsxyqkIndex.html?gnmkdm=N105515',
    {
      items: [
        { xfyqjd_mc: '专业必修', yqzxf: '55', hdxf: '31.5', zxxf: 3 },
        { xfyqjd_mc: '公共必修', yqzxf: '10', hdxf: '5.5', zxxf: 2 }
      ]
    }
  ],
  [
    'GET /jwglxt/xtgl/index_cxNews.html?localeKey=zh_CN&gnmkdm=index',
    `<ul><li><a href="/jwglxt/xtgl/fixture-news.html">${jwxtNotice}</a></li></ul>`
  ],
  [
    'GET /jwglxt/xsxxxggl/xsgrxxwh_cxXsgrxx.html?gnmkdm=N100801',
    `<table><tr><th>姓名</th><td>${studentName}</td><th>学号</th><td>${studentId}</td></tr>
     <tr><th>学院</th><td>夹具学院</td><th>学籍状态</th><td>在读</td></tr></table>`
  ]
])

function launchJwxtApp(dataDir: string): ReturnType<typeof electron.launch> {
  const env = { ...process.env, STUDYNEXT_DATA_DIR: dataDir }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  return electron.launch({
    args: [
      '.',
      '--no-sandbox',
      '--disable-gpu',
      '--no-proxy-server',
      `--user-data-dir=${dataDir}`,
      '--host-resolver-rules=MAP *.fixture.edu 127.0.0.1'
    ],
    cwd: process.cwd(),
    env
  })
}

function seedChaoxing(dataDir: string): string {
  const { store } = openStartupWorkspace(dataDir)
  try {
    const { course } = store.upsertProviderCourse(
      {
        externalId: 'fixture-math',
        name: math,
        teacher: '数学教师',
        semester,
        semesterStart: '2026-08-31',
        schedule: originalSchedule,
        maxWeek: 9,
        sourceUrl: null
      },
      'chaoxing'
    )
    store.createTask(
      {
        title: '数学夹具作业',
        description: '',
        courseId: course.id,
        dueAt: '2026-12-20T08:00:00.000Z',
        kind: 'homework',
        priority: 'medium',
        reminderOffsets: []
      },
      { source: 'chaoxing', externalId: 'fixture-math-task' }
    )
    store.upsertProviderNotice(
      {
        externalId: 'fixture-cx-notice',
        title: cxNotice,
        body: '非教务通知应被来源筛选排除。',
        courseName: math,
        publishedAt: '2026-09-01T00:00:00.000Z'
      },
      'chaoxing'
    )
    return course.id
  } finally {
    store.close()
  }
}

function ui(page: Page) {
  const topbar = page.locator('.studio-topbar')
  const nav = topbar.locator('.studio-pill-item')
  const courseRail = page.getByLabel('课程列表')
  const settings = page.getByRole('region', { name: '账号与同步' })
  const card = settings.getByTestId('jwxt-settings-card')
  return {
    nav,
    courseRail,
    card,
    progress: page.getByTestId('jwxt-academic-progress'),
    grades: page.getByTestId('jwxt-grades-section'),
    profile: card.getByLabel('学籍概览', { exact: true }),
    privacy: card.getByRole('checkbox', { name: privacyLabel, exact: true }),
    async openSettings() {
      await topbar.getByRole('button', { name: '设置', exact: true }).click()
      await page
        .locator('.settings-nav')
        .getByRole('button', { name: '账号与同步', exact: true })
        .click()
      await expect(card).toBeVisible()
    },
    async openCourses() {
      await nav.getByText('课程', { exact: true }).click()
      await expect(courseRail).toBeVisible()
    },
    async openCourseGallery() {
      const gallery = courseRail.getByRole('button', { name: /^全部课程/ })
      if ((await gallery.getAttribute('aria-pressed')) !== 'true') await gallery.click()
      await expect(page.getByRole('heading', { name: '本学期课程空间' })).toBeVisible()
    },
    async openTasksTab(name: string | RegExp) {
      await nav.getByText('作业', { exact: true }).click()
      const tab = page.getByRole('tab', { name, exact: typeof name === 'string' })
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected', 'true')
    },
    async openNotices() {
      await topbar.getByRole('button', { name: '通知收件箱', exact: true }).click()
      await expect(page.getByRole('heading', { name: '通知中心' })).toBeVisible()
    },
    courseRows(name: string) {
      return courseRail.locator('.course-rail-item').filter({
        has: page.getByText(name, { exact: true })
      })
    }
  }
}

async function expectNoRendererErrors(page: Page): Promise<void> {
  expect(await page.pageErrors()).toEqual([])
  expect(
    (await page.consoleMessages())
      .filter((message) => message.type() === 'error')
      .map((message) => message.text())
  ).toEqual([])
}

async function expectMaskedProfile(page: Page): Promise<void> {
  const { profile } = ui(page)
  await expect(profile.getByText(studentName, { exact: true })).toBeVisible()
  await expect(profile.getByText(maskedStudentId, { exact: true })).toBeVisible()
  expect(await page.content()).not.toContain(studentId)
}

async function expectExamSeat(page: Page): Promise<void> {
  await ui(page).openTasksTab(/^考试安排/)
  await expect(page.getByText('东校区 · A101', { exact: true })).toBeVisible()
  await expect(page.locator('.exam-seat-badge')).toHaveText('8 号')
}

test('未配置教务时不显示教务数据，且顶栏只有三个主入口', async () => {
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-jwxt-unconfigured-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await launchJwxtApp(dataDir)
    const page = await app.firstWindow()
    const view = ui(page)
    await expect(view.nav).toHaveCount(3)
    await expect(view.nav).toHaveText(['今天', '课程', '作业'])
    await expect(page.locator('.source-pill.jwxt')).toHaveCount(0)

    await view.openCourses()
    await view.openCourseGallery()
    await expect(view.progress).toHaveCount(0)
    await expect(page.locator('.source-pill.jwxt')).toHaveCount(0)
    await view.openTasksTab('成绩与批语')
    await expect(view.grades).toHaveCount(0)
    await expect(page.locator('.source-pill.jwxt')).toHaveCount(0)

    await view.openSettings()
    await expect(view.card.getByText('未配置', { exact: true })).toBeVisible()
    await expect(view.privacy).toBeVisible()
    await expect(view.privacy).not.toBeChecked()
    await expectNoRendererErrors(page)
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }
})

test('正方教务六模块只读同步、离线重启、隐私授权与退出还原', async () => {
  test.setTimeout(120_000)
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-jwxt-sync-'))
  const requests: string[] = []
  const server = createServer((request, response) => {
    const key = `${request.method} ${request.url}`
    requests.push(key)
    const body = responses.get(key)
    request.resume()
    if (body === undefined) {
      response.writeHead(404).end()
      return
    }
    const html = typeof body === 'string'
    response
      .writeHead(200, {
        'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8'
      })
      .end(html ? body : JSON.stringify(body))
  })
  async function stopServer(): Promise<void> {
    if (!server.listening) return
    const closed = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await closed
  }
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined

  try {
    const courseId = seedChaoxing(dataDir)
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture HTTP server not bound')
    const baseUrl = `http://jw.fixture.edu:${address.port}/jwglxt`

    app = await launchJwxtApp(dataDir)
    let page = await app.firstWindow()
    let view = ui(page)
    const bootstrap = () => page.evaluate(() => window.studynext.bootstrap())
    const expectChaoxingSchedule = (schedule: CourseSession[]) =>
      expect
        .poll(async () => (await bootstrap()).courses.find(({ id }) => id === courseId)?.schedule)
        .toEqual(schedule)
    const expectMergedSchedule = () =>
      expect
        .poll(async () => (await bootstrap()).courses.find(({ id }) => id === courseId))
        .toMatchObject({
          source: 'chaoxing',
          scheduleSource: 'jwxt',
          credit: 4,
          schedule: [expect.objectContaining(officialMathSession)]
        })

    await test.step('保存规范化地址并读取六模块', async () => {
      await view.openSettings()
      const addressInput = view.card.getByRole('textbox', { name: '教务系统地址' })
      await addressInput.fill(baseUrl + '/xtgl/index_initMenu.html?jsdm=xs&_t=123')
      await view.card.getByRole('button', { name: '保存地址', exact: true }).click()
      await expect(addressInput).toHaveValue(baseUrl)
      await expect(view.card.getByText('正方新教务（自动 6 模块）')).toBeVisible()
      await expect(view.card.getByText('校内 HTTP 连接（仅限本校主机）')).toBeVisible()
      const modules = view.card.locator('.jwxt-module-pill')
      await expect(modules.locator('.jwxt-module-state')).toHaveText(
        Array<string>(6).fill('未读取')
      )
      expect(requests).toEqual([])

      await view.card.getByRole('button', { name: '手动同步教务', exact: true }).click()
      await expect(modules.locator('.jwxt-module-state')).toHaveText(
        Array<string>(6).fill('已读取')
      )
      await expect(modules.locator('.jwxt-module-count')).toHaveText(['2', '2', '1', '2', '1', '1'])
      await expectMaskedProfile(page)
      expect(requests).toEqual([...responses.keys()])
      expect((await bootstrap()).jwxt?.adjustments).toEqual([
        expect.objectContaining({ date: '2026-10-01', kind: 'holiday', label: '夹具停课' })
      ])
    })

    await test.step('课程合并、学分进度与来源筛选', async () => {
      await view.openCourses()
      await view.openCourseGallery()
      await expect(view.progress.getByText('37.0 / 65.0', { exact: true })).toBeVisible()
      await view.progress.getByRole('button', { name: '展开分类（2）' }).click()
      await expect(view.progress.getByText('专业必修', { exact: true })).toBeVisible()
      await expect(view.progress.getByText('公共必修', { exact: true })).toBeVisible()

      // 全宽画廊模式下左侧 .course-rail 刻意收起，先点画廊右上角返回按钮回到工作台。
      await page.locator('.course-gallery-back').click()
      await expect(view.courseRail).toBeVisible()

      const mathRow = view.courseRows(math)
      const peRow = view.courseRows(pe)
      await expect(mathRow).toHaveCount(1)
      await expect(mathRow).toHaveAttribute('data-course-id', courseId)
      await expect(mathRow.getByTitle('1 项待交作业')).toBeVisible()
      await mathRow.click()
      await expect(page.locator('.course-hero-credit')).toHaveText('4 学分')
      await expectMergedSchedule()
      await expect(peRow.locator('.source-pill.jwxt')).toHaveText('教务')

      const filter = view.courseRail.getByRole('group', { name: '按来源筛选' })
      await filter.getByRole('button', { name: '教务', exact: true }).click()
      await expect(peRow).toBeVisible()
      await expect(mathRow).toHaveCount(0)
      await filter.getByRole('button', { name: '全部', exact: true }).click()
      await expect(mathRow).toBeVisible()
    })

    await test.step('官方考试、成绩及悬停时的成绩隐私遮罩', async () => {
      await expectExamSeat(page)
      await view.openTasksTab('成绩与批语')
      const gpa = view.grades.locator('.jwxt-gpa-kpi').filter({ hasText: '加权平均绩点' })
      await expect(gpa.locator('.jwxt-sensitive-value')).toHaveText('4.20')
      // A 4.20 term GPA should fill 84% of the 5-point bar, not saturate a 4-point bar.
      await expect(view.grades.locator('.jwxt-gpa-bar-fill')).toHaveAttribute(
        'style',
        'width: 84%;'
      )
      await expect(view.grades.getByRole('row').filter({ hasText: '程序设计' })).toContainText(
        '补考'
      )

      const score = view.grades.getByRole('cell', { name: '91.5', exact: true })
      const toggle = view.grades.getByTestId('jwxt-hide-grades-toggle')
      await expect(score).toHaveCSS('filter', 'none')
      await toggle.click()
      await expect(view.grades).toHaveAttribute('data-grades-hidden', 'true')
      await expect(score).toHaveCSS('filter', 'blur(7px)')
      // The mask disables pointer events on the cells; move the pointer over the score anyway.
      await score.hover({ force: true })
      await expect(score).toHaveCSS('filter', 'blur(7px)')
      await toggle.click()
      await expect(view.grades).toHaveAttribute('data-grades-hidden', 'false')
      await expect(score).toHaveCSS('filter', 'none')
    })

    await test.step('教务通知与学习通通知可分开筛选', async () => {
      await view.openNotices()
      const notice = page.locator('.notice-row').filter({ hasText: jwxtNotice })
      await expect(notice.locator('.source-pill.jwxt')).toHaveText('教务')
      await expect(page.getByText(cxNotice, { exact: true })).toBeVisible()
      await page
        .getByRole('group', { name: '按来源筛选' })
        .getByRole('button', { name: '教务', exact: true })
        .click()
      await expect(notice).toBeVisible()
      await expect(page.getByText(cxNotice, { exact: true })).toHaveCount(0)
    })

    await test.step('解除绑定会还原学习通课表，切回自动则重新合并', async () => {
      const openCalibration = async () => {
        await view.openSettings()
        await view.card.getByRole('button', { name: /课程匹配校准/ }).click()
        return view.card.getByRole('combobox', { name: `课程匹配：${math}`, exact: true })
      }
      const link = await openCalibration()
      await expect(link).toHaveValue('auto')
      await link.selectOption('unlinked')
      await expect(view.card.getByText('独立教务课程', { exact: true })).toBeVisible()
      await view.openCourses()
      const mathRows = view.courseRows(math)
      await expect(mathRows).toHaveCount(2)
      await expect(mathRows.locator('.source-pill.jwxt')).toHaveText('教务')
      await expectChaoxingSchedule(originalSchedule)

      const reopenedLink = await openCalibration()
      await expect(reopenedLink).toHaveValue('unlinked')
      await reopenedLink.selectOption('auto')
      await expect(view.card.getByText('自动合并', { exact: true })).toBeVisible()
      await view.openCourses()
      await expect(mathRows).toHaveCount(1)
      await expect(mathRows).toHaveAttribute('data-course-id', courseId)
      await expectMergedSchedule()
      await expectNoRendererErrors(page)
    })

    await test.step('关闭 HTTP 服务后重启，验证离线数据仍可读', async () => {
      await app?.close()
      app = undefined
      await stopServer()

      app = await launchJwxtApp(dataDir)
      page = await app.firstWindow()
      view = ui(page)
      await expect(view.nav).toHaveCount(3)
      await view.openSettings()
      await expectMaskedProfile(page)
      await view.openCourses()
      await view.openCourseGallery()
      await expect(view.progress.getByText('37.0 / 65.0', { exact: true })).toBeVisible()
      await expectMergedSchedule()
      await expectExamSeat(page)
      await view.openTasksTab('成绩与批语')
      await expect(view.grades.getByRole('cell', { name: '91.5', exact: true })).toBeVisible()
    })

    await test.step('MCP 默认拒绝成绩访问，授权后只返回非身份字段', async () => {
      const registry = createToolRegistry({ dataDir })
      const readAcademicSummary = () => registry.call('studynext_get_academic_summary')
      await view.openSettings()
      await expect(view.privacy).not.toBeChecked()
      expect(await readAcademicSummary()).toMatchObject({
        isError: false,
        result: { allowed: false, message: expect.stringContaining('未授权') }
      })
      // Use the native checkbox's keyboard interaction (the switch track covers its click target).
      await expect(view.privacy).toBeEnabled()
      await view.privacy.press('Space')
      await expect(view.privacy).toBeChecked()
      await expect.poll(readAcademicSummary).toMatchObject({
        isError: false,
        result: {
          allowed: true,
          gpaSummary: { weightedGpa: 4.2 },
          grades: expect.arrayContaining([expect.objectContaining({ courseName: math })]),
          academicProgress: expect.arrayContaining([
            expect.objectContaining({ category: '专业必修' })
          ])
        }
      })
      const serialized = JSON.stringify(await readAcademicSummary())
      for (const privateValue of [
        studentId,
        maskedStudentId,
        studentName,
        'studentName',
        'studentId',
        'profile'
      ]) {
        expect(serialized).not.toContain(privateValue)
      }
    })

    await test.step('退出并清除缓存后只保留原学习通课程和课表', async () => {
      await view.card.getByRole('button', { name: '退出教务', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: '退出教务系统' })
      await dialog.getByRole('checkbox', { name: /^同时清除本机缓存的教务数据/ }).check()
      await dialog.getByRole('button', { name: '确认退出', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect(view.profile).toHaveCount(0)

      await view.openCourses()
      await view.openCourseGallery()
      await expect(view.progress).toHaveCount(0)
      await page.locator('.course-gallery-back').click()
      await expect(view.courseRail).toBeVisible()
      await expect(view.courseRows(pe)).toHaveCount(0)
      await expect(view.courseRows(math)).toHaveAttribute('data-course-id', courseId)
      await expectChaoxingSchedule(originalSchedule)
      await view.openTasksTab('成绩与批语')
      await expect(view.grades).toHaveCount(0)
      await view.openTasksTab(/^考试安排/)
      await expect(page.locator('.exam-seat-badge')).toHaveCount(0)
      await expectNoRendererErrors(page)
    })
  } finally {
    try {
      await app?.close()
    } finally {
      try {
        await stopServer()
      } finally {
        rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      }
    }
  }
})
