import { createHash } from 'node:crypto'
import { isJwxtUrlAllowed, maskStudentId } from '@shared/jwxt-url'
import { parseScheduleWeekNumbers, validateScheduleAdjustment } from '@shared/schedule-rules'
import type {
  JwxtAcademicProgressItem,
  JwxtCourse,
  JwxtExam,
  JwxtGrade,
  JwxtNotice,
  JwxtProfile,
  JwxtScheduleAdjustment,
  CourseSession
} from '@shared/types'
import { attr, htmlTables, htmlText, stripNonContent } from '../html'

type Row = Record<string, unknown>
export function record(value: unknown): Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {}
}

export function rows(
  value: unknown,
  keys: string[] = ['items', 'rows', 'list', 'data']
): unknown[] | null {
  if (Array.isArray(value)) return value
  const obj = record(value)
  for (const key of keys) {
    const candidate = obj[key]
    if (Array.isArray(candidate)) return candidate
    if (key === 'data' && candidate && typeof candidate === 'object') {
      for (const nested of keys) {
        const result = record(candidate)[nested]
        if (Array.isArray(result)) return result
      }
    }
  }
  return null
}

function field(row: Row, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string' && value.trim()) return htmlText(value).slice(0, 4000)
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function decimal(input: string): number | null {
  return /^\d+(?:\.\d+)?$/.test(input) && Number.isFinite(Number(input)) ? Number(input) : null
}

export function jwxtRowKey(...fields: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32)
}

function unique<T>(items: T[], key: (item: T) => string): T[] {
  return Array.from(new Map(items.map((item) => [key(item), item])).values())
}

export function parseZfsoftWeeks(zcd: string): { weeks: string; maxWeek: number } {
  const normalized = zcd.normalize('NFKC').replace(/星期/g, '周')
  const parts = normalized.split(/[,、;，；]/u).map((part) => {
    const parity = /[(]([单双])[)]|([单双])(?:周|\s*$)/u.exec(part)
    return (
      part.replace(/第|周|[(][单双][)]|[单双]|\s/gu, '').replace(/[~—–至到]/gu, '-') +
      (parity ? `(${parity[1] ?? parity[2]})` : '')
    )
  })
  const numbers = parts.flatMap((part) => parseScheduleWeekNumbers(part))
  if (!numbers.length) return { weeks: '', maxWeek: 0 }
  const rhs = parts.join(',')
  // Preserve compact parity labels when schedule-rules interprets them identically.
  const actual = [...new Set(numbers)].sort((a, b) => a - b)
  return {
    weeks: parseScheduleWeekNumbers(rhs).join(',') === actual.join(',') ? rhs : actual.join(','),
    maxWeek: actual.at(-1) ?? 0
  }
}

const PERIODS = [
  ['08:00', '08:45'],
  ['08:55', '09:40'],
  ['10:00', '10:45'],
  ['10:55', '11:40'],
  ['14:00', '14:45'],
  ['14:55', '15:40'],
  ['16:00', '16:45'],
  ['16:55', '17:40'],
  ['19:00', '19:45'],
  ['19:55', '20:40'],
  ['20:50', '21:35'],
  ['21:35', '22:20']
] as const

export function parseZfsoftPeriods(jcs: string): { startTime: string; endTime: string } {
  const value = jcs.normalize('NFKC').replace(/[第节\s]/gu, '')
  const found = /^(\d{1,2})(?:[-~—–至](\d{1,2}))?$/u.exec(value)
  const start = Number(found?.[1])
  const end = Number(found?.[2] ?? found?.[1])
  if (!found || end < start) return { startTime: '', endTime: '' }
  const left = PERIODS[start - 1]
  const right = PERIODS[end - 1]
  return left && right ? { startTime: left[0], endTime: right[1] } : { startTime: '', endTime: '' }
}

