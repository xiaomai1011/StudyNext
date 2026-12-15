import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { COURSE_COLORS } from '@shared/constants'
import { parseCivilDateUtcMs } from '@shared/domain'
import { jwxtSemesterKey } from '@shared/jwxt-semester'
import { parseScheduleWeekNumbers } from '@shared/schedule-rules'
import type { CourseSession, JwxtCourse } from '@shared/types'
import {
  clearJwxtExamEnrichment,
  readJwxtCourses,
  readJwxtExams,
  readJwxtNotices,
  restoreJwxtCourseLink,
  withJwxtSavepoint,
  type JwxtCourseLinkRow
} from '../../storage/domain/jwxt'
import type { TransactionRunner } from '../../storage/domain/common'
import type { CourseRow, ExamRow } from '../../storage/rows'
import { DEFAULT_ZFSOFT_PERIODS } from './adapters/zfsoft-parsers'

export function normalizeCourseMatchName(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
}

export function areSemestersCompatible(a: string, b: string): boolean {
  const left = jwxtSemesterKey(a)
  const right = jwxtSemesterKey(b)
  return !left || !right || left === right
}

/** Teaching-class separators that may follow a repeated course name in `课程名-教学班名` labels. */
const CLASS_NAME_SEPARATORS = ['-', '_', ':', '：', '/', '·', '—', '–'] as const

/**
 * Normalizes a teaching-class label and strips a leading course-name prefix so
 * `程序设计基础-26计科10班(智能系统)` compares equal to `26计科10班(智能系统)`.
 * Any other label is returned as a plain normalized string.
 */
export function normalizeClassMatchName(className: string, courseName: string): string {
  const normalized = normalizeCourseMatchName(className)
  const prefix = normalizeCourseMatchName(courseName)
  if (!prefix || normalized.length <= prefix.length || !normalized.startsWith(prefix)) {
    return normalized
  }
  const remainder = normalized.slice(prefix.length)
  const separator = CLASS_NAME_SEPARATORS.find((candidate) => remainder.startsWith(candidate))
  return separator ? remainder.slice(separator.length) : normalized
}

/** Roman numerals that must never be treated as a school/platform abbreviation. */
const ROMAN_SUFFIX_TOKENS = new Set(['III', 'IV', 'VI', 'VII', 'VIII', 'IX', 'XI', 'XII'])
const YEAR_SUFFIX_PATTERN = /^20\d{2}(?:[-–]\d{2,4})?[春夏秋冬]?$/u
const UPPERCASE_SUFFIX_PATTERN = /^[A-Z]{3,12}$/
const PLATFORM_SUFFIX_PATTERN = /^(?:spoc|mooc|慕课|校本|在线|网课|公选|通识)$/iu
const BRACKETED_PLATFORM_SUFFIX_PATTERN = /^(?:spoc|mooc|慕课|校本|在线|网课)$/iu
const BASE_NAME_SEPARATORS = new Set<string>(['-', '_', '·', '—', '–', '/'])

function isNonDistinctiveSuffixToken(token: string, allowPublicLabels: boolean): boolean {
  const value = token.trim()
  if (!value) return false
  if (YEAR_SUFFIX_PATTERN.test(value)) return true
  if (UPPERCASE_SUFFIX_PATTERN.test(value) && !ROMAN_SUFFIX_TOKENS.has(value)) return true
  return allowPublicLabels
    ? PLATFORM_SUFFIX_PATTERN.test(value)
    : BRACKETED_PLATFORM_SUFFIX_PATTERN.test(value)
}

function stripTrailingBracketSuffix(value: string): string | null {
  const close = value.at(-1)
  if (close !== ')' && close !== '）') return null
  const start = Math.max(value.lastIndexOf('('), value.lastIndexOf('（'))
  if (start <= 0) return null
  const inner = value.slice(start + 1, -1)
  return isNonDistinctiveSuffixToken(inner, false) ? value.slice(0, start).trim() : null
}

function stripTrailingSeparatorSuffix(value: string): string | null {
  for (let index = value.length - 1; index > 0; index -= 1) {
    const char = value[index]
    if (!char || !BASE_NAME_SEPARATORS.has(char)) continue
    const token = value.slice(index + 1)
    if (!isNonDistinctiveSuffixToken(token, true)) continue
    const head = value.slice(0, index).trim()
    if (head) return head
  }
  return null
}

/**
 * Normalizes a course name for suffix-tolerant matching by stripping trailing
 * platform, school-abbreviation and term labels (`-ABC`, `-MOOC`, `-2026秋`,
 * `（校本）`) at most twice. Distinguishing suffixes such as `-实践`, `（上）`,
 * `-A`, `-III`, `-Web` are always preserved.
 */
