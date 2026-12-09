import type { PlatformStatusKind, TaskAttachment } from '@shared/types'
import { isDueAtUnknown } from '@shared/domain'
import { normalizeHomeworkPromptSummary } from '@shared/homework-submission'
import type { FieldReadState } from '../field-semantics'
import {
  ChaoxingParseError,
  VOID_TAGS,
  absoluteHomeworkUrl,
  buildCstIso,
  decodeEntities,
  escapeRegExp,
  findElementEnd,
  matchFirst,
  normalizeText,
  readHomeworkId,
  safeDecode,
  stripTags
} from './common'

export interface ChaoxingHomeworkItem {
  title: string
  status: string
  url: string
  externalId: string | null
}

export interface ChaoxingHomeworkList {
  progress: { done: number; total: number } | null
  items: ChaoxingHomeworkItem[]
}

export function parseHomeworkList(html: string): ChaoxingHomeworkList {
  if (html.includes('没有此页面访问权限') || html.includes('無此頁面訪問權限')) {
    throw new ChaoxingParseError(
      'SIGNATURE_INVALID',
      '作业页签名校验失败，课程页可能已过期，请稍后重试'
    )
  }
  const progressMatch = /<span>(\d+)\/(\d+)<\/span>/.exec(html)
  const progress = progressMatch
    ? { done: Number(progressMatch[1]), total: Number(progressMatch[2]) }
    : null
  const items: ChaoxingHomeworkItem[] = []
  const liPattern = /<li[^>]*onclick="goTask\(this\);"[^>]*>/gi
  let match: RegExpExecArray | null
  while ((match = liPattern.exec(html)) !== null) {
    const tag = match[0]
    const data = matchFirst(tag, /data="([^"]+)"/) ?? null
    const blockEnd = html.indexOf('</li>', match.index)
    const block = html.slice(match.index, blockEnd === -1 ? match.index + 3000 : blockEnd)
    const title =
      matchFirst(block, /class="overHidden2 fl"[^>]*>([^<]+)<\/p>/) ??
      matchFirst(block, /aria-label="([^";]+)[;"]/)
    if (!title) continue
    const status = matchFirst(block, /class="status fl"[^>]*>([^<]*)<\/p>/) ?? ''
    const url = data ? absoluteHomeworkUrl(safeDecode(decodeEntities(data))) : ''
    items.push({
      title: normalizeText(title) ?? '',
      status: normalizeText(status) ?? '',
      url,
      externalId: readHomeworkId(url)
    })
  }
  return { progress, items }
}

export interface ChaoxingHomeworkDetail {
  title: string | null
  questionCount: number | null
  fullScore: number | null
  startText: string | null
  deadlineText: string | null
  score: string | null
  submittedAtText: string | null
  teacherFeedback: string | null
  promptSummary: string | null
  attachments: TaskAttachment[]
  /** 页面是否具备完整作业详情结构；不完整时只采信明确识别的题干和附件。 */
  complete: boolean
  /**
   * 每个字段的读取状态。同步层据此区分“没读到”“读到有效值”“平台明确为空”，
   * 避免把一次不完整响应当成平台清空，也避免平台真的清空后本地永远保留旧值。
   */
  fields: {
    score: FieldReadState
    fullScore: FieldReadState
    teacherFeedback: FieldReadState
    promptSummary: FieldReadState
    submittedAt: FieldReadState
    deadline: FieldReadState
    attachments: FieldReadState
  }
}

const DETAIL_FIELD_LABELS = [
  '教师批语',
  '教师评语',
  '作业批语',
  '批语',
  '评语',
  '得分',
  '总分',
  '成绩',
  '批阅',
  '智能分析',
  '满分',
  '提交时间',
  '提交日期',
  '提交于',
  '首次提交',
  '截止时间',
  '截止日期',
  '结束时间',
  '附件列表',
  '提交附件',
  '作业附件',
  '附件',
  '题量',
  '我的答案',
  '正确答案',
  '作答记录'
]

/** 取出标签后的字段片段，截断到下一个已知详情标签之前。 */
function readFieldSegment(text: string, labels: string[]): string | null {
  const labelPattern = labels.map(escapeRegExp).join('|')
  const label = new RegExp(`(?:${labelPattern})\\s*[:：]?`, 'i').exec(text)
  if (!label) return null
  const start = label.index + label[0].length
  const after = text.slice(start)
  const nextPattern = new RegExp(
    `\\s*(?:${DETAIL_FIELD_LABELS.map(escapeRegExp).join('|')})\\s*[:：]?`,
    'i'
  )
  const next = nextPattern.exec(after)
  return (next ? after.slice(0, next.index) : after).trim()
}

