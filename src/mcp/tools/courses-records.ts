import { z } from 'zod'
import { addLocalDays } from '@shared/domain'
import { isCourseActiveAt } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { classifyExamBucket, countActionableTasksByCourse } from '@shared/today-schedule'
import type { Course } from '@shared/types'
import { activityCourseFromCourse } from '../../main/integrations/chaoxing/activities/course'
import {
  chapterResourceDownloadMeta,
  chapterResourceLocalFile,
  courseName,
  courseRef,
  examInfo,
  groupBy,
  includesText,
  matchesCourse,
  materialInfo,
  noteInfo,
  noticeInfo,
  sameSourceCourseByName,
  scoreInfo,
  taskRef,
  type VisibleSnapshot
} from '../records'
import {
  activityInfo,
  activityScanNeedsLogin,
  courseMatches,
  defineTool,
  isOngoing,
  LOGIN_REQUIRED,
  reportActivityHealth,
  reportBridgeFailure,
  unmatched
} from './context'
import { courseQuery, includeDemo, limit, sourceFilter as source, text } from './schemas'

export const courseRecordTools = [
  defineTool(
    'studynext_list_courses',
    'List courses or materials, or read a course overview. For chapter resources requiring the desktop bridge, use studynext_download_file with kind chapter_resource and objectId instead of the raw URL.',
    z.strictObject({
      type: z.enum(['courses', 'overview', 'materials']).default('courses'),
      courseId: text.optional(),
      courseQuery,
      query: text.optional(),
      limit: z.int().min(1).max(200).optional(),
      activeOnly: z.boolean().optional(),
      includeChapters: z.boolean().optional(),
      includeMaterials: z.boolean().optional(),
      includeScores: z.boolean().optional(),
      source,
      includeDemo
    }),
    (args, context) => {
      const data = context.snapshot(args.source)
      const candidates =
        args.type === 'overview'
          ? courseMatches(data, args.courseId, args.courseQuery ?? args.query)
          : data.courses.filter(
              (course) =>
                (!args.courseId || course.id === args.courseId) &&
                (!args.courseQuery || matchesCourse(course, args.courseQuery))
            )
      if (args.type === 'overview' && candidates.length !== 1)
        return unmatched(candidates.map(courseRef))
      const selectedCourses =
        args.courseId || args.courseQuery || args.type === 'overview'
          ? new Set(candidates.map(({ id }) => id))
          : null
      if (args.type === 'materials') {
        return {
          materials: data.materials
            .filter(
              (material) =>
                (!selectedCourses || selectedCourses.has(material.courseId)) &&
                (!args.query || includesText(args.query, material.name, material.folderPath))
            )
            .slice(0, args.limit ?? 50)
            .map((material) => materialInfo(data, material))
        }
      }
      const pending = countActionableTasksByCourse(data.tasks)
      const chaptersByCourse = groupBy(data.chapters, (chapter) => chapter.courseId)
      const pointsByChapter = groupBy(data.studyPoints, (point) => point.chapterId)
      const pointsByCourse = groupBy(data.studyPoints, (point) => point.courseId)
      const materialsByCourse = groupBy(data.materials, (material) => material.courseId)
      const courses = data.courses
        .filter(
          (course) =>
            (!selectedCourses || selectedCourses.has(course.id)) &&
            (args.type === 'overview' || !args.query || matchesCourse(course, args.query)) &&
            (!args.activeOnly || isCourseActiveAt(course, context.now))
        )
        .slice(0, args.limit)
        .map((course) => {
          const chapters = chaptersByCourse.get(course.id) ?? []
          const progress = getCourseProgress(course, chapters, pointsByCourse.get(course.id) ?? [])
          return {
            ...courseRef(course),
            ...(course.learningProgress ? { learningProgress: course.learningProgress } : {}),
            favorite: course.favorite,
            schedule: course.schedule,
            pendingTaskCount: pending.get(course.id) ?? 0,
            progressSummary: {
              hasStudyPoints: progress.total > 0,
              donePoints: progress.done,
              totalPoints: progress.total,
              percent: progress.percent,
              chapterCount: progress.chapterCount
            },
            ...(args.includeChapters || args.type === 'overview'
              ? {
                  chapters: chapters.map((chapter) => ({
                    ...chapter,
                    sections: chapter.sections.map((section) => ({
                      ...section,
                      resources: section.resources.map((resource) => {
                        const meta = chapterResourceDownloadMeta(resource)
                        return {
                          ...resource,
                          ...meta,
                          url: meta.directUrlUsable ? resource.url : null,
                          localFile: chapterResourceLocalFile(data, resource.objectId)
                        }
                      })
                    })),
                    studyPoints: pointsByChapter.get(chapter.id) ?? []
                  }))
                }
              : {}),
            ...(args.includeMaterials
              ? {
                  materials: (materialsByCourse.get(course.id) ?? []).map((material) =>
                    materialInfo(data, material)
                  )
                }
              : {}),
            ...(args.includeScores || args.type === 'overview'
              ? { scoreOverview: scoreInfo(data.scoreOverviews.get(course.id), course.source) }
              : {})
          }
        })
      if (args.type === 'overview') {
        const [overview] = courses
        if (!overview) return unmatched([])
        const { chapters, scoreOverview, materials, ...course } = overview
        const needsChapterResourceScan =
          course.source === 'chaoxing' &&
          chapters?.some(
            (chapter) =>
              chapter.sections.some((section) => Boolean(section.chapterId)) &&
              chapter.sections.every((section) => section.resources.length === 0)
          )
        return {
          matched: true,
          course,
          chapters,
          scoreOverview,
          materials,
          ...(needsChapterResourceScan
            ? {
                chapterResourceScanHint:
                  '全量同步默认不扫描章节附件；如需拉取各小节最新附件，请调用 studynext_refresh_data({ scope: "course", courseId, force: true })。'
              }
            : {})
        }
      }
      return { courses }
    }
  ),
  defineTool(
    'studynext_get_course_scores',
    'Read cached course grade overviews, or refresh one course through the desktop app.',
    z.strictObject({
      courseId: text.optional(),
      courseQuery,
      refresh: z.boolean().optional(),
      includeDemo
    }),
    async (args, context) => {
      let data = context.snapshot()
      if (!args.courseId && !args.courseQuery) {
        return {
          courses: data.courses.map((course) => ({
            course: courseRef(course),
            cached: data.scoreOverviews.has(course.id),
            scoreOverview: scoreInfo(data.scoreOverviews.get(course.id), course.source)
          }))
        }
      }
      const candidates = courseMatches(data, args.courseId, args.courseQuery)
      const course = candidates.length === 1 ? candidates[0] : undefined
      if (!course) return unmatched(candidates.map(courseRef))
      let overview = data.scoreOverviews.get(course.id)
      let liveRefreshed = false
      if (
        course.source !== 'unipus' &&
        (args.refresh === true || (!overview && args.refresh !== false))
      ) {
        const result = await context.live((client) => client.fetchCourseScoreOverview(course.id))
        if (!result.ok) reportBridgeFailure(context, result)
        else {
          data = context.snapshot()
          liveRefreshed = result.data.availability !== 'unavailable'
          if (!liveRefreshed) context.warn('实时成绩暂不可用，请查看已缓存的成绩或返回的读取状态。')
          overview = liveRefreshed
            ? result.data
            : (data.scoreOverviews.get(course.id) ?? result.data)
        }
      } else if (course.source === 'unipus' && args.refresh === true) {
        const connection = await context.connection()
        if (connection.connected && connection.health.unipus) {
          const result = await context.live((client) => client.fetchCourseScoreOverview(course.id))
          if (!result.ok) reportBridgeFailure(context, result)
          else {
            data = context.snapshot()
            overview = result.data
            for (const warning of overview.warnings) context.warn(warning)
          }
        }
      }
      return {
        course: courseRef(course),
        scoreOverview: scoreInfo(overview, course.source),
        cached: data.scoreOverviews.has(course.id),
        liveRefreshed
      }
    }
  ),
  defineTool(
    'studynext_list_exams_and_notices',
    'Read exams and notices, optionally filtered by course, unread state, and dates.',
    z.strictObject({
      type: z.enum(['both', 'exams', 'notices']).default('both'),
      courseQuery,
      unreadOnly: z.boolean().optional(),
      days: z.int().min(1).max(365).optional(),
      limit: limit(100, 30),
      source,
      includeDemo
    }),
    (args, context) => {
      const data = context.snapshot(args.source)
      const now = context.now.getTime()
      const since = args.days === undefined ? null : addLocalDays(context.now, -args.days).getTime()
      const until = args.days === undefined ? null : addLocalDays(context.now, args.days).getTime()
      const matches = (name: string | null | undefined, source: Course['source']): boolean => {
        if (!args.courseQuery) return true
        const linked = sameSourceCourseByName(data.courses, source, name)
        return (
          includesText(args.courseQuery, name) ||
          (linked !== null && matchesCourse(linked, args.courseQuery))
        )
      }
      const exams =
        args.type === 'notices'
          ? []
          : data.exams
              .filter((exam) => {
                if (!matches(exam.courseName, exam.source)) return false
                if (since === null || until === null) return true
                const startAt = Date.parse(exam.startAt ?? exam.endAt ?? '')
                const endAt = Date.parse(exam.endAt ?? exam.startAt ?? '')
                return startAt <= until && endAt >= since
              })
              .slice(0, args.limit)
              .map((exam) => ({ ...examInfo(exam), bucket: classifyExamBucket(exam, now) }))
      const notices =
        args.type === 'exams'
          ? []
          : data.notices
              .filter(
                (notice) =>
                  matches(notice.courseName, notice.source ?? 'manual') &&
                  (!args.unreadOnly || notice.read === false) &&
                  (since === null ||
                    (Date.parse(notice.publishedAt) >= since &&
                      Date.parse(notice.publishedAt) <= now))
              )
              .slice(0, args.limit)
              .map(noticeInfo)
      return { exams, notices }
    }
  ),
  defineTool(
    'studynext_search',
    'Search across local courses, tasks, chapters, materials, exams, notices, notes, and activities.',
    z.strictObject({ query: text, limit: limit(50, 20), source, includeDemo }),
    (args, context) => searchRecords(context.snapshot(args.source), args.query, args.limit)
  )
]

