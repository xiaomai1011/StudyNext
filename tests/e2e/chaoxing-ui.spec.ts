import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { CHAOXING_LOGIN_URL, PORTAL_PARTITION } from '../../src/shared/constants'

const ROOT = process.cwd()

test.describe.configure({ mode: 'serial' })

let app: ElectronApplication
let page: Page
let dataDir: string

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(ROOT, '.tmp-chaoxing-ui-'))
  const env = { ...process.env, STUDYNEXT_DATA_DIR: dataDir }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${dataDir}`],
    cwd: ROOT,
    env
  })
  await app.evaluate(
    ({ session }, { partition, loginUrl }) => {
      session.fromPartition(partition).protocol.handle('https', (request) => {
        if (request.url !== loginUrl) return new Response('', { status: 404 })
        return new Response('<h1>学习通官方登录页</h1>', {
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
      })
    },
    { partition: PORTAL_PARTITION, loginUrl: CHAOXING_LOGIN_URL }
  )
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
  await page.evaluate(async () => {
    await window.studynext.demo.reset()
  })
  await page.reload()
  await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('课程空间与合并在首页的课表/日视图/月视图可用', async () => {
  await page.locator('.studio-pill-item', { hasText: '课程' }).click()
  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await expect(page.locator('.course-rail-item')).toHaveCount(5)
  await page.locator('.course-rail-item').first().click()
  await expect(page.locator('.course-hero-title')).toBeVisible()

  await page.locator('.studio-pill-item', { hasText: '今天' }).click()
  await expect(page.locator('.studio-full-week-table')).toBeVisible()
  const views = page.locator('.today-timetable-head .segmented')
  await views.getByRole('button', { name: '日视图', exact: true }).click()
  await expect(page.locator('.studio-day-wrap')).toBeVisible()
  await views.getByRole('button', { name: '月视图', exact: true }).click()
  await expect(page.locator('.calendar-month-grid')).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('chaoxing-calendar.png') })
})

test('任务筛选计数、逾期统计与新建逾期任务保持一致', async () => {
  await page.locator('.studio-pill-item', { hasText: '作业' }).click()
  await expect(page.getByRole('heading', { name: '作业', exact: true })).toBeVisible()

  const allTab = page
    .getByRole('group', { name: '按状态筛选' })
    .getByRole('button', { name: /^全部/ })
  const readAllCount = async (): Promise<number> => {
    const text = await allTab.locator('.b2-tab-count').innerText()
    return Number(text.trim())
  }
  const readOverdueCount = async (): Promise<number> => {
    const badge = page.locator('.studio-overdue-hint')
    if ((await badge.count()) === 0) return 0
    const text = await badge.innerText()
    return Number(text.match(/已逾期\s*(\d+)/)?.[1] ?? '0')
  }

  const beforeTotal = await readAllCount()
  const beforeOverdue = await readOverdueCount()
  expect(beforeTotal).toBeGreaterThan(0)

  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByPlaceholder('例如：完成第 3 章在线作业').fill('E2E 逾期任务')
  await page.locator('input[type="datetime-local"]').fill('2020-01-01T10:00')
  await page.getByRole('button', { name: '创建任务' }).click()
  await expect(page.getByText('任务已创建')).toBeVisible()

  await expect.poll(readAllCount).toBe(beforeTotal + 1)
  await expect.poll(readOverdueCount).toBe(beforeOverdue + 1)
  await expect(page.locator('.task-row').filter({ hasText: 'E2E 逾期任务' })).toHaveCount(1)
})

test('设置页使用官方登录与隔离会话', async () => {
  await page.locator('button[aria-label="设置"]').click()
  await expect(page.locator('.page-title')).toHaveText('偏好与数据')
  await page.locator('.settings-nav').getByRole('button', { name: '账号与同步' }).click()
  const panel = page.getByRole('region', { name: '账号与同步' })
  await expect(panel.locator('.chaoxing-credentials, input[type="password"]')).toHaveCount(0)
  await expect(panel.getByText('学习通连接', { exact: true })).toBeVisible()
  await expect(panel).toContainText('Web Session')
  await expect(panel).toContainText('不在本地保存登录密码')
  await expect(panel.getByRole('button', { name: '检查登录状态' })).toBeVisible()
  await expect(panel.getByRole('button', { name: '仅同步学习通' })).toBeDisabled()

  await panel.getByRole('button', { name: '登录学习通', exact: true }).click()
  const login = page.getByRole('dialog', { name: '登录学习通' })
  await expect(login).toBeVisible()
  await expect(login).toContainText('账号密码和扫码均在学习通官方页面完成')
  await expect
    .poll(async () =>
      app.evaluate(({ session, webContents }, partition) => {
        return webContents
          .getAllWebContents()
          .filter((contents) => contents.session === session.fromPartition(partition))
          .map((contents) => contents.getURL())
      }, PORTAL_PARTITION)
    )
    .toContain(CHAOXING_LOGIN_URL)
  await login.getByRole('button', { name: '取消', exact: true }).click()
  await expect(login).toHaveCount(0)
})
