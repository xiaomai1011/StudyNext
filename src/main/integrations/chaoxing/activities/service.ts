import type { CourseActivityRepository } from './repository'
import type { ChaoxingActivityClient } from './client'
import { CourseActivityRequestError, toActivityRequestError } from './client'
import type {
  CourseActivity,
  CourseActivityCourse,
  CourseActivityCourseResult,
  CourseActivityDraft,
  CourseActivityErrorInfo,
  CourseActivityHealthSummary,
  CourseActivityQuery,
  CourseActivityRefreshResult,
  CourseActivityScan,
  CourseActivityHistorySummary
} from './types'
import {
  parseActivityDetailPayload,
  parseActivityListPayload,
  parseAttendanceHistoryPayload
} from './parser'

export interface ChaoxingActivityServiceOptions {
  /** 每门课程最多读取多少个签到类活动详情，默认 20，避免触发平台频控。 */
  detailLimitPerCourse?: number
  /** 'all' 读取所有签到候选详情；'active' 只读取进行中/状态未知的活动。默认 active。 */
  detailMode?: 'all' | 'active'
  /** 是否默认读取个人签到历史。默认 false，由调用方显式传入 puid。 */
  includeHistory?: boolean
  /** 测试/调度注入的时钟。 */
  now?: () => Date
}

export interface RefreshCourseOptions {
  signal?: AbortSignal
  includeHistory?: boolean
  puid?: string | null
  detailMode?: 'all' | 'active'
  detailLimitPerCourse?: number
}

export interface RefreshAllOptions extends RefreshCourseOptions {
  detailLimitPerCourse?: number
  /** 多课程刷新时是否跳过已忽略课程，默认 true；显式 refreshCourse 仍会读取。 */
  skipIgnored?: boolean
}

function nowIso(now: () => Date): string {
  return now().toISOString()
}

function mergeHistoryRecord(
  live: CourseActivityDraft,
  history: CourseActivityDraft
): CourseActivityDraft {
  const completed = history.participation === 'completed'
  return {
    ...live,
    title: live.title === '未命名活动' ? history.title : live.title,
    participation: completed ? 'completed' : live.participation,
    participationLabel: completed
      ? (history.participationLabel ?? live.participationLabel ?? '已签到')
      : live.participationLabel,
    completedAt: completed ? (history.completedAt ?? live.completedAt) : live.completedAt,
    startAt: live.startAt ?? history.startAt,
    endAt: live.endAt ?? history.endAt,
    kind: live.kind === 'unknown' ? history.kind : live.kind,
    requirements:
      live.requirements.length > 0 && !live.requirements.includes('unknown')
        ? live.requirements
        : history.requirements
  }
}

/**
 * 课程活动只读服务。所有平台访问都是 GET；不包含任何签到、抢答、提交、完成活动的方法。
 * 解析失败/频控/登录失效会保留在每门课的结果中，不会用旧数据伪装成功。
 */
export class ChaoxingActivityService {
  private readonly detailLimitPerCourse: number
  private readonly detailMode: 'all' | 'active'
  private readonly includeHistoryByDefault: boolean
  private readonly now: () => Date

  constructor(
    private readonly client: ChaoxingActivityClient,
    private readonly repository: CourseActivityRepository,
    options: ChaoxingActivityServiceOptions = {}
  ) {
    this.detailLimitPerCourse = Math.min(Math.max(options.detailLimitPerCourse ?? 20, 0), 50)
    this.detailMode = options.detailMode ?? 'active'
    this.includeHistoryByDefault = options.includeHistory ?? false
    this.now = options.now ?? (() => new Date())
  }