export function normalizeCourseBaseName(raw: string): string {
  let value = raw.normalize('NFKC').trim()
  for (let round = 0; round < 2; round += 1) {
    const next = stripTrailingBracketSuffix(value) ?? stripTrailingSeparatorSuffix(value)
    if (next === null) break
    value = next
  }
  const stripped = normalizeCourseMatchName(value)
  return stripped.length >= 2 ? stripped : normalizeCourseMatchName(raw)
}

function autoCourseTarget(
  course: JwxtCourse,
  candidates: readonly CourseRow[]
): CourseRow | undefined {
  const matches = candidates.filter((row) => areSemestersCompatible(course.semester, row.semester))
  if (matches.length === 1) return matches[0]
  const teacher = normalizeCourseMatchName(course.teacher)
  const sameTeacher = teacher
    ? matches.filter((row) => normalizeCourseMatchName(row.teacher) === teacher)
    : []
  if (sameTeacher.length === 1) return sameTeacher[0]
  // Several teaching classes share this name/teacher (theory + lab, parallel classes).
  // Only an exact teaching-class match may break the tie; anything else stays unmerged.
  const pool = sameTeacher.length > 0 ? sameTeacher : matches
  const jwxtClass = normalizeClassMatchName(course.className ?? '', course.name)
  if (!jwxtClass) return undefined
  const classMatches = pool.filter(
    (row) =>
      normalizeClassMatchName(row.class_name ?? '', row.name) === jwxtClass ||
      normalizeCourseMatchName(row.class_name ?? '') === jwxtClass
  )
  return classMatches.length === 1 ? classMatches[0] : undefined
}

function planCourseTargets(
  courses: readonly JwxtCourse[],
  existing: readonly CourseRow[],
  links: ReadonlyMap<string, JwxtCourseLinkRow>
): Map<string, CourseRow> {
  const byId = new Map(existing.map((row) => [row.id, row]))
  const byName = new Map<string, CourseRow[]>()
  for (const row of existing) {
    if (row.source !== 'chaoxing' && row.source !== 'unipus') continue
    const name = normalizeCourseMatchName(row.name)
    if (!name) continue
    const matches = byName.get(name)
    if (matches) matches.push(row)
    else byName.set(name, [row])
  }
  const targets = new Map<string, CourseRow>()
  const occupied = new Set<string>()
  for (const course of courses) {
    const link = links.get(course.courseKey)
    if (link?.match_mode !== 'manual' || !link.target_course_id) continue
    const target = byId.get(link.target_course_id)
    if (target && !occupied.has(target.id)) {
      targets.set(course.courseKey, target)
      occupied.add(target.id)
    }
  }
  for (const course of courses) {
    const mode = links.get(course.courseKey)?.match_mode
    if (mode === 'unlinked' || mode === 'manual') continue
    // Always pass the complete candidate list so ambiguity is judged on the full
    // picture; ownership is checked only when claiming, which keeps the result
    // independent of JWXT course ordering.
    const target = autoCourseTarget(course, byName.get(normalizeCourseMatchName(course.name)) ?? [])
    if (target && !occupied.has(target.id)) {
      targets.set(course.courseKey, target)
      occupied.add(target.id)
    }
  }
  // Pass 3: suffix-tolerant fallback for names that only differ by a platform,
  // school or term label (e.g. `职业生涯规划` vs `职业生涯规划-MOOC`). A strict
  // bijection guard keeps this from ever guessing between two plausible rows.
  const jwxtBases = new Map<string, string>()
  for (const course of courses)
    jwxtBases.set(course.courseKey, normalizeCourseBaseName(course.name))
  const providerBases = new Map<string, string>()
  for (const row of existing) providerBases.set(row.id, normalizeCourseBaseName(row.name))
  for (const course of courses) {
    if (targets.has(course.courseKey)) continue
    const mode = links.get(course.courseKey)?.match_mode
    if (mode === 'manual' || mode === 'unlinked') continue
    const base = jwxtBases.get(course.courseKey) ?? ''
    if (base.length < 2) continue
    const jwxtTwins = courses.filter(
      (other) =>
        areSemestersCompatible(course.semester, other.semester) &&
        jwxtBases.get(other.courseKey) === base
    )
    if (jwxtTwins.length !== 1) continue
    const providerTwins = existing.filter(
      (row) =>
        (row.source === 'chaoxing' || row.source === 'unipus') &&
        areSemestersCompatible(course.semester, row.semester) &&
        providerBases.get(row.id) === base
    )
    if (providerTwins.length !== 1) continue
    const target = providerTwins[0]
    if (!target || occupied.has(target.id)) continue
    targets.set(course.courseKey, target)
    occupied.add(target.id)
  }
  return targets
}

