import { useMemo } from 'react'
import type { Course } from '@shared/types'
import { buildCourseDisplayMap, type CourseDisplayIdentity } from '@shared/today-schedule'

export interface CourseDisplayTools {
  courseById: Map<string, Course>
  courseDisplay: (course: Course) => CourseDisplayIdentity
  courseLabel: (course: Course) => string
}

/**
 * 「今天」页各区块共用的课程展示工具：课程索引 + 展示名派生。
 * 派生规则与拆分前完全一致，保证同一门课在任意区块的展示名相同。
 */
export function useCourseDisplayTools(courses: Course[]): CourseDisplayTools {
  const courseById = useMemo(() => new Map(courses.map((course) => [course.id, course])), [courses])
  const courseDisplayMap = useMemo(() => buildCourseDisplayMap(courses), [courses])
  const courseDisplay = (course: Course): CourseDisplayIdentity =>
    courseDisplayMap.get(course.id) ?? {
      title: course.name,
      classTag: null,
      fullLabel: course.name
    }
  const courseLabel = (course: Course): string => courseDisplay(course).fullLabel
  return { courseById, courseDisplay, courseLabel }
}
