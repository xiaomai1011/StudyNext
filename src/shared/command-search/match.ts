import { getCourseClassLabel } from '../course-identity'
import { extractMarkdownPlainText } from '../markdown'
import { materialTypeLabel } from '../materials'
import { STUDY_NOTE_KIND_LABEL, STUDY_NOTE_REVIEW_LABEL } from '../notes'
import { COMMAND_GROUP_ORDER, CONTENT_GROUP_ORDER, GROUP_LABELS, PAGE_DEFINITIONS } from './catalog'
import {
  ACTIVITY_KIND_LABEL,
  ACTIVITY_STATUS_LABEL,
  activityStatusBoost,
  examUrgencyRank,
  sortActivitiesDomain,
  sortCoursesDomain,
  sortTasksDomain,
  taskBadge,
  taskUrgencyRank
} from './domains'
import type { MatchedByGroup, PaletteSearchContext } from './internal'
import { extractBodySnippet, normalizeSearchText, scoreCandidate } from './scoring'
import {
  PALETTE_SCOPES,
  type PaletteGroupId,
  type PaletteResultItem,
  type PaletteScope,
  type PaletteSearchOutput
} from './types'

/**
 * Scores every candidate in every category for a non-empty query. Results are
 * bucketed per group; nothing is truncated here.
 */
