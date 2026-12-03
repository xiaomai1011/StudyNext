import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'

const ROOT = process.cwd()

test.describe.configure({ mode: 'serial' })

let app: ElectronApplication
let page: Page
let dataDir: string
const pageErrors: string[] = []

async function launchApp(dir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  env.STUDYNEXT_DATA_DIR = dir
  delete env.ELECTRON_RUN_AS_NODE
  const instance = await electron.launch({
    args: ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${dir}`],
    cwd: ROOT,
    env
  })
  const win = await instance.firstWindow()
  await win.waitForSelector('.studio-shell')
  return { app: instance, page: win }
}

async function expectNoHorizontalOverflow(target: Page, label: string): Promise<void> {
  const overflow = await target.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }))
  expect(overflow.scrollWidth, `${label} 不应横向溢出`).toBeLessThanOrEqual(overflow.innerWidth + 1)
}

async function openCourseWorkspace(): Promise<void> {
  await page.locator('.studio-pill-item', { hasText: '课程' }).click()
  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await expect(page.locator('.course-rail-item').first()).toBeVisible()
  await expect(page.locator('.course-hero-title')).toBeVisible()
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(ROOT, '.tmp-e2e-v05-enhancements-'))
  mkdirSync(dataDir, { recursive: true })
  const launched = await launchApp(dataDir)
  app = launched.app
  page = launched.page
  page.on('pageerror', (error) => pageErrors.push(error.message))
  await page.evaluate(async () => {
    await (
      window as unknown as { studynext: { demo: { reset: () => Promise<void> } } }
    ).studynext.demo.reset()
  })
  await page.reload()
  await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
  await page.waitForSelector('.studio-shell')
})

test.afterAll(async () => {
  if (app) await app.close()
  if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('课程工作台提供第 6 个课堂活动标签，只读监测提示清晰且无横向溢出', async () => {
  await openCourseWorkspace()

  const tabs = page.locator('.course-tabs').getByRole('tab')
  await expect(tabs).toHaveCount(6)
  await expect(tabs.nth(0)).toContainText('章节学习')
  await expect(tabs.nth(1)).toContainText('课程作业')
  await expect(tabs.nth(2)).toContainText('课堂活动')
  await expect(tabs.nth(3)).toContainText('课件资料')
  await expect(tabs.nth(4)).toContainText('学习笔记')
  await expect(tabs.nth(5)).toContainText('考试与通知')

  const activitiesTab = page.getByRole('tab', { name: /课堂活动/ })
  await activitiesTab.click()
  await expect(activitiesTab).toHaveAttribute('aria-selected', 'true')

  const activitiesPane = page.locator('.course-activities-pane')
  await expect(activitiesPane).toBeVisible()
  await expect(activitiesPane.locator('.act-readonly')).toContainText('只读监测')
  await expect(activitiesPane.locator('.act-panel')).toBeVisible()
  await expectNoHorizontalOverflow(page, '课程-课堂活动')
})

test('考试与通知标签页完整渲染且无横向溢出', async () => {
  const updatesTab = page.getByRole('tab', { name: /考试与通知/ })
  await updatesTab.click()
  await expect(updatesTab).toHaveAttribute('aria-selected', 'true')

  const updatesPane = page.locator('.course-updates-pane')
  await expect(updatesPane).toBeVisible()
  await expect(page.locator('.course-activities-pane')).toHaveCount(0)
  await expectNoHorizontalOverflow(page, '课程-考试与通知')
})

test('今天课表提供导出 .ics 日历入口', async () => {
  const courses = page.locator('.studio-course-shell')
  await page.locator('.studio-pill-item', { hasText: '今天' }).click()
  await expect(courses).toHaveCount(0)
  await expect(page.locator('.studio-today')).toBeVisible()

  const exportButton = page
    .locator('.today-timetable-head')
    .getByRole('button', { name: /导出 \.ics/ })
  await expect(exportButton).toBeVisible()
  await expect(exportButton).toHaveAttribute(
    'title',
    '将当前课表导出为标准 .ics 日历文件（可导入手机或系统日历）'
  )
})

test('设置页提醒区块同时提供重新注册与 Windows 系统通知设置入口', async () => {
  await page.locator('button[aria-label="设置"]').click()
  await expect(page.locator('.page-title')).toHaveText('偏好与数据')

  const reminderSection = page.locator('#settings-reminders')
  await expect(reminderSection).toBeVisible()
  const reminderActions = reminderSection.locator('.setting-actions')
  await expect(reminderActions.getByRole('button', { name: '重新注册' })).toBeVisible()

  if (process.platform === 'win32') {
    await expect(reminderActions.getByRole('button', { name: '系统通知设置' })).toBeVisible()
  }

  expect(pageErrors, `页面不应出现未捕获异常：${pageErrors.join(' | ')}`).toEqual([])
})

test('命令面板支持活动分组、快捷命令（导出课表/刷新课堂活动）与通知定位', async () => {
  await page.locator('.studio-search-btn').click()
  const dialog = page.getByRole('dialog', { name: '全局搜索与命令' })
  await expect(dialog).toBeVisible()

  await expect(dialog.getByRole('tab', { name: '活动' })).toBeVisible()

  const searchInput = dialog.locator('input').first()
  await searchInput.fill('导出课表')
  await expect(dialog).toContainText('导出课表（.ics）')

  await searchInput.fill('刷新课堂活动')
  await expect(dialog).toContainText('刷新课堂活动')

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('设置页「数据与关于」完整渲染个人备份与版本更新检查，且 preload 暴露新 API 并拦截非白名单 PDF', async () => {
  const consoleErrors: string[] = []
  const collectConsoleError = (message: { type: () => string; text: () => string }): void => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  }
  page.on('console', collectConsoleError)

  await page.locator('button[aria-label="设置"]').click()
  await expect(page.locator('.page-title')).toHaveText('偏好与数据')

  const aboutSection = page.locator('#settings-about')
  await expect(aboutSection).toBeVisible()

  const backupRow = aboutSection.locator('.setting-row', { hasText: '个人数据备份与迁移' })
  await expect(backupRow).toBeVisible()
  await expect(backupRow.getByRole('button', { name: '导出备份 (.json)' })).toBeVisible()
  await expect(backupRow.getByRole('button', { name: '导入并合并' })).toBeVisible()

  const updateRow = aboutSection.locator('.setting-row', { hasText: '版本更新检查' })
  await expect(updateRow).toBeVisible()
  await expect(updateRow.getByRole('button', { name: '检查新版本' })).toBeVisible()

  await expectNoHorizontalOverflow(page, '设置-数据与关于')

  const exposed = await page.evaluate(() => {
    const api = (
      window as unknown as {
        studynext: {
          materials: Record<string, unknown>
          backup: Record<string, unknown>
          app: Record<string, unknown>
        }
      }
    ).studynext
    return {
      fetchPdfPreview: typeof api.materials.fetchPdfPreview,
      readLocalPdf: typeof api.materials.readLocalPdf,
      exportPersonal: typeof api.backup.exportPersonal,
      importPersonal: typeof api.backup.importPersonal,
      checkUpdate: typeof api.app.checkUpdate
    }
  })
  expect(exposed).toEqual({
    fetchPdfPreview: 'function',
    readLocalPdf: 'function',
    exportPersonal: 'function',
    importPersonal: 'function',
    checkUpdate: 'function'
  })

  const blockedPreview = await page.evaluate(async () => {
    try {
      await (
        window as unknown as {
          studynext: { materials: { fetchPdfPreview: (url: string) => Promise<unknown> } }
        }
      ).studynext.materials.fetchPdfPreview('https://evil.example.com/a.pdf')
      return { rejected: false, message: '' }
    } catch (error) {
      return {
        rejected: true,
        message: error instanceof Error ? error.message : String(error)
      }
    }
  })
  expect(blockedPreview.rejected, '非官方域 PDF 预览必须被主进程白名单拒绝').toBe(true)
  expect(blockedPreview.message).toContain('不在受信任的官方域范围内')

  page.off('console', collectConsoleError)
  expect(consoleErrors, `控制台不应出现错误日志：${consoleErrors.join(' | ')}`).toEqual([])
  expect(pageErrors, `页面不应出现未捕获异常：${pageErrors.join(' | ')}`).toEqual([])
})

test('设置页支持脱敏诊断包入口与课表调休规则增删', async () => {
  await page.locator('button[aria-label="设置"]').click()
  await expect(page.locator('.page-title')).toHaveText('偏好与数据')

  const aboutSection = page.locator('#settings-about')
  await expect(aboutSection.getByRole('button', { name: '导出诊断包' })).toBeVisible()

  const behaviorSection = page.locator('#settings-behavior')
  await behaviorSection.locator('input[aria-label="调休或放假日期"]').fill('2026-10-01')
  await behaviorSection.locator('input[aria-label="调休说明"]').fill('国庆放假测试')
  await behaviorSection.getByRole('button', { name: '添加规则' }).click()

  await expect(behaviorSection).toContainText('国庆放假测试')
  await expect(behaviorSection).toContainText('2026-10-01')

  await behaviorSection.getByRole('button', { name: '删除规则 国庆放假测试' }).click()
  await expect(behaviorSection).not.toContainText('国庆放假测试')

  expect(pageErrors, `页面不应出现未捕获异常：${pageErrors.join(' | ')}`).toEqual([])
})
