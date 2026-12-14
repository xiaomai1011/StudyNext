import { addLocalDays, isDueAtUnknown, startOfLocalDay } from './domain'
import { getTaskScoreView, isTaskActionable, isTaskClosedOrArchived } from './task-state'
import { classifyExamBucket, formatLocalDateKey } from './today-schedule'
import type { Course, Exam, StudyNote, SyncState, Task } from './types'

const WEEKDAY_CHAR = ['日', '一', '二', '三', '四', '五', '六'] as const

export interface WeeklyRhythmDay {
  dateKey: string
  weekdayLabel: string
  shortDate: string
  isToday: boolean
  taskCount: number
  noteCount: number
  /** Number of task completions plus note updates, normalized across the 7 days. */
  activity: number
  taskTitles: string[]
  avgLeadHours: number | null
}

export interface WeeklyRhythmSummary {
  days: WeeklyRhythmDay[]
  totalCompleted: number
  totalNotesUpdated: number
  onTimeCompleted: number
  timedCompletions: number
  prevWeekCompleted: number
  delta: number
  avgLeadHours: number | null
  earlyStreak: number
  peakHourWindow: string | null
  summaryLine: string
}

export interface WorkloadForecastItem {
  id: string
  title: string
  kind: 'task' | 'exam'
  timeLabel: string
}

export interface WorkloadForecastDay {
  dateKey: string
  weekdayLabel: string
  shortDate: string
  isToday: boolean
  taskCount: number
  examCount: number
  totalCount: number
  level: 'calm' | 'busy' | 'crowded'
  items: WorkloadForecastItem[]
}

export interface WorkloadForecastSummary {
  days: WorkloadForecastDay[]
  peakDay: WorkloadForecastDay | null
  triggerLabel: string | null
  hint: string | null
}

