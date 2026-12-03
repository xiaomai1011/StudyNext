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

const ROOT = process.cwd()
const DATA_DIR = mkdtempSync(join(ROOT, '.tmp-e2e-overdue-archive-'))
let app: ElectronApplication
let page: Page
let dbPath: string

async function waitForFile(path: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`等待数据库超时：${path}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function openDb(): DatabaseSync {
  return new DatabaseSync(dbPath)
}

function readTaskRow(id: string): Record<string, unknown> {
  const db = openDb()
  try {
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown>
  } finally {
    db.close()
  }
}

async function seedSingleOverduePlatformHomework(): Promise<string> {
  const taskId = '11111111-1111-4111-8111-111111111111'
  const courseId = '22222222-2222-4222-8222-222222222222'
  const pastDue = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString()
  const nowIso = new Date().toISOString()
  const db = openDb()
  try {
    db.exec('DELETE FROM tasks; DELETE FROM courses;')
    db.prepare(
      `INSERT INTO courses
        (id, external_id, name, code, teacher, semester, category, color, favorite,
         clazz_id, class_name, schedule_json, semester_start, max_week, source, source_url,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '[]', NULL, 0, 'chaoxing', ?, ?, ?)`
    ).run(
      courseId,
      'cx-course-1',
      '示例课程 A',
      'COURSE101',
      '示例教师',
      '2026秋',
      '必修',
      '#2563eb',
      '10001',
      '示例班级 1 班',
      'https://mooc1.chaoxing.com/course/10001.html',
      nowIso,
      nowIso
    )
    db.prepare(
      `INSERT INTO tasks
        (id, title, description, course_id, priority, kind, status, due_at, completed_at,
         completion_source, source, external_id, source_updated_at, source_url, platform_status,
         platform_status_kind, submission_closed, archived_at, submitted_at, score, full_score,
         teacher_feedback, attachments_json, manual_fields_json, field_sources_json,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, 'medium', 'homework', 'todo', ?, NULL, NULL, 'chaoxing', ?, ?, ?, '未交',
               'not_submitted', 0, NULL, NULL, NULL, '100', NULL, '[]', '[]', '{"status":"chaoxing"}',
               ?, ?)`
    ).run(
      taskId,
      '第一章作业',
      '学习通作业 · 截止 11-01 15:02',
      courseId,
      pastDue,
      'cx-work-overdue-1',
      nowIso,
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId=50001',
      nowIso,
      nowIso
    )
  } finally {
    db.close()
  }
  return taskId
}

test.beforeAll(async () => {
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
  dbPath = join(DATA_DIR, 'workspaces', 'local.sqlite')
  await waitForFile(dbPath)
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test.describe.serial('已截止逾期学习通作业归档与恢复', () => {
  let taskId: string

  test.beforeAll(async () => {
    taskId = await seedSingleOverduePlatformHomework()
    await page.reload()
    await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
  })

  test('从任务详情归档逾期未交作业后立即移出「今天」和顶部待交计数，且不伪造完成状态', async () => {
    const tasksNav = page.getByRole('button', { name: /作业/ }).first()
    await expect(tasksNav.locator('.studio-pill-badge')).toHaveText('1')
    await expect(page.locator('.today-task-row', { hasText: '第一章作业' })).toBeVisible()

    // 打开任务详情，应看到“已截止 · 移出待交”操作
    await page.locator('.today-task-main', { hasText: '第一章作业' }).click()
    const modal = page.locator('.modal')
    await expect(modal).toBeVisible()
    await expect(modal.getByRole('button', { name: '已截止 · 移出待交' })).toBeVisible()

    // 归档后应立即切换为只读归档态（隐藏提交区，入口变为“查看作业”，支持恢复）
    await modal.getByRole('button', { name: '已截止 · 移出待交' }).click()
    await expect(modal.getByRole('button', { name: '恢复到待交' })).toBeVisible()
    await expect(modal.locator('.hw-stage-entry-card')).toHaveCount(0)
    await expect(modal.getByRole('button', { name: '查看作业' })).toBeVisible()

    // 关闭弹窗：今天页面待交列表清空，顶部作业角标消失
    await modal.getByRole('button', { name: '关闭' }).click()
    await expect(page.locator('.today-task-row', { hasText: '第一章作业' })).toHaveCount(0)
    await expect(tasksNav.locator('.studio-pill-badge')).toHaveCount(0)

    // 核实 SQLite 诚实记录：未伪造 status='done'，保留 platform_status_kind='not_submitted'
    const row = readTaskRow(taskId)
    expect(row.status).toBe('todo')
    expect(row.completed_at).toBeNull()
    expect(row.completion_source).toBeNull()
    expect(row.platform_status_kind).toBe('not_submitted')
    expect(typeof row.archived_at).toBe('string')
  })

  test('刷新后保持归档状态，并可在「作业 → 已截止归档」中恢复，也可在「今天」行内一键归档', async () => {
    await page.reload()
    await expect(page.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })

    const tasksNav = page.getByRole('button', { name: /作业/ }).first()
    await expect(tasksNav.locator('.studio-pill-badge')).toHaveCount(0)
    await expect(page.locator('.today-task-row', { hasText: '第一章作业' })).toHaveCount(0)

    // 进入作业页，查看「已截止归档」标签并恢复到待交
    await tasksNav.click()
    const archivedTab = page.getByRole('button', { name: /已截止归档/ })
    await expect(archivedTab).toBeVisible()
    await archivedTab.click()

    const archivedRow = page.locator('.b2-task-row', { hasText: '第一章作业' })
    await expect(archivedRow).toBeVisible()
    await expect(archivedRow).toContainText('未提交')
    await expect(archivedRow).toContainText('已归档')
    await archivedRow.getByRole('button', { name: '恢复到待交' }).click()

    // 恢复后顶部作业角标回到 1，切回今天页可见行内一键“归档”按钮
    await expect(tasksNav.locator('.studio-pill-badge')).toHaveText('1')
    await page.getByRole('button', { name: '今天' }).first().click()
    const todayRow = page.locator('.today-task-row', { hasText: '第一章作业' })
    await expect(todayRow).toBeVisible()
    await todayRow.getByRole('button', { name: '已截止无法作答，移出待交并归档' }).click()

    await expect(page.locator('.today-task-row', { hasText: '第一章作业' })).toHaveCount(0)
    await expect(tasksNav.locator('.studio-pill-badge')).toHaveCount(0)
  })
})
