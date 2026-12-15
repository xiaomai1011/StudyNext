import type { JwxtCaptureKind, JwxtPagePreview } from '@shared/jwxt-contract'
import { isJwxtAuthHtml, JwxtAuthExpiredError } from '../adapter'
import { htmlTables, type HtmlCell } from '../html'
import {
  formatZfsoftSemester,
  jwxtWeekday,
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftProgressResponse,
  parseZfsoftScheduleResponse
} from './zfsoft-parsers'

type Kind = Exclude<JwxtCaptureKind, 'auto'>
type Row = Record<string, string>
const COURSE = /^(?:课程(?:名称)?|科目(?:名称)?)$/u
const DAY = /^(?:星期|周)[一二三四五六日天]$/u
const labels: Record<Kind, string> = {
  schedule: '课表',
  grades: '成绩',
  exams: '考试',
  academicProgress: '学业进度'
}

const columns: Record<Kind, Record<string, RegExp>> = {
  grades: {
    kcmc: COURSE,
    cj: /^(?:最终|总评|考试)?(?:成绩|分数|得分)$/u,
    kch: /课程(?:代码|号|编号)/u,
    xf: /^学分$/u,
    jd: /^(?:学分)?绩点$/u,
    semester: /学期/u,
    ksxz: /考试性质/u,
    kcxzmc: /课程性质/u
  },
  exams: {
    kcmc: COURSE,
    kssj: /考试(?:时间|日期)|^时间$/u,
    cdxqmc: /校区/u,
    cdmc: /考场|考试地点|教室/u,
    zwh: /座位/u,
    ksfs: /考试方式/u,
    semester: /学期/u
  },
  academicProgress: {
    xfyqjd_mc: /类别|课程性质|模块|学分要求/u,
    yqzxf: /应修|要求学分|最低学分|规定学分/u,
    hdxf: /已修|已获|获得学分|实获/u,
    zxxf: /在修|修读中/u,
    qkxf: /剩余|欠缺|未修/u
  },
  schedule: {
    kcmc: COURSE,
    xqj: /星期|周几/u,
    jcs: /节次|课节|上课节/u,
    zcd: /周次|教学周|上课周/u,
    kch: /课程(?:代码|号|编号)/u,
    xm: /教师/u,
    cdmc: /教室|地点/u,
    semester: /学期/u
  }
}

const required: Record<Kind, string[]> = {
  grades: ['kcmc', 'cj'],
  exams: ['kcmc', 'kssj'],
  academicProgress: ['xfyqjd_mc', 'yqzxf', 'hdxf'],
  schedule: ['kcmc', 'xqj', 'jcs', 'zcd']
}

interface Candidate {
  kind: Kind
  confidence: number
  items: Row[]
}

function gridRows(header: HtmlCell[], rows: HtmlCell[][]): Row[] {
  const days = header.map((cell) => (DAY.test(cell?.text ?? '') ? cell.text : ''))
  if (new Set(days.filter(Boolean).map(jwxtWeekday)).size !== 7) return []
  const result: Row[] = []
  for (const row of rows) {
    const periodCol = days.findIndex(
      (day, j) =>
        !day && /^(?:第)?\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?\s*节?$/u.test(row[j]?.text ?? '')
    )
    const defaultPeriods = row[periodCol]?.text ?? ''
    days.forEach((day, i) => {
      const cell = row[i]
      if (!day || !cell) return
      for (const lines of groupGridCell(cell.lines)) {
        const [title, ...details] = lines
        const weeksPattern =
          /(?:第\s*)?\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?\s*周(?:\s*[(（][单双][)）])?(?:\s*[,，、]\s*\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?周(?:\s*[(（][单双][)）])?)*/u
        const zcd = weeksPattern.exec(lines.join(' '))?.[0] ?? ''
        const jcs =
          /(?:第\s*)?\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?\s*节/u.exec(lines.join(' '))?.[0] ??
          defaultPeriods
        const kcmc = (title ?? '')
          .replace(weeksPattern, '')
          .replace(/^(?:课程(?:名称)?)[：:]\s*/u, '')
          .trim()
        const xm =
          details
            .find((line) => /^(?:教师|任课教师)\s*[:：]/u.test(line))
            ?.replace(/^[^:：]+[:：]\s*/u, '') ?? ''
        const cdmc =
          details
            .find((line) => /^(?:地点|教室|上课地点)\s*[:：]/u.test(line))
            ?.replace(/^[^:：]+[:：]\s*/u, '') ?? ''
        if (kcmc && zcd && jcs) result.push({ kcmc, zcd, jcs, xqj: day, xm, cdmc })
      }
    })
  }
  return result
}

