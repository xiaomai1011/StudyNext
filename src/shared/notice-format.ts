import type { AppNotice, Course } from './types'
import { addLocalDays, startOfLocalDay } from './domain'

export type NoticeVisualKind = 'exam' | 'homework' | 'announcement'

export interface NoticeStructuredField {
  label: string
  value: string
}

export interface ParsedNoticeContent {
  kind: NoticeVisualKind
  kindLabel: string
  cleanTitle: string
  fields: NoticeStructuredField[]
  summaryLine: string
  detailBody: string
  hasStructuredFields: boolean
}

const STRUCTURED_FIELD_LABELS = [
  '课程名称',
  '所属课程',
  '考试名称',
  '考试标题',
  '试卷名称',
  '考试科目',
  '测验名称',
  '作业名称',
  '作业标题',
  '章节名称',
  '章节测验督促通知',
  '任务名称',
  '活动名称',
  '讨论名称',
  '问卷名称',
  '签到名称',
  '班级名称',
  '开始时间',
  '结束时间',
  '考试时间',
  '考试时长',
  '考试形式',
  '考试类型',
  '考试地点',
  '考试教室',
  '截止时间',
  '截止日期',
  '发布时间',
  '提交时间',
  '作答时间',
  '答题时间',
  '剩余时间',
  '满分',
  '题量',
  '考场',
  '座位号',
  '通知内容',
  '发送人'
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const FIELD_LABEL_PATTERN = [...STRUCTURED_FIELD_LABELS]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|')

const FIELD_TOKEN_RE = new RegExp(`(${FIELD_LABEL_PATTERN})\\s*[:：]\\s*`, 'g')

const FREE_TEXT_BOUNDARY_RE =
  /(?:你的(?:作业|考试|测验)|你还有|请(?:按时|尽快|及时|在|于|注意|查看|确认|完成|提交|务必|同学们|各位|准时)|考试过程中|考试开始后|答题过程中|如遇|若出现|如有疑问|特此通知|温馨提示)/

const KIND_PREFIX_RE = /^(作业|考试|测验|通知|公告|提醒|任务)\s*[:：]\s*/

function normalizeBody(body: string): string {
  return body.replace(/\r\n?/g, '\n')
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function findFreeTextBoundary(value: string): number {
  const match = FREE_TEXT_BOUNDARY_RE.exec(value)
  if (!match || match.index <= 0) return -1
  return match.index
}

function parseStructuredBody(body: string): {
  fields: NoticeStructuredField[]
  detailBody: string
} {
  const normalized = normalizeBody(body)
  const fields: NoticeStructuredField[] = []
  const freeTextLines: string[] = []

  for (const rawLine of normalized.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue

    const matches: Array<{ label: string; start: number; valueStart: number }> = []
    FIELD_TOKEN_RE.lastIndex = 0
    let match: RegExpExecArray | null = FIELD_TOKEN_RE.exec(line)
    while (match !== null) {
      const label = match[1] ?? ''
      if (label) {
        matches.push({
          label,
          start: match.index,
          valueStart: match.index + match[0].length
        })
      }
      match = FIELD_TOKEN_RE.exec(line)
    }

    const firstMatch = matches[0]
    if (!firstMatch) {
      freeTextLines.push(line)
      continue
    }

    const leading = line.slice(0, firstMatch.start).trim()
    if (leading) freeTextLines.push(leading)

    matches.forEach((entry, index) => {
      const next = matches[index + 1]
      let value = line.slice(entry.valueStart, next ? next.start : line.length).trim()
      if (!value) return

      if (!next) {
        const boundary = findFreeTextBoundary(value)
        if (boundary > 0) {
          const trailing = value.slice(boundary).trim()
          value = value.slice(0, boundary).trim()
          if (trailing) freeTextLines.push(trailing)
        }
      }

      if (value) fields.push({ label: entry.label, value })
    })
  }

  return {
    fields,
    detailBody: freeTextLines.join('\n').trim()
  }
}

function fieldValue(fields: readonly NoticeStructuredField[], ...labels: string[]): string {
  for (const label of labels) {
    const found = fields.find((field) => field.label === label)
    if (found && found.value.trim()) return found.value.trim()
  }
  return ''
}

function inferNoticeKind(
  title: string,
  rawBody: string,
  fields: readonly NoticeStructuredField[]
): { kind: NoticeVisualKind; kindLabel: string } {
  const hasExam =
    /考试|试卷/.test(title) ||
    fields.some((field) => /考试|试卷/.test(field.label) || /考试|试卷/.test(field.value))
  if (hasExam) return { kind: 'exam', kindLabel: '考试' }

  const hasHomework =
    /^作业\s*[:：]/.test(title.trim()) ||
    /作业名称\s*[:：]/.test(rawBody) ||
    fields.some((field) => field.label === '作业名称' || field.label === '作业标题')
  if (hasHomework) return { kind: 'homework', kindLabel: '作业' }

  return { kind: 'announcement', kindLabel: '公告' }
}

function buildCleanTitle(title: string, knownCourseName: string): string {
  const original = title.trim()
  if (!original) return original

  const prefixMatch = KIND_PREFIX_RE.exec(original)
  if (!prefixMatch) return original

  const afterKind = original.slice(prefixMatch[0].length).trim()
  if (!afterKind) return original

  const courseMatch = /^《([^》]{1,120})》\s*([\s\S]*)$/.exec(afterKind)
  if (!courseMatch) return afterKind

  const courseInTitle = (courseMatch[1] ?? '').trim()
  const restRaw = (courseMatch[2] ?? '').trim()
  const rest = restRaw.replace(/^[\s\-—–·:：]+/, '').trim()
  const canDropCourse =
    knownCourseName === '' || courseInTitle === '' || courseInTitle === knownCourseName

  if (!canDropCourse) {
    return `《${courseInTitle}》${restRaw}`
  }
  return rest || original
}

function buildSummaryLine(
  kind: NoticeVisualKind,
  fields: readonly NoticeStructuredField[],
  detailBody: string
): string {
  if (kind === 'exam') {
    const examTime = fieldValue(fields, '考试时间')
    const start = fieldValue(fields, '开始时间')
    const end = fieldValue(fields, '结束时间')
    const timeText =
      examTime ||
      (start && end ? `${start}–${end}` : start || end || fieldValue(fields, '考试时长'))
    const mode = fieldValue(fields, '考试形式', '考试类型')
    const parts = [timeText, mode].filter((part) => part.length > 0)
    if (parts.length > 0) return parts.join(' · ')
  } else if (kind === 'homework') {
    const deadline = fieldValue(fields, '截止时间', '截止日期', '结束时间')
    if (deadline) return deadline
  }

  const collapsedDetail = collapseWhitespace(detailBody)
  if (collapsedDetail) return collapsedDetail

  if (fields.length > 0) {
    const preferredName =
      kind === 'exam'
        ? fieldValue(fields, '考试名称', '试卷名称', '测验名称', '考试科目')
        : kind === 'homework'
          ? fieldValue(fields, '作业名称', '作业标题')
          : ''
    if (preferredName) return preferredName
    return fields.map((field) => `${field.label}：${field.value}`).join(' · ')
  }
  return ''
}

export function parseNoticeContent(
  notice: Pick<AppNotice, 'title' | 'body' | 'category' | 'courseName'>
): ParsedNoticeContent {
  const rawTitle = notice.title ?? ''
  const rawBody = notice.body ?? ''
  const { fields, detailBody: structuredDetail } = parseStructuredBody(rawBody)
  const hasStructuredFields = fields.length > 0
  const detailBody = hasStructuredFields ? structuredDetail : normalizeBody(rawBody).trim()

  const { kind, kindLabel } = inferNoticeKind(rawTitle, rawBody, fields)
  const courseFromFields = fieldValue(fields, '课程名称', '所属课程')
  const knownCourseName = (notice.courseName?.trim() ?? '') || courseFromFields
  const cleanTitle = buildCleanTitle(rawTitle, knownCourseName)
  const summaryLine = buildSummaryLine(kind, fields, detailBody)

  return {
    kind,
    kindLabel,
    cleanTitle,
    fields,
    summaryLine,
    detailBody,
    hasStructuredFields
  }
}

export type NoticeDateBucket = 'today' | 'yesterday' | 'this_week' | 'earlier'

export interface NoticeDateGroup {
  bucket: NoticeDateBucket
  label: string
  items: AppNotice[]
}

export function groupNoticesByDate(
  notices: readonly AppNotice[],
  now = new Date()
): NoticeDateGroup[] {
  const todayStart = startOfLocalDay(now)
  const yesterdayStart = addLocalDays(todayStart, -1)
  const weekStart = addLocalDays(todayStart, -6)
  const todayMs = todayStart.getTime()
  const yesterdayMs = yesterdayStart.getTime()
  const weekStartMs = weekStart.getTime()

  const buckets: Record<NoticeDateBucket, AppNotice[]> = {
    today: [],
    yesterday: [],
    this_week: [],
    earlier: []
  }

  for (const notice of notices) {
    const publishedMs = Date.parse(notice.publishedAt)
    if (!Number.isFinite(publishedMs)) {
      buckets.earlier.push(notice)
      continue
    }
    const dayMs = startOfLocalDay(new Date(publishedMs)).getTime()
    if (dayMs === todayMs) {
      buckets.today.push(notice)
    } else if (dayMs === yesterdayMs) {
      buckets.yesterday.push(notice)
    } else if (dayMs >= weekStartMs && dayMs < yesterdayMs) {
      buckets.this_week.push(notice)
    } else {
      buckets.earlier.push(notice)
    }
  }

  const definitions: Array<{ bucket: NoticeDateBucket; label: string }> = [
    { bucket: 'today', label: '今天' },
    { bucket: 'yesterday', label: '昨天' },
    { bucket: 'this_week', label: '本周' },
    { bucket: 'earlier', label: '更早' }
  ]

  return definitions
    .map(({ bucket, label }) => ({ bucket, label, items: buckets[bucket] }))
    .filter((group) => group.items.length > 0)
}

export interface ScopedMarkReadPlan {
  visible: boolean
  disabled: boolean
  scoped: boolean
  ids: string[] | undefined
  targetCount: number
  label: string
}

export function resolveScopedMarkReadPlan(
  allNotices: readonly AppNotice[],
  visibleNotices: readonly AppNotice[],
  hasFilter: boolean,
  readOnly?: boolean
): ScopedMarkReadPlan {
  const totalUnread = allNotices.filter((notice) => notice.read === false).length

  if (!hasFilter) {
    if (totalUnread > 0) {
      return {
        visible: true,
        disabled: Boolean(readOnly),
        scoped: false,
        ids: undefined,
        targetCount: totalUnread,
        label: '全部标为已读'
      }
    }
    return {
      visible: false,
      disabled: true,
      scoped: false,
      ids: undefined,
      targetCount: 0,
      label: '全部标为已读'
    }
  }

  const visibleUnreadIds = visibleNotices
    .filter((notice) => notice.read === false)
    .map((notice) => notice.id)

  if (visibleUnreadIds.length === 0) {
    return {
      visible: false,
      disabled: true,
      scoped: true,
      ids: [],
      targetCount: 0,
      label: '当前结果无未读'
    }
  }

  return {
    visible: true,
    disabled: Boolean(readOnly),
    scoped: true,
    ids: visibleUnreadIds,
    targetCount: visibleUnreadIds.length,
    label: `当前结果已读 (${visibleUnreadIds.length})`
  }
}

export function findMatchingCoursesByName(
  courses: readonly Course[],
  courseName: string | null | undefined
): Course[] {
  const normalized = courseName?.trim() ?? ''
  if (!normalized) return []
  return courses.filter((course) => course.name.trim() === normalized)
}
