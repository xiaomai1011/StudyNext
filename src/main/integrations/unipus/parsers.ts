import { UNKNOWN_DUE_AT, UNIPUS_EXAM_LIST_URL } from '@shared/constants'
import { redactDiagnosticText, redactUnipusCredentialText } from '@shared/diagnostics'
import {
  isAllowedPortalUrl,
  isUnipusAuthInterruptionUrl,
  isUnipusLegacyV3CoursewareUrl
} from '@shared/portal-url'
import type { CourseScoreOverviewDto, PlatformStatusKind, StudyPointKind } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { ProviderMaterialInput } from '../../storage/domain/materials-downloads'
import type {
  ProviderExamInput,
  ProviderNoticeInput
} from '../../storage/domain/notes-notices-exams'
import { stripTags } from '../chaoxing/parsers/common'
import {
  buildUnipusCoursewareUrl,
  isUnipusCourseInstanceId,
  isUnipusV3CourseInstanceId,
  NESTED_LINK_VALUE,
  preferredUnipusCoursewareBaseUrl,
  sanitizeUnipusCoursewareCallback,
  SECRET_LINK_KEY,
  SECRET_LINK_VALUE,
  UNIPUS_CONTENT_ORIGIN,
  UNIPUS_LEGACY_COURSEWARE_PATH,
  UNIPUS_RESOURCE_ORIGIN,
  unipusCoursewareContext,
  unipusCoursewareShell
} from './course-routes'
import type {
  UnipusChapter,
  UnipusCourse,
  UnipusCourseResource,
  UnipusHomeworkPage,
  UnipusTask
} from './types'

const UAI = UNIPUS_RESOURCE_ORIGIN
const UCONTENT = UNIPUS_CONTENT_ORIGIN
const NOTICES_URL = `${UAI}/app/notification/myMessage`

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function payload(raw: unknown): unknown {
  const root = record(raw)
  return root.value ?? root.data ?? root.result ?? raw
}

function responseList(raw: unknown, ...fields: string[]): readonly unknown[] {
  const data = payload(raw)
  if (Array.isArray(data)) return data
  const inner = record(data)
  const outer = record(raw)
  let empty = false
  for (const field of fields) {
    const innerList = inner[field]
    const list = innerList ?? outer[field]
    if (Array.isArray(list)) return list
    if (
      (list === null || innerList === null) &&
      (field === 'dataList' || field === 'items' || field === 'data')
    )
      empty = true
  }
  if (empty) return []
  throw new UserFacingError('UNIPUS_RESPONSE', '无法识别 U校园接口列表。')
}

function text(value: unknown, limit = 2_000): string | null {
  if (typeof value !== 'string') return null
  const cleaned = redactDiagnosticText(stripTags(value.slice(0, 30_000))).trim()
  return cleaned.slice(0, limit) || null
}

function identifier(value: unknown): string | null {
  const item = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof item === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(item) ? item : null
}

function resourceIdentifier(value: unknown): string | null {
  const item = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  return typeof item === 'string' && /^[A-Za-z0-9_.:+-]{1,180}$/.test(item) ? item : null
}

function number(value: unknown): number | null {
  if (
    typeof value !== 'number' &&
    !(typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim()))
  )
    return null
  const result = Number(value)
  return Number.isFinite(result) ? result : null
}

function count(value: unknown): number | null {
  const result = number(value)
  return result !== null && Number.isSafeInteger(result) && result >= 0 ? result : null
}

function percent(value: unknown): number | null {
  const result = number(typeof value === 'string' ? value.trim().replace(/%$/, '') : value)
  return result !== null && result >= 0 && result <= 100 ? result : null
}

function ratio(done: number | null, total: number | null): number | null {
  return done !== null && total !== null && total > 0
    ? Math.min(100, Math.round((done / total) * 10_000) / 100)
    : null
}

export function unipusTimestamp(value: unknown): string | null {
  const epoch = number(value)
  let milliseconds: number
  if (epoch !== null) {
    if (epoch <= 0) return null
    milliseconds = epoch < 1e12 ? epoch * 1000 : epoch
  } else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:[T ]|$)/.test(value.trim())) {
    const iso = value.trim().replace(' ', 'T')
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso)
    // Unzoned platform timestamps are China Standard Time.
    milliseconds = Date.parse(
      iso.length === 10 ? `${iso}T00:00:00+08:00` : hasZone ? iso : `${iso}+08:00`
    )
  } else {
    return null
  }
  const date = new Date(milliseconds)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

