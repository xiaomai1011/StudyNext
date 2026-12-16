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
import { KINGOSOFT_ENDPOINTS, isJwxtReadRequest } from '../endpoints'
import { htmlTables, htmlText } from '../html'
import { parseGenericJwxtPageHtml } from './generic-page'
import {
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftProfileHtml,
  parseZfsoftScheduleResponse
} from './zfsoft-parsers'

type Endpoint = keyof typeof KINGOSOFT_ENDPOINTS
type Row = Record<string, string>
type PullResult<K extends JwxtModuleName> = NonNullable<JwxtModulePayload[K]>
const unavailable = { state: 'unavailable', message: '未找到可识别的教务数据。' } as const
const moduleError = { state: 'error', message: '读取教务模块失败，请稍后手动重试。' } as const
const closedModule = {
  state: 'unavailable',
  message: '青果教务暂未开放此模块自动读取，可尝试抓取当前页。'
} as const

function createRequester(base: string, fetcher: JwxtHttpFetcher, options: JwxtPullOptions) {
  let requested = false
  return async (endpoint: Endpoint, form: Row = {}) => {
    const { signal } = options
    signal?.throwIfAborted()
    if (requested && (options.delayMs ?? 250) > 0)
      await delay(options.delayMs ?? 250, undefined, { signal })
    requested = true
    const [method, path, query] = KINGOSOFT_ENDPOINTS[endpoint]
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

function termFromNumber(raw: string): string {
  const text = raw.normalize('NFKC').trim()
  const value =
    ({ 一: '1', 二: '2', 三: '3', 1: '1', 2: '2', 3: '3' } as Record<string, string>)[text] ?? ''
  return /^[123]$/.test(value) ? value : ''
}

function parseKingosoftSemester(html: string): string {
  const body =
    htmlText(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '') +
    ' ' +
    htmlText(html).slice(0, 4000)
  const range = /(\d{4})\s*[-—~]\s*(\d{4})\s*学年?\s*第?\s*([一二三123])\s*学期?/u.exec(body)
  if (range?.[1] && range[2] && range[3]) {
    const term = termFromNumber(range[3])
    if (term) return `${range[1]}-${range[2]}-${term}`
  }
  const compact = /(\d{4})\s*[-—~]\s*(\d{4})\s*[-—~]\s*([123])/u.exec(body)
  if (compact?.[1] && compact[2] && compact[3]) return `${compact[1]}-${compact[2]}-${compact[3]}`
  const single = /(\d{4})\s*学年\s*第?\s*([一二三123])\s*学期?/u.exec(body)
  if (single?.[1] && single[2]) {
    const term = termFromNumber(single[2])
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

function parseListSchedule(html: string, semester: string, nowIso: string) {
  const records = recordsFromHtml(
    html,
    {
      kcmc: /^(?:课程(?:名称|名)?|科目(?:名称)?)$/,
      kch: /^课程(?:代码|号|编号)$/,
      xqj: /星期|周几/,
      jcs: /节次|课节|上课节/,
      zcd: /周次|教学周|上课周/,
      xm: /教师/,
      cdmc: /教室|地点/,
      semester: /学期/
    },
    ['kcmc', 'xqj', 'jcs', 'zcd']
  )
  if (!records) return null
  return parseZfsoftScheduleResponse(
    records.map((row) => ({ ...row, semester: row.semester || semester })),
    nowIso,
    semester
  ).courses
}

function parseKingosoftSchedule(html: string, pageUrl: string, nowIso: string, semester: string) {
  const preview = parseGenericJwxtPageHtml(html, pageUrl, 'schedule', nowIso)
  if (preview.detectedKind === 'schedule') {
    const schedule = preview.payload.schedule
    if (schedule?.state === 'valid')
      return schedule.data.courses.map((course) => ({
        ...course,
        semester: course.semester || semester
      }))
  }
  const list = parseListSchedule(html, semester, nowIso)
  return list?.length ? list : []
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

export const kingosoftAdapter: JwxtAdapter = {
  kind: 'kingosoft',
  async probeSession(baseUrl, fetcher, options = {}) {
    const request = createRequester(baseUrl, fetcher, options)
    const home = await request('home')
    if (home === null) {
      const menu = await request('menu')
      if (menu === null) throw new Error('JWXT index unavailable')
      return
    }
    if (!htmlText(home) && !/<(?:select|table|iframe|frameset|script|form)\b/i.test(home))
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
      const html = await request('schedule')
      if (html === null) return unavailable
      semester = parseKingosoftSemester(html)
      const pageUrl = baseUrl.replace(/\/$/, '') + '/znpk/Pri_StuSel_rpt.aspx' + termQuery(semester)
      const courses = parseKingosoftSchedule(html, pageUrl, nowIso, semester)
      if (courses.length) return { state: 'valid', data: { courses } } as const
      return /<table\b/i.test(html) ? ({ state: 'empty' } as const) : unavailable
    })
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
          kcxzmc: /类别|课程性质|课程类别/,
          ksxz: /考试(?:性质|方式)/,
          semester: /学期/,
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
    const academicProgress = await run('academicProgress', async () => closedModule)
    const notices = await run('notices', async () => closedModule)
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
