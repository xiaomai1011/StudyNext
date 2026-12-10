import type { CourseScoreOverviewDto } from '@shared/types'
import type { StudyNextStore } from '../../../storage/store'
import type { ChaoxingAdapterLike } from '../adapter'

export async function fetchCourseScoreOverview(
  store: StudyNextStore,
  adapter: ChaoxingAdapterLike,
  courseId: string,
  options: { beforePull?: (signal: AbortSignal) => Promise<void>; signal?: AbortSignal },
  live: {
    begin: () => (signal: AbortSignal) => void
    studentId: () => string | null
  }
): Promise<CourseScoreOverviewDto> {
  const course = store.getCourse(courseId)
  const checkedAt = new Date().toISOString()
  if (store.readOnly) {
    return (
      store.getCourseScoreOverview(courseId) ?? {
        courseKey: course?.externalId ?? courseId,
        availability: 'unavailable',
        checkedAt,
        overallScore: null,
        maxScore: null,
        progressPercent: null,
        weights: [],
        warnings: ['当前为只读历史工作区，仅展示已缓存的成绩概览。']
      }
    )
  }
  const checkCurrentWorkspace = live.begin()
  const signal = options.signal ?? new AbortController().signal
  if (!course || course.source !== 'chaoxing' || !course.externalId) {
    return {
      courseKey: course?.externalId ?? courseId,
      availability: 'unavailable',
      checkedAt,
      overallScore: null,
      maxScore: null,
      progressPercent: null,
      weights: [],
      warnings: ['该课程不是学习通同步课程，无法拉取平时分权重与成绩构成。']
    }
  }
  const parts = course.externalId.split(':')
  const platformCourseId = parts[0]?.trim() ?? ''
  const clazzId = (course.clazzId ?? parts[1] ?? '').trim()
  if (!platformCourseId || !clazzId) {
    return {
      courseKey: course.externalId,
      availability: 'unavailable',
      checkedAt,
      overallScore: null,
      maxScore: null,
      progressPercent: null,
      weights: [],
      warnings: ['课程缺少平台 courseId/clazzId，请先重新同步课程。']
    }
  }
  if (!adapter.fetchCourseScoreOverview) {
    return {
      courseKey: `${platformCourseId}:${clazzId}`,
      availability: 'unavailable',
      checkedAt,
      overallScore: null,
      maxScore: null,
      progressPercent: null,
      weights: [],
      warnings: ['当前适配器未启用成绩构成查询。']
    }
  }
  let cpi = ''
  try {
    cpi = new URL(course.sourceUrl ?? '').searchParams.get('cpi') ?? ''
  } catch {
    cpi = ''
  }
  checkCurrentWorkspace(signal)
  await options.beforePull?.(signal)
  checkCurrentWorkspace(signal)
  const result = await adapter.fetchCourseScoreOverview(
    {
      courseId: platformCourseId,
      clazzId,
      ...(cpi ? { cpi } : {}),
      courseName: course.name,
      userId: live.studentId()
    },
    signal
  )
  checkCurrentWorkspace(signal)
  if (!store.readOnly && (result.availability === 'ok' || result.availability === 'partial')) {
    store.upsertCourseScoreOverview(courseId, result)
  }
  return result
}