function buildSemesterStartByTerm(
  courses: readonly JwxtCourse[],
  semesterStartRows: readonly Pick<
    CourseRow,
    'id' | 'semester' | 'semester_start' | 'schedule_source'
  >[],
  existing: readonly Pick<CourseRow, 'id' | 'semester'>[],
  linkRows: readonly JwxtCourseLinkRow[]
): Map<string, string> {
  const votes = new Map<string, Map<string, { count: number; fromLink: boolean }>>()
  const add = (
    semester: string | null | undefined,
    start: string | null | undefined,
    fromLink = false
  ) => {
    if (!semester || !start || parseCivilDateUtcMs(start) === null) return
    const key = jwxtSemesterKey(semester)
    if (!key) return
    const counts = votes.get(key) ?? new Map<string, { count: number; fromLink: boolean }>()
    const current = counts.get(start) ?? { count: 0, fromLink: false }
    counts.set(start, { count: current.count + 1, fromLink: current.fromLink || fromLink })
    votes.set(key, counts)
  }
  for (const course of courses) add(course.semester, course.semesterStart)
  const existingById = new Map(existing.map((row) => [row.id, row]))
  // 已由教务接管、且学习通已把开学日期写入 `previous_semester_start` 的课程行：
  // 它自己的旧 `semester_start` 已过期，不能再参与投票压过更新后的日期。
  const supersededByLink = new Set<string>()
  for (const link of linkRows) {
    const target = link.target_course_id ? existingById.get(link.target_course_id) : undefined
    if (!target || !link.previous_semester_start) continue
    if (parseCivilDateUtcMs(link.previous_semester_start) === null) continue
    supersededByLink.add(target.id)
  }
  for (const row of semesterStartRows) {
    if (row.schedule_source === 'jwxt' && supersededByLink.has(row.id)) continue
    add(row.semester, row.semester_start)
  }
  for (const link of linkRows) {
    const targetSemester = link.target_course_id
      ? existingById.get(link.target_course_id)?.semester
      : undefined
    add(targetSemester, link.previous_semester_start, true)
  }
  const result = new Map<string, string>()
  for (const [key, counts] of votes) {
    // 票数优先；平票时学习通最新写回的 previous_semester_start 胜过教务行里
    // 由历史投票推断出来的旧日期，最后才用“日期较新”兜底。
    const best = [...counts.entries()].sort(
      (a, b) =>
        b[1].count - a[1].count ||
        Number(b[1].fromLink) - Number(a[1].fromLink) ||
        (parseCivilDateUtcMs(b[0]) ?? 0) - (parseCivilDateUtcMs(a[0]) ?? 0)
    )[0]
    if (best) result.set(key, best[0])
  }
  return result
}

const DEFAULT_START_SET = new Set<string>(DEFAULT_ZFSOFT_PERIODS.map(([start]) => start))
const DEFAULT_END_SET = new Set<string>(DEFAULT_ZFSOFT_PERIODS.map(([, end]) => end))

export function isCalibratableDefaultSession(session: {
  startTime: string
  endTime: string
  timeSource?: CourseSession['timeSource']
}): boolean {
  if (session.timeSource === 'official') return false
  return DEFAULT_START_SET.has(session.startTime) && DEFAULT_END_SET.has(session.endTime)
}

export interface CampusBellCalibration {
  slots: ReadonlyMap<string, readonly [string, string]>
  starts: ReadonlyMap<string, string>
  ends: ReadonlyMap<string, string>
}

interface BellSessionTime {
  weekday: number
  startTime: string
  endTime: string
  weeks: ReadonlySet<number>
  timeSource?: CourseSession['timeSource']
}

function normalizeBellClock(raw: string): string {
  const match = /^(\d{1,2}):(\d{1,2})$/u.exec(raw.trim())
  if (!match) return ''
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return ''
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

function clockMinutes(value: string): number | null {
  const normalized = normalizeBellClock(value)
  if (!normalized) return null
  const [hour, minute] = normalized.split(':').map(Number)
  return (hour ?? 0) * 60 + (minute ?? 0)
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function parseStoredSchedule(raw: string | null | undefined): BellSessionTime[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const result: BellSessionTime[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const weekday = Number(row.weekday)
      const startTime = typeof row.startTime === 'string' ? normalizeBellClock(row.startTime) : ''
      const endTime = typeof row.endTime === 'string' ? normalizeBellClock(row.endTime) : ''
      const start = clockMinutes(startTime)
      const end = clockMinutes(endTime)
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) continue
      if (start === null || end === null || start >= end) continue
      const weeks = new Set(
        parseScheduleWeekNumbers(typeof row.weeks === 'string' ? row.weeks : '')
      )
      const timeSource =
        row.timeSource === 'official' || row.timeSource === 'default' ? row.timeSource : undefined
      result.push({
        weekday,
        startTime,
        endTime,
        weeks,
        ...(timeSource ? { timeSource } : {})
      })
    }
    return result
  } catch {
    return []
  }
}

