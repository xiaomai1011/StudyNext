import { isAllowedPortalUrl } from '@shared/portal-url'
import type {
  ChaoxingChapter,
  ChaoxingChapterList,
  ChaoxingChapterSection,
  ChaoxingExamRecord,
  ChaoxingNoticeRecord
} from './parsers'

/**
 * 学习通「Cookie 只读」协议层。
 *
 * 边界（必须保持）：
 * - 只使用用户本人 Portal 会话里的 Cookie，通过已有会话传输发送只读 GET/表单 POST。
 * - 不实现任何签名算法（inf_enc / cxsign / RSA / MD5 盐），不提交签到，不绕过验证码，
 *   不伪造设备指纹，不上报视频/文档学习进度。
 * - 所有解析器都是纯函数：结构不认识时返回 null / 空数组 / 空 Map，让上层回退到
 *   官方页面解析或显示“未同步”，绝不编造成绩、权重或章节完成度。
 * - 只允许 HTTPS 的 chaoxing.com / xuexitong.com（及其子域）地址。
 *
 * 该文件只依赖 @shared 纯函数与 parsers.ts 的类型，不依赖 electron，
 * 因此可以在 node 环境下用假传输做单元测试。
 */

// ---------------------------------------------------------------------------
// 传输抽象
// ---------------------------------------------------------------------------

export interface ChaoxingCookieHttpResponse {
  ok: boolean
  status: number
  url: string
  body: string
}

export interface ChaoxingCookieRequestOptions {
  accept?: string
  referer?: string
  signal?: AbortSignal
}

/**
 * 与 `SessionHttpClient` / `PortalSessionHttpClient` 结构兼容的极简传输。
 * 协调者只需包一层：
 *   get: (url, options) => client.request({ url, method: 'GET', ... })
 *   postForm: (url, form, options) => client.request({ url, method: 'POST', form, ... })
 */
export interface ChaoxingCookieTransport {
  get(url: string, options?: ChaoxingCookieRequestOptions): Promise<ChaoxingCookieHttpResponse>
  postForm?(
    url: string,
    form: Record<string, string>,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse>
}

export interface ChaoxingCookieResult<T> {
  /** 请求成功且解析器识别出结构。 */
  ok: boolean
  status: number | null
  url: string | null
  value: T | null
  warnings: string[]
}

export interface ChaoxingCookieCallOptions {
  signal?: AbortSignal
  referer?: string
}

export interface ChaoxingCookieApiClientOptions {
  /** 相邻请求的最小间隔，默认 200ms，避免触发平台频控。 */
  requestGapMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const DEFAULT_REFERER = 'https://mooc1.chaoxing.com/'
const ANANAS_PDF_REFERER = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
const DEFAULT_ACCEPT = 'application/json, text/plain, */*'
const DEFAULT_SCORE_HOST = 'mooc1-api.chaoxing.com'
const MAX_NODES_PER_REQUEST = 200
const MAX_MESSAGES_LIMIT = 100

const WAF_BODY_PATTERN =
  /antispider|安全验证|请输入验证码|操作过于频繁|访问过于频繁|请求过于频繁|9010/i
const LOGIN_PAGE_PATTERN = /passport2?\.chaoxing\.com|用户登录|新用户注册|id="loginBtn"/i
const PERMISSION_DENIED_MSG_PATTERN = /无效权限|没有权限|无权限|未开放|人班关系/

// ---------------------------------------------------------------------------
// 通用校验与安全 URL
// ---------------------------------------------------------------------------

const NUMERIC_ID_PATTERN = /^\d{1,20}$/
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const OBJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/

function isNumericId(value: string): boolean {
  return NUMERIC_ID_PATTERN.test(value)
}

function isPlatformToken(value: string): boolean {
  return TOKEN_PATTERN.test(value)
}

function isAllowedHost(host: string): boolean {
  if (!host || host.includes('/') || host.includes('@') || host.includes(':')) return false
  return isAllowedPortalUrl(`https://${host}/`)
}

function isSafeHttpsUrl(rawUrl: string): boolean {
  return isAllowedPortalUrl(rawUrl)
}

function safeHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    if (!isSafeHttpsUrl(url.toString())) return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * 学习通 ananas 文档预览/下载链接常托管在官方 CDN 域名 `*.cldisk.com`
 * （如 `https://s3.cldisk.com/...`），仍严格要求 HTTPS 且禁止凭据与非白名单域。
 */
function safeAnanasHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return null
    if (url.port !== '') return null
    if (url.username || url.password) return null
    const host = url.hostname.toLowerCase()
    const isCldiskCdn = host.endsWith('.cldisk.com')
    if (!isCldiskCdn && !isSafeHttpsUrl(url.toString())) return null
    return url.toString()
  } catch {
    return null
  }
}

function buildChaoxingUrl(
  host: string,
  path: string,
  params: Array<[string, string | null | undefined]>
): string | null {
  if (!isAllowedHost(host)) return null
  let url: URL
  try {
    url = new URL(path.startsWith('/') ? path : `/${path}`, `https://${host}`)
  } catch {
    return null
  }
  url.search = ''
  for (const [key, value] of params) {
    if (value === null || value === undefined || value === '') continue
    url.searchParams.set(key, value)
  }
  const finalUrl = url.toString()
  return isSafeHttpsUrl(finalUrl) ? finalUrl : null
}

// ---------------------------------------------------------------------------
// 未知 JSON 读取工具
// ---------------------------------------------------------------------------

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  return value as UnknownRecord
}

function readFirstString(record: UnknownRecord, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed) return trimmed
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value)
    }
  }
  return null
}

function readNumberValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/%$/, '')
  if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null
  const parsed = Number.parseFloat(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function readFirstNumber(record: UnknownRecord, keys: readonly string[]): number | null {
  for (const key of keys) {
    const parsed = readNumberValue(record[key])
    if (parsed !== null) return parsed
  }
  return null
}

function readFirstNonNegativeInt(record: UnknownRecord, keys: readonly string[]): number | null {
  const value = readFirstNumber(record, keys)
  if (value === null || value < 0) return null
  return Math.trunc(value)
}

function readFirstBoolean(record: UnknownRecord, keys: readonly string[]): boolean | null {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'boolean') return value
    if (typeof value === 'number') {
      if (value === 1) return true
      if (value === 0) return false
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (['1', 'true', 'yes', 'y', '是'].includes(normalized)) return true
      if (['0', 'false', 'no', 'n', '否'].includes(normalized)) return false
    }
  }
  return null
}

function readPercentage(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null) return null
  const percent = parsed > 0 && parsed <= 1 ? parsed * 100 : parsed
  if (!Number.isFinite(percent)) return null
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100
}

function readScore(value: unknown): number | null {
  if (typeof value === 'string' && /未出分|待批阅|暂无|--|^-$/.test(value.trim())) return null
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0) return null
  return Math.round(parsed * 100) / 100
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d{1,6});/g, (_, code: string) => {
      const point = Number.parseInt(code, 10)
      return Number.isFinite(point) && point > 0 && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : ''
    })
}

function stripTags(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, ' '))
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function readAttribute(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  if (!match) return null
  return decodeEntities(match[1] ?? match[2] ?? '')
}

function hashString(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

function toIsoTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value < 1e12 ? value * 1000 : value
    const date = new Date(milliseconds)
    if (Number.isNaN(date.getTime())) return null
    const year = date.getUTCFullYear()
    if (year < 2000 || year > 2100) return null
    return date.toISOString()
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^\d{10,13}$/.test(trimmed)) return toIsoTimestamp(Number(trimmed))
  const local = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(trimmed)
  if (local) {
    const hour = (local[4] ?? '0').padStart(2, '0')
    const second = (local[6] ?? '00').padStart(2, '0')
    const date = new Date(`${local[1]}-${local[2]}-${local[3]}T${hour}:${local[5]}:${second}+08:00`)
    if (Number.isNaN(date.getTime())) return null
    const year = date.getUTCFullYear()
    if (year < 2000 || year > 2100) return null
    return date.toISOString()
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) return null
  const parsed = new Date(trimmed)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

// ---------------------------------------------------------------------------
// 1. 结构化章节树、知识点卡片与任务点状态
// ---------------------------------------------------------------------------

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