function isLoadingFieldValue(value: string): boolean {
  return /(?:加载中|读取中|正在加载|暂无加载结果|loading)/i.test(value)
}

function isExplicitEmptyFieldValue(value: string): boolean {
  const normalized = value
    .replace(/^[\s:：]+/, '')
    .replace(/[\s。；;]+$/g, '')
    .trim()
  return /^(?:—|--|-|无|暂无|未批阅|未评分|未提交|暂无批语|无批语)$/.test(normalized)
}

function isExplicitEmptyAttachmentValue(value: string): boolean {
  const normalized = value
    .replace(/^[\s:：]+/, '')
    .replace(/[\s。；;]+$/g, '')
    .trim()
  return /^(?:—|--|-|无|暂无|无附件|暂无附件)$/.test(normalized)
}

/**
 * 附件区的“加载中”标记。附件是异步渲染的，页面整体完整不代表附件已经扫描完成。
 * 出现这些标记时一律视为 unread，不能把空结果当成平台明确删除附件。
 */
const ATTACHMENT_BUSY_PATTERN =
  /(?:aria-busy\s*=\s*["']?true["']?|data-loading\s*=\s*["']?true["']?|class\s*=\s*["'][^"']*\b(?:loading|is-loading|attach-loading)\b)/i

/**
 * 附件区的“扫描完成”标记。只有平台自己给出完成证据时才允许把空列表当成
 * 明确清空；没有证据时保留历史附件，宁可暂时显示旧数据也不误删。
 */
const ATTACHMENT_COMPLETE_PATTERN =
  /(?:aria-busy\s*=\s*["']?false["']?|data-loaded\s*=\s*["']?true["']?|data-complete\s*=\s*["']?true["']?|data-scan(?:ned)?\s*=\s*["']?true["']?|附件(?:列表)?\s*(?:已)?加载完成|附件扫描完成)/i

const ATTACHMENT_CONTAINER_PATTERN =
  /<(?:div|section|ul|ol|dl|table|tbody)\b[^>]*(?:class|id)\s*=\s*["'][^"']*\battach[a-z-]*\b[^"']*["'][^>]*>/gi

const ATTACHMENT_LABEL_PATTERN = /附件(?:列表)?\s*[:：]/g

/**
 * “附件：”标签可能落在行内元素（span/em）里，真正承载附件状态的通常是最近的
 * 块级容器。只向上找块级元素，避免把 `<span>附件：</span><span>暂无附件</span>`
 * 切成半个区域。
 */
const ATTACHMENT_REGION_TAGS = new Set([
  'div',
  'section',
  'article',
  'aside',
  'li',
  'ul',
  'ol',
  'dl',
  'dd',
  'dt',
  'td',
  'th',
  'tr',
  'table',
  'tbody',
  'p',
  'form',
  'fieldset'
])

interface OpenTagFrame {
  tag: string
  start: number
  end: number
}

interface AttachmentRegion {
  start: number
  end: number
  html: string
}

/**
 * 扫描 `until` 之前的开始/结束标签，返回仍未闭合的元素栈。
 * 用于定位某个文本（例如“附件：”）真正所在的元素边界，而不是按固定长度切片。
 */
function scanOpenTags(html: string, until: number): OpenTagFrame[] {
  const stack: OpenTagFrame[] = []
  const pattern = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*?)(\/?)>/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html)) !== null) {
    if (match.index >= until) break
    const closing = match[1] === '/'
    const tag = (match[2] ?? '').toLowerCase()
    const selfClosing = match[4] === '/'
    if (closing) {
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index]?.tag === tag) {
          stack.length = index
          break
        }
      }
      continue
    }
    if (selfClosing || VOID_TAGS.has(tag)) continue
    if (tag === 'script' || tag === 'style') {
      const closeIndex = html.toLowerCase().indexOf(`</${tag}`, match.index)
      if (closeIndex !== -1) pattern.lastIndex = closeIndex
      continue
    }
    stack.push({ tag, start: match.index, end: match.index + match[0].length })
  }
  return stack
}

/**
 * 找出所有可信的附件区域（真实元素边界）：
 * - class/id 含 `attach` 的容器元素；
 * - “附件：”标签所在的最小元素。
 * 无法确定边界时标记 unreliable，调用方按 unread 处理。
 */