/** Keep official routing parameters while discarding signed/session-bearing links. */
function cleanLink(value: unknown, base: string): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 4_096) return null
  try {
    const url = new URL(value, base)
    if (!isAllowedPortalUrl(url.href, 'unipus')) return null
    const decoded = decodeURIComponent(url.pathname + url.hash)
    if (SECRET_LINK_VALUE.test(decoded) || redactUnipusCredentialText(decoded) !== decoded)
      return null
    const hash = url.hash.slice(1)
    const queryStart = hash.indexOf('?')
    const fragmentQuery =
      queryStart >= 0 ? hash.slice(queryStart + 1) : hash.startsWith('/') ? '' : hash
    const unsafeParam = ([key, item]: [string, string]): boolean =>
      SECRET_LINK_KEY.test(key) || SECRET_LINK_VALUE.test(item) || NESTED_LINK_VALUE.test(item)
    if ([...new URLSearchParams(fragmentQuery)].some(unsafeParam)) return null
    for (const [key, item] of [...url.searchParams]) {
      if (key === 'sourceCallBackUrl' && unipusCoursewareShell(url)) {
        if (url.searchParams.getAll(key).length !== 1) return null
        const safe = sanitizeUnipusCoursewareCallback(item)
        if (!safe) return null
        if (safe !== item) url.searchParams.set(key, safe)
      } else if (unsafeParam([key, item])) return null
    }
    return url.href
  } catch {
    return null
  }
}

function learningRoute(value: unknown): {
  url: string | null
  launchContext: ReturnType<typeof unipusCoursewareContext>
} {
  const empty = { url: null, launchContext: null }
  const link = cleanLink(value, UCONTENT)
  if (!link || isUnipusAuthInterruptionUrl(link) || isUnipusLegacyV3CoursewareUrl(link))
    return empty
  const url = new URL(link)
  if (unipusCoursewareShell(url)) {
    const context = unipusCoursewareContext(link)
    if (!context) return empty
    const match = /^#\/[^/]+\/courseware(?:\/(.*))?$/.exec(url.hash)
    if (!match) return empty
    const path = match[1]
    const deepLink = path
      ? buildUnipusCoursewareUrl(context.baseUrl, context.courseInstanceId, path)
      : null
    return path && !deepLink ? empty : { url: deepLink, launchContext: context }
  }
  return { url: [UAI, UCONTENT].includes(url.origin) ? link : null, launchContext: null }
}

function resourceDetailUrl(courseResourceId: string): string {
  return `${UAI}/app/cmgt/resource-detail/${encodeURIComponent(courseResourceId)}`
}

function parseResource(value: unknown): UnipusCourseResource | null {
  const item = record(value)
  const courseResourceId = identifier(item.id ?? item.courseResourceId)
  if (!courseResourceId) return null
  return {
    courseResourceId,
    resourceId: resourceIdentifier(item.resourceId),
    courseInstanceId: resourceIdentifier(item.instanceId ?? item.courseInstanceId),
    strategyId: identifier(item.strategyId),
    finishedPoints: count(item.finishPointNum),
    totalPoints: count(item.totalPointNum)
  }
}

function sumResourcePoints(
  resources: UnipusCourseResource[],
  key: 'finishedPoints' | 'totalPoints'
): number | null {
  if (!resources.length || resources.some((resource) => resource[key] === null)) return null
  return resources.reduce((sum, resource) => sum + (resource[key] ?? 0), 0)
}

