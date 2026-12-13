import { REMINDER_PRESETS } from '@shared/constants'
import { isDueAtUnknown } from '@shared/domain'
import type { ReminderFiredEvent, Task } from '@shared/types'
import type { DeliverySchedule } from '../storage/domain/deliveries'
import type { StudyNextStore } from '../storage/store'
import { earliestIso } from './retry-policy'

export interface ReminderCandidate {
  task: Task
  ruleId: string
  offsetMinutes: number
  scheduledFor: string
  dueAt: string
}

export interface ReminderSchedulerOptions {
  store: StudyNextStore
  notify: (event: ReminderFiredEvent, signal: AbortSignal) => void | Promise<void>
  onSchedulerEvent?: (event: ReminderFiredEvent) => void
  /**
   * Called after at least one notification attempt settled. The main process
   * uses this to move the Windows one-shot task to the next normal reminder or
   * retry time; otherwise an in-process failure could leave no trigger behind
   * after the app closes.
   */
  onSchedulerSettled?: () => void
  tickMs?: number
  catchUpWindowMs?: number
  lateWindowMs?: number
  now?: () => Date
}

export interface NotificationScheduler {
  start(): number
  stop(): void
  refresh(): void
  getStartupCatchUpCount(): number
  getNextReminderAt(): string | null
}

export type NotificationSchedulerFactory = (
  options: ReminderSchedulerOptions
) => NotificationScheduler

export function createNotificationScheduler(
  options: ReminderSchedulerOptions
): NotificationScheduler {
  return new ReminderScheduler(options)
}

export function formatReminderOffset(offsetMinutes: number): string {
  const preset = REMINDER_PRESETS.find((item) => item.minutes === offsetMinutes)
  if (preset) return preset.label
  if (offsetMinutes % 1440 === 0) return `提前 ${offsetMinutes / 1440} 天`
  if (offsetMinutes % 60 === 0) return `提前 ${offsetMinutes / 60} 小时`
  return `提前 ${offsetMinutes} 分钟`
}

export function reminderCandidateKey(candidate: ReminderCandidate): string {
  return `${candidate.task.id}:${candidate.ruleId}:${candidate.dueAt}`
}

/**
 * Rebuild a candidate from a persisted delivery failure. The task, rule and
 * deadline are re-read from SQLite: an external activation ID or a stale retry
 * row is never trusted on its own.
 */
export function reminderCandidateFromSchedule(
  failure: DeliverySchedule,
  tasks: Map<string, Task>,
  now: Date
): ReminderCandidate | null {
  const task = tasks.get(failure.taskId)
  if (!task || task.status !== 'todo' || task.submissionClosed || task.archivedAt) return null
  const rule = task.reminders.find((item) => item.id === failure.ruleId)
  if (!rule || !rule.enabled) return null
  // The retry row must still describe this task's current schedule. A deadline
  // edit, a replaced reminder rule, or a row left behind by an interrupted
  // update must never replay the old notification.
  if (failure.dueAt !== task.dueAt) return null
  const dueMs = Date.parse(task.dueAt)
  if (!Number.isFinite(dueMs) || dueMs <= now.getTime()) return null
  const scheduledFor = new Date(dueMs - rule.offsetMinutes * 60_000).toISOString()
  if (failure.scheduledFor !== scheduledFor) return null
  if (failure.dedupeKey !== `${task.id}:${rule.id}:${task.dueAt}`) return null
  return {
    task,
    ruleId: rule.id,
    offsetMinutes: rule.offsetMinutes,
    scheduledFor,
    dueAt: task.dueAt
  }
}

export function findDueReminderCandidates(
  tasks: Task[],
  now: Date,
  options: { catchUpWindowMs: number; lateWindowMs: number; catchUp: boolean }
): ReminderCandidate[] {
  const candidates: ReminderCandidate[] = []
  const nowMs = now.getTime()
  for (const task of tasks) {
    if (task.status !== 'todo' || task.submissionClosed || task.archivedAt) continue
    if (isDueAtUnknown(task.dueAt)) continue
    const dueMs = Date.parse(task.dueAt)
    if (!Number.isFinite(dueMs) || dueMs <= nowMs) continue
    for (const rule of task.reminders) {
      if (!rule.enabled) continue
      const scheduledMs = dueMs - rule.offsetMinutes * 60_000
      if (scheduledMs > nowMs) continue
      const lateBy = nowMs - scheduledMs
      const window = options.catchUp ? options.catchUpWindowMs : options.lateWindowMs
      if (lateBy > window) continue
      candidates.push({
        task,
        ruleId: rule.id,
        offsetMinutes: rule.offsetMinutes,
        scheduledFor: new Date(scheduledMs).toISOString(),
        dueAt: task.dueAt
      })
    }
  }
  return candidates
}

export function findNextReminderAt(tasks: Task[], now = new Date()): string | null {
  let next: number | null = null
  for (const task of tasks) {
    if (task.status !== 'todo' || task.submissionClosed || task.archivedAt) continue
    if (isDueAtUnknown(task.dueAt)) continue
    const dueMs = Date.parse(task.dueAt)
    if (!Number.isFinite(dueMs) || dueMs <= now.getTime()) continue
    for (const rule of task.reminders) {
      if (!rule.enabled) continue
      const scheduled = dueMs - rule.offsetMinutes * 60_000
      if (scheduled <= now.getTime()) continue
      if (next === null || scheduled < next) next = scheduled
    }
  }
  return next === null ? null : new Date(next).toISOString()
}

/**
 * The scheduler only runs while the Electron main process is alive. It never
 * claims that notifications remain scheduled after the application quits.
 */
