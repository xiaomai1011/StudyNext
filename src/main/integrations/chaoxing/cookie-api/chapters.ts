import type { ChaoxingChapter, ChaoxingChapterList, ChaoxingChapterSection } from '../parsers'
import { buildChaoxingUrl, isNumericId, isPlatformToken } from './http'
import {
  asRecord,
  readFirstBoolean,
  readFirstNonNegativeInt,
  readFirstNumber,
  readFirstString
} from './parse-utils'
import type { ChaoxingNodeJobStatus, NodeJobStatusQuery, UnknownRecord } from './types'

/**
 * 结构化章节树（`/gas/clazz`）、知识点卡片（`/gas/knowledge`）
 * 与任务点状态（`job/myjobsnodesmap`）的地址构造与纯解析器。
 */

const MAX_NODES_PER_REQUEST = 200
const CHAPTER_GEAR_FIELDS = 'id,clazzid,courseid,knowledge,name'
const KNOWLEDGE_FIELDS =
  'id,name,label,layer,indexorder,openlock,parentnodeid,jobcount,jobUnfinishedCount'

export function buildChapterGearUrl(clazzId: string, cpi?: string | null): string | null {
  if (!isNumericId(clazzId)) return null
  if (cpi !== undefined && cpi !== null && cpi !== '' && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/gas/clazz', [
    ['id', clazzId],
    ['personid', cpi ?? null],
    ['fields', CHAPTER_GEAR_FIELDS],
    ['view', 'json']
  ])
}

export function buildKnowledgeNodeUrl(knowledgeId: string, courseId: string): string | null {
  if (!isNumericId(knowledgeId) || !isNumericId(courseId)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/gas/knowledge', [
    ['id', knowledgeId],
    ['courseid', courseId],
    ['fields', KNOWLEDGE_FIELDS],
    ['view', 'json']
  ])
}

/**
 * `job/myjobsnodesmap` 的地址本身不带参数；节点集合通过表单提交。
 */
export function buildNodeJobStatusUrl(): string {
  return 'https://mooc1-api.chaoxing.com/job/myjobsnodesmap'
}

export function buildNodeJobStatusForm(input: NodeJobStatusQuery): Record<string, string> | null {
  if (!isPlatformToken(input.cpi)) return null
  if (!isNumericId(input.userId)) return null
  if (!isNumericId(input.clazzId)) return null
  if (!isNumericId(input.courseId)) return null
  const nodes: string[] = []
  const seen = new Set<string>()
  for (const raw of input.nodes) {
    const node = raw.trim()
    if (!isNumericId(node) || seen.has(node)) continue
    seen.add(node)
    nodes.push(node)
    if (nodes.length >= MAX_NODES_PER_REQUEST) break
  }
  if (nodes.length === 0) return null
  return {
    nodes: nodes.join(','),
    cpi: input.cpi,
    userid: input.userId,
    clazzid: input.clazzId,
    courseid: input.courseId,
    view: 'json'
  }
}

interface DraftChapter {
  chapter: ChaoxingChapter
  knownTotals: Array<number | null>
}

function collectKnowledgeNodes(raw: unknown): UnknownRecord[] | null {
  const arrays: unknown[][] = []
  collectKnowledgeArrays(raw, 0, arrays)
  for (const array of arrays) {
    const nodes = array.filter((item): item is UnknownRecord => {
      const record = asRecord(item)
      if (!record) return false
      return (
        record.layer !== undefined ||
        record.knowledgeid !== undefined ||
        record.knowledgeId !== undefined ||
        (record.name !== undefined && record.indexorder !== undefined)
      )
    })
    if (nodes.length > 0) return nodes
  }
  const flat = asRecord(raw)
  if (flat && Array.isArray(flat.data)) {
    const nodes = flat.data.filter((item): item is UnknownRecord => {
      const record = asRecord(item)
      return Boolean(record && (record.layer !== undefined || record.indexorder !== undefined))
    })
    if (nodes.length > 0) return nodes
  }
  return null
}