function mergeBellSessions(sessions: readonly BellSessionTime[]): BellSessionTime[] {
  const merged = new Map<
    string,
    {
      weekday: number
      startTime: string
      endTime: string
      weeks: Set<number>
      timeSource?: CourseSession['timeSource']
    }
  >()
  for (const session of sessions) {
    const key = `${session.weekday}|${session.startTime}|${session.endTime}`
    const existing = merged.get(key)
    if (existing) {
      for (const week of session.weeks) existing.weeks.add(week)
      if (session.timeSource === 'official') existing.timeSource = 'official'
      else if (!existing.timeSource && session.timeSource) existing.timeSource = session.timeSource
    } else {
      merged.set(key, {
        weekday: session.weekday,
        startTime: session.startTime,
        endTime: session.endTime,
        weeks: new Set(session.weeks),
        ...(session.timeSource ? { timeSource: session.timeSource } : {})
      })
    }
  }
  return [...merged.values()]
}

function addVote<K>(tally: Map<K, number>, key: K): void {
  tally.set(key, (tally.get(key) ?? 0) + 1)
}

interface SlotVote {
  startTime: string
  endTime: string
  count: number
}

interface SemesterBellAccumulator {
  slots: Map<string, Map<string, SlotVote>>
  starts: Map<string, Map<string, number>>
  ends: Map<string, Map<string, number>>
}

function resolveBoundaryVote(
  defaultTime: string,
  tally: ReadonlyMap<string, number>
): string | null {
  const defaultMinutes = clockMinutes(defaultTime) ?? 0
  const ranked = [...tally.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1]
    const deviationA = Math.abs((clockMinutes(a[0]) ?? 0) - defaultMinutes)
    const deviationB = Math.abs((clockMinutes(b[0]) ?? 0) - defaultMinutes)
    if (deviationA !== deviationB) return deviationA - deviationB
    return compareText(a[0], b[0])
  })
  return ranked[0]?.[0] ?? null
}