export class ReminderScheduler implements NotificationScheduler {
  private timer: NodeJS.Timeout | null = null
  private runAbort: AbortController | null = null
  private delivering = false
  private startupCatchUpCount = 0
  private readonly now: () => Date
  private readonly tickMs: number
  private readonly catchUpWindowMs: number
  private readonly lateWindowMs: number

  constructor(private readonly options: ReminderSchedulerOptions) {
    this.now = options.now ?? (() => new Date())
    this.tickMs = options.tickMs ?? 30_000
    this.catchUpWindowMs = options.catchUpWindowMs ?? 10 * 60_000
    this.lateWindowMs = options.lateWindowMs ?? 2 * 60_000
  }

  start(): number {
    if (this.runAbort) return this.startupCatchUpCount
    this.runAbort = new AbortController()
    this.startupCatchUpCount = 0
    this.timer = setInterval(() => this.tick(), this.tickMs)
    this.timer.unref?.()
    try {
      this.tick(true)
    } catch (error) {
      this.stop()
      throw error
    }
    return this.startupCatchUpCount
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    const stopped = this.runAbort
    this.runAbort = null
    this.delivering = false
    stopped?.abort()
  }

  /** Wake the scheduler after task or settings changes. */
  refresh(): void {
    this.tick()
  }

  getStartupCatchUpCount(): number {
    return this.startupCatchUpCount
  }

  getNextReminderAt(): string | null {
    if (this.options.store.readOnly) return null
    const now = this.now()
    return earliestIso([
      findNextReminderAt(this.options.store.listTasks(), now),
      this.options.store.nextDeliveryRetryAt(now)
    ])
  }

  private tick(startup = false): void {
    if (!this.runAbort || this.delivering) return
    const settings = this.options.store.getSettings()
    if (!settings.notificationsEnabled) return
    const candidates = this.collectCandidates(
      this.now(),
      startup && settings.catchUpMissedReminders
    )
    this.deliver(candidates, startup)
  }

  private collectCandidates(now: Date, catchUp: boolean): ReminderCandidate[] {
    const tasks = this.options.store.listTasks()
    const tasksById = new Map(tasks.map((task) => [task.id, task]))
    const candidates = new Map<string, ReminderCandidate>()
    for (const candidate of findDueReminderCandidates(tasks, now, {
      catchUp,
      catchUpWindowMs: this.catchUpWindowMs,
      lateWindowMs: this.lateWindowMs
    })) {
      candidates.set(reminderCandidateKey(candidate), candidate)
    }
    for (const failure of this.options.store.listDueDeliveryFailures(now.toISOString())) {
      if (candidates.has(failure.dedupeKey)) continue
      const candidate = reminderCandidateFromSchedule(failure, tasksById, now)
      if (!candidate) {
        this.options.store.markDeliveryFailureExhausted(failure)
        continue
      }
      candidates.set(reminderCandidateKey(candidate), candidate)
    }
    for (const lease of this.options.store.listDueDeliveryLeases(now)) {
      if (candidates.has(lease.dedupeKey)) continue
      const candidate = reminderCandidateFromSchedule(lease, tasksById, now)
      if (candidate) candidates.set(lease.dedupeKey, candidate)
    }
    return [...candidates.values()]
  }

  private deliver(candidates: ReminderCandidate[], startup: boolean): void {
    const signal = this.runAbort?.signal
    if (!signal) return
    const isCurrent = (): boolean => !signal.aborted
    const iterator = candidates.values()
    const finish = (): void => {
      if (isCurrent()) this.delivering = false
    }

    const drain = (): void | Promise<void> => {
      for (const candidate of iterator) {
        if (!isCurrent()) break
        const firedAt = this.now()
        const claim = this.options.store.claimDelivery({
          taskId: candidate.task.id,
          ruleId: candidate.ruleId,
          dueAt: candidate.dueAt,
          scheduledFor: candidate.scheduledFor,
          offsetMinutes: candidate.offsetMinutes,
          now: firedAt
        })
        if (!claim) continue
        const event: ReminderFiredEvent = {
          taskId: candidate.task.id,
          taskTitle: candidate.task.title,
          dueAt: candidate.dueAt,
          offsetMinutes: candidate.offsetMinutes,
          firedAt: firedAt.toISOString()
        }
        try {
          this.options.onSchedulerEvent?.(event)
        } catch (error) {
          console.warn('[notifications] In-app reminder broadcast failed', error)
        }
        if (!isCurrent()) break
        const confirmed = (): void => {
          if (!isCurrent()) return
          if (this.options.store.confirmDelivery(claim, this.now()) && startup) {
            this.startupCatchUpCount += 1
          }
          this.options.onSchedulerSettled?.()
        }
        const failed = (error: unknown): void => {
          if (!isCurrent()) return
          this.options.store.failDeliveryClaim(
            claim,
            error instanceof Error ? error.message : String(error),
            this.now()
          )
          this.options.onSchedulerSettled?.()
        }
        let pending: void | Promise<void>
        try {
          pending = this.options.notify(event, signal)
        } catch (error) {
          failed(error)
          continue
        }
        // Do not yield for synchronous notifiers: start() still returns the
        // deliveries confirmed during this call, with later acks counted on settle.
        if (pending) return pending.then(confirmed, failed).then(drain)
        confirmed()
      }
    }

    this.delivering = true
    try {
      const pending = drain()
      if (pending) {
        void pending
          .catch((error: unknown) => {
            console.error('[notifications] Could not settle reminder delivery', error)
          })
          .finally(finish)
      } else {
        finish()
      }
    } catch (error) {
      finish()
      throw error
    }
  }
}
