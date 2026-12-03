import type { ChaoxingExamRecord } from '../parsers'
import {
  buildChaoxingUrl,
  isNumericId,
  LOGIN_PAGE_PATTERN,
  safeHttpsUrl,
  WAF_BODY_PATTERN
} from './http'
import {
  decodeEntities,
  hashString,
  normalizeWhitespace,
  readAttribute,
  stripTags,
  toIsoTimestamp
} from './parse-utils'
import type { ChaoxingMobileWorkRecord } from './types'

/**
 * 移动 H5 作业 / 考试页面兜底地址构造与只读 HTML 解析。
 */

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
