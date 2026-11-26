import type {
  AppNotice,
  Chapter,
  Course,
  Exam,
  Material,
  StudyNote,
  StudyNoteKind,
  StudyNoteReviewState,
  StudyNoteUpsertInput,
  StudyPoint,
  Task,
  TaskKind,
  TaskPriority
} from './types'
import { isDueAtUnknown } from './domain'
import { countMarkdownCheckboxes, extractMarkdownPlainText } from './markdown'
import { getTaskScoreView } from './task-state'

export const STUDY_NOTE_KIND_LABEL: Record<StudyNoteKind, string> = {
  lecture: '课堂笔记',
  review: '复习提纲',
  draft: '作业草稿',
  mistake: '错题与批语'
}

export const STUDY_NOTE_REVIEW_LABEL: Record<StudyNoteReviewState, string> = {
  none: '普通',
  to_review: '待复习',
  mastered: '已掌握'
}

export type StudyNoteFilterKind = 'all' | StudyNoteKind
export type StudyNoteReviewFilter = 'all' | 'to_review' | 'mastered' | 'pinned'

export interface StudyNoteFilterOptions {
  courseId?: string | null | undefined
  kind?: StudyNoteFilterKind | undefined
  review?: StudyNoteReviewFilter | undefined
  query?: string | undefined
  chapterId?: string | null | undefined
  taskId?: string | null | undefined
  examId?: string | null | undefined
  materialId?: string | null | undefined
}

export interface StudyNoteContextRefs {
  courses?: readonly Course[] | undefined
  chapters?: readonly Chapter[] | undefined
  tasks?: readonly Task[] | undefined
  exams?: readonly Exam[] | undefined
  materials?: readonly Material[] | undefined
}

export interface NoticeTaskDraft {
  title: string
  description: string
  courseId: string | null
  kind: TaskKind
  priority: TaskPriority
  dueAt: string
}

export function normalizeStudyNoteTags(tags: readonly string[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 24)
    if (!cleaned) continue
    const key = cleaned.toLocaleLowerCase('zh-CN')
    if (seen.has(key)) continue
    seen.add(key)
    result.push(cleaned)
    if (result.length >= 12) break
  }
  return result
}

export function filterAndSortStudyNotes(
  notes: readonly StudyNote[],
  options: StudyNoteFilterOptions = {}
): StudyNote[] {
  const kind = options.kind ?? 'all'
  const review = options.review ?? 'all'
  const needle = (options.query ?? '').trim().toLocaleLowerCase('zh-CN')

  return notes
    .filter((note) => {
      if (options.courseId !== undefined && note.courseId !== options.courseId) return false
      if (options.chapterId && note.chapterId !== options.chapterId) return false
      if (options.taskId && note.taskId !== options.taskId) return false
      if (options.examId && note.examId !== options.examId) return false
      if (options.materialId && note.materialId !== options.materialId) return false
      if (kind !== 'all' && note.kind !== kind) return false
      if (review === 'pinned' && !note.pinned) return false
      if (review === 'to_review' && note.reviewState !== 'to_review') return false
      if (review === 'mastered' && note.reviewState !== 'mastered') return false
      if (!needle) return true

      const haystack =
        `${note.title} ${note.tags.join(' ')} ${extractMarkdownPlainText(note.content, 4000)}`.toLocaleLowerCase(
          'zh-CN'
        )
      return needle
        .split(/\s+/)
        .filter(Boolean)
        .every((token) => haystack.includes(token))
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      if (a.reviewState !== b.reviewState) {
        if (a.reviewState === 'to_review') return -1
        if (b.reviewState === 'to_review') return 1
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    })
}

export function selectDashboardReviewNotes(
  notes: readonly StudyNote[],
  limit = 4
): { items: StudyNote[]; toReviewCount: number; pinnedCount: number } {
  const toReviewCount = notes.filter((note) => note.reviewState === 'to_review').length
  const pinnedCount = notes.filter((note) => note.pinned).length
  const candidates = notes
    .filter((note) => note.reviewState === 'to_review' || note.pinned)
    .sort((a, b) => {
      const aReview = a.reviewState === 'to_review' ? 1 : 0
      const bReview = b.reviewState === 'to_review' ? 1 : 0
      if (aReview !== bReview) return bReview - aReview
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
    })

  return {
    items: candidates.slice(0, limit),
    toReviewCount,
    pinnedCount
  }
}

function formatSimpleDate(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hour = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hour}:${minute}`
}

export function buildChapterNoteTemplate(
  course: Course,
  chapter: Chapter,
  points: readonly StudyPoint[] = []
): StudyNoteUpsertInput {
  const lines: string[] = [`# ${chapter.title}`, '', `> 课程：${course.name}`]
  if (chapter.sections.length > 0) {
    lines.push('', '## 小节与要点')
    for (const section of chapter.sections) {
      const label = `${section.number ? `${section.number} ` : ''}${section.title}`.trim()
      lines.push(`- [${section.completed ? 'x' : ' '}] ${label}`)
    }
  } else if (points.length > 0) {
    lines.push('', '## 章节学习点')
    for (const point of points) {
      lines.push(`- [${point.status === 'done' ? 'x' : ' '}] ${point.title}`)
    }
  }
  lines.push('', '## 核心概念与记录', '', '- ', '', '## 疑问 / 待复习', '', '- [ ] ')

  return {
    courseId: course.id,
    chapterId: chapter.id,
    title: chapter.title,
    content: lines.join('\n'),
    kind: 'lecture',
    tags: ['章节笔记'],
    pinned: false,
    reviewState: 'none'
  }
}