export const getActivitiesTool = defineTool(
  'studynext_get_activities',
  'Read classroom activities and scan health, with optional desktop refresh.',
  z.strictObject({
    courseQuery,
    activeOnly: z.boolean().optional(),
    refresh: z.boolean().optional(),
    includeDemo
  }),
  async (args, context) => {
    if (args.refresh) {
      let courseKey: string | undefined
      if (args.courseQuery) {
        const courses = courseMatches(context.snapshot(), undefined, args.courseQuery)
        const course = courses.length === 1 ? courses[0] : undefined
        courseKey = course ? activityCourseFromCourse(course)?.courseKey : undefined
      }
      const result = await context.live((client) =>
        client.refreshActivities(courseKey ? { courseKey } : {})
      )
      if (!result.ok) reportBridgeFailure(context, result)
      else {
        if (args.courseQuery && !courseKey)
          context.warn('未匹配到唯一的学习通课程，本次刷新覆盖未忽略的课程。')
        if (activityScanNeedsLogin(result.data.scans)) context.warn(LOGIN_REQUIRED)
      }
    }
    const snapshot = context.activities(args.courseQuery, false)
    reportActivityHealth(context, snapshot.health)
    return {
      activities: snapshot.activities
        .filter((activity) => !args.activeOnly || isOngoing(activity))
        .map(activityInfo),
      scans: snapshot.activityScans,
      ignoredCourseKeys: snapshot.ignoredCourseKeys,
      health: snapshot.health
    }
  }
)

