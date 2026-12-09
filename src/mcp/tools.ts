import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { sortCourseWorkspaceTasks } from '@shared/course-context'
import { addLocalDays, dueBucket, isDueAtUnknown, startOfLocalDay } from '@shared/domain'
import { findAdjustmentForDate } from '@shared/schedule-rules'
import { isCourseActiveAt } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { isTaskActionable, isTaskClosedOrArchived } from '@shared/task-state'
import {
  buildDaySessions,
  classifyExamBucket,
  countActionableTasksByCourse,
  findNextUpcomingClass,
  formatLocalDateKey,
  getSessionsForDate,
  getUpcomingDashboardExams,
  prioritizeDashboardNotices,
  selectCoursesActiveAt
} from '@shared/today-schedule'
import type { Course, CourseActivityDto, CourseActivityHealthDto, Task } from '@shared/types'
import { activityCourseFromCourse } from '../main/integrations/chaoxing/activities/course'
import { readVerifiedLocalFileSize } from '../main/materials/local-files'
import {
  AgentBridgeClient,
  type BridgeConnection,
  type BridgeFailure,
  type BridgeResult
} from './bridge-client'
import {
  attachmentLocalFile,
  bestMatches,
  byIdOrQuery,
  courseName,
  courseRef,
  examInfo,
  groupBy,
  includesText,
  matchesCourse,
  materialInfo,
  materialLocalFile,
  noteCourseMatches,
  noteInfo,
  noticeInfo,
  sameSourceCourseByName,
  scoreInfo,
  taskInfo,
  taskRef,
  visibleSnapshot,
  type SourceFilter,
  type VisibleSnapshot
} from './records'
import {
  EMPTY_SESSION,
  EMPTY_UNIPUS_SESSION,
  WorkspaceReadError,
  readActivitySnapshot,
  readWorkspaceSessions,
  readWorkspaceSnapshot,
  type WorkspaceSnapshot
} from './reader'
import {
  bridgeMatchesWorkspace,
  buildFreshness,
  sanitizeAgentResult,
  type Freshness
} from './sanitize'
import { resolveWorkspace, WorkspaceResolutionError, type ResolvedWorkspace } from './workspace'

const OFFLINE_REFRESH =
  'StudyNext 桌面端当前未运行，无法主动刷新平台数据。请打开 StudyNext 后重试，或直接查询本地缓存。'
const LOGIN_REQUIRED = '学习通登录会话已过期或未登录，请在 StudyNext 内重新登录后再刷新。'
const UNIPUS_LOGIN_REQUIRED = 'U校园登录会话已过期或未登录，请在 StudyNext 内登录后再刷新。'
const UNIPUS_PROBE_WARNING = '打开 U校园作答页可能开始计时，已返回本地任务摘要。'
const OFFLINE_DOWNLOAD = '该文件尚未下载到本机，且 StudyNext 桌面端未运行，无法自动下载。'
const WORKSPACE_MISMATCH = '桌面端与当前查询工作区不一致，实时操作不可用。'

const text = z.string().trim().min(1)
const date = z.iso.date().describe('Local calendar date (YYYY-MM-DD)')
const includeDemo = z.boolean().default(false)
const source = z.enum(['all', 'chaoxing', 'unipus']).default('all')
const courseQuery = text.optional().describe('Substring of the course name, teacher, or class')
const limit = (max: number, defaultValue: number) => z.int().min(1).max(max).default(defaultValue)
const taskScope = z.enum([
  'actionable',
  'all',
  'overdue',
  'upcoming',
  'submitted',
  'reviewed',
  'archived'
])

interface ToolOptions {
  dataDir: string
  now?: () => Date
}

interface ToolContext {
  now: Date
  snapshot(source?: SourceFilter): VisibleSnapshot
  sessions(): Pick<WorkspaceSnapshot, 'session' | 'unipusSession'>
  activities(
    query: string | undefined,
    excludeIgnored: boolean,
    source?: SourceFilter
  ): ReturnType<typeof readActivitySnapshot>
  connection(): Promise<BridgeConnection>
  live<T>(
    operation: (client: AgentBridgeClient) => Promise<BridgeResult<T>>
  ): Promise<BridgeResult<T>>
  warn(message: string): void
  freshness(): Promise<Freshness>
}

