import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import {
  ArrowRight,
  BookOpen,
  ExternalLink,
  LogIn,
  MapPin,
  Play,
  RefreshCw,
  Star,
  UserRound
} from 'lucide-react'
import type { Chapter, Course, CourseScoreOverviewDto, StudyPoint } from '@shared/types'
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
import { resolveUnipusPortalTargetUrl } from '@shared/portal-url'
import { getCourseSemester } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { isTaskActionable } from '@shared/task-state'
import { CourseNotebook } from '../components/CourseNotebook'
import { CourseActivitiesPanel } from '../components/CourseActivitiesPanel'
import { SourcePill } from '../components/SourceBadges'
import { errorMessage } from '../lib/format'
import { Button, EmptyState } from '../ui/primitives'
import { CourseRail } from './course-workspace/CourseRail'
import { CourseResumeBanner, CourseTabs } from './course-workspace/CourseTabs'
import { CourseChaptersTab } from './course-workspace/CourseChaptersTab'
import { CourseTasksTab } from './course-workspace/CourseTasksTab'
import {
  CourseDownloadsSheet,
  CourseMaterialsTab,
  useCourseMaterialsController
} from './course-workspace/CourseMaterialsTab'
import { CourseUpdatesTab } from './course-workspace/CourseUpdatesTab'
import {
  WEEKDAY_LABELS,
  type CourseTaskFilter,
  type CourseWorkspaceProps,
  type CourseWorkspaceTab
} from './course-workspace/types'

export type { CourseWorkspaceTab } from './course-workspace/types'

interface CourseScoreHighlight {
  key: string
  label: string
  value: string
}

interface CourseScoreSummary {
  overall: string
  max: string | null
  highlights: CourseScoreHighlight[]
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
  readOnly = false,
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

  const activeCourse = useMemo(() => {
    if (selectedCourseId) {
      const exact = courses.find((course) => course.id === selectedCourseId)
      if (exact) return exact
    }
    return filteredCourses[0] ?? courses[0] ?? null
  }, [courses, filteredCourses, selectedCourseId])

  useEffect(() => {
    if (!focusCourseId) return
    onSelectCourse(focusCourseId)
    setCourseQuery('')
    setSemester('全部学期')
    setFavoritesOnly(false)
    setAttentionOnly(false)
    onFocusHandled?.()
  }, [focusCourseId, onFocusHandled, onSelectCourse])

  useEffect(() => {
    if (!focusTab) return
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
    onSelectCourse(courseId)
  }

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
    setCourseQuery('')
    setSemester('全部学期')
    setFavoritesOnly(false)
    setAttentionOnly(false)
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
      ? `${textbookProgress.finishedPoints ?? 0} / ${textbookProgress.totalPoints} 任务点`
      : null

  const handleLocateDownloadedMaterial = (courseId: string, materialId: string): void => {
    setShowDownloads(false)
    setCourseQuery('')
    setSemester('全部学期')
    setFavoritesOnly(false)
    setAttentionOnly(false)
    handleSelectCourse(courseId)
    setActiveTab('materials')
    materialsController.focusMaterial(materialId)
  }

  const materialsController = useCourseMaterialsController({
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
      setCourseQuery('')
      setSemester('全部学期')
      setFavoritesOnly(false)
      setAttentionOnly(false)
      setShowDownloads(false)
      onSelectCourse(target.courseId)
      return
    }
    if (activeCourseId !== target.courseId) return
    handledMaterialFocusRef.current = focusMaterialId
    setShowDownloads(false)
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
    setActiveTab('activities')
  }, [focusActivityId])

  // U校园 课程不提供学习通课堂活动扫描，聚焦到该页签时回落到章节页。
  useEffect(() => {
    if (activeTab === 'activities' && isUnipusCourse) setActiveTab('chapters')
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
      const platformName = course.source === 'unipus' ? 'U校园' : '学习通'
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

  return (
    <div
      className="studio-course-shell"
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
            <header className="course-hero">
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
                    onClick={() => void onToggleFavorite(activeCourse)}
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
                  {textbookPointsLabel ? (
                    <span className="course-hero-textbook" title="U校园 数字教材任务点进度">
                      教材进度 {textbookPointsLabel}
                    </span>
                  ) : null}
                  {activeCourse.schedule.slice(0, 2).map((session) => (
                    <span key={session.id} className="course-hero-slot">
                      <MapPin size={11} />
                      {WEEKDAY_LABELS[session.weekday]} {session.startTime}–{session.endTime}
                      {session.location ? ` · ${session.location}` : ''}
                    </span>
                  ))}
                </div>
              </div>

              <div className="course-hero-actions">
                {activeCourse.source === 'chaoxing' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleRetryActive()}
                    disabled={retrying}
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
                  onClick={() => setActiveTab('updates')}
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
                onShowTasks={() => setActiveTab('tasks')}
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
              onSelect={setActiveTab}
            />

            <div className="course-tab-panel">
              {activeTab === 'chapters' ? (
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
                />
              ) : activeTab === 'tasks' ? (
                <CourseTasksTab
                  course={activeCourse}
                  tasks={courseTasks}
                  homeworkDraftSummaries={homeworkDraftSummaries}
                  readOnly={readOnly}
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
                  focusNoteId={focusNoteId}
                  onFocusNoteHandled={onFocusNoteHandled}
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
