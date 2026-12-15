import { isDueAtUnknown, isPlatformTaskDone } from '@shared/domain'
import { resolveNoticeCourseName } from '@shared/notice-course'
import type { StudyNextStore } from '../../../storage/store'
import type { ChaoxingPullResult } from '../adapter'
import { resolveObservedAttachments, resolveObservedField } from '../field-semantics'
import { resolveTaskIdentityConflicts } from '../identity'

/** 一次同步的最终计数；与逐切片落库后的累计值保持一致。 */
interface PersistCounts {
  courses: number
  tasks: number
  exams: number
  chapters: number
  notices: number
  materials: number
  observedTaskExternalIds: string[]
}

/**
 * 同步中途已经落库的切片记录。最终事务据此跳过重复写入，同时保证
 * `synced*` 计数与 `lastCompleteSyncAt` 等提交语义和一次性提交完全一致。
 */
export interface StreamedPersistState {
  courseIdMap: Map<string, string>
  courses: boolean
  schedule: boolean
  exams: boolean
  notices: boolean
  taskCourses: Set<string>
  chapterCourses: Set<string>
  materialCourses: Set<string>
  chunksPersisted: number
  taskCount: number
  examCount: number
  chapterCount: number
  noticeCount: number
  materialCount: number
  observedTaskExternalIds: string[]
  /** 逐切片身份冲突解析产生的警告；最终提交仍要写进同步详情。 */
  warnings: string[]
}

/** 一个切片成功写库后需要补记的簿记信息。 */
/**
 * 最终提交：把本次 pull 的完整结果写入数据库。`streamed` 非空说明同步过程中
 * 已经逐切片落库过，这里只补写未流式（或流式失败）的切片，并用同样的规则
 * 重算计数，保证状态回执与一次性提交完全等价。
 */
export function persistResult(
  store: StudyNextStore,
  result: ChaoxingPullResult,
  streamed: StreamedPersistState | null = null
): PersistCounts {
  for (const warning of streamed?.warnings ?? []) {
    if (!result.warnings.includes(warning)) result.warnings.push(warning)
  }
  const courseIdMap = new Map<string, string>()
  const courses = result.courses.length
  // 课程切片只写课程本体；课表切片缺失时需要再补一次（连同课表一起写入）。
  const needsCourseWrite = !streamed?.courses || (Boolean(result.schedule) && !streamed.schedule)
  if (needsCourseWrite) {
    persistCoursesList(store, result.courses, result.schedule, courseIdMap)
  } else {
    for (const bundle of result.courses) {
      const existing = store.findCourseByExternalId('chaoxing', bundle.externalId)
      if (existing) courseIdMap.set(bundle.externalId, existing.id)
    }
  }

  let tasks = 0
  let observedTaskExternalIds: string[] = []
  if (streamed) {
    const remainingTasks = result.tasks.filter(
      (task) => !streamed.taskCourses.has(task.courseExternalId)
    )
    const persisted = persistTaskList(
      store,
      remainingTasks,
      result.checkedAt,
      courseIdMap,
      result.warnings
    )
    tasks = streamed.taskCount + persisted.count
    observedTaskExternalIds = [
      ...streamed.observedTaskExternalIds,
      ...persisted.observedTaskExternalIds
    ]
  } else {
    const persisted = persistTaskList(
      store,
      result.tasks,
      result.checkedAt,
      courseIdMap,
      result.warnings
    )
    tasks = persisted.count
    observedTaskExternalIds = persisted.observedTaskExternalIds
  }

  const exams = streamed?.exams ? streamed.examCount : persistExamsList(store, result.exams ?? [])

  let chapters = 0
  if (streamed) {
    const remainingChapters = (result.chapters ?? []).filter(
      (bundle) => !streamed.chapterCourses.has(bundle.courseExternalId)
    )
    chapters = streamed.chapterCount + persistChaptersList(store, remainingChapters, courseIdMap)
  } else {
    chapters = persistChaptersList(store, result.chapters ?? [], courseIdMap)
  }

  const notices = Math.max(
    streamed?.notices
      ? streamed.noticeCount
      : persistNoticesList(
          store,
          result.notices ?? [],
          result.courses.map((course) => course.name)
        ),
    store.listNotices().length
  )

  let materialUpserts = 0
  if (streamed) {
    const remainingMaterials = (result.materials ?? []).filter(
      (group) => !streamed.materialCourses.has(group.courseExternalId)
    )
    materialUpserts =
      streamed.materialCount + persistMaterialsList(store, remainingMaterials, courseIdMap)
  } else {
    materialUpserts = persistMaterialsList(store, result.materials ?? [], courseIdMap)
  }
  const materials = Math.max(materialUpserts, store.listMaterials().length)

  return {
    courses,
    tasks,
    exams,
    chapters,
    notices,
    materials,
    observedTaskExternalIds
  }
}

