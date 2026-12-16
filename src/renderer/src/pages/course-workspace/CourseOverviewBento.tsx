import { useMemo, type JSX } from 'react'
import {
  ArrowRight,
  Award,
  CalendarClock,
  Clock3,
  Download,
  ExternalLink,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Folder,
  Image as ImageIcon,
  Link2,
  MapPin,
  NotebookPen,
  Presentation,
  Radio,
  RefreshCw
} from 'lucide-react'
import { TASK_KIND_LABEL } from '@shared/constants'
import { formatRemainingCompact } from '@shared/domain'
import {
  formatDraftSummaryLabel,
  getTaskPortalAction,
  isPlatformTask,
  isTaskActionable,
  platformStatusLabel
} from '@shared/task-state'
import type {
  AppNotice,
  Course,
  CourseActivityDto,
  Exam,
  HomeworkDraftSummary,
  Material,
  StudyNote,
  StudyNoteKind,
  Task
} from '@shared/types'
import { useMinuteClock } from '../../hooks/useMinuteClock'
import { formatDateTime } from '../../lib/format'
import type { CourseScheduleDisplayItem } from '../../lib/course-schedule-display'
import type { CourseScoreSummary, CourseWorkspaceTab } from './types'
import { WEEKDAY_LABELS } from './types'

export type CourseBentoFileTone =
  | 'folder'
  | 'pdf'
  | 'slide'
  | 'doc'
  | 'sheet'
  | 'archive'
  | 'image'
  | 'link'
  | 'file'

export interface CourseOverviewBentoProps {
  course: Course
  chapterCount: number
  tasks: readonly Task[]
  materials: readonly Material[]
  notes: readonly StudyNote[]
  exams: readonly Exam[]
  notices: readonly AppNotice[]
  activities: readonly CourseActivityDto[]
  schedule: readonly CourseScheduleDisplayItem[]
  scoreSummary: CourseScoreSummary | null
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  downloadedMaterialIds?: ReadonlySet<string> | undefined
  readOnly?: boolean | undefined
  officialUrl?: string | null | undefined
  refreshing?: boolean | undefined
  onShowTab: (tab: CourseWorkspaceTab) => void
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onOpenMaterial: (material: Material) => void
  onOpenNote: (noteId: string) => void
  onCreateNoteFromTemplate?: ((kind: StudyNoteKind) => void) | undefined
  onRefreshCourse?: (() => void) | undefined
  onOpenOfficial: () => void
}

const FILE_TONE_BY_EXTENSION: Readonly<Record<string, CourseBentoFileTone>> = {
  pdf: 'pdf',
  ppt: 'slide',
  pptx: 'slide',
  pps: 'slide',
  ppsx: 'slide',
  doc: 'doc',
  docx: 'doc',
  txt: 'doc',
  md: 'doc',
  xls: 'sheet',
  xlsx: 'sheet',
  csv: 'sheet',
  zip: 'archive',
  rar: 'archive',
  '7z': 'archive',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image'
}

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return ''
  return name.slice(dot + 1).toLocaleLowerCase()
}

export function resolveMaterialTone(material: Material): CourseBentoFileTone {
  if (material.kind === 'folder') return 'folder'
  if (material.kind === 'link') return 'link'
  const ext = fileExtension(material.name)
  return FILE_TONE_BY_EXTENSION[ext] ?? 'file'
}

function FileToneIcon({ tone }: { tone: CourseBentoFileTone }): JSX.Element {
  if (tone === 'folder') return <Folder size={15} aria-hidden="true" />
  if (tone === 'slide') return <Presentation size={15} aria-hidden="true" />
  if (tone === 'sheet') return <FileSpreadsheet size={15} aria-hidden="true" />
  if (tone === 'archive') return <FileArchive size={15} aria-hidden="true" />
  if (tone === 'image') return <ImageIcon size={15} aria-hidden="true" />
  if (tone === 'link') return <Link2 size={15} aria-hidden="true" />
  return <FileText size={15} aria-hidden="true" />
}

