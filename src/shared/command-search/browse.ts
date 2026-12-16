import type { Material } from '../types'
import { isTaskActionable } from '../task-state'
import type { PaletteSearchContext } from './internal'
import { GROUP_LABELS, PAGE_DEFINITIONS } from './catalog'
import {
  examUrgencyRank,
  sortActivitiesDomain,
  sortCoursesDomain,
  sortTasksDomain
} from './domains'
import type { PaletteResultItem, PaletteScope, PaletteSearchOutput } from './types'

/**
 * Empty-query mode: an intentional landing / category browse view
 * (never a noisy 60-item dump).
 */
export function browseResults(ctx: PaletteSearchContext): PaletteSearchOutput {
  const { input, parsed, now, nowMs, scopeLimit } = ctx
  const { dedupedMaterials, allNotes, allActivities, activeActions, builders } = ctx
  const {
    buildPageItem,
    buildActionItem,
    buildCourseItem,
    buildTaskItem,
    buildChapterItem,
    buildMaterialItem,
    buildExamItem,
    buildNoticeItem,
    buildNoteItem,
    buildActivityItem,
    buildLoadMoreItem
  } = builders
  const courseById = ctx.courseById

  const countsByScope: Record<PaletteScope, number> = {
    all:
      input.courses.length +
      input.tasks.length +
      input.chapters.length +
      dedupedMaterials.length +
      allNotes.length +
      input.exams.length +
      input.notices.length +
      allActivities.length +
      PAGE_DEFINITIONS.length +
      activeActions.length,
    course: input.courses.length,
    task: input.tasks.length,
    chapter: input.chapters.length,
    material: dedupedMaterials.length,
    note: allNotes.length,
    exam: input.exams.length,
    notice: input.notices.length,
    activity: allActivities.length,
    command: PAGE_DEFINITIONS.length + activeActions.length
  }

  if (parsed.effectiveScope === 'command') {
    const items: PaletteResultItem[] = [
      ...activeActions.map((def, idx) => buildActionItem(def, 100 - idx)),
      ...PAGE_DEFINITIONS.map((def, idx) => buildPageItem(def, 50 - idx))
    ]
    return {
      commandMode: parsed.commandMode,
      effectiveScope: parsed.effectiveScope,
      cleanQuery: parsed.cleanQuery,
      tokens: [],
      items,
      totalMatches: items.length,
      countsByScope,
      otherScopeMatchCount: 0
    }
  }

  if (parsed.effectiveScope === 'all') {
    const urgentTasks = [...input.tasks]
      .filter((task) => isTaskActionable(task))
      .sort((a, b) => sortTasksDomain(a, b, now))
      .slice(0, 3)

    const landingUrgent: PaletteResultItem[] =
      urgentTasks.length > 0
        ? urgentTasks.map((task, idx) => buildTaskItem(task, 30 - idx, 'urgent'))
        : [...input.courses]
            .sort(sortCoursesDomain)
            .slice(0, 3)
            .map((course, idx) => ({
              ...buildCourseItem(course, 30 - idx),
              id: `urgent-course-${course.id}`,
              group: 'urgent' as const,
              groupLabel: GROUP_LABELS.urgent
            }))

    const landingActions = activeActions
      .filter((def) => !def.commandOnlyInEmpty)
      .map((def, idx) => buildActionItem(def, 20 - idx))

    const landingPages = PAGE_DEFINITIONS.map((def, idx) => buildPageItem(def, 10 - idx))

    const items = [...landingUrgent, ...landingPages, ...landingActions]
    return {
      commandMode: false,
      effectiveScope: 'all',
      cleanQuery: '',
      tokens: [],
      items,
      totalMatches: items.length,
      countsByScope,
      otherScopeMatchCount: 0
    }
  }

  // Specific content scope browse with empty query
  let items: PaletteResultItem[] = []
  let scopeTotal = 0
  if (parsed.effectiveScope === 'course') {
    const sorted = [...input.courses].sort(sortCoursesDomain)
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((course, idx) => buildCourseItem(course, scopeLimit - idx))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('course', 'course', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'task') {
    const sorted = [...input.tasks].sort((a, b) => sortTasksDomain(a, b, now))
    scopeTotal = sorted.length
    items = sorted.slice(0, scopeLimit).map((task, idx) => buildTaskItem(task, scopeLimit - idx))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('task', 'task', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'chapter') {
    const sorted = [...input.chapters].sort((a, b) => {
      const ca = courseById.get(a.courseId)?.name ?? ''
      const cb = courseById.get(b.courseId)?.name ?? ''
      return ca.localeCompare(cb, 'zh-CN') || a.sortOrder - b.sortOrder
    })
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((chapter, idx) => buildChapterItem(chapter, scopeLimit - idx, null))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('chapter', 'chapter', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'material') {
    const sorted = [...dedupedMaterials].sort((a, b) => {
      const kindOrder = (m: Material) => (m.kind === 'folder' ? 0 : m.kind === 'file' ? 1 : 2)
      return kindOrder(a) - kindOrder(b) || b.updatedAt.localeCompare(a.updatedAt)
    })
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((material, idx) => buildMaterialItem(material, scopeLimit - idx))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('material', 'material', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'note') {
    const sorted = [...allNotes].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.reviewState !== b.reviewState) {
        if (a.reviewState === 'to_review') return -1
        if (b.reviewState === 'to_review') return 1
      }
      return b.updatedAt.localeCompare(a.updatedAt)
    })
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((note, idx) => buildNoteItem(note, scopeLimit - idx, null))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('note', 'note', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'exam') {
    const sorted = [...input.exams].sort((a, b) => {
      const rankDiff = examUrgencyRank(a, nowMs) - examUrgencyRank(b, nowMs)
      if (rankDiff !== 0) return rankDiff
      return (a.startAt ?? '').localeCompare(b.startAt ?? '')
    })
    scopeTotal = sorted.length
    items = sorted.slice(0, scopeLimit).map((exam, idx) => buildExamItem(exam, scopeLimit - idx))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('exam', 'exam', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'notice') {
    const sorted = [...input.notices].sort((a, b) => {
      const aUnread = a.read === false ? 0 : 1
      const bUnread = b.read === false ? 0 : 1
      if (aUnread !== bUnread) return aUnread - bUnread
      return b.publishedAt.localeCompare(a.publishedAt)
    })
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((notice, idx) => buildNoticeItem(notice, scopeLimit - idx, null))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('notice', 'notice', items.length, sorted.length))
    }
  } else if (parsed.effectiveScope === 'activity') {
    const sorted = [...allActivities].sort(sortActivitiesDomain)
    scopeTotal = sorted.length
    items = sorted
      .slice(0, scopeLimit)
      .map((activity, idx) => buildActivityItem(activity, scopeLimit - idx))
    if (sorted.length > scopeLimit) {
      items.push(buildLoadMoreItem('activity', 'activity', items.length, sorted.length))
    }
  }

  return {
    commandMode: false,
    effectiveScope: parsed.effectiveScope,
    cleanQuery: '',
    tokens: [],
    items,
    totalMatches: scopeTotal,
    countsByScope,
    otherScopeMatchCount: 0
  }
}