function groupGridCell(lines: string[]): string[][] {
  const groups: string[][] = []
  for (const line of lines) {
    if (!groups.length || /^课程(?:名称)?[:：]/u.test(line)) groups.push([])
    groups.at(-1)?.push(line)
  }
  return groups
}

function sourceSemester(url: string): string {
  try {
    const { searchParams } = new URL(url)
    return formatZfsoftSemester(searchParams.get('xnm') ?? '', searchParams.get('xqm') ?? '')
  } catch {
    return ''
  }
}

export function parseGenericJwxtPageHtml(
  html: string,
  pageUrl: string,
  kind: JwxtCaptureKind,
  nowIso: string
): JwxtPagePreview {
  if (isJwxtAuthHtml(html, pageUrl)) throw new JwxtAuthExpiredError()
  const candidates: Candidate[] = []
  const kinds: Kind[] =
    kind === 'auto' ? ['exams', 'grades', 'academicProgress', 'schedule'] : [kind]
  for (const table of htmlTables(html)) {
    for (const [index, header] of table.slice(0, 12).entries()) {
      const body = table.slice(index + 1)
      for (const candidate of kinds) {
        if (candidate === 'schedule') {
          const items = gridRows(header, body)
          if (items.length) candidates.push({ kind: candidate, confidence: 10, items })
        }
        const matched = Object.entries(columns[candidate]).flatMap(([key, rule]) => {
          const column = header.findIndex((cell) =>
            rule.test(cell?.text.replace(/\s+/gu, '') ?? '')
          )
          return column < 0 ? [] : [[key, column] as const]
        })
        if (!required[candidate].every((key) => matched.some(([field]) => field === key))) continue
        if (
          candidate === 'grades' &&
          header.some((c) => /考试时间|考场|座位/u.test(c?.text ?? '')) &&
          !matched.some(([key]) => key === 'jd' || key === 'xf')
        )
          continue
        const items = body.map((row) =>
          Object.fromEntries(matched.map(([key, col]) => [key, row[col]?.text ?? '']))
        )
        candidates.push({ kind: candidate, confidence: matched.length, items })
      }
    }
  }
  const semester = sourceSemester(pageUrl)
  const byConfidence = candidates.sort(
    (a, b) => b.confidence - a.confidence || b.items.length - a.items.length
  )
  for (const candidate of byConfidence) {
    const { kind: detectedKind, items } = candidate
    const summary = (count: number) => `识别到 ${count} 条${labels[detectedKind]}记录。`
    if (detectedKind === 'schedule') {
      const { courses } = parseZfsoftScheduleResponse(items, nowIso, semester)
      const scheduled = courses.filter((course) => course.schedule.length > 0)
      if (scheduled.length)
        return {
          detectedKind,
          summary: summary(scheduled.length),
          payload: { schedule: { state: 'valid', data: { courses: scheduled } } }
        }
    } else if (detectedKind === 'grades') {
      const data = parseZfsoftGradesResponse(
        items.map((row) => ({ ...row, semester: row.semester || semester })),
        nowIso
      )
      if (data.length)
        return {
          detectedKind,
          summary: summary(data.length),
          payload: { grades: { state: 'valid', data } }
        }
    } else if (detectedKind === 'exams') {
      const data = parseZfsoftExamsResponse(items, nowIso, semester).filter(
        (exam) => exam.startAt !== null
      )
      if (data.length)
        return {
          detectedKind,
          summary: summary(data.length),
          payload: { exams: { state: 'valid', data } }
        }
    } else {
      const data = parseZfsoftProgressResponse(items, nowIso)
      if (data.length)
        return {
          detectedKind,
          summary: summary(data.length),
          payload: { academicProgress: { state: 'valid', data } }
        }
    }
  }
  return { detectedKind: null, summary: '当前页面没有可识别的教务表格。', payload: {} }
}
