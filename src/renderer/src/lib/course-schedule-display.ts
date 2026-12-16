import type { CourseSession } from '@shared/types'
import type { CourseProgress } from '@shared/study-progress'

/**
 * 课程封面底纹：四种极简建筑/纸艺几何，全部由 courseId 稳定哈希决定，
 * 同一门课跨刷新、跨设备始终保持同一种气质。
 */
export type CourseCoverPattern = 'contour' | 'architect' | 'weave' | 'prism'

export const COURSE_COVER_PATTERNS: readonly CourseCoverPattern[] = [
  'contour',
  'architect',
  'weave',
  'prism'
]

/** 去重后的一条每周排课：同一时段 + 同一地点的多条记录合并为一条。 */
export interface CourseScheduleDisplayItem {
  /** 稳定的分组键，可直接用作 React key。 */
  key: string
  weekday: number
  startTime: string
  endTime: string
  location: string
  /** 合并后的周次摘要，例如 `1–16周`、`单周 · 1–15周`；无法解析时为空串。 */
  weeksLabel: string
  /** 合并前的原始记录条数（> 1 表示平台重复下发了同一条排课）。 */
  sessionCount: number
}

interface WeekSpan {
  min: number | null
  max: number | null
  odd: boolean
  even: boolean
}

const WEEK_NUMBER_PATTERN = /\d+/g
const MAX_WEEK = 60

function parseWeekSpan(raw: string | null | undefined): WeekSpan {
  const text = (raw ?? '').trim()
  // 单/双周语义冲突的两条记录不能合并成同一周次摘要。
  const odd = text.includes('单')
  const even = text.includes('双')
  let min: number | null = null
  let max: number | null = null
  for (const token of text.match(WEEK_NUMBER_PATTERN) ?? []) {
    const value = Number.parseInt(token, 10)
    if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_WEEK) continue
    min = min === null ? value : Math.min(min, value)
    max = max === null ? value : Math.max(max, value)
  }
  return { min, max, odd, even }
}

type WeekParity = 'odd' | 'even' | 'all'

function parityBucket(span: WeekSpan): WeekParity {
  if (span.odd && !span.even) return 'odd'
  if (span.even && !span.odd) return 'even'
  return 'all'
}

function mergeWeekSpan(base: WeekSpan, next: WeekSpan): WeekSpan {
  const min =
    base.min === null ? next.min : next.min === null ? base.min : Math.min(base.min, next.min)
  const max =
    base.max === null ? next.max : next.max === null ? base.max : Math.max(base.max, next.max)
  return { min, max, odd: base.odd || next.odd, even: base.even || next.even }
}

function buildWeeksLabel(span: WeekSpan): string {
  const parity = parityBucket(span)
  const prefix = parity === 'odd' ? '单周' : parity === 'even' ? '双周' : ''
  if (span.min === null || span.max === null) return prefix
  const range = span.min === span.max ? `${span.min}周` : `${span.min}–${span.max}周`
  return prefix ? `${prefix} · ${range}` : range
}

/** 归一化地点：去首尾空白、折叠内部空白、忽略大小写差异。 */
function normalizeLocation(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

function collapseWhitespace(raw: string | null | undefined): string {
  return (raw ?? '').trim().replace(/\s+/g, ' ')
}

interface ScheduleGroup {
  key: string
  weekday: number
  startTime: string
  endTime: string
  location: string
  span: WeekSpan
  count: number
  order: number
}

/**
 * 修复平台重复下发同一条排课（同一 weekday + startTime + endTime + 地点）导致的
 * 重复芯片：按「星期 + 起止时间 + 归一化地点」归并，单双周语义冲突时保持分离。
 * 不同地点或不同时段绝不合并。
 */
export function deduplicateCourseSchedule(
  sessions: readonly CourseSession[] | null | undefined
): CourseScheduleDisplayItem[] {
  if (!sessions || sessions.length === 0) return []
  const groups = new Map<string, ScheduleGroup>()
  sessions.forEach((session, order) => {
    const weekday = session.weekday
    const startTime = collapseWhitespace(session.startTime)
    const endTime = collapseWhitespace(session.endTime)
    const location = collapseWhitespace(session.location)
    const span = parseWeekSpan(session.weeks)
    const key = [weekday, startTime, endTime, normalizeLocation(location), parityBucket(span)].join(
      '|'
    )
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, {
        key,
        weekday,
        startTime,
        endTime,
        location,
        span: { ...span },
        count: 1,
        order
      })
      return
    }
    existing.count += 1
    existing.span = mergeWeekSpan(existing.span, span)
    if (!existing.location && location) existing.location = location
  })
  return [...groups.values()]
    .sort((a, b) => {
      if (a.weekday !== b.weekday) return a.weekday - b.weekday
      const byStart = a.startTime.localeCompare(b.startTime)
      if (byStart !== 0) return byStart
      return a.order - b.order
    })
    .map((group) => ({
      key: group.key,
      weekday: group.weekday,
      startTime: group.startTime,
      endTime: group.endTime,
      location: group.location,
      weeksLabel: buildWeeksLabel(group.span),
      sessionCount: group.count
    }))
}

