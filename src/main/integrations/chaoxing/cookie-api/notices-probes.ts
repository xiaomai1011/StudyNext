import type { ChaoxingNoticeRecord } from '../parsers'
import { buildChaoxingUrl, isNumericId, isPlatformToken, safeHttpsUrl } from './http'
import {
  asRecord,
  normalizeWhitespace,
  readFirstBoolean,
  readFirstNonNegativeInt,
  readFirstNumber,
  readFirstString,
  readNumberValue,
  stripTags,
  toIsoTimestamp
} from './parse-utils'
import type { ChaoxingSemesterRecord, ChaoxingTaskStatus, UnknownRecord } from './types'

/**
 * 课程公告 / 消息（`/courseapi/msg-list`）、学期列表（`/mycourse/getsemesterlist`）
 * 与作业/考试红点探针（`/api/workexam/redpoint`、`/api/task-status`）的地址构造与纯解析器。
 */

const MAX_MESSAGES_LIMIT = 100

// ---------------------------------------------------------------------------
// 课程公告 / 消息
// ---------------------------------------------------------------------------

export function buildCourseMessagesUrl(
  clazzId: string,
  limit: number = 20,
  offset: number = 0
): string | null {
  if (!isNumericId(clazzId)) return null
  const safeLimit = Number.isFinite(limit)
    ? Math.min(MAX_MESSAGES_LIMIT, Math.max(1, Math.trunc(limit)))
    : 20
  const safeOffset = Number.isFinite(offset) ? Math.min(10_000, Math.max(0, Math.trunc(offset))) : 0
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/courseapi/msg-list', [
    ['clazzid', clazzId],
    ['limit', String(safeLimit)],
    ['offset', String(safeOffset)]
  ])
}

function collectMessageItems(raw: unknown): UnknownRecord[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is UnknownRecord => asRecord(item) !== null)
  }
  const root = asRecord(raw)
  if (!root) return []
  const candidates: unknown[] = [
    root.data,
    root.list,
    root.msgList,
    root.msglist,
    root.messages,
    root.items,
    root.result
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter((item): item is UnknownRecord => asRecord(item) !== null)
    }
    const record = asRecord(candidate)
    if (!record) continue
    for (const key of [
      'list',
      'msgList',
      'msglist',
      'messages',
      'items',
      'data',
      'rows'
    ] as const) {
      const nested = record[key]
      if (Array.isArray(nested)) {
        return nested.filter((item): item is UnknownRecord => asRecord(item) !== null)
      }
    }
  }
  return []
}

/**
 * 解析课程消息列表为 StudyNext 的通知结构。
 * externalId 固定为 `course-msg:<平台消息 id>`；缺少 id 的条目直接跳过，
 * 避免生成不稳定的通知主键。
 */