export function parseUnipusCourses(raw: unknown): UnipusCourse[] {
  const courses = new Map<string, UnipusCourse>()
  for (const entry of responseList(raw, 'courseList')) {
    const item = record(entry)
    const schoolCourseId = identifier(item.schCourseId)
    const instanceId = identifier(item.id)
    const name = text(item.name ?? item.courseName, 160)
    if (!name || (!schoolCourseId && !instanceId)) continue
    const externalId = schoolCourseId
      ? `unipus:course:${schoolCourseId}`
      : `unipus:inst:${instanceId}`
    const resources = Array.isArray(item.courseResourceList)
      ? item.courseResourceList.map(parseResource).filter((resource) => resource !== null)
      : []
    const primaryResource = resources[0]
    const courseResourceId = primaryResource?.courseResourceId ?? identifier(item.courseResourceId)
    const courseResourceInstances = Object.fromEntries(
      resources.flatMap(({ courseResourceId, courseInstanceId }) =>
        courseInstanceId && isUnipusCourseInstanceId(courseInstanceId)
          ? [[courseResourceId, courseInstanceId] as const]
          : []
      )
    )
    const primaryInstance = primaryResource?.courseInstanceId
    const classId = identifier(item.classId)
    const startAt = unipusTimestamp(item.startTime)
    const semester =
      text(item.semesterName ?? item.semester ?? item.termName, 80) ??
      (startAt
        ? new Intl.DateTimeFormat('zh-CN', {
            year: 'numeric',
            month: 'long',
            timeZone: 'Asia/Shanghai'
          }).format(new Date(startAt))
        : '')
    courses.set(externalId, {
      source: 'unipus',
      externalId,
      instanceId,
      schoolCourseId,
      name,
      code: identifier(item.courseCode ?? item.code) ?? classId ?? courseResourceId ?? '',
      teacher: text(item.teacherName ?? item.teacher, 100) ?? '',
      semester,
      category:
        text(item.categoryName ?? item.category, 80) ??
        (item.archived === true || item.archived === 1 ? '已归档' : 'U校园'),
      clazzId: classId,
      className: text(item.className, 120),
      sourceUrl: courseResourceId
        ? resourceDetailUrl(courseResourceId)
        : `${UAI}/app/cmgt/course-management`,
      learningProgress: {
        finishedPoints:
          count(item.finishPointNum) ?? sumResourcePoints(resources, 'finishedPoints'),
        totalPoints: count(item.totalPointNum) ?? sumResourcePoints(resources, 'totalPoints'),
        continueStudyUrl: null,
        ...(primaryInstance && isUnipusCourseInstanceId(primaryInstance)
          ? { courseInstanceId: primaryInstance }
          : {}),
        ...(Object.keys(courseResourceInstances).length > 0 ? { courseResourceInstances } : {})
      },
      resources
    })
  }
  return [...courses.values()]
}

export function parseUnipusContinueStudy(raw: unknown) {
  const item = record(record(payload(raw)).continueStudyData)
  const pathUnit = typeof item.path === 'string' ? item.path.split('/', 1)[0] : null
  return {
    ...learningRoute(item.url),
    unitId: identifier(item.unitId) ?? identifier(pathUnit)
  }
}

function pointKind(value: unknown): StudyPointKind {
  switch (typeof value === 'string' ? value.toLowerCase() : '') {
    case 'video':
    case 'audio':
      return 'video'
    case 'reading':
    case 'text':
      return 'reading'
    case 'quiz':
    case 'test':
      return 'quiz'
    case 'discussion':
      return 'discussion'
    case 'assignment':
    case 'writing':
      return 'assignment'
    default:
      return 'other'
  }
}

function humanTitle(id: string | null, ...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    const title = text(candidate, 160)
    if (title && title.toLowerCase() !== id?.toLowerCase() && !/^u\d+(?:[a-z]\d+)*$/i.test(title)) {
      return title
    }
  }
  return null
}

function unitExternalId(courseResourceId: string, unitId: string): string {
  return `unipus:unit:${courseResourceId}:${unitId}`
}

export function parseUnipusChapters(
  raw: unknown,
  courseResourceId: string,
  continueStudy?: Pick<ReturnType<typeof parseUnipusContinueStudy>, 'url' | 'unitId'>
): UnipusChapter[] {
  const chapters = new Map<string, UnipusChapter>()
  const units = responseList(raw, 'courseUnitStrategyList')
  for (const [index, entry] of units.entries()) {
    const unit = record(entry)
    const unitId = identifier(unit.unitId ?? unit.id)
    const title = text(unit.unitName ?? unit.name, 160)
    if (!title || !unitId) continue
    const externalId = unitExternalId(courseResourceId, unitId)
    const required = Array.isArray(unit.requiredTask) ? unit.requiredTask : null
    const elective = Array.isArray(unit.electiveTask) ? unit.electiveTask : []
    const unitTasks = [...(required ?? []), ...elective]
    const listed = Array.isArray(unit.taskList) ? unit.taskList : []
    const points = new Map<string, UnipusChapter['points'][number]>()
    for (const [taskIndex, task] of [...unitTasks, ...listed].entries()) {
      const item = record(task)
      const id = resourceIdentifier(item.taskId ?? item.pointId ?? item.id ?? item.nodeId)
      const title = humanTitle(id, item.taskName, item.name, item.title, item.caption)
      if (!title || title === '学习任务') continue
      const key = `${externalId}:point:${id ?? `order-${taskIndex}`}`
      points.set(key, {
        externalId: key,
        title,
        kind: pointKind(item.kind ?? item.type),
        completed:
          item.completed === true ||
          item.finished === true ||
          item.finishStatus === 1 ||
          item.status === 'done',
        durationMinutes: count(item.durationMinutes),
        sortOrder: count(item.sort) ?? taskIndex
      })
    }
    const requirement =
      unit.required === true || unit.required === 1 || (required?.length ?? 0) > 0
        ? 'required'
        : unit.required === false || unit.required === 0 || required !== null
          ? 'elective'
          : null
    const finished = count(unit.finishPointNum)
    const total = count(unit.totalPointNum)
    const unitPoints = [...points.values()]
    chapters.set(externalId, {
      source: 'unipus',
      externalId,
      title,
      sortOrder: count(unit.sort) ?? index,
      progress:
        ratio(finished, total) ??
        percent(unit.progress) ??
        ratio(unitPoints.filter((point) => point.completed).length, unitPoints.length) ??
        0,
      sourceUrl:
        learningRoute(record(unit.continueStudyData).url ?? unit.url).url ??
        (continueStudy?.unitId === unitId ? continueStudy.url : null) ??
        resourceDetailUrl(courseResourceId),
      learningStrategy: {
        caption: text(unit.caption),
        requirement,
        studyEndAt: unipusTimestamp(unit.studyEndTime),
        requiredTaskCount: required?.length ?? null,
        electiveTaskCount: elective.length > 0 ? elective.length : null
      },
      points: unitPoints
    })
  }
  return [...chapters.values()].sort((left, right) => left.sortOrder - right.sortOrder)
}

function contentJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

function contentChildren(item: Record<string, unknown>): readonly unknown[] {
  return [item.nodes ?? item.node, item.groups ?? item.group, item.children].flatMap((items) =>
    Array.isArray(items) ? items : []
  )
}

function contentPath(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null
  const path = value.replace(/^\//, '')
  return path.split('/').every(identifier) ? path : null
}

interface UnipusOutlineNode {
  id: string
  path: string
  title: string
  kind: StudyPointKind
  isLeaf: boolean
  durationMinutes: number | null
}

interface UnipusOutlineUnit {
  title: string | null
  nodes: UnipusOutlineNode[]
}

const MAX_OUTLINE_NODES = 10_000
const MAX_UNIT_LEAF_STATES = 1_024

export function parseUnipusCourseOutline(raw: unknown): Map<string, UnipusOutlineUnit> | null {
  const response = record(raw)
  if (number(response.code) !== 0 || response.success === false) return null
  const { units } = record(contentJson(response.course))
  if (!Array.isArray(units) || units.length > MAX_OUTLINE_NODES) return null

  const outline = new Map<string, UnipusOutlineUnit>()
  let visited = units.length
  for (const value of units) {
    const unit = record(value)
    const unitId = identifier(unit.id ?? unit.unit_id ?? unit.unitId)
    if (!unitId || outline.has(unitId)) continue
    const nodes = new Map<string, UnipusOutlineNode>()
    const entries: Array<{ item: unknown; parentPath: string }> = []
    const enqueue = (children: readonly unknown[], parentPath: string): boolean => {
      visited += children.length
      if (visited > MAX_OUTLINE_NODES) return false
      for (let index = children.length - 1; index >= 0; index -= 1)
        entries.push({ item: children[index], parentPath })
      return true
    }
    if (!enqueue(contentChildren(unit), unitId)) return null
    while (entries.length > 0) {
      const entry = entries.pop()
      if (!entry) break
      const item = record(entry.item)
      const id = identifier(item.id ?? item.node_id ?? item.nodeId ?? item.group_id ?? item.groupId)
      const path = id ? `${entry.parentPath}/${id}` : entry.parentPath
      const children = contentChildren(item)
      if (path.length > 2000 || !enqueue(children, path)) return null
      const title = humanTitle(id, item.title, item.name, item.caption)
      if (!id || !title || nodes.has(path)) continue
      nodes.set(path, {
        id,
        path,
        title,
        kind: pointKind(item.tab_type ?? item.type),
        isLeaf: children.length === 0,
        durationMinutes: count(item.durationMinutes)
      })
    }
    if (nodes.size > 0) {
      outline.set(unitId, {
        title: humanTitle(unitId, unit.title, unit.name, unit.unitName, unit.caption),
        nodes: [...nodes.values()]
      })
    }
  }
  return outline.size > 0 ? outline : null
}

function passState(pass: unknown, pass2?: unknown): boolean | undefined {
  const first = number(pass)
  const second = number(pass2)
  if (first === 1 || second === 1) return true
  return first === 0 || second === 0 ? false : undefined
}

interface UnipusLeafState {
  completed: boolean
  required: boolean | null
  studyEndAt: string | null
}

export function parseUnipusUnitLeafProgress(raw: unknown): Map<string, UnipusLeafState> | null {
  const root = record(raw)
  if (number(root.code) !== 0 || root.success === false) return null
  const leaves = Object.entries(record(record(contentJson(root.rt)).leafs))
  if (leaves.length > MAX_UNIT_LEAF_STATES) return null

  const result = new Map<string, UnipusLeafState>()
  for (const [key, value] of leaves) {
    const id = contentPath(key)
    const item = record(value)
    const state = record(item.state)
    const completed = passState(state.pass, state.pass2)
    if (!id || completed === undefined) continue
    const { required, end_time: endTime } = record(item.strategies)
    result.set(id, {
      completed,
      required: typeof required === 'boolean' ? required : null,
      studyEndAt: unipusTimestamp(endTime)
    })
  }
  return result.size > 0 ? result : null
}

export function parseUnipusCourseProgress(raw: unknown): Map<string, boolean> | null {
  const root = record(raw)
  const code = number(root.code)
  if (root.success === false || (root.code !== undefined && code !== 0 && code !== 1)) return null
  const progress = contentJson(
    root.course_progress ??
      root.courseProgress ??
      root.progress ??
      root.rt ??
      root.data ??
      root.value ??
      raw
  )
  if (!progress || typeof progress !== 'object') return null

  const completed = new Map<string, boolean>()
  const entries: Array<[string, unknown]> = [['', progress]]
  let visited = 0
  while (entries.length > 0) {
    if (++visited > MAX_OUTLINE_NODES) return null
    const entry = entries.pop()
    if (!entry) break
    const [key, value] = entry
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === 'object') entries.push(['', item])
      continue
    }
    const item = record(value)
    const id =
      contentPath(item.path) ??
      identifier(item.id ?? item.group_id ?? item.groupId ?? item.node_id ?? item.nodeId) ??
      contentPath(key)
    const state = record(item.state)
    const passed = passState(state.pass ?? item.pass, state.pass2 ?? item.pass2)
    if (id && passed !== undefined) completed.set(id, passed)
    for (const [childKey, child] of Object.entries(item)) {
      if (childKey !== 'state' && childKey !== 'strategies' && child && typeof child === 'object')
        entries.push([childKey, child])
    }
  }
  return completed.size > 0 ? completed : null
}

