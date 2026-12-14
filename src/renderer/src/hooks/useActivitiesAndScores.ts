import { useCallback, useEffect, useRef, useState } from 'react'
import type { Course, CourseActivitiesSnapshot, CourseScoreOverviewDto } from '@shared/types'
import type { ToastKind } from '../components/ToastStack'
import { isNewerOverview, mergeScoreOverviews } from '../lib/score-overviews'
import { errorMessage } from '../lib/format'

export interface UseActivitiesAndScoresOptions {
  api: Window['studynext']
  notify: (kind: ToastKind, message: string) => void
  onCourseScoreUpdated: (courseId: string, overview: CourseScoreOverviewDto) => void
  /** bootstrap 预载的全部课程成绩（学习通 + U校园）；刷新 bootstrap 后自动合并。 */
  initialScoreOverviews?: Record<string, CourseScoreOverviewDto> | undefined
}

export interface UseActivitiesAndScoresResult {
  activitiesSnapshot: CourseActivitiesSnapshot | null
  activitiesLoading: boolean
  scoreLoadingCourseId: string | null
  /** 合并了 bootstrap 预载与手动刷新结果的课程成绩表。 */
  scoreOverviewByCourse: Readonly<Record<string, CourseScoreOverviewDto>>
  handleRefreshActivities: (courseKey?: string) => Promise<void>
  handleToggleCourseActivityIgnored: (courseKey: string, ignored: boolean) => Promise<void>
  handleRefreshCourseScore: (course: Course) => Promise<void>
  handleExportScheduleIcs: (semester?: string | null) => Promise<void>
}

export function useActivitiesAndScores({
  api,
  notify,
  onCourseScoreUpdated,
  initialScoreOverviews
}: UseActivitiesAndScoresOptions): UseActivitiesAndScoresResult {
  const [activitiesSnapshot, setActivitiesSnapshot] = useState<CourseActivitiesSnapshot | null>(
    null
  )
  const [activitiesLoading, setActivitiesLoading] = useState(false)
  const [scoreLoadingCourseId, setScoreLoadingCourseId] = useState<string | null>(null)
  const [scoreOverviewByCourse, setScoreOverviewByCourse] = useState<
    Record<string, CourseScoreOverviewDto>
  >(() => ({ ...(initialScoreOverviews ?? {}) }))

  const scoreOverviewsRef = useRef(scoreOverviewByCourse)
  const applyScoreOverviews = useCallback(
    (incoming: Record<string, CourseScoreOverviewDto> | undefined): void => {
      scoreOverviewsRef.current = mergeScoreOverviews(scoreOverviewsRef.current, incoming)
      setScoreOverviewByCourse(scoreOverviewsRef.current)
    },
    []
  )

  // bootstrap 刷新后立即合并预载成绩：学习通与 U校园 的缓存成绩无需点击刷新即可展示。
  useEffect(() => {
    applyScoreOverviews(initialScoreOverviews)
  }, [applyScoreOverviews, initialScoreOverviews])

  useEffect(() => {
    let alive = true
    void api.activities
      ?.list?.()
      .then((snapshot) => {
        if (alive) setActivitiesSnapshot(snapshot)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [api])

  const handleRefreshActivities = useCallback(
    async (courseKey?: string): Promise<void> => {
      if (!api.activities?.refresh) return
      setActivitiesLoading(true)
      try {
        const snapshot = await api.activities.refresh(courseKey)
        setActivitiesSnapshot(snapshot)
        notify(
          snapshot.health.hasIncompleteScans ? 'info' : 'success',
          snapshot.health.hasIncompleteScans
            ? '课堂活动已刷新，部分课程读取不完整，请留意提示'
            : '课堂活动监测已刷新（只读）'
        )
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setActivitiesLoading(false)
      }
    },
    [api.activities, notify]
  )

  const handleToggleCourseActivityIgnored = useCallback(
    async (courseKey: string, ignored: boolean): Promise<void> => {
      if (!api.activities?.setCourseIgnored) return
      try {
        const snapshot = await api.activities.setCourseIgnored(courseKey, ignored)
        setActivitiesSnapshot(snapshot)
        notify('info', ignored ? '已忽略该课程的课堂活动提醒' : '已恢复该课程的课堂活动提醒')
      } catch (error) {
        notify('error', errorMessage(error))
      }
    },
    [api.activities, notify]
  )

  const handleRefreshCourseScore = useCallback(
    async (course: Course): Promise<void> => {
      const isUnipus = course.source === 'unipus'
      const fetcher = isUnipus ? api.unipus?.courseScoreOverview : api.chaoxing?.courseScoreOverview
      if (!fetcher) return
      setScoreLoadingCourseId(course.id)
      try {
        const overview = await fetcher(course.id)
        const existing = scoreOverviewsRef.current[course.id]
        applyScoreOverviews({ [course.id]: overview })
        if (
          overview.availability === 'unavailable' &&
          existing &&
          existing.availability !== 'unavailable'
        ) {
          notify('info', '刷新未获取到新数据，已保留上次读取的成绩')
          return
        }
        if (!isNewerOverview(overview, existing)) return
        onCourseScoreUpdated(course.id, overview)
        if (overview.availability === 'ok') {
          notify('success', `已刷新「${course.name}」平时分权重与成绩构成`)
        } else if (overview.availability === 'partial') {
          notify('info', `已读取「${course.name}」部分成绩构成信息`)
        } else {
          notify(
            'info',
            overview.warnings[0] ??
              `暂未从${isUnipus ? ' U校园 ' : '学习通'}读取到「${course.name}」的成绩权重配置`
          )
        }
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setScoreLoadingCourseId((current) => (current === course.id ? null : current))
      }
    },
    [api.chaoxing, api.unipus, applyScoreOverviews, notify, onCourseScoreUpdated]
  )

  const handleExportScheduleIcs = useCallback(
    async (semester: string | null = null): Promise<void> => {
      if (!api.schedule?.exportIcs) return
      const scope = !semester || semester === 'all' ? '全部学期' : semester
      try {
        const result = await api.schedule.exportIcs({
          semester,
          reminderMinutes: 30
        })
        if (result.eventCount === 0) {
          notify('info', `「${scope}」缺少开学日期或排课记录，暂无法导出 .ics 日历`)
          return
        }
        if (!result.saved) return
        const skipNote =
          result.skippedCourses.length > 0
            ? `（${result.skippedCourses.length} 门课缺少开学日期已跳过）`
            : ''
        notify(
          'success',
          `已将「${scope}」的 ${result.eventCount} 节课程日程导出为 .ics 文件${skipNote}`
        )
      } catch (error) {
        notify('error', errorMessage(error))
      }
    },
    [api.schedule, notify]
  )

  return {
    activitiesSnapshot,
    activitiesLoading,
    scoreLoadingCourseId,
    scoreOverviewByCourse,
    handleRefreshActivities,
    handleToggleCourseActivityIgnored,
    handleRefreshCourseScore,
    handleExportScheduleIcs
  }
}