/** 76×76 单色建筑/书签插画：1.4px 精细线条，随主题文本色变化，不引入第二种颜色。 */
function CourseEmptyArtwork(): JSX.Element {
  return (
    <svg
      className="course-bento-art"
      width="76"
      height="76"
      viewBox="0 0 76 76"
      fill="none"
      aria-hidden="true"
    >
      <path d="M9 63h58" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <path
        d="M19 63V35a12 12 0 0 1 24 0v28"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M51 63V43h9v20"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M29 24h4v15l-2-2.5L29 39V24Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        d="M55 21h9M57 27h6"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.5"
      />
    </svg>
  )
}

function activityStatusLabel(activity: CourseActivityDto): string {
  if (activity.status === 'active') return '进行中'
  if (activity.status === 'ended') return '已结束'
  if (activity.status === 'scheduled') return '未开始'
  return '状态未知'
}

function activityParticipationLabel(activity: CourseActivityDto): string | null {
  if (activity.participation === 'completed') return '已参与'
  if (activity.participation === 'not_completed') return '未参与'
  return null
}

function activityTimeLabel(activity: CourseActivityDto): string | null {
  const at = activity.endAt ?? activity.startAt
  return at ? formatDateTime(at) : null
}

interface DynamicRow {
  key: string
  title: string
  kindLabel: string
  meta: string
  tone: 'exam' | 'notice' | 'activity'
  /** 真实时间戳（毫秒）；无法解析时为 -Infinity，绝不按格式化后的中文字符串排序。 */
  sortAtMs: number
}

function parseSortAtMs(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY
}

const NOTE_TEMPLATES: ReadonlyArray<{ kind: StudyNoteKind; label: string }> = [
  { kind: 'lecture', label: '课堂笔记' },
  { kind: 'review', label: '复习提纲' },
  { kind: 'mistake', label: '错题复盘' }
]

