import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react'
import {
  ArrowRight,
  BellRing,
  BookOpen,
  Calendar,
  CalendarClock,
  ChevronRight,
  Compass,
  Download,
  FileText,
  FolderOpen,
  Keyboard,
  LayoutDashboard,
  ListChecks,
  MessageSquarePlus,
  Moon,
  NotebookPen,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  Sun,
  Terminal,
  X,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type {
  AppNotice,
  Chapter,
  Course,
  CourseActivityDto,
  Exam,
  HomeworkDraftSummary,
  Material,
  NavigateTarget,
  StudyNote,
  StudyPoint,
  Task
} from '@shared/types'
import { formatRemainingCompact } from '@shared/domain'
import { TASK_KIND_LABEL } from '@shared/constants'
import { getCourseOfficialUrl } from '@shared/course-context'
import { countMarkdownCheckboxes, extractMarkdownPlainText } from '@shared/markdown'
import { STUDY_NOTE_KIND_LABEL, STUDY_NOTE_REVIEW_LABEL } from '@shared/notes'
import { normalizePortalTargetUrl } from '@shared/portal-url'
import type { ScheduleAdjustment } from '@shared/schedule-rules'
import { getCourseSemester } from '@shared/semesters'
import { findNextUpcomingClass, buildCourseDisplayMap } from '@shared/today-schedule'
import {
  formatDraftSummaryLabel,
  getTaskPortalAction,
  getTaskScoreView,
  getTaskStatusView,
  isPlatformTask,
  isTaskActionable
} from '@shared/task-state'
import { getCourseProgress } from '@shared/study-progress'
import { formatUnknownDueLabel, isPlaceholderTaskDescription } from '@shared/task-workflow'
import {
  PALETTE_SCOPES,
  searchCommandPalette,
  splitHighlightSegments,
  type PaletteActionId,
  type PaletteResultItem,
  type PaletteScope
} from '@shared/command-search'
import { useMinuteClock } from '../hooks/useMinuteClock'
import { formatDateTime, formatDueAt, formatShortDay } from '../lib/format'
import { hasOpenModal } from './modal-focus'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
  courses: Course[]
  tasks: Task[]
  exams?: Exam[]
  materials: Material[]
  notes?: StudyNote[]
  notices: AppNotice[]
  activities?: CourseActivityDto[] | undefined
  chapters: Chapter[]
  studyPoints?: StudyPoint[] | undefined
  homeworkDraftSummaries?: Record<string, HomeworkDraftSummary> | undefined
  workspaceId?: string | undefined
  onNavigate: (target: NavigateTarget) => void
  onOpenTask: (task: Task) => void
  onOpenCourse: (course: Course) => void
  onOpenChapter: (courseId: string, chapterId: string) => void
  onOpenMaterial: (material: Material) => void
  onOpenNote?: (note: StudyNote) => void
  onOpenNotice: (notice: AppNotice) => void
  onOpenExam?: (exam: Exam) => void
  onOpenActivity?: ((activity: CourseActivityDto) => void) | undefined
  scheduleAdjustments?: readonly ScheduleAdjustment[] | undefined
  onOpenTaskInPortal?: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onToggleTask?: ((task: Task) => void) | undefined
  onOpenOfficialUrl?: (url: string, message: string) => void
  onCreateTask: () => void
  onCreateNote?: () => void
  onOpenDownloads: () => void
  onRefresh: () => void
  onExportIcs?: (() => void) | undefined
  onRefreshActivities?: (() => void) | undefined
  onOpenQuickStart?: (() => void) | undefined
  onOpenFeedback?: (() => void) | undefined
  onOpenShortcuts?: (() => void) | undefined
  onToggleTheme: () => void
  onZoomIn?: () => void
  onZoomOut?: () => void
  onZoomReset?: () => void
}

interface RecentVisitRef {
  kind: 'task' | 'course' | 'note'
  id: string
}

const RECENT_VISITS_MAX = 3

function recentStorageKey(workspaceId: string): string {
  return `studynext:cmdk-recent:${workspaceId || 'local'}`
}