export function parseCourseMessagesJson(
  raw: unknown,
  courseName?: string | null
): ChaoxingNoticeRecord[] {
  const items = collectMessageItems(raw)
  const result: ChaoxingNoticeRecord[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const messageId = readFirstString(item, [
      'id',
      'msgId',
      'msgid',
      'messageId',
      'messageid',
      'uuid'
    ])
    if (!messageId) continue
    const title = readFirstString(item, ['title', 'subject', 'msgTitle', 'msgtitle', 'name'])
    if (!title) continue
    const externalId = `course-msg:${messageId}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const bodySource = readFirstString(item, [
      'content',
      'body',
      'msgContent',
      'msgcontent',
      'text'
    ])
    const body = bodySource ? normalizeWhitespace(stripTags(bodySource)).slice(0, 500) : ''
    const sender = readFirstString(item, [
      'createrName',
      'creatername',
      'sender',
      'senderName',
      'sendername',
      'userName',
      'username',
      'teacherName'
    ])
    const publishedAt =
      toIsoTimestamp(
        item.publishTime ??
          item.sendTime ??
          item.createTime ??
          item.insertTime ??
          item.msgTime ??
          item.time
      ) ?? ''
    const readValue = readFirstBoolean(item, ['isread', 'isRead', 'read', 'hasRead'])
    const url = safeHttpsUrl(readFirstString(item, ['url', 'link', 'msgUrl', 'msgurl']))
    const explicitCourseName = readFirstString(item, ['courseName', 'coursename'])
    const resolvedCourseName = explicitCourseName ?? courseName ?? null
    result.push({
      externalId,
      title,
      body,
      category: resolvedCourseName ? 'course' : 'notice',
      sender: sender ?? null,
      courseName: resolvedCourseName,
      publishedAt,
      read: readValue,
      url
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// 学期列表与作业/考试红点探针
// ---------------------------------------------------------------------------

export function buildSemesterListUrl(): string {
  return 'https://mooc1-api.chaoxing.com/mycourse/getsemesterlist'
}

function collectSemesterItems(raw: unknown): UnknownRecord[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is UnknownRecord => asRecord(item) !== null)
  }
  const root = asRecord(raw)
  if (!root) return []
  for (const candidate of [root.data, root.list, root.semesters, root.semesterList, root.result]) {
    if (Array.isArray(candidate)) {
      return candidate.filter((item): item is UnknownRecord => asRecord(item) !== null)
    }
    const record = asRecord(candidate)
    if (!record) continue
    for (const key of ['list', 'semesters', 'semesterList', 'data', 'items'] as const) {
      const nested = record[key]
      if (Array.isArray(nested)) {
        return nested.filter((item): item is UnknownRecord => asRecord(item) !== null)
      }
    }
  }
  return []
}

export function parseSemesterListJson(raw: unknown): ChaoxingSemesterRecord[] {
  const items = collectSemesterItems(raw)
  const result: ChaoxingSemesterRecord[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const id = readFirstString(item, ['id', 'semesterId', 'semesterid', 'termId', 'termid'])
    const name = readFirstString(item, ['name', 'semesterName', 'semestername', 'title', 'term'])
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    result.push({
      id,
      name,
      current:
        readFirstBoolean(item, ['current', 'isCurrent', 'iscurrent', 'selected', 'active']) === true
    })
  }
  return result
}

export function buildWorkExamRedpointUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/api/workexam/redpoint', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['cpi', cpi ?? null]
  ])
}

export function parseWorkExamRedpointJson(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null
  }
  if (typeof raw === 'string') {
    const parsed = readNumberValue(raw)
    return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : null
  }
  const root = asRecord(raw)
  if (!root) return null
  const records: UnknownRecord[] = [root]
  const inner = asRecord(root.data)
  if (inner) records.push(inner)
  const deep = inner ? asRecord(inner.data) : null
  if (deep) records.push(deep)
  for (const record of records) {
    const value = readFirstNumber(record, [
      'redpoint',
      'count',
      'num',
      'total',
      'unread',
      'pending',
      'pendingCount',
      'pendingcount'
    ])
    if (value !== null && value >= 0) return Math.trunc(value)
  }
  return null
}

export function buildTaskStatusUrl(classId: string, qtype: string = 'work,exam'): string | null {
  if (!isNumericId(classId)) return null
  const tokens = qtype
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
  if (tokens.length === 0) return null
  const safeTypes = tokens.filter((token) => /^(work|exam|notice|activity)$/.test(token))
  if (safeTypes.length !== tokens.length) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/api/task-status', [
    ['classid', classId],
    ['qtype', safeTypes.join(',')]
  ])
}

function readCountFrom(value: unknown): number | null {
  if (typeof value === 'number') return value >= 0 ? Math.trunc(value) : null
  if (typeof value === 'string') {
    const parsed = readNumberValue(value)
    return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : null
  }
  const record = asRecord(value)
  if (!record) return null
  return readFirstNonNegativeInt(record, [
    'count',
    'num',
    'total',
    'pending',
    'pendingCount',
    'pendingcount',
    'redpoint',
    'value'
  ])
}

/**
 * 解析 task-status 探针。返回 null 表示响应结构无法识别；
 * 字段为 null 表示平台没有给出该项计数（区别于真实的 0）。
 */
export function parseTaskStatusJson(raw: unknown): ChaoxingTaskStatus | null {
  const root = asRecord(raw)
  const arrays: unknown[][] = []
  if (Array.isArray(raw)) arrays.push(raw)
  if (root) {
    for (const key of ['data', 'list', 'items', 'result', 'status'] as const) {
      const child = root[key]
      if (Array.isArray(child)) {
        arrays.push(child)
      } else {
        const record = asRecord(child)
        if (record) {
          for (const nestedKey of ['list', 'items', 'data'] as const) {
            const nested = record[nestedKey]
            if (Array.isArray(nested)) arrays.push(nested)
          }
        }
      }
    }
  }

  for (const array of arrays) {
    let pendingWorkCount: number | null = null
    let pendingExamCount: number | null = null
    let recognized = false
    for (const item of array) {
      const record = asRecord(item)
      if (!record) continue
      const type = readFirstString(record, ['type', 'qtype', 'name', 'key'])
      const count = readCountFrom(record)
      if (count === null) continue
      if (type && /work|作业/i.test(type) && pendingWorkCount === null) {
        pendingWorkCount = count
        recognized = true
      } else if (type && /exam|考试/i.test(type) && pendingExamCount === null) {
        pendingExamCount = count
        recognized = true
      }
    }
    if (recognized) return { pendingWorkCount, pendingExamCount }
  }

  if (!root) return null
  const records: UnknownRecord[] = [root]
  const inner = asRecord(root.data)
  if (inner) records.push(inner)
  for (const record of records) {
    let pendingWorkCount: number | null = null
    let pendingExamCount: number | null = null
    for (const [key, value] of Object.entries(record)) {
      const count = readCountFrom(value)
      if (count === null) continue
      const normalized = key.toLowerCase()
      if (normalized.includes('work') && pendingWorkCount === null) pendingWorkCount = count
      if (normalized.includes('exam') && pendingExamCount === null) pendingExamCount = count
    }
    if (pendingWorkCount !== null || pendingExamCount !== null) {
      return { pendingWorkCount, pendingExamCount }
    }
  }
  return null
}
