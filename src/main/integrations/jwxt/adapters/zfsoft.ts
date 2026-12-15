import { setTimeout as delay } from 'node:timers/promises'
import type { JwxtModulePayload, JwxtModuleResult } from '@shared/jwxt-contract'
import type { JwxtModuleName } from '@shared/types'
import {
  assertJwxtResponse,
  isJwxtAuthHtml,
  JwxtAuthExpiredError,
  type JwxtAdapter,
  type JwxtHttpFetcher,
  type JwxtPullOptions
} from '../adapter'
import { ZFSOFT_ENDPOINTS } from '../endpoints'
import { attr, htmlText, stripNonContent } from '../html'
import {
  formatZfsoftSemester,
  parseZfsoftAdjustmentsResponse,
  parseZfsoftExamsResponse,
  parseZfsoftGradesResponse,
  parseZfsoftNoticesResponse,
  parseZfsoftPeriodBellTable,
  parseZfsoftProfileHtml,
  parseZfsoftProgressResponse,
  parseZfsoftScheduleResponse,
  record,
  rows,
  type ZfsoftPeriodMap
} from './zfsoft-parsers'

export * from './zfsoft-parsers'
export const isZfsoftAuthHtml = isJwxtAuthHtml

type Endpoint = keyof typeof ZFSOFT_ENDPOINTS
type Requester = ReturnType<typeof createRequester>
type Form = Record<string, string>
type PullResult<K extends JwxtModuleName> = NonNullable<JwxtModulePayload[K]>
const unavailable = { state: 'unavailable', message: '未找到可识别的教务数据。' } as const
const moduleError = { state: 'error', message: '读取教务模块失败，请稍后手动重试。' } as const

function createRequester(base: string, fetcher: JwxtHttpFetcher, options: JwxtPullOptions) {
  let requested = false
  return async (endpoint: Endpoint, form: Form = {}) => {
    const { signal } = options
    signal?.throwIfAborted()
    if (requested && (options.delayMs ?? 250) > 0)
      await delay(options.delayMs ?? 250, undefined, { signal })
    requested = true
    const [method, path, query] = ZFSOFT_ENDPOINTS[endpoint]
    const response = await fetcher(base.replace(/\/$/, '') + path + '?' + query, {
      method,
      ...(signal ? { signal } : {}),
      ...(method === 'POST'
        ? {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: new URLSearchParams(form).toString()
          }
        : {})
    })
    signal?.throwIfAborted()
    assertJwxtResponse(response)
    if ([404, 405, 501].includes(response.status)) return null
    if (response.status < 200 || response.status >= 300) throw new Error('JWXT request failed')
    return response.text
  }
}

function decodeResponse(text: string | null): unknown {
  if (text === null) return null
  const input = text.trim()
  if (!input.startsWith('{') && !input.startsWith('[')) return input
  const data: unknown = JSON.parse(input)
  const result = record(data)
  if ([401, 403].includes(Number(result.code))) throw new JwxtAuthExpiredError()
  if (result.success === false || result.ok === false || Number(result.code) >= 400)
    throw new Error('JWXT query rejected')
  return data
}

function calendarTermFor(nowIso: string): Form {
  const date = new Date(new Date(nowIso).getTime() + 8 * 3600_000)
  const month = date.getUTCMonth() + 1
  const year = date.getUTCFullYear()
  return {
    xnm: String(year - (month < 8 ? 1 : 0)),
    xqm: month >= 8 || month === 1 ? '3' : '12'
  }
}

function termFromIndex(html: string | null, nowIso: string): Form {
  const guess = calendarTermFor(nowIso)
  for (const [, opening, body] of stripNonContent(html ?? '').matchAll(
    /(<select\b[^>]*>)(.*?)<\/select\s*>/gis
  )) {
    const key = attr(opening ?? '', 'id') || attr(opening ?? '', 'name')
    if (key !== 'xnm' && key !== 'xqm') continue
    for (const [option] of (body ?? '').matchAll(/<option\b[^>]*>/gi)) {
      if (!/\sselected(?:\s|=|>)/i.test(option)) continue
      const value = attr(option, 'value')
      if ((key === 'xnm' ? /^\d{4}$/ : /^(?:3|12|16)$/).test(value)) guess[key] = value
    }
  }
  return guess
}