export function collectMatches(ctx: PaletteSearchContext): MatchedByGroup {
  const { input, parsed, fullQuery, now, nowMs } = ctx
  const { courseById, chapterById, dedupedMaterials, allNotes, allActivities, activeActions } = ctx
  const { builders } = ctx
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
    buildActivityItem
  } = builders

  // Non-empty query: score all items across every category without pre-truncation
  const matchedByGroup: Record<
    Exclude<PaletteGroupId, 'urgent' | 'recent'>,
    PaletteResultItem[]
  > = {
    course: [],
    task: [],
    exam: [],
    chapter: [],
    material: [],
    note: [],
    notice: [],
    activity: [],
    page: [],
    action: []
  }

  // 1. Pages & Actions
  for (const def of PAGE_DEFINITIONS) {
    const scored = scoreCandidate(fullQuery, parsed.tokens, def.title, def.keywords, def.subtitle)
    if (scored !== null) {
      matchedByGroup.page.push(buildPageItem(def, scored.score, scored.tier))
    }
  }
  for (const def of activeActions) {
    const scored = scoreCandidate(fullQuery, parsed.tokens, def.title, def.keywords, def.subtitle)
    if (scored !== null) {
      matchedByGroup.action.push(buildActionItem(def, scored.score, scored.tier))
    }
  }

  // 2. Courses (always computed unless in strict `>` commandMode)
  if (!parsed.commandMode) {
    for (const course of input.courses) {
      const primary = [
        course.teacher,
        course.semester,
        course.className,
        course.code,
        course.clazzId,
        getCourseClassLabel(course)
      ]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, course.name, primary, course.category)
      if (scored !== null) {
        const favoriteBoost = course.favorite ? 15 : 0
        matchedByGroup.course.push(
          buildCourseItem(course, scored.score + favoriteBoost, scored.tier)
        )
      }
    }

    // 3. Tasks
    for (const task of input.tasks) {
      const course = task.courseId ? courseById.get(task.courseId) : undefined
      const badge = taskBadge(task, now)
      const primary = [
        course?.name,
        course ? getCourseClassLabel(course) : null,
        course?.teacher,
        badge.text
      ]
        .filter(Boolean)
        .join(' ')
      const secondary = [task.description, task.platformStatus, task.teacherFeedback]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, task.title, primary, secondary)
      if (scored !== null) {
        const urgencyBoost = Math.max(0, 40 - taskUrgencyRank(task, now) * 5)
        matchedByGroup.task.push(
          buildTaskItem(task, scored.score + urgencyBoost, undefined, scored.tier)
        )
      }
    }

    // 4. Chapters (including nested sections!)
    for (const chapter of input.chapters) {
      const course = courseById.get(chapter.courseId)
      const sectionLabels = chapter.sections.map((section) =>
        section.number?.trim() ? `${section.number.trim()} ${section.title}` : section.title
      )
      const primary = [
        course?.name,
        course ? getCourseClassLabel(course) : null,
        `第 ${chapter.sortOrder + 1} 章`,
        ...sectionLabels
      ]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, chapter.title, primary, '')
      if (scored !== null) {
        let matchedSectionLabel: string | null = null
        const normChapterTitle = normalizeSearchText(chapter.title)
        const allInChapterTitle = parsed.tokens.every((token) => normChapterTitle.includes(token))
        if (!allInChapterTitle) {
          for (const label of sectionLabels) {
            const normLabel = normalizeSearchText(label)
            if (parsed.tokens.some((token) => normLabel.includes(token))) {
              matchedSectionLabel = label
              break
            }
          }
        }
        matchedByGroup.chapter.push(
          buildChapterItem(chapter, scored.score, matchedSectionLabel, scored.tier)
        )
      }
    }

    // 5. Materials (deduplicated exact rows only)
    for (const material of dedupedMaterials) {
      const course = courseById.get(material.courseId)
      const typeLabel = materialTypeLabel(material)
      const primary = [
        course?.name,
        course ? getCourseClassLabel(course) : null,
        material.folderPath?.trim() ?? null,
        typeLabel,
        material.fileType
      ]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(
        fullQuery,
        parsed.tokens,
        material.name,
        primary,
        material.size ?? ''
      )
      if (scored !== null) {
        matchedByGroup.material.push(buildMaterialItem(material, scored.score, scored.tier))
      }
    }

    // 6. Exams
    for (const exam of input.exams) {
      const primary = [exam.courseName, exam.examStatus, exam.answerStatus, exam.mode]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, exam.title, primary, exam.score ?? '')
      if (scored !== null) {
        const urgencyBoost = Math.max(0, 20 - examUrgencyRank(exam, nowMs) * 8)
        matchedByGroup.exam.push(buildExamItem(exam, scored.score + urgencyBoost, scored.tier))
      }
    }

    // 6b. Course activities (class check-in & interaction status)
    for (const activity of allActivities) {
      const course = activity.courseId ? courseById.get(activity.courseId) : undefined
      const primary = [
        activity.courseName,
        course?.name,
        course ? getCourseClassLabel(course) : null,
        ACTIVITY_KIND_LABEL[activity.kind],
        ACTIVITY_STATUS_LABEL[activity.status],
        activity.participationLabel
      ]
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, activity.title, primary, '')
      if (scored !== null) {
        matchedByGroup.activity.push(
          buildActivityItem(activity, scored.score + activityStatusBoost(activity), scored.tier)
        )
      }
    }

    // 7. Notices (including body matching & snippet)
    for (const notice of input.notices) {
      const primary = [notice.courseName, notice.sender, notice.read === false ? '未读' : '']
        .filter(Boolean)
        .join(' ')
      const scored = scoreCandidate(fullQuery, parsed.tokens, notice.title, primary, notice.body)
      if (scored !== null) {
        const normTitle = normalizeSearchText(notice.title)
        const allInTitle = parsed.tokens.every((token) => normTitle.includes(token))
        const snippet = allInTitle ? null : extractBodySnippet(notice.body, parsed.tokens)
        const unreadBoost = notice.read === false ? 20 : 0
        matchedByGroup.notice.push(
          buildNoticeItem(notice, scored.score + unreadBoost, snippet, scored.tier)
        )
      }
    }

    // 8. Study Notes (title, tags, course/chapter context, and Markdown plain text)
    for (const note of allNotes) {
      const course = note.courseId ? courseById.get(note.courseId) : undefined
      const chapter = note.chapterId ? chapterById.get(note.chapterId) : undefined
      const primary = [
        course?.name,
        chapter?.title,
        STUDY_NOTE_KIND_LABEL[note.kind],
        note.reviewState !== 'none' ? STUDY_NOTE_REVIEW_LABEL[note.reviewState] : null,
        ...note.tags
      ]
        .filter(Boolean)
        .join(' ')
      const plainBody = extractMarkdownPlainText(note.content, 4000)
      const scored = scoreCandidate(fullQuery, parsed.tokens, note.title, primary, plainBody)
      if (scored !== null) {
        const normTitle = normalizeSearchText(note.title)
        const allInTitle = parsed.tokens.every((token) => normTitle.includes(token))
        const snippet = allInTitle ? null : extractBodySnippet(plainBody, parsed.tokens)
        const boost = (note.pinned ? 14 : 0) + (note.reviewState === 'to_review' ? 12 : 0)
        matchedByGroup.note.push(buildNoteItem(note, scored.score + boost, snippet, scored.tier))
      }
    }
  }

  const compareTierAndScore = (a: PaletteResultItem, b: PaletteResultItem): number => {
    const tierDiff = (a.matchTier ?? 3) - (b.matchTier ?? 3)
    if (tierDiff !== 0) return tierDiff
    return b.score - a.score
  }

  // Sort within each group by exact/prefix tier first, then score desc, then domain tie-breaker
  matchedByGroup.course.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'course' && b.target.kind === 'course') {
      return sortCoursesDomain(a.target.course, b.target.course)
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.task.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'task' && b.target.kind === 'task') {
      return sortTasksDomain(a.target.task, b.target.task, now)
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.chapter.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'chapter' && b.target.kind === 'chapter') {
      return a.target.chapter.sortOrder - b.target.chapter.sortOrder
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.material.sort(
    (a, b) => compareTierAndScore(a, b) || a.title.localeCompare(b.title, 'zh-CN')
  )
  matchedByGroup.exam.sort(
    (a, b) => compareTierAndScore(a, b) || a.title.localeCompare(b.title, 'zh-CN')
  )
  matchedByGroup.notice.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'notice' && b.target.kind === 'notice') {
      return b.target.notice.publishedAt.localeCompare(a.target.notice.publishedAt)
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.activity.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'activity' && b.target.kind === 'activity') {
      return sortActivitiesDomain(a.target.activity, b.target.activity)
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.note.sort((a, b) => {
    const rank = compareTierAndScore(a, b)
    if (rank !== 0) return rank
    if (a.target.kind === 'note' && b.target.kind === 'note') {
      return b.target.note.updatedAt.localeCompare(a.target.note.updatedAt)
    }
    return a.title.localeCompare(b.title, 'zh-CN')
  })
  matchedByGroup.page.sort(compareTierAndScore)
  matchedByGroup.action.sort(compareTierAndScore)
  return matchedByGroup
}