export interface NodeJobStatusQuery {
  nodes: readonly string[]
  cpi: string
  userId: string
  clazzId: string
  courseId: string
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

export interface ChaoxingNodeJobStatus {
  unfinishedCount: number
  totalCount: number | null
  completed: boolean
}

function readNodeStatusEntry(nodeId: string, value: unknown): ChaoxingNodeJobStatus | null {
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
      const status = readNodeStatusEntry(nodeId, value)
      if (status) result.set(nodeId, status)
    }
  }
  const consumeArray = (items: unknown[]): void => {
    for (const item of items) {
      const record = asRecord(item)
      if (!record) continue
      const nodeId = readFirstString(record, ['nodeid', 'nodeId', 'id', 'knowledgeid'])
      if (!nodeId || !isNumericId(nodeId)) continue
      const status = readNodeStatusEntry(nodeId, record)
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

// ---------------------------------------------------------------------------
// 2. 文档 / PDF 直链
// ---------------------------------------------------------------------------

export function buildAnanasStatusUrl(objectId: string): string | null {
  if (!OBJECT_ID_PATTERN.test(objectId)) return null
  return buildChaoxingUrl('mooc1.chaoxing.com', `/ananas/status/${objectId}`, [])
}

export type AnanasPdfStatusKind = 'success' | 'converting' | 'failed' | 'unknown'

export interface AnanasPdfStatus {
  objectId: string
  filename: string | null
  status: AnanasPdfStatusKind
  pdfUrl: string | null
  downloadUrl: string | null
  pageCount: number | null
  sizeBytes: number | null
}

function normalizeAnanasStatus(value: string | null): AnanasPdfStatusKind {
  if (!value) return 'unknown'
  const normalized = value.trim().toLowerCase()
  if (normalized === 'success' || normalized === 'ok' || normalized === 'done') return 'success'
  if (
    normalized === 'converting' ||
    normalized === 'processing' ||
    normalized === 'pending' ||
    normalized === 'waiting' ||
    normalized === 'running'
  ) {
    return 'converting'
  }
  if (normalized === 'failed' || normalized === 'fail' || normalized === 'error') return 'failed'
  return 'unknown'
}

/**
 * 解析 `ananas/status/<objectId>` 的文档转换状态。
 * pdfUrl/downloadUrl 必须是允许白名单内的 HTTPS 地址，其他协议一律丢弃。
 * 缺少 objectId（且调用方未提供期望值）时返回 null。
 */
export function parseAnanasPdfStatus(
  raw: unknown,
  expectedObjectId?: string
): AnanasPdfStatus | null {
  const root = asRecord(raw)
  if (!root) return null
  const inner = asRecord(root.data)
  const record = inner ?? root

  const payloadObjectId =
    readFirstString(record, ['objectid', 'objectId', 'id']) ??
    readFirstString(root, ['objectid', 'objectId'])
  const fallbackObjectId =
    expectedObjectId && OBJECT_ID_PATTERN.test(expectedObjectId) ? expectedObjectId : null
  const objectId =
    payloadObjectId && OBJECT_ID_PATTERN.test(payloadObjectId) ? payloadObjectId : fallbackObjectId
  if (!objectId) return null

  const status = normalizeAnanasStatus(readFirstString(record, ['status', 'state', 'result']))
  const pdfUrl = safeAnanasHttpsUrl(
    readFirstString(record, ['pdf', 'pdfUrl', 'pdfurl', 'pdf_url', 'showPdf', 'showpdf'])
  )
  const downloadUrl = safeAnanasHttpsUrl(
    readFirstString(record, ['download', 'downloadUrl', 'downloadurl', 'download_url', 'src'])
  )
  const filename = readFirstString(record, ['filename', 'fileName', 'filename1', 'name'])
  const pageCount = readFirstNonNegativeInt(record, [
    'pages',
    'pageCount',
    'pagecount',
    'pageNum',
    'pagenum'
  ])
  const sizeBytes = readFirstNonNegativeInt(record, ['size', 'sizeBytes', 'sizebytes', 'length'])

  return {
    objectId,
    filename: filename ?? null,
    status,
    pdfUrl,
    downloadUrl,
    pageCount,
    sizeBytes
  }
}

// ---------------------------------------------------------------------------
// 3. 成绩构成 / 学生成绩明细
// ---------------------------------------------------------------------------

export function buildScoreWeightsUrl(
  courseId: string,
  classId: string,
  host: string = DEFAULT_SCORE_HOST
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  return buildChaoxingUrl(host, '/scoreAnalysis/phone/getweights', [
    ['courseid', courseId],
    ['clazzid', classId]
  ])
}

export function buildCourseDetailStdUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl(
    'mooc1-api.chaoxing.com',
    '/phone/moocAnalysis/coursedetails-std-client',
    [
      ['courseid', courseId],
      ['clazzid', classId],
      ['cpi', cpi ?? null]
    ]
  )
}

export function buildSelfScoreDetailUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/phone/moocanalysis/selfscoredetail', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['cpi', cpi ?? null]
  ])
}

export function buildStudyInfoUrl(
  courseId: string,
  classId: string,
  uid: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId) || !isNumericId(uid)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/widget/userStudyInfo/studyInfo', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['uid', uid],
    ['cpi', cpi ?? null]
  ])
}

export interface CourseScoreWeight {
  key: string
  label: string
  weightPercent: number | null
  earnedScore: number | null
  fullScore: number | null
  detail: string | null
}

export interface CourseScoreWeightsPayload {
  weights: CourseScoreWeight[]
  overallScore: number | null
  maxScore: number | null
}

export interface CourseScoreDetail {
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
}

/**
 * PC 学习数据（`stat2-ans.chaoxing.com`）里与成绩无关、但与学习行为有关的统计。
 * 每个字段都允许为 null：平台没返回就是未知，绝不用 0 冒充真实数据。
 */
export interface CourseStudySummary {
  attendanceCount: number | null
  absenceCount: number | null
  totalSignCount: number | null
  attendanceRate: number | null
  homeworkDone: number | null
  homeworkTotal: number | null
  homeworkAvgScore: number | null
  jobDone: number | null
  jobTotal: number | null
  jobRank: number | null
  studentCount: number | null
}

const STUDY_SUMMARY_KEYS = [
  'attendanceCount',
  'absenceCount',
  'totalSignCount',
  'attendanceRate',
  'homeworkDone',
  'homeworkTotal',
  'homeworkAvgScore',
  'jobDone',
  'jobTotal',
  'jobRank',
  'studentCount'
] as const

/** 至少有一项真实数值时才算“有学习数据”，全 null 视为未知。 */
export function hasStudySummaryMetrics(
  summary: CourseStudySummary | null | undefined
): summary is CourseStudySummary {
  if (!summary) return false
  return STUDY_SUMMARY_KEYS.some((key) => summary[key] !== null)
}

export interface CourseScoreOverview {
  courseKey: string
  availability: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
  weights: CourseScoreWeight[]
  warnings: string[]
  /** 教师明确关闭成绩展示（showScore === false）时保留该决定，防止回退路径误展示总评。 */
  scoreHidden?: boolean
  /** PC 学习数据统计；未获取时为 null/缺省，绝不用 0 冒充。 */
  studySummary?: CourseStudySummary | null
}

export interface CourseScoreOverviewInput {
  courseKey: string
  checkedAt: string
  weights?: CourseScoreWeightsPayload | null
  detail?: CourseScoreDetail | null
  selfDetail?: CourseScoreWeightsPayload | null
  studySummary?: CourseStudySummary | null
  warnings?: readonly string[]
}

const WEIGHT_FIELD_KEYS = [
  'weight',
  'weightPercent',
  'weightpercent',
  'proportion',
  'percent',
  'ratio',
  'rate',
  'percentage'
] as const

const WEIGHT_LABEL_KEYS = [
  'name',
  'title',
  'label',
  'weightName',
  'weightname',
  'itemName',
  'itemname',
  'typeName',
  'typename'
] as const

const WEIGHT_KEY_KEYS = ['key', 'id', 'code', 'type', 'itemKey', 'itemkey'] as const
const WEIGHT_EARNED_KEYS = [
  'score',
  'myScore',
  'myscore',
  'earnedScore',
  'earnedscore',
  'userScore',
  'userscore',
  'stuScore',
  'stuscore',
  'gotScore',
  'gotscore'
] as const
const WEIGHT_FULL_KEYS = [
  'fullScore',
  'fullscore',
  'totalScore',
  'totalscore',
  'maxScore',
  'maxscore',
  'scoreFull',
  'scorefull',
  'allScore'
] as const
const OVERALL_SCORE_KEYS = [
  'overallScore',
  'overallscore',
  'totalScore',
  'totalscore',
  'score',
  'myScore',
  'myscore',
  'averageScore',
  'averagescore',
  'avgScore'
] as const
const MAX_SCORE_KEYS = [
  'fullScore',
  'fullscore',
  'maxScore',
  'maxscore',
  'totalFullScore',
  'totalfullscore',
  'scoreFull',
  'scorefull'
] as const

function looksLikeWeightItem(record: UnknownRecord): boolean {
  return (
    readFirstNumber(record, WEIGHT_FIELD_KEYS) !== null ||
    readFirstNumber(record, WEIGHT_EARNED_KEYS) !== null ||
    readFirstString(record, WEIGHT_LABEL_KEYS) !== null
  )
}

function collectRecordArrays(value: unknown, depth: number, out: unknown[][]): void {
  if (depth > 4) return
  const record = asRecord(value)
  if (!record) return
  for (const key of [
    'data',
    'list',
    'weights',
    'weightList',
    'weightlist',
    'scoreList',
    'scorelist',
    'rows',
    'items',
    'result',
    'scoreDetail',
    'scoredetail'
  ] as const) {
    const child = record[key]
    if (Array.isArray(child)) {
      out.push(child)
    } else if (child !== undefined && child !== null) {
      collectRecordArrays(child, depth + 1, out)
    }
  }
}