export function buildTaskNoteTemplate(task: Task, course: Course | null): StudyNoteUpsertInput {
  const hasFeedbackOrScore =
    Boolean(task.teacherFeedback?.trim()) || getTaskScoreView(task).state === 'graded'
  const scoreView = getTaskScoreView(task)
  const dueText = !isDueAtUnknown(task.dueAt) ? formatSimpleDate(task.dueAt) : '待确认'

  if (hasFeedbackOrScore) {
    const lines: string[] = [
      `# ${task.title} · 复盘与批语`,
      '',
      `> 课程：${course?.name ?? '未关联课程'} · 成绩：${scoreView.text}`
    ]
    if (task.teacherFeedback?.trim()) {
      lines.push('', '## 教师批语', '', `> ${task.teacherFeedback.trim().replace(/\n+/g, '\n> ')}`)
    }
    if (task.description.trim()) {
      lines.push('', '## 原题 / 要求摘要', '', task.description.trim())
    }
    lines.push(
      '',
      '## 错因与改进要点',
      '',
      '- [ ] 复核扣分点与对应知识点',
      '- [ ] 整理同类题思路或易错细节',
      ''
    )
    return {
      courseId: task.courseId,
      taskId: task.id,
      title: `${task.title} · 批语复盘`,
      content: lines.join('\n'),
      kind: 'mistake',
      tags: ['批语复盘'],
      pinned: false,
      reviewState: 'to_review'
    }
  }

  const lines: string[] = [
    `# ${task.title}`,
    '',
    `> 课程：${course?.name ?? '未关联课程'} · 截止：${dueText}`
  ]
  if (task.description.trim()) {
    lines.push('', '## 题目要求', '', task.description.trim())
  }
  lines.push(
    '',
    '## 思路与草稿',
    '',
    '- ',
    '',
    '## 提交前自查',
    '',
    '- [ ] 核对题目要求与格式规范',
    '- [ ] 检查附件/截图完整',
    '- [ ] 在学习通官方页面完成最终提交'
  )

  return {
    courseId: task.courseId,
    taskId: task.id,
    title: `${task.title} · 作业草稿`,
    content: lines.join('\n'),
    kind: 'draft',
    tags: ['作业草稿'],
    pinned: false,
    reviewState: 'none'
  }
}

export function buildExamReviewTemplate(
  exam: Exam,
  course: Course | null,
  chapters: readonly Chapter[]
): StudyNoteUpsertInput {
  const courseChapters = course
    ? chapters
        .filter((chapter) => chapter.courseId === course.id)
        .sort((a, b) => a.sortOrder - b.sortOrder)
    : []
  const metaParts: string[] = []
  if (course?.name || exam.courseName) metaParts.push(`课程：${course?.name ?? exam.courseName}`)
  if (exam.startAt) metaParts.push(`时间：${formatSimpleDate(exam.startAt)}`)
  if (exam.durationMinutes) metaParts.push(`时长：${exam.durationMinutes} 分钟`)
  if (exam.mode) metaParts.push(`方式：${exam.mode}`)

  const lines: string[] = [`# ${exam.title} · 备考复习清单`]
  if (metaParts.length > 0) {
    lines.push('', `> ${metaParts.join(' · ')}`)
  }
  lines.push('', '## 章节复习进度')
  if (courseChapters.length > 0) {
    for (const chapter of courseChapters) {
      lines.push(`- [ ] ${chapter.title}`)
    }
  } else {
    lines.push('- [ ] 整理考试范围与重点章节', '- [ ] 回顾课后作业与教师批语')
  }
  lines.push(
    '',
    '## 高频公式 / 核心考点',
    '',
    '- ',
    '',
    '## 考前冲刺自查',
    '',
    '- [ ] 重做本课易错题与小测',
    '- [ ] 确认考场地点 / 线上考试环境与证件'
  )

  return {
    courseId: course?.id ?? null,
    examId: exam.id,
    title: `${exam.title} · 复习清单`,
    content: lines.join('\n'),
    kind: 'review',
    tags: ['备考复习'],
    pinned: true,
    reviewState: 'to_review'
  }
}

