import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  AlertTriangle,
  Bell,
  BellOff,
  CalendarClock,
  Camera,
  CheckCircle2,
  ExternalLink,
  Eye,
  Inbox,
  KeyRound,
  Loader2,
  MapPin,
  QrCode,
  RefreshCw,
  ScanFace,
  ShieldCheck
} from 'lucide-react'
import { formatDateTime, formatTime, relativeTime } from '../lib/format'
import { Badge, Button, EmptyState } from '../ui/primitives'
import '../ui/activities.css'

/**
 * 只读课堂活动面板。
 *
 * 这些类型刻意与主进程的 CourseActivity / CourseActivityScan /
 * CourseActivityHealthSummary 保持结构兼容，协调者接入时可以直接把后端结果
 * 传进来，不需要额外映射。面板只展示数据，不提供任何签到/提交操作。
 */

export type CourseActivityKind =
  | 'ordinary'
  | 'photo'
  | 'qr'
  | 'gesture'
  | 'position'
  | 'code'
  | 'other'
  | 'unknown'

export type CourseActivityStatus = 'scheduled' | 'active' | 'ended' | 'unknown'

export type CourseActivityParticipation = 'completed' | 'not_completed' | 'unknown'

export type CourseActivityRequirement = 'photo' | 'location' | 'face' | 'qr' | 'code' | 'unknown'

export type CourseActivityScanStatus = 'ok' | 'partial' | 'unavailable'

export interface CourseActivityItem {
  id?: string | undefined
  externalId?: string | undefined
  activeId?: string | undefined
  courseKey: string
  courseName: string | null
  title: string
  kind: CourseActivityKind
  status: CourseActivityStatus
  participation: CourseActivityParticipation
  participationLabel?: string | null | undefined
  requirements: readonly CourseActivityRequirement[]
  startAt: string | null
  endAt: string | null
  completedAt?: string | null | undefined
  sourceUrl?: string | null | undefined
  lastSeenAt?: string | null | undefined
}

export interface CourseActivityScanItem {
  courseKey: string
  courseName: string | null
  status: CourseActivityScanStatus
  checkedAt: string
  message: string | null
  activityCount: number
}

export interface CourseActivityHealth {
  totalScannedCourses: number
  okCourses: number
  partialCourses: number
  unavailableCourses: number
  hasIncompleteScans: boolean
  latestCheckedAt: string | null
  incompleteCourseKeys: readonly string[]
  warnings: readonly string[]
}

export interface CourseActivitiesPanelProps {
  activities: readonly CourseActivityItem[]
  scans?: readonly CourseActivityScanItem[] | undefined
  health?: CourseActivityHealth | null | undefined
  ignoredCourseKeys?: readonly string[] | undefined
  loading?: boolean | undefined
  readOnly?: boolean | undefined
  selectedCourseKey?: string | null | undefined
  courseName?: string | null | undefined
  focusedActivityId?: string | null | undefined
  onConsumeFocusedActivity?: (() => void) | undefined
  error?: string | null | undefined
  lastCheckedAt?: string | null | undefined
  onRefresh?: (() => void | Promise<void>) | undefined
  onToggleCourseIgnored?:
    | ((courseKey: string, ignored: boolean) => void | Promise<void>)
    | undefined
  onOpenOfficialUrl?: ((activity: CourseActivityItem) => void) | undefined
  onOpenCourse?: ((courseKey: string) => void) | undefined
}

type StatusFilter = 'all' | CourseActivityStatus

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'active', label: '进行中' },
  { value: 'scheduled', label: '未开始' },
  { value: 'ended', label: '已结束' }
]

const REQUIREMENT_FILTERS: Array<{
  value: Exclude<CourseActivityRequirement, 'unknown'>
  label: string
  icon: JSX.Element
}> = [
  { value: 'photo', label: '拍照', icon: <Camera size={12} aria-hidden="true" /> },
  { value: 'location', label: '定位', icon: <MapPin size={12} aria-hidden="true" /> },
  { value: 'face', label: '人脸', icon: <ScanFace size={12} aria-hidden="true" /> },
  { value: 'qr', label: '二维码', icon: <QrCode size={12} aria-hidden="true" /> },
  { value: 'code', label: '签到码', icon: <KeyRound size={12} aria-hidden="true" /> }
]