function parseWeightItems(raw: unknown): CourseScoreWeight[] {
  const arrays: unknown[][] = []
  if (Array.isArray(raw)) arrays.push(raw)
  collectRecordArrays(raw, 0, arrays)

  for (const array of arrays) {
    const records: UnknownRecord[] = []
    for (const item of array) {
      const record = asRecord(item)
      if (record && looksLikeWeightItem(record)) records.push(record)
    }
    if (records.length === 0) continue
    const weights: CourseScoreWeight[] = []
    const seen = new Set<string>()
    records.forEach((record, index) => {
      const weightPercent = readPercentage(readFirstNumber(record, WEIGHT_FIELD_KEYS))
      if (weightPercent === null && readFirstNumber(record, WEIGHT_EARNED_KEYS) === null) return
      const label = readFirstString(record, WEIGHT_LABEL_KEYS) ?? ''
      const explicitKey = readFirstString(record, WEIGHT_KEY_KEYS)
      const key = explicitKey ?? (label ? `weight:${label}` : `weight:${index}`)
      if (seen.has(key)) return
      seen.add(key)
      weights.push({
        key,
        label: label || explicitKey || `成绩项 ${index + 1}`,
        weightPercent: weightPercent ?? 0,
        earnedScore: readScore(readFirstNumber(record, WEIGHT_EARNED_KEYS)),
        fullScore: readScore(readFirstNumber(record, WEIGHT_FULL_KEYS)),
        detail: readFirstString(record, [
          'detail',
          'desc',
          'description',
          'remark',
          'memo',
          'explain'
        ])
      })
    })
    if (weights.length > 0) return weights
  }
  return []
}

/**
 * 解析课程成绩构成（权重页）。
 * 字段命名在平台不同页面间并不统一（weight/proportion、name/title、
 * score/myScore、totalScore），这里只做保守映射；读不到就返回 null。
 */
export function parseScoreWeightsJson(raw: unknown): CourseScoreWeightsPayload | null {
  const root = asRecord(raw)
  if (!root) return null
  const inner = asRecord(root.data)
  const weights = parseWeightItems(raw)
  const overallScore =
    readScore(readFirstNumber(root, OVERALL_SCORE_KEYS)) ??
    readScore(inner ? readFirstNumber(inner, OVERALL_SCORE_KEYS) : null)
  const maxScore =
    readScore(readFirstNumber(root, MAX_SCORE_KEYS)) ??
    readScore(inner ? readFirstNumber(inner, MAX_SCORE_KEYS) : null)
  if (weights.length === 0 && overallScore === null && maxScore === null) return null
  return { weights, overallScore, maxScore }
}

function readRecords(raw: unknown): UnknownRecord[] {
  const records: UnknownRecord[] = []
  const root = asRecord(raw)
  if (!root) return records
  records.push(root)
  const queue: unknown[] = [root.data, root.result, root.score]
  const seen = new Set<unknown>()
  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined || next === null || seen.has(next)) continue
    seen.add(next)
    const record = asRecord(next)
    if (record) {
      records.push(record)
      queue.push(record.data, record.result, record.score, record.detail)
    }
  }
  return records
}

function readProgressPercent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null) return null
  const percent = parsed >= 0 && parsed <= 1 ? parsed * 100 : parsed
  if (!Number.isFinite(percent)) return null
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100
}

/**
 * 解析课程详情页（coursedetails-std-client）的总分/进度。
 * 只返回平台明确给出的数值；三项都没有时返回 null。
 */
export function parseCourseDetailStdJson(raw: unknown): CourseScoreDetail | null {
  const records = readRecords(raw)
  if (records.length === 0) return null
  let overallScore: number | null = null
  let maxScore: number | null = null
  let progressPercent: number | null = null
  for (const record of records) {
    if (overallScore === null) {
      overallScore = readScore(readFirstNumber(record, OVERALL_SCORE_KEYS))
    }
    if (maxScore === null) {
      maxScore = readScore(readFirstNumber(record, MAX_SCORE_KEYS))
    }
    if (progressPercent === null) {
      const rawProgress = record.progress ?? record.progressPercent ?? record.progresspercent
      progressPercent = readProgressPercent(
        rawProgress ?? readFirstNumber(record, ['schedule', 'completeRate', 'finishRate', 'rate'])
      )
    }
  }
  if (overallScore === null && maxScore === null && progressPercent === null) return null
  return { overallScore, maxScore, progressPercent }
}

/**
 * 解析学生成绩明细（selfscoredetail）。结构近似权重页，额外可能返回总分。
 */
export function parseSelfScoreDetailJson(raw: unknown): CourseScoreWeightsPayload | null {
  return parseScoreWeightsJson(raw)
}

/**
 * 合并权重、课程详情与成绩明细，生成 UI 可用的诚实总览。
 * 任何缺失项都写入 warnings，不根据权重反推分数。
 */
export function mergeCourseScoreOverview(input: CourseScoreOverviewInput): CourseScoreOverview {
  const weightsPayload = input.weights ?? null
  const selfPayload = input.selfDetail ?? null
  const detail = input.detail ?? null
  const studySummary = input.studySummary ?? null

  const primaryWeights = weightsPayload?.weights.length
    ? weightsPayload.weights
    : (selfPayload?.weights ?? [])
  const weights: CourseScoreWeight[] = []
  const seen = new Set<string>()
  for (const weight of primaryWeights) {
    if (seen.has(weight.key)) continue
    seen.add(weight.key)
    weights.push(weight)
  }

  const overallScore =
    weightsPayload?.overallScore ?? selfPayload?.overallScore ?? detail?.overallScore ?? null
  const maxScore = weightsPayload?.maxScore ?? selfPayload?.maxScore ?? detail?.maxScore ?? null
  const progressPercent = detail?.progressPercent ?? null

  const warnings: string[] = []
  const pushWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }
  for (const warning of input.warnings ?? []) {
    const trimmed = warning.trim()
    if (trimmed) pushWarning(trimmed)
  }
  if (weights.length === 0) {
    pushWarning('未读取到成绩构成权重，部分课程可能未对学生开放该配置')
  } else if (weights.some((weight) => weight.weightPercent === 0)) {
    pushWarning('部分成绩构成项未返回权重比例')
  }
  if (overallScore === null) pushWarning('课程总评成绩暂未获取')
  if (progressPercent === null) pushWarning('课程学习进度暂未获取')

  let availability: CourseScoreOverview['availability']
  if (
    weights.length === 0 &&
    overallScore === null &&
    maxScore === null &&
    progressPercent === null &&
    !hasStudySummaryMetrics(studySummary)
  ) {
    availability = 'unavailable'
  } else if (warnings.length > 0 || overallScore === null || progressPercent === null) {
    availability = 'partial'
  } else {
    availability = 'ok'
  }

  return {
    courseKey: input.courseKey,
    availability,
    checkedAt: input.checkedAt,
    overallScore,
    maxScore,
    progressPercent,
    weights,
    warnings,
    studySummary
  }
}

// ---------------------------------------------------------------------------
// 3b. PC 学习数据统计（stat2-ans.chaoxing.com，无需移动端签名）
// ---------------------------------------------------------------------------

const STAT2_ANS_HOST = 'stat2-ans.chaoxing.com'
const STAT2_SIGN_URL = 'https://stat2-ans.chaoxing.com/stat2/study-data/sign'
const STAT2_PENC_PATTERN = /^[0-9a-f]{6,128}$/i
const STAT2_ENC_PATTERN = /^[A-Za-z0-9_\-+=/.]{1,512}$/

/** `stuenc` 在真实会话里可能长于 64 字符，先按常规 token 校验，再放宽长度上限。 */
function isStat2EncToken(value: string): boolean {
  if (isPlatformToken(value)) return true
  return STAT2_ENC_PATTERN.test(value)
}

function isStat2PEnc(value: string): boolean {
  return STAT2_PENC_PATTERN.test(value)
}

interface Stat2WeightField {
  /** `data.weight` 与 `data.score` 里的字段名。 */
  key: string
  label: string
  /** `data.score` 里对应的得分字段（默认与 key 相同）。 */
  scoreKey: string
}

const STAT2_WEIGHT_FIELDS: readonly Stat2WeightField[] = [
  { key: 'video', label: '章节任务点', scoreKey: 'video' },
  { key: 'ceyan', label: '章节测验', scoreKey: 'ceyan' },
  { key: 'work', label: '作业', scoreKey: 'work' },
  { key: 'test', label: '考试', scoreKey: 'test' },
  { key: 'attend', label: '签到', scoreKey: 'attend' },
  { key: 'bbs', label: '讨论', scoreKey: 'bbs' },
  { key: 'visitTime', label: '章节学习次数', scoreKey: 'visitTime' },
  { key: 'readTime', label: '阅读', scoreKey: 'readTime' },
  { key: 'active', label: '课堂互动', scoreKey: 'active' },
  { key: 'offline', label: '线下成绩', scoreKey: 'offline' },
  { key: 'pbl', label: '分组任务', scoreKey: 'pbl' },
  { key: 'liveTime', label: '直播', scoreKey: 'liveTime' },
  { key: 'onlineTime', label: '在线学习时长', scoreKey: 'onlineTime' },
  { key: 'aiEvaluate', label: 'AI实践', scoreKey: 'aiEvaluate' },
  { key: 'taskEngine', label: '任务引擎', scoreKey: 'taskEngineScore' }
]

function toUnknownArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  return value as unknown[]
}

/**
 * 权重字段是“百分数”（如 40 表示 40%），不能套用会把 1 放大成 100 的比例换算。
 * 超出 0–100 的值视为结构异常，直接丢弃而不是猜。
 */
function readStat2WeightPercent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0 || parsed > 100) return null
  return Math.round(parsed * 100) / 100
}

function stat2FullScore(weightPercent: number, maxScore: number | null): number | null {
  if (maxScore === null || maxScore <= 0) return null
  if (maxScore === 100) return weightPercent
  return Math.round(((maxScore * weightPercent) / 100) * 100) / 100
}

function stat2Percent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0) return null
  return Math.round(Math.min(100, parsed) * 100) / 100
}

/**
 * `stat2-ans` 的 JSON 通常包一层 `{status, data}`，签到接口则直接返回扁平对象。
 * `status:false` 视为平台明确拒绝，交给调用方给出诚实提示。
 */
function stat2DataRecord(value: unknown): UnknownRecord | null {
  const root = asRecord(value)
  if (!root) return null
  if (readFirstBoolean(root, ['status']) === false) return null
  return asRecord(root.data) ?? root
}

/**
 * 课程页 HTML 里携带的 `t` / `enc` 用于打开 PC 学习数据页；该页 HTML 再给出 `pEnc`。
 * 这是普通页面参数，不涉及任何签名算法。
 */
export function buildStat2StudyDataIndexUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  t?: string | null,
  stuenc?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (t !== undefined && t !== null && t !== '' && !isPlatformToken(t)) return null
  if (stuenc !== undefined && stuenc !== null && stuenc !== '' && !isStat2EncToken(stuenc)) {
    return null
  }
  return buildChaoxingUrl(STAT2_ANS_HOST, '/study-data/index', [
    ['courseid', courseId],
    ['clazzid', clazzId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['t', t ?? null],
    ['stuenc', stuenc ?? null]
  ])
}

/** 从学习数据页 HTML 中读取 `pEnc`（input 元素或内联脚本均可）。 */
export function extractStat2PEnc(html: string): string | null {
  if (typeof html !== 'string' || html === '') return null
  const tags = html.match(/<input\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const id = (readAttribute(tag, 'id') ?? '').toLowerCase()
    const name = (readAttribute(tag, 'name') ?? '').toLowerCase()
    if (id !== 'penc' && name !== 'penc') continue
    const value = (readAttribute(tag, 'value') ?? '').trim()
    if (isStat2PEnc(value)) return value
  }
  const patterns: readonly RegExp[] = [
    /\bpEnc\s*=\s*['"]([^'"]+)['"]/i,
    /\bpEnc\s*:\s*['"]([^'"]+)['"]/i,
    /(?:id|name)\s*=\s*['"]pEnc['"][^>]*value\s*=\s*['"]([^'"]+)['"]/i,
    /value\s*=\s*['"]([0-9a-f]{6,128})['"][^>]*(?:id|name)\s*=\s*['"]pEnc['"]/i
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    const candidate = (match?.[1] ?? '').trim()
    if (isStat2PEnc(candidate)) return candidate
  }
  return null
}

export function buildStat2ScoreUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/score', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc],
    ['fromData', '1']
  ])
}

export function buildStat2JobUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/job', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc]
  ])
}

export function buildStat2WorkUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/work', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc]
  ])
}

/** 签到统计是表单 POST，参数放在请求体里，地址本身不带查询串。 */
export function buildStat2SignUrl(): string {
  return STAT2_SIGN_URL
}

function buildStat2SignForm(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): Record<string, string> | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  const form: Record<string, string> = {
    clazzid: clazzId,
    courseid: courseId,
    ut: 's',
    pEnc
  }
  if (cpi !== '') form.cpi = cpi
  return form
}

/**
 * 解析 PC 学习数据页的成绩 JSON（`stat2/study-data/score`）。
 * - `showScore === false` 时总评分数视为未公开（null），但权重仍然如实保留。
 * - 只有 `data.weight` 里真正大于 0 的权重才算成绩构成项。
 * - `data.weightList` 仅在没有任何权重时作为兜底，其 `value` 是平台给出的
 *   该项得分而不是权重比例，因此不拿来编造百分比。
 */
export function parseStat2ScoreJson(
  raw: unknown
): (CourseScoreWeightsPayload & { showScore: boolean | null }) | null {
  const root = asRecord(raw)
  if (!root) return null
  if (readFirstBoolean(root, ['status']) === false) return null
  const data = asRecord(root.data) ?? root
  const scoreRecord = asRecord(data.score)
  const weightRecord = asRecord(data.weight)
  const showScore = readFirstBoolean(data, ['showScore', 'showscore'])
  const weightCount = weightRecord
    ? readFirstNumber(weightRecord, ['weightCount', 'weightcount'])
    : null
  const maxScore =
    weightCount !== null && weightCount > 0 ? Math.round(weightCount * 100) / 100 : null

  const weights: CourseScoreWeight[] = []
  const seen = new Set<string>()
  const pushWeight = (weight: CourseScoreWeight): void => {
    if (seen.has(weight.key)) return
    seen.add(weight.key)
    weights.push(weight)
  }

  if (weightRecord) {
    for (const field of STAT2_WEIGHT_FIELDS) {
      const weightPercent = readStat2WeightPercent(readFirstNumber(weightRecord, [field.key]))
      if (weightPercent === null || weightPercent <= 0) continue
      const label =
        field.key === 'offline'
          ? (readFirstString(weightRecord, ['offlineName', 'offlinename']) ?? field.label)
          : field.label
      pushWeight({
        key: `stat2:${field.key}`,
        label,
        weightPercent,
        earnedScore: scoreRecord ? readScore(scoreRecord[field.scoreKey]) : null,
        fullScore: stat2FullScore(weightPercent, maxScore),
        detail: null
      })
    }

    const customLists: ReadonlyArray<{ key: string; fallbackLabel: string }> = [
      { key: 'customWeightList', fallbackLabel: '自定义成绩项' },
      { key: 'offlineWeights', fallbackLabel: '线下成绩' }
    ]
    for (const list of customLists) {
      const items = toUnknownArray(weightRecord[list.key])
      items.forEach((item, index) => {
        const record = asRecord(item)
        if (!record) return
        const weightPercent = readStat2WeightPercent(
          readFirstNumber(record, ['value', 'weight', 'weightPercent', 'weightpercent', 'percent'])
        )
        if (weightPercent === null || weightPercent <= 0) return
        const name =
          readFirstString(record, ['name', 'title', 'label', 'weightName', 'weightname']) ??
          list.fallbackLabel
        pushWeight({
          key: `stat2:${list.key}:${name}:${index}`,
          label: name,
          weightPercent,
          earnedScore: readScore(readFirstNumber(record, ['score', 'myScore', 'myscore'])),
          fullScore: stat2FullScore(weightPercent, maxScore),
          detail: null
        })
      })
    }
  }

  if (weights.length === 0) {
    toUnknownArray(data.weightList).forEach((item, index) => {
      const record = asRecord(item)
      if (!record) return
      const label = readFirstString(record, ['name', 'title', 'label']) ?? `成绩项 ${index + 1}`
      const value = readScore(readFirstNumber(record, ['value', 'score', 'myScore']))
      if (value === null) return
      pushWeight({
        key: `stat2:weightList:${label}:${index}`,
        label,
        weightPercent: null,
        earnedScore: value,
        fullScore: null,
        detail: '平台仅返回该项得分，未返回权重比例'
      })
    })
  }

  const overallScore =
    showScore === false ? null : readScore(scoreRecord ? scoreRecord.score : null)
  if (weights.length === 0 && overallScore === null && maxScore === null && showScore !== false) {
    return null
  }
  return { weights, overallScore, maxScore, showScore }
}

function stat2HomeworkAverage(workScore: number | null, receivedNum: number | null): number | null {
  if (workScore === null) return null
  if (receivedNum !== null && receivedNum > 0) return workScore
  if (receivedNum === null && workScore > 0) return workScore
  return null
}

/**
 * 汇总任务点（job）、作业（work）与签到（sign）三个接口。
 *
 * 诚实 0 任务点规则：只有 `publishJobNum > 0` 时才用 `jobPer` / `jobFinishRate`
 * 计算学习进度；没有任务点时进度必须是 null，绝不显示假的 0%。
 */
