import {
  mergeCourseScoreOverview,
  type AnanasPdfStatus,
  type CourseScoreOverview
} from '../cookie-api'
import {
  ChaoxingParseError,
  detectLoginState,
  parseExamList,
  parseNoticeList,
  readHiddenValue,
  type ChaoxingExamRecord,
  type ChaoxingNoticeRecord
} from '../parsers'
import {
  compressWeeks,
  parseSchedulePayload,
  parseScheduleWeeksPayload,
  type AggregatedScheduleLesson,
  type ChaoxingSchedule,
  type RawScheduleLesson,
  type SchedulePayload
} from '../schedule'
import {
  describeError,
  hasNoticeListPayload,
  hasScheduleSemester,
  isBlockedResponse,
  looksLikeExplicitlyEmptyExamPage,
  resolveBlockedChallengeUrl,
  readFailedWeeks,
  throwIfCancelled
} from './helpers'
import type { AdapterRuntime } from './runtime'
import {
  BASE_URL,
  COURSE_MIDDLE_URL,
  ChaoxingAccessError,
  EXAM_LIST_URL,
  MAX_SCHEDULE_WEEKS,
  NOTICE_LIST_REFERER,
  NOTICE_LIST_URL,
  NOTICE_MAX_PAGES,
  SCHEDULE_CHUNK_GAP_MS,
  SCHEDULE_CHUNK_SIZE,
  SCHEDULE_REFERER,
  SCHEDULE_URL,
  type PullContext
} from './types'

/**
 * 通知：优先直连 PC Web 的 `getNoticeList`（最多 3 页，按 lastGetId 翻页）；
 * 只有纯 HTTP 不可用（非 JSON / 4xx / 网络错误）时才回退到 Portal 视图。
 *
 * 两种路径都失败时必须给出诚实的警告，不能把“没读到”静默成“没有通知”。
 */
export async function fetchNotices(
  runtime: AdapterRuntime,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingNoticeRecord[]> {
  let httpError: unknown = null
  try {
    const records = await fetchNoticesViaHttp(runtime, ctx)
    if (records) return records
    httpError = new ChaoxingAccessError('PARSE', '通知接口未返回有效数据')
  } catch (error) {
    httpError = error
  }
  if (runtime.isFatal(httpError, ctx)) throw httpError
  if (!runtime.noticePageProvider) {
    warnings.push(`通知：${describeError(httpError)}`)
    return []
  }
  try {
    const raw = await runtime.runOnPortal(ctx, () => runtime.noticePageProvider!(ctx.signal))
    if (!raw || raw.trim().length === 0 || !hasNoticeListPayload(raw)) {
      warnings.push('通知：通知页未返回有效数据')
      return []
    }
    return parseNoticeList(raw)
  } catch (error) {
    if (runtime.isFatal(error, ctx)) throw error
    warnings.push('通知：通知页未返回有效数据')
    return []
  }
}

async function fetchNoticesViaHttp(
  runtime: AdapterRuntime,
  ctx: PullContext
): Promise<ChaoxingNoticeRecord[] | null> {
  const collected: unknown[] = []
  let lastValue = 0
  for (let page = 0; page < NOTICE_MAX_PAGES; page += 1) {
    throwIfCancelled(ctx.signal)
    const response = await runtime.requestLimited(ctx, {
      url: NOTICE_LIST_URL,
      method: 'POST',
      jsonBody: {
        type: 0,
        notice_type: 0,
        lastValue,
        sort: 0,
        folderUUID: '',
        kw: '',
        startTime: '',
        endTime: '',
        gKw: '',
        gName: '',
        year: '',
        tag: '',
        fidsCode: '',
        filterSenderPuids: '',
        filterTags: ''
      },
      referer: NOTICE_LIST_REFERER,
      accept: 'application/json,text/plain,*/*'
    })
    if (isBlockedResponse(response)) {
      throw new ChaoxingAccessError(
        'BLOCKED',
        '学习通通知接口返回安全验证页，请本人在 Portal 完成验证',
        resolveBlockedChallengeUrl(response, NOTICE_LIST_REFERER)
      )
    }
    if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
    }
    if (response.status < 200 || response.status >= 400) return null
    let payload: unknown
    try {
      payload = JSON.parse(response.body) as unknown
    } catch {
      return null
    }
    const root = payload && typeof payload === 'object' ? (payload as { notices?: unknown }) : null
    const notices =
      root && root.notices && typeof root.notices === 'object'
        ? (root.notices as { list?: unknown; lastGetId?: unknown })
        : null
    if (!notices || !Array.isArray(notices.list)) return null
    collected.push(...notices.list)
    const next = Number(notices.lastGetId ?? 0)
    if (notices.list.length === 0 || !Number.isFinite(next) || next <= 0 || next === lastValue) {
      break
    }
    lastValue = next
  }
  return parseNoticeList(JSON.stringify({ notices: { list: collected } }))
}

