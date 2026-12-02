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

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(ROOT, '.tmp-e2e-study-notes-'))
  mkdirSync(dataDir, { recursive: true })
  const launched = await launchApp(dataDir)
  app = launched.app
  page = launched.page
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

test('今天页待复习笔记直达、笔记编辑/清单勾选与跨重启持久化', async () => {
  // 1. Dashboard shows the review notes block and clicking jumps straight to CourseWorkspace -> 学习笔记
  const reviewBlock = page.locator('.today-notes-block')
  await expect(reviewBlock).toBeVisible()
  await reviewBlock.locator('.today-note-row', { hasText: '最短路径算法对比与实验草稿' }).click()

  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await expect(page.getByRole('tab', { name: /学习笔记/ })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.nb-title-input')).toHaveValue('最短路径算法对比与实验草稿')

  // Capture light-theme screenshot of the new Study Notebook studio view
  await page.waitForTimeout(350)
  await page.screenshot({ path: 'test-results/studio-notes-light.png' })

  // 2. Toggle an unchecked interactive checkbox directly inside Markdown preview
  const uncheckedToggle = page.locator('.md-task-item:not(.checked) .md-task-toggle').first()
  await expect(uncheckedToggle).toBeVisible()
  await uncheckedToggle.click()
  await expect(page.locator('.nb-toolbar-stat', { hasText: '清单 3/3' })).toBeVisible()

  // 3. Create a new note, edit title/content, add a tag, mark as to_review
  await page.locator('.nb-new-btn').click()
  const titleInput = page.locator('.nb-title-input')
  await titleInput.fill('图论拓扑排序与关键路径')
  const editor = page.locator('.nb-textarea')
  await editor.fill('# 拓扑排序要点\n\n- [ ] 使用入度队列实现 Kahn 算法\n- [ ] 验证有向无环图判环')
  await page.keyboard.press('Control+s')
  await expect(page.locator('.nb-save-status')).toHaveText('已保存')

  await page.locator('.nb-add-tag-btn').click()
  const tagInput = page.locator('.nb-tag-input')
  await tagInput.fill('期末重点')
  await tagInput.press('Enter')
  await expect(page.locator('.nb-tag-pill', { hasText: '期末重点' })).toBeVisible()

  // 4. Verify persistence across full Electron restart
  await app.close()
  const relaunched = await launchApp(dataDir)
  app = relaunched.app
  page = relaunched.page

  // Search via Command Palette (Ctrl+K) for the persisted note
  await page.keyboard.press('Control+k')
  const paletteInput = page.getByRole('combobox', { name: '搜索或输入命令' })
  await expect(paletteInput).toBeVisible()
  await paletteInput.fill('期末重点')
  const noteOption = page.locator('.command-item[data-kind="note"]', {
    hasText: '图论拓扑排序与关键路径'
  })
  await expect(noteOption).toBeVisible()
  await noteOption.click()

  await expect(page.locator('.nb-title-input')).toHaveValue('图论拓扑排序与关键路径')
  await expect(page.locator('.md-view')).toContainText('使用入度队列实现 Kahn 算法')
})

test('章节、作业详情与通知中心双向联动闭环', async () => {
  // 1. From CourseWorkspace -> 章节学习, click 笔记 on a chapter
  await page.getByRole('tab', { name: /章节学习/ }).click()
  const firstChapterNoteBtn = page
    .locator('.chapter-card .studio-chapter-right button', { hasText: '笔记' })
    .first()
  await expect(firstChapterNoteBtn).toBeVisible()
  await firstChapterNoteBtn.click()
  await expect(page.getByRole('tab', { name: /学习笔记/ })).toHaveAttribute('aria-selected', 'true')

  // Jump back from linked chapter chip
  await page.locator('.nb-jump-chip', { hasText: '跳转' }).click()
  await expect(page.getByRole('tab', { name: /章节学习/ })).toHaveAttribute('aria-selected', 'true')

  // 2. From Tasks -> TaskDetail, create a draft note linked to a task
  await page.locator('.studio-pill-item', { hasText: '作业' }).click()
  await page.locator('.task-row-main', { hasText: '海报概念提案' }).click()
  await expect(page.locator('.modal')).toBeVisible()
  await page.locator('.nb-task-notes-section button', { hasText: '新建关联笔记' }).click()

  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await expect(page.locator('.nb-title-input')).toHaveValue('海报概念提案 · 作业草稿')

  // 3. From Notices, convert a notice into a pre-filled local task & also save a notice as note
  await page.locator('button[aria-label="通知收件箱"]').click()
  await expect(page.locator('.notices-page')).toBeVisible()
  const firstNotice = page.locator('.notice-row').first()
  await firstNotice.locator('button', { hasText: '转为任务' }).click()
  await expect(page.locator('.modal')).toBeVisible()
  const taskTitleInput = page.locator('#task-editor-form input').first()
  await expect(taskTitleInput).not.toHaveValue('')
  await page.locator('.modal-footer button', { hasText: '取消' }).click()

  await firstNotice.locator('button', { hasText: '存为笔记' }).click()
  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await expect(page.getByRole('tab', { name: /学习笔记/ })).toHaveAttribute('aria-selected', 'true')

  // Capture dark-theme screenshot of the notebook studio
  await page.locator('button[aria-label="设置"]').click()
  await page.locator('.theme-option.dark').click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.locator('.studio-pill-item', { hasText: '课程' }).click()
  await page.getByRole('tab', { name: /学习笔记/ }).click()
  await page.waitForTimeout(350)
  await page.screenshot({ path: 'test-results/studio-notes-dark.png' })
})
