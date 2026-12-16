import type { Task } from '../types'
import { shortStableId } from '../course-identity'
import { isDueAtUnknown } from '../domain'
import { browseResults } from './browse'
import { createPaletteBuilders } from './builders'
import { ACTION_DEFINITIONS } from './catalog'
import { deduplicateMaterials } from './domains'
import type { PaletteSearchContext } from './internal'
import { assembleResults, collectMatches } from './match'
import {
  formatCompactDateTime,
  normalizeSearchText,
  parsePaletteQuery,
  resolveCourseCompactTags
} from './scoring'
import type { PaletteActionId, PaletteSearchInput, PaletteSearchOutput } from './types'

export * from './types'
export { normalizeSearchText, parsePaletteQuery, splitHighlightSegments } from './scoring'

export function searchCommandPalette(input: PaletteSearchInput): PaletteSearchOutput {
  const now = input.now ?? new Date()
  const nowMs = now.getTime()
  const groupPreviewLimit = input.groupPreviewLimit ?? 5
  const scopeLimit = input.scopeLimit ?? 60
  const parsed = parsePaletteQuery(input.query, input.scope)
  const fullQuery = normalizeSearchText(parsed.cleanQuery)

  const courseById = new Map(input.courses.map((course) => [course.id, course]))

  const courseNameCounts = new Map<string, number>()
  for (const course of input.courses) {
    const key = normalizeSearchText(course.name)
    courseNameCounts.set(key, (courseNameCounts.get(key) ?? 0) + 1)
  }
  const duplicateCourseNames = new Set(
    [...courseNameCounts.entries()].filter(([, count]) => count > 1).map(([name]) => name)
  )
  const courseTags = resolveCourseCompactTags(input.courses, duplicateCourseNames)

  const getTaskDueLabel = (task: Task): string =>
    isDueAtUnknown(task.dueAt) ? '截止待确认' : `${formatCompactDateTime(task.dueAt)} 截止`

  const taskLabelSignatureCounts = new Map<string, number>()
  const taskExtIdSignatureCounts = new Map<string, number>()
  for (const task of input.tasks) {
    const baseSig = `${task.courseId ?? ''}::${normalizeSearchText(task.title)}::${getTaskDueLabel(task)}`
    taskLabelSignatureCounts.set(baseSig, (taskLabelSignatureCounts.get(baseSig) ?? 0) + 1)
    const extShort = shortStableId(task.externalId || task.id)
    const extSig = `${baseSig}::${extShort}`
    taskExtIdSignatureCounts.set(extSig, (taskExtIdSignatureCounts.get(extSig) ?? 0) + 1)
  }

  const dedupedMaterials = deduplicateMaterials(input.materials)
  const materialSameCourseNameCounts = new Map<string, number>()
  const materialDisplaySignatureCounts = new Map<string, number>()
  for (const material of dedupedMaterials) {
    const nameKey = `${material.courseId}::${normalizeSearchText(material.name)}`
    materialSameCourseNameCounts.set(nameKey, (materialSameCourseNameCounts.get(nameKey) ?? 0) + 1)
  }
  for (const material of dedupedMaterials) {
    const nameKey = `${material.courseId}::${normalizeSearchText(material.name)}`
    const dupName = (materialSameCourseNameCounts.get(nameKey) ?? 0) > 1
    const updatedLabel = dupName ? (formatCompactDateTime(material.updatedAt, false) ?? '') : ''
    const dispSig = `${nameKey}::${material.size?.trim() ?? ''}::${updatedLabel}`
    materialDisplaySignatureCounts.set(
      dispSig,
      (materialDisplaySignatureCounts.get(dispSig) ?? 0) + 1
    )
  }

  const isActionAvailable = (id: PaletteActionId): boolean => {
    if (!input.availableActions) return true
    const explicit = input.availableActions[id]
    return explicit !== false
  }
  const allNotes = input.notes ?? []
  const allActivities = input.activities ?? []
  const chapterById = new Map(input.chapters.map((chapter) => [chapter.id, chapter]))

  const builders = createPaletteBuilders({
    now,
    courseById,
    chapterById,
    duplicateCourseNames,
    courseTags,
    taskLabelSignatureCounts,
    taskExtIdSignatureCounts,
    materialSameCourseNameCounts,
    materialDisplaySignatureCounts,
    getTaskDueLabel
  })

  const ctx: PaletteSearchContext = {
    input,
    parsed,
    fullQuery,
    now,
    nowMs,
    groupPreviewLimit,
    scopeLimit,
    courseById,
    chapterById,
    duplicateCourseNames,
    courseTags,
    dedupedMaterials,
    allNotes,
    allActivities,
    activeActions: ACTION_DEFINITIONS.filter((def) => isActionAvailable(def.actionId)),
    getTaskDueLabel,
    materialSameCourseNameCounts,
    materialDisplaySignatureCounts,
    taskLabelSignatureCounts,
    taskExtIdSignatureCounts,
    builders
  }

  if (parsed.tokens.length === 0) return browseResults(ctx)
  return assembleResults(ctx, collectMatches(ctx))
}