  async refreshCourse(
    course: CourseActivityCourse,
    options: RefreshCourseOptions = {}
  ): Promise<CourseActivityCourseResult> {
    const checkedAt = nowIso(this.now)
    const warnings: string[] = []
    const detailMode = options.detailMode ?? this.detailMode
    const detailLimit = Math.min(
      Math.max(options.detailLimitPerCourse ?? this.detailLimitPerCourse, 0),
      50
    )
    try {
      const listPayload = await this.client.fetchActivityList(course, options.signal)
      const list = parseActivityListPayload(listPayload, course, { now: this.now() })
      if (list.skipped > 0) {
        warnings.push(`活动列表有 ${list.skipped} 条记录缺少有效活动 ID，已跳过。`)
      }

      const detailed: CourseActivityDraft[] = []
      let detailCount = 0
      for (const candidate of list.activities) {
        const isSignInCandidate =
          candidate.platformType === 2 ||
          candidate.platformType === 74 ||
          candidate.platformType === null
        const shouldReadDetail =
          isSignInCandidate &&
          detailCount < detailLimit &&
          (detailMode === 'all' || candidate.status === 'active' || candidate.status === 'unknown')
        if (!shouldReadDetail) {
          detailed.push(candidate)
          continue
        }
        detailCount += 1
        try {
          const detailPayload = await this.client.fetchActivityDetail(
            candidate.activeId,
            options.signal
          )
          detailed.push(
            parseActivityDetailPayload(detailPayload, candidate, course, { now: this.now() })
          )
        } catch (error) {
          const requestError = toActivityRequestError(error)
          if (
            requestError.code === 'CANCELLED' ||
            requestError.code === 'EXPIRED' ||
            requestError.code === 'NOT_LOGGED_IN' ||
            requestError.code === 'BLOCKED' ||
            requestError.code === 'RATE_LIMITED'
          ) {
            throw requestError
          }
          warnings.push(`活动 ${candidate.activeId} 详情读取失败：${requestError.message}`)
          detailed.push(candidate)
        }
      }

      const includeHistory = options.includeHistory ?? this.includeHistoryByDefault
      if (includeHistory) {
        if (!options.puid) {
          warnings.push('未提供平台用户 ID，无法读取个人签到历史。')
        } else {
          try {
            const history = await this.readHistoryForCourse(course, options.puid, options.signal)
            if (!history.available) {
              if (history.message) warnings.push(history.message)
            } else {
              if (history.message) warnings.push(history.message)
              const liveByActiveId = new Map(detailed.map((item) => [item.activeId, item]))
              for (const record of history.records) {
                const live = liveByActiveId.get(record.activeId)
                if (live) {
                  liveByActiveId.set(record.activeId, mergeHistoryRecord(live, record))
                } else {
                  liveByActiveId.set(record.activeId, record)
                }
              }
              detailed.length = 0
              detailed.push(...liveByActiveId.values())
            }
          } catch (error) {
            const requestError = toActivityRequestError(error)
            if (requestError.code === 'CANCELLED') throw requestError
            warnings.push(`个人签到历史读取失败：${requestError.message}`)
          }
        }
      }

      options.signal?.throwIfAborted()
      this.repository.upsertMany(detailed, checkedAt)
      const activities = this.repository.list({ courseKey: course.courseKey, limit: 1000 })
      const status = warnings.length > 0 ? 'partial' : 'ok'
      this.repository.recordScan({
        courseKey: course.courseKey,
        courseName: course.courseName,
        status,
        checkedAt,
        message: warnings.length > 0 ? warnings.join('；').slice(0, 500) : null,
        activityCount: activities.length
      })
      return {
        courseKey: course.courseKey,
        courseName: course.courseName,
        status,
        checkedAt,
        activities,
        warnings,
        error: null
      }
    } catch (error) {
      const requestError = options.signal?.aborted
        ? new CourseActivityRequestError('CANCELLED', '操作已取消。')
        : toActivityRequestError(error)
      const errorInfo: CourseActivityErrorInfo = {
        courseKey: course.courseKey,
        code: requestError.code,
        message: requestError.message
      }
      if (requestError.code !== 'CANCELLED') {
        this.repository.recordScan({
          courseKey: course.courseKey,
          courseName: course.courseName,
          status: 'unavailable',
          checkedAt,
          message: requestError.message.slice(0, 500),
          activityCount: this.repository.countByCourse(course.courseKey)
        })
      }
      return {
        courseKey: course.courseKey,
        courseName: course.courseName,
        status: 'unavailable',
        checkedAt,
        activities: [],
        warnings,
        error: errorInfo
      }
    }
  }