function createContext(options: ToolOptions, demo: boolean, signal?: AbortSignal): ToolContext {
  const now = options.now?.() ?? new Date()
  const workspace = resolveWorkspace(options.dataDir)
  const client = new AgentBridgeClient(workspace.dataDir, workspace, signal)
  let cached: WorkspaceSnapshot | undefined
  const views = new Map<SourceFilter, VisibleSnapshot>()
  let health: Promise<BridgeConnection> | undefined
  const warnings = new Set<string>()
  const connection = (): Promise<BridgeConnection> => (health ??= client.checkHealth())
  const checkWorkspace = (): void => {
    signal?.throwIfAborted()
    const current = resolveWorkspace(options.dataDir)
    if (
      current.workspaceId !== workspace.workspaceId ||
      current.dbPath !== workspace.dbPath ||
      current.workspaceMode !== workspace.workspaceMode
    ) {
      throw new ToolError('WORKSPACE_CHANGED', 'StudyNext 工作区已切换，请重新查询。')
    }
    workspace.exists = current.exists
  }
  const sessions = () => {
    checkWorkspace()
    return cached ?? readWorkspaceSessions(workspace)
  }
  return {
    now,
    snapshot(source = 'all') {
      checkWorkspace()
      const existing = views.get(source)
      if (existing) return existing
      const view = visibleSnapshot((cached ??= readWorkspaceSnapshot(workspace)), demo, source)
      views.set(source, view)
      return view
    },
    sessions,
    activities(query, excludeIgnored, source = 'all') {
      checkWorkspace()
      return readActivitySnapshot(
        workspace,
        (name, course) =>
          source !== 'unipus' &&
          (demo || course?.source !== 'demo') &&
          (!query || (course ? matchesCourse(course, query) : includesText(query, name))),
        excludeIgnored
      )
    },
    connection,
    async live(operation) {
      checkWorkspace()
      const before = await connection()
      if (!before.connected) return { ok: false, status: null, errorCode: 'BRIDGE_OFFLINE' }
      if (!bridgeMatchesWorkspace(before, workspace)) {
        return { ok: false, status: null, errorCode: 'BRIDGE_WORKSPACE_MISMATCH' }
      }
      checkWorkspace()
      const result = await operation(client)
      checkWorkspace()
      cached = undefined
      views.clear()
      health = undefined
      return result
    },
    warn(message) {
      warnings.add(message)
    },
    async freshness() {
      const current = await connection()
      checkWorkspace()
      let statuses = { session: EMPTY_SESSION, unipusSession: EMPTY_UNIPUS_SESSION }
      try {
        statuses = sessions()
      } catch {
        warnings.add('无法读取本地同步状态。')
      }
      return buildFreshness(
        workspace,
        statuses.session,
        statuses.unipusSession,
        current,
        options.now?.() ?? new Date(),
        [...warnings]
      )
    }
  }
}

function needsLogin(error: BridgeFailure): boolean {
  return error.status === 403 && error.errorCode === 'CHAOXING_NOT_AUTHENTICATED'
}

function bridgeOffline(error: BridgeFailure): boolean {
  return [
    'BRIDGE_OFFLINE',
    'ENOENT',
    'ECONNREFUSED',
    'BRIDGE_INVALID_DISCOVERY',
    'UNAUTHORIZED'
  ].includes(error.errorCode)
}

function reportBridgeFailure(context: ToolContext, error: BridgeFailure): string {
  const message = needsLogin(error)
    ? LOGIN_REQUIRED
    : error.errorCode === 'BRIDGE_WORKSPACE_MISMATCH'
      ? WORKSPACE_MISMATCH
      : bridgeOffline(error)
        ? OFFLINE_REFRESH
        : `StudyNext 桌面端操作未完成（${error.errorCode}）。`
  context.warn(message)
  return message
}

