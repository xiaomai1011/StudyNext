import type { DatabaseSync } from 'node:sqlite'
import type { MetaRow } from '../rows'

export function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key) as
    | Pick<MetaRow, 'value'>
    | undefined
  return row?.value ?? null
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    `
        INSERT INTO app_meta(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `
  ).run(key, value)
}

export function setMetaIfMissing(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT OR IGNORE INTO app_meta(key, value) VALUES (?, ?)').run(key, value)
}
