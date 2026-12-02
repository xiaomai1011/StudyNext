export type MarkdownInlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: MarkdownInlineToken[] }
  | { type: 'em'; children: MarkdownInlineToken[] }
  | { type: 'del'; children: MarkdownInlineToken[] }
  | { type: 'link'; label: string; href: string }

export interface MarkdownListItem {
  text: string
  lineIndex: number
  checked?: boolean | undefined
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: MarkdownListItem[] }
  | { type: 'table'; headers: string[]; rows: string[][] }

const TASK_ITEM_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/
const UNORDERED_ITEM_RE = /^\s*[-*+]\s+(.*)$/
const ORDERED_ITEM_RE = /^\s*\d+\.\s+(.*)$/
const HEADING_RE = /^(#{1,4})\s+(.*)$/
const FENCE_RE = /^```([\w+-]*)\s*$/
const HR_RE = /^\s*(?:---+|\*\*\*+|___+)\s*$/
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index]
  const separator = lines[index + 1]
  if (!header || !separator) return false
  if (!header.includes('|')) return false
  return TABLE_SEP_RE.test(separator)
}

function isBlockStarter(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? ''
  if (!line.trim()) return true
  if (FENCE_RE.test(line.trim())) return true
  if (HEADING_RE.test(line.trim())) return true
  if (HR_RE.test(line)) return true
  if (/^\s*>\s?/.test(line)) return true
  if (TASK_ITEM_RE.test(line) || UNORDERED_ITEM_RE.test(line) || ORDERED_ITEM_RE.test(line)) {
    return true
  }
  if (isTableStart(lines, index)) return true
  return false
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let i = 0

  while (i < lines.length) {
    const rawLine = lines[i] ?? ''
    const trimmed = rawLine.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    const fenceMatch = FENCE_RE.exec(trimmed)
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? ''
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '')
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    // Heading
    const headingMatch = HEADING_RE.exec(trimmed)
    if (headingMatch) {
      const level = Math.min(4, Math.max(1, (headingMatch[1] ?? '#').length)) as 1 | 2 | 3 | 4
      blocks.push({ type: 'heading', level, text: (headingMatch[2] ?? '').trim() })
      i += 1
      continue
    }

    // Horizontal rule
    if (HR_RE.test(rawLine)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    // Table
    if (isTableStart(lines, i)) {
      const headers = splitTableCells(rawLine)
      const rows: string[][] = []
      i += 2
      while (i < lines.length) {
        const rowLine = lines[i] ?? ''
        if (!rowLine.trim() || !rowLine.includes('|')) break
        rows.push(splitTableCells(rowLine))
        i += 1
      }
      blocks.push({ type: 'table', headers, rows })
      continue
    }

    // Blockquote
    if (/^\s*>\s?/.test(rawLine)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''))
        i += 1
      }
      blocks.push({ type: 'blockquote', lines: quoteLines })
      continue
    }

    // Unordered or task list
    if (TASK_ITEM_RE.test(rawLine) || UNORDERED_ITEM_RE.test(rawLine)) {
      const items: MarkdownListItem[] = []
      while (i < lines.length) {
        const current = lines[i] ?? ''
        const taskMatch = TASK_ITEM_RE.exec(current)
        if (taskMatch) {
          items.push({
            text: (taskMatch[2] ?? '').trim(),
            lineIndex: i,
            checked: (taskMatch[1] ?? ' ').toLowerCase() === 'x'
          })
          i += 1
          continue
        }
        const ulMatch = UNORDERED_ITEM_RE.exec(current)
        if (ulMatch) {
          items.push({
            text: (ulMatch[1] ?? '').trim(),
            lineIndex: i
          })
          i += 1
          continue
        }
        break
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    // Ordered list
    if (ORDERED_ITEM_RE.test(rawLine)) {
      const items: MarkdownListItem[] = []
      while (i < lines.length) {
        const current = lines[i] ?? ''
        const olMatch = ORDERED_ITEM_RE.exec(current)
        if (!olMatch) break
        items.push({
          text: (olMatch[1] ?? '').trim(),
          lineIndex: i
        })
        i += 1
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    // Paragraph (join contiguous non-block lines)
    const paraLines: string[] = [rawLine]
    i += 1
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i] ?? '')
      i += 1
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') })
  }

  return blocks
}

const INLINE_PATTERN =
  /(`[^`\n]+`)|(\[([^\]\n]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g

export function parseInlineMarkdown(text: string): MarkdownInlineToken[] {
  if (!text) return []
  const tokens: MarkdownInlineToken[] = []
  let lastIndex = 0
  // Use a fresh RegExp per invocation because recursive strong/em/del calls
  // would otherwise reset a shared module-level regex's lastIndex and loop forever.
  const pattern = new RegExp(INLINE_PATTERN.source, 'g')

  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: text.slice(lastIndex, match.index) })
    }

    if (match[1]) {
      tokens.push({ type: 'code', text: match[1].slice(1, -1) })
    } else if (match[2] && match[3] && match[4]) {
      if (isSafeHttpUrl(match[4])) {
        tokens.push({ type: 'link', label: match[3], href: match[4].trim() })
      } else {
        tokens.push({ type: 'text', text: match[3] })
      }
    } else if (match[5] && match[6]) {
      tokens.push({ type: 'strong', children: parseInlineMarkdown(match[6]) })
    } else if (match[7] && match[8]) {
      tokens.push({ type: 'del', children: parseInlineMarkdown(match[8]) })
    } else if (match[9] && match[10]) {
      tokens.push({ type: 'em', children: parseInlineMarkdown(match[10]) })
    }

    lastIndex = pattern.lastIndex
  }

  if (lastIndex < text.length) {
    tokens.push({ type: 'text', text: text.slice(lastIndex) })
  }

  return tokens
}

export function toggleMarkdownCheckbox(source: string, lineIndex: number): string {
  const useCrlf = source.includes('\r\n')
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const target = lines[lineIndex]
  if (target === undefined) return source
  const updated = target.replace(
    /^(\s*[-*+]\s+\[)([ xX])(\]\s+.*)$/,
    (_full, prefix: string, mark: string, rest: string) =>
      `${prefix}${mark.toLowerCase() === 'x' ? ' ' : 'x'}${rest}`
  )
  if (updated === target) return source
  lines[lineIndex] = updated
  return lines.join(useCrlf ? '\r\n' : '\n')
}

export function countMarkdownCheckboxes(source: string): { checked: number; total: number } {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  let inFence = false
  let checked = 0
  let total = 0

  for (const line of lines) {
    if (FENCE_RE.test(line.trim())) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const match = TASK_ITEM_RE.exec(line)
    if (!match) continue
    total += 1
    if ((match[1] ?? ' ').toLowerCase() === 'x') checked += 1
  }

  return { checked, total }
}

export function extractMarkdownPlainText(source: string, maxLength = 160): string {
  const plain = source
    .replace(/\r\n/g, '\n')
    .replace(/```[\w+-]*\n[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
    .replace(/[*_~`]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (plain.length <= maxLength) return plain
  return `${plain.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`
}
