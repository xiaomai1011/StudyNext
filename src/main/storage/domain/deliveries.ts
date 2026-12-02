import type { DatabaseSync } from 'node:sqlite'
import type { DeliveryFailureRow } from '../rows'
import { mapDeliveryFailure, type NotificationDeliveryFailure } from '../mappers'

export interface ClaimDeliveryInput {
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

export function claimDelivery(db: DatabaseSync, input: ClaimDeliveryInput): string | null {
  const key = `${input.taskId}:${input.ruleId}:${input.dueAt}`
  const result = db
    .prepare(
      `
        INSERT OR IGNORE INTO notification_deliveries
          (dedupe_key, task_id, rule_id, due_at, scheduled_for, delivered_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `
    )
    .run(key, input.taskId, input.ruleId, input.dueAt, input.scheduledFor, new Date().toISOString())
  return Number(result.changes) === 1 ? key : null
}

export function releaseDelivery(db: DatabaseSync, key: string): void {
  db.prepare('DELETE FROM notification_deliveries WHERE dedupe_key = ?').run(key)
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
  return attemptCount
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

export function nextDeliveryRetryAt(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      'SELECT MIN(next_retry_at) AS next_retry_at FROM notification_delivery_failures WHERE next_retry_at IS NOT NULL'
    )
    .get() as { next_retry_at: string | null } | undefined
  return row?.next_retry_at ?? null
}

export function latestDeliveryError(db: DatabaseSync): string | null {
  const row = db
    .prepare(
      'SELECT last_error FROM notification_delivery_failures ORDER BY last_attempt_at DESC LIMIT 1'
    )
    .get() as { last_error: string } | undefined
  return row?.last_error ?? null
}

export function markDeliveryFailureExhausted(db: DatabaseSync, dedupeKey: string): void {
  db.prepare(
    'UPDATE notification_delivery_failures SET next_retry_at = NULL WHERE dedupe_key = ?'
  ).run(dedupeKey)
}

export function clearDeliveryFailure(db: DatabaseSync, dedupeKey: string): void {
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
      'SELECT 1 AS found FROM notification_deliveries WHERE task_id = ? AND rule_id = ? AND due_at = ?'
    )
    .get(taskId, ruleId, dueAt)
  return Boolean(row)
}
