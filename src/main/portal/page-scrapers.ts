import { net, session } from 'electron'
import { PORTAL_PARTITION } from '@shared/constants'
import { isAllowedPortalUrl } from './security'

export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  throw error
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 可取消的等待：取消时立即 reject，且清理定时器与监听，避免残留回调。 */
export function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const abort = (): void => {
      if (timer !== null) clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      const error = new Error('请求已取消')
      error.name = 'AbortError'
      reject(error)
    }
    if (signal?.aborted) {
      abort()
      return
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export interface FrameProbe {
  count: number
  hasEmptyCopy: boolean
}

/** 兼容只返回数字的历史脚本（以及只关心计数的测试替身）。 */
export function normalizeFrameProbe(value: unknown): FrameProbe {
  if (typeof value === 'number') return { count: value, hasEmptyCopy: false }
  if (typeof value !== 'object' || value === null) return { count: 0, hasEmptyCopy: false }
  const record = value as { count?: unknown; hasEmptyCopy?: unknown }
  return {
    count: typeof record.count === 'number' ? record.count : 0,
    hasEmptyCopy: record.hasEmptyCopy === true
  }
}

export const OUTER_HTML_SCRIPT = 'document.documentElement.outerHTML'

export const COURSE_GRID_COUNT_SCRIPT =
  '(document.body ? (document.body.innerHTML.match(/stucoursemiddle/g) || []).length : 0)'

export const AVATAR_RECT_SCRIPT = `(() => {
  const image = document.querySelector('img.icon-head, img.head-img')
  if (!image) return null
  const box = image.getBoundingClientRect()
  return {
    x: Math.max(0, Math.floor(box.x)),
    y: Math.max(0, Math.floor(box.y)),
    width: Math.max(1, Math.floor(box.width)),
    height: Math.max(1, Math.floor(box.height))
  }
})()`

export function buildCourseNavClickScript(label: '章节' | '资料'): string {
  return `(() => { const el = Array.from(document.querySelectorAll('span.nav_content, a')).find((item) => item.textContent.trim() === '${label}'); if (el) { el.click(); return true } return false })()`
}

export const CHAPTER_PROBE_SCRIPT = `(() => {
  const count = document.querySelectorAll('.chapter_item, .catalog_name').length
  const text = (document.body && document.body.innerText) || ''
  // 外层课程壳页面常常包着一个仍在加载的子 iframe；它自己永远不会
  // 变成“章节页”，所以这类帧绝不能宣布空结果。
  const hasChildFrame = document.querySelectorAll('iframe').length > 0
  const chapterLikePage =
    /(?:studentcourse|chapter|coursetree)/i.test(location.href) ||
    document.querySelector('.chapter_td, .catalog_box, .chapter_unit, #coursetree') !== null
  const explicitEmpty =
    /暂无(?:章节|目录|学习内容|课程内容)|没有(?:章节|目录)|课程暂无章节/.test(text)
  const genericEmpty =
    chapterLikePage && /暂无(?:内容|数据)|没有内容/.test(text)
  const hasEmptyCopy =
    count === 0 &&
    document.readyState === 'complete' &&
    !hasChildFrame &&
    (explicitEmpty || genericEmpty)
  return { count, hasEmptyCopy }
})()`

export const MATERIAL_PROBE_SCRIPT = `(() => {
  const count = document.querySelectorAll('ul.dataBody_td').length
  const text = (document.body && document.body.innerText) || ''
  const match = text.match(/当前页共\\s*(\\d+)\\s*个/)
  // 外层壳页面（自己包着 iframe）不能凭“暂无内容”判定资料为空。
  const hasChildFrame = document.querySelectorAll('iframe').length > 0
  const materialLikePage =
    /(?:coursedata|stu-datalist)/i.test(location.href) ||
    document.querySelector('.dataBody, .dataHead') !== null
  const explicitEmpty =
    /暂无(?:资料|课件|文件)|没有(?:资料|课件|文件)|无资料|无需资料/.test(text)
  const genericEmpty =
    materialLikePage && /暂无(?:内容|数据)|没有内容/.test(text)
  const hasEmptyCopy =
    count === 0 &&
    document.readyState === 'complete' &&
    !hasChildFrame &&
    (explicitEmpty || genericEmpty)
  return { count, total: match ? Number(match[1]) : 0, hasEmptyCopy }
})()`

export const MATERIAL_PAGINATION_SCRIPT = `(async () => {
  const numeric = (el) => /^\\s*\\d+\\s*$/.test((el && el.textContent) || '')
  const pageNumbers = Array.from(document.querySelectorAll('a, button, li'))
    .filter((el) => numeric(el) && Number(el.textContent.trim()) > 1 && Number(el.textContent.trim()) <= 30)
    .map((el) => Number(el.textContent.trim()))
  const allUnique = Array.from(new Set(pageNumbers)).sort((a, b) => a - b)
  const unique = allUnique.slice(0, 10)
  if (unique.length === 0) return ''
  // 还有没读完的页码：结果必须标记为截断，不能假称完整。
  let truncated = allUnique.length > unique.length
  let html = ''
  for (const page of unique) {
    const target = Array.from(document.querySelectorAll('a, button, li')).find(
      (el) => numeric(el) && Number(el.textContent.trim()) === page
    )
    if (!target) {
      truncated = true
      continue
    }
    try {
      target.click()
      await new Promise((resolve) => setTimeout(resolve, 900))
      const rows = Array.from(document.querySelectorAll('ul.dataBody_td'))
      if (rows.length === 0) {
        truncated = true
        continue
      }
      html += rows.map((el) => el.outerHTML).join('')
    } catch {
      truncated = true
    }
  }
  if (truncated) html += '<div data-studynext-materials-truncated="1"></div>'
  return html
})()`

export const SYNC_PAGE_ABORT_SCRIPT =
  'window.__studyNextSyncAbort = true; window.__studyNextSyncController?.abort()'

export const SCHEDULE_FETCH_SCRIPT = `(async () => {
  window.__studyNextSyncAbort = false
  window.__studyNextSyncController = new AbortController()
  const post = async (body) => {
    if (window.__studyNextSyncAbort) return null
    const response = await fetch('/pc/curriculum/getMyLessons', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body,
      credentials: 'include',
      signal: window.__studyNextSyncController.signal
    })
    return response.json()
  }
  const first = await post('')
  const maxWeek = Math.min(Number(first && first.data && first.data.curriculum && first.data.curriculum.maxWeek) || 20, 30)
  const weeks = []
  // 读取失败（含被取消）的周次必须显式报告，而不是静默当成“没有课”。
  const failedWeeks = []
  // 各周查询彼此独立：按 4 周一块并行读取以缩短总耗时，
  // 结果仍按周次升序回填，输出与串行实现完全一致。
  const CHUNK_SIZE = 4
  for (let start = 1; start <= maxWeek; start += CHUNK_SIZE) {
    if (window.__studyNextSyncAbort) break
    const end = Math.min(start + CHUNK_SIZE - 1, maxWeek)
    const chunkWeeks = []
    for (let week = start; week <= end; week += 1) chunkWeeks.push(week)
    const chunkResults = await Promise.all(
      chunkWeeks.map(async (week) => {
        // 取消标记在这里也要检查：分块并行时不能在取消后继续发请求。
        if (window.__studyNextSyncAbort) return null
        try {
          const payload = await post('week=' + week)
          if (payload && payload.result === 1) {
            return { week, lessons: (payload.data && payload.data.lessonArray) || [], failed: false }
          }
        } catch {
          // 单周失败不阻断其他周；上层会按 failedWeeks 提示。
        }
        // 主动取消不是“失败周”：不要把取消污染成课表不完整。
        return { week, lessons: [], failed: !window.__studyNextSyncAbort }
      })
    )
    for (const entry of chunkResults) {
      if (!entry) continue
      if (entry.failed) {
        failedWeeks.push(entry.week)
        continue
      }
      weeks.push({ week: entry.week, lessons: entry.lessons })
    }
  }
  return JSON.stringify({
    curriculum: (first && first.data && first.data.curriculum) || {},
    weeks,
    failedWeeks
  })
})()`

export const EXAM_LIST_FETCH_SCRIPT = `(async () => {
  window.__studyNextSyncAbort = false
  window.__studyNextSyncController = new AbortController()
  const response = await fetch('/exam-ans/exam/test/examcode/examlist?status=-1', {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'text/html' },
    signal: window.__studyNextSyncController.signal
  })
  return response.text()
})()`

export const NOTICE_LIST_FETCH_SCRIPT = `(async () => {
  window.__studyNextSyncAbort = false
  window.__studyNextSyncController = new AbortController()
  const all = [];
  let lastValue = 0;
  for (let page = 0; page < 3; page += 1) {
    if (window.__studyNextSyncAbort) break
    const response = await fetch('/pc/notice/getNoticeList', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      signal: window.__studyNextSyncController.signal,
      body: JSON.stringify({ type: 0, notice_type: 0, lastValue, sort: 0, folderUUID: '', kw: '', startTime: '', endTime: '', gKw: '', gName: '', year: '', tag: '', fidsCode: '', filterSenderPuids: '', filterTags: '' })
    });
    const data = await response.json();
    const list = Array.isArray(data?.notices?.list) ? data.notices.list : [];
    all.push(...list);
    const next = Number(data?.notices?.lastGetId ?? 0);
    if (list.length === 0 || !Number.isFinite(next) || next <= 0 || next === lastValue) break;
    lastValue = next;
  }
  return JSON.stringify({ notices: { list: all } });
})()`

export function listAllFrames(contents: Electron.WebContents): Electron.WebFrameMain[] {
  const mainFrame = contents.mainFrame
  return [mainFrame, ...mainFrame.framesInSubtree.filter((frame) => frame !== mainFrame)]
}

export async function scrapeAvatarDataUrl(
  uid: string,
  getContents: () => Electron.WebContents | null | undefined
): Promise<string | null> {
  if (!/^\d{1,32}$/.test(uid)) return null
  const target = `https://photo.chaoxing.com/p/${uid}_80?temp=${Date.now()}`
  if (!isAllowedPortalUrl(target)) return null
  try {
    const portalSession = session.fromPartition(PORTAL_PARTITION)
    const response = await portalSession.fetch(target, {
      credentials: 'include',
      cache: 'no-store',
      headers: { Referer: 'https://i.chaoxing.com/base' }
    })
    if (response.ok) {
      const contentType = response.headers.get('content-type') ?? ''
      if (contentType.startsWith('image/')) {
        const buffer = Buffer.from(await response.arrayBuffer())
        if (buffer.length >= 32 && buffer.length <= 2 * 1024 * 1024) {
          return `data:${contentType};base64,${buffer.toString('base64')}`
        }
      }
    }
    const fromNet = await new Promise<string | null>((resolve) => {
      const request = net.request({
        url: target,
        session: portalSession,
        useSessionCookies: true,
        redirect: 'follow'
      })
      request.setHeader('Referer', 'https://i.chaoxing.com/base')
      request.on('response', (avatarResponse) => {
        const contentType = String(avatarResponse.headers['content-type'] ?? '')
        if (avatarResponse.statusCode !== 200 || !contentType.startsWith('image/')) {
          avatarResponse.on('data', () => undefined)
          avatarResponse.on('end', () => resolve(null))
          return
        }
        const chunks: Buffer[] = []
        avatarResponse.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
        avatarResponse.on('end', () => {
          const buffer = Buffer.concat(chunks)
          resolve(
            buffer.length >= 32 && buffer.length <= 2 * 1024 * 1024
              ? `data:${contentType};base64,${buffer.toString('base64')}`
              : null
          )
        })
        avatarResponse.on('error', () => resolve(null))
      })
      request.on('error', () => resolve(null))
      request.end()
    })
    if (fromNet) return fromNet
    const contents = getContents()
    if (!contents || contents.isDestroyed()) return null
    try {
      const rect = (await contents.executeJavaScript(AVATAR_RECT_SCRIPT)) as {
        x: number
        y: number
        width: number
        height: number
      } | null
      if (!rect) return null
      const image = await contents.capturePage(rect)
      return image.isEmpty() ? null : image.toDataURL()
    } catch {
      return null
    }
  } catch {
    return null
  }
}

export async function scrapeCoursePageHtml(
  contents: Electron.WebContents,
  signal?: AbortSignal
): Promise<string | null> {
  let best: string | null = null
  let bestCount = 0
  for (const frame of listAllFrames(contents)) {
    throwIfAborted(signal)
    try {
      const count = (await frame.executeJavaScript(COURSE_GRID_COUNT_SCRIPT, true)) as number
      if (typeof count === 'number' && count > bestCount) {
        const html = (await frame.executeJavaScript(OUTER_HTML_SCRIPT, true)) as string
        if (typeof html === 'string' && html.length > 0) {
          best = html
          bestCount = count
        }
      }
    } catch {
      // Frame may be detached or still loading; try the next one.
    }
  }
  return best
}

export async function scrapeChapterHtmlFromContents(
  contents: Electron.WebContents,
  isStillOwned: () => boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const navClickScript = buildCourseNavClickScript('章节')
  let emptyStreak = 0
  let emptyHtml: string | null = null
  for (let attempt = 0; attempt < 15; attempt += 1) {
    throwIfAborted(signal)
    if (!isStillOwned()) return null
    if (attempt === 0 || attempt === 4) {
      try {
        await contents.mainFrame.executeJavaScript(navClickScript, true)
      } catch {
        // Navigation may be mid-load; the next attempt retries.
      }
    }
    let best: string | null = null
    let bestCount = 0
    let bestUrl = ''
    let frameEmptyHtml: string | null = null
    for (const frame of listAllFrames(contents)) {
      try {
        const probe = normalizeFrameProbe(await frame.executeJavaScript(CHAPTER_PROBE_SCRIPT, true))
        if (probe.hasEmptyCopy && probe.count === 0) {
          const emptyPage = (await frame.executeJavaScript(OUTER_HTML_SCRIPT, true)) as unknown
          if (typeof emptyPage === 'string' && emptyPage.length > 0) {
            frameEmptyHtml = emptyPage
          }
        }
        if (probe.count > bestCount) {
          const html = (await frame.executeJavaScript(OUTER_HTML_SCRIPT, true)) as string
          if (typeof html === 'string' && html.length > 0) {
            best = html
            bestCount = probe.count
            bestUrl = /^https?:\/\//.test(frame.url) ? frame.url : ''
          }
        }
      } catch {
        // Frame may be detached or still loading.
      }
    }
    if (best && bestCount > 0) {
      return `<div data-studynext-chapter-url="${encodeURIComponent(bestUrl)}"></div>${best}`
    }
    // 页面明确提示“暂无章节/目录”时，连续两帧即为真实空结果，
    // 不必等满 15 轮（约 6 秒）；直接返回 HTML 让上层按“确实为空”处理。
    if (frameEmptyHtml !== null) {
      emptyStreak += 1
      emptyHtml = frameEmptyHtml
    } else {
      emptyStreak = 0
      emptyHtml = null
    }
    if (emptyStreak >= 2 && emptyHtml !== null) return emptyHtml
    await waitWithSignal(400, signal)
  }
  return null
}

/**
 * 资料列表可能分页。只在当前 iframe 内点击页码并合并后续页的条目，
 * 不访问新的域名，也不触发下载。
 * 超过 10 页或任一页点击/读取失败时，在结果末尾追加截断标记，
 * 让上层知道这份资料列表不完整，不能用它覆盖更大的本地列表。
 */
export async function collectMaterialPages(frame: {
  executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
}): Promise<string> {
  try {
    const extra = (await frame.executeJavaScript(MATERIAL_PAGINATION_SCRIPT, true)) as string
    return typeof extra === 'string' ? extra : ''
  } catch {
    return ''
  }
}

export async function scrapeMaterialHtmlFromContents(
  contents: Electron.WebContents,
  isStillOwned: () => boolean,
  signal?: AbortSignal
): Promise<string | null> {
  const navClickScript = buildCourseNavClickScript('资料')
  let lastCount = 0
  let stableRounds = 0
  let emptyStreak = 0
  let emptyHtml: string | null = null
  for (let attempt = 0; attempt < 20; attempt += 1) {
    throwIfAborted(signal)
    if (!isStillOwned()) return null
    if (attempt === 0 || attempt === 4) {
      try {
        await contents.mainFrame.executeJavaScript(navClickScript, true)
      } catch {
        // Navigation may be mid-load; retry below.
      }
    }
    let best: string | null = null
    let bestFrame: {
      executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>
    } | null = null
    let bestCount = 0
    let bestTotal = 0
    let frameEmptyHtml: string | null = null
    for (const frame of listAllFrames(contents)) {
      try {
        const info = (await frame.executeJavaScript(MATERIAL_PROBE_SCRIPT, true)) as unknown
        const probe = normalizeFrameProbe(info)
        const total =
          typeof info === 'object' &&
          info !== null &&
          typeof (info as { total?: unknown }).total === 'number'
            ? (info as { total: number }).total
            : 0
        if (probe.hasEmptyCopy && probe.count === 0) {
          const emptyPage = (await frame.executeJavaScript(OUTER_HTML_SCRIPT, true)) as unknown
          if (typeof emptyPage === 'string' && emptyPage.length > 0) {
            frameEmptyHtml = emptyPage
          }
        }
        if (probe.count > bestCount) {
          const html = (await frame.executeJavaScript(OUTER_HTML_SCRIPT, true)) as string
          if (typeof html === 'string' && html.length > 0) {
            best = html
            bestCount = probe.count
            bestFrame = frame
            bestTotal = total
          }
        }
      } catch {
        // Frame may be detached or still loading.
      }
    }
    if (best && bestCount > 0) {
      stableRounds = bestCount === lastCount ? stableRounds + 1 : 0
      lastCount = bestCount
      if ((bestTotal > 0 && bestCount >= bestTotal) || stableRounds >= 1) {
        const extra = bestFrame ? await collectMaterialPages(bestFrame) : ''
        return extra ? `${best}<div data-studynext-more="1">${extra}</div>` : best
      }
    }
    // 页面明确提示“暂无资料/文件”时，连续两帧即为真实空结果，
    // 不必等满 20 轮（约 8 秒）；直接返回 HTML 让上层按“确实为空”处理。
    if (frameEmptyHtml !== null) {
      emptyStreak += 1
      emptyHtml = frameEmptyHtml
    } else {
      emptyStreak = 0
      emptyHtml = null
    }
    if (emptyStreak >= 2 && emptyHtml !== null) return emptyHtml
    await waitWithSignal(400, signal)
  }
  return null
}

export async function executeAbortablePageScript(
  contents: Electron.WebContents,
  script: string,
  signal?: AbortSignal
): Promise<string | null> {
  const abortPageLoop = (): void => {
    try {
      void contents.executeJavaScript(SYNC_PAGE_ABORT_SCRIPT).catch(() => {})
    } catch {
      // The page may already be gone while a sync is being cancelled.
    }
  }
  signal?.addEventListener('abort', abortPageLoop, { once: true })
  try {
    const result = (await contents.executeJavaScript(script, true)) as unknown
    return typeof result === 'string' && result.length > 0 ? result : null
  } catch {
    // Page may still be loading; caller retries below.
    return null
  } finally {
    signal?.removeEventListener('abort', abortPageLoop)
  }
}

export interface PollEntryPageScriptOptions {
  entryId: string
  isAlreadyOpenUrl: (url: string) => boolean
  isPollReadyUrl: (url: string) => boolean
  script: string
  maxAttempts: number
  signal?: AbortSignal | undefined
  listOfficialEntries: () => Array<{ id: string; url: string }>
  getContents: () => Electron.WebContents | null | undefined
  isUserNavigationRecent: () => boolean
  openEntry: (entryId: string, signal?: AbortSignal) => Promise<void>
}

export async function pollEntryPageScript(
  options: PollEntryPageScriptOptions
): Promise<string | null> {
  const { signal } = options
  throwIfAborted(signal)
  if (options.isUserNavigationRecent()) return null
  const entry = options.listOfficialEntries().find((item) => item.id === options.entryId)
  if (!entry) return null
  const contents = options.getContents()
  const alreadyOpen =
    contents && !contents.isDestroyed() && options.isAlreadyOpenUrl(contents.getURL())
  if (!alreadyOpen) {
    if (options.isUserNavigationRecent()) return null
    try {
      await options.openEntry(entry.id, signal)
    } catch {
      return null
    }
  }
  for (let attempt = 0; attempt < options.maxAttempts; attempt += 1) {
    throwIfAborted(signal)
    const current = options.getContents()
    if (!current || current.isDestroyed()) return null
    if (options.isPollReadyUrl(current.getURL())) {
      const result = await executeAbortablePageScript(current, options.script, signal)
      if (result !== null) return result
    }
    await waitWithSignal(400, signal)
  }
  return null
}
