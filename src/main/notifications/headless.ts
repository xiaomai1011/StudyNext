import type { ReminderFiredEvent, Task } from '@shared/types'
import type { StudyNextStore } from '../storage/store'
import {
  findDueReminderCandidates,
  findNextReminderAt,
  reminderCandidateFromSchedule,
  reminderCandidateKey,
  type ReminderCandidate
} from './scheduler'
import { earliestIso } from './retry-policy'

const HEADLESS_CATCH_UP_MS = 30 * 60_000
const HEADLESS_LATE_WINDOW_MS = 30 * 60_000

export interface HeadlessReminderResult {
  checkedAt: string
  candidates: number
  delivered: number
  failed: number
  retriesScheduled: number
  retriesExhausted: number
  errors: string[]
  nextReminderAt: string | null
}

export interface HeadlessReminderOptions {
  store: StudyNextStore
  notify: (event: ReminderFiredEvent, task: Task) => Promise<void>
  now?: Date
  catchUpWindowMs?: number
  lateWindowMs?: number
}

function eventFor(
  candidate: ReminderCandidate,
  store: StudyNextStore,
  firedAt: string
): ReminderFiredEvent {
  return {
    taskId: candidate.task.id,
    taskTitle: candidate.task.title,
    courseName: candidate.task.courseId
      ? (store.getCourse(candidate.task.courseId)?.name ?? null)
      : null,
    dueAt: candidate.dueAt,
    offsetMinutes: candidate.offsetMinutes,
    firedAt
  }
}

/**
 * Headless reminder check used by the Windows Scheduled Task.
 *
 * It processes normal reminders, persisted retries and expired claims.
 * Failure backoff is persisted in the same transaction that releases the lease.
 */
export async function runHeadlessReminderCheck(
  options: HeadlessReminderOptions
): Promise<HeadlessReminderResult> {
  const clock = (): Date => options.now ?? new Date()
  const now = clock()
  const nowIso = now.toISOString()
  const settings = options.store.getSettings()
  const result: HeadlessReminderResult = {
    checkedAt: nowIso,
    candidates: 0,
    delivered: 0,
    failed: 0,
    retriesScheduled: 0,
    retriesExhausted: 0,
    errors: [],
    nextReminderAt: null
  }
  const tasks = options.store.listTasks()
  const tasksById = new Map(tasks.map((task) => [task.id, task]))
  if (!settings.notificationsEnabled) {
    result.nextReminderAt = options.store.nextDeliveryRetryAt(now)
    return result
  }

  const candidates = new Map<string, ReminderCandidate>()
  const normalCandidates = findDueReminderCandidates(tasks, now, {
    catchUp: true,
    catchUpWindowMs: options.catchUpWindowMs ?? HEADLESS_CATCH_UP_MS,
    lateWindowMs: options.lateWindowMs ?? HEADLESS_LATE_WINDOW_MS
  })
  for (const candidate of normalCandidates) {
    const key = reminderCandidateKey(candidate)
    const failure = options.store.getDeliveryFailure(key)
    if (options.store.hasDelivery(candidate.task.id, candidate.ruleId, candidate.dueAt)) {
      // A completed delivery wins over a stale failure left by an interrupted
      // process. Clear it only when we have proof that the notification landed.
      if (failure) options.store.clearDeliveredFailure(key)
      continue
    }
    if (failure?.nextRetryAt === null) continue
    if (failure?.nextRetryAt && Date.parse(failure.nextRetryAt) > now.getTime()) {
      continue
    }
    candidates.set(key, candidate)
  }

  // A retry may still be due after the normal catch-up window has elapsed.
  for (const failure of options.store.listDueDeliveryFailures(nowIso)) {
    const key = failure.dedupeKey
    if (candidates.has(key)) continue
    const candidate = reminderCandidateFromSchedule(failure, tasksById, now)
    if (!candidate) {
      options.store.markDeliveryFailureExhausted(failure)
      result.retriesExhausted += 1
      continue
    }
    candidates.set(key, candidate)
  }

  for (const lease of options.store.listDueDeliveryLeases(now)) {
    if (candidates.has(lease.dedupeKey)) continue
    const candidate = reminderCandidateFromSchedule(lease, tasksById, now)
    if (candidate) candidates.set(lease.dedupeKey, candidate)
  }

  result.candidates = candidates.size
  for (const candidate of candidates.values()) {
    const firedAt = clock()
    const claim = options.store.claimDelivery({
      taskId: candidate.task.id,
      ruleId: candidate.ruleId,
      dueAt: candidate.dueAt,
      scheduledFor: candidate.scheduledFor,
      offsetMinutes: candidate.offsetMinutes,
      now: firedAt
    })
    if (!claim) continue
    const event = eventFor(candidate, options.store, firedAt.toISOString())
    try {
      await options.notify(event, candidate.task)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const retry = options.store.failDeliveryClaim(claim, message, clock())
      if (retry?.nextRetryAt) result.retriesScheduled += 1
      else if (retry) result.retriesExhausted += 1
      result.failed += 1
      result.errors.push(message)
      continue
    }
    if (options.store.confirmDelivery(claim, clock())) result.delivered += 1
  }

  const settledAt = clock()
  result.nextReminderAt = earliestIso([
    findNextReminderAt(options.store.listTasks(), settledAt),
    options.store.nextDeliveryRetryAt(settledAt)
  ])
  return result
}