export function buildMaterialNoteTemplate(
  material: Material,
  course: Course
): StudyNoteUpsertInput {
  const lines = [
    `# ${material.name}`,
    '',
    `> 关联课件：${material.name}${material.size ? `（${material.size}）` : ''} · 课程：${course.name}`,
    '',
    '## 课件重点摘录',
    '',
    '- ',
    '',
    '## 待查证问题',
    '',
    '- [ ] '
  ]

  return {
    courseId: course.id,
    materialId: material.id,
    title: `${material.name.replace(/\.[^.]{1,8}$/, '')} · 课件笔记`,
    content: lines.join('\n'),
    kind: 'lecture',
    tags: ['课件笔记'],
    pinned: false,
    reviewState: 'none'
  }
}

export function buildCourseReviewOutlineTemplate(
  course: Course,
  chapters: readonly Chapter[],
  tasks: readonly Task[]
): StudyNoteUpsertInput {
  const courseChapters = chapters
    .filter((chapter) => chapter.courseId === course.id)
    .sort((a, b) => a.sortOrder - b.sortOrder)
  const feedbackTasks = tasks.filter(
    (task) => task.courseId === course.id && Boolean(task.teacherFeedback?.trim())
  )
  const lines: string[] = [
    `# ${course.name} · 课程复习提纲`,
    '',
    `> 教师：${course.teacher || '未标注'}${course.semester ? ` · ${course.semester}` : ''}`
  ]
  if (courseChapters.length > 0) {
    lines.push('', '## 章节知识清单')
    for (const chapter of courseChapters) {
      lines.push(`- [ ] ${chapter.title}`)
    }
  }
  if (feedbackTasks.length > 0) {
    lines.push('', '## 历史作业批语提醒')
    for (const task of feedbackTasks.slice(0, 6)) {
      lines.push(`- **${task.title}**：${task.teacherFeedback?.trim()}`)
    }
  }
  lines.push('', '## 核心要点与例题', '', '- ')

  return {
    courseId: course.id,
    title: `${course.name} · 复习提纲`,
    content: lines.join('\n'),
    kind: 'review',
    tags: ['复习提纲'],
    pinned: true,
    reviewState: 'to_review'
  }
}

export function buildNoticeNoteTemplate(
  notice: AppNotice,
  course: Course | null
): StudyNoteUpsertInput {
  const lines = [
    `# ${notice.title}`,
    '',
    `> 来自通知：${notice.courseName || course?.name || '课程通知'} · ${notice.sender || '学习通'} · ${formatSimpleDate(notice.publishedAt) || '时间未知'}`,
    '',
    notice.body.trim() || '（原通知无正文）',
    '',
    '## 个人待办与备注',
    '',
    '- [ ] '
  ]

  return {
    courseId: course?.id ?? null,
    title: notice.title.slice(0, 120),
    content: lines.join('\n'),
    kind: /考试|复习|提纲|范围|测验/.test(`${notice.title} ${notice.body}`) ? 'review' : 'lecture',
    tags: ['通知摘录'],
    pinned: false,
    reviewState: 'none'
  }
}

export function buildNoticeTaskDraft(
  notice: AppNotice,
  course: Course | null,
  now = new Date()
): NoticeTaskDraft {
  const combined = `${notice.title} ${notice.body}`
  let kind: TaskKind = 'other'
  let priority: TaskPriority = 'medium'

  if (/考试|期中|期末|小测|测验|考场/.test(combined)) {
    kind = 'exam'
    priority = 'high'
  } else if (/作业|实验|报告|提交|截止|论文|PPT|汇报/i.test(combined)) {
    kind = 'homework'
    priority = 'high'
  } else if (/预习|阅读|复习|提纲|资料/.test(combined)) {
    kind = 'reading'
  } else if (/讨论|签到|活动|组队|演讲/.test(combined)) {
    kind = 'activity'
  }

  // Try extracting an explicit date like "12月5日" or "12/5" if present; otherwise tomorrow 22:00.
  const due = new Date(now)
  due.setDate(due.getDate() + 1)
  due.setHours(22, 0, 0, 0)

  const mdMatch = /(\d{1,2})\s*[月/.-]\s*(\d{1,2})\s*[日号]?/.exec(combined)
  if (mdMatch) {
    const month = Number.parseInt(mdMatch[1] ?? '', 10)
    const day = Number.parseInt(mdMatch[2] ?? '', 10)
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const candidate = new Date(now.getFullYear(), month - 1, day, 22, 0, 0, 0)
      if (candidate.getMonth() === month - 1 && candidate.getDate() === day) {
        if (candidate.getTime() < now.getTime() - 12 * 3_600_000) {
          candidate.setFullYear(candidate.getFullYear() + 1)
        }
        due.setTime(candidate.getTime())
      }
    }
  }

  const descriptionParts = [notice.body.trim()].filter(Boolean)
  if (notice.sender) {
    descriptionParts.push(`来源通知：${notice.sender}`)
  }

  return {
    title: notice.title.trim().slice(0, 120) || '课程通知待办',
    description: descriptionParts.join('\n\n').slice(0, 2000),
    courseId: course?.id ?? null,
    kind,
    priority,
    dueAt: due.toISOString()
  }
}

