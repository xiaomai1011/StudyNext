import { resolveNoticeCourseName } from '@shared/notice-course'
import { normalizeExamScore } from '@shared/today-schedule'
import {
  decodeEntities,
  hashString,
  matchFirst,
  normalizeText,
  readQueryParams,
  stripTags
} from './common'

export interface ChaoxingNoticeRecord {
  externalId: string
  title: string
  body: string
  category: 'course' | 'system' | 'notice'
  sender: string | null
  courseName: string | null
  publishedAt: string
  read: boolean | null
  url: string | null
}

export function parseNoticeList(raw: string): ChaoxingNoticeRecord[] {
  let payload: unknown
  try {
    payload = JSON.parse(raw)
  } catch {
    return []
  }
  const notices = (payload as { notices?: { list?: unknown[] } }).notices
  const list = Array.isArray(notices?.list) ? notices.list : []
  const result: ChaoxingNoticeRecord[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (!title) continue
    const rawUuid = typeof record.uuid === 'string' ? record.uuid : ''
    const externalId =
      rawUuid || `notice:${hashString(`${title}|${String(record.sendTime ?? '')}`)}`
    const receivers = Array.isArray(record.receiverArray)
      ? (record.receiverArray as Array<Record<string, unknown>>)
      : []
    const publishedAt =
      typeof record.sendTime === 'string'
        ? (toIsoDateTime(record.sendTime) ?? new Date().toISOString())
        : typeof record.insertTime === 'number'
          ? new Date(record.insertTime).toISOString()
          : new Date().toISOString()
    let url: string | null = null
    if (typeof record.attachment === 'string' && record.attachment) {
      try {
        const attachments = JSON.parse(record.attachment) as Array<{
          att_web?: { url?: string }
        }>
        const candidate = attachments[0]?.att_web?.url
        if (typeof candidate === 'string' && /^https:\/\//.test(candidate)) url = candidate
      } catch {
        // Attachment payload is optional.
      }
    }
    const bodySource =
      typeof record.content === 'string' && record.content.trim()
        ? record.content
        : typeof record.rtf_content === 'string'
          ? stripTags(record.rtf_content)
          : ''
    const decodedRawBody = decodeEntities(bodySource)
    const body = decodedRawBody.replace(/\s+/g, ' ').trim().slice(0, 500)
    const sender = typeof record.createrName === 'string' ? record.createrName.trim() || null : null
    const explicitCourseName =
      typeof record.courseName === 'string'
        ? record.courseName
        : typeof record.coursename === 'string'
          ? record.coursename
          : null
    const courseName = resolveNoticeCourseName({
      title,
      body,
      rawBody: decodedRawBody,
      sender,
      explicitCourseName,
      receivers
    })
    result.push({
      externalId,
      title,
      body,
      category: courseName ? 'course' : 'notice',
      sender,
      courseName,
      publishedAt,
      read:
        typeof record.isread === 'number'
          ? record.isread === 1
          : typeof record.isread === 'string'
            ? record.isread === '1'
            : null,
      url
    })
  }
  return result
}

export interface ChaoxingExamRecord {
  externalId: string
  title: string
  courseName: string | null
  startAt: string | null
  endAt: string | null
  durationMinutes: number | null
  examStatus: string
  answerStatus: string
  score: string | null
  mode: string | null
  sourceUrl: string | null
}

/**
 * 解析学习通“考试列表”表格。
 *
 * 列序与平台一致：编号 / 名称 / 时间 / 时长 / 考试状态 / 作答状态 / 分数 / 方式 / 操作。
 * 页面改版或空列表时返回空数组，不抛错；单行解析失败只跳过该行。
 */
export function parseExamList(html: string): ChaoxingExamRecord[] {
  if (html.includes('暂无符合条件的考试')) return []
  const exams: ChaoxingExamRecord[] = []
  const seen = new Set<string>()
  const rowPattern = /<tr[^>]*class="[^"]*dataTr[^"]*"[^>]*>([\s\S]*?)<\/tr>/gi
  let match: RegExpExecArray | null
  while ((match = rowPattern.exec(html)) !== null) {
    const row = match[1] ?? ''
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) =>
      normalizeText(stripTags(cell[1] ?? ''))
    )
    if (cells.length < 8 || !cells[1]) continue
    const title = cells[1]
    const timeText = cells[2] ?? ''
    const start = parseExamDate(timeText)
    if (!start) continue
    const endMatch = /至\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/.exec(timeText)
    const end = endMatch ? toIsoDateTime(`${endMatch[1] ?? ''} ${endMatch[2] ?? ''}`) : null
    const href = matchFirst(row, /href="([^"]+)"/i)
    const sourceUrl = href ? absoluteExamUrl(decodeEntities(href)) : null
    const externalId =
      (sourceUrl ? readExamId(sourceUrl) : null) ?? `exam:${hashString(`${title}|${start}`)}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const duration = Number.parseInt(cells[3] ?? '', 10)
    exams.push({
      externalId,
      title,
      courseName: null,
      startAt: start,
      endAt: end,
      durationMinutes: Number.isFinite(duration) ? duration : null,
      examStatus: cells[4] ?? '',
      answerStatus: cells[5] ?? '',
      score: normalizeExamScore(cells[6]),
      mode: cells[7] || null,
      sourceUrl
    })
  }
  return exams
}

function parseExamDate(text: string): string | null {
  const match = /(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})/.exec(text)
  return match ? toIsoDateTime(`${match[1] ?? ''} ${match[2] ?? ''}`) : null
}

function toIsoDateTime(value: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim())
  if (!match) return null
  const hour = (match[2] ?? '0').padStart(2, '0')
  const second = (match[4] ?? '00').padStart(2, '0')
  const date = new Date(`${match[1]}T${hour}:${match[3]}:${second}+08:00`)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function absoluteExamUrl(href: string): string | null {
  if (!href || href.startsWith('javascript:') || href.startsWith('#')) return null
  try {
    return new URL(href, 'https://mooc1-api.chaoxing.com').toString()
  } catch {
    return null
  }
}

function readExamId(url: string): string | null {
  const params = readQueryParams(url)
  return params.get('examid') ?? params.get('exam_id') ?? params.get('testid') ?? null
}
