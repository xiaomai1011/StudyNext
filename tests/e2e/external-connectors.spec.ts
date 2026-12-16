import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { openStartupWorkspace } from '../../src/main/startup-workspace'
import type { StudyNextApi } from '../../src/shared/types'

const ICS_URL = 'https://ics.fixture.edu/courses.ics'
const ICS_TITLE = 'ICS 夹具作业'
const MANUAL_TITLE = '手动保留任务'
const PLATFORM_TITLES = [
  'U校园 AI 版',
  '雨课堂',
  'Canvas LMS',
  '中国大学MOOC',
  '智慧树',
  '日历订阅'
]
const ICS_FEED = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//StudyNext Fixture//EN',
  'BEGIN:VEVENT',
  'UID:ics-fixture-homework-1',
  'DTSTAMP:20261201T000000Z',
  'DTSTART:20301210T090000Z',
  'SUMMARY:ICS 夹具作业',
  'CATEGORIES:课程日历',
  'DESCRIPTION:来自日历订阅的作业截止',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n')

function launchApp(dataDir: string): ReturnType<typeof electron.launch> {
  const env = { ...process.env, STUDYNEXT_DATA_DIR: dataDir }
  Reflect.deleteProperty(env, 'ELECTRON_RUN_AS_NODE')
  return electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', '--no-proxy-server', `--user-data-dir=${dataDir}`],
    cwd: process.cwd(),
    env
  })
}

async function waitForApp(page: Page): Promise<void> {
  await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
}

async function openConnectorSettings(page: Page) {
  await page.locator('.studio-topbar').getByRole('button', { name: '设置', exact: true }).click()
  const section = page.locator('#settings-unipus')
  await expect(section).toBeVisible()
  return section
}

async function openTasks(page: Page): Promise<void> {
  await page.locator('.studio-topbar').getByText('作业', { exact: true }).click()
  await expect(page.locator('.task-page-list')).toBeVisible()
}

async function expectNoRendererErrors(page: Page): Promise<void> {
  expect(await page.pageErrors()).toEqual([])
  expect(
    (await page.consoleMessages())
      .filter((message) => message.type() === 'error')
      .map((message) => message.text())
  ).toEqual([])
}

test('第三方平台统一接入：冷启动直达设置区块、六平台网格与多卡片同时展开', async () => {
  test.setTimeout(60_000)
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-ext-ui-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    app = await launchApp(dataDir)
    const page = await app.firstWindow()
    await waitForApp(page)
    const onboarding = page.locator('.today-onboarding-card')
    await expect(onboarding).toBeVisible()
    await onboarding.getByRole('button', { name: /第三方平台统一接入/ }).click()

    const section = page.locator('#settings-unipus')
    await expect(section).toBeVisible()
    await expect(section).toBeFocused()
    const titles = section.locator('.st-tp-tile .st-tp-title')
    await expect(titles).toHaveText(PLATFORM_TITLES)
    await expect(section.getByText('更多主流学习平台接入')).toHaveCount(0)

    for (const label of ['雨课堂', 'Canvas LMS', '日历订阅']) {
      await section.getByRole('button', { name: `接入 ${label}` }).click()
    }
    await expect(section.locator('.st-conn-card')).toHaveCount(3)
    await expect(section.getByRole('combobox', { name: '雨课堂子站预设' })).toBeVisible()
    await expect(section.getByRole('textbox', { name: 'Canvas 域名' })).toBeVisible()
    await expect(section.getByRole('textbox', { name: '.ics 订阅地址' })).toBeVisible()

    const collapseButtons = section.locator('.st-ext-collapse')
    await expect(collapseButtons).toHaveCount(3)
    while ((await collapseButtons.count()) > 0) await collapseButtons.first().click()
    await expect(section.locator('.st-conn-card')).toHaveCount(0)
    await expect(titles).toHaveText(PLATFORM_TITLES)
    await expectNoRendererErrors(page)
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }
})

test('日历订阅：自动验证拉取、来源筛选与精准清除本地数据', async () => {
  test.setTimeout(120_000)
  const dataDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-ext-ics-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { store } = openStartupWorkspace(dataDir)
    try {
      store.createTask({
        title: MANUAL_TITLE,
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2030-12-20T08:00:00.000Z',
        reminderOffsets: []
      })
    } finally {
      store.close()
    }

    app = await launchApp(dataDir)
    const page = await app.firstWindow()
    await waitForApp(page)
    await app.evaluate(({ session }, feed) => {
      session.defaultSession.protocol.handle('https', (request) =>
        request.url === 'https://ics.fixture.edu/courses.ics'
          ? new Response(feed, {
              headers: { 'Content-Type': 'text/calendar; charset=utf-8' }
            })
          : new Response(null, { status: 404 })
      )
    }, ICS_FEED)

    const section = await openConnectorSettings(page)
    await section.getByRole('button', { name: '接入 日历订阅' }).click()
    const card = section.locator('.st-conn-card').filter({ hasText: '日历订阅' })
    await expect(card).toBeVisible()
    await card.getByLabel('订阅名称').fill('课程日历')
    await card.getByLabel('.ics 订阅地址').fill(ICS_URL)
    await card.getByRole('button', { name: '保存并立即拉取' }).click()
    await expect(card.getByText('已连接', { exact: true })).toBeVisible({ timeout: 20_000 })
    await expect(card.getByText('日历订阅数据已同步。', { exact: true })).toBeVisible()
    const snapshot = await page.evaluate(async () => {
      const connectors = (window as unknown as { studynext: StudyNextApi }).studynext.connectors
      return (await connectors?.list())?.find((item) => item.id === 'ics_subscription')
    })
    expect(snapshot).toMatchObject({
      configured: true,
      authState: 'authenticated',
      syncState: 'success',
      syncedTasks: 1
    })

    await openTasks(page)
    const icsRow = page.locator('.task-row').filter({ hasText: ICS_TITLE })
    const manualRow = page.locator('.task-row').filter({ hasText: MANUAL_TITLE })
    await expect(icsRow).toBeVisible()
    await expect(icsRow.locator('.source-pill.ics_subscription')).toHaveText('日历订阅')
    await expect(manualRow).toBeVisible()
    const filter = page.getByRole('group', { name: '按来源筛选' })
    await expect(filter).toBeVisible()
    await filter.getByRole('button', { name: '日历订阅', exact: true }).click()
    await expect(icsRow).toBeVisible()
    await expect(manualRow).toHaveCount(0)
    await filter.getByRole('button', { name: '全部', exact: true }).click()
    await expect(manualRow).toBeVisible()

    const reopened = await openConnectorSettings(page)
    await reopened.getByRole('button', { name: '移除订阅', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '移除日历订阅' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('checkbox', { name: /同时清除本地/ }).check()
    await dialog.getByRole('button', { name: '确认', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    await openTasks(page)
    await expect(page.locator('.source-pill.ics_subscription')).toHaveCount(0)
    await expect(page.locator('.task-row').filter({ hasText: ICS_TITLE })).toHaveCount(0)
    await expect(page.locator('.task-row').filter({ hasText: MANUAL_TITLE })).toBeVisible()
    await expectNoRendererErrors(page)
  } finally {
    try {
      await app?.close()
    } finally {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
  }
})
