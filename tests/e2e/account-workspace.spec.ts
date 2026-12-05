import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { CHAOXING_LOGIN_URL, PORTAL_PARTITION } from '../../src/shared/constants'
import type { StudyNextApi } from '../../src/shared/types'

declare global {
  interface Window {
    studynext: StudyNextApi
  }
}

const ROOT = process.cwd()
const ACCOUNT_A = '10001234'
const ACCOUNT_B = '10005678'
const COOKIE_NAME = 'e2e-web-login'
const TASK_A = '仅账号 A 可见的任务'
const TASK_B = '仅账号 B 可见的任务'
let dataDir: string
let app: ElectronApplication | undefined

async function launch(): Promise<Page> {
  const env = { ...process.env, STUDYNEXT_DATA_DIR: dataDir, STUDYNEXT_TEST_NO_RELAUNCH: '1' }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${dataDir}`],
    cwd: ROOT,
    env
  })
  await app.evaluate(
    ({ session }, { partition, name, loginUrl }) => {
      const portal = session.fromPartition(partition)
      // Every request in the isolated partition stays local to the fixture.
      portal.protocol.handle('https', async (request) => {
        const url = new URL(request.url)
        const headers = { 'content-type': 'text/html; charset=utf-8' }
        if (url.hostname === 'passport2.chaoxing.com' && url.pathname === '/login') {
          return new Response(
            '<h1>学习通登录</h1><a href="https://i.chaoxing.com/e2e-login?uid=10001234">账号 A</a><a href="https://i.chaoxing.com/e2e-login?uid=10005678">账号 B</a>',
            { headers }
          )
        }
        if (url.hostname === 'i.chaoxing.com' && url.pathname === '/e2e-login') {
          const uid = url.searchParams.get('uid')
          if (uid !== '10001234' && uid !== '10005678') return new Response('', { status: 400 })
          await portal.cookies.set({
            url: 'https://i.chaoxing.com/',
            name,
            value: uid,
            httpOnly: true,
            secure: true
          })
          return Response.redirect('https://i.chaoxing.com/base')
        }
        if (
          url.hostname === 'mooc1.chaoxing.com' &&
          url.pathname === '/mooc-ans/mooc2/work/dowork'
        ) {
          return Response.redirect(loginUrl)
        }
        if (url.hostname === 'i.chaoxing.com' && url.pathname === '/base') {
          const [cookie] = await portal.cookies.get({ name })
          if (!cookie) return new Response('<h1>用户登录</h1><input id="loginBtn">', { headers })
          return new Response(
            `<div id="frame_content">个人空间</div><script>var uid = ${cookie.value}</script>`,
            { headers }
          )
        }
        return new Response('', { status: 404 })
      })
    },
    { partition: PORTAL_PARTITION, name: COOKIE_NAME, loginUrl: CHAOXING_LOGIN_URL }
  )
  const page = await app.firstWindow()
  await expect(page.locator('.studio-topbar')).toBeVisible({ timeout: 20_000 })
  return page
}

async function restart(): Promise<Page> {
  await app?.close()
  return launch()
}

async function webLogin(page: Page, uid: string): Promise<void> {
  if (!app) throw new Error('Electron app is not running')
  await page.getByRole('button', { name: '学习通账号菜单' }).click()
  await page.locator('.studio-account-popover').getByRole('button', { name: '登录学习通' }).click()
  await expect
    .poll(() => page.evaluate(async () => (await window.studynext.portal.state()).loginState))
    .toBe('logged_out')
  await app.evaluate(
    async ({ session, webContents }, { partition, uid }) => {
      const login = webContents
        .getAllWebContents()
        .find(
          (contents) =>
            contents.session === session.fromPartition(partition) &&
            new URL(contents.getURL()).hostname === 'passport2.chaoxing.com'
        )
      if (!login) throw new Error('Official login fixture did not open')
      await login.executeJavaScript(`document.querySelector('a[href$="${uid}"]').click()`)
    },
    { partition: PORTAL_PARTITION, uid }
  )
  await expect(page.getByText('学习通登录成功，正在载入你的专属工作区…')).toBeVisible()
  await expect(page.getByRole('dialog', { name: '登录学习通' })).toHaveCount(0)
}

async function portalCookies() {
  if (!app) throw new Error('Electron app is not running')
  return app.evaluate(async ({ session }, partition) => {
    const cookies = await session.fromPartition(partition).cookies.get({})
    return cookies.map(({ domain, hostOnly, httpOnly, session }) => ({
      domain,
      hostOnly,
      httpOnly,
      session
    }))
  }, PORTAL_PARTITION)
}

async function createTask(page: Page, title: string): Promise<string> {
  return page.evaluate(async (title) => {
    const task = await window.studynext.tasks.create({
      title,
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2030-01-01T00:00:00.000Z',
      reminderOffsets: []
    })
    return task.id
  }, title)
}

async function logout(page: Page): Promise<Page> {
  await expect(page.evaluate(() => window.studynext.chaoxing.logout())).resolves.toMatchObject({
    workspaceRestarting: true,
    status: { authState: 'logged_out', studentId: null, userDisconnected: true }
  })
  expect(await portalCookies()).toEqual([])
  const local = await restart()
  expect(await portalCookies()).toEqual([])
  expect(await local.evaluate(() => window.studynext.bootstrap())).toMatchObject({
    appInfo: { workspace: { mode: 'local', id: 'local-default', accountId: null } }
  })
  return local
}

test.beforeEach(() => {
  dataDir = mkdtempSync(join(ROOT, '.tmp-account-e2e-'))
})

test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('官方网页登录 A → 退出 → 登录 B → 退出 → 登录 A 隔离会话和任务', async () => {
  test.setTimeout(90_000)
  let page = await launch()
  expect(await page.evaluate(() => window.studynext.bootstrap())).toMatchObject({
    appInfo: { workspace: { mode: 'local', id: 'local-default' } }
  })

  await webLogin(page, ACCOUNT_A)
  page = await restart()
  const a = (await page.evaluate(() => window.studynext.bootstrap())).appInfo.workspace
  expect(a).toMatchObject({ mode: 'account', id: expect.stringMatching(/^chaoxing-/) })
  expect(a.accountId).toBe(a.id)
  expect(await portalCookies()).toEqual([
    { domain: 'i.chaoxing.com', hostOnly: true, httpOnly: true, session: false }
  ])
  const accountMenu = page.getByRole('button', { name: /^学习通账号 / })
  await expect(accountMenu).toBeVisible()
  await accountMenu.click()
  const popover = page.locator('.studio-account-popover')
  await expect(popover.getByRole('button', { name: '退出登录 / 切换账号' })).toBeEnabled()
  await expect(popover.locator('form')).toHaveCount(0)
  await page.keyboard.press('Escape')
  const taskA = await createTask(page, TASK_A)

  page = await logout(page)
  await webLogin(page, ACCOUNT_B)
  page = await restart()
  const b = await page.evaluate(() => window.studynext.bootstrap())
  expect(b.appInfo.workspace).toMatchObject({
    mode: 'account',
    id: expect.stringMatching(/^chaoxing-/)
  })
  expect(b.appInfo.workspace.id).not.toBe(a.id)
  expect(b.tasks.some((task) => task.id === taskA)).toBe(false)
  const taskB = await createTask(page, TASK_B)

  page = await logout(page)
  await webLogin(page, ACCOUNT_A)
  page = await restart()
  const restored = await page.evaluate(() => window.studynext.bootstrap())
  expect(restored.appInfo.workspace).toEqual(a)
  expect(restored.tasks).toContainEqual(expect.objectContaining({ title: TASK_A, id: taskA }))
  expect(restored.tasks.some((task) => task.id === taskB)).toBe(false)
  expect(existsSync(join(dataDir, 'chaoxing-credentials.enc'))).toBe(false)
})

test('作业页要求重新登录时保留当前账号工作区和会话', async () => {
  let page = await launch()
  await webLogin(page, ACCOUNT_A)
  page = await restart()
  const workspace = (await page.evaluate(() => window.studynext.bootstrap())).appInfo.workspace
  expect(workspace.mode).toBe('account')
  const title = '会话过期的作业'
  const taskId = await createTask(page, title)
  await app?.close()

  const db = new DatabaseSync(join(dataDir, 'workspaces', `${workspace.id}.sqlite`))
  try {
    db.prepare('UPDATE tasks SET source_url = ? WHERE id = ?').run(
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=fixture',
      taskId
    )
  } finally {
    db.close()
  }

  page = await launch()
  await expect(page.getByRole('button', { name: /^学习通账号 / })).toBeVisible()
  const cookies = await portalCookies()
  expect(cookies).toHaveLength(1)
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: /作业/ })
    .click()
  await page.locator('.task-row-main', { hasText: title }).click()
  await page.getByRole('button', { name: '准备提交（草稿与附件）' }).click()
  await page.getByRole('button', { name: '读取作业题目与模板' }).click()
  await expect(page.getByRole('dialog', { name: '登录学习通' })).toBeVisible()
  expect(await portalCookies()).toEqual(cookies)
  expect(await page.evaluate(() => window.studynext.bootstrap())).toMatchObject({
    appInfo: { workspace }
  })
})
