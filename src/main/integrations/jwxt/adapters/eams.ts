import { setTimeout as delay } from 'node:timers/promises'
import type { JwxtModulePayload, JwxtModuleResult } from '@shared/jwxt-contract'
import { maskStudentId } from '@shared/jwxt-url'
import type { JwxtCourse, JwxtModuleName } from '@shared/types'
import {
  assertJwxtResponse,
  JwxtAuthExpiredError,
  type JwxtAdapter,
  type JwxtFetchInit,
  type JwxtHttpFetcher,
  type JwxtPullOptions
} from '../adapter'
import { EAMS_ENDPOINTS, isJwxtReadRequest } from '../endpoints'
import { attr, htmlTables, htmlText, stripNonContent } from '../html'
import { parseGenericJwxtPageHtml } from './generic-page'
import {
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftProfileHtml,
  parseZfsoftProgressResponse,
  parseZfsoftScheduleResponse,
  parseZfsoftWeeks
} from './zfsoft-parsers'

type Endpoint = keyof typeof EAMS_ENDPOINTS
type Row = Record<string, string>
type PullResult<K extends JwxtModuleName> = NonNullable<JwxtModulePayload[K]>
const unavailable = { state: 'unavailable', message: '未找到可识别的教务数据。' } as const
const moduleError = { state: 'error', message: '读取教务模块失败，请稍后手动重试。' } as const
const noticesClosed = { state: 'unavailable', message: '树维 EAMS 暂未开放通知自动读取。' } as const

function createRequester(base: string, fetcher: JwxtHttpFetcher, options: JwxtPullOptions) {
  let requested = false
  return async (endpoint: Endpoint, form: Row = {}) => {
    const { signal } = options
    signal?.throwIfAborted()
    if (requested && (options.delayMs ?? 250) > 0)
      await delay(options.delayMs ?? 250, undefined, { signal })
    requested = true
    const [method, path, query] = EAMS_ENDPOINTS[endpoint]
    const url = base.replace(/\/$/, '') + path + (query ? '?' + query : '')
    const init: JwxtFetchInit = {
      method,
      ...(signal ? { signal } : {}),
      ...(method === 'POST'
        ? {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: new URLSearchParams(form).toString()
          }
        : {})
    }
    if (!isJwxtReadRequest(base, new URL(url), init))
      throw new Error('JWXT read-only request rejected')
    const response = await fetcher(url, init)
    signal?.throwIfAborted()
    assertJwxtResponse(response)
    if ([404, 405, 501].includes(response.status)) return null
    if (response.status < 200 || response.status >= 300) throw new Error('JWXT request failed')
    return response.text
  }
}

function termFromChar(raw: string): string {
  const value =
    ({ 一: '1', 二: '2', 三: '3', 1: '1', 2: '2', 3: '3' } as Record<string, string>)[raw.trim()] ??
    ''
  return /^[123]$/.test(value) ? value : ''
}

function parseEamsSemester(raw: string): string {
  const text = raw.normalize('NFKC')
  const range = /(\d{4})\s*[-—~]\s*(\d{4})\s*学年\s*第?\s*([一二三123])\s*学期?/u.exec(text)
  if (range?.[1] && range[2] && range[3]) {
    const term = termFromChar(range[3])
    if (term) return `${range[1]}-${range[2]}-${term}`
  }
  const compact = /(\d{4})\s*[-—~]\s*(\d{4})\s*[-—~]\s*([123])/u.exec(text)
  if (compact?.[1] && compact[2] && compact[3]) return `${compact[1]}-${compact[2]}-${compact[3]}`
  const single = /(\d{4})\s*学年\s*第?\s*([一二三123])\s*学期?/u.exec(text)
  if (single?.[1] && single[2]) {
    const term = termFromChar(single[2])
    if (term) return `${single[1]}-${Number(single[1]) + 1}-${term}`
  }
  return ''
}

function termQuery(term: string): string {
  const match = /^(\d{4})-\d{4}-([123])$/.exec(term)
  if (!match) return ''
  const xqm = match[2] === '1' ? '3' : match[2] === '2' ? '12' : '16'
  return `?xnm=${match[1]}&xqm=${xqm}`
}

