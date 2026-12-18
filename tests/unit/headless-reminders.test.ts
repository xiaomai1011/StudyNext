import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runHeadlessReminderCheck } from '../../src/main/notifications/headless'
import { StudyNextStore } from '../../src/main/storage/store'
import type { PlatformStatusKind } from '../../src/shared/types'

const NOW = new Date('2026-11-22T10:00:00.000Z')
let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})

afterEach(() => {
  store.close()
})

function createTask(workspace = store, dueAt = '2026-11-22T10:30:00.000Z', offset = 60) {
  return workspace.createTask({
    title: '提交实验报告',
    description: '',
    courseId: null,
    priority: 'medium',
    kind: 'homework',
    dueAt,
    reminderOffsets: [offset]
  })
}

function createPlatformTask(
  platformStatusKind: PlatformStatusKind,
  externalId: string,
  workspace = store,
  dueAt = '2026-11-22T10:30:00.000Z',
  offset = 60
) {
  return workspace.upsertImportedTask(
    {
      title: '平台提交实验报告',
      description: '',
      courseId: null,
      priority: 'medium',
      kind: 'homework',
      dueAt,
      reminderOffsets: [offset]
    },
    { externalId, source: 'chaoxing', platformStatusKind }
  ).task
}

describe('headless reminder check', () => {
  it('claims and delivers a due reminder exactly once', async () => {
    const task = createTask()
    const notify = vi.fn(async () => undefined)
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      candidates: 1,
      delivered: 1,
      failed: 0
    })
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: task.id, taskTitle: task.title }),
      expect.objectContaining({ id: task.id })
    )
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      candidates: 0,
      delivered: 0
    })
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('backs off 1/5/15 minutes and stops after the fourth failure', async () => {
    const task = createTask()
    const key = `${task.id}:${task.reminders[0]!.id}:${task.dueAt}`
    const notify = vi.fn(async () => {
      throw new Error('通知不可用')
    })
    const steps = [
      ['2026-11-22T10:00:00.000Z', '2026-11-22T10:01:00.000Z'],
      ['2026-11-22T10:01:00.000Z', '2026-11-22T10:06:00.000Z'],
      ['2026-11-22T10:06:00.000Z', '2026-11-22T10:21:00.000Z'],
      ['2026-11-22T10:21:00.000Z', null]
    ] as const
    for (const [index, [nowIso, nextRetryAt]] of steps.entries()) {
      const result = await runHeadlessReminderCheck({ store, notify, now: new Date(nowIso) })
      expect(result).toMatchObject({
        failed: 1,
        retriesScheduled: nextRetryAt === null ? 0 : 1,
        retriesExhausted: nextRetryAt === null ? 1 : 0,
        nextReminderAt: nextRetryAt,
        errors: ['通知不可用']
      })
      expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
      expect(store.getDeliveryFailure(key)).toMatchObject({
        attemptCount: index + 1,
        nextRetryAt,
        lastError: '通知不可用'
      })
    }
  })

  it('does not schedule a retry past the reminder deadline', async () => {
    createTask(store, '2026-11-22T10:00:30.000Z', 5)
    const notify = vi.fn(async () => {
      throw new Error('通知不可用')
    })
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      failed: 1,
      retriesScheduled: 0,
      retriesExhausted: 1,
      nextReminderAt: null
    })
  })

  it('does not claim anything while notifications are disabled', async () => {
    createTask()
    store.updateSettings({ notificationsEnabled: false })
    const claim = vi.spyOn(store, 'claimDelivery')
    const notify = vi.fn(async () => undefined)
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      candidates: 0,
      delivered: 0
    })
    expect(claim).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
  })

  it('does not treat an old reminder outside the catch-up window as due', async () => {
    createTask(store, '2026-11-22T10:29:59.999Z')
    const notify = vi.fn(async () => undefined)
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      candidates: 0
    })
    expect(notify).not.toHaveBeenCalled()
  })

  it.each(['complete', 'reschedule'])(
    'rejects a candidate changed before claim: %s',
    async (edit) => {
      const task = createTask()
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
      const notify = vi.fn(async () => undefined)
      const result = await runHeadlessReminderCheck({ store, notify, now: NOW })
      expect(result).toMatchObject({ candidates: 1, delivered: 0 })
      expect(notify).not.toHaveBeenCalled()
      expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
    }
  )

  it.each(['pending_review', 'submitted', 'reviewed', 'done'] as const)(
    'skips %s platform homework that is still marked todo',
    async (kind) => {
      const task = createPlatformTask(kind, `hw-${kind}-due`)
      createPlatformTask(kind, `hw-${kind}-future`, store, '2026-11-22T12:00:00.000Z')
      expect(task.status).toBe('todo')
      const notify = vi.fn(async () => undefined)
      expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
        candidates: 0,
        delivered: 0,
        nextReminderAt: null
      })
      expect(notify).not.toHaveBeenCalled()
    }
  )

  it('still reminds for not_submitted platform homework', async () => {
    createPlatformTask('not_submitted', 'hw-not-submitted')
    const notify = vi.fn(async () => undefined)
    expect(await runHeadlessReminderCheck({ store, notify, now: NOW })).toMatchObject({
      candidates: 1,
      delivered: 1
    })
    expect(notify).toHaveBeenCalledOnce()
  })

  it('rejects a platform task that becomes pending_review before claim', async () => {
    const task = createPlatformTask('not_submitted', 'hw-race')
    const claim = store.claimDelivery.bind(store)
    vi.spyOn(store, 'claimDelivery').mockImplementationOnce((input) => {
      store.upsertImportedTask(
        {
          title: task.title,
          description: task.description,
          courseId: task.courseId,
          priority: task.priority,
          kind: task.kind,
          dueAt: task.dueAt,
          reminderOffsets: [60]
        },
        { externalId: 'hw-race', source: 'chaoxing', platformStatusKind: 'pending_review' }
      )
      return claim(input)
    })
    const notify = vi.fn(async () => undefined)
    const result = await runHeadlessReminderCheck({ store, notify, now: NOW })
    expect(result).toMatchObject({ candidates: 1, delivered: 0 })
    expect(notify).not.toHaveBeenCalled()
    expect(store.db.prepare('SELECT * FROM notification_deliveries').all()).toHaveLength(0)
  })

  it('blocks a second worker until lease expiry, then recovers outside the catch-up window', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-lease-'))
    const dbPath = join(dir, 'workspace.sqlite')
    const first = new StudyNextStore(dbPath)
    const second = new StudyNextStore(dbPath)
    try {
      const task = createTask(first)
      const rule = task.reminders[0]!
      const expiredAt = new Date('2026-11-22T10:01:00.000Z')
      const claim = first.claimDelivery({
        taskId: task.id,
        ruleId: rule.id,
        dueAt: task.dueAt,
        offsetMinutes: rule.offsetMinutes,
        scheduledFor: '2026-11-22T09:30:00.000Z',
        now: NOW
      })!
      expect(claim).not.toBeNull()
      const notify = vi.fn(async () => undefined)
      const active = await runHeadlessReminderCheck({
        store: second,
        notify,
        now: NOW
      })
      expect(active).toMatchObject({ delivered: 0, nextReminderAt: expiredAt.toISOString() })
      expect(notify).not.toHaveBeenCalled()
      expect(second.hasDelivery(task.id, rule.id, task.dueAt)).toBe(false)
      first.close()

      const recovered = await runHeadlessReminderCheck({
        store: second,
        notify,
        now: expiredAt,
        catchUpWindowMs: 0
      })
      expect(recovered).toMatchObject({ delivered: 1, nextReminderAt: null })
      expect(notify).toHaveBeenCalledTimes(1)
      expect(second.db.prepare('SELECT * FROM notification_deliveries').get()).toMatchObject({
        status: 'delivered',
        claim_token: null,
        lease_expires_at: null,
        delivered_at: expiredAt.toISOString()
      })
      expect(second.failDeliveryClaim(claim, 'old worker', expiredAt)).toBeNull()
      expect(second.getDeliveryFailure(claim.dedupeKey)).toBeNull()
    } finally {
      if (first.db.isOpen) first.close()
      second.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
