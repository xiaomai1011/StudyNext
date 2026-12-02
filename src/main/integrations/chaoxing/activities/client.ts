import { isPortalLoginUrl } from '@shared/portal-url'
import type { SessionHttpClient } from '../session-client'
import type { CourseActivityCourse, CourseActivityErrorCode } from './types'
import {
  assertActivityCourse,
  buildActivityDetailUrl,
  buildActivityListUrl,
  buildAttendanceHistoryUrl,
  CourseActivityPayloadError
} from './parser'

export class CourseActivityRequestError extends Error {
  constructor(
    readonly code: CourseActivityErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'CourseActivityRequestError'
  }
}

export interface ChaoxingActivityClientOptions {
  /** 相邻请求的最小间隔，默认 350ms，避免触发平台频控。 */
  requestGapMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const BLOCKED_PATTERN = /antispider|安全验证|验证码|操作过于频繁|访问过于频繁|请求过于频繁|9010/i
const DEFAULT_REFERER = 'https://mooc1.chaoxing.com/'

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/**
 * 只读活动客户端。仅接受 SessionHttpClient（由 Portal 的持久化分区提供 Cookie），
 * 不接触 Cookie、不拼接登录凭据，也不提供任何签到/提交方法。
 */
export class ChaoxingActivityClient {
  private readonly requestGapMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private lastRequestAt = 0

