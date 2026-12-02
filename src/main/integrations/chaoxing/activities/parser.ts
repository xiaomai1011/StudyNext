import type {
  CourseActivityCourse,
  CourseActivityDraft,
  CourseActivityHistorySummary,
  CourseActivityKind,
  CourseActivityRequirement,
  CourseActivityStatus
} from './types'
import { isAllowedPortalUrl } from '@shared/portal-url'

const MAX_ACTIVITY_ROWS = 2000
const MAX_HISTORY_ROWS = 5000
const SECONDS_THRESHOLD = 100_000_000_000
const NUMERIC_ID = /^\d{1,20}$/
const DATE_TIME_PATTERN =
  /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/

export class CourseActivityPayloadError extends Error {
  constructor(
    readonly code: 'PARSE' | 'RATE_LIMITED' | 'NOT_LOGGED_IN' | 'UNEXPECTED',
    message: string
  ) {
    super(message)
    this.name = 'CourseActivityPayloadError'
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readValue(record: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = record[key]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return null
}

function readString(record: Record<string, unknown>, keys: string[]): string | null {
  const value = readValue(record, keys)
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function readNumber(record: Record<string, unknown>, keys: string[]): number | null {
  const value = readValue(record, keys)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function sanitizeTitle(value: string | null, fallback: string): string {
  if (!value) return fallback
  const stripped = value
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
  if (!stripped) return fallback
  return stripped.length > 200 ? `${stripped.slice(0, 200)}…` : stripped
}

/**
 * 学习通时间戳同时存在秒与毫秒两种格式。仅做数值归一化，不接受时区不明的字符串。
 * 0 在平台语义中常表示“无结束时间”，统一返回 null。
 */
export function normalizePlatformTimestamp(value: unknown): number | null {
  let raw: number | null = null
  if (typeof value === 'number') raw = value
  else if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) raw = parsed
  }
  if (raw === null || !Number.isFinite(raw) || raw <= 0) return null
  return raw < SECONDS_THRESHOLD ? Math.round(raw * 1000) : Math.round(raw)
}

/** 将平台 `YYYY-MM-DD HH:mm:ss`（北京时间）转成可入库的 ISO UTC 字符串。 */
export function parsePlatformDateTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = DATE_TIME_PATTERN.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  const millisecond = match[7] ? Number(match[7].padEnd(3, '0')) : 0
  if (
    !Number.isInteger(year) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    millisecond > 999
  ) {
    return null
  }
  const localMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond)
  const localDate = new Date(localMs)
  if (
    localDate.getUTCFullYear() !== year ||
    localDate.getUTCMonth() !== month - 1 ||
    localDate.getUTCDate() !== day ||
    localDate.getUTCHours() !== hour ||
    localDate.getUTCMinutes() !== minute ||
    localDate.getUTCSeconds() !== second ||
    localDate.getUTCMilliseconds() !== millisecond
  ) {
    return null
  }
  return new Date(localMs - 8 * 60 * 60 * 1000).toISOString()
}