function dateKey(input: string): string | null {
  const found = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?$/u.exec(input.trim())
  if (!found) return null
  const date = `${found[1]}-${found[2]?.padStart(2, '0')}-${found[3]?.padStart(2, '0')}`
  const epoch = Date.parse(date)
  return Number.isFinite(epoch) && new Date(epoch).toISOString().startsWith(date) ? date : null
}

export function parseZfsoftExamTime(kssj: string): {
  startAt: string | null
  endAt: string | null
} {
  const text = kssj.normalize('NFKC').trim()
  const dates = Array.from(
    text.matchAll(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?/gu),
    (match) => ({
      index: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
      date: dateKey(`${match[1]}-${match[2]}-${match[3]}`)
    })
  )
  const first = dates[0]
  if (!first?.date) return { startAt: null, endAt: null }
  const times = Array.from(
    text.slice(first.end).matchAll(/(\d{1,2}):(\d{2})(?::(\d{2}))?/gu),
    (match) => {
      const hour = Number(match[1])
      const minute = Number(match[2])
      const second = match[3] === undefined ? 0 : Number(match[3])
      const index = first.end + (match.index ?? 0)
      return {
        index,
        end: index + match[0].length,
        time: `${match[1]?.padStart(2, '0')}:${match[2]}`,
        valid: hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second <= 59
      }
    }
  )
  const start = times[0]
  if (!start?.valid) return { startAt: null, endAt: null }
  const timestamp = (date: string, time: string) =>
    new Date(`${date}T${time}:00+08:00`).toISOString()
  const startAt = timestamp(first.date, start.time)
  const end = times[1]
  let endAt: string | null = null
  if (end?.valid) {
    const endDate =
      dates.find((item) => item.index > start.end && item.end <= end.index)?.date ?? first.date
    const candidate = timestamp(endDate, end.time)
    if (candidate >= startAt) endAt = candidate
  }
  return { startAt, endAt }
}

export function formatZfsoftSemester(
  xnm: string | number,
  xqm: string | number,
  xnmmc?: string,
  xqmmc?: string
): string {
  const year = /^(\d{4})(?:\D|$)/.exec(String(xnm || xnmmc || ''))?.[1]
  const term =
    ({ '3': 1, '12': 2, '16': 3, '1': 1, '2': 2 } as Record<string, number>)[String(xqm)] ??
    (/一|秋|^1$/.test(xqmmc ?? '')
      ? 1
      : /二|春|^2$/.test(xqmmc ?? '')
        ? 2
        : /三|夏|^3$/.test(xqmmc ?? '')
          ? 3
          : null)
  return year && term ? `${year}-${Number(year) + 1}-${term}` : ''
}

function term(row: Row): string {
  return (
    formatZfsoftSemester(
      field(row, 'xnm'),
      field(row, 'xqm'),
      field(row, 'xnmmc'),
      field(row, 'xqmmc')
    ) || field(row, 'semester')
  )
}

export function jwxtWeekday(value: string): CourseSession['weekday'] | undefined {
  const normalized = value.normalize('NFKC').replace(/^(?:星期|周)/u, '')
  const day = /^[1-7]$/.test(normalized)
    ? Number(normalized)
    : ['一', '二', '三', '四', '五', '六', '日', '天'].indexOf(normalized) + 1
  return day === 8 ? 7 : day >= 1 && day <= 7 ? (day as CourseSession['weekday']) : undefined
}

function parseProfile(row: Row, updatedAt: string): JwxtProfile | null {
  const profile = {
    studentName: field(row, 'xm', '姓名') || null,
    studentIdMasked: maskStudentId(field(row, 'xh', '学号')),
    college: field(row, 'jgmc', 'xymc', '学院') || null,
    major: field(row, 'zymc', '专业') || null,
    className: field(row, 'bjmc', '班级') || null,
    gradeYear: field(row, 'njmc', 'njdm_id', '年级') || null,
    currentTerm: term(row) || null,
    statusLabel: field(row, 'xjztmc', 'xjzt', '学籍状态') || null
  }
  return Object.values(profile).some(Boolean) ? { ...profile, updatedAt } : null
}

