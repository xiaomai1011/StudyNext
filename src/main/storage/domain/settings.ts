import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { DEFAULT_SETTINGS } from '@shared/constants'
import { normalizeJwxtTrustedDomains } from '@shared/jwxt-url'
import {
  jwxtAdapterOverrideSchema,
  jwxtBaseUrlSchema,
  jwxtLoginEntryUrlSchema,
  jwxtTrustedDomainsSchema
} from '@shared/validation'
import { validateScheduleAdjustment } from '@shared/schedule-rules'
import type { AppSettings, OfficialEntry, OfficialEntryInput } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { EntryRow, SettingRow } from '../rows'
import { mapEntryRow } from '../mappers'
import type { TransactionRunner } from './common'

export function getSettings(db: DatabaseSync): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as unknown as SettingRow[]
  const raw = new Map(rows.map((row) => [row.key, row.value]))
  const read = <K extends keyof AppSettings>(key: K): AppSettings[K] => {
    const value = raw.get(key)
    if (value === undefined) return DEFAULT_SETTINGS[key]
    try {
      return JSON.parse(value) as AppSettings[K]
    } catch {
      return DEFAULT_SETTINGS[key]
    }
  }
  const autoCheckUpdates = read('autoCheckUpdates')
  const unipusAutoSyncEnabled = read('unipusAutoSyncEnabled')
  const agentNoteWriteEnabled = read('agentNoteWriteEnabled')
  const jwxtBaseUrl = jwxtBaseUrlSchema.safeParse(read('jwxtBaseUrl'))
  const jwxtLoginEntryUrl = jwxtLoginEntryUrlSchema.safeParse(read('jwxtLoginEntryUrl'))
  const jwxtTrustedDomains = read('jwxtTrustedDomains')
  const jwxtAdapterOverride = jwxtAdapterOverrideSchema.safeParse(read('jwxtAdapterOverride'))
  const rawZoom = read('uiZoom')
  const uiZoom =
    typeof rawZoom === 'number' && Number.isFinite(rawZoom)
      ? Math.min(1.35, Math.max(0.75, Math.round(rawZoom * 100) / 100))
      : DEFAULT_SETTINGS.uiZoom
  const rawAdjustments = read('scheduleAdjustments')
  const scheduleAdjustments = Array.isArray(rawAdjustments)
    ? rawAdjustments
        .map((item) => validateScheduleAdjustment(item))
        .filter((item): item is NonNullable<typeof item> => item !== null)
    : []
  return {
    theme: read('theme'),
    closeToTray: read('closeToTray'),
    launchAtLogin: read('launchAtLogin'),
    autoCheckUpdates:
      typeof autoCheckUpdates === 'boolean' ? autoCheckUpdates : DEFAULT_SETTINGS.autoCheckUpdates,
    notificationsEnabled: read('notificationsEnabled'),
    defaultReminderOffsets: read('defaultReminderOffsets'),
    calendarWeekStartsOn: read('calendarWeekStartsOn'),
    catchUpMissedReminders: read('catchUpMissedReminders'),
    trustedSsoDomains: read('trustedSsoDomains'),
    downloadDirectory: read('downloadDirectory'),
    autoRefreshMinutes: read('autoRefreshMinutes'),
    unipusAutoSyncEnabled:
      typeof unipusAutoSyncEnabled === 'boolean'
        ? unipusAutoSyncEnabled
        : DEFAULT_SETTINGS.unipusAutoSyncEnabled,
    agentNoteWriteEnabled:
      typeof agentNoteWriteEnabled === 'boolean'
        ? agentNoteWriteEnabled
        : DEFAULT_SETTINGS.agentNoteWriteEnabled,
    jwxtBaseUrl: jwxtBaseUrl.success ? jwxtBaseUrl.data : '',
    jwxtLoginEntryUrl: jwxtLoginEntryUrl.success ? jwxtLoginEntryUrl.data : '',
    jwxtTrustedDomains: Array.isArray(jwxtTrustedDomains)
      ? normalizeJwxtTrustedDomains(jwxtTrustedDomains)
      : [],
    jwxtAdapterOverride: jwxtAdapterOverride.success ? jwxtAdapterOverride.data : null,
    jwxtAllowAgentAcademicRead: read('jwxtAllowAgentAcademicRead') === true,
    jwxtHideGrades: read('jwxtHideGrades') === true,
    uiZoom,
    scheduleAdjustments
  }
}

export function updateSettings(
  db: DatabaseSync,
  tx: TransactionRunner,
  patch: Partial<AppSettings>
): AppSettings {
  const statement = db.prepare(`
      INSERT INTO settings(key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `)
  tx(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(DEFAULT_SETTINGS, key) || value === undefined) continue
      const normalized =
        key === 'jwxtBaseUrl'
          ? jwxtBaseUrlSchema.parse(value)
          : key === 'jwxtLoginEntryUrl'
            ? jwxtLoginEntryUrlSchema.parse(value)
            : key === 'jwxtTrustedDomains'
              ? jwxtTrustedDomainsSchema.parse(value)
              : key === 'jwxtAdapterOverride'
                ? jwxtAdapterOverrideSchema.parse(value)
                : value
      statement.run(key, JSON.stringify(normalized))
    }
  })
  return getSettings(db)
}

export function listOfficialEntries(db: DatabaseSync, includeDisabled = true): OfficialEntry[] {
  const where = includeDisabled ? '' : 'WHERE enabled = 1'
  const rows = db
    .prepare(`SELECT * FROM official_entries ${where} ORDER BY sort_order ASC, label ASC`)
    .all() as unknown as EntryRow[]
  return rows.map(mapEntryRow)
}

export function getOfficialEntry(db: DatabaseSync, id: string): OfficialEntry | null {
  const row = db.prepare('SELECT * FROM official_entries WHERE id = ?').get(id) as
    | EntryRow
    | undefined
  return row ? mapEntryRow(row) : null
}

export function createOfficialEntry(
  db: DatabaseSync,
  input: OfficialEntryInput & { sortOrder?: number }
): OfficialEntry {
  const id = randomUUID()
  const maxRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), 100) AS max_order FROM official_entries')
    .get() as { max_order: number }
  db.prepare(
    `
        INSERT INTO official_entries
          (id, label, description, url, kind, enabled, sort_order, is_builtin)
        VALUES (?, ?, ?, ?, ?, 1, ?, 0)
      `
  ).run(
    id,
    input.label.trim(),
    input.description.trim(),
    input.url,
    input.kind,
    input.sortOrder ?? maxRow.max_order + 10
  )
  const entry = getOfficialEntry(db, id)
  if (!entry) throw new UserFacingError('ENTRY_CREATE_FAILED', '入口创建失败')
  return entry
}

export function setOfficialEntryEnabled(
  db: DatabaseSync,
  id: string,
  enabled: boolean
): OfficialEntry {
  const result = db
    .prepare('UPDATE official_entries SET enabled = ? WHERE id = ?')
    .run(enabled ? 1 : 0, id)
  if (Number(result.changes) === 0) {
    throw new UserFacingError('ENTRY_NOT_FOUND', '入口不存在')
  }
  const entry = getOfficialEntry(db, id)
  if (!entry) throw new UserFacingError('ENTRY_NOT_FOUND', '入口不存在')
  return entry
}

export function deleteOfficialEntry(db: DatabaseSync, id: string): void {
  const result = db.prepare('DELETE FROM official_entries WHERE id = ? AND is_builtin = 0').run(id)
  if (Number(result.changes) === 0) {
    throw new UserFacingError('ENTRY_NOT_FOUND', '内置入口不可删除或入口不存在')
  }
}
