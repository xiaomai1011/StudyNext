import type {
  JwxtRedactedSkeletonReport,
  JwxtSkeletonForm,
  JwxtSkeletonFormField,
  JwxtSkeletonOutlineNode,
  JwxtSkeletonTable
} from '@shared/jwxt-contract'
import { detectJwxtAdapterHintFromHtml } from '@shared/jwxt-url'
import { attr, htmlTables, htmlText, stripNonContent } from './html'

export interface SkeletonRedactorOptions {
  nowIso?: string | undefined
  /** 已知个人隐私词（如当前学籍姓名、配置域名主机等），用于纵深兜底擦除。 */
  knownSecrets?: readonly string[] | undefined
}

const MAX_FORMS = 12
const MAX_FIELDS_PER_FORM = 32
const MAX_TABLES = 16
const MAX_HEADERS_PER_TABLE = 24
const MAX_SAMPLE_ROWS = 2
const MAX_NAV_PATHS = 40
const MAX_OUTLINE_DEPTH = 5
const MAX_OUTLINE_CHILDREN = 10
const MAX_OUTLINE_NODES = 100

const TERM_OPTION_PATTERN = /^\d{4}(?:-\d{4})?(?:-[123]|[012])$/
const SAFE_HEADER_MAX_LEN = 24
const SENSITIVE_HEADER_VALUE_PATTERN =
  /\d{6,}|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:Bearer|JSESSIONID|route=|ticket=|token=|cookie)/i

