import type { Course, CourseSession } from './types'
import { matchesScheduleWeek, parseScheduleWeekNumbers } from './schedule-rules'
import type { ScheduleAdjustment } from './schedule-rules'
import { getCourseSemester } from './semesters'
import type { ScheduleIcsExportOptions } from './types'

export interface IcsExportOptions extends ScheduleIcsExportOptions {
  calendarName?: string | undefined
  now?: Date | undefined
  timeZone?: string | undefined
  /** 放假 / 调休规则；缺省时导出行为与历史版本完全一致。 */
  adjustments?: readonly ScheduleAdjustment[] | undefined
}

export interface IcsExportResult {
  content: string
  eventCount: number
  courseCount: number
  skippedCourses: string[]
  suggestedFilename: string
}

const DEFAULT_CALENDAR_NAME = '学习通课表'
const DEFAULT_TIME_ZONE = 'Asia/Shanghai'
const DEFAULT_REMINDER_MINUTES = 30
const MAX_FILENAME_CHARS = 80
const WEEKDAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const

const UTF8_ENCODER = new TextEncoder()

export function sanitizeIcsFilename(name: string): string {
  const withoutExt = name.trim().replace(/\.ics$/i, '')
  const cleaned = withoutExt
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/[-.\s]+$/g, '')
    .replace(/^[-.\s]+/g, '')
    .replace(/\s*-\s*/g, (match) => (match.includes(' ') ? ' - ' : '-'))
    .replace(/-{2,}/g, '-')
    .trim()

  if (!cleaned || /^[.\-\s]+$/.test(cleaned)) {
    return 'studynext-schedule'
  }
  const chars = [...cleaned]
  if (chars.length <= MAX_FILENAME_CHARS) return cleaned
  return (
    chars
      .slice(0, MAX_FILENAME_CHARS)
      .join('')
      .replace(/[-.\s]+$/g, '') || 'studynext-schedule'
  )
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

function foldIcsLine(line: string): string {
  if (UTF8_ENCODER.encode(line).length <= 75) return line
  const parts: string[] = []
  let current = ''
  let currentBytes = 0
  let limit = 75
  for (const ch of line) {
    const chBytes = UTF8_ENCODER.encode(ch).length
    if (currentBytes + chBytes > limit && current.length > 0) {
      parts.push(current)
      current = ` ${ch}`
      currentBytes = 1 + chBytes
      limit = 75
    } else {
      current += ch
      currentBytes += chBytes
    }
  }
  if (current.length > 0) parts.push(current)
  return parts.join('\r\n')
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  )
}

function createOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
}

function resolveTimeZone(raw?: string): { timeZone: string; formatter: Intl.DateTimeFormat } {
  const candidate = raw?.trim() || DEFAULT_TIME_ZONE
  try {
    return { timeZone: candidate, formatter: createOffsetFormatter(candidate) }
  } catch (error) {
    if (!(error instanceof RangeError) || candidate === DEFAULT_TIME_ZONE) throw error
    return { timeZone: DEFAULT_TIME_ZONE, formatter: createOffsetFormatter(DEFAULT_TIME_ZONE) }
  }
}

function parseIsoDateParts(raw: string | null | undefined): {
  year: number
  month: number
  day: number
} | null {
  if (!raw) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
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
  return { year, month, day }
}

function parseClockTime(
  raw: string
): { hour: number; minute: number; totalMinutes: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute, totalMinutes: hour * 60 + minute }
}

function formatDateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatDateCompact(year: number, month: number, day: number): string {
  return `${year}${String(month).padStart(2, '0')}${String(day).padStart(2, '0')}`
}

function isValidWeekdayNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 7
}

/** 过滤掉无法落地的持久化数据，避免一条坏规则污染整份日历。 */
function normalizeAdjustments(
  raw: readonly ScheduleAdjustment[] | undefined
): ScheduleAdjustment[] {
  if (!raw || raw.length === 0) return []
  const result: ScheduleAdjustment[] = []
  for (const adjustment of raw) {
    if (!adjustment || typeof adjustment !== 'object') continue
    const date = typeof adjustment.date === 'string' ? adjustment.date.trim() : ''
    if (!parseIsoDateParts(date)) continue
    if (adjustment.kind !== 'holiday' && adjustment.kind !== 'swap') continue
    result.push({ ...adjustment, date })
  }
  return result
}

function getTimeZoneOffsetMs(utcDate: Date, formatter: Intl.DateTimeFormat): number {
  const parts = formatter.formatToParts(utcDate)
  const read = (type: string): number =>
    Number(parts.find((item) => item.type === type)?.value ?? 0)
  let hour = read('hour')
  if (hour === 24) hour = 0
  const zonedAsUtc = Date.UTC(
    read('year'),
    read('month') - 1,
    read('day'),
    hour,
    read('minute'),
    read('second')
  )
  return zonedAsUtc - utcDate.getTime()
}

