import type { SyncProgressEvent } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { UnipusClient } from './client'
import { preferredUnipusCoursewareBaseUrl } from './course-routes'
import {
  parseUnipusChapters,
  parseUnipusContentChapters,
  parseUnipusContinueStudy,
  parseUnipusCourses,
  parseUnipusExams,
  parseUnipusHomework,
  parseUnipusMaterials,
  parseUnipusNotices,
  parseUnipusPage,
  parseUnipusScoreOverview,
  unipusPageItemId
} from './parsers'
import type {
  UnipusAuthContext,
  UnipusCourseData,
  UnipusHomeworkPage,
  UnipusSyncData
} from './types'

const PAGE_SIZE = 50
const MAX_PAGES = 50

export function isUnipusAuthExpired(error: unknown): boolean {
  return error instanceof UserFacingError && error.code === 'UNIPUS_AUTH_EXPIRED'
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        )
      : item
  )
}

async function readPages(
  signal: AbortSignal,
  kind: 'homework' | 'notices',
  readPage: (pageNum: number, pageSize: number) => Promise<unknown>
): Promise<{ items: unknown[]; incomplete: boolean }> {
  const items: unknown[] = []
  const seen = new Set<string>()
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    signal.throwIfAborted()
    try {
      const result = parseUnipusPage(await readPage(page, PAGE_SIZE), kind)
      const previousCount = seen.size
      for (const item of result.items) {
        const id = unipusPageItemId(item, kind)
        const key = id === null ? `json:${canonicalJson(item)}` : `id:${id}`
        if (seen.has(key)) continue
        seen.add(key)
        items.push(item)
      }
      if (result.total !== null && seen.size >= result.total) {
        return { items, incomplete: false }
      }
      if (result.items.length > 0 && seen.size === previousCount) break
      if (result.total === null && result.items.length < PAGE_SIZE) {
        return { items, incomplete: false }
      }
      if (seen.size === previousCount) break
    } catch (error) {
      if (signal.aborted || isUnipusAuthExpired(error) || page === 1) throw error
      break
    }
  }
  return { items, incomplete: true }
}

