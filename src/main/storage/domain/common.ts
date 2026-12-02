import type { DatabaseSync } from 'node:sqlite'

/** Runs work atomically; nested calls use SAVEPOINTs. */
export type TransactionRunner = <T>(work: () => T) => T

/** Legacy read-only workspaces may not contain newer tables yet. */
export function hasTable(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1")
    .get(tableName) as { name?: string } | undefined
  return row?.name === tableName
}
