import { parseInlineMarkdown, parseMarkdown, type MarkdownInlineToken } from './markdown'
import type {
  HomeworkDraftQuestionAnswer,
  HomeworkPageProbeResult,
  HomeworkStageReviewReason
} from './types'

export const DEFAULT_HOMEWORK_QUESTION_KEY = '__default__'
export const MAX_HOMEWORK_ATTACHMENT_BYTES = 500 * 1024 * 1024
export const MAX_HOMEWORK_FILES_PER_QUESTION = 20

const MAX_HOMEWORK_PROMPT_SUMMARY_LENGTH = 2000

export function normalizeHomeworkPromptSummary(value: string | null | undefined): string | null {
  const text = value?.trim()
  if (!text) return null
  if (text.length <= MAX_HOMEWORK_PROMPT_SUMMARY_LENGTH) return text
  const prefix = text.slice(0, MAX_HOMEWORK_PROMPT_SUMMARY_LENGTH - 1)
  return `${prefix.replace(/[\uD800-\uDBFF]$/u, '').trimEnd()}…`
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInlineHtml(tokens: readonly MarkdownInlineToken[]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'text':
          return escapeHtml(token.text)
        case 'code':
          return `<code>${escapeHtml(token.text)}</code>`
        case 'strong':
          return `<strong>${renderInlineHtml(token.children)}</strong>`
        case 'em':
          return `<em>${renderInlineHtml(token.children)}</em>`
        case 'del':
          return `<del>${renderInlineHtml(token.children)}</del>`
        case 'link':
          return `<a href="${escapeHtml(token.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(token.label)}</a>`
      }
    })
    .join('')
}

/**
 * 将本地 Markdown/纯文本草稿转为干净、安全的 UEditor 兼容 HTML。
 * 保留段落、标题、列表、引用、代码块与表格，并对原始标签做完整转义。
 */
export function markdownToSubmissionHtml(source: string): string {
  const trimmed = source.replace(/\r\n/g, '\n').trim()
  if (!trimmed) return ''
  const blocks = parseMarkdown(trimmed)
  if (blocks.length === 0) return ''

  const parts: string[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const tag = `h${Math.min(4, Math.max(2, block.level + 1))}`
        parts.push(`<${tag}>${renderInlineHtml(parseInlineMarkdown(block.text))}</${tag}>`)
        break
      }
      case 'paragraph': {
        const lines = block.text
          .split('\n')
          .map((line) => renderInlineHtml(parseInlineMarkdown(line)))
        parts.push(`<p>${lines.join('<br/>')}</p>`)
        break
      }
      case 'code': {
        parts.push(`<pre><code>${escapeHtml(block.code)}</code></pre>`)
        break
      }
      case 'blockquote': {
        const inner = block.lines
          .map((line) => `<p>${renderInlineHtml(parseInlineMarkdown(line))}</p>`)
          .join('')
        parts.push(`<blockquote>${inner}</blockquote>`)
        break
      }
      case 'hr': {
        parts.push('<hr/>')
        break
      }
      case 'list': {
        const tag = block.ordered ? 'ol' : 'ul'
        const items = block.items
          .map((item) => {
            const prefix =
              typeof item.checked === 'boolean' ? (item.checked ? '[已完成] ' : '[待办] ') : ''
            return `<li>${prefix}${renderInlineHtml(parseInlineMarkdown(item.text))}</li>`
          })
          .join('')
        parts.push(`<${tag}>${items}</${tag}>`)
        break
      }
      case 'table': {
        const headCells = block.headers
          .map((cell) => `<th>${renderInlineHtml(parseInlineMarkdown(cell))}</th>`)
          .join('')
        const bodyRows = block.rows
          .map((row) => {
            const cells = block.headers
              .map((_, idx) => `<td>${renderInlineHtml(parseInlineMarkdown(row[idx] ?? ''))}</td>`)
              .join('')
            return `<tr>${cells}</tr>`
          })
          .join('')
        parts.push(`<table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`)
        break
      }
    }
  }
  return parts.join('\n')
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_full, code: string) => {
      const num = Number.parseInt(code, 10)
      return Number.isFinite(num) && num > 0 && num < 0x10ffff ? String.fromCodePoint(num) : ''
    })
}

/**
 * 将学习通题目/模板 HTML 清洗为排版清晰的可读纯文本，保留段落与列表换行。
 */
