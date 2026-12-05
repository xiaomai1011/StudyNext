import type {
  CourseSession,
  PlatformStatusKind,
  SyncProgressEvent,
  TaskAttachment
} from '@shared/types'
import {
  ChaoxingParseError,
  classifyHomeworkStatus,
  detectHomeworkSubmissionClosed,
  detectLoginState,
  parseCourseFrameUrl,
  parseCourseList,
  parseExamList,
  parseChapterList,
  parseKnowledgeCardResources,
  parseMaterialList,
  parseNoticeList,
  parseHomeworkDetail,
  parseHomeworkList,
  parseProfile,
  readHiddenValue,
  resolveDeadline
} from './parsers'
import type {
  ChaoxingChapterList,
  ChaoxingCourseRecord,
  ChaoxingExamRecord,
  ChaoxingMaterialRecord,
  ChaoxingNoticeRecord,
  ChaoxingProfile
} from './parsers'
import { PortalSessionHttpClient } from './session-client'
import type {
  SessionHttpClient,
  SessionHttpRequest,
  SessionHttpResponse,
  SessionTransport
} from './session-client'
import {
  compressWeeks,
  lessonToSession,
  normalizeCourseName,
  parseSchedulePayload,
  parseScheduleWeeksPayload
} from './schedule'
import type {
  AggregatedScheduleLesson,
  ChaoxingSchedule,
  RawScheduleLesson,
  SchedulePayload
} from './schedule'
import { buildTaskExternalId, readStableWorkId } from './identity'
import type { FieldReadState } from './field-semantics'
import {
  abortableDelay,
  createConcurrencyLimiter,
  createSerialQueue,
  mapWithConcurrency
} from './concurrency'
import type { ConcurrencyLimiter, SerialQueue } from './concurrency'
import {
  ChaoxingCookieApiClient,
  mergeCourseScoreOverview,
  mergeNodeJobStatusIntoChapters,
  type AnanasPdfStatus,
  type ChaoxingCookieTransport,
  type CourseScoreOverview
} from './cookie-api'

import { UNKNOWN_DUE_AT } from '@shared/constants'

export const CHAOXING_UNKNOWN_DUE_AT = UNKNOWN_DUE_AT

const BASE_URL = 'https://i.chaoxing.com/base'
const COURSE_MIDDLE_URL = 'https://mooc1.chaoxing.com/visit/stucoursemiddle'
const WORK_LIST_URL = 'https://mooc1.chaoxing.com/mooc2/work/list'
const SCHEDULE_URL = 'https://kb.chaoxing.com/pc/curriculum/getMyLessons'
/**
 * 课表接口与课表页面同源（kb.chaoxing.com）。跨源 Referer 会被 Chromium 直接
 * 判为 blocked-by-client，因此这里必须使用同源地址。
 */
const SCHEDULE_REFERER = 'https://kb.chaoxing.com/res/pc/curriculum/schedule.html'
const EXAM_LIST_URL = 'https://mooc1-api.chaoxing.com/exam-ans/exam/test/examcode/examlist'
const NOTICE_LIST_URL = 'https://notice.chaoxing.com/pc/notice/getNoticeList'
const NOTICE_LIST_REFERER = 'https://notice.chaoxing.com/pc/notice/myNotice'
const CHAPTER_LIST_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse'
/**
 * 章节页 Referer 必须是课程页本身：`stucoursemiddle` 的落点就是
 * `mooc2-ans/mycourse/stu`，live 探测确认带上它才能拿到完整目录。
 */
const CHAPTER_LIST_REFERER = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu'
/** 课程列表纯 HTTP 快路径（live 实测 ~175ms，零 WebContentsView）。 */
const COURSE_LIST_HTTP_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courses/list'
const COURSE_LIST_HTTP_REFERER = 'https://mooc2-ans.chaoxing.com/visit/interaction'
const MATERIAL_FOLDER_LIST_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist'
/**
 * 根资料目录必须走 `stu-datalist?dataId=0`：live 探测确认 `/mooc2-ans/coursedata`
 * 只返回一个 843 字节的死页面（导致 100% WebContentsView 回退），而
 * `stu-datalist?dataId=0` 在 140~200ms 内返回全部根条目。
 */
const ROOT_MATERIAL_LIST_URL = MATERIAL_FOLDER_LIST_URL
const ROOT_MATERIAL_LIST_REFERER = MATERIAL_FOLDER_LIST_URL
const MAX_COURSES = 60
const MAX_DETAILS_PER_COURSE = 20
const MAX_ACTIONABLE_DETAILS_PER_COURSE = 50
const MAX_SCHEDULE_WEEKS = 30
/** 课表周次请求的分块大小；块内并发、块间留出可取消的间隔。 */
const SCHEDULE_CHUNK_SIZE = 4
const SCHEDULE_CHUNK_GAP_MS = 30
/** 整轮同步同时最多 4 个在途 HTTP 请求（全局请求级限流）。 */
const MAX_CONCURRENT_REQUESTS = 4
const REQUEST_GAP_MS = 120
/** 课程级/详情级/资料目录级的保守并发上限，避免给平台留下刷接口的印象。 */
const COURSE_CONCURRENCY = 3
const DETAIL_CONCURRENCY = 3
const DETAIL_GAP_MS = 40
const SUBFOLDER_CONCURRENCY = 3
const SUBFOLDER_GAP_MS = 40
const NOTICE_MAX_PAGES = 3
/** 子文件夹最多展开的层级（根目录下的文件夹记为第 1 层）。 */
export const MAX_FOLDER_DEPTH = 3
/** 每门课程最多请求的子文件夹数量，避免单门课拖垮全量同步。 */
export const MAX_FOLDERS_PER_COURSE = 15

export type ChaoxingAccessCode =
  | 'NOT_LOGGED_IN'
  | 'EXPIRED'
  | 'BLOCKED'
  | 'NETWORK'
  | 'PARSE'
  | 'UNEXPECTED'
  | 'CANCELLED'

export class ChaoxingAccessError extends Error {
  constructor(
    readonly code: ChaoxingAccessCode,
    message: string
  ) {
    super(message)
    this.name = 'ChaoxingAccessError'
  }
}

export interface ChaoxingCheckResult {
  authState: 'authenticated' | 'logged_out' | 'unknown'
  message: string
  profile: ChaoxingProfile
  httpStatus: number | null
  transport: SessionTransport
  cookieDomainCount: number
}

export interface ChaoxingCourseBundle {
  externalId: string
  courseId: string
  clazzId: string
  cpi: string
  name: string
  teacher: string
  className?: string | null
  sourceUrl: string
  schedule: CourseSession[]
}

export interface ChaoxingTaskRecord {
  externalId: string
  title: string
  description: string
  courseExternalId: string
  dueAt: string
  platformStatus: string
  platformStatusKind: PlatformStatusKind
  /** 平台是否已明确关闭作答入口（如 /work/task 跳转到 /work/view 且已过截止）。 */
  submissionClosed?: boolean
  sourceUrl: string | null
  submittedAt: string | null
  score: string | null
  fullScore: string | null
  teacherFeedback: string | null
  attachments: TaskAttachment[]
  /** 详情页是否真实读取成功；缺失详情时不能覆盖本地已有的截止/成绩/附件等字段。 */
  detailRead?: boolean
  /**
   * 平台字段读取状态（DATA-012）。缺失表示旧调用方/旧夹具，按 detailRead 兜底处理：
   * 未读详情时不更新，读到详情时视为平台给出的确定值。
   */
  fieldStates?: {
    score: FieldReadState
    fullScore: FieldReadState
    teacherFeedback: FieldReadState
    submittedAt: FieldReadState
    deadline: FieldReadState
    attachments: FieldReadState
  }
}

export interface ChaoxingCourseChapters {
  courseExternalId: string
  sourceUrl: string | null
  chapters: Array<{
    externalId: string
    title: string
    sortOrder: number
    progress: number
    contentSections: Array<{
      number: string
      title: string
      completed: boolean
      pendingCount: number
      locked: boolean
      chapterId: string | null
      sourceUrl: string | null
      resources: Array<{
        name: string
        size: string | null
        type: string | null
        url: string | null
        objectId: string | null
      }>
    }>
    sections: Array<{
      externalId: string
      title: string
      sortOrder: number
      completed: boolean
      kind: 'video' | 'reading' | 'quiz' | 'discussion' | 'assignment' | 'other'
    }>
  }>
  done: number
  /** 平台明确返回的任务点总数；null 表示页面未提供该标记，不能当作 0。 */
  total: number | null
}

export interface ChaoxingPullResult {
  courses: ChaoxingCourseBundle[]
  tasks: ChaoxingTaskRecord[]
  exams?: ChaoxingExamRecord[]
  notices?: ChaoxingNoticeRecord[]
  chapters?: ChaoxingCourseChapters[]
  materials?: ChaoxingMaterialsGroup[]
  schedule?: ChaoxingSchedule | null
  errors: string[]
  warnings: string[]
  checkedAt: string
}

export interface ChaoxingMaterialsGroup {
  courseExternalId: string
  items: ChaoxingMaterialRecord[]
  /**
   * 本次读取到的资料列表不完整（子目录失败 / 目录数被截断 / 层级被截断 /
   * 文件夹缺少 dataId）。持久层遇到 `incomplete` 不能拿它覆盖更完整的本地列表。
   */
  incomplete?: boolean
}

/**
 * 流式同步的分段产物。
 *
 * `pull()` 不再把课表/考试/通知/作业/章节/资料攒齐才返回，而是每读完一段就
 * 推一个 chunk 给调用方；分段粒度与可持久化粒度完全对齐，每个 chunk 自带
 * `checkedAt`，避免渲染层把先后到达的数据混成同一个时间点。
 */
export type ChaoxingPullChunk =
  | { kind: 'courses'; courses: ChaoxingCourseBundle[]; checkedAt: string }
  | {
      kind: 'schedule'
      courses: ChaoxingCourseBundle[]
      schedule: ChaoxingSchedule
      checkedAt: string
    }
  | { kind: 'exams'; exams: ChaoxingExamRecord[]; checkedAt: string }
  | { kind: 'notices'; notices: ChaoxingNoticeRecord[]; checkedAt: string }
  | {
      kind: 'course_tasks'
      courseExternalId: string
      tasks: ChaoxingTaskRecord[]
      checkedAt: string
    }
  | {
      kind: 'course_chapters'
      courseExternalId: string
      chapters: ChaoxingCourseChapters
      checkedAt: string
    }
  | {
      kind: 'course_materials'
      courseExternalId: string
      materials: {
        courseExternalId: string
        items: ChaoxingMaterialRecord[]
        incomplete?: boolean
      }
      checkedAt: string
    }