function eamsSelect(html: string, name: string): { value: string; text: string } | null {
  for (const [, opening, block] of stripNonContent(html).matchAll(
    /(<select\b[^>]*>)([\s\S]*?)<\/select\s*>/gi
  )) {
    const key = attr(opening ?? '', 'name') || attr(opening ?? '', 'id')
    if (key !== name) continue
    for (const [, attrs, inner] of (block ?? '').matchAll(
      /(<option\b[^>]*>)([\s\S]*?)(?:<\/option\s*>|(?=<option\b))/gi
    )) {
      if (!/\bselected\b/i.test(attrs ?? '')) continue
      const value = attr(attrs ?? '', 'value') || htmlText(inner ?? '')
      return { value: value.trim(), text: htmlText(inner ?? '') || value.trim() }
    }
  }
  return null
}

function eamsFieldValue(html: string, name: string): string {
  for (const match of html.matchAll(
    /bg\.form\.addInput\(\s*form\s*,\s*["']([^"']+)["']\s*,\s*["']([^"']*)["']\s*\)/gi
  )) {
    if (match[1] === name) return (match[2] ?? '').trim()
  }
  for (const [tag] of stripNonContent(html).matchAll(/<input\b[^>]*>/gi)) {
    const key = attr(tag, 'name') || attr(tag, 'id')
    if (key === name) return attr(tag, 'value').trim()
  }
  return eamsSelect(html, name)?.value ?? ''
}

function eamsFormInfo(html: string): { ids: string; semesterId: string; semester: string } {
  const ids = eamsFieldValue(html, 'ids')
  const semesterId = eamsFieldValue(html, 'semester.id')
  const selected = eamsSelect(html, 'semester.id')
  const semester =
    parseEamsSemester(selected?.text ?? '') ||
    parseEamsSemester(htmlText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '')) ||
    parseEamsSemester(htmlText(html).slice(0, 1500))
  return { ids, semesterId, semester }
}

function unquote(raw: string): string {
  const text = raw.trim()
  if (
    text.length >= 2 &&
    ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))
  ) {
    return text
      .slice(1, -1)
      .replace(/\\(["'\\nrt])/g, (_match, char: string) =>
        char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char
      )
  }
  return text
}

function splitTaskArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quote = ''
  let escaped = false
  for (const char of raw) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (quote) {
      current += char
      if (char === '\\') escaped = true
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current += char
    } else if (char === ',') {
      args.push(current.trim())
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) args.push(current.trim())
  return args
}

/** EAMS `vaildWeeks` 01 位图转换为紧凑周次区间列表。 */
export function weeksFromEamsBitmap(raw: string): { weeks: string; maxWeek: number } {
  const bits = raw.replace(/\s+/gu, '')
  if (!/^[01]{2,}$/.test(bits)) return { weeks: '', maxWeek: 0 }
  const weeks = [...bits].flatMap((bit, index) => (bit === '1' ? [index + 1] : []))
  if (!weeks.length) return { weeks: '', maxWeek: 0 }
  const parts: string[] = []
  let start = weeks[0] ?? 1
  let previous = start
  for (const week of weeks.slice(1)) {
    if (week === previous + 1) {
      previous = week
      continue
    }
    parts.push(start === previous ? String(start) : `${start}-${previous}`)
    start = week
    previous = week
  }
  parts.push(start === previous ? String(start) : `${start}-${previous}`)
  return { weeks: parts.join(','), maxWeek: weeks.at(-1) ?? 0 }
}

type ScriptEvent =
  | { type: 'index'; position: number; day: number; unit: number }
  | { type: 'activity'; position: number; args: string[] }

function taskActivityRows(html: string): Row[] {
  const scripts = Array.from(
    html.matchAll(/<\s*script\b[^>]*>([\s\S]*?)<\s*\/\s*script\s*>/gi),
    (match) => match[1] ?? ''
  )
  const chunks = scripts.length ? scripts : [html]
  const rows: Row[] = []
  for (const script of chunks) {
    if (!/TaskActivity|unitCount/i.test(script)) continue
    const events: ScriptEvent[] = []
    for (const match of script.matchAll(
      /(?:var\s+|let\s+)?index\s*=\s*(\d+)\s*\*\s*unitCount\s*\+\s*(\d+)/gi
    )) {
      events.push({
        type: 'index',
        position: match.index ?? 0,
        day: Number(match[1]),
        unit: Number(match[2])
      })
    }
    for (const match of script.matchAll(/new\s+TaskActivity\s*\(([^)]*)\)/gi)) {
      events.push({
        type: 'activity',
        position: match.index ?? 0,
        args: splitTaskArgs(match[1] ?? '')
      })
    }
    events.sort((a, b) => a.position - b.position)
    const used = new Set<number>()
    for (const activity of events) {
      if (activity.type !== 'activity') continue
      let nearest = -1
      let bestDistance = Number.POSITIVE_INFINITY
      let nearestPrecedes = false
      events.forEach((event, index) => {
        if (event.type !== 'index' || used.has(index)) return
        const distance = Math.abs(event.position - activity.position)
        const precedes = event.position <= activity.position
        if (
          distance < bestDistance ||
          (distance === bestDistance && precedes && !nearestPrecedes)
        ) {
          bestDistance = distance
          nearest = index
          nearestPrecedes = precedes
        }
      })
      if (nearest < 0) continue
      used.add(nearest)
      const indexEvent = events[nearest]
      if (indexEvent?.type !== 'index') continue
      const args = activity.args.map(unquote)
      const courseName = args[3] ?? ''
      if (!courseName) continue
      const rawWeeks = args[6] ?? ''
      const bitmap = weeksFromEamsBitmap(rawWeeks)
      const parsedWeeks = bitmap.weeks ? bitmap : parseZfsoftWeeks(rawWeeks)
      if (!parsedWeeks.weeks) continue
      const weekday = indexEvent.day + 1
      if (weekday < 1 || weekday > 7) continue
      const period = indexEvent.unit + 1
      rows.push({
        kcmc: courseName,
        kch: args[2] ?? '',
        xm: args[1] ?? '',
        cdmc: args[5] ?? '',
        zcd: parsedWeeks.weeks,
        xqj: String(weekday),
        jcs: String(period)
      })
    }
  }
  return rows
}