export function parseStat2StudySummary(input: {
  job?: unknown
  work?: unknown
  sign?: unknown
}): { progressPercent: number | null; summary: CourseStudySummary } | null {
  const job = stat2DataRecord(input.job)
  const work = stat2DataRecord(input.work)
  const sign = stat2DataRecord(input.sign)

  const jobTotal = job ? readFirstNonNegativeInt(job, ['publishJobNum', 'publishjobnum']) : null
  const jobPer = job ? stat2Percent(readFirstNumber(job, ['jobPer', 'jobper'])) : null
  const jobFinishRate = job
    ? readPercentage(readFirstNumber(job, ['jobFinishRate', 'jobfinishrate']))
    : null
  const progressPercent = jobTotal !== null && jobTotal > 0 ? (jobPer ?? jobFinishRate) : null

  const receivedNum = work ? readFirstNonNegativeInt(work, ['receivedNum', 'receivednum']) : null
  const finishCount = work ? readFirstNonNegativeInt(work, ['finishCount', 'finishcount']) : null
  const workScore = work ? readScore(work.workScore) : null

  const summary: CourseStudySummary = {
    attendanceCount: sign
      ? readFirstNonNegativeInt(sign, ['attendanceCount', 'attendancecount'])
      : null,
    absenceCount: sign ? readFirstNonNegativeInt(sign, ['absenceCount', 'absencecount']) : null,
    totalSignCount: sign ? readFirstNonNegativeInt(sign, ['allCount', 'allcount']) : null,
    attendanceRate: sign ? stat2Percent(readFirstNumber(sign, ['signPer', 'signper'])) : null,
    homeworkDone: finishCount,
    homeworkTotal: receivedNum,
    homeworkAvgScore: stat2HomeworkAverage(workScore, receivedNum),
    jobDone: job ? readFirstNonNegativeInt(job, ['job']) : null,
    jobTotal,
    jobRank: job ? readFirstNonNegativeInt(job, ['jobRank', 'jobrank']) : null,
    studentCount: job ? readFirstNonNegativeInt(job, ['studentCount', 'studentcount']) : null
  }

  if (!hasStudySummaryMetrics(summary) && progressPercent === null) return null
  return { progressPercent, summary }
}

// ---------------------------------------------------------------------------
// 4. 课程公告 / 消息
// ---------------------------------------------------------------------------

export function buildCourseMessagesUrl(
  clazzId: string,
  limit: number = 20,
  offset: number = 0
): string | null {
  if (!isNumericId(clazzId)) return null
  const safeLimit = Number.isFinite(limit)
    ? Math.min(MAX_MESSAGES_LIMIT, Math.max(1, Math.trunc(limit)))
    : 20
  const safeOffset = Number.isFinite(offset) ? Math.min(10_000, Math.max(0, Math.trunc(offset))) : 0
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/courseapi/msg-list', [
    ['clazzid', clazzId],
    ['limit', String(safeLimit)],
    ['offset', String(safeOffset)]
  ])
}

function collectMessageItems(raw: unknown): UnknownRecord[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is UnknownRecord => asRecord(item) !== null)
  }
  const root = asRecord(raw)
  if (!root) return []
  const candidates: unknown[] = [
    root.data,
    root.list,
    root.msgList,
    root.msglist,
    root.messages,
    root.items,
    root.result
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter((item): item is UnknownRecord => asRecord(item) !== null)
    }
    const record = asRecord(candidate)
    if (!record) continue
    for (const key of [
      'list',
      'msgList',
      'msglist',
      'messages',
      'items',
      'data',
      'rows'
    ] as const) {
      const nested = record[key]
      if (Array.isArray(nested)) {
        return nested.filter((item): item is UnknownRecord => asRecord(item) !== null)
      }
    }
  }
  return []
}

/**
 * 解析课程消息列表为 StudyNext 的通知结构。
 * externalId 固定为 `course-msg:<平台消息 id>`；缺少 id 的条目直接跳过，
 * 避免生成不稳定的通知主键。
 */
