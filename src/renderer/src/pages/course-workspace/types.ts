import type { JSX } from 'react'
import { getCourseClassLabel } from '@shared/course-identity'
import type {
  AppNotice,
  Chapter,
  ChapterResource,
  Course,
  CourseActivitiesSnapshot,
  CourseScoreOverviewDto,
  Exam,
  HomeworkDraftSummary,
  JwxtAcademicProgressItem,
  Material,
  MaterialLocalFile,
  PortalDownload,
  StudyNote,
  StudyNoteUpsertInput,
  StudyPoint,
  Task
} from '@shared/types'
import type {
  ChapterFilterMode,
  ChapterOfficialDestination,
  CourseResumeTarget,
  StudyResumeMap
} from '@shared/course-workflow'
import type {
  BatchDispatchFailure,
  BatchDownloadPlan,
  BatchTrackedItem,
  BatchTransferSummary,
  CourseDownloadSummary,
  MaterialDownloadState,
  MaterialDownloadStatusFilter,
  MaterialFolderEntry,
  MaterialKindFilter
} from '@shared/materials'
import type { CourseProgress } from '@shared/study-progress'
import type { PdfPreviewTarget } from '../../components/PdfPreviewModal'
import type { NoteDraftStore } from '../../lib/note-drafts'
import type { SourceFilter } from '../../lib/platform-filter'
import type { ToastKind } from '../../components/ToastStack'

export type CourseWorkspaceTab =
  | 'chapters'
  | 'tasks'
  | 'activities'
  | 'materials'
  | 'notes'
  | 'updates'

export const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const

/**
 * 课程副标题消歧索引：按「课名 → 教学班」统计重名情况。
 * 重名课程必须显示教学班（否则两行完全一样），唯一课名课程只展示清爽的教师/来源信息。
 */
export interface CourseSubtitleIndex {
  /** 出现 ≥ 2 次的课名。 */
  duplicateNames: ReadonlySet<string>
  /** 同课名下连教学班也重名的组合（`课名\u0000教学班`），此时必须回落到完整班级标识。 */
  duplicateNameAndClass: ReadonlySet<string>
}

const NAME_CLASS_SEPARATOR = '\u0000'

export function buildCourseSubtitleIndex(courses: readonly Course[]): CourseSubtitleIndex {
  const byName = new Map<string, Course[]>()
  for (const course of courses) {
    const key = course.name.trim()
    const list = byName.get(key)
    if (list) list.push(course)
    else byName.set(key, [course])
  }
  const duplicateNames = new Set<string>()
  const duplicateNameAndClass = new Set<string>()
  for (const [name, list] of byName) {
    if (list.length < 2) continue
    duplicateNames.add(name)
    const classCount = new Map<string, number>()
    for (const course of list) {
      const className = course.className?.trim() ?? ''
      classCount.set(className, (classCount.get(className) ?? 0) + 1)
    }
    for (const [className, count] of classCount) {
      if (count > 1) duplicateNameAndClass.add(`${name}${NAME_CLASS_SEPARATOR}${className}`)
    }
  }
  return { duplicateNames, duplicateNameAndClass }
}

/** 列表/画廊用的精简副标题：重名课显示教学班，唯一课名显示教师或来源。 */
export function resolveCourseSubtitle(course: Course, index: CourseSubtitleIndex): string {
  const name = course.name.trim()
  const className = course.className?.trim() ?? ''
  if (index.duplicateNames.has(name)) {
    if (
      className &&
      !index.duplicateNameAndClass.has(`${name}${NAME_CLASS_SEPARATOR}${className}`)
    ) {
      return `教学班 ${className}`
    }
    return getCourseClassLabel(course)
  }
  const teacher = course.teacher?.trim()
  if (teacher) return teacher
  return course.source === 'unipus' ? 'U校园教材' : '本学期课程'
}