export interface RecentGradedEcho {
  task: Task
  courseName: string | null
  scoreText: string | null
  isHighScore: boolean
  feedback: string | null
  pillLabel: string
  signature: string
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function formatHm(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function resolveCompletionTimestamp(task: Task): Date | null {
  const isSettled =
    task.status === 'done' ||
    task.platformStatusKind === 'submitted' ||
    task.platformStatusKind === 'pending_review' ||
    task.platformStatusKind === 'reviewed' ||
    task.platformStatusKind === 'done'
  if (!isSettled || isTaskClosedOrArchived(task)) return null

  // Only trust true completion/submission timestamps — never fallback to
  // sync-refresh `updatedAt`/`sourceUpdatedAt`, which would falsely attribute
  // an entire semester's synced history to a single sync day.
  const candidate = task.submittedAt || task.completedAt
  if (!candidate) return null
  const parsed = new Date(candidate)
  return Number.isFinite(parsed.getTime()) ? parsed : null
}

function computeLeadHours(task: Task, doneAt: Date): number | null {
  if (isDueAtUnknown(task.dueAt)) return null
  const due = new Date(task.dueAt)
  if (!Number.isFinite(due.getTime())) return null
  return (due.getTime() - doneAt.getTime()) / 3_600_000
}

export function buildWeeklyRhythm(
  tasks: readonly Task[],
  studyNotes: readonly StudyNote[],
  now: Date = new Date()
): WeeklyRhythmSummary {
  const todayStart = startOfLocalDay(now)
  const dayBuckets: Array<{
    date: Date
    dateKey: string
    taskTitles: string[]
    leadHours: number[]
    noteCount: number
  }> = []

  const bucketByKey = new Map<string, (typeof dayBuckets)[number]>()
  for (let offset = -6; offset <= 0; offset += 1) {
    const date = addLocalDays(todayStart, offset)
    const dateKey = formatLocalDateKey(date)
    const entry = {
      date,
      dateKey,
      taskTitles: [],
      leadHours: [],
      noteCount: 0
    }
    dayBuckets.push(entry)
    bucketByKey.set(dateKey, entry)
  }

  const prevWeekStartMs = addLocalDays(todayStart, -13).getTime()
  const thisWeekStartMs = addLocalDays(todayStart, -6).getTime()
  let prevWeekCompleted = 0
  let onTimeCompleted = 0
  let timedCompletions = 0
  const allLeadHours: number[] = []
  const earlyLeadsOrdered: Array<{ ms: number; leadHours: number }> = []
  const twoHourBins = new Map<number, number>()

  for (const task of tasks) {
    const doneAt = resolveCompletionTimestamp(task)
    if (!doneAt) continue
    const doneMs = doneAt.getTime()
    if (doneMs > now.getTime()) continue
    if (doneMs >= prevWeekStartMs && doneMs < thisWeekStartMs) {
      prevWeekCompleted += 1
      continue
    }
    const key = formatLocalDateKey(doneAt)
    const bucket = bucketByKey.get(key)
    if (!bucket) continue

    bucket.taskTitles.push(task.title)
    const bin = Math.floor(doneAt.getHours() / 2) * 2
    twoHourBins.set(bin, (twoHourBins.get(bin) ?? 0) + 1)

    const lead = computeLeadHours(task, doneAt)
    if (lead !== null) {
      bucket.leadHours.push(lead)
      timedCompletions += 1
      if (lead >= 0) onTimeCompleted += 1
      if (lead > 0) allLeadHours.push(lead)
      earlyLeadsOrdered.push({ ms: doneMs, leadHours: lead })
    }
  }

  for (const note of studyNotes) {
    const updated = new Date(note.updatedAt)
    if (!Number.isFinite(updated.getTime()) || updated.getTime() > now.getTime()) continue
    const bucket = bucketByKey.get(formatLocalDateKey(updated))
    if (bucket) bucket.noteCount += 1
  }

  const rawScores = dayBuckets.map((b) => b.taskTitles.length + b.noteCount)
  const maxScore = Math.max(1, ...rawScores)

  const days: WeeklyRhythmDay[] = dayBuckets.map((b, idx) => {
    const positiveLeads = b.leadHours.filter((h) => h > 0)
    const avgDayLead =
      positiveLeads.length > 0
        ? Math.round(positiveLeads.reduce((a, c) => a + c, 0) / positiveLeads.length)
        : null
    return {
      dateKey: b.dateKey,
      weekdayLabel: WEEKDAY_CHAR[b.date.getDay()] ?? '日',
      shortDate: `${b.date.getMonth() + 1}/${b.date.getDate()}`,
      isToday: idx === dayBuckets.length - 1,
      taskCount: b.taskTitles.length,
      noteCount: b.noteCount,
      activity: (rawScores[idx] ?? 0) / maxScore,
      taskTitles: b.taskTitles.slice(0, 3),
      avgLeadHours: avgDayLead
    }
  })

  const totalCompleted = days.reduce((sum, day) => sum + day.taskCount, 0)
  const delta = totalCompleted - prevWeekCompleted
  const avgLeadHours =
    allLeadHours.length > 0
      ? Math.round(allLeadHours.reduce((a, c) => a + c, 0) / allLeadHours.length)
      : null

  // Count consecutive most-recent completions with >= 1h margin before deadline
  earlyLeadsOrdered.sort((a, b) => b.ms - a.ms)
  let earlyStreak = 0
  for (const item of earlyLeadsOrdered) {
    if (item.leadHours >= 1) earlyStreak += 1
    else break
  }

  let peakHourWindow: string | null = null
  let bestBinCount = 1
  for (const [bin, count] of twoHourBins.entries()) {
    if (count > bestBinCount) {
      bestBinCount = count
      peakHourWindow = `${pad2(bin)}:00–${pad2((bin + 2) % 24)}:00`
    }
  }

  const totalNotesUpdated = days.reduce((sum, day) => sum + day.noteCount, 0)
  const summary = [`已完成任务 ${totalCompleted} 项 · 更新笔记 ${totalNotesUpdated} 篇`]
  if (timedCompletions > 0) summary.push(`按时完成 ${onTimeCompleted}/${timedCompletions}`)
  if (avgLeadHours !== null && avgLeadHours > 0) summary.push(`提前项平均提前 ${avgLeadHours} 小时`)
  const summaryLine = summary.join(' · ')

  return {
    days,
    totalCompleted,
    totalNotesUpdated,
    onTimeCompleted,
    timedCompletions,
    prevWeekCompleted,
    delta,
    avgLeadHours,
    earlyStreak,
    peakHourWindow,
    summaryLine
  }
}

export function buildUpcomingWorkloadForecast(
  tasks: readonly Task[],
  exams: readonly Exam[],
  now: Date = new Date()
): WorkloadForecastSummary {
  const todayStart = startOfLocalDay(now)
  const buckets: WorkloadForecastDay[] = []
  const byKey = new Map<string, WorkloadForecastDay>()

  for (let offset = 0; offset < 7; offset += 1) {
    const date = addLocalDays(todayStart, offset)
    const dateKey = formatLocalDateKey(date)
    const day: WorkloadForecastDay = {
      dateKey,
      weekdayLabel: offset === 0 ? '今天' : `周${WEEKDAY_CHAR[date.getDay()] ?? '日'}`,
      shortDate: `${date.getMonth() + 1}/${date.getDate()}`,
      isToday: offset === 0,
      taskCount: 0,
      examCount: 0,
      totalCount: 0,
      level: 'calm',
      items: []
    }
    buckets.push(day)
    byKey.set(dateKey, day)
  }

  for (const task of tasks) {
    if (!isTaskActionable(task) || isDueAtUnknown(task.dueAt)) continue
    const due = new Date(task.dueAt)
    if (!Number.isFinite(due.getTime())) continue
    const bucket = byKey.get(formatLocalDateKey(due))
    if (!bucket) continue
    bucket.taskCount += 1
    bucket.totalCount += 1
    bucket.items.push({
      id: task.id,
      title: task.title,
      kind: 'task',
      timeLabel: formatHm(due)
    })
  }

  for (const exam of exams) {
    const bucketKind = classifyExamBucket(exam, now.getTime())
    if (
      !exam.startAt ||
      (bucketKind !== 'upcoming' && bucketKind !== 'ongoing') ||
      (exam.endAt && Date.parse(exam.endAt) <= now.getTime())
    )
      continue
    const start = new Date(exam.startAt)
    if (!Number.isFinite(start.getTime()) || start.getTime() < todayStart.getTime()) continue
    const bucket = byKey.get(formatLocalDateKey(start))
    if (!bucket) continue
    bucket.examCount += 1
    bucket.totalCount += 1
    bucket.items.push({
      id: exam.id,
      title: exam.title,
      kind: 'exam',
      timeLabel: formatHm(start)
    })
  }

  for (const day of buckets) {
    day.level = day.totalCount >= 3 ? 'crowded' : day.totalCount === 2 ? 'busy' : 'calm'
    day.items.sort((a, b) => a.timeLabel.localeCompare(b.timeLabel))
  }

  let peakDay: WorkloadForecastDay | null = null
  for (const day of buckets) {
    if (day.totalCount < 2) continue
    if (!peakDay || day.totalCount > peakDay.totalCount) {
      peakDay = day
    }
  }

  const triggerLabel = peakDay ? `${peakDay.weekdayLabel} ${peakDay.totalCount} 项` : null
  const hint = peakDay
    ? `${peakDay.weekdayLabel}有 ${peakDay.taskCount} 项作业截止和 ${peakDay.examCount} 场考试开始。`
    : null

  return { days: buckets, peakDay, triggerLabel, hint }
}

function parseNumericScore(raw: string | null | undefined): number | null {
  if (!raw) return null
  const match = raw.match(/\d+(?:\.\d+)?/)
  if (!match) return null
  const num = Number(match[0])
  return Number.isFinite(num) ? num : null
}

export function scoreEchoSignature(
  task: Pick<Task, 'id' | 'score' | 'fullScore' | 'teacherFeedback'>
): string {
  const scoreSignature = encodeURIComponent(
    JSON.stringify([task.score?.trim() ?? '', task.fullScore?.trim() ?? ''])
  )
  const feedbackSignature = encodeURIComponent(JSON.stringify(task.teacherFeedback?.trim() ?? ''))
  return `${task.id}:${scoreSignature}:${feedbackSignature}`
}

export function findRecentGradedEcho(
  tasks: readonly Task[],
  courses: readonly Course[],
  dismissedIds: ReadonlySet<string>,
  now: Date = new Date()
): RecentGradedEcho | null {
  const courseById = new Map(courses.map((c) => [c.id, c]))
  const cutoffMs = now.getTime() - 21 * 86_400_000
  const candidates: Array<{ task: Task; rank: number; timeMs: number; echo: RecentGradedEcho }> = []

  for (const task of tasks) {
    const signature = scoreEchoSignature(task)
    if (dismissedIds.has(signature)) continue
    const scoreView = getTaskScoreView(task)
    const feedback = task.teacherFeedback?.trim() || null
    const hasScore = scoreView.state === 'graded' && Boolean(scoreView.text)
    if (!hasScore && !feedback) continue

    const tsRaw = task.sourceUpdatedAt || task.updatedAt || task.submittedAt || task.completedAt
    const tsMs = tsRaw ? Date.parse(tsRaw) : Number.NaN
    if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue

    const scoreNum = parseNumericScore(task.score)
    const fullNum = parseNumericScore(task.fullScore) ?? 100
    const isHighScore = hasScore && scoreNum !== null && fullNum > 0 && scoreNum / fullNum >= 0.88
    const courseName = task.courseId ? (courseById.get(task.courseId)?.name ?? null) : null
    const scoreText = hasScore ? scoreView.text : null
    const shortScore =
      task.fullScore?.trim() === '100' && scoreNum !== null ? String(scoreNum) : scoreText
    const pillLabel = shortScore ? `近期成绩 · ${shortScore}` : '新批语'

    const rank = (isHighScore ? 3 : 0) + (feedback ? 2 : 0) + (hasScore ? 1 : 0)
    candidates.push({
      task,
      rank,
      timeMs: Number.isFinite(tsMs) ? tsMs : 0,
      echo: {
        task,
        courseName,
        scoreText,
        isHighScore,
        feedback,
        pillLabel,
        signature
      }
    })
  }

  candidates.sort((a, b) => b.timeMs - a.timeMs || b.rank - a.rank)
  return candidates[0]?.echo ?? null
}

export interface DeskGreetingInput {
  now: Date
  todaySessionCount: number
  openCount: number
  overdueCount: number
  hasDeadlineToday: boolean
  isHoliday: boolean
  syncState: SyncState
  chaoxingConnected: boolean
  unipusConnected: boolean
  unfinishedTodayExamCount: number
}

export function buildDeskGreetingWhisper({
  now,
  todaySessionCount,
  openCount,
  overdueCount,
  hasDeadlineToday,
  isHoliday,
  syncState,
  chaoxingConnected,
  unipusConnected,
  unfinishedTodayExamCount
}: DeskGreetingInput): string {
  if (syncState === 'failure') return '上次同步未完成，当前仅能确认本地待办。'
  if (syncState === 'partial') return '还有部分课程未更新，以下仅展示已同步待办。'
  if (!chaoxingConnected && !unipusConnected) {
    return hasDeadlineToday
      ? '本地清单有待办到期或逾期，请查看下方清单。'
      : '本地清单今天没有已知截止任务。'
  }
  if (syncState !== 'success') return '同步尚未完成，以下展示目前已读取的待办。'
  const schedule = isHoliday ? '今天放假停课' : `今天安排 ${todaySessionCount} 节课`
  if (unfinishedTodayExamCount > 0)
    return `${schedule}，还有 ${unfinishedTodayExamCount} 场考试未结束。`
  const hour = now.getHours()
  const prefix = hour >= 22 || hour < 5 ? '夜深了，' : ''
  if (overdueCount > 0) return `${prefix}有 ${overdueCount} 项待办已逾期。`
  if (openCount === 0) return `${schedule}，当前没有待交任务或未结束的今日考试。`
  return hasDeadlineToday
    ? `${prefix}${schedule}，有待办于今日截止。`
    : `${schedule}，还有 ${openCount} 项待办，今日暂无已知截止。`
}

export function buildClearDayMessages(input: {
  now: Date
  completedTodayCount: number
  isWeekend: boolean
}): string[] {
  return [
    `今天已完成 ${input.completedTodayCount} 项任务。`,
    '当前没有到期或逾期的待办。',
    '当前没有未结束的今日考试。'
  ]
}

export function isDueBefore(dueAt: string, cutoffMs: number): boolean {
  return !isDueAtUnknown(dueAt) && Date.parse(dueAt) < cutoffMs
}

export function formatTaskCompletionWhisper(
  task: Pick<Task, 'title' | 'dueAt'>,
  remainingTodayCount: number,
  now: Date = new Date()
): string {
  if (
    remainingTodayCount === 0 &&
    isDueBefore(task.dueAt, startOfLocalDay(addLocalDays(now, 1)).getTime())
  ) {
    return `已完成「${task.title}」。本地清单没有其他到期或逾期的待办。`
  }
  if (!isDueAtUnknown(task.dueAt)) {
    const dueMs = Date.parse(task.dueAt)
    if (Number.isFinite(dueMs)) {
      const diffHours = (dueMs - now.getTime()) / 3_600_000
      if (diffHours >= 24) {
        const days = Math.floor(diffHours / 24)
        return `已完成「${task.title}」，提前了 ${days} 天。`
      }
      if (diffHours >= 2) {
        return `已完成「${task.title}」，提前约 ${Math.round(diffHours)} 小时。`
      }
      if (diffHours > 0) {
        return `已在截止前完成「${task.title}」。`
      }
    }
  }
  return `已完成「${task.title}」。`
}