export function buildCampusBellCalibration(
  courses: readonly JwxtCourse[],
  targets: ReadonlyMap<string, CourseRow>,
  links: ReadonlyMap<string, JwxtCourseLinkRow>
): Map<string, CampusBellCalibration> {
  const accumulators = new Map<string, SemesterBellAccumulator>()
  for (const course of courses) {
    const target = targets.get(course.courseKey)
    if (!target) continue
    if (!areSemestersCompatible(course.semester, target.semester)) continue
    const link = links.get(course.courseKey)
    let referenceJson: string | null | undefined
    if (link && link.target_course_id === target.id && link.previous_schedule_json) {
      referenceJson = link.previous_schedule_json
    } else if (target.schedule_source !== 'jwxt') {
      referenceJson = target.schedule_json
    } else {
      continue
    }
    const referenceSessions = mergeBellSessions(parseStoredSchedule(referenceJson))
    if (!referenceSessions.length) continue
    const jwxtSessions = mergeBellSessions(
      course.schedule
        .filter((session) => isCalibratableDefaultSession(session))
        .map((session) => ({
          weekday: session.weekday,
          startTime: session.startTime,
          endTime: session.endTime,
          weeks: new Set(parseScheduleWeekNumbers(session.weeks)),
          ...(session.timeSource ? { timeSource: session.timeSource } : {})
        }))
    )
    if (!jwxtSessions.length) continue
    const semesterKey = jwxtSemesterKey(course.semester)
    const accumulator = accumulators.get(semesterKey) ?? {
      slots: new Map<string, Map<string, SlotVote>>(),
      starts: new Map<string, Map<string, number>>(),
      ends: new Map<string, Map<string, number>>()
    }
    accumulators.set(semesterKey, accumulator)
    const jwxtByWeekday = new Map<number, BellSessionTime[]>()
    for (const session of jwxtSessions) {
      const list = jwxtByWeekday.get(session.weekday)
      if (list) list.push(session)
      else jwxtByWeekday.set(session.weekday, [session])
    }
    const referenceByWeekday = new Map<number, BellSessionTime[]>()
    for (const session of referenceSessions) {
      const list = referenceByWeekday.get(session.weekday)
      if (list) list.push(session)
      else referenceByWeekday.set(session.weekday, [session])
    }
    for (const [weekday, jwxtSlots] of jwxtByWeekday) {
      const referenceSlots = referenceByWeekday.get(weekday)
      if (!referenceSlots?.length) continue
      const compatibleReferences = new Map<BellSessionTime, BellSessionTime[]>()
      const compatibleJwxt = new Map<BellSessionTime, BellSessionTime[]>()
      for (const jwxtSlot of jwxtSlots) {
        const jwxtStart = clockMinutes(jwxtSlot.startTime)
        const jwxtEnd = clockMinutes(jwxtSlot.endTime)
        if (jwxtStart === null || jwxtEnd === null) continue
        const jwxtDuration = jwxtEnd - jwxtStart
        for (const reference of referenceSlots) {
          const refStart = clockMinutes(reference.startTime)
          const refEnd = clockMinutes(reference.endTime)
          if (refStart === null || refEnd === null) continue
          const refDuration = refEnd - refStart
          if (
            Math.abs(refStart - jwxtStart) > 90 ||
            Math.abs(refEnd - jwxtEnd) > 90 ||
            Math.abs(refDuration - jwxtDuration) > 45
          ) {
            continue
          }
          if (jwxtSlot.weeks.size > 0 && reference.weeks.size > 0) {
            let sharesWeek = false
            for (const week of jwxtSlot.weeks) {
              if (reference.weeks.has(week)) {
                sharesWeek = true
                break
              }
            }
            if (!sharesWeek) continue
          }
          const refs = compatibleReferences.get(jwxtSlot) ?? []
          refs.push(reference)
          compatibleReferences.set(jwxtSlot, refs)
          const slots = compatibleJwxt.get(reference) ?? []
          slots.push(jwxtSlot)
          compatibleJwxt.set(reference, slots)
        }
      }
      for (const jwxtSlot of jwxtSlots) {
        const compatible = compatibleReferences.get(jwxtSlot)
        if (compatible?.length !== 1) continue
        const reference = compatible[0]
        if (!reference) continue
        if (compatibleJwxt.get(reference)?.length !== 1) continue
        const jwxtStart = clockMinutes(jwxtSlot.startTime)
        const jwxtEnd = clockMinutes(jwxtSlot.endTime)
        if (jwxtStart === null || jwxtEnd === null) continue
        const jwxtDuration = jwxtEnd - jwxtStart
        const slotKey = `${jwxtSlot.startTime}|${jwxtSlot.endTime}`
        const slotTally = accumulator.slots.get(slotKey) ?? new Map<string, SlotVote>()
        const pairKey = `${reference.startTime}|${reference.endTime}`
        const existing = slotTally.get(pairKey)
        if (existing) existing.count += 1
        else
          slotTally.set(pairKey, {
            startTime: reference.startTime,
            endTime: reference.endTime,
            count: 1
          })
        accumulator.slots.set(slotKey, slotTally)
        if (jwxtDuration <= 150) {
          const startTally = accumulator.starts.get(jwxtSlot.startTime) ?? new Map<string, number>()
          addVote(startTally, reference.startTime)
          accumulator.starts.set(jwxtSlot.startTime, startTally)
          const endTally = accumulator.ends.get(jwxtSlot.endTime) ?? new Map<string, number>()
          addVote(endTally, reference.endTime)
          accumulator.ends.set(jwxtSlot.endTime, endTally)
        }
      }
    }
  }
  const result = new Map<string, CampusBellCalibration>()
  for (const [semesterKey, accumulator] of accumulators) {
    const slots = new Map<string, readonly [string, string]>()
    for (const [slotKey, tally] of accumulator.slots) {
      const [defaultStart = '', defaultEnd = ''] = slotKey.split('|')
      const defaultStartMinutes = clockMinutes(defaultStart) ?? 0
      const defaultEndMinutes = clockMinutes(defaultEnd) ?? 0
      const ranked = [...tally.values()].sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count
        const deviationA =
          Math.abs((clockMinutes(a.startTime) ?? 0) - defaultStartMinutes) +
          Math.abs((clockMinutes(a.endTime) ?? 0) - defaultEndMinutes)
        const deviationB =
          Math.abs((clockMinutes(b.startTime) ?? 0) - defaultStartMinutes) +
          Math.abs((clockMinutes(b.endTime) ?? 0) - defaultEndMinutes)
        if (deviationA !== deviationB) return deviationA - deviationB
        return compareText(`${a.startTime}|${a.endTime}`, `${b.startTime}|${b.endTime}`)
      })
      const best = ranked[0]
      if (best) slots.set(slotKey, [best.startTime, best.endTime])
    }
    const starts = new Map<string, string>()
    for (const [jwxtStart, tally] of accumulator.starts) {
      const resolved = resolveBoundaryVote(jwxtStart, tally)
      if (resolved) starts.set(jwxtStart, resolved)
    }
    const ends = new Map<string, string>()
    for (const [jwxtEnd, tally] of accumulator.ends) {
      const resolved = resolveBoundaryVote(jwxtEnd, tally)
      if (resolved) ends.set(jwxtEnd, resolved)
    }
    if (slots.size || starts.size || ends.size) result.set(semesterKey, { slots, starts, ends })
  }
  return result
}