/** 悬停提示用的完整身份：教学班 + 课程号 + 班级 + 教师，一次给全，不在行内堆砌。 */
export function resolveCourseFullTitle(course: Course): string {
  const parts = [course.name.trim()]
  const classLabel = getCourseClassLabel(course)
  if (classLabel) parts.push(classLabel)
  const teacher = course.teacher?.trim()
  if (teacher) parts.push(teacher)
  const semester = course.semester?.trim()
  if (semester) parts.push(semester)
  return parts.filter(Boolean).join(' · ')
}

export interface CourseWorkspaceProps {
  courses: Course[]
  chapters: Chapter[]
  points: StudyPoint[]
  tasks: Task[]
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  materials: Material[]
  studyNotes?: StudyNote[] | undefined
  noteDrafts: NoteDraftStore
  exams: Exam[]
  notices: AppNotice[]
  downloads: PortalDownload[]
  /** 教务培养方案学分进度（只读）；为空时课程页不渲染任何额外元素。 */
  academicProgress?: readonly JwxtAcademicProgressItem[] | undefined
  readOnly?: boolean | undefined
  capabilities?: import('../../lib/workspace-capabilities').WorkspaceCapabilities
  authenticated?: boolean | undefined
  onConnectChaoxing?: (() => void) | undefined
  onQuickSync?: (() => void) | undefined
  localFiles?: readonly MaterialLocalFile[] | undefined
  onOpenLocalMaterial?: ((materialId: string) => void) | undefined
  onRevealLocalMaterial?: ((materialId: string) => void) | undefined
  onRefreshLocalFiles?: (() => void) | undefined
  onRecordDownload?: ((download: PortalDownload) => void) | undefined
  selectedCourseId: string | null
  onSelectCourse: (courseId: string) => void
  focusCourseId?: string | null
  focusChapterId?: string | null
  focusTab?: CourseWorkspaceTab | null
  focusNoteId?: string | null | undefined
  focusMaterialId?: string | null | undefined
  onFocusMaterialHandled?: (() => void) | undefined
  focusActivityId?: string | null | undefined
  onFocusActivityHandled?: (() => void) | undefined
  onFocusHandled?: () => void
  onFocusChapterHandled?: () => void
  onFocusTabHandled?: () => void
  onViewContextChange?: (courseId: string | null, tab: CourseWorkspaceTab) => void
  onFocusNoteHandled?: (() => void) | undefined
  downloadPanelOpen: boolean
  onDownloadPanelHandled: () => void
  onToggleFavorite: (course: Course) => Promise<void>
  onOpenOfficial: (course: Course) => void
  onOpenPortalUrl?: (url: string, successMessage?: string) => void
  onRetryCourse: (course: Course) => Promise<void>
  onTogglePoint: (point: StudyPoint, completed: boolean) => Promise<void>
  onOpenChapter: (course: Course, chapter: Chapter) => Promise<void>
  onOpenResource: (resource: ChapterResource, fallbackSectionUrl?: string | null) => Promise<void>
  /** 切换页签/课程时作废在途的章节附件预览请求，避免慢请求随后弹出过期预览。 */
  onChapterIntentInvalidate?: (() => void) | undefined
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onToggleTask: (task: Task) => void
  onArchiveTask?: ((task: Task, archived: boolean) => void) | undefined
  onCreateTaskForCourse?: (courseId: string) => void
  onDownloadMaterial: (material: Material) => void
  onPreviewMaterial: (material: Material) => void
  onOpenPdfPreview?: ((target: PdfPreviewTarget) => void) | undefined
  onOpenDownload: (download: PortalDownload) => void
  onRevealDownload: (download: PortalDownload) => void
  onCancelDownload: (download: PortalDownload) => void
  onRetryDownload: (download: PortalDownload) => void
  onDeleteDownload: (download: PortalDownload) => void
  onClearDownloads: () => void
  onCreateNote?: ((input: StudyNoteUpsertInput) => Promise<StudyNote>) | undefined
  onUpdateNote?: ((id: string, input: StudyNoteUpsertInput) => Promise<StudyNote>) | undefined
  onDeleteNote?: ((id: string) => Promise<void>) | undefined
  onExportNoteMarkdown?: ((suggestedName: string, content: string) => Promise<void>) | undefined
  onOpenChapterNote?: ((course: Course, chapter: Chapter, points: StudyPoint[]) => void) | undefined
  onOpenMaterialNote?: ((course: Course, material: Material) => void) | undefined
  onOpenExamReviewNote?: ((exam: Exam, course: Course | null) => void) | undefined
  onSendNoteToHomeworkSubmission?: ((task: Task, note: StudyNote) => void) | undefined
  onCreateTaskFromNotice?: ((notice: AppNotice, course: Course | null) => void) | undefined
  onSaveNoticeAsNote?: ((notice: AppNotice, course: Course | null) => void) | undefined
  onViewAllExams?: () => void
  onViewAllNotices?: () => void
  activitiesSnapshot?: CourseActivitiesSnapshot | null | undefined
  activitiesLoading?: boolean | undefined
  onRefreshActivities?: ((courseKey?: string) => void) | undefined
  onToggleCourseActivityIgnored?: ((courseKey: string, ignored: boolean) => void) | undefined
  scoreOverviewByCourse?: Readonly<Record<string, CourseScoreOverviewDto>> | undefined
  scoreLoadingCourseId?: string | null | undefined
  onRefreshCourseScore?: ((course: Course) => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

export interface CourseScoreHighlight {
  key: string
  label: string
  value: string
}

export interface CourseScoreSummary {
  overall: string
  max: string | null
  highlights: CourseScoreHighlight[]
}

export interface CourseRailStats {
  progress: number | null
  progressDone: number
  progressTotal: number
  pendingTasks: number
  materialCount: number
}

export interface CourseRailProps {
  courses: Course[]
  chapters: Chapter[]
  points: StudyPoint[]
  tasks: Task[]
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  materials: Material[]
  downloads: PortalDownload[]
  query: string
  onQueryChange: (value: string) => void
  semester: string
  onSemesterChange: (value: string) => void
  favoritesOnly: boolean
  onToggleFavoritesOnly: () => void
  attentionOnly: boolean
  onToggleAttentionOnly: () => void
  filteredCourses: Course[]
  activeCourseId: string | null
  resumeMap: StudyResumeMap
  onResumeLastStudied: (course: Course, chapterId: string) => void
  onSelectCourse: (courseId: string) => void
  showDownloads: boolean
  onToggleDownloads: () => void
  activeDownloads: number
  failedDownloads: number
  /** 平台筛选提升到 CourseWorkspace，课程画廊与侧栏共用同一套筛选状态。 */
  sourceFilter?: SourceFilter | undefined
  onSourceFilterChange?: ((next: SourceFilter) => void) | undefined
  /** 课程画廊入口：当前主舞台是否正在展示全部课程书架。 */
  galleryOpen?: boolean | undefined
  onToggleGallery?: (() => void) | undefined
  /** 侧栏折叠（专注阅读 / 笔记 / 资料空间）；默认展开以保持开箱可见。 */
  railCollapsed?: boolean | undefined
  onToggleRailCollapsed?: (() => void) | undefined
}

export interface CourseTabCounts {
  chapters: number
  tasks: number
  activities: number
  materials: number
  notes: number
  updates: number
}

export interface CourseTabsProps {
  activeTab: CourseWorkspaceTab
  counts: CourseTabCounts
  onSelect: (tab: CourseWorkspaceTab) => void
  /** U校园 课程不提供学习通课堂活动扫描。 */
  showActivities?: boolean | undefined
}

export interface CourseResumeBannerProps {
  course: Course
  resumeTarget: CourseResumeTarget
  nextUrgentTask: Task | null
  onRecordStudyActivity: (
    courseId: string,
    chapterId: string,
    section?: StudyActivitySection | null
  ) => void
  onFocusChapter: (chapterId: string) => void
  onOpenTask: (task: Task) => void
  onOpenOfficialResume: () => void
  onShowTasks: () => void
}

export interface StudyActivitySection {
  number?: string | null
  title?: string | null
}

export interface CourseChaptersTabProps {
  course: Course
  chapters: Chapter[]
  pointsByChapter: ReadonlyMap<string, StudyPoint[]>
  progress: CourseProgress | null
  resumeTarget: CourseResumeTarget | null
  notes: StudyNote[]
  chapterQuery: string
  onChapterQueryChange: (value: string) => void
  chapterFilter: ChapterFilterMode
  onChapterFilterChange: (mode: ChapterFilterMode) => void
  expandedChapterIds: ReadonlySet<string>
  onToggleChapter: (chapterId: string) => void
  onToggleAllChapters: () => void
  focusedChapterId: string | null
  pendingPointId: string | null
  onTogglePoint: (point: StudyPoint) => Promise<void>
  onOpenChapterNote?: ((course: Course, chapter: Chapter, points: StudyPoint[]) => void) | undefined
  onOpenDestination: (
    course: Course,
    chapter: Chapter,
    destination: ChapterOfficialDestination
  ) => Promise<void>
  onOpenResource: (resource: ChapterResource, fallbackSectionUrl?: string | null) => Promise<void>
  onRecordStudyActivity: (
    courseId: string,
    chapterId: string,
    section?: StudyActivitySection | null
  ) => void
  /** 零章节时在说明条下方渲染完整课程总览，彻底消灭大片空白。 */
  overviewSlot?: JSX.Element | null | undefined
  /** 有章节时在宽屏右栏渲染紧凑的课程伴随脉搏。 */
  pulseSlot?: JSX.Element | null | undefined
  officialUrl?: string | null | undefined
  refreshing?: boolean | undefined
  onRefreshCourse?: (() => void) | undefined
  onOpenOfficial?: (() => void) | undefined
}

export interface CourseTasksTabProps {
  course: Course
  tasks: Task[]
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  readOnly?: boolean | undefined
  capabilities?: import('../../lib/workspace-capabilities').WorkspaceCapabilities | undefined
  taskFilter: CourseTaskFilter
  onTaskFilterChange: (filter: CourseTaskFilter) => void
  onCreateTaskForCourse?: ((courseId: string) => void) | undefined
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onToggleTask: (task: Task) => void
  onArchiveTask?: ((task: Task, archived: boolean) => void) | undefined
}

export type CourseTaskFilter = 'all' | 'open' | 'done' | 'archived'

export interface CourseUpdatesTabProps {
  course: Course
  courseExams: Exam[]
  courseNotices: AppNotice[]
  exams: Exam[]
  notices: AppNotice[]
  ambiguous: boolean
  scoreOverview: CourseScoreOverviewDto | null
  scoreLoading: boolean
  onRefreshScore?: ((course: Course) => void) | undefined
  onOpenOfficial: (course: Course) => void
  onOpenExamReviewNote?: ((exam: Exam, course: Course | null) => void) | undefined
  onCreateTaskFromNotice?: ((notice: AppNotice, course: Course | null) => void) | undefined
  onSaveNoticeAsNote?: ((notice: AppNotice, course: Course | null) => void) | undefined
  onViewAllExams?: (() => void) | undefined
  onViewAllNotices?: (() => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

export interface BatchSessionState {
  courseId: string
  trackedDownloads: BatchTrackedItem[]
  dispatchFailed: BatchDispatchFailure[]
  skippedCompletedCount: number
  skippedInProgressCount: number
}

export interface MaterialKindCounts {
  file: number
  folder: number
  link: number
  activeKinds: number
}

export interface CourseMaterialsController {
  query: string
  folderPath: string
  kindFilter: MaterialKindFilter
  downloadFilter: MaterialDownloadStatusFilter
  selectMode: boolean
  selectedMaterialIds: ReadonlySet<string>
  batchDownloading: boolean
  batchSession: BatchSessionState | null
  batchSummary: BatchTransferSummary | null
  batchPlan: BatchDownloadPlan
  allCourseMaterials: Material[]
  courseMaterials: Material[]
  visibleDownloadableMaterials: Material[]
  visibleUndownloadedMaterials: Material[]
  kindCounts: MaterialKindCounts
  hasFolders: boolean
  subFolders: MaterialFolderEntry[]
  downloadSummary: CourseDownloadSummary
  downloadStateMap: ReadonlyMap<string, MaterialDownloadState>
  focusedMaterialId: string | null
  onQueryChange: (value: string) => void
  onFolderPathChange: (path: string) => void
  onKindFilterChange: (filter: MaterialKindFilter) => void
  onDownloadFilterChange: (filter: MaterialDownloadStatusFilter) => void
  onToggleSelectMode: () => void
  onToggleSelected: (materialId: string) => void
  onSelectMaterials: (ids: readonly string[]) => void
  onClearSelection: () => void
  onBatchDownload: (includeCompleted?: boolean) => Promise<void>
  onRetryBatchFailed: () => Promise<void>
  onSelectFailedMaterials: (materialIds: readonly string[]) => void
  onCloseBatchSummary: () => void
  onDownloadCurrentFolderUndownloaded: () => Promise<void>
  focusMaterial: (materialId: string) => void
}

export interface UseCourseMaterialsControllerInput {
  readOnly?: boolean
  course: Course | null
  materials: Material[]
  downloads: PortalDownload[]
  localFiles: readonly MaterialLocalFile[]
  notify: (kind: ToastKind, message: string) => void
  onRecordDownload?: ((download: PortalDownload) => void) | undefined
  onDownloadMaterial: (material: Material) => void
  onLocateMaterial: (courseId: string, materialId: string) => void
}

export interface CourseMaterialsTabProps {
  readOnly?: boolean
  course: Course
  controller: CourseMaterialsController
  downloads: PortalDownload[]
  localFiles: readonly MaterialLocalFile[]
  notes: StudyNote[]
  activeDownloads: number
  failedDownloads: number
  officialUrl: string | null
  onOpenDownloadManager: () => void
  onOpenOfficial: (course: Course) => void
  onOpenPortalUrl?: ((url: string, successMessage?: string) => void) | undefined
  notify: (kind: ToastKind, message: string) => void
  onOpenLocalMaterial?: ((materialId: string) => void) | undefined
  onRevealLocalMaterial?: ((materialId: string) => void) | undefined
  onOpenDownload: (download: PortalDownload) => void
  onRevealDownload: (download: PortalDownload) => void
  onCancelDownload: (download: PortalDownload) => void
  onRetryDownload: (download: PortalDownload) => void
  onDownloadMaterial: (material: Material) => void
  onPreviewMaterial: (material: Material) => void
  onOpenPdfPreview?: ((target: PdfPreviewTarget) => void) | undefined
  onOpenMaterialNote?: ((course: Course, material: Material) => void) | undefined
}

export interface CourseDownloadsSheetProps {
  readOnly?: boolean
  downloads: PortalDownload[]
  localFiles: readonly MaterialLocalFile[]
  courses: Course[]
  materials: Material[]
  activeCourseId: string | null
  downloadDirectory: string | null
  onLocateMaterial: (courseId: string, materialId: string) => void
  onOpen: (download: PortalDownload) => void
  onReveal: (download: PortalDownload) => void
  onCancel: (download: PortalDownload) => void
  onRetry: (download: PortalDownload) => void
  onDelete: (download: PortalDownload) => void
  onClear: () => void
  onClose: () => void
  notify: (kind: ToastKind, message: string) => void
}