function readAttachmentRegions(html: string): {
  regions: AttachmentRegion[]
  unreliable: boolean
} {
  const regions: AttachmentRegion[] = []
  let unreliable = false
  const push = (start: number, end: number | null): void => {
    if (end === null || end <= start) {
      unreliable = true
      return
    }
    if (regions.some((region) => start >= region.start && end <= region.end)) return
    regions.push({ start, end, html: html.slice(start, end) })
  }

  ATTACHMENT_CONTAINER_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTACHMENT_CONTAINER_PATTERN.exec(html)) !== null) {
    const tagMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(match[0])
    const tagName = tagMatch?.[1]
    if (!tagName) continue
    push(match.index, findElementEnd(html, match.index, tagName.toLowerCase()))
  }

  ATTACHMENT_LABEL_PATTERN.lastIndex = 0
  while ((match = ATTACHMENT_LABEL_PATTERN.exec(html)) !== null) {
    const labelIndex = match.index
    const stack = scanOpenTags(html, labelIndex)
    if (stack.length === 0) {
      unreliable = true
      continue
    }
    let enclosing = stack[stack.length - 1]
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      const frame = stack[index]
      if (frame && ATTACHMENT_REGION_TAGS.has(frame.tag)) {
        enclosing = frame
        break
      }
    }
    if (!enclosing || enclosing.tag === 'body' || enclosing.tag === 'html') {
      unreliable = true
      continue
    }
    if (regions.some((region) => labelIndex >= region.start && labelIndex < region.end)) continue
    push(enclosing.start, findElementEnd(html, enclosing.start, enclosing.tag))
  }

  return { regions, unreliable }
}

/** 去掉“附件：”标签前缀，只留字段值文本。 */
function readAttachmentValueText(text: string): string {
  const label = /附件(?:列表)?\s*[:：]/.exec(text)
  if (!label) return text.trim()
  return text.slice(label.index + label[0].length).trim()
}

/**
 * 计算附件字段的读取状态（CP3-F2-03-R 第二轮）。
 *
 * 关键约束：完成证据、忙碌状态和“明确为空”的文本必须来自同一个附件区域。
 * 不允许用整页 `data-loaded="true"`（例如成绩区域）当作附件扫描完成，也不允许
 * 按固定长度截取片段把容器外的兄弟节点算进来。
 *
 * 规则：
 * - 解析到附件 → present。
 * - 无附件区域、区域边界不可靠、区域为空且无完成证据、区域忙碌、区域仍在加载 → unread。
 * - 只有区域自身带完成证据且区域内明确显示无附件 → confirmed_absent。
 */
function readAttachmentFieldState(html: string, attachments: TaskAttachment[]): FieldReadState {
  if (attachments.length > 0) return 'present'
  const { regions, unreliable } = readAttachmentRegions(html)
  if (unreliable) return 'unread'
  if (regions.length === 0) return 'unread'
  for (const region of regions) {
    if (ATTACHMENT_BUSY_PATTERN.test(region.html)) return 'unread'
  }
  for (const region of regions) {
    if (isLoadingFieldValue(stripTags(region.html))) return 'unread'
  }
  const completed = regions.filter((region) => ATTACHMENT_COMPLETE_PATTERN.test(region.html))
  if (completed.length === 0) return 'unread'
  for (const region of completed) {
    const value = readAttachmentValueText(stripTags(region.html))
    if (isExplicitEmptyAttachmentValue(value)) return 'confirmed_absent'
  }
  return 'unread'
}

const PROMPT_STEM_CLASSES = new Set(['mark_name', 'zy_title', 'stem_content'])
const NON_PROMPT_CLASSES = new Set([
  'mark_answer',
  'py_answer',
  'answerbg',
  'stuanswer',
  'stem_answer',
  'sub_answer',
  'mark_key',
  'mark_judge',
  'mark_score',
  'analysis',
  'edui-editor',
  'webuploader-container'
])
const NON_PROMPT_TAGS = new Set([
  'input',
  'button',
  'select',
  'nav',
  'footer',
  'head',
  'template',
  'iframe'
])
const QUESTION_NUMBER = /^(?:\d+[.、．](?!\d)|[一二三四五六七八九十百]+[.、．])\s*/
const PROMPT_CHROME =
  /^(?:(?:作业详情|提交作业|做作业|作业作答|返回(?:上一页)?|保存草稿|暂时保存|主观题作答区|暂无(?:题目|内容)?|正在加载|加载中|loading)[\s。！.!…/|、·-]*)+$/i
