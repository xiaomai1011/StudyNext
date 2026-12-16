import { setTimeout as delay } from 'node:timers/promises'
import type { JwxtModulePayload, JwxtModuleResult } from '@shared/jwxt-contract'
import { maskStudentId } from '@shared/jwxt-url'
import type { JwxtModuleName } from '@shared/types'
import {
  assertJwxtResponse,
  JwxtAuthExpiredError,
  type JwxtAdapter,
  type JwxtFetchInit,
  type JwxtHttpFetcher,
  type JwxtPullOptions
} from '../adapter'
import { QZDATA_ENDPOINTS, isJwxtReadRequest } from '../endpoints'
import { attr, htmlTables, htmlText, stripNonContent, type HtmlCell } from '../html'
import { parseGenericJwxtPageHtml } from './generic-page'
import {
  jwxtWeekday,
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftNoticesResponse,
  parseZfsoftProfileHtml,
  parseZfsoftProgressResponse,
  parseZfsoftScheduleResponse
} from './zfsoft-parsers'

type Endpoint = keyof typeof QZDATA_ENDPOINTS
type Row = Record<string, string>
type PullResult<K extends JwxtModuleName> = NonNullable<JwxtModulePayload[K]>
const unavailable = { state: 'unavailable', message: '未找到可识别的教务数据。' } as const
const moduleError = { state: 'error', message: '读取教务模块失败，请稍后手动重试。' } as const
const WEEK_PATTERN =
  /(?:第\s*)?\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?\s*周(?:\s*[(（][单双][)）])?(?:\s*[,，、]\s*\d{1,2}(?:\s*[-~—–至]\s*\d{1,2})?周(?:\s*[(（][单双][)）])?)*/u