function withoutTimeSource(session: CourseSession): CourseSession {
  if (!('timeSource' in session)) return session
  const clean = { ...session }
  delete clean.timeSource
  return clean
}

export function calibrateJwxtSchedule(
  schedule: readonly CourseSession[],
  calibration?: CampusBellCalibration | null
): CourseSession[] {
  if (!calibration) return schedule.map(withoutTimeSource)
  return schedule.map((session) => {
    const clean = withoutTimeSource(session)
    if (!isCalibratableDefaultSession(session)) return clean
    const slot = calibration.slots.get(`${session.startTime}|${session.endTime}`)
    const mappedStart = slot?.[0] ?? calibration.starts.get(session.startTime) ?? session.startTime
    const mappedEnd = slot?.[1] ?? calibration.ends.get(session.endTime) ?? session.endTime
    const start = clockMinutes(mappedStart)
    const end = clockMinutes(mappedEnd)
    if (start === null || end === null || start >= end) return clean
    if (mappedStart === session.startTime && mappedEnd === session.endTime) return clean
    return { ...clean, startTime: mappedStart, endTime: mappedEnd }
  })
}

function mergeCourses(db: DatabaseSync, nowIso: string): void {
  const courses = readJwxtCourses(db)
  const existing = db
    .prepare("SELECT * FROM courses WHERE source <> 'jwxt'")
    .all() as unknown as CourseRow[]
  const linkRows = db
    .prepare('SELECT * FROM jwxt_course_links ORDER BY jwxt_course_key')
    .all() as unknown as JwxtCourseLinkRow[]
  const links = new Map(linkRows.map((row) => [row.jwxt_course_key, row]))
  const plannedTargets = planCourseTargets(courses, existing, links)
  // Release old ownership before claiming any new target. This also handles
  // swaps between two targets without saving somebody else's JWXT schedule.
  for (const link of linkRows) {
    if (link.target_course_id !== plannedTargets.get(link.jwxt_course_key)?.id)
      restoreJwxtCourseLink(db, link)
  }
  db.exec(`
    DELETE FROM jwxt_course_links WHERE match_mode = 'auto'
      AND jwxt_course_key NOT IN (SELECT course_key FROM jwxt_courses)
  `)
  // Re-read after releasing old links so restored semester_start values and
  // persisted standalone JWXT dates are reflected in this merge pass.
  const refreshedExisting = db
    .prepare("SELECT * FROM courses WHERE source <> 'jwxt'")
    .all() as unknown as CourseRow[]
  const refreshedLinkRows = db
    .prepare('SELECT * FROM jwxt_course_links ORDER BY jwxt_course_key')
    .all() as unknown as JwxtCourseLinkRow[]
  const refreshedLinks = new Map(refreshedLinkRows.map((row) => [row.jwxt_course_key, row]))
  const targets = planCourseTargets(courses, refreshedExisting, refreshedLinks)
  const calibrationBySemester = buildCampusBellCalibration(courses, targets, refreshedLinks)
  const semesterStartRows = db
    .prepare(
      'SELECT id, semester, semester_start, schedule_source FROM courses WHERE semester_start IS NOT NULL'
    )
    .all() as unknown as Pick<CourseRow, 'id' | 'semester' | 'semester_start' | 'schedule_source'>[]
  const semesterStartByTerm = buildSemesterStartByTerm(
    courses,
    semesterStartRows,
    refreshedExisting,
    refreshedLinkRows
  )

  const upsertLink = db.prepare(`
    INSERT INTO jwxt_course_links (jwxt_course_key, target_course_id, match_mode, updated_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(jwxt_course_key) DO UPDATE SET
      target_course_id = excluded.target_course_id, match_mode = excluded.match_mode, updated_at = excluded.updated_at
  `)
  const backup = db.prepare(`
    UPDATE jwxt_course_links SET (previous_schedule_json, previous_semester_start, previous_max_week) =
      (SELECT schedule_json, semester_start, max_week FROM courses WHERE id = target_course_id)
    WHERE jwxt_course_key = ? AND previous_schedule_json IS NULL
  `)
  const updateSchedule = db.prepare(`
    UPDATE courses SET schedule_json = ?, semester_start = COALESCE(?, semester_start), max_week = ?, schedule_source = 'jwxt', updated_at = ?
    WHERE id = ?
  `)
  const enrich = db.prepare(`
    UPDATE courses SET credit = ?, course_nature = ?, updated_at = ? WHERE id = ?
  `)
  const upsertStandalone = db.prepare(`
    INSERT INTO courses
      (id, external_id, name, code, teacher, semester, class_name, credit, course_nature,
       schedule_json, semester_start, max_week, schedule_source, category, color, source, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'jwxt', '教务系统', ?, 'jwxt', ?, ?)
    ON CONFLICT(source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
      name = excluded.name, code = excluded.code, teacher = excluded.teacher, semester = excluded.semester,
      class_name = excluded.class_name, credit = excluded.credit, course_nature = excluded.course_nature,
      schedule_json = excluded.schedule_json,
      semester_start = COALESCE(excluded.semester_start, courses.semester_start),
      max_week = excluded.max_week,
      schedule_source = excluded.schedule_source, updated_at = excluded.updated_at
  `)
  for (const course of courses) {
    const target = targets.get(course.courseKey)
    const link = refreshedLinks.get(course.courseKey)
    const mode = link?.match_mode ?? 'auto'
    const targetId = target?.id ?? (mode === 'manual' ? (link?.target_course_id ?? null) : null)
    upsertLink.run(course.courseKey, targetId, mode, nowIso)
    const calibration = calibrationBySemester.get(jwxtSemesterKey(course.semester))
    const schedule = JSON.stringify(calibrateJwxtSchedule(course.schedule, calibration))
    if (target) {
      enrich.run(course.credit, course.courseNature, nowIso, target.id)
      if (course.schedule.length > 0) {
        const compatibleTarget = areSemestersCompatible(course.semester, target.semester)
        const previousStart =
          link && link.target_course_id === target.id ? link.previous_semester_start : null
        const effectiveStart =
          course.semesterStart ??
          (compatibleTarget
            ? target.schedule_source === 'jwxt' && parseCivilDateUtcMs(previousStart) !== null
              ? previousStart
              : (target.semester_start ?? previousStart)
            : null) ??
          semesterStartByTerm.get(jwxtSemesterKey(course.semester)) ??
          null
        backup.run(course.courseKey)
        updateSchedule.run(schedule, effectiveStart, course.maxWeek, nowIso, target.id)
      }
    } else {
      const hash = createHash('sha256').update(course.courseKey).digest().readUInt32BE(0)
      const color = COURSE_COLORS[hash % COURSE_COLORS.length] ?? COURSE_COLORS[0]
      const effectiveStart =
        course.semesterStart ?? semesterStartByTerm.get(jwxtSemesterKey(course.semester)) ?? null
      upsertStandalone.run(
        randomUUID(),
        course.courseKey,
        course.name,
        course.code,
        course.teacher,
        course.semester,
        course.className,
        course.credit,
        course.courseNature,
        schedule,
        effectiveStart,
        course.maxWeek,
        color,
        nowIso,
        nowIso
      )
    }
  }
  db.exec(`
    DELETE FROM courses WHERE source = 'jwxt'
      AND (external_id IS NULL OR external_id NOT IN (SELECT course_key FROM jwxt_courses)
        OR external_id IN (SELECT jwxt_course_key FROM jwxt_course_links WHERE target_course_id IN (
          SELECT id FROM courses WHERE source <> 'jwxt'
        )))
      AND NOT EXISTS (SELECT 1 FROM study_notes WHERE course_id = courses.id)
      AND NOT EXISTS (SELECT 1 FROM tasks WHERE course_id = courses.id)
      AND NOT EXISTS (SELECT 1 FROM course_chapters WHERE course_id = courses.id)
      AND NOT EXISTS (SELECT 1 FROM materials WHERE course_id = courses.id)
  `)
}

