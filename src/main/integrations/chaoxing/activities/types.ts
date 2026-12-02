/**
 * 学习通课程活动（只读）领域模型。
 *
 * 本模块只读取课表中已有的签到/课堂活动摘要，不调用任何签到、抢答或提交接口。
 * 所有平台字段先归一化到本地模型，UI/产品层不得直接依赖学习通原始字段。
 */

/** 活动类型。普通签到、拍照签到及二维码/手势/位置/签到码均只做描述，不触发签到。 */
export type CourseActivityKind =
  | 'ordinary'
  | 'photo'
  | 'qr'
  | 'gesture'
  | 'position'
  | 'code'
  | 'other'
  | 'unknown'

/** 活动时间状态。unknown 表示平台返回字段不足以判断，禁止猜测。 */
export type CourseActivityStatus = 'scheduled' | 'active' | 'ended' | 'unknown'

/** 参与状态。只有平台明确返回记录时才标记 completed，其余一律 unknown。 */
export type CourseActivityParticipation = 'completed' | 'not_completed' | 'unknown'

/** 平台要求。用于产品提示用户前往官方页面完成，不用于自动执行。 */
export type CourseActivityRequirement = 'photo' | 'location' | 'face' | 'qr' | 'code' | 'unknown'

/** 课程引用。courseKey 使用与 Course.externalId 相同的 `courseId:clazzId`。 */
export interface CourseActivityCourse {
  courseKey: string
  courseId: string
  clazzId: string
  courseName: string | null
  entryUrl: string | null
}

/** 解析器产出的活动草稿，尚无本地首次/最近观察时间。 */
export interface CourseActivityDraft {
  externalId: string
  courseKey: string
  courseId: string
  clazzId: string
  courseName: string | null
  activeId: string
  title: string
  kind: CourseActivityKind
  status: CourseActivityStatus
  participation: CourseActivityParticipation
  participationLabel: string | null
  requirements: CourseActivityRequirement[]
  startAt: string | null
  endAt: string | null
  completedAt: string | null
  sourceUrl: string
  source: 'chaoxing'
  platformType: number | null
  platformOtherId: number | null
}

/** 持久化后的活动记录。 */
export interface CourseActivity extends CourseActivityDraft {
  id: string
  firstSeenAt: string
  lastSeenAt: string
  updatedAt: string
}

/** 单门课程的扫描结果。 */
export interface CourseActivityCourseResult {
  courseKey: string
  courseName: string | null
  status: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  activities: CourseActivity[]
  warnings: string[]
  error: CourseActivityErrorInfo | null
}

/** 多门课程汇总扫描结果。 */
export interface CourseActivityRefreshResult {
  checkedAt: string
  results: CourseActivityCourseResult[]
  activities: CourseActivity[]
  errors: CourseActivityErrorInfo[]
  warnings: string[]
  stats: {
    courses: number
    activities: number
    active: number
    scheduled: number
    ended: number
    completed: number
  }
}

export interface CourseActivityErrorInfo {
  courseKey: string
  code: CourseActivityErrorCode
  message: string
}

export type CourseActivityErrorCode =
  | 'NOT_LOGGED_IN'
  | 'EXPIRED'
  | 'BLOCKED'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'PARSE'
  | 'UNEXPECTED'
  | 'CANCELLED'

/** 某个课程最近一次扫描的持久化摘要。 */
export interface CourseActivityScan {
  courseKey: string
  courseName: string | null
  status: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  message: string | null
  activityCount: number
}

export interface CourseActivityQuery {
  courseKey?: string
  status?: CourseActivityStatus
  participation?: CourseActivityParticipation
  /** 是否排除已忽略课程。课程详情页可传 false 仍然查看并恢复提醒。 */
  excludeIgnored?: boolean
  limit?: number
  offset?: number
}

/**
 * 课程活动扫描健康度汇总。只描述“读取到了什么”，不推断签到结果。
 * 未扫描过或读取失败的课程计为 unavailable，避免把失败误判为“没有签到”。
 */
export interface CourseActivityHealthSummary {
  /** 本次统计涉及的课程总数（含从未扫描过的课程）。 */
  totalScannedCourses: number
  okCourses: number
  partialCourses: number
  unavailableCourses: number
  hasIncompleteScans: boolean
  latestCheckedAt: string | null
  incompleteCourseKeys: string[]
  warnings: string[]
}

export interface CourseActivityHistorySummary {
  available: boolean
  complete: boolean
  total: number | null
  returned: number
  message: string | null
  records: CourseActivityDraft[]
}

/** 活动类型的中文展示文案；UI 可直接复用，避免各页面重复翻译。 */
export const COURSE_ACTIVITY_KIND_LABELS: Record<CourseActivityKind, string> = {
  ordinary: '普通签到',
  photo: '拍照签到',
  qr: '二维码签到',
  gesture: '手势签到',
  position: '位置签到',
  code: '签到码签到',
  other: '其他活动',
  unknown: '未知活动'
}

export const COURSE_ACTIVITY_STATUS_LABELS: Record<CourseActivityStatus, string> = {
  scheduled: '未开始',
  active: '进行中',
  ended: '已结束',
  unknown: '状态未知'
}

export const COURSE_ACTIVITY_PARTICIPATION_LABELS: Record<CourseActivityParticipation, string> = {
  completed: '已完成',
  not_completed: '未完成',
  unknown: '未知'
}

export const COURSE_ACTIVITY_REQUIREMENT_LABELS: Record<CourseActivityRequirement, string> = {
  photo: '拍照',
  location: '定位',
  face: '人脸识别',
  qr: '二维码',
  code: '签到码',
  unknown: '未知要求'
}