function createRequester(base: string, fetcher: JwxtHttpFetcher, options: JwxtPullOptions) {
  let requested = false
  return async (endpoint: Endpoint, form: Row = {}) => {
    const { signal } = options
    signal?.throwIfAborted()
    if (requested && (options.delayMs ?? 250) > 0)
      await delay(options.delayMs ?? 250, undefined, { signal })
    requested = true
    const [method, path, query] = QZDATA_ENDPOINTS[endpoint]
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

function selectedTerm(html: string): string {
  const body = stripNonContent(html)
  for (const [, opening, block] of body.matchAll(/(<select\b[^>]*>)([\s\S]*?)<\/select\s*>/gi)) {
    const key = attr(opening ?? '', 'id') || attr(opening ?? '', 'name')
    if (!/^xnxq01id$/i.test(key)) continue
    for (const [, attrs, inner] of (block ?? '').matchAll(
      /(<option\b[^>]*>)([\s\S]*?)(?:<\/option\s*>|(?=<option\b))/gi
    )) {
      if (!/\bselected\b/i.test(attrs ?? '')) continue
      const raw = attr(attrs ?? '', 'value') || htmlText(inner ?? '')
      const value = raw.trim()
      if (/^\d{4}-\d{4}-[123]$/.test(value)) return value
    }
  }
  return ''
}

function termQuery(term: string): string {
  const match = /^(\d{4})-\d{4}-([123])$/.exec(term)
  if (!match) return ''
  const xqm = match[2] === '1' ? '3' : match[2] === '2' ? '12' : '16'
  return `?xnm=${match[1]}&xqm=${xqm}`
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

function groupCellLines(lines: string[]): string[][] {
  const groups: string[][] = []
  for (const line of lines) {
    if (!groups.length || /^课程(?:名称)?[:：]/u.test(line)) groups.push([])
    groups.at(-1)?.push(line)
  }
  return groups
}

function gridRowsFromQz(html: string): Row[] {
  const result: Row[] = []
  for (const table of htmlTables(html)) {
    for (const [headerIndex, header] of table.slice(0, 8).entries()) {
      const days = header.map((cell) => jwxtWeekday(cell?.text ?? ''))
      if (new Set(days.filter(Boolean)).size < 7) continue
      for (const row of table.slice(headerIndex + 1)) {
        const periodText =
          row.map((cell) => cell?.text ?? '').find((text) => /\d{1,2}\s*节/u.test(text)) ?? ''
        const period = /(?:第\s*)?(\d{1,2})(?:\s*[-~—–至]\s*(\d{1,2}))?\s*节/u.exec(periodText)
        const jcs = period ? (period[2] ? `${period[1]}-${period[2]}` : period[1]) : ''
        if (!jcs) continue
        days.forEach((day, column) => {
          const cell: HtmlCell | undefined = row[column]
          if (!day || !cell) return
          for (const lines of groupCellLines(cell.lines)) {
            const joined = lines.join(' ')
            const zcd = WEEK_PATTERN.exec(joined)?.[0] ?? ''
            if (!zcd) continue
            const cleaned = lines.map((line) => line.replace(WEEK_PATTERN, '').trim())
            const name = (cleaned[0] ?? '').replace(/^课程(?:名称)?[:：]\s*/u, '')
            if (!name) continue
            let xm = ''
            let cdmc = ''
            const weekLine = lines.findIndex((line) => WEEK_PATTERN.test(line))
            cleaned.slice(1).forEach((line, index) => {
              if (!line) return
              if (/^(?:教师|任课教师)\s*[:：]/u.test(line)) {
                xm = line.replace(/^[^:：]+[:：]\s*/u, '')
              } else if (/^(?:教室|地点|上课地点)\s*[:：]/u.test(line)) {
                cdmc = line.replace(/^[^:：]+[:：]\s*/u, '')
              } else if (weekLine >= 0 && index + 1 < weekLine) {
                xm ||= line
              } else {
                cdmc ||= line
              }
            })
            result.push({ kcmc: name, zcd, xm, cdmc, xqj: String(day), jcs })
          }
        })
      }
      if (result.length) return result
    }
  }
  return result
}

function parseQzSchedule(html: string, pageUrl: string, nowIso: string, semester: string) {
  const grid = gridRowsFromQz(html)
  if (grid.length) return parseZfsoftScheduleResponse(grid, nowIso, semester).courses
  const preview = parseGenericJwxtPageHtml(html, pageUrl, 'schedule', nowIso)
  if (preview.detectedKind === 'schedule') {
    const schedule = preview.payload.schedule
    if (schedule?.state === 'valid')
      return schedule.data.courses.map((course) => ({
        ...course,
        semester: course.semester || semester
      }))
  }
  return []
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

export const qzdataAdapter: JwxtAdapter = {
  kind: 'qzdata',
  async probeSession(baseUrl, fetcher, options = {}) {
    const request = createRequester(baseUrl, fetcher, options)
    const home = await request('home')
    if (home === null) {
      const fallback = await request('schedule')
      if (fallback === null) throw new Error('JWXT index unavailable')
      return
    }
    if (!htmlText(home) && !/<(?:select|table|iframe|frameset|script)\b/i.test(home))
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
    let scheduleHtml: string | null = null
    const schedule = await run('schedule', async () => {
      const html = await request('schedule')
      scheduleHtml = html
      if (html === null) return unavailable
      const term = selectedTerm(html)
      const pageUrl = baseUrl.replace(/\/$/, '') + '/xskb/xskb_list.do' + termQuery(term)
      const courses = parseQzSchedule(html, pageUrl, nowIso, term)
      if (courses.length) return { state: 'valid', data: { courses } } as const
      return /<table\b/i.test(html) ? ({ state: 'empty' } as const) : unavailable
    })
    const semester = scheduleHtml ? selectedTerm(scheduleHtml) : ''
    const grades = await run('grades', async () => {
      const html = await request('grades')
      if (html === null) return unavailable
      const records = recordsFromHtml(
        html,
        {
          kcmc: /^(?:课程(?:名称|名)?|科目(?:名称)?)$/,
          kch: /^课程(?:代码|号|编号)$/,
          cj: /^(?:最终|总评|考试)?(?:成绩|分数|得分)$/,
          xf: /^学分$/,
          jd: /^(?:学分)?绩点$/,
          semester: /学期/,
          kcxzmc: /课程性质|课程类别/,
          ksxz: /考试(?:性质|方式)/,
          jsxm: /教师/
        },
        ['kcmc', 'cj']
      )
      if (!records) return unavailable
      return htmlResult(
        records,
        parseZfsoftGradesResponse(
          records.map((row) => ({ ...row, semester: row.semester || semester })),
          nowIso
        ),
        true
      )
    })
    const exams = await run('exams', async () => {
      const html = await request('exams')
      if (html === null) return unavailable
      const records = recordsFromHtml(
        html,
        {
          kcmc: /^(?:课程(?:名称|名)?|科目(?:名称)?)$/,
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
          xfyqjd_mc: /类别|课程性质|模块|学分要求/u,
          yqzxf: /应修|要求学分|最低学分|规定学分/u,
          hdxf: /已修|已获|获得学分|实获/u,
          zxxf: /在修|修读中/u,
          qkxf: /剩余|欠缺|未修/u
        },
        ['xfyqjd_mc', 'yqzxf', 'hdxf']
      )
      if (!records) return unavailable
      return htmlResult(records, parseZfsoftProgressResponse(records, nowIso), true)
    })
    const notices = await run('notices', async () => {
      const html = await request('notices')
      if (html === null) return unavailable
      const parsed = parseZfsoftNoticesResponse(html, baseUrl, nowIso)
      if (parsed.length) return { state: 'valid', data: parsed } as const
      return { state: 'empty' } as const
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
    return { schedule, grades, exams, academicProgress, notices, profile }
  }
}