function mergeExams(db: DatabaseSync, nowIso: string): void {
  clearJwxtExamEnrichment(db)
  const existing = db
    .prepare("SELECT * FROM exams WHERE source <> 'jwxt' AND start_at IS NOT NULL ORDER BY id")
    .all() as unknown as ExamRow[]
  const matches = new Map<string, ExamRow[]>()
  for (const row of existing) {
    const name = normalizeCourseMatchName(row.course_name ?? '')
    if (!name) continue
    const candidates = matches.get(name)
    if (candidates) candidates.push(row)
    else matches.set(name, [row])
  }
  const enrich = db.prepare(`
    UPDATE exams SET location = COALESCE(?, location), campus = COALESCE(?, campus),
      seat_number = COALESCE(?, seat_number), jwxt_exam_id = ?, updated_at = ?
    WHERE id = ?
  `)
  const upsert = db.prepare(`
    INSERT INTO exams (id, external_id, title, course_name, start_at, end_at, location, campus, seat_number, mode, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'jwxt', ?)
    ON CONFLICT(source, external_id) DO UPDATE SET
      title = excluded.title, course_name = excluded.course_name, start_at = excluded.start_at, end_at = excluded.end_at,
      location = excluded.location, campus = excluded.campus, seat_number = excluded.seat_number,
      mode = excluded.mode, updated_at = excluded.updated_at
  `)
  const occupied = new Set<string>()
  for (const exam of readJwxtExams(db)) {
    const start = Date.parse(exam.startAt ?? '')
    let best: ExamRow | undefined
    let bestDistance = 2 * 60 * 60_000
    for (const row of matches.get(normalizeCourseMatchName(exam.courseName)) ?? []) {
      if (occupied.has(row.id)) continue
      const distance = Math.abs(start - Date.parse(row.start_at ?? ''))
      if (distance <= bestDistance && (!best || distance < bestDistance)) {
        best = row
        bestDistance = distance
      }
    }
    if (best) {
      occupied.add(best.id)
      enrich.run(exam.location, exam.campus, exam.seatNumber, exam.id, nowIso, best.id)
    } else {
      upsert.run(
        randomUUID(),
        'jwxt:' + exam.id,
        exam.title,
        exam.courseName,
        exam.startAt,
        exam.endAt,
        exam.location,
        exam.campus,
        exam.seatNumber,
        exam.mode,
        nowIso
      )
    }
  }
  // If an offline exam becomes a duplicate, move its local note link to the
  // surviving exam before deleting the projection. Expired offline exams are detached.
  db.exec(`
    UPDATE study_notes SET exam_id = (
      SELECT target.id FROM exams AS target JOIN exams AS old ON old.external_id = 'jwxt:' || target.jwxt_exam_id
      WHERE old.id = study_notes.exam_id AND target.source <> 'jwxt'
    ) WHERE exam_id IN (
      SELECT id FROM exams WHERE source = 'jwxt' AND (
        external_id NOT IN (SELECT 'jwxt:' || id FROM jwxt_exams)
        OR external_id IN (SELECT 'jwxt:' || jwxt_exam_id FROM exams WHERE jwxt_exam_id IS NOT NULL)
      )
    );
    DELETE FROM exams WHERE source = 'jwxt' AND (
      external_id NOT IN (SELECT 'jwxt:' || id FROM jwxt_exams)
      OR external_id IN (SELECT 'jwxt:' || jwxt_exam_id FROM exams WHERE jwxt_exam_id IS NOT NULL)
    );
  `)
}