const PROMPT_TAG_PATTERN = /<([a-z][\w:-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
const PROMPT_ANSWER_LABEL = /\s*(?:我的答案|学生答案|正确答案|参考答案|答案解析)\s*[:：]/

function promptPlainText(html: string): string {
  return decodeEntities(
    html.replace(/<\/?[a-z][\w:-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function meaningfulPromptText(text: string): string | null {
  const stem = (text.split(PROMPT_ANSWER_LABEL)[0] ?? '').trim()
  const body = stem.replace(QUESTION_NUMBER, '')
  if (
    PROMPT_CHROME.test(body) ||
    Array.from(body.replace(/[\p{P}\s\u200B-\u200D]/gu, '')).length < 4
  ) {
    return null
  }
  return stem
}

function removeNonPromptMarkup(html: string): string {
  const markup = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    ' '
  )
  const parts: string[] = []
  let start = 0
  for (const match of markup.matchAll(PROMPT_TAG_PATTERN)) {
    if (match.index < start) continue
    const tag = match[1]?.toLowerCase() ?? ''
    const classes = readTagAttributes(match[0]).get('class')?.toLowerCase().split(/\s+/) ?? []
    if (!NON_PROMPT_TAGS.has(tag) && !classes.some((name) => NON_PROMPT_CLASSES.has(name))) continue
    parts.push(markup.slice(start, match.index), '\n')
    start =
      VOID_TAGS.has(tag) || match[0].endsWith('/>')
        ? match.index + match[0].length
        : (findElementEnd(markup, match.index, tag) ?? markup.length)
  }
  return parts.join('') + markup.slice(start)
}

/** Read question text from known stem elements, then try numbered blocks after homework metadata. */
export function extractHomeworkPromptSummary(html: string): string | null {
  const markup = removeNonPromptMarkup(html)
  const stems = new Set<string>()
  let questionEnd = -1
  let stemEnd = -1
  for (const match of markup.matchAll(PROMPT_TAG_PATTERN)) {
    if (match.index < stemEnd) continue
    const tag = match[1]?.toLowerCase() ?? ''
    const classes = readTagAttributes(match[0]).get('class')?.toLowerCase().split(/\s+/) ?? []
    if (classes.includes('questionli') && match.index >= questionEnd) {
      questionEnd = findElementEnd(markup, match.index, tag) ?? -1
    }
    if (
      !classes.some((name) => PROMPT_STEM_CLASSES.has(name)) &&
      !(tag === 'h3' && match.index < questionEnd)
    ) {
      continue
    }
    const end = findElementEnd(markup, match.index, tag)
    if (end === null) continue
    const content = markup.slice(match.index + match[0].length, end)
    const stem = meaningfulPromptText(promptPlainText(content))
    if (!stem) continue
    stems.add(stem)
    stemEnd = end
  }
  if (stems.size === 0) {
    const blocks = markup
      .replace(
        /<\/?(?:address|article|br|div|h[1-6]|hr|li|p|pre|section|t[dh]|tr|ul|ol)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi,
        '\n'
      )
      .split(/\r?\n/)
      .map(promptPlainText)
    let afterMetadata = false
    for (const block of blocks) {
      if (afterMetadata && QUESTION_NUMBER.test(block)) {
        const stem = meaningfulPromptText(block)
        if (stem) stems.add(stem)
      } else if (/(?:题量|满分|截止时间)(?:\s*[:：\d]|\s*$)/.test(block)) {
        afterMetadata = true
      }
    }
  }
  return normalizeHomeworkPromptSummary([...stems].join('\n'))
}

export function parseHomeworkDetail(html: string): ChaoxingHomeworkDetail {
  const text = stripTags(html)
  const hasHomeworkMarker =
    /(?:作业详情|做作业|作业作答|提交作业|交作业|保存草稿|作答时间[:：]|截止时间[:：]|截止日期[:：])/.test(
      text
    ) || ACTIVE_ANSWER_FORM_RE.test(html)
  const complete =
    hasHomeworkMarker &&
    /(?:题量|满分|作答时间|截止时间|截止日期|提交时间|得分|教师批语)[:：]/.test(text)
  const promptSummary = extractHomeworkPromptSummary(html)
  const promptState = promptSummary ? 'present' : 'unread'
  const result: ChaoxingHomeworkDetail = {
    title: null,
    questionCount: null,
    fullScore: null,
    startText: null,
    deadlineText: null,
    score: null,
    submittedAtText: null,
    teacherFeedback: null,
    promptSummary,
    attachments: [],
    complete,
    fields: {
      score: 'unread',
      fullScore: 'unread',
      teacherFeedback: 'unread',
      promptSummary: promptState,
      submittedAt: 'unread',
      deadline: 'unread',
      attachments: 'unread'
    }
  }
  const countIndex = text.search(/题量[:：]/)
  if (countIndex > 0) {
    const head = text.slice(0, countIndex)
    const marker = head.lastIndexOf('作业详情')
    if (marker >= 0) {
      const title = head.slice(marker + 4).trim()
      if (title) result.title = title
    }
  }
  const count = matchFirst(text, /题量[:：]\s*(\d+)/)
  if (count) result.questionCount = Number(count)
  const fullScoreSegment = readFieldSegment(text, ['满分'])
  if (fullScoreSegment !== null) {
    if (isLoadingFieldValue(fullScoreSegment)) {
      result.fields.fullScore = 'unread'
    } else {
      const fullScore = matchFirst(fullScoreSegment, /(\d+(?:\.\d+)?)/)
      if (fullScore) {
        result.fullScore = Number(fullScore)
        result.fields.fullScore = 'present'
      } else if (isExplicitEmptyFieldValue(fullScoreSegment)) {
        result.fields.fullScore = 'confirmed_absent'
      } else {
        // 标签存在但没有可靠数字：加载中/空占位/解析失败均视为未读取。
        result.fields.fullScore = 'unread'
      }
    }
  }
  const range =
    /(?:作答时间|考试时间|答题时间)[:：]\s*(\d{1,4}-?\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})\s*(?:至|到|-|—)\s*(\d{1,4}-?\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})/.exec(
      text
    )
  if (range) {
    result.startText = range[1] ?? null
    result.deadlineText = range[2] ?? null
    result.fields.deadline = result.deadlineText ? 'present' : 'unread'
  } else {
    const single =
      /(?:截止时间|截止日期|结束时间)[:：]\s*(\d{1,4}-?\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2})/.exec(text)
    if (single) {
      result.deadlineText = single[1] ?? null
      result.fields.deadline = result.deadlineText ? 'present' : 'unread'
    }
  }
  const rawScoreSegment = readFieldSegment(text, ['得分', '总分', '成绩', '批阅', '智能分析'])
  if (rawScoreSegment !== null) {
    // 截断到题目大题/小题标题（如 `一. 单选题（共3题，15分）`、`1. (简答题)`）之前，
    // 避免未评分作业把“智能分析”后面的题量数字误识别为学生得分。
    const questionBoundary = /(?:^|\s)(?:[一二三四五六七八九十]+[.、]|\d+[.、]\s*[（(])/.exec(
      rawScoreSegment
    )
    const scoreSegment = (
      questionBoundary ? rawScoreSegment.slice(0, questionBoundary.index) : rawScoreSegment
    ).trim()
    if (isLoadingFieldValue(scoreSegment)) {
      result.fields.score = 'unread'
    } else {
      const score = matchFirst(scoreSegment, /^[\s:：]*(\d+(?:\.\d+)?)\s*分?(?:\s|$)/)
      if (score) {
        // “0 分”是有效成绩，不能被当成缺失。
        result.score = score
        result.fields.score = 'present'
      } else if (isExplicitEmptyFieldValue(scoreSegment)) {
        result.fields.score = 'confirmed_absent'
      } else {
        result.fields.score = 'unread'
      }
    }
  }
  const submittedSegment = readFieldSegment(text, ['提交时间', '提交日期', '提交于', '首次提交'])
  if (submittedSegment !== null) {
    if (isLoadingFieldValue(submittedSegment)) {
      result.fields.submittedAt = 'unread'
    } else {
      const submitted = /(\d{4}-\d{1,2}-\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?)/.exec(submittedSegment)
      if (submitted) {
        result.submittedAtText = submitted[1] ?? null
        result.fields.submittedAt = 'present'
      } else if (isExplicitEmptyFieldValue(submittedSegment)) {
        result.fields.submittedAt = 'confirmed_absent'
      } else {
        result.fields.submittedAt = 'unread'
      }
    }
  }
  const feedbackSegment = readFieldSegment(text, [
    '教师批语',
    '教师评语',
    '作业批语',
    '批语',
    '评语'
  ])
  if (feedbackSegment !== null) {
    if (isLoadingFieldValue(feedbackSegment)) {
      result.fields.teacherFeedback = 'unread'
    } else {
      const value = normalizeText(feedbackSegment.replace(/^[\s:：]+/, ''))?.split(
        /\s(?:一|二|三|四|五)[.、]/
      )[0]
      if (value && !isExplicitEmptyFieldValue(value)) {
        result.teacherFeedback = value.slice(0, 300)
        result.fields.teacherFeedback = 'present'
      } else if (value && isExplicitEmptyFieldValue(value)) {
        result.fields.teacherFeedback = 'confirmed_absent'
      } else {
        // 空 DOM 节点、空字符串、加载中都不是平台明确清空。
        result.fields.teacherFeedback = 'unread'
      }
    }
  }
  result.attachments = parseTaskAttachments(html)
  if (!complete) {
    result.fields = {
      score: 'unread',
      fullScore: 'unread',
      teacherFeedback: 'unread',
      submittedAt: 'unread',
      deadline: 'unread',
      promptSummary: promptState,
      attachments: result.attachments.length > 0 ? 'present' : 'unread'
    }
    return result
  }
  // 附件必须有独立扫描完成证据：解析到附件即 present；附件区缺失、带 loading
  // 标记、空容器、无完成证据一律 unread；只有附件区明确完成且明确为空才
  // confirmed_absent。不能把整个详情页的 complete 当成附件扫描完成。
  result.fields.attachments = readAttachmentFieldState(html, result.attachments)
  return result
}

const ATTACHMENT_CLASS = /\battach(?:-iframe|-item|_file|New)?\b/i
const ATTACHMENT_NAME_CLASS = /(?:^|\s)(?:dataName|attachName|fileName)(?=\s|$)/i
const ATTACHMENT_SIZE_CLASS = /(?:^|\s)(?:dataSize|fileSize)(?=\s|$)/i

/** 只读解析编辑器附件、附件列表和指向学习通文档服务的链接。 */
export function parseTaskAttachments(html: string): TaskAttachment[] {
  const markup = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const attachments = new Map<string, TaskAttachment>()
  const tags = /<(iframe|div|span|li|a)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
  for (const match of markup.matchAll(tags)) {
    const tag = match[1]?.toLowerCase() ?? ''
    const attrs = readTagAttributes(match[0])
    const data = attrs.get('data')
    const payload = tag === 'iframe' ? readAttachmentPayload(data) : null
    const objectId = firstAttachmentId(
      attrs.get('objectid'),
      attrs.get('data-objectid'),
      attrs.get('attr-objectid'),
      payload?.objectid,
      payload?.objectId,
      tag === 'a' ? undefined : data,
      readAttachmentLinkId(attrs.get('href')),
      tag === 'a' ? null : readAttachmentClickId(attrs.get('onclick'))
    )
    const isContainer = tag !== 'a' && ATTACHMENT_CLASS.test(attrs.get('class') ?? '')
    if (!isContainer && !(objectId && (tag === 'a' || payload))) continue

    const end = tag === 'iframe' ? null : findElementEnd(markup, match.index, tag)
    const content = end === null ? '' : markup.slice(match.index + match[0].length, end)
    const child = tag !== 'a' && content ? readAttachmentContent(content) : null
    const name =
      normalizeText(attrs.get('filename') || attrs.get('data-name') || attrs.get('title')) ??
      attachmentPayloadText(payload?.name) ??
      attachmentPayloadText(payload?.filename) ??
      child?.name ??
      (tag === 'a' ? stripTags(content) : null)
    if (!name) continue

    const size =
      normalizeText(attrs.get('filesize') || attrs.get('data-size')) ??
      formatAttachmentSize(payload?.size) ??
      child?.size ??
      null
    const resolvedId = objectId ?? child?.objectId ?? null
    const key = `${resolvedId ?? ''}|${name}`
    const existing = attachments.get(key)
    if (!existing || (!existing.size && size)) {
      attachments.set(key, { name, size, objectId: resolvedId })
    }
  }
  return [...attachments.values()]
}

function readTagAttributes(tag: string): Map<string, string> {
  const attributes = new Map<string, string>()
  for (const [, key, doubleQuoted, singleQuoted, unquoted] of tag.matchAll(
    /\s+([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  )) {
    const value = doubleQuoted ?? singleQuoted ?? unquoted
    if (key && value !== undefined) attributes.set(key.toLowerCase(), value)
  }
  return attributes
}

function readAttachmentPayload(data?: string): Record<string, unknown> | null {
  if (!data) return null
  for (const candidate of new Set([data, decodeEntities(data)])) {
    if (!candidate.trimStart().startsWith('{')) continue
    try {
      return JSON.parse(candidate) as Record<string, unknown>
    } catch {
      // Older editor markup may HTML-encode the JSON payload itself.
    }
  }
  return null
}

function attachmentPayloadText(value: unknown): string | null {
  return typeof value === 'string' ? normalizeText(value) : null
}

function firstAttachmentId(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue
    const value = decodeEntities(candidate).trim()
    if (/^[a-z0-9_-]{1,128}$/i.test(value)) return value
  }
  return null
}

function readAttachmentLinkId(href?: string): string | null {
  if (!href) return null
  const decoded = decodeEntities(href)
  return firstAttachmentId(
    matchFirst(decoded, /^(?:https:)?\/\/cs-ans\.chaoxing\.com\/download\/([^/?#]+)/i),
    matchFirst(decoded, /(?:^|\/)ananas\/status\/([^/?#]+)/i),
    matchFirst(decoded, /[?&]objectid=([^&#]+)/i)
  )
}

function readAttachmentClickId(onclick?: string): string | null {
  if (!onclick) return null
  const value = matchFirst(decodeEntities(onclick), /\b\w*download\w*\(\s*["']([^"']+)["']/i)
  return firstAttachmentId(value) ?? readAttachmentLinkId(value ?? undefined)
}

function readAttachmentContent(content: string): {
  name: string | null
  size: string | null
  objectId: string | null
} {
  let name: string | null = null
  let anchorName: string | null = null
  let size: string | null = null
  let objectId: string | null = null
  for (const match of content.matchAll(/<([a-z][\w-]*)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const tag = match[1]?.toLowerCase() ?? ''
    const attrs = readTagAttributes(match[0])
    const className = attrs.get('class') ?? ''
    const nameMarker = ATTACHMENT_NAME_CLASS.test(className)
    const sizeMarker = ATTACHMENT_SIZE_CLASS.test(className)
    if (!nameMarker && !sizeMarker && tag !== 'a') continue
    const end = findElementEnd(content, match.index, tag)
    const text = end === null ? '' : stripTags(content.slice(match.index + match[0].length, end))
    if (nameMarker) name ??= text || null
    if (sizeMarker) size ??= text || null
    if (tag === 'a') {
      anchorName ??= normalizeText(attrs.get('title')) ?? (text || null)
      objectId ??= firstAttachmentId(
        attrs.get('objectid'),
        readAttachmentLinkId(attrs.get('href')),
        readAttachmentClickId(attrs.get('onclick'))
      )
    }
  }
  return { name: name ?? anchorName, size, objectId }
}

function formatAttachmentSize(size: unknown): string | null {
  if (typeof size === 'string') return normalizeText(size)
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null
  if (size < 1024) return `${size}B`
  if (size < 1024 ** 2) return `${Number((size / 1024).toFixed(1))}K`
  return `${Number((size / 1024 ** 2).toFixed(1))}M`
}

/**
 * 学习通详情页只给“月-日 时:分”，没有年份。用离当前时间最近的年份补齐，
 * 跨年（12 月截止、1 月查看）时不会把截止时间算到一年后。
 */
export function resolveDeadline(text: string | null, now: Date = new Date()): string | null {
  if (!text) return null
  const trimmed = text.trim()
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(trimmed)
  if (full) {
    return buildCstIso(
      Number(full[1]),
      Number(full[2]),
      Number(full[3]),
      Number(full[4]),
      Number(full[5])
    )
  }
  const short = /^(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})$/.exec(trimmed)
  if (!short) return null
  const month = Number(short[1])
  const day = Number(short[2])
  const hour = Number(short[3])
  const minute = Number(short[4])
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  let best: { iso: string; distance: number } | null = null
  for (const year of [now.getUTCFullYear() - 1, now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    const iso = buildCstIso(year, month, day, hour, minute)
    const time = Date.parse(iso)
    if (!Number.isFinite(time)) continue
    const distance = Math.abs(time - now.getTime())
    if (!best || distance < best.distance) best = { iso, distance }
  }
  return best?.iso ?? null
}

export function classifyHomeworkStatus(raw: string): PlatformStatusKind {
  const text = raw.replace(/\s+/g, '')
  if (!text) return 'unknown'
  // 互评作业："待互评/未互评"仍是待办，不能因为出现"已发布"或相似字样被当成完成。
  // 只有平台明确表示互评已完成/已结束时才算 done。
  if (/(已完成互评|已互评|互评已完成|互评结束)/.test(text)) return 'done'
  if (/(待互评|未互评|互评未完成|互评进行中|去互评|待评他人|待互评他人)/.test(text)) {
    return 'not_submitted'
  }
  // 批阅状态优先于“已提交/已完成”：待批阅说明平台已收到提交但教师未批阅。
  if (/(待批阅|待评阅|待评分|待审核|审核中|待复核|复核中)/.test(text)) return 'pending_review'
  if (/(已批阅|已评阅|已评分)/.test(text)) return 'reviewed'
  if (/(已完成|已通过)/.test(text)) return 'done'
  if (/(已提交|已交|已上交)/.test(text)) return 'submitted'
  if (
    /(未提交|未交|待提交|待完成|进行中|未开始|未完成|待做|待学习|已过期|已截止|已关闭|已超时|不可补交)/.test(
      text
    )
  ) {
    return 'not_submitted'
  }
  // “已发布”只说明作业已发布，不代表学生已完成；保持未知，避免把未做的作业标成完成。
  return 'unknown'
}

const READONLY_WORK_VIEW_PATH_RE = /\/work\/(?:view|selectWorkQuestionYiPiYue)(?:[/?#]|$)/i
const ACTIVE_WORK_DO_PATH_RE = /\/work\/(?:dowork|doHomeWorkNew)(?:[/?#]|$)/i
const CLOSED_LIST_STATUS_RE = /(已过期|已截止|已关闭|已超时|不可补交|禁止补交)/
const LATE_OPEN_RE = /(可补交|允许补交|去补交|立即补交|补交作业)/
const SUBMITTED_OR_DONE_STATUS_RE = /(已提交|已交|已上交|待批阅|待评阅|已批阅|已评阅|已完成|已通过)/
const ACTIVE_ANSWER_FORM_RE =
  /(?:name\s*=\s*["']answer\d+["']|id\s*=\s*["']answer\d+["']|\bbtnBlueSubmit\b|\bsaveWork\s*\()/i

/**
 * 基于学习通真实返回（列表状态文本 + 详情页落地 URL + 详情页 HTML + 已过截止时间）
 * 判定未提交作业是否已被平台关闭作答入口。
 *
 * 三态语义：
 * - `true`：平台明确表明已截止且不可作答（如 /work/task 跳转到 /work/view 只读查看页且截止已过，或列表状态明确写出已过期/已截止且未开放补交）；
 * - `false`：平台明确表明当前仍可作答（如落地到 /work/dowork 或页面包含作答表单/补交入口）；
 * - `undefined`：证据不足（如未读详情或截止时间未知），不猜测、不覆盖既有状态。
 */
export function detectHomeworkSubmissionClosed(params: {
  listStatus?: string | null | undefined
  finalUrl?: string | null | undefined
  detailHtml?: string | null | undefined
  dueAt?: string | null | undefined
  now?: Date | undefined
}): boolean | undefined {
  const listText = (params.listStatus ?? '').replace(/\s+/g, '')
  const finalUrl = (params.finalUrl ?? '').trim()
  const html = params.detailHtml ?? ''
  const nowMs = (params.now ?? new Date()).getTime()

  // 明确落地到作答页，或页面内存在实际答题框/提交控制，或平台标明允许补交 → 仍可作答。
  if (finalUrl && ACTIVE_WORK_DO_PATH_RE.test(finalUrl)) return false
  if (html && ACTIVE_ANSWER_FORM_RE.test(html)) return false
  if (listText && LATE_OPEN_RE.test(listText)) return false

  // 列表状态明确写出已过期/已截止/已关闭/不可补交（且不含已提交/已完成） → 已关闭作答。
  if (
    listText &&
    CLOSED_LIST_STATUS_RE.test(listText) &&
    !SUBMITTED_OR_DONE_STATUS_RE.test(listText)
  ) {
    return true
  }

  // /work/task 302 跳转到 /work/view 只读查看页，且作业确实已过截止时间 → 平台已关闭作答。
  // 必须要求 dueAt 已知且已过期，避免把“未开始”的未来作业误判为已截止关闭。
  if (finalUrl && READONLY_WORK_VIEW_PATH_RE.test(finalUrl)) {
    const dueAt = params.dueAt?.trim() ?? ''
    const dueMs = dueAt ? Date.parse(dueAt) : Number.NaN
    if (dueAt && !isDueAtUnknown(dueAt) && Number.isFinite(dueMs) && dueMs < nowMs) {
      return true
    }
  }

  return undefined
}