function collectKnowledgeArrays(value: unknown, depth: number, out: unknown[][]): void {
  if (depth > 6) return
  const record = asRecord(value)
  if (record) {
    const knowledge = asRecord(record.knowledge)
    if (knowledge) {
      if (Array.isArray(knowledge.data)) out.push(knowledge.data)
      if (Array.isArray(knowledge.list)) out.push(knowledge.list)
      if (knowledge.data !== undefined && !Array.isArray(knowledge.data)) {
        collectKnowledgeArrays(knowledge.data, depth + 1, out)
      }
    }
    for (const key of ['data', 'course', 'result', 'list', 'clazz'] as const) {
      const child = record[key]
      if (child !== undefined && child !== null) collectKnowledgeArrays(child, depth + 1, out)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectKnowledgeArrays(item, depth + 1, out)
  }
}

function readNodeLayer(record: UnknownRecord): number | null {
  const value = readFirstNumber(record, ['layer', 'level', 'nodetype', 'nodeType'])
  return value === null ? null : Math.trunc(value)
}

function readNodeNumber(record: UnknownRecord, chapterIndex: number, sectionIndex: number): string {
  const explicit = readFirstString(record, ['indexorder', 'indexOrder', 'order', 'sort', 'number'])
  if (explicit) return explicit
  return `${chapterIndex + 1}.${sectionIndex + 1}`
}

function readNodeTotalCount(record: UnknownRecord): number | null {
  return readFirstNonNegativeInt(record, [
    'jobcount',
    'jobCount',
    'nodeJobCount',
    'nodejobcount',
    'totalCount',
    'totalcount',
    'taskPointCount'
  ])
}

function readNodePendingCount(record: UnknownRecord): number {
  return (
    readFirstNonNegativeInt(record, [
      'jobUnfinishedCount',
      'jobunfinishedcount',
      'unfinishedCount',
      'unfinishedcount',
      'unfinishCount',
      'unfinishcount',
      'pendingCount',
      'pendingcount'
    ]) ?? 0
  )
}

function readNodeLocked(record: UnknownRecord): boolean {
  if (record.openlock !== undefined) {
    const open = readFirstBoolean(record, ['openlock'])
    if (open === false) return true
  }
  return readFirstBoolean(record, ['locked', 'islock', 'isLock', 'lock']) === true
}

function buildSectionFromNode(
  record: UnknownRecord,
  chapterIndex: number,
  sectionIndex: number,
  knownTotal: number | null
): ChaoxingChapterSection {
  const pendingCount = readNodePendingCount(record)
  const explicitCompleted =
    readFirstBoolean(record, [
      'completed',
      'isCompleted',
      'iscomplete',
      'finish',
      'isFinish',
      'done'
    ]) === true
  const chapterId =
    readFirstString(record, ['id', 'knowledgeid', 'knowledgeId', 'nodeid', 'nodeId']) ?? null
  return {
    number: readNodeNumber(record, chapterIndex, sectionIndex),
    title: readFirstString(record, ['name', 'label', 'title']) ?? '',
    completed: explicitCompleted || (knownTotal !== null && knownTotal > 0 && pendingCount === 0),
    pendingCount,
    locked: readNodeLocked(record),
    chapterId,
    resources: []
  }
}

/**
 * 解析 `/gas/clazz?view=json`（或其 `/gas/knowledge?view=json`）返回的章节树。
 *
 * 支持嵌套 `data[0].course.data[0].knowledge.data` 与扁平 `knowledge.data` /
 * `data` 数组。结构无法识别时返回 null，调用方应回退到官方页面 HTML 解析。
 * 任务点总数只在平台对每个节点都返回计数时才汇总，否则 total=null，
 * 不把“未知”写成 0。
 */
export function parseChapterGearJson(raw: unknown): ChaoxingChapterList | null {
  const nodes = collectKnowledgeNodes(raw)
  if (!nodes || nodes.length === 0) return null

  const drafts: DraftChapter[] = []
  let hasChapterLayer = false
  for (const node of nodes) {
    const layer = readNodeLayer(node)
    if (layer !== null && layer <= 1) {
      hasChapterLayer = true
      break
    }
  }

  if (hasChapterLayer) {
    let current: DraftChapter | null = null
    for (const node of nodes) {
      const layer = readNodeLayer(node)
      const title = readFirstString(node, ['name', 'label', 'title']) ?? ''
      if (layer !== null && layer <= 1) {
        const chapterIndex = drafts.length
        current = {
          chapter: {
            number:
              readFirstString(node, ['indexorder', 'indexOrder', 'order', 'sort', 'number']) ??
              String(chapterIndex + 1),
            title,
            sections: []
          },
          knownTotals: []
        }
        drafts.push(current)
        continue
      }
      if (!current) continue
      const knownTotal = readNodeTotalCount(node)
      const section = buildSectionFromNode(
        node,
        drafts.length - 1,
        current.chapter.sections.length,
        knownTotal
      )
      current.chapter.sections.push(section)
      current.knownTotals.push(knownTotal)
    }
  }

  if (drafts.length === 0) {
    // 扁平 knowledge 形状：没有章/节层级，只保留一层节列表。
    const flat: DraftChapter = {
      chapter: { number: '1', title: '章节', sections: [] },
      knownTotals: []
    }
    for (const node of nodes) {
      const title = readFirstString(node, ['name', 'label', 'title'])
      if (!title) continue
      const knownTotal = readNodeTotalCount(node)
      flat.chapter.sections.push(
        buildSectionFromNode(node, 0, flat.chapter.sections.length, knownTotal)
      )
      flat.knownTotals.push(knownTotal)
    }
    if (flat.chapter.sections.length === 0) return null
    drafts.push(flat)
  }

  const chapters = drafts
    .map((draft) => draft.chapter)
    .filter((chapter) => chapter.sections.length > 0)
  if (chapters.length === 0) return null

  const allTotals = drafts.flatMap((draft) => draft.knownTotals)
  const totalsKnown =
    allTotals.length > 0 && allTotals.every((value): value is number => value !== null)
  const total = totalsKnown ? allTotals.reduce((sum, value) => sum + value, 0) : null
  const done = totalsKnown
    ? drafts.reduce((sum, draft) => {
        return (
          sum +
          draft.chapter.sections.reduce((sectionSum, section, index) => {
            const sectionTotal = draft.knownTotals[index]
            if (sectionTotal === undefined || sectionTotal === null) return sectionSum
            return sectionSum + Math.max(0, sectionTotal - section.pendingCount)
          }, 0)
        )
      }, 0)
    : 0

  return {
    chapters,
    done,
    total,
    sourceUrl: null,
    enc: null
  }
}

function readNodeStatusEntry(value: unknown): ChaoxingNodeJobStatus | null {
  if (typeof value === 'number') {
    const unfinished = Math.trunc(value)
    if (!Number.isFinite(unfinished) || unfinished < 0) return null
    return { unfinishedCount: unfinished, totalCount: null, completed: false }
  }
  const record = asRecord(value)
  if (!record) return null
  const unfinished = readFirstNonNegativeInt(record, [
    'unfinishedCount',
    'unfinishedcount',
    'unfinished',
    'unfinishCount',
    'unfinishcount',
    'unfinish',
    'jobUnfinishedCount',
    'jobunfinishedcount',
    'pendingCount',
    'pendingcount',
    'pending'
  ])
  const total = readFirstNonNegativeInt(record, [
    'totalCount',
    'totalcount',
    'total',
    'jobCount',
    'jobcount',
    'nodeJobCount',
    'nodejobcount'
  ])
  const explicitCompleted = readFirstBoolean(record, [
    'completed',
    'isCompleted',
    'iscomplete',
    'finish',
    'isFinish',
    'done'
  ])
  let unfinishedCount: number
  if (unfinished !== null) {
    unfinishedCount = unfinished
  } else if (explicitCompleted === true || (total !== null && total === 0)) {
    unfinishedCount = 0
  } else {
    return null
  }
  const completed = explicitCompleted ?? (total !== null && total > 0 && unfinishedCount === 0)
  return {
    unfinishedCount,
    totalCount: total,
    completed
  }
}

/**
 * 解析 `job/myjobsnodesmap` 的任务点状态。
 * 支持对象键（nodeId -> 状态）与数组（含 nodeid 字段）两种返回形状；
 * 无法识别的条目直接丢弃，返回空 Map。
 */
export function parseNodeJobStatusJson(raw: unknown): Map<string, ChaoxingNodeJobStatus> {
  const result = new Map<string, ChaoxingNodeJobStatus>()
  const consumeMap = (record: UnknownRecord): void => {
    for (const [key, value] of Object.entries(record)) {
      const nodeId = key.trim()
      if (!isNumericId(nodeId)) continue
      const status = readNodeStatusEntry(value)
      if (status) result.set(nodeId, status)
    }
  }
  const consumeArray = (items: unknown[]): void => {
    for (const item of items) {
      const record = asRecord(item)
      if (!record) continue
      const nodeId = readFirstString(record, ['nodeid', 'nodeId', 'id', 'knowledgeid'])
      if (!nodeId || !isNumericId(nodeId)) continue
      const status = readNodeStatusEntry(record)
      if (status && !result.has(nodeId)) result.set(nodeId, status)
    }
  }

  if (Array.isArray(raw)) {
    consumeArray(raw)
    return result
  }
  const root = asRecord(raw)
  if (!root) return result

  const candidates: unknown[] = [root.data, root.nodes, root.list, root.map, root.status]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      consumeArray(candidate)
    } else {
      const record = asRecord(candidate)
      if (!record) continue
      if (readFirstString(record, ['nodeid', 'nodeId']) !== null) {
        consumeArray([record])
      } else {
        consumeMap(record)
      }
    }
    if (result.size > 0) return result
  }
  consumeMap(root)
  return result
}

