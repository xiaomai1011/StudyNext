import { useMemo, type JSX } from 'react'
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw
} from 'lucide-react'
import { formatDateTime, formatTime, relativeTime } from '../lib/format'
import { Badge, Button, EmptyState } from '../ui/primitives'
import type {
  CourseActivityHealth,
  CourseActivityItem,
  CourseActivityScanItem
} from './CourseActivitiesPanel'
import '../ui/activities.css'

export type {
  CourseActivityHealth,
  CourseActivityItem,
  CourseActivityScanItem
} from './CourseActivitiesPanel'

export interface TodayActivitiesCardProps {
  activities: readonly CourseActivityItem[]
  scans?: readonly CourseActivityScanItem[] | undefined
  health?: CourseActivityHealth | null | undefined
  ignoredCourseKeys?: readonly string[] | undefined
  loading?: boolean | undefined
  readOnly?: boolean | undefined
  error?: string | null | undefined
  lastCheckedAt?: string | null | undefined
  /** 最多展示几条进行中/未开始活动，默认 4，范围 1–8。 */
  limit?: number | undefined
  /** 测试注入的当前时间。 */
  now?: Date | string | undefined
  onRefresh?: (() => void | Promise<void>) | undefined
  onOpenCourse?: ((courseKey: string) => void) | undefined
  onOpenActivity?: ((activity: CourseActivityItem) => void) | undefined
  onOpenOfficialUrl?: ((activity: CourseActivityItem) => void) | undefined
  onOpenAll?: ((courseKey: string) => void) | undefined
}

const STATUS_ORDER: Record<CourseActivityItem['status'], number> = {
  active: 0,
  scheduled: 1,
  unknown: 2,
  ended: 3
}

function activityKey(activity: CourseActivityItem): string {
  return (
    activity.externalId ??
    activity.id ??
    `${activity.courseKey}:${activity.activeId ?? activity.title}:${activity.startAt ?? ''}`
  )
}