function referenceTime(dateKey: string | undefined, now: Date): Date {
  return !dateKey || dateKey === formatLocalDateKey(now) ? now : new Date(`${dateKey}T00:00:00`)
}

function taskLabels(data: VisibleSnapshot, task: Task): string[] {
  const course = courseName(data, task.courseId)
  return course
    ? [task.title, course, `${course} ${task.title}`, `${task.title} ${course}`]
    : [task.title]
}

function courseMatches(
  data: VisibleSnapshot,
  id: string | undefined,
  query: string | undefined
): Course[] {
  return byIdOrQuery(data.courses, id, query, (course) => [
    course.name,
    course.teacher,
    course.className
  ])
}

function unmatched<T>(candidates: T[]) {
  return { matched: false, ambiguous: candidates.length > 1, candidates }
}

function matchesTaskScope(task: Task, scope: z.infer<typeof taskScope>, now: Date): boolean {
  switch (scope) {
    case 'all':
      return true
    case 'actionable':
      return isTaskActionable(task)
    case 'overdue':
      return isTaskActionable(task) && dueBucket(task, now) === 'overdue'
    case 'upcoming':
      return (
        isTaskActionable(task) && !isDueAtUnknown(task.dueAt) && dueBucket(task, now) !== 'overdue'
      )
    case 'submitted':
      return task.platformStatusKind === 'submitted'
    case 'reviewed':
      return task.platformStatusKind === 'reviewed'
    case 'archived':
      return isTaskClosedOrArchived(task)
  }
}

function activityInfo(activity: CourseActivityDto) {
  const {
    id,
    courseKey,
    title,
    courseName,
    kind,
    status,
    participation,
    participationLabel,
    requirements,
    startAt,
    endAt,
    completedAt,
    source,
    sourceUrl
  } = activity
  return {
    id,
    courseKey,
    title,
    courseName,
    kind,
    status,
    participation,
    participationLabel,
    requirements,
    startAt,
    endAt,
    completedAt,
    source,
    sourceUrl
  }
}

function isOngoing(activity: CourseActivityDto): boolean {
  return activity.status === 'active' && activity.participation !== 'completed'
}

function activityScanNeedsLogin(
  scans: ReturnType<typeof readActivitySnapshot>['activityScans']
): boolean {
  return scans.some(
    (scan) =>
      scan.status === 'unavailable' && /未登录学习通|登录状态已失效/.test(scan.message ?? '')
  )
}

function reportActivityHealth(context: ToolContext, health: CourseActivityHealthDto): void {
  if (health.hasIncompleteScans) context.warn('部分课程活动尚未成功扫描，请查看活动扫描状态。')
}

function defineTool<A extends object, R extends object>(
  name: string,
  description: string,
  schema: z.ZodType<A>,
  handler: (args: A, context: ToolContext) => R | Promise<R>,
  conditions: Record<string, unknown> = {}
) {
  const { $schema: _schemaVersion, ...jsonSchema } = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-07'
  })
  return {
    definition: { name, description, inputSchema: { ...jsonSchema, ...conditions } },
    async call(input: unknown, makeContext: (demo: boolean) => ToolContext) {
      const args = schema.safeParse(input === undefined ? {} : input)
      if (!args.success) {
        throw new ToolError(
          'INVALID_ARGUMENTS',
          'Invalid tool arguments.',
          args.error.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            code: issue.code,
            ...(issue.code === 'custom' ? { message: issue.message } : {})
          }))
        )
      }
      const context = makeContext('includeDemo' in args.data && args.data.includeDemo === true)
      const result = await handler(args.data, context)
      return { ...result, freshness: await context.freshness() }
    }
  }
}

