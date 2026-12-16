import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import type {
  AppNotice,
  BootstrapData,
  Course,
  Exam,
  Material,
  NavigateTarget
} from '@shared/types'
import type { CourseWorkspaceTab } from '../pages/CourseWorkspace'
import type { TasksHubView } from '../pages/Tasks'
import type { ToastKind } from '../components/ToastStack'

export interface FocusableActivityLike {
  id?: string | undefined
  externalId?: string | undefined
  activeId?: string | undefined
  courseKey: string
  title?: string | undefined
  startAt?: string | null | undefined
}

interface CourseViewSnapshot {
  courseId: string | null
  tab: CourseWorkspaceTab
}

interface RouteHistoryEntry {
  route: NavigateTarget
  scrollTop: number
  course: CourseViewSnapshot
  taskView: TasksHubView
}

const ROUTE_TITLE: Record<NavigateTarget, string> = {
  dashboard: '今天',
  study: '课程',
  courses: '课程',
  tasks: '作业',
  exams: '作业',
  materials: '课程',
  records: '作业',
  notices: '通知',
  calendar: '今天',
  settings: '设置'
}

export interface UseAppNavigationOptions {
  api: Window['studynext']
  closePortal: () => void
  portalOverlayOpenRef: RefObject<boolean>
  setPortalLaunch: Dispatch<SetStateAction<string | null>>
  setAccountMenuOpen: (open: boolean) => void
  dataRef: RefObject<BootstrapData | null>
  notify: (kind: ToastKind, message: string) => void
  onFocusTask: (taskId: string) => void
  onRouteChange?: () => void
}

export interface CourseFocusProps {
  studyCourseId: string | null
  setStudyCourseId: (id: string | null) => void
  courseFocusId: string | null
  setCourseFocusId: (id: string | null) => void
  studyFocusCourseId: string | null
  setStudyFocusCourseId: (id: string | null) => void
  materialFocusCourseId: string | null
  setMaterialFocusCourseId: (id: string | null) => void
  studyFocusChapterId: string | null
  setStudyFocusChapterId: (id: string | null) => void
  courseFocusTab: CourseWorkspaceTab | null
  setCourseFocusTab: (tab: CourseWorkspaceTab | null) => void
  courseFocusNoteId: string | null
  setCourseFocusNoteId: (id: string | null) => void
  courseFocusMaterialId: string | null
  setCourseFocusMaterialId: (id: string | null) => void
  courseFocusActivityId: string | null
  setCourseFocusActivityId: (id: string | null) => void
}