export function parseZfsoftScheduleResponse(
  json: unknown,
  nowIso: string,
  semester = ''
): {
  courses: JwxtCourse[]
  fallbackProfile: JwxtProfile | null
} {
  const obj = record(json)
  const info = record(obj.xsxx ?? record(obj.data).xsxx)
  const fallbackProfile = parseProfile(info, nowIso)
  const courses = new Map<string, JwxtCourse>()
  for (const item of rows(json, ['kbList', 'data']) ?? []) {
    const row = record(item)
    const name = field(row, 'kcmc')
    if (!name) continue
    const code = field(row, 'kch', 'kch_id')
    const className = field(row, 'jxbmc', 'bjmc') || null
    const teacher = field(row, 'xm', 'jsxm')
    const courseTerm = term(row) || fallbackProfile?.currentTerm || semester
    const courseKey = jwxtRowKey(
      courseTerm,
      code || name,
      field(row, 'jxb_id') || className || teacher
    )
    const weekday = jwxtWeekday(field(row, 'xqj', 'xqjmc'))
    const { weeks, maxWeek } = parseZfsoftWeeks(field(row, 'zcd', 'zcs'))
    const { startTime, endTime } = parseZfsoftPeriods(field(row, 'jcs', 'jc'))
    const location = field(row, 'cdmc', 'croommc')
    const course = courses.get(courseKey) ?? {
      courseKey,
      name,
      code,
      teacher,
      semester: courseTerm,
      className,
      credit: decimal(field(row, 'xf')),
      courseNature: field(row, 'kcxzmc') || null,
      schedule: [],
      semesterStart: dateKey(
        field(row, 'xqkssj', 'semesterStart') || field(info, 'xqkssj', 'semesterStart')
      ),
      maxWeek: 0,
      updatedAt: nowIso
    }
    if (weekday && startTime && endTime && weeks) {
      const id = jwxtRowKey(courseKey, String(weekday), startTime, endTime, weeks, location)
      if (!course.schedule.some((s) => s.id === id))
        course.schedule.push({ id, weekday, startTime, endTime, weeks, location })
      course.maxWeek = Math.max(course.maxWeek, maxWeek)
    }
    courses.set(courseKey, course)
  }
  return { courses: [...courses.values()], fallbackProfile }
}

export function parseZfsoftGradesResponse(json: unknown, nowIso: string): JwxtGrade[] {
  const grades: JwxtGrade[] = []
  for (const item of rows(json) ?? []) {
    const row = record(item)
    const courseName = field(row, 'kcmc')
    const score = field(row, 'cj', 'zcj')
    if (!courseName || !score || field(row, 'sfzf') === '1') continue
    const numericScore = decimal(score)
    const passed =
      numericScore !== null
        ? numericScore >= 60
        : /^(优秀|良好|中等|及格|合格|通过|[A-D][+-]?|P)$/iu.test(score)
          ? true
          : /^(不及格|不合格|未通过|F)$/iu.test(score)
            ? false
            : null
    const examNature = field(row, 'ksxz', 'ksxzmc') || null
    const courseCode = field(row, 'kch', 'kch_id')
    const semester = term(row)
    grades.push({
      id: jwxtRowKey(semester, courseCode || courseName, examNature, score, field(row, 'jxb_id')),
      semester,
      courseCode,
      courseName,
      score,
      numericScore,
      passed,
      examNature,
      retake: /补考|重修/u.test(examNature ?? ''),
      credit: decimal(field(row, 'xf')),
      gpa: decimal(field(row, 'jd')),
      courseNature: field(row, 'kcxzmc') || null,
      teacher: field(row, 'jsxm') || null,
      components: [],
      updatedAt: nowIso
    })
  }
  return unique(grades, (grade) => grade.id)
}

