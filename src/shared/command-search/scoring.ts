import type { Course } from '../types'
import { shortStableId } from '../course-identity'
import type { HighlightSegment, PaletteMatchTier, PaletteScope } from './types'

export function normalizeSearchText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('zh-CN')
}

export function parsePaletteQuery(
  rawQuery: string,
  selectedScope: PaletteScope
): {
  commandMode: boolean
  effectiveScope: PaletteScope
  cleanQuery: string
  tokens: string[]
} {
  const trimmedStart = rawQuery.trimStart()
  const commandMode = trimmedStart.startsWith('>') || trimmedStart.startsWith('＞')
  const cleanQuery = commandMode ? trimmedStart.slice(1).trim() : trimmedStart.trim()
  const normalized = normalizeSearchText(cleanQuery)
  const tokens = normalized ? normalized.split(/\s+/).filter(Boolean) : []
  return {
    commandMode,
    effectiveScope: commandMode ? 'command' : selectedScope,
    cleanQuery,
    tokens
  }
}

export function splitHighlightSegments(
  text: string,
  tokens: readonly string[]
): HighlightSegment[] {
  if (!text || tokens.length === 0) {
    return [{ text, matched: false }]
  }
  const lower = text.toLocaleLowerCase('zh-CN')
  const normalizedTokens = [
    ...new Set(tokens.map((t) => t.trim().toLocaleLowerCase('zh-CN')).filter(Boolean))
  ]
  if (normalizedTokens.length === 0) {
    return [{ text, matched: false }]
  }

  const ranges: Array<[number, number]> = []
  for (const token of normalizedTokens) {
    let cursor = 0
    while (cursor < lower.length) {
      const idx = lower.indexOf(token, cursor)
      if (idx === -1) break
      ranges.push([idx, idx + token.length])
      cursor = idx + Math.max(1, token.length)
    }
  }

  if (ranges.length === 0) {
    return [{ text, matched: false }]
  }

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: Array<[number, number]> = []
  for (const [start, end] of ranges) {
    const prev = merged[merged.length - 1]
    if (!prev || start > prev[1]) {
      merged.push([start, end])
    } else if (end > prev[1]) {
      prev[1] = end
    }
  }

  const segments: HighlightSegment[] = []
  let pos = 0
  for (const [start, end] of merged) {
    if (start > pos) {
      segments.push({ text: text.slice(pos, start), matched: false })
    }
    segments.push({ text: text.slice(start, end), matched: true })
    pos = end
  }
  if (pos < text.length) {
    segments.push({ text: text.slice(pos), matched: false })
  }
  return segments
}

export function formatCompactDateTime(
  iso: string | null | undefined,
  includeTime = true
): string | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  const d = new Date(ms)
  const month = d.getMonth() + 1
  const day = d.getDate()
  if (!includeTime) return `${month}月${day}日`
  const hours = String(d.getHours()).padStart(2, '0')
  const minutes = String(d.getMinutes()).padStart(2, '0')
  return `${month}月${day}日 ${hours}:${minutes}`
}

export function getBaseCourseClassTag(course: Course): string {
  const className = course.className?.trim()
  if (className) return `教学班 ${className}`
  const clazzId = course.clazzId?.trim()
  if (clazzId) return `班级 ${clazzId}`
  const code = course.code?.trim()
  if (code) return `课程号 ${code}`
  return `ID ${shortStableId(course.id)}`
}

/**
 * 长教学班名称会在命令面板的徽标里被省略号截断。把短班级 ID 放到徽标
 * 开头，确保消歧标识本身始终可见，长名称只作为补充信息被裁切。
 */
export function getVisibleCourseClassTag(course: Course, fullTag: string): string {
  if (fullTag.length <= 18) return fullTag
  const clazzId = course.clazzId?.trim()
  if (clazzId && !fullTag.startsWith(`班级 ${clazzId}`)) {
    return `班级 ${clazzId} · ${fullTag}`
  }
  return fullTag
}

/**
 * Resolve compact distinguishing tags for courses. Normal unique tags stay short;
 * only when courses with the same name produce colliding tags do we progressively
 * append班级 / 课程号 / ID until every colliding course is distinct.
 */
