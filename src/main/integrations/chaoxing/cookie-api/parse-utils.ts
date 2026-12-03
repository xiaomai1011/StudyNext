import type { UnknownRecord } from './types'

/**
 * 未知 JSON / HTML 字段的保守读取工具。
 * 所有函数均为纯函数：读不到或类型不合法时返回 null，绝不编造默认值。
 */

export function asRecord(value: unknown): UnknownRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as UnknownRecord
}

export function readFirstString(record: UnknownRecord, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value)
    }
  }
  return null
}

export function readNumberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/%$/, '')
  if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null
  const parsed = Number.parseFloat(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

export function readFirstNumber(record: UnknownRecord, keys: readonly string[]): number | null {
  for (const key of keys) {
    const parsed = readNumberValue(record[key])
    if (parsed !== null) return parsed
  }
  return null
}

export function readFirstNonNegativeInt(
  record: UnknownRecord,
  keys: readonly string[]
): number | null {
  const value = readFirstNumber(record, keys)
  if (value === null || value < 0) return null
  return Math.trunc(value)
}

export function readFirstBoolean(record: UnknownRecord, keys: readonly string[]): boolean | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') {
      if (value === 1) return true
      if (value === 0) return false
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (['1', 'true', 'yes', 'y', '是'].includes(normalized)) return true
      if (['0', 'false', 'no', 'n', '否'].includes(normalized)) return false
    }
  }
  return null
}

export function readPercentage(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null) return null
  const percent = parsed > 0 && parsed <= 1 ? parsed * 100 : parsed
  if (!Number.isFinite(percent)) return null
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100
}

export function readScore(value: unknown): number | null {
  if (typeof value === 'string' && /未出分|待批阅|暂无|--|^-$/.test(value.trim())) return null
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0) return null
  return Math.round(parsed * 100) / 100
}

export function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,6});/g, (_, code: string) => {
      const point = Number.parseInt(code, 10)
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : ''
    })
}

export function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, ' '))
}

export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

export function readAttribute(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  if (!match) return null
  return decodeEntities(match[1] ?? match[2] ?? '')
}

export function hashString(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

export function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value < 1e12 ? value * 1000 : value
    const date = new Date(milliseconds)
    if (Number.isNaN(date.getTime())) return null
    const year = date.getUTCFullYear()
    if (year < 2000 || year > 2100) return null
    return date.toISOString()
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d{10,13}$/.test(trimmed)) return toIsoTimestamp(Number(trimmed))
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(trimmed)
  if (local) {
    const hour = (local[4] ?? '0').padStart(2, '0')
    const second = (local[6] ?? '00').padStart(2, '0')
    const date = new Date(`${local[1]}-${local[2]}-${local[3]}T${hour}:${local[5]}:${second}+08:00`)
    if (Number.isNaN(date.getTime())) return null
    const year = date.getUTCFullYear()
    if (year < 2000 || year > 2100) return null
    return date.toISOString()
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) return null
  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}
