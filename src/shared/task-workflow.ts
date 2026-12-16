import type { Course, PlatformStatusKind, Task, TaskPriority } from './types'
import { dueBucket, filterTasks, formatRemainingCompact, isDueAtUnknown } from './domain'
import {
  getTaskScoreView,
  isTaskActionable,
  isTaskClosedOrArchived,
  platformStatusLabel,
  type TaskStatusView
} from './task-state'

export type TaskStatusFilter =
  | 'all'
  | 'todo'
  | 'done'
  | 'review'
  | 'submitted'
  | 'reviewed'
  | 'archived'
export type TaskDeadlineFilter = 'all' | 'overdue' | 'today' | 'three_days' | 'week' | 'no_due'
export type TaskSortMode = 'due' | 'created' | 'priority'

export type RecordFilter =
  | 'all'
  | 'not_submitted'
  | 'submitted'
  | 'pending_review'
  | 'reviewed'
  | 'done'
export type RecordSortMode = 'updated' | 'due'

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000

export interface TaskWorkflowSummary {
  total: number
  actionableTotal: number
  overdueActionable: number
  dueTodayActionable: number
  dueThreeDaysActionable: number
  dueWeekActionable: number
  noDueActionable: number
  pendingReview: number
  submitted: number
  reviewed: number
  completed: number
  archivedCount: number
  gradedCount: number
  withFeedbackCount: number
  nextUrgentTask: Task | null
}

export interface TaskDeadlineGroup {
  bucket:
    | 'overdue'
    | 'today'
    | 'soon'
    | 'upcoming'
    | 'review'
    | 'submitted'
    | 'reviewed'
    | 'done'
    | 'archived'
  label: string
  items: Task[]
}

export interface TaskFilterOptions {
  query: string
  status: TaskStatusFilter
  deadline: TaskDeadlineFilter
  courseId: string
  priority: TaskPriority | 'all'
  sortMode: TaskSortMode
}

export interface RecordFilterOptions {
  filter: RecordFilter
  courseId: string
  keyword: string
  gradedOnly: boolean
  feedbackOnly: boolean
  sortMode: RecordSortMode
}

export interface RecordQuickCounts {
  graded: number
  withFeedback: number
}

export interface TaskDetailDueBanner {
  label: string
  tone: 'overdue' | 'today' | 'soon' | 'upcoming' | 'settled'
}

export interface TaskDetailReminderLine {
  kind: 'scheduled' | 'exhausted' | 'off'
  label: string
  actionLabel: string
  totalCount: number
  upcomingCount: number
  nextTriggerAt: string | null
}

const PRIORITY_WEIGHT: Record<TaskPriority, number> = { high: 0, medium: 1, low: 2 }

const NON_DONE_TERMINAL_PLATFORM: ReadonlySet<PlatformStatusKind> = new Set([
  'submitted',
  'pending_review',
  'reviewed'
])

/** Local completion is a separate axis; reviewed/submitted/pending_review tasks must not leak into done. */
export function isRecordTask(task: Pick<Task, 'source' | 'kind'>): boolean {
  return (task.source === 'chaoxing' || task.source === 'unipus') && task.kind === 'homework'
}

export function isTaskCompleted(task: Pick<Task, 'status' | 'platformStatusKind'>): boolean {
  if (task.platformStatusKind === 'done') return true
  if (NON_DONE_TERMINAL_PLATFORM.has(task.platformStatusKind)) return false
  return task.status === 'done'
}

export function isTaskActiveTodo(
  task: Pick<Task, 'status' | 'platformStatusKind' | 'submissionClosed' | 'archivedAt'>
): boolean {
  return isTaskActionable(task)
}

/** True only when the task is still actionable AND its real deadline has already passed. */
export function isTaskActionableOverdue(task: Task, now = new Date()): boolean {
  return isTaskActionable(task) && dueBucket(task, now) === 'overdue'
}

function dueTimeMs(dueAt: string): number {
  const ms = Date.parse(dueAt)
  return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY
}

function comparePriorityAndTitle(a: Task, b: Task): number {
  const diff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
  if (diff !== 0) return diff
  return a.title.localeCompare(b.title, 'zh-CN')
}

/**
 * Single urgency comparator shared by the Hero (`pickNextUrgentTask`) and the
 * default due-sorted task list so both always point at the same first row.
 */
