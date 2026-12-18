import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { decideDeliveryRetry, type DeliveryRetryDecision } from '../../notifications/retry-policy'
import type { TransactionRunner } from './common'
import type { DeliveryFailureRow } from '../rows'
import { mapDeliveryFailure, type NotificationDeliveryFailure } from '../mappers'

export interface ClaimDeliveryInput {
  taskId: string
  ruleId: string
  dueAt: string
  scheduledFor: string
  offsetMinutes: number
  now: Date
}

export interface DeliveryClaim {
  dedupeKey: string
  claimToken: string
  previousAttempts: number
}

export interface DeliverySchedule {
  dedupeKey: string
  taskId: string
  ruleId: string
  dueAt: string
  scheduledFor: string
}

export interface RecordDeliveryFailureInput {
  dedupeKey: string
  taskId: string
  ruleId: string
  dueAt: string
  scheduledFor: string
  error: string
  at: string
  nextRetryAt: string | null
}

const DELIVERY_LEASE_MS = 60_000
const ACTIONABLE_TASK_SQL =
  "t.status = 'todo' AND t.submission_closed = 0 AND t.archived_at IS NULL AND COALESCE(t.platform_status_kind, 'unknown') NOT IN ('submitted', 'pending_review', 'reviewed', 'done')"

export function claimDelivery(
  db: DatabaseSync,
  tx: TransactionRunner,
  input: ClaimDeliveryInput
): DeliveryClaim | null {
  const { taskId, ruleId, dueAt, offsetMinutes, scheduledFor, now } = input
  const dueMs = Date.parse(dueAt)
  if (!Number.isFinite(dueMs) || dueMs <= now.getTime()) return null
  const dedupeKey = `${taskId}:${ruleId}:${dueAt}`
  return tx(() => {
    const current = db
      .prepare(
        `
      SELECT 1 FROM tasks t JOIN task_reminders r ON r.task_id = t.id
      WHERE t.id = ? AND t.due_at = ? AND ${ACTIONABLE_TASK_SQL}
        AND r.id = ? AND r.offset_minutes = ? AND r.enabled = 1
    `
      )
      .get(taskId, dueAt, ruleId, offsetMinutes)
    if (!current) return null

    const existing = db
      .prepare(
        `
      SELECT dedupe_key, status, lease_expires_at FROM notification_deliveries
      WHERE dedupe_key = ? OR (task_id = ? AND rule_id = ? AND due_at = ?)
    `
      )
      .all(dedupeKey, taskId, ruleId, dueAt)
    for (const row of existing) {
      if (row.status === 'delivered') {
        clearDeliveryFailure(db, dedupeKey)
        return null
      }
      if (row.status !== 'claimed') return null
      if (
        typeof row.lease_expires_at === 'string' &&
        Date.parse(row.lease_expires_at) > now.getTime()
      )
        return null
    }

    const failure = getDeliveryFailure(db, dedupeKey)
    if (failure && (!failure.nextRetryAt || Date.parse(failure.nextRetryAt) > now.getTime())) {
      return null
    }

    for (const row of existing) {
      if (row.dedupe_key !== dedupeKey && typeof row.dedupe_key === 'string') {
        db.prepare('DELETE FROM notification_deliveries WHERE dedupe_key = ?').run(row.dedupe_key)
      }
    }
    const claimToken = randomUUID()
    const leaseExpiresAt = new Date(now.getTime() + DELIVERY_LEASE_MS).toISOString()
    // delivered_at is historically NOT NULL. Its value on a claimed row is
    // just a placeholder; only status='delivered' means a confirmed delivery.
    db.prepare(
      `
      INSERT INTO notification_deliveries
        (dedupe_key, task_id, rule_id, due_at, scheduled_for, delivered_at,
         status, claim_token, lease_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, 'claimed', ?, ?)
      ON CONFLICT(dedupe_key) DO UPDATE SET scheduled_for = excluded.scheduled_for,
        delivered_at = excluded.delivered_at, claim_token = excluded.claim_token,
        lease_expires_at = excluded.lease_expires_at
    `
    ).run(
      dedupeKey,
      taskId,
      ruleId,
      dueAt,
      scheduledFor,
      now.toISOString(),
      claimToken,
      leaseExpiresAt
    )
    return { dedupeKey, claimToken, previousAttempts: failure?.attemptCount ?? 0 }
  })
}