const STATUS_LABELS: Record<CourseActivityStatus, string> = {
  scheduled: '未开始',
  active: '进行中',
  ended: '已结束',
  unknown: '状态未知'
}

const KIND_LABELS: Record<CourseActivityKind, string> = {
  ordinary: '普通签到',
  photo: '拍照签到',
  qr: '二维码签到',
  gesture: '手势签到',
  position: '位置签到',
  code: '签到码签到',
  other: '其他活动',
  unknown: '未知活动'
}

const REQUIREMENT_LABELS: Record<CourseActivityRequirement, string> = {
  photo: '拍照',
  location: '定位',
  face: '人脸',
  qr: '二维码',
  code: '签到码',
  unknown: '要求未知'
}

const STATUS_ORDER: Record<CourseActivityStatus, number> = {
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

function formatActivityWindow(startAt: string | null, endAt: string | null): string {
  if (!startAt && !endAt) return '时间待确认'
  if (startAt && endAt) {
    return sameLocalDay(startAt, endAt)
      ? `${formatDateTime(startAt)} – ${formatTime(endAt)}`
      : `${formatDateTime(startAt)} – ${formatDateTime(endAt)}`
  }
  if (startAt) return `${formatDateTime(startAt)} 开始`
  return `截止 ${formatDateTime(endAt ?? '')}`
}

function compareActivities(a: CourseActivityItem, b: CourseActivityItem): number {
  const statusDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
  if (statusDiff !== 0) return statusDiff
  const aTime = a.startAt ? Date.parse(a.startAt) : Number.NaN
  const bTime = b.startAt ? Date.parse(b.startAt) : Number.NaN
  const aValid = Number.isFinite(aTime)
  const bValid = Number.isFinite(bTime)
  if (aValid && bValid) {
    return a.status === 'ended' ? bTime - aTime : aTime - bTime
  }
  if (aValid) return -1
  if (bValid) return 1
  return a.title.localeCompare(b.title, 'zh-CN')
}

function participationTone(
  participation: CourseActivityParticipation
): 'success' | 'warning' | 'neutral' {
  if (participation === 'completed') return 'success'
  if (participation === 'not_completed') return 'warning'
  return 'neutral'
}

function participationLabel(participation: CourseActivityParticipation): string {
  if (participation === 'completed') return '已完成'
  if (participation === 'not_completed') return '未完成'
  return '待确认'
}

function requirementLabels(requirements: readonly CourseActivityRequirement[]): string[] {
  const labels: string[] = []
  for (const requirement of requirements) {
    if (requirement === 'unknown') continue
    const label = REQUIREMENT_LABELS[requirement]
    if (!labels.includes(label)) labels.push(label)
  }
  return labels
}

interface CourseGroup {
  courseKey: string
  courseName: string | null
  activities: CourseActivityItem[]
}

export function CourseActivitiesPanel({
  activities,
  scans = [],
  health = null,
  ignoredCourseKeys = [],
  loading = false,
  readOnly = false,
  selectedCourseKey = null,
  courseName = null,
  focusedActivityId = null,
  onConsumeFocusedActivity,
  error = null,
  lastCheckedAt = null,
  onRefresh,
  onToggleCourseIgnored,
  onOpenOfficialUrl,
  onOpenCourse
}: CourseActivitiesPanelProps): JSX.Element {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [requirementFilter, setRequirementFilter] = useState<CourseActivityRequirement[]>([])
  const [highlightedKey, setHighlightedKey] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | null>(null)

  const scopedActivities = useMemo(
    () =>
      selectedCourseKey
        ? activities.filter((activity) => activity.courseKey === selectedCourseKey)
        : activities,
    [activities, selectedCourseKey]
  )

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }
  }, [])

  // 一次性聚焦：来自活动提醒/仪表盘的跳转，命中后先清筛选再高亮目标行。
  useEffect(() => {
    if (!focusedActivityId) return
    const matched = scopedActivities.find(
      (activity) =>
        activity.id === focusedActivityId ||
        activity.externalId === focusedActivityId ||
        activityKey(activity) === focusedActivityId
    )
    if (!matched) {
      // 已有活动但未命中，或尚未选择课程范围：直接消费，避免切课后重复回放。
      if (scopedActivities.length > 0 || !selectedCourseKey) onConsumeFocusedActivity?.()
      return
    }
    const key = activityKey(matched)
    setStatusFilter('all')
    setRequirementFilter([])
    setHighlightedKey(key)
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedKey(null)
      highlightTimerRef.current = null
    }, 2400)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(
          `.act-row[data-activity-id="${CSS.escape(key)}"]`
        )
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    })
    onConsumeFocusedActivity?.()
  }, [focusedActivityId, onConsumeFocusedActivity, scopedActivities, selectedCourseKey])

  const requirementFiltered = useMemo(() => {
    if (requirementFilter.length === 0) return scopedActivities
    return scopedActivities.filter((activity) =>
      activity.requirements.some((requirement) => requirementFilter.includes(requirement))
    )
  }, [requirementFilter, scopedActivities])

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = {
      all: requirementFiltered.length,
      active: 0,
      scheduled: 0,
      ended: 0,
      unknown: 0
    }
    for (const activity of requirementFiltered) counts[activity.status] += 1
    return counts
  }, [requirementFiltered])

  const visibleActivities = useMemo(
    () =>
      requirementFiltered
        .filter((activity) => statusFilter === 'all' || activity.status === statusFilter)
        .sort(compareActivities),
    [requirementFiltered, statusFilter]
  )

  const courseNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const scan of scans) {
      const label = scan.courseName?.trim()
      if (label) names.set(scan.courseKey, label)
    }
    for (const activity of activities) {
      const label = activity.courseName?.trim()
      if (label) names.set(activity.courseKey, label)
    }
    if (selectedCourseKey && courseName) names.set(selectedCourseKey, courseName)
    return names
  }, [activities, courseName, scans, selectedCourseKey])

  const hasFilters = statusFilter !== 'all' || requirementFilter.length > 0

  const groups = useMemo((): CourseGroup[] => {
    const map = new Map<string, CourseGroup>()
    const ensure = (courseKey: string, name: string | null): CourseGroup => {
      const existing = map.get(courseKey)
      if (existing) {
        if (!existing.courseName && name) existing.courseName = name
        return existing
      }
      const group: CourseGroup = { courseKey, courseName: name, activities: [] }
      map.set(courseKey, group)
      return group
    }
    if (selectedCourseKey && (!hasFilters || visibleActivities.length > 0)) {
      ensure(selectedCourseKey, courseName ?? courseNames.get(selectedCourseKey) ?? null)
    }
    for (const activity of visibleActivities) {
      ensure(
        activity.courseKey,
        activity.courseName ?? courseNames.get(activity.courseKey) ?? null
      ).activities.push(activity)
    }
    return [...map.values()]
  }, [courseName, courseNames, hasFilters, selectedCourseKey, visibleActivities])

  const incompleteKeys = useMemo(() => {
    if (health) return health.incompleteCourseKeys
    return scans.filter((scan) => scan.status !== 'ok').map((scan) => scan.courseKey)
  }, [health, scans])

  const incompleteWarnings = useMemo(() => {
    if (health) return health.warnings
    return scans
      .filter((scan) => scan.status !== 'ok')
      .map((scan) => {
        const label = scan.courseName?.trim() || scan.courseKey
        const detail = scan.message?.replace(/\s+/g, ' ').trim()
        return scan.status === 'partial'
          ? `课程「${label}」扫描不完整：${detail ?? '部分活动未能读取'}。`
          : `课程「${label}」活动读取失败：${detail ?? '原因未知'}；这不代表没有签到。`
      })
  }, [health, scans])

  const scopedIgnoredKeys = useMemo(
    () =>
      selectedCourseKey
        ? ignoredCourseKeys.filter((key) => key === selectedCourseKey)
        : ignoredCourseKeys,
    [ignoredCourseKeys, selectedCourseKey]
  )

  const effectiveLastCheckedAt = useMemo(() => {
    if (lastCheckedAt) return lastCheckedAt
    if (health?.latestCheckedAt) return health.latestCheckedAt
    let latest: string | null = null
    for (const scan of scans) {
      if (!latest || Date.parse(scan.checkedAt) > Date.parse(latest)) latest = scan.checkedAt
    }
    return latest
  }, [health, lastCheckedAt, scans])

  const toggleRequirement = (requirement: CourseActivityRequirement): void => {
    setRequirementFilter((current) =>
      current.includes(requirement)
        ? current.filter((item) => item !== requirement)
        : [...current, requirement]
    )
  }

  const clearFilters = (): void => {
    setStatusFilter('all')
    setRequirementFilter([])
  }

  const renderRefreshButton = (): JSX.Element => (
    <Button
      variant="secondary"
      size="sm"
      className="act-refresh"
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
        <Loader2 size={13} className="act-spin" aria-hidden="true" />
      ) : (
        <RefreshCw size={13} aria-hidden="true" />
      )}
      {loading ? '读取中' : '重新读取'}
    </Button>
  )

  const renderIgnoreToggle = (group: CourseGroup): JSX.Element | null => {
    if (!onToggleCourseIgnored) return null
    const ignored = ignoredCourseKeys.includes(group.courseKey)
    const name = group.courseName ?? courseNames.get(group.courseKey) ?? group.courseKey
    return (
      <button
        type="button"
        className={`act-ignore-toggle${ignored ? ' is-ignored' : ''}`}
        aria-pressed={ignored}
        aria-label={ignored ? `恢复 ${name} 的活动提醒` : `忽略 ${name} 的活动提醒`}
        disabled={readOnly}
        title={
          readOnly
            ? '只读工作区不能修改活动提醒设置'
            : ignored
              ? '恢复此课的活动提醒'
              : '忽略此课活动提醒（仅影响提醒，不影响只读监测）'
        }
        onClick={() => {
          void onToggleCourseIgnored(group.courseKey, !ignored)
        }}
      >
        {ignored ? <BellOff size={12} aria-hidden="true" /> : <Bell size={12} aria-hidden="true" />}
        {ignored ? '恢复此课提醒' : '忽略此课提醒'}
      </button>
    )
  }

  return (
    <section className="act-panel" aria-label="课堂活动（只读）" aria-busy={loading}>
      <header className="act-head">
        <div className="act-head-copy">
          <div className="act-title-row">
            <h2 className="act-title">
              课堂活动 <span className="act-count">{scopedActivities.length}</span>
            </h2>
            <span className="act-readonly">
              <Eye size={12} aria-hidden="true" />
              只读监测 · 请在官方页面完成课堂互动
            </span>
          </div>
          <p className="act-subtitle">
            仅读取课表中的签到/课堂活动摘要；不会自动签到、抢答或提交任何内容。
          </p>
        </div>
        <div className="act-head-actions">{renderRefreshButton()}</div>
      </header>

      <div className="act-banners">
        {error ? (
          <div className="act-banner is-danger" role="alert">
            <AlertTriangle size={15} className="act-banner-icon" aria-hidden="true" />
            <div className="act-banner-copy">
              <strong>课堂活动读取失败</strong>
              <p>{error}</p>
            </div>
            {onRefresh ? (
              <div className="act-banner-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void onRefresh()}
                  disabled={loading || readOnly}
                  title={readOnly ? '只读工作区不能写入活动扫描结果' : undefined}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  重试
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {incompleteKeys.length > 0 ? (
          <div className="act-banner is-warning" role="status">
            <AlertTriangle size={15} className="act-banner-icon" aria-hidden="true" />
            <div className="act-banner-copy">
              <strong>{incompleteKeys.length} 门课程扫描不完整，签到情况可能缺失</strong>
              <p>
                读取失败或部分失败不代表没有签到；请重试读取，或前往官方页面确认。
                {incompleteWarnings.length > 0 ? ` ${incompleteWarnings[0] ?? ''}` : ''}
                {incompleteWarnings.length > 1
                  ? ` 另有 ${incompleteWarnings.length - 1} 条提示。`
                  : ''}
              </p>
            </div>
            {onRefresh ? (
              <div className="act-banner-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void onRefresh()}
                  disabled={loading || readOnly}
                  title={readOnly ? '只读工作区不能写入活动扫描结果' : undefined}
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  重新读取
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}

        {scopedIgnoredKeys.length > 0 ? (
          <div className="act-banner is-muted" role="status">
            <BellOff size={15} className="act-banner-icon" aria-hidden="true" />
            <div className="act-banner-copy">
              <strong>已忽略 {scopedIgnoredKeys.length} 门课程的活动提醒</strong>
              <p>这些课程不会出现在今日活动提醒中，但仍可在此查看只读扫描结果。</p>
            </div>
            <div className="act-banner-actions">
              {scopedIgnoredKeys.slice(0, 3).map((key) => (
                <Button
                  key={key}
                  variant="ghost"
                  size="sm"
                  disabled={!onToggleCourseIgnored || readOnly}
                  title={
                    readOnly
                      ? '只读工作区不能修改活动提醒设置'
                      : `恢复 ${courseNames.get(key) ?? key} 的活动提醒`
                  }
                  onClick={() => {
                    void onToggleCourseIgnored?.(key, false)
                  }}
                >
                  <Bell size={12} aria-hidden="true" />
                  <span className="act-banner-action-label">
                    恢复 {courseNames.get(key) ?? key}
                  </span>
                </Button>
              ))}
              {scopedIgnoredKeys.length > 3 ? (
                <span className="act-banner-note">
                  另有 {scopedIgnoredKeys.length - 3} 门可在课程页恢复
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <div className="act-toolbar">
        <div className="act-seg" role="group" aria-label="按活动状态筛选">
          {STATUS_FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              className={`act-seg-item${statusFilter === filter.value ? ' is-active' : ''}`}
              aria-pressed={statusFilter === filter.value}
              onClick={() => setStatusFilter(filter.value)}
            >
              {filter.label}
              <span className="act-seg-count">{statusCounts[filter.value]}</span>
            </button>
          ))}
        </div>
        <div className="act-chips" role="group" aria-label="按签到要求筛选">
          {REQUIREMENT_FILTERS.map((filter) => {
            const active = requirementFilter.includes(filter.value)
            return (
              <button
                key={filter.value}
                type="button"
                className={`act-chip${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => toggleRequirement(filter.value)}
              >
                {filter.icon}
                {filter.label}
              </button>
            )
          })}
          {requirementFilter.length > 0 ? (
            <button type="button" className="act-chip act-chip-clear" onClick={clearFilters}>
              清除筛选
            </button>
          ) : null}
        </div>
      </div>

      {loading && scopedActivities.length === 0 ? (
        <div className="act-loading" role="status" aria-live="polite">
          <div className="act-loading-line">
            <Loader2 size={14} className="act-spin" aria-hidden="true" />
            正在读取课堂活动…
          </div>
          <div className="act-skeleton" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          className="act-empty"
          icon={<Inbox size={18} aria-hidden="true" />}
          title={hasFilters ? '没有符合筛选条件的课堂活动' : '暂无可显示的课堂活动'}
          description={
            hasFilters
              ? '调整状态或签到要求筛选；读取失败时请重新读取，不要据此判断没有签到。'
              : '只读监测不会自动签到。活动开始后请前往学习通官方页面完成互动。'
          }
          action={
            <div className="act-empty-actions">
              {hasFilters ? (
                <Button variant="ghost" size="sm" onClick={clearFilters}>
                  清除筛选
                </Button>
              ) : null}
              {renderRefreshButton()}
            </div>
          }
        />
      ) : (
        <div className="act-groups">
          {groups.map((group) => {
            const name = group.courseName ?? courseNames.get(group.courseKey) ?? group.courseKey
            const ignored = ignoredCourseKeys.includes(group.courseKey)
            return (
              <section
                key={group.courseKey}
                className={`act-group${ignored ? ' is-ignored' : ''}`}
                aria-label={`${name} 的课堂活动`}
              >
                <header className="act-group-head">
                  <div className="act-group-title">
                    {onOpenCourse ? (
                      <button
                        type="button"
                        className="act-course-link"
                        onClick={() => onOpenCourse(group.courseKey)}
                        title={`打开课程：${name}`}
                      >
                        {name}
                      </button>
                    ) : (
                      <span className="act-course-name">{name}</span>
                    )}
                    <span className="act-group-count">{group.activities.length} 项</span>
                    {ignored ? (
                      <span className="act-ignored-tag">
                        <BellOff size={11} aria-hidden="true" />
                        已忽略提醒
                      </span>
                    ) : null}
                  </div>
                  {renderIgnoreToggle(group)}
                </header>

                {group.activities.length === 0 ? (
                  <div className="act-group-empty">
                    <ShieldCheck size={14} aria-hidden="true" />
                    此课程暂无已读取的课堂活动；读取失败不代表没有签到。
                  </div>
                ) : (
                  <div className="act-list">
                    {group.activities.map((activity) => {
                      const requirements = requirementLabels(activity.requirements)
                      const key = activityKey(activity)
                      const isFocused = highlightedKey === key
                      return (
                        <article
                          className={isFocused ? 'act-row is-focused' : 'act-row'}
                          key={key}
                          data-activity-id={key}
                          data-focused={isFocused ? 'true' : undefined}
                        >
                          <span className={`act-dot is-${activity.status}`} aria-hidden="true" />
                          <div className="act-row-main">
                            <div className="act-row-top">
                              <span className="act-activity-title">{activity.title}</span>
                              <span className={`act-status is-${activity.status}`}>
                                {STATUS_LABELS[activity.status]}
                              </span>
                              <Badge
                                tone={participationTone(activity.participation)}
                                className={`act-part is-${activity.participation}`}
                                title={activity.participationLabel ?? undefined}
                              >
                                {participationLabel(activity.participation)}
                              </Badge>
                            </div>
                            <div className="act-meta">
                              <span className="act-time">
                                <CalendarClock size={12} aria-hidden="true" />
                                <span>
                                  {formatActivityWindow(activity.startAt, activity.endAt)}
                                </span>
                              </span>
                              <span className={`act-kind is-${activity.kind}`}>
                                {KIND_LABELS[activity.kind]}
                              </span>
                              {requirements.length > 0 ? (
                                <span className="act-reqs">
                                  {requirements.map((label) => (
                                    <span className="act-req" key={label}>
                                      {label}
                                    </span>
                                  ))}
                                </span>
                              ) : null}
                              {activity.participation === 'completed' && activity.completedAt ? (
                                <span className="act-completed-at">
                                  完成于 {formatDateTime(activity.completedAt)}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          {onOpenOfficialUrl ? (
                            <div className="act-row-actions">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="act-official"
                                onClick={() => onOpenOfficialUrl(activity)}
                                title="在浏览器/学习通官方页面查看并手动完成课堂互动"
                              >
                                <ExternalLink size={12} aria-hidden="true" />
                                前往官方页
                              </Button>
                            </div>
                          ) : null}
                        </article>
                      )
                    })}
                  </div>
                )}
              </section>
            )
          })}
        </div>
      )}

      <footer className="act-foot">
        <span className="act-foot-note">
          <CheckCircle2 size={12} aria-hidden="true" />
          只读监测，不会自动签到或提交；请在学习通官方页面完成课堂互动。
        </span>
        <span className="act-foot-time">
          {effectiveLastCheckedAt
            ? `最近读取：${relativeTime(effectiveLastCheckedAt)}`
            : '尚未读取课堂活动'}
        </span>
      </footer>
    </section>
  )
}
