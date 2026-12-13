import type { CourseSession } from './types'

export interface WeekPeriod {
  key: string
  label: string
  start: string
  end: string
  fixed: boolean
}

export const FIXED_WEEK_PERIODS: WeekPeriod[] = [
  { key: 'fixed-0', label: '第 1 节', start: '08:20', end: '10:00', fixed: true },
  { key: 'fixed-1', label: '第 2 节', start: '10:20', end: '12:00', fixed: true },
  { key: 'fixed-2', label: '第 3 节', start: '14:00', end: '15:40', fixed: true },
  { key: 'fixed-3', label: '第 4 节', start: '16:00', end: '17:40', fixed: true },
  { key: 'fixed-4', label: '第 5 节', start: '18:40', end: '20:20', fixed: true }
]

const FIXED_PERIOD_MATCH_WINDOWS: ReadonlyArray<{ start: string; end: string }> = [
  { start: '07:50', end: '09:59' },
  { start: '10:00', end: '12:15' },
  { start: '13:30', end: '15:59' },
  { start: '16:00', end: '18:10' },
  { start: '18:20', end: '20:20' }
]

function fixedPeriodIndex(session: CourseSession): number {
  return FIXED_PERIOD_MATCH_WINDOWS.findIndex(
    (window) => session.startTime >= window.start && session.startTime < window.end
  )
}

/**
 * 每个 session 只能归属于一个时间行：
 * - 开始时间落在标准五节教学时段窗口内（兼容 08:00/08:20、10:00/10:20 等高校作息）时归固定节次；
 * - 否则按完整开始/结束时间生成动态行。
 * 固定节次若匹配到同一作息时段，则直接显示该校真实起止时间，避免产生重叠空行。
 */
export function weekPeriodKey(session: CourseSession): string {
  const fixedIndex = fixedPeriodIndex(session)
  return fixedIndex >= 0
    ? FIXED_WEEK_PERIODS[fixedIndex]!.key
    : `time-${session.startTime}-${session.endTime}`
}

export function buildWeekPeriods(sessions: CourseSession[]): WeekPeriod[] {
  const fixedBounds = new Map<string, { start: string; end: string }>()
  const custom = new Map<string, WeekPeriod>()
  for (const session of sessions) {
    const fixedIdx = fixedPeriodIndex(session)
    if (fixedIdx >= 0) {
      const key = FIXED_WEEK_PERIODS[fixedIdx]!.key
      const existing = fixedBounds.get(key)
      if (!existing) {
        fixedBounds.set(key, { start: session.startTime, end: session.endTime })
      } else {
        fixedBounds.set(key, {
          start: session.startTime < existing.start ? session.startTime : existing.start,
          end: session.endTime > existing.end ? session.endTime : existing.end
        })
      }
      continue
    }
    const key = weekPeriodKey(session)
    if (custom.has(key)) continue
    custom.set(key, {
      key,
      label: `${session.startTime}–${session.endTime}`,
      start: session.startTime,
      end: session.endTime,
      fixed: false
    })
  }
  const fixedPeriods = FIXED_WEEK_PERIODS.map((period) => {
    const actual = fixedBounds.get(period.key)
    return actual ? { ...period, start: actual.start, end: actual.end } : period
  })
  return [...fixedPeriods, ...custom.values()].sort(
    (a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)
  )
}

export function sessionMatchesPeriod(session: CourseSession, period: WeekPeriod): boolean {
  return weekPeriodKey(session) === period.key
}

export interface WeekTimelineSession<T> {
  item: T
  session: CourseSession
  /** 距时间轴网格顶部的像素偏移。 */
  top: number
  /** 裁剪后的可见高度（像素）。 */
  height: number
}

export interface WeekTimelinePartition<T> {
  /** 与网格有交集、已裁剪到网格范围内的课程。 */
  visible: WeekTimelineSession<T>[]
  /** 完全落在网格之外（或时间无效）的课程，交给顶部溢出区展示。 */
  overflow: T[]
}

/**
 * 严格解析 `HH:mm`（允许 `8:00` 与 `08:00:00` 形式）。
 * 无法解析时返回 `null`，避免把脏数据当成 00:00 静默渲染。
 */
function parseTimelineMinutes(value: string): number | null {
  const parts = value.trim().split(':')
  const rawHour = parts[0]
  const rawMinute = parts[1]
  if (rawHour === undefined || rawMinute === undefined) return null
  if (!/^\d{1,2}$/.test(rawHour) || !/^\d{1,2}$/.test(rawMinute)) return null
  const hour = Number(rawHour)
  const minute = Number(rawMinute)
  if (hour > 47 || minute > 59) return null
  return hour * 60 + minute
}

/**
 * 把某天的排课按小时时间轴网格（`hourStart`–`hourEnd`）做裁剪与分区。
 *
 * - 与网格有交集的课程被裁剪到网格范围内并返回 `top`/`height`，
 *   真实起止时间仍由调用方保留在标签上；
 * - 完全落在网格之外的课程（含开始早于网格、结束晚于网格、以及无效/零长度时间）
 *   进入 `overflow`，由调用方在顶部溢出区展示，避免被静默丢弃。
 */
export function partitionWeekTimelineSessions<T>(
  items: readonly T[],
  getSession: (item: T) => CourseSession,
  hourStart: number,
  hourEnd: number,
  hourHeight: number
): WeekTimelinePartition<T> {
  const visible: WeekTimelineSession<T>[] = []
  const overflow: T[] = []
  const gridStart = hourStart * 60
  const gridEnd = hourEnd * 60
  const gridHeight = (hourEnd - hourStart) * hourHeight
  const gridUsable = hourHeight > 0 && gridEnd > gridStart && gridHeight > 0

  for (const item of items) {
    const session = getSession(item)
    const start = parseTimelineMinutes(session.startTime)
    const end = parseTimelineMinutes(session.endTime)
    if (!gridUsable || start === null || end === null || end <= start) {
      overflow.push(item)
      continue
    }
    if (end <= gridStart || start >= gridEnd) {
      overflow.push(item)
      continue
    }
    const visibleStart = Math.max(start, gridStart)
    const visibleEnd = Math.min(end, gridEnd)
    const rawTop = ((visibleStart - gridStart) / 60) * hourHeight
    const rawHeight = Math.max(24, ((visibleEnd - visibleStart) / 60) * hourHeight - 2)
    const height = Math.max(0, Math.min(gridHeight - rawTop, rawHeight))
    const top = Math.max(0, Math.min(rawTop, gridHeight - height))
    visible.push({ item, session, top, height })
  }

  return { visible, overflow }
}