function parseEamsSchedule(
  html: string,
  pageUrl: string,
  nowIso: string,
  semester: string
): JwxtCourse[] | null {
  const activityRows = taskActivityRows(html)
  if (activityRows.length) {
    return parseZfsoftScheduleResponse(
      activityRows.map((row) => ({ ...row, semester })),
      nowIso,
      semester
    ).courses
  }
  const preview = parseGenericJwxtPageHtml(html, pageUrl, 'schedule', nowIso)
  if (preview.detectedKind === 'schedule') {
    const schedule = preview.payload.schedule
    if (schedule?.state === 'valid')
      return schedule.data.courses.map((course) => ({
        ...course,
        semester: course.semester || semester
      }))
  }
  return null
}

function recordsFromHtml(
  html: string,
  mapping: Record<string, RegExp>,
  required: string[]
): Row[] | null {
  for (const table of htmlTables(html)) {
    for (const [index, header] of table.slice(0, 12).entries()) {
      const labels = header.map((cell) => cell?.text.replace(/\s+/gu, '') ?? '')
      const matched = Object.entries(mapping).flatMap(([key, rule]) => {
        const column = labels.findIndex((label) => rule.test(label))
        return column < 0 ? [] : [[key, column] as const]
      })
      if (!required.every((key) => matched.some(([field]) => field === key))) continue
      return table
        .slice(index + 1)
        .map((row) =>
          Object.fromEntries(matched.map(([key, column]) => [key, row[column]?.text ?? '']))
        )
    }
  }
  return null
}

function maskProfileId(value: string | null): string | null {
  if (!value) return null
  return value.includes('*') ? value : maskStudentId(value)
}

function htmlResult<T>(
  records: Row[] | null,
  parsed: readonly T[],
  emptyOnBlank: boolean
): JwxtModuleResult<readonly T[]> {
  if (parsed.length) return { state: 'valid', data: parsed }
  if (records?.length === 0 && emptyOnBlank) return { state: 'empty' }
  return unavailable
}

