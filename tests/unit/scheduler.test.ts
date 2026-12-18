import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ReminderScheduler,
  findDueReminderCandidates,
  findNextReminderAt,
  formatReminderOffset
} from '../../src/main/notifications/scheduler'
import { StudyNextStore } from '../../src/main/storage/store'
import type { PlatformStatusKind } from '../../src/shared/types'

let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})

afterEach(() => {
  store.close()
  vi.useRealTimers()
})

function createTask(dueOffsetMinutes: number, offsetMinutes: number, workspace = store) {
  const dueAt = new Date(Date.now() + dueOffsetMinutes * 60_000).toISOString()
  return workspace.createTask({
    title: '提醒测试任务',
    description: '',
    courseId: null,
    priority: 'high',
    kind: 'homework',
    dueAt,
    reminderOffsets: [offsetMinutes]
  })
}

function createPlatformTask(
  platformStatusKind: PlatformStatusKind,
  dueOffsetMinutes: number,
  offsetMinutes: number,
  externalId: string
) {
  const dueAt = new Date(Date.now() + dueOffsetMinutes * 60_000).toISOString()
  return store.upsertImportedTask(
    {
      title: '平台提醒测试任务',
      description: '',
      courseId: null,
      priority: 'high',
      kind: 'homework',
      dueAt,
      reminderOffsets: [offsetMinutes]
    },
    { externalId, source: 'chaoxing', platformStatusKind }
  ).task
}