/**
 * 考试：WAF 验证页/登录失效必须在状态码判断之前识别，并直接抛致命错误；
 * 绝不能在 9010 页面上回退到 Portal 考试页（那只会再触发一次验证）。
 */
export async function fetchExams(
  runtime: AdapterRuntime,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingExamRecord[]> {
  let failure: string | null = null
  try {
    const response = await runtime.requestLimited(ctx, {
      url: `${EXAM_LIST_URL}?status=-1`,
      referer: BASE_URL,
      accept: 'text/html,*/*;q=0.8'
    })
    if (isBlockedResponse(response)) {
      throw new ChaoxingAccessError(
        'BLOCKED',
        '学习通考试页返回安全验证页，请本人在 Portal 完成验证',
        resolveBlockedChallengeUrl(response, `${EXAM_LIST_URL}?status=-1`)
      )
    }
    if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
    }
    if (response.status >= 200 && response.status < 400) {
      const parsed = parseExamList(response.body)
      if (parsed.length > 0) return parsed
      // live 探测：0 考试时 `examlist?status=-1` 返回 200 + “暂无符合条件的考试”，
      // 这就是平台的明确空状态，不能白白开一次 WebContentsView。
      if (looksLikeExplicitlyEmptyExamPage(response.body)) return []
    } else if (response.status === 401 || response.status === 403) {
      failure = '登录态可能已过期，请重新登录'
    }
  } catch (error) {
    if (runtime.isFatal(error, ctx)) throw error
    failure = error instanceof Error ? error.message : '读取失败'
  }
  if (runtime.examPageProvider) {
    try {
      const html = await runtime.runOnPortal(ctx, () => runtime.examPageProvider!(ctx.signal))
      if (html) {
        const parsed = parseExamList(html)
        if (parsed.length > 0) return parsed
        if (looksLikeExplicitlyEmptyExamPage(html)) return []
        failure = '考试页未解析到有效结构，页面可能改版或加载不完整'
      } else {
        failure = failure ?? '考试页未返回有效数据'
      }
    } catch (error) {
      if (runtime.isFatal(error, ctx)) throw error
      failure = error instanceof Error ? error.message : '读取失败'
    }
  }
  if (failure) warnings.push(`考试：${failure}`)
  return []
}

/**
 * 课表：先走纯 HTTP（`getMyLessons`），按 4 周一块并发拉取 **全部** 周次；
 * 纯 HTTP 不可用时无缝回退到 Portal 课表页。
 */