interface UnipusContentRoute {
  courseResourceId: string
  courseInstanceId: string
  classId: string | null
  coursewareBaseUrl?: string | null
}

interface UnipusCourseContent {
  outline: ReadonlyMap<string, UnipusOutlineUnit>
  courseProgress: ReadonlyMap<string, boolean> | null
  unitProgress?: ReadonlyMap<string, ReadonlyMap<string, UnipusLeafState>>
}

export function mergeUnipusCourseContent(
  { outline, courseProgress, unitProgress }: UnipusCourseContent,
  { courseResourceId, courseInstanceId, classId, coursewareBaseUrl }: UnipusContentRoute,
  strategyChapters: readonly UnipusChapter[],
  onlyUnitId?: string
): UnipusChapter[] {
  const chapters = new Map(strategyChapters.map((chapter) => [chapter.externalId, chapter]))
  const v3 = isUnipusV3CourseInstanceId(courseInstanceId)
  const observedBase = preferredUnipusCoursewareBaseUrl(
    courseResourceId,
    classId,
    courseInstanceId,
    coursewareBaseUrl
  )
  const coursewareBase =
    observedBase ??
    (!v3 && classId
      ? `${UCONTENT}${UNIPUS_LEGACY_COURSEWARE_PATH}?${new URLSearchParams({ cid: classId, appid: '116' })}`
      : null)
  const coursewareLink = (path: string): string | null =>
    coursewareBase ? buildUnipusCoursewareUrl(coursewareBase, courseInstanceId, path) : null
  const detailUrl = resourceDetailUrl(courseResourceId)

  // Aggregate progress can lack the unit path. Ignore ambiguous bare node IDs.
  const idCounts = new Map<string, number>()
  for (const { nodes } of outline.values()) {
    for (const { id } of nodes) idCounts.set(id, (idCounts.get(id) ?? 0) + 1)
  }

  for (const [index, [unitId, unit]] of [...outline].entries()) {
    if (onlyUnitId !== undefined && unitId !== onlyUnitId) continue
    const externalId = unitExternalId(courseResourceId, unitId)
    const strategy = chapters.get(externalId)
    const title = unit.title ?? strategy?.title
    if (!title) continue
    const leaves = unitProgress?.get(unitId)
    const leafState = ({ path, id }: UnipusOutlineNode) => leaves?.get(path) ?? leaves?.get(id)
    const aggregateState = ({ path, id }: UnipusOutlineNode) =>
      courseProgress?.get(path) ?? (idCounts.get(id) === 1 ? courseProgress?.get(id) : undefined)
    const hasUnitProgress = unit.nodes.some((node) => leafState(node) !== undefined)
    const hasCourseProgress = unit.nodes.some((node) => aggregateState(node) !== undefined)
    const sections: NonNullable<UnipusChapter['sections']> = []
    const points: UnipusChapter['points'] = []

    for (const node of unit.nodes) {
      const leaf = leafState(node)
      const passed =
        leaf?.completed ?? (hasUnitProgress && node.isLeaf ? undefined : aggregateState(node))
      const completed = passed === true
      const pointId = `${externalId}:content:${node.path}`
      sections.push({
        number: '',
        title: node.title,
        kind: node.kind,
        completed,
        pendingCount: 0,
        locked: false,
        chapterId: pointId,
        sourceUrl: coursewareLink(node.path) ?? (v3 ? detailUrl : null),
        resources: []
      })
      // Unit responses specify actual tasks. An outline alone is not completion evidence.
      if (
        leaf ||
        (!hasUnitProgress &&
          hasCourseProgress &&
          node.isLeaf &&
          (node.kind !== 'other' || passed !== undefined))
      ) {
        points.push({
          externalId: pointId,
          title: node.title,
          kind: node.kind,
          completed,
          durationMinutes: node.durationMinutes,
          sortOrder: points.length
        })
      }
    }

    const progress =
      hasUnitProgress && leaves
        ? ratio([...leaves.values()].filter((leaf) => leaf.completed).length, leaves.size)
        : ratio(points.filter((point) => point.completed).length, points.length)
    chapters.set(externalId, {
      ...strategy,
      source: 'unipus',
      externalId,
      title,
      sortOrder: strategy?.sortOrder ?? index,
      progress: progress ?? strategy?.progress ?? 0,
      sourceUrl:
        coursewareLink(unitId) ??
        (strategy?.sourceUrl && !(v3 && isUnipusLegacyV3CoursewareUrl(strategy.sourceUrl))
          ? strategy.sourceUrl
          : detailUrl),
      sections,
      hasContentProgress: hasUnitProgress || hasCourseProgress,
      points: points.length > 0 ? points : (strategy?.points ?? [])
    })
  }
  return [...chapters.values()].sort((left, right) => left.sortOrder - right.sortOrder)
}