function deferNotification() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function openLockFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-scheduler-lock-'))
  const path = join(dir, 'workspace.sqlite')
  const workspace = new StudyNextStore(path)
  const writer = new DatabaseSync(path)
  return {
    workspace,
    writer,
    close() {
      writer.close()
      workspace.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('DDL 提醒调度', () => {
  it.each(['start', 'refresh', 'handleSystemResume'] as const)(
    'recovers from a real writer lock during %s',
    (wake) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
      const fixture = openLockFixture()
      const { workspace, writer } = fixture
      workspace.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
      const task = createTask(wake === 'start' ? 55 : 61, 60, workspace)
      const rule = task.reminders[0]!
      const notify = vi.fn()
      const fail = vi.spyOn(workspace, 'failDeliveryClaim')
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const scheduler = new ReminderScheduler({ store: workspace, notify, tickMs: 120_000 })
      try {
        if (wake !== 'start') {
          expect(scheduler.start()).toBe(0)
          vi.setSystemTime(Date.now() + (wake === 'refresh' ? 1 : 6) * 60_000)
        }
        writer.exec('BEGIN IMMEDIATE')
        expect(() => scheduler[wake]()).not.toThrow()
        scheduler.handleSystemResume()
        scheduler.refresh()
        expect(vi.getTimerCount()).toBe(2)
        expect(notify).not.toHaveBeenCalled()
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]?.[1]).toMatchObject({ errcode: 5 })
        writer.exec('ROLLBACK')
        vi.advanceTimersByTime(500)
        expect(notify).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ taskId: task.id }),
          expect.any(AbortSignal)
        )
        expect(workspace.hasDelivery(task.id, rule.id, task.dueAt)).toBe(true)
        expect(scheduler.getStartupCatchUpCount()).toBe(wake === 'start' ? 1 : 0)
        expect(fail).not.toHaveBeenCalled()
        expect(workspace.db.prepare('PRAGMA busy_timeout').get()?.timeout).toBe(5000)
      } finally {
        scheduler.stop()
        warn.mockRestore()
        fixture.close()
      }
    }
  )

  it.each(['confirm', 'fail'] as const)(
    'retries a locked %s write on the same claim without notifying twice',
    async (outcome) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
      const fixture = openLockFixture()
      const { workspace, writer } = fixture
      const task = createTask(60, 60, workspace)
      const rule = task.reminders[0]!
      const key = `${task.id}:${rule.id}:${task.dueAt}`
      const pending = deferNotification()
      const notify = vi.fn(() => pending.promise)
      const settled = vi.fn()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const scheduler = new ReminderScheduler({
        store: workspace,
        notify,
        onSchedulerSettled: settled
      })
      try {
        scheduler.start()
        writer.exec('BEGIN IMMEDIATE')
        if (outcome === 'confirm') pending.resolve()
        else pending.reject(new Error('OS failed'))
        await vi.advanceTimersByTimeAsync(0)
        expect(warn).toHaveBeenCalledOnce()
        expect(settled).not.toHaveBeenCalled()
        expect(workspace.getDeliveryFailure(key)).toBeNull()
        writer.exec('ROLLBACK')
        await vi.advanceTimersByTimeAsync(500)
        expect(settled).toHaveBeenCalledOnce()
        expect(notify).toHaveBeenCalledOnce()
        expect(workspace.hasDelivery(task.id, rule.id, task.dueAt)).toBe(outcome === 'confirm')
        expect(workspace.getDeliveryFailure(key)?.attemptCount ?? 0).toBe(
          outcome === 'fail' ? 1 : 0
        )
      } finally {
        scheduler.stop()
        warn.mockRestore()
        fixture.close()
      }
    }
  )

  it('cancels the pending lock retry on stop', () => {
    vi.useFakeTimers()
    const fixture = openLockFixture()
    const { workspace, writer } = fixture
    createTask(60, 60, workspace)
    const notify = vi.fn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const scheduler = new ReminderScheduler({ store: workspace, notify })
    try {
      writer.exec('BEGIN IMMEDIATE')
      expect(scheduler.start()).toBe(0)
      expect(vi.getTimerCount()).toBe(2)
      scheduler.stop()
      writer.exec('ROLLBACK')
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(1000)
      expect(notify).not.toHaveBeenCalled()
    } finally {
      scheduler.stop()
      warn.mockRestore()
      fixture.close()
    }
  })

  it('continues ticking after an unexpected non-startup error', () => {
    vi.useFakeTimers()
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify, tickMs: 500 })
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      scheduler.start()
      createTask(60, 60)
      vi.spyOn(store, 'getSettings').mockImplementationOnce(() => {
        throw new Error('unexpected')
      })
      expect(() => vi.advanceTimersByTime(500)).not.toThrow()
      expect(log).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(500)
      expect(notify).toHaveBeenCalledOnce()
    } finally {
      scheduler.stop()
      log.mockRestore()
    }
  })
  it('在提前时间点生成候选，已完成任务不再提醒', () => {
    const now = new Date('2026-11-11T12:00:00+08:00')
    const task = {
      ...createTask(60, 60),
      dueAt: new Date(now.getTime() + 60 * 60_000).toISOString(),
      status: 'todo' as const
    }
    const candidates = findDueReminderCandidates([task], now, {
      catchUp: false,
      catchUpWindowMs: 10 * 60_000,
      lateWindowMs: 2 * 60_000
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]?.scheduledFor).toBe(now.toISOString())

    const done = { ...task, status: 'done' as const }
    expect(
      findDueReminderCandidates([done], now, {
        catchUp: false,
        catchUpWindowMs: 10 * 60_000,
        lateWindowMs: 2 * 60_000
      })
    ).toHaveLength(0)
  })

  it('超过补发窗口的旧提醒不会突然弹出', () => {
    const task = createTask(120, 60)
    const late = new Date(new Date(task.dueAt).getTime() - 30 * 60_000)
    expect(
      findDueReminderCandidates([task], late, {
        catchUp: false,
        catchUpWindowMs: 10 * 60_000,
        lateWindowMs: 2 * 60_000
      })
    ).toHaveLength(0)
  })

  it('返回下一个未来提醒时间', () => {
    const task = createTask(240, 60)
    const next = findNextReminderAt([task])
    expect(next).toBe(new Date(new Date(task.dueAt).getTime() - 60 * 60_000).toISOString())
    expect(findNextReminderAt([{ ...task, status: 'done' }])).toBeNull()
  })

  it('应用启动时只补发一次，到期提醒不会重复投递', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-11T12:00:00+08:00'))
    store.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
    createTask(60, 60)
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify, catchUpWindowMs: 10 * 60_000 })
    expect(scheduler.start()).toBe(1)
    expect(notify).toHaveBeenCalledTimes(1)
    scheduler.stop()

    const restarted = new ReminderScheduler({ store, notify, catchUpWindowMs: 10 * 60_000 })
    expect(restarted.start()).toBe(0)
    expect(notify).toHaveBeenCalledTimes(1)
    restarted.stop()
  })

  it('reuses supplied tasks when computing the next reminder', () => {
    const task = createTask(120, 60)
    const tasks = store.listTasks()
    const list = vi.spyOn(store, 'listTasks')
    const scheduler = new ReminderScheduler({ store, notify: vi.fn() })
    expect(scheduler.getNextReminderAt(tasks)).toBe(findNextReminderAt([task]))
    expect(list).not.toHaveBeenCalled()
    expect(scheduler.getNextReminderAt()).toBe(findNextReminderAt([task]))
    expect(list).toHaveBeenCalledOnce()
  })

  it('catches up after resume within the window without replaying delivered or leased reminders', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    store.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
    createTask(60, 60)
    createTask(54, 65) // Already 11 minutes late even before sleep.
    const missed = createTask(61, 60)
    const leased = createTask(61, 60)
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify })
    try {
      scheduler.handleSystemResume()
      expect(notify).not.toHaveBeenCalled()
      expect(scheduler.start()).toBe(1)
      notify.mockClear()
      vi.setSystemTime(new Date('2026-11-22T10:06:00.000Z'))
      const rule = leased.reminders[0]!
      expect(
        store.claimDelivery({
          taskId: leased.id,
          ruleId: rule.id,
          dueAt: leased.dueAt,
          offsetMinutes: rule.offsetMinutes,
          scheduledFor: '2026-11-22T10:01:00.000Z',
          now: new Date()
        })
      ).not.toBeNull()
      scheduler.handleSystemResume()
      scheduler.handleSystemResume()
      expect(notify).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ taskId: missed.id }),
        expect.any(AbortSignal)
      )
      expect(scheduler.getStartupCatchUpCount()).toBe(1)
    } finally {
      scheduler.stop()
    }
  })

  it.each([
    { notificationsEnabled: false, catchUpMissedReminders: true },
    { notificationsEnabled: true, catchUpMissedReminders: false }
  ])('skips resume catch-up with %j', (settings) => {
    vi.useFakeTimers()
    store.updateSettings(settings)
    createTask(61, 60)
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify })
    try {
      expect(scheduler.start()).toBe(0)
      vi.setSystemTime(Date.now() + 60_000)
      scheduler.handleSystemResume()
      expect(notify).not.toHaveBeenCalled()
    } finally {
      scheduler.stop()
    }
  })

  it('通知失败时记录持久化重试，下一次 tick 成功后清除', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-11T12:00:00+08:00'))
    createTask(60, 60)
    const notify = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('系统通知不可用')
      })
      .mockImplementation(() => undefined)
    const onSchedulerSettled = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify, onSchedulerSettled })
    expect(scheduler.start()).toBe(0)
    expect(onSchedulerSettled).toHaveBeenCalledTimes(1)
    const task = store.listTasks().find((item) => item.title === '提醒测试任务')!
    const rule = task.reminders[0]!
    const key = `${task.id}:${rule.id}:${task.dueAt}`
    expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(false)
    expect(store.getDeliveryFailure(key)).toMatchObject({
      attemptCount: 1,
      lastError: '系统通知不可用',
      nextRetryAt: '2026-11-11T04:01:00.000Z'
    })
    expect(scheduler.getNextReminderAt()).toBe('2026-11-11T04:01:00.000Z')

    vi.advanceTimersByTime(60_000)
    expect(notify).toHaveBeenCalledTimes(2)
    expect(store.getDeliveryFailure(key)).toBeNull()
    expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(true)
    expect(onSchedulerSettled).toHaveBeenCalledTimes(2)
    scheduler.stop()
  })

  it.each(['complete', 'reschedule'])('rejects a candidate changed before claim: %s', (edit) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    const task = createTask(60, 60)
    const claim = store.claimDelivery.bind(store)
    vi.spyOn(store, 'claimDelivery').mockImplementationOnce((input) => {
      if (edit === 'complete') store.setTaskCompleted(task.id, true)
      else {
        store.updateTask(task.id, {
          ...task,
          reminderOffsets: [60],
          dueAt: '2026-11-22T12:00:00.000Z'
        })
      }
      return claim(input)
    })
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify })
    try {
      expect(scheduler.start()).toBe(0)
      expect(notify).not.toHaveBeenCalled()
      expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
    } finally {
      scheduler.stop()
    }
  })

  it('waits for async OS failure, prevents overlap, then persists backoff and signals settlement', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    const task = createTask(60, 60)
    const rule = task.reminders[0]!
    const pending = deferNotification()
    const notify = vi.fn(() => pending.promise)
    const onSchedulerSettled = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify, onSchedulerSettled })
    try {
      expect(scheduler.start()).toBe(0)
      scheduler.refresh()
      expect(notify).toHaveBeenCalledTimes(1)
      expect(onSchedulerSettled).not.toHaveBeenCalled()
      expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(false)
      pending.reject(new Error('OS failed'))
      await vi.advanceTimersByTimeAsync(0)
      expect(onSchedulerSettled).toHaveBeenCalledTimes(1)
      expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
      expect(store.getDeliveryFailure(`${task.id}:${rule.id}:${task.dueAt}`)).toMatchObject({
        attemptCount: 1,
        nextRetryAt: '2026-11-22T10:01:00.000Z',
        lastError: 'OS failed'
      })
    } finally {
      scheduler.stop()
    }
  })

  it('confirms async success even when the in-app broadcast throws', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    const task = createTask(60, 60)
    const rule = task.reminders[0]!
    const notify = vi.fn(async () => undefined)
    const scheduler = new ReminderScheduler({
      store,
      notify,
      onSchedulerEvent: () => {
        throw new Error('renderer gone')
      }
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(scheduler.start()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(scheduler.getStartupCatchUpCount()).toBe(1)
      expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(true)
      expect(store.latestDeliveryError()).toBeNull()
      expect(notify).toHaveBeenCalledTimes(1)
    } finally {
      scheduler.stop()
      warn.mockRestore()
    }
  })

  it('stop ignores a pending acknowledgment and leaves the lease recoverable by another scheduler', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    const task = createTask(60, 60)
    const rule = task.reminders[0]!
    const pending = deferNotification()
    const settled = vi.fn()
    const notifyPending = vi.fn((_event: unknown, signal: AbortSignal) => {
      expect(signal.aborted).toBe(false)
      return pending.promise
    })
    const scheduler = new ReminderScheduler({
      store,
      notify: notifyPending,
      onSchedulerSettled: settled
    })
    scheduler.start()
    scheduler.stop()
    expect(notifyPending.mock.calls[0]?.[1].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    pending.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).not.toHaveBeenCalled()
    expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(false)
    const notify = vi.fn()
    const recovery = new ReminderScheduler({
      store,
      notify,
      catchUpWindowMs: 0,
      lateWindowMs: 0
    })
    try {
      expect(recovery.start()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(notify).toHaveBeenCalledTimes(1)
      expect(store.hasDelivery(task.id, rule.id, task.dueAt)).toBe(true)
    } finally {
      recovery.stop()
    }
  })

  it.each(['submitted', 'pending_review', 'reviewed', 'done'] as const)(
    '平台状态 %s 的待办任务不会触发提醒或占用下一次提醒时间',
    (kind) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
      store.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
      const dueNow = createPlatformTask(kind, 60, 60, `platform-due-${kind}`)
      const future = createPlatformTask(kind, 120, 60, `platform-future-${kind}`)
      expect(dueNow.status).toBe('todo')
      expect(dueNow.platformStatusKind).toBe(kind)
      const now = new Date()
      expect(
        findDueReminderCandidates([dueNow, future], now, {
          catchUp: true,
          catchUpWindowMs: 10 * 60_000,
          lateWindowMs: 2 * 60_000
        })
      ).toHaveLength(0)
      expect(findNextReminderAt([dueNow, future], now)).toBeNull()
      const notify = vi.fn()
      const scheduler = new ReminderScheduler({ store, notify })
      try {
        expect(scheduler.start()).toBe(0)
        expect(notify).not.toHaveBeenCalled()
        expect(scheduler.getNextReminderAt()).toBeNull()
      } finally {
        scheduler.stop()
      }
    }
  )

  it.each(['submitted', 'pending_review', 'reviewed', 'done'] as const)(
    '平台状态 %s 不会恢复旧的投递重试',
    (kind) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
      store.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
      const task = createPlatformTask(kind, 60, 60, `platform-retry-${kind}`)
      const rule = task.reminders[0]!
      const key = `${task.id}:${rule.id}:${task.dueAt}`
      store.recordDeliveryFailure({
        dedupeKey: key,
        taskId: task.id,
        ruleId: rule.id,
        dueAt: task.dueAt,
        scheduledFor: '2026-11-22T10:00:00.000Z',
        error: '旧通知失败',
        at: '2026-11-22T09:59:00.000Z',
        nextRetryAt: '2026-11-22T10:00:00.000Z'
      })
      const notify = vi.fn()
      const scheduler = new ReminderScheduler({ store, notify })
      try {
        expect(scheduler.start()).toBe(0)
        expect(notify).not.toHaveBeenCalled()
        expect(store.getDeliveryFailure(key)?.nextRetryAt).toBeNull()
        expect(scheduler.getNextReminderAt()).toBeNull()
      } finally {
        scheduler.stop()
      }
    }
  )

  it.each(['not_submitted', 'unknown'] as const)('平台状态 %s 仍正常生成提醒', (kind) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-22T10:00:00.000Z'))
    store.updateSettings({ notificationsEnabled: true, catchUpMissedReminders: true })
    const due = createPlatformTask(kind, 60, 60, `active-due-${kind}`)
    const future = createPlatformTask(kind, 120, 60, `active-future-${kind}`)
    const now = new Date()
    expect(
      findDueReminderCandidates([due, future], now, {
        catchUp: true,
        catchUpWindowMs: 10 * 60_000,
        lateWindowMs: 2 * 60_000
      })
    ).toHaveLength(1)
    const next = new Date(Date.parse(future.dueAt) - 60 * 60_000).toISOString()
    expect(findNextReminderAt([due, future], now)).toBe(next)
    const notify = vi.fn()
    const scheduler = new ReminderScheduler({ store, notify })
    try {
      expect(scheduler.start()).toBe(1)
      expect(notify).toHaveBeenCalledOnce()
      expect(scheduler.getNextReminderAt()).toBe(next)
    } finally {
      scheduler.stop()
    }
  })

  it('提醒文案覆盖预设与自定义时长', () => {
    expect(formatReminderOffset(4320)).toBe('提前 3 天')
    expect(formatReminderOffset(1440)).toBe('提前 1 天')
    expect(formatReminderOffset(180)).toBe('提前 3 小时')
    expect(formatReminderOffset(90)).toBe('提前 90 分钟')
  })
})
