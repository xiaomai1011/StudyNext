import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import { BookOpen, ExternalLink, LogIn, MapPin, RefreshCw, Star, UserRound } from 'lucide-react'
import type { Chapter, Course, StudyPoint } from '@shared/types'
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
import { getCourseSemester } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { isTaskActionable } from '@shared/task-state'
import { CourseNotebook } from '../components/CourseNotebook'
import { CourseActivitiesPanel } from '../components/CourseActivitiesPanel'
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

export function CourseWorkspace({
  courses,
  chapters,
  points,
  tasks,
  materials,
  studyNotes = [],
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
  onOpenTask,
  onOpenTaskInPortal,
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
    () => (activeCourse ? getCourseProgress(activeCourse.id, chapters, points) : null),
    [activeCourse, chapters, points]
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

  const officialUrl = activeCourse ? getCourseOfficialUrl(activeCourse) : null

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
      let message: string
      if (destination.kind === 'section' && destination.section) {
        const label = `${destination.section.number} ${destination.section.title}`.trim()
        message = `已在学习通打开小节「${label}」`
      } else if (destination.kind === 'chapter') {
        message = `已在学习通打开章节「${chapter.title}」`
      } else {
        message = `当前章节暂无直达地址，已在学习通打开课程页「${course.name}」`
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
    if (point.source === 'chaoxing') {
      notify('info', '学习通章节任务点进度由平台同步，请点击「去学习通学习」完成。')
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
    <div className="studio-course-shell">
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
            <header
              className="course-hero"
              style={{ '--course-color': activeCourse.color } as CSSProperties}
            >
              <div className="course-hero-main">
                <div className="course-hero-title-row">
                  <span className="course-hero-swatch" aria-hidden="true" />
                  <h1 className="page-title course-hero-title">{activeCourse.name}</h1>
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
                    officialUrl ? '在应用内打开学习通课程页面' : '该课程暂无可靠的学习通官方入口'
                  }
                  onClick={() => onOpenOfficial(activeCourse)}
                >
                  <ExternalLink size={13} />
                  进入学习通课堂
                </Button>
              </div>
            </header>

            {activeResumeTarget ? (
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
                  readOnly={readOnly}
                  taskFilter={taskFilter}
                  onTaskFilterChange={setTaskFilter}
                  onCreateTaskForCourse={onCreateTaskForCourse}
                  onOpenTask={onOpenTask}
                  onOpenTaskInPortal={onOpenTaskInPortal}
                  onToggleTask={onToggleTask}
                  onArchiveTask={onArchiveTask}
                />
              ) : activeTab === 'activities' ? (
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