export function parseUnipusContentChapters(
  outline: unknown,
  progress: unknown,
  route: UnipusContentRoute,
  strategyChapters: readonly UnipusChapter[]
): UnipusChapter[] {
  const parsed = parseUnipusCourseOutline(outline)
  return parsed
    ? mergeUnipusCourseContent(
        { outline: parsed, courseProgress: parseUnipusCourseProgress(progress) },
        route,
        strategyChapters
      )
    : [...strategyChapters]
}

type UnipusPageKind = 'homework' | 'notices'

function homeworkId(item: Record<string, unknown>): string | null {
  return identifier(item.id ?? item.assignmentId ?? item.workId ?? item.homeworkId)
}

function noticeId(item: Record<string, unknown>): string | null {
  return identifier(item.messageId ?? item.notificationId ?? item.id)
}

export function unipusPageItemId(value: unknown, kind: UnipusPageKind): string | null {
  const item = record(value)
  return kind === 'homework' ? homeworkId(item) : noticeId(item)
}

export function parseUnipusPage(
  raw: unknown,
  kind: UnipusPageKind
): { items: readonly unknown[]; total: number | null } {
  const inner = record(payload(raw))
  const root = record(raw)
  return {
    items: responseList(
      raw,
      ...(kind === 'homework'
        ? ['dataList', 'records', 'items', 'data']
        : ['data', 'dataList', 'records', 'items'])
    ),
    total: count(inner.totalCount ?? inner.total ?? root.totalCount ?? root.total)
  }
}

function homeworkStatus(
  item: Record<string, unknown>,
  status: UnipusHomeworkPage['status'] | null
): PlatformStatusKind {
  if (item.sendbackFlag === 1 || item.sendbackFlag === '1' || item.sendbackFlag === true)
    return 'not_submitted'
  const submit = String(item.submitStatus ?? item.actionType ?? '')
    .trim()
    .toLowerCase()
  const rate = String(item.rateStatus ?? '')
    .trim()
    .toLowerCase()
  if (status === 2 || rate === 'reviewed' || rate === 'rated') return 'reviewed'
  if (status === 1 || submit === 'submitted' || submit === '2') return 'submitted'
  if (status === 0 || submit === 'not_submitted' || submit === '0' || submit === 'do')
    return 'not_submitted'
  if (rate === '1' || rate === '2') return 'reviewed'
  if (submit === '1') return 'submitted'
  return 'unknown'
}