export function confirmDelivery(
  db: DatabaseSync,
  tx: TransactionRunner,
  claim: DeliveryClaim,
  now: Date
): boolean {
  return tx(() => {
    const updated = db
      .prepare(
        `
      UPDATE notification_deliveries
      SET status = 'delivered', delivered_at = ?, claim_token = NULL, lease_expires_at = NULL
      WHERE dedupe_key = ? AND claim_token = ? AND status = 'claimed'
    `
      )
      .run(now.toISOString(), claim.dedupeKey, claim.claimToken)
    if (Number(updated.changes) !== 1) return false
    clearDeliveryFailure(db, claim.dedupeKey)
    return true
  })
}

export function failDeliveryClaim(
  db: DatabaseSync,
  tx: TransactionRunner,
  claim: DeliveryClaim,
  error: string,
  now: Date
): DeliveryRetryDecision | null {
  return tx(() => {
    const released = db
      .prepare(
        `
      DELETE FROM notification_deliveries
      WHERE dedupe_key = ? AND claim_token = ? AND status = 'claimed'
      RETURNING task_id, rule_id, due_at, scheduled_for
    `
      )
      .get(claim.dedupeKey, claim.claimToken) as
      | { task_id: string; rule_id: string; due_at: string; scheduled_for: string }
      | undefined
    if (!released) return null

    // Completion or closure can make the task ineligible without deleting
    // the delivery row. Do not recreate a retry for that obsolete schedule.
    const current = db
      .prepare(
        `
      SELECT 1 FROM tasks t JOIN task_reminders r ON r.task_id = t.id
      WHERE t.id = ? AND t.due_at = ? AND ${ACTIONABLE_TASK_SQL} AND r.id = ? AND r.enabled = 1
    `
      )
      .get(released.task_id, released.due_at, released.rule_id)
    if (!current) return null

    const attempts = getDeliveryFailure(db, claim.dedupeKey)?.attemptCount ?? 0
    const retry = decideDeliveryRetry({ attemptCount: attempts + 1, dueAt: released.due_at, now })
    writeDeliveryFailure(
      db,
      {
        dedupeKey: claim.dedupeKey,
        taskId: released.task_id,
        ruleId: released.rule_id,
        dueAt: released.due_at,
        scheduledFor: released.scheduled_for,
        error,
        at: now.toISOString(),
        nextRetryAt: retry.nextRetryAt
      },
      attempts + 1
    )
    return retry
  })
}

/**
 * Persist a failed delivery attempt separately from the delivery claim. The
 * claim is released so a retry can be claimed again; this row keeps the
 * failure and its bounded backoff across process exits.
 */
export function recordDeliveryFailure(db: DatabaseSync, input: RecordDeliveryFailureInput): number {
  const existing = db
    .prepare('SELECT attempt_count FROM notification_delivery_failures WHERE dedupe_key = ?')
    .get(input.dedupeKey) as { attempt_count: number } | undefined
  const attemptCount = (existing?.attempt_count ?? 0) + 1
  writeDeliveryFailure(db, input, attemptCount)
  return attemptCount
}

function writeDeliveryFailure(
  db: DatabaseSync,
  input: RecordDeliveryFailureInput,
  attemptCount: number
): void {
  db.prepare(
    `
        INSERT INTO notification_delivery_failures
          (dedupe_key, task_id, rule_id, due_at, scheduled_for, attempt_count,
           last_error, last_attempt_at, next_retry_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(dedupe_key) DO UPDATE SET
          task_id = excluded.task_id,
          rule_id = excluded.rule_id,
          due_at = excluded.due_at,
          scheduled_for = excluded.scheduled_for,
          attempt_count = excluded.attempt_count,
          last_error = excluded.last_error,
          last_attempt_at = excluded.last_attempt_at,
          next_retry_at = excluded.next_retry_at
      `
  ).run(
    input.dedupeKey,
    input.taskId,
    input.ruleId,
    input.dueAt,
    input.scheduledFor,
    attemptCount,
    input.error,
    input.at,
    input.nextRetryAt
  )
}

export function getDeliveryFailure(
  db: DatabaseSync,
  dedupeKey: string
): NotificationDeliveryFailure | null {
  const row = db
    .prepare('SELECT * FROM notification_delivery_failures WHERE dedupe_key = ?')
    .get(dedupeKey) as DeliveryFailureRow | undefined
  return row ? mapDeliveryFailure(row) : null
}

export function listDueDeliveryFailures(
  db: DatabaseSync,
  nowIso: string,
  limit = 50
): NotificationDeliveryFailure[] {
  const rows = db
    .prepare(
      `
        SELECT * FROM notification_delivery_failures
        WHERE next_retry_at IS NOT NULL AND next_retry_at <= ?
        ORDER BY next_retry_at ASC
        LIMIT ?
      `
    )
    .all(nowIso, limit) as unknown as DeliveryFailureRow[]
  return rows.map(mapDeliveryFailure)
}

