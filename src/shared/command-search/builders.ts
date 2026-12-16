import type {
  AppNotice,
  Chapter,
  Course,
  CourseActivityDto,
  Exam,
  Material,
  StudyNote,
  Task
} from '../types'
import { getCourseClassLabel, shortStableId } from '../course-identity'
import { countMarkdownCheckboxes } from '../markdown'
import { materialTypeLabel } from '../materials'
import { STUDY_NOTE_KIND_LABEL, STUDY_NOTE_REVIEW_LABEL } from '../notes'
import { GROUP_LABELS } from './catalog'
import { ACTIVITY_KIND_LABEL, activityBadge, examBadge, taskBadge } from './domains'
import type { PaletteBuildContext, PaletteItemBuilders } from './internal'
import type { ActionDefinition, PageDefinition } from './internal'
import type {
  PaletteBadgeTone,
  PaletteGroupId,
  PaletteMatchTier,
  PaletteResultItem,
  PaletteScope
} from './types'
import {
  formatCompactDateTime,
  formatCourseContext,
  getBaseCourseClassTag,
  getVisibleCourseClassTag,
  normalizeSearchText
} from './scoring'

/**
 * Builds the per-domain candidate items. The context carries the pre-computed
 * lookup tables and signature counts, so every builder is a pure function of it.
 */