function loadRecentVisits(workspaceId: string): RecentVisitRef[] {
  try {
    const raw = window.localStorage.getItem(recentStorageKey(workspaceId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: RecentVisitRef[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      if (
        (rec.kind === 'task' || rec.kind === 'course' || rec.kind === 'note') &&
        typeof rec.id === 'string' &&
        rec.id
      ) {
        out.push({ kind: rec.kind, id: rec.id })
      }
      if (out.length >= RECENT_VISITS_MAX) break
    }
    return out
  } catch {
    return []
  }
}

function saveRecentVisit(workspaceId: string, ref: RecentVisitRef): RecentVisitRef[] {
  const prev = loadRecentVisits(workspaceId).filter(
    (entry) => !(entry.kind === ref.kind && entry.id === ref.id)
  )
  const next = [ref, ...prev].slice(0, RECENT_VISITS_MAX)
  try {
    window.localStorage.setItem(recentStorageKey(workspaceId), JSON.stringify(next))
  } catch {
    // Ignore storage quota or private mode failures.
  }
  return next
}

function truncateText(value: string, maxChars: number): string {
  const cleaned = value.replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned
}

function getItemIcon(item: PaletteResultItem): typeof Search {
  switch (item.target.kind) {
    case 'page':
      switch (item.target.target) {
        case 'dashboard':
          return LayoutDashboard
        case 'courses':
          return BookOpen
        case 'tasks':
          return ListChecks
        case 'exams':
          return CalendarClock
        case 'notices':
          return BellRing
        case 'settings':
          return SettingsIcon
        default:
          return LayoutDashboard
      }
    case 'action':
      switch (item.target.actionId) {
        case 'create-task':
          return Plus
        case 'create-note':
          return NotebookPen
        case 'refresh':
          return RefreshCw
        case 'downloads':
          return Download
        case 'toggle-theme':
          return Moon
        case 'zoom-in':
          return ZoomIn
        case 'zoom-out':
          return ZoomOut
        case 'zoom-reset':
          return Sun
        case 'export-ics':
          return Calendar
        case 'refresh-activities':
          return RefreshCw
        case 'open-quick-start':
          return Compass
        case 'open-feedback':
          return MessageSquarePlus
        case 'open-shortcuts':
          return Keyboard
      }
      break
    case 'course':
      return BookOpen
    case 'task':
      return ListChecks
    case 'chapter':
      return BookOpen
    case 'material':
      return item.target.material.kind === 'folder' ? FolderOpen : FileText
    case 'note':
      return NotebookPen
    case 'exam':
      return CalendarClock
    case 'notice':
      return BellRing
    case 'activity':
      return Radio
    case 'expand_scope':
    case 'load_more':
      return ChevronRight
  }
  return Search
}

interface SecondaryAction {
  label: string
  run: () => void
}

function getSecondaryAction(
  target: PaletteResultItem['target'] | undefined,
  onOpenTaskInPortal: CommandPaletteProps['onOpenTaskInPortal'],
  onOpenOfficialUrl: CommandPaletteProps['onOpenOfficialUrl'],
  onOpenSubmissionWorkbench: CommandPaletteProps['onOpenSubmissionWorkbench'],
  onToggleTask: CommandPaletteProps['onToggleTask']
): SecondaryAction | null {
  if (target?.kind === 'task') {
    const { task } = target
    if (
      onOpenSubmissionWorkbench &&
      isTaskActionable(task) &&
      (task.kind === 'homework' || task.source === 'chaoxing')
    ) {
      return { label: '准备提交', run: () => onOpenSubmissionWorkbench(task) }
    }
    if (onOpenTaskInPortal) {
      const action = getTaskPortalAction(task, null)
      if (action.target) return { label: action.label, run: () => onOpenTaskInPortal(task) }
    }
    if (onToggleTask && !isPlatformTask(task)) {
      return {
        label: task.status === 'done' ? '标记为待完成' : '标记为完成',
        run: () => onToggleTask(task)
      }
    }
  }
  if (target?.kind === 'course' && onOpenOfficialUrl) {
    const url = getCourseOfficialUrl(target.course)
    if (url) {
      const message = `已在学习通打开「${target.course.name}」课程页`
      return { label: '打开学习通课程页', run: () => onOpenOfficialUrl(url, message) }
    }
  }
  if (target?.kind === 'activity' && onOpenOfficialUrl) {
    const url = normalizePortalTargetUrl(target.activity.sourceUrl)
    if (url) {
      return {
        label: '打开学习通活动页',
        run: () => onOpenOfficialUrl(url, '已在官方页面打开课堂活动')
      }
    }
  }
  return null
}

function PeekRow({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '') return null
  return (
    <div className="command-peek-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function CommandPeekDetails({
  item,
  now,
  scheduleAdjustments,
  courses,
  tasks,
  chapters,
  studyPoints,
  notes,
  homeworkDraftSummaries
}: {
  item: PaletteResultItem
  now: Date
  scheduleAdjustments: CommandPaletteProps['scheduleAdjustments']
  courses: readonly Course[]
  tasks: readonly Task[]
  chapters: readonly Chapter[]
  studyPoints: readonly StudyPoint[]
  notes: readonly StudyNote[]
  homeworkDraftSummaries: Readonly<Record<string, HomeworkDraftSummary>>
}) {
  const { target } = item
  const courseDisplayMap = useMemo(() => buildCourseDisplayMap(courses), [courses])
  switch (target.kind) {
    case 'task': {
      const { task } = target
      const due = formatDueAt(task.dueAt)
      const status = getTaskStatusView(task, now)
      const score = getTaskScoreView(task)
      const course = task.courseId ? (courses.find((c) => c.id === task.courseId) ?? null) : null
      const draftSummary = homeworkDraftSummaries[task.id] ?? null
      const linkedNoteCount = notes.filter((n) => n.taskId === task.id).length
      const descSnippet = isPlaceholderTaskDescription(task.description)
        ? ''
        : truncateText(task.description, 140)
      return (
        <>
          <dl>
            {course ? (
              <PeekRow label="课程">
                <span className="command-peek-course">
                  <span
                    className="command-peek-course-dot"
                    style={{ background: course.color }}
                    aria-hidden="true"
                  />
                  <span>{courseDisplayMap.get(course.id)?.fullLabel ?? course.name}</span>
                </span>
              </PeekRow>
            ) : null}
            <PeekRow label="类型">{TASK_KIND_LABEL[task.kind]}</PeekRow>
            <PeekRow label="状态">
              {status.closedLabel ?? status.platformLabel ?? status.localLabel}
            </PeekRow>
            <PeekRow label="截止">{due || formatUnknownDueLabel(task)}</PeekRow>
            {due && isTaskActionable(task) ? (
              <PeekRow label="倒计时">{formatRemainingCompact(task.dueAt, now)}</PeekRow>
            ) : null}
            {draftSummary ? (
              <PeekRow label="本地草稿">
                <span
                  className={`draft-stage-pill command-peek-draft-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}
                >
                  {formatDraftSummaryLabel(draftSummary)}
                </span>
              </PeekRow>
            ) : null}
            {linkedNoteCount > 0 ? (
              <PeekRow label="关联笔记">{`${linkedNoteCount} 篇笔记`}</PeekRow>
            ) : null}
            {isPlatformTask(task) || score.hasScore ? (
              <PeekRow label="成绩">{score.text}</PeekRow>
            ) : null}
            <PeekRow label="教师批语">{task.teacherFeedback?.trim()}</PeekRow>
          </dl>
          {descSnippet ? (
            <div className="command-peek-snippet-block">
              <div className="command-peek-snippet-label">作业说明</div>
              <p className="command-peek-snippet">{descSnippet}</p>
            </div>
          ) : null}
        </>
      )
    }
    case 'course': {
      const { course } = target
      const next = findNextUpcomingClass([course], now, 14, scheduleAdjustments)
      const progress = getCourseProgress(course, chapters, studyPoints)
      const pendingCount = tasks.filter(
        (t) => t.courseId === course.id && isTaskActionable(t)
      ).length
      return (
        <>
          <dl>
            <PeekRow label="教师">{course.teacher.trim() || '未标注'}</PeekRow>
            <PeekRow label="学期">{getCourseSemester(course)}</PeekRow>
            <PeekRow label="教学班">{course.className?.trim()}</PeekRow>
            <PeekRow label="待交作业">
              {pendingCount > 0 ? `${pendingCount} 项待交` : '暂无待交'}
            </PeekRow>
            {next ? (
              <PeekRow label={next.kind === 'live' ? '正在上课' : '下次上课'}>
                {[
                  `${formatShortDay(next.date)} ${next.session.startTime}–${next.session.endTime}`,
                  next.session.location
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </PeekRow>
            ) : (
              <PeekRow label="排课">
                {course.schedule.length ? `${course.schedule.length} 个课表时段` : '暂无排课'}
              </PeekRow>
            )}
          </dl>
          {progress.total > 0 && progress.percent !== null ? (
            <div className="command-peek-progress-block">
              <div className="command-peek-progress-meta">
                <span>章节进度</span>
                <span>
                  {progress.done}/{progress.total} · {Math.round(progress.percent)}%
                </span>
              </div>
              <div className="command-peek-progress" aria-hidden="true">
                <div
                  className="command-peek-progress-fill"
                  style={{
                    width: `${Math.min(100, Math.max(0, Math.round(progress.percent)))}%`,
                    background: course.color
                  }}
                />
              </div>
            </div>
          ) : null}
        </>
      )
    }
    case 'note': {
      const { note } = target
      const checklist = countMarkdownCheckboxes(note.content)
      const course = note.courseId ? (courses.find((c) => c.id === note.courseId) ?? null) : null
      const bodySnippet = truncateText(extractMarkdownPlainText(note.content), 160)
      return (
        <>
          <dl>
            {course ? (
              <PeekRow label="所属课程">
                <span className="command-peek-course">
                  <span
                    className="command-peek-course-dot"
                    style={{ background: course.color }}
                    aria-hidden="true"
                  />
                  <span>{course.name}</span>
                </span>
              </PeekRow>
            ) : null}
            <PeekRow label="类型">{STUDY_NOTE_KIND_LABEL[note.kind]}</PeekRow>
            <PeekRow label="复习">{STUDY_NOTE_REVIEW_LABEL[note.reviewState]}</PeekRow>
            <PeekRow label="清单">
              {checklist.total ? `${checklist.checked} / ${checklist.total} 已完成` : null}
            </PeekRow>
          </dl>
          {bodySnippet ? (
            <div className="command-peek-snippet-block">
              <div className="command-peek-snippet-label">内容摘录</div>
              <p className="command-peek-snippet">{bodySnippet}</p>
            </div>
          ) : null}
        </>
      )
    }
    case 'chapter':
      return (
        <dl>
          <PeekRow label="章节进度">{`${Math.round(target.chapter.progress)}%`}</PeekRow>
          <PeekRow label="最近学习">
            {target.chapter.lastStudiedAt ? formatDateTime(target.chapter.lastStudiedAt) : null}
          </PeekRow>
        </dl>
      )
    case 'material':
      return (
        <dl>
          <PeekRow label="类型">{item.badge?.text}</PeekRow>
          <PeekRow label="目录">{target.material.folderPath}</PeekRow>
          <PeekRow label="大小">{target.material.size}</PeekRow>
          <PeekRow label="更新于">{formatDateTime(target.material.updatedAt)}</PeekRow>
        </dl>
      )
    case 'exam':
      return (
        <dl>
          <PeekRow label="状态">{item.badge?.text}</PeekRow>
          <PeekRow label="课程">{target.exam.courseName}</PeekRow>
          <PeekRow label="开始">
            {target.exam.startAt ? formatDateTime(target.exam.startAt) : '时间待确认'}
          </PeekRow>
          <PeekRow label="结束">
            {target.exam.endAt ? formatDateTime(target.exam.endAt) : null}
          </PeekRow>
        </dl>
      )
    case 'notice':
      return (
        <dl>
          <PeekRow label="发布者">{target.notice.sender}</PeekRow>
          <PeekRow label="发布时间">{formatDateTime(target.notice.publishedAt)}</PeekRow>
          <PeekRow label="内容">{extractMarkdownPlainText(target.notice.body)}</PeekRow>
        </dl>
      )
    case 'activity':
      return (
        <dl>
          <PeekRow label="状态">{item.badge?.text}</PeekRow>
          <PeekRow label="参与情况">{target.activity.participationLabel}</PeekRow>
          <PeekRow label="开始">
            {target.activity.startAt ? formatDateTime(target.activity.startAt) : null}
          </PeekRow>
          <PeekRow label="结束">
            {target.activity.endAt ? formatDateTime(target.activity.endAt) : null}
          </PeekRow>
        </dl>
      )
    default:
      return item.subtitle ? <p className="command-peek-description">{item.subtitle}</p> : null
  }
}

function HighlightText({ text, tokens }: { text: string; tokens: readonly string[] }) {
  const segments = splitHighlightSegments(text, tokens)
  if (segments.length === 1 && !segments[0]?.matched) {
    return <>{text}</>
  }
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark key={index} className="command-match">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        )
      )}
    </>
  )
}

export function CommandPalette({
  open,
  onClose,
  courses,
  tasks,
  exams = [],
  materials,
  notes = [],
  notices,
  activities = [],
  chapters,
  studyPoints = [],
  homeworkDraftSummaries = {},
  workspaceId = 'local',
  onNavigate,
  onOpenTask,
  onOpenCourse,
  onOpenChapter,
  onOpenMaterial,
  onOpenNote,
  onOpenNotice,
  onOpenExam,
  onOpenActivity,
  scheduleAdjustments,
  onOpenTaskInPortal,
  onOpenSubmissionWorkbench,
  onToggleTask,
  onOpenOfficialUrl,
  onCreateTask,
  onCreateNote,
  onOpenDownloads,
  onRefresh,
  onExportIcs,
  onRefreshActivities,
  onOpenQuickStart,
  onOpenFeedback,
  onOpenShortcuts,
  onToggleTheme,
  onZoomIn,
  onZoomOut,
  onZoomReset
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<PaletteScope>('all')
  const [scopeLimit, setScopeLimit] = useState(60)
  const [activeIndex, setActiveIndex] = useState(0)
  const [recentVisits, setRecentVisits] = useState<RecentVisitRef[]>(() =>
    loadRecentVisits(workspaceId)
  )
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const emptyActionsRef = useRef<HTMLDivElement | null>(null)
  const pointerPositionRef = useRef<{ x: number; y: number } | null>(null)
  const now = useMinuteClock(open)

  useEffect(() => {
    setRecentVisits(loadRecentVisits(workspaceId))
  }, [workspaceId, open])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setScope('all')
      setScopeLimit(60)
      setActiveIndex(0)
      return
    }
    inputRef.current?.focus()
    const timer = window.setTimeout(() => inputRef.current?.focus(), 24)
    return () => window.clearTimeout(timer)
  }, [open])

  const availableActions = useMemo<Partial<Record<PaletteActionId, boolean>>>(
    () => ({
      'create-note': Boolean(onCreateNote),
      'zoom-in': Boolean(onZoomIn),
      'zoom-out': Boolean(onZoomOut),
      'zoom-reset': Boolean(onZoomReset),
      'export-ics': Boolean(onExportIcs),
      'refresh-activities': Boolean(onRefreshActivities),
      'open-quick-start': Boolean(onOpenQuickStart),
      'open-feedback': Boolean(onOpenFeedback),
      'open-shortcuts': Boolean(onOpenShortcuts)
    }),
    [
      onCreateNote,
      onExportIcs,
      onOpenFeedback,
      onOpenQuickStart,
      onOpenShortcuts,
      onRefreshActivities,
      onZoomIn,
      onZoomOut,
      onZoomReset
    ]
  )

  const searchResult = useMemo(
    () =>
      searchCommandPalette({
        now,
        query,
        scope,
        courses,
        tasks,
        exams,
        materials,
        notes,
        notices,
        activities,
        chapters,
        availableActions,
        scopeLimit
      }),
    [
      now,
      query,
      scope,
      courses,
      tasks,
      exams,
      materials,
      notes,
      notices,
      activities,
      chapters,
      availableActions,
      scopeLimit
    ]
  )

  const courseDisplayMap = useMemo(() => buildCourseDisplayMap(courses), [courses])

  const recentItems = useMemo<PaletteResultItem[]>(() => {
    if (searchResult.tokens.length > 0 || scope !== 'all' || searchResult.commandMode) return []
    const existingTargetKeys = new Set<string>()
    for (const item of searchResult.items) {
      if (item.target.kind === 'task') existingTargetKeys.add(`task:${item.target.task.id}`)
      else if (item.target.kind === 'course')
        existingTargetKeys.add(`course:${item.target.course.id}`)
      else if (item.target.kind === 'note') existingTargetKeys.add(`note:${item.target.note.id}`)
    }
    const courseById = new Map(courses.map((c) => [c.id, c]))
    const out: PaletteResultItem[] = []
    for (const ref of recentVisits) {
      if (existingTargetKeys.has(`${ref.kind}:${ref.id}`)) continue
      if (ref.kind === 'task') {
        const task = tasks.find((t) => t.id === ref.id)
        if (!task) continue
        const course = task.courseId ? courseById.get(task.courseId) : undefined
        out.push({
          id: `recent-task-${task.id}`,
          group: 'recent',
          groupLabel: '最近访问',
          scope: 'task',
          title: task.title,
          subtitle: [
            course ? (courseDisplayMap.get(course.id)?.fullLabel ?? course.name) : '本地任务',
            formatDueAt(task.dueAt) || formatUnknownDueLabel(task)
          ]
            .filter(Boolean)
            .join(' · '),
          actionHint: '查看详情',
          accentColor: course?.color,
          target: { kind: 'task', task },
          score: 1000
        })
      } else if (ref.kind === 'course') {
        const course = courseById.get(ref.id)
        if (!course) continue
        out.push({
          id: `recent-course-${course.id}`,
          group: 'recent',
          groupLabel: '最近访问',
          scope: 'course',
          title: course.name,
          subtitle: [
            courseDisplayMap.get(course.id)?.classTag,
            course.teacher,
            getCourseSemester(course)
          ]
            .filter(Boolean)
            .join(' · '),
          actionHint: '进入课程',
          accentColor: course.color,
          target: { kind: 'course', course },
          score: 1000
        })
      } else if (ref.kind === 'note') {
        const note = notes.find((n) => n.id === ref.id)
        if (!note) continue
        const course = note.courseId ? courseById.get(note.courseId) : undefined
        out.push({
          id: `recent-note-${note.id}`,
          group: 'recent',
          groupLabel: '最近访问',
          scope: 'note',
          title: note.title,
          subtitle: [course?.name ?? '课程笔记', STUDY_NOTE_KIND_LABEL[note.kind]].join(' · '),
          actionHint: '打开笔记',
          accentColor: course?.color,
          target: { kind: 'note', note },
          score: 1000
        })
      }
    }
    return out
  }, [
    courseDisplayMap,
    courses,
    notes,
    recentVisits,
    scope,
    searchResult.commandMode,
    searchResult.items,
    searchResult.tokens.length,
    tasks
  ])

  const items = useMemo(
    () => (recentItems.length > 0 ? [...recentItems, ...searchResult.items] : searchResult.items),
    [recentItems, searchResult.items]
  )
  const activeItem = items[activeIndex]
  const secondaryAction = useMemo(
    () =>
      getSecondaryAction(
        activeItem?.target,
        onOpenTaskInPortal,
        onOpenOfficialUrl,
        onOpenSubmissionWorkbench,
        onToggleTask
      ),
    [activeItem, onOpenTaskInPortal, onOpenOfficialUrl, onOpenSubmissionWorkbench, onToggleTask]
  )

  useEffect(() => {
    setScopeLimit(60)
    setActiveIndex(0)
  }, [query, scope])

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, items.length - 1)))
  }, [items.length])

  const executeItem = useCallback(
    (item: PaletteResultItem) => {
      const target = item.target
      if (target.kind === 'expand_scope') {
        setScope(target.scope)
        setScopeLimit(60)
        setActiveIndex(0)
        inputRef.current?.focus()
        return
      }
      if (target.kind === 'load_more') {
        setScopeLimit(target.nextLimit)
        inputRef.current?.focus()
        return
      }
      switch (target.kind) {
        case 'page':
          onNavigate(target.target)
          break
        case 'action':
          if (target.actionId === 'create-task') onCreateTask()
          else if (target.actionId === 'create-note') onCreateNote?.()
          else if (target.actionId === 'refresh') onRefresh()
          else if (target.actionId === 'downloads') onOpenDownloads()
          else if (target.actionId === 'toggle-theme') onToggleTheme()
          else if (target.actionId === 'zoom-in') onZoomIn?.()
          else if (target.actionId === 'zoom-out') onZoomOut?.()
          else if (target.actionId === 'zoom-reset') onZoomReset?.()
          else if (target.actionId === 'export-ics') onExportIcs?.()
          else if (target.actionId === 'refresh-activities') onRefreshActivities?.()
          else if (target.actionId === 'open-quick-start') onOpenQuickStart?.()
          else if (target.actionId === 'open-feedback') onOpenFeedback?.()
          else if (target.actionId === 'open-shortcuts') onOpenShortcuts?.()
          break
        case 'course':
          setRecentVisits(saveRecentVisit(workspaceId, { kind: 'course', id: target.course.id }))
          onOpenCourse(target.course)
          break
        case 'task':
          setRecentVisits(saveRecentVisit(workspaceId, { kind: 'task', id: target.task.id }))
          onOpenTask(target.task)
          break
        case 'chapter':
          onOpenChapter(target.courseId, target.chapterId)
          break
        case 'material':
          onOpenMaterial(target.material)
          break
        case 'note':
          setRecentVisits(saveRecentVisit(workspaceId, { kind: 'note', id: target.note.id }))
          if (onOpenNote) onOpenNote(target.note)
          else onNavigate('courses')
          break
        case 'exam':
          if (onOpenExam) onOpenExam(target.exam)
          else onNavigate('exams')
          break
        case 'notice':
          onOpenNotice(target.notice)
          break
        case 'activity':
          if (onOpenActivity) onOpenActivity(target.activity)
          else onNavigate('courses')
          break
      }
      onClose()
    },
    [
      onClose,
      onCreateNote,
      onCreateTask,
      onNavigate,
      onOpenActivity,
      onOpenChapter,
      onOpenCourse,
      onOpenDownloads,
      onOpenExam,
      onOpenMaterial,
      onOpenNote,
      onOpenNotice,
      onOpenTask,
      onRefresh,
      onExportIcs,
      onRefreshActivities,
      onOpenFeedback,
      onOpenQuickStart,
      onOpenShortcuts,
      onToggleTheme,
      onZoomIn,
      onZoomOut,
      onZoomReset,
      workspaceId
    ]
  )

  const handleSelectScope = useCallback((nextScope: PaletteScope) => {
    setScope(nextScope)
    setScopeLimit(60)
    if (nextScope !== 'command') {
      setQuery((prev) => {
        const trimmed = prev.trimStart()
        if (trimmed.startsWith('>') || trimmed.startsWith('＞')) {
          return trimmed.slice(1).trimStart()
        }
        return prev
      })
    }
    setActiveIndex(0)
    inputRef.current?.focus()
  }, [])

  const cycleCandidates = useMemo(
    () =>
      searchResult.tokens.length > 0
        ? PALETTE_SCOPES.filter(
            (entry) =>
              entry.id === 'all' || entry.id === scope || searchResult.countsByScope[entry.id] > 0
          )
        : PALETTE_SCOPES,
    [scope, searchResult.countsByScope, searchResult.tokens.length]
  )

  const cycleScope = useCallback(
    (direction: 1 | -1): boolean => {
      if (searchResult.commandMode) {
        setQuery((prev) => prev.trimStart().slice(1).trimStart())
        setScope('all')
        setScopeLimit(60)
        setActiveIndex(0)
        return true
      }
      if (cycleCandidates.length <= 1) return false
      const currentIdx = cycleCandidates.findIndex((entry) => entry.id === scope)
      const nextIdx = (currentIdx + direction + cycleCandidates.length) % cycleCandidates.length
      const next = cycleCandidates[nextIdx]
      if (next) {
        setScope(next.id)
        setScopeLimit(60)
        setActiveIndex(0)
        return true
      }
      return false
    },
    [cycleCandidates, scope, searchResult.commandMode]
  )

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (hasOpenModal()) return
      if (event.isComposing || event.keyCode === 229) return

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }

      if (items.length === 0) {
        const emptyButtons = Array.from(
          emptyActionsRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
            []
        )
        const activeEmptyIdx = emptyButtons.indexOf(document.activeElement as HTMLButtonElement)

        if (event.key === 'ArrowDown') {
          if (emptyButtons.length === 0) return
          event.preventDefault()
          const nextIdx = activeEmptyIdx === -1 ? 0 : (activeEmptyIdx + 1) % emptyButtons.length
          emptyButtons[nextIdx]?.focus()
        } else if (event.key === 'ArrowUp') {
          if (emptyButtons.length === 0) return
          event.preventDefault()
          if (activeEmptyIdx <= 0) {
            inputRef.current?.focus()
          } else {
            emptyButtons[activeEmptyIdx - 1]?.focus()
          }
        } else if (event.key === 'ArrowRight' && activeEmptyIdx !== -1 && emptyButtons.length > 1) {
          event.preventDefault()
          emptyButtons[(activeEmptyIdx + 1) % emptyButtons.length]?.focus()
        } else if (event.key === 'ArrowLeft' && activeEmptyIdx !== -1 && emptyButtons.length > 1) {
          event.preventDefault()
          emptyButtons[(activeEmptyIdx - 1 + emptyButtons.length) % emptyButtons.length]?.focus()
        } else if (event.key === 'Tab') {
          if (activeEmptyIdx !== -1) {
            event.preventDefault()
            if (!event.shiftKey && activeEmptyIdx < emptyButtons.length - 1) {
              emptyButtons[activeEmptyIdx + 1]?.focus()
            } else if (event.shiftKey && activeEmptyIdx > 0) {
              emptyButtons[activeEmptyIdx - 1]?.focus()
            } else {
              inputRef.current?.focus()
              if (!event.shiftKey) cycleScope(1)
            }
          } else {
            event.preventDefault()
            const cycled = cycleScope(event.shiftKey ? -1 : 1)
            if (!cycled && emptyButtons.length > 0) {
              const targetIdx = event.shiftKey ? emptyButtons.length - 1 : 0
              emptyButtons[targetIdx]?.focus()
            }
          }
        } else if (
          event.key === 'Backspace' &&
          document.activeElement === inputRef.current &&
          query === '' &&
          scope !== 'all'
        ) {
          event.preventDefault()
          setScope('all')
        }
        return
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((index) => (index + 1) % items.length)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((index) => (index - 1 + items.length) % items.length)
      } else if (event.key === 'Home') {
        event.preventDefault()
        setActiveIndex(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        setActiveIndex(items.length - 1)
      } else if (event.key === 'PageDown') {
        event.preventDefault()
        setActiveIndex((index) => Math.min(items.length - 1, index + 6))
      } else if (event.key === 'PageUp') {
        event.preventDefault()
        setActiveIndex((index) => Math.max(0, index - 6))
      } else if (event.key === 'Tab') {
        event.preventDefault()
        cycleScope(event.shiftKey ? -1 : 1)
      } else if (
        event.key === 'Backspace' &&
        document.activeElement === inputRef.current &&
        query === '' &&
        scope !== 'all'
      ) {
        event.preventDefault()
        setScope('all')
      } else if (event.key === 'Enter' && activeItem) {
        event.preventDefault()
        if ((event.ctrlKey || event.metaKey) && secondaryAction) {
          onClose()
          secondaryAction.run()
        } else {
          executeItem(activeItem)
        }
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [
    activeItem,
    cycleScope,
    executeItem,
    items.length,
    onClose,
    open,
    query,
    scope,
    secondaryAction
  ])

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
    node?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  // 键盘 / 鼠标跟手的陶瓷高亮滑块：跟踪当前激活项的 offsetTop / offsetHeight，
  // 让 ↑ / ↓ 切换像 Raycast / Linear 一样丝滑滑行。纯装饰，不参与命中测试。
  const [highlight, setHighlight] = useState<{ top: number; height: number; ready: boolean }>({
    top: 0,
    height: 0,
    ready: false
  })

  useLayoutEffect(() => {
    if (!open) return
    const list = listRef.current
    if (!list) return
    const measure = (): void => {
      const active = list.querySelector<HTMLElement>('.command-item.active')
      if (!active) {
        setHighlight((prev) => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const top = active.offsetTop
      const height = active.offsetHeight
      setHighlight((prev) =>
        prev.ready && prev.top === top && prev.height === height
          ? prev
          : { top, height, ready: true }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    const active = list.querySelector<HTMLElement>('.command-item.active')
    if (active) observer.observe(active)
    return () => observer.disconnect()
  }, [activeIndex, items, open, searchResult])

  if (!open) return null

  const activeScopeLabel =
    PALETTE_SCOPES.find((entry) => entry.id === searchResult.effectiveScope)?.label ?? '全部'
  const hasQuery = searchResult.tokens.length > 0
  const PeekIcon = activeItem ? getItemIcon(activeItem) : null

  return (
    <div className="command-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索与命令"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="command-input-row">
          {searchResult.commandMode ? (
            <Terminal
              size={16}
              className="command-input-icon command-mode-icon"
              aria-hidden="true"
            />
          ) : (
            <Search size={16} className="command-input-icon" aria-hidden="true" />
          )}
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={
              searchResult.commandMode
                ? '输入命令或页面名称（如：同步、缩放、设置）…'
                : '搜索课程、作业、章节、资料、考试或通知；输入 > 运行命令…'
            }
            aria-label="搜索或输入命令"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeItem ? `command-option-${activeItem.id}` : undefined}
            aria-keyshortcuts={secondaryAction ? 'Control+Enter Meta+Enter' : undefined}
          />
          {searchResult.commandMode ? <span className="command-mode-pill">命令模式</span> : null}
          {query ? (
            <button
              type="button"
              className="command-clear-btn"
              aria-label="清空搜索"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
            >
              <X size={13} />
            </button>
          ) : null}
          <kbd>Esc</kbd>
        </div>

        <div className="command-scope-bar" role="tablist" aria-label="搜索分类">
          {PALETTE_SCOPES.map((entry) => {
            const active = searchResult.effectiveScope === entry.id
            const count = searchResult.countsByScope[entry.id]
            const dimmed = hasQuery && entry.id !== 'all' && !active && count === 0
            return (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={
                  active
                    ? 'command-scope-pill active'
                    : dimmed
                      ? 'command-scope-pill muted'
                      : 'command-scope-pill'
                }
                onClick={() => handleSelectScope(entry.id)}
              >
                <span>{entry.label}</span>
                {hasQuery && entry.id !== 'all' && count > 0 ? (
                  <span className="command-scope-count">{count}</span>
                ) : null}
              </button>
            )
          })}
        </div>

        <div className={`command-results-layout${activeItem ? ' has-peek' : ''}`}>
          <div
            id="command-palette-listbox"
            className={highlight.ready ? 'command-results has-highlight' : 'command-results'}
            role="listbox"
            aria-label="搜索结果"
            ref={listRef}
          >
            <span
              className={highlight.ready ? 'command-highlight is-ready' : 'command-highlight'}
              style={{
                transform: `translateY(${highlight.top}px)`,
                height: `${highlight.height}px`
              }}
              aria-hidden="true"
            />
            {items.length === 0 ? (
              <div className="command-empty">
                {hasQuery ? (
                  <>
                    <p className="command-empty-title">
                      {searchResult.effectiveScope === 'all'
                        ? `没有找到与“${searchResult.cleanQuery}”匹配的内容或命令`
                        : `「${activeScopeLabel}」下没有匹配“${searchResult.cleanQuery}”的结果`}
                    </p>
                    <p className="command-empty-hint">
                      支持空格组合关键词（如“课程名 作业”或“教学班 资料”），或输入 &gt;
                      切换命令模式。
                    </p>
                    <div className="command-empty-actions" ref={emptyActionsRef}>
                      {searchResult.otherScopeMatchCount > 0 ? (
                        <button
                          type="button"
                          className="command-empty-btn primary"
                          onClick={() => handleSelectScope('all')}
                        >
                          在「全部」中查看（{searchResult.otherScopeMatchCount} 条）
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="command-empty-btn"
                        onClick={() => {
                          setQuery('')
                          setScope('all')
                          inputRef.current?.focus()
                        }}
                      >
                        清空搜索
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="command-empty-title">当前「{activeScopeLabel}」暂无本地记录</p>
                    <p className="command-empty-hint">可先同步学习通数据，或切换至其他分类查看。</p>
                    <div className="command-empty-actions" ref={emptyActionsRef}>
                      <button
                        type="button"
                        className="command-empty-btn primary"
                        onClick={() => {
                          onRefresh()
                          onClose()
                        }}
                      >
                        立即同步学习通
                      </button>
                      <button
                        type="button"
                        className="command-empty-btn"
                        onClick={() => handleSelectScope('all')}
                      >
                        返回全部
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              items.map((entry, index) => {
                const Icon = getItemIcon(entry)
                const showGroup = index === 0 || items[index - 1]?.group !== entry.group
                const isExpandRow =
                  entry.target.kind === 'expand_scope' || entry.target.kind === 'load_more'
                const isActive = index === activeIndex
                const groupTotal =
                  hasQuery &&
                  entry.group !== 'urgent' &&
                  entry.group !== 'page' &&
                  entry.group !== 'action'
                    ? searchResult.countsByScope[entry.scope]
                    : null

                return (
                  <div key={entry.id}>
                    {showGroup ? (
                      <div className="command-group">
                        <span>{entry.groupLabel}</span>
                        {groupTotal !== null && groupTotal > 0 ? (
                          <span className="command-group-count">{groupTotal}</span>
                        ) : null}
                      </div>
                    ) : null}
                    <button
                      id={`command-option-${entry.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      data-index={index}
                      data-kind={entry.target.kind}
                      className={[
                        'command-item',
                        isActive ? 'active' : '',
                        isExpandRow ? 'is-expand' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      tabIndex={-1}
                      onFocus={() => setActiveIndex(index)}
                      onPointerMove={(event) => {
                        const previous = pointerPositionRef.current
                        const { clientX: x, clientY: y } = event
                        if (previous?.x === x && previous.y === y) return
                        pointerPositionRef.current = { x, y }
                        setActiveIndex(index)
                      }}
                      onClick={() => executeItem(entry)}
                    >
                      <span className="command-icon">
                        {entry.accentColor ? (
                          <span
                            className="command-color-dot"
                            style={{ backgroundColor: entry.accentColor }}
                            aria-hidden="true"
                          />
                        ) : null}
                        <Icon size={14} aria-hidden="true" />
                      </span>
                      <span className="command-copy">
                        <span className="command-title-line">
                          <strong>
                            <HighlightText text={entry.title} tokens={searchResult.tokens} />
                          </strong>
                          {entry.badge ? (
                            <span className={`command-badge tone-${entry.badge.tone}`}>
                              {entry.badge.text}
                            </span>
                          ) : null}
                          {entry.secondaryBadge ? (
                            <span className={`command-badge tone-${entry.secondaryBadge.tone}`}>
                              {entry.secondaryBadge.text}
                            </span>
                          ) : null}
                        </span>
                        {entry.subtitle ? <small>{entry.subtitle}</small> : null}
                      </span>
                      <span className="command-meta-right">
                        {entry.shortcut && !isActive ? (
                          <kbd className="command-shortcut">{entry.shortcut}</kbd>
                        ) : null}
                        <span className="command-hint">{entry.actionHint}</span>
                        <ArrowRight size={13} className="command-arrow" aria-hidden="true" />
                      </span>
                    </button>
                  </div>
                )
              })
            )}
          </div>
          {activeItem && PeekIcon ? (
            <aside
              className="command-peek"
              aria-label="结果预览"
              style={
                {
                  '--peek-accent': activeItem.accentColor ?? 'var(--ds-accent)'
                } as CSSProperties
              }
            >
              <div className="command-peek-body" key={activeItem.id}>
                <div className="command-peek-heading">
                  <span className="command-icon" aria-hidden="true">
                    {activeItem.accentColor ? (
                      <span
                        className="command-color-dot"
                        style={{ backgroundColor: activeItem.accentColor }}
                      />
                    ) : null}
                    <PeekIcon size={15} />
                  </span>
                  <h2>{activeItem.title}</h2>
                </div>
                <CommandPeekDetails
                  item={activeItem}
                  now={now}
                  scheduleAdjustments={scheduleAdjustments}
                  courses={courses}
                  tasks={tasks}
                  chapters={chapters}
                  studyPoints={studyPoints}
                  notes={notes}
                  homeworkDraftSummaries={homeworkDraftSummaries}
                />
              </div>
              <div className="command-peek-keys">
                <span>
                  <kbd>Enter</kbd> {activeItem.actionHint}
                </span>
                {secondaryAction ? (
                  <span>
                    <kbd>{navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} Enter</kbd>{' '}
                    {secondaryAction.label}
                  </span>
                ) : null}
              </div>
            </aside>
          ) : null}
        </div>

        <footer className="command-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span className="command-footer-open">
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>Tab</kbd> 切分类
          </span>
          <span>
            <kbd>&gt;</kbd> 命令模式
          </span>
          {hasQuery ? (
            <span className="command-footer-count">共 {searchResult.totalMatches} 条匹配</span>
          ) : null}
        </footer>
      </section>
    </div>
  )
}
