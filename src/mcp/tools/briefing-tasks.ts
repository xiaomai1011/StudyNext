import { z } from 'zod'
import { sortCourseWorkspaceTasks } from '@shared/course-context'
import { addLocalDays, isDueAtUnknown, startOfLocalDay } from '@shared/domain'
import { findAdjustmentForDate } from '@shared/schedule-rules'
import { isTaskActionable } from '@shared/task-state'
import {
  buildDaySessions,
  findNextUpcomingClass,
  formatLocalDateKey,
  getSessionsForDate,
  getUpcomingDashboardExams,
  prioritizeDashboardNotices,
  selectCoursesActiveAt
} from '@shared/today-schedule'
import {
  byIdOrQuery,
  courseRef,
  examInfo,
  includesText,
  matchesCourse,
  noteInfo,
  noticeInfo,
  sameSourceCourseByName,
  taskInfo,
  taskRef
} from '../records'
import {
  activityInfo,
  defineTool,
  isOngoing,
  matchesTaskScope,
  referenceTime,
  reportActivityHealth,
  reportBridgeFailure,
  taskLabels,
  unmatched
} from './context'
import {
  courseQuery,
  date,
  includeDemo,
  limit,
  sourceFilter as source,
  taskScope,
  text
} from './schemas'
import { refreshData } from './sync'

const UNIPUS_PROBE_WARNING = '打开 U校园作答页可能开始计时，已返回本地任务摘要。'

