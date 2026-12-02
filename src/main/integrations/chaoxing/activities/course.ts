import type { Course } from '@shared/types'
import type { CourseActivityCourse } from './types'

/**
 * 将现有 Course 领域对象转换为活动模块的课程引用。
 * 只接受 `courseId:clazzId` 形式的学习通课程；其他来源（导入/演示数据）返回 null，
 * 避免把非学习通课程误发到平台接口。
 */
export function activityCourseFromCourse(course: Course): CourseActivityCourse | null {
  if (course.source !== 'chaoxing') return null
  const parts = (course.externalId ?? '').split(':')
  const courseId = parts[0]?.trim()
  const clazzId = (course.clazzId ?? parts[1])?.trim()
  if (!courseId || !clazzId) return null
  if (!/^\d{1,20}$/.test(courseId) || !/^\d{1,20}$/.test(clazzId)) return null
  return {
    courseKey: `${courseId}:${clazzId}`,
    courseId,
    clazzId,
    courseName: course.name || null,
    entryUrl: course.sourceUrl || null
  }
}

export function activityCoursesFromCourses(courses: Course[]): CourseActivityCourse[] {
  const byKey = new Map<string, CourseActivityCourse>()
  for (const course of courses) {
    const mapped = activityCourseFromCourse(course)
    if (mapped) byKey.set(mapped.courseKey, mapped)
  }
  return [...byKey.values()]
}