export function parseCourseMessagesJson(
  raw: unknown,
  courseName?: string | null
): ChaoxingNoticeRecord[] {
  const items = collectMessageItems(raw)
  const result: ChaoxingNoticeRecord[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const messageId = readFirstString(item, [
      'id',
      'msgId',
      'msgid',
      'messageId',
      'messageid',
      'uuid'
    ])
    if (!messageId) continue
    const title = readFirstString(item, ['title', 'subject', 'msgTitle', 'msgtitle', 'name'])
    if (!title) continue
    const externalId = `course-msg:${messageId}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const bodySource = readFirstString(item, [
      'content',
      'body',
      'msgContent',
      'msgcontent',
      'text'
    ])
    const body = bodySource ? normalizeWhitespace(stripTags(bodySource)).slice(0, 500) : ''
    const sender = readFirstString(item, [
      'createrName',
      'creatername',
      'sender',
      'senderName',
      'sendername',
      'userName',
      'username',
      'teacherName'
    ])
    const publishedAt =
      toIsoTimestamp(
        item.publishTime ??
          item.sendTime ??
          item.createTime ??
          item.insertTime ??
          item.msgTime ??
          item.time
      ) ?? ''
    const readValue = readFirstBoolean(item, ['isread', 'isRead', 'read', 'hasRead'])
    const url = safeHttpsUrl(readFirstString(item, ['url', 'link', 'msgUrl', 'msgurl']))
    const explicitCourseName = readFirstString(item, ['courseName', 'coursename'])
    const resolvedCourseName = explicitCourseName ?? courseName ?? null
    result.push({
      externalId,
      title,
      body,
      category: resolvedCourseName ? 'course' : 'notice',
      sender: sender ?? null,
      courseName: resolvedCourseName,
      publishedAt,
      read: readValue,
      url
    })
  }
  return result
}

// ---------------------------------------------------------------------------
// 5. 学期列表与作业/考试红点探针
// ---------------------------------------------------------------------------

export function buildSemesterListUrl(): string {
  return 'https://mooc1-api.chaoxing.com/mycourse/getsemesterlist'
}

export interface ChaoxingSemesterRecord {
  id: string
  name: string
  current: boolean
}

function collectSemesterItems(raw: unknown): UnknownRecord[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is UnknownRecord => asRecord(item) !== null)
  }
  const root = asRecord(raw)
  if (!root) return []
  for (const candidate of [root.data, root.list, root.semesters, root.semesterList, root.result]) {
    if (Array.isArray(candidate)) {
      return candidate.filter((item): item is UnknownRecord => asRecord(item) !== null)
    }
    const record = asRecord(candidate)
    if (!record) continue
    for (const key of ['list', 'semesters', 'semesterList', 'data', 'items'] as const) {
      const nested = record[key]
      if (Array.isArray(nested)) {
        return nested.filter((item): item is UnknownRecord => asRecord(item) !== null)
      }
    }
  }
  return []
}

export function parseSemesterListJson(raw: unknown): ChaoxingSemesterRecord[] {
  const items = collectSemesterItems(raw)
  const result: ChaoxingSemesterRecord[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const id = readFirstString(item, ['id', 'semesterId', 'semesterid', 'termId', 'termid'])
    const name = readFirstString(item, ['name', 'semesterName', 'semestername', 'title', 'term'])
    if (!id || !name || seen.has(id)) continue
    seen.add(id)
    result.push({
      id,
      name,
      current:
        readFirstBoolean(item, ['current', 'isCurrent', 'iscurrent', 'selected', 'active']) === true
    })
  }
  return result
}

export function buildWorkExamRedpointUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/api/workexam/redpoint', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['cpi', cpi ?? null]
  ])
}

export function parseWorkExamRedpointJson(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : null
  }
  if (typeof raw === 'string') {
    const parsed = readNumberValue(raw)
    return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : null
  }
  const root = asRecord(raw)
  if (!root) return null
  const records: UnknownRecord[] = [root]
  const inner = asRecord(root.data)
  if (inner) records.push(inner)
  const deep = inner ? asRecord(inner.data) : null
  if (deep) records.push(deep)
  for (const record of records) {
    const value = readFirstNumber(record, [
      'redpoint',
      'count',
      'num',
      'total',
      'unread',
      'pending',
      'pendingCount',
      'pendingcount'
    ])
    if (value !== null && value >= 0) return Math.trunc(value)
  }
  return null
}

export function buildTaskStatusUrl(classId: string, qtype: string = 'work,exam'): string | null {
  if (!isNumericId(classId)) return null
  const tokens = qtype
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
  if (tokens.length === 0) return null
  const safeTypes = tokens.filter((token) => /^(work|exam|notice|activity)$/.test(token))
  if (safeTypes.length !== tokens.length) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/api/task-status', [
    ['classid', classId],
    ['qtype', safeTypes.join(',')]
  ])
}

export interface ChaoxingTaskStatus {
  pendingWorkCount: number | null
  pendingExamCount: number | null
}

function readCountFrom(value: unknown): number | null {
  if (typeof value === 'number') return value >= 0 ? Math.trunc(value) : null
  if (typeof value === 'string') {
    const parsed = readNumberValue(value)
    return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : null
  }
  const record = asRecord(value)
  if (!record) return null
  return readFirstNonNegativeInt(record, [
    'count',
    'num',
    'total',
    'pending',
    'pendingCount',
    'pendingcount',
    'redpoint',
    'value'
  ])
}

/**
 * 解析 task-status 探针。返回 null 表示响应结构无法识别；
 * 字段为 null 表示平台没有给出该项计数（区别于真实的 0）。
 */
export function parseTaskStatusJson(raw: unknown): ChaoxingTaskStatus | null {
  const root = asRecord(raw)
  const arrays: unknown[][] = []
  if (Array.isArray(raw)) arrays.push(raw)
  if (root) {
    for (const key of ['data', 'list', 'items', 'result', 'status'] as const) {
      const child = root[key]
      if (Array.isArray(child)) {
        arrays.push(child)
      } else {
        const record = asRecord(child)
        if (record) {
          for (const nestedKey of ['list', 'items', 'data'] as const) {
            const nested = record[nestedKey]
            if (Array.isArray(nested)) arrays.push(nested)
          }
        }
      }
    }
  }

  for (const array of arrays) {
    let pendingWorkCount: number | null = null
    let pendingExamCount: number | null = null
    let recognized = false
    for (const item of array) {
      const record = asRecord(item)
      if (!record) continue
      const type = readFirstString(record, ['type', 'qtype', 'name', 'key'])
      const count = readCountFrom(record)
      if (count === null) continue
      if (type && /work|作业/i.test(type) && pendingWorkCount === null) {
        pendingWorkCount = count
        recognized = true
      } else if (type && /exam|考试/i.test(type) && pendingExamCount === null) {
        pendingExamCount = count
        recognized = true
      }
    }
    if (recognized) return { pendingWorkCount, pendingExamCount }
  }

  if (!root) return null
  const records: UnknownRecord[] = [root]
  const inner = asRecord(root.data)
  if (inner) records.push(inner)
  for (const record of records) {
    let pendingWorkCount: number | null = null
    let pendingExamCount: number | null = null
    for (const [key, value] of Object.entries(record)) {
      const count = readCountFrom(value)
      if (count === null) continue
      const normalized = key.toLowerCase()
      if (normalized.includes('work') && pendingWorkCount === null) pendingWorkCount = count
      if (normalized.includes('exam') && pendingExamCount === null) pendingExamCount = count
    }
    if (pendingWorkCount !== null || pendingExamCount !== null) {
      return { pendingWorkCount, pendingExamCount }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 6. 移动 H5 作业/考试页面兜底解析
// ---------------------------------------------------------------------------

export function buildMobileWorkListUrl(courseId: string, classId: string): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  return buildChaoxingUrl('mooc1.chaoxing.com', '/phone/moocAnalysis/workList', [
    ['courseid', courseId],
    ['clazzid', classId]
  ])
}

export function buildMobileExamListUrl(courseId: string, classId: string): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  return buildChaoxingUrl('mooc1.chaoxing.com', '/phone/moocAnalysis/examList', [
    ['courseid', courseId],
    ['clazzid', classId]
  ])
}

export interface ChaoxingMobileWorkRecord {
  externalId: string
  title: string
  courseName: string | null
  statusText: string | null
  dueAt: string | null
  score: string | null
  fullScore: string | null
  sourceUrl: string | null
}

interface MobileListItem {
  block: string
  href: string | null
  title: string
}

function isBlockedOrLoginPage(html: string): boolean {
  if (WAF_BODY_PATTERN.test(html)) return true
  if (LOGIN_PAGE_PATTERN.test(html)) return true
  return html.includes('没有此页面访问权限') || html.includes('無此頁面訪問權限')
}

function resolveMobileHref(rawHref: string | null, baseUrl: string | undefined): string | null {
  if (!rawHref) return null
  const trimmed = rawHref.trim()
  if (!trimmed || /^(javascript:|#)/i.test(trimmed)) return null
  try {
    const url = new URL(trimmed, baseUrl ?? 'https://mooc1.chaoxing.com/')
    return safeHttpsUrl(url.toString())
  } catch {
    return null
  }
}

function readQueryParam(rawUrl: string | null, names: readonly string[]): string | null {
  if (!rawUrl) return null
  try {
    const url = new URL(rawUrl)
    for (const name of names) {
      const value = url.searchParams.get(name)
      if (value && /^[A-Za-z0-9_-]{1,64}$/.test(value)) return value
    }
  } catch {
    return null
  }
  return null
}

function readOnclickTarget(block: string): string | null {
  const match = block.match(/(?:location\.href|window\.location)\s*=\s*['"]([^'"]+)['"]/i)
  return match?.[1] ?? null
}

function collectMobileListItems(html: string): MobileListItem[] {
  const items: MobileListItem[] = []
  const blockPattern = /<li\b[^>]*>([\s\S]*?)<\/li>/gi
  for (const match of html.matchAll(blockPattern)) {
    const block = match[0]
    const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block)
    const href = anchor ? readAttribute(anchor[1] ?? '', 'href') : null
    const anchorText = anchor ? normalizeWhitespace(stripTags(anchor[2] ?? '')) : ''
    const titleAttr = anchor ? readAttribute(anchor[1] ?? '', 'title') : null
    const blockTitle =
      anchorText ||
      (titleAttr ? normalizeWhitespace(decodeEntities(titleAttr)) : '') ||
      normalizeWhitespace(stripTags(readAttribute(block, 'title') ?? '')) ||
      normalizeWhitespace(stripTags(readAttribute(block, 'aria-label') ?? ''))
    if (!blockTitle) continue
    items.push({ block, href, title: blockTitle })
  }
  return items
}

function readDueAt(block: string): string | null {
  const match =
    /(?:截止时间|截止日期|截止|结束时间)\s*[:：]?\s*(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{1,2}):(\d{2}))?/.exec(
      block
    )
  if (!match) return null
  const hour = (match[4] ?? '23').padStart(2, '0')
  const minute = (match[5] ?? '59').padStart(2, '0')
  return toIsoTimestamp(`${match[1]}-${match[2]}-${match[3]} ${hour}:${minute}`)
}

function readStatusText(block: string): string | null {
  const text = normalizeWhitespace(stripTags(block))
  const match =
    /(待批阅|待评阅|已批阅|已评阅|已提交|未提交|已完成|未完成|进行中|未开始|未参加|已参加|待参加)/.exec(
      text
    )
  return match?.[1] ?? null
}

function readScoreText(block: string, labels: RegExp): string | null {
  const text = normalizeWhitespace(stripTags(block))
  const match = labels.exec(text)
  if (!match) return null
  const value = match[1]
  if (!value || !/^\d+(?:\.\d+)?$/.test(value)) return null
  return value
}

/**
 * 解析移动端作业列表 HTML（桌面 mooc2 页签名失效时的只读兜底）。
 * 页面结构不稳定，解析失败时返回空数组；不推算提交状态或成绩。
 */
export function parseMobileWorkListHtml(
  html: string,
  baseUrl?: string
): ChaoxingMobileWorkRecord[] {
  if (!html || isBlockedOrLoginPage(html)) return []
  const records: ChaoxingMobileWorkRecord[] = []
  const seen = new Set<string>()
  for (const item of collectMobileListItems(html)) {
    const sourceUrl = resolveMobileHref(item.href ?? readOnclickTarget(item.block), baseUrl)
    const workId = readQueryParam(sourceUrl, ['workId', 'workid', 'work_id', 'id'])
    const statusText = readStatusText(item.block)
    const dueAt = readDueAt(item.block)
    const externalId = workId
      ? `mobile-work:${workId}`
      : `mobile-work:${hashString(`${item.title}|${dueAt ?? ''}|${statusText ?? ''}`)}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    records.push({
      externalId,
      title: item.title,
      courseName: null,
      statusText,
      dueAt,
      score: readScoreText(item.block, /(?:得分|成绩)\s*[:：]?\s*(\d+(?:\.\d+)?)/),
      fullScore: readScoreText(item.block, /(?:满分|总分)\s*[:：]?\s*(\d+(?:\.\d+)?)/),
      sourceUrl
    })
  }
  return records
}

function readExamRange(block: string): { startAt: string | null; endAt: string | null } {
  const text = normalizeWhitespace(stripTags(block))
  const range =
    /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\s*(?:至|~|-|—)\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/.exec(
      text
    )
  if (range) {
    return {
      startAt: toIsoTimestamp(`${range[1]} ${range[2]}`),
      endAt: toIsoTimestamp(`${range[3]} ${range[4]}`)
    }
  }
  const single = /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/.exec(text)
  if (!single) return { startAt: null, endAt: null }
  return { startAt: toIsoTimestamp(`${single[1]} ${single[2]}`), endAt: null }
}

/**
 * 解析移动端考试列表 HTML。只填充页面真实出现的时间/状态/分数，
 * 其余字段保持 null，避免把未知考试写成“未参加”。
 */