export const briefingAndTaskTools = [
  defineTool(
    'studynext_get_briefing',
    'Summarize classes, urgent tasks, exams, notices, activities, and review notes.',
    z.strictObject({
      date: date.optional(),
      lookaheadDays: limit(30, 7),
      refresh: z.boolean().default(false),
      source,
      includeDemo
    }),
    async (args, context) => {
      if (args.refresh)
        await refreshData({ scope: 'all', source: args.source, force: false }, context)
      const data = context.snapshot(args.source)
      const now = referenceTime(args.date, context.now)
      const day = formatLocalDateKey(now)
      const adjustments = data.settings.scheduleAdjustments
      const actions = data.tasks.filter(isTaskActionable)
      const horizon = addLocalDays(now, args.lookaheadDays).getTime()
      const exams = getUpcomingDashboardExams(data.exams, [], now, {
        windowDays: args.lookaheadDays
      })
      const notices = prioritizeDashboardNotices(data.notices, 10)
      const next = findNextUpcomingClass(data.courses, now, args.lookaheadDays, adjustments)
      const activities = context.activities(undefined, true, args.source)
      reportActivityHealth(context, activities.health)
      return {
        date: day,
        dayAdjustment: findAdjustmentForDate(adjustments, day),
        todayClasses: buildDaySessions(
          selectCoursesActiveAt(data.courses, now),
          data.tasks,
          now,
          now,
          adjustments
        ).map((item) => ({ ...item, course: courseRef(item.course) })),
        nextUpcomingClass: next
          ? { ...next, date: formatLocalDateKey(next.date), course: courseRef(next.course) }
          : null,
        urgentTasks: sortCourseWorkspaceTasks(
          actions.filter(
            (task) => !isDueAtUnknown(task.dueAt) && Date.parse(task.dueAt) <= horizon
          ),
          now
        ).map((task) => taskInfo(data, task, now)),
        unknownDueTaskCount: actions.filter((task) => isDueAtUnknown(task.dueAt)).length,
        upcomingExams: {
          ...exams,
          items: exams.items.map(({ exam, ...item }) => {
            const course = sameSourceCourseByName(data.courses, exam.source, exam.courseName)
            return { ...item, exam: examInfo(exam), course: course ? courseRef(course) : null }
          })
        },
        recentNotices: { ...notices, items: notices.items.map(noticeInfo) },
        activeActivities: {
          activities: activities.activities.filter(isOngoing).map(activityInfo),
          health: activities.health
        },
        notesToReview: data.studyNotes
          .filter((note) => note.reviewState === 'to_review')
          .map((note) => noteInfo(data, note, false))
      }
    }
  ),
  defineTool(
    'studynext_get_schedule',
    'Read the local class schedule, including teaching weeks and adjusted school days.',
    z.strictObject({ startDate: date.optional(), days: limit(31, 7), courseQuery, includeDemo }),
    (args, context) => {
      const data = context.snapshot()
      const start = startOfLocalDay(referenceTime(args.startDate, context.now))
      const adjustments = data.settings.scheduleAdjustments
      const days = Array.from({ length: args.days }, (_, offset) => {
        const day = addLocalDays(start, offset)
        const dateKey = formatLocalDateKey(day)
        const courses = selectCoursesActiveAt(data.courses, day).filter(
          (course) => !args.courseQuery || matchesCourse(course, args.courseQuery)
        )
        return {
          date: dateKey,
          dayAdjustment: findAdjustmentForDate(adjustments, dateKey),
          sessions: getSessionsForDate(courses, day, adjustments).map(({ course, session }) => ({
            course: courseRef(course),
            session
          }))
        }
      })
      return { startDate: formatLocalDateKey(start), days }
    }
  ),
  defineTool(
    'studynext_list_tasks',
    'List tasks by deadline or workflow state, with verified local attachments.',
    z.strictObject({
      courseQuery,
      scope: taskScope.default('actionable'),
      query: text.optional(),
      limit: limit(200, 50),
      source,
      includeDemo
    }),
    (args, context) => {
      const data = context.snapshot(args.source)
      const selectedCourses = new Set(
        data.courses
          .filter((course) => args.courseQuery && matchesCourse(course, args.courseQuery))
          .map((course) => course.id)
      )
      const tasks = data.tasks.filter(
        (task) =>
          matchesTaskScope(task, args.scope, context.now) &&
          (!args.courseQuery || selectedCourses.has(task.courseId ?? '')) &&
          (!args.query ||
            includesText(
              args.query,
              task.title,
              task.description,
              task.promptSummary,
              task.teacherFeedback
            ))
      )
      return {
        tasks: sortCourseWorkspaceTasks(tasks, context.now)
          .slice(0, args.limit)
          .map((task) => taskInfo(data, task, context.now))
      }
    }
  ),
  defineTool(
    'studynext_get_task_detail',
    'Read one task with its prompt, attachments, history, linked notes, and draft metadata.',
    z
      .strictObject({
        taskId: text.optional(),
        query: text.optional(),
        refresh: z.boolean().optional(),
        probeIfEmpty: z.boolean().optional(),
        includeDemo
      })
      .refine(({ taskId, query }) => taskId || query, 'Provide taskId or query.'),
    async (args, context) => {
      let data = context.snapshot()
      const candidates = byIdOrQuery(data.tasks, args.taskId, args.query, (task) =>
        taskLabels(data, task)
      )
      const selected = candidates.length === 1 ? candidates[0] : undefined
      if (!selected) return unmatched(candidates.map((task) => taskRef(data, task)))
      if (selected.source === 'unipus') {
        if (args.probeIfEmpty && !selected.promptSummary?.trim()) context.warn(UNIPUS_PROBE_WARNING)
      } else if (args.refresh) {
        const result = await context.live((client) =>
          client.refreshTaskDetail(selected.id, { probeIfEmpty: args.probeIfEmpty === true })
        )
        if (!result.ok) reportBridgeFailure(context, result)
        data = context.snapshot()
      }
      const task = data.taskById.get(selected.id)
      if (!task) return unmatched([])
      const changeHistory = data.taskChangeLog
        .filter((change) => change.taskId === task.id)
        .map((change) => ({
          ...change,
          changes: change.changes.map(({ field, from, to }) => ({
            field,
            from: field === 'dueAt' && from && isDueAtUnknown(from) ? null : from,
            to: field === 'dueAt' && to && isDueAtUnknown(to) ? null : to
          }))
        }))
      return {
        matched: true,
        task: {
          ...taskInfo(data, task, context.now),
          description: task.description,
          completedAt: task.completedAt,
          completionSource: task.completionSource,
          externalId: task.externalId,
          sourceUpdatedAt: task.sourceUpdatedAt,
          manualFields: task.manualFields,
          fieldSources: task.fieldSources,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          reminders: task.reminders
        },
        changeHistory,
        linkedNotes: data.studyNotes
          .filter((note) => note.taskId === task.id)
          .map((note) => noteInfo(data, note, false)),
        draftSummary: data.homeworkDraftByTaskId.get(task.id) ?? null
      }
    },
    { anyOf: [{ required: ['taskId'] }, { required: ['query'] }] }
  )
]