export function sanitizeExportFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 80)
  return cleaned || 'studynext-note'
}

export function formatNoteExportMarkdown(note: StudyNote, refs: StudyNoteContextRefs = {}): string {
  const course = note.courseId ? refs.courses?.find((item) => item.id === note.courseId) : undefined
  const chapter = note.chapterId
    ? refs.chapters?.find((item) => item.id === note.chapterId)
    : undefined
  const task = note.taskId ? refs.tasks?.find((item) => item.id === note.taskId) : undefined
  const exam = note.examId ? refs.exams?.find((item) => item.id === note.examId) : undefined
  const material = note.materialId
    ? refs.materials?.find((item) => item.id === note.materialId)
    : undefined

  const metaLines: string[] = [
    `---`,
    `title: "${note.title.replace(/"/g, '\\"')}"`,
    `type: "${STUDY_NOTE_KIND_LABEL[note.kind]}"`,
    `review: "${STUDY_NOTE_REVIEW_LABEL[note.reviewState]}"`
  ]
  if (course) metaLines.push(`course: "${course.name.replace(/"/g, '\\"')}"`)
  if (chapter) metaLines.push(`chapter: "${chapter.title.replace(/"/g, '\\"')}"`)
  if (task) metaLines.push(`task: "${task.title.replace(/"/g, '\\"')}"`)
  if (exam) metaLines.push(`exam: "${exam.title.replace(/"/g, '\\"')}"`)
  if (material) metaLines.push(`material: "${material.name.replace(/"/g, '\\"')}"`)
  if (note.tags.length > 0) metaLines.push(`tags: [${note.tags.map((t) => `"${t}"`).join(', ')}]`)
  metaLines.push(`updatedAt: "${note.updatedAt}"`, `---`, '')

  return `${metaLines.join('\n')}${note.content.trimEnd()}\n`
}

export function formatCourseNotesExportMarkdown(
  course: Course,
  notes: readonly StudyNote[],
  refs: StudyNoteContextRefs = {}
): string {
  const sorted = filterAndSortStudyNotes(notes, { courseId: course.id })
  const headerLines = [
    `# ${course.name} · 课程学习笔记汇总`,
    '',
    `> 教师：${course.teacher || '未标注'}${course.semester ? ` · ${course.semester}` : ''} · 共 ${sorted.length} 篇笔记`,
    ''
  ]

  if (sorted.length === 0) {
    return `${headerLines.join('\n')}暂无笔记记录。\n`
  }

  const sections = sorted.map((note, index) => {
    const chapter = note.chapterId
      ? refs.chapters?.find((item) => item.id === note.chapterId)
      : undefined
    const task = note.taskId ? refs.tasks?.find((item) => item.id === note.taskId) : undefined
    const checkboxes = countMarkdownCheckboxes(note.content)
    const meta: string[] = [STUDY_NOTE_KIND_LABEL[note.kind]]
    if (note.reviewState !== 'none') meta.push(STUDY_NOTE_REVIEW_LABEL[note.reviewState])
    if (chapter) meta.push(`章节：${chapter.title}`)
    if (task) meta.push(`作业：${task.title}`)
    if (checkboxes.total > 0) meta.push(`清单 ${checkboxes.checked}/${checkboxes.total}`)
    if (note.tags.length > 0) meta.push(`标签：${note.tags.join(' / ')}`)

    return [
      `---`,
      '',
      `## ${index + 1}. ${note.title}`,
      '',
      `> ${meta.join(' · ')}`,
      '',
      note.content.trim()
    ].join('\n')
  })

  return `${headerLines.join('\n')}${sections.join('\n\n')}\n`
}