export const eamsAdapter: JwxtAdapter = {
  kind: 'eams',
  async probeSession(baseUrl, fetcher, options = {}) {
    const request = createRequester(baseUrl, fetcher, options)
    const home = await request('home')
    if (home === null) {
      const fallback = await request('homeFallback')
      if (fallback === null) throw new Error('JWXT index unavailable')
      return
    }
    if (!htmlText(home) && !/<(?:select|table|iframe|frameset|script|form|input)\b/i.test(home))
      throw new Error('JWXT index unavailable')
  },
  async pullAll(baseUrl, fetcher, options = {}) {
    const nowIso = options.nowIso ?? new Date().toISOString()
    const request = createRequester(baseUrl, fetcher, options)
    const optional = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await read()
      } catch (error) {
        if (error instanceof JwxtAuthExpiredError || options.signal?.aborted) throw error
        return undefined
      }
    }
    const run = async <K extends JwxtModuleName>(
      module: K,
      read: () => Promise<PullResult<K>>
    ): Promise<PullResult<K>> => {
      const result = (await optional(read)) ?? moduleError
      options.onModule?.(module, result.state)
      return result
    }

    let semester = ''
    const schedule = await run('schedule', async () => {
      const indexHtml = await request('scheduleIndex')
      if (indexHtml === null) return unavailable
      const info = eamsFormInfo(indexHtml)
      semester = info.semester
      const pageUrl = baseUrl.replace(/\/$/, '') + '/courseTableForStd.action' + termQuery(semester)
      if (/^\d{1,12}$/.test(info.ids) && /^\d{1,6}$/.test(info.semesterId)) {
        const tableHtml = await request('schedule', {
          ignoreHead: '1',
          'setting.kind': 'std',
          'semester.id': info.semesterId,
          ids: info.ids
        })
        if (tableHtml !== null) {
          const courses = parseEamsSchedule(tableHtml, pageUrl, nowIso, semester)
          if (courses?.length) return { state: 'valid', data: { courses } } as const
          if (/<table\b/i.test(tableHtml)) return { state: 'empty' } as const
        }
      }
      const fallback = parseEamsSchedule(indexHtml, pageUrl, nowIso, semester)
      if (fallback?.length) return { state: 'valid', data: { courses: fallback } } as const
      return /<table\b/i.test(indexHtml) ? ({ state: 'empty' } as const) : unavailable
    })
    const grades = await run('grades', async () => {
      let html = await request('grades')
      if (html === null) html = await request('gradesFallback')
      if (html === null) return unavailable
      const records = recordsFromHtml(
        html,
        {
          semester: /学年学期|学期/,
          kcmc: /^(?:课程(?:名称|名)?|科目(?:名称)?)$/,
          kch: /^课程(?:代码|号|编号)$/,
          kcxzmc: /类别|课程性质|课程类别|课程类型/,
          xf: /^学分$/,
          cj: /^(?:最终|总评|考试)?(?:成绩|分数|得分)$/,
          jd: /^(?:学分)?绩点$/,
          ksxz: /考试(?:性质|方式)/,
          jsxm: /教师/
        },
        ['kcmc', 'cj']
      )
      if (!records) return unavailable
      return htmlResult(
        records,
        parseZfsoftGradesResponse(
          records.map((row) => {
            const rawTerm = row.semester ?? ''
            return {
              ...row,
              semester: parseEamsSemester(rawTerm) || rawTerm || semester
            }
          }),
          nowIso
        ),
        true
      )
    })
    const exams = await run('exams', async () => {
      let html = await request('exams')
      if (html === null) html = await request('examsFallback')
      if (html === null) return unavailable
      const records = recordsFromHtml(
        html,
        {
          kcmc: /^(?:考试课程|课程(?:名称|名)?|科目(?:名称)?)$/,
          ksrq: /^(?:考试日期|日期)$/,
          kssj: /^(?:考试时间|时间)$/,
          cdmc: /考场|考试地点|教室/,
          cdxqmc: /校区/,
          zwh: /座位/,
          ksfs: /考试方式|考核方式/,
          semester: /学期/
        },
        ['kcmc', 'kssj']
      )
      if (!records) return unavailable
      return htmlResult(
        records,
        parseZfsoftExamsResponse(
          records.map((row) => ({ ...row, semester: row.semester || semester })),
          nowIso,
          semester
        ),
        true
      )
    })
    const academicProgress = await run('academicProgress', async () => {
      const html = await request('progress')
      if (html === null) return unavailable
      const records = recordsFromHtml(
        html,
        {
          xfyqjd_mc: /类别|课程性质|模块|学分要求|课程模块/u,
          yqzxf: /应修|要求学分|最低学分|规定学分|要求总学分|毕业学分/u,
          hdxf: /已修|已获|获得学分|实获/u,
          zxxf: /在修|修读中/u,
          qkxf: /剩余|欠缺|未修|尚需|缺少/u
        },
        ['xfyqjd_mc', 'yqzxf', 'hdxf']
      )
      if (records) return htmlResult(records, parseZfsoftProgressResponse(records, nowIso), true)
      const parsed = parseZfsoftProgressResponse(html, nowIso)
      return parsed.length ? { state: 'valid', data: parsed } : unavailable
    })
    const profile = await run('profile', async () => {
      const html = await request('profile')
      if (html === null) return unavailable
      const parsed = parseZfsoftProfileHtml(html, nowIso)
      if (!parsed) return unavailable
      return {
        state: 'valid',
        data: {
          ...parsed,
          studentIdMasked: maskProfileId(parsed.studentIdMasked),
          currentTerm: parsed.currentTerm || semester || null,
          updatedAt: nowIso
        }
      } as const
    })
    const notices = await run('notices', async () => noticesClosed)
    return { schedule, grades, exams, academicProgress, notices, profile }
  }
}
