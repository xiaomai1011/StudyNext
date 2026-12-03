/**
 * 学习通「Cookie 只读」协议层共享类型定义。
 *
 * 仅包含纯 TypeScript 类型，不依赖任何运行时模块，避免子模块循环引用。
 */

// ---------------------------------------------------------------------------
// 传输与客户端抽象
// ---------------------------------------------------------------------------

export interface ChaoxingCookieHttpResponse {
  ok: boolean
  status: number
  url: string
  body: string
}

export interface ChaoxingCookieRequestOptions {
  accept?: string
  referer?: string
  signal?: AbortSignal
}

/**
 * 与 `SessionHttpClient` / `PortalSessionHttpClient` 结构兼容的极简传输。
 * 协调者只需包一层：
 *   get: (url, options) => client.request({ url, method: 'GET', ... })
 *   postForm: (url, form, options) => client.request({ url, method: 'POST', form, ... })
 */
export interface ChaoxingCookieTransport {
  get(url: string, options?: ChaoxingCookieRequestOptions): Promise<ChaoxingCookieHttpResponse>
  postForm?(
    url: string,
    form: Record<string, string>,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse>
}

export interface ChaoxingCookieResult<T> {
  /** 请求成功且解析器识别出结构。 */
  ok: boolean
  status: number | null
  url: string | null
  value: T | null
  warnings: string[]
}

export interface ChaoxingCookieCallOptions {
  signal?: AbortSignal
  referer?: string
}

export interface ChaoxingCookieApiClientOptions {
  /** 相邻请求的最小间隔，默认 200ms，避免触发平台频控。 */
  requestGapMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface ChaoxingCourseScope {
  courseId: string
  clazzId: string
  cpi?: string | null
  courseName?: string | null
}

export interface ChaoxingCourseMessageOptions {
  limit?: number
  offset?: number
  signal?: AbortSignal
}

// ---------------------------------------------------------------------------
// 章节与任务点状态
// ---------------------------------------------------------------------------

export interface NodeJobStatusQuery {
  nodes: readonly string[]
  cpi: string
  userId: string
  clazzId: string
  courseId: string
}

export interface ChaoxingNodeJobStatus {
  unfinishedCount: number
  totalCount: number | null
  completed: boolean
}

// ---------------------------------------------------------------------------
// Ananas 文档 / PDF 直链
// ---------------------------------------------------------------------------

export type AnanasPdfStatusKind = 'success' | 'converting' | 'failed' | 'unknown'

export interface AnanasPdfStatus {
  objectId: string
  filename: string | null
  status: AnanasPdfStatusKind
  pdfUrl: string | null
  downloadUrl: string | null
  pageCount: number | null
  sizeBytes: number | null
}

// ---------------------------------------------------------------------------
// 成绩构成 / 学习统计总览
// ---------------------------------------------------------------------------

export interface CourseScoreWeight {
  key: string
  label: string
  weightPercent: number | null
  earnedScore: number | null
  fullScore: number | null
  detail: string | null
}

export interface CourseScoreWeightsPayload {
  weights: CourseScoreWeight[]
  overallScore: number | null
  maxScore: number | null
}

export interface CourseScoreDetail {
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
}

/**
 * PC 学习数据（`stat2-ans.chaoxing.com`）里与成绩无关、但与学习行为有关的统计。
 * 每个字段都允许为 null：平台没返回就是未知，绝不用 0 冒充真实数据。
 */
export interface CourseStudySummary {
  attendanceCount: number | null
  absenceCount: number | null
  totalSignCount: number | null
  attendanceRate: number | null
  homeworkDone: number | null
  homeworkTotal: number | null
  homeworkAvgScore: number | null
  jobDone: number | null
  jobTotal: number | null
  jobRank: number | null
  studentCount: number | null
}

export interface CourseScoreOverview {
  courseKey: string
  availability: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
  weights: CourseScoreWeight[]
  warnings: string[]
  /** 教师明确关闭成绩展示（showScore === false）时保留该决定，防止回退路径误展示总评。 */
  scoreHidden?: boolean
  /** PC 学习数据统计；未获取时为 null/缺省，绝不用 0 冒充。 */
  studySummary?: CourseStudySummary | null
}

export interface CourseScoreOverviewInput {
  courseKey: string
  checkedAt: string
  weights?: CourseScoreWeightsPayload | null
  detail?: CourseScoreDetail | null
  selfDetail?: CourseScoreWeightsPayload | null
  studySummary?: CourseStudySummary | null
  warnings?: readonly string[]
}

// ---------------------------------------------------------------------------
// 学期 / 任务探针 / 移动 H5 列表
// ---------------------------------------------------------------------------

export interface ChaoxingSemesterRecord {
  id: string
  name: string
  current: boolean
}

export interface ChaoxingTaskStatus {
  pendingWorkCount: number | null
  pendingExamCount: number | null
}

export interface ChaoxingMobileWorkRecord {
  externalId: string
  title: string
  courseName: string | null
  statusText: string | null
  dueAt: string | null
  score: string | null
  fullScore: string | null
  sourceUrl: string | null
}

// ---------------------------------------------------------------------------
// 内部辅助类型
// ---------------------------------------------------------------------------

export type UnknownRecord = Record<string, unknown>
