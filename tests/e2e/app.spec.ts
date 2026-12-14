import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'

const ROOT = process.cwd()
const DATA_DIR = mkdtempSync(join(ROOT, '.tmp-e2e-'))
const TASK_TITLE = 'E2E 持久化任务'
const EDITED_TITLE = 'E2E 持久化任务（已编辑）'
let app: ElectronApplication
let page: Page

async function launch(): Promise<void> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  env.STUDYNEXT_DATA_DIR = DATA_DIR
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${DATA_DIR}`],
    cwd: ROOT,
    env
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
}

async function openTasks(): Promise<void> {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: /作业/ })
    .click()
  await expect(page.getByRole('heading', { name: '作业', exact: true })).toBeVisible()
}

test.beforeAll(async () => {
  await launch()
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('无账号冷启动引导、任务 CRUD、重启持久化与渲染进程隔离', async () => {
  await expect(page.locator('.titlebar-brand')).toContainText('StudyNext')
  await expect(page.locator('.studio-today')).toBeVisible()
  const onboardingCard = page.locator('.today-onboarding-card')
  await expect(onboardingCard).toBeVisible()
  await expect(onboardingCard).toContainText('需要登录学习通')
  await expect(onboardingCard.getByRole('button', { name: '登录学习通' })).toBeVisible()

  const coldBootstrap = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        studynext: {
          bootstrap: () => Promise<{
            courses: unknown[]
            tasks: unknown[]
            notices: unknown[]
            studyNotes: unknown[]
          }>
        }
      }
    ).studynext
    return api.bootstrap()
  })
  expect(coldBootstrap.courses).toHaveLength(0)
  expect(coldBootstrap.tasks).toHaveLength(0)
  expect(coldBootstrap.notices).toHaveLength(0)
  expect(coldBootstrap.studyNotes).toHaveLength(0)
  await page.screenshot({ path: test.info().outputPath('dashboard.png') })

  const exposedKeys = await page.evaluate(() =>
    Object.keys((window as unknown as { studynext: Record<string, unknown> }).studynext).sort()
  )
  expect(exposedKeys).toContain('bootstrap')
  expect(exposedKeys).not.toContain('questions')
  expect(exposedKeys).not.toContain('ai')
  expect(
    await page.evaluate(() => typeof (window as unknown as { ipcRenderer?: unknown }).ipcRenderer)
  ).toBe('undefined')
  expect(
    await page.evaluate(() => typeof (window as unknown as { require?: unknown }).require)
  ).toBe('undefined')

  await openTasks()
  const initialTaskCount = await page.locator('.task-row').count()
  expect(initialTaskCount).toBe(0)

  await page.getByRole('button', { name: '新建任务' }).click()
  await page.getByPlaceholder('例如：完成第 3 章在线作业').fill(TASK_TITLE)
  await page.locator('input[type="datetime-local"]').fill('2030-06-01T22:00')
  const customReminder = page.getByRole('textbox', { name: '自定义提醒分钟数' })
  await customReminder.fill('37abc')
  await page.getByRole('button', { name: '创建任务' }).click()
  await expect(page.getByText(/自定义提醒需为/)).toBeVisible()
  await customReminder.fill('37')
  await customReminder.press('Enter')
  await expect(customReminder).toBeVisible()
  await expect(customReminder).toHaveValue('')
  await customReminder.fill('43')
  await page.getByRole('button', { name: '创建任务' }).click()
  await expect(page.getByText('任务已创建')).toBeVisible()
  const createdRow = page.locator('.task-row').filter({ hasText: TASK_TITLE })
  await expect(createdRow).toBeVisible()
  const reminderMinutes = await page.evaluate(
    async (title) =>
      (await window.studynext.bootstrap()).tasks
        .find((task) => task.title === title)
        ?.reminders.map((rule) => rule.offsetMinutes),
    TASK_TITLE
  )
  expect(reminderMinutes).toEqual(expect.arrayContaining([37, 43]))

  await createdRow.getByRole('button', { name: '编辑任务' }).click()
  await page.getByPlaceholder('例如：完成第 3 章在线作业').fill(EDITED_TITLE)
  await page.getByRole('button', { name: '保存修改' }).click()
  await expect(page.getByText('任务修改已保存，提醒已重新调度')).toBeVisible()
  await expect(page.locator('.task-row').filter({ hasText: EDITED_TITLE })).toBeVisible()

  await page.screenshot({ path: test.info().outputPath('tasks.png') })

  await app.close()
  await launch()
  await openTasks()
  await expect(page.locator('.task-row')).toHaveCount(initialTaskCount + 1)
  const persistedRow = page.locator('.task-row').filter({ hasText: EDITED_TITLE })
  await expect(persistedRow).toBeVisible()

  await persistedRow.getByRole('button', { name: '标记为完成' }).click()
  await expect(persistedRow.getByRole('button', { name: '标记为待完成' })).toBeVisible()
  await expect(page.locator('.toast.success').filter({ hasText: EDITED_TITLE })).toBeVisible()
  await persistedRow.getByRole('button', { name: '删除任务' }).click()
  await page.locator('.modal').getByRole('button', { name: '删除任务', exact: true }).click()
  await expect(page.getByText('任务已删除')).toBeVisible()
  await expect(page.locator('.task-row')).toHaveCount(initialTaskCount)

  await page.locator('button[aria-label="设置"]').click()
  await expect(page.getByRole('heading', { name: '偏好与数据' })).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('settings.png') })

  const logout = await page.evaluate(() => window.studynext.chaoxing.logout())
  expect(logout.workspaceRestarting).toBe(false)
  const afterClear = await page.evaluate(async () => {
    const api = (
      window as unknown as {
        studynext: { bootstrap: () => Promise<{ chaoxing: { userDisconnected?: boolean } }> }
      }
    ).studynext
    return api.bootstrap()
  })
  expect(afterClear.chaoxing.userDisconnected).toBe(true)
})

test('版本检查通过应用 IPC 更新顶栏和设置，并保存自动检查偏好', async () => {
  const releaseUrl = 'https://github.com/xiaomai1011/StudyNext/releases/tag/v9.0.0'
  const originalFetch = await app.evaluateHandle(async (_electron, url) => {
    const original = globalThis.fetch
    globalThis.fetch = async (input, options) => {
      if (String(input) === 'https://api.github.com/repos/xiaomai1011/StudyNext/releases/latest') {
        return Response.json({ tag_name: 'v9.0.0', html_url: url, body: '更新测试说明' })
      }
      return original(input, options)
    }
    return original
  }, releaseUrl)
  try {
    await page.locator('button[aria-label="设置"]').click()
    await page.getByRole('button', { name: '数据与关于', exact: true }).click()
    const settings = page.getByRole('region', { name: '数据与关于' })
    const toggle = settings.getByRole('switch', { name: '启动时自动检查更新' })
    await expect(toggle).toBeChecked()
    await toggle.click()
    await expect(toggle).not.toBeChecked()
    expect(
      await page.evaluate(
        async () => (await window.studynext.bootstrap()).settings.autoCheckUpdates
      )
    ).toBe(false)

    await settings.getByRole('button', { name: '检查新版本' }).click()
    const banner = page.locator('.app-update-banner')
    await expect(banner).toContainText('发现新版本 v9.0.0')
    await expect(banner.getByRole('button', { name: '前往下载页' })).toBeVisible()
    await expect(settings).toContainText('更新测试说明')
    await expect(settings.getByRole('button', { name: '前往下载页' })).toBeVisible()
    await banner.getByRole('button', { name: '关闭更新提示' }).click()
    await expect(banner).toHaveCount(0)

    expect(await page.evaluate(() => window.studynext.app.checkUpdate())).toMatchObject({
      status: 'update_available',
      latestVersion: '9.0.0'
    })
    expect(await page.evaluate(() => window.studynext.app.update.state())).toMatchObject({
      stage: 'available',
      canAutoInstall: false,
      releaseUrl
    })
    await expect(banner).toHaveCount(0)
  } finally {
    await app.evaluate((_electron, original) => {
      globalThis.fetch = original
    }, originalFetch)
    await originalFetch.dispose()
  }
})
