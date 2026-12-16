import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, _electron as electron } from '@playwright/test'
import { openStartupWorkspace } from '../../src/main/startup-workspace'
import { UNIPUS_SESSION_STATUS_KEY } from '../../src/main/storage/domain/unipus'
import {
  PORTAL_PARTITION,
  UNIPUS_LOGIN_URL,
  UNIPUS_PORTAL_PARTITION,
  UNIPUS_PORTAL_URL
} from '../../src/shared/constants'
import type { StudyNextApi, UnipusLoginDetectedEvent } from '../../src/shared/types'

interface LoginFixtureWindow extends Window {
  studynext: StudyNextApi
  unipusLoginEvents?: UnipusLoginDetectedEvent[]
}

const unipusPartition = UNIPUS_PORTAL_PARTITION
const exp = Math.floor(Date.now() / 1000) + 3600
const jwt = [
  'eyJhbGciOiJIUzI1NiJ9',
  Buffer.from(JSON.stringify({ sub: 'fixture-account', exp })).toString('base64url'),
  'fixture-signature'
].join('.')
const rt = 'fixture-official-refresh-token'
const rotatedJwt = jwt.replace(/fixture-signature$/, 'fixture-rotated-signature')
const refreshUrl = 'https://sso.unipus.cn/sso/4.0/sso/refresh_jwt'

function launchUnipusApp(dataDir: string): ReturnType<typeof electron.launch> {
  const env = { ...process.env, STUDYNEXT_DATA_DIR: dataDir }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  return electron.launch({
    args: [
      '.',
      '--no-sandbox',
      '--disable-gpu',
      '--no-proxy-server',
      `--user-data-dir=${dataDir}`,
      '--host-resolver-rules=MAP *.unipus.cn ~NOTFOUND'
    ],
    cwd: process.cwd(),
    env
  })
}

