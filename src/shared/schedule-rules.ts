/**
 * 课表周次解析与调休规则。
 *
 * 学习通导出的 `weeks` 字段格式非常松散：`1-16`、`1,3,5,7`、`1-16(单)`、
 * `1-16（双）`、`2-14双周`、`第1-16周(单)` 都会出现。本模块提供唯一解析入口，
 * 让课表渲染、今日课程与 ICS 导出共享同一套单双周语义。
 */

export type WeekParity = 'all' | 'odd' | 'even' | 'custom'
export type ScheduleAdjustmentKind = 'holiday' | 'swap'
export type ScheduleWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7

/** 调休 / 放假调整：`holiday` 当天停课，`swap` 当天按另一个星期的课表上课。 */
export interface ScheduleAdjustment {
  id: string
  /** YYYY-MM-DD (local date affected) */
  date: string
  kind: ScheduleAdjustmentKind
  /** When kind === 'swap', follow this weekday's classes (1=Mon .. 7=Sun). */
  sourceWeekday?: ScheduleWeekday | null
  /** Optional explicit source teaching week override when kind === 'swap'. */
  sourceWeek?: number | null
  /** Human-readable reason, e.g. '国庆放假' or '调休补周五课'. */
  label: string
}

export interface AdjustedDateSpec {
  suppressed: boolean
  effectiveWeekday: ScheduleWeekday
  effectiveWeek: number | null
  adjustment: ScheduleAdjustment | null
}

const MAX_SCHEDULE_WEEK = 60
const MAX_ADJUSTMENT_LABEL_CHARS = 80
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const RANGE_SEPARATOR_RE = /\s*[-~—–至到]\s*/g
const LIST_SEPARATOR_RE = /[,，、;；]+/
const SUB_TOKEN_SEPARATOR_RE = /[/\s]+/
const WEEK_TOKEN_RE = /^(\d+)$/
const WEEK_RANGE_RE = /^(\d+)-(\d+)$/

function isOddWeek(week: number): boolean {
  return week % 2 === 1
}

function detectExplicitParity(raw: string): 'odd' | 'even' | null {
  const text = raw.trim()
  if (!text) return null
  if (/[(（]\s*单\s*[)）]/.test(text) || /单\s*周/.test(text) || /单\s*$/.test(text)) return 'odd'
  if (/[(（]\s*双\s*[)）]/.test(text) || /双\s*周/.test(text) || /双\s*$/.test(text)) return 'even'
  return null
}

function stripWeekDecorations(raw: string): string {
  return raw
    .replace(/[(（]\s*[单双]\s*[)）]/g, ' ')
    .replace(/[单双]\s*周/g, ' ')
    .replace(/[单双]/g, ' ')
    .replace(/第/g, ' ')
    .replace(/周/g, ' ')
    .replace(/[()（）]/g, ' ')
    .trim()
}

function matchesParity(week: number, parity: 'odd' | 'even'): boolean {
  return parity === 'odd' ? isOddWeek(week) : !isOddWeek(week)
}

/**
 * 解析课表周次字符串，返回升序去重的周次数组。
 *
 * 支持 `1-16`、`1,3,5,7`、`1-16(单)`、`1-16单`、`1-16（双）`、`2-14双周`、
 * `1-8,10-16(双)`、`1-4(单),5-8(双)`、`第1-16周(单)` 等写法。
 *
 * 分段规则：先按逗号/顿号/分号拆段并逐段识别单双周标记（例如 `1-4(单),5-8(双)`
 * 分别产出 `1,3` 与 `6,8`）；仅当最后一段带有单双周标记且前面所有段均未单独标注时
 * （例如 `1-8,10-16(双)`），末尾标记作用于整串。空字符串在给出 `maxWeek` 时展开为
 * `1..maxWeek`；所有周次均限制在 `1..60`。
 */