export function parseMobileExamListHtml(html: string, baseUrl?: string): ChaoxingExamRecord[] {
  if (!html || isBlockedOrLoginPage(html)) return []
  const records: ChaoxingExamRecord[] = []
  const seen = new Set<string>()
  for (const item of collectMobileListItems(html)) {
    const sourceUrl = resolveMobileHref(item.href ?? readOnclickTarget(item.block), baseUrl)
    const examId = readQueryParam(sourceUrl, [
      'examId',
      'examid',
      'exam_id',
      'testid',
      'testId',
      'id'
    ])
    const { startAt, endAt } = readExamRange(item.block)
    const externalId = examId
      ? `mobile-exam:${examId}`
      : `mobile-exam:${hashString(`${item.title}|${startAt ?? ''}`)}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const text = normalizeWhitespace(stripTags(item.block))
    const durationMatch = /(\d{1,4})\s*分钟/.exec(text)
    const duration = durationMatch ? Number.parseInt(durationMatch[1] ?? '', 10) : NaN
    records.push({
      externalId,
      title: item.title,
      courseName: null,
      startAt,
      endAt,
      durationMinutes: Number.isFinite(duration) ? duration : null,
      examStatus: readStatusText(item.block) ?? '',
      answerStatus: '',
      score: readScoreText(item.block, /(?:得分|成绩)\s*[:：]?\s*(\d+(?:\.\d+)?)/),
      mode: null,
      sourceUrl
    })
  }
  return records
}

// ---------------------------------------------------------------------------
// 只读客户端
// ---------------------------------------------------------------------------

export interface ChaoxingCourseScope {
  courseId: string
  clazzId: string
  cpi?: string | null
  courseName?: string | null
}
export interface ChaoxingCourseMessageOptions {
  limit?: number
  offset?: number
  signal?: AbortSignal
}

function emptyResult<T>(warnings: string[]): ChaoxingCookieResult<T> {
  return { ok: false, status: null, url: null, value: null, warnings }
}

function mergeWarnings(...groups: Array<readonly string[]>): string[] {
  const merged: string[] = []
  for (const group of groups) {
    for (const warning of group) {
      const trimmed = warning.trim()
      if (trimmed && !merged.includes(trimmed)) merged.push(trimmed)
    }
  }
  return merged
}

function httpFailureWarning(status: number): string {
  if (status === 401 || status === 403) return `学习通返回 ${status}，登录状态可能已失效`
  if (status === 404) return '学习通接口不存在或已改版（HTTP 404）'
  if (status === 429) return '学习通限流（HTTP 429），请稍后再试'
  return `学习通接口返回 HTTP ${status}`
}

/**
 * 只读 Cookie 客户端。所有方法都不抛异常：失败以 `ok:false` + warnings 返回，
 * 让 UI 能显示诚实的“未同步/不可用”状态。
 */
export class ChaoxingCookieApiClient {
  private readonly requestGapMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>
  private lastRequestAt = 0
  private hasRequested = false

  constructor(
    private readonly transport: ChaoxingCookieTransport,
    options: ChaoxingCookieApiClientOptions = {}
  ) {
    this.requestGapMs = Math.max(0, options.requestGapMs ?? 200)
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  async fetchChapterGear(
    clazzId: string,
    cpi?: string | null,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingChapterList>> {
    const url = buildChapterGearUrl(clazzId, cpi)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    return this.getJson(url, parseChapterGearJson, '章节结构', options)
  }

  async fetchKnowledgeNode(
    knowledgeId: string,
    courseId: string,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingChapterList>> {
    const url = buildKnowledgeNodeUrl(knowledgeId, courseId)
    if (!url) return emptyResult(['知识点 ID 无效，已拒绝请求'])
    return this.getJson(url, parseChapterGearJson, '知识点结构', options)
  }

  async fetchNodeJobStatusForCourse(
    scope: ChaoxingCourseScope & { userId: string },
    nodeIds: readonly string[],
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<Map<string, ChaoxingNodeJobStatus>>> {
    const form = buildNodeJobStatusForm({
      nodes: nodeIds,
      cpi: scope.cpi ?? '',
      userId: scope.userId,
      clazzId: scope.clazzId,
      courseId: scope.courseId
    })
    if (!form) return emptyResult(['节点任务点请求参数无效，已拒绝请求'])
    return this.postFormJson(
      buildNodeJobStatusUrl(),
      form,
      parseNodeJobStatusJson,
      '任务点状态',
      options
    )
  }

  async fetchAnanasPdfStatus(
    objectId: string,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<AnanasPdfStatus>> {
    const url = buildAnanasStatusUrl(objectId)
    if (!url) return emptyResult(['文档 objectId 无效，已拒绝请求'])
    return this.getJson(url, (raw) => parseAnanasPdfStatus(raw, objectId), '文档状态', {
      ...options,
      referer: options.referer ?? ANANAS_PDF_REFERER
    })
  }

  async fetchScoreWeights(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions & { host?: string } = {}
  ): Promise<ChaoxingCookieResult<CourseScoreWeightsPayload>> {
    const url = buildScoreWeightsUrl(scope.courseId, scope.clazzId, options.host)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getJson(url, parseScoreWeightsJson, '成绩权重', options)
  }

  async fetchCourseDetailStd(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreDetail>> {
    const url = buildCourseDetailStdUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getJson(url, parseCourseDetailStdJson, '课程总分', options)
  }

  async fetchSelfScoreDetail(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreWeightsPayload>> {
    const url = buildSelfScoreDetailUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getJson(url, parseSelfScoreDetailJson, '成绩明细', options)
  }

  async fetchStudyInfo(
    scope: ChaoxingCourseScope & { userId: string },
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreDetail>> {
    const url = buildStudyInfoUrl(scope.courseId, scope.clazzId, scope.userId, scope.cpi)
    if (!url) return emptyResult(['课程或用户 ID 无效，已拒绝请求'])
    return this.getJson(url, parseCourseDetailStdJson, '学习进度', options)
  }

  /**
   * 通过 PC 学习数据页（`stat2-ans.chaoxing.com`）读取成绩构成与学习统计。
   *
   * 流程（全部只读，无任何签名算法）：
   * 1. 打开 `/study-data/index`，从 HTML 里读出页面自己的 `pEnc`；
   * 2. 用同源 `Referer` 分别请求 score / job / work / sign；
   * 3. 任何一个子接口失败都只影响它自己，不会丢弃其他已成功的数据。
   *
   * 入口页或 `pEnc` 缺失时返回 null；其余情况返回诚实的 overview。
   */
  async fetchPcStudyDataOverview(
    scope: ChaoxingCourseScope & { t?: string | null; stuenc?: string | null },
    options: ChaoxingCookieCallOptions = {}
  ): Promise<CourseScoreOverview | null> {
    throwIfAborted(options.signal)
    const cpi = scope.cpi ?? ''
    const indexUrl = buildStat2StudyDataIndexUrl(
      scope.courseId,
      scope.clazzId,
      cpi,
      scope.t ?? null,
      scope.stuenc ?? null
    )
    if (!indexUrl) return null

    const indexResponse = await this.request(indexUrl, undefined, '学习数据入口', options, 'text')
    throwIfAborted(options.signal)
    if (!indexResponse.ok || indexResponse.body === null) return null
    const pEnc = extractStat2PEnc(indexResponse.body)
    if (!pEnc) return null

    const subOptions: ChaoxingCookieCallOptions = {
      referer: indexUrl,
      ...(options.signal ? { signal: options.signal } : {})
    }

    const scoreResult = await this.getStat2Json(
      buildStat2ScoreUrl(scope.courseId, scope.clazzId, cpi, pEnc),
      undefined,
      '成绩构成',
      subOptions,
      parseStat2ScoreJson
    )
    throwIfAborted(options.signal)
    const jobResult = await this.getStat2Json(
      buildStat2JobUrl(scope.courseId, scope.clazzId, cpi, pEnc),
      undefined,
      '任务点统计',
      subOptions,
      (raw) => stat2DataRecord(raw)
    )
    throwIfAborted(options.signal)
    const workResult = await this.getStat2Json(
      buildStat2WorkUrl(scope.courseId, scope.clazzId, cpi, pEnc),
      undefined,
      '作业统计',
      subOptions,
      (raw) => stat2DataRecord(raw)
    )
    throwIfAborted(options.signal)
    const signForm = buildStat2SignForm(scope.courseId, scope.clazzId, cpi, pEnc)
    const signResult =
      signForm === null
        ? { value: null, warning: '签到统计请求参数无效' }
        : await this.getStat2Json(buildStat2SignUrl(), signForm, '签到统计', subOptions, (raw) =>
            stat2DataRecord(raw)
          )
    throwIfAborted(options.signal)

    const study = parseStat2StudySummary({
      job: jobResult.value,
      work: workResult.value,
      sign: signResult.value
    })
    const studySummary = study && hasStudySummaryMetrics(study.summary) ? study.summary : null
    const weights = scoreResult.value?.weights ?? []
    const scoreHidden = scoreResult.value?.showScore === false
    const overallScore = scoreHidden ? null : (scoreResult.value?.overallScore ?? null)
    const maxScore = scoreResult.value?.maxScore ?? null
    const progressPercent = study?.progressPercent ?? null

    const warnings = mergeWarnings(
      [scoreResult.warning, jobResult.warning, workResult.warning, signResult.warning].filter(
        (warning): warning is string => warning !== null
      )
    )
    const pushWarning = (message: string): void => {
      if (!warnings.includes(message)) warnings.push(message)
    }
    if (scoreHidden) {
      pushWarning('教师暂未向学生公开本课程总评分数')
    } else if (overallScore === null) {
      pushWarning('课程总评成绩暂未获取')
    }
    if (weights.length === 0) {
      pushWarning('未读取到成绩构成权重，部分课程可能未对学生开放该配置')
    }
    if (progressPercent === null) {
      pushWarning(
        studySummary?.jobTotal === 0 ? '本课程暂无任务点，学习进度不适用' : '课程学习进度暂未获取'
      )
    }

    const hasAnyData =
      scoreHidden ||
      weights.length > 0 ||
      overallScore !== null ||
      maxScore !== null ||
      progressPercent !== null ||
      studySummary !== null

    let availability: CourseScoreOverview['availability']
    if (!hasAnyData) {
      availability = 'unavailable'
    } else if (warnings.length > 0 || overallScore === null || progressPercent === null) {
      availability = 'partial'
    } else {
      availability = 'ok'
    }

    return {
      courseKey: `${scope.courseId}:${scope.clazzId}`,
      availability,
      checkedAt: new Date(this.now()).toISOString(),
      overallScore,
      maxScore,
      progressPercent,
      weights,
      warnings,
      ...(scoreHidden ? { scoreHidden: true } : {}),
      studySummary
    }
  }

  async fetchCourseMessages(
    scope: ChaoxingCourseScope,
    options: ChaoxingCourseMessageOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingNoticeRecord[]>> {
    const url = buildCourseMessagesUrl(scope.clazzId, options.limit, options.offset)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    const result = await this.getJson(
      url,
      (raw) => {
        const notices = parseCourseMessagesJson(raw, scope.courseName)
        return notices.length > 0 ? notices : null
      },
      '课程公告',
      options
    )
    if (result.value !== null) return result
    return {
      ...result,
      value: null,
      warnings: mergeWarnings(result.warnings, ['未解析到课程公告'])
    }
  }

  async fetchSemesterList(
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingSemesterRecord[]>> {
    return this.getJson(
      buildSemesterListUrl(),
      (raw) => {
        const semesters = parseSemesterListJson(raw)
        return semesters.length > 0 ? semesters : null
      },
      '学期列表',
      options
    )
  }

  async fetchWorkExamRedpoint(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<number>> {
    const url = buildWorkExamRedpointUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getJson(url, parseWorkExamRedpointJson, '作业考试红点', options)
  }

  async fetchTaskStatus(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingTaskStatus>> {
    const url = buildTaskStatusUrl(scope.clazzId)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    return this.getJson(url, parseTaskStatusJson, '任务状态', options)
  }

  async fetchMobileWorkList(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingMobileWorkRecord[]>> {
    const url = buildMobileWorkListUrl(scope.courseId, scope.clazzId)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getText(
      url,
      (html) => {
        const records = parseMobileWorkListHtml(html, url)
        return records.length > 0 ? records : null
      },
      '移动端作业列表',
      options
    )
  }

  async fetchMobileExamList(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingExamRecord[]>> {
    const url = buildMobileExamListUrl(scope.courseId, scope.clazzId)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.getText(
      url,
      (html) => {
        const records = parseMobileExamListHtml(html, url)
        return records.length > 0 ? records : null
      },
      '移动端考试列表',
      options
    )
  }

  /**
   * 单个 stat2 子接口的隔离请求：任何失败（含传输异常、非 JSON、结构未识别）
   * 都只返回一条 warning，不影响其他子接口已经拿到的数据。
   */
  private async getStat2Json<T>(
    url: string | null,
    form: Record<string, string> | undefined,
    label: string,
    options: ChaoxingCookieCallOptions,
    parse: (raw: unknown) => T | null
  ): Promise<{ value: T | null; warning: string | null }> {
    if (!url) return { value: null, warning: `${label}地址无效` }
    if (form !== undefined && !this.transport.postForm) {
      return { value: null, warning: `${label}需要 POST 表单请求，当前会话传输不支持` }
    }
    try {
      const response = await this.request(url, form, label, options, 'json')
      if (!response.ok || response.body === null) {
        return { value: null, warning: response.warnings[0] ?? `${label}暂未获取` }
      }
      let payload: unknown
      try {
        payload = JSON.parse(response.body)
      } catch {
        return { value: null, warning: `${label}响应不是有效 JSON` }
      }
      const value = parse(payload)
      if (value === null) {
        const deniedMessage = extractPermissionDeniedMessage(payload)
        return {
          value: null,
          warning: deniedMessage
            ? `${label}暂未对当前 Web 会话开放（${deniedMessage}），可在官方页面查看`
            : `${label}响应结构未识别`
        }
      }
      return { value, warning: null }
    } catch (error) {
      const message = error instanceof Error ? error.message : '请求失败'
      return { value: null, warning: `${label}请求失败：${message}` }
    }
  }

  private async getJson<T>(
    url: string,
    parse: (raw: unknown) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    const response = await this.request(url, undefined, label, options, 'json')
    if (!response.ok || response.body === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: response.warnings
      }
    }
    let payload: unknown
    try {
      payload = JSON.parse(response.body)
    } catch {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [`${label}响应不是有效 JSON`])
      }
    }
    const value = parse(payload)
    if (value === null) {
      const deniedMessage = extractPermissionDeniedMessage(payload)
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [
          deniedMessage
            ? `${label}暂未对当前 Web 会话开放（${deniedMessage}），可在官方页面查看`
            : `${label}响应结构未识别`
        ])
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url,
      value,
      warnings: response.warnings
    }
  }

  private async postFormJson<T>(
    url: string,
    form: Record<string, string>,
    parse: (raw: unknown) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    if (!this.transport.postForm) {
      return emptyResult([`${label}需要 POST 表单请求，当前会话传输不支持`])
    }
    const response = await this.request(url, form, label, options, 'json')
    if (!response.ok || response.body === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: response.warnings
      }
    }
    let payload: unknown
    try {
      payload = JSON.parse(response.body)
    } catch {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [`${label}响应不是有效 JSON`])
      }
    }
    const value = parse(payload)
    if (value === null) {
      const deniedMessage = extractPermissionDeniedMessage(payload)
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [
          deniedMessage
            ? `${label}暂未对当前 Web 会话开放（${deniedMessage}），可在官方页面查看`
            : `${label}响应结构未识别`
        ])
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url,
      value,
      warnings: response.warnings
    }
  }

  private async getText<T>(
    url: string,
    parse: (body: string) => T | null,
    label: string,
    options: ChaoxingCookieCallOptions
  ): Promise<ChaoxingCookieResult<T>> {
    const response = await this.request(url, undefined, label, options, 'text')
    if (!response.ok || response.body === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: response.warnings
      }
    }
    const value = parse(response.body)
    if (value === null) {
      return {
        ok: false,
        status: response.status,
        url: response.url,
        value: null,
        warnings: mergeWarnings(response.warnings, [`${label}未解析到条目`])
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url,
      value,
      warnings: response.warnings
    }
  }

  private async request(
    url: string,
    form: Record<string, string> | undefined,
    label: string,
    options: ChaoxingCookieCallOptions,
    expect: 'json' | 'text'
  ): Promise<{
    ok: boolean
    status: number | null
    url: string | null
    body: string | null
    warnings: string[]
  }> {
    if (!isSafeHttpsUrl(url)) {
      return {
        ok: false,
        status: null,
        url: null,
        body: null,
        warnings: ['请求地址不在学习通 HTTPS 白名单内，已拒绝']
      }
    }
    if (options.signal?.aborted) {
      return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
    }
    await this.waitForGap()
    if (options.signal?.aborted) {
      return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
    }

    let response: ChaoxingCookieHttpResponse
    try {
      const requestOptions: ChaoxingCookieRequestOptions = {
        accept: DEFAULT_ACCEPT,
        referer: options.referer ?? DEFAULT_REFERER,
        ...(options.signal ? { signal: options.signal } : {})
      }
      const postForm = this.transport.postForm
      if (form && postForm) {
        response = await postForm.call(this.transport, url, form, requestOptions)
      } else {
        response = await this.transport.get(url, requestOptions)
      }
    } catch (error) {
      if (options.signal?.aborted) {
        return { ok: false, status: null, url, body: null, warnings: ['操作已取消'] }
      }
      const message = error instanceof Error ? error.message : '网络请求失败'
      return {
        ok: false,
        status: null,
        url,
        body: null,
        warnings: [`${label}请求失败：${message}`]
      }
    }

    if (!response.ok || response.status >= 400) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: [httpFailureWarning(response.status)]
      }
    }
    const body = response.body ?? ''
    if (WAF_BODY_PATTERN.test(body)) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: ['学习通返回安全验证页，请本人在 Portal 完成验证后重试']
      }
    }
    if (expect === 'json' && /^\s*</.test(body)) {
      return {
        ok: false,
        status: response.status,
        url: response.url || url,
        body: null,
        warnings: [`${label}返回 HTML 页面，可能已被重定向到登录/验证页`]
      }
    }
    return {
      ok: true,
      status: response.status,
      url: response.url || url,
      body,
      warnings: []
    }
  }

  private async waitForGap(): Promise<void> {
    if (this.requestGapMs <= 0) {
      this.lastRequestAt = this.now()
      return
    }
    const elapsed = this.now() - this.lastRequestAt
    if (this.hasRequested && elapsed < this.requestGapMs) {
      await this.sleep(this.requestGapMs - elapsed)
    }
    this.lastRequestAt = this.now()
    this.hasRequested = true
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const error = new Error('操作已取消')
  error.name = 'AbortError'
  throw error
}

function extractPermissionDeniedMessage(payload: unknown): string | null {
  const record = asRecord(payload)
  if (!record) return null
  const explicitlyDenied =
    record.result === 0 || record.result === '0' || record.status === false || record.code === 403
  if (!explicitlyDenied) return null
  const msg = readFirstString(record, ['msg', 'message', 'errorMsg', 'errMsg'])
  if (!msg || !PERMISSION_DENIED_MSG_PATTERN.test(msg)) return null
  return msg
}
