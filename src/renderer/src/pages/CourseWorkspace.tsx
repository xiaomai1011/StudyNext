import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent
} from 'react'
import {
  ArrowRight,
  BookOpen,
  ExternalLink,
  LayoutGrid,
  LogIn,
  MapPin,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Star,
  UserRound
} from 'lucide-react'
import type {
  Chapter,
  Course,
  CourseScoreOverviewDto,
  StudyNoteKind,
  StudyPoint
} from '@shared/types'
import {
  examsForCourse,
  getCourseOfficialUrl,
  isAmbiguousCourseName,
  sortCourseWorkspaceTasks,
  findUniqueCourseByName
} from '@shared/course-context'
import {
  courseNeedsAttention,
  parseStudyResumeStorage,
  resolveCourseResumeTarget,
  STUDY_RESUME_STORAGE_KEY,
  upsertStudyResumeRecord,
  type ChapterFilterMode,
  type ChapterOfficialDestination,
  type StudyResumeMap
} from '@shared/course-workflow'
import { countFailedDownloads, filterCourseMaterials } from '@shared/materials'
import { formatRemainingCompact } from '@shared/domain'
import { resolveUnipusPortalTargetUrl } from '@shared/portal-url'
import { dataSourceLabel } from '@shared/platform-connector'
import { getCourseSemester } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { isTaskActionable, isTaskClosedOrArchived } from '@shared/task-state'
import { isTaskCompleted } from '@shared/task-workflow'
import { CourseNotebook } from '../components/CourseNotebook'
import { CourseActivitiesPanel } from '../components/CourseActivitiesPanel'
import { SourcePill } from '../components/SourceBadges'
import { errorMessage } from '../lib/format'
import {
  buildCourseHeroDial,
  deduplicateCourseSchedule,
  pickCourseCoverPattern
} from '../lib/course-schedule-display'
import { DEFAULT_SOURCE_FILTER, filterBySource, type SourceFilter } from '../lib/platform-filter'
import { Button, EmptyState } from '../ui/primitives'
import { CourseRail } from './course-workspace/CourseRail'
import { CourseHeroDial, CourseResumeBanner, CourseTabs } from './course-workspace/CourseTabs'
import { CourseChaptersTab } from './course-workspace/CourseChaptersTab'
import { CourseGallery, CourseCoverPatternArt } from './course-workspace/CourseGallery'
import { CourseOverviewBento } from './course-workspace/CourseOverviewBento'
import { CourseTasksTab } from './course-workspace/CourseTasksTab'
import {
  CourseDownloadsSheet,
  CourseMaterialsTab,
  useCourseMaterialsController
} from './course-workspace/CourseMaterialsTab'
import { CourseUpdatesTab } from './course-workspace/CourseUpdatesTab'
import {
  WEEKDAY_LABELS,
  type CourseScoreHighlight,
  type CourseScoreSummary,
  type CourseTaskFilter,
  type CourseWorkspaceProps,
  type CourseWorkspaceTab
} from './course-workspace/types'

export type { CourseWorkspaceTab } from './course-workspace/types'

/** 六个页签的固定顺序，用于计算切页方向（±10px 的方向感过渡）。 */
const TAB_ORDER: readonly CourseWorkspaceTab[] = [
  'chapters',
  'tasks',
  'activities',
  'materials',
  'notes',
  'updates'
]

const NOTE_TEMPLATE_TITLE: Readonly<Record<StudyNoteKind, string>> = {
  lecture: '课堂笔记',
  review: '复习提纲',
  draft: '作业草稿',
  mistake: '错题复盘'
}

