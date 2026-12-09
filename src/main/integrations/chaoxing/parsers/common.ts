export class ChaoxingParseError extends Error {
  constructor(
    readonly code: 'NOT_LOGGED_IN' | 'SIGNATURE_INVALID' | 'UNEXPECTED_PAGE',
    message: string
  ) {
    super(message)
    this.name = 'ChaoxingParseError'
  }
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** HTML 中不参与嵌套计数的空元素。 */
export const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

/** 从开始标签处向后匹配同名结束标签，返回区域结束下标；无法平衡时返回 null。 */
export function findElementEnd(html: string, startIndex: number, tag: string): number | null {
  if (VOID_TAGS.has(tag)) return startIndex
  const pattern = new RegExp(`<(/?)${tag}(?=[\\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*?>`, 'gi')
  pattern.lastIndex = startIndex
  let depth = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(html)) !== null) {
    const closing = match[1] === '/'
    const selfClosing = match[0].endsWith('/>')
    if (closing) {
      depth -= 1
      if (depth === 0) return match.index + match[0].length
      if (depth < 0) return null
      continue
    }
    if (selfClosing) continue
    depth += 1
  }
  return null
}

export function cleanOptional(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

export function readAttribute(html: string, name: string): string | null {
  const match = html.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i'))
  return match ? decodeEntities(match[1] ?? '') : null
}

export function hashString(value: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildCstIso(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number
): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return new Date(
    `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+08:00`
  ).toISOString()
}

export function absoluteHomeworkUrl(raw: string): string {
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw
  if (raw.startsWith('//')) return `https:${raw}`
  if (raw.startsWith('/')) return `https://mooc1.chaoxing.com${raw}`
  return `https://mooc1.chaoxing.com/${raw}`
}

export function readHomeworkId(url: string): string | null {
  const params = readQueryParams(url)
  return params.get('workid') ?? params.get('answerid') ?? params.get('id') ?? null
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function readQueryParams(rawUrl: string): Map<string, string> {
  const result = new Map<string, string>()
  const queryIndex = rawUrl.indexOf('?')
  if (queryIndex === -1) return result
  const query = rawUrl.slice(queryIndex + 1).split('#')[0] ?? ''
  for (const pair of query.split('&')) {
    const [rawKey, rawValue] = pair.split('=')
    if (!rawKey) continue
    const key = decodeURIComponent(rawKey).toLowerCase()
    result.set(key, decodeURIComponent(rawValue ?? ''))
  }
  return result
}

function findEnclosingLi(html: string, index: number): { start: number; end: number } | null {
  const minStart = Math.max(0, index - 8000)
  let searchFrom = index
  while (searchFrom >= minStart) {
    const start = html.lastIndexOf('<li', searchFrom)
    if (start === -1 || start < minStart) return null
    const nextChar = html[start + 3]
    if (
      nextChar === ' ' ||
      nextChar === '>' ||
      nextChar === '\t' ||
      nextChar === '\r' ||
      nextChar === '\n'
    ) {
      const end = findElementEnd(html, start, 'li')
      if (end !== null && end >= index && end - start < 12000) {
        return { start, end }
      }
    }
    searchFrom = start - 1
  }
  return null
}

export function blockAround(html: string, index: number): string {
  const courseStart = html.lastIndexOf('<div class="course ', index)
  if (courseStart !== -1 && index - courseStart < 8000) {
    const end = findElementEnd(html, courseStart, 'div')
    if (end !== null && end >= index && end - courseStart < 12000) {
      return html.slice(courseStart, end)
    }
    return html.slice(courseStart, index + 3200)
  }
  // 真实学习通课程卡片 `<li class="course ...">` 内常嵌套操作菜单
  // `<ul class="hanlde-list"><li>移动到</li><li>退课</li></ul>`；
  // 必须用标签深度平衡查找外层 `<li>...</li>`，绝不能被嵌套的 `</li>` 提前截断。
  const liBounds = findEnclosingLi(html, index)
  if (liBounds) {
    return html.slice(liBounds.start, liBounds.end)
  }
  return html.slice(Math.max(0, index - 3000), index + 3000)
}

export function matchFirst(text: string, pattern: RegExp): string | null {
  const match = pattern.exec(text)
  return match?.[1] ?? null
}

export function normalizeText(value: string | null | undefined): string | null {
  if (!value) return null
  const normalized = decodeEntities(value).replace(/\s+/g, ' ').trim()
  return normalized.length > 0 ? normalized : null
}

export function decodeEntities(value: string): string {
  const decodeCodePoint = (entity: string, code: number): string =>
    code <= 0x10ffff ? String.fromCodePoint(code) : entity
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&#(\d+);/g, (entity, code: string) => decodeCodePoint(entity, Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (entity, code: string) =>
      decodeCodePoint(entity, Number.parseInt(code, 16))
    )
}
