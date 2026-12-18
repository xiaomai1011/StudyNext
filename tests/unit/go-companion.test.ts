import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import {
  buildCompanionReminderArguments,
  resolveCompanionReminderExecutable
} from '../../src/main/notifications/companion'
import { SystemReminderService } from '../../src/main/notifications/system-reminder'
import { StudyNextStore } from '../../src/main/storage/store'
import { WorkspaceManager } from '../../src/main/storage/workspaces'
import type { PlatformStatusKind } from '../../src/shared/types'

const NOW = '2026-11-22T10:00:00.000Z'
const NEXT = '2026-11-22T11:00:00.000Z'
const TRIGGER = '2026-11-22T11:00:02.000Z'
const SID = 'S-1-5-21-111-222-333-1001'
const TASK_NAME = 'StudyNext-DDL-companion-test'
const tempDirs: string[] = []

function tempDir() {
  const root = mkdtempSync(join(tmpdir(), 'studynext 伴侣-'))
  tempDirs.push(root)
  return root
}

afterEach(() => {
  for (const root of tempDirs.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Go reminder companion integration', () => {
  it('resolves regular executables at the packaged and development locations', () => {
    const repoRoot = tempDir()
    const resourcesPath = join(repoRoot, 'resources')
    const dev = join(repoRoot, 'companion', 'reminder-go', 'dist', 'studynext-reminder.exe')
    const packaged = join(resourcesPath, 'companion', 'studynext-reminder.exe')
    expect(resolveCompanionReminderExecutable({ packaged: false, repoRoot })).toBeNull()
    mkdirSync(packaged, { recursive: true })
    expect(resolveCompanionReminderExecutable({ packaged: true, resourcesPath })).toBeNull()
    rmSync(packaged, { recursive: true })
    mkdirSync(dirname(dev), { recursive: true })
    writeFileSync(dev, '')
    writeFileSync(packaged, '')
    expect(resolveCompanionReminderExecutable({ packaged: false, repoRoot })).toBe(dev)
    expect(resolveCompanionReminderExecutable({ packaged: true, resourcesPath })).toBe(packaged)
  })

  it('quotes Windows command arguments including trailing backslashes and literal quotes', () => {
    expect(
      buildCompanionReminderArguments({ dataDir: 'D:\\学习 数据\\', taskName: TASK_NAME })
    ).toBe(
      `--check-reminders --data-dir "D:\\学习 数据\\\\" --task-name "${TASK_NAME}" --app-id "com.studynext.desktop"`
    )
    expect(
      buildCompanionReminderArguments({
        dataDir: 'D:\\Data',
        taskName: 'Task "custom"',
        appId: 'com.example.StudyNext',
        iconPath: 'file:///D:/Task%20Icons/icon.png'
      })
    ).toBe(
      '--check-reminders --data-dir "D:\\Data" --task-name "Task \\"custom\\"" --app-id "com.example.StudyNext" --icon-path "file:///D:/Task%20Icons/icon.png"'
    )
  })

  it('replaces an Electron action and repairs mismatched companion arguments at the same time', async () => {
    const dataDir = tempDir()
    const executablePath = join(dataDir, 'StudyNext.exe')
    const companionExecutablePath = join(
      dataDir,
      'resources',
      'companion',
      'studynext-reminder.exe'
    )
    const argumentsText = buildCompanionReminderArguments({ dataDir, taskName: TASK_NAME })
    let action = { execute: executablePath, arguments: '--check-reminders' }
    const run = vi.fn(async (script: string) => {
      if (script.includes('Register-ScheduledTask')) {
        expect(script).toContain(`$exe='${companionExecutablePath}'`)
        expect(script).toContain(
          `New-ScheduledTaskAction -Execute $exe -Argument '${argumentsText}'`
        )
        action = { execute: companionExecutablePath, arguments: argumentsText }
      }
      return {
        stdout: JSON.stringify({ exists: true, ...action, principalSid: SID, nextRunAt: TRIGGER }),
        stderr: ''
      }
    })
    const service = new SystemReminderService({
      dataDir,
      executablePath,
      companionExecutablePath,
      taskName: TASK_NAME,
      sid: SID,
      platform: 'win32',
      packaged: true,
      executor: { run },
      now: () => new Date(NOW)
    })
    expect(await service.refreshStatus()).toMatchObject({ needsReregister: true })
    expect(await service.syncNextTrigger({ enabled: true, nextRunAt: NEXT })).toMatchObject({
      engine: 'go-companion',
      registered: true,
      needsReregister: false,
      executablePath: companionExecutablePath,
      nextRunAt: TRIGGER
    })
    action.arguments = argumentsText.replace('--data-dir', '--old-data-dir')
    expect(await service.refreshStatus()).toMatchObject({ needsReregister: true })
    await service.syncNextTrigger({ enabled: true, nextRunAt: NEXT })
    await service.syncNextTrigger({ enabled: true, nextRunAt: NEXT })
    expect(
      run.mock.calls.filter(([script]) => script.includes('Register-ScheduledTask'))
    ).toHaveLength(2)
  })

  it('replaces the companion action with Electron when the packaged binary is missing', async () => {
    const dataDir = tempDir()
    const executablePath = join(dataDir, 'StudyNext.exe')
    const resourcesPath = join(dataDir, 'resources')
    const run = vi.fn(async (script: string) => {
      const register = script.includes('Register-ScheduledTask')
      if (register) {
        expect(script).toContain(`$exe='${executablePath}'`)
        expect(script).toContain(
          "New-ScheduledTaskAction -Execute $exe -Argument '--check-reminders'"
        )
      }
      return {
        stdout: JSON.stringify({
          exists: true,
          execute: register
            ? executablePath
            : join(resourcesPath, 'companion', 'studynext-reminder.exe'),
          arguments: register
            ? '--check-reminders'
            : buildCompanionReminderArguments({ dataDir, taskName: TASK_NAME }),
          principalSid: SID,
          nextRunAt: TRIGGER
        }),
        stderr: ''
      }
    })
    const service = new SystemReminderService({
      dataDir,
      executablePath,
      companionExecutablePath: resolveCompanionReminderExecutable({
        packaged: true,
        resourcesPath
      }),
      taskName: TASK_NAME,
      sid: SID,
      platform: 'win32',
      packaged: true,
      executor: { run },
      now: () => new Date(NOW)
    })
    expect(await service.syncNextTrigger({ enabled: true, nextRunAt: NEXT })).toMatchObject({
      engine: 'electron',
      registered: true,
      needsReregister: false,
      executablePath
    })
  })
})

const binary = resolveCompanionReminderExecutable({ packaged: false })

describe.skipIf(process.platform !== 'win32' || !binary)(
  'compiled Windows reminder companion',
  () => {
    function check(dataDir: string, ...extra: string[]) {
      if (!binary) throw new Error('Run npm run build:companion before testing the executable')
      // The installed binary and its fixture share the same writable volume.
      const executable = join(dataDir, 'studynext-reminder.exe')
      if (!existsSync(executable)) copyFileSync(binary, executable)
      const args = [
        '--check',
        '--data-dir',
        dataDir,
        '--now',
        NOW,
        '--dry-run',
        '--skip-reschedule',
        '--skip-live-check',
        '--json',
        ...extra
      ]
      const stdout = execFileSync(executable, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 10_000
      })
      return JSON.parse(stdout) as {
        engine: string
        elapsedMs: number
        candidates: number
        delivered: number
        failed: number
        nextReminderAt: string | null
        skippedLiveApp: boolean
        readOnly: boolean
        errors: string[]
      }
    }

    function task(store: StudyNextStore, dueAt: string) {
      return store.createTask({
        title: '提交实验报告',
        description: '',
        courseId: null,
        priority: 'medium',
        kind: 'homework',
        dueAt,
        reminderOffsets: [60]
      })
    }

    function platformTask(
      store: StudyNextStore,
      dueAt: string,
      platformStatusKind: PlatformStatusKind,
      externalId: string
    ) {
      return store.upsertImportedTask(
        {
          title: '平台作业',
          description: '',
          courseId: null,
          priority: 'medium',
          kind: 'homework',
          dueAt,
          reminderOffsets: [60]
        },
        { externalId, source: 'chaoxing', platformStatusKind }
      ).task
    }

    it('returns JSON via redirected GUI stdout, then commits and dedupes in the live SQLite fixture', () => {
      const dir = tempDir()
      const store = new StudyNextStore(join(dir, 'workspaces', 'local.sqlite'))
      try {
        store.clearDemoData()
        const due = task(store, '2026-11-22T10:30:00.000Z')
        const rule = due.reminders[0]!
        task(store, '2026-11-22T12:00:00.000Z')
        task(store, UNKNOWN_DUE_AT)
        const state = join(dir, 'notification-system.json')
        const original = { version: 1, custom: { retain: '测试' }, scheduledFor: TRIGGER }
        writeFileSync(state, JSON.stringify(original))

        const preview = check(dir)
        expect(preview).toMatchObject({
          engine: 'go-companion',
          candidates: 1,
          delivered: 0,
          failed: 0,
          nextReminderAt: NEXT,
          readOnly: false,
          skippedLiveApp: false,
          errors: []
        })
        expect(preview.elapsedMs).toBeGreaterThanOrEqual(0)
        expect(store.hasDelivery(due.id, rule.id, due.dueAt)).toBe(false)
        expect(JSON.parse(readFileSync(state, 'utf8'))).toEqual(original)

        expect(check(dir, '--commit-dry-run')).toMatchObject({
          candidates: 1,
          delivered: 1,
          nextReminderAt: NEXT
        })
        expect(store.hasDelivery(due.id, rule.id, due.dueAt)).toBe(true)
        expect(JSON.parse(readFileSync(state, 'utf8'))).toMatchObject({
          ...original,
          lastCheckAt: NOW,
          lastDeliveryAt: NOW,
          lastDeliveryError: null
        })
        expect(check(dir, '--commit-dry-run')).toMatchObject({
          candidates: 0,
          delivered: 0,
          nextReminderAt: NEXT
        })
      } finally {
        store.close()
      }
    })

    it('skips settled platform tasks and keeps unsubmitted ones', () => {
      const dir = tempDir()
      const store = new StudyNextStore(join(dir, 'workspaces', 'local.sqlite'))
      try {
        store.clearDemoData()
        const pending = platformTask(
          store,
          '2026-11-22T10:30:00.000Z',
          'pending_review',
          'hw-pending'
        )
        const submitted = platformTask(
          store,
          '2026-11-22T10:30:00.000Z',
          'submitted',
          'hw-submitted'
        )
        platformTask(store, '2026-11-22T11:15:00.000Z', 'reviewed', 'hw-reviewed')
        platformTask(store, '2026-11-22T11:30:00.000Z', 'done', 'hw-done')
        const active = platformTask(store, '2026-11-22T10:30:00.000Z', 'not_submitted', 'hw-active')
        platformTask(store, '2026-11-22T12:00:00.000Z', 'not_submitted', 'hw-future')
        expect(pending.status).toBe('todo')
        expect(submitted.status).toBe('todo')

        expect(check(dir)).toMatchObject({
          engine: 'go-companion',
          candidates: 1,
          delivered: 0,
          failed: 0,
          nextReminderAt: NEXT,
          errors: []
        })
        expect(check(dir, '--commit-dry-run')).toMatchObject({
          candidates: 1,
          delivered: 1,
          nextReminderAt: NEXT
        })
        const rule = active.reminders[0]!
        expect(store.hasDelivery(active.id, rule.id, active.dueAt)).toBe(true)
        expect(store.hasDelivery(pending.id, pending.reminders[0]!.id, pending.dueAt)).toBe(false)
        expect(check(dir, '--commit-dry-run')).toMatchObject({
          candidates: 0,
          delivered: 0,
          nextReminderAt: NEXT
        })
      } finally {
        store.close()
      }
    })

    it('merges the persisted retry time with the next normal reminder and clears a successful retry', () => {
      const dir = tempDir()
      const store = new StudyNextStore(join(dir, 'workspaces', 'local.sqlite'))
      try {
        store.clearDemoData()
        const due = task(store, '2026-11-22T10:10:00.000Z')
        const rule = due.reminders[0]!
        task(store, '2026-11-22T12:00:00.000Z')
        const dedupeKey = `${due.id}:${rule.id}:${due.dueAt}`
        const nextRetryAt = '2026-11-22T10:01:00.000Z'
        store.recordDeliveryFailure({
          dedupeKey,
          taskId: due.id,
          ruleId: rule.id,
          dueAt: due.dueAt,
          scheduledFor: '2026-11-22T09:10:00.000Z',
          error: '通知创建失败',
          at: NOW,
          nextRetryAt
        })
        expect(check(dir)).toMatchObject({ candidates: 0, nextReminderAt: nextRetryAt })
        expect(check(dir, '--commit-dry-run', '--now', nextRetryAt)).toMatchObject({
          candidates: 1,
          delivered: 1,
          nextReminderAt: NEXT
        })
        expect(store.getDeliveryFailure(dedupeKey)).toBeNull()
      } finally {
        store.close()
      }
    })

    it.each(['unattributed legacy', 'registered historical'] as const)(
      'skips the %s database without touching the database or state',
      (kind) => {
        const dir = tempDir()
        const path = join(dir, 'studynext.sqlite')
        const store = new StudyNextStore(path)
        store.clearDemoData()
        task(store, '2026-11-22T10:30:00.000Z')
        store.close()
        let selectedPath = path
        if (kind === 'registered historical') {
          const workspaces = new WorkspaceManager(dir)
          const historical = workspaces.createLegacyReadonlyWorkspace(path)
          workspaces.setActive(historical.id)
          selectedPath = historical.filePath
        }
        const before = readFileSync(selectedPath)
        expect(check(dir, '--commit-dry-run')).toMatchObject({
          readOnly: true,
          candidates: 0,
          delivered: 0,
          nextReminderAt: null,
          errors: []
        })
        expect(readFileSync(selectedPath)).toEqual(before)
        expect(() => readFileSync(join(dir, 'notification-system.json'))).toThrow(/ENOENT/)
      }
    )
  }
)
