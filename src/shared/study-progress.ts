import type { Chapter, Course, StudyPoint } from './types'

export type CourseProgressState = 'ready' | 'no_tasks' | 'empty'

export interface CourseProgress {
  courseId: string
  chapterCount: number
  total: number
  done: number
  percent: number | null
  state: CourseProgressState
}

export interface GlobalProgress {
  total: number
  done: number
  percent: number | null
}

/** 课程进度使用真实任务点。任务点明细缺失时可以使用平台汇总。 */
export function getCourseProgress(
  course: string | Pick<Course, 'id' | 'learningProgress'>,
  chapters: readonly Chapter[],
  points: readonly StudyPoint[]
): CourseProgress {
  const courseId = typeof course === 'string' ? course : course.id
  const chapterCount = chapters.filter((chapter) => chapter.courseId === courseId).length
  const coursePoints = points.filter((point) => point.courseId === courseId)
  let total = coursePoints.length
  let done = coursePoints.filter((point) => point.status === 'done').length
  const textbook = typeof course === 'string' ? undefined : course.learningProgress
  if (
    textbook &&
    typeof textbook.totalPoints === 'number' &&
    Number.isSafeInteger(textbook.totalPoints) &&
    textbook.totalPoints > 0 &&
    typeof textbook.finishedPoints === 'number' &&
    Number.isSafeInteger(textbook.finishedPoints) &&
    textbook.finishedPoints >= 0 &&
    (total === 0 || (done === 0 && textbook.finishedPoints > 0))
  ) {
    done = textbook.finishedPoints
    total = textbook.totalPoints
  }
  return {
    courseId,
    chapterCount,
    total,
    done,
    percent: total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null,
    state: total > 0 ? 'ready' : chapterCount > 0 ? 'no_tasks' : 'empty'
  }
}

/**
 * 全局进度只汇总存在课程归属的真实任务点；孤立任务点和章节数不参与统计。
 * 总数为 0 时返回 null，表示“暂无任务点”，不是 0% 或 100%。
 */
export function getGlobalProgress(courses: Course[], points: StudyPoint[]): GlobalProgress {
  const courseIds = new Set(courses.map((course) => course.id))
  const validPoints = points.filter((point) => courseIds.has(point.courseId))
  const done = validPoints.filter((point) => point.status === 'done').length
  return {
    total: validPoints.length,
    done,
    percent: validPoints.length > 0 ? Math.round((done / validPoints.length) * 100) : null
  }
}