const tools = [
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
  ),
  defineTool(
    'studynext_list_courses',
    'List courses or materials, or read a course overview with chapters, study points, and cached scores.',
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
        return { matched: true, course, chapters, scoreOverview, materials }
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
  ),
  defineTool(
    'studynext_list_notes',
    'Read Markdown study notes and their links to courses, chapters, tasks, and exams.',
    z.strictObject({
      courseQuery,
      query: text.optional(),
      reviewState: z.enum(['all', 'to_review', 'mastered', 'none']).default('all'),
      includeContent: z.boolean().default(true),
      limit: limit(100, 30),
      includeDemo
    }),
    (args, context) => {
      const data = context.snapshot()
      const notes = data.studyNotes
        .filter(
          (note) =>
            (args.reviewState === 'all' || note.reviewState === args.reviewState) &&
            (!args.courseQuery || noteCourseMatches(data, note, args.courseQuery)) &&
            (!args.query || includesText(args.query, note.title, note.content, ...note.tags))
        )
        .slice(0, args.limit)
        .map((note) => noteInfo(data, note, args.includeContent))
      return { notes }
    }
  ),
  defineTool(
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
  ),
  defineTool(
    'studynext_refresh_data',
    'Refresh either or both platforms, retry a course, refresh activities, or read both platforms’ sync status with scope status.',
    z.strictObject({
      scope: z.enum(['all', 'course', 'activities', 'status']).default('all'),
      courseId: text.optional(),
      courseQuery,
      force: z.boolean().default(false),
      source
    }),
    refreshData
  ),
  defineTool(
    'studynext_download_file',
    'Locate a local material or task attachment, or ask the desktop app to download it.',
    z
      .strictObject({
        kind: z.enum(['material', 'task_attachment']),
        materialId: text.optional(),
        taskId: text.optional(),
        attachmentIndex: z.int().min(0).optional(),
        query: text.optional(),
        waitTimeoutMs: z.int().min(1000).max(120_000).default(45_000)
      })
      .refine(
        ({ kind, materialId, taskId, query }) =>
          kind === 'material' ? materialId || query : taskId || query,
        'Provide materialId or query for a material, or taskId or query for an attachment.'
      ),
    downloadFile,
    {
      anyOf: [
        {
          properties: { kind: { const: 'material' } },
          anyOf: [{ required: ['materialId'] }, { required: ['query'] }]
        },
        {
          properties: { kind: { const: 'task_attachment' } },
          anyOf: [{ required: ['taskId'] }, { required: ['query'] }]
        }
      ]
    }
  )
]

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

async function syncStatus(context: ToolContext) {
  const { session, unipusSession } = context.sessions()
  const freshness = await context.freshness()
  const connection = await context.connection()
  const live = freshness.bridgeWorkspaceMatch && connection.connected ? connection.health : null
  const chaoxing = {
    ...session,
    authState: freshness.authState,
    lastSyncAt: freshness.lastSyncAt,
    lastCompleteSyncAt: freshness.lastCompleteSyncAt,
    lastOutcome: freshness.lastOutcome,
    syncInProgress: live?.syncInProgress ?? false
  }
  return {
    ...chaoxing,
    chaoxing,
    unipus: {
      ...unipusSession,
      ...freshness.unipus,
      syncInProgress: live?.unipus?.syncInProgress ?? false
    }
  }
}