export function CourseOverviewBento({
  course,
  chapterCount,
  tasks,
  materials,
  notes,
  exams,
  notices,
  activities,
  schedule,
  scoreSummary,
  homeworkDraftSummaries,
  downloadedMaterialIds,
  readOnly = false,
  officialUrl,
  refreshing = false,
  onShowTab,
  onOpenTask,
  onOpenTaskInPortal,
  onOpenSubmissionWorkbench,
  onOpenMaterial,
  onOpenNote,
  onCreateNoteFromTemplate,
  onRefreshCourse,
  onOpenOfficial
}: CourseOverviewBentoProps): JSX.Element {
  const now = useMinuteClock()

  const featuredTasks = useMemo(() => tasks.slice(0, 4), [tasks])

  const featuredMaterials = useMemo(() => {
    const folders = materials.filter((item) => item.kind === 'folder')
    const files = materials
      .filter((item) => item.kind !== 'folder')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return [...folders.slice(0, 3), ...files].slice(0, 5)
  }, [materials])

  const featuredNotes = useMemo(() => {
    return [...notes]
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        return b.updatedAt.localeCompare(a.updatedAt)
      })
      .slice(0, 2)
  }, [notes])

  const hasTasks = tasks.length > 0
  const hasMaterials = materials.length > 0
  const hasActivities = activities.length > 0
  const activitiesAsMainCard = !hasTasks && !hasMaterials && hasActivities
  const isCompletelyEmpty = !hasTasks && !hasMaterials && !hasActivities && chapterCount === 0

  const latestActivities = useMemo(() => {
    return [...activities]
      .sort((a, b) => (b.endAt ?? b.startAt ?? '').localeCompare(a.endAt ?? a.startAt ?? ''))
      .slice(0, 4)
  }, [activities])

  const dynamics = useMemo(() => {
    const rows: DynamicRow[] = []
    for (const exam of exams) {
      rows.push({
        key: `exam-${exam.id}`,
        title: exam.title,
        kindLabel: '考试',
        meta: exam.startAt ? formatDateTime(exam.startAt) : '时间待确认',
        tone: 'exam',
        sortAtMs: parseSortAtMs(exam.startAt)
      })
    }
    for (const notice of notices) {
      rows.push({
        key: `notice-${notice.id}`,
        title: notice.title,
        kindLabel: '通知',
        meta: formatDateTime(notice.publishedAt),
        tone: 'notice',
        sortAtMs: parseSortAtMs(notice.publishedAt)
      })
    }
    if (!activitiesAsMainCard) {
      for (const activity of activities) {
        rows.push({
          key: `activity-${activity.id}`,
          title: activity.title,
          kindLabel: '活动',
          meta: activityTimeLabel(activity) ?? activityStatusLabel(activity),
          tone: 'activity',
          sortAtMs: parseSortAtMs(activity.endAt ?? activity.startAt)
        })
      }
    }
    return rows
      .sort((a, b) => {
        if (a.sortAtMs === b.sortAtMs) return 0
        return b.sortAtMs > a.sortAtMs ? 1 : -1
      })
      .slice(0, 3)
  }, [activities, activitiesAsMainCard, exams, notices])

  const showDynamicsCard = dynamics.length > 0

  return (
    <div className="course-bento">
      <div className="course-bento-main">
        {hasTasks ? (
          <section className="course-bento-card" aria-label="近期课程任务">
            <header className="course-bento-card-head">
              <span className="course-bento-card-title">
                <Clock3 size={13} aria-hidden="true" />
                近期课程任务
              </span>
              <button
                type="button"
                className="course-bento-more"
                onClick={() => onShowTab('tasks')}
              >
                查看全部 {tasks.length} 项 <ArrowRight size={11} aria-hidden="true" />
              </button>
            </header>
            <ul className="course-bento-list">
              {featuredTasks.map((task) => {
                const actionable = isTaskActionable(task)
                const draft = actionable ? homeworkDraftSummaries?.[task.id] : undefined
                const portalAction = getTaskPortalAction(task, course)
                const canAnswer =
                  actionable && isPlatformTask(task) && portalAction.kind === 'answer'
                const canPrepare =
                  Boolean(onOpenSubmissionWorkbench) && actionable && Boolean(draft)
                return (
                  <li key={task.id} className="course-bento-task">
                    <span className="course-bento-task-mark" aria-hidden="true" />
                    <span className="course-bento-task-body">
                      <span className="course-bento-task-title">{task.title}</span>
                      <span className="course-bento-task-meta">
                        <span>{TASK_KIND_LABEL[task.kind]}</span>
                        {actionable ? (
                          <span className="course-bento-due">
                            {formatRemainingCompact(task.dueAt, now)}
                          </span>
                        ) : (
                          <span>{platformStatusLabel(task.platformStatusKind)}</span>
                        )}
                        {draft ? (
                          <span className="course-bento-draft">
                            <NotebookPen size={10} aria-hidden="true" />
                            {formatDraftSummaryLabel(draft)}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    {canPrepare ? (
                      <button
                        type="button"
                        className="course-bento-action primary"
                        onClick={() => onOpenSubmissionWorkbench?.(task)}
                      >
                        准备提交
                      </button>
                    ) : canAnswer ? (
                      <button
                        type="button"
                        className="course-bento-action primary"
                        onClick={() => onOpenTaskInPortal(task)}
                      >
                        去作答
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="course-bento-action"
                        onClick={() => onOpenTask(task)}
                      >
                        查看详情
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {hasMaterials ? (
          <section className="course-bento-card" aria-label="精选课件资料">
            <header className="course-bento-card-head">
              <span className="course-bento-card-title">
                <Folder size={13} aria-hidden="true" />
                精选课件资料
              </span>
              <button
                type="button"
                className="course-bento-more"
                onClick={() => onShowTab('materials')}
              >
                查看全部 {materials.length} 份 <ArrowRight size={11} aria-hidden="true" />
              </button>
            </header>
            <ul className="course-bento-list">
              {featuredMaterials.map((material) => {
                const tone = resolveMaterialTone(material)
                const downloaded = downloadedMaterialIds?.has(material.id) ?? false
                return (
                  <li key={material.id}>
                    <button
                      type="button"
                      className="course-bento-material"
                      onClick={() => onOpenMaterial(material)}
                    >
                      <span className={`course-bento-fileicon tone-${tone}`}>
                        <FileToneIcon tone={tone} />
                      </span>
                      <span className="course-bento-material-name">{material.name}</span>
                      <span className="course-bento-material-meta">
                        {material.size ? <span>{material.size}</span> : null}
                        {downloaded ? (
                          <span className="course-bento-local">
                            <Download size={10} aria-hidden="true" /> 已下载
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {activitiesAsMainCard ? (
          <section className="course-bento-card is-primary" aria-label="课堂活动脉搏">
            <header className="course-bento-card-head">
              <span className="course-bento-card-title">
                <Radio size={13} aria-hidden="true" />
                课堂活动脉搏
              </span>
              <button
                type="button"
                className="course-bento-more"
                onClick={() => onShowTab('activities')}
              >
                查看全部 {activities.length} 次 <ArrowRight size={11} aria-hidden="true" />
              </button>
            </header>
            <ul className="course-bento-list">
              {latestActivities.map((activity) => {
                const participation = activityParticipationLabel(activity)
                return (
                  <li key={activity.id} className="course-bento-activity">
                    <span
                      className={
                        activity.status === 'active'
                          ? 'course-bento-pulse is-live'
                          : 'course-bento-pulse'
                      }
                      aria-hidden="true"
                    />
                    <span className="course-bento-activity-body">
                      <span className="course-bento-task-title">{activity.title}</span>
                      <span className="course-bento-task-meta">
                        <span>{activityStatusLabel(activity)}</span>
                        {participation ? <span>{participation}</span> : null}
                        {activityTimeLabel(activity) ? (
                          <span>{activityTimeLabel(activity)}</span>
                        ) : null}
                      </span>
                    </span>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}

        {isCompletelyEmpty ? (
          <section className="course-bento-card is-quiet" aria-label="课程内容尚未同步">
            <div className="course-bento-blank">
              <CourseEmptyArtwork />
              <div className="course-bento-blank-copy">
                <h2 className="course-bento-blank-title">这门课还没有同步到课程内容</h2>
                <p className="course-bento-blank-text">
                  章节、作业、课件与课堂活动都会在同步后集中到这里；先刷新本课或进入官方课堂即可开始。
                </p>
                <div className="course-bento-blank-actions">
                  {onRefreshCourse ? (
                    <button
                      type="button"
                      className="course-bento-action primary"
                      onClick={onRefreshCourse}
                      disabled={refreshing || readOnly}
                    >
                      <RefreshCw
                        size={12}
                        className={refreshing ? 'spin' : undefined}
                        aria-hidden="true"
                      />
                      {refreshing ? '同步中…' : '刷新本课'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="course-bento-action"
                    onClick={onOpenOfficial}
                    disabled={!officialUrl}
                  >
                    进入官方课堂 <ExternalLink size={11} aria-hidden="true" />
                  </button>
                  {onCreateNoteFromTemplate ? (
                    <button
                      type="button"
                      className="course-bento-action"
                      onClick={() => onCreateNoteFromTemplate('lecture')}
                      disabled={readOnly}
                    >
                      <NotebookPen size={12} aria-hidden="true" /> 新建第一篇笔记
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </div>

      <aside className="course-bento-side">
        <section className="course-bento-card" aria-label="本课学习笔记">
          <header className="course-bento-card-head">
            <span className="course-bento-card-title">
              <NotebookPen size={13} aria-hidden="true" />
              本课学习笔记
            </span>
            <button type="button" className="course-bento-more" onClick={() => onShowTab('notes')}>
              打开笔记 <ArrowRight size={11} aria-hidden="true" />
            </button>
          </header>
          {featuredNotes.length > 0 ? (
            <ul className="course-bento-list">
              {featuredNotes.map((note) => (
                <li key={note.id}>
                  <button
                    type="button"
                    className="course-bento-note"
                    onClick={() => onOpenNote(note.id)}
                  >
                    <span className="course-bento-note-title">{note.title}</span>
                    <span className="course-bento-note-meta">
                      <span>{formatDateTime(note.updatedAt)}</span>
                      {note.reviewState === 'to_review' ? (
                        <span className="course-bento-flag">待复习</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="course-bento-templates">
              <p className="course-bento-hint">本课还没有笔记，从一个模板开始最省力。</p>
              {onCreateNoteFromTemplate ? (
                <div className="course-bento-template-row">
                  {NOTE_TEMPLATES.map((template) => (
                    <button
                      key={template.kind}
                      type="button"
                      className="course-bento-template"
                      onClick={() => onCreateNoteFromTemplate(template.kind)}
                      disabled={readOnly}
                    >
                      {template.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </section>

        <section className="course-bento-card" aria-label="上课安排与成绩速览">
          <header className="course-bento-card-head">
            <span className="course-bento-card-title">
              <CalendarClock size={13} aria-hidden="true" />
              上课安排
            </span>
            {scoreSummary ? (
              <button
                type="button"
                className="course-bento-more"
                onClick={() => onShowTab('updates')}
              >
                成绩与动态 <ArrowRight size={11} aria-hidden="true" />
              </button>
            ) : null}
          </header>
          {schedule.length > 0 ? (
            <ul className="course-bento-schedule">
              {schedule.map((slot) => (
                <li key={slot.key} className="course-bento-slot">
                  <span className="course-bento-slot-day">
                    {WEEKDAY_LABELS[slot.weekday] ?? '周'}
                  </span>
                  <span className="course-bento-slot-time">
                    {slot.startTime}–{slot.endTime}
                  </span>
                  {slot.location ? (
                    <span className="course-bento-slot-place">
                      <MapPin size={10} aria-hidden="true" /> {slot.location}
                    </span>
                  ) : null}
                  {slot.weeksLabel ? (
                    <span className="course-bento-slot-weeks">{slot.weeksLabel}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="course-bento-hint">平台暂未提供这门课的每周排课时间。</p>
          )}

          {scoreSummary ? (
            <div className="course-bento-score">
              <div className="course-bento-score-total">
                <Award size={13} aria-hidden="true" />
                <span className="course-bento-score-label">综合成绩</span>
                <span className="course-bento-score-value">
                  {scoreSummary.overall}
                  {scoreSummary.max ? (
                    <span className="course-bento-score-max"> / {scoreSummary.max}</span>
                  ) : null}
                </span>
              </div>
              {scoreSummary.highlights.length > 0 ? (
                <ul className="course-bento-weights">
                  {scoreSummary.highlights.map((highlight) => (
                    <li key={highlight.key} className="course-bento-weight">
                      <span className="course-bento-weight-label">{highlight.label}</span>
                      <span className="course-bento-weight-value">{highlight.value}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </section>

        {showDynamicsCard ? (
          <section className="course-bento-card" aria-label="课堂动态与考试通知">
            <header className="course-bento-card-head">
              <span className="course-bento-card-title">
                <Radio size={13} aria-hidden="true" />
                考试与动态
              </span>
              <button
                type="button"
                className="course-bento-more"
                onClick={() => onShowTab('updates')}
              >
                查看全部 <ArrowRight size={11} aria-hidden="true" />
              </button>
            </header>
            <ul className="course-bento-list">
              {dynamics.map((row) => (
                <li key={row.key} className="course-bento-dynamic">
                  <span className={`course-bento-dynamic-tag tone-${row.tone}`}>
                    {row.kindLabel}
                  </span>
                  <span className="course-bento-dynamic-title">{row.title}</span>
                  <span className="course-bento-dynamic-meta">{row.meta}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </aside>
    </div>
  )
}