function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  formatter: Intl.DateTimeFormat
): Date {
  const naiveUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0)
  const firstGuess = new Date(naiveUtcMs)
  const offset1 = getTimeZoneOffsetMs(firstGuess, formatter)
  const refined = new Date(naiveUtcMs - offset1)
  const offset2 = getTimeZoneOffsetMs(refined, formatter)
  return new Date(naiveUtcMs - offset2)
}

// Escape each non-safe UTF-16 code unit, including the escape marker and field delimiter.
function encodeUidPart(value: string): string {
  return value.replace(
    /[^a-zA-Z0-9-]/g,
    (ch) => `_${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

function courseUidKey(course: Course): string {
  const identity = encodeUidPart(course.externalId?.trim() || course.id)
  // Always include the local ID so a course has the same UID in full and filtered exports.
  return `${identity}.${encodeUidPart(course.id)}`
}

function formatClockCompact(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}${String(minute).padStart(2, '0')}`
}

function buildDescription(
  course: Course,
  session: CourseSession,
  week: number,
  prefix: string | null
): string {
  const lines: string[] = []
  if (prefix) lines.push(prefix)
  const teacher = course.teacher.trim()
  if (teacher) lines.push(`教师：${teacher}`)
  const weekdayLabel = WEEKDAY_NAMES[session.weekday] ?? `周${session.weekday}`
  lines.push(`第${week}周 · ${weekdayLabel} ${session.startTime.trim()}-${session.endTime.trim()}`)
  lines.push('学习通课表 · 由 StudyNext 导出')
  return lines.join('\n')
}

export function exportCoursesScheduleToIcs(
  courses: readonly Course[],
  options: IcsExportOptions = {}
): IcsExportResult {
  const calendarName = options.calendarName?.trim() || DEFAULT_CALENDAR_NAME
  const { timeZone, formatter } = resolveTimeZone(options.timeZone)
  const dtstamp = formatUtcTimestamp(options.now ?? new Date())
  const reminderMinutes =
    options.reminderMinutes === undefined
      ? DEFAULT_REMINDER_MINUTES
      : options.reminderMinutes !== null && options.reminderMinutes > 0
        ? Math.round(options.reminderMinutes)
        : null

  const { courseId, semester } = options
  const scopedCourses = courses.filter(
    (course) =>
      (!courseId || course.id === courseId) &&
      (!semester || semester === 'all' || getCourseSemester(course) === semester)
  )

  const adjustments = normalizeAdjustments(options.adjustments)
  const adjustmentByDate = new Map<string, ScheduleAdjustment>()
  for (const adjustment of adjustments) adjustmentByDate.set(adjustment.date, adjustment)

  // 同一天只认最后一条有效规则；无效的 swap（缺少合法 sourceWeekday）不得吞掉原生日课表。
  const suppressedDates = new Set<string>()
  const swapAdjustments: ScheduleAdjustment[] = []
  for (const adjustment of adjustments) {
    if (adjustmentByDate.get(adjustment.date) !== adjustment) continue
    if (adjustment.kind === 'holiday') {
      suppressedDates.add(adjustment.date)
      continue
    }
    if (!isValidWeekdayNumber(adjustment.sourceWeekday)) continue
    suppressedDates.add(adjustment.date)
    swapAdjustments.push(adjustment)
  }

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//StudyNext//Course Schedule Export//ZH-CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
    `X-WR-TIMEZONE:${escapeIcsText(timeZone)}`
  ]

  const skippedCourses: string[] = []
  const seenUids = new Set<string>()
  let eventCount = 0
  let courseCount = 0

  for (const course of scopedCourses) {
    const startParts = parseIsoDateParts(course.semesterStart)
    if (!startParts || course.schedule.length === 0) {
      skippedCourses.push(course.name)
      continue
    }

    const baseDateUtc = new Date(Date.UTC(startParts.year, startParts.month - 1, startParts.day))
    const baseDow = baseDateUtc.getUTCDay() === 0 ? 7 : baseDateUtc.getUTCDay()
    const week1MondayMs = baseDateUtc.getTime() - (baseDow - 1) * 86_400_000
    const uidKey = courseUidKey(course)
    let courseEvents = 0

    const emitEvent = (spec: {
      session: CourseSession
      week: number
      year: number
      month: number
      day: number
      startClock: { hour: number; minute: number }
      endClock: { hour: number; minute: number }
      occurrenceKey: string
      descriptionPrefix: string | null
    }): void => {
      const location = spec.session.location.trim()
      const start = formatClockCompact(spec.startClock.hour, spec.startClock.minute)
      const end = formatClockCompact(spec.endClock.hour, spec.endClock.minute)
      const uid = `studynext-${uidKey}.${spec.occurrenceKey}-${start}-${end}.${encodeUidPart(location)}@studynext.local`
      if (seenUids.has(uid)) return
      seenUids.add(uid)

      const dtStart = zonedWallTimeToUtc(
        spec.year,
        spec.month,
        spec.day,
        spec.startClock.hour,
        spec.startClock.minute,
        formatter
      )
      const dtEnd = zonedWallTimeToUtc(
        spec.year,
        spec.month,
        spec.day,
        spec.endClock.hour,
        spec.endClock.minute,
        formatter
      )

      lines.push('BEGIN:VEVENT')
      lines.push(`UID:${uid}`)
      lines.push(`DTSTAMP:${dtstamp}`)
      lines.push(`DTSTART:${formatUtcTimestamp(dtStart)}`)
      lines.push(`DTEND:${formatUtcTimestamp(dtEnd)}`)
      lines.push(`SUMMARY:${escapeIcsText(course.name)}`)
      if (location) lines.push(`LOCATION:${escapeIcsText(location)}`)
      lines.push(
        `DESCRIPTION:${escapeIcsText(
          buildDescription(course, spec.session, spec.week, spec.descriptionPrefix)
        )}`
      )
      if (reminderMinutes !== null) {
        lines.push('BEGIN:VALARM')
        lines.push('ACTION:DISPLAY')
        lines.push(`DESCRIPTION:${escapeIcsText(`${course.name} 即将开始`)}`)
        lines.push(`TRIGGER:-PT${reminderMinutes}M`)
        lines.push('END:VALARM')
      }
      lines.push('END:VEVENT')
      courseEvents += 1
      eventCount += 1
    }

    for (const session of course.schedule) {
      if (!Number.isInteger(session.weekday) || session.weekday < 1 || session.weekday > 7) {
        continue
      }
      const startClock = parseClockTime(session.startTime)
      const endClock = parseClockTime(session.endTime)
      if (!startClock || !endClock || endClock.totalMinutes <= startClock.totalMinutes) {
        continue
      }
      const weeks = parseScheduleWeekNumbers(session.weeks, course.maxWeek)
      if (weeks.length === 0) continue

      for (const week of weeks) {
        const eventDayUtc = new Date(
          week1MondayMs + ((week - 1) * 7 + (session.weekday - 1)) * 86_400_000
        )
        const y = eventDayUtc.getUTCFullYear()
        const m = eventDayUtc.getUTCMonth() + 1
        const d = eventDayUtc.getUTCDate()
        // 放假或调休当天：原生日课表让位给调整规则（调休课在下面的独立循环里展开）。
        if (suppressedDates.has(formatDateKey(y, m, d))) continue

        emitEvent({
          session,
          week,
          year: y,
          month: m,
          day: d,
          startClock,
          endClock,
          occurrenceKey: `w${week}-d${session.weekday}`,
          descriptionPrefix: null
        })
      }
    }

    for (const adjustment of swapAdjustments) {
      const swapParts = parseIsoDateParts(adjustment.date)
      if (!swapParts) continue
      const sourceWeekday = adjustment.sourceWeekday
      if (!isValidWeekdayNumber(sourceWeekday)) continue

      const swapDateUtc = new Date(Date.UTC(swapParts.year, swapParts.month - 1, swapParts.day))
      const offsetDays = Math.round((swapDateUtc.getTime() - week1MondayMs) / 86_400_000)
      const computedWeek = Math.floor(offsetDays / 7) + 1
      const maxWeek =
        typeof course.maxWeek === 'number' && Number.isInteger(course.maxWeek) && course.maxWeek > 0
          ? course.maxWeek
          : null
      // 调休当天本身必须落在本课程的有效学期范围内，避免历史学期课程被 sourceWeek 拉入今年补课日。
      if (computedWeek < 1 || (maxWeek !== null && computedWeek > maxWeek)) continue
      const explicitWeek = adjustment.sourceWeek
      const week =
        typeof explicitWeek === 'number' && Number.isInteger(explicitWeek)
          ? explicitWeek
          : computedWeek
      if (week < 1 || (maxWeek !== null && week > maxWeek)) continue

      for (const session of course.schedule) {
        if (session.weekday !== sourceWeekday) continue
        const startClock = parseClockTime(session.startTime)
        const endClock = parseClockTime(session.endTime)
        if (!startClock || !endClock || endClock.totalMinutes <= startClock.totalMinutes) {
          continue
        }
        if (!matchesScheduleWeek(session.weeks, week, course.maxWeek)) continue

        emitEvent({
          session,
          week,
          year: swapParts.year,
          month: swapParts.month,
          day: swapParts.day,
          startClock,
          endClock,
          occurrenceKey: `swap-${formatDateCompact(swapParts.year, swapParts.month, swapParts.day)}-w${week}-d${sourceWeekday}`,
          descriptionPrefix: `[调休：${adjustment.label}]`
        })
      }
    }

    if (courseEvents > 0) {
      courseCount += 1
    } else {
      skippedCourses.push(course.name)
    }
  }

  lines.push('END:VCALENDAR')

  return {
    content: `${lines.map(foldIcsLine).join('\r\n')}\r\n`,
    eventCount,
    courseCount,
    skippedCourses,
    suggestedFilename: `${sanitizeIcsFilename(calendarName)}.ics`
  }
}