/**
 * 把真实的平台任务点状态合并进章节列表。
 * - pendingCount 直接来自 unfinishedCount。
 * - completed 只在平台返回了 totalCount 时计算（total>0 且未完成=0）。
 * - done/total 只在所有带 chapterId 的节都有 totalCount 时重算，否则保留原值。
 */
export function mergeNodeJobStatusIntoChapters(
  list: ChaoxingChapterList,
  statusMap: Map<string, ChaoxingNodeJobStatus>
): ChaoxingChapterList {
  if (statusMap.size === 0) return list

  let matched = 0
  let allTotalsKnown = true
  let total = 0
  let done = 0

  const chapters = list.chapters.map((chapter) => ({
    ...chapter,
    sections: chapter.sections.map((section) => {
      const status = section.chapterId ? statusMap.get(section.chapterId) : undefined
      if (!status) {
        allTotalsKnown = false
        return section
      }
      matched += 1
      if (status.totalCount === null) {
        allTotalsKnown = false
      } else {
        total += status.totalCount
        done += Math.max(0, status.totalCount - status.unfinishedCount)
      }
      const completed =
        status.totalCount !== null && status.totalCount > 0
          ? status.unfinishedCount === 0
          : status.completed
      return {
        ...section,
        pendingCount: status.unfinishedCount,
        completed
      }
    })
  }))

  if (matched === 0) return list
  return {
    ...list,
    chapters,
    ...(allTotalsKnown && matched > 0 ? { total, done } : {})
  }
}