export async function pullUnipusData(options: {
  client: UnipusClient
  auth: UnipusAuthContext
  signal: AbortSignal
  checkedAt: string
  onProgress: (event: SyncProgressEvent) => void
  getCoursewareBaseUrl?: (courseExternalId: string, resourceId: string) => string | undefined
}): Promise<{ data: UnipusSyncData; warnings: string[]; succeeded: number; failed: number }> {
  const { client, auth, signal, checkedAt, onProgress } = options
  const data: UnipusSyncData = { courses: [], tasks: [], exams: [], notices: [] }
  const warnings = new Map<string, number>()
  let succeeded = 0
  let failed = 0
  const warn = (message: string): void => {
    warnings.set(message, (warnings.get(message) ?? 0) + 1)
    failed += 1
  }
  const section = async <T>(label: string, request: () => Promise<T>): Promise<T | null> => {
    signal.throwIfAborted()
    try {
      const result = await request()
      signal.throwIfAborted()
      succeeded += 1
      return result
    } catch (error) {
      if (signal.aborted || isUnipusAuthExpired(error)) throw error
      const detail =
        error instanceof UserFacingError && error.code === 'UNIPUS_TIMEOUT' ? '超时' : '失败'
      warn(`${label}读取${detail}`)
      return null
    }
  }

  onProgress({ phase: 'courses', message: '正在读取 U校园课程…', current: 0, total: 1 })
  const courses = await section('课程', async () =>
    parseUnipusCourses(await client.courses(auth, signal))
  )
  const homeworkPages: UnipusHomeworkPage[] = []
  for (const status of [0, 1, 2] as const) {
    onProgress({ phase: 'homework', message: '正在读取 U校园作业列表…', current: status, total: 3 })
    const page = await section('作业', () =>
      readPages(signal, 'homework', (pageNum, pageSize) =>
        client.homework(auth, signal, status, pageNum, pageSize)
      )
    )
    if (page) {
      homeworkPages.push({ status, items: page.items })
      if (page.incomplete) warn('作业列表分页未读完')
    }
  }
  const aggregated = await section('跨平台作业', async () =>
    parseUnipusHomework([], await client.homeworkAggregation(auth, signal))
  )
  const homework = parseUnipusHomework(homeworkPages)
  data.tasks = [...homework, ...(aggregated ?? [])]
  const teachers = new Map<string, string>()
  for (const { courseExternalId, teacherName } of homework) {
    if (courseExternalId && teacherName && !teachers.has(courseExternalId)) {
      teachers.set(courseExternalId, teacherName)
    }
  }
  onProgress({ phase: 'exams', message: '正在读取 U校园考试…', current: 0, total: 1 })
  data.exams =
    (await section('考试', async () => parseUnipusExams(await client.exams(auth, signal)))) ?? []
  onProgress({ phase: 'notices', message: '正在读取 U校园通知…', current: 0, total: 1 })
  const notices = await section('通知', () =>
    readPages(signal, 'notices', (pageNum, pageSize) =>
      client.notices(auth, signal, pageNum, pageSize)
    )
  )
  if (notices) {
    data.notices = parseUnipusNotices(notices.items, checkedAt)
    if (notices.incomplete) warn('通知列表分页未读完')
  }

  for (const [index, course] of (courses ?? []).entries()) {
    if (course.teacher === '') course.teacher = teachers.get(course.externalId) ?? ''
    onProgress({
      phase: 'chapters',
      message: '正在读取 U校园学习策略…',
      current: index,
      total: courses?.length ?? 0
    })
    const row: UnipusCourseData = { course, chapters: [], score: null, materials: [] }
    const courseId = course.instanceId ?? course.schoolCourseId
    for (const resource of course.resources) {
      const { courseResourceId, resourceId, courseInstanceId, strategyId } = resource
      const continueStudy =
        courseId && resourceId && courseInstanceId && strategyId
          ? await section('继续学习链接', async () =>
              parseUnipusContinueStudy(
                await client.detail(auth, signal, {
                  courseId,
                  courseResourceId,
                  resourceId,
                  courseInstanceId,
                  strategyId
                })
              )
            )
          : null
      const launch = continueStudy?.launchContext
      const coursewareBaseUrl = preferredUnipusCoursewareBaseUrl(
        courseResourceId,
        course.clazzId,
        courseInstanceId,
        launch && launch.courseInstanceId === courseInstanceId ? launch.baseUrl : null,
        options.getCoursewareBaseUrl?.(course.externalId, courseResourceId)
      )
      if (coursewareBaseUrl) {
        course.learningProgress.courseResourceCoursewareUrls = {
          ...course.learningProgress.courseResourceCoursewareUrls,
          [courseResourceId]: coursewareBaseUrl
        }
      }
      course.learningProgress.continueStudyUrl ??= continueStudy?.url ?? null
      const chapters = strategyId
        ? await section('学习策略', async () =>
            parseUnipusChapters(
              await client.strategy(auth, signal, strategyId, courseResourceId),
              courseResourceId,
              continueStudy ?? undefined
            )
          )
        : null
      if (!courseInstanceId) {
        row.chapters.push(...(chapters ?? []))
        continue
      }
      const [outline, progress] = await Promise.all([
        client.courseOutline(auth, signal, courseInstanceId),
        client.courseProgress(auth, signal, courseInstanceId)
      ])
      row.chapters.push(
        ...parseUnipusContentChapters(
          outline,
          progress,
          {
            courseResourceId,
            courseInstanceId,
            classId: course.clazzId ?? null,
            coursewareBaseUrl
          },
          chapters ?? []
        )
      )
    }
    row.chapters.sort((left, right) => left.sortOrder - right.sortOrder)
    if (course.instanceId && course.clazzId) {
      const { instanceId, clazzId } = course
      row.score = await section('课程成绩', async () =>
        parseUnipusScoreOverview(
          await client.score(auth, signal, instanceId, clazzId),
          course.externalId,
          checkedAt
        )
      )
      onProgress({
        phase: 'materials',
        message: '正在读取 U校园课程资料…',
        current: index,
        total: courses?.length ?? 0
      })
      row.materials =
        (await section('课程资料', async () =>
          parseUnipusMaterials(
            await client.materials(auth, signal, instanceId, clazzId),
            course.sourceUrl
          )
        )) ?? []
    }
    data.courses.push(row)
  }
  return {
    data,
    warnings: [...warnings].map(([message, count]) =>
      count === 1 ? message : `${message}（${count} 项）`
    ),
    succeeded,
    failed
  }
}