interface RedactionCounters {
  maskedCells: number
  strippedInputValues: number
  strippedScripts: number
  redactedSecrets: number
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildSecretPatterns(knownSecrets: readonly string[] | undefined): RegExp[] {
  const unique = new Set<string>()
  for (const raw of knownSecrets ?? []) {
    const trimmed = raw.trim()
    if (trimmed.length >= 2) unique.add(trimmed)
  }
  return [...unique]
    .sort((a, b) => b.length - a.length)
    .map((secret) => new RegExp(escapeRegExp(secret), 'gi'))
}

/** 纵深隐私擦除：确保任何导出的字符串都不残留主机、学号/身份证/手机、邮箱、令牌或已知敏感词。 */
export function scrubSkeletonText(
  raw: string,
  secretPatterns: readonly RegExp[],
  counters?: RedactionCounters
): string {
  let text = raw
  const replaceWith = (pattern: RegExp, token: string): void => {
    text = text.replace(pattern, () => {
      if (counters) counters.redactedSecrets += 1
      return token
    })
  }
  for (const pattern of secretPatterns) {
    replaceWith(pattern, '<REDACTED>')
  }
  replaceWith(/https?:\/\/[a-z0-9.-]+(?::\d+)?/gi, 'https://<SCHOOL_HOST>')
  replaceWith(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<EMAIL>')
  replaceWith(
    /\b(?:JSESSIONID|SESSIONID|ASP\.NET_SessionId|CASTGC|route|ticket|token|access_token|Authorization)\s*[:=]\s*[^\s;&"'<>]+/gi,
    '<SESSION_TOKEN>'
  )
  replaceWith(/\b\d{17}[\dXx]\b/g, '<ID_CARD>')
  replaceWith(/\b1[3-9]\d{9}\b/g, '<PHONE>')
  replaceWith(/\b\d{8,18}\b/g, '<LONG_NUM>')
  return text
}

/** 仅保留路径与参数名（彻底抹除域名、协议、端口与所有参数值）。 */
export function sanitizeSkeletonUrl(
  rawUrl: string,
  baseUrl?: string
): { path: string; queryKeys: string[] } {
  const trimmed = rawUrl.trim()
  if (!trimmed || /^(?:javascript|mailto|tel|data|#)/i.test(trimmed)) {
    return { path: '', queryKeys: [] }
  }
  try {
    const parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed)
    const cleanPath = parsed.pathname
      .replace(/;jsessionid=[^/?#]*/gi, '')
      .replace(/\b\d{8,18}\b/g, '<ID>')
      .replace(/\/{2,}/g, '/')
    const queryKeys = [...new Set([...parsed.searchParams.keys()].map((key) => key.trim()))]
      .filter((key) => key.length > 0 && key.length <= 64)
      .sort()
    return { path: cleanPath || '/', queryKeys }
  } catch {
    const [pathPart = '', queryPart = ''] = trimmed.split('?')
    const cleanPath = pathPart
      .replace(/#.*$/, '')
      .replace(/;jsessionid=[^/?#]*/gi, '')
      .replace(/\b\d{8,18}\b/g, '<ID>')
    const queryKeys = [
      ...new Set(
        queryPart
          .replace(/#.*$/, '')
          .split('&')
          .map((pair) => pair.split('=')[0]?.trim() ?? '')
          .filter((key) => key.length > 0 && key.length <= 64)
      )
    ].sort()
    return { path: cleanPath, queryKeys }
  }
}

/** 将表格数据单元格内容替换为纯结构类型占位符，绝不输出任何真实课程/分数/姓名/教室。 */
export function classifySkeletonCellShape(rawText: string): string {
  const text = rawText.replace(/\s+/gu, ' ').trim()
  if (!text) return '<EMPTY>'
  if (
    /^\d{4}[-/年]\d{1,2}[-/月]\d{1,2}(?:[日\sT]\d{1,2}:\d{2}(?:[-~]\d{1,2}:\d{2})?)?$/u.test(text)
  ) {
    return '<DATE>'
  }
  if (/^\d{1,2}:\d{2}\s*[-~—–至]\s*\d{1,2}:\d{2}$/u.test(text)) return '<TIME_RANGE>'
  if (/^\d{4}-\d{4}-[123]$/.test(text) || /^\d{4}-\d{4}学年/.test(text)) return '<YEAR_TERM>'
  if (/(?:第\s*)?\d{1,2}\s*[-~—–至]\s*\d{1,2}\s*周/u.test(text)) return '<WEEK_RANGE>'
  if (/(?:第\s*)?\d{1,2}\s*[-~—–至]\s*\d{1,2}\s*节/u.test(text)) return '<PERIOD_RANGE>'
  if (/^(?:100(?:\.0+)?|[0-9]{1,2}(?:\.\d{1,2})?)$/.test(text)) return '<NUM>'
  if (/^(?:[A-F][+-]?|优秀|良好|中等|及格|不及格|合格|不合格|通过|未通过)$/u.test(text)) {
    return '<GRADE_LEVEL>'
  }
  const bucket = text.length <= 4 ? 'short' : text.length <= 16 ? 'mid' : 'long'
  return `<TEXT:${bucket}>`
}

function sanitizeHeaderLabel(
  raw: string,
  secretPatterns: readonly RegExp[],
  counters: RedactionCounters
): string {
  const text = raw.replace(/\s+/gu, ' ').trim()
  if (!text) return ''
  if (text.length > SAFE_HEADER_MAX_LEN || SENSITIVE_HEADER_VALUE_PATTERN.test(text)) {
    counters.maskedCells += 1
    return classifySkeletonCellShape(text)
  }
  return scrubSkeletonText(text, secretPatterns, counters)
}

function extractRedactedForms(
  cleanHtml: string,
  pageUrl: string,
  counters: RedactionCounters
): JwxtSkeletonForm[] {
  const forms: JwxtSkeletonForm[] = []
  for (const [, opening, body] of cleanHtml.matchAll(/(<form\b[^>]*>)([\s\S]*?)<\/form\s*>/gi)) {
    if (forms.length >= MAX_FORMS) break
    const actionInfo = sanitizeSkeletonUrl(attr(opening ?? '', 'action'), pageUrl)
    const method = (attr(opening ?? '', 'method') || 'GET').toUpperCase()
    const id = attr(opening ?? '', 'id').slice(0, 64)
    const fields: JwxtSkeletonFormField[] = []

    for (const [tag] of (body ?? '').matchAll(/<(?:input|textarea)\b[^>]*>/gi)) {
      if (fields.length >= MAX_FIELDS_PER_FORM) break
      const isTextarea = /^<textarea/i.test(tag)
      if (attr(tag, 'value')) counters.strippedInputValues += 1
      const type = isTextarea ? 'textarea' : (attr(tag, 'type') || 'text').toLowerCase()
      const name = attr(tag, 'name').slice(0, 64)
      const fieldId = attr(tag, 'id').slice(0, 64)
      if (!name && !fieldId) continue
      fields.push({ tag: isTextarea ? 'textarea' : 'input', type, name, id: fieldId })
    }

    for (const [, selectOpen, selectBody] of (body ?? '').matchAll(
      /(<select\b[^>]*>)([\s\S]*?)<\/select\s*>/gi
    )) {
      if (fields.length >= MAX_FIELDS_PER_FORM) break
      const name = attr(selectOpen ?? '', 'name').slice(0, 64)
      const fieldId = attr(selectOpen ?? '', 'id').slice(0, 64)
      if (!name && !fieldId) continue
      const options = Array.from((selectBody ?? '').matchAll(/<option\b[^>]*>/gi), ([m]) => m)
      const termSample: string[] = []
      for (const optionTag of options) {
        const val = attr(optionTag, 'value').trim()
        if (val) counters.strippedInputValues += 1
        if (TERM_OPTION_PATTERN.test(val) && termSample.length < 2 && !termSample.includes(val)) {
          termSample.push(val)
        }
      }
      fields.push({
        tag: 'select',
        type: 'select',
        name,
        id: fieldId,
        optionCount: options.length,
        ...(termSample.length ? { termSample } : {})
      })
    }

    forms.push({
      id,
      method,
      actionPath: actionInfo.path,
      actionQueryKeys: actionInfo.queryKeys,
      fields
    })
  }
  return forms
}

function extractRedactedTables(
  cleanHtml: string,
  secretPatterns: readonly RegExp[],
  counters: RedactionCounters
): JwxtSkeletonTable[] {
  const tableTags = Array.from(cleanHtml.matchAll(/<table\b[^>]*>/gi), ([m]) => m)
  const parsedTables = htmlTables(cleanHtml)
  const result: JwxtSkeletonTable[] = []

  for (let i = 0; i < parsedTables.length && result.length < MAX_TABLES; i++) {
    const rows = parsedTables[i]
    if (!rows || rows.length === 0) continue
    const opening = tableTags[i] ?? ''
    const id = attr(opening, 'id').slice(0, 64)
    const className = attr(opening, 'class')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 6)
      .join(' ')
      .slice(0, 96)

    const headerRow = rows[0] ?? []
    const headers = headerRow
      .slice(0, MAX_HEADERS_PER_TABLE)
      .map((cell) => sanitizeHeaderLabel(cell?.text ?? '', secretPatterns, counters))
    const colCount = Math.max(...rows.slice(0, 10).map((row) => row.length), 0)
    const dataRows = rows.slice(1)
    const sampleRowShapes: string[][] = []
    for (const row of dataRows.slice(0, MAX_SAMPLE_ROWS)) {
      sampleRowShapes.push(
        row.slice(0, MAX_HEADERS_PER_TABLE).map((cell) => {
          counters.maskedCells += 1
          return classifySkeletonCellShape(cell?.text ?? '')
        })
      )
    }
    counters.maskedCells += Math.max(0, dataRows.length - MAX_SAMPLE_ROWS) * colCount

    result.push({
      id,
      className,
      rowCount: rows.length,
      colCount,
      headers,
      sampleRowShapes
    })
  }
  return result
}

function extractSanitizedPaths(
  cleanHtml: string,
  pageUrl: string
): {
  navPaths: string[]
  framePaths: string[]
} {
  const navSet = new Set<string>()
  const frameSet = new Set<string>()
  const formatPath = (info: { path: string; queryKeys: string[] }): string => {
    if (!info.path) return ''
    return info.queryKeys.length ? `${info.path}?${info.queryKeys.join('&')}` : info.path
  }

  for (const [tag] of cleanHtml.matchAll(/<iframe\b[^>]*>/gi)) {
    const entry = formatPath(sanitizeSkeletonUrl(attr(tag, 'src'), pageUrl))
    if (entry) frameSet.add(entry)
  }
  for (const [tag] of cleanHtml.matchAll(/<a\b[^>]*>/gi)) {
    if (navSet.size >= MAX_NAV_PATHS) break
    const entry = formatPath(sanitizeSkeletonUrl(attr(tag, 'href'), pageUrl))
    if (entry && entry !== '/') navSet.add(entry)
  }
  return {
    navPaths: [...navSet].slice(0, MAX_NAV_PATHS),
    framePaths: [...frameSet].slice(0, 12)
  }
}

const OUTLINE_TAGS = new Set([
  'html',
  'body',
  'header',
  'nav',
  'main',
  'aside',
  'section',
  'article',
  'div',
  'form',
  'table',
  'thead',
  'tbody',
  'ul',
  'iframe'
])

function extractDomOutline(cleanHtml: string): JwxtSkeletonOutlineNode[] {
  const roots: JwxtSkeletonOutlineNode[] = []
  const stack: Array<{
    tag: string
    node: JwxtSkeletonOutlineNode
    children: JwxtSkeletonOutlineNode[]
  }> = []
  let totalNodes = 0
  const tagPattern = /<(\/?)([a-z][a-z0-9-]*)\b([^>]*)>/gi

  for (const match of cleanHtml.matchAll(tagPattern)) {
    const isClose = match[1] === '/'
    const tag = (match[2] ?? '').toLowerCase()
    if (!OUTLINE_TAGS.has(tag)) continue

    if (isClose) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]?.tag === tag) {
          stack.length = i
          break
        }
      }
      continue
    }

    if (totalNodes >= MAX_OUTLINE_NODES) break
    const rawTag = match[0]
    const selfClosing = rawTag.endsWith('/>') || tag === 'iframe'
    if (stack.length >= MAX_OUTLINE_DEPTH) continue
    const parent = stack.at(-1)
    if (parent && parent.children.length >= MAX_OUTLINE_CHILDREN) continue

    const id = attr(rawTag, 'id')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 40)
    const classes = attr(rawTag, 'class')
      .split(/\s+/)
      .map((c) => c.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32))
      .filter(Boolean)
      .slice(0, 3)
    const selector = tag + (id ? `#${id}` : '') + (classes.length ? '.' + classes.join('.') : '')
    const children: JwxtSkeletonOutlineNode[] = []
    const node: JwxtSkeletonOutlineNode = { selector }
    totalNodes += 1

    if (parent) {
      parent.children.push(node)
      parent.node.children = parent.children
    } else if (roots.length < MAX_OUTLINE_CHILDREN) {
      roots.push(node)
    }

    if (!selfClosing) {
      stack.push({ tag, node, children })
    }
  }
  return roots
}

export function buildRedactedJwxtSkeleton(
  rawHtml: string,
  pageUrl: string,
  options: SkeletonRedactorOptions = {}
): JwxtRedactedSkeletonReport {
  const counters: RedactionCounters = {
    maskedCells: 0,
    strippedInputValues: 0,
    strippedScripts: 0,
    redactedSecrets: 0
  }
  const secretPatterns = buildSecretPatterns(options.knownSecrets)
  const capturedAt = options.nowIso ?? new Date().toISOString()

  counters.strippedScripts = (
    rawHtml.match(/<(?:script|style|noscript|svg|template)\b[^>]*>/gi) ?? []
  ).length
  const { vendor, signatures } = detectJwxtAdapterHintFromHtml(pageUrl, rawHtml)
  const cleanHtml = stripNonContent(rawHtml)
    .replace(/<(?:noscript|svg)\b[^>]*>[\s\S]*?(?:<\/(?:noscript|svg)\s*>|$)/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')

  const rawTitle = htmlText(cleanHtml.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '')
  const pageTitleRedacted = scrubSkeletonText(rawTitle.slice(0, 80), secretPatterns, counters)
  const { path: pagePath, queryKeys } = sanitizeSkeletonUrl(pageUrl)
  const forms = extractRedactedForms(cleanHtml, pageUrl, counters)
  const tables = extractRedactedTables(cleanHtml, secretPatterns, counters)
  const { navPaths, framePaths } = extractSanitizedPaths(cleanHtml, pageUrl)
  const domOutline = extractDomOutline(cleanHtml)

  const corePayload = {
    schemaVersion: 1 as const,
    capturedAt,
    detectedVendorHint: vendor,
    matchedSignatures: signatures,
    pageTitleRedacted,
    pagePath,
    queryKeys,
    framePaths,
    forms,
    tables,
    navPaths,
    domOutline,
    redactionSummary: counters
  }

  // 纵深防线：对序列化后的整份 JSON 与 Issue Markdown 再执行一次全量 PII 兜底清扫。
  const skeletonJson = scrubSkeletonText(JSON.stringify(corePayload, null, 2), secretPatterns)
  const issueMarkdown = [
    '### 教务系统适配反馈（已自动脱敏 DOM 骨架）',
    '',
    `- **识别厂商推测**：\`${vendor}\`（命中特征：${signatures.length ? signatures.join(', ') : '无'}）`,
    `- **脱敏页面路径**：\`${pagePath}\`${queryKeys.length ? `（参数名：${queryKeys.join(', ')}）` : ''}`,
    `- **脱敏统计**：已替换 ${counters.maskedCells} 个数据单元格、剥离 ${counters.strippedInputValues} 个表单值、移除 ${counters.strippedScripts} 段脚本/样式`,
    '- **页面类型（请自选保留一项）**：课表 / 成绩 / 考试安排 / 培养方案 / 通知 / 学籍',
    '- **补充说明**：（可选填写学校教务厂商名称或是否通过 WebVPN 登录，请勿粘贴任何真实学号、姓名或密码）',
    '',
    '<details>',
    '<summary>展开查看完整脱敏 DOM 骨架 JSON</summary>',
    '',
    '```json',
    skeletonJson,
    '```',
    '',
    '</details>'
  ].join('\n')

  return {
    ...corePayload,
    skeletonJson,
    issueMarkdown
  }
}