export function parseZfsoftExamsResponse(
  json: unknown,
  nowIso: string,
  fallbackTerm = ''
): JwxtExam[] {
  const exams: JwxtExam[] = []
  for (const item of rows(json) ?? []) {
    const row = record(item)
    const courseName = field(row, 'kcmc')
    if (!courseName) continue
    const semester = term(row) || fallbackTerm
    let rawTime = field(row, 'kssj')
    if (!/\d{4}\s*[-/年]\s*\d{1,2}/u.test(rawTime)) {
      const combined = [field(row, 'ksrq'), field(row, 'kssj', 'kssjd')].filter(Boolean).join(' ')
      if (combined) rawTime = combined
    }
    const time = parseZfsoftExamTime(rawTime)
    const batchTitle = field(row, 'ksmc')
    const identityTitle = batchTitle || courseName
    const normalizedBatchTitle = batchTitle.normalize('NFKC').trim()
    const normalizedCourseName = courseName.normalize('NFKC').trim()
    const title = !normalizedBatchTitle
      ? courseName
      : normalizedBatchTitle.includes(normalizedCourseName)
        ? batchTitle
        : `${courseName} · ${batchTitle}`
    const location = field(row, 'cdmc', 'jsmc', 'kscdmc') || null
    const mode = field(row, 'ksfs', 'ksfsmc', 'khfs') || null
    exams.push({
      id: jwxtRowKey(semester, courseName, identityTitle, time.startAt ?? rawTime, location, mode),
      semester,
      courseName,
      title,
      ...time,
      location,
      mode,
      campus: field(row, 'cdxqmc', 'xqmc', 'ksxqmc') || null,
      seatNumber: field(row, 'zwh', 'zwxh', 'kszw') || null,
      updatedAt: nowIso
    })
  }
  return unique(exams, (exam) => exam.id)
}

export function progressTableRows(html: string): Row[] {
  const result: Row[] = []
  for (const table of htmlTables(html)) {
    const headerAt = table.findIndex((row) => {
      const labels = row.map((c) => c?.text ?? '')
      return (
        labels.some((x) => /类别|课程性质|模块|学分要求/u.test(x)) &&
        labels.some((x) => /应修|要求学分|最低学分|规定学分/u.test(x)) &&
        labels.some((x) => /已修|已获|获得学分|实获/u.test(x))
      )
    })
    if (headerAt < 0) continue
    const header = table[headerAt] ?? []
    const index = (pattern: RegExp) => header.findIndex((c) => pattern.test(c?.text ?? ''))
    for (const row of table.slice(headerAt + 1)) {
      result.push({
        xfyqjd_mc: row[index(/类别|课程性质|模块|学分要求/u)]?.text,
        yqzxf: row[index(/应修|要求学分|最低学分|规定学分/u)]?.text,
        hdxf: row[index(/已修|已获|获得学分|实获/u)]?.text,
        zxxf: row[index(/在修|修读中/u)]?.text,
        qkxf: row[index(/剩余|欠缺|未修/u)]?.text
      })
    }
  }
  return result
}

export function parseZfsoftProgressResponse(
  jsonOrHtml: unknown,
  nowIso: string
): JwxtAcademicProgressItem[] {
  const items =
    typeof jsonOrHtml === 'string'
      ? progressTableRows(jsonOrHtml)
      : rows(jsonOrHtml, ['items', 'rows', 'list', 'data', 'xfyqList'])
  const result: JwxtAcademicProgressItem[] = []
  for (const item of items ?? []) {
    const row = record(item)
    const category = field(row, 'xfyqjd_mc', 'xfyqjdmc', 'kclbmc', 'kcxzmc')
    const requiredCredits = decimal(field(row, 'yqzxf', 'yqxf', 'zdxf'))
    const earnedCredits = decimal(field(row, 'hdxf', 'yxxf'))
    if (!category || requiredCredits === null || earnedCredits === null) continue
    const inProgressCredits = decimal(field(row, 'zxxf', 'xdzxf')) ?? 0
    result.push({
      id: jwxtRowKey(category, field(row, 'xfyqjd_id')),
      category,
      requiredCredits,
      earnedCredits,
      inProgressCredits,
      remainingCredits:
        decimal(field(row, 'qkxf', 'syxf', 'wxxf')) ?? Math.max(0, requiredCredits - earnedCredits),
      sortOrder: result.length,
      updatedAt: nowIso
    })
  }
  return unique(result, (item) => item.id)
}

