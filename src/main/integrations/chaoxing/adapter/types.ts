import type {
  CourseSession,
  PlatformStatusKind,
  SyncProgressEvent,
  TaskAttachment
} from '@shared/types'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import type {
  ChaoxingChapterList,
  ChaoxingExamRecord,
  ChaoxingMaterialRecord,
  ChaoxingNoticeRecord,
  ChaoxingProfile,
  parseHomeworkDetail
} from '../parsers'
import type { SessionTransport } from '../session-client'
import type { ChaoxingSchedule } from '../schedule'
import type { FieldReadState } from '../field-semantics'
import type { ConcurrencyLimiter, SerialQueue } from '../concurrency'
import type { AnanasPdfStatus, ChaoxingCookieApiClient, CourseScoreOverview } from '../cookie-api'

export const CHAOXING_UNKNOWN_DUE_AT = UNKNOWN_DUE_AT

export const BASE_URL = 'https://i.chaoxing.com/base'
export const COURSE_MIDDLE_URL = 'https://mooc1.chaoxing.com/visit/stucoursemiddle'
export const WORK_LIST_URL = 'https://mooc1.chaoxing.com/mooc2/work/list'
export const SCHEDULE_URL = 'https://kb.chaoxing.com/pc/curriculum/getMyLessons'
/**
 * 课表接口与课表页面同源（kb.chaoxing.com）。跨源 Referer 会被 Chromium 直接
 * 判为 blocked-by-client，因此这里必须使用同源地址。
 */
export const SCHEDULE_REFERER = 'https://kb.chaoxing.com/res/pc/curriculum/schedule.html'
export const EXAM_LIST_URL = 'https://mooc1-api.chaoxing.com/exam-ans/exam/test/examcode/examlist'
export const NOTICE_LIST_URL = 'https://notice.chaoxing.com/pc/notice/getNoticeList'
export const NOTICE_LIST_REFERER = 'https://notice.chaoxing.com/pc/notice/myNotice'
export const CHAPTER_LIST_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse'
/**
 * 章节页 Referer 必须是课程页本身：`stucoursemiddle` 的落点就是
 * `mooc2-ans/mycourse/stu`，live 探测确认带上它才能拿到完整目录。
 */
export const CHAPTER_LIST_REFERER = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu'
/** 课程列表纯 HTTP 快路径（live 实测 ~175ms，零 WebContentsView）。 */
export const COURSE_LIST_HTTP_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courses/list'
export const COURSE_LIST_HTTP_REFERER = 'https://mooc2-ans.chaoxing.com/visit/interaction'
export const MATERIAL_FOLDER_LIST_URL =
  'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist'
/**
 * 根资料目录必须走 `stu-datalist?dataId=0`：live 探测确认 `/mooc2-ans/coursedata`
 * 只返回一个 843 字节的死页面（导致 100% WebContentsView 回退），而
 * `stu-datalist?dataId=0` 在 140~200ms 内返回全部根条目。
 */
export const ROOT_MATERIAL_LIST_URL = MATERIAL_FOLDER_LIST_URL
export const ROOT_MATERIAL_LIST_REFERER = MATERIAL_FOLDER_LIST_URL
export const MAX_COURSES = 60
export const MAX_DETAILS_PER_COURSE = 20
export const MAX_ACTIONABLE_DETAILS_PER_COURSE = 50
export const MAX_SCHEDULE_WEEKS = 30
/** 课表周次请求的分块大小；块内并发、块间留出可取消的间隔。 */
export const SCHEDULE_CHUNK_SIZE = 4
export const SCHEDULE_CHUNK_GAP_MS = 30
/** 整轮同步同时最多 4 个在途 HTTP 请求（全局请求级限流）。 */
export const MAX_CONCURRENT_REQUESTS = 4
export const REQUEST_GAP_MS = 120
/** 课程级/详情级/资料目录级的保守并发上限，避免给平台留下刷接口的印象。 */
export const COURSE_CONCURRENCY = 3
export const DETAIL_CONCURRENCY = 3
export const DETAIL_GAP_MS = 40
export const SUBFOLDER_CONCURRENCY = 3
export const SUBFOLDER_GAP_MS = 40
export const NOTICE_MAX_PAGES = 3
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
    message: string,
    readonly challengeUrl: string | null = null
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

export interface CourseListResult {
  courses: ChaoxingCourseBundle[]
  observedCourseCount: number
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
  promptSummary?: string | null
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
    promptSummary?: FieldReadState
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
export type ChaoxingAdapterLike = {
  checkSession(signal?: AbortSignal): Promise<ChaoxingCheckResult>
} & {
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
  fetchTaskDetail?(sourceUrl: string, signal?: AbortSignal): Promise<TaskDetailResult>
  /** 会话被清除/切换后必须丢掉缓存的 UID，避免下一轮用旧身份读任务点。 */
  resetSessionState?: () => void
  cancel?: () => void
  onProgress?: (event: SyncProgressEvent) => void
}

export interface TaskDetailResult {
  detail: ReturnType<typeof parseHomeworkDetail>
  finalUrl: string
  body: string
  checkedAt: string
  submissionClosed?: boolean | undefined
}

/** 课程页的签名三元组（`stucoursemiddle` 落点页里的隐藏 input）；`t` 缺失时为 null。 */
export interface CoursePageTokens {
  enc: string
  openc: string
  t: string | null
}

/** 单次 pull / pullCourse 的局部上下文；方法返回后即释放，绝不跨调用泄漏状态。 */
export interface PullContext {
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

export interface CourseTasksResult {
  tasks: ChaoxingTaskRecord[]
  errors: string[]
  warnings: string[]
}

/** 单门课的一个“可独立结算”阶段产物（章节 / 资料）。 */
export interface CourseStageResult<T> {
  value: T | null
  warnings: string[]
}

/** 单门课在流式管道里的完整结算结果，按课程顺序汇总后得到确定性的 pull 结果。 */
export interface CoursePipelineResult {
  tasks: ChaoxingTaskRecord[]
  taskErrors: string[]
  taskWarnings: string[]
  chapters: ChaoxingCourseChapters | null
  chapterWarnings: string[]
  materials: ChaoxingMaterialsGroup | null
  materialWarnings: string[]
}

export type ChaptersHttpResult =
  | { readonly kind: 'chapters'; readonly list: ChaoxingChapterList }
  | { readonly kind: 'empty' }
  | { readonly kind: 'none' }

export type RootMaterialsHttpResult =
  | {
      readonly kind: 'items'
      readonly items: ChaoxingMaterialRecord[]
      readonly paginated: boolean
    }
  | { readonly kind: 'empty' }
  | { readonly kind: 'none' }

export interface RunState {
  /** 单次运行的独立取消控制器。 */
  readonly controller: AbortController
  /** 调用方传入的外部取消信号（只做单向转发）。 */
  readonly externalSignal: AbortSignal | null
  /** 解绑转发监听；运行结束必须调用。 */
  readonly dispose: () => void
}