export async function fetchSchedule(
  runtime: AdapterRuntime,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingSchedule | null> {
  try {
    return await fetchScheduleViaHttp(runtime, warnings, ctx)
  } catch (error) {
    // 取消与安全验证/未登录/登录失效必须立即停止，不再回退去操作 Portal 视图。
    if (runtime.isFatal(error, ctx)) throw error
    const httpFailure = describeError(error)
    if (!runtime.scheduleProvider) {
      warnings.push(`课表：${httpFailure}`)
      return null
    }
    try {
      const raw = await runtime.runOnPortal(ctx, () => runtime.scheduleProvider!(ctx.signal))
      if (!raw) throw new ChaoxingAccessError('NETWORK', '课表页未返回数据')
      const schedule = parseScheduleWeeksPayload(raw)
      const failedWeeks = readFailedWeeks(raw)
      if (failedWeeks.length > 0) {
        warnings.push(`课表：第 ${failedWeeks.join('、')} 周读取失败，本次课表可能不完整`)
      }
      return { ...schedule, incomplete: failedWeeks.length > 0 }
    } catch (fallbackError) {
      if (runtime.isFatal(fallbackError, ctx)) throw fallbackError
      warnings.push(`课表：${describeError(fallbackError)}`)
      return null
    }
  }
}

/**
 * 逐周拉取整学期课表。
 *
 * 绝不做“连续 N 个空周就提前停止”的推断：学习通课表在学期中途、考试周、
 * 实践周都可能出现连续空周，提前停会让后面的课消失。单周失败不会中断其他周，
 * 但会如实写入 `failedWeeks` 警告（让同步变成 partial）。
 */
async function fetchScheduleViaHttp(
  runtime: AdapterRuntime,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingSchedule> {
  const first = await postSchedule(runtime, ctx, {})
  const maxWeek = Math.min(first.maxWeek, MAX_SCHEDULE_WEEKS)
  const merged = new Map<string, { lesson: RawScheduleLesson; weeks: number[] }>()
  const failedWeeks: number[] = []
  for (let start = 1; start <= maxWeek; start += SCHEDULE_CHUNK_SIZE) {
    throwIfCancelled(ctx.signal)
    const weeks: number[] = []
    for (let week = start; week < start + SCHEDULE_CHUNK_SIZE && week <= maxWeek; week += 1) {
      weeks.push(week)
    }
    const results = await runtime.settleConcurrent(
      weeks.map((week) => async () => {
        try {
          return { week, payload: await postSchedule(runtime, ctx, { week: String(week) }) }
        } catch (error) {
          // 致命错误立即熔断兄弟分支；否则只记录本周失败，继续读其它周。
          if (runtime.isFatal(error, ctx)) throw error
          return { week, payload: null }
        }
      }),
      ctx
    )
    for (const result of results) {
      const payload = result.payload
      if (!payload) {
        failedWeeks.push(result.week)
        continue
      }
      for (const lesson of payload.lessons) {
        const key = [
          lesson.lessonId,
          lesson.dayOfWeek,
          lesson.beginNumber,
          lesson.length,
          lesson.location,
          lesson.teacherName,
          lesson.name
        ].join('|')
        const existing = merged.get(key)
        if (existing) {
          existing.weeks.push(result.week)
        } else {
          merged.set(key, { lesson, weeks: [result.week] })
        }
      }
    }
    if (start + SCHEDULE_CHUNK_SIZE > maxWeek) break
    await runtime.abortableGap(SCHEDULE_CHUNK_GAP_MS, ctx)
  }
  if (maxWeek > 0 && failedWeeks.length === maxWeek) {
    throw new ChaoxingAccessError('NETWORK', '课表全部周次读取失败')
  }
  if (failedWeeks.length > 0) {
    const label = [...new Set(failedWeeks)].sort((a, b) => a - b).join('、')
    warnings.push(`课表：第 ${label} 周读取失败，本次课表可能不完整`)
  }
  const lessons: AggregatedScheduleLesson[] = [...merged.values()].map(({ lesson, weeks }) => ({
    ...lesson,
    weeks: compressWeeks(weeks),
    weekNumbers: weeks
  }))
  return {
    semesterStart: first.semesterStart,
    maxWeek,
    currentWeek: first.currentWeek,
    sections: first.sections,
    lessons,
    incomplete: failedWeeks.length > 0
  }
}

async function postSchedule(
  runtime: AdapterRuntime,
  ctx: PullContext,
  form: Record<string, string>
): Promise<SchedulePayload> {
  const response = await runtime.requestLimited(ctx, {
    url: SCHEDULE_URL,
    method: 'POST',
    form,
    referer: SCHEDULE_REFERER,
    accept: 'application/json,text/plain,*/*'
  })
  if (isBlockedResponse(response)) {
    throw new ChaoxingAccessError(
      'BLOCKED',
      '学习通课表返回安全验证页，请本人在 Portal 完成验证',
      resolveBlockedChallengeUrl(response, SCHEDULE_REFERER)
    )
  }
  if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
    throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
  }
  if (response.status === 401 || response.status === 403) {
    throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
  }
  if (response.status >= 400) {
    throw new ChaoxingAccessError('NETWORK', `学习通课表返回 ${response.status}`)
  }
  const raw = JSON.parse(response.body) as unknown
  const payload = parseSchedulePayload(raw)
  // 解析器会为缺失的 maxWeek 兜底成默认值；这里要求平台确实给出学期周数，
  // 否则“空壳 JSON”不能被当成有效课表而跳过 Portal 兜底。
  if (!hasScheduleSemester(raw)) {
    throw new ChaoxingParseError('UNEXPECTED_PAGE', '课表接口未返回学期周次')
  }
  return payload
}

export async function fetchCourseScoreOverview(
  runtime: AdapterRuntime,
  scope: {
    courseId: string
    clazzId: string
    cpi?: string
    courseName?: string
    userId?: string | null
  },
  signal?: AbortSignal
): Promise<CourseScoreOverview> {
  const courseKey = `${scope.courseId}:${scope.clazzId}`
  const checkedAt = new Date().toISOString()
  const callOptions = signal ? { signal } : {}
  if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
  // 优先走官方 PC Web 学习记录统计（stat2-ans.chaoxing.com），
  // 直接复用当前课程页的 t/enc 与只读 Cookie，无需移动端签名。
  if (scope.cpi) {
    try {
      const courseUrl = `${COURSE_MIDDLE_URL}?courseid=${encodeURIComponent(
        scope.courseId
      )}&clazzid=${encodeURIComponent(scope.clazzId)}&cpi=${encodeURIComponent(
        scope.cpi
      )}&vc=1&ismooc2=1&v=2`
      const courseResponse = await runtime.client.request({
        url: courseUrl,
        method: 'GET',
        ...(signal ? { signal } : {})
      })
      if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
      if (courseResponse.status < 400 && !isBlockedResponse(courseResponse)) {
        const t = readHiddenValue(courseResponse.body, 't')
        const stuenc =
          readHiddenValue(courseResponse.body, 'enc') ??
          readHiddenValue(courseResponse.body, 'oldenc')
        const pcOverview = await runtime.cookieApi.fetchPcStudyDataOverview(
          {
            courseId: scope.courseId,
            clazzId: scope.clazzId,
            cpi: scope.cpi,
            t,
            stuenc
          },
          callOptions
        )
        if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
        if (pcOverview && (pcOverview.scoreHidden || pcOverview.availability !== 'unavailable')) {
          return pcOverview
        }
      }
    } catch (error) {
      if (runtime.isCancellation(error) || signal?.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '操作已取消')
      }
      // PC 学习记录不可用时自动回退到移动端只读接口探测，保留诚实降级语义。
    }
  }
  if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
  const [weightsRes, detailRes, selfRes] = await Promise.all([
    runtime.cookieApi.fetchScoreWeights(scope, callOptions),
    runtime.cookieApi.fetchCourseDetailStd(scope, callOptions),
    runtime.cookieApi.fetchSelfScoreDetail(scope, callOptions)
  ])
  const warnings: string[] = [...weightsRes.warnings, ...detailRes.warnings, ...selfRes.warnings]
  return mergeCourseScoreOverview({
    courseKey,
    checkedAt,
    weights: weightsRes.value,
    detail: detailRes.value,
    selfDetail: selfRes.value,
    warnings
  })
}

export async function fetchPdfPreview(
  runtime: AdapterRuntime,
  objectId: string,
  signal?: AbortSignal
): Promise<AnanasPdfStatus | null> {
  const result = await runtime.cookieApi.fetchAnanasPdfStatus(objectId, signal ? { signal } : {})
  return result.value
}