function isoFromMs(value: number | null): string | null {
  if (value === null) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function deriveStatus(
  startMs: number | null,
  endMs: number | null,
  nowMs: number | null,
  platformStatus: number | null
): CourseActivityStatus {
  if (nowMs !== null && endMs !== null && nowMs >= endMs) return 'ended'
  if (nowMs !== null && startMs !== null && nowMs < startMs) return 'scheduled'
  if (platformStatus === 2) return 'ended'
  if (nowMs !== null && startMs !== null && (endMs === null || nowMs < endMs)) return 'active'
  if (platformStatus === 1) return 'active'
  return 'unknown'
}

/** 活动类型映射。只有平台明确支持的 2/74 签到类型才细分为拍照/二维码等。 */
function classifyKind(
  platformType: number | null,
  otherId: number | null,
  ifPhoto: number | null
): CourseActivityKind {
  if (platformType !== null && platformType !== 2 && platformType !== 74) return 'other'
  if (platformType === null) return 'unknown'
  if (otherId === null) return 'unknown'
  if (otherId === 0) {
    if (ifPhoto === null) return 'ordinary'
    return ifPhoto === 1 ? 'photo' : 'ordinary'
  }
  if (otherId === 2) return 'qr'
  if (otherId === 3) return 'gesture'
  if (otherId === 4) return 'position'
  if (otherId === 5) return 'code'
  return 'unknown'
}

function buildRequirements(
  kind: CourseActivityKind,
  otherId: number | null,
  ifPhoto: number | null,
  ifOpenAddress: number | null,
  faceFlag: number | null
): CourseActivityRequirement[] {
  if (kind === 'other') return []
  const requirements: CourseActivityRequirement[] = []
  if (ifPhoto === null || ifOpenAddress === null || faceFlag === null) {
    requirements.push('unknown')
  }
  if (kind === 'photo') requirements.push('photo')
  if (kind === 'qr') requirements.push('qr')
  if (kind === 'gesture' || kind === 'code') requirements.push('code')
  if (kind === 'position') requirements.push('location')
  if (ifOpenAddress === 1) requirements.push('location')
  if (faceFlag === 1) requirements.push('face')
  if (otherId === 4 && !requirements.includes('location')) requirements.push('location')
  return [...new Set(requirements)]
}

export function buildActivityExternalId(courseKey: string, activeId: string): string {
  return `${courseKey}:${activeId}`
}

export function buildCourseEntryUrl(course: CourseActivityCourse): string {
  if (course.entryUrl && isAllowedPortalUrl(course.entryUrl)) return course.entryUrl
  return `https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=${encodeURIComponent(
    course.courseId
  )}&clazzid=${encodeURIComponent(course.clazzId)}`
}

export function buildActivityListUrl(course: CourseActivityCourse, nowMs: number): string {
  return `https://mobilelearn.chaoxing.com/v2/apis/active/student/activelist?fid=0&courseId=${encodeURIComponent(
    course.courseId
  )}&classId=${encodeURIComponent(course.clazzId)}&showNotStartedActive=0&_=${Math.floor(nowMs)}`
}

export function buildActivityDetailUrl(activeId: string): string {
  return `https://mobilelearn.chaoxing.com/v2/apis/active/getPPTActiveInfo?activeId=${encodeURIComponent(
    activeId
  )}`
}

export function buildAttendanceHistoryUrl(course: CourseActivityCourse, puid: string): string {
  return `https://mobilelearn.chaoxing.com/v2/apis/signStat/getActiveList?courseId=${encodeURIComponent(
    course.courseId
  )}&classId=${encodeURIComponent(course.clazzId)}&puid=${encodeURIComponent(
    puid
  )}&pageSize=9999&duid=&denc=`
}

export function assertActivityCourse(course: CourseActivityCourse): void {
  if (!NUMERIC_ID.test(course.courseId) || !NUMERIC_ID.test(course.clazzId)) {
    throw new CourseActivityPayloadError('PARSE', '课程标识不是学习通数字 ID，已拒绝请求。')
  }
  if (course.courseKey !== `${course.courseId}:${course.clazzId}`) {
    throw new CourseActivityPayloadError('PARSE', '课程标识不一致，已拒绝请求。')
  }
}

export interface ActivityListParseResult {
  activities: CourseActivityDraft[]
  skipped: number
}

/** 解析活动列表 JSON。单行异常只跳过该行并计数，不因一条脏数据丢弃整门课。 */
export function parseActivityListPayload(
  payload: unknown,
  course: CourseActivityCourse,
  options: { now?: Date } = {}
): ActivityListParseResult {
  assertActivityCourse(course)
  const root = asRecord(payload)
  if (!root) throw new CourseActivityPayloadError('PARSE', '活动列表响应不是对象。')
  const data = asRecord(root.data)
  if (root.data === null) {
    throw new CourseActivityPayloadError(
      'RATE_LIMITED',
      '学习通活动列表返回空数据，可能请求过于频繁。'
    )
  }
  const rows = data ? readValue(data, ['activeList']) : readValue(root, ['activeList'])
  if (!Array.isArray(rows)) {
    throw new CourseActivityPayloadError('PARSE', '活动列表响应缺少 activeList 数组。')
  }
  if (rows.length > MAX_ACTIVITY_ROWS) {
    throw new CourseActivityPayloadError(
      'PARSE',
      `活动列表超过 ${MAX_ACTIVITY_ROWS} 条，已拒绝解析。`
    )
  }

  const now = options.now ?? new Date()
  const serverNow = data
    ? normalizePlatformTimestamp(readValue(data, ['nowTime', 'nowtime']))
    : null
  const localNow = Number.isNaN(now.getTime()) ? null : now.getTime()
  const nowMs = serverNow ?? localNow
  const entryUrl = buildCourseEntryUrl(course)
  const byActiveId = new Map<string, CourseActivityDraft>()
  let skipped = 0

  for (const rowValue of rows) {
    const row = asRecord(rowValue)
    if (!row) {
      skipped += 1
      continue
    }
    const activeId = readString(row, ['activeId', 'id', 'aid', 'activeid'])
    if (!activeId) {
      skipped += 1
      continue
    }
    const platformType = readNumber(row, ['activeType', 'type'])
    const otherId = readNumber(row, ['otherId', 'other_id'])
    const ifPhoto = readNumber(row, ['ifphoto', 'ifPhoto'])
    const kind = classifyKind(platformType, otherId, ifPhoto)
    const startMs = normalizePlatformTimestamp(readValue(row, ['startTime', 'starttime']))
    const endMs = normalizePlatformTimestamp(readValue(row, ['endTime', 'endtime']))
    const platformStatus = readNumber(row, ['status'])
    const isSignIn = platformType === 2 || platformType === 74
    const userStatus = isSignIn ? readNumber(row, ['userStatus', 'userstatus']) : null
    const participation =
      userStatus === 1 || userStatus === 2 ? ('completed' as const) : ('unknown' as const)
    const participationLabel = isSignIn
      ? userStatus === 1
        ? '已签到'
        : userStatus === 2
          ? '教师代签'
          : null
      : null
    const draft: CourseActivityDraft = {
      externalId: buildActivityExternalId(course.courseKey, activeId),
      courseKey: course.courseKey,
      courseId: course.courseId,
      clazzId: course.clazzId,
      courseName: course.courseName,
      activeId,
      title: sanitizeTitle(readString(row, ['nameOne', 'name', 'title']), '未命名活动'),
      kind,
      status: deriveStatus(startMs, endMs, nowMs, platformStatus),
      participation,
      participationLabel,
      requirements: buildRequirements(kind, otherId, ifPhoto, null, null),
      startAt: isoFromMs(startMs),
      endAt: isoFromMs(endMs),
      completedAt: null,
      sourceUrl: entryUrl,
      source: 'chaoxing',
      platformType,
      platformOtherId: otherId
    }
    const previous = byActiveId.get(activeId)
    byActiveId.set(activeId, previous ? mergeDraft(previous, draft) : draft)
  }

  const activities = [...byActiveId.values()].sort(compareActivities)
  return { activities, skipped }
}

function mergeDraft(previous: CourseActivityDraft, next: CourseActivityDraft): CourseActivityDraft {
  return {
    ...previous,
    ...next,
    title: next.title === '未命名活动' ? previous.title : next.title,
    courseName: next.courseName ?? previous.courseName,
    startAt: next.startAt ?? previous.startAt,
    endAt: next.endAt ?? previous.endAt,
    platformType: next.platformType ?? previous.platformType,
    platformOtherId: next.platformOtherId ?? previous.platformOtherId,
    participation: next.participation === 'unknown' ? previous.participation : next.participation,
    participationLabel: next.participationLabel ?? previous.participationLabel,
    completedAt: next.completedAt ?? previous.completedAt,
    requirements: next.requirements.length > 0 ? next.requirements : previous.requirements
  }
}

function compareActivities(a: CourseActivityDraft, b: CourseActivityDraft): number {
  const aTime = a.startAt ? Date.parse(a.startAt) : Number.NEGATIVE_INFINITY
  const bTime = b.startAt ? Date.parse(b.startAt) : Number.NEGATIVE_INFINITY
  if (aTime !== bTime) return bTime - aTime
  return a.externalId.localeCompare(b.externalId)
}

/**
 * 解析活动详情。activeId/courseId/classId 任一不一致都视为平台返回了错误对象，
 * 避免把别的活动错误地合并到当前课程。
 */
export function parseActivityDetailPayload(
  payload: unknown,
  candidate: CourseActivityDraft,
  course: CourseActivityCourse,
  options: { now?: Date } = {}
): CourseActivityDraft {
  assertActivityCourse(course)
  const root = asRecord(payload)
  if (!root) throw new CourseActivityPayloadError('PARSE', '活动详情响应不是对象。')
  const resultCode = readNumber(root, ['result'])
  if (resultCode !== null && resultCode !== 1) {
    throw new CourseActivityPayloadError('PARSE', '学习通未返回活动详情。')
  }
  const data = asRecord(root.data)
  if (!data) throw new CourseActivityPayloadError('PARSE', '活动详情响应缺少 data。')

  const activeId = readString(data, ['activeId', 'id'])
  if (!activeId) throw new CourseActivityPayloadError('PARSE', '活动详情缺少 activeId。')
  if (activeId !== candidate.activeId) {
    throw new CourseActivityPayloadError('PARSE', '活动详情 activeId 与列表不一致。')
  }
  const detailCourseId = readString(data, ['courseId'])
  if (detailCourseId !== null && detailCourseId !== course.courseId) {
    throw new CourseActivityPayloadError('PARSE', '活动详情 courseId 与课程不一致。')
  }
  const detailClassId = readString(data, ['classId', 'clazzid'])
  if (detailClassId !== null && detailClassId !== course.clazzId) {
    throw new CourseActivityPayloadError('PARSE', '活动详情 classId 与课程不一致。')
  }

  const platformType = readNumber(data, ['activeType', 'type']) ?? candidate.platformType
  const otherId = readNumber(data, ['otherId', 'other_id']) ?? candidate.platformOtherId
  const ifPhoto = readNumber(data, ['ifphoto', 'ifPhoto'])
  const ifOpenAddress = readNumber(data, ['ifopenAddress', 'ifOpenAddress'])
  const faceFlag = readNumber(data, ['openCheckFaceFlag', 'openCheckFace'])
  const kind = classifyKind(platformType, otherId, ifPhoto)

  const startMs =
    normalizePlatformTimestamp(readValue(data, ['starttime', 'startTime'])) ??
    (candidate.startAt ? Date.parse(candidate.startAt) : null)
  const endMs =
    normalizePlatformTimestamp(readValue(data, ['endtime', 'endTime'])) ??
    (candidate.endAt ? Date.parse(candidate.endAt) : null)
  const serverNow = normalizePlatformTimestamp(readValue(data, ['nowTime', 'nowtime']))
  const now = options.now ?? new Date()
  const nowMs = serverNow ?? (Number.isNaN(now.getTime()) ? null : now.getTime())
  const status = deriveStatus(startMs, endMs, nowMs, null)

  return {
    ...candidate,
    title: sanitizeTitle(readString(data, ['nameOne', 'name', 'title']), candidate.title),
    kind,
    status,
    requirements: buildRequirements(kind, otherId, ifPhoto, ifOpenAddress, faceFlag),
    startAt: isoFromMs(startMs) ?? candidate.startAt,
    endAt: isoFromMs(endMs) ?? candidate.endAt,
    platformType,
    platformOtherId: otherId
  }
}

/**
 * 解析个人签到历史。平台 result !== 1 或没有可核验数据时必须返回 available=false，
 * 不能把它当成“没有签到记录”。
 */
export function parseAttendanceHistoryPayload(
  payload: unknown,
  course: CourseActivityCourse
): CourseActivityHistorySummary {
  assertActivityCourse(course)
  const root = asRecord(payload)
  if (!root) {
    return {
      available: false,
      complete: false,
      total: null,
      returned: 0,
      message: '签到历史响应无法解析。',
      records: []
    }
  }
  const resultCode = readNumber(root, ['result'])
  if (resultCode !== 1) {
    const rawMessage = readString(root, ['errorMsg', 'msg', 'message'])
    const message =
      rawMessage === '无此用户数据'
        ? '平台未返回该账号可核验的签到记录。'
        : rawMessage
          ? `平台未返回签到记录：${rawMessage.slice(0, 200)}`
          : '平台未返回签到记录。'
    return { available: false, complete: false, total: null, returned: 0, message, records: [] }
  }
  const data = asRecord(root.data)
  if (!data) {
    return {
      available: false,
      complete: false,
      total: null,
      returned: 0,
      message: '签到历史响应缺少 data。',
      records: []
    }
  }
  const rows = readValue(data, ['list'])
  if (!Array.isArray(rows)) {
    return {
      available: false,
      complete: false,
      total: null,
      returned: 0,
      message: '签到历史响应缺少记录列表。',
      records: []
    }
  }
  if (rows.length > MAX_HISTORY_ROWS) {
    throw new CourseActivityPayloadError(
      'PARSE',
      `签到历史超过 ${MAX_HISTORY_ROWS} 条，已拒绝解析。`
    )
  }
  const totalRaw = readNumber(data, ['total'])
  const total = totalRaw !== null && totalRaw >= 0 ? totalRaw : null
  const entryUrl = buildCourseEntryUrl(course)
  const byActiveId = new Map<string, CourseActivityDraft>()
  let skipped = 0

  for (const rowValue of rows) {
    const row = asRecord(rowValue)
    if (!row) {
      skipped += 1
      continue
    }
    const activeId = readString(row, ['activeid', 'activeId', 'id'])
    if (!activeId) {
      skipped += 1
      continue
    }
    const platformType = readNumber(row, ['activeType', 'type'])
    if (platformType !== null && platformType !== 2 && platformType !== 74) {
      skipped += 1
      continue
    }
    const otherId = readNumber(row, ['other_id', 'otherId'])
    const ifPhoto = readNumber(row, ['ifphoto', 'ifPhoto'])
    const kind = classifyKind(platformType, otherId, ifPhoto)
    const userStatus = readNumber(row, ['userStatus', 'userstatus'])
    const participation =
      userStatus === 1 || userStatus === 2 ? ('completed' as const) : ('unknown' as const)
    const participationLabel = userStatus === 1 ? '已签到' : userStatus === 2 ? '教师代签' : null
    const draft: CourseActivityDraft = {
      externalId: buildActivityExternalId(course.courseKey, activeId),
      courseKey: course.courseKey,
      courseId: course.courseId,
      clazzId: course.clazzId,
      courseName: course.courseName,
      activeId,
      title: sanitizeTitle(readString(row, ['name', 'nameOne', 'title']), '未命名活动'),
      kind,
      status: 'ended',
      participation,
      participationLabel,
      requirements: buildRequirements(kind, otherId, ifPhoto, null, null),
      startAt: parsePlatformDateTime(readValue(row, ['starttime', 'startTime'])),
      endAt: null,
      completedAt: parsePlatformDateTime(readValue(row, ['submittime', 'submitTime'])),
      sourceUrl: entryUrl,
      source: 'chaoxing',
      platformType,
      platformOtherId: otherId
    }
    const previous = byActiveId.get(activeId)
    byActiveId.set(activeId, previous ? mergeDraft(previous, draft) : draft)
  }

  const records = [...byActiveId.values()].sort((a, b) => {
    const aTime = a.completedAt ? Date.parse(a.completedAt) : Number.NEGATIVE_INFINITY
    const bTime = b.completedAt ? Date.parse(b.completedAt) : Number.NEGATIVE_INFINITY
    return bTime - aTime
  })
  const returned = records.length + skipped
  const complete = total !== null && records.length >= total && skipped === 0
  return {
    available: true,
    complete,
    total,
    returned,
    message:
      total !== null && returned < total
        ? `平台返回记录不完整（${returned}/${total}），未标记为完整历史。`
        : null,
    records
  }
}