function homeworkTask(
  item: Record<string, unknown>,
  platform: string,
  status: UnipusHomeworkPage['status'] | null
): UnipusTask | null {
  const id = homeworkId(item)
  const title = text(item.name ?? item.workName ?? item.title ?? item.homeworkName, 160)
  if (!id || !title) return null
  const schoolCourseId = identifier(item.schCourseId ?? item.courseId)
  const platformStatus = homeworkStatus(item, status)
  const score = platformStatus === 'not_submitted' ? null : number(item.score)
  const total = number(item.totalPoints ?? item.fullScore)
  let sourceUrl: string | null
  if (platform === 'uai') {
    const route = new URL(`${UAI}/app/homework/my-homework/do/${id}`)
    const workType = identifier(item.workType)
    const versionId = identifier(item.versionId)
    if (workType) route.searchParams.set('workType', workType)
    if (versionId) route.searchParams.set('versionId', versionId)
    sourceUrl = route.href
  } else {
    sourceUrl = cleanLink(item.detailSsoUrl ?? item.detailUrl, 'https://ucloud.unipus.cn')
  }
  return {
    courseExternalId: schoolCourseId ? `unipus:course:${schoolCourseId}` : null,
    teacherName: text(item.teacherName, 100),
    input: {
      title,
      description: [
        text(item.description),
        item.allSubject === 1 || item.allSubject === '1' ? '全主观题' : null
      ]
        .filter(Boolean)
        .join('\n'),
      priority: 'medium',
      kind: 'homework',
      ...(platformStatus !== 'unknown'
        ? { status: platformStatus === 'not_submitted' ? 'todo' : 'done' }
        : {}),
      dueAt: unipusTimestamp(item.workEndTime) ?? unipusTimestamp(item.endTime) ?? UNKNOWN_DUE_AT,
      sourceUrl
    },
    platform: {
      source: 'unipus',
      externalId: `unipus:${platform}:work:${id}`,
      ...(platformStatus !== 'unknown'
        ? { platformStatus, platformStatusKind: platformStatus }
        : {}),
      ...(score !== null || platformStatus === 'not_submitted'
        ? { score: score === null ? null : String(score) }
        : {}),
      ...(total !== null ? { fullScore: String(total) } : {}),
      ...(item.submitTime !== undefined ? { submittedAt: unipusTimestamp(item.submitTime) } : {})
    },
    scoreText: score === null ? null : total === null ? String(score) : `${score}/${total}`
  }
}

export function parseUnipusHomework(
  pages: readonly UnipusHomeworkPage[],
  aggregation?: unknown
): UnipusTask[] {
  const tasks = new Map<string, UnipusTask>()
  // Prefer the newest platform outcome when a work item appears in adjacent tabs.
  for (const page of [...pages].sort((left, right) => left.status - right.status)) {
    for (const value of page.items) {
      const task = homeworkTask(record(value), 'uai', page.status)
      if (!task) continue
      const previous = tasks.get(task.platform.externalId)
      task.courseExternalId ??= previous?.courseExternalId ?? null
      if (task.courseExternalId === previous?.courseExternalId) {
        task.teacherName ??= previous.teacherName
      }
      tasks.set(task.platform.externalId, task)
    }
  }
  if (aggregation !== undefined) {
    const data = record(payload(aggregation))
    for (const value of responseList(data.homework ?? data, 'items')) {
      const item = record(value)
      const platform = identifier(item.platform)?.toLowerCase()
      if (platform !== 'iwrite' && platform !== 'itranslate') continue
      const task = homeworkTask(item, platform, null)
      if (task) tasks.set(task.platform.externalId, task)
    }
  }
  return [...tasks.values()]
}

export function parseUnipusExams(raw: unknown): ProviderExamInput[] {
  const listUrl =
    cleanLink(record(payload(raw)).listUrl ?? record(raw).listUrl, UNIPUS_EXAM_LIST_URL) ??
    UNIPUS_EXAM_LIST_URL
  return responseList(raw, 'items').flatMap((value) => {
    const item = record(value)
    const id = identifier(item.id ?? item.examId ?? item.paperId)
    const title = text(item.name ?? item.examName ?? item.title, 160)
    if (!id || !title) return []
    const score = number(item.score)
    return [
      {
        externalId: `unipus:exam:${id}`,
        title,
        courseName: text(item.courseName, 160),
        startAt: unipusTimestamp(item.startTime ?? item.examStartTime ?? item.startAt),
        endAt: unipusTimestamp(item.endTime ?? item.examEndTime ?? item.endAt),
        durationMinutes: count(item.durationMinutes ?? item.duration),
        examStatus: text(item.examStatus ?? item.status, 80) ?? '',
        answerStatus: text(item.answerStatus, 80) ?? '',
        score: score === null ? null : String(score),
        mode: text(item.mode ?? item.examMode, 80),
        listUrl,
        sourceUrl: cleanLink(item.detailSsoUrl ?? item.detailUrl ?? item.url, listUrl) ?? listUrl
      }
    ]
  })
}