export function compareActionableTasksByUrgency(a: Task, b: Task): number {
  const aDue = dueTimeMs(a.dueAt)
  const bDue = dueTimeMs(b.dueAt)
  if (aDue !== bDue) return aDue - bDue
  const priorityDiff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
  if (priorityDiff !== 0) return priorityDiff
  const titleDiff = a.title.localeCompare(b.title, 'zh-CN', { numeric: true })
  if (titleDiff !== 0) return titleDiff
  return a.id.localeCompare(b.id)
}

const PLATFORM_DUE_SOURCES: ReadonlySet<string> = new Set(['chaoxing', 'unipus', 'jwxt'])

/** Unified unknown-due wording: platform tasks await confirmation, local tasks are unset. */
export function formatUnknownDueLabel(task: Pick<Task, 'source'>): string {
  return PLATFORM_DUE_SOURCES.has(task.source) ? '截止时间待确认' : '未设置截止时间'
}

export function matchesTaskDeadlineFilter(
  task: Task,
  deadline: TaskDeadlineFilter,
  now = new Date()
): boolean {
  if (deadline === 'all') return true
  if (!isTaskActionable(task)) return false

  if (deadline === 'no_due') {
    return isDueAtUnknown(task.dueAt)
  }
  if (isDueAtUnknown(task.dueAt)) {
    return false
  }

  const bucket = dueBucket(task, now)
  if (deadline === 'overdue') return bucket === 'overdue'
  if (deadline === 'today') return bucket === 'today'
  if (deadline === 'three_days') return bucket === 'today' || bucket === 'soon'

  const dueMs = dueTimeMs(task.dueAt)
  const nowMs = now.getTime()
  return dueMs >= nowMs && dueMs < nowMs + SEVEN_DAYS_MS
}