test('未接入 U校园 时主界面无任何 U校园 痕迹，接入入口在设置页', async () => {
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-unipus-ui-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await launchUnipusApp(dataDir)
    const page = await app.firstWindow()
    const topbar = page.locator('.studio-topbar')
    const chaoxingOnboarding = page
      .locator('.today-onboarding-card')
      .getByRole('button', { name: '登录学习通', exact: true })

    // 顶栏只保留 今天 / 课程 / 作业，没有任何平台切换器。
    await expect(topbar.getByRole('tablist', { name: '平台切换' })).toHaveCount(0)
    await expect(topbar.getByText('U校园', { exact: true })).toHaveCount(0)
    await expect(chaoxingOnboarding).toBeVisible()
    await expect(page.getByRole('region', { name: 'U校园 AI 版 接入引导' })).toHaveCount(0)

    await topbar.getByRole('button', { name: '设置', exact: true }).click()
    const settings = page.getByRole('region', { name: '账号与同步' })
    await expect(settings.getByText('第三方学习平台接入（可选）', { exact: true })).toBeVisible()
    await expect(settings.getByText('U校园 AI 版', { exact: true })).toBeVisible()
    const expandUnipus = settings.getByRole('button', { name: '接入 U校园 AI 版' })
    if (await expandUnipus.isVisible()) {
      await expandUnipus.click()
    }
    const autoSync = settings.getByRole('checkbox', { name: '后台自动同步 U校园' })
    await expect(autoSync).toBeVisible()
    await expect(autoSync).not.toBeChecked()

    await topbar.getByRole('button', { name: '今天', exact: true }).click()
    await expect(chaoxingOnboarding).toBeVisible()

    expect(await page.pageErrors()).toEqual([])
    expect(
      (await page.consoleMessages())
        .filter((message) => message.type() === 'error')
        .map((message) => message.text())
    ).toEqual([])
  } finally {
    await app?.close()
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('U校园 5.0 repairs saved legacy routes and opens observed iPublish sections', async () => {
  const resourceId = '20001375668'
  const resourcePage = `https://uai.unipus.cn/app/cmgt/resource-detail/${resourceId}`
  const textbookOrigin = 'https://ucontent.unipus.cn'
  const textbookPath = '/_ipublishpc_default/pc.html'
  const instanceId = 'course-v3:fixture-chapter-textbook'
  const classId = '9'
  const unitId = 'u1'
  const textbookPage = `${textbookOrigin}${textbookPath}?cid=${classId}&theme=3264FA&aitutorialId=1&source=cloud&courseResourceId=${resourceId}#/${instanceId}/courseware/${unitId}`
  const obsoletePage = textbookPage.replace(textbookPath, '/_explorationpc_default/pc.html')
  const externalUrl = 'https://outside.invalid/unipus-redirect'
  const courseName = '数字教材 E2E'
  const unitTitle = 'Unit 1'
  const sections = [
    { id: 'u1g1', title: 'Learning objectives', completed: true },
    { id: 'u1g2', title: 'Passage A', completed: false },
    { id: 'u1g3', title: 'Passage B', completed: true }
  ]
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-unipus-chapter-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { store } = openStartupWorkspace(dataDir)
    try {
      store.bindUnipusAccount('fixture-account')
      store.setMeta(UNIPUS_SESSION_STATUS_KEY, JSON.stringify({ schoolId: classId }))
      const { course } = store.upsertProviderCourse(
        {
          externalId: 'fixture-chapter-course',
          name: courseName,
          teacher: '',
          sourceUrl: resourcePage,
          clazzId: classId,
          learningProgress: {
            finishedPoints: null,
            totalPoints: null,
            continueStudyUrl: obsoletePage,
            courseInstanceId: instanceId
          }
        },
        'unipus'
      )
      store.upsertUnipusChapter({
        courseId: course.id,
        externalId: `unipus:unit:${resourceId}:${unitId}`,
        title: unitTitle,
        sortOrder: 0,
        progress: 0,
        sourceUrl: obsoletePage,
        learningStrategy: {
          caption: null,
          requirement: 'required',
          studyEndAt: null,
          requiredTaskCount: 7
        },
        sections: [],
        points: []
      })
    } finally {
      store.close()
    }

    const electronApp = await launchUnipusApp(dataDir)
    app = electronApp
    const page = await electronApp.firstWindow()
    const finishFixtureBootstrap = await electronApp.evaluateHandle(
      async ({ session }, args) => {
        const partition = session.fromPartition(args.partition, { cache: false })
        const bootstrapUrl = `${args.resourcePage}/fixture-bootstrap`
        let finishBootstrap: () => void = () => undefined
        const bootstrap = new Promise<void>((resolve) => {
          finishBootstrap = resolve
        })
        const outlineUrl = `${args.textbookOrigin}/course/api/course/${args.instanceId}/default?source=cloud`
        const progressUrl = `${args.textbookOrigin}/course/api/v2/course_progress/${args.instanceId}/${args.unitId}/fixture-account/default/?version=5`
        const html = (body: string) =>
          new Response(`<!doctype html>${body}`, {
            headers: { 'Content-Type': 'text/html;charset=utf-8' }
          })
        const cors = { 'Access-Control-Allow-Origin': new URL(args.resourcePage).origin }
        const popupButton = (id: string, url: string) =>
          `<button id="${id}" data-url="${url}" onclick="window.open('').location.href = this.dataset.url">Open fixture</button>`

        // Serve both APIs only in the isolated browser partition. A backend sync
        // cannot populate the outline; the official page must make these GETs.
        partition.protocol.handle('https', (request) => {
          const url = new URL(request.url)
          if (url.href === args.resourcePage) {
            return html(`<title>Resource fixture</title>${popupButton('textbook', args.textbookPage)}
              <script>
                fetch(${JSON.stringify(bootstrapUrl)}).then(() =>
                  Promise.all(${JSON.stringify([outlineUrl, progressUrl])}.map(async (url) => {
                    const response = await fetch(url);
                    return response.json();
                  }))
                );
              </script>`)
          }
          if (url.href === bootstrapUrl) {
            return bootstrap.then(() => new Response(null, { status: 204 }))
          }
          if (request.method === 'GET' && url.href === outlineUrl) {
            return Response.json(
              {
                code: 0,
                course: {
                  units: [
                    {
                      id: args.unitId,
                      title: args.unitTitle,
                      nodes: args.sections.map(({ id, title }) => ({ id, title, type: 'text' }))
                    }
                  ]
                }
              },
              { headers: cors }
            )
          }
          if (request.method === 'GET' && url.href === progressUrl) {
            return Response.json(
              {
                code: 0,
                rt: {
                  leafs: Object.fromEntries(
                    args.sections.map(({ id, completed }) => [
                      id,
                      { state: { pass: 0, pass2: Number(completed) } }
                    ])
                  )
                }
              },
              { headers: cors }
            )
          }
          if (url.origin === args.textbookOrigin && url.pathname === args.textbookPath) {
            return html(`<title>Textbook fixture</title>${popupButton('external', args.externalUrl)}
              <button id="fetch-outline" onclick="fetch(${JSON.stringify(outlineUrl).replace(/"/g, '&quot;')})">Load outline</button>`)
          }
          return new Response(null, { status: 404 })
        })
        session.defaultSession.protocol.handle('https', (request) =>
          request.url === 'https://ucloud.unipus.cn/api/portal_api/modules/platform' &&
          request.headers.get('Authorization') === args.jwt
            ? Response.json({ code: 1, data: { modules: [] } })
            : new Response(null, { status: 404 })
        )
        await partition.cookies.set({
          url: args.resourcePage,
          domain: '.unipus.cn',
          name: 'jwt',
          value: args.jwt,
          secure: true
        })
        return finishBootstrap
      },
      {
        partition: unipusPartition,
        resourcePage,
        textbookOrigin,
        textbookPath,
        textbookPage,
        instanceId,
        unitId,
        unitTitle,
        sections,
        externalUrl,
        jwt
      }
    )
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await (window as LoginFixtureWindow).studynext.unipus.check()).authState
          ),
        { timeout: 20_000 }
      )
      .toBe('authenticated')

    const embeddedState = () =>
      electronApp.evaluate(({ BrowserWindow, session, webContents }, partition) => {
        const official = session.fromPartition(partition)
        const windows = BrowserWindow.getAllWindows()
        const embedded = windows
          .flatMap((window) => window.contentView.children)
          .find(
            (child): child is Electron.WebContentsView =>
              'webContents' in child &&
              (child as Electron.WebContentsView).webContents.session === official
          )?.webContents
        return {
          id: embedded?.id,
          url: embedded?.getURL(),
          title: embedded?.getTitle(),
          loading: embedded?.isLoadingMainFrame(),
          windows: windows.length,
          officialContents: webContents
            .getAllWebContents()
            .filter((contents) => contents.session === official).length
        }
      }, unipusPartition)
    const expectEmbedded = (url: string, title: string, id?: number) =>
      expect.poll(embeddedState).toEqual({
        id: id ?? expect.any(Number),
        url,
        title,
        loading: false,
        windows: 1,
        officialContents: 1
      })

    await page.locator('.studio-topbar').getByRole('button', { name: '课程', exact: true }).click()
    await page
      .getByLabel('课程列表')
      .getByRole('button', { name: new RegExp(courseName) })
      .click()
    const unit = page.locator('.studio-chapter').filter({ hasText: unitTitle })
    const toggle = unit.getByRole('button', { name: new RegExp(unitTitle) })
    const hint = unit.getByRole('button', { name: '打开 U校园 课程页并同步目录', exact: true })
    const sectionRows = unit.locator('.studio-section-row')
    // The workspace opens the first unit by default; exercise a real row expansion.
    await page.getByRole('button', { name: '全部折叠', exact: true }).click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(hint).toBeHidden()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await expect(unit.getByText(/7 项必修任务点/)).toBeVisible()
    await expect(sectionRows).toHaveCount(0)
    await expect(hint).toBeVisible()

    const portal = page.locator('.studio-portal')
    await page.getByRole('button', { name: '继续学习', exact: true }).click()
    await expect(portal).toBeVisible()
    await expectEmbedded(resourcePage, 'Resource fixture')
    // Let the simulated SPA finish bootstrapping after its document commits, then
    // wait for the real observer's renderer update before leaving the resource page.
    await finishFixtureBootstrap.evaluate((resolve) => resolve())
    await finishFixtureBootstrap.dispose()
    await expect(sectionRows.locator('.studio-sec-title')).toHaveText(
      sections.map(({ title }) => title)
    )
    const { id: viewId } = await embeddedState()
    if (viewId === undefined) throw new Error('Embedded course view not found')
    const clickOfficialButton = (id: string) =>
      electronApp.evaluate(
        async ({ webContents }, args) => {
          const view = webContents.fromId(args.viewId)
          if (!view) throw new Error('Embedded course view not found')
          await view.executeJavaScript(
            `document.getElementById(${JSON.stringify(args.id)}).click()`,
            true
          )
        },
        { viewId, id }
      )

    await clickOfficialButton('textbook')
    await expectEmbedded(textbookPage, 'Textbook fixture', viewId)
    await expect(portal.locator('.omnibox-pill.danger')).toHaveCount(0)
    await clickOfficialButton('fetch-outline')
    await expect
      .poll(async () =>
        page.evaluate(async () =>
          (await (window as LoginFixtureWindow).studynext.bootstrap()).courses.some(
            (course) =>
              Object.keys(course.learningProgress?.courseResourceCoursewareUrls ?? {}).length > 0
          )
        )
      )
      .toBe(true)

    await clickOfficialButton('external')
    await expect(portal.getByText('已拦截', { exact: true })).toBeVisible()
    await expectEmbedded(textbookPage, 'Textbook fixture', viewId)

    const returnToCourse = portal.getByRole('button', { name: '返回应用' })
    await returnToCourse.click()
    await expect(portal).toBeHidden()
    await expect(hint).toHaveCount(0)
    await expect(
      unit.locator('.studio-chapter-meta-chip').getByText('2/3', { exact: true })
    ).toBeVisible()
    for (const { title, completed } of sections) {
      const row = sectionRows.filter({ hasText: title })
      await expect(
        row.getByTitle(completed ? '已完成' : '未完成', { exact: true }).locator('svg')
      ).toBeVisible()
      await expect(row.getByRole('button', { name: '去学习' })).toBeEnabled()
    }

    await sectionRows
      .filter({ hasText: 'Passage A' })
      .getByRole('button', { name: '去学习' })
      .click()
    await expect(portal).toBeVisible()
    await expectEmbedded(`${textbookPage}/u1g2`, 'Textbook fixture')
    await expect(portal.locator('.omnibox-pill.danger')).toHaveCount(0)
  } finally {
    await app?.close()
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

test('Unipus completes official login, captures textbook progress and restores the isolated session', async () => {
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-unipus-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await launchUnipusApp(dataDir)
    let page = await app.firstWindow()
    await expect(page.locator('.studio-topbar')).toBeVisible({ timeout: 20_000 })
    const installFixtures = (
      current: NonNullable<typeof app>,
      phase: 'login' | 'cookie' | 'refresh'
    ) =>
      current.evaluate(
        async ({ session }, args) => {
          const unipus = session.fromPartition(args.unipusPartition, { cache: false })
          const chaoxing = session.fromPartition(args.chaoxingPartition)
          if (args.phase === 'login') {
            await chaoxing.cookies.set({
              url: 'https://i.chaoxing.com',
              name: 'fixture-chaoxing',
              value: 'isolated',
              secure: true,
              expirationDate: args.exp
            })
            await unipus.cookies.set({
              url: 'https://ucloud.unipus.cn',
              domain: '.unipus.cn',
              name: 'jwt',
              value: args.jwt,
              secure: true,
              expirationDate: args.exp
            })
            await unipus.cookies.flushStore()
            await chaoxing.cookies.flushStore()
          }
          unipus.protocol.handle('https', async (request) => {
            if (args.phase === 'cookie')
              throw new Error('A valid cookie should restore without opening an official page')
            const url = new URL(request.url)
            if (args.phase === 'refresh') {
              const headers = {
                'Access-Control-Allow-Origin': new URL(args.portalUrl).origin,
                'Access-Control-Allow-Methods': 'POST',
                'Access-Control-Allow-Headers': 'Content-Type'
              }
              if (url.href === args.refreshUrl) {
                if (request.method === 'OPTIONS')
                  return new Response(null, { status: 204, headers })
                const payload = (await request.json()) as { rt?: string }
                if (request.method !== 'POST' || payload.rt !== args.rt) {
                  return Response.json({ code: 'token_expired' }, { status: 401, headers })
                }
                return Response.json(
                  {
                    rs: {
                      jwt: args.rotatedJwt,
                      jwtExpire: args.exp,
                      rt: 'fixture-rotated-refresh-token',
                      rtExpire: args.exp + 3600
                    }
                  },
                  { headers }
                )
              }
              if (url.href !== args.portalUrl) return new Response(null, { status: 404 })
              return new Response(
                `<!doctype html><title>Official renewal fixture</title><script>
                  const old = JSON.parse(localStorage.getItem('__token') || '{}');
                  if (!old.rt) location.href = ${JSON.stringify(args.loginUrl)};
                  else fetch(${JSON.stringify(args.refreshUrl)}, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ rt: old.rt })
                  }).then(r => r.json()).then(({ rs }) => {
                    if (!rs?.jwt) { location.href = ${JSON.stringify(args.loginUrl)}; return; }
                    document.cookie = 'jwt=' + rs.jwt + '; Domain=.unipus.cn; Path=/; Secure; Max-Age=3600';
                    localStorage.setItem('__token', JSON.stringify(rs));
                    const state = JSON.parse(localStorage.getItem('PORTAL_STATE_PERSISTENT'));
                    state.tokenInfo = rs;
                    localStorage.setItem('PORTAL_STATE_PERSISTENT', JSON.stringify(state));
                  });
                </script>`,
                { headers: { 'Content-Type': 'text/html;charset=utf-8' } }
              )
            }
            if (url.href === args.loginUrl) {
              return new Response(
                '<title>Unipus sign-in fixture</title><a href="/portal">Fixture sign-in</a>',
                { headers: { 'Content-Type': 'text/html;charset=utf-8' } }
              )
            }
            return new Response(
              '<title>Unipus application fixture</title><h1>Official page fixture</h1>',
              { headers: { 'Content-Type': 'text/html;charset=utf-8' } }
            )
          })
          session.defaultSession.protocol.handle('https', (request) => {
            const url = new URL(request.url)
            if (!['uai.unipus.cn', 'ucloud.unipus.cn'].includes(url.hostname))
              return new Response('', { status: 404 })
            if (
              request.headers.get('Authorization') !==
                (args.phase === 'refresh' ? args.rotatedJwt : args.jwt) ||
              request.headers.has('Cookie') ||
              request.headers.get('u-openid') !== 'fixture-account' ||
              request.headers.get('u-school') !== '9'
            )
              return new Response('', { status: 401 })
            switch (url.pathname) {
              case '/api/portal_api/modules/platform':
                return Response.json({ code: 1, data: { modules: [] } })
              case '/api/cmgt/course/getCourseListByStudent':
                return Response.json({
                  code: 1,
                  value: {
                    courseList: [
                      {
                        id: 42,
                        schCourseId: 84,
                        name: 'U校园 E2E',
                        classId: 9,
                        courseResourceList: [
                          {
                            id: 'book',
                            instanceId: 'fixture-textbook',
                            strategyId: 10,
                            finishPointNum: 95,
                            totalPointNum: 257
                          }
                        ]
                      }
                    ]
                  }
                })
              case '/api/tla/courseStudyStrategy/detail':
                return Response.json({
                  code: 1,
                  value: {
                    courseUnitStrategyList: [
                      { unitId: 'u1', unitName: 'Unit 1', requiredTask: ['u1g1', 'u1g7'] }
                    ]
                  }
                })
              case '/api/lsa-sc/student/score/user-score':
                return Response.json({
                  code: 1,
                  value: { templateScoreList: [{ name: '总分', score: 86 }] }
                })
              case '/api/cmgt/course/external-file/user/classCourseFile':
                return Response.json({ code: 1, value: [] })
              case '/api/hwucs/student/work/list':
                return Response.json({
                  code: 1,
                  value: {
                    total: 1,
                    dataList: [
                      {
                        id: 8,
                        name: '测试作业',
                        courseId: 84,
                        teacherName: '测试教师'
                      }
                    ]
                  }
                })
              case '/api/portal/v1/homework/student-aggregation':
                return Response.json({ code: 1, data: { homework: { items: [] } } })
              case '/api/portal/v1/exam/student-exams':
                return Response.json({ code: 1, data: { items: [] } })
              case '/api/nca/notification/searchMessageList':
                return Response.json({ code: 1, value: [] })
              default:
                return new Response('', { status: 404 })
            }
          })
        },
        {
          unipusPartition,
          chaoxingPartition: PORTAL_PARTITION,
          loginUrl: UNIPUS_LOGIN_URL,
          portalUrl: UNIPUS_PORTAL_URL,
          refreshUrl,
          jwt,
          rotatedJwt,
          rt,
          exp,
          phase
        }
      )
    await installFixtures(app, 'login')

    await page.evaluate(() => {
      const renderer = window as LoginFixtureWindow
      const events: UnipusLoginDetectedEvent[] = []
      renderer.unipusLoginEvents = events
      renderer.studynext.unipus.onLoginDetected((event) => events.push(event))
    })
    await page.locator('.studio-topbar').getByRole('button', { name: '设置', exact: true }).click()
    await expect(page.getByRole('region', { name: '账号与同步' })).toBeVisible()
    const expandUnipus = page.getByRole('button', { name: '接入 U校园 AI 版' })
    if (await expandUnipus.isVisible()) {
      await expandUnipus.click()
    }
    const [loginPage] = await Promise.all([
      app.waitForEvent('window'),
      page.getByRole('button', { name: '登录 U校园', exact: true }).click()
    ])
    await loginPage.waitForURL(UNIPUS_LOGIN_URL)
    await loginPage.getByRole('link', { name: 'Fixture sign-in' }).click()
    await loginPage.waitForURL(UNIPUS_PORTAL_URL)
    const dialog = page.getByRole('dialog', { name: '登录 U校园 AI 版' })
    await expect(dialog).toBeVisible()

    // The portal's auth snapshot can arrive after navigation and did-finish-load.
    // Only the guarded poll can see this later storage write.
    await loginPage.evaluate(
      ({ jwt, rt, exp }) => {
        window.setTimeout(() => {
          const tokenInfo = { jwt, rt, jwtExpire: exp, rtExpire: exp + 3600 }
          const state = { Authorization: jwt, ssoId: 'fixture-account', schId: 9, tokenInfo }
          localStorage.setItem('PORTAL_STATE_PERSISTENT', JSON.stringify(state))
          localStorage.setItem('__token', JSON.stringify(tokenInfo))
        }, 50)
      },
      { jwt, rt, exp }
    )
    const readLoginEvents = () =>
      page.evaluate(() => (window as LoginFixtureWindow).unipusLoginEvents)
    await expect.poll(readLoginEvents).toMatchObject([
      {
        outcome: 'authenticated',
        accountBound: true,
        status: { authState: 'authenticated', syncState: 'success', syncedCourses: 1 }
      }
    ])
    await expect(dialog).toBeHidden()
    expect(loginPage.isClosed()).toBe(true)
    expect(JSON.stringify(await readLoginEvents())).not.toContain(jwt)
    expect(JSON.stringify(await readLoginEvents())).not.toContain(rt)
    await page.evaluate(async () =>
      (window as unknown as { studynext: StudyNextApi }).studynext.portal.open(
        'entry-unipus-courses'
      )
    )
    const isolation = await app.evaluate(
      async ({ BrowserWindow, session }, args) => {
        const partition = session.fromPartition(args.unipusPartition)
        const view = BrowserWindow.getAllWindows()
          .flatMap((window) => window.contentView.children)
          .find(
            (child): child is Electron.WebContentsView =>
              'webContents' in child &&
              (child as Electron.WebContentsView).webContents.session === partition
          )
        return {
          url: view?.webContents.getURL(),
          requireType: await view?.webContents.executeJavaScript('typeof require'),
          bridgeType: await view?.webContents.executeJavaScript('typeof window.studynext'),
          storagePath: partition.storagePath,
          sameSession: partition === session.fromPartition(args.chaoxingPartition),
          cookies: (await partition.cookies.get({ name: 'fixture-chaoxing' })).length
        }
      },
      { unipusPartition, chaoxingPartition: PORTAL_PARTITION }
    )
    expect(isolation).toEqual({
      url: 'https://uai.unipus.cn/app/cmgt/course-management',
      requireType: 'undefined',
      bridgeType: 'undefined',
      storagePath: expect.any(String),
      sameSession: false,
      cookies: 0
    })

    await app.close()
    app = await launchUnipusApp(dataDir)
    page = await app.firstWindow()
    await installFixtures(app, 'cookie')
    await expect(
      app.evaluate(
        async ({ session }, partition) =>
          (await session.fromPartition(partition).cookies.get({ domain: 'unipus.cn', name: 'jwt' }))
            .length,
        unipusPartition
      )
    ).resolves.toBe(1)
    // Startup may have started the HTTPS check before the fixture handler was installed.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { authState, accountBound, syncedCourses } = await (
            window as unknown as { studynext: StudyNextApi }
          ).studynext.unipus.check()
          return { authState, accountBound, syncedCourses }
        })
      )
      .toEqual({ authState: 'authenticated', accountBound: true, syncedCourses: 1 })
    const restored = await page.evaluate(async () =>
      (window as unknown as { studynext: StudyNextApi }).studynext.unipus.status()
    )
    expect(JSON.stringify(restored)).not.toContain(jwt)
    const officialContents = await app.evaluate(({ session, webContents }, partition) => {
      const officialSession = session.fromPartition(partition)
      return webContents
        .getAllWebContents()
        .filter((contents) => contents.session === officialSession).length
    }, unipusPartition)
    expect(officialContents).toBe(0)
    const topbar = page.locator('.studio-topbar')
    await topbar.getByRole('button', { name: '课程', exact: true }).click()
    await expect(page.locator('.course-hero-meta')).toContainText('测试教师')
    await expect(page.locator('.course-progress-pct')).toHaveText('37%')
    await expect(page.locator('.course-progress-caption')).toContainText('95 / 257')
    const unit = page.locator('.studio-chapter').filter({ hasText: 'Unit 1' })
    await expect(unit.getByText('必修 2 项任务点')).toBeVisible()
    await expect(unit.getByRole('button', { name: '去学习' })).toBeEnabled()
    await expect(page.getByText('学习任务', { exact: true })).toHaveCount(0)
    await page.getByRole('tab', { name: '成绩与动态' }).click()
    await expect(page.locator('.score-total-value')).toHaveText('86')

    const resourcePage = 'https://uai.unipus.cn/app/cmgt/resource-detail/book'
    const textbookOrigin = 'https://ucontent.unipus.cn'
    const textbookPage = `${textbookOrigin}/_explorationpc_default/pc.html?cid=9&appid=116#/fixture-textbook/courseware/u1`
    await app.evaluate(
      ({ session }, args) => {
        const partition = session.fromPartition(args.partition)
        const outlinePath = '/course/api/course/fixture-textbook/default'
        const leafPath =
          '/course/api/v2/course_progress/fixture-textbook/u1/fixture-account/default/'
        const html = (body: string) =>
          new Response(body, {
            headers: { 'Content-Type': 'text/html;charset=utf-8' }
          })
        partition.protocol.unhandle('https')
        partition.protocol.handle('https', (request) => {
          const url = new URL(request.url)
          if (url.href === args.resourcePage) {
            return html(`<iframe src="${args.textbookOrigin}/embedded-fixture"></iframe>
            <button onclick="const next = window.open(''); next.location.href = '${args.textbookPage}'">
              Open textbook
            </button>`)
          }
          if (url.origin !== args.textbookOrigin) return new Response(null, { status: 404 })
          if (url.pathname === '/embedded-fixture') {
            return html(
              `<iframe srcdoc="<p>Textbook frame</p>"></iframe><script>fetch('${outlinePath}')</script>`
            )
          }
          if (url.pathname === '/_explorationpc_default/pc.html') {
            return html(
              `<script>Promise.all([fetch('${outlinePath}'), fetch('${leafPath}')])</script>`
            )
          }
          if (request.method === 'GET' && url.pathname === outlinePath) {
            return Response.json({
              code: 0,
              course: {
                units: [
                  {
                    id: 'u1',
                    title: 'Unit 1',
                    nodes: [
                      { id: 'u1g1', title: 'Global reading', type: 'text' },
                      { id: 'u1g7', title: 'Part III Writing', type: 'writing' }
                    ]
                  }
                ]
              }
            })
          }
          if (request.method === 'GET' && url.pathname === leafPath) {
            return Response.json({
              code: 0,
              rt: {
                leafs: {
                  u1g1: { state: { pass: 0, pass2: 1 } },
                  u1g7: { state: { pass: 0, pass2: 0 } }
                }
              }
            })
          }
          return new Response(null, { status: 404 })
        })
      },
      { partition: unipusPartition, resourcePage, textbookOrigin, textbookPage }
    )

    await page.evaluate(
      async (url) => (window as unknown as LoginFixtureWindow).studynext.portal.openUrl(url),
      resourcePage
    )
    const readLearningData = () =>
      page.evaluate(async () => {
        const { chapters, studyPoints } = await (
          window as unknown as LoginFixtureWindow
        ).studynext.bootstrap()
        return { chapters, studyPoints }
      })
    await expect.poll(readLearningData).toMatchObject({
      chapters: [{ sections: [{ title: 'Global reading' }, { title: 'Part III Writing' }] }],
      studyPoints: []
    })
    await app.evaluate(
      async ({ webContents, session }, args) => {
        const partition = session.fromPartition(args.partition)
        const opener = webContents
          .getAllWebContents()
          .find(
            (contents) => contents.session === partition && contents.getURL() === args.resourcePage
          )
        if (!opener) throw new Error('Embedded course view not found')
        await opener.executeJavaScript("document.querySelector('button').click()", true)
      },
      { partition: unipusPartition, resourcePage }
    )
    const browsingApp = app
    await expect
      .poll(() =>
        browsingApp.evaluate(({ BrowserWindow, webContents, session }, partition) => {
          const official = session.fromPartition(partition)
          return {
            urls: webContents
              .getAllWebContents()
              .filter((contents) => contents.session === official)
              .map((contents) => contents.getURL()),
            popups: BrowserWindow.getAllWindows().filter(
              (window) => window.webContents.session === official
            ).length
          }
        }, unipusPartition)
      )
      .toEqual({ urls: [textbookPage], popups: 0 })
    await expect.poll(readLearningData).toMatchObject({
      chapters: [
        {
          progress: 50,
          sourceUrl: textbookPage,
          sections: [{ completed: true, sourceUrl: `${textbookPage}/u1g1` }, { completed: false }]
        }
      ],
      studyPoints: [
        { status: 'done', title: 'Global reading' },
        { status: 'todo', title: 'Part III Writing' }
      ]
    })

    // Keep only the official origin's persistent RT, then exercise the real hidden window.
    await app.evaluate(
      async ({ session }, { partition, url }) => {
        const cookies = session.fromPartition(partition).cookies
        await cookies.remove(url, 'jwt')
        await cookies.flushStore()
        if ((await cookies.get({ url, name: 'jwt' })).length) throw new Error('JWT cookie remains')
      },
      { partition: unipusPartition, url: UNIPUS_PORTAL_URL }
    )
    await app.close()
    app = await launchUnipusApp(dataDir)
    page = await app.firstWindow()
    await installFixtures(app, 'refresh')
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { authState, accountBound } = await (
            window as unknown as { studynext: StudyNextApi }
          ).studynext.unipus.check()
          return { authState, accountBound }
        })
      )
      .toEqual({ authState: 'authenticated', accountBound: true })
    await expect(
      app.evaluate(
        async ({ session, webContents }, args) => {
          const partition = session.fromPartition(args.partition)
          const cookies = await partition.cookies.get({ url: args.url, name: 'jwt' })
          return {
            updatedCookie: cookies.some((cookie) => cookie.value === args.rotatedJwt),
            remainingOfficialContents: webContents
              .getAllWebContents()
              .filter((contents) => contents.session === partition).length
          }
        },
        { partition: unipusPartition, url: UNIPUS_PORTAL_URL, rotatedJwt }
      )
    ).resolves.toEqual({
      updatedCookie: true,
      remainingOfficialContents: 0
    })

    const loggedOut = await page.evaluate(async () =>
      (window as unknown as { studynext: StudyNextApi }).studynext.unipus.logout({
        clearLocalData: true
      })
    )
    expect(loggedOut).toMatchObject({
      clearedLocalData: true,
      status: { authState: 'logged_out', accountBound: false, userDisconnected: true }
    })
    await expect(
      page.evaluate(
        async () =>
          (await (window as unknown as { studynext: StudyNextApi }).studynext.bootstrap()).courses
      )
    ).resolves.toEqual([])
    await expect(
      app.evaluate(
        async ({ session }, partition) =>
          (await session.fromPartition(partition).cookies.get({ name: 'fixture-chaoxing' })).length,
        PORTAL_PARTITION
      )
    ).resolves.toBe(1)
    await expect(
      app.evaluate(
        async ({ session }, partition) =>
          (await session.fromPartition(partition).cookies.get({ domain: 'unipus.cn', name: 'jwt' }))
            .length,
        unipusPartition
      )
    ).resolves.toBe(0)
  } finally {
    await app?.close()
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