async function refreshData(
  args: {
    scope: 'all' | 'course' | 'activities' | 'status'
    courseId?: string | undefined
    courseQuery?: string | undefined
    force: boolean
    source: SourceFilter
  },
  context: ToolContext
) {
  if (args.scope === 'status') return syncStatus(context)
  const connection = await context.connection()
  if (!connection.connected) {
    context.warn(OFFLINE_REFRESH)
    return { ok: false, bridgeConnected: false, needsLogin: false, message: OFFLINE_REFRESH }
  }
  if (args.scope === 'activities' && args.source === 'unipus') {
    return {
      ok: false,
      bridgeConnected: true,
      needsLogin: false,
      message: '当前仅支持刷新学习通课堂活动。'
    }
  }
  let courseId: string | undefined
  let courseKey: string | undefined
  let platform = args.source
  if (
    args.scope === 'course' ||
    (args.scope === 'activities' && (args.courseId || args.courseQuery))
  ) {
    const candidates = courseMatches(context.snapshot(args.source), args.courseId, args.courseQuery)
    const course = candidates.length === 1 ? candidates[0] : undefined
    if (!course) {
      return {
        ok: false,
        bridgeConnected: true,
        needsLogin: false,
        ...unmatched(candidates.map(courseRef)),
        message: '请指定唯一的课程。'
      }
    }
    courseId = course.id
    platform = course.source === 'unipus' ? 'unipus' : 'chaoxing'
    if (args.scope === 'activities') {
      courseKey = activityCourseFromCourse(course)?.courseKey
      if (!courseKey)
        return {
          ok: false,
          bridgeConnected: true,
          needsLogin: false,
          message: '该课程没有可刷新的学习通活动。'
        }
    }
  }

  if (args.scope === 'activities') {
    const result = await context.live((client) =>
      client.refreshActivities(courseKey ? { courseKey } : {})
    )
    if (!result.ok) return failedRefresh(context, result)
    const { scans, health } = result.data
    const login =
      activityScanNeedsLogin(scans) ||
      connection.health.authState === 'expired' ||
      connection.health.authState === 'logged_out'
    reportActivityHealth(context, health)
    if (login) context.warn(LOGIN_REQUIRED)
    return {
      ok:
        !login &&
        (health.totalScannedCourses === 0 || health.okCourses + health.partialCourses > 0),
      bridgeConnected: true,
      needsLogin: login,
      message: login
        ? LOGIN_REQUIRED
        : health.hasIncompleteScans
          ? '部分课堂活动读取不完整，请查看扫描状态。'
          : '已刷新课堂活动。',
      health
    }
  }
  if (platform === 'unipus') {
    if (courseId) context.warn('U校园按平台刷新，本次会同步全部 U校园课程。')
    const unipus = await refreshUnipus(context, args.force)
    return { ...unipus, unipus }
  }
  const refreshChaoxing = async () => {
    const result = await context.live((client) =>
      client.refreshSync({ force: args.force, ...(courseId ? { courseId } : {}) })
    )
    if (!result.ok) return failedRefresh(context, result)
    const { ok, needsLogin, state, message } = result.data
    if (needsLogin) context.warn(LOGIN_REQUIRED)
    else if (!ok || state === 'partial') context.warn(message || '学习通刷新未完整完成。')
    return {
      ...result.data,
      ok: ok && !needsLogin,
      bridgeConnected: true,
      message: needsLogin ? LOGIN_REQUIRED : message
    }
  }
  if (platform === 'chaoxing') return refreshChaoxing()

  const unipusHealth = connection.health.unipus
  const shouldRefreshUnipus =
    unipusHealth?.authState === 'authenticated' || unipusHealth?.accountBound
  const [chaoxing, unipus] = await Promise.all([
    refreshChaoxing(),
    shouldRefreshUnipus ? refreshUnipus(context, args.force) : null
  ])
  const ok = chaoxing.ok || unipus?.ok === true
  return {
    ...chaoxing,
    ok,
    bridgeConnected: chaoxing.bridgeConnected || unipus?.bridgeConnected === true,
    needsLogin: !ok && (chaoxing.needsLogin || unipus?.needsLogin === true),
    message: !chaoxing.ok && unipus?.ok ? unipus.message : chaoxing.message,
    chaoxing,
    unipus
  }
}

async function refreshUnipus(context: ToolContext, force: boolean) {
  const result = await context.live((client) => client.refreshUnipus({ force }))
  if (!result.ok) return failedRefresh(context, result)
  const { ok, needsLogin, syncState, message } = result.data
  if (needsLogin) context.warn(message || UNIPUS_LOGIN_REQUIRED)
  else if (!ok || syncState === 'partial') context.warn(message || 'U校园刷新未完整完成。')
  return { ...result.data, bridgeConnected: true }
}

function failedRefresh(context: ToolContext, error: BridgeFailure) {
  return {
    ok: false,
    bridgeConnected: !bridgeOffline(error),
    needsLogin: needsLogin(error),
    message: reportBridgeFailure(context, error),
    status: error.status,
    errorCode: error.errorCode
  }
}

