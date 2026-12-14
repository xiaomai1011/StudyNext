import { z } from 'zod'
import { activityCourseFromCourse } from '../../main/integrations/chaoxing/activities/course'
import type { BridgeFailure } from '../bridge-client'
import { courseRef, type SourceFilter } from '../records'
import {
  activityScanNeedsLogin,
  bridgeOffline,
  courseMatches,
  defineTool,
  LOGIN_REQUIRED,
  needsLogin,
  OFFLINE_REFRESH,
  reportActivityHealth,
  reportBridgeFailure,
  UNIPUS_LOGIN_REQUIRED,
  unmatched,
  type ToolContext
} from './context'
import { courseQuery, sourceFilter as source, text } from './schemas'

export const refreshDataTool = defineTool(
  'studynext_refresh_data',
  'Refresh either or both platforms, retry a course, refresh activities, or read both platforms’ sync status with scope status.',
  z.strictObject({
    scope: z.enum(['all', 'course', 'activities', 'status']).default('all'),
    courseId: text.optional(),
    courseQuery,
    force: z.boolean().default(false),
    source
  }),
  refreshData
)

async function syncStatus(context: ToolContext) {
  const { session, unipusSession } = context.sessions()
  const freshness = await context.freshness()
  const connection = await context.connection()
  const live = freshness.bridgeWorkspaceMatch && connection.connected ? connection.health : null
  const chaoxing = {
    ...session,
    authState: freshness.authState,
    lastSyncAt: freshness.lastSyncAt,
    lastCompleteSyncAt: freshness.lastCompleteSyncAt,
    lastOutcome: freshness.lastOutcome,
    syncInProgress: live?.syncInProgress ?? false
  }
  return {
    ...chaoxing,
    chaoxing,
    unipus: {
      ...unipusSession,
      ...freshness.unipus,
      syncInProgress: live?.unipus?.syncInProgress ?? false
    }
  }
}

export async function refreshData(
  args: {
    scope: 'all' | 'course' | 'activities' | 'status'
    courseId?: string | undefined
    courseQuery?: string | undefined
    force: boolean
    source: SourceFilter
  },
  context: ToolContext
) {
  if (args.scope === 'status') return syncStatus(context)
  const connection = await context.connection()
  if (!connection.connected) {
    context.warn(OFFLINE_REFRESH)
    return { ok: false, bridgeConnected: false, needsLogin: false, message: OFFLINE_REFRESH }
  }
  if (args.scope === 'activities' && args.source === 'unipus') {
    return {
      ok: false,
      bridgeConnected: true,
      needsLogin: false,
      message: '当前仅支持刷新学习通课堂活动。'
    }
  }
  let courseId: string | undefined
  let courseKey: string | undefined
  let platform = args.source
  if (
    args.scope === 'course' ||
    (args.scope === 'activities' && (args.courseId || args.courseQuery))
  ) {
    const candidates = courseMatches(context.snapshot(args.source), args.courseId, args.courseQuery)
    const course = candidates.length === 1 ? candidates[0] : undefined
    if (!course) {
      return {
        ok: false,
        bridgeConnected: true,
        needsLogin: false,
        ...unmatched(candidates.map(courseRef)),
        message: '请指定唯一的课程。'
      }
    }
    courseId = course.id
    platform = course.source === 'unipus' ? 'unipus' : 'chaoxing'
    if (args.scope === 'activities') {
      courseKey = activityCourseFromCourse(course)?.courseKey
      if (!courseKey)
        return {
          ok: false,
          bridgeConnected: true,
          needsLogin: false,
          message: '该课程没有可刷新的学习通活动。'
        }
    }
  }

  if (args.scope === 'activities') {
    const result = await context.live((client) =>
      client.refreshActivities(courseKey ? { courseKey } : {})
    )
    if (!result.ok) return failedRefresh(context, result)
    const { scans, health } = result.data
    const login =
      activityScanNeedsLogin(scans) ||
      connection.health.authState === 'expired' ||
      connection.health.authState === 'logged_out'
    reportActivityHealth(context, health)
    if (login) context.warn(LOGIN_REQUIRED)
    return {
      ok:
        !login &&
        (health.totalScannedCourses === 0 || health.okCourses + health.partialCourses > 0),
      bridgeConnected: true,
      needsLogin: login,
      message: login
        ? LOGIN_REQUIRED
        : health.hasIncompleteScans
          ? '部分课堂活动读取不完整，请查看扫描状态。'
          : '已刷新课堂活动。',
      health
    }
  }
  if (platform === 'unipus') {
    if (courseId) context.warn('U校园按平台刷新，本次会同步全部 U校园课程。')
    const unipus = await refreshUnipus(context, args.force)
    return { ...unipus, unipus }
  }
  const refreshChaoxing = async () => {
    const result = await context.live((client) =>
      client.refreshSync({ force: args.force, ...(courseId ? { courseId } : {}) })
    )
    if (!result.ok) return failedRefresh(context, result)
    const { ok, needsLogin, state, message, warnings, checkedAt } = result.data
    for (const warning of warnings ?? []) context.warn(warning)
    if (needsLogin) context.warn(LOGIN_REQUIRED)
    else if (!ok || state === 'partial') context.warn(message || '学习通刷新未完整完成。')
    return {
      ...result.data,
      ok: ok && !needsLogin,
      bridgeConnected: true,
      ...(courseId && ok && !needsLogin && checkedAt && (state === 'success' || state === 'partial')
        ? { courseRefreshedAt: checkedAt }
        : {}),
      message: needsLogin ? LOGIN_REQUIRED : message
    }
  }
  if (platform === 'chaoxing') return refreshChaoxing()

  const unipusHealth = connection.health.unipus
  const shouldRefreshUnipus =
    unipusHealth?.authState === 'authenticated' || unipusHealth?.accountBound
  const [chaoxing, unipus] = await Promise.all([
    refreshChaoxing(),
    shouldRefreshUnipus ? refreshUnipus(context, args.force) : null
  ])
  const ok = chaoxing.ok || unipus?.ok === true
  return {
    ...chaoxing,
    ok,
    bridgeConnected: chaoxing.bridgeConnected || unipus?.bridgeConnected === true,
    needsLogin: !ok && (chaoxing.needsLogin || unipus?.needsLogin === true),
    message: !chaoxing.ok && unipus?.ok ? unipus.message : chaoxing.message,
    chaoxing,
    unipus
  }
}

async function refreshUnipus(context: ToolContext, force: boolean) {
  const result = await context.live((client) => client.refreshUnipus({ force }))
  if (!result.ok) return failedRefresh(context, result)
  const { ok, needsLogin, syncState, message } = result.data
  if (needsLogin) context.warn(message || UNIPUS_LOGIN_REQUIRED)
  else if (!ok || syncState === 'partial') context.warn(message || 'U校园刷新未完整完成。')
  return { ...result.data, bridgeConnected: true }
}

function failedRefresh(context: ToolContext, error: BridgeFailure) {
  return {
    ok: false,
    bridgeConnected: !bridgeOffline(error),
    needsLogin: needsLogin(error),
    message: reportBridgeFailure(context, error),
    status: error.status,
    errorCode: error.errorCode
  }
}