function noticeUrl(raw: string, baseUrl: string): string | null {
  if (!raw || raw.startsWith('#') || /\\|[\u0000-\u001f]/u.test(raw)) return null
  try {
    const url = new URL(raw, baseUrl.replace(/\/$/, '') + '/')
    if (url.username || url.password || !isJwxtUrlAllowed(url.href, baseUrl, [])) return null
    return url.origin + url.pathname
  } catch {
    return null
  }
}

export function parseZfsoftNoticesResponse(
  jsonOrHtml: unknown,
  baseUrl: string,
  nowIso: string
): JwxtNotice[] {
  const result: JwxtNotice[] = []
  if (typeof jsonOrHtml === 'string') {
    const body = stripNonContent(jsonOrHtml)
    const blocks: { start: number; end: number; date: string }[] = []
    for (const match of body.matchAll(/<(li|tr)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)) {
      const inner = match[2] ?? ''
      const siblingText = htmlText(inner.replace(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi, ' '))
      const date = /(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/u.exec(siblingText)?.[1] ?? ''
      const start = match.index ?? 0
      blocks.push({ start, end: start + match[0].length, date })
    }
    for (const match of body.matchAll(/(<a\b[^>]*>)([\s\S]*?)<\/a\s*>/gi)) {
      const href = attr(match[1] ?? '', 'href')
      if (/cxMoreXwList/iu.test(href)) continue
      let rawTitle = htmlText(match[2] ?? '')
      if (/^(?:更多|查看更多|全部|more)$/iu.test(rawTitle.trim())) continue
      const url = noticeUrl(href, baseUrl)
      if (url === null) continue
      const index = match.index ?? 0
      const containing = blocks.filter((block) => block.start <= index && index < block.end)
      const block = containing.sort((a, b) => a.end - a.start - (b.end - b.start))[0]
      let dateText = ''
      const trailing = /\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\s*$/u.exec(rawTitle)
      if (trailing) {
        dateText = trailing[1] ?? ''
        rawTitle = rawTitle.slice(0, trailing.index).trim()
      }
      if (!dateText) dateText = block?.date ?? ''
      const title = rawTitle.trim()
      if (!title) continue
      const date = dateKey(dateText.replace(/[./]/g, '-'))
      result.push({
        id: jwxtRowKey('', title, url, dateText),
        title,
        body: '',
        url,
        publishedAt: date ? new Date(date + 'T00:00:00+08:00').toISOString() : nowIso,
        updatedAt: nowIso
      })
    }
    return unique(result, (item) => item.id)
  }
  for (const item of rows(jsonOrHtml, ['items', 'rows', 'list', 'data', 'newsList']) ?? []) {
    const row = record(item)
    const title = field(row, 'title', 'xwbt', 'ggbt', 'bt')
    if (!title) continue
    const url = noticeUrl(field(row, 'url', 'href', 'xwlj', 'lj'), baseUrl)
    const published = field(row, 'publishedAt', 'fbsj', 'fbrq')
    const date = dateKey(published.slice(0, 10).replace(/[./]/g, '-'))
    result.push({
      id: jwxtRowKey(field(row, 'xw_id', 'xwid', 'id'), title, url, published),
      title,
      body: field(row, 'body', 'content', 'xwnr', 'nr'),
      url,
      publishedAt: date ? new Date(date + 'T00:00:00+08:00').toISOString() : nowIso,
      updatedAt: nowIso
    })
  }
  return unique(result, (item) => item.id)
}

export function parseZfsoftAdjustmentsResponse(
  json: unknown,
  nowIso: string
): JwxtScheduleAdjustment[] {
  const result: JwxtScheduleAdjustment[] = []
  for (const item of rows(json, ['items', 'rows', 'list', 'data', 'tkList']) ?? []) {
    const row = record(item)
    const date = dateKey(field(row, 'date', 'tkrq', 'rq', 'tzrq'))
    const label = field(row, 'label', 'reason', 'tzyy', 'tkyy', 'mc')
    const type = field(row, 'kind', 'type', 'tzlxmc', 'lxmc') + ' ' + label
    const sourceWeekday =
      jwxtWeekday(field(row, 'sourceWeekday', 'yxqj', 'sourceXqj')) ??
      jwxtWeekday(/补(?:上)?(?:星期|周)([一二三四五六日天])/u.exec(label)?.[1] ?? '')
    const kind = /swap|补课|调课|补(?:上)?周/u.test(type)
      ? 'swap'
      : /holiday|放假|停课/u.test(type)
        ? 'holiday'
        : null
    const rule = validateScheduleAdjustment({
      id: jwxtRowKey(date, kind),
      date,
      kind,
      label,
      sourceWeekday
    })
    if (rule)
      result.push({
        id: rule.id,
        date: rule.date,
        kind: rule.kind,
        label: rule.label,
        ...(rule.sourceWeekday ? { sourceWeekday: rule.sourceWeekday } : {}),
        updatedAt: nowIso
      })
  }
  return unique(result, (item) => item.id)
}

const PROFILE_ID_FIELDS: Readonly<Record<string, string>> = {
  col_xm: 'xm',
  col_xh: 'xh',
  col_jg_id: 'jgmc',
  col_zyh_id: 'zymc',
  col_bh_id: 'bjmc',
  col_njdm_id: 'njmc',
  col_xjztdm: 'xjztmc'
}

export function parseZfsoftProfileHtml(html: string, nowIso: string): JwxtProfile | null {
  const fields: Row = {}
  for (const table of htmlTables(html)) {
    for (const row of table) {
      for (let j = 0; j < row.length; j++) {
        const cell = row[j]?.text ?? ''
        const match = /^(姓名|学号|学院|专业|班级|年级|学籍状态)\s*[:：]?\s*(.*)$/u.exec(cell)
        if (match?.[1]) fields[match[1]] = match[2] || row[j + 1]?.text
      }
    }
  }
  const body = stripNonContent(html)
  for (const match of body.matchAll(
    /<(?:label|span|div|p|td|th)\b[^>]*>\s*(姓名|学号|学院|专业|班级|年级|学籍状态)\s*[:：]?\s*<\/(?:label|span|div|p|td|th)>\s*(?:<div\b[^>]*>([\s\S]{0,400}?)<\/div\s*>|<(?:span|p|td)\b[^>]*>([\s\S]{0,200}?)<\/(?:span|p|td)\s*>|(<input\b[^>]*>))/giu
  )) {
    if (match[1])
      fields[match[1]] ||= htmlText(match[2] ?? match[3] ?? attr(match[4] ?? '', 'value'))
  }
  for (const match of body.matchAll(
    /<([a-z][\w:-]*)\b[^>]*\bid\s*=\s*(?:"(col_[\w-]+)"|'(col_[\w-]+)'|(col_[\w-]+))[^>]*>([\s\S]*?)<\/\1\s*>/giu
  )) {
    const key = PROFILE_ID_FIELDS[match[2] ?? match[3] ?? match[4] ?? '']
    if (!key || fields[key]) continue
    const inner = match[5] ?? ''
    const value = /<p\b[^>]*>([\s\S]*?)<\/p\s*>/iu.exec(inner)?.[1]
    fields[key] = htmlText(value ?? inner)
  }
  for (const [tag] of body.matchAll(/<input\b[^>]*>/gi)) {
    const rawKey = attr(tag, 'name') || attr(tag, 'id')
    const key = PROFILE_ID_FIELDS[rawKey] ?? rawKey
    if (/^(?:xm|xh|jgmc|xymc|zymc|bjmc|njmc|njdm_id|xjztmc|xjzt)$/.test(key))
      fields[key] = attr(tag, 'value')
  }
  return parseProfile(fields, nowIso)
}
