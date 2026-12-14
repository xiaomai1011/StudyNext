import type { CourseScoreOverviewDto } from '@shared/types'

export function isNewerOverview(
  candidate: CourseScoreOverviewDto,
  existing: CourseScoreOverviewDto | undefined
): boolean {
  if (!existing) return true
  if (existing.availability !== 'unavailable' && candidate.availability === 'unavailable') {
    return false
  }
  return candidate.checkedAt >= existing.checkedAt
}

export function mergeScoreOverviews(
  current: Readonly<Record<string, CourseScoreOverviewDto>>,
  incoming: Readonly<Record<string, CourseScoreOverviewDto>> | undefined
): Record<string, CourseScoreOverviewDto> {
  if (!incoming) return { ...current }
  let changed = false
  const next: Record<string, CourseScoreOverviewDto> = { ...current }
  for (const [courseId, overview] of Object.entries(incoming)) {
    if (!isNewerOverview(overview, next[courseId])) continue
    if (next[courseId] === overview) continue
    next[courseId] = overview
    changed = true
  }
  return changed ? next : { ...current }
}
