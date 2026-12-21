import type { PlatformStatusKind } from '@shared/types'
import { buildTaskExternalId, readStableWorkId } from '../identity'
import {
  ChaoxingParseError,
  classifyHomeworkStatus,
  detectHomeworkSubmissionClosed,
  detectLoginState,
  parseCourseFrameUrl,
  parseCourseList,
  parseHomeworkDetail,
  parseHomeworkList,
  readHiddenValue,
  resolveDeadline,
  type ChaoxingCourseRecord
} from '../parsers'
import type { SessionHttpResponse } from '../session-client'
import { mapWithConcurrency } from '../concurrency'
import {
  buildCourseListUrl,
  buildWorkListUrl,
  cancelledError,
  describeCourseError,
  isBlockedResponse,
  matchJsValue,
  resolveBlockedChallengeUrl,
  throwIfCancelled,
  toBundle
} from './helpers'
import type { AdapterRuntime } from './runtime'
import {
  BASE_URL,
  CHAOXING_UNKNOWN_DUE_AT,
  COURSE_LIST_HTTP_REFERER,
  ChaoxingAccessError,
  DETAIL_CONCURRENCY,
  DETAIL_GAP_MS,
  MAX_ACTIONABLE_DETAILS_PER_COURSE,
  MAX_COURSES,
  MAX_DETAILS_PER_COURSE,
  type ChaoxingCourseBundle,
  type CourseListResult,
  type ChaoxingTaskRecord,
  type CourseTasksResult,
  type PullContext,
  type TaskDetailResult
} from './types'

/**
 * 课程列表：纯 HTTP `visit/courses/list` 优先（live 实测 ~175ms，零
 * WebContentsView），拿不到才回到 Portal 渲染的课表格子 / 个人空间页。
 * 两步都需要：先用纯 HTTP 把绝大多数情况走完，再用 Portal 兜底并建立
 * mooc1.chaoxing.com 的会话 Cookie。
 */
export async function loadCourses(
  runtime: AdapterRuntime,
  ctx: PullContext
): Promise<CourseListResult> {
  let parsedCourses: ChaoxingCourseRecord[] = []
  parsedCourses = await loadCoursesViaHttp(runtime, ctx)
  const missingAllNames =
    parsedCourses.length > 0 && parsedCourses.every((course) => !course.name.trim())
  // Prefer the Portal's rendered course grid when HTTP returned nothing OR failed to extract any course names.
  if ((parsedCourses.length === 0 || missingAllNames) && runtime.coursePageProvider) {
    const portalHtml = await runtime
      .runOnPortal(ctx, () => runtime.coursePageProvider!(ctx.signal))
      .catch((error: unknown) => {
        if (runtime.isCancellation(error, ctx)) throw error
        return null
      })
    if (portalHtml) {
      const portalCourses = parseCourseList(portalHtml)
      if (
        portalCourses.length > 0 &&
        (parsedCourses.length === 0 ||
          portalCourses.some((course) => course.name.trim().length > 0))
      ) {
        parsedCourses = portalCourses
      }
    }
  }
  if (parsedCourses.length === 0) {
    const response = await runtime.get(ctx, BASE_URL)
    parsedCourses = parseCourseList(response.body)
    if (parsedCourses.length === 0) {
      const frameUrl = parseCourseFrameUrl(response.body)
      if (frameUrl) {
        const frame = await runtime.get(ctx, frameUrl, BASE_URL)
        parsedCourses = parseCourseList(frame.body)
      }
    }
  }
  if (parsedCourses.length === 0) {
    throw new ChaoxingAccessError(
      'PARSE',
      '个人空间未解析到课程，请确认 Portal 已打开“个人空间”页面'
    )
  }
  return {
    courses: parsedCourses.slice(0, MAX_COURSES).map(toBundle),
    observedCourseCount: parsedCourses.length
  }
}

/**
 * 课程列表纯 HTTP 快路径。
 *
 * 安全验证 / 登录失效必须原样上抛（不能因为“解析不到课程”就跑去开 Portal 视图，
 * 那只会再触发一次验证）；网络错误等可恢复情况返回空数组交给 Portal 兜底。
 */
async function loadCoursesViaHttp(
  runtime: AdapterRuntime,
  ctx: PullContext
): Promise<ChaoxingCourseRecord[]> {
  try {
    const response = await runtime.requestLimited(ctx, {
      url: buildCourseListUrl(),
      referer: COURSE_LIST_HTTP_REFERER,
      accept: 'text/html,*/*;q=0.8'
    })
    if (isBlockedResponse(response)) {
      throw new ChaoxingAccessError(
        'BLOCKED',
        '学习通课程列表返回安全验证页，请本人在 Portal 完成验证',
        resolveBlockedChallengeUrl(response, COURSE_LIST_HTTP_REFERER)
      )
    }
    if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
    }
    if (response.status < 200 || response.status >= 400) return []
    return parseCourseList(response.body)
  } catch (error) {
    if (runtime.isFatal(error, ctx)) throw error
    return []
  }
}