/**
 * 单次同步的可选加速开关。全部为可选，缺省即保持“完整、诚实降级”的语义：
 * - `skipSessionCheck`：调用方刚刚校验过登录态时跳过一次重复的 `/base` GET；
 * - `verifiedUid`：与 `skipSessionCheck` 配合，显式把刚才验证过的 UID 传给本轮读取；
 * - `skipScheduleFetch`：本阶段不需要课表时完全跳过课表请求（可基于课程集判断）；
 * - `shouldSkipTaskDetail`：已知本地已有完整详情的作业跳过详情 GET，
 *   由持久层无损保留本地分数/反馈/截止时间/附件。
 */
export interface ChaoxingPullOptions {
  skipSessionCheck?: boolean
  verifiedUid?: string | null
  skipScheduleFetch?: boolean | ((courseExternalIds: readonly string[]) => boolean)
  shouldSkipTaskDetail?: (externalId: string, platformStatusKind: PlatformStatusKind) => boolean
  /**
   * 流式回调：`pull()`/`pullCourse()` 每产出一段结果就立即回调一次，
   * 顺序为 courses → schedule/exams/notices → 各课程的 tasks/chapters/materials。
   * 回调抛出的错误会被吞掉，不允许影响本轮同步。
   */
  onChunk?: (chunk: ChaoxingPullChunk) => void
}

/**
 * 学习通 Web Session 只读适配器。
 *
 * 与 ChaoxingAuthorizedAdapter（OAuth/机构接口）不同，这里完全依赖用户本人
 * 在 Portal 中建立的登录会话，只发 GET/受控 POST 查询，不接触账号密码。
 */
export type ChaoxingAdapterLike = Pick<ChaoxingSessionAdapter, 'checkSession'> & {
  pull: (signal?: AbortSignal, options?: ChaoxingPullOptions) => Promise<ChaoxingPullResult>
  pullCourse?: (
    courseExternalId: string,
    signal?: AbortSignal,
    options?: ChaoxingPullOptions
  ) => Promise<ChaoxingPullResult>
  fetchCourseScoreOverview?: (
    scope: {
      courseId: string
      clazzId: string
      cpi?: string
      courseName?: string
      userId?: string | null
    },
    signal?: AbortSignal
  ) => Promise<CourseScoreOverview>
  fetchPdfPreview?: (objectId: string, signal?: AbortSignal) => Promise<AnanasPdfStatus | null>
  fetchTaskDetail?: ChaoxingSessionAdapter['fetchTaskDetail']
  /** 会话被清除/切换后必须丢掉缓存的 UID，避免下一轮用旧身份读任务点。 */
  resetSessionState?: () => void
  cancel?: () => void
  onProgress?: (event: SyncProgressEvent) => void
}

interface TaskDetailResult {
  detail: ReturnType<typeof parseHomeworkDetail>
  finalUrl: string
  body: string
  checkedAt: string
  submissionClosed?: boolean | undefined
}

/** 课程页的签名三元组（`stucoursemiddle` 落点页里的隐藏 input）；`t` 缺失时为 null。 */
interface CoursePageTokens {
  enc: string
  openc: string
  t: string | null
}

/** 单次 pull / pullCourse 的局部上下文；方法返回后即释放，绝不跨调用泄漏状态。 */
interface PullContext {
  /** Portal WebContentsView 的串行通道：并发快路径不会同时抢占同一个视图。 */
  readonly portalQueue: SerialQueue
  /** 本次运行的独立取消控制器；外部 signal 只做单向转发。 */
  readonly controller: AbortController
  /** 本次运行的取消信号（`controller.signal`）。 */
  readonly signal: AbortSignal
  /** 调用方传入的外部取消信号（用于区分“用户取消”与内部熔断）。 */
  readonly externalSignal: AbortSignal | null
  /** 请求级全局限流器：整轮同步同时最多 `MAX_CONCURRENT_REQUESTS` 个在途请求。 */
  readonly requestLimiter: ConcurrencyLimiter
  /** 本次运行的只读 Cookie 接口客户端；所有请求共用同一个限流器。 */
  readonly cookieApi: ChaoxingCookieApiClient
  /** 本次运行绑定的用户 UID；任务点接口必须用它，绝不复用上一轮的旧 UID。 */
  readonly uid: string | null
  /**
   * `course.externalId -> { enc, openc, t }`，供章节与资料快路径复用，
   * 省掉重复的签名读取请求。
   */
  readonly coursePageTokens: Map<string, CoursePageTokens>
  /** 首个致命错误（BLOCKED/NOT_LOGGED_IN/EXPIRED）：并发分支结算时优先上报它。 */
  readonly fatalLatch: { value: unknown }
  /** 流式分段回调；未传时整条管道只是不推送，不影响返回结果。 */
  readonly onChunk: ((chunk: ChaoxingPullChunk) => void) | undefined
  /** `gas/clazz` 一旦返回 401/403 就整轮熔断，避免再打十几次注定失败的请求。 */
  readonly chapterGearRejected: { value: boolean }
  readonly shouldSkipTaskDetail:
    | ((externalId: string, platformStatusKind: PlatformStatusKind) => boolean)
    | undefined
  /** 解绑外部 signal 的转发监听；pull/pullCourse 退出时必须调用。 */
  readonly dispose: () => void
}

interface CourseTasksResult {
  tasks: ChaoxingTaskRecord[]
  errors: string[]
  warnings: string[]
}

/** 单门课的一个“可独立结算”阶段产物（章节 / 资料）。 */
interface CourseStageResult<T> {
  value: T | null
  warnings: string[]
}

/** 单门课在流式管道里的完整结算结果，按课程顺序汇总后得到确定性的 pull 结果。 */
interface CoursePipelineResult {
  tasks: ChaoxingTaskRecord[]
  taskErrors: string[]
  taskWarnings: string[]
  chapters: ChaoxingCourseChapters | null
  chapterWarnings: string[]
  materials: ChaoxingMaterialsGroup | null
  materialWarnings: string[]
}

type ChaptersHttpResult =
  | { readonly kind: 'chapters'; readonly list: ChaoxingChapterList }
  | { readonly kind: 'empty' }
  | { readonly kind: 'none' }

type RootMaterialsHttpResult =
  | {
      readonly kind: 'items'
      readonly items: ChaoxingMaterialRecord[]
      readonly paginated: boolean
    }
  | { readonly kind: 'empty' }
  | { readonly kind: 'none' }

function cancelledError(): Error {
  return new ChaoxingAccessError('CANCELLED', '同步已取消')
}

function toCookieTransport(client: SessionHttpClient): ChaoxingCookieTransport {
  return {
    async get(url, options) {
      const response = await client.request({
        url,
        method: 'GET',
        ...(options?.accept ? { accept: options.accept } : {}),
        ...(options?.referer ? { referer: options.referer } : {}),
        ...(options?.signal ? { signal: options.signal } : {})
      })
      return {
        ok: response.status >= 200 && response.status < 400,
        status: response.status,
        url: response.finalUrl,
        body: response.body
      }
    },
    async postForm(url, form, options) {
      const response = await client.request({
        url,
        method: 'POST',
        form,
        ...(options?.accept ? { accept: options.accept } : {}),
        ...(options?.referer ? { referer: options.referer } : {}),
        ...(options?.signal ? { signal: options.signal } : {})
      })
      return {
        ok: response.status >= 200 && response.status < 400,
        status: response.status,
        url: response.finalUrl,
        body: response.body
      }
    }
  }
}

/**
 * 把 HTTP 客户端的每个请求都塞进同一轮同步的全局限流器。
 * Cookie 接口（`gas/clazz`、`nodeJobStatus`）也必须共用同一个上限。
 */
function createLimitedClient(
  client: SessionHttpClient,
  limiter: ConcurrencyLimiter,
  signal: AbortSignal
): SessionHttpClient {
  return {
    countCookieDomains: () => client.countCookieDomains(),
    request: (input) =>
      limiter.run(() => client.request({ ...input, signal }), signal, cancelledError)
  }
}

interface RunState {
  /** 单次运行的独立取消控制器。 */
  readonly controller: AbortController
  /** 调用方传入的外部取消信号（只做单向转发）。 */
  readonly externalSignal: AbortSignal | null
  /** 解绑转发监听；运行结束必须调用。 */
  readonly dispose: () => void
}

function createRunState(signal?: AbortSignal): RunState {
  const controller = new AbortController()
  const external = signal ?? null
  const forward = (): void => controller.abort()
  if (external) {
    if (external.aborted) controller.abort()
    else external.addEventListener('abort', forward, { once: true })
  }
  return {
    controller,
    externalSignal: external,
    dispose: () => external?.removeEventListener('abort', forward)
  }
}

function throwIfCancelled(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw cancelledError()
}

function describeError(error: unknown, fallback = '读取失败'): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/**
 * 致命错误的“形状”判定（不看运行信号）：安全验证 / 未登录 / 登录失效。
 * 取消与 AbortError 不算在内，因为熔断后兄弟分支会大量抛后者。
 */
function isFatalShape(error: unknown): boolean {
  return (
    error instanceof ChaoxingAccessError &&
    (error.code === 'BLOCKED' || error.code === 'NOT_LOGGED_IN' || error.code === 'EXPIRED')
  )
}

export class ChaoxingSessionAdapter {
  private readonly cookieApi: ChaoxingCookieApiClient
  private lastKnownUid: string | null = null

  constructor(
    private readonly client: SessionHttpClient = new PortalSessionHttpClient(),
    private readonly coursePageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly scheduleProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly examPageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly chapterPageProvider?: (
      courseUrl: string,
      signal?: AbortSignal
    ) => Promise<string | null>,
    private readonly noticePageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly materialPageProvider?: (
      courseUrl: string,
      signal?: AbortSignal
    ) => Promise<string | null>
  ) {
    this.cookieApi = new ChaoxingCookieApiClient(toCookieTransport(this.client), {
      requestGapMs: REQUEST_GAP_MS
    })
  }

  onProgress?: (event: SyncProgressEvent) => void

  /**
   * 兼容旧调用方；取消必须通过操作级 AbortSignal 绑定到当前请求，
   * 不能在适配器实例上保留会影响下一次同步的全局标记。
   */
  cancel(): void {}

  /**
   * 会话被清除/切换后丢掉缓存的 UID，避免下一轮“跳过登录检查”时
   * 用上一个账号的 UID 去读任务点（越权读他人进度）。
   */
  resetSessionState(): void {
    this.lastKnownUid = null
  }

  private isCancellation(error: unknown, ctx?: PullContext): boolean {
    return (
      ctx?.signal.aborted === true ||
      (error instanceof ChaoxingAccessError && error.code === 'CANCELLED') ||
      (error instanceof Error && error.name === 'AbortError')
    )
  }

  /**
   * 致命错误：必须立即停止整轮同步（安全验证 / 未登录 / 登录失效 / 取消），
   * 而不是降级成一条警告。
   *
   * 唯一的例外是 `stu-datalist` 子目录返回 403（单目录无权限），它在
   * `get()` 里已经被归一成非致命 `NETWORK`，保留父级资料并给出警告。
   */
  private isFatal(error: unknown, ctx?: PullContext): boolean {
    if (this.isCancellation(error, ctx)) return true
    return isFatalShape(error)
  }