interface DownloadArgs {
  kind: 'material' | 'task_attachment'
  materialId?: string | undefined
  taskId?: string | undefined
  attachmentIndex?: number | undefined
  query?: string | undefined
  waitTimeoutMs: number
}

async function downloadFile(args: DownloadArgs, context: ToolContext) {
  const data = context.snapshot()
  if (args.kind === 'material') {
    const materials = data.materials.filter((material) => material.kind !== 'folder')
    const candidates = byIdOrQuery(materials, args.materialId, args.query, (material) => [
      material.name,
      `${courseName(data, material.courseId) ?? ''} ${material.name}`
    ])
    const material = candidates.length === 1 ? candidates[0] : undefined
    if (!material)
      return {
        status: candidates.length ? 'ambiguous' : 'not_found',
        ...unmatched(
          candidates.map((item) => ({
            materialId: item.id,
            filename: item.name,
            courseName: courseName(data, item.courseId)
          }))
        )
      }
    const target = {
      materialId: material.id,
      courseName: courseName(data, material.courseId),
      filename: material.name
    }
    const local = materialLocalFile(data, material)
    if (local) return { status: 'already_local', ...target, ...local }
    const result = await context.live((client) =>
      client.downloadMaterial(material.id, args.waitTimeoutMs)
    )
    return { ...target, ...downloadResult(context, result) }
  }

  const eligible = args.taskId
    ? data.tasks
    : data.tasks.filter((task) => task.attachments.length > 0)
  const attachmentLabels = (task: Task, name: string): string[] => [
    name,
    `${task.title} ${name}`,
    `${courseName(data, task.courseId) ?? ''} ${name}`
  ]
  const tasks = byIdOrQuery(eligible, args.taskId, args.query, (task) => {
    const labels = taskLabels(data, task)
    const index = args.attachmentIndex
    if (index === undefined) {
      return [...labels, ...task.attachments.flatMap(({ name }) => attachmentLabels(task, name))]
    }
    const attachment = task.attachments[index]
    return attachment ? [...labels, ...attachmentLabels(task, attachment.name)] : labels
  })
  const task = tasks.length === 1 ? tasks[0] : undefined
  if (!task)
    return {
      status: tasks.length ? 'ambiguous' : 'not_found',
      ...unmatched(tasks.map((item) => taskRef(data, item)))
    }
  const attachments = task.attachments.map((attachment, attachmentIndex) => ({
    attachmentIndex,
    name: attachment.name
  }))
  let candidates = attachments
  if (args.attachmentIndex !== undefined)
    candidates = attachments.filter((item) => item.attachmentIndex === args.attachmentIndex)
  else if (args.query) {
    const matchingNames = bestMatches(attachments, args.query, ({ name }) =>
      attachmentLabels(task, name)
    )
    if (matchingNames.length > 0) candidates = matchingNames
    else if (args.taskId) candidates = []
  }
  const attachment = candidates.length === 1 ? candidates[0] : undefined
  if (!attachment)
    return {
      status: candidates.length ? 'ambiguous' : 'not_found',
      taskId: task.id,
      ...unmatched(candidates)
    }
  const { attachmentIndex } = attachment
  const target = {
    taskId: task.id,
    attachmentIndex,
    courseName: courseName(data, task.courseId),
    filename: attachment.name
  }
  const local = attachmentLocalFile(data, task, attachmentIndex)
  if (local) return { status: 'already_local', ...target, ...local }
  const result = await context.live((client) =>
    client.downloadTaskAttachment(task.id, attachmentIndex, args.waitTimeoutMs)
  )
  return { ...target, ...downloadResult(context, result) }
}