/** 读取独立作业详情，并释放本次请求的上下文。 */
export async function fetchTaskDetail(
  runtime: AdapterRuntime,
  sourceUrl: string,
  ctx: PullContext
): Promise<TaskDetailResult> {
  try {
    const { body, finalUrl, status } = await runtime.get(ctx, sourceUrl)
    throwIfCancelled(ctx.signal)
    if (status >= 400) {
      throw new ChaoxingAccessError('NETWORK', `学习通作业详情返回 ${status}`)
    }
    const detail = parseHomeworkDetail(body)
    const checkedAt = new Date().toISOString()
    const submissionClosed = detectHomeworkSubmissionClosed({
      finalUrl,
      detailHtml: body,
      dueAt:
        detail.fields.deadline === 'present'
          ? resolveDeadline(detail.deadlineText, new Date(checkedAt))
          : null
    })
    return { detail, finalUrl, body, checkedAt, submissionClosed }
  } finally {
    ctx.dispose()
  }
}

export async function fetchCourseTasks(
  runtime: AdapterRuntime,
  course: ChaoxingCourseBundle,
  ctx: PullContext
): Promise<CourseTasksResult> {
  const errors: string[] = []
  const warnings: string[] = []
  let middle: SessionHttpResponse
  try {
    // `stucoursemiddle` live 探测总是 302 到 `mooc2-ans/mycourse/stu`：
    // 直接走 net.request（原生 'redirect' 事件），省掉 session.fetch 在
    // redirect:'manual' 下白扔的一次 RTT（Electron 45 会抛 Redirect was cancelled）。
    middle = await runtime.get(ctx, course.sourceUrl, undefined, 'net_request')
  } catch (error) {
    if (runtime.isFatal(error, ctx)) throw error
    errors.push(describeCourseError(course, error))
    return { tasks: [], errors, warnings }
  }
  const enc = readHiddenValue(middle.body, 'enc')
  const openc = readHiddenValue(middle.body, 'openc') ?? ''
  const t = readHiddenValue(middle.body, 't')
  const workEnc =
    readHiddenValue(middle.body, 'workEnc') ?? matchJsValue(middle.body, 'workEnc') ?? ''
  if (!enc) {
    errors.push(`${course.name}：课程页缺少访问签名`)
    return { tasks: [], errors, warnings }
  }
  // 章节/资料快路径复用同一份课程页签名，省掉重复的签名读取请求。
  ctx.coursePageTokens.set(course.externalId, { enc, openc, t })
  // enc 存在但没有 workEnc，通常表示该课程未开放作业，不应让整批同步变成 partial。
  if (!workEnc) return { tasks: [], errors, warnings }
  const listUrl = buildWorkListUrl(course, enc, openc, workEnc)
  let list: SessionHttpResponse
  try {
    list = await runtime.get(ctx, listUrl, course.sourceUrl)
  } catch (error) {
    if (runtime.isFatal(error, ctx)) throw error
    errors.push(describeCourseError(course, error))
    return { tasks: [], errors, warnings }
  }
  let parsed: ReturnType<typeof parseHomeworkList>
  try {
    parsed = parseHomeworkList(list.body)
  } catch (error) {
    if (error instanceof ChaoxingParseError) {
      errors.push(`${course.name}：${error.message}`)
      return { tasks: [], errors, warnings }
    }
    throw error
  }
  type PlannedItem = {
    item: (typeof parsed.items)[number]
    externalId: string
    platformStatusKind: PlatformStatusKind
    detailSkipped: boolean
  }
  const planned: PlannedItem[] = parsed.items.map((item) => {
    const externalId = buildTaskExternalId(
      course.externalId,
      item.externalId ?? readStableWorkId(item.url),
      item.title
    )
    const platformStatusKind = classifyHomeworkStatus(item.status)
    return {
      item,
      externalId,
      platformStatusKind,
      detailSkipped: ctx.shouldSkipTaskDetail?.(externalId, platformStatusKind) === true
    }
  })
  const detailEligible = planned.filter((entry) => entry.item.url && !entry.detailSkipped)
  const openDetails = detailEligible.filter(
    ({ platformStatusKind }) =>
      platformStatusKind === 'not_submitted' || platformStatusKind === 'unknown'
  )
  const pendingDetails = detailEligible.filter(
    ({ platformStatusKind }) =>
      platformStatusKind === 'submitted' || platformStatusKind === 'pending_review'
  )
  const settledDetails = detailEligible.filter(
    ({ platformStatusKind }) => platformStatusKind === 'reviewed' || platformStatusKind === 'done'
  )
  const priorityDetails = [...openDetails, ...pendingDetails].slice(
    0,
    MAX_ACTIONABLE_DETAILS_PER_COURSE
  )
  const detailCandidates = [
    ...priorityDetails,
    ...settledDetails.slice(0, Math.max(0, MAX_DETAILS_PER_COURSE - priorityDetails.length))
  ]
  if (detailEligible.length > detailCandidates.length) {
    warnings.push(
      `${course.name}：作业共 ${parsed.items.length} 条，按作业状态优先读取 ${detailCandidates.length} 条详情，其余作业的截止/成绩可能不完整`
    )
  }
  const detailMap = new Map<
    string,
    { detail: ReturnType<typeof parseHomeworkDetail>; finalUrl: string; body: string }
  >()
  const detailResults = await mapWithConcurrency(
    detailCandidates,
    DETAIL_CONCURRENCY,
    async (entry) => {
      try {
        const detail = await runtime.get(ctx, entry.item.url, listUrl)
        await runtime.abortableGap(DETAIL_GAP_MS, ctx)
        return {
          url: entry.item.url,
          detail: parseHomeworkDetail(detail.body),
          finalUrl: detail.finalUrl,
          body: detail.body,
          warning: null as string | null
        }
      } catch (error) {
        if (runtime.isFatal(error, ctx)) throw error
        return {
          url: entry.item.url,
          detail: null,
          finalUrl: '',
          body: '',
          warning: `${course.name} / ${entry.item.title}：详情读取失败，该项截止/成绩可能不完整`
        }
      }
    },
    {
      signal: ctx.signal,
      onAbortError: cancelledError,
      onError: (error) => runtime.abortOnFatal(ctx, error)
    }
  )
  for (const result of detailResults) {
    if (result.detail) {
      detailMap.set(result.url, {
        detail: result.detail,
        finalUrl: result.finalUrl,
        body: result.body
      })
    }
    if (result.warning) warnings.push(result.warning)
  }
  const tasks: ChaoxingTaskRecord[] = []
  for (const entry of planned) {
    const item = entry.item
    const detailEntry = detailMap.get(item.url)
    const detail = detailEntry?.detail
    const detailRead = detail?.complete === true
    const dueAt =
      (detail?.fields.deadline === 'present' ? resolveDeadline(detail.deadlineText) : null) ??
      CHAOXING_UNKNOWN_DUE_AT
    const submissionClosed =
      entry.platformStatusKind === 'not_submitted' || entry.platformStatusKind === 'unknown'
        ? detectHomeworkSubmissionClosed({
            listStatus: item.status,
            finalUrl: detailEntry?.finalUrl,
            detailHtml: detailEntry?.body,
            dueAt
          })
        : false
    const ungradedStatus =
      entry.platformStatusKind === 'not_submitted' || entry.platformStatusKind === 'pending_review'
    const resolvedScoreState =
      detail?.fields.score && detail.fields.score !== 'unread'
        ? detail.fields.score
        : detailRead && detail?.score == null && ungradedStatus
          ? 'confirmed_absent'
          : 'unread'
    tasks.push({
      externalId: entry.externalId,
      title: item.title || '未命名作业',
      description:
        detail?.fields.deadline === 'present' && detail.deadlineText
          ? `学习通作业 · 截止 ${detail.deadlineText}`
          : '学习通作业 · 截止时间待确认',
      courseExternalId: course.externalId,
      dueAt,
      platformStatus: item.status,
      platformStatusKind: entry.platformStatusKind,
      ...(submissionClosed !== undefined ? { submissionClosed } : {}),
      sourceUrl: item.url || null,
      submittedAt: resolveDeadline(detail?.submittedAtText ?? null),
      score: detail?.score ?? null,
      fullScore: detail?.fullScore != null ? String(detail.fullScore) : null,
      teacherFeedback: detail?.teacherFeedback ?? null,
      promptSummary: detail?.promptSummary ?? null,
      attachments: detail?.attachments ?? [],
      detailRead,
      fieldStates: {
        score: resolvedScoreState,
        fullScore: detail?.fields.fullScore ?? (detail?.fullScore != null ? 'present' : 'unread'),
        teacherFeedback:
          detail?.fields.teacherFeedback ?? (detail?.teacherFeedback ? 'present' : 'unread'),
        promptSummary: detail?.fields.promptSummary ?? 'unread',
        submittedAt: detail?.fields.submittedAt ?? (detail?.submittedAtText ? 'present' : 'unread'),
        deadline: detail?.fields.deadline ?? (detail?.deadlineText ? 'present' : 'unread'),
        attachments:
          detail?.fields.attachments ??
          ((detail?.attachments.length ?? 0) > 0 ? 'present' : 'unread')
      }
    })
  }
  return { tasks, errors, warnings }
}