export function resolveCourseCompactTags(
  courses: readonly Course[],
  duplicateCourseNames: ReadonlySet<string>
): Map<string, string> {
  const tags = new Map<string, string>()
  const byName = new Map<string, Course[]>()

  for (const course of courses) {
    tags.set(course.id, getBaseCourseClassTag(course))
    const key = normalizeSearchText(course.name)
    if (duplicateCourseNames.has(key)) {
      const list = byName.get(key) ?? []
      list.push(course)
      byName.set(key, list)
    }
  }

  const appendOnCollision = (
    group: Course[],
    nextPart: (course: Course, current: string) => string | null
  ): void => {
    const counts = new Map<string, number>()
    for (const course of group) {
      const tag = tags.get(course.id) ?? ''
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    for (const course of group) {
      const current = tags.get(course.id) ?? ''
      if ((counts.get(current) ?? 0) <= 1) continue
      const part = nextPart(course, current)
      if (part && !current.includes(part)) {
        tags.set(course.id, `${current} · ${part}`)
      }
    }
  }

  for (const group of byName.values()) {
    appendOnCollision(group, (course) => {
      const clazzId = course.clazzId?.trim()
      return clazzId ? `班级 ${clazzId}` : null
    })
    appendOnCollision(group, (course) => {
      const code = course.code?.trim()
      return code ? `课程号 ${code}` : null
    })
    appendOnCollision(group, (course) => {
      const ext = course.externalId?.trim()
      return ext ? `ID ${shortStableId(ext)}` : null
    })
    appendOnCollision(group, (course) => `ID ${shortStableId(course.id)}`)
  }

  return tags
}

export function formatCourseContext(
  course: Course | undefined,
  duplicateCourseNames: ReadonlySet<string>,
  courseTags: ReadonlyMap<string, string>,
  fallback: string
): string {
  if (!course) return fallback
  const nameKey = normalizeSearchText(course.name)
  if (duplicateCourseNames.has(nameKey)) {
    const tag = courseTags.get(course.id) ?? getBaseCourseClassTag(course)
    return `${course.name}（${tag}）`
  }
  return course.name
}

export function scoreCandidate(
  fullQuery: string,
  tokens: readonly string[],
  title: string,
  primaryContext: string,
  secondaryContext: string
): { score: number; tier: PaletteMatchTier } | null {
  const normTitle = normalizeSearchText(title)
  const normPrimary = normalizeSearchText(primaryContext)
  const normSecondary = normalizeSearchText(secondaryContext)

  let score = 0
  let allTokensInTitle = tokens.length > 0
  for (const token of tokens) {
    const inTitle = normTitle.indexOf(token)
    const inPrimary = normPrimary.indexOf(token)
    const inSecondary = normSecondary.indexOf(token)
    if (inTitle === -1 && inPrimary === -1 && inSecondary === -1) {
      return null
    }
    if (inTitle === -1) {
      allTokensInTitle = false
    }
    if (inTitle === 0) {
      score += 260
    } else if (inTitle > 0) {
      score += Math.max(150, 210 - Math.min(inTitle, 60))
    } else if (inPrimary === 0) {
      score += 120
    } else if (inPrimary > 0) {
      score += 95
    } else {
      score += 45
    }
  }

  let tier: PaletteMatchTier = allTokensInTitle ? 2 : 3
  if (fullQuery) {
    if (normTitle === fullQuery) {
      score += 1000
      tier = 0
    } else if (normTitle.startsWith(fullQuery)) {
      score += 650
      tier = 1
    } else if (normTitle.includes(fullQuery)) {
      score += 420
      tier = 2
    } else if (normPrimary.includes(fullQuery)) {
      score += 180
    }
  }

  return { score, tier }
}

export function extractBodySnippet(body: string, tokens: readonly string[]): string | null {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  if (!collapsed) return null
  const lower = normalizeSearchText(collapsed)
  let matchIdx = -1
  for (const token of tokens) {
    const idx = lower.indexOf(token)
    if (idx !== -1 && (matchIdx === -1 || idx < matchIdx)) {
      matchIdx = idx
    }
  }
  if (matchIdx === -1) return null
  const start = Math.max(0, matchIdx - 12)
  const end = Math.min(collapsed.length, matchIdx + 36)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < collapsed.length ? '…' : ''
  return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`
}
