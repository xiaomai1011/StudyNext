import { extname, isAbsolute } from 'node:path'
import { findUniqueCourseByName } from '@shared/course-context'
import { normalizeExamScore } from '@shared/today-schedule'
import { getTaskStatusView } from '@shared/task-state'
import { formatTaskRowDueCaption } from '@shared/task-workflow'
import type {
  AppNotice,
  Chapter,
  ChapterResource,
  Course,
  CourseScoreOverviewDto,
  DataSource,
  Exam,
  Material,
  PlatformId,
  PortalDownload,
  StudyNote,
  Task
} from '@shared/types'
import { OBJECT_ID_PATTERN } from '../main/integrations/chaoxing/cookie-api/http'
import { readVerifiedLocalFileSize } from '../main/materials/local-files'
import type { WorkspaceSnapshot } from './reader'
import { normalizeTaskDueAt } from './sanitize'

export function groupBy<T, K>(records: readonly T[], keyOf: (record: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>()
  for (const record of records) {
    const key = keyOf(record)
    const group = groups.get(key)
    if (group) group.push(record)
    else groups.set(key, [record])
  }
  return groups
}

export function includesText(query: string, ...values: Array<string | null | undefined>): boolean {
  const needle = query.toLowerCase()
  return values.some((value) => value?.toLowerCase().includes(needle))
}

export function matchesCourse(course: Course, query: string): boolean {
  return includesText(query, course.name, course.teacher, course.className)
}

/** Collect all equally ranked matches, with exact labels ahead of substring matches. */
export function bestMatches<T>(
  records: readonly T[],
  query: string | undefined,
  labels: (record: T) => Array<string | null | undefined>
): T[] {
  if (!query) return []
  const needle = query.toLowerCase()
  const exact: T[] = []
  const partial: T[] = []
  for (const record of records) {
    const values = labels(record)
    if (values.some((value) => value?.trim().toLowerCase() === needle)) exact.push(record)
    else if (includesText(needle, ...values)) partial.push(record)
  }
  return exact.length > 0 ? exact : partial
}

export function byIdOrQuery<T extends { id: string }>(
  records: readonly T[],
  id: string | undefined,
  query: string | undefined,
  labels: (record: T) => Array<string | null | undefined>
): T[] {
  return id === undefined
    ? bestMatches(records, query, labels)
    : records.filter((item) => item.id === id)
}

export type SourceFilter = 'all' | PlatformId

function matchesSource(source: DataSource, filter: SourceFilter, includeDemo = false): boolean {
  return filter === 'all' ? includeDemo || source !== 'demo' : source === filter
}

function noticeSource(notice: AppNotice): DataSource {
  return notice.isDemo ? 'demo' : (notice.source ?? 'manual')
}

export function visibleSnapshot(
  snapshot: WorkspaceSnapshot,
  includeDemo: boolean,
  source: SourceFilter = 'all'
) {
  const allowed = (value: DataSource) =>
    value !== 'jwxt' || snapshot.settings.jwxtAllowAgentAcademicRead === true
  const visible = (record: { source: DataSource }): boolean =>
    allowed(record.source) && matchesSource(record.source, source, includeDemo)
  const hiddenCourses = new Set(
    snapshot.courses
      .filter(
        (course) =>
          !allowed(course.source) ||
          (course.source === 'demo' && !matchesSource('demo', source, includeDemo))
      )
      .map(({ id }) => id)
  )
  const visibleCourseId = (id: string | null): boolean => id === null || !hiddenCourses.has(id)
  const courses = snapshot.courses.filter(visible)
  const courseById = new Map(
    snapshot.courses
      .filter((course) => visibleCourseId(course.id))
      .map((course) => [course.id, course])
  )
  const chapters = snapshot.chapters.filter(
    (chapter) => visible(chapter) && visibleCourseId(chapter.courseId)
  )
  const tasks = snapshot.tasks.filter((task) => visible(task) && visibleCourseId(task.courseId))
  const exams = snapshot.exams.filter(visible)
  const materials = snapshot.materials.filter(
    (material) => visible(material) && visibleCourseId(material.courseId)
  )
  const chapterById = new Map(chapters.map((chapter) => [chapter.id, chapter]))
  const taskById = new Map(tasks.map((task) => [task.id, task]))
  const examById = new Map(exams.map((exam) => [exam.id, exam]))
  const materialById = new Map(materials.map((material) => [material.id, material]))
  const indexById = <T extends { id: string }>(records: readonly T[]): Map<string, T> =>
    new Map(records.map((record) => [record.id, record]))
  const noteLinks: NoteCourseLinks = {
    courseById,
    chapterById: indexById(snapshot.chapters),
    taskById: indexById(snapshot.tasks),
    materialById: indexById(snapshot.materials),
    examById: indexById(snapshot.exams)
  }
  const hidden = (
    id: string | null | undefined,
    records: ReadonlyMap<string, { source: DataSource; courseId?: string | null }>
  ) => {
    const record = id ? records.get(id) : undefined
    return (
      !!record &&
      (!allowed(record.source) ||
        !matchesSource(record.source, 'all', includeDemo) ||
        !visibleCourseId(record.courseId ?? null))
    )
  }
  const studyNotes = snapshot.studyNotes.filter((note) => {
    if (
      !matchesSource(note.source, 'all', includeDemo) ||
      !visibleCourseId(note.courseId) ||
      hidden(note.chapterId, noteLinks.chapterById) ||
      hidden(note.taskId, noteLinks.taskById) ||
      hidden(note.examId, noteLinks.examById) ||
      hidden(note.materialId, noteLinks.materialById)
    )
      return false
    return source === 'all' || noteCourse(noteLinks, note)?.source === source
  })
  return {
    ...snapshot,
    courses,
    chapters,
    tasks,
    exams,
    materials,
    studyNotes,
    studyPoints: snapshot.studyPoints.filter(
      (point) =>
        visible(point) &&
        visibleCourseId(point.courseId) &&
        !hidden(point.chapterId, noteLinks.chapterById)
    ),
    notices: snapshot.notices.filter((notice) => visible({ source: noticeSource(notice) })),
    activities: snapshot.activities.filter(visible),
    courseById,
    chapterById,
    taskById,
    examById,
    materialById,
    materialLocalById: new Map(
      snapshot.materialLocalFiles.map((record) => [record.materialId, record])
    ),
    attachmentDownloads: groupBy(
      snapshot.downloads.filter((item) => item.state === 'completed' && item.attachmentTaskId),
      (item) => item.attachmentTaskId
    ),
    chapterResourceDownloads: groupBy(
      snapshot.downloads.filter(
        (item) =>
          item.state === 'completed' &&
          !item.materialId &&
          item.attachmentTaskId == null &&
          item.attachmentObjectId
      ),
      (item) => item.attachmentObjectId
    ),
    materialDownloads: groupBy(
      snapshot.downloads.filter((item) => item.state === 'completed' && item.materialId),
      (item) => item.materialId
    )
  }
}

export type VisibleSnapshot = ReturnType<typeof visibleSnapshot>

export function courseName(data: VisibleSnapshot, id: string | null): string | null {
  return data.courseById.get(id ?? '')?.name ?? null
}

function localFile(savePath: string | undefined, filename: string) {
  if (!savePath || !isAbsolute(savePath)) return null
  const fileSize = readVerifiedLocalFileSize(savePath)
  return fileSize === null ? null : { filename, savePath, fileSize }
}

export function chapterResourceLocalFile(data: VisibleSnapshot, objectId: string | null) {
  if (!objectId || !OBJECT_ID_PATTERN.test(objectId)) return null
  for (const download of data.chapterResourceDownloads.get(objectId) ?? []) {
    const verified = localFile(download.savePath, download.filename)
    if (verified && verified.fileSize > 0) return verified
  }
  return null
}

export function chapterResourceDownloadMeta(resource: ChapterResource) {
  const validObjectId = !!resource.objectId && OBJECT_ID_PATTERN.test(resource.objectId)
  const expectedExt = (extname(resource.name.trim()) || resource.type || '')
    .replace(/^\./, '')
    .toLowerCase()
  let directUrlUsable = false
  let urlMismatchNote: string | undefined
  if (resource.url) {
    try {
      const url = new URL(resource.url)
      const origin =
        /(?:^|\.)chaoxing\.com$/i.test(url.hostname) &&
        url.pathname.toLowerCase().startsWith('/star3/origin/')
      const rawExt = extname(url.pathname).slice(1).toLowerCase()
      const mismatch = !!(expectedExt && rawExt && expectedExt !== rawExt)
      directUrlUsable =
        (url.protocol === 'https:' || url.protocol === 'http:') &&
        !url.username &&
        !url.password &&
        !mismatch &&
        (!origin || /^(png|jpe?g|gif|webp|bmp|avif|ico)$/.test(expectedExt))
      if (mismatch) {
        urlMismatchNote =
          rawExt === 'pdf'
            ? 'raw_src_is_preview_pdf_use_objectId_download'
            : 'raw_src_extension_mismatch_use_objectId_download'
      }
    } catch {
      // Malformed URLs are never marked usable for direct download.
    }
  }
  return {
    downloadable: validObjectId || directUrlUsable,
    requiresBridge: validObjectId,
    directUrlUsable,
    ...(urlMismatchNote ? { urlMismatchNote } : {})
  }
}

export function materialLocalFile(data: VisibleSnapshot, material: Material) {
  const indexed = data.materialLocalById.get(material.id)
  if (indexed?.courseId === material.courseId) {
    const verified = localFile(indexed.savePath, indexed.filename)
    if (verified) return verified
  }
  for (const download of data.materialDownloads.get(material.id) ?? []) {
    const verified = localFile(download.savePath, download.filename)
    if (verified) return verified
  }
  return null
}

function matchesAttachment(download: PortalDownload, task: Task, index: number): boolean {
  const attachment = task.attachments[index]
  if (!attachment) return false
  if (attachment.objectId && download.attachmentObjectId) {
    return attachment.objectId === download.attachmentObjectId
  }
  if (download.attachmentIndex !== null && download.attachmentIndex !== undefined) {
    return download.attachmentIndex === index
  }
  return (
    attachment.name === download.attachmentFileName &&
    task.attachments.filter((item) => item.name === attachment.name).length === 1
  )
}

export function attachmentLocalFile(data: VisibleSnapshot, task: Task, index: number) {
  for (const download of data.attachmentDownloads.get(task.id) ?? []) {
    if (!matchesAttachment(download, task, index)) continue
    const verified = localFile(download.savePath, download.filename)
    if (verified) return verified
  }
  return null
}

export function courseRef(course: Course) {
  return {
    id: course.id,
    name: course.name,
    teacher: course.teacher,
    className: course.className ?? null,
    semester: course.semester,
    source: course.source,
    sourceUrl: course.sourceUrl
  }
}

export function taskRef(data: VisibleSnapshot, task: Task) {
  return {
    id: task.id,
    title: task.title,
    courseId: task.courseId,
    courseName: courseName(data, task.courseId),
    source: task.source
  }
}

export function taskInfo(data: VisibleSnapshot, task: Task, now: Date) {
  const {
    kind,
    priority,
    status,
    platformStatus,
    platformStatusKind,
    submittedAt,
    score,
    fullScore,
    teacherFeedback,
    sourceUrl
  } = task
  return {
    ...taskRef(data, task),
    kind,
    priority,
    status,
    platformStatus,
    platformStatusKind,
    ...normalizeTaskDueAt(task.dueAt),
    remainingLabel: formatTaskRowDueCaption(task, getTaskStatusView(task, now), now),
    submissionClosed: task.submissionClosed === true,
    archivedAt: task.archivedAt ?? null,
    submittedAt,
    score,
    fullScore,
    teacherFeedback,
    promptSummary: task.promptSummary ?? null,
    attachments: task.attachments.map(({ name, size, objectId }, attachmentIndex) => ({
      attachmentIndex,
      name,
      size,
      objectId,
      localPath: attachmentLocalFile(data, task, attachmentIndex)?.savePath ?? null
    })),
    hasLocalDraft: data.homeworkDraftByTaskId.has(task.id),
    sourceUrl
  }
}

export function materialInfo(data: VisibleSnapshot, material: Material) {
  const { id, courseId, name, kind, fileType, size, source, url, sourceUrl, updatedAt } = material
  return {
    id,
    courseId,
    courseName: courseName(data, courseId),
    name,
    kind,
    fileType,
    size,
    folderPath: material.folderPath ?? null,
    localPath: materialLocalFile(data, material)?.savePath ?? null,
    source,
    url,
    sourceUrl,
    updatedAt
  }
}

export function examInfo(exam: Exam) {
  const {
    id,
    title,
    courseName,
    startAt,
    endAt,
    durationMinutes,
    examStatus,
    answerStatus,
    mode,
    source,
    sourceUrl
  } = exam
  return {
    id,
    title,
    courseName,
    startAt,
    endAt,
    durationMinutes,
    examStatus,
    answerStatus,
    score: normalizeExamScore(exam.score),
    mode,
    source,
    sourceUrl
  }
}

export function noticeInfo(notice: AppNotice) {
  const { id, title, body, category, publishedAt } = notice
  return {
    id,
    title,
    body,
    category,
    sender: notice.sender ?? null,
    courseName: notice.courseName ?? null,
    publishedAt,
    read: notice.read ?? null,
    source: noticeSource(notice),
    url: notice.url ?? null
  }
}

interface NoteCourseLinks {
  courseById: ReadonlyMap<string, Course>
  chapterById: ReadonlyMap<string, Chapter>
  taskById: ReadonlyMap<string, Task>
  materialById: ReadonlyMap<string, Material>
  examById: ReadonlyMap<string, Exam>
}

function noteCourse(data: NoteCourseLinks, note: StudyNote): Course | undefined {
  const id =
    note.courseId ??
    data.chapterById.get(note.chapterId ?? '')?.courseId ??
    data.taskById.get(note.taskId ?? '')?.courseId ??
    data.materialById.get(note.materialId ?? '')?.courseId
  if (id) return data.courseById.get(id)
  const exam = data.examById.get(note.examId ?? '')
  return exam
    ? (sameSourceCourseByName([...data.courseById.values()], exam.source, exam.courseName) ??
        undefined)
    : undefined
}

export function noteCourseMatches(data: VisibleSnapshot, note: StudyNote, query: string): boolean {
  const course = noteCourse(data, note)
  return course
    ? matchesCourse(course, query)
    : includesText(query, data.examById.get(note.examId ?? '')?.courseName)
}

export function noteInfo(data: VisibleSnapshot, note: StudyNote, includeContent: boolean) {
  const { id, title, kind, tags, reviewState, pinned, source, updatedAt, agentManaged } = note
  const exam = data.examById.get(note.examId ?? '')
  const course = noteCourse(data, note)
  return {
    id,
    title,
    kind,
    tags,
    reviewState,
    pinned,
    source,
    agentManaged,
    revision: note.revision ?? 1,
    updatedAt,
    courseName: course?.name ?? exam?.courseName ?? null,
    ...(course ? { courseSource: course.source } : {}),
    chapterTitle: data.chapterById.get(note.chapterId ?? '')?.title ?? null,
    taskTitle: data.taskById.get(note.taskId ?? '')?.title ?? null,
    examTitle: exam?.title ?? null,
    ...(includeContent ? { content: note.content } : {})
  }
}

export function sameSourceCourseByName(
  courses: readonly Course[],
  source: DataSource,
  name: string | null | undefined
): Course | null {
  return findUniqueCourseByName(
    courses.filter((course) => course.source === source),
    name
  )
}

export function scoreInfo(overview: CourseScoreOverviewDto | undefined, source: DataSource) {
  if (!overview) return null
  const {
    courseKey,
    availability,
    checkedAt,
    scoreHidden,
    overallScore,
    maxScore,
    progressPercent,
    studySummary
  } = overview
  return {
    source,
    courseKey,
    availability,
    checkedAt,
    scoreHidden: scoreHidden === true,
    overallScore: scoreHidden ? null : overallScore,
    maxScore,
    progressPercent,
    weights: Array.isArray(overview.weights)
      ? overview.weights
          .filter(Boolean)
          .map(
            ({
              key,
              label,
              weightPercent,
              earnedScore,
              fullScore,
              originScore,
              progressPercent,
              detail
            }) => ({
              key,
              label,
              weightPercent,
              earnedScore: scoreHidden ? null : earnedScore,
              fullScore,
              ...(originScore !== undefined
                ? { originScore: scoreHidden ? null : originScore }
                : {}),
              ...(progressPercent !== undefined ? { progressPercent } : {}),
              detail
            })
          )
      : [],
    studySummary: studySummary
      ? {
          attendanceCount: studySummary.attendanceCount,
          absenceCount: studySummary.absenceCount,
          totalSignCount: studySummary.totalSignCount,
          attendanceRate: studySummary.attendanceRate,
          homeworkDone: studySummary.homeworkDone,
          homeworkTotal: studySummary.homeworkTotal,
          homeworkAvgScore: studySummary.homeworkAvgScore,
          jobDone: studySummary.jobDone,
          jobTotal: studySummary.jobTotal,
          jobRank: studySummary.jobRank,
          studentCount: studySummary.studentCount
        }
      : null,
    warnings: Array.isArray(overview.warnings)
      ? overview.warnings.filter((warning) => typeof warning === 'string')
      : []
  }
}