function sameLocalDay(a: string, b: string): boolean {
  const left = new Date(a)
  const right = new Date(b)
  if (!Number.isFinite(left.getTime()) || !Number.isFinite(right.getTime())) return false
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

function formatCardWindow(activity: CourseActivityItem): string {
  if (!activity.startAt) return '时间待确认'
  if (!activity.endAt) return formatDateTime(activity.startAt)
  return sameLocalDay(activity.startAt, activity.endAt)
    ? `${formatTime(activity.startAt)} – ${formatTime(activity.endAt)}`
    : `${formatDateTime(activity.startAt)} – ${formatDateTime(activity.endAt)}`
}

function compareActivities(a: CourseActivityItem, b: CourseActivityItem): number {
  const statusDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
  if (statusDiff !== 0) return statusDiff
  const aTime = a.startAt ? Date.parse(a.startAt) : Number.NaN
  const bTime = b.startAt ? Date.parse(b.startAt) : Number.NaN
  const aValid = Number.isFinite(aTime)
  const bValid = Number.isFinite(bTime)
  if (aValid && bValid) return aTime - bTime
  if (aValid) return -1
  if (bValid) return 1
  return a.title.localeCompare(b.title, 'zh-CN')
}

function participationTone(
  participation: CourseActivityItem['participation']
): 'success' | 'warning' | 'neutral' {
  if (participation === 'completed') return 'success'
  if (participation === 'not_completed') return 'warning'
  return 'neutral'
}

function participationText(participation: CourseActivityItem['participation']): string {
  if (participation === 'completed') return '已完成'
  if (participation === 'not_completed') return '未完成'
  return '待确认'
}

function statusText(status: CourseActivityItem['status']): string {
  if (status === 'active') return '进行中'
  if (status === 'scheduled') return '未开始'
  if (status === 'ended') return '已结束'
  return '状态未知'
}

export function TodayActivitiesCard({
  activities,
  scans = [],
  health = null,
  ignoredCourseKeys = [],
  loading = false,
  readOnly = false,
  error = null,
  lastCheckedAt = null,
  limit = 4,
  now,
  onRefresh,
  onOpenCourse,
  onOpenActivity,
  onOpenOfficialUrl,
  onOpenAll
}: TodayActivitiesCardProps): JSX.Element {
  const nowMs = useMemo(() => {
    if (!now) return Date.now()
    const value = typeof now === 'string' ? Date.parse(now) : now.getTime()
    return Number.isFinite(value) ? value : Date.now()
  }, [now])

  const ignored = useMemo(() => new Set(ignoredCourseKeys), [ignoredCourseKeys])

  const relevant = useMemo(
    () =>
      activities.filter((activity) => {
        if (ignored.has(activity.courseKey)) return false
        if (activity.status === 'active' || activity.status === 'scheduled') return true
        if (activity.status === 'unknown') {
          const start = activity.startAt ? Date.parse(activity.startAt) : Number.NaN
          return Number.isFinite(start) && start >= nowMs - 6 * 60 * 60 * 1000
        }
        return false
      }),
    [activities, ignored, nowMs]
  )

  const visible = useMemo(() => {
    const max = Math.min(Math.max(limit, 1), 8)
    return [...relevant].sort(compareActivities).slice(0, max)
  }, [limit, relevant])

  const totalRelevant = relevant.length

  const incompleteKeys = useMemo(() => {
    const keys = health
      ? health.incompleteCourseKeys
      : scans.filter((scan) => scan.status !== 'ok').map((scan) => scan.courseKey)
    return keys.filter((key) => !ignored.has(key))
  }, [health, ignored, scans])

  const effectiveLastCheckedAt = useMemo(() => {
    if (lastCheckedAt) return lastCheckedAt
    if (health?.latestCheckedAt) return health.latestCheckedAt
    let latest: string | null = null
    for (const scan of scans) {
      if (!latest || Date.parse(scan.checkedAt) > Date.parse(latest)) latest = scan.checkedAt
    }
    return latest
  }, [health, lastCheckedAt, scans])

  const allCourseKey = visible[0]?.courseKey ?? incompleteKeys[0] ?? activities[0]?.courseKey
  const openAll = onOpenAll && allCourseKey ? () => onOpenAll(allCourseKey) : undefined
  const activeCount = relevant.filter((activity) => activity.status === 'active').length

  return (
    <section
      className={activeCount > 0 ? 'act-card has-live' : 'act-card'}
      aria-label="今日课堂活动（只读）"
      aria-busy={loading}
    >
      <header className="act-card-head">
        <div className="act-card-heading">
          <h2>课堂活动</h2>
          <span className="act-readonly is-compact">{readOnly ? '只读工作区' : '只读监测'}</span>
          {activeCount > 0 ? (
            <span className="act-card-live">
              <span className="act-dot is-active" aria-hidden="true" />
              {activeCount} 项进行中
            </span>
          ) : null}
        </div>
        <div className="act-card-head-actions">
          {openAll ? (
            <Button variant="ghost" size="sm" className="act-card-all" onClick={openAll}>
              查看全部
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="act-card-refresh"
            onClick={() => {
              void onRefresh?.()
            }}
            disabled={!onRefresh || loading || readOnly}
            title={
              readOnly
                ? '只读工作区不能写入活动扫描结果'
                : onRefresh
                  ? '重新读取课堂活动（只读）'
                  : '当前未接入课堂活动刷新'
            }
            aria-label="重新读取课堂活动"
          >
            {loading ? (
              <Loader2 size={12} className="act-spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={12} aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {error ? (
        <div className="act-card-strip is-danger" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{error}</span>
        </div>
      ) : null}

      {incompleteKeys.length > 0 ? (
        <div className="act-card-strip is-warning" role="status">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{incompleteKeys.length} 门课程扫描不完整，活动可能有缺失</span>
          <span className="act-card-strip-note">读取失败不代表没有签到</span>
          {onRefresh ? (
            <button
              type="button"
              className="act-card-strip-action"
              onClick={() => {
                void onRefresh()
              }}
              disabled={loading || readOnly}
            >
              重新读取
            </button>
          ) : null}
        </div>
      ) : null}

      {loading && visible.length === 0 ? (
        <div className="act-card-loading" role="status" aria-live="polite">
          <Loader2 size={13} className="act-spin" aria-hidden="true" />
          正在读取课堂活动…
        </div>
      ) : visible.length === 0 ? (
        <EmptyState
          compact
          className="act-card-empty"
          icon={<CalendarClock size={16} aria-hidden="true" />}
          title="暂无进行中的课堂活动"
          description="只读监测不会自动签到；已忽略课程和已结束活动不会出现在这里。"
          action={
            onRefresh ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void onRefresh()
                }}
                disabled={loading || readOnly}
                title={readOnly ? '只读工作区不能写入活动扫描结果' : undefined}
              >
                <RefreshCw size={12} aria-hidden="true" />
                重新读取
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="act-card-list">
          {visible.map((activity) => (
            <li className="act-card-row" key={activityKey(activity)}>
              <span className={`act-dot is-${activity.status}`} aria-hidden="true" />
              <div className="act-card-main">
                <div className="act-card-title-line">
                  {onOpenActivity ? (
                    <button
                      type="button"
                      className="act-card-title-btn"
                      onClick={() => onOpenActivity(activity)}
                      title={`在课程页定位活动：${activity.title}`}
                    >
                      {activity.title}
                    </button>
                  ) : (
                    <span className="act-card-title">{activity.title}</span>
                  )}
                  {activity.status === 'active' ? (
                    <span className="act-status is-active">{statusText(activity.status)}</span>
                  ) : null}
                  {activity.participation !== 'unknown' ? (
                    <Badge
                      tone={participationTone(activity.participation)}
                      className={`act-part is-${activity.participation}`}
                      title={activity.participationLabel ?? undefined}
                    >
                      {participationText(activity.participation)}
                    </Badge>
                  ) : null}
                </div>
                <div className="act-card-meta">
                  {onOpenCourse ? (
                    <button
                      type="button"
                      className="act-course-link"
                      onClick={() => onOpenCourse(activity.courseKey)}
                      title={`打开课程：${activity.courseName ?? activity.courseKey}`}
                    >
                      {activity.courseName ?? activity.courseKey}
                    </button>
                  ) : (
                    <span className="act-course-name">
                      {activity.courseName ?? activity.courseKey}
                    </span>
                  )}
                  <span className="act-card-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="act-card-time">
                    <CalendarClock size={11} aria-hidden="true" />
                    {formatCardWindow(activity)}
                  </span>
                  {activity.participation === 'unknown' ? (
                    <span className="act-card-hint">参与状态待确认</span>
                  ) : null}
                </div>
              </div>
              {onOpenOfficialUrl ? (
                <button
                  type="button"
                  className="act-card-official"
                  onClick={() => onOpenOfficialUrl(activity)}
                  title="前往学习通官方页面查看并手动完成课堂互动"
                  aria-label={`前往官方页面：${activity.title}`}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {totalRelevant > visible.length ? (
        <button type="button" className="act-card-more" onClick={openAll} disabled={!openAll}>
          另有 {totalRelevant - visible.length} 项未显示
          {openAll ? ' · 查看全部' : ''}
        </button>
      ) : null}

      <footer className="act-card-foot">
        <span>
          <CheckCircle2 size={11} aria-hidden="true" />
          只读监测，不会自动签到
        </span>
        <span>
          {effectiveLastCheckedAt
            ? `最近读取：${relativeTime(effectiveLastCheckedAt)}`
            : '尚未读取'}
        </span>
      </footer>
    </section>
  )
}