function formatScoreNumber(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

/**
 * 课程头部下方的成绩概览条：仅在已加载成绩（ok / partial）时展示。
 * 最多 2 项关键构成（优先带权重且有得分的项），完整明细在「考试与通知」页签。
 */
function summarizeCourseScore(
  overview: CourseScoreOverviewDto | null | undefined
): CourseScoreSummary | null {
  if (!overview) return null
  if (overview.availability !== 'ok' && overview.availability !== 'partial') return null
  const overall = overview.overallScore === null ? '—' : formatScoreNumber(overview.overallScore)
  const max = overview.maxScore === null ? null : formatScoreNumber(overview.maxScore)
  const highlights: CourseScoreHighlight[] = []
  for (const weight of overview.weights) {
    if (highlights.length >= 2) break
    const label = weight.label.trim()
    if (!label) continue
    const parts: string[] = []
    if (weight.earnedScore !== null && weight.fullScore !== null) {
      parts.push(`${formatScoreNumber(weight.earnedScore)}/${formatScoreNumber(weight.fullScore)}`)
    } else if (weight.earnedScore !== null) {
      parts.push(formatScoreNumber(weight.earnedScore))
    } else if (weight.originScore != null) {
      parts.push(formatScoreNumber(weight.originScore))
    }
    if (weight.detail?.trim()) parts.push(weight.detail.trim())
    if (parts.length === 0) continue
    highlights.push({ key: weight.key, label, value: parts.join(' · ') })
  }
  return { overall, max, highlights }
}

export function CourseWorkspace({
  courses,
  chapters,
  points,
  tasks,
  homeworkDraftSummaries,
  materials,
  studyNotes = [],
  noteDrafts,
  exams,
  notices,
  downloads,
  academicProgress = [],
  capabilities,
  readOnly = capabilities?.readOnly ?? false,
  authenticated = false,
  onConnectChaoxing,
  onQuickSync,
  localFiles = [],
  onOpenLocalMaterial,
  onRevealLocalMaterial,
  onRefreshLocalFiles,
  onRecordDownload,
  selectedCourseId,
  onSelectCourse,
  focusCourseId,
  focusChapterId,
  focusTab,
  onViewContextChange,
  focusNoteId,
  focusMaterialId,
  onFocusMaterialHandled,
  focusActivityId,
  onFocusActivityHandled,
  onFocusHandled,
  onFocusChapterHandled,
  onFocusTabHandled,
  onFocusNoteHandled,
  downloadPanelOpen,
  onDownloadPanelHandled,
  onToggleFavorite,
  onOpenOfficial,
  onOpenPortalUrl,
  onRetryCourse,
  onTogglePoint,
  onOpenChapter,
  onOpenResource,
  onChapterIntentInvalidate,
  onOpenTask,
  onOpenTaskInPortal,
  onOpenSubmissionWorkbench,
  onToggleTask,
  onArchiveTask,
  onCreateTaskForCourse,
  onDownloadMaterial,
  onPreviewMaterial,
  onOpenPdfPreview,
  onOpenDownload,
  onRevealDownload,
  onCancelDownload,
  onRetryDownload,
  onDeleteDownload,
  onClearDownloads,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onExportNoteMarkdown,
  onOpenChapterNote,
  onOpenMaterialNote,
  onOpenExamReviewNote,
  onSendNoteToHomeworkSubmission,
  onCreateTaskFromNotice,
  onSaveNoticeAsNote,
  onViewAllExams,
  onViewAllNotices,
  activitiesSnapshot = null,
  activitiesLoading = false,
  onRefreshActivities,
  onToggleCourseActivityIgnored,
  scoreOverviewByCourse,
  scoreLoadingCourseId = null,
  onRefreshCourseScore,
  notify
}: CourseWorkspaceProps): JSX.Element {
  const [courseQuery, setCourseQuery] = useState('')
  const [semester, setSemester] = useState('全部学期')
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [attentionOnly, setAttentionOnly] = useState(false)
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(DEFAULT_SOURCE_FILTER)
  const [galleryOpen, setGalleryOpen] = useState(false)
  const [railCollapsed, setRailCollapsed] = useState(false)
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [bentoNoteFocusId, setBentoNoteFocusId] = useState<string | null>(null)
  const [panelMotion, setPanelMotion] = useState<{
    dir: 'forward' | 'backward' | null
    flip: boolean
  }>({ dir: null, flip: false })
  const [activeTab, setActiveTab] = useState<CourseWorkspaceTab>('chapters')
  const [chapterQuery, setChapterQuery] = useState('')
  const [chapterFilter, setChapterFilter] = useState<ChapterFilterMode>('all')
  const [taskFilter, setTaskFilter] = useState<CourseTaskFilter>('all')
  const [expandedChapterIds, setExpandedChapterIds] = useState<Set<string>>(() => new Set())
  const [focusedChapterId, setFocusedChapterId] = useState<string | null>(null)
  const focusTimerRef = useRef<number | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [pendingPointId, setPendingPointId] = useState<string | null>(null)
  const [showDownloads, setShowDownloads] = useState(false)
  const [downloadDirectory, setDownloadDirectory] = useState<string | null>(null)
  const [resumeMap, setResumeMap] = useState<StudyResumeMap>(() => {
    try {
      return parseStudyResumeStorage(window.localStorage.getItem(STUDY_RESUME_STORAGE_KEY))
    } catch {
      return {}
    }
  })

  const recordStudyActivity = (
    courseId: string,
    chapterId: string,
    section?: { number?: string | null; title?: string | null } | null
  ): void => {
    const nextRecord = {
      courseId,
      chapterId,
      sectionNumber: section?.number?.trim() || null,
      sectionTitle: section?.title?.trim() || null,
      updatedAt: new Date().toISOString()
    }
    setResumeMap((prev) => {
      const next = upsertStudyResumeRecord(prev, nextRecord)
      try {
        window.localStorage.setItem(STUDY_RESUME_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // localStorage may be unavailable in restricted contexts; keep in-memory state.
      }
      return next
    })
  }

  const attentionCourseIds = useMemo(() => {
    const ids = new Set<string>()
    for (const course of courses) {
      if (courseNeedsAttention(course.id, chapters, points, tasks)) {
        ids.add(course.id)
      }
    }
    return ids
  }, [chapters, courses, points, tasks])

  const filteredCourses = useMemo(() => {
    const q = courseQuery.trim().toLocaleLowerCase()
    return courses
      .filter((course) => {
        if (favoritesOnly && !course.favorite) return false
        if (attentionOnly && !attentionCourseIds.has(course.id)) return false
        if (semester !== '全部学期' && getCourseSemester(course) !== semester) return false
        if (!q) return true
        return `${course.name} ${course.code} ${course.teacher} ${course.className ?? ''} ${course.clazzId ?? ''}`
          .toLocaleLowerCase()
          .includes(q)
      })
      .sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
        return a.name.localeCompare(b.name, 'zh-CN')
      })
  }, [attentionCourseIds, attentionOnly, courses, courseQuery, favoritesOnly, semester])

  const galleryCourses = useMemo(
    () => filterBySource(filteredCourses, sourceFilter),
    [filteredCourses, sourceFilter]
  )

  const hasActiveFilters =
    Boolean(courseQuery.trim()) ||
    semester !== '全部学期' ||
    favoritesOnly ||
    attentionOnly ||
    sourceFilter !== DEFAULT_SOURCE_FILTER

  const clearAllFilters = (): void => {
    setCourseQuery('')
    setSemester('全部学期')
    setFavoritesOnly(false)
    setAttentionOnly(false)
    setSourceFilter(DEFAULT_SOURCE_FILTER)
  }

  const activeCourse = useMemo(() => {
    if (selectedCourseId) {
      const exact = courses.find((course) => course.id === selectedCourseId)
      if (exact) return exact
    }
    return filteredCourses[0] ?? courses[0] ?? null
  }, [courses, filteredCourses, selectedCourseId])

  useEffect(() => {
    onViewContextChange?.(activeCourse?.id ?? null, activeTab)
  }, [activeCourse?.id, activeTab, onViewContextChange])

  useEffect(() => {
    if (!focusCourseId) return
    onSelectCourse(focusCourseId)
    clearAllFilters()
    onFocusHandled?.()
  }, [focusCourseId, onFocusHandled, onSelectCourse])

  useEffect(() => {
    if (!focusTab) return
    setOverviewOpen(false)
    setActiveTab(focusTab)
    onFocusTabHandled?.()
  }, [focusTab, onFocusTabHandled])

  useEffect(() => {
    if (!downloadPanelOpen) return
    setShowDownloads(true)
    onDownloadPanelHandled()
  }, [downloadPanelOpen, onDownloadPanelHandled])

  const clearChapterFocus = (): void => {
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current)
      focusTimerRef.current = null
    }
    setFocusedChapterId(null)
  }

  const handleSelectCourse = (courseId: string): void => {
    clearChapterFocus()
    setShowDownloads(false)
    setGalleryOpen(false)
    setOverviewOpen(false)
    onSelectCourse(courseId)
  }

  // 切页方向感过渡：只改 class，不重挂载任何子树（尤其不能重挂载 CourseNotebook）。
  const prevTabRef = useRef<CourseWorkspaceTab>(activeTab)
  const prevCourseIdRef = useRef<string | null>(activeCourse?.id ?? null)
  useEffect(() => {
    const prevTab = prevTabRef.current
    const prevCourseId = prevCourseIdRef.current
    const nextCourseId = activeCourse?.id ?? null
    prevTabRef.current = activeTab
    prevCourseIdRef.current = nextCourseId
    if (prevCourseId !== nextCourseId) {
      setPanelMotion((prev) => ({ dir: null, flip: prev.flip }))
      return
    }
    if (prevTab === activeTab) return
    const delta = TAB_ORDER.indexOf(activeTab) - TAB_ORDER.indexOf(prevTab)
    if (delta === 0) return
    setPanelMotion((prev) => ({
      dir: delta > 0 ? 'forward' : 'backward',
      flip: !prev.flip
    }))
  }, [activeTab, activeCourse?.id])

  useEffect(() => {
    setChapterQuery('')
    setChapterFilter('all')
    setTaskFilter('all')
  }, [activeCourse?.id])

  const onChapterIntentInvalidateRef = useRef(onChapterIntentInvalidate)
  onChapterIntentInvalidateRef.current = onChapterIntentInvalidate

  // 切换页签或课程时作废在途的章节附件预览请求，避免慢请求随后弹出过期预览。
  useEffect(() => {
    onChapterIntentInvalidateRef.current?.()
  }, [activeTab, activeCourse?.id])

  const onRefreshLocalFilesRef = useRef(onRefreshLocalFiles)
  onRefreshLocalFilesRef.current = onRefreshLocalFiles

  const activeCourseId = activeCourse?.id ?? null
  useEffect(() => {
    if (activeTab === 'materials' && activeCourseId) {
      onRefreshLocalFilesRef.current?.()
    }
  }, [activeCourseId, activeTab])

  useEffect(() => {
    if (!showDownloads) return
    let cancelled = false
    void window.studynext?.portal
      ?.downloadDirectory?.()
      .then((dir) => {
        if (!cancelled && dir) setDownloadDirectory(dir)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [showDownloads])

  const focusAndRevealChapter = (chapterId: string): void => {
    setOverviewOpen(false)
    setActiveTab('chapters')
    setChapterQuery('')
    setChapterFilter('all')
    setExpandedChapterIds((prev) => new Set([...prev, chapterId]))
    setFocusedChapterId(chapterId)
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current)
    }
    focusTimerRef.current = window.setTimeout(() => {
      setFocusedChapterId(null)
      focusTimerRef.current = null
    }, 2600)
    window.requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(
        `.chapter-card[data-chapter-id="${CSS.escape(chapterId)}"]`
      )
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    })
  }

  useEffect(() => {
    if (!focusChapterId) return
    focusAndRevealChapter(focusChapterId)
    onFocusChapterHandled?.()
  }, [focusChapterId, onFocusChapterHandled])

  useEffect(() => {
    return () => {
      if (focusTimerRef.current !== null) {
        window.clearTimeout(focusTimerRef.current)
        focusTimerRef.current = null
      }
    }
  }, [])

  const handleResumeLastStudied = (course: Course, chapterId: string): void => {
    clearAllFilters()
    handleSelectCourse(course.id)
    focusAndRevealChapter(chapterId)
  }

  const courseChapters = useMemo(() => {
    if (!activeCourse) return []
    return chapters
      .filter((chapter) => chapter.courseId === activeCourse.id)
      .sort((a, b) => a.sortOrder - b.sortOrder)
  }, [activeCourse, chapters])

  useEffect(() => {
    if (courseChapters.length === 0) return
    const first = courseChapters[0]
    if (!first) return
    setExpandedChapterIds((prev) => {
      if (courseChapters.some((ch) => prev.has(ch.id))) return prev
      return new Set([...prev, first.id])
    })
  }, [courseChapters])

  const pointsByChapter = useMemo(() => {
    const map = new Map<string, StudyPoint[]>()
    for (const point of points) {
      const list = map.get(point.chapterId) ?? []
      list.push(point)
      map.set(point.chapterId, list)
    }
    for (const list of map.values()) list.sort((a, b) => a.sortOrder - b.sortOrder)
    return map
  }, [points])

  const activeResumeTarget = useMemo(() => {
    if (!activeCourse) return null
    return resolveCourseResumeTarget(
      activeCourse,
      courseChapters,
      pointsByChapter,
      resumeMap[activeCourse.id]
    )
  }, [activeCourse, courseChapters, pointsByChapter, resumeMap])

  const activeProgress = useMemo(
    // 传入完整 course：U校园 课程无任务点明细时使用教材汇总进度（如 37% · 95/257）。
    () => (activeCourse ? getCourseProgress(activeCourse, chapters, points) : null),
    [activeCourse, chapters, points]
  )

  const activeScoreSummary = useMemo(
    () => (activeCourse ? summarizeCourseScore(scoreOverviewByCourse?.[activeCourse.id]) : null),
    [activeCourse, scoreOverviewByCourse]
  )

  const courseTasks = useMemo(() => {
    if (!activeCourse) return []
    return sortCourseWorkspaceTasks(tasks.filter((task) => task.courseId === activeCourse.id))
  }, [activeCourse, tasks])

  /** 本课真正仍可作答的作业：已完成 / 待审核 / 已关闭 / 已归档一律不进入「本课待交」。 */
  const actionableCourseTasks = useMemo(
    () => courseTasks.filter((task) => isTaskActionable(task)),
    [courseTasks]
  )

  const reviewingCourseTaskCount = useMemo(
    () =>
      courseTasks.filter(
        (task) =>
          task.platformStatusKind === 'pending_review' || task.platformStatusKind === 'submitted'
      ).length,
    [courseTasks]
  )

  const nextUrgentTask = useMemo(
    () => courseTasks.find((task) => isTaskActionable(task)) ?? null,
    [courseTasks]
  )

  const allCourseMaterials = useMemo(() => {
    if (!activeCourse) return []
    return filterCourseMaterials(materials, activeCourse.id)
  }, [activeCourse, materials])

  const courseStudyNotes = useMemo(() => {
    if (!activeCourse) return []
    return studyNotes.filter((note) => note.courseId === activeCourse.id)
  }, [activeCourse, studyNotes])

  const courseExams = useMemo(() => {
    if (!activeCourse) return []
    return examsForCourse(activeCourse, courses, exams)
  }, [activeCourse, courses, exams])

  const courseNotices = useMemo(() => {
    if (!activeCourse) return []
    const unique = findUniqueCourseByName(courses, activeCourse.name)
    if (unique?.id !== activeCourse.id) return []
    return notices.filter((notice) => notice.courseName?.trim() === activeCourse.name.trim())
  }, [activeCourse, courses, notices])

  const ambiguousCourse = useMemo(
    () => (activeCourse ? isAmbiguousCourseName(activeCourse, courses) : false),
    [activeCourse, courses]
  )

  const activeCourseKey = useMemo(() => {
    if (!activeCourse || activeCourse.source !== 'chaoxing') return null
    const parts = (activeCourse.externalId ?? '').split(':')
    const courseId = parts[0]?.trim()
    const clazzId = (activeCourse.clazzId ?? parts[1])?.trim()
    if (!courseId || !clazzId) return null
    return `${courseId}:${clazzId}`
  }, [activeCourse])

  const activeCourseActivities = useMemo(() => {
    if (!activeCourseKey || !activitiesSnapshot) return []
    return activitiesSnapshot.activities.filter((item) => item.courseKey === activeCourseKey)
  }, [activeCourseKey, activitiesSnapshot])

  /** 课程画廊用：每门课的课堂活动次数（按 courseKey 聚合后回填到 course.id）。 */
  const activityCountByCourseId = useMemo(() => {
    const countsByKey = new Map<string, number>()
    for (const item of activitiesSnapshot?.activities ?? []) {
      countsByKey.set(item.courseKey, (countsByKey.get(item.courseKey) ?? 0) + 1)
    }
    const map = new Map<string, number>()
    for (const course of courses) {
      if (course.source !== 'chaoxing') continue
      const parts = (course.externalId ?? '').split(':')
      const courseId = parts[0]?.trim()
      const clazzId = (course.clazzId ?? parts[1])?.trim()
      if (!courseId || !clazzId) continue
      const count = countsByKey.get(`${courseId}:${clazzId}`) ?? 0
      if (count > 0) map.set(course.id, count)
    }
    return map
  }, [activitiesSnapshot, courses])

  /** 去重后的每周排课：彻底消除平台重复下发造成的重复芯片。 */
  const activeCourseSchedule = useMemo(
    () => deduplicateCourseSchedule(activeCourse?.schedule),
    [activeCourse?.schedule]
  )

  /** 封面右侧 88px 表盘的真实读数（绝不虚构 0% / 100%）。 */
  const heroDial = useMemo(
    () =>
      buildCourseHeroDial({
        progress: activeProgress,
        totalTasks: courseTasks.length,
        completedTasks: courseTasks.filter((task) => isTaskCompleted(task)).length,
        pendingTasks: courseTasks.filter((task) => isTaskActionable(task)).length,
        reviewingTasks: courseTasks.filter(
          (task) =>
            task.platformStatusKind === 'pending_review' || task.platformStatusKind === 'submitted'
        ).length,
        archivedTasks: courseTasks.filter((task) => isTaskClosedOrArchived(task)).length,
        materialCount: allCourseMaterials.length,
        activityCount: activeCourseActivities.length
      }),
    [activeCourseActivities.length, activeProgress, allCourseMaterials.length, courseTasks]
  )

  const activeDownloads = downloads.filter((item) => item.state === 'progressing').length
  const failedDownloads = countFailedDownloads(downloads)

  const isUnipusCourse = activeCourse?.source === 'unipus'
  const officialUrl = activeCourse
    ? isUnipusCourse
      ? (resolveUnipusPortalTargetUrl(
          activeCourse.learningProgress?.continueStudyUrl,
          activeCourse.sourceUrl
        ) ?? getCourseOfficialUrl(activeCourse))
      : getCourseOfficialUrl(activeCourse)
    : null
  const textbookProgress = isUnipusCourse ? (activeCourse?.learningProgress ?? null) : null
  const textbookPointsLabel =
    textbookProgress && textbookProgress.totalPoints !== null
      ? textbookProgress.finishedPoints === null
        ? `共 ${textbookProgress.totalPoints} 任务点（进度待同步）`
        : `${textbookProgress.finishedPoints} / ${textbookProgress.totalPoints} 任务点`
      : null

  const handleLocateDownloadedMaterial = (courseId: string, materialId: string): void => {
    setShowDownloads(false)
    clearAllFilters()
    handleSelectCourse(courseId)
    setOverviewOpen(false)
    setActiveTab('materials')
    materialsController.focusMaterial(materialId)
  }

  const materialsController = useCourseMaterialsController({
    readOnly: !(capabilities?.canDownload ?? !readOnly),
    course: activeCourse,
    materials,
    downloads,
    localFiles,
    notify,
    onRecordDownload,
    onDownloadMaterial,
    onLocateMaterial: handleLocateDownloadedMaterial
  })

  // 一次性的资料精确定位：等课程切换与目录筛选就绪后，再聚焦并高亮目标行。
  const handledMaterialFocusRef = useRef<string | null>(null)
  useEffect(() => {
    if (!focusMaterialId) {
      handledMaterialFocusRef.current = null
      return
    }
    if (handledMaterialFocusRef.current === focusMaterialId) return
    const target = materials.find((item) => item.id === focusMaterialId)
    if (!target || !courses.some((course) => course.id === target.courseId)) {
      handledMaterialFocusRef.current = focusMaterialId
      onFocusMaterialHandled?.()
      return
    }
    if (selectedCourseId !== target.courseId) {
      clearAllFilters()
      setShowDownloads(false)
      onSelectCourse(target.courseId)
      return
    }
    if (activeCourseId !== target.courseId) return
    handledMaterialFocusRef.current = focusMaterialId
    setShowDownloads(false)
    setOverviewOpen(false)
    setActiveTab('materials')
    materialsController.focusMaterial(focusMaterialId)
    onFocusMaterialHandled?.()
  }, [
    activeCourseId,
    courses,
    focusMaterialId,
    materials,
    materialsController,
    onFocusMaterialHandled,
    onSelectCourse,
    selectedCourseId
  ])

  useEffect(() => {
    if (!focusActivityId) return
    setShowDownloads(false)
    setOverviewOpen(false)
    setActiveTab('activities')
  }, [focusActivityId])

  // U校园 课程不提供学习通课堂活动扫描，聚焦到该页签时回落到章节页。
  useEffect(() => {
    if (activeTab === 'activities' && isUnipusCourse) {
      setOverviewOpen(false)
      setActiveTab('chapters')
    }
  }, [activeTab, isUnipusCourse])

  const toggleChapter = (id: string): void => {
    setExpandedChapterIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
        if (activeCourse) recordStudyActivity(activeCourse.id, id)
      }
      return next
    })
  }

  const handleToggleAllChapters = (): void => {
    const allOpen = courseChapters.every((ch) => expandedChapterIds.has(ch.id))
    setExpandedChapterIds(allOpen ? new Set() : new Set(courseChapters.map((ch) => ch.id)))
  }

  const openOfficialDestination = async (
    course: Course,
    chapter: Chapter,
    destination: ChapterOfficialDestination
  ): Promise<void> => {
    if (!destination.url || destination.kind === 'none') return
    const persistedSection = destination.kind === 'section' ? destination.section : null
    recordStudyActivity(course.id, chapter.id, persistedSection)
    if (onOpenPortalUrl) {
      const platformName = dataSourceLabel(course.source)
      let message: string
      if (destination.kind === 'section' && destination.section) {
        const label = `${destination.section.number} ${destination.section.title}`.trim()
        message = `已在${platformName}打开小节「${label}」`
      } else if (destination.kind === 'chapter') {
        message = `已在${platformName}打开章节「${chapter.title}」`
      } else {
        message = `当前章节暂无直达地址，已在${platformName}打开课程页「${course.name}」`
      }
      onOpenPortalUrl(destination.url, message)
    } else {
      await onOpenChapter(course, chapter)
    }
  }

  const handleOpenChapterWorkflow = async (
    course: Course,
    chapter: Chapter,
    destination: ChapterOfficialDestination
  ): Promise<void> => {
    await openOfficialDestination(course, chapter, destination)
  }

  const handleResumeOfficial = (): void => {
    if (!activeCourse || !activeResumeTarget?.chapter) return
    void openOfficialDestination(
      activeCourse,
      activeResumeTarget.chapter,
      activeResumeTarget.destination
    )
  }

  const handleTogglePoint = async (point: StudyPoint): Promise<void> => {
    if (point.source === 'chaoxing' || point.source === 'unipus') {
      notify('info', '平台章节任务点进度由官方同步，请点击「去学习」在官方页面完成。')
      return
    }
    setPendingPointId(point.id)
    try {
      await onTogglePoint(point, point.status !== 'done')
      recordStudyActivity(point.courseId, point.chapterId)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setPendingPointId(null)
    }
  }

  const handleRetryActive = async (): Promise<void> => {
    if (!activeCourse || retrying) return
    setRetrying(true)
    try {
      await onRetryCourse(activeCourse)
    } finally {
      setRetrying(false)
    }
  }

  const downloadedMaterialIds = useMemo(() => {
    const ids = new Set<string>()
    for (const [id, state] of materialsController.downloadStateMap) {
      if (state.hasCompleted) ids.add(id)
    }
    return ids
  }, [materialsController.downloadStateMap])

  const handleSelectTab = (tab: CourseWorkspaceTab): void => {
    setOverviewOpen(false)
    setActiveTab(tab)
  }

  const handleOpenNoteFromBento = (noteId: string): void => {
    setOverviewOpen(false)
    setBentoNoteFocusId(noteId)
    setActiveTab('notes')
  }

  const handleCreateNoteFromTemplate = (kind: StudyNoteKind): void => {
    if (!onCreateNote) return
    void onCreateNote({
      courseId: activeCourse?.id ?? null,
      title: `${activeCourse?.name ?? '本课'} · ${NOTE_TEMPLATE_TITLE[kind]}`,
      content: '',
      kind,
      tags: []
    })
      .then(() => {
        setOverviewOpen(false)
        setActiveTab('notes')
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }

  const handleNoteFocusHandled = useCallback(() => {
    setBentoNoteFocusId(null)
    onFocusNoteHandled?.()
  }, [onFocusNoteHandled])

  const handleToggleFavoriteClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (!activeCourse) return
    // 收藏星弹性微弹跳：尊重 prefers-reduced-motion，不支持 WAAPI 时静默跳过。
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!reduceMotion && typeof event.currentTarget.animate === 'function') {
      event.currentTarget.animate(
        [
          { transform: 'scale(0.9)' },
          { transform: 'scale(1.18)', offset: 0.55 },
          { transform: 'scale(1)' }
        ],
        { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      )
    }
    void onToggleFavorite(activeCourse)
  }

  const overviewBento = activeCourse ? (
    <CourseOverviewBento
      course={activeCourse}
      chapterCount={courseChapters.length}
      tasks={courseTasks}
      materials={allCourseMaterials}
      notes={courseStudyNotes}
      exams={courseExams}
      notices={courseNotices}
      activities={activeCourseActivities}
      schedule={activeCourseSchedule}
      scoreSummary={activeScoreSummary}
      homeworkDraftSummaries={homeworkDraftSummaries}
      downloadedMaterialIds={downloadedMaterialIds}
      readOnly={readOnly}
      officialUrl={officialUrl}
      refreshing={retrying}
      onShowTab={handleSelectTab}
      onOpenTask={onOpenTask}
      onOpenTaskInPortal={onOpenTaskInPortal}
      onOpenSubmissionWorkbench={onOpenSubmissionWorkbench}
      onOpenMaterial={(material) => handleLocateDownloadedMaterial(activeCourse.id, material.id)}
      onOpenNote={handleOpenNoteFromBento}
      onCreateNoteFromTemplate={onCreateNote ? handleCreateNoteFromTemplate : undefined}
      onRefreshCourse={
        activeCourse.source === 'chaoxing' ? () => void handleRetryActive() : undefined
      }
      onOpenOfficial={() => onOpenOfficial(activeCourse)}
    />
  ) : null

  /** 有章节时的宽屏伴随脉搏栏：避免 3 条折叠章节漂在 1200px 空白海洋里。 */
  const coursePulse = activeCourse ? (
    <div className="course-pulse">
      <section className="course-pulse-card">
        <h2 className="course-pulse-title">本课待交</h2>
        {actionableCourseTasks.length === 0 ? (
          <p className="course-pulse-hint">
            本课暂无待交作业
            {reviewingCourseTaskCount > 0 ? `（另有 ${reviewingCourseTaskCount} 项待审核）` : ''}
          </p>
        ) : (
          <ul className="course-pulse-list">
            {actionableCourseTasks.slice(0, 3).map((task) => (
              <li key={task.id}>
                <button type="button" className="course-pulse-row" onClick={() => onOpenTask(task)}>
                  <span className="course-pulse-row-title">{task.title}</span>
                  <span className="course-pulse-row-meta">
                    {formatRemainingCompact(task.dueAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="course-pulse-link"
          onClick={() => handleSelectTab('tasks')}
        >
          查看课程作业
        </button>
      </section>

      <section className="course-pulse-card">
        <h2 className="course-pulse-title">本课笔记</h2>
        {courseStudyNotes.length === 0 ? (
          <p className="course-pulse-hint">本课还没有笔记。</p>
        ) : (
          <ul className="course-pulse-list">
            {courseStudyNotes.slice(0, 2).map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  className="course-pulse-row"
                  onClick={() => handleOpenNoteFromBento(note.id)}
                >
                  <span className="course-pulse-row-title">{note.title}</span>
                  <span className="course-pulse-row-meta">
                    {note.reviewState === 'to_review' ? '待复习' : '已记录'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="course-pulse-link"
          onClick={() => handleSelectTab('notes')}
        >
          打开学习笔记
        </button>
      </section>

      <section className="course-pulse-card">
        <h2 className="course-pulse-title">课件与动态</h2>
        <ul className="course-pulse-facts">
          <li>
            <button
              type="button"
              className="course-pulse-fact"
              onClick={() => handleSelectTab('materials')}
            >
              <span>课件资料</span>
              <span className="course-pulse-fact-count">{allCourseMaterials.length} 份</span>
            </button>
          </li>
          <li>
            <button
              type="button"
              className="course-pulse-fact"
              onClick={() => handleSelectTab('updates')}
            >
              <span>考试与通知</span>
              <span className="course-pulse-fact-count">
                {courseExams.length + courseNotices.length} 条
              </span>
            </button>
          </li>
        </ul>
      </section>
    </div>
  ) : null

  const panelClassName = [
    'course-tab-panel',
    panelMotion.dir ? `dir-${panelMotion.dir}` : '',
    panelMotion.flip ? 'motion-a' : 'motion-b'
  ]
    .filter(Boolean)
    .join(' ')

  const heroCompact = activeTab === 'notes' || activeTab === 'materials'
  const showOverviewPane = overviewOpen && courseChapters.length > 0

  return (
    <div
      className={[
        'studio-course-shell',
        galleryOpen ? 'is-gallery-mode' : '',
        railCollapsed && !galleryOpen ? 'is-rail-collapsed' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--course-accent': activeCourse?.color || 'var(--ds-accent)' } as CSSProperties}
    >
      <CourseRail
        courses={courses}
        chapters={chapters}
        points={points}
        tasks={tasks}
        materials={materials}
        downloads={downloads}
        query={courseQuery}
        onQueryChange={setCourseQuery}
        semester={semester}
        onSemesterChange={setSemester}
        favoritesOnly={favoritesOnly}
        onToggleFavoritesOnly={() => setFavoritesOnly((value) => !value)}
        attentionOnly={attentionOnly}
        onToggleAttentionOnly={() => setAttentionOnly((value) => !value)}
        filteredCourses={filteredCourses}
        activeCourseId={activeCourse?.id ?? null}
        resumeMap={resumeMap}
        onResumeLastStudied={handleResumeLastStudied}
        onSelectCourse={handleSelectCourse}
        showDownloads={showDownloads}
        onToggleDownloads={() => setShowDownloads((open) => !open)}
        activeDownloads={activeDownloads}
        failedDownloads={failedDownloads}
        sourceFilter={sourceFilter}
        onSourceFilterChange={setSourceFilter}
        galleryOpen={galleryOpen}
        onToggleGallery={() => {
          setShowDownloads(false)
          setGalleryOpen((open) => !open)
        }}
        railCollapsed={railCollapsed}
        onToggleRailCollapsed={() => setRailCollapsed((collapsed) => !collapsed)}
      />

      <section
        className="course-stage"
        aria-label="课程工作台"
        style={
          activeCourse ? ({ '--course-color': activeCourse.color } as CSSProperties) : undefined
        }
      >
        {showDownloads ? (
          <CourseDownloadsSheet
            readOnly={!(capabilities?.canDownload ?? !readOnly)}
            downloads={downloads}
            localFiles={localFiles}
            courses={courses}
            materials={materials}
            activeCourseId={activeCourse?.id ?? null}
            downloadDirectory={downloadDirectory}
            onLocateMaterial={handleLocateDownloadedMaterial}
            onOpen={onOpenDownload}
            onReveal={onRevealDownload}
            onCancel={onCancelDownload}
            onRetry={onRetryDownload}
            onDelete={onDeleteDownload}
            onClear={onClearDownloads}
            onClose={() => setShowDownloads(false)}
            notify={notify}
          />
        ) : galleryOpen ? (
          <CourseGallery
            courses={galleryCourses}
            allCourses={courses}
            activeCourseId={activeCourse?.id ?? null}
            activeCourseName={activeCourse?.name ?? null}
            chapters={chapters}
            points={points}
            tasks={tasks}
            materials={materials}
            activityCountByCourseId={activityCountByCourseId}
            academicProgress={academicProgress}
            readOnly={readOnly}
            hasActiveFilters={hasActiveFilters}
            query={courseQuery}
            onQueryChange={setCourseQuery}
            semester={semester}
            onSemesterChange={setSemester}
            favoritesOnly={favoritesOnly}
            onToggleFavoritesOnly={() => setFavoritesOnly((value) => !value)}
            attentionOnly={attentionOnly}
            onToggleAttentionOnly={() => setAttentionOnly((value) => !value)}
            sourceFilter={sourceFilter}
            onSourceFilterChange={setSourceFilter}
            onSelectCourse={handleSelectCourse}
            onToggleFavorite={(course) => void onToggleFavorite(course)}
            onBackToCourse={() => setGalleryOpen(false)}
            onClearFilters={clearAllFilters}
          />
        ) : !activeCourse ? (
          <div className="course-stage-empty">
            <EmptyState
              icon={<BookOpen size={22} />}
              title="还没有课程数据"
              description={
                authenticated
                  ? '学习通已连接，点击立即同步后你的全部课程、章节进度、作业与课件会集中在这里。'
                  : '登录并同步学习通账号后，你的全部课程、章节进度、作业与课件会集中在这里。'
              }
              {...(!authenticated && onConnectChaoxing
                ? {
                    action: (
                      <Button variant="primary" size="sm" onClick={onConnectChaoxing}>
                        <LogIn size={13} /> 登录学习通
                      </Button>
                    )
                  }
                : authenticated && onQuickSync
                  ? {
                      action: (
                        <Button variant="primary" size="sm" onClick={onQuickSync}>
                          <RefreshCw size={13} /> 立即同步课程
                        </Button>
                      )
                    }
                  : {})}
            />
          </div>
        ) : (
          <>
            {railCollapsed ? (
              <div className="course-stage-capsule">
                <button
                  type="button"
                  className="course-stage-capsule-toggle"
                  aria-label="展开侧栏"
                  title="展开侧栏"
                  onClick={() => setRailCollapsed(false)}
                >
                  <PanelLeftOpen size={14} aria-hidden="true" />
                </button>
                <span className="course-stage-capsule-name">{activeCourse.name}</span>
                <button
                  type="button"
                  className="course-stage-capsule-hub"
                  onClick={() => {
                    setShowDownloads(false)
                    setGalleryOpen(true)
                  }}
                >
                  <LayoutGrid size={13} aria-hidden="true" />
                  <span>全部课程</span>
                </button>
              </div>
            ) : null}
            <header className={heroCompact ? 'course-hero is-compact' : 'course-hero'}>
              <CourseCoverPatternArt
                pattern={pickCourseCoverPattern(activeCourse.id)}
                className="course-hero-pattern"
              />
              <div className="course-hero-main">
                <div className="course-hero-title-row">
                  <span className="course-hero-swatch" aria-hidden="true" />
                  <h1 className="page-title course-hero-title">{activeCourse.name}</h1>
                  <SourcePill source={activeCourse.source} />
                  <button
                    type="button"
                    className={
                      activeCourse.favorite ? 'course-fav-toggle active' : 'course-fav-toggle'
                    }
                    aria-label={
                      activeCourse.favorite
                        ? `取消收藏 ${activeCourse.name}`
                        : `收藏 ${activeCourse.name}`
                    }
                    aria-pressed={activeCourse.favorite}
                    onClick={handleToggleFavoriteClick}
                    disabled={readOnly}
                  >
                    <Star size={14} fill={activeCourse.favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>

                <div className="course-hero-meta">
                  <span>
                    <UserRound size={12} /> {activeCourse.teacher || '未标注教师'}
                  </span>
                  {activeCourse.semester ? <span>{activeCourse.semester}</span> : null}
                  {activeCourse.className ? <span>{activeCourse.className}</span> : null}
                  {activeCourse.credit != null ? (
                    <span className="course-hero-credit">{activeCourse.credit} 学分</span>
                  ) : null}
                  {activeCourse.courseNature ? (
                    <span className="course-hero-nature">{activeCourse.courseNature}</span>
                  ) : null}
                  {textbookPointsLabel ? (
                    <span className="course-hero-textbook" title="U校园 数字教材任务点进度">
                      教材进度 {textbookPointsLabel}
                    </span>
                  ) : null}
                  {activeCourseSchedule.slice(0, 3).map((slot) => (
                    <span key={slot.key} className="course-hero-slot">
                      <MapPin size={11} />
                      {WEEKDAY_LABELS[slot.weekday]} {slot.startTime}–{slot.endTime}
                      {slot.location ? ` · ${slot.location}` : ''}
                      {slot.weeksLabel ? ` · ${slot.weeksLabel}` : ''}
                    </span>
                  ))}
                </div>
              </div>

              <CourseHeroDial dial={heroDial} />

              <div className="course-hero-actions">
                {courseChapters.length > 0 ? (
                  <button
                    type="button"
                    className={
                      overviewOpen
                        ? 'course-hero-overview-toggle active'
                        : 'course-hero-overview-toggle'
                    }
                    aria-pressed={overviewOpen}
                    onClick={() => setOverviewOpen((open) => !open)}
                  >
                    <LayoutGrid size={13} aria-hidden="true" />
                    {overviewOpen ? '收起总览' : '课程总览'}
                  </button>
                ) : null}
                {activeCourse.source === 'chaoxing' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRetryActive()}
                    disabled={retrying || readOnly}
                  >
                    <RefreshCw size={13} className={retrying ? 'spin' : undefined} />
                    {retrying ? '同步中…' : '刷新本课'}
                  </Button>
                ) : null}
                <Button
                  variant={officialUrl ? 'primary' : 'secondary'}
                  size="sm"
                  disabled={!officialUrl}
                  title={
                    officialUrl
                      ? isUnipusCourse
                        ? '在隔离的 U校园 门户中继续学习该课程'
                        : '在应用内打开学习通课程页面'
                      : '该课程暂无可靠的官方入口'
                  }
                  onClick={() => onOpenOfficial(activeCourse)}
                >
                  {isUnipusCourse ? <Play size={13} /> : <ExternalLink size={13} />}
                  {isUnipusCourse ? '继续学习' : '进入学习通课堂'}
                </Button>
              </div>
            </header>

            {activeScoreSummary ? (
              <div className="course-score-strip" role="group" aria-label="成绩概览">
                <div className="course-score-strip-main">
                  <span className="course-score-strip-label">综合成绩</span>
                  <span className="course-score-strip-total">
                    {activeScoreSummary.overall}
                    {activeScoreSummary.max ? (
                      <span className="course-score-strip-max"> / {activeScoreSummary.max}</span>
                    ) : null}
                  </span>
                </div>
                {activeScoreSummary.highlights.map((highlight) => (
                  <div className="course-score-strip-highlight" key={highlight.key}>
                    <span className="course-score-strip-highlight-label">{highlight.label}</span>
                    <span className="course-score-strip-highlight-value">{highlight.value}</span>
                  </div>
                ))}
                <button
                  type="button"
                  className="text-link course-score-strip-link"
                  onClick={() => handleSelectTab('updates')}
                >
                  查看明细 <ArrowRight size={12} />
                </button>
              </div>
            ) : null}

            {activeTab !== 'notes' && activeResumeTarget ? (
              <CourseResumeBanner
                course={activeCourse}
                resumeTarget={activeResumeTarget}
                nextUrgentTask={nextUrgentTask}
                onRecordStudyActivity={recordStudyActivity}
                onFocusChapter={focusAndRevealChapter}
                onOpenTask={onOpenTask}
                onOpenOfficialResume={handleResumeOfficial}
                onShowTasks={() => handleSelectTab('tasks')}
              />
            ) : null}

            <CourseTabs
              activeTab={activeTab}
              counts={{
                chapters: courseChapters.length,
                tasks: courseTasks.length,
                activities: activeCourseActivities.length,
                materials: allCourseMaterials.length,
                notes: courseStudyNotes.length,
                updates: courseExams.length + courseNotices.length
              }}
              showActivities={!isUnipusCourse}
              onSelect={handleSelectTab}
            />

            <div
              className={panelClassName}
              id="course-tab-panel"
              role="tabpanel"
              aria-labelledby={
                activeTab === 'activities' && isUnipusCourse
                  ? 'course-tab-chapters'
                  : `course-tab-${activeTab}`
              }
            >
              {showOverviewPane ? (
                <div className="course-overview-pane">{overviewBento}</div>
              ) : activeTab === 'chapters' ? (
                <CourseChaptersTab
                  course={activeCourse}
                  chapters={courseChapters}
                  pointsByChapter={pointsByChapter}
                  progress={activeProgress}
                  resumeTarget={activeResumeTarget}
                  notes={courseStudyNotes}
                  chapterQuery={chapterQuery}
                  onChapterQueryChange={setChapterQuery}
                  chapterFilter={chapterFilter}
                  onChapterFilterChange={setChapterFilter}
                  expandedChapterIds={expandedChapterIds}
                  onToggleChapter={toggleChapter}
                  onToggleAllChapters={handleToggleAllChapters}
                  focusedChapterId={focusedChapterId}
                  pendingPointId={pendingPointId}
                  onTogglePoint={handleTogglePoint}
                  onOpenChapterNote={onOpenChapterNote}
                  onOpenDestination={handleOpenChapterWorkflow}
                  onOpenResource={onOpenResource}
                  onRecordStudyActivity={recordStudyActivity}
                  overviewSlot={overviewBento}
                  pulseSlot={coursePulse}
                  officialUrl={officialUrl}
                  refreshing={retrying}
                  onRefreshCourse={
                    activeCourse.source === 'chaoxing' ? () => void handleRetryActive() : undefined
                  }
                  onOpenOfficial={() => onOpenOfficial(activeCourse)}
                />
              ) : activeTab === 'tasks' ? (
                <CourseTasksTab
                  course={activeCourse}
                  tasks={courseTasks}
                  homeworkDraftSummaries={homeworkDraftSummaries}
                  readOnly={readOnly}
                  capabilities={capabilities}
                  taskFilter={taskFilter}
                  onTaskFilterChange={setTaskFilter}
                  onCreateTaskForCourse={onCreateTaskForCourse}
                  onOpenTask={onOpenTask}
                  onOpenTaskInPortal={onOpenTaskInPortal}
                  onOpenSubmissionWorkbench={onOpenSubmissionWorkbench}
                  onToggleTask={onToggleTask}
                  onArchiveTask={onArchiveTask}
                />
              ) : activeTab === 'activities' && !isUnipusCourse ? (
                <div className="course-activities-pane">
                  <CourseActivitiesPanel
                    activities={activitiesSnapshot?.activities ?? []}
                    scans={activitiesSnapshot?.scans ?? []}
                    health={activitiesSnapshot?.health ?? null}
                    ignoredCourseKeys={activitiesSnapshot?.ignoredCourseKeys ?? []}
                    loading={activitiesLoading}
                    readOnly={readOnly}
                    selectedCourseKey={activeCourseKey}
                    courseName={activeCourse.name}
                    lastCheckedAt={activitiesSnapshot?.checkedAt ?? null}
                    onRefresh={
                      onRefreshActivities
                        ? () => onRefreshActivities(activeCourseKey ?? undefined)
                        : undefined
                    }
                    onToggleCourseIgnored={onToggleCourseActivityIgnored}
                    focusedActivityId={focusActivityId}
                    onConsumeFocusedActivity={onFocusActivityHandled}
                    onOpenOfficialUrl={(activity) => {
                      if (activity.sourceUrl && onOpenPortalUrl) {
                        onOpenPortalUrl(activity.sourceUrl, `已在官方页面打开「${activity.title}」`)
                      } else {
                        onOpenOfficial(activeCourse)
                      }
                    }}
                  />
                </div>
              ) : activeTab === 'materials' ? (
                <CourseMaterialsTab
                  readOnly={!(capabilities?.canDownload ?? !readOnly)}
                  course={activeCourse}
                  controller={materialsController}
                  downloads={downloads}
                  localFiles={localFiles}
                  notes={courseStudyNotes}
                  activeDownloads={activeDownloads}
                  failedDownloads={failedDownloads}
                  officialUrl={officialUrl}
                  onOpenDownloadManager={() => setShowDownloads(true)}
                  onOpenOfficial={onOpenOfficial}
                  onOpenPortalUrl={onOpenPortalUrl}
                  notify={notify}
                  onOpenLocalMaterial={onOpenLocalMaterial}
                  onRevealLocalMaterial={onRevealLocalMaterial}
                  onOpenDownload={onOpenDownload}
                  onRevealDownload={onRevealDownload}
                  onCancelDownload={onCancelDownload}
                  onRetryDownload={onRetryDownload}
                  onDownloadMaterial={onDownloadMaterial}
                  onPreviewMaterial={onPreviewMaterial}
                  onOpenPdfPreview={onOpenPdfPreview}
                  onOpenMaterialNote={onOpenMaterialNote}
                />
              ) : activeTab === 'notes' &&
                onCreateNote &&
                onUpdateNote &&
                onDeleteNote &&
                onExportNoteMarkdown ? (
                <CourseNotebook
                  key={activeCourse.id}
                  dirtyDrafts={noteDrafts}
                  course={activeCourse}
                  chapters={courseChapters}
                  tasks={courseTasks}
                  exams={courseExams}
                  materials={allCourseMaterials}
                  notes={studyNotes}
                  readOnly={readOnly}
                  focusNoteId={bentoNoteFocusId ?? focusNoteId}
                  onFocusNoteHandled={handleNoteFocusHandled}
                  onCreateNote={onCreateNote}
                  onUpdateNote={onUpdateNote}
                  onDeleteNote={onDeleteNote}
                  onExportMarkdown={onExportNoteMarkdown}
                  onJumpChapter={(chapterId) => focusAndRevealChapter(chapterId)}
                  onJumpTask={(task) => onOpenTask(task)}
                  onJumpMaterial={(material) => {
                    const dlState = materialsController.downloadStateMap.get(material.id)
                    if (dlState?.hasCompleted && onOpenLocalMaterial) {
                      onOpenLocalMaterial(material.id)
                    } else {
                      handleLocateDownloadedMaterial(activeCourse.id, material.id)
                    }
                  }}
                  onSendNoteToHomeworkSubmission={onSendNoteToHomeworkSubmission}
                  notify={notify}
                />
              ) : (
                <CourseUpdatesTab
                  course={activeCourse}
                  courseExams={courseExams}
                  courseNotices={courseNotices}
                  exams={exams}
                  notices={notices}
                  ambiguous={ambiguousCourse}
                  scoreOverview={scoreOverviewByCourse?.[activeCourse.id] ?? null}
                  scoreLoading={scoreLoadingCourseId === activeCourse.id}
                  onRefreshScore={onRefreshCourseScore}
                  onOpenOfficial={onOpenOfficial}
                  onOpenExamReviewNote={onOpenExamReviewNote}
                  onCreateTaskFromNotice={onCreateTaskFromNotice}
                  onSaveNoticeAsNote={onSaveNoticeAsNote}
                  onViewAllExams={onViewAllExams}
                  onViewAllNotices={onViewAllNotices}
                  notify={notify}
                />
              )}
            </div>
          </>
        )}
      </section>
    </div>
  )
}