function listRecoverableLeases(db: DatabaseSync): Array<DeliverySchedule & { readyAt: number }> {
  const rows = db
    .prepare(
      `
    SELECT d.dedupe_key, d.task_id, d.rule_id, d.due_at, d.scheduled_for, d.lease_expires_at,
           r.offset_minutes, f.dedupe_key AS failure_key, f.next_retry_at
    FROM notification_deliveries d
    JOIN tasks t ON t.id = d.task_id AND t.due_at = d.due_at
    JOIN task_reminders r ON r.id = d.rule_id AND r.task_id = t.id AND r.enabled = 1
    LEFT JOIN notification_delivery_failures f ON f.dedupe_key = d.dedupe_key
    WHERE d.status = 'claimed' AND ${ACTIONABLE_TASK_SQL}
  `
    )
    .all() as unknown as Array<{
    dedupe_key: string
    task_id: string
    rule_id: string
    due_at: string
    scheduled_for: string
    lease_expires_at: string | null
    offset_minutes: number
    failure_key: string | null
    next_retry_at: string | null
  }>
  return rows.flatMap((row) => {
    if (row.failure_key && row.next_retry_at === null) return []
    const dueMs = Date.parse(row.due_at)
    const scheduledMs = Date.parse(row.scheduled_for)
    if (scheduledMs !== dueMs - row.offset_minutes * 60_000) return []
    const readyAt = Math.max(
      scheduledMs,
      Date.parse(row.lease_expires_at ?? '') || scheduledMs,
      Date.parse(row.next_retry_at ?? '') || scheduledMs
    )
    if (readyAt >= dueMs) return []
    return [
      {
        dedupeKey: row.dedupe_key,
        taskId: row.task_id,
        ruleId: row.rule_id,
        dueAt: row.due_at,
        scheduledFor: row.scheduled_for,
        readyAt
      }
    ]
  })
}

export function listDueDeliveryLeases(db: DatabaseSync, now: Date): DeliverySchedule[] {
  return listRecoverableLeases(db).filter((lease) => lease.readyAt <= now.getTime())
}

export function nextDeliveryRetryAt(db: DatabaseSync, now: Date): string | null {
  const row = db
    .prepare(
      `
    SELECT MIN(f.next_retry_at) AS next_retry_at
    FROM notification_delivery_failures f
    JOIN tasks t ON t.id = f.task_id AND t.due_at = f.due_at
    JOIN task_reminders r ON r.id = f.rule_id AND r.task_id = t.id AND r.enabled = 1
    WHERE f.next_retry_at IS NOT NULL AND ${ACTIONABLE_TASK_SQL} AND NOT EXISTS (
      SELECT 1 FROM notification_deliveries d WHERE d.dedupe_key = f.dedupe_key
    )
  `
    )
    .get() as { next_retry_at: string | null } | undefined
  let next = row?.next_retry_at ?? null
  for (const lease of listRecoverableLeases(db)) {
    if (Date.parse(lease.dueAt) <= now.getTime()) continue
    if (!next || lease.readyAt < Date.parse(next)) next = new Date(lease.readyAt).toISOString()
  }
  return next
}

export function latestDeliveryError(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      'SELECT last_error FROM notification_delivery_failures ORDER BY last_attempt_at DESC LIMIT 1'
    )
    .get() as { last_error: string } | undefined
  return row?.last_error ?? null
}

export function markDeliveryFailureExhausted(
  db: DatabaseSync,
  failure: NotificationDeliveryFailure
): void {
  db.prepare(
    `
    UPDATE notification_delivery_failures SET next_retry_at = NULL
    WHERE dedupe_key = ? AND next_retry_at = ? AND attempt_count = ?
  `
  ).run(failure.dedupeKey, failure.nextRetryAt, failure.attemptCount)
}

export function clearDeliveredFailure(db: DatabaseSync, dedupeKey: string): void {
  db.prepare(
    `
    DELETE FROM notification_delivery_failures WHERE dedupe_key = ? AND EXISTS (
      SELECT 1 FROM notification_deliveries WHERE dedupe_key = ? AND status = 'delivered'
    )
  `
  ).run(dedupeKey, dedupeKey)
}

function clearDeliveryFailure(db: DatabaseSync, dedupeKey: string): void {
  db.prepare('DELETE FROM notification_delivery_failures WHERE dedupe_key = ?').run(dedupeKey)
}

export function hasDelivery(
  db: DatabaseSync,
  taskId: string,
  ruleId: string,
  dueAt: string
): boolean {
  const row = db
    .prepare(
      `SELECT 1 FROM notification_deliveries
       WHERE task_id = ? AND rule_id = ? AND due_at = ? AND status = 'delivered'`
    )
    .get(taskId, ruleId, dueAt)
  return Boolean(row)
}