export function parseScheduleWeekNumbers(weeksRaw: string, maxWeek?: number): number[] {
  const raw = typeof weeksRaw === 'string' ? weeksRaw.trim() : ''
  if (!raw) {
    if (typeof maxWeek !== 'number' || !Number.isInteger(maxWeek)) return []
    const cap = Math.min(maxWeek, MAX_SCHEDULE_WEEK)
    if (cap <= 0) return []
    return Array.from({ length: cap }, (_, index) => index + 1)
  }

  const rawSegments = raw
    .split(LIST_SEPARATOR_RE)
    .map((segment) => segment.trim())
    .filter(Boolean)
  if (rawSegments.length === 0) return []

  const segmentParities = rawSegments.map((segment) => detectExplicitParity(segment))
  const hasEarlierExplicitParity = segmentParities.slice(0, -1).some((parity) => parity !== null)
  const trailingWholeParity = !hasEarlierExplicitParity
    ? (segmentParities[segmentParities.length - 1] ?? null)
    : null

  const weeks = new Set<number>()

  rawSegments.forEach((segment, index) => {
    const parity = segmentParities[index] ?? trailingWholeParity
    const normalized = stripWeekDecorations(segment).replace(RANGE_SEPARATOR_RE, '-')
    for (const token of normalized.split(SUB_TOKEN_SEPARATOR_RE)) {
      const part = token.trim()
      if (!part) continue

      const rangeMatch = WEEK_RANGE_RE.exec(part)
      if (rangeMatch) {
        const start = Number(rangeMatch[1])
        const end = Number(rangeMatch[2])
        if (start >= 1 && end >= start) {
          const last = Math.min(end, MAX_SCHEDULE_WEEK)
          for (let week = start; week <= last; week += 1) {
            if (parity === null || matchesParity(week, parity)) weeks.add(week)
          }
        }
        continue
      }

      const singleMatch = WEEK_TOKEN_RE.exec(part)
      if (!singleMatch) continue
      const week = Number(singleMatch[1])
      if (week < 1 || week > MAX_SCHEDULE_WEEK) continue
      if (parity !== null && !matchesParity(week, parity)) continue
      weeks.add(week)
    }
  })

  return [...weeks].sort((a, b) => a - b)
}

/**
 * 推断周次语义：只有当所有显式单双周标记一致且不存在混合分段时才直接采信；
 * 否则根据解析结果判断（全单 -> `odd`，全双 -> `even`，连续区间/空/单周 -> `all`，其余 -> `custom`）。
 */
export function inferWeekParity(weeksRaw: string): WeekParity {
  const raw = typeof weeksRaw === 'string' ? weeksRaw.trim() : ''
  const rawSegments = raw
    .split(LIST_SEPARATOR_RE)
    .map((segment) => segment.trim())
    .filter(Boolean)
  const explicitParities = new Set(
    rawSegments
      .map((segment) => detectExplicitParity(segment))
      .filter((parity): parity is 'odd' | 'even' => parity !== null)
  )
  const hasEarlierExplicit = rawSegments
    .slice(0, -1)
    .some((segment) => detectExplicitParity(segment) !== null)
  const allSegmentsExplicit =
    rawSegments.length > 0 && rawSegments.every((segment) => detectExplicitParity(segment) !== null)

  if (explicitParities.size === 1 && (allSegmentsExplicit || !hasEarlierExplicit)) {
    return explicitParities.has('odd') ? 'odd' : 'even'
  }

  const weeks = parseScheduleWeekNumbers(weeksRaw)
  if (weeks.length <= 1) return 'all'
  if (weeks.every(isOddWeek)) return 'odd'
  if (weeks.every((week) => !isOddWeek(week))) return 'even'

  const first = weeks[0]!
  const last = weeks[weeks.length - 1]!
  return last - first + 1 === weeks.length ? 'all' : 'custom'
}

/** 单双周徽标文案；`all`/`custom` 不展示徽标。 */
export function formatWeekParityBadge(weeksRaw: string): string | null {
  const parity = inferWeekParity(weeksRaw)
  if (parity === 'odd') return '单周'
  if (parity === 'even') return '双周'
  return null
}

/**
 * 判断某个教学周是否命中周次字符串。
 * 空字符串且未提供 `maxWeek` 时按“每周都上课”处理（`week >= 1`）。
 */
export function matchesScheduleWeek(weeksRaw: string, week: number, maxWeek?: number): boolean {
  if (!Number.isInteger(week)) return false
  const raw = typeof weeksRaw === 'string' ? weeksRaw.trim() : ''
  if (!raw && maxWeek === undefined) return week >= 1
  return parseScheduleWeekNumbers(weeksRaw, maxWeek).includes(week)
}

