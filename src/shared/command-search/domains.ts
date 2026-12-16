import type { Course, CourseActivityDto, Exam, Material, Task } from '../types'
import { dueBucket, isDueAtUnknown } from '../domain'
import { materialTarget } from '../materials'
import {
  getTaskScoreView,
  getTaskStatusView,
  isPlatformTask,
  isTaskActionable,
  isTaskClosedOrArchived
} from '../task-state'
import { getBaseCourseClassTag } from './scoring'
import type { PaletteBadgeTone } from './types'

export function taskUrgencyRank(task: Task, now: Date): number {
  const actionable = isTaskActionable(task)
  if (actionable) {
    const bucket = dueBucket(task, now)
    if (bucket === 'overdue') return 0
    if (bucket === 'today') return 1
    if (bucket === 'soon') return 2
    if (!isDueAtUnknown(task.dueAt)) return 3
    return 4
  }
  if (task.platformStatusKind === 'pending_review') return 5
  if (task.platformStatusKind === 'submitted') return 6
  return 7
}

export function taskBadge(task: Task, now: Date): { text: string; tone: PaletteBadgeTone } {
  const statusView = getTaskStatusView(task, now)
  const scoreView = getTaskScoreView(task)
  const actionable = isTaskActionable(task)
  if (actionable && statusView.overdue) {
    return { text: '已逾期', tone: 'danger' }
  }
  if (isTaskClosedOrArchived(task)) {
    return { text: task.submissionClosed ? '已截止未交' : '已归档未交', tone: 'default' }
  }
  if (isPlatformTask(task)) {
    const label = statusView.platformLabel ?? '待确认'
    if (task.platformStatusKind === 'reviewed' || task.platformStatusKind === 'done') {
      return {
        text: scoreView.state === 'graded' ? `${label} · ${scoreView.text}` : label,
        tone: 'success'
      }
    }
    if (task.platformStatusKind === 'pending_review') {
      return { text: label, tone: 'info' }
    }
    if (task.platformStatusKind === 'submitted') {
      return { text: label, tone: 'accent' }
    }
    if (task.platformStatusKind === 'not_submitted') {
      return { text: label, tone: 'warning' }
    }
    return { text: label, tone: 'default' }
  }
  if (task.status === 'done') {
    return { text: '已完成', tone: 'success' }
  }
  if (actionable && statusView.bucket === 'today') {
    return { text: '今日截止', tone: 'warning' }
  }
  return { text: '待办', tone: 'default' }
}

export function examUrgencyRank(exam: Exam, nowMs: number): number {
  const status = exam.examStatus.trim()
  if (/进行中|考试中|待考|未开始|未提交/.test(status)) {
    const startMs = exam.startAt ? Date.parse(exam.startAt) : Number.NaN
    if (Number.isFinite(startMs) && startMs >= nowMs) return 0
    return 1
  }
  if (exam.startAt) {
    const startMs = Date.parse(exam.startAt)
    if (Number.isFinite(startMs) && startMs >= nowMs) return 0
  }
  return 2
}

export function examBadge(exam: Exam): { text: string; tone: PaletteBadgeTone } | undefined {
  const score = exam.score?.trim()
  if (score) return { text: `成绩 ${score}`, tone: 'success' }
  const status = exam.examStatus.trim()
  if (!status) return undefined
  if (/进行中|考试中/.test(status)) return { text: status, tone: 'warning' }
  if (/待考|未开始|未提交/.test(status)) return { text: status, tone: 'accent' }
  if (/已结束|已完成|已提交|已批阅/.test(status)) return { text: status, tone: 'default' }
  return { text: status, tone: 'info' }
}

export const ACTIVITY_KIND_LABEL: Record<CourseActivityDto['kind'], string> = {
  ordinary: '普通签到',
  qr: '二维码签到',
  photo: '拍照签到',
  gesture: '手势签到',
  position: '位置签到',
  code: '签到码',
  other: '课堂互动',
  unknown: '课堂活动'
}

export const ACTIVITY_STATUS_LABEL: Record<CourseActivityDto['status'], string> = {
  active: '进行中',
  scheduled: '未开始',
  ended: '已结束',
  unknown: '状态未知'
}

export function activityBadge(activity: CourseActivityDto): {
  text: string
  tone: PaletteBadgeTone
} {
  if (activity.status === 'active') {
    return { text: ACTIVITY_STATUS_LABEL.active, tone: 'warning' }
  }
  if (activity.status === 'scheduled') {
    return { text: ACTIVITY_STATUS_LABEL.scheduled, tone: 'accent' }
  }
  if (activity.status === 'ended') {
    return { text: ACTIVITY_STATUS_LABEL.ended, tone: 'default' }
  }
  return { text: ACTIVITY_STATUS_LABEL.unknown, tone: 'default' }
}

export function activityUrgencyRank(activity: CourseActivityDto): number {
  if (activity.status === 'active') return 0
  if (activity.status === 'scheduled') return 1
  if (activity.status === 'unknown') return 2
  return 3
}

/**
 * In-progress check-ins are the single most time-sensitive item in the app, so an
 * `active` activity gets a decisive ranking boost over scheduled/ended ones.
 */
export function activityStatusBoost(activity: CourseActivityDto): number {
  if (activity.status === 'active') return 90
  if (activity.status === 'scheduled') return 35
  if (activity.status === 'unknown') return 10
  return 0
}

export function sortActivitiesDomain(a: CourseActivityDto, b: CourseActivityDto): number {
  const rank = activityUrgencyRank(a) - activityUrgencyRank(b)
  if (rank !== 0) return rank
  const aStart = a.startAt ?? ''
  const bStart = b.startAt ?? ''
  if (aStart !== bStart) return bStart.localeCompare(aStart)
  return a.title.localeCompare(b.title, 'zh-CN')
}

export function sortCoursesDomain(a: Course, b: Course): number {
  if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
  const sem = (b.semester || '').localeCompare(a.semester || '', 'zh-CN')
  if (sem !== 0) return sem
  const name = a.name.localeCompare(b.name, 'zh-CN')
  if (name !== 0) return name
  return getBaseCourseClassTag(a).localeCompare(getBaseCourseClassTag(b), 'zh-CN')
}

export function sortTasksDomain(a: Task, b: Task, now: Date): number {
  const rankDiff = taskUrgencyRank(a, now) - taskUrgencyRank(b, now)
  if (rankDiff !== 0) return rankDiff
  const aUnknown = isDueAtUnknown(a.dueAt)
  const bUnknown = isDueAtUnknown(b.dueAt)
  if (!aUnknown && !bUnknown) {
    const aMs = Date.parse(a.dueAt)
    const bMs = Date.parse(b.dueAt)
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
      // Upcoming: earliest deadline first; finished/overdue: most recent first
      const actionable = isTaskActionable(a)
      return actionable && dueBucket(a, now) !== 'overdue' ? aMs - bMs : bMs - aMs
    }
  }
  return a.title.localeCompare(b.title, 'zh-CN')
}

export function deduplicateMaterials(materials: readonly Material[]): Material[] {
  const seen = new Set<string>()
  const result: Material[] = []
  for (const item of materials) {
    const key = [item.courseId, item.externalId, item.kind, materialTarget(item) ?? ''].join('|')
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
  }
  return result
}