function searchRecords(data: VisibleSnapshot, query: string, limit: number) {
  const results = [
    ...data.courses
      .filter((course) => matchesCourse(course, query))
      .map((course) => ({ kind: 'course', title: course.name, ...courseRef(course) })),
    ...data.tasks
      .filter((task) =>
        includesText(query, task.title, task.description, task.promptSummary, task.teacherFeedback)
      )
      .map((task) => ({
        kind: 'task',
        ...taskRef(data, task),
        sourceUrl: task.sourceUrl
      })),
    ...data.chapters
      .filter(({ title, sections }) =>
        includesText(query, title, ...sections.map((section) => section.title))
      )
      .map(({ id, courseId, title, source, sourceUrl }) => ({
        kind: 'chapter',
        id,
        courseId,
        title,
        courseName: courseName(data, courseId),
        source,
        sourceUrl
      })),
    ...data.materials
      .filter(({ name, folderPath }) => includesText(query, name, folderPath))
      .map((material) => ({
        ...materialInfo(data, material),
        materialKind: material.kind,
        kind: 'material',
        title: material.name
      })),
    ...data.exams
      .filter((exam) => includesText(query, exam.title, exam.courseName))
      .map((exam) => ({ ...examInfo(exam), kind: 'exam' })),
    ...data.notices
      .filter((notice) => includesText(query, notice.title, notice.body))
      .map((notice) => ({ ...noticeInfo(notice), kind: 'notice' })),
    ...data.studyNotes
      .filter((note) => includesText(query, note.title, note.content, ...note.tags))
      .map((note) => ({ ...noteInfo(data, note, false), kind: 'note' })),
    ...data.activities
      .filter((activity) => includesText(query, activity.title, activity.courseName))
      .map((activity) => ({
        ...activityInfo(activity),
        activityKind: activity.kind,
        kind: 'activity'
      }))
  ]
  results.sort(
    (a, b) => Number(includesText(query, b.title)) - Number(includesText(query, a.title))
  )
  return { results: results.slice(0, limit), totalMatches: results.length }
}
