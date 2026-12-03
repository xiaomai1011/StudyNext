import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import type { WebContentsView } from 'electron'
import { StudyNextStore } from '../../src/main/storage/store'
import type { BootstrapData, PortalState, StudyNextApi } from '../../src/shared/types'

const ROOT = process.cwd()
const PORTAL_HOST = 'test.chaoxing.com'

function buildLaunchEnv(dataDir: string, extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  env.STUDYNEXT_DATA_DIR = dataDir
  delete env.ELECTRON_RUN_AS_NODE
  if (extra) {
    Object.assign(env, extra)
  }
  return env
}

function createProbeServer(): Promise<{ server: Server; url: string }> {
  const key = readFileSync(join(ROOT, 'tests', 'fixtures', 'portal-test.key'))
  const cert = readFileSync(join(ROOT, 'tests', 'fixtures', 'portal-test.crt'))
  const server = createServer({ key, cert }, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(`<!doctype html>
      <html>
        <head><meta charset="utf-8"><title>UX Regression Portal Probe</title></head>
        <body>
          <h1 id="probe">StudyNext UX regression probe</h1>
        </body>
      </html>`)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      resolve({
        server,
        url: `https://${PORTAL_HOST}:${port}/ux-probe`
      })
    })
  })
}

async function waitForFile(filePath: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) throw new Error(`等待数据库文件超时：${filePath}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function launchElectron(
  dataDir: string,
  options: { withPortalProbe?: boolean; envExtra?: Record<string, string> } = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const args = ['.', '--no-sandbox', '--disable-gpu', `--user-data-dir=${dataDir}`]
  if (options.withPortalProbe) {
    args.push(`--host-resolver-rules=MAP ${PORTAL_HOST} 127.0.0.1`, '--no-proxy-server')
  }
  const instance = await electron.launch({
    args,
    cwd: ROOT,
    env: buildLaunchEnv(dataDir, options.envExtra)
  })
  const win = await instance.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await expect(win.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
  if (options.withPortalProbe) {
    await instance.evaluate(({ session }) => {
      session
        .fromPartition('persist:studynext-portal')
        .setCertificateVerifyProc((_request, callback) => callback(0))
    })
  }
  return { app: instance, page: win }
}

async function getBootstrap(targetPage: Page): Promise<BootstrapData> {
  return targetPage.evaluate(async () => {
    const api = (window as unknown as { studynext: StudyNextApi }).studynext
    return api.bootstrap()
  })
}

test.describe('UX 回归测试：冷启动引导、笔记卸载自动保存、课件目录与 Portal 叠层', () => {
  test.describe.configure({ mode: 'serial' })

  const DATA_DIR = mkdtempSync(join(ROOT, '.tmp-e2e-ux-'))
  const DB_PATH = join(DATA_DIR, 'workspaces', 'local.sqlite')

  let server: Server
  let portalUrl: string
  let app: ElectronApplication
  let page: Page

  test.beforeAll(async () => {
    const probe = await createProbeServer()
    server = probe.server
    portalUrl = probe.url
    const launched = await launchElectron(DATA_DIR, { withPortalProbe: true })
    app = launched.app
    page = launched.page
  })

  test.afterAll(async () => {
    await app?.close().catch(() => undefined)
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  test('冷启动《快速开始》5 步实景动画导览、移除演示数据入口与空状态 CTA', async () => {
    const onboarding = page.locator('.today-onboarding-card')
    await expect(onboarding).toBeVisible()
    await expect(onboarding).toContainText('快速开始 · StudyNext')
    await expect(onboarding).toContainText('需要登录学习通')
    await expect(onboarding.getByRole('button', { name: '登录学习通', exact: true })).toBeVisible()
    await expect(onboarding.getByRole('button', { name: /演示数据/ })).toHaveCount(0)

    // Verify all 5 animated product films, interactive beat scrubber pills, and Pause/Play control work smoothly.
    const stepTabs = onboarding.getByRole('tab')
    await expect(stepTabs).toHaveCount(5)
    await expect(stepTabs.nth(0)).toHaveAttribute('aria-selected', 'true')
    await expect(onboarding.getByRole('tabpanel')).toContainText('通过官方页面安全登录')

    const beatPills = onboarding.locator('.qs-beat-pill')
    await expect(beatPills).toHaveCount(4)
    await beatPills.nth(2).click()
    await expect(beatPills.nth(2)).toHaveClass(/is-current/)
    await expect(onboarding.locator('.qs-scene-connect')).toHaveAttribute('data-phase', '2')

    const pauseBtn = onboarding.getByRole('button', { name: '暂停动画演示' })
    await pauseBtn.click()
    await expect(onboarding.getByRole('button', { name: '播放动画演示' })).toBeVisible()
    await onboarding.getByRole('button', { name: '播放动画演示' }).click()

    await onboarding.getByRole('button', { name: '下一步' }).click()
    await expect(stepTabs.nth(1)).toHaveAttribute('aria-selected', 'true')
    await expect(onboarding.getByRole('tabpanel')).toContainText('打开应用先看「今天」')

    await stepTabs.nth(3).click()
    await expect(stepTabs.nth(3)).toHaveAttribute('aria-selected', 'true')
    await expect(onboarding.getByRole('tabpanel')).toContainText('Windows 系统级离屏 DDL 提醒')

    await stepTabs.nth(4).click()
    await expect(stepTabs.nth(4)).toHaveAttribute('aria-selected', 'true')
    await expect(onboarding.getByRole('tabpanel')).toContainText('全局搜索与命令')
    await onboarding.locator('.qs-beat-pill').nth(2).click()
    await expect(onboarding.locator('.qs-live-preview')).toHaveClass(/is-dark/)

    const initialBootstrap = await getBootstrap(page)
    expect(initialBootstrap.courses).toHaveLength(0)
    expect(initialBootstrap.tasks).toHaveLength(0)
    expect(initialBootstrap.notices).toHaveLength(0)
    expect(initialBootstrap.studyNotes).toHaveLength(0)

    await page.locator('.studio-pill-item', { hasText: '课程' }).click()
    const courseEmpty = page.locator('.course-stage-empty')
    await expect(courseEmpty).toBeVisible()
    await expect(courseEmpty.getByRole('button', { name: '登录学习通' })).toBeVisible()

    await page.locator('button[aria-label="通知收件箱"]').click()
    await expect(page.locator('.notices-page')).toBeVisible()
    const noticesList = page.locator('.notices-list')
    await expect(noticesList.getByRole('button', { name: '登录学习通' })).toBeVisible()
    await expect(noticesList).not.toContainText('在设置页点击“仅同步学习通”')

    // Verify Settings no longer exposes misleading user-facing demo data buttons.
    await page.locator('button[aria-label="设置"]').click()
    await expect(page.getByRole('button', { name: /载入演示数据/ })).toHaveCount(0)

    // Seed workspace fixture data internally for the remaining UX regression tests.
    await page.evaluate(async () => {
      const api = (window as unknown as { studynext: StudyNextApi }).studynext
      await api.demo.reset()
    })
    await page.reload()
    await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
    await page.locator('.studio-pill-item', { hasText: '今天' }).click()
    await expect(onboarding).toHaveCount(0)
    await expect(page.locator('.studio-full-week-table')).toBeVisible()

    const loadedBootstrap = await getBootstrap(page)
    expect(loadedBootstrap.courses.length).toBeGreaterThan(0)
    expect(loadedBootstrap.tasks.length).toBeGreaterThan(0)
    expect(loadedBootstrap.studyNotes.length).toBeGreaterThan(0)
    expect(loadedBootstrap.notices.length).toBeGreaterThan(0)
  })

  test('载入数据后仍可通过账号菜单、Ctrl+K 与设置页重新打开《快速开始》指南', async () => {
    // 1. Reopen from topbar account menu
    await page.locator('.studio-account-btn').click()
    await page.locator('.studio-popover-item', { hasText: '快速开始指南' }).click()
    const modal = page.getByRole('dialog', { name: '快速开始 · StudyNext' })
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('tab')).toHaveCount(5)
    await modal.getByRole('tab').nth(2).click()
    await expect(modal.getByRole('tabpanel')).toContainText('双栏 Markdown 学习笔记')
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)

    // 2. Reopen via Ctrl+K command palette
    await page.keyboard.press('Control+k')
    const paletteInput = page.getByRole('combobox', { name: '搜索或输入命令' })
    await expect(paletteInput).toBeVisible()
    await paletteInput.fill('快速开始')
    await page
      .getByRole('option', { name: /打开快速开始指南/ })
      .first()
      .click()
    await expect(modal).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(modal).toHaveCount(0)

    // 3. Reopen from Settings → 数据与关于
    await page.locator('button[aria-label="设置"]').click()
    await expect(page.getByRole('heading', { name: '偏好与数据' })).toBeVisible()
    const openBtn = page.getByRole('button', { name: '打开快速开始' })
    await openBtn.scrollIntoViewIfNeeded()
    await openBtn.click()
    await expect(modal).toBeVisible()
    await modal.getByRole('tab').nth(4).click()
    await modal.getByRole('button', { name: '开始使用' }).click()
    await expect(modal).toHaveCount(0)
  })

  test('学习笔记在防抖期前快速切换标签卸载时立即刷盘保存', async () => {
    await page.locator('.studio-pill-item', { hasText: '课程' }).click()
    await expect(page.locator('.studio-course-shell')).toBeVisible()
    await page.locator('.course-rail-item', { hasText: '数据结构与算法' }).click()

    await page.getByRole('tab', { name: /学习笔记/ }).click()
    const editor = page.locator('.nb-textarea')
    await expect(editor).toBeVisible()
    const beforeContent = await editor.inputValue()
    expect(beforeContent.length).toBeGreaterThan(0)

    const marker = 'FAST_UNMOUNT_SAVE_CHECK'
    const updatedContent = `${beforeContent}\n${marker}`

    // Fill triggers React onChange -> 650ms debounced autosave; immediately unmount <CourseNotebook />.
    await editor.fill(updatedContent)
    await page.getByRole('tab', { name: /章节学习/ }).click()
    await expect(page.getByRole('tab', { name: /章节学习/ })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    await page.waitForTimeout(300)

    await expect
      .poll(async () => {
        const snapshot = await getBootstrap(page)
        return snapshot.studyNotes.some((note) => note.content.includes(marker))
      })
      .toBe(true)

    await page.getByRole('tab', { name: /学习笔记/ }).click()
    await expect(editor).toBeVisible()
    await expect(editor).toHaveValue(updatedContent)
  })

  test('课件左对齐、本地文件夹进入浏览与章节续学标题去重', async () => {
    await waitForFile(DB_PATH)
    await app.close()

    const db = new DatabaseSync(DB_PATH)
    const now = new Date().toISOString()
    try {
      db.prepare(
        `
        INSERT INTO courses
          (id, external_id, name, code, teacher, semester, category, color, favorite,
           schedule_json, source, source_url, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, '[]', 'chaoxing', ?, ?, ?)
      `
      ).run(
        'course-ux-regression',
        'ux-course-1001:ux-clazz-2001',
        '图论与离散结构',
        'CS399',
        '沈清秋',
        '2026-2027-1',
        '必修',
        '#2558d9',
        portalUrl,
        now,
        now
      )

      const insertChapter = db.prepare(`
        INSERT INTO course_chapters
          (id, course_id, external_id, title, sort_order, progress, last_studied_at,
           source_url, sections_json, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, '[]', 'chaoxing', ?, ?)
      `)
      insertChapter.run(
        'ch-ux-1',
        'course-ux-regression',
        'ux-course-1001:ch:1',
        '第 1 章 集合与逻辑',
        0,
        100,
        portalUrl,
        now,
        now
      )
      insertChapter.run(
        'ch-ux-2',
        'course-ux-regression',
        'ux-course-1001:ch:2',
        '第 2 章 图论基础',
        1,
        0,
        portalUrl,
        now,
        now
      )

      const insertPoint = db.prepare(`
        INSERT INTO study_points
          (id, chapter_id, course_id, external_id, title, kind, status, duration_minutes,
           sort_order, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'video', ?, 15, 0, 'chaoxing', ?, ?)
      `)
      insertPoint.run(
        'pt-ux-1',
        'ch-ux-1',
        'course-ux-regression',
        'ux-course-1001:pt:1',
        '集合基本概念',
        'done',
        now,
        now
      )
      insertPoint.run(
        'pt-ux-2',
        'ch-ux-2',
        'course-ux-regression',
        'ux-course-1001:pt:2',
        '图的遍历与连通性',
        'todo',
        now,
        now
      )

      const insertMaterial = db.prepare(`
        INSERT INTO materials
          (id, course_id, external_id, name, kind, file_type, size, url, source_url,
           folder_path, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'chaoxing', ?)
      `)
      insertMaterial.run(
        'mat-ux-folder',
        'course-ux-regression',
        'material:folder:ux-1',
        '课件目录',
        'folder',
        'afolder',
        null,
        portalUrl,
        null,
        now
      )
      insertMaterial.run(
        'mat-ux-file',
        'course-ux-regression',
        'material:file:ux-1',
        '第一章.pdf',
        'file',
        'pdf',
        '1.2 MB',
        'https://p.ananas.chaoxing.com/star3/origin/ux-ch1.pdf',
        '课件目录',
        now
      )
    } finally {
      db.close()
    }

    const relaunched = await launchElectron(DATA_DIR, { withPortalProbe: true })
    app = relaunched.app
    page = relaunched.page

    await page.locator('.studio-pill-item', { hasText: '课程' }).click()
    await expect(page.locator('.studio-course-shell')).toBeVisible()
    await page.locator('.course-rail-item', { hasText: '图论与离散结构' }).click()

    // Chapter resume banner should not duplicate leading chapter numbering.
    const resumeTitle = page.locator('.course-resume-title')
    await expect(resumeTitle).toBeVisible()
    await expect(resumeTitle).toContainText('第 2 章 图论基础')
    await expect(resumeTitle).not.toContainText('第 01 章')
    await expect(resumeTitle).not.toContainText('第 02 章')

    // Switch to materials tab and verify alignment + folder navigation.
    await page.getByRole('tab', { name: /课件资料/ }).click()
    await expect(page.locator('.course-materials-pane')).toBeVisible()

    const folderRow = page.locator('.studio-material-row[data-material-id="mat-ux-folder"]')
    const fileRow = page.locator('.studio-material-row[data-material-id="mat-ux-file"]')
    await expect(folderRow).toBeVisible()
    await expect(folderRow.locator('.studio-work-title')).toHaveText('课件目录')
    await expect(fileRow).toBeVisible()
    await expect(fileRow.locator('.studio-work-title')).toHaveText('第一章.pdf')

    // Root view shows nested file's folder context.
    await expect(fileRow.locator('.studio-work-sub')).toContainText('目录：课件目录')

    // Verify title is strictly left-aligned inside .studio-work-main.
    const alignment = await fileRow.evaluate((row) => {
      const main = row.querySelector<HTMLElement>('.studio-work-main')
      const title = row.querySelector<HTMLElement>('.studio-work-title')
      if (!main || !title) return null
      const mainRect = main.getBoundingClientRect()
      const titleRect = title.getBoundingClientRect()
      const textNode = title.firstChild
      let textLeftOffset = titleRect.left - mainRect.left
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        const range = document.createRange()
        range.selectNodeContents(textNode)
        textLeftOffset = range.getBoundingClientRect().left - mainRect.left
      }
      return {
        boxOffset: titleRect.left - mainRect.left,
        textOffset: textLeftOffset,
        textAlign: window.getComputedStyle(title).textAlign
      }
    })
    expect(alignment).not.toBeNull()
    expect(alignment!.boxOffset).toBeLessThan(16)
    expect(alignment!.textOffset).toBeLessThan(16)
    expect(alignment!.textAlign).toBe('left')

    // Enter local folder from the folder row's action button.
    const enterFolderBtn = folderRow.getByRole('button', { name: '进入目录' })
    await expect(enterFolderBtn).toBeVisible()
    await enterFolderBtn.click()

    await expect(page.locator('.course-folder-breadcrumbs .rail-pill.active')).toContainText(
      '课件目录'
    )
    await expect(page.locator('.studio-material-row')).toHaveCount(1)
    await expect(page.locator('.studio-material-row', { hasText: '第一章.pdf' })).toBeVisible()
  })

  test('Portal 打开时 CommandPalette 挂起 WebContentsView 且 Escape 分层恢复', async () => {
    await page.locator('.studio-pill-item', { hasText: '课程' }).click()
    await expect(page.locator('.studio-course-shell')).toBeVisible()
    await page.locator('.course-rail-item', { hasText: '图论与离散结构' }).click()

    await page.getByRole('button', { name: '进入学习通课堂' }).click()
    const portalOverlay = page.locator('.portal-overlay')
    await expect(portalOverlay).toBeVisible()

    const readPortalViewStatus = (): Promise<{ url: string; visible: boolean } | null> =>
      app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const view = win?.contentView.children.find((child) => 'webContents' in child) as
          | WebContentsView
          | undefined
        if (!view || view.webContents.isDestroyed()) return null
        return {
          url: view.webContents.getURL(),
          visible: view.getVisible()
        }
      })

    await expect.poll(readPortalViewStatus, { timeout: 20_000 }).toEqual({
      url: portalUrl,
      visible: true
    })

    // Open CommandPalette over Portal: WebContentsView must hide so it never covers the modal.
    await page.keyboard.press('Control+k')
    const palette = page.locator('.command-palette')
    await expect(palette).toBeVisible()
    await expect.poll(async () => (await readPortalViewStatus())?.visible ?? null).toBe(false)

    // Escape closes ONLY CommandPalette; Portal overlay stays open and WebContentsView resumes.
    await page.keyboard.press('Escape')
    await expect(palette).toHaveCount(0)
    await expect(portalOverlay).toBeVisible()
    await expect.poll(async () => (await readPortalViewStatus())?.visible ?? null).toBe(true)

    const portalState = await page.evaluate(async (): Promise<PortalState> => {
      const api = (window as unknown as { studynext: StudyNextApi }).studynext
      return api.portal.state()
    })
    expect(portalState.state).not.toBe('error')
    expect(portalState.state).not.toBe('idle')
    expect(portalState.error).toBeNull()

    // Second Escape closes the Portal overlay cleanly.
    await page.keyboard.press('Escape')
    await expect(portalOverlay).toHaveCount(0)
  })
})

test('只读历史工作区横幅、禁用新建任务与干净的 IPC 错误提示', async () => {
  const roDir = mkdtempSync(join(ROOT, '.tmp-e2e-ux-readonly-'))
  const legacyDb = join(roDir, 'studynext.sqlite')
  let roApp: ElectronApplication | undefined

  try {
    const setup = new StudyNextStore(legacyDb)
    setup.createTask({
      title: '历史只读检查任务',
      description: '用于验证只读横幅与错误提示',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2030-05-01T12:00:00.000Z',
      reminderOffsets: [60]
    })
    setup.close()

    const launched = await launchElectron(roDir, {
      envExtra: { STUDYNEXT_TEST_NO_RELAUNCH: '1' }
    })
    roApp = launched.app
    const roPage = launched.page

    const banner = roPage.locator('.readonly-workspace-banner')
    await expect(banner).toBeVisible()
    await expect(banner).toContainText('只读历史工作区')

    // On Dashboard, "新建任务" button is disabled in read-only mode.
    await expect(
      roPage.locator('.today-hero-actions').getByRole('button', { name: '新建任务' })
    ).toBeDisabled()

    // On Tasks page, clicking "新建任务" is blocked cleanly without opening the editor or leaking IPC text.
    await roPage
      .getByRole('navigation', { name: '主导航' })
      .getByRole('button', { name: /作业/ })
      .click()
    await expect(roPage.getByRole('heading', { name: '作业', exact: true })).toBeVisible()
    await roPage.getByRole('button', { name: '新建任务' }).click()
    await expect(roPage.locator('.modal')).toHaveCount(0)
    const blockToast = roPage.locator('.toast').filter({ hasText: '只读历史工作区' }).first()
    await expect(blockToast).toBeVisible()
    await expect(blockToast).not.toContainText('Error invoking remote method')

    // Triggering a real rejected write IPC in Settings must surface a clean error toast without raw Electron prefix.
    await roPage.locator('button[aria-label="设置"]').click()
    await expect(roPage.getByRole('heading', { name: '偏好与数据' })).toBeVisible()
    await roPage.locator('.theme-option.dark').click()

    const errorToast = roPage.locator('.toast.error').last()
    await expect(errorToast).toBeVisible()
    await expect(errorToast).toContainText('只读历史工作区')
    await expect(errorToast).not.toContainText('Error invoking remote method')
  } finally {
    await roApp?.close().catch(() => undefined)
    rmSync(roDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})
