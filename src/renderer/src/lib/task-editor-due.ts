import { REMINDER_MAX_MINUTES, REMINDER_MIN_MINUTES } from '@shared/constants'
import { isDueAtUnknown, toDateTimeLocalValue } from '@shared/domain'

export function parseCustomReminderMinutes(text: string): number | null {
  const value = text.trim()
  if (!/^\d+$/.test(value)) return null
  const minutes = Number(value)
  return Number.isInteger(minutes) &&
    minutes >= REMINDER_MIN_MINUTES &&
    minutes <= REMINDER_MAX_MINUTES
    ? minutes
    : null
}

export function getTaskEditorInitialDueLocal(dueAt: string): string {
  return isDueAtUnknown(dueAt) ? '' : toDateTimeLocalValue(dueAt)
}

export function getTaskEditorDueAt(
  original: string | undefined,
  localValue: string,
  edited: boolean
): string | null {
  if (original !== undefined && !edited) return original
  const date = new Date(localValue)
  return localValue && Number.isFinite(date.getTime()) ? date.toISOString() : null
}