export function createPaletteBuilders(ctx: PaletteBuildContext): PaletteItemBuilders {
  const {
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
  } = ctx

  // Build candidate builders per scope so we can both rank and compute exact countsByScope
  const buildPageItem = (
    def: PageDefinition,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => ({
    id: `page-${def.target}`,
    group: 'page',
    groupLabel: GROUP_LABELS.page,
    scope: 'command',
    title: def.title,
    subtitle: def.subtitle,
    actionHint: '前往页面',
    shortcut: def.shortcut,
    target: { kind: 'page', target: def.target },
    score,
    matchTier
  })

  const buildActionItem = (
    def: ActionDefinition,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => ({
    id: `action-${def.actionId}`,
    group: 'action',
    groupLabel: GROUP_LABELS.action,
    scope: 'command',
    title: def.title,
    subtitle: def.subtitle,
    actionHint: '执行命令',
    shortcut: def.shortcut,
    target: { kind: 'action', actionId: def.actionId },
    score,
    matchTier
  })

  const buildCourseItem = (
    course: Course,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const isDuplicate = duplicateCourseNames.has(normalizeSearchText(course.name))
    const classTag = courseTags.get(course.id) ?? getBaseCourseClassTag(course)
    const codePart = course.code?.trim() ? `课程号 ${course.code.trim()}` : null
    const clazzPart =
      course.clazzId?.trim() && course.className?.trim() ? `班级 ${course.clazzId.trim()}` : null
    const subtitleParts = [
      course.teacher?.trim(),
      course.semester?.trim(),
      isDuplicate
        ? [
            codePart && !classTag.includes(codePart) ? codePart : null,
            clazzPart && !classTag.includes(clazzPart) ? clazzPart : null
          ]
            .filter(Boolean)
            .join(' · ')
        : course.className?.trim()
          ? `教学班 ${course.className.trim()}`
          : null
    ].filter(Boolean)

    return {
      id: `course-${course.id}`,
      group: 'course',
      groupLabel: GROUP_LABELS.course,
      scope: 'course',
      title: course.name,
      subtitle: subtitleParts.join(' · ') || getCourseClassLabel(course),
      badge: isDuplicate
        ? { text: getVisibleCourseClassTag(course, classTag), tone: 'accent' }
        : course.favorite
          ? { text: '已收藏', tone: 'info' }
          : undefined,
      secondaryBadge: isDuplicate && course.favorite ? { text: '已收藏', tone: 'info' } : undefined,
      actionHint: '进入课程',
      accentColor: course.color,
      target: { kind: 'course', course },
      score,
      matchTier
    }
  }

  const buildTaskItem = (
    task: Task,
    score: number,
    groupOverride?: 'urgent',
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const course = task.courseId ? courseById.get(task.courseId) : undefined
    const courseContext = formatCourseContext(
      course,
      duplicateCourseNames,
      courseTags,
      task.source === 'manual' ? '本地任务' : '未关联课程'
    )
    const dueLabel = getTaskDueLabel(task)
    const baseSig = `${task.courseId ?? ''}::${normalizeSearchText(task.title)}::${dueLabel}`
    const collides = (taskLabelSignatureCounts.get(baseSig) ?? 0) > 1
    let extraId: string | null = null
    if (collides) {
      const extShort = shortStableId(task.externalId || task.id)
      const extSig = `${baseSig}::${extShort}`
      const extUnique = (taskExtIdSignatureCounts.get(extSig) ?? 0) === 1
      extraId = `ID ${extUnique ? extShort : shortStableId(task.id)}`
    }

    const group: PaletteGroupId = groupOverride ?? 'task'
    return {
      id: groupOverride ? `urgent-task-${task.id}` : `task-${task.id}`,
      group,
      groupLabel: GROUP_LABELS[group],
      scope: 'task',
      title: task.title,
      subtitle: [courseContext, dueLabel, extraId].filter(Boolean).join(' · '),
      badge: taskBadge(task, now),
      actionHint: '查看详情',
      accentColor: course?.color,
      target: { kind: 'task', task },
      score,
      matchTier
    }
  }

  const buildChapterItem = (
    chapter: Chapter,
    score: number,
    matchedSectionLabel: string | null,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const course = courseById.get(chapter.courseId)
    const isDuplicate = course ? duplicateCourseNames.has(normalizeSearchText(course.name)) : false
    const courseContext = formatCourseContext(
      course,
      duplicateCourseNames,
      courseTags,
      '未关联课程'
    )
    const progressText =
      chapter.progress >= 100
        ? '已完成'
        : chapter.progress > 0
          ? `进度 ${Math.round(chapter.progress)}%`
          : null

    return {
      id: `chapter-${chapter.id}`,
      group: 'chapter',
      groupLabel: GROUP_LABELS.chapter,
      scope: 'chapter',
      title: chapter.title,
      subtitle: [
        courseContext,
        `第 ${chapter.sortOrder + 1} 章`,
        progressText,
        matchedSectionLabel ? `匹配小节：${matchedSectionLabel}` : null
      ]
        .filter(Boolean)
        .join(' · '),
      badge:
        isDuplicate && course
          ? {
              text: getVisibleCourseClassTag(
                course,
                courseTags.get(course.id) ?? getBaseCourseClassTag(course)
              ),
              tone: 'accent'
            }
          : undefined,
      actionHint: '定位章节',
      accentColor: course?.color,
      target: { kind: 'chapter', courseId: chapter.courseId, chapterId: chapter.id, chapter },
      score,
      matchTier
    }
  }

  const buildMaterialItem = (
    material: Material,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const course = courseById.get(material.courseId)
    const courseContext = formatCourseContext(
      course,
      duplicateCourseNames,
      courseTags,
      '未关联课程'
    )
    const typeLabel = materialTypeLabel(material)
    const folderPath = material.folderPath?.trim() || null
    const sameCourseKey = `${material.courseId}::${normalizeSearchText(material.name)}`
    const duplicateInSameCourse = (materialSameCourseNameCounts.get(sameCourseKey) ?? 0) > 1
    const updatedLabel = duplicateInSameCourse
      ? formatCompactDateTime(material.updatedAt, false)
      : null
    const dispSig = `${sameCourseKey}::${material.size?.trim() ?? ''}::${updatedLabel ?? ''}`
    const extraId =
      (materialDisplaySignatureCounts.get(dispSig) ?? 0) > 1
        ? `ID ${shortStableId(material.externalId || material.id)}`
        : null

    return {
      id: `material-${material.id}`,
      group: 'material',
      groupLabel: GROUP_LABELS.material,
      scope: 'material',
      title: material.name,
      subtitle: [courseContext, folderPath, material.size?.trim(), updatedLabel, extraId]
        .filter(Boolean)
        .join(' · '),
      badge: { text: typeLabel, tone: material.kind === 'folder' ? 'info' : 'default' },
      actionHint: '前往课程资料',
      accentColor: course?.color,
      target: { kind: 'material', material },
      score,
      matchTier
    }
  }

  const buildExamItem = (
    exam: Exam,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const rawCourseName = exam.courseName?.trim() || ''
    const isAmbiguousCourse =
      rawCourseName.length > 0 && duplicateCourseNames.has(normalizeSearchText(rawCourseName))
    const courseContext = rawCourseName
      ? isAmbiguousCourse
        ? `${rawCourseName}（同名多班）`
        : rawCourseName
      : '课程未标注'
    const startLabel = formatCompactDateTime(exam.startAt)
    const subtitleParts = [
      courseContext,
      startLabel ? `${startLabel} 开考` : null,
      exam.mode?.trim(),
      exam.answerStatus?.trim() && exam.answerStatus.trim() !== exam.examStatus.trim()
        ? exam.answerStatus.trim()
        : null
    ].filter(Boolean)

    return {
      id: `exam-${exam.id}`,
      group: 'exam',
      groupLabel: GROUP_LABELS.exam,
      scope: 'exam',
      title: exam.title,
      subtitle: subtitleParts.join(' · '),
      badge: examBadge(exam),
      actionHint: '查看考试',
      target: { kind: 'exam', exam },
      score,
      matchTier
    }
  }

  const buildNoticeItem = (
    notice: AppNotice,
    score: number,
    snippet: string | null,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const rawCourseName = notice.courseName?.trim() || ''
    const courseContext = rawCourseName
      ? duplicateCourseNames.has(normalizeSearchText(rawCourseName))
        ? `${rawCourseName}（同名多班）`
        : rawCourseName
      : null
    const dateLabel = formatCompactDateTime(notice.publishedAt, false)

    return {
      id: `notice-${notice.id}`,
      group: 'notice',
      groupLabel: GROUP_LABELS.notice,
      scope: 'notice',
      title: notice.title,
      subtitle: [courseContext, notice.sender?.trim(), dateLabel, snippet]
        .filter(Boolean)
        .join(' · '),
      badge: notice.read === false ? { text: '未读', tone: 'info' } : undefined,
      actionHint: notice.url ? '打开原链接' : '查看通知',
      target: { kind: 'notice', notice },
      score,
      matchTier
    }
  }

  const buildNoteItem = (
    note: StudyNote,
    score: number,
    snippet: string | null,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const course = note.courseId ? courseById.get(note.courseId) : undefined
    const chapter = note.chapterId ? chapterById.get(note.chapterId) : undefined
    const checklist = countMarkdownCheckboxes(note.content)
    const badge: { text: string; tone: PaletteBadgeTone } =
      note.reviewState === 'to_review'
        ? { text: STUDY_NOTE_REVIEW_LABEL.to_review, tone: 'warning' }
        : note.reviewState === 'mastered'
          ? { text: STUDY_NOTE_REVIEW_LABEL.mastered, tone: 'success' }
          : { text: STUDY_NOTE_KIND_LABEL[note.kind], tone: 'default' }
    const secondaryBadge: { text: string; tone: PaletteBadgeTone } | undefined =
      checklist.total > 0
        ? { text: `清单 ${checklist.checked}/${checklist.total}`, tone: 'info' }
        : note.pinned
          ? { text: '置顶', tone: 'accent' }
          : undefined

    const subtitle = [
      course?.name ?? '未关联课程',
      chapter?.title,
      note.tags.length > 0 ? note.tags.map((t) => `#${t}`).join(' ') : null,
      snippet
    ]
      .filter(Boolean)
      .join(' · ')

    return {
      id: `note-${note.id}`,
      group: 'note',
      groupLabel: GROUP_LABELS.note,
      scope: 'note',
      title: note.title,
      subtitle,
      badge,
      secondaryBadge,
      actionHint: '打开笔记',
      accentColor: course?.color,
      target: { kind: 'note', note },
      score,
      matchTier
    }
  }

  const buildActivityItem = (
    activity: CourseActivityDto,
    score: number,
    matchTier?: PaletteMatchTier
  ): PaletteResultItem => {
    const rawCourseName = activity.courseName?.trim() || ''
    const course = activity.courseId ? courseById.get(activity.courseId) : undefined
    const courseContext = rawCourseName
      ? duplicateCourseNames.has(normalizeSearchText(rawCourseName))
        ? `${rawCourseName}（同名多班）`
        : rawCourseName
      : (course?.name ?? '课程未标注')
    const startLabel = formatCompactDateTime(activity.startAt)
    const endLabel = formatCompactDateTime(activity.endAt)
    const windowLabel =
      startLabel && endLabel
        ? `${startLabel} — ${endLabel}`
        : startLabel
          ? `${startLabel} 开始`
          : null

    return {
      id: `activity-${activity.id}`,
      group: 'activity',
      groupLabel: GROUP_LABELS.activity,
      scope: 'activity',
      title: activity.title,
      subtitle: [
        courseContext,
        ACTIVITY_KIND_LABEL[activity.kind],
        activity.participationLabel?.trim(),
        windowLabel
      ]
        .filter(Boolean)
        .join(' · '),
      badge: activityBadge(activity),
      actionHint: '查看课堂活动',
      accentColor: course?.color,
      target: { kind: 'activity', activity },
      score,
      matchTier
    }
  }

  const PAGE_STEP = 60
  const buildLoadMoreItem = (
    group: Exclude<PaletteGroupId, 'urgent'>,
    targetScope: Exclude<PaletteScope, 'all'>,
    shownCount: number,
    totalCount: number
  ): PaletteResultItem => {
    const remaining = totalCount - shownCount
    const nextBatch = Math.min(PAGE_STEP, remaining)
    const nextLimit = shownCount + nextBatch
    return {
      id: `load-more-${group}`,
      group,
      groupLabel: GROUP_LABELS[group],
      scope: targetScope,
      title: `加载更多${GROUP_LABELS[group]}（已显示 ${shownCount} / ${totalCount}）`,
      subtitle: `继续加载剩余 ${nextBatch} 条，共 ${totalCount} 条`,
      actionHint: '加载更多',
      target: { kind: 'load_more', scope: targetScope, nextLimit },
      score: 0
    }
  }
  return {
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
  }
}