/** 找到某个日期上的调休/放假规则；同日多条规则以最后一条有效规则为准，与 ICS 导出保持一致。 */
export function findAdjustmentForDate(
  adjustments: readonly ScheduleAdjustment[] | undefined,
  dateKey: string
): ScheduleAdjustment | null {
  if (!adjustments || adjustments.length === 0) return null
  const target = typeof dateKey === 'string' ? dateKey.trim() : ''
  if (!target) return null
  for (let index = adjustments.length - 1; index >= 0; index -= 1) {
    const adjustment = adjustments[index]
    if (!adjustment || typeof adjustment.date !== 'string') continue
    if (adjustment.date.trim() === target) return adjustment
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeDateKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  const match = DATE_KEY_RE.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const check = new Date(Date.UTC(year, month - 1, day))
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return trimmed
}

function toScheduleWeekday(value: unknown): ScheduleWeekday | null {
  switch (value) {
    case 1:
      return 1
    case 2:
      return 2
    case 3:
      return 3
    case 4:
      return 4
    case 5:
      return 5
    case 6:
      return 6
    case 7:
      return 7
    default:
      return null
  }
}

function normalizeSourceWeek(value: unknown): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < 1 || value > MAX_SCHEDULE_WEEK) return null
  return value
}

/**
 * 校验来自持久化 JSON 或用户输入的调休规则。
 * 非法输入返回 `null`，绝不抛异常；`label` 会 trim 并截断到 80 字符。
 */
export function validateScheduleAdjustment(input: unknown): ScheduleAdjustment | null {
  if (!isRecord(input)) return null

  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!id) return null

  const date = normalizeDateKey(input.date)
  if (!date) return null

  const kind = input.kind
  if (kind !== 'holiday' && kind !== 'swap') return null

  const rawLabel = typeof input.label === 'string' ? input.label.trim() : ''
  if (!rawLabel) return null
  const label = [...rawLabel].slice(0, MAX_ADJUSTMENT_LABEL_CHARS).join('')

  let sourceWeekday: ScheduleWeekday | null = null
  if (kind === 'swap') {
    sourceWeekday = toScheduleWeekday(input.sourceWeekday)
    if (sourceWeekday === null) return null
  }

  const sourceWeek = normalizeSourceWeek(input.sourceWeek)
  if (input.sourceWeek !== undefined && input.sourceWeek !== null && sourceWeek === null) {
    return null
  }

  return { id, date, kind, sourceWeekday, sourceWeek: sourceWeek, label }
}

/**
 * 把某天的默认星期/周次按调休规则换算：
 * - `holiday`：当天停课（`suppressed: true`），星期与周次保持原值便于展示；
 * - `swap`：改用 `sourceWeekday`（缺省沿用默认星期）与 `sourceWeek`（缺省沿用默认周次）。
 */
export function resolveAdjustedDateSpec(
  dateKey: string,
  defaultWeekday: ScheduleWeekday,
  defaultWeek: number | null,
  adjustments?: readonly ScheduleAdjustment[]
): AdjustedDateSpec {
  const adjustment = findAdjustmentForDate(adjustments, dateKey)
  if (!adjustment) {
    return {
      suppressed: false,
      effectiveWeekday: defaultWeekday,
      effectiveWeek: defaultWeek,
      adjustment: null
    }
  }

  if (adjustment.kind === 'holiday') {
    return {
      suppressed: true,
      effectiveWeekday: defaultWeekday,
      effectiveWeek: defaultWeek,
      adjustment
    }
  }

  const weekday = toScheduleWeekday(adjustment.sourceWeekday) ?? defaultWeekday
  const week =
    typeof adjustment.sourceWeek === 'number' &&
    Number.isInteger(adjustment.sourceWeek) &&
    adjustment.sourceWeek >= 1 &&
    adjustment.sourceWeek <= MAX_SCHEDULE_WEEK
      ? adjustment.sourceWeek
      : defaultWeek

  return {
    suppressed: false,
    effectiveWeekday: weekday,
    effectiveWeek: week,
    adjustment
  }
}