  async refreshCourses(
    courses: CourseActivityCourse[],
    options: RefreshAllOptions = {}
  ): Promise<CourseActivityRefreshResult> {
    const checkedAt = nowIso(this.now)
    const skipIgnored = options.skipIgnored ?? true
    const ignoredKeys = skipIgnored
      ? new Set(this.repository.listIgnoredCourseKeys())
      : new Set<string>()
    const unique = new Map<string, CourseActivityCourse>()
    for (const course of courses) {
      if (ignoredKeys.has(course.courseKey)) continue
      if (!unique.has(course.courseKey)) unique.set(course.courseKey, course)
    }
    const results: CourseActivityCourseResult[] = []
    const errors: CourseActivityErrorInfo[] = []
    const warnings: string[] = []
    for (const course of unique.values()) {
      const result = await this.refreshCourse(course, {
        ...options,
        ...(options.detailLimitPerCourse !== undefined
          ? { detailLimitPerCourse: options.detailLimitPerCourse }
          : {})
      })
      results.push(result)
      if (result.error) errors.push(result.error)
      for (const warning of result.warnings) warnings.push(`${course.courseKey}: ${warning}`)
      if (result.error?.code === 'CANCELLED') break
    }
    const byExternalId = new Map<string, CourseActivity>()
    for (const result of results) {
      for (const activity of result.activities) byExternalId.set(activity.externalId, activity)
    }
    const activities = [...byExternalId.values()].sort((a, b) => {
      const aTime = a.startAt ? Date.parse(a.startAt) : 0
      const bTime = b.startAt ? Date.parse(b.startAt) : 0
      return bTime - aTime
    })
    return {
      checkedAt,
      results,
      activities,
      errors,
      warnings,
      stats: {
        courses: results.length,
        activities: activities.length,
        active: activities.filter((activity) => activity.status === 'active').length,
        scheduled: activities.filter((activity) => activity.status === 'scheduled').length,
        ended: activities.filter((activity) => activity.status === 'ended').length,
        completed: activities.filter((activity) => activity.participation === 'completed').length
      }
    }
  }

  async readHistoryForCourse(
    course: CourseActivityCourse,
    puid: string,
    signal?: AbortSignal
  ): Promise<CourseActivityHistorySummary> {
    const payload = await this.client.fetchAttendanceHistory(course, puid, signal)
    return parseAttendanceHistoryPayload(payload, course)
  }

  /**
   * 读取并持久化个人签到历史。只写入平台返回的可核验记录，不删除列表读取到的活动。
   * 平台未返回可核验数据时保持 available=false，调用方必须展示为“未验证/不可用”。
   */
  async syncHistory(
    course: CourseActivityCourse,
    puid: string,
    signal?: AbortSignal
  ): Promise<CourseActivityHistorySummary> {
    const summary = await this.readHistoryForCourse(course, puid, signal)
    if (summary.available && summary.records.length > 0) {
      this.repository.upsertMany(summary.records, nowIso(this.now))
    }
    return summary
  }

  getActivities(query: CourseActivityQuery = {}): CourseActivity[] {
    return this.repository.list(query)
  }

  getScan(courseKey: string): CourseActivityScan | null {
    return this.repository.getScan(courseKey)
  }

  listScans(): CourseActivityScan[] {
    return this.repository.listScans()
  }

  /**
   * 多课程刷新别名。支持 skipIgnored（默认 true），已忽略课程不会被请求平台，
   * 避免后台定时刷新继续触发不必要的课堂活动提醒。
   */
  async refreshAll(
    courses: CourseActivityCourse[],
    options: RefreshAllOptions = {}
  ): Promise<CourseActivityRefreshResult> {
    return this.refreshCourses(courses, options)
  }

  getScanHealth(courseKeys?: readonly string[]): CourseActivityHealthSummary {
    return this.repository.getScanHealth(courseKeys)
  }

  getIgnoredCourseKeys(): string[] {
    return this.repository.listIgnoredCourseKeys()
  }

  setCourseIgnored(courseKey: string, ignored: boolean): string[] {
    return this.repository.setCourseIgnored(courseKey, ignored)
  }

  isCourseIgnored(courseKey: string): boolean {
    return this.repository.isCourseIgnored(courseKey)
  }

  summary(courseKey: string): {
    total: number
    active: number
    scheduled: number
    completed: number
    scan: CourseActivityScan | null
  } {
    const activities = this.repository.list({ courseKey, limit: 1000 })
    return {
      total: activities.length,
      active: activities.filter((activity) => activity.status === 'active').length,
      scheduled: activities.filter((activity) => activity.status === 'scheduled').length,
      completed: activities.filter((activity) => activity.participation === 'completed').length,
      scan: this.repository.getScan(courseKey)
    }
  }
}