  constructor(
    private readonly session: SessionHttpClient,
    options: ChaoxingActivityClientOptions = {}
  ) {
    this.requestGapMs = Math.max(0, options.requestGapMs ?? 350)
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async fetchActivityList(course: CourseActivityCourse, signal?: AbortSignal): Promise<unknown> {
    this.validateCourse(course)
    const url = buildActivityListUrl(course, this.now())
    return this.requestJson(url, DEFAULT_REFERER, '活动列表', signal)
  }

  async fetchActivityDetail(activeId: string, signal?: AbortSignal): Promise<unknown> {
    if (!/^\d{1,20}$/.test(activeId)) {
      throw new CourseActivityRequestError('PARSE', '活动 ID 不是学习通数字 ID，已拒绝请求。')
    }
    return this.requestJson(buildActivityDetailUrl(activeId), DEFAULT_REFERER, '活动详情', signal)
  }

  async fetchAttendanceHistory(
    course: CourseActivityCourse,
    puid: string,
    signal?: AbortSignal
  ): Promise<unknown> {
    this.validateCourse(course)
    if (!/^\d{1,20}$/.test(puid)) {
      throw new CourseActivityRequestError('PARSE', '平台用户 ID 不是数字，已拒绝请求。')
    }
    return this.requestJson(
      buildAttendanceHistoryUrl(course, puid),
      DEFAULT_REFERER,
      '签到历史',
      signal
    )
  }

  private validateCourse(course: CourseActivityCourse): void {
    try {
      assertActivityCourse(course)
    } catch (error) {
      throw toActivityRequestError(error)
    }
  }

  private async requestJson(
    url: string,
    referer: string,
    label: string,
    signal: AbortSignal | undefined
  ): Promise<unknown> {
    await this.waitForGap()
    if (signal?.aborted) throw new CourseActivityRequestError('CANCELLED', '操作已取消。')

    let response: Awaited<ReturnType<SessionHttpClient['request']>>
    try {
      response = await this.session.request({
        url,
        method: 'GET',
        accept: 'application/json, text/plain, */*',
        referer,
        ...(signal ? { signal } : {})
      })
    } catch (error) {
      if (error instanceof CourseActivityRequestError) throw error
      if (signal?.aborted) throw new CourseActivityRequestError('CANCELLED', '操作已取消。')
      const message = error instanceof Error ? error.message : '网络请求失败。'
      throw new CourseActivityRequestError('NETWORK', `${label}请求失败：${message}`)
    }

    if (response.status === 401) {
      throw new CourseActivityRequestError('EXPIRED', '学习通登录状态已失效，请重新登录。')
    }
    if (response.status === 403) {
      throw new CourseActivityRequestError('BLOCKED', '学习通拒绝了请求，可能触发安全验证。')
    }
    if (response.status === 429) {
      throw new CourseActivityRequestError('RATE_LIMITED', '学习通请求过于频繁，请稍后再试。')
    }
    if (response.status >= 500) {
      throw new CourseActivityRequestError(
        'NETWORK',
        `${label}服务暂时不可用（HTTP ${response.status}）。`
      )
    }
    if (response.status >= 400) {
      throw new CourseActivityRequestError('UNEXPECTED', `${label}返回 HTTP ${response.status}。`)
    }
    if (isPortalLoginUrl(response.finalUrl)) {
      throw new CourseActivityRequestError('NOT_LOGGED_IN', '当前未登录学习通，请先登录。')
    }

    const body = response.body.trim()
    if (!body) throw new CourseActivityRequestError('UNEXPECTED', `${label}返回了空响应。`)
    if (body.startsWith('<')) {
      if (BLOCKED_PATTERN.test(body)) {
        if (/操作过于频繁|访问过于频繁|请求过于频繁/.test(body)) {
          throw new CourseActivityRequestError('RATE_LIMITED', '学习通请求过于频繁，请稍后再试。')
        }
        throw new CourseActivityRequestError('BLOCKED', '学习通返回了安全验证页面，已停止读取。')
      }
      if (/passport2\.chaoxing\.com\/login|用户登录|请先登录/i.test(body)) {
        throw new CourseActivityRequestError('NOT_LOGGED_IN', '当前未登录学习通，请先登录。')
      }
      throw new CourseActivityRequestError('UNEXPECTED', `${label}返回了网页而不是 JSON。`)
    }
    if (!body.startsWith('{') && !body.startsWith('[')) {
      if (BLOCKED_PATTERN.test(body)) {
        if (/操作过于频繁|访问过于频繁|请求过于频繁/.test(body)) {
          throw new CourseActivityRequestError('RATE_LIMITED', '学习通请求过于频繁，请稍后再试。')
        }
        throw new CourseActivityRequestError('BLOCKED', '学习通返回了安全验证提示，已停止读取。')
      }
      throw new CourseActivityRequestError('UNEXPECTED', `${label}返回了非 JSON 文本。`)
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      throw new CourseActivityRequestError('UNEXPECTED', `${label}返回的 JSON 无法解析。`)
    }
    const root = asRecord(parsed)
    if (!root) throw new CourseActivityRequestError('UNEXPECTED', `${label}返回结构不是对象。`)
    const resultCode = root.result
    const message = [root.msg, root.errorMsg, root.message].find(
      (value): value is string => typeof value === 'string' && value.trim().length > 0
    )
    if (resultCode === 0 && message && BLOCKED_PATTERN.test(message)) {
      if (/操作过于频繁|访问过于频繁|请求过于频繁/.test(message)) {
        throw new CourseActivityRequestError('RATE_LIMITED', '学习通请求过于频繁，请稍后再试。')
      }
      throw new CourseActivityRequestError('BLOCKED', '学习通返回了安全验证提示，已停止读取。')
    }
    if (root.data === null) {
      throw new CourseActivityRequestError('RATE_LIMITED', `${label}返回空数据，可能请求过于频繁。`)
    }
    return parsed
  }

  private async waitForGap(): Promise<void> {
    if (this.requestGapMs <= 0) return
    const elapsed = this.now() - this.lastRequestAt
    if (this.lastRequestAt > 0 && elapsed < this.requestGapMs) {
      await this.sleep(this.requestGapMs - elapsed)
    }
    this.lastRequestAt = this.now()
  }
}

export function toActivityRequestError(error: unknown): CourseActivityRequestError {
  if (error instanceof CourseActivityRequestError) return error
  if (error instanceof CourseActivityPayloadError) {
    return new CourseActivityRequestError(error.code, error.message)
  }
  if (error instanceof Error) return new CourseActivityRequestError('UNEXPECTED', error.message)
  return new CourseActivityRequestError('UNEXPECTED', '读取课程活动失败。')
}