function mergeNotices(db: DatabaseSync, nowIso: string): void {
  const upsert = db.prepare(`
    INSERT INTO app_notices (id, external_id, title, body, published_at, is_read, url, source, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 'jwxt', ?)
    ON CONFLICT(source, external_id) DO UPDATE SET
      title = excluded.title, body = excluded.body, published_at = excluded.published_at,
      url = excluded.url, updated_at = excluded.updated_at
  `)
  for (const notice of readJwxtNotices(db)) {
    upsert.run(
      randomUUID(),
      'jwxt:' + notice.id,
      notice.title,
      notice.body,
      notice.publishedAt,
      notice.url,
      nowIso
    )
  }
  db.exec(`
    DELETE FROM app_notices WHERE source = 'jwxt'
      AND external_id NOT IN (SELECT 'jwxt:' || id FROM jwxt_notices)
  `)
}

export function applyJwxtMerge(
  db: DatabaseSync,
  nowIso: string,
  modules: { schedule?: boolean; exams?: boolean; notices?: boolean } = {
    schedule: true,
    exams: true,
    notices: true
  },
  runWithTx: TransactionRunner = (work) => withJwxtSavepoint(db, work)
): void {
  if (!modules.schedule && !modules.exams && !modules.notices) return
  runWithTx(() => {
    if (modules.schedule) mergeCourses(db, nowIso)
    if (modules.exams) mergeExams(db, nowIso)
    if (modules.notices) mergeNotices(db, nowIso)
  })
}