export function parseUnipusNotices(
  items: readonly unknown[],
  checkedAt: string
): ProviderNoticeInput[] {
  return items.flatMap((value) => {
    const item = record(value)
    const id = noticeId(item)
    const title = text(item.name ?? item.title, 160)
    if (!id || !title) return []
    const courseName = text(item.courseName, 160)
    return [
      {
        externalId: `unipus:notice:${id}`,
        title,
        body: text(item.content, 4_000) ?? '',
        category: courseName ? 'course' : 'notice',
        courseName,
        publishedAt: unipusTimestamp(item.createdTime ?? item.publishTime) ?? checkedAt,
        read: typeof item.read === 'boolean' ? item.read : null,
        url: NOTICES_URL
      }
    ]
  })
}

export function parseUnipusScoreOverview(
  raw: unknown,
  courseKey: string,
  checkedAt: string
): CourseScoreOverviewDto {
  const data = record(payload(raw))
  const entries = responseList(raw, 'templateScoreList').map(record)
  const isTotal = (item: Record<string, unknown>): boolean =>
    /^(?:总分|总评[成绩]*|综合成绩|total)$/i.test(
      text(item.name ?? item.scoreName ?? item.templateName) ?? ''
    )
  const declaredRoot =
    entries.find((item) => number(item.templateType) === 1) ??
    entries.find((item) => item.parentId === null)
  const root = declaredRoot ?? entries.find((item) => Array.isArray(item.children) || isTotal(item))
  const categories = Array.isArray(root?.children)
    ? root.children.map(record)
    : entries.filter((item) => item !== root && !isTotal(item))
  const leaves = [...new Set([...entries, ...categories])].filter(
    (item) => item !== root && number(item.templateType) === 2
  )
  const weights = (leaves.length > 0 ? leaves : categories).flatMap((item, index) => {
    const label = text(item.name ?? item.scoreName ?? item.templateName ?? item.label, 160)
    if (!label) return []
    const progressPercent = percent(item.finishProcess)
    return [
      {
        key: identifier(item.id ?? item.templateId) ?? `component-${index + 1}`,
        label,
        weightPercent: percent(
          item.weightPercent ??
            item.weight ??
            item.percent ??
            label.match(/(\d+(?:\.\d+)?)\s*%/)?.[1]
        ),
        earnedScore: number(item.score),
        fullScore: number(item.fullScore ?? item.maxScore),
        originScore: number(item.originScore),
        progressPercent,
        detail:
          progressPercent === null ? text(item.finishProcess, 160) : `完成进度 ${progressPercent}%`
      }
    ]
  })
  const scoreHidden = data.showScore === false
  const overallScore = scoreHidden
    ? null
    : (number(declaredRoot?.score) ?? number(data.totalScore ?? data.score ?? root?.score))
  const availability =
    scoreHidden || overallScore !== null ? 'ok' : weights.length > 0 ? 'partial' : 'unavailable'
  return {
    courseKey,
    checkedAt,
    availability,
    overallScore,
    maxScore:
      number(data.fullScore ?? data.maxScore ?? root?.fullScore ?? root?.maxScore) ??
      (percent(root?.percent) === 100 ? 100 : null),
    progressPercent: percent(data.finishProcess ?? root?.finishProcess),
    scoreHidden,
    weights: scoreHidden
      ? weights.map((item) => ({ ...item, earnedScore: null, originScore: null }))
      : weights,
    warnings: availability === 'unavailable' ? ['平台暂未提供课程成绩。'] : []
  }
}

export function parseUnipusMaterials(
  raw: unknown,
  courseUrl: string | null
): ProviderMaterialInput[] {
  return responseList(raw, 'items', 'fileList', 'dataList', 'records').flatMap((value) => {
    const item = record(value)
    const id = identifier(item.id ?? item.fileId)
    const name = text(item.fileName ?? item.name, 200)
    if (!id || !name) return []
    const url = cleanLink(item.fileUrl ?? item.downloadUrl ?? item.url ?? item.linkUrl, UAI)
    const size = count(item.fileSize ?? item.size)
    return [
      {
        externalId: `unipus:material:${id}`,
        name,
        kind: item.type === 'link' ? 'link' : 'file',
        fileType: text(item.fileType ?? item.suffix, 48),
        size: size === null ? text(item.fileSize ?? item.size, 48) : `${size} B`,
        url,
        sourceUrl: url ?? courseUrl
      }
    ]
  })
}
