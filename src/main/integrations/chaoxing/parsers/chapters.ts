import { decodeEntities, safeDecode } from './common'

export interface ChaoxingChapterResource {
  name: string
  size: string | null
  type: string | null
  url: string | null
  objectId: string | null
}

export interface ChaoxingChapterSection {
  number: string
  title: string
  completed: boolean
  pendingCount: number
  locked: boolean
  chapterId: string | null
  resources: ChaoxingChapterResource[]
}

export interface ChaoxingChapter {
  number: string
  title: string
  sections: ChaoxingChapterSection[]
}

export interface ChaoxingChapterList {
  chapters: ChaoxingChapter[]
  done: number
  /**
   * 平台明确显示的任务点总数。
   * null 表示页面没有返回“已完成任务点”标记，不能解释为真实 0。
   */
  total: number | null
  sourceUrl: string | null
  enc: string | null
}

/**
 * 解析课程章节页。平台结构：
 * - 一级章：div.catalog_num + div.catalog_name.newCatalog_name > a > span[title]
 * - 二级节：div.chapter_item[title]，内部 span.catalog_sbar 为节序号，
 *   icon_yiwanc 表示已完成，span.catalog_points_yi 为待完成任务点数。
 * 单章/单节解析失败只跳过该节点，不影响整门课。
 */
export function parseChapterList(html: string): ChaoxingChapterList {
  const chapterMatches = [
    ...html.matchAll(
      /<div class="catalog_num fl"><span><i><em[^>]*>(\d+)<\/em><\/i><\/span><\/div>\s*<div class="catalog_name newCatalog_name"[^>]*>\s*<a class="clicktitle">\s*<span title="([^"]*)"/g
    )
  ]
  const chapters: ChaoxingChapter[] = chapterMatches.map((match) => ({
    number: match[1] ?? '',
    title: decodeEntities(match[2] ?? '').trim(),
    sections: []
  }))
  const sectionMatches = [...html.matchAll(/<div class="chapter_item"[^>]*title="([^"]*)"/g)]
  for (const match of sectionMatches) {
    const position = match.index ?? 0
    const segment = html.slice(position, position + 2600)
    const end = segment.indexOf('</li>')
    const block = end > 0 ? segment.slice(0, end) : segment
    const number = /<span class="catalog_sbar">([\d.]+)<\/span>/.exec(block)?.[1]
    if (!number) continue
    const pending = /<span class="catalog_points_yi">(\d+)<\/span>/.exec(block)?.[1]
    let chapterIndex = -1
    for (let index = 0; index < chapterMatches.length; index += 1) {
      if ((chapterMatches[index]?.index ?? 0) < position) chapterIndex = index
    }
    if (chapterIndex < 0) continue
    const chapter = chapters[chapterIndex]
    if (!chapter) continue
    const chapterId = /toOld\('(\d+)',\s*'(\d+)',\s*'(\d+)',\s*0\)/.exec(block)?.[2] ?? null
    chapter.sections.push({
      number,
      title: decodeEntities(match[1] ?? '').trim(),
      completed: block.includes('icon_yiwanc'),
      pendingCount: pending ? Number.parseInt(pending, 10) : 0,
      locked: block.includes('暂未开放'),
      chapterId,
      resources: []
    })
  }
  const progressMatch = /已完成任务点:\s*<span[^>]*>(\d+)<\/span>\s*\/\s*(\d+)/.exec(html)
  // 缺少“已完成任务点”标记时是“未知”，不是平台明确返回的 0。
  const done = progressMatch ? Number.parseInt(progressMatch[1] ?? '0', 10) : 0
  const total = progressMatch ? Number.parseInt(progressMatch[2] ?? '0', 10) : null
  const sourceUrlMatch = /data-studynext-chapter-url="([^"]*)"/.exec(html)
  const sourceUrl = sourceUrlMatch
    ? safeDecode(decodeEntities(sourceUrlMatch[1] ?? '')) || null
    : null
  const encMatch = /var\s+enc\s*=\s*["']([^"']+)["']/.exec(html)
  const enc = encMatch?.[1] ?? null
  return { chapters, done, total, sourceUrl, enc }
}

/**
 * 从 knowledge/cards 页面脚本中的 mArg.attachments 提取附件元数据。
 * 这些附件位于章节点内容里，不在课程“资料”标签页的列表中。
 */
export function parseKnowledgeCardResources(html: string): ChaoxingChapterResource[] {
  // Prefer raw JSON so HTML entity-like text inside filenames is not corrupted.
  return parseCardAttachments(html) ?? parseCardAttachments(decodeEntities(html)) ?? []
}

function parseCardAttachments(html: string): ChaoxingChapterResource[] | null {
  const marker = /"attachments"\s*:\s*\[/.exec(html)
  if (!marker) return null
  const start = marker.index + marker[0].length - 1
  let depth = 0
  let end = -1
  let inString = false
  let escaped = false
  for (let index = start; index < html.length; index += 1) {
    const char = html[index]
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') inString = true
    else if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  if (end < 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(html.slice(start, end))
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) return null
  const resources: ChaoxingChapterResource[] = []
  const seen = new Set<string>()
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const property = record.property
    if (!property || typeof property !== 'object') continue
    const detail = property as Record<string, unknown>
    const name =
      typeof detail.name === 'string'
        ? detail.name
        : typeof detail.title === 'string'
          ? detail.title
          : ''
    if (!name.trim()) continue
    const url =
      typeof detail.src === 'string' && /^https?:\/\//i.test(detail.src) ? detail.src : null
    const objectId =
      [detail.objectid, detail.objectId, record.objectid, record.objectId]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find(Boolean) ?? null
    const key = `${objectId ?? ''}|${name.trim()}`
    if (seen.has(key)) continue
    seen.add(key)
    resources.push({
      name: name.trim(),
      size: typeof detail.hsize === 'string' ? detail.hsize : null,
      type:
        (typeof detail.type === 'string' && detail.type.trim()) ||
        /\.[\w]+$/.exec(name.trim())?.[0] ||
        null,
      url,
      objectId
    })
  }
  return resources
}

/** Only request extra cards when the page advertises them. */
export function extractKnowledgeCardCount(html: string): number {
  let count = 1
  for (const match of html.matchAll(/\bcardcount["']?\s*[:=]\s*["']?(\d+)/gi)) {
    count = Math.max(count, Number(match[1]))
  }
  for (const match of html.matchAll(/\bchangeDisplayContent\(\s*["']?(\d+)/g)) {
    count = Math.max(count, Number(match[1]) + 1)
  }
  return Math.min(count, 5)
}