export function htmlToReadablePlainText(html: string): string {
  if (!html) return ''
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe[^>]*class=["'][^"']*attach-iframe[^"']*["'][^>]*>[\s\S]*?<\/iframe>/gi, '')
  const withBreaks = withoutScripts
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/td>\s*<td[^>]*>/gi, ' | ')
    .replace(/<\/th>\s*<th[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .reduce<string[]>((acc, line) => {
      if (!line) {
        if (acc.length > 0 && acc[acc.length - 1] !== '') acc.push('')
      } else {
        acc.push(line)
      }
      return acc
    }, [])
    .join('\n')
    .trim()
}

/**
 * 判断 UEditor 当前 HTML 是否包含真实内容（忽略空的 `<p><br/></p>`、`&nbsp;` 等占位标签）。
 */
export function hasMeaningfulHtmlContent(html: string): boolean {
  if (!html) return false
  if (/<img\b/i.test(html)) return true
  if (/<iframe\b[^>]*attach-iframe/i.test(html)) return true
  return htmlToReadablePlainText(html).length > 0
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * 为当前探测到的页面、题干、云端已有内容（含图片 HTML）与附件生成确定性指纹，
 * 防止审阅确认后远端草稿、题干、图片或题号在其他设备发生变化导致盲目覆盖。
 */
export function computeHomeworkProbeFingerprint(
  probe: Pick<HomeworkPageProbeResult, 'questions'> & { pageUrl?: string }
): string {
  let normalizedPageKey = ''
  if (probe.pageUrl) {
    try {
      const parsed = new URL(probe.pageUrl)
      const params = Array.from(parsed.searchParams.entries())
        .filter(([key]) =>
          /^(?:workid|answerid|courseid|clazzid|classid|taskrefid|workanswerid|knowledgeid)$/i.test(
            key
          )
        )
        .sort(([a], [b]) => a.localeCompare(b))
      normalizedPageKey = `${parsed.origin}${parsed.pathname}?${params.map(([k, v]) => `${k}=${v}`).join('&')}`
    } catch {
      normalizedPageKey = probe.pageUrl.trim()
    }
  }
  const canonical = JSON.stringify({
    page: normalizedPageKey,
    questions: probe.questions.map((q) => ({
      key: q.questionKey,
      prompt: q.promptText.trim(),
      hasExisting: q.hasExistingContent,
      existingHtml: q.existingContentHtml.trim(),
      existingText: q.existingContentText.trim(),
      attachments: q.existingAttachments.map((a) => `${a.objectId ?? ''}:${a.name}`).sort()
    }))
  })
  return `v1:${probe.questions.length}:${fnv1aHex(canonical)}:${canonical.length}`
}

export interface AutoStageDecision {
  decision: 'auto_stage' | 'needs_review'
  reasons: HomeworkStageReviewReason[]
  resolvedAnswers: Array<{
    questionKey: string
    contentMarkdown: string
    writeMode: 'replace' | 'append'
    fileIds: string[]
    filePaths: string[]
  }>
}

/**
 * 决策规则：
 * - 单道主观题且答题框为空、且提供了非空作答/附件：直接自动填稿并上传；
 * - 多道主观题（尚未逐题确认）、目标答题框已有内容（如老师模板/云端草稿）、
 *   远端页面在审阅后发生变更（指纹缺失或不匹配），或无任何可写入答案 / 存在未匹配的非空草稿：
 *   返回 `needs_review` 展示给用户确认，绝不静默丢稿或盲目覆盖。
 */
export function resolveAutoStageDecision(
  probe: Pick<HomeworkPageProbeResult, 'questions'> & {
    pageUrl?: string
    probeFingerprint?: string
  },
  answers: ReadonlyArray<{
    questionKey: string
    contentMarkdown: string
    writeMode: 'replace' | 'append'
    fileIds?: string[] | undefined
    filePaths?: string[] | undefined
  }>,
  confirmedReview: boolean,
  reviewedFingerprint?: string | null
): AutoStageDecision {
  if (probe.questions.length === 0) {
    return {
      decision: 'needs_review',
      reasons: ['no_subjective_questions'],
      resolvedAnswers: []
    }
  }

  const currentFingerprint = probe.probeFingerprint ?? computeHomeworkProbeFingerprint(probe)
  // 当 confirmedReview=true 时必须提供与当前页面一致的非空 probeFingerprint；
  // 缺失或不一致均视作远端页面已变化，必须重新审阅。
  const fingerprintMissing =
    confirmedReview && (typeof reviewedFingerprint !== 'string' || !reviewedFingerprint.trim())
  const fingerprintMismatch =
    confirmedReview &&
    typeof reviewedFingerprint === 'string' &&
    reviewedFingerprint.trim().length > 0 &&
    reviewedFingerprint.trim() !== currentFingerprint
  const fingerprintInvalid = fingerprintMissing || fingerprintMismatch
  const effectiveConfirmed = confirmedReview && !fingerprintInvalid

  const reasons: HomeworkStageReviewReason[] = []
  const pushReason = (reason: HomeworkStageReviewReason): void => {
    if (!reasons.includes(reason)) reasons.push(reason)
  }

  const questionByKey = new Map(probe.questions.map((q) => [q.questionKey, q]))
  const nonEmptyAnswers = answers.filter(
    (item) =>
      item.contentMarkdown.trim().length > 0 ||
      (item.fileIds?.length ?? 0) > 0 ||
      (item.filePaths?.length ?? 0) > 0
  )

  const usesDefaultOnly =
    nonEmptyAnswers.length > 0 &&
    nonEmptyAnswers.every((item) => item.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY)

  const resolvedAnswers: AutoStageDecision['resolvedAnswers'] = []
  let hasUnmappedAnswer = false

  if (probe.questions.length === 1) {
    const only = probe.questions[0]!
    const hasExplicitOnlyAnswer = nonEmptyAnswers.some(
      (item) => item.questionKey === only.questionKey
    )
    for (const item of nonEmptyAnswers) {
      if (item.questionKey === only.questionKey) {
        resolvedAnswers.push({
          questionKey: only.questionKey,
          contentMarkdown: item.contentMarkdown,
          writeMode: item.writeMode,
          fileIds: item.fileIds ?? [],
          filePaths: item.filePaths ?? []
        })
      } else if (item.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY && !hasExplicitOnlyAnswer) {
        resolvedAnswers.push({
          questionKey: only.questionKey,
          contentMarkdown: item.contentMarkdown,
          writeMode: item.writeMode,
          fileIds: item.fileIds ?? [],
          filePaths: item.filePaths ?? []
        })
      } else {
        hasUnmappedAnswer = true
      }
    }
    if (!effectiveConfirmed && only.hasExistingContent) {
      pushReason('existing_content')
    }
    if (hasUnmappedAnswer || resolvedAnswers.length === 0) {
      pushReason('multiple_questions')
    }
  } else {
    if (!effectiveConfirmed && usesDefaultOnly) {
      pushReason('multiple_questions')
      if (probe.questions.some((q) => q.hasExistingContent)) {
        pushReason('existing_content')
      }
    }
    for (const item of nonEmptyAnswers) {
      if (questionByKey.has(item.questionKey)) {
        resolvedAnswers.push({
          questionKey: item.questionKey,
          contentMarkdown: item.contentMarkdown,
          writeMode: item.writeMode,
          fileIds: item.fileIds ?? [],
          filePaths: item.filePaths ?? []
        })
      } else {
        // 包括与已匹配题目并存的非空 __default__ 草稿在内，任何未映射到实际题号的
        // 有效作答都必须要求人工审阅，绝不能在自动暂存时静默丢弃。
        hasUnmappedAnswer = true
      }
    }
    if (!effectiveConfirmed) {
      const hitsExisting = resolvedAnswers.some(
        (item) => questionByKey.get(item.questionKey)?.hasExistingContent === true
      )
      if (hitsExisting) pushReason('existing_content')
    }
    if (hasUnmappedAnswer || resolvedAnswers.length === 0) {
      pushReason('multiple_questions')
    }
  }

  if (fingerprintInvalid && reasons.length === 0) {
    if (probe.questions.some((q) => q.hasExistingContent)) {
      pushReason('existing_content')
    } else {
      pushReason('multiple_questions')
    }
  }

  if (reasons.length > 0) {
    return {
      decision: 'needs_review',
      reasons,
      resolvedAnswers
    }
  }

  return {
    decision: 'auto_stage',
    reasons: [],
    resolvedAnswers
  }
}

export function createEmptyDefaultQuestionAnswer(): HomeworkDraftQuestionAnswer {
  return {
    questionKey: DEFAULT_HOMEWORK_QUESTION_KEY,
    questionIndex: 1,
    contentMarkdown: '',
    writeMode: 'replace',
    files: []
  }
}

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