  /** 致命错误立即熔断本轮所有兄弟分支（只 abort 本次运行的控制器）。 */
  private abortOnFatal(ctx: PullContext, error: unknown): void {
    if (!this.isFatal(error, ctx)) return
    // 先记下根因再 abort：兄弟分支被取消后只会抛 AbortError，
    // 结算时不能用它们掩盖 BLOCKED/NOT_LOGGED_IN/EXPIRED。
    if (isFatalShape(error) && ctx.fatalLatch.value === null) ctx.fatalLatch.value = error
    ctx.controller.abort()
  }

  private emit(event: SyncProgressEvent): void {
    this.onProgress?.(event)
  }

  /**
   * 推送流式分段。取消后不再推送（避免渲染层拿到半包数据）；
   * 回调自身的异常一律吞掉，不允许把 UI 问题升级成同步失败。
   */
  private emitChunk(ctx: PullContext, chunk: ChaoxingPullChunk): void {
    if (ctx.signal.aborted) return
    try {
      ctx.onChunk?.(chunk)
    } catch {
      // 回调失败不能影响本轮同步。
    }
  }

  private createPullContext(
    run: RunState,
    options: ChaoxingPullOptions | undefined,
    uid: string | null
  ): PullContext {
    const signal = run.controller.signal
    const requestLimiter = createConcurrencyLimiter(MAX_CONCURRENT_REQUESTS)
    const limitedClient = createLimitedClient(this.client, requestLimiter, signal)
    return {
      portalQueue: createSerialQueue(),
      controller: run.controller,
      signal,
      externalSignal: run.externalSignal,
      requestLimiter,
      cookieApi: new ChaoxingCookieApiClient(toCookieTransport(limitedClient), {
        requestGapMs: REQUEST_GAP_MS
      }),
      uid,
      coursePageTokens: new Map<string, CoursePageTokens>(),
      fatalLatch: { value: null },
      onChunk: options?.onChunk,
      chapterGearRejected: { value: false },
      shouldSkipTaskDetail: options?.shouldSkipTaskDetail,
      dispose: run.dispose
    }
  }

  /** 所有 HTTP 调用都必须经过这里：同一轮同步的在途请求数永不超过 4。 */
  private requestLimited(
    ctx: PullContext,
    input: SessionHttpRequest
  ): Promise<SessionHttpResponse> {
    return ctx.requestLimiter.run(
      () => this.client.request({ ...input, signal: ctx.signal }),
      ctx.signal,
      cancelledError
    )
  }

  /** 需要独占 Portal 视图的回退调用统一走这条串行通道。 */
  private runOnPortal<T>(ctx: PullContext, task: () => Promise<T>): Promise<T> {
    return ctx.portalQueue.run(task, ctx.signal, cancelledError)
  }

  private async abortableGap(ms: number, ctx: PullContext): Promise<void> {
    await abortableDelay(ms, ctx.signal, cancelledError)
  }

  /**
   * 并发分支结算：任一分支抛出致命错误时立即 abort 其余分支，
   * 并等所有分支（包括在跑的 Portal 回退）完全结算后才抛出第一个错误。
   * 这样 pull 不会在还有请求 / Portal 操作在途时就释放导航锁。
   */
  private async settleConcurrent<T>(
    tasks: ReadonlyArray<() => Promise<T>>,
    ctx: PullContext
  ): Promise<T[]> {
    if (tasks.length === 0) return []
    const settled = await Promise.allSettled(
      tasks.map(async (task) => {
        try {
          return await task()
        } catch (error) {
          this.abortOnFatal(ctx, error)
          throw error
        }
      })
    )
    const values: T[] = []
    let failure: unknown = null
    let failed = false
    let fatalFailure: unknown = null
    let fatalFailed = false
    for (const result of settled) {
      if (result.status === 'fulfilled') {
        values.push(result.value)
        continue
      }
      if (!failed) {
        failed = true
        failure = result.reason
      }
      // 熔断后兄弟分支往往抛 AbortError；真正的根因（BLOCKED 等）必须优先上报。
      if (!fatalFailed && isFatalShape(result.reason)) {
        fatalFailed = true
        fatalFailure = result.reason
      }
    }
    // 用户取消优先；否则原样上抛致命错误（BLOCKED/NOT_LOGGED_IN/EXPIRED），
    // 不能因为内部已经 abort 就把它伪装成取消。
    if (ctx.externalSignal?.aborted === true) throw cancelledError()
    // 本轮已经出现过致命错误（可能是其它嵌套分支先熔断的）：根因优先。
    if (ctx.fatalLatch.value !== null) throw ctx.fatalLatch.value
    if (fatalFailed) throw fatalFailure
    if (failed) throw failure
    if (ctx.signal.aborted) throw cancelledError()
    return values
  }

  async checkSession(signal?: AbortSignal): Promise<ChaoxingCheckResult> {
    const cookieDomainCount = await this.client.countCookieDomains().catch(() => 0)
    const attempts: SessionTransport[] = ['session_fetch', 'net_request']
    let lastError: unknown = null
    for (const transport of attempts) {
      throwIfCancelled(signal)
      try {
        const response = await this.client.request({
          url: BASE_URL,
          transport,
          ...(signal ? { signal } : {})
        })
        if (isBlockedBody(response.body)) {
          throw new ChaoxingAccessError('BLOCKED', '学习通返回安全验证页，请本人在 Portal 完成验证')
        }
        const probe = detectLoginState(response.finalUrl, response.body)
        const profile = parseProfile(response.body)
        // 成/败都要重写：账号切换或登录失效后不得保留上一个 UID。
        this.lastKnownUid = probe.state === 'authenticated' ? (profile.uid ?? null) : null
        return {
          authState: probe.state,
          message: probe.reason,
          profile,
          httpStatus: response.status,
          transport: response.transport,
          cookieDomainCount
        }
      } catch (error) {
        if (error instanceof ChaoxingAccessError) throw error
        if (signal?.aborted) throw cancelledError()
        lastError = error
      }
    }
    throw new ChaoxingAccessError(
      'NETWORK',
      lastError instanceof Error ? lastError.message : '无法连接学习通'
    )
  }