export interface UseAppNavigationResult {
  route: NavigateTarget
  routeTitle: string
  setRoute: Dispatch<SetStateAction<NavigateTarget>>
  routeRef: RefObject<NavigateTarget>
  canGoBack: boolean
  mainScrollRef: RefObject<HTMLDivElement | null>
  scrollPositionsRef: RefObject<Partial<Record<NavigateTarget, number>>>
  routeHistoryRef: RefObject<RouteHistoryEntry[]>
  courseViewRef: RefObject<CourseViewSnapshot>
  taskViewRef: RefObject<TasksHubView>
  restoredTaskView: TasksHubView | null
  setRestoredTaskView: Dispatch<SetStateAction<TasksHubView | null>>
  studyCourseId: string | null
  setStudyCourseId: Dispatch<SetStateAction<string | null>>
  courseFocusId: string | null
  setCourseFocusId: Dispatch<SetStateAction<string | null>>
  studyFocusCourseId: string | null
  setStudyFocusCourseId: Dispatch<SetStateAction<string | null>>
  materialFocusCourseId: string | null
  setMaterialFocusCourseId: Dispatch<SetStateAction<string | null>>
  studyFocusChapterId: string | null
  setStudyFocusChapterId: Dispatch<SetStateAction<string | null>>
  courseFocusTab: CourseWorkspaceTab | null
  setCourseFocusTab: Dispatch<SetStateAction<CourseWorkspaceTab | null>>
  courseFocusNoteId: string | null
  setCourseFocusNoteId: Dispatch<SetStateAction<string | null>>
  courseFocusMaterialId: string | null
  setCourseFocusMaterialId: Dispatch<SetStateAction<string | null>>
  courseFocusActivityId: string | null
  setCourseFocusActivityId: Dispatch<SetStateAction<string | null>>
  courseFocus: CourseFocusProps
  navigate: (target: NavigateTarget) => void
  goBack: () => void
  isCourseRoute: boolean
  isTasksRoute: boolean
  navigation: {
    route: NavigateTarget
    navigate: (target: NavigateTarget) => void
    goBack: () => void
    canGoBack: boolean
    isCourseRoute: boolean
    isTasksRoute: boolean
  }
  onCourseViewChange: (courseId: string | null, tab: CourseWorkspaceTab) => void
  onTaskViewChange: (view: TasksHubView) => void
  handlePaletteCourse: (course: Course) => void
  handlePaletteMaterial: (material: Material) => void
  handlePaletteExam: (exam: Exam) => void
  handlePaletteNotice: (notice: AppNotice) => void
  handleOpenCourseByActivityKey: (courseKey: string) => void
  handleOpenActivity: (activity: FocusableActivityLike) => void
  focusedExamId: string | null
  setFocusedExamId: Dispatch<SetStateAction<string | null>>
  focusedNoticeId: string | null
  setFocusedNoticeId: Dispatch<SetStateAction<string | null>>
  taskFocusCourseId: string | null
  setTaskFocusCourseId: Dispatch<SetStateAction<string | null>>
  noticeFocusCourseName: string | null
  setNoticeFocusCourseName: Dispatch<SetStateAction<string | null>>
  focusJwxtSettings: boolean
  setFocusJwxtSettings: Dispatch<SetStateAction<boolean>>
}

/**
 * 应用主导航、路由历史 / 滚动恢复 / 返回栈，以及课程与任务页焦点恢复状态。
 */