export function pickNextUrgentTask(tasks: Task[], now = new Date()): Task | null {
  const actionable = tasks.filter(isTaskActionable)
  if (actionable.length === 0) return null

  const nowMs = now.getTime()
  const upcoming = actionable
    .filter((task) => !isDueAtUnknown(task.dueAt) && dueTimeMs(task.dueAt) >= nowMs)
    .sort(compareActionableTasksByUrgency)
  if (upcoming.length > 0) return upcoming[0] ?? null

  const overdue = actionable
    .filter((task) => !isDueAtUnknown(task.dueAt) && dueTimeMs(task.dueAt) < nowMs)
    .sort((a, b) => {
      const dueDiff = dueTimeMs(b.dueAt) - dueTimeMs(a.dueAt)
      return dueDiff !== 0 ? dueDiff : comparePriorityAndTitle(a, b)
    })
  if (overdue.length > 0) return overdue[0] ?? null

  const unknownDue = [...actionable].sort((a, b) => {
    const prioDiff = comparePriorityAndTitle(a, b)
    if (prioDiff !== 0) return prioDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
  return unknownDue[0] ?? null
}

export function summarizeTaskWorkflow(tasks: Task[], now = new Date()): TaskWorkflowSummary {
  let actionableTotal = 0
  let overdueActionable = 0
  let dueTodayActionable = 0
  let dueThreeDaysActionable = 0
  let dueWeekActionable = 0
  let noDueActionable = 0
  let pendingReview = 0
  let submitted = 0
  let reviewed = 0
  let completed = 0
  let archivedCount = 0
  let gradedCount = 0
  let withFeedbackCount = 0

  const nowMs = now.getTime()
  const weekEndMs = nowMs + SEVEN_DAYS_MS

  for (const task of tasks) {
    if (task.platformStatusKind === 'pending_review') pendingReview += 1
    if (task.platformStatusKind === 'submitted') submitted += 1
    if (task.platformStatusKind === 'reviewed') reviewed += 1
    if (isTaskCompleted(task)) completed += 1
    if (isTaskClosedOrArchived(task)) archivedCount += 1
    if (isRecordTask(task) && getTaskScoreView(task).state === 'graded') gradedCount += 1
    if (isRecordTask(task) && task.teacherFeedback && task.teacherFeedback.trim().length > 0) {
      withFeedbackCount += 1
    }

    if (!isTaskActionable(task)) continue
    actionableTotal += 1

    if (isDueAtUnknown(task.dueAt)) {
      noDueActionable += 1
      continue
    }

    const bucket = dueBucket(task, now)
    if (bucket === 'overdue') {
      overdueActionable += 1
      continue
    }
    if (bucket === 'today') {
      dueTodayActionable += 1
      dueThreeDaysActionable += 1
    } else if (bucket === 'soon') {
      dueThreeDaysActionable += 1
    }
    const dueMs = dueTimeMs(task.dueAt)
    if (dueMs >= nowMs && dueMs < weekEndMs) {
      dueWeekActionable += 1
    }
  }

  return {
    total: tasks.length,
    actionableTotal,
    overdueActionable,
    dueTodayActionable,
    dueThreeDaysActionable,
    dueWeekActionable,
    noDueActionable,
    pendingReview,
    submitted,
    reviewed,
    completed,
    archivedCount,
    gradedCount,
    withFeedbackCount,
    nextUrgentTask: pickNextUrgentTask(tasks, now)
  }
}

export function filterAndSortWorkflowTasks(
  tasks: Task[],
  options: TaskFilterOptions,
  now = new Date()
): Task[] {
  const localStatus =
    options.status === 'todo' || options.status === 'done' ? options.status : 'all'
  let base = filterTasks(tasks, {
    query: options.query,
    status: localStatus,
    priority: options.priority,
    ...(options.courseId !== 'all' ? { courseId: options.courseId } : {})
  })
  if (options.status === 'todo') {
    base = base.filter(isTaskActiveTodo)
  } else if (options.status === 'done') {
    base = base.filter(isTaskCompleted)
  } else if (options.status === 'review') {
    base = base.filter((task) => task.platformStatusKind === 'pending_review')
  } else if (options.status === 'submitted') {
    base = base.filter((task) => task.platformStatusKind === 'submitted')
  } else if (options.status === 'reviewed') {
    base = base.filter((task) => task.platformStatusKind === 'reviewed')
  } else if (options.status === 'archived') {
    base = base.filter(isTaskClosedOrArchived)
  }

  const scoped =
    options.deadline === 'all'
      ? base
      : base.filter((task) => matchesTaskDeadlineFilter(task, options.deadline, now))

  if (options.sortMode === 'created') {
    return [...scoped].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )
  }
  if (options.sortMode === 'priority') {
    return [...scoped].sort((a, b) => {
      const diff = PRIORITY_WEIGHT[a.priority] - PRIORITY_WEIGHT[b.priority]
      return diff !== 0 ? diff : dueTimeMs(a.dueAt) - dueTimeMs(b.dueAt)
    })
  }
  if (options.deadline === 'overdue') {
    return [...scoped].sort((a, b) => {
      const dueDiff = dueTimeMs(b.dueAt) - dueTimeMs(a.dueAt)
      return dueDiff !== 0 ? dueDiff : comparePriorityAndTitle(a, b)
    })
  }
  return [...scoped].sort(compareActionableTasksByUrgency)
}

export function buildTaskDeadlineGroups(
  tasks: Task[],
  now = new Date(),
  options?: { prioritizeOverdue?: boolean }
): TaskDeadlineGroup[] {
  const grouped: TaskDeadlineGroup[] = []
  const regularItems = tasks.filter((task) => isTaskActionable(task))
  const todayItems = regularItems.filter((task) => dueBucket(task, now) === 'today')
  const soonItems = regularItems.filter((task) => dueBucket(task, now) === 'soon')
  const upcomingItems = regularItems.filter((task) => dueBucket(task, now) === 'upcoming')
  const overdueItems = regularItems
    .filter((task) => dueBucket(task, now) === 'overdue')
    .sort((a, b) => {
      const dueDiff = dueTimeMs(b.dueAt) - dueTimeMs(a.dueAt)
      return dueDiff !== 0 ? dueDiff : comparePriorityAndTitle(a, b)
    })

  if (options?.prioritizeOverdue) {
    if (overdueItems.length > 0)
      grouped.push({ bucket: 'overdue', label: '已逾期', items: overdueItems })
    if (todayItems.length > 0)
      grouped.push({ bucket: 'today', label: '今天截止', items: todayItems })
    if (soonItems.length > 0)
      grouped.push({ bucket: 'soon', label: '3 天内截止', items: soonItems })
    if (upcomingItems.length > 0)
      grouped.push({ bucket: 'upcoming', label: '稍后截止', items: upcomingItems })
  } else {
    if (todayItems.length > 0)
      grouped.push({ bucket: 'today', label: '今天截止', items: todayItems })
    if (soonItems.length > 0)
      grouped.push({ bucket: 'soon', label: '3 天内截止', items: soonItems })
    if (overdueItems.length > 0)
      grouped.push({ bucket: 'overdue', label: '已逾期', items: overdueItems })
    if (upcomingItems.length > 0)
      grouped.push({ bucket: 'upcoming', label: '稍后截止', items: upcomingItems })
  }

  const reviewItems = tasks.filter((task) => task.platformStatusKind === 'pending_review')
  if (reviewItems.length > 0) {
    grouped.push({ bucket: 'review', label: '待审核', items: reviewItems })
  }
  const submittedItems = tasks.filter((task) => task.platformStatusKind === 'submitted')
  if (submittedItems.length > 0) {
    grouped.push({ bucket: 'submitted', label: '已提交', items: submittedItems })
  }
  const reviewedItems = tasks.filter((task) => task.platformStatusKind === 'reviewed')
  if (reviewedItems.length > 0) {
    grouped.push({ bucket: 'reviewed', label: '已批阅', items: reviewedItems })
  }
  const completedItems = tasks.filter(isTaskCompleted)
  if (completedItems.length > 0) {
    grouped.push({ bucket: 'done', label: '已完成', items: completedItems })
  }
  const archivedItems = tasks.filter(isTaskClosedOrArchived)
  if (archivedItems.length > 0) {
    grouped.push({ bucket: 'archived', label: '已截止归档', items: archivedItems })
  }
  return grouped
}

/**
 * Computes the compact due caption shown under the due date in `Tasks.tsx`.
 * Preserves exact `'截止已过'` for non-actionable overdue tasks (e.g. `pending_review`)
 * while surfacing live relative countdowns for actionable assignments.
 */
export function formatTaskRowDueCaption(
  task: Task,
  statusView: Pick<TaskStatusView, 'bucket' | 'overdue'>,
  now = new Date()
): string {
  if (isDueAtUnknown(task.dueAt)) return '无截止时间'
  if (isTaskClosedOrArchived(task)) {
    return task.submissionClosed ? '已截止关闭' : '已归档'
  }
  if (statusView.overdue) {
    return isTaskActionable(task) ? formatRemainingCompact(task.dueAt, now) : '截止已过'
  }
  if (isTaskCompleted(task)) return ''
  if (isTaskActionable(task)) {
    return formatRemainingCompact(task.dueAt, now)
  }
  if (statusView.bucket === 'today') return '今天截止'
  if (statusView.bucket === 'soon') return '三天内'
  if (statusView.bucket === 'upcoming') return '稍后'
  return ''
}

export function getTaskDetailDueBanner(task: Task, now = new Date()): TaskDetailDueBanner {
  const unknownDue = isDueAtUnknown(task.dueAt)
  const remaining = unknownDue ? '' : formatRemainingCompact(task.dueAt, now)

  if (isTaskClosedOrArchived(task)) {
    const reason = task.submissionClosed ? '已截止不可作答' : '已归档移出待交'
    return {
      label:
        task.source === 'chaoxing'
          ? `${platformStatusLabel(task.platformStatusKind)} · ${reason}`
          : reason,
      tone: 'settled'
    }
  }

  if (!isTaskActionable(task)) {
    const stateLabel =
      task.source === 'chaoxing'
        ? platformStatusLabel(task.platformStatusKind)
        : task.status === 'done'
          ? '已完成'
          : '未完成'
    if (unknownDue) {
      return { label: stateLabel, tone: 'settled' }
    }
    const pastDue = dueTimeMs(task.dueAt) < now.getTime()
    return {
      label: pastDue ? `${stateLabel} · 截止已过` : `${stateLabel} · ${remaining}`,
      tone: 'settled'
    }
  }

  if (unknownDue) {
    return { label: '无明确截止时间', tone: 'upcoming' }
  }

  const bucket = dueBucket(task, now)
  if (bucket === 'overdue') {
    return { label: remaining || '已逾期', tone: 'overdue' }
  }
  if (bucket === 'today') {
    return { label: `今天截止 · ${remaining}`, tone: 'today' }
  }
  if (bucket === 'soon') {
    return { label: `3 天内截止 · ${remaining}`, tone: 'soon' }
  }
  return { label: `稍后截止 · ${remaining}`, tone: 'upcoming' }
}

const PLACEHOLDER_TASK_DESCRIPTION_RE =
  /^学习通(?:作业|考试|测验|任务)(?:\s*[·•]\s*截止\s*[\d\-/:年月日\s]+)?$/

export function isPlaceholderTaskDescription(description: string | null | undefined): boolean {
  const trimmed = (description ?? '').trim()
  if (!trimmed) return true
  return PLACEHOLDER_TASK_DESCRIPTION_RE.test(trimmed)
}

function formatReminderClock(trigger: Date, now: Date): string {
  const pad2 = (value: number): string => String(value).padStart(2, '0')
  const hhmm = `${pad2(trigger.getHours())}:${pad2(trigger.getMinutes())}`
  const startOfDay = (date: Date): number =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const dayDiff = Math.round((startOfDay(trigger) - startOfDay(now)) / 86_400_000)
  if (dayDiff === 0) return `今天 ${hhmm}`
  if (dayDiff === 1) return `明天 ${hhmm}`
  if (dayDiff === 2) return `后天 ${hhmm}`
  return `${trigger.getMonth() + 1}月${trigger.getDate()}日 ${hhmm}`
}

/**
 * Option C inline reminder summary for TaskDetail:
 * - Returns null for settled, submitted, unknown-due, or already-overdue tasks so expired reminders never add noise.
 * - For upcoming actionable tasks, computes the next upcoming reminder trigger time.
 */
export function getTaskDetailReminderLine(
  task: Pick<
    Task,
    'status' | 'platformStatusKind' | 'submissionClosed' | 'archivedAt' | 'dueAt' | 'reminders'
  >,
  now = new Date()
): TaskDetailReminderLine | null {
  if (!isTaskActionable(task) || isDueAtUnknown(task.dueAt)) return null
  const dueMs = Date.parse(task.dueAt)
  const nowMs = now.getTime()
  if (!Number.isFinite(dueMs) || dueMs <= nowMs) return null

  const enabled = task.reminders.filter((rule) => rule.enabled)
  if (enabled.length === 0) {
    return {
      kind: 'off',
      label: '未开启截止提醒',
      actionLabel: '开启',
      totalCount: 0,
      upcomingCount: 0,
      nextTriggerAt: null
    }
  }

  const upcomingMs = enabled
    .map((rule) => dueMs - rule.offsetMinutes * 60_000)
    .filter((triggerMs) => Number.isFinite(triggerMs) && triggerMs > nowMs)
    .sort((a, b) => a - b)

  if (upcomingMs.length === 0) {
    return {
      kind: 'exhausted',
      label: `已触发全部 ${enabled.length} 个提醒`,
      actionLabel: '调整',
      totalCount: enabled.length,
      upcomingCount: 0,
      nextTriggerAt: null
    }
  }

  const nextMs = upcomingMs[0]!
  const nextDate = new Date(nextMs)
  return {
    kind: 'scheduled',
    label: `下次提醒：${formatReminderClock(nextDate, now)}（共 ${enabled.length} 个）`,
    actionLabel: '修改',
    totalCount: enabled.length,
    upcomingCount: upcomingMs.length,
    nextTriggerAt: nextDate.toISOString()
  }
}

const SCORE_PLACEHOLDER_RE =
  /^(?:[-–—−‐‑~～/\\]+|暂无(?:成绩|分数)?|未(?:评分|出分|批阅|公布|开始|考)|无(?:成绩|分数)?|null|none|n\/?a)$/i

export interface ParsedScoreMetric {
  rawText: string
  value: number
  full: number
  percent: number
  isNormalized: boolean
  hasExplicitFull: boolean
}

function parseScoreNumber(raw: string | null | undefined): number | null {
  const trimmed = raw?.trim() ?? ''
  if (!trimmed) return null
  if (SCORE_PLACEHOLDER_RE.test(trimmed)) return null
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:分)?$/.exec(trimmed)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? value : null
}