function downloadResult(
  context: ToolContext,
  result: Awaited<ReturnType<AgentBridgeClient['downloadMaterial']>>
) {
  if (result.ok) {
    const { status, filename, savePath, fileSize } = result.data
    if (
      (status === 'completed' || status === 'already_local') &&
      (!savePath || !isAbsolute(savePath) || readVerifiedLocalFileSize(savePath) === null)
    ) {
      const message = '下载文件已移动或不存在，无法确认本地路径。'
      context.warn(message)
      return { status: 'failed', errorCode: 'LOCAL_FILE_MISSING', message }
    }
    return {
      status,
      filename,
      savePath,
      fileSize,
      ...('downloadId' in result.data ? { downloadId: result.data.downloadId } : {}),
      ...('error' in result.data ? { error: result.data.error } : {})
    }
  }
  if (bridgeOffline(result)) {
    context.warn(OFFLINE_DOWNLOAD)
    return { status: 'bridge_offline', message: OFFLINE_DOWNLOAD }
  }
  return {
    status: 'failed',
    httpStatus: result.status,
    errorCode: result.errorCode,
    message: reportBridgeFailure(context, result)
  }
}

class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly issues?: unknown
  ) {
    super(message)
  }
}

export const toolDefinitions = tools.map(({ definition }) => definition)

// Keep the existing tools/list contract while accepting the platform-neutral names.
const toolAliases = new Map<string, { name: string; args: Record<string, unknown> }>([
  ['studynext_get_today_brief', { name: 'studynext_get_briefing', args: {} }],
  ['studynext_list_exams', { name: 'studynext_list_exams_and_notices', args: { type: 'exams' } }],
  [
    'studynext_list_notices',
    { name: 'studynext_list_exams_and_notices', args: { type: 'notices' } }
  ],
  ['studynext_list_materials', { name: 'studynext_list_courses', args: { type: 'materials' } }],
  ['studynext_get_course_overview', { name: 'studynext_list_courses', args: { type: 'overview' } }],
  ['studynext_get_sync_status', { name: 'studynext_refresh_data', args: { scope: 'status' } }]
])

export function createToolRegistry(options: ToolOptions) {
  return {
    definitions: toolDefinitions,
    async call(
      name: string,
      input?: unknown,
      signal?: AbortSignal
    ): Promise<{ result: unknown; isError: boolean }> {
      const alias = toolAliases.get(name)
      const tool = tools.find(({ definition }) => definition.name === (alias?.name ?? name))
      const args =
        alias &&
        (input === undefined ||
          (input !== null && typeof input === 'object' && !Array.isArray(input)))
          ? { ...input, ...alias.args }
          : input
      let context: ToolContext | undefined
      try {
        if (!tool) throw new ToolError('UNKNOWN_TOOL', 'Unknown tool.')
        const result = await tool.call(
          args,
          (demo) => (context = createContext(options, demo, signal))
        )
        return { result: sanitizeAgentResult(result), isError: false }
      } catch (error) {
        const details =
          error instanceof ToolError
            ? {
                code: error.code,
                message: error.message,
                ...(error.issues ? { issues: error.issues } : {})
              }
            : error instanceof WorkspaceReadError || error instanceof WorkspaceResolutionError
              ? { code: 'WORKSPACE_UNAVAILABLE', message: error.message }
              : { code: 'TOOL_FAILED', message: '无法读取或刷新当前 StudyNext 工作区，请重试。' }
        let freshness: Freshness | undefined
        try {
          freshness = await (context ?? createContext(options, false, signal)).freshness()
        } catch {
          // A missing, corrupt, or changing workspace must still yield a structured error.
        }
        if (!freshness) {
          let workspace: ResolvedWorkspace
          try {
            workspace = resolveWorkspace(options.dataDir)
          } catch {
            workspace = {
              dataDir: options.dataDir,
              dbPath: '',
              workspaceId: 'unknown',
              workspaceMode: 'local',
              displayName: null,
              school: null,
              exists: false
            }
          }
          freshness = buildFreshness(
            workspace,
            EMPTY_SESSION,
            EMPTY_UNIPUS_SESSION,
            { connected: false, reason: 'WORKSPACE_UNAVAILABLE' },
            options.now?.() ?? new Date(),
            ['当前工作区状态无法确认。']
          )
        }
        return { result: sanitizeAgentResult({ error: details, freshness }), isError: true }
      }
    }
  }
}

export type ToolRegistry = ReturnType<typeof createToolRegistry>
