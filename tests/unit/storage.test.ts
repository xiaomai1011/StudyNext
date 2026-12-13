import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'

let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})

afterEach(() => {
  store.close()
})

function dueIn(hours: number): string {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
}

describe('SQLite 持久化', () => {
  it('restores workspace data and connection settings when resuming after a failed update launch', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-store-reopen-'))
    const workspace = new StudyNextStore(join(dir, 'workspace.sqlite'))
    try {
      workspace.updateSettings({ autoCheckUpdates: false })
      workspace.close()
      workspace.reopen()
      expect(workspace.getSettings().autoCheckUpdates).toBe(false)
      expect(workspace.db.prepare('PRAGMA foreign_keys').get()).toMatchObject({ foreign_keys: 1 })
      expect(workspace.db.prepare('PRAGMA busy_timeout').get()).toMatchObject({ timeout: 5000 })
    } finally {
      if (workspace.db.isOpen) workspace.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('首次冷启动默认不预置演示数据，按需载入演示数据后写入 5 门课程与 15 项任务', () => {
    expect(store.hasDemoData()).toBe(false)
    expect(store.listCourses()).toHaveLength(0)
    expect(store.listTasks()).toHaveLength(0)
    expect(store.listStudyNotes()).toHaveLength(0)
    expect(store.listOfficialEntries().length).toBeGreaterThan(0)

    store.resetDemoData()
    expect(store.hasDemoData()).toBe(true)
    expect(store.listCourses()).toHaveLength(5)
    expect(store.listTasks()).toHaveLength(15)
    expect(store.listStudyNotes()).toHaveLength(3)

    store.clearDemoData()
    expect(store.hasDemoData()).toBe(false)
    expect(store.listCourses()).toHaveLength(0)
    expect(store.listTasks()).toHaveLength(0)
  })

  it('清理学习通学习点时不删除其他来源的学习点', () => {
    store.resetDemoData()
    const course = store.listCourses()[0]
    if (!course) throw new Error('demo course missing')
    const chapter = store.upsertSnapshotChapter(
      {
        courseId: course.id,
        externalId: 'chaoxing:empty-tasks',
        title: '平台暂无任务点',
        sortOrder: 99,
        progress: 0
      },
      'chaoxing'
    ).chapter
    store.upsertSnapshotPoint(
      {
        chapterId: chapter.id,
        courseId: course.id,
        externalId: 'chaoxing:point-to-remove',
        title: '旧解析误生成的学习点',
        kind: 'reading',
        completed: true,
        durationMinutes: null,
        sortOrder: 0
      },
      'chaoxing'
    )
    expect(
      store.listStudyPoints().some((point) => point.externalId === 'chaoxing:point-to-remove')
    ).toBe(true)
    expect(store.deleteProviderStudyPoints(course.id, 'chaoxing')).toBe(1)
    expect(
      store.listStudyPoints().some((point) => point.externalId === 'chaoxing:point-to-remove')
    ).toBe(false)
  })

  it('下载历史可以按单条删除，不影响其他记录', () => {
    const base = {
      filename: '资料.pdf',
      url: 'https://pan-yz.chaoxing.com/file',
      state: 'completed' as const,
      receivedBytes: 1024,
      totalBytes: 1024,
      startedAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      savePath: 'D:\\Downloads\\StudyNext\\资料.pdf'
    }
    store.upsertDownload({ ...base, id: 'download-a' })
    store.upsertDownload({ ...base, id: 'download-b', filename: '资料-副本.pdf' })
    expect(store.listDownloads().map((item) => item.id)).toContain('download-a')

    store.deleteDownload('download-a')
    const remaining = store.listDownloads()
    expect(remaining.map((item) => item.id)).not.toContain('download-a')
    expect(remaining.map((item) => item.id)).toContain('download-b')
  })

  it('下载记录保留资料关联，重复更新不会丢失 materialId', () => {
    const base = {
      filename: '资料.pdf',
      url: 'https://pan-yz.chaoxing.com/file',
      state: 'progressing' as const,
      receivedBytes: 0,
      totalBytes: 2048,
      startedAt: new Date().toISOString(),
      completedAt: null
    }
    store.upsertDownload({ ...base, id: 'download-material', materialId: 'material-a' })
    store.upsertDownload({
      ...base,
      id: 'download-material',
      state: 'completed',
      receivedBytes: 2048,
      completedAt: new Date().toISOString(),
      materialId: null
    })
    const row = store.listDownloads().find((item) => item.id === 'download-material')
    expect(row?.materialId).toBe('material-a')
    expect(row?.state).toBe('completed')
  })

  it('下载记录保留附件身份，重复更新不会丢失 taskId、objectId 和 index', () => {
    const base = {
      filename: '作业附件.docx',
      url: 'https://d0.cldisk.com/download/example',
      state: 'progressing' as const,
      receivedBytes: 0,
      totalBytes: 1024,
      startedAt: new Date().toISOString(),
      completedAt: null
    }
    store.upsertDownload({
      ...base,
      id: 'download-attachment',
      attachmentTaskId: 'task-a',
      attachmentObjectId: 'a'.repeat(32),
      attachmentFileName: '报告.docx',
      attachmentIndex: 1
    })
    store.upsertDownload({
      ...base,
      id: 'download-attachment',
      state: 'completed',
      receivedBytes: 1024,
      completedAt: new Date().toISOString()
    })
    const row = store.listDownloads().find((item) => item.id === 'download-attachment')
    expect(row?.attachmentTaskId).toBe('task-a')
    expect(row?.attachmentObjectId).toBe('a'.repeat(32))
    expect(row?.attachmentFileName).toBe('报告.docx')
    expect(row?.attachmentIndex).toBe(1)
    expect(row?.state).toBe('completed')
  })

  it('旧下载记录缺少 objectId 时仍可打开并保留为不可验证身份', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-download-migrate-'))
    const file = join(dir, 'studynext.sqlite')
    const first = new StudyNextStore(file)
    try {
      first.upsertDownload({
        id: 'download-old',
        filename: '旧附件.docx',
        url: 'https://d0.cldisk.com/download/old',
        state: 'completed',
        receivedBytes: 10,
        totalBytes: 10,
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        attachmentTaskId: 'task-old',
        attachmentIndex: 0
      })
    } finally {
      first.close()
    }
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE downloads DROP COLUMN attachment_object_id')
    raw.exec('ALTER TABLE downloads DROP COLUMN attachment_file_name')
    raw.close()

    const migrated = new StudyNextStore(file)
    try {
      const row = migrated.listDownloads().find((item) => item.id === 'download-old')
      expect(row?.attachmentTaskId).toBe('task-old')
      expect(row?.attachmentObjectId).toBeNull()
      expect(row?.attachmentFileName).toBeNull()
      expect(row?.attachmentIndex).toBe(0)
    } finally {
      migrated.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('任务新增、读取、修改、完成与删除形成闭环', () => {
    const created = store.createTask({
      title: '数据库课程设计',
      description: '完成概念模型与关系模式',
      courseId: null,
      priority: 'high',
      kind: 'homework',
      dueAt: dueIn(48),
      reminderOffsets: [1440, 180]
    })
    expect(created.reminders.map((rule) => rule.offsetMinutes)).toEqual([1440, 180])
    expect(store.getTask(created.id)?.title).toBe('数据库课程设计')

    const updated = store.updateTask(created.id, {
      title: '数据库课程设计（修订）',
      description: '补充物理设计',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: dueIn(72),
      reminderOffsets: [60]
    })
    expect(updated.title).toBe('数据库课程设计（修订）')
    expect(updated.reminders.map((rule) => rule.offsetMinutes)).toEqual([60])

    const completed = store.setTaskCompleted(created.id, true)
    expect(completed.status).toBe('done')
    expect(completed.completedAt).not.toBeNull()
    expect(store.setTaskCompleted(created.id, false).completedAt).toBeNull()

    store.deleteTask(created.id)
    expect(store.getTask(created.id)).toBeNull()
  })

  it('修改截止时间会清除旧提醒投递记录，使新 DDL 可以重新提醒', () => {
    const created = store.createTask({
      title: '提醒重排测试',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'other',
      dueAt: dueIn(24),
      reminderOffsets: [60]
    })
    const rule = created.reminders[0]
    expect(rule).toBeDefined()
    const scheduledFor = new Date(Date.parse(created.dueAt) - 60 * 60_000)
    const claim = store.claimDelivery({
      taskId: created.id,
      ruleId: rule!.id,
      dueAt: created.dueAt,
      offsetMinutes: rule!.offsetMinutes,
      scheduledFor: scheduledFor.toISOString(),
      now: scheduledFor
    })!
    expect(claim).not.toBeNull()
    expect(store.hasDelivery(created.id, rule!.id, created.dueAt)).toBe(false)
    expect(store.confirmDelivery(claim, scheduledFor)).toBe(true)
    expect(store.hasDelivery(created.id, rule!.id, created.dueAt)).toBe(true)

    const updated = store.updateTask(created.id, {
      title: created.title,
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'other',
      dueAt: dueIn(48),
      reminderOffsets: [60]
    })
    const nextRule = updated.reminders[0]!
    expect(store.hasDelivery(updated.id, nextRule.id, updated.dueAt)).toBe(false)
  })

  it('相同任务、规则与截止时间的通知只投递一次', () => {
    const created = store.createTask({
      title: '通知去重测试',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'other',
      dueAt: dueIn(10),
      reminderOffsets: [60]
    })
    const rule = created.reminders[0]!
    const now = new Date(Date.parse(created.dueAt) - 60 * 60_000)
    const input = {
      taskId: created.id,
      ruleId: rule.id,
      dueAt: created.dueAt,
      offsetMinutes: rule.offsetMinutes,
      scheduledFor: now.toISOString(),
      now
    }
    const claim = store.claimDelivery(input)!
    expect(claim).not.toBeNull()
    expect(store.claimDelivery(input)).toBeNull()
    expect(store.confirmDelivery(claim, now)).toBe(true)
    expect(store.claimDelivery({ ...input, now: new Date(now.getTime() + 60_000) })).toBeNull()

    const nextDueAt = new Date(Date.parse(created.dueAt) + 60_000).toISOString()
    expect(store.claimDelivery({ ...input, dueAt: nextDueAt })).toBeNull()
  })

  it('rolls back lease release when persisting backoff fails', () => {
    const now = new Date('2026-11-22T10:00:00.000Z')
    const task = store.createTask({
      title: 'Atomic retry',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt: '2026-11-22T11:00:00.000Z',
      reminderOffsets: [60]
    })
    const rule = task.reminders[0]!
    const input = {
      taskId: task.id,
      ruleId: rule.id,
      dueAt: task.dueAt,
      offsetMinutes: rule.offsetMinutes,
      scheduledFor: now.toISOString(),
      now
    }
    const claim = store.claimDelivery(input)!
    store.db.exec(`
      CREATE TRIGGER fail_retry_write BEFORE INSERT ON notification_delivery_failures
      BEGIN SELECT RAISE(ABORT, 'retry write failed'); END;
    `)
    expect(() => store.failDeliveryClaim(claim, 'OS error', now)).toThrow('retry write failed')
    expect(
      store.db.prepare('SELECT status, claim_token FROM notification_deliveries').get()
    ).toMatchObject({ status: 'claimed', claim_token: claim.claimToken })
    expect(store.getDeliveryFailure(claim.dedupeKey)).toBeNull()
    store.db.exec('DROP TRIGGER fail_retry_write')

    expect(store.failDeliveryClaim(claim, 'OS error', now)).toMatchObject({
      nextRetryAt: '2026-11-22T10:01:00.000Z'
    })
    expect(store.getDeliveryFailure(claim.dedupeKey)).toMatchObject({ attemptCount: 1 })
    expect(store.claimDelivery(input)).toBeNull()
    const retryAt = new Date('2026-11-22T10:01:00.000Z')
    const retry = store.claimDelivery({ ...input, now: retryAt })!
    expect(retry.previousAttempts).toBe(1)
    store.setTaskCompleted(task.id, true)
    expect(store.failDeliveryClaim(retry, 'after completion', retryAt)).toBeNull()
    expect(store.getDeliveryFailure(claim.dedupeKey)).toBeNull()
    expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
  })

  it('migrates legacy delivery rows as confirmed without replaying them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-delivery-migration-'))
    const dbPath = join(dir, 'workspace.sqlite')
    let workspace = new StudyNextStore(dbPath)
    try {
      const task = workspace.createTask({
        title: 'Legacy delivery',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: '2026-11-22T11:00:00.000Z',
        reminderOffsets: [60]
      })
      const rule = task.reminders[0]!
      const now = new Date('2026-11-22T10:00:00.000Z')
      const scheduledFor = now.toISOString()
      workspace.db.exec(`
        DROP INDEX idx_delivery_claimed;
        ALTER TABLE notification_deliveries DROP COLUMN status;
        ALTER TABLE notification_deliveries DROP COLUMN claim_token;
        ALTER TABLE notification_deliveries DROP COLUMN lease_expires_at;
        PRAGMA user_version = 1;
      `)
      workspace.db
        .prepare('INSERT INTO notification_deliveries VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          `${task.id}:${rule.id}:${task.dueAt}`,
          task.id,
          rule.id,
          task.dueAt,
          scheduledFor,
          scheduledFor
        )
      workspace.close()
      workspace = new StudyNextStore(dbPath)
      expect(workspace.hasDelivery(task.id, rule.id, task.dueAt)).toBe(true)
      expect(
        workspace.claimDelivery({
          taskId: task.id,
          ruleId: rule.id,
          dueAt: task.dueAt,
          offsetMinutes: rule.offsetMinutes,
          scheduledFor,
          now
        })
      ).toBeNull()
    } finally {
      if (workspace.db.isOpen) workspace.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('课程收藏与设置修改会写入数据库', () => {
    store.resetDemoData()
    const course = store.listCourses()[0]!
    expect(store.setCourseFavorite(course.id, true).favorite).toBe(true)
    const settings = store.updateSettings({
      theme: 'dark',
      notificationsEnabled: false,
      defaultReminderOffsets: [1440, 60]
    })
    expect(settings.theme).toBe('dark')
    expect(settings.notificationsEnabled).toBe(false)
    expect(store.getSettings().defaultReminderOffsets).toEqual([1440, 60])
  })

  it('关闭并重新打开数据库后任务与设置仍然存在', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-store-'))
    const file = join(dir, 'studynext.sqlite')
    const first = new StudyNextStore(file)
    try {
      first.updateSettings({ theme: 'light', calendarWeekStartsOn: 0, uiZoom: 0.85 })
      first.createTask({
        title: '重启后仍然存在的任务',
        description: '持久化验证',
        courseId: null,
        priority: 'low',
        kind: 'reading',
        dueAt: dueIn(30),
        reminderOffsets: [180]
      })
    } finally {
      first.close()
    }

    const second = new StudyNextStore(file)
    try {
      expect(second.listTasks()).toHaveLength(1)
      expect(second.listTasks().some((task) => task.title === '重启后仍然存在的任务')).toBe(true)
      expect(second.getSettings().theme).toBe('light')
      expect(second.getSettings().calendarWeekStartsOn).toBe(0)
      expect(second.getSettings().uiZoom).toBe(0.85)
    } finally {
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('从 v2 数据库迁移到 v3，新增任务字段与变更日志且保留旧任务', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-migrate-'))
    const file = join(dir, 'studynext.sqlite')
    const first = new StudyNextStore(file)
    let taskId = ''
    try {
      const task = first.createTask({
        title: '迁移前任务',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'other',
        dueAt: dueIn(24),
        reminderOffsets: [60]
      })
      taskId = task.id
    } finally {
      first.close()
    }

    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE IF EXISTS task_change_log')
    for (const column of [
      'completion_source',
      'source_updated_at',
      'source_url',
      'platform_status',
      'platform_status_kind',
      'submitted_at',
      'score',
      'full_score',
      'teacher_feedback',
      'attachments_json',
      'manual_fields_json',
      'field_sources_json'
    ]) {
      raw.exec(`ALTER TABLE tasks DROP COLUMN ${column}`)
    }
    raw.prepare("UPDATE app_meta SET value = '2' WHERE key = 'schema_version'").run()
    raw.close()

    const migrated = new StudyNextStore(file)
    try {
      const columns = (
        migrated.db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{ name: string }>
      ).map((column) => column.name)
      expect(columns).toEqual(
        expect.arrayContaining([
          'completion_source',
          'source_updated_at',
          'source_url',
          'platform_status',
          'platform_status_kind',
          'submitted_at',
          'score',
          'full_score',
          'teacher_feedback',
          'attachments_json',
          'manual_fields_json',
          'field_sources_json'
        ])
      )
      expect(migrated.getTask(taskId)?.title).toBe('迁移前任务')
      expect(migrated.getTask(taskId)?.sourceUrl).toBeNull()
      expect(migrated.getTask(taskId)?.platformStatusKind).toBe('unknown')
      expect(migrated.getTask(taskId)?.attachments).toEqual([])
      expect(migrated.listTaskHistory(taskId)).toEqual([])
      expect(migrated.getMeta('schema_version')).toBe('3')
    } finally {
      migrated.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('一键恢复演示数据会移除手工数据并重建 15 项任务', () => {
    store.createTask({
      title: '将被清理',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'other',
      dueAt: dueIn(12),
      reminderOffsets: []
    })
    expect(store.listTasks()).toHaveLength(1)
    store.resetDemoData()
    expect(store.listCourses()).toHaveLength(5)
    expect(store.listTasks()).toHaveLength(15)
    expect(store.listTasks().some((task) => task.title === '将被清理')).toBe(false)
  })

  it('增量导入按外部 ID 更新，保留手动字段并记录截止变化', () => {
    const first = store.upsertImportedTask(
      {
        title: '平台作业',
        description: '第一版',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt: dueIn(24),
        reminderOffsets: [60]
      },
      { externalId: 'homework-1', source: 'import' }
    )
    expect(first.action).toBe('created')

    const edited = store.updateTask(first.task.id, {
      title: '我改过的标题',
      description: first.task.description,
      courseId: first.task.courseId,
      priority: first.task.priority,
      kind: first.task.kind,
      dueAt: first.task.dueAt,
      reminderOffsets: [60]
    })
    expect(edited.manualFields).toContain('title')

    const second = store.upsertImportedTask(
      {
        title: '平台新标题',
        description: '第二版说明',
        courseId: null,
        priority: 'high',
        kind: 'homework',
        dueAt: dueIn(72),
        reminderOffsets: [60]
      },
      { externalId: 'homework-1', source: 'import', sourceUpdatedAt: dueIn(1) }
    )
    expect(second.action).toBe('updated')
    expect(second.task.title).toBe('我改过的标题')
    expect(second.task.description).toBe('第二版说明')
    expect(second.conflicts).toContain('title')
    expect(second.deadlineChanged).toBe(true)
    expect(store.listTaskHistory(first.task.id).length).toBeGreaterThan(1)

    store.setTaskCompleted(first.task.id, true)
    const third = store.upsertImportedTask(
      {
        title: '平台新标题',
        description: '第二版说明',
        courseId: null,
        priority: 'high',
        kind: 'homework',
        dueAt: dueIn(72),
        reminderOffsets: [60],
        status: 'todo'
      },
      { externalId: 'homework-1', source: 'import' }
    )
    expect(third.task.status).toBe('done')
    expect(third.task.completionSource).toBe('local')
    expect(third.conflicts).toContain('status')
  })

  it('旧数据库包含历史 questions 表和 ai_config 元数据时可无损打开', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-legacy-q-'))
    const file = join(dir, 'legacy.sqlite')
    const seeded = new StudyNextStore(file)
    seeded.resetDemoData()
    seeded.close()

    const rawDb = new DatabaseSync(file)
    try {
      rawDb.exec(`
        CREATE TABLE IF NOT EXISTS questions (
          id TEXT PRIMARY KEY,
          question TEXT NOT NULL,
          answer TEXT NOT NULL DEFAULT '',
          explanation TEXT NOT NULL DEFAULT '',
          course_id TEXT,
          tags_json TEXT NOT NULL DEFAULT '[]',
          source TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO questions (id, question, answer, explanation, course_id, tags_json, source, created_at, updated_at)
        VALUES ('legacy-q-1', '旧题目内容', '旧答案', '旧解析', NULL, '[]', 'manual', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z');
        INSERT OR REPLACE INTO app_meta (key, value) VALUES ('ai_config', '{"enabled":true}');
      `)
    } finally {
      rawDb.close()
    }

    const reopened = new StudyNextStore(file)
    try {
      expect(reopened.listTasks().length).toBeGreaterThan(0)
      expect(reopened.getMeta('ai_config')).toBe('{"enabled":true}')
      const row = reopened.db
        .prepare('SELECT question FROM questions WHERE id = ?')
        .get('legacy-q-1') as { question: string } | undefined
      expect(row?.question).toBe('旧题目内容')
    } finally {
      reopened.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