/** 课程列表落库（可选写入课表）。增量切片与最终提交共用，避免两套逻辑漂移。 */
export function persistCoursesList(
  store: StudyNextStore,
  courses: ChaoxingPullResult['courses'],
  schedule: ChaoxingPullResult['schedule'],
  courseIdMap: Map<string, string>
): number {
  if (courses.length > 0) {
    // 真实数据到达后移除演示种子，避免“同步成功但界面仍显示演示课程”。
    store.clearDemoData()
  }
  let persisted = 0
  for (const bundle of courses) {
    const { course } = store.upsertProviderCourse(
      {
        externalId: bundle.externalId,
        name: bundle.name,
        teacher: bundle.teacher,
        sourceUrl: bundle.sourceUrl,
        clazzId: bundle.clazzId,
        ...(bundle.className ? { className: bundle.className } : {}),
        ...(schedule
          ? {
              schedule: bundle.schedule,
              semesterStart: schedule.semesterStart,
              maxWeek: schedule.maxWeek,
              scheduleComplete: !schedule.incomplete
            }
          : {})
      },
      'chaoxing'
    )
    courseIdMap.set(bundle.externalId, course.id)
    persisted += 1
  }
  if (schedule && persisted > 0) store.reapplyJwxtScheduleMerge()
  return persisted
}

/** 作业列表落库（DATA-012 三态 + 身份冲突解析）。切片与最终提交共用。 */
export function persistTaskList(
  store: StudyNextStore,
  tasks: ChaoxingPullResult['tasks'],
  checkedAt: string,
  courseIdMap: Map<string, string>,
  warnings: string[]
): { count: number; observedTaskExternalIds: string[] } {
  const reminderOffsets = store.getSettings().defaultReminderOffsets
  // 同一作业可能在列表页出现多次（桌面/移动两套 DOM）。这里按 externalId 去重，
  // 但同一教学班内“无平台 ID 的同名作业”会得到相同 externalId：此时必须按页面
  // 稳定参数区分并显式报告冲突，不能由 Map 静默保留最后一条。
  const resolved = resolveTaskIdentityConflicts(tasks, (baseId) => {
    return store
      .listTasks()
      .filter(
        (task) =>
          task.source === 'chaoxing' &&
          typeof task.externalId === 'string' &&
          (task.externalId === baseId || task.externalId.startsWith(`${baseId}:`))
      )
      .map((task) => ({
        externalId: task.externalId as string,
        sourceUrl: task.sourceUrl,
        ...(task.platformStatus ? { platformStatus: task.platformStatus } : {})
      }))
  })
  for (const warning of resolved.warnings) {
    if (!warnings.includes(warning)) warnings.push(warning)
  }
  const uniqueTasks = resolved.records
  const observedTaskExternalIds: string[] = []
  let count = 0
  for (const record of uniqueTasks) {
    observedTaskExternalIds.push(record.externalId)
    const existing = store.findTaskByExternalId('chaoxing', record.externalId)
    const detailRead = record.detailRead !== false
    const keepExistingDueAt =
      (!detailRead || isDueAtUnknown(record.dueAt)) && existing && !isDueAtUnknown(existing.dueAt)
        ? existing.dueAt
        : record.dueAt
    // DATA-012：按“未读取 / 读到有效值 / 平台明确为空”三态决定是否覆盖旧值。
    // 没有 fieldStates 的旧夹具只能按“实际有值才视为已读取”保守处理；
    // detailRead 不能单独证明所有字段都已可靠读取（CP3-04）。
    const states = record.fieldStates ?? {
      score: record.score !== null ? ('present' as const) : ('unread' as const),
      fullScore: record.fullScore !== null ? ('present' as const) : ('unread' as const),
      teacherFeedback:
        record.teacherFeedback !== null && record.teacherFeedback.trim().length > 0
          ? ('present' as const)
          : ('unread' as const),
      submittedAt: record.submittedAt !== null ? ('present' as const) : ('unread' as const),
      deadline: !isDueAtUnknown(record.dueAt) ? ('present' as const) : ('unread' as const),
      attachments: record.attachments.length > 0 ? ('present' as const) : ('unread' as const)
    }
    const score = resolveObservedField(
      { state: states.score, value: record.score },
      existing?.score
    )
    const fullScore = resolveObservedField(
      { state: states.fullScore, value: record.fullScore },
      existing?.fullScore
    )
    const teacherFeedback = resolveObservedField(
      { state: states.teacherFeedback, value: record.teacherFeedback },
      existing?.teacherFeedback
    )
    const promptSummary = record.promptSummary
    const canUpdatePrompt =
      typeof promptSummary === 'string' &&
      (record.fieldStates?.promptSummary ?? 'present') === 'present'
    const submittedAt = resolveObservedField(
      { state: states.submittedAt, value: record.submittedAt },
      existing?.submittedAt
    )
    const attachments = resolveObservedAttachments(
      { state: states.attachments, value: record.attachments },
      existing?.attachments
    )
    store.upsertImportedTask(
      {
        title: record.title,
        description:
          (!detailRead || record.description.trim().length === 0) && existing !== null
            ? existing.description
            : record.description,
        courseId: courseIdMap.get(record.courseExternalId) ?? null,
        priority: 'medium',
        kind: 'homework',
        status: isPlatformTaskDone(record.platformStatusKind) ? 'done' : 'todo',
        dueAt: keepExistingDueAt,
        reminderOffsets,
        sourceUrl: record.sourceUrl ?? existing?.sourceUrl ?? null
      },
      {
        externalId: record.externalId,
        source: 'chaoxing',
        sourceUpdatedAt: checkedAt,
        platformStatus: record.platformStatus,
        platformStatusKind: record.platformStatusKind,
        ...(record.submissionClosed !== undefined
          ? { submissionClosed: record.submissionClosed }
          : {}),
        ...(submittedAt !== undefined ? { submittedAt } : {}),
        ...(score !== undefined ? { score } : {}),
        ...(fullScore !== undefined ? { fullScore } : {}),
        ...(teacherFeedback !== undefined ? { teacherFeedback } : {}),
        ...(canUpdatePrompt ? { promptSummary } : {}),
        ...(attachments !== undefined ? { attachments } : {})
      }
    )
    count += 1
  }
  return { count, observedTaskExternalIds }
}