export function useAppNavigation({
  api,
  closePortal,
  portalOverlayOpenRef,
  setPortalLaunch,
  setAccountMenuOpen,
  dataRef,
  notify,
  onFocusTask,
  onRouteChange
}: UseAppNavigationOptions): UseAppNavigationResult {
  const [route, setRoute] = useState<NavigateTarget>('dashboard')
  const [courseFocusId, setCourseFocusId] = useState<string | null>(null)
  const [courseFocusTab, setCourseFocusTab] = useState<CourseWorkspaceTab | null>(null)
  const [courseFocusNoteId, setCourseFocusNoteId] = useState<string | null>(null)
  const [courseFocusMaterialId, setCourseFocusMaterialId] = useState<string | null>(null)
  const [courseFocusActivityId, setCourseFocusActivityId] = useState<string | null>(null)
  const [materialFocusCourseId, setMaterialFocusCourseId] = useState<string | null>(null)
  const [focusedExamId, setFocusedExamId] = useState<string | null>(null)
  const [focusedNoticeId, setFocusedNoticeId] = useState<string | null>(null)
  const [studyCourseId, setStudyCourseId] = useState<string | null>(null)
  const [studyFocusCourseId, setStudyFocusCourseId] = useState<string | null>(null)
  const [studyFocusChapterId, setStudyFocusChapterId] = useState<string | null>(null)
  const [canGoBack, setCanGoBack] = useState(false)
  const [restoredTaskView, setRestoredTaskView] = useState<TasksHubView | null>(null)
  const [taskFocusCourseId, setTaskFocusCourseId] = useState<string | null>(null)
  const [noticeFocusCourseName, setNoticeFocusCourseName] = useState<string | null>(null)
  const [focusJwxtSettings, setFocusJwxtSettings] = useState(false)
  const courseViewRef = useRef<CourseViewSnapshot>({ courseId: null, tab: 'chapters' })
  const taskViewRef = useRef<TasksHubView>('list')
  const routeHistoryRef = useRef<RouteHistoryEntry[]>([])
  const mainScrollRef = useRef<HTMLDivElement | null>(null)
  const scrollPositionsRef = useRef<Partial<Record<NavigateTarget, number>>>({})
  const routeRef = useRef<NavigateTarget>(route)
  const onFocusTaskRef = useRef(onFocusTask)
  onFocusTaskRef.current = onFocusTask
  const onRouteChangeRef = useRef(onRouteChange)
  onRouteChangeRef.current = onRouteChange

  const onCourseViewChange = useCallback((courseId: string | null, tab: CourseWorkspaceTab) => {
    courseViewRef.current = { courseId, tab }
  }, [])
  const onTaskViewChange = useCallback((view: TasksHubView) => {
    taskViewRef.current = view
  }, [])

  useEffect(() => {
    routeRef.current = route
    onRouteChangeRef.current?.()
    setAccountMenuOpen(false)
    const frame = window.requestAnimationFrame(() => {
      if (!mainScrollRef.current) return
      mainScrollRef.current.scrollTop = scrollPositionsRef.current[route] ?? 0
    })
    return () => window.cancelAnimationFrame(frame)
  }, [route, setAccountMenuOpen])

  useEffect(() => {
    const unsubNavigate = api.app.onNavigate((target) => {
      setRoute(target)
      setPortalLaunch(null)
    })
    const unsubFocus = api.app.onFocusTask((taskId) => {
      setRoute('tasks')
      onFocusTaskRef.current(taskId)
    })
    return () => {
      unsubNavigate()
      unsubFocus()
    }
  }, [api, setPortalLaunch])

  const navigate = useCallback(
    (target: NavigateTarget): void => {
      closePortal()
      const current = routeRef.current
      if (current && current !== target) {
        scrollPositionsRef.current[current] = mainScrollRef.current?.scrollTop ?? 0
        routeHistoryRef.current = [
          ...routeHistoryRef.current.slice(-19),
          {
            route: current,
            scrollTop: scrollPositionsRef.current[current] ?? 0,
            course: courseViewRef.current,
            taskView: taskViewRef.current
          }
        ]
        setCanGoBack(true)
      }
      routeRef.current = target
      setRoute(target)
      setPortalLaunch(null)
      setRestoredTaskView(null)
    },
    [closePortal, setPortalLaunch]
  )

  const goBack = useCallback((): void => {
    if (portalOverlayOpenRef.current) {
      closePortal()
      return
    }
    const previous = routeHistoryRef.current.pop()
    if (!previous) return
    scrollPositionsRef.current[routeRef.current] = mainScrollRef.current?.scrollTop ?? 0
    routeRef.current = previous.route
    scrollPositionsRef.current[previous.route] = previous.scrollTop
    setRoute(previous.route)
    setCanGoBack(routeHistoryRef.current.length > 0)
    setPortalLaunch(null)
    if (
      previous.route === 'courses' ||
      previous.route === 'study' ||
      previous.route === 'materials'
    ) {
      setStudyCourseId(previous.course.courseId)
      setCourseFocusTab(previous.course.tab)
    }
    setRestoredTaskView(previous.taskView)
  }, [closePortal, portalOverlayOpenRef, setPortalLaunch])

  const handlePaletteCourse = useCallback(
    (course: Course): void => {
      setStudyCourseId(course.id)
      setCourseFocusId(course.id)
      setCourseFocusTab('chapters')
      navigate('courses')
    },
    [navigate]
  )

  const handlePaletteMaterial = useCallback(
    (material: Material): void => {
      setStudyCourseId(material.courseId)
      setCourseFocusId(material.courseId)
      setCourseFocusTab('materials')
      setCourseFocusMaterialId(material.id)
      navigate('courses')
    },
    [navigate]
  )

  const handlePaletteExam = useCallback(
    (exam: Exam): void => {
      setFocusedExamId(exam.id)
      navigate('exams')
    },
    [navigate]
  )

  const handlePaletteNotice = useCallback(
    (notice: AppNotice): void => {
      setFocusedNoticeId(notice.id)
      navigate('notices')
    },
    [navigate]
  )

  const resolveCourseByActivityKey = useCallback(
    (courseKey: string): Course | null => {
      const courses = dataRef.current?.courses ?? []
      return (
        courses.find((course) => {
          if (course.externalId === courseKey) return true
          const [courseId, clazzId] = courseKey.split(':')
          return (
            course.externalId?.split(':')[0] === courseId &&
            (course.clazzId === clazzId || course.externalId?.split(':')[1] === clazzId)
          )
        }) ?? null
      )
    },
    [dataRef]
  )

  const handleOpenCourseByActivityKey = useCallback(
    (courseKey: string): void => {
      const target = resolveCourseByActivityKey(courseKey)
      if (!target) {
        notify('info', '当前工作区没有这门活动课程')
        return
      }
      setStudyCourseId(target.id)
      setCourseFocusId(target.id)
      setCourseFocusTab('activities')
      navigate('courses')
    },
    [navigate, notify, resolveCourseByActivityKey]
  )

  const handleOpenActivity = useCallback(
    (activity: FocusableActivityLike): void => {
      const target = resolveCourseByActivityKey(activity.courseKey)
      const activityKey =
        activity.id ??
        activity.externalId ??
        `${activity.courseKey}:${activity.activeId ?? activity.title ?? ''}:${activity.startAt ?? ''}`
      if (target) {
        setStudyCourseId(target.id)
        setCourseFocusId(target.id)
        setCourseFocusTab('activities')
        setCourseFocusActivityId(activityKey)
      }
      navigate('courses')
    },
    [navigate, resolveCourseByActivityKey]
  )

  const isCourseRoute = route === 'courses' || route === 'study' || route === 'materials'
  const isTasksRoute = route === 'tasks' || route === 'records' || route === 'exams'

  const courseFocus: CourseFocusProps = {
    studyCourseId,
    setStudyCourseId,
    courseFocusId,
    setCourseFocusId,
    studyFocusCourseId,
    setStudyFocusCourseId,
    materialFocusCourseId,
    setMaterialFocusCourseId,
    studyFocusChapterId,
    setStudyFocusChapterId,
    courseFocusTab,
    setCourseFocusTab,
    courseFocusNoteId,
    setCourseFocusNoteId,
    courseFocusMaterialId,
    setCourseFocusMaterialId,
    courseFocusActivityId,
    setCourseFocusActivityId
  }

  const navigation = { route, navigate, goBack, canGoBack, isCourseRoute, isTasksRoute }

  return {
    route,
    routeTitle: ROUTE_TITLE[route],
    setRoute,
    routeRef,
    canGoBack,
    mainScrollRef,
    scrollPositionsRef,
    routeHistoryRef,
    courseViewRef,
    taskViewRef,
    restoredTaskView,
    setRestoredTaskView,
    studyCourseId,
    setStudyCourseId,
    courseFocusId,
    setCourseFocusId,
    studyFocusCourseId,
    setStudyFocusCourseId,
    materialFocusCourseId,
    setMaterialFocusCourseId,
    studyFocusChapterId,
    setStudyFocusChapterId,
    courseFocusTab,
    setCourseFocusTab,
    courseFocusNoteId,
    setCourseFocusNoteId,
    courseFocusMaterialId,
    setCourseFocusMaterialId,
    courseFocusActivityId,
    setCourseFocusActivityId,
    courseFocus,
    navigate,
    goBack,
    isCourseRoute,
    isTasksRoute,
    navigation,
    onCourseViewChange,
    onTaskViewChange,
    handlePaletteCourse,
    handlePaletteMaterial,
    handlePaletteExam,
    handlePaletteNotice,
    handleOpenCourseByActivityKey,
    handleOpenActivity,
    focusedExamId,
    setFocusedExamId,
    focusedNoticeId,
    setFocusedNoticeId,
    taskFocusCourseId,
    setTaskFocusCourseId,
    noticeFocusCourseName,
    setNoticeFocusCourseName,
    focusJwxtSettings,
    setFocusJwxtSettings
  }
}