function formatScoreNumber(value: number): string {
  if (!Number.isFinite(value)) return ''
  return String(Math.round(value * 1e6) / 1e6)
}

/**
 * Parses a platform score into a normalized 0–100 metric. Fractions such as
 * `8/10` keep their explicit denominator and are never misread as `8/100`;
 * pure values above 100 require an explicit positive full score.
 */
export function parseNormalizedScore(
  score: string | null | undefined,
  fullScore?: string | null | undefined
): ParsedScoreMetric | null {
  const trimmed = score?.trim() ?? ''
  if (!trimmed) return null
  if (SCORE_PLACEHOLDER_RE.test(trimmed)) return null

  let value: number
  let full: number
  let hasExplicitFull: boolean

  const fractionMatch =
    /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*[/／]\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:分)?$/.exec(
      trimmed
    )
  if (fractionMatch) {
    const numerator = Number(fractionMatch[1])
    const denominator = Number(fractionMatch[2])
    if (!Number.isFinite(numerator) || !Number.isFinite(denominator)) return null
    if (numerator < 0 || denominator <= 0) return null
    value = numerator
    full = denominator
    hasExplicitFull = true
  } else {
    const parsedValue = parseScoreNumber(trimmed)
    if (parsedValue === null || parsedValue < 0) return null
    value = parsedValue
    const parsedFull = parseScoreNumber(fullScore)
    if (parsedFull !== null && parsedFull > 0) {
      full = parsedFull
      hasExplicitFull = true
    } else {
      if (value > 100) return null
      full = 100
      hasExplicitFull = false
    }
  }

  const percent = (value / full) * 100
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  const rawText = hasExplicitFull
    ? `${formatScoreNumber(value)} / ${formatScoreNumber(full)}`
    : formatScoreNumber(value)

  return {
    rawText,
    value,
    full,
    percent,
    isNormalized: full !== 100,
    hasExplicitFull
  }
}