/** FNV-1a 32 位稳定哈希：同一 courseId 永远得到同一个封面底纹。 */
function stableHash(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function pickCourseCoverPattern(courseId: string): CourseCoverPattern {
  const id = typeof courseId === 'string' ? courseId : ''
  const index = stableHash(id) % COURSE_COVER_PATTERNS.length
  return COURSE_COVER_PATTERNS[index] ?? 'contour'
}

export type CourseHeroDialTone = 'progress' | 'tasks' | 'materials' | 'activities' | 'idle'

export interface CourseHeroDial {
  tone: CourseHeroDialTone
  /** 表盘中央的主读数（真实数据，绝不虚构 0% / 100%）。 */
  display: string
  label: string
  sub: string | null
  /** 0–1 的真实环比例；无意义的比例返回 null，由界面渲染中性轨道而非伪造进度。 */
  ringRatio: number | null
}

export interface CourseHeroDialInput {
  progress?: Pick<CourseProgress, 'percent' | 'done' | 'total'> | null | undefined
  totalTasks?: number | undefined
  completedTasks?: number | undefined
  pendingTasks?: number | undefined
  reviewingTasks?: number | undefined
  archivedTasks?: number | undefined
  materialCount?: number | undefined
  activityCount?: number | undefined
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 1) return 1
  return value
}

function toCount(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/**
 * 课程封面右侧 88px 表盘的真实读数：按「进度 → 作业 → 课件资料 → 课堂活动」的优先级
 * 选择这门课真实拥有的那一项度量，任何一项缺失都不补 0 或 100。
 */
export function buildCourseHeroDial(input: CourseHeroDialInput): CourseHeroDial {
  const progress = input.progress
  if (progress && progress.percent !== null && progress.percent !== undefined) {
    return {
      tone: 'progress',
      display: `${progress.percent}%`,
      label: '学习进度',
      sub: `${progress.done}/${progress.total} 任务点`,
      ringRatio: clampRatio(progress.percent / 100)
    }
  }

  const totalTasks = toCount(input.totalTasks)
  if (totalTasks > 0) {
    const completedTasks = Math.min(totalTasks, toCount(input.completedTasks))
    const pendingTasks = toCount(input.pendingTasks)
    const reviewingTasks = toCount(input.reviewingTasks)
    const archivedTasks = toCount(input.archivedTasks)
    const base = {
      tone: 'tasks' as const,
      display: `${completedTasks}/${totalTasks}`,
      ringRatio: clampRatio(completedTasks / totalTasks)
    }
    if (pendingTasks === 0) {
      if (completedTasks < totalTasks && reviewingTasks > 0) {
        return {
          ...base,
          label: '暂无待交',
          sub: `${reviewingTasks} 项待审核`
        }
      }
      if (completedTasks === 0 && archivedTasks > 0 && reviewingTasks === 0) {
        return {
          ...base,
          label: `${archivedTasks} 项已归档`,
          sub: '无待交作业',
          ringRatio: null
        }
      }
      if (completedTasks > 0 && archivedTasks > 0 && reviewingTasks === 0) {
        return {
          ...base,
          label: '暂无待交',
          sub: `${archivedTasks} 项已归档`
        }
      }
    }
    return {
      ...base,
      label: pendingTasks > 0 ? `${pendingTasks} 项待交` : '作业已清',
      sub: null
    }
  }

  const materialCount = toCount(input.materialCount)
  if (materialCount > 0) {
    const activityCount = toCount(input.activityCount)
    return {
      tone: 'materials',
      display: String(materialCount),
      label: '份课件资料',
      sub: activityCount > 0 ? `${activityCount} 次课堂活动` : '随时查阅',
      ringRatio: null
    }
  }

  const activityCount = toCount(input.activityCount)
  if (activityCount > 0) {
    return {
      tone: 'activities',
      display: String(activityCount),
      label: '次课堂活动',
      sub: null,
      ringRatio: null
    }
  }

  return { tone: 'idle', display: '—', label: '等待同步', sub: null, ringRatio: null }
}