function previousTerm(base: Form): Form {
  const xnm = base.xnm ?? ''
  if (base.xqm === '12') return { xnm, xqm: '3' }
  if (base.xqm === '3') return { xnm: String(Number(xnm) - 1), xqm: '12' }
  if (base.xqm === '16') return { xnm, xqm: '12' }
  return { xnm, xqm: '12' }
}

export function candidateTerms(indexHtml: string | null, nowIso: string): Form[] {
  const selectedTerm = termFromIndex(indexHtml, nowIso)
  const calendarTerm = calendarTermFor(nowIso)
  const terms = [selectedTerm, calendarTerm, previousTerm(selectedTerm)]
  const seen = new Set<string>()
  return terms
    .filter((term) => {
      const key = `${term.xnm ?? ''}:${term.xqm ?? ''}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, 3)
}

function listResult<T>(
  rawRows: readonly unknown[] | null,
  data: readonly T[]
): JwxtModuleResult<readonly T[]> {
  if (data.length) return { state: 'valid', data }
  return rawRows?.length === 0 ? { state: 'empty' } : unavailable
}

async function queryPages(
  request: Requester,
  endpoint: Endpoint,
  terms: Form,
  showCount: string
): Promise<unknown[] | null> {
  const all: unknown[] = []
  for (let page = 1; page <= 20; page++) {
    const data = decodeResponse(
      await request(endpoint, {
        ...terms,
        _search: 'false',
        'queryModel.showCount': showCount,
        'queryModel.currentPage': String(page)
      })
    )
    const list = rows(data)
    if (!list) return null
    all.push(...list)
    const envelope = record(data)
    const meta = { ...record(envelope.data), ...envelope }
    const pages = Number(
      meta.totalPage ?? meta.totalPages ?? (meta.records !== undefined ? meta.total : 0) ?? 0
    )
    const count = Number(meta.totalCount ?? meta.records ?? 0)
    if ((pages && page < pages) || (count && all.length < count)) {
      if (list.length === 0 || page === 20) throw new Error('JWXT incomplete result')
      continue
    }
    // At the row limit without completeness metadata, do not overwrite a full cache.
    if (!pages && !count && list.length >= Number(showCount)) continue
    return all
  }
  throw new Error('JWXT incomplete result')
}

export const zfsoftAdapter: JwxtAdapter = {
  kind: 'zfsoft',
  async probeSession(baseUrl, fetcher, options = {}) {
    const html = await createRequester(baseUrl, fetcher, options)('term')
    if (html === null || (!htmlText(html) && !/<select\b/i.test(html)))
      throw new Error('JWXT index unavailable')
    if (!/(?:xnm|xqm|课表|kbList)/i.test(stripNonContent(html)))
      throw new Error('JWXT index not recognized')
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

    const index = await optional(() => request('term'))
    const indexPeriodMap = parseZfsoftPeriodBellTable(index ?? '')
    const bellProbeCache = new Map<string, Map<number, readonly [string, string]>>()
    const bellEndpoints: readonly { endpoint: Endpoint; form: (term: Form) => Form }[] = [
      { endpoint: 'bellTimes', form: (term) => ({ ...term, kzlx: 'ck' }) },
      { endpoint: 'bellTimesGet', form: () => ({}) },
      { endpoint: 'bellTimesFallback', form: (term) => ({ ...term, kzlx: 'ck' }) },
      { endpoint: 'bellTimesFallbackGet', form: () => ({}) }
    ]
    const resolveEndpointPeriodMap = async (
      candidate: Form
    ): Promise<Map<number, readonly [string, string]>> => {
      const cacheKey = `${candidate.xnm ?? ''}:${candidate.xqm ?? ''}`
      const cached = bellProbeCache.get(cacheKey)
      if (cached) return cached
      let found = new Map<number, readonly [string, string]>()
      for (const { endpoint, form } of bellEndpoints) {
        const parsed = await optional(async () => {
          const raw = decodeResponse(await request(endpoint, form(candidate)))
          return parseZfsoftPeriodBellTable(raw)
        })
        if (parsed && parsed.size > 0) {
          found = parsed
          break
        }
      }
      bellProbeCache.set(cacheKey, found)
      return found
    }
    const selectedTerm = termFromIndex(index ?? null, nowIso)
    const termsList = candidateTerms(index ?? null, nowIso)
    let effectiveTerms = selectedTerm
    let effectiveSemester = formatZfsoftSemester(effectiveTerms.xnm ?? '', effectiveTerms.xqm ?? '')
    let fallbackProfile = null as ReturnType<typeof parseZfsoftProfileHtml>

    const schedule = await run('schedule', async () => {
      let result: PullResult<'schedule'> = unavailable
      let failed = false
      const outcomes: ('empty' | 'other' | 'failed')[] = []
      outer: for (const candidate of termsList) {
        let outcome: 'empty' | 'other' | 'failed' = 'failed'
        for (const endpoint of ['schedule', 'scheduleFallback'] as const) {
          const candidateSemester = formatZfsoftSemester(candidate.xnm ?? '', candidate.xqm ?? '')
          const page = await optional(async () => {
            const data = decodeResponse(await request(endpoint, { ...candidate, kzlx: 'ck' }))
            const raw = rows(data, ['kbList', 'data'])
            // 按需探测：只有确实拿到课程行、且响应自身没有完整官方作息表时才探测节次时间接口。
            let periodMap: ZfsoftPeriodMap = indexPeriodMap
            if (raw && raw.length > 0 && parseZfsoftPeriodBellTable(data).size === 0) {
              const endpointPeriodMap = await resolveEndpointPeriodMap(candidate)
              if (endpointPeriodMap.size > 0) periodMap = endpointPeriodMap
            }
            return {
              raw,
              ...parseZfsoftScheduleResponse(data, nowIso, candidateSemester, periodMap)
            }
          })
          if (!page) {
            failed = true
            continue
          }
          outcome = page.raw?.length === 0 ? 'empty' : 'other'
          fallbackProfile ??= page.fallbackProfile
          if (page.courses.length) {
            effectiveTerms = candidate
            effectiveSemester = candidateSemester
            const extra = await optional(async () => {
              const raw = decodeResponse(await request('adjustments', { ...candidate, kzlx: 'ck' }))
              const parsed = parseZfsoftAdjustmentsResponse(raw, nowIso)
              return parsed.length ||
                rows(raw, ['items', 'rows', 'list', 'data', 'tkList'])?.length === 0
                ? parsed
                : undefined
            })
            result = {
              state: 'valid',
              data: { courses: page.courses, ...(extra ? { adjustments: extra } : {}) }
            }
            break outer
          }
          if (page.raw?.length === 0) break
        }
        outcomes.push(outcome)
      }
      if (result.state === 'valid') return result
      if (outcomes.length && outcomes.every((outcome) => outcome === 'empty'))
        return { state: 'empty' }
      return failed ? moduleError : unavailable
    })

    const grades = await run('grades', async () => {
      let failed = false
      for (const endpoint of ['grades', 'gradesFallback'] as const) {
        const raw = await optional(() => queryPages(request, endpoint, { xnm: '', xqm: '' }, '200'))
        if (raw === undefined) {
          failed = true
          continue
        }
        const result = listResult(raw, parseZfsoftGradesResponse(raw, nowIso))
        if (result.state !== 'unavailable') return result
      }
      return failed ? moduleError : unavailable
    })
    const exams = await run('exams', async () => {
      const calendarTerm = calendarTermFor(nowIso)
      const attempts: { endpoint: Endpoint; form: Form }[] = []
      const seen = new Set<string>()
      const add = (endpoint: Endpoint, form: Form) => {
        const key = endpoint + '?' + new URLSearchParams(form).toString()
        if (seen.has(key)) return
        seen.add(key)
        attempts.push({ endpoint, form })
      }
      const termForm = (term: Form): Form => ({ xnm: term.xnm ?? '', xqm: term.xqm ?? '' })
      const allForm: Form = { xnm: '', xqm: '' }
      add('exams', termForm(effectiveTerms))
      add('exams', allForm)
      if (
        `${effectiveTerms.xnm ?? ''}:${effectiveTerms.xqm ?? ''}` !==
        `${calendarTerm.xnm ?? ''}:${calendarTerm.xqm ?? ''}`
      )
        add('exams', termForm(calendarTerm))
      for (const endpoint of ['examsAltGnmkdm', 'examsFallback'] as const) {
        add(endpoint, termForm(effectiveTerms))
        add(endpoint, allForm)
      }
      let failed = false
      let sawEmpty = false
      for (const attempt of attempts) {
        const raw = await optional(() => queryPages(request, attempt.endpoint, attempt.form, '100'))
        if (raw === undefined) {
          failed = true
          continue
        }
        if (raw === null) continue
        const attemptSemester =
          attempt.form.xnm && attempt.form.xqm
            ? formatZfsoftSemester(attempt.form.xnm, attempt.form.xqm)
            : effectiveSemester
        const parsed = Array.from(
          new Map(
            parseZfsoftExamsResponse(raw, nowIso, attemptSemester).map((exam) => [exam.id, exam])
          ).values()
        )
        if (parsed.length) return { state: 'valid', data: parsed }
        if (raw.length === 0) sawEmpty = true
      }
      if (sawEmpty) return { state: 'empty' }
      return failed ? moduleError : unavailable
    })
    const academicProgress = await run('academicProgress', async () => {
      let failed = 0
      let sawEmpty = false
      const first = await optional(async () => {
        const raw = decodeResponse(await request('progress'))
        return listResult(
          rows(raw, ['items', 'rows', 'list', 'data', 'xfyqList']),
          parseZfsoftProgressResponse(raw, nowIso)
        )
      })
      if (first === undefined) failed++
      else if (first.state === 'valid') return first
      else if (first.state === 'empty') sawEmpty = true
      const second = await optional(async () => {
        const raw = await queryPages(request, 'progressQuery', { xnm: '', xqm: '' }, '100')
        if (raw === null) return unavailable
        return listResult(raw, parseZfsoftProgressResponse(raw, nowIso))
      })
      if (second === undefined) failed++
      else if (second.state === 'valid') return second
      else if (second.state === 'empty') sawEmpty = true
      const third = await optional(async () => {
        const raw = decodeResponse(
          await request('progressFallback', { ...effectiveTerms, kzlx: 'ck' })
        )
        return listResult(
          rows(raw, ['items', 'rows', 'list', 'data', 'xfyqList']),
          parseZfsoftProgressResponse(raw, nowIso)
        )
      })
      if (third === undefined) failed++
      else if (third.state === 'valid') return third
      else if (third.state === 'empty') sawEmpty = true
      if (sawEmpty) return { state: 'empty' }
      return failed === 3 ? moduleError : unavailable
    })
    const notices = await run('notices', async () => {
      const raw = decodeResponse(await request('notices'))
      return listResult(
        rows(raw, ['items', 'rows', 'list', 'data', 'newsList']),
        parseZfsoftNoticesResponse(raw, baseUrl, nowIso)
      )
    })
    const profile = await run('profile', async () => {
      const html = await optional(() => request('profile'))
      const parsed = html ? parseZfsoftProfileHtml(html, nowIso) : null
      if (!fallbackProfile && !parsed) return html === undefined ? moduleError : unavailable
      const fallback = fallbackProfile ?? parsed
      const merged = parsed ?? fallback
      if (!merged) return unavailable
      return {
        state: 'valid',
        data: {
          studentName: merged.studentName ?? fallback?.studentName ?? null,
          studentIdMasked: merged.studentIdMasked ?? fallback?.studentIdMasked ?? null,
          college: merged.college ?? fallback?.college ?? null,
          major: merged.major ?? fallback?.major ?? null,
          className: merged.className ?? fallback?.className ?? null,
          gradeYear: merged.gradeYear ?? fallback?.gradeYear ?? null,
          statusLabel: merged.statusLabel ?? fallback?.statusLabel ?? null,
          currentTerm: merged.currentTerm || fallback?.currentTerm || effectiveSemester || null,
          updatedAt: nowIso
        }
      }
    })
    return { schedule, grades, exams, academicProgress, notices, profile }
  }
}