/**
 * Orders groups contiguously so headers NEVER fragment or repeat, then applies the
 * per-group preview limit and appends the expand / load-more affordances.
 */
export function assembleResults(
  ctx: PaletteSearchContext,
  matchedByGroup: MatchedByGroup
): PaletteSearchOutput {
  const { parsed, groupPreviewLimit, scopeLimit } = ctx
  const { buildLoadMoreItem } = ctx.builders

  const commandCount = matchedByGroup.page.length + matchedByGroup.action.length
  const totalAll =
    matchedByGroup.course.length +
    matchedByGroup.task.length +
    matchedByGroup.chapter.length +
    matchedByGroup.material.length +
    matchedByGroup.note.length +
    matchedByGroup.exam.length +
    matchedByGroup.notice.length +
    matchedByGroup.activity.length +
    commandCount

  const countsByScope: Record<PaletteScope, number> = {
    all: totalAll,
    course: matchedByGroup.course.length,
    task: matchedByGroup.task.length,
    chapter: matchedByGroup.chapter.length,
    material: matchedByGroup.material.length,
    note: matchedByGroup.note.length,
    exam: matchedByGroup.exam.length,
    notice: matchedByGroup.notice.length,
    activity: matchedByGroup.activity.length,
    command: commandCount
  }

  const activeGroups: Array<Exclude<PaletteGroupId, 'urgent' | 'recent'>> =
    parsed.effectiveScope === 'command'
      ? ['action', 'page']
      : parsed.effectiveScope === 'all'
        ? [
            'course',
            'task',
            'exam',
            'chapter',
            'material',
            'note',
            'notice',
            'activity',
            'page',
            'action'
          ]
        : [parsed.effectiveScope]

  // Order groups contiguously so headers NEVER fragment or repeat.
  // True normalized exact title matches (tier 0) strictly outrank prefix (tier 1),
  // title substring (tier 2), and context matches (tier 3) across all groups.
  const nonEmptyGroups = activeGroups.filter((group) => matchedByGroup[group].length > 0)
  nonEmptyGroups.sort((a, b) => {
    const aTopTier = matchedByGroup[a][0]?.matchTier ?? 3
    const bTopTier = matchedByGroup[b][0]?.matchTier ?? 3
    if (aTopTier !== bTopTier) return aTopTier - bTopTier
    if (parsed.effectiveScope === 'command') {
      return (COMMAND_GROUP_ORDER[a] ?? 9) - (COMMAND_GROUP_ORDER[b] ?? 9)
    }
    return CONTENT_GROUP_ORDER[a] - CONTENT_GROUP_ORDER[b]
  })

  const items: PaletteResultItem[] = []
  const perGroupLimit = parsed.effectiveScope === 'all' ? groupPreviewLimit : scopeLimit
  const scopeLabelMap = new Map(PALETTE_SCOPES.map((s) => [s.id, s.label]))

  for (const group of nonEmptyGroups) {
    const list = matchedByGroup[group]
    const visible = list.slice(0, perGroupLimit)
    items.push(...visible)
    if (list.length > perGroupLimit) {
      const targetScope: Exclude<PaletteScope, 'all'> =
        group === 'page' || group === 'action' ? 'command' : group
      if (parsed.effectiveScope === 'all') {
        items.push({
          id: `expand-${group}`,
          group,
          groupLabel: GROUP_LABELS[group],
          scope: targetScope,
          title: `查看全部 ${list.length} 条${GROUP_LABELS[group]}`,
          subtitle: `切换至「${scopeLabelMap.get(targetScope) ?? GROUP_LABELS[group]}」分类查看完整结果`,
          actionHint: '展开分类',
          target: { kind: 'expand_scope', scope: targetScope },
          score: 0
        })
      } else {
        items.push(buildLoadMoreItem(group, targetScope, visible.length, list.length))
      }
    }
  }

  const currentScopeTotal = countsByScope[parsed.effectiveScope]
  const otherScopeMatchCount =
    parsed.effectiveScope !== 'all' && currentScopeTotal === 0 ? totalAll : 0

  return {
    commandMode: parsed.commandMode,
    effectiveScope: parsed.effectiveScope,
    cleanQuery: parsed.cleanQuery,
    tokens: parsed.tokens,
    items,
    totalMatches: currentScopeTotal,
    countsByScope,
    otherScopeMatchCount
  }
}