export function persistMaterialsList(
  store: StudyNextStore,
  groups: NonNullable<ChaoxingPullResult['materials']>,
  courseIdMap: Map<string, string>
): number {
  let count = 0
  for (const group of groups) {
    const courseId = courseIdMap.get(group.courseExternalId)
    if (!courseId) continue
    if (group.incomplete === true) {
      // 本次资料页读取不完整（分页被截断/某页失败）：绝不能用更小的集合
      // 覆盖一份更完整的本地列表，否则一次瞬时失败会“删掉”用户资料。
      const existingCount = store
        .listMaterials()
        .filter((item) => item.courseId === courseId).length
      if (existingCount > group.items.length) continue
    }
    count += store.replaceProviderMaterials(courseId, group.items, 'chaoxing')
  }
  return count
}

export function persistNoticesList(
  store: StudyNextStore,
  notices: NonNullable<ChaoxingPullResult['notices']>,
  courseNames: readonly string[]
): number {
  const knownCourseNames = Array.from(
    new Set([...courseNames, ...store.listCourses().map((course) => course.name)])
  )
  let count = 0
  for (const notice of notices) {
    const courseName = resolveNoticeCourseName({
      title: notice.title,
      body: notice.body,
      sender: notice.sender,
      currentCourseName: notice.courseName,
      knownCourseNames
    })
    store.upsertProviderNotice(
      {
        ...notice,
        courseName,
        category: courseName ? 'course' : notice.category === 'system' ? 'system' : 'notice'
      },
      'chaoxing'
    )
    count += 1
  }
  return count
}

export function persistChaptersList(
  store: StudyNextStore,
  bundles: NonNullable<ChaoxingPullResult['chapters']>,
  courseIdMap: Map<string, string>
): number {
  let chapters = 0
  for (const bundle of bundles) {
    const courseId = courseIdMap.get(bundle.courseExternalId)
    if (!courseId) continue
    // 不在这里物理删除 study_points。total 为 0 可能是“明确无任务点”，
    // 也可能是页面未完整加载；无法可靠区分时必须保留已有学习点和本地状态。
    const existingChapters = store.listChapters().filter((item) => item.courseId === courseId)

    for (const chapter of bundle.chapters) {
      const existingChapter = existingChapters.find(
        (item) => item.externalId === chapter.externalId
      )
      // 全量同步不扫描章节附件；已有附件在本次结果为空时保留，避免被覆盖丢失。
      const sections = chapter.contentSections.map((section) => {
        const existingSection = existingChapter?.sections.find(
          (item) => item.number === section.number
        )
        return {
          ...section,
          resources:
            section.resources.length > 0 ? section.resources : (existingSection?.resources ?? [])
        }
      })

      const { chapter: stored } = store.upsertSnapshotChapter(
        {
          courseId,
          externalId: chapter.externalId,
          title: chapter.title,
          sortOrder: chapter.sortOrder,
          progress: chapter.progress,
          sourceUrl: bundle.sourceUrl,
          sections
        },
        'chaoxing'
      )
      for (const section of chapter.sections) {
        store.upsertSnapshotPoint(
          {
            chapterId: stored.id,
            courseId,
            externalId: section.externalId,
            title: section.title,
            kind: section.kind,
            completed: section.completed,
            durationMinutes: null,
            sortOrder: section.sortOrder
          },
          'chaoxing'
        )
      }
      chapters += 1
    }
  }
  return chapters
}

export function persistExamsList(
  store: StudyNextStore,
  exams: NonNullable<ChaoxingPullResult['exams']>
): number {
  let count = 0
  for (const record of exams) {
    store.upsertProviderExam(
      {
        externalId: record.externalId,
        title: record.title,
        courseName: record.courseName,
        startAt: record.startAt,
        endAt: record.endAt,
        durationMinutes: record.durationMinutes,
        examStatus: record.examStatus,
        answerStatus: record.answerStatus,
        score: record.score,
        mode: record.mode,
        sourceUrl: record.sourceUrl
      },
      'chaoxing'
    )
    count += 1
  }
  return count
}