export function summarizeRecordQuickCounts(homeworkTasks: Task[]): RecordQuickCounts {
  let graded = 0
  let withFeedback = 0
  for (const task of homeworkTasks) {
    if (getTaskScoreView(task).state === 'graded') graded += 1
    if (task.teacherFeedback && task.teacherFeedback.trim().length > 0) withFeedback += 1
  }
  return { graded, withFeedback }
}

export function filterAndSortRecords(
  homeworkTasks: Task[],
  courses: Course[],
  options: RecordFilterOptions
): Task[] {
  const courseById = new Map(courses.map((course) => [course.id, course]))
  const normalized = options.keyword.trim().toLowerCase()

  const filtered = homeworkTasks
    .filter((task) =>
      options.filter === 'all' ? true : task.platformStatusKind === options.filter
    )
    .filter((task) => (options.courseId === 'all' ? true : task.courseId === options.courseId))
    .filter((task) => (options.gradedOnly ? getTaskScoreView(task).state === 'graded' : true))
    .filter((task) =>
      options.feedbackOnly ? Boolean(task.teacherFeedback && task.teacherFeedback.trim()) : true
    )
    .filter((task) => {
      if (!normalized) return true
      const course = task.courseId ? courseById.get(task.courseId) : null
      return (
        task.title.toLowerCase().includes(normalized) ||
        (course?.name ?? '').toLowerCase().includes(normalized) ||
        (course?.className ?? '').toLowerCase().includes(normalized) ||
        (task.teacherFeedback ?? '').toLowerCase().includes(normalized)
      )
    })

  if (options.sortMode === 'due') {
    return [...filtered].sort((a, b) => {
      const aUnknown = isDueAtUnknown(a.dueAt)
      const bUnknown = isDueAtUnknown(b.dueAt)
      if (aUnknown !== bUnknown) return aUnknown ? 1 : -1
      const diff = dueTimeMs(a.dueAt) - dueTimeMs(b.dueAt)
      if (diff !== 0) return diff
      return (b.submittedAt ?? b.updatedAt).localeCompare(a.submittedAt ?? a.updatedAt)
    })
  }

  return [...filtered].sort((a, b) =>
    (b.submittedAt ?? b.updatedAt).localeCompare(a.submittedAt ?? a.updatedAt)
  )
}
