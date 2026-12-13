import { isDueAtUnknown, toDateTimeLocalValue } from '@shared/domain'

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