  /**
   * 解析本次运行的身份：要么来自本轮真实登录检查，要么来自调用方刚验证过的结果。
   *
   * `verifiedUid === undefined` 时沿用上一次成功检查缓存的 UID；
   * 显式传 `null` 则明确本轮无 UID，绝不复用旧值。
   */
  private async resolveRunUid(
    run: RunState,
    options?: ChaoxingPullOptions
  ): Promise<string | null> {
    const signal = run.controller.signal
    if (options?.skipSessionCheck === true) {
      throwIfCancelled(signal)
      if (options.verifiedUid !== undefined) {
        this.lastKnownUid = options.verifiedUid
        return options.verifiedUid
      }
      return this.lastKnownUid
    }
    const check = await this.checkSession(signal)
    throwIfCancelled(signal)
    if (check.authState === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '尚未在 Portal 登录学习通')
    }
    if (check.authState !== 'authenticated') {
      throw new ChaoxingAccessError('UNEXPECTED', '无法确认学习通登录状态，请先打开 Portal 检查')
    }
    return check.profile.uid ?? null
  }

  async pull(signal?: AbortSignal, options?: ChaoxingPullOptions): Promise<ChaoxingPullResult> {
    const run = createRunState(signal)
    let ctx: PullContext | null = null
    try {
      throwIfCancelled(run.controller.signal)
      this.emit({ phase: 'start', message: '正在检查学习通登录状态…', current: 0, total: 0 })
      const uid = await this.resolveRunUid(run, options)
      ctx = this.createPullContext(run, options, uid)
      const runCtx: PullContext = ctx
      const bundles = await this.loadCourses(runCtx)
      throwIfCancelled(runCtx.signal)
      this.emit({
        phase: 'courses',
        message: `已获取 ${bundles.length} 门课程`,
        current: bundles.length,
        total: bundles.length
      })
      // 课程集一旦就绪立即推给调用方：后面的课表/作业/资料逐段落地，
      // 调用方不需要等整轮同步结束才能看到课程。
      this.emitChunk(runCtx, {
        kind: 'courses',
        courses: bundles,
        checkedAt: new Date().toISOString()
      })
      this.emit({ phase: 'schedule', message: '正在读取课表…', current: 0, total: 1 })
      this.emit({ phase: 'exams', message: '正在读取考试列表…', current: 0, total: 1 })
      this.emit({ phase: 'notices', message: '正在读取通知…', current: 0, total: 1 })
      // 课表是否跳过必须看真实课程集（TTL 回调需要课程 externalId），
      // 所以只能在 loadCourses 之后评估。
      const courseExternalIds = bundles.map((bundle) => bundle.externalId)
      const skipSchedule =
        typeof options?.skipScheduleFetch === 'function'
          ? options.skipScheduleFetch(courseExternalIds)
          : options?.skipScheduleFetch === true
      // 警告用各自的局部数组收集，最后按固定顺序合并，保证输出确定性：
      // 课表 → 考试 → 通知 → 各课程作业 → 各课程章节 → 各课程资料。
      const scheduleWarnings: string[] = []
      const examWarnings: string[] = []
      const noticeWarnings: string[] = []
      const errors: string[] = []
      let completedCourses = 0
      let completedChapters = 0
      let completedMaterials = 0
      // 四条流共用同一个 ctx：同一个请求级全局限流器（在途 <= 4）、同一条
      // Portal 串行队列、同一个取消信号。每条流一有结果就立即 emit，
      // 彼此之间没有任何 barrier，慢课表也不会拖住任何一门课的作业。
      const streamResults = await this.settleConcurrent<unknown>(
        [
          async (): Promise<ChaoxingSchedule | null> => {
            if (skipSchedule) return null
            const schedule = await this.fetchSchedule(scheduleWarnings, runCtx)
            if (!schedule) return null
            for (const bundle of bundles) {
              bundle.schedule = sessionsForCourse(schedule, bundle)
            }
            this.emitChunk(runCtx, {
              kind: 'schedule',
              courses: bundles,
              schedule,
              checkedAt: new Date().toISOString()
            })
            return schedule
          },
          async (): Promise<ChaoxingExamRecord[]> => {
            const exams = await this.fetchExams(examWarnings, runCtx)
            this.emitChunk(runCtx, {
              kind: 'exams',
              exams,
              checkedAt: new Date().toISOString()
            })
            return exams
          },
          async (): Promise<ChaoxingNoticeRecord[]> => {
            const notices = await this.fetchNotices(noticeWarnings, runCtx)
            this.emitChunk(runCtx, {
              kind: 'notices',
              notices,
              checkedAt: new Date().toISOString()
            })
            return notices
          },
          async (): Promise<CoursePipelineResult[]> => {
            const courseCtx = runCtx
            return mapWithConcurrency(
              bundles,
              COURSE_CONCURRENCY,
              async (bundle): Promise<CoursePipelineResult> => {
                throwIfCancelled(courseCtx.signal)
                const courseResult = await this.fetchCourseTasks(bundle, courseCtx)
                completedCourses += 1
                this.emit({
                  phase: 'homework',
                  message: `正在读取作业：${bundle.name}`,
                  current: completedCourses,
                  total: bundles.length
                })
                this.emitChunk(courseCtx, {
                  kind: 'course_tasks',
                  courseExternalId: bundle.externalId,
                  tasks: courseResult.tasks,
                  checkedAt: new Date().toISOString()
                })
                await this.abortableGap(DETAIL_GAP_MS, courseCtx)
                // 本门课的章节与资料立刻并发开始，不等其它课程的作业：
                // 慢课程不会拖住已经读完作业的课程。
                const [chapterStage, materialStage] = await this.settleConcurrent<unknown>(
                  [
                    async (): Promise<CourseStageResult<ChaoxingCourseChapters>> => {
                      const warnings: string[] = []
                      let chapters: ChaoxingCourseChapters | null = null
                      try {
                        // 全量同步只读取章节目录，不逐节扫描 knowledge/cards 附件；
                        // 附件读取放在单课程重试中，避免被几十个额外请求拖慢。
                        chapters = await this.collectCourseChapters(
                          bundle,
                          false,
                          warnings,
                          courseCtx
                        )
                      } catch (error) {
                        if (this.isFatal(error, courseCtx)) throw error
                        warnings.push(`章节 ${bundle.name}：${describeError(error)}`)
                      }
                      completedChapters += 1
                      this.emit({
                        phase: 'chapters',
                        message: `正在读取章节：${bundle.name}`,
                        current: completedChapters,
                        total: bundles.length
                      })
                      if (chapters) {
                        this.emitChunk(courseCtx, {
                          kind: 'course_chapters',
                          courseExternalId: bundle.externalId,
                          chapters,
                          checkedAt: new Date().toISOString()
                        })
                      }
                      return { value: chapters, warnings }
                    },
                    async (): Promise<CourseStageResult<ChaoxingMaterialsGroup>> => {
                      const warnings: string[] = []
                      let materials: ChaoxingMaterialsGroup | null = null
                      try {
                        materials = await this.collectCourseMaterials(bundle, warnings, courseCtx)
                      } catch (error) {
                        if (this.isFatal(error, courseCtx)) throw error
                        warnings.push(`资料 ${bundle.name}：${describeError(error)}`)
                      }
                      completedMaterials += 1
                      this.emit({
                        phase: 'materials',
                        message: `正在读取资料：${bundle.name}`,
                        current: completedMaterials,
                        total: bundles.length
                      })
                      if (materials) {
                        this.emitChunk(courseCtx, {
                          kind: 'course_materials',
                          courseExternalId: bundle.externalId,
                          materials,
                          checkedAt: new Date().toISOString()
                        })
                      }
                      return { value: materials, warnings }
                    }
                  ],
                  courseCtx
                )
                const chapterStageResult = (chapterStage ?? {
                  value: null,
                  warnings: []
                }) as CourseStageResult<ChaoxingCourseChapters>
                const materialStageResult = (materialStage ?? {
                  value: null,
                  warnings: []
                }) as CourseStageResult<ChaoxingMaterialsGroup>
                return {
                  tasks: courseResult.tasks,
                  taskErrors: courseResult.errors,
                  taskWarnings: courseResult.warnings,
                  chapters: chapterStageResult.value,
                  chapterWarnings: chapterStageResult.warnings,
                  materials: materialStageResult.value,
                  materialWarnings: materialStageResult.warnings
                }
              },
              {
                signal: courseCtx.signal,
                onAbortError: cancelledError,
                onError: (error) => this.abortOnFatal(courseCtx, error)
              }
            )
          }
        ],
        runCtx
      )
      const schedule = (streamResults[0] ?? null) as ChaoxingSchedule | null
      const exams = (streamResults[1] ?? []) as ChaoxingExamRecord[]
      const notices = (streamResults[2] ?? []) as ChaoxingNoticeRecord[]
      const courseResults = (streamResults[3] ?? []) as CoursePipelineResult[]
      throwIfCancelled(runCtx.signal)

      // 汇总顺序完全确定：课程顺序 = bundles 顺序，警告顺序 = 固定阶段顺序。
      const tasks: ChaoxingTaskRecord[] = []
      const chapters: ChaoxingCourseChapters[] = []
      const materials: ChaoxingMaterialsGroup[] = []
      const taskWarnings: string[] = []
      const chapterWarnings: string[] = []
      const materialWarnings: string[] = []
      for (const result of courseResults) {
        tasks.push(...result.tasks)
        errors.push(...result.taskErrors)
        taskWarnings.push(...result.taskWarnings)
        if (result.chapters) chapters.push(result.chapters)
        chapterWarnings.push(...result.chapterWarnings)
        if (result.materials) materials.push(result.materials)
        materialWarnings.push(...result.materialWarnings)
      }
      const warnings = [
        ...scheduleWarnings,
        ...examWarnings,
        ...noticeWarnings,
        ...taskWarnings,
        ...chapterWarnings,
        ...materialWarnings
      ]
      this.emit({ phase: 'done', message: '学习通数据读取完成', current: 1, total: 1 })
      return {
        courses: bundles,
        tasks,
        exams,
        notices,
        chapters,
        materials,
        schedule,
        errors,
        warnings,
        checkedAt: new Date().toISOString()
      }
    } catch (error) {
      // 用户主动取消始终优先于内部熔断；否则本轮已记录的致命根因（BLOCKED 等）优先。
      if (run.externalSignal?.aborted) throw cancelledError()
      if (run.controller.signal.aborted && this.isCancellation(error)) {
        if (ctx !== null && ctx.fatalLatch.value !== null) throw ctx.fatalLatch.value
        throw cancelledError()
      }
      throw error
    } finally {
      // 无论成功、失败还是取消，都要解绑外部 signal 的转发监听。
      run.dispose()
    }
  }

  async fetchTaskDetail(sourceUrl: string, signal?: AbortSignal): Promise<TaskDetailResult> {
    const ctx = this.createPullContext(createRunState(signal), undefined, null)
    try {
      const { body, finalUrl, status } = await this.get(ctx, sourceUrl)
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

  /** 仅重试一门课程的作业、章节与资料，用于失败后的局部恢复。 */
  async pullCourse(
    courseExternalId: string,
    signal?: AbortSignal,
    options?: ChaoxingPullOptions
  ): Promise<ChaoxingPullResult> {
    const run = createRunState(signal)
    let ctx: PullContext | null = null
    try {
      throwIfCancelled(run.controller.signal)
      this.emit({ phase: 'start', message: '正在检查学习通登录状态…', current: 0, total: 0 })
      const uid = await this.resolveRunUid(run, options)
      ctx = this.createPullContext(run, options, uid)
      const runCtx: PullContext = ctx
      const courses = await this.loadCourses(runCtx)
      throwIfCancelled(runCtx.signal)
      const course = courses.find((item) => item.externalId === courseExternalId)
      if (!course) {
        throw new ChaoxingAccessError('PARSE', '课程列表中未找到该课程，请先完整同步一次')
      }
      this.emitChunk(runCtx, {
        kind: 'courses',
        courses: [course],
        checkedAt: new Date().toISOString()
      })
      this.emit({
        phase: 'homework',
        message: `正在重试课程：${course.name}`,
        current: 1,
        total: 1
      })
      const courseResult = await this.fetchCourseTasks(course, runCtx)
      this.emitChunk(runCtx, {
        kind: 'course_tasks',
        courseExternalId: course.externalId,
        tasks: courseResult.tasks,
        checkedAt: new Date().toISOString()
      })
      throwIfCancelled(runCtx.signal)
      const warnings: string[] = []
      this.emit({ phase: 'chapters', message: '正在重试章节…', current: 1, total: 1 })
      // 单课程重试会额外扫描 knowledge/cards 附件，补齐全量同步不做的部分。
      const chapters = await this.collectCourseValue(
        runCtx,
        warnings,
        () => this.collectCourseChapters(course, true, warnings, runCtx),
        (value) =>
          this.emitChunk(runCtx, {
            kind: 'course_chapters',
            courseExternalId: course.externalId,
            chapters: value,
            checkedAt: new Date().toISOString()
          }),
        `章节 ${course.name}`
      )
      throwIfCancelled(runCtx.signal)
      this.emit({ phase: 'materials', message: '正在重试资料…', current: 1, total: 1 })
      const materials = await this.collectCourseValue(
        runCtx,
        warnings,
        () => this.collectCourseMaterials(course, warnings, runCtx),
        (value) =>
          this.emitChunk(runCtx, {
            kind: 'course_materials',
            courseExternalId: course.externalId,
            materials: value,
            checkedAt: new Date().toISOString()
          }),
        `资料 ${course.name}`
      )
      throwIfCancelled(runCtx.signal)
      this.emit({ phase: 'done', message: '单课程重试完成', current: 1, total: 1 })
      return {
        courses: [course],
        tasks: courseResult.tasks,
        exams: [],
        notices: [],
        chapters: chapters ? [chapters] : [],
        materials: materials ? [materials] : [],
        schedule: null,
        errors: [...courseResult.errors],
        warnings: [...courseResult.warnings, ...warnings],
        checkedAt: new Date().toISOString()
      }
    } catch (error) {
      if (run.externalSignal?.aborted) throw cancelledError()
      if (run.controller.signal.aborted && this.isCancellation(error)) {
        if (ctx !== null && ctx.fatalLatch.value !== null) throw ctx.fatalLatch.value
        throw cancelledError()
      }
      throw error
    } finally {
      run.dispose()
    }
  }

  /**
   * 结算单门课的一个阶段：非致命失败只转成一条警告，致命错误原样上抛；
   * 有结果时先 emit 流式分段再返回。
   */
  private async collectCourseValue<T>(
    ctx: PullContext,
    warnings: string[],
    run: () => Promise<T | null>,
    emit: (value: T) => void,
    label: string
  ): Promise<T | null> {
    let value: T | null = null
    try {
      value = await run()
    } catch (error) {
      if (this.isFatal(error, ctx)) throw error
      warnings.push(`${label}：${describeError(error)}`)
    }
    if (value !== null) emit(value)
    return value
  }

  /**
   * 课程列表：纯 HTTP `visit/courses/list` 优先（live 实测 ~175ms，零
   * WebContentsView），拿不到才回到 Portal 渲染的课表格子 / 个人空间页。
   * 两步都需要：先用纯 HTTP 把绝大多数情况走完，再用 Portal 兜底并建立
   * mooc1.chaoxing.com 的会话 Cookie。
   */
  private async loadCourses(ctx: PullContext): Promise<ChaoxingCourseBundle[]> {
    let parsedCourses: ChaoxingCourseRecord[] = []
    parsedCourses = await this.loadCoursesViaHttp(ctx)
    const missingAllNames =
      parsedCourses.length > 0 && parsedCourses.every((course) => !course.name.trim())
    // Prefer the Portal's rendered course grid when HTTP returned nothing OR failed to extract any course names.
    if ((parsedCourses.length === 0 || missingAllNames) && this.coursePageProvider) {
      const portalHtml = await this.runOnPortal(ctx, () =>
        this.coursePageProvider!(ctx.signal)
      ).catch((error: unknown) => {
        if (this.isCancellation(error, ctx)) throw error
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
      const response = await this.get(ctx, BASE_URL)
      parsedCourses = parseCourseList(response.body)
      if (parsedCourses.length === 0) {
        const frameUrl = parseCourseFrameUrl(response.body)
        if (frameUrl) {
          const frame = await this.get(ctx, frameUrl, BASE_URL)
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
    return parsedCourses.slice(0, MAX_COURSES).map(toBundle)
  }

  /**
   * 课程列表纯 HTTP 快路径。
   *
   * 安全验证 / 登录失效必须原样上抛（不能因为“解析不到课程”就跑去开 Portal 视图，
   * 那只会再触发一次验证）；网络错误等可恢复情况返回空数组交给 Portal 兜底。
   */
  private async loadCoursesViaHttp(ctx: PullContext): Promise<ChaoxingCourseRecord[]> {
    try {
      const response = await this.requestLimited(ctx, {
        url: buildCourseListUrl(),
        referer: COURSE_LIST_HTTP_REFERER,
        accept: 'text/html,*/*;q=0.8'
      })
      if (isBlockedBody(response.body)) {
        throw new ChaoxingAccessError(
          'BLOCKED',
          '学习通课程列表返回安全验证页，请本人在 Portal 完成验证'
        )
      }
      if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
        throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
      }
      if (response.status < 200 || response.status >= 400) return []
      return parseCourseList(response.body)
    } catch (error) {
      if (this.isFatal(error, ctx)) throw error
      return []
    }
  }

  /**
   * 通知：优先直连 PC Web 的 `getNoticeList`（最多 3 页，按 lastGetId 翻页）；
   * 只有纯 HTTP 不可用（非 JSON / 4xx / 网络错误）时才回退到 Portal 视图。
   *
   * 两种路径都失败时必须给出诚实的警告，不能把“没读到”静默成“没有通知”。
   */
  private async fetchNotices(
    warnings: string[],
    ctx: PullContext
  ): Promise<ChaoxingNoticeRecord[]> {
    let httpError: unknown = null
    try {
      const records = await this.fetchNoticesViaHttp(ctx)
      if (records) return records
      httpError = new ChaoxingAccessError('PARSE', '通知接口未返回有效数据')
    } catch (error) {
      httpError = error
    }
    if (this.isFatal(httpError, ctx)) throw httpError
    if (!this.noticePageProvider) {
      warnings.push(`通知：${describeError(httpError)}`)
      return []
    }
    try {
      const raw = await this.runOnPortal(ctx, () => this.noticePageProvider!(ctx.signal))
      if (!raw || raw.trim().length === 0 || !hasNoticeListPayload(raw)) {
        warnings.push('通知：通知页未返回有效数据')
        return []
      }
      return parseNoticeList(raw)
    } catch (error) {
      if (this.isFatal(error, ctx)) throw error
      warnings.push('通知：通知页未返回有效数据')
      return []
    }
  }

  private async fetchNoticesViaHttp(ctx: PullContext): Promise<ChaoxingNoticeRecord[] | null> {
    const collected: unknown[] = []
    let lastValue = 0
    for (let page = 0; page < NOTICE_MAX_PAGES; page += 1) {
      throwIfCancelled(ctx.signal)
      const response = await this.requestLimited(ctx, {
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
      if (isBlockedBody(response.body)) {
        throw new ChaoxingAccessError(
          'BLOCKED',
          '学习通通知接口返回安全验证页，请本人在 Portal 完成验证'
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
      const root =
        payload && typeof payload === 'object' ? (payload as { notices?: unknown }) : null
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

  async fetchCourseScoreOverview(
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
        const courseResponse = await this.client.request({
          url: courseUrl,
          method: 'GET',
          ...(signal ? { signal } : {})
        })
        if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
        if (courseResponse.status < 400 && !isBlockedBody(courseResponse.body)) {
          const t = readHiddenValue(courseResponse.body, 't')
          const stuenc =
            readHiddenValue(courseResponse.body, 'enc') ??
            readHiddenValue(courseResponse.body, 'oldenc')
          const pcOverview = await this.cookieApi.fetchPcStudyDataOverview(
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
        if (this.isCancellation(error) || signal?.aborted) {
          throw new ChaoxingAccessError('CANCELLED', '操作已取消')
        }
        // PC 学习记录不可用时自动回退到移动端只读接口探测，保留诚实降级语义。
      }
    }
    if (signal?.aborted) throw new ChaoxingAccessError('CANCELLED', '操作已取消')
    const [weightsRes, detailRes, selfRes] = await Promise.all([
      this.cookieApi.fetchScoreWeights(scope, callOptions),
      this.cookieApi.fetchCourseDetailStd(scope, callOptions),
      this.cookieApi.fetchSelfScoreDetail(scope, callOptions)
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

  async fetchPdfPreview(objectId: string, signal?: AbortSignal): Promise<AnanasPdfStatus | null> {
    const result = await this.cookieApi.fetchAnanasPdfStatus(objectId, signal ? { signal } : {})
    return result.value
  }

  private async tryFetchChaptersViaCookieApi(
    bundle: ChaoxingCourseBundle,
    ctx: PullContext
  ): Promise<ChaoxingChapterList | null> {
    try {
      const gearRes = await ctx.cookieApi.fetchChapterGear(bundle.clazzId, bundle.cpi, {
        signal: ctx.signal
      })
      // 401/403 说明该接口对本会话不可用；整轮同步不再重复尝试。
      if (gearRes.status === 401 || gearRes.status === 403) {
        ctx.chapterGearRejected.value = true
        return null
      }
      if (!gearRes.ok || !gearRes.value || gearRes.value.chapters.length === 0) return null
      let list = gearRes.value
      const nodeIds = list.chapters
        .flatMap((chapter) => chapter.sections.map((section) => section.chapterId))
        .filter((id): id is string => Boolean(id))
      // 任务点必须用本轮绑定到的 UID（不是上一轮、也不是别的账号）。
      const uid = ctx.uid
      if (uid && nodeIds.length > 0) {
        const statusRes = await ctx.cookieApi.fetchNodeJobStatusForCourse(
          {
            courseId: bundle.courseId,
            clazzId: bundle.clazzId,
            cpi: bundle.cpi,
            userId: uid
          },
          nodeIds,
          { signal: ctx.signal }
        )
        if (statusRes.ok && statusRes.value && statusRes.value.size > 0) {
          list = mergeNodeJobStatusIntoChapters(list, statusRes.value)
        }
      }
      return { ...list, sourceUrl: list.sourceUrl ?? bundle.sourceUrl }
    } catch (error) {
      if (this.isCancellation(error, ctx)) throw error
      return null
    }
  }

  /**
   * 章节纯 HTTP 快路径：直接命中 mooc2-ans 的课程目录页。
   * `courseid` 必须是小写（live 探测：camelCase `courseId` 直接 403），
   * 并复用课程页缓存的 `t` / `enc` / `openc`。
   */
  private async fetchChaptersViaHttp(
    bundle: ChaoxingCourseBundle,
    ctx: PullContext
  ): Promise<ChaptersHttpResult> {
    const url = buildChapterListUrl(bundle, ctx.coursePageTokens.get(bundle.externalId) ?? null)
    let response: { status: number; finalUrl: string; body: string }
    try {
      response = await this.requestLimited(ctx, {
        url,
        referer: CHAPTER_LIST_REFERER,
        accept: 'text/html,*/*;q=0.8'
      })
    } catch (error) {
      if (this.isCancellation(error, ctx)) throw error
      return { kind: 'none' }
    }
    if (isBlockedBody(response.body)) {
      throw new ChaoxingAccessError(
        'BLOCKED',
        '学习通章节页返回安全验证页，请本人在 Portal 完成验证'
      )
    }
    if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
    }
    if (response.status === 401 || response.status === 403) {
      throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
    }
    if (response.status < 200 || response.status >= 400) return { kind: 'none' }
    const parsed = parseChapterList(response.body)
    if (parsed.chapters.length > 0) {
      return {
        kind: 'chapters',
        list: { ...parsed, sourceUrl: parsed.sourceUrl ?? response.finalUrl ?? url }
      }
    }
    if (looksLikeExplicitlyEmptyChapterPage(response.body)) return { kind: 'empty' }
    return { kind: 'none' }
  }

  private async collectCourseChapters(
    bundle: ChaoxingCourseBundle,
    scanResources: boolean,
    warnings: string[],
    ctx: PullContext
  ): Promise<ChaoxingCourseChapters | null> {
    let parsed: ChaoxingChapterList | null = null
    const httpResult = await this.fetchChaptersViaHttp(bundle, ctx)
    if (httpResult.kind === 'empty') return null
    if (httpResult.kind === 'chapters') parsed = httpResult.list

    if (!parsed && !ctx.chapterGearRejected.value) {
      parsed = await this.tryFetchChaptersViaCookieApi(bundle, ctx)
    }
    if (!parsed && this.chapterPageProvider) {
      const html = await this.runOnPortal(ctx, () =>
        this.chapterPageProvider!(bundle.sourceUrl, ctx.signal)
      )
      if (html) {
        const providerParsed = parseChapterList(html)
        if (providerParsed.chapters.length > 0) {
          parsed = providerParsed
        } else if (!looksLikeExplicitlyEmptyChapterPage(html)) {
          warnings.push(
            `章节 ${bundle.name}：未解析到章节条目，页面可能改版或需要安全验证，本次章节结果可能不完整`
          )
        }
      }
    }
    if (!parsed) return null

    // 平台任务点为 0 或未知时，chapter_item 只是目录节标题，不能当作学习点计入进度。
    const hasTaskPoints = parsed.total !== null && parsed.total > 0
    const chapterEntries: ChaoxingCourseChapters['chapters'] = []
    for (let chapterIndex = 0; chapterIndex < parsed.chapters.length; chapterIndex += 1) {
      throwIfCancelled(ctx.signal)
      const chapter = parsed.chapters[chapterIndex]
      if (!chapter) continue
      // 只在单课程重试且平台没有任务点时扫描 knowledge/cards 附件；
      // 有任务点的课程以任务点进度为主，避免每章每节额外请求拖慢同步。
      const sectionResources = await this.fetchSectionResources(
        chapter.sections,
        bundle,
        scanResources && !hasTaskPoints,
        ctx
      )
      const contentSections: ChaoxingCourseChapters['chapters'][number]['contentSections'] = []
      for (let sectionIndex = 0; sectionIndex < chapter.sections.length; sectionIndex += 1) {
        const section = chapter.sections[sectionIndex]
        if (!section) continue
        const sectionUrl =
          section.chapterId && parsed.enc
            ? `https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=${encodeURIComponent(section.chapterId)}` +
              `&courseId=${encodeURIComponent(bundle.courseId)}&clazzid=${encodeURIComponent(bundle.clazzId)}` +
              `&cpi=${encodeURIComponent(bundle.cpi)}&enc=${encodeURIComponent(parsed.enc)}&mooc2=1&hidetype=0&fanyaVersion=0`
            : null
        contentSections.push({
          number: section.number,
          title: section.title,
          completed: section.completed,
          pendingCount: section.pendingCount,
          locked: section.locked,
          chapterId: section.chapterId,
          sourceUrl: sectionUrl,
          resources: sectionResources[sectionIndex] ?? []
        })
      }
      const sections = (hasTaskPoints ? chapter.sections : []).map((section, sectionIndex) => ({
        externalId: `${bundle.externalId}:sec:${section.number}`,
        title: section.title,
        sortOrder: sectionIndex,
        completed: section.completed,
        kind: inferStudyPointKind(section.title)
      }))
      const completed = sections.filter((section) => section.completed).length
      chapterEntries.push({
        externalId: `${bundle.externalId}:ch:${chapter.number}`,
        title: chapter.title,
        sortOrder: chapterIndex,
        progress: sections.length === 0 ? 0 : Math.round((completed / sections.length) * 100),
        contentSections,
        sections
      })
    }
    return {
      courseExternalId: bundle.externalId,
      sourceUrl: parsed.sourceUrl,
      done: parsed.done,
      total: parsed.total,
      chapters: chapterEntries
    }
  }

  /** 小节附件读取：有界并发（3），顺序与 sections 对齐，结果顺序完全确定。 */
  private async fetchSectionResources(
    sections: ChaoxingChapterList['chapters'][number]['sections'],
    bundle: ChaoxingCourseBundle,
    enabled: boolean,
    ctx: PullContext
  ): Promise<
    Array<
      Array<{
        name: string
        size: string | null
        type: string | null
        url: string | null
        objectId: string | null
      }>
    >
  > {
    const results: Array<
      Array<{
        name: string
        size: string | null
        type: string | null
        url: string | null
        objectId: string | null
      }>
    > = sections.map(() => [])
    if (!enabled) return results
    const indices: number[] = []
    for (let index = 0; index < sections.length; index += 1) {
      if (sections[index]?.chapterId) indices.push(index)
    }
    if (indices.length === 0) return results
    const fetched = await mapWithConcurrency(
      indices,
      DETAIL_CONCURRENCY,
      async (index) => {
        const section = sections[index]
        let resources: Array<{
          name: string
          size: string | null
          type: string | null
          url: string | null
          objectId: string | null
        }> = []
        if (section?.chapterId) {
          try {
            const knowledgeUrl =
              `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${encodeURIComponent(bundle.clazzId)}` +
              `&courseid=${encodeURIComponent(bundle.courseId)}&knowledgeid=${encodeURIComponent(section.chapterId)}` +
              `&num=0&ut=s&cpi=${encodeURIComponent(bundle.cpi)}&mooc2=1&isMicroCourse=false&editorPreview=0`
            const response = await this.requestLimited(ctx, {
              url: knowledgeUrl,
              method: 'GET',
              referer: bundle.sourceUrl
            })
            if (response.status < 400 && !isBlockedBody(response.body)) {
              resources = parseKnowledgeCardResources(response.body)
            }
          } catch (error) {
            if (this.isFatal(error, ctx)) throw error
            // 单个小节资源读取失败不影响章节树；平台可能对部分小节返回空内容。
          }
          await this.abortableGap(DETAIL_GAP_MS, ctx)
        }
        return { index, resources }
      },
      {
        signal: ctx.signal,
        onAbortError: cancelledError,
        onError: (error) => this.abortOnFatal(ctx, error)
      }
    )
    for (const entry of fetched) results[entry.index] = entry.resources
    return results
  }

  private async collectCourseMaterials(
    bundle: ChaoxingCourseBundle,
    warnings: string[],
    ctx: PullContext
  ): Promise<ChaoxingMaterialsGroup | null> {
    const httpResult = await this.fetchRootMaterialsViaHttp(bundle, ctx)
    if (httpResult.kind === 'empty') return null
    let rootItems: ChaoxingMaterialRecord[] | null =
      httpResult.kind === 'items' ? httpResult.items : null
    let sawPageContent = httpResult.kind === 'items'
    // 根目录只有一页时纯 HTTP 结果就是完整列表；一旦检测到分页控件，
    // 说明纯 HTTP 只拿到第一页，绝不能把截断结果当成完整资料写回。
    const paginated = httpResult.kind === 'items' && httpResult.paginated
    if (paginated) {
      if (!this.materialPageProvider) {
        warnings.push(
          `资料 ${bundle.name}：根目录存在分页且无法读取后续页，已保留本地已有资料，本次资料结果可能不完整`
        )
        return null
      }
      const html = await this.runOnPortal(ctx, () =>
        this.materialPageProvider!(bundle.sourceUrl, ctx.signal)
      )
      if (!html || parseMaterialList(html).length === 0) {
        warnings.push(`资料 ${bundle.name}：根目录存在分页，但完整页码读取失败，已保留本地已有资料`)
        return null
      }
      if (html.includes('data-studynext-materials-truncated="1"')) {
        warnings.push(`资料 ${bundle.name}：资料页数超过单次读取上限，已保留本地已有资料，避免覆盖`)
        return null
      }
      rootItems = parseMaterialList(html)
      sawPageContent = true
    } else if (rootItems === null && this.materialPageProvider) {
      const html = await this.runOnPortal(ctx, () =>
        this.materialPageProvider!(bundle.sourceUrl, ctx.signal)
      )
      if (html) {
        if (html.trim().length > 0) sawPageContent = true
        const providerItems = parseMaterialList(html)
        if (providerItems.length > 0) rootItems = providerItems
      }
    }
    if (!rootItems || rootItems.length === 0) {
      if (sawPageContent) {
        warnings.push(
          `资料 ${bundle.name}：未解析到资料条目，页面可能改版或需要安全验证，本次资料结果可能不完整`
        )
      }
      return null
    }
    const collected = await this.collectMaterialsWithFolders(bundle, rootItems, warnings, ctx)
    if (collected.items.length === 0) return null
    return {
      courseExternalId: bundle.externalId,
      items: collected.items.map((item) => ({
        ...item,
        sourceUrl: item.sourceUrl ?? bundle.sourceUrl
      })),
      ...(collected.incomplete ? { incomplete: true } : {})
    }
  }

  /**
   * 资料根目录纯 HTTP 快路径：`stu-datalist?dataId=0`（与官方资料页一致）。
   * 命中分页/明确为空/请求失败时返回不同 kind，由调用方决定是否回退 Portal 视图。
   */
  private async fetchRootMaterialsViaHttp(
    bundle: ChaoxingCourseBundle,
    ctx: PullContext
  ): Promise<RootMaterialsHttpResult> {
    const url = buildRootMaterialUrl(
      bundle,
      ctx.coursePageTokens.get(bundle.externalId)?.enc ?? null
    )
    let response: { status: number; finalUrl: string; body: string }
    try {
      response = await this.requestLimited(ctx, {
        url,
        referer: ROOT_MATERIAL_LIST_REFERER,
        accept: 'text/html,*/*;q=0.8'
      })
    } catch (error) {
      if (this.isCancellation(error, ctx)) throw error
      return { kind: 'none' }
    }
    if (isBlockedBody(response.body)) {
      throw new ChaoxingAccessError(
        'BLOCKED',
        '学习通资料页返回安全验证页，请本人在 Portal 完成验证'
      )
    }
    if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
    }
    if (response.status === 401 || response.status === 403) {
      throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
    }
    if (response.status < 200 || response.status >= 400) return { kind: 'none' }
    const items = parseMaterialList(response.body)
    if (items.length === 0) {
      return looksLikeExplicitlyEmptyMaterialPage(response.body)
        ? { kind: 'empty' }
        : { kind: 'none' }
    }
    return {
      kind: 'items',
      items,
      paginated: hasMaterialPagination(response.body, items.length)
    }
  }

  /**
   * 在根资料列表基础上安全展开子文件夹：
   * - 最多 `MAX_FOLDERS_PER_COURSE` 个文件夹、`MAX_FOLDER_DEPTH` 层；
   * - `visited` 去重避免循环引用；
   * - 单波最多并发 `SUBFOLDER_CONCURRENCY` 个目录，但追加顺序严格按波次确定；
   * - 单个子文件夹失败只记录警告，不丢弃已经读到的父级资料；
   * - 截断/失败都会写入中文警告，避免把“部分读取”误当成“资料为空”。
   */
  private async collectMaterialsWithFolders(
    bundle: ChaoxingCourseBundle,
    rootItems: ChaoxingMaterialRecord[],
    warnings: string[],
    ctx: PullContext
  ): Promise<{ items: ChaoxingMaterialRecord[]; incomplete: boolean }> {
    const collected: ChaoxingMaterialRecord[] = []
    const seenExternalIds = new Set<string>()
    const visitedFolders = new Set<string>()
    const queue: Array<{ record: ChaoxingMaterialRecord; depth: number; parentPath: string }> = []
    let processedFolders = 0
    let hitFolderCap = false
    let warnedDepth = false
    let warnedCycle = false
    let warnedMissingId = false
    // 任何“没读全”的情况都必须让本组资料标记为不完整，持久层才不会用它
    // 覆盖本地更完整的列表。
    let incomplete = false

    const addRecord = (record: ChaoxingMaterialRecord): void => {
      if (seenExternalIds.has(record.externalId)) return
      seenExternalIds.add(record.externalId)
      collected.push(record)
    }

    for (const item of rootItems) {
      addRecord(item)
      if (item.kind !== 'folder') continue
      if (!item.folderDataId) {
        incomplete = true
        if (!warnedMissingId) {
          warnedMissingId = true
          warnings.push(
            `资料 ${bundle.name}：部分文件夹缺少平台 dataId，未能展开，子目录资料可能不完整`
          )
        }
        continue
      }
      queue.push({ record: item, depth: 1, parentPath: '' })
    }

    while (queue.length > 0) {
      throwIfCancelled(ctx.signal)
      if (processedFolders >= MAX_FOLDERS_PER_COURSE) {
        hitFolderCap = true
        incomplete = true
        break
      }
      // 先按固定顺序组建一批目录（去重、限流都在这一步完成），
      // 再并发请求整批，最后按这批的原始顺序追加结果。
      const wave: Array<{ record: ChaoxingMaterialRecord; depth: number; parentPath: string }> = []
      const waveLimit = Math.min(
        SUBFOLDER_CONCURRENCY,
        MAX_FOLDERS_PER_COURSE - processedFolders,
        queue.length
      )
      while (wave.length < waveLimit && queue.length > 0) {
        const entry = queue.shift()
        if (!entry) break
        const folder = entry.record
        const folderKey = folder.folderDataId ?? folder.externalId
        if (visitedFolders.has(folderKey)) {
          if (!warnedCycle) {
            warnedCycle = true
            warnings.push(
              `资料 ${bundle.name}：检测到重复/循环引用的子文件夹，已跳过后续重复目录，避免重复请求`
            )
          }
          continue
        }
        visitedFolders.add(folderKey)
        processedFolders += 1
        wave.push(entry)
      }
      if (wave.length === 0) continue

      const fetched = await this.settleConcurrent(
        wave.map((entry) => async () => {
          const folder = entry.record
          const folderPath = entry.parentPath ? `${entry.parentPath} / ${folder.name}` : folder.name
          try {
            const response = await this.get(
              ctx,
              buildMaterialFolderUrl(bundle, folder),
              MATERIAL_FOLDER_LIST_URL
            )
            return {
              entry,
              folderPath,
              children: parseMaterialList(response.body),
              error: null as string | null
            }
          } catch (error) {
            if (this.isFatal(error, ctx)) throw error
            return {
              entry,
              folderPath,
              children: [] as ChaoxingMaterialRecord[],
              error: error instanceof Error ? error.message : '请求失败'
            }
          }
        }),
        ctx
      )

      for (const result of fetched) {
        const { entry, folderPath } = result
        if (result.error !== null) {
          incomplete = true
          warnings.push(
            `资料 ${bundle.name}：子文件夹「${folderPath}」读取失败（${result.error}），该目录内容可能不完整`
          )
          continue
        }
        for (const child of result.children) {
          if (seenExternalIds.has(child.externalId)) continue
          seenExternalIds.add(child.externalId)
          collected.push({
            ...child,
            folderPath,
            parentExternalId: entry.record.externalId
          })
          if (child.kind !== 'folder') continue
          if (!child.folderDataId) {
            incomplete = true
            if (!warnedMissingId) {
              warnedMissingId = true
              warnings.push(
                `资料 ${bundle.name}：部分文件夹缺少平台 dataId，未能展开，子目录资料可能不完整`
              )
            }
            continue
          }
          if (entry.depth + 1 > MAX_FOLDER_DEPTH) {
            incomplete = true
            if (!warnedDepth) {
              warnedDepth = true
              warnings.push(
                `资料 ${bundle.name}：文件夹层级超过 ${MAX_FOLDER_DEPTH} 层，更深层资料未展开，列表可能不完整`
              )
            }
            continue
          }
          if (visitedFolders.has(child.folderDataId)) {
            if (!warnedCycle) {
              warnedCycle = true
              warnings.push(
                `资料 ${bundle.name}：检测到重复/循环引用的子文件夹，已跳过后续重复目录，避免重复请求`
              )
            }
            continue
          }
          queue.push({ record: child, depth: entry.depth + 1, parentPath: folderPath })
        }
      }
      if (queue.length > 0) await this.abortableGap(SUBFOLDER_GAP_MS, ctx)
    }

    if (hitFolderCap) {
      warnings.push(
        `资料 ${bundle.name}：仅展开前 ${MAX_FOLDERS_PER_COURSE} 个子文件夹，其余目录未读取，资料列表可能不完整`
      )
    }

    return { items: collected, incomplete }
  }

  /**
   * 考试：WAF 验证页/登录失效必须在状态码判断之前识别，并直接抛致命错误；
   * 绝不能在 9010 页面上回退到 Portal 考试页（那只会再触发一次验证）。
   */
  private async fetchExams(warnings: string[], ctx: PullContext): Promise<ChaoxingExamRecord[]> {
    let failure: string | null = null
    try {
      const response = await this.requestLimited(ctx, {
        url: `${EXAM_LIST_URL}?status=-1`,
        referer: BASE_URL,
        accept: 'text/html,*/*;q=0.8'
      })
      if (isBlockedBody(response.body)) {
        throw new ChaoxingAccessError(
          'BLOCKED',
          '学习通考试页返回安全验证页，请本人在 Portal 完成验证'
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
      if (this.isFatal(error, ctx)) throw error
      failure = error instanceof Error ? error.message : '读取失败'
    }
    if (this.examPageProvider) {
      try {
        const html = await this.runOnPortal(ctx, () => this.examPageProvider!(ctx.signal))
        if (html) {
          const parsed = parseExamList(html)
          if (parsed.length > 0) return parsed
          if (looksLikeExplicitlyEmptyExamPage(html)) return []
          failure = '考试页未解析到有效结构，页面可能改版或加载不完整'
        } else {
          failure = failure ?? '考试页未返回有效数据'
        }
      } catch (error) {
        if (this.isFatal(error, ctx)) throw error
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
  private async fetchSchedule(
    warnings: string[],
    ctx: PullContext
  ): Promise<ChaoxingSchedule | null> {
    try {
      return await this.fetchScheduleViaHttp(warnings, ctx)
    } catch (error) {
      // 取消与安全验证/未登录/登录失效必须立即停止，不再回退去操作 Portal 视图。
      if (this.isFatal(error, ctx)) throw error
      const httpFailure = describeError(error)
      if (!this.scheduleProvider) {
        warnings.push(`课表：${httpFailure}`)
        return null
      }
      try {
        const raw = await this.runOnPortal(ctx, () => this.scheduleProvider!(ctx.signal))
        if (!raw) throw new ChaoxingAccessError('NETWORK', '课表页未返回数据')
        const schedule = parseScheduleWeeksPayload(raw)
        const failedWeeks = readFailedWeeks(raw)
        if (failedWeeks.length > 0) {
          warnings.push(`课表：第 ${failedWeeks.join('、')} 周读取失败，本次课表可能不完整`)
        }
        return schedule
      } catch (fallbackError) {
        if (this.isFatal(fallbackError, ctx)) throw fallbackError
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
  private async fetchScheduleViaHttp(
    warnings: string[],
    ctx: PullContext
  ): Promise<ChaoxingSchedule> {
    const first = await this.postSchedule(ctx, {})
    const maxWeek = Math.min(first.maxWeek, MAX_SCHEDULE_WEEKS)
    const merged = new Map<string, { lesson: RawScheduleLesson; weeks: number[] }>()
    const failedWeeks: number[] = []
    for (let start = 1; start <= maxWeek; start += SCHEDULE_CHUNK_SIZE) {
      throwIfCancelled(ctx.signal)
      const weeks: number[] = []
      for (let week = start; week < start + SCHEDULE_CHUNK_SIZE && week <= maxWeek; week += 1) {
        weeks.push(week)
      }
      const results = await this.settleConcurrent(
        weeks.map((week) => async () => {
          try {
            return { week, payload: await this.postSchedule(ctx, { week: String(week) }) }
          } catch (error) {
            // 致命错误立即熔断兄弟分支；否则只记录本周失败，继续读其它周。
            if (this.isFatal(error, ctx)) throw error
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
      await this.abortableGap(SCHEDULE_CHUNK_GAP_MS, ctx)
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
      lessons
    }
  }

  private async postSchedule(
    ctx: PullContext,
    form: Record<string, string>
  ): Promise<SchedulePayload> {
    const response = await this.requestLimited(ctx, {
      url: SCHEDULE_URL,
      method: 'POST',
      form,
      referer: SCHEDULE_REFERER,
      accept: 'application/json,text/plain,*/*'
    })
    if (isBlockedBody(response.body)) {
      throw new ChaoxingAccessError('BLOCKED', '学习通课表返回安全验证页，请本人在 Portal 完成验证')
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

  private async fetchCourseTasks(
    course: ChaoxingCourseBundle,
    ctx: PullContext
  ): Promise<CourseTasksResult> {
    const errors: string[] = []
    const warnings: string[] = []
    let middle: Awaited<ReturnType<ChaoxingSessionAdapter['get']>>
    try {
      // `stucoursemiddle` live 探测总是 302 到 `mooc2-ans/mycourse/stu`：
      // 直接走 net.request（原生 'redirect' 事件），省掉 session.fetch 在
      // redirect:'manual' 下白扔的一次 RTT（Electron 45 会抛 Redirect was cancelled）。
      middle = await this.get(ctx, course.sourceUrl, undefined, 'net_request')
    } catch (error) {
      if (this.isFatal(error, ctx)) throw error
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
    let list: Awaited<ReturnType<ChaoxingSessionAdapter['get']>>
    try {
      list = await this.get(ctx, listUrl, course.sourceUrl)
    } catch (error) {
      if (this.isFatal(error, ctx)) throw error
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
          const detail = await this.get(ctx, entry.item.url, listUrl)
          await this.abortableGap(DETAIL_GAP_MS, ctx)
          return {
            url: entry.item.url,
            detail: parseHomeworkDetail(detail.body),
            finalUrl: detail.finalUrl,
            body: detail.body,
            warning: null as string | null
          }
        } catch (error) {
          if (this.isFatal(error, ctx)) throw error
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
        onError: (error) => this.abortOnFatal(ctx, error)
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
        entry.platformStatusKind === 'not_submitted' ||
        entry.platformStatusKind === 'pending_review'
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
        attachments: detail?.attachments ?? [],
        detailRead,
        fieldStates: {
          score: resolvedScoreState,
          fullScore: detail?.fields.fullScore ?? (detail?.fullScore != null ? 'present' : 'unread'),
          teacherFeedback:
            detail?.fields.teacherFeedback ?? (detail?.teacherFeedback ? 'present' : 'unread'),
          submittedAt:
            detail?.fields.submittedAt ?? (detail?.submittedAtText ? 'present' : 'unread'),
          deadline: detail?.fields.deadline ?? (detail?.deadlineText ? 'present' : 'unread'),
          attachments:
            detail?.fields.attachments ??
            ((detail?.attachments.length ?? 0) > 0 ? 'present' : 'unread')
        }
      })
    }
    return { tasks, errors, warnings }
  }

  /**
   * 通用 HTML GET。任何“登录失效 / 安全验证 / 登录页”都必须先于状态码判断被识别：
   * - 登录页（`logged_out`）→ 致命 `NOT_LOGGED_IN`；
   * - 401 → 致命 `EXPIRED`；
   * - 403：`stu-datalist` 子目录属于单目录无权访问，降级为非致命 `NETWORK`
   *   （保留父级资料）；其它 403 视为登录失效，致命。
   */
  private get(
    ctx: PullContext,
    url: string,
    referer?: string,
    transport?: SessionTransport
  ): Promise<{ status: number; finalUrl: string; body: string; transport: SessionTransport }> {
    return this.requestLimited(ctx, {
      url,
      ...(referer ? { referer } : {}),
      ...(transport ? { transport } : {}),
      accept: 'text/html,*/*;q=0.8'
    }).then((response) => {
      if (response.finalUrl.includes('antispiderShowVerify') || isBlockedBody(response.body)) {
        throw new ChaoxingAccessError(
          'BLOCKED',
          '学习通返回安全验证页，请本人在 Portal 完成验证后重试'
        )
      }
      if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
        throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
      }
      if (response.status === 401) {
        throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
      }
      if (response.status === 403) {
        if (isMaterialSubfolderUrl(url)) {
          throw new ChaoxingAccessError('NETWORK', '子目录返回 403 无权访问')
        }
        throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
      }
      if (response.status >= 500) {
        throw new ChaoxingAccessError('NETWORK', `学习通服务返回 ${response.status}`)
      }
      return response
    })
  }
}

function toBundle(course: ChaoxingCourseRecord): ChaoxingCourseBundle {
  const externalId = `${course.courseId}:${course.clazzId}`
  return {
    externalId,
    courseId: course.courseId,
    clazzId: course.clazzId,
    cpi: course.cpi,
    name: course.name || '未命名课程',
    teacher: course.teacher,
    ...(course.className ? { className: course.className } : {}),
    schedule: [],
    sourceUrl: `${COURSE_MIDDLE_URL}?courseid=${encodeURIComponent(
      course.courseId
    )}&clazzid=${encodeURIComponent(course.clazzId)}&cpi=${encodeURIComponent(
      course.cpi
    )}&vc=1&ismooc2=1&v=2`
  }
}

function inferStudyPointKind(
  title: string
): 'video' | 'reading' | 'quiz' | 'discussion' | 'assignment' | 'other' {
  if (/视频|讲解|录播|微课/.test(title)) return 'video'
  if (/讨论/.test(title)) return 'discussion'
  if (/测验|练习|测试/.test(title)) return 'quiz'
  if (/作业|任务/.test(title)) return 'assignment'
  if (/阅读|文档|资料|课件/.test(title)) return 'reading'
  return 'other'
}

function sessionsForCourse(
  schedule: ChaoxingSchedule,
  course: ChaoxingCourseBundle
): CourseSession[] {
  const target = normalizeCourseName(course.name)
  let matches = schedule.lessons.filter(
    (lesson) =>
      (lesson.courseId && lesson.courseId === course.courseId) ||
      normalizeCourseName(lesson.name) === target
  )
  if (matches.length === 0) {
    matches = schedule.lessons.filter((lesson) => {
      const name = normalizeCourseName(lesson.name)
      return (
        name.length >= 2 && target.length >= 2 && (name.includes(target) || target.includes(name))
      )
    })
  }
  return matches
    .map((lesson) => lessonToSession(lesson, schedule.sections))
    .filter((session): session is CourseSession => session !== null)
}

function buildWorkListUrl(
  course: ChaoxingCourseBundle,
  enc: string,
  openc: string,
  workEnc: string
): string {
  const params = new URLSearchParams({
    courseId: course.courseId,
    classId: course.clazzId,
    cpi: course.cpi,
    ut: 's',
    openc,
    enc: workEnc,
    t: String(Date.now()),
    stuenc: enc,
    isdisplaytable: '2'
  })
  return `${WORK_LIST_URL}?${params.toString()}`
}

function matchJsValue(html: string, name: string): string | null {
  const pattern = new RegExp(`${name}\\s*[:=]\\s*['"]([^'"]+)['"]`, 'i')
  return pattern.exec(html)?.[1] ?? null
}

function isBlockedBody(body: string): boolean {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1] ?? ''
  return (
    body.includes('antispiderShowVerify') ||
    body.includes('【9010】') ||
    body.includes('操作异常，请输入图片中的验证码') ||
    /id\s*=\s*["']antispider/i.test(body) ||
    /安全验证|请输入验证码/.test(title)
  )
}

/** 安全验证页 / 登录页 / 无权访问页：不能当成“页面明确为空”。 */
function isBlockedOrLoginPage(html: string): boolean {
  if (isBlockedBody(html)) return true
  if (detectLoginState('', html).state === 'logged_out') return true
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? ''
  return /没有此页面访问权限|访问受限|登录/.test(title)
}

/**
 * 章节页是否“明确为空”。
 *
 * 只认章节语境下的明确文案（或章节 DOM 上下文 + 暂无内容），
 * 绝不因为页面里出现一个裸“暂无”就把解析失败当成空章节。
 */
function looksLikeExplicitlyEmptyChapterPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (
    /暂无(?:章节|目录|学习内容|课程内容)|没有(?:章节|目录)|课程暂无章节|empty\s*(?:chapter|catalog)/i.test(
      html
    )
  ) {
    return true
  }
  return (
    /(?:chapter|catalog|studentcourse|coursetree)/i.test(html) &&
    /暂无(?:内容|数据)|没有内容/i.test(html)
  )
}

/** 资料页是否“明确为空”：只认资料语境，裸“暂无”不算。 */
function looksLikeExplicitlyEmptyMaterialPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (/暂无(?:资料|课件|文件)|没有(?:资料|课件|文件)|无资料|无需资料/i.test(html)) {
    return true
  }
  return (
    /(?:dataBody|coursedata|stu-datalist)/i.test(html) && /暂无(?:内容|数据)|没有内容/i.test(html)
  )
}

/** `stu-datalist` 子目录请求（403 只代表该目录无权访问，不代表登录失效）。 */
function isMaterialSubfolderUrl(url: string): boolean {
  if (!/\/coursedata\/stu-datalist/i.test(url)) return false
  try {
    const dataId = new URL(url).searchParams.get('dataId')
    // 根目录现在也走 stu-datalist，但用的是 dataId=0：它的 403 仍是登录/权限问题。
    return dataId !== null && dataId !== '0'
  } catch {
    return false
  }
}

/**
 * 考试页是否“明确为空”：只认考试语境。
 *
 * live 探测：0 考试时 `examlist?status=-1` 返回 200 + `<title>考试列表</title>`
 * 与“暂无符合条件的考试”，这是平台的明确空态，不需要再开 WebContentsView。
 */
function looksLikeExplicitlyEmptyExamPage(html: string): boolean {
  if (!html || isBlockedOrLoginPage(html)) return false
  if (!/(?:考试列表|dataTable)/i.test(html)) return false
  return /暂无符合条件的考试|没有(?:符合条件的)?考试/.test(html)
}

/** 通知页回退是否真的给出了 `notices.list` 数组（空数组也是有效结果）。 */
function hasNoticeListPayload(raw: string): boolean {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return false
  }
  if (!parsed || typeof parsed !== 'object') return false
  const notices = (parsed as { notices?: unknown }).notices
  if (!notices || typeof notices !== 'object') return false
  return Array.isArray((notices as { list?: unknown }).list)
}

/** 从 Portal 课表页返回的 JSON 中读取失败的周次（可为缺省）。 */
function readFailedWeeks(raw: string): number[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object') return []
  const value = (parsed as { failedWeeks?: unknown }).failedWeeks
  if (!Array.isArray(value)) return []
  const weeks: number[] = []
  for (const item of value) {
    const week = Number(item)
    if (Number.isFinite(week) && week >= 1) weeks.push(Math.trunc(week))
  }
  return [...new Set(weeks)].sort((a, b) => a - b)
}

/**
 * 根资料页是否分页。纯 HTTP 只拿第一页，一旦页面出现第 2 页入口
 * （`goPage(2)`、laypage/pagination 控件）或“当前页共 N 个”与已解析条目数
 * 不一致，就必须回退 Portal 视图，避免多页资料被静默截断。
 */
function hasMaterialPagination(html: string, rootItemCount: number): boolean {
  if (!html) return false
  if (/goPage\(\s*(?:[2-9]|\d{2,})\s*\)/i.test(html)) return true
  if (
    /class=["'][^"']*\b(?:pagination|pager|pageNum|page_num|layui-laypage|laypage)\b[^"']*["']/i.test(
      html
    )
  ) {
    return true
  }
  const declared = /当前页共\s*(\d+)\s*个/.exec(html)
  if (declared) {
    const total = Number(declared[1])
    if (Number.isFinite(total) && total > rootItemCount) return true
  }
  return false
}

/** 课表接口是否真的给出了学期周次（缺失时解析器会兜底成默认值，不能当真）。 */
function hasScheduleSemester(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const data = (payload as { data?: unknown }).data
  if (!data || typeof data !== 'object') return false
  const curriculum = (data as { curriculum?: unknown }).curriculum
  if (!curriculum || typeof curriculum !== 'object') return false
  const maxWeek = (curriculum as { maxWeek?: unknown }).maxWeek
  const value = typeof maxWeek === 'string' ? Number(maxWeek) : maxWeek
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function buildCourseListUrl(): string {
  const url = new URL(COURSE_LIST_HTTP_URL)
  url.searchParams.set('v', String(Date.now()))
  url.searchParams.set('rss', '1')
  url.searchParams.set('start', '0')
  url.searchParams.set('size', '500')
  url.searchParams.set('catalogId', '0')
  url.searchParams.set('searchname', '')
  url.searchParams.set('courseType', '1')
  return url.toString()
}

/** 根资料目录（`stu-datalist?dataId=0`）：只带 `enc`，不带 `t`/`openc`。 */
function buildRootMaterialUrl(bundle: ChaoxingCourseBundle, enc: string | null): string {
  const url = new URL(ROOT_MATERIAL_LIST_URL)
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  url.searchParams.set('type', '1')
  // 根目录 = dataId 0（live 探测：不传 dataId 的 /coursedata 是死页面）。
  url.searchParams.set('dataId', '0')
  if (enc) url.searchParams.set('enc', enc)
  return url.toString()
}

function buildChapterListUrl(
  bundle: ChaoxingCourseBundle,
  tokens: CoursePageTokens | null
): string {
  const url = new URL(CHAPTER_LIST_URL)
  // 必须是小写 `courseid`：live 探测确认 camelCase `courseId` 直接返回 403。
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  if (tokens?.t) url.searchParams.set('t', tokens.t)
  if (tokens?.enc) url.searchParams.set('enc', tokens.enc)
  if (tokens?.openc) url.searchParams.set('openc', tokens.openc)
  return url.toString()
}

function buildMaterialFolderUrl(
  bundle: ChaoxingCourseBundle,
  record: ChaoxingMaterialRecord
): string {
  const url = new URL(MATERIAL_FOLDER_LIST_URL)
  url.searchParams.set('courseid', bundle.courseId)
  url.searchParams.set('clazzid', bundle.clazzId)
  if (bundle.cpi) url.searchParams.set('cpi', bundle.cpi)
  url.searchParams.set('ut', 's')
  url.searchParams.set('type', '1')
  if (record.folderDataId) url.searchParams.set('dataId', record.folderDataId)
  if (record.folderEnc) url.searchParams.set('enc', record.folderEnc)
  return url.toString()
}

function describeCourseError(course: ChaoxingCourseBundle, error: unknown): string {
  if (error instanceof ChaoxingAccessError) {
    return `${course.name}：${error.message}`
  }
  return `${course.name}：${error instanceof Error ? error.message : '请求失败'}`
}
