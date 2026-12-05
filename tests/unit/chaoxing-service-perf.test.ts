import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlatformStatusKind } from '@shared/types'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { StudyNextStore } from '../../src/main/storage/store'
import { PortalService } from '../../src/main/portal/service'
import {
  ChaoxingAccessError,
  type ChaoxingAdapterLike,
  type ChaoxingPullChunk,
  type ChaoxingPullResult
} from '../../src/main/integrations/chaoxing/adapter'
import { ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'

const stores: StudyNextStore[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const store of stores.splice(0)) store.close()
})

function openStore(): StudyNextStore {
  const store = new StudyNextStore(':memory:')
  stores.push(store)
  return store
}

// ---------------------------------------------------------------------------
// Portal 只读页面读取
// ---------------------------------------------------------------------------

const PREVIOUS_URL = 'https://i.chaoxing.com/base'
const CHAPTER_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=100&clazzid=201'
const CHAPTER_SHELL_URL =
  'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseid=100'
const MATERIAL_URL =
  'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist?courseid=100&clazzid=201'
const SCHEDULE_URL = 'https://kb.chaoxing.com/res/pc/curriculum/schedule.html'
const EMPTY_CHAPTER_HTML = '<html><body><div class="empty">暂无章节</div></body></html>'
const EMPTY_MATERIAL_HTML = '<html><body><div class="empty">暂无资料</div></body></html>'

interface ReadPortalHarness {
  service: PortalService
  probeCount: () => number
  loadedUrls: () => string[]
}

/**
 * 模拟 Portal 的 WebContents：页面永远留在同步生成的课程页，
 * frame 探针报告“数量为 0 且页面明确提示为空”。
 */
function createEmptyReadHarness(store: StudyNextStore, emptyHtml: string): ReadPortalHarness {
  const state = { url: PREVIOUS_URL, probes: 0 }
  const loadURL = vi.fn(async (next: string) => {
    state.url = next
  })
  const executeJavaScript = vi.fn(async (script: string) => {
    if (script.includes('documentElement.outerHTML')) return emptyHtml
    if (script.includes('chapter_item') || script.includes('dataBody_td')) {
      state.probes += 1
      return { count: 0, hasEmptyCopy: true }
    }
    // 导航点击脚本等：报告“已点击/无操作”，不影响探针计数。
    return true
  })
  const contents = {
    getURL: () => state.url,
    isDestroyed: () => false,
    loadURL,
    stop: vi.fn(),
    mainFrame: {
      url: PREVIOUS_URL,
      framesInSubtree: [] as unknown[],
      executeJavaScript
    }
  }
  const service = new PortalService(store, () => null)
  ;(service as unknown as { view: unknown }).view = { webContents: contents }
  return {
    service,
    probeCount: () => state.probes,
    loadedUrls: () => loadURL.mock.calls.map((call) => call[0])
  }
}

describe('Portal 章节/资料读取的空页面快速返回', () => {
  it('章节页连续两帧“暂无章节”即返回，而不是等满 15 轮（约 6 秒）', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_CHAPTER_HTML)
    const startedAt = Date.now()
    const html = await harness.service.readChapterHtml(CHAPTER_URL)
    const elapsed = Date.now() - startedAt

    expect(html).toBe(EMPTY_CHAPTER_HTML)
    expect(harness.probeCount()).toBe(2)
    expect(elapsed).toBeLessThan(3_000)
  })

  it('资料页连续两帧“暂无资料”即返回，而不是等满 20 轮（约 8 秒）', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_MATERIAL_HTML)
    const startedAt = Date.now()
    const html = await harness.service.readMaterialHtml(MATERIAL_URL)
    const elapsed = Date.now() - startedAt

    expect(html).toBe(EMPTY_MATERIAL_HTML)
    expect(harness.probeCount()).toBe(2)
    expect(elapsed).toBeLessThan(3_000)
  })
})

// ---------------------------------------------------------------------------
// 空结果判定必须只看“目标帧”，且不能被外层 iframe 壳页面误导
// ---------------------------------------------------------------------------

interface ProbeSpec {
  /** 简单选择器 -> 元素数量（探针里的 `a, b` 会按逗号拆分求和）。 */
  counts?: Record<string, number>
  text?: string
}

interface FakeDocument {
  readyState: string
  body: { innerText: string }
  querySelectorAll: (selector: string) => { length: number }
  querySelector: (selector: string) => object | null
}

function createFakeDocument(spec: ProbeSpec): FakeDocument {
  const counts = spec.counts ?? {}
  const parts = (selector: string): string[] => selector.split(',').map((part) => part.trim())
  return {
    readyState: 'complete',
    body: { innerText: spec.text ?? '' },
    querySelectorAll: (selector) => ({
      length: parts(selector).reduce((sum, part) => sum + (counts[part] ?? 0), 0)
    }),
    querySelector: (selector) =>
      parts(selector).some((part) => (counts[part] ?? 0) > 0) ? {} : null
  }
}

/** 用真实注入脚本 + 假 DOM 判定“这一帧是否宣称自己为空”，避免只验证 mock 约定。 */
function probeFrame(script: string, spec: ProbeSpec, url: string): unknown {
  const run = new Function('document', 'location', `return ${script}`) as (
    document: FakeDocument,
    location: { href: string }
  ) => unknown
  return run(createFakeDocument(spec), { href: url })
}

interface ProbeFrame {
  url: string
  html: string
  /** 第 round 轮（从 1 开始）该帧的观测值。 */
  observe: (round: number) => ProbeSpec
}

interface ProbeHarness {
  service: PortalService
  loadedUrls: () => string[]
  rounds: () => number
  paginationScript: () => string
}

/**
 * 多帧 Portal 夹具：mainFrame 永远是 probeFrames[0]，
 * 其余帧挂在 mainFrame.framesInSubtree 中（与 Electron 的帧树一致）。
 */
function createProbeHarness(
  store: StudyNextStore,
  probeFrames: ProbeFrame[],
  options: { pagination?: (script: string) => unknown } = {}
): ProbeHarness {
  const mainBehavior = probeFrames[0]
  if (!mainBehavior) throw new Error('probe harness needs at least one frame')
  const state = { url: PREVIOUS_URL, round: 0, paginationScript: '' }
  const loadURL = vi.fn(async (next: string) => {
    state.url = next
  })
  const createFrame = (behavior: ProbeFrame, isMain: boolean) => ({
    url: behavior.url,
    executeJavaScript: vi.fn(async (script: string) => {
      if (script.includes('nav_content')) return true
      if (script.includes('documentElement.outerHTML')) return behavior.html
      if (script.includes('const numeric')) {
        state.paginationScript = script
        return options.pagination ? options.pagination(script) : ''
      }
      if (isMain) state.round += 1
      return probeFrame(script, behavior.observe(state.round), behavior.url)
    })
  })
  const mainFrame = {
    ...createFrame(mainBehavior, true),
    framesInSubtree: [] as unknown[]
  }
  const childFrames = probeFrames.slice(1).map((behavior) => createFrame(behavior, false))
  mainFrame.framesInSubtree = [mainFrame, ...childFrames]
  const service = new PortalService(store, () => null)
  ;(service as unknown as { view: unknown }).view = {
    webContents: {
      getURL: () => state.url,
      isDestroyed: () => false,
      loadURL,
      stop: vi.fn(),
      mainFrame
    }
  }
  return {
    service,
    loadedUrls: () => loadURL.mock.calls.map((call) => call[0]),
    rounds: () => state.round,
    paginationScript: () => state.paginationScript
  }
}

describe('Portal 空结果只接受目标帧，不被外层壳页面误导', () => {
  it('外层课程壳帧包着 iframe 并显示“暂无内容”时不判定章节为空', async () => {
    const shellHtml =
      '<html><body><div>暂无内容</div><iframe src="about:blank"></iframe></body></html>'
    const targetHtml = '<html><body><div class="chapter_item">第 1 章</div></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: CHAPTER_SHELL_URL,
        html: shellHtml,
        // 外层壳：0 个章节、只有“暂无内容”、内含仍在加载的子 iframe。
        observe: () => ({ counts: { iframe: 1 }, text: '暂无内容' })
      },
      {
        url: CHAPTER_URL,
        html: targetHtml,
        observe: (round) =>
          round >= 3
            ? { counts: { '.chapter_item': 2 }, text: '第 1 章' }
            : { counts: {}, text: '加载中' }
      }
    ])

    const html = await harness.service.readChapterHtml(CHAPTER_URL)

    expect(html).toContain('chapter_item')
    expect(html).not.toBe(shellHtml)
    // 前两轮没有空结果 → 第 3 轮拿到真实章节后才返回。
    expect(harness.rounds()).toBe(3)
  })

  it('目标章节帧明确显示“暂无章节”时两轮即返回', async () => {
    const targetHtml = '<html><body><div>暂无章节</div></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: CHAPTER_SHELL_URL,
        html: '<html><body><iframe src="about:blank"></iframe></body></html>',
        observe: () => ({ counts: { iframe: 1 }, text: '暂无内容' })
      },
      { url: CHAPTER_URL, html: targetHtml, observe: () => ({ counts: {}, text: '暂无章节' }) }
    ])

    const html = await harness.service.readChapterHtml(CHAPTER_URL)

    expect(html).toBe(targetHtml)
    expect(harness.rounds()).toBe(2)
  })

  it('无关帧的通用“暂无数据”不会让章节读取提前退出', async () => {
    const targetHtml = '<html><body><div class="chapter_item">第 2 章</div></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: 'https://i.chaoxing.com/base',
        html: '<html><body><div>暂无数据</div></body></html>',
        observe: () => ({ counts: {}, text: '暂无数据' })
      },
      {
        url: CHAPTER_URL,
        html: targetHtml,
        observe: (round) =>
          round >= 3
            ? { counts: { '.chapter_item': 1 }, text: '第 2 章' }
            : { counts: {}, text: '加载中' }
      }
    ])

    const html = await harness.service.readChapterHtml(CHAPTER_URL)

    expect(html).toContain('chapter_item')
    expect(harness.rounds()).toBe(3)
  })

  it('资料外层壳帧包着 iframe 并显示“暂无内容”时不判定资料为空', async () => {
    const shellHtml =
      '<html><body><div>暂无内容</div><iframe src="about:blank"></iframe></body></html>'
    const targetHtml = '<html><body><ul class="dataBody_td">资料 1</ul></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: MATERIAL_URL,
        html: shellHtml,
        observe: () => ({ counts: { iframe: 1 }, text: '暂无内容' })
      },
      {
        url: `${MATERIAL_URL}&frame=1`,
        html: targetHtml,
        observe: (round) =>
          round >= 3
            ? { counts: { 'ul.dataBody_td': 1 }, text: '当前页共 1 个' }
            : { counts: {}, text: '加载中' }
      }
    ])

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toContain('dataBody_td')
    expect(html).not.toBe(shellHtml)
    expect(harness.rounds()).toBe(3)
  })

  it('目标资料帧明确显示“暂无资料”时两轮即返回', async () => {
    const targetHtml = '<html><body><div>暂无资料</div></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: MATERIAL_URL,
        html: '<html><body><iframe src="about:blank"></iframe></body></html>',
        observe: () => ({ counts: { iframe: 1 }, text: '暂无内容' })
      },
      {
        url: MATERIAL_URL,
        html: targetHtml,
        observe: () => ({ counts: {}, text: '暂无资料' })
      }
    ])

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toBe(targetHtml)
    expect(harness.rounds()).toBe(2)
  })

  it('无关帧的通用“暂无数据”不会让资料读取提前退出', async () => {
    const targetHtml = '<html><body><ul class="dataBody_td">资料 2</ul></body></html>'
    const harness = createProbeHarness(openStore(), [
      {
        url: 'https://i.chaoxing.com/base',
        html: '<html><body><div>暂无数据</div></body></html>',
        observe: () => ({ counts: {}, text: '暂无数据' })
      },
      {
        url: MATERIAL_URL,
        html: targetHtml,
        observe: (round) =>
          round >= 3
            ? { counts: { 'ul.dataBody_td': 1 }, text: '当前页共 1 个' }
            : { counts: {}, text: '加载中' }
      }
    ])

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toContain('dataBody_td')
    expect(harness.rounds()).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// 资料分页：超过 10 页或任一页读取失败必须标记截断
// ---------------------------------------------------------------------------

interface PaginationFixture {
  pages: number[]
  emptyPages?: number[]
  throwingPages?: number[]
}

async function runPaginationScript(script: string, fixture: PaginationFixture): Promise<string> {
  const emptyPages = new Set(fixture.emptyPages ?? [])
  const throwingPages = new Set(fixture.throwingPages ?? [])
  let currentPage = 1
  const pageButtons = fixture.pages.map((page) => ({
    textContent: String(page),
    click: (): void => {
      if (throwingPages.has(page)) throw new Error(`page ${page} click failed`)
      currentPage = page
    }
  }))
  const document = {
    querySelectorAll: (selector: string): unknown[] => {
      if (selector === 'a, button, li') return pageButtons
      if (selector === 'ul.dataBody_td') {
        return currentPage === 1 || emptyPages.has(currentPage)
          ? []
          : [{ outerHTML: `<ul class="dataBody_td">page-${currentPage}</ul>` }]
      }
      return []
    }
  }
  const immediateTimeout = (callback: () => void): number => {
    callback()
    return 0
  }
  const run = new Function('document', 'setTimeout', `return ${script}`) as (
    document: unknown,
    setTimeout: (callback: () => void) => number
  ) => Promise<string>
  return run(document, immediateTimeout)
}

function materialPageHarness(pagination: (script: string) => unknown): ProbeHarness {
  return createProbeHarness(
    openStore(),
    [
      {
        url: MATERIAL_URL,
        html: '<html><body><ul class="dataBody_td">第 1 页</ul></body></html>',
        observe: () => ({ counts: { 'ul.dataBody_td': 1 }, text: '当前页共 1 个' })
      }
    ],
    { pagination }
  )
}

describe('Portal 资料分页的截断标记', () => {
  it('超过 10 页时只读前 10 页并标记 data-studynext-materials-truncated', async () => {
    const harness = materialPageHarness((script) =>
      runPaginationScript(script, { pages: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] })
    )

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(harness.paginationScript()).toContain('data-studynext-materials-truncated')
    expect(html).toContain('data-studynext-materials-truncated="1"')
    expect(html).toContain('page-11')
    expect(html).not.toContain('page-13')
  })

  it('恰好 10 页且全部读取成功时不标记截断', async () => {
    const harness = materialPageHarness((script) =>
      runPaginationScript(script, { pages: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] })
    )

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toContain('page-11')
    expect(html).not.toContain('data-studynext-materials-truncated')
  })

  it('某一页点击失败时标记截断（不能用残缺集合覆盖本地资料）', async () => {
    const harness = materialPageHarness((script) =>
      runPaginationScript(script, { pages: [2, 3, 4], throwingPages: [3] })
    )

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toContain('data-studynext-materials-truncated="1"')
    expect(html).toContain('page-2')
    expect(html).not.toContain('page-3')
  })

  it('某一页读不到条目时也标记截断', async () => {
    const harness = materialPageHarness((script) =>
      runPaginationScript(script, { pages: [2, 3], emptyPages: [3] })
    )

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)

    expect(html).toContain('data-studynext-materials-truncated="1"')
    expect(html).toContain('page-2')
  })
})

// ---------------------------------------------------------------------------
// 课表脚本：全周次读取 + 失败周报告
// ---------------------------------------------------------------------------

interface ScheduleWindow {
  __studyNextSyncAbort: boolean
  __studyNextSyncController?: { abort: () => void; signal: AbortSignal }
}

const SCHEDULE_SCRIPT_PAYLOAD = JSON.stringify({ curriculum: { maxWeek: 20 }, weeks: [] })

/** 打开课表页并取回注入的周次拉取脚本。 */
async function captureScheduleScript(): Promise<string> {
  const store = openStore()
  const executeJavaScript = vi.fn(async (script: string) => {
    if (script.includes('__studyNextSyncAbort = true')) return true
    return SCHEDULE_SCRIPT_PAYLOAD
  })
  const service = new PortalService(store, () => null)
  ;(service as unknown as { view: unknown }).view = {
    webContents: {
      getURL: () => SCHEDULE_URL,
      isDestroyed: () => false,
      executeJavaScript,
      stop: vi.fn()
    }
  }
  const result = await service.readScheduleFromPage()
  expect(result).toBe(SCHEDULE_SCRIPT_PAYLOAD)
  return String(executeJavaScript.mock.calls[0]?.[0] ?? '')
}

type EvaluateScheduleScript = (window: ScheduleWindow, fetcher: unknown) => Promise<string>

interface ScheduleFetchInit {
  body: string
}

interface ScheduleScriptResult {
  weeks: Array<{ week: number; lessons: unknown[] }>
  failedWeeks: number[]
}

function evaluateScheduleScript(script: string): EvaluateScheduleScript {
  return new Function('window', 'fetch', `return ${script}`) as EvaluateScheduleScript
}

function scheduleFetcher(options: {
  fetchBodies: string[]
  failingWeeks?: number[]
  lessonsFor?: (week: number) => unknown[]
  onRequest?: (count: number, window: ScheduleWindow) => void
  window: ScheduleWindow
}) {
  return async (_url: string, init: ScheduleFetchInit) => {
    options.fetchBodies.push(init.body)
    const week = init.body ? Number(init.body.replace('week=', '')) : 0
    await new Promise((resolve) => setTimeout(resolve, 1))
    options.onRequest?.(options.fetchBodies.length, options.window)
    if (week > 0 && (options.failingWeeks ?? []).includes(week)) {
      throw new Error(`week ${week} failed`)
    }
    return {
      json: async () => ({
        result: 1,
        data:
          week === 0
            ? { curriculum: { maxWeek: 20 } }
            : { lessonArray: options.lessonsFor ? options.lessonsFor(week) : [] }
      })
    }
  }
}

function weekRange(start: number, end: number): number[] {
  return Array.from({ length: end - start + 1 }, (_, index) => start + index)
}

describe('Portal 课表脚本的全周次读取与失败周报告', () => {
  it('注入脚本按 4 周并行分块，并保留 __studyNextSyncAbort 取消协议', async () => {
    const script = await captureScheduleScript()
    expect(script).toContain('CHUNK_SIZE = 4')
    expect(script).toContain('Promise.all')
    expect(script).toContain('window.__studyNextSyncAbort')
    expect(script).toContain('window.__studyNextSyncController')
    expect(script).toContain('failedWeeks')
    expect(script).toContain('week=')
  })

  it('连续 4 周无课也不再提前结束，仍读取 1..maxWeek 并升序回填', async () => {
    const script = await captureScheduleScript()
    const fetchBodies: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    const win: ScheduleWindow = { __studyNextSyncAbort: false }
    const fetcher = scheduleFetcher({
      fetchBodies,
      window: win,
      // 只有后段学期（第 15 周起）有课：旧的“连续 4 周为空即停止”会丢掉它。
      lessonsFor: (week) => (week >= 15 ? [{ lessonId: `w${week}` }] : [])
    })
    const trackingFetcher = async (url: string, init: ScheduleFetchInit) => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        return await fetcher(url, init)
      } finally {
        inFlight -= 1
      }
    }

    const payload = JSON.parse(
      await evaluateScheduleScript(script)(win, trackingFetcher)
    ) as ScheduleScriptResult

    // 第一块 4 周确实并行发出（串行实现的最大并发只会是 1）。
    expect(maxInFlight).toBe(4)
    expect(fetchBodies).toHaveLength(21)
    expect(payload.weeks.map((entry) => entry.week)).toEqual(weekRange(1, 20))
    expect(payload.failedWeeks).toEqual([])
  })

  it('单周请求失败时记入 failedWeeks，其余周次照常返回', async () => {
    const script = await captureScheduleScript()
    const fetchBodies: string[] = []
    const win: ScheduleWindow = { __studyNextSyncAbort: false }
    const payload = JSON.parse(
      await evaluateScheduleScript(script)(
        win,
        scheduleFetcher({ fetchBodies, failingWeeks: [7], window: win })
      )
    ) as ScheduleScriptResult

    expect(fetchBodies).toHaveLength(21)
    expect(payload.failedWeeks).toEqual([7])
    expect(payload.weeks.map((entry) => entry.week)).toEqual(
      weekRange(1, 20).filter((week) => week !== 7)
    )
  })

  it('返回 result !== 1 的周次同样记入 failedWeeks', async () => {
    const script = await captureScheduleScript()
    const win: ScheduleWindow = { __studyNextSyncAbort: false }
    const fetcher = async (_url: string, init: ScheduleFetchInit) => {
      const week = init.body ? Number(init.body.replace('week=', '')) : 0
      await new Promise((resolve) => setTimeout(resolve, 1))
      return {
        json: async () => ({
          result: week === 9 ? 0 : 1,
          data: week === 0 ? { curriculum: { maxWeek: 12 } } : { lessonArray: [] }
        })
      }
    }
    const payload = JSON.parse(
      await evaluateScheduleScript(script)(win, fetcher)
    ) as ScheduleScriptResult

    expect(payload.failedWeeks).toEqual([9])
    expect(payload.weeks.map((entry) => entry.week)).toEqual(
      weekRange(1, 12).filter((week) => week !== 9)
    )
  })

  it('取消标记置位后不再发出后续周次请求，且不把取消记成失败周', async () => {
    const script = await captureScheduleScript()
    const fetchBodies: string[] = []
    const win: ScheduleWindow = { __studyNextSyncAbort: false }
    const fetcher = scheduleFetcher({
      fetchBodies,
      window: win,
      lessonsFor: (week) => [{ lessonId: `w${week}` }],
      // 第一块（首请求 + 1..4 周）全部发出后请求取消。
      onRequest: (count, current) => {
        if (count === 5) current.__studyNextSyncAbort = true
      }
    })
    const payload = JSON.parse(
      await evaluateScheduleScript(script)(win, fetcher)
    ) as ScheduleScriptResult

    expect(fetchBodies).toHaveLength(5)
    expect(payload.weeks.map((entry) => entry.week)).toEqual([1, 2, 3, 4])
    expect(payload.failedWeeks).toEqual([])
    expect(win.__studyNextSyncController?.signal).toBeInstanceOf(AbortSignal)
  })
})

// ---------------------------------------------------------------------------
// Portal 同步页恢复由导航守卫统一负责
// ---------------------------------------------------------------------------

describe('Portal 同步页恢复由导航守卫统一负责', () => {
  it('同步操作持有守卫（syncOwner !== null）时章节读取不再逐次恢复用户页面', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_CHAPTER_HTML)
    const guard = harness.service.createSyncNavigationGuard()
    await guard.begin('op-chapter')

    const html = await harness.service.readChapterHtml(CHAPTER_URL)
    expect(html).toBe(EMPTY_CHAPTER_HTML)
    // 读取期间只加载目标课程页；不再为每个课程额外恢复一次原页面。
    expect(harness.loadedUrls()).toEqual([CHAPTER_URL])

    await guard.end('op-chapter')
    // 守卫结束时统一恢复一次用户原页面。
    expect(harness.loadedUrls()).toEqual([CHAPTER_URL, PREVIOUS_URL])
  })

  it('独立调用（syncOwner === null）时章节读取仍在 finally 恢复用户原页面', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_CHAPTER_HTML)
    const guard = harness.service.createSyncNavigationGuard()
    // 无 operationId：守卫仅用于恢复原页面，不建立同步操作所有权。
    await guard.begin()

    const html = await harness.service.readChapterHtml(CHAPTER_URL)
    expect(html).toBe(EMPTY_CHAPTER_HTML)
    expect(harness.loadedUrls()).toEqual([CHAPTER_URL, PREVIOUS_URL])

    await guard.end()
  })

  it('同步操作持有守卫时资料读取不再逐次恢复用户页面', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_MATERIAL_HTML)
    const guard = harness.service.createSyncNavigationGuard()
    await guard.begin('op-material')

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)
    expect(html).toBe(EMPTY_MATERIAL_HTML)
    expect(harness.loadedUrls()).toEqual([MATERIAL_URL])

    await guard.end('op-material')
    expect(harness.loadedUrls()).toEqual([MATERIAL_URL, PREVIOUS_URL])
  })

  it('独立调用时资料读取仍在 finally 恢复用户原页面', async () => {
    const harness = createEmptyReadHarness(openStore(), EMPTY_MATERIAL_HTML)
    const guard = harness.service.createSyncNavigationGuard()
    await guard.begin()

    const html = await harness.service.readMaterialHtml(MATERIAL_URL)
    expect(html).toBe(EMPTY_MATERIAL_HTML)
    expect(harness.loadedUrls()).toEqual([MATERIAL_URL, PREVIOUS_URL])

    await guard.end()
  })
})

describe('Portal 导航守卫恢复失败时的有界重试', () => {
  function createGuardHarness(options: { failFirstLoad: boolean }): {
    service: PortalService
    loadURL: ReturnType<typeof vi.fn>
    currentUrl: () => string
    setUrl: (next: string) => void
  } {
    const state = { url: PREVIOUS_URL }
    const loadURL = vi.fn(async (next: string) => {
      if (options.failFirstLoad && loadURL.mock.calls.length === 1) {
        throw new Error('ERR_FAILED')
      }
      state.url = next
    })
    const service = new PortalService(openStore(), () => null)
    ;(service as unknown as { view: unknown }).view = {
      webContents: {
        getURL: () => state.url,
        isDestroyed: () => false,
        loadURL,
        stop: vi.fn()
      }
    }
    return {
      service,
      loadURL,
      currentUrl: () => state.url,
      setUrl: (next: string) => {
        state.url = next
      }
    }
  }

  it('瞬时 loadURL 失败时在仍持有页面所有权的前提下重试一次并恢复', async () => {
    const harness = createGuardHarness({ failFirstLoad: true })
    const guard = harness.service.createSyncNavigationGuard()
    await guard.begin('op-retry')
    // 同步期间页面被切到同步生成的课表页。
    harness.setUrl(SCHEDULE_URL)

    await expect(guard.end('op-retry')).resolves.toEqual({ restored: true, message: null })

    expect(harness.loadURL).toHaveBeenCalledTimes(2)
    expect(harness.currentUrl()).toBe(PREVIOUS_URL)
  })

  it('用户已接管页面时不重试，也绝不覆盖用户的新页面', async () => {
    const harness = createGuardHarness({ failFirstLoad: true })
    const guard = harness.service.createSyncNavigationGuard()
    await guard.begin('op-user-takeover')
    harness.setUrl(SCHEDULE_URL)
    // 第一次 loadURL 失败后用户已导航到非同步页面。
    harness.loadURL.mockImplementationOnce(async () => {
      harness.setUrl('https://www.chaoxing.com/')
      throw new Error('ERR_ABORTED')
    })

    await expect(guard.end('op-user-takeover')).resolves.toEqual({
      restored: false,
      message: '同步完成，但原页面恢复失败'
    })
    expect(harness.loadURL).toHaveBeenCalledTimes(1)
    expect(harness.currentUrl()).toBe('https://www.chaoxing.com/')
  })
})

// ---------------------------------------------------------------------------
// ChaoxingSessionService 增量同步
// ---------------------------------------------------------------------------

const AUTH_PROFILE = { name: '测试同学', school: '示例大学', uid: '10001', fid: '427' }

function authCheck() {
  return {
    authState: 'authenticated' as const,
    message: '已登录',
    profile: AUTH_PROFILE,
    httpStatus: 200,
    transport: 'session_fetch' as const,
    cookieDomainCount: 2
  }
}

function emptyPull(overrides: Partial<ChaoxingPullResult> = {}): ChaoxingPullResult {
  return {
    courses: [],
    tasks: [],
    errors: [],
    warnings: [],
    checkedAt: new Date().toISOString(),
    ...overrides
  }
}

interface PullOptions {
  skipSessionCheck?: boolean
  verifiedUid?: string | null
  skipScheduleFetch?: boolean | ((courseExternalIds: readonly string[]) => boolean)
  shouldSkipTaskDetail?: (externalId: string, platformStatusKind: PlatformStatusKind) => boolean
}

/** 解析同步选项里的课表跳过开关：新协议是“按真实课程集合求值”的回调。 */
function scheduleSkip(
  options: PullOptions | undefined,
  courseExternalIds: readonly string[]
): boolean | null {
  const skip = options?.skipScheduleFetch
  if (typeof skip === 'function') return skip(courseExternalIds)
  if (typeof skip === 'boolean') return skip
  return null
}

function scheduleCourseBundle(): ChaoxingPullResult['courses'][number] {
  return {
    externalId: '100:201',
    courseId: '100',
    clazzId: '201',
    cpi: '1',
    name: '高等数学',
    teacher: '王老师',
    sourceUrl: 'https://mooc1.chaoxing.com/course?courseid=100&clazzid=201',
    schedule: [
      {
        id: 'session-1',
        weekday: 1,
        startTime: '08:00',
        endTime: '08:45',
        location: '教一 101',
        weeks: '1-16'
      }
    ]
  }
}

function schedulePullResult(): ChaoxingPullResult {
  return emptyPull({
    courses: [scheduleCourseBundle()],
    schedule: {
      semesterStart: '2026-09-01',
      maxWeek: 16,
      currentWeek: 1,
      sections: [{ start: '08:00', end: '08:45' }],
      lessons: [
        {
          lessonId: 'lesson-1',
          name: '高等数学',
          teacherName: '王老师',
          location: '教一 101',
          dayOfWeek: 1,
          beginNumber: 1,
          length: 1,
          weeks: '1-16',
          courseId: '100',
          weekNumbers: [1]
        }
      ]
    }
  })
}

function chaoxingCourseSchedule(store: StudyNextStore): number {
  return store.listCourses().find((course) => course.externalId === '100:201')?.schedule.length ?? 0
}

describe('ChaoxingSessionService 操作绑定的鉴权校验', () => {
  it('独立 check() 绝不给后续同步发跳过令牌', async () => {
    const store = openStore()
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    await service.check()
    await service.sync(false)

    const options = pull.mock.calls[0]?.[1]
    // 独立鉴权属于“上一个操作”，不能证明当前同步窗口内的账号仍是同一个。
    expect(options?.skipSessionCheck).toBe(false)
    expect(options?.verifiedUid).toBeUndefined()
  })

  it('本操作 beforePull 里的 check() 才允许跳过会话检查并携带已核验 UID', async () => {
    const store = openStore()
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    await service.sync(false, {
      beforePull: async () => {
        await service.check()
      }
    })

    const options = pull.mock.calls[0]?.[1]
    expect(options?.skipSessionCheck).toBe(true)
    expect(options?.verifiedUid).toBe('10001')
  })

  it('syncWithAuthCheck 自带的鉴权同样跳过重复 /base 并携带 UID', async () => {
    const store = openStore()
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    const status = await service.syncWithAuthCheck(false)

    expect(status.lastOperationState).toBe('success')
    const options = pull.mock.calls[0]?.[1]
    expect(options?.skipSessionCheck).toBe(true)
    expect(options?.verifiedUid).toBe('10001')
  })

  it('没有先 check() 的独立同步不跳过会话检查', async () => {
    const store = openStore()
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    await service.sync(false)

    expect(pull.mock.calls[0]?.[1]?.skipSessionCheck).toBe(false)
  })

  it('账号代次变化后必须重新校验会话', async () => {
    const store = openStore()
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    await service.sync(false, {
      beforePull: async () => {
        await service.check()
      }
    })
    service.beginAccountSwitch()
    // force 绕过 5 分钟短期缓存，确保真的走到 pull 选项构造。
    await service.sync(true)

    expect(pull.mock.calls[1]?.[1]?.skipSessionCheck).toBe(false)
  })

  it('beginSessionReset 与 resetForAccountSwitch 都会清空鉴权证据并重置适配器会话状态', async () => {
    const store = openStore()
    const resetSessionState = vi.fn()
    const adapter: ChaoxingAdapterLike = {
      checkSession: async () => authCheck(),
      pull: async () => emptyPull(),
      resetSessionState
    }
    const resettable = new ChaoxingSessionService(store, adapter)
    resettable.beginSessionReset()
    expect(resetSessionState).toHaveBeenCalledTimes(1)
    resettable.endSessionReset()
    resettable.resetForAccountSwitch()
    expect(resetSessionState).toHaveBeenCalledTimes(2)
    resettable.endSessionReset()

    // 清理后即使再 check() 成功，也不能把旧账号的 UID 传给下一次同步。
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await service.check()
    service.resetForAccountSwitch()
    service.endSessionReset()
    await service.sync(false)
    expect(pull.mock.calls[0]?.[1]?.skipSessionCheck).toBe(false)
  })

  it('NOT_LOGGED_IN 失败后清空鉴权证据并调用 adapter.resetSessionState', async () => {
    const store = openStore()
    const resetSessionState = vi.fn()
    const pull = vi.fn(
      async (_signal?: AbortSignal, _options?: PullOptions): Promise<ChaoxingPullResult> => {
        throw new ChaoxingAccessError('NOT_LOGGED_IN', '尚未登录')
      }
    )
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull,
      resetSessionState
    })

    const status = await service.sync(false, {
      beforePull: async () => {
        await service.check()
      }
    })

    expect(status.lastOperationState).toBe('not_configured')
    expect(resetSessionState).toHaveBeenCalledTimes(1)

    await service.sync(false)
    expect(pull.mock.calls[1]?.[1]?.skipSessionCheck).toBe(false)
  })
})

describe('ChaoxingSessionService 课表 TTL 与课程集合签名', () => {
  it('课表 TTL 内且课程集合未变化时跳过课表读取并保留本地课表', async () => {
    const store = openStore()
    const first = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () => schedulePullResult()
    })
    const firstStatus = await first.sync(false)

    expect(firstStatus.lastOperationState).toBe('success')
    expect(store.getMeta('chaoxing_schedule_synced_at')).not.toBeNull()
    expect(store.getMeta('chaoxing_schedule_course_signature')).toBe('100:201')
    expect(chaoxingCourseSchedule(store)).toBe(1)

    // 新实例绕开 5 分钟短期缓存，但仍处于 6 小时课表 TTL 内。
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const second = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await second.sync(false)

    const options = pull.mock.calls[0]?.[1]
    expect(options?.skipScheduleFetch).toBeTypeOf('function')
    // 只有“真实课程集合仍与上次签名一致”时才允许跳过。
    expect(scheduleSkip(options, ['100:201'])).toBe(true)
    expect(chaoxingCourseSchedule(store)).toBe(1)
  })

  it('课程集合新增课程后课表缓存失效', async () => {
    const store = openStore()
    const first = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () => schedulePullResult()
    })
    await first.sync(false)

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const second = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await second.sync(false)

    const options = pull.mock.calls[0]?.[1]
    expect(scheduleSkip(options, ['100:201', '300:401'])).toBe(false)
  })

  it('课程集合移除课程后课表缓存同样失效', async () => {
    const store = openStore()
    const first = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () => schedulePullResult()
    })
    await first.sync(false)

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const second = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await second.sync(false)

    const options = pull.mock.calls[0]?.[1]
    expect(scheduleSkip(options, ['999:888'])).toBe(false)
  })

  it('force 全量同步永不跳过课表读取', async () => {
    const store = openStore()
    const first = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () => schedulePullResult()
    })
    await first.sync(false)
    expect(store.getMeta('chaoxing_schedule_synced_at')).not.toBeNull()

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const second = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await second.sync(true)

    expect(pull.mock.calls[0]?.[1]?.skipScheduleFetch).toBe(false)
  })

  it('课表带“课表：”警告的不完整结果不盖章 TTL，下次必须重读', async () => {
    const store = openStore()
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          ...schedulePullResult(),
          warnings: ['课表：第 7 周读取失败']
        })
    })
    await service.sync(false)

    // 部分周次缺失的课表不能证明 6 小时内不会变化。
    expect(store.getMeta('chaoxing_schedule_synced_at')).toBeNull()
    expect(store.getMeta('chaoxing_schedule_course_signature')).toBeNull()

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const second = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await second.sync(false)
    expect(scheduleSkip(pull.mock.calls[0]?.[1], ['100:201'])).toBe(false)
  })

  it('读到空课表时不盖章 TTL', async () => {
    const store = openStore()
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          courses: [scheduleCourseBundle()],
          schedule: {
            semesterStart: '2026-09-01',
            maxWeek: 16,
            currentWeek: 1,
            sections: [],
            lessons: []
          }
        })
    })
    await service.sync(false)

    expect(store.getMeta('chaoxing_schedule_synced_at')).toBeNull()
    expect(store.getMeta('chaoxing_schedule_course_signature')).toBeNull()
  })

  it('课表缓存超过 6 小时后重新读取', async () => {
    const store = openStore()
    store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    store.setMeta(
      'chaoxing_schedule_synced_at',
      new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
    )
    store.setMeta('chaoxing_schedule_course_signature', '100:201')

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await service.sync(false)

    expect(scheduleSkip(pull.mock.calls[0]?.[1], ['100:201'])).toBe(false)
  })

  it('课表时间戳损坏时重新读取', async () => {
    const store = openStore()
    store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    store.setMeta('chaoxing_schedule_synced_at', 'not-a-timestamp')
    store.setMeta('chaoxing_schedule_course_signature', '100:201')

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await service.sync(false)

    expect(scheduleSkip(pull.mock.calls[0]?.[1], ['100:201'])).toBe(false)
  })

  it('本地课程没有课表时重新读取', async () => {
    const store = openStore()
    store.upsertProviderCourse({ ...scheduleCourseBundle(), schedule: [] }, 'chaoxing')
    store.setMeta('chaoxing_schedule_synced_at', new Date().toISOString())
    store.setMeta('chaoxing_schedule_course_signature', '100:201')

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await service.sync(false)

    expect(scheduleSkip(pull.mock.calls[0]?.[1], ['100:201'])).toBe(false)
  })

  it('缺少课程集合签名时重新读取（无法证明课程集合未变化）', async () => {
    const store = openStore()
    store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    store.setMeta('chaoxing_schedule_synced_at', new Date().toISOString())

    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })
    await service.sync(false)

    expect(scheduleSkip(pull.mock.calls[0]?.[1], ['100:201'])).toBe(false)
  })
})

describe('ChaoxingSessionService 已结算作业详情跳过', () => {
  function seedTask(
    store: StudyNextStore,
    courseId: string,
    externalId: string,
    platformStatusKind: PlatformStatusKind,
    dueAt: string,
    score: string | null,
    fullScore: string | null
  ): void {
    store.upsertImportedTask(
      {
        title: externalId,
        description: '',
        courseId,
        priority: 'medium',
        kind: 'homework',
        status: 'todo',
        dueAt,
        reminderOffsets: []
      },
      {
        externalId,
        source: 'chaoxing',
        platformStatus: platformStatusKind,
        platformStatusKind,
        score,
        fullScore
      }
    )
  }

  function seedSettledEvidence(store: StudyNextStore): void {
    const { course } = store.upsertProviderCourse(
      {
        externalId: '100:201',
        name: '高等数学',
        teacher: '王老师',
        clazzId: '201',
        schedule: [],
        sourceUrl: 'https://mooc1.chaoxing.com/course?courseid=100&clazzid=201'
      },
      'chaoxing'
    )
    const knownDue = '2026-11-28T10:00:00.000Z'
    seedTask(store, course.id, 'c:reviewed', 'reviewed', knownDue, '90', '100')
    seedTask(store, course.id, 'c:done', 'done', knownDue, null, '100')
    seedTask(store, course.id, 'c:not_submitted', 'not_submitted', knownDue, '0', '100')
    seedTask(store, course.id, 'c:submitted', 'submitted', knownDue, null, null)
    seedTask(store, course.id, 'c:pending_review', 'pending_review', knownDue, null, null)
    seedTask(store, course.id, 'c:unknown_due', 'reviewed', UNKNOWN_DUE_AT, '90', '100')
    seedTask(store, course.id, 'c:no_score', 'reviewed', knownDue, null, null)
    seedTask(store, course.id, 'c:transition', 'pending_review', knownDue, null, null)
  }

  it('常规同步只对已结算且证据完整的 reviewed/done 作业跳过详情', async () => {
    const store = openStore()
    seedSettledEvidence(store)
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull
    })

    await service.sync(false)

    const skip = pull.mock.calls[0]?.[1]?.shouldSkipTaskDetail
    expect(skip).toBeTypeOf('function')
    // 已批阅/已完成 + 截止时间已知 + 已读到分数。
    expect(skip?.('c:reviewed', 'reviewed')).toBe(true)
    expect(skip?.('c:done', 'done')).toBe(true)
    // 未结算或状态变化时必须完整重读。
    expect(skip?.('c:not_submitted', 'not_submitted')).toBe(false)
    expect(skip?.('c:submitted', 'submitted')).toBe(false)
    expect(skip?.('c:pending_review', 'pending_review')).toBe(false)
    // 截止时间未知 / 没有分数证据。
    expect(skip?.('c:unknown_due', 'reviewed')).toBe(false)
    expect(skip?.('c:no_score', 'reviewed')).toBe(false)
    // 平台状态发生迁移（待审核 -> 已批阅）时必须重新读取。
    expect(skip?.('c:transition', 'reviewed')).toBe(false)
    // 本地不存在的作业不能被跳过。
    expect(skip?.('c:missing', 'reviewed')).toBe(false)
  })

  it('force 全量同步与单课程重试都不跳过作业详情', async () => {
    const store = openStore()
    seedSettledEvidence(store)
    const pull = vi.fn(async (_signal?: AbortSignal, _options?: PullOptions) => emptyPull())
    const pullCourse = vi.fn(
      async (_externalId: string, _signal?: AbortSignal, _options?: PullOptions) => emptyPull()
    )
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull,
      pullCourse
    })

    await service.sync(true)
    expect(pull.mock.calls[0]?.[1]?.shouldSkipTaskDetail).toBeUndefined()
    expect(pull.mock.calls[0]?.[1]?.skipScheduleFetch).toBe(false)

    const course = store.listCourses().find((item) => item.externalId === '100:201')
    expect(course).toBeDefined()
    await service.retryCourse(course?.id ?? '')

    const retryOptions = pullCourse.mock.calls[0]?.[2]
    expect(retryOptions?.shouldSkipTaskDetail).toBeUndefined()
    expect(retryOptions?.skipScheduleFetch).toBeUndefined()
    expect(retryOptions?.skipSessionCheck).toBe(false)
  })

  it('详情被跳过且本地描述为空时保留空字符串，不被占位文案覆盖', async () => {
    const store = openStore()
    const { course } = store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    const dueAt = '2026-11-28T10:00:00.000Z'
    seedTask(store, course.id, 'c:settled', 'reviewed', dueAt, '90', '100')
    expect(store.findTaskByExternalId('chaoxing', 'c:settled')?.description).toBe('')

    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          courses: [scheduleCourseBundle()],
          tasks: [
            {
              externalId: 'c:settled',
              title: 'c:settled',
              description: '学习通作业 · 截止时间待确认',
              courseExternalId: '100:201',
              dueAt,
              platformStatus: 'reviewed',
              platformStatusKind: 'reviewed',
              sourceUrl: null,
              submittedAt: null,
              score: '90',
              fullScore: '100',
              teacherFeedback: null,
              attachments: [],
              detailRead: false
            }
          ]
        })
    })
    await service.sync(false)

    expect(store.findTaskByExternalId('chaoxing', 'c:settled')?.description).toBe('')
  })
})

describe('ChaoxingSessionService 不完整资料同步', () => {
  function materialItems(
    prefix: string,
    count: number
  ): Array<{
    externalId: string
    name: string
    kind: 'file'
    fileType: string
    size: string
    url: string
    sourceUrl: null
  }> {
    return Array.from({ length: count }, (_, index) => ({
      externalId: `${prefix}-${index}`,
      name: `${prefix} ${index}`,
      kind: 'file' as const,
      fileType: 'pdf',
      size: '1MB',
      url: `https://mooc1.chaoxing.com/ananas/${prefix}-${index}`,
      sourceUrl: null
    }))
  }

  function seedLocalMaterials(store: StudyNextStore, count: number): string {
    const { course } = store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    store.replaceProviderMaterials(course.id, materialItems('local', count), 'chaoxing')
    return course.id
  }

  function materialsOf(store: StudyNextStore, courseId: string) {
    return store.listMaterials().filter((item) => item.courseId === courseId)
  }

  it('incomplete 且本地列表更大时绝不覆盖（不缩小已完整导入的资料）', async () => {
    const store = openStore()
    const courseId = seedLocalMaterials(store, 3)
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          courses: [scheduleCourseBundle()],
          materials: [
            {
              courseExternalId: '100:201',
              items: materialItems('sync', 1),
              incomplete: true
            }
          ]
        })
    })

    await service.sync(false)

    const materials = materialsOf(store, courseId)
    expect(materials).toHaveLength(3)
    expect(materials.map((item) => item.externalId).sort()).toEqual([
      'local-0',
      'local-1',
      'local-2'
    ])
  })

  it('incomplete 但本地尚无资料时仍然完成首次导入', async () => {
    const store = openStore()
    const { course } = store.upsertProviderCourse(scheduleCourseBundle(), 'chaoxing')
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          courses: [scheduleCourseBundle()],
          materials: [
            {
              courseExternalId: '100:201',
              items: materialItems('sync', 1),
              incomplete: true
            }
          ]
        })
    })

    await service.sync(false)

    expect(materialsOf(store, course.id).map((item) => item.externalId)).toEqual(['sync-0'])
  })

  it('完整资料同步照常写入（不因本地列表更大而被跳过）', async () => {
    const store = openStore()
    const courseId = seedLocalMaterials(store, 3)
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () =>
        emptyPull({
          courses: [scheduleCourseBundle()],
          materials: [
            {
              courseExternalId: '100:201',
              items: materialItems('sync', 1)
            }
          ]
        })
    })

    await service.sync(false)

    const externalIds = materialsOf(store, courseId).map((item) => item.externalId)
    expect(externalIds).toContain('sync-0')
    expect(externalIds).toContain('local-0')
  })
})

describe('ChaoxingSessionService 恢复失败备注只写入状态详情', () => {
  it('已提交结果保持为不可变回执，恢复失败备注写入 status.detail', async () => {
    const store = openStore()
    const service = new ChaoxingSessionService(
      store,
      {
        checkSession: async () => authCheck(),
        pull: async () => emptyPull({ courses: [scheduleCourseBundle()] })
      },
      () => undefined,
      () => undefined,
      {
        begin: async () => undefined,
        end: async () => ({ restored: false, message: '同步完成，但原页面恢复失败' })
      }
    )

    const status = await service.sync(false)

    // 回执本身不受 Portal 恢复影响。
    expect(status.lastOperationState).toBe('success')
    expect(status.detail).toBeNull()
    expect(status.lastCompleteSyncAt).not.toBeNull()
    // 但用户仍能看到“页面没恢复”的真实备注。
    expect(service.getStatus().detail).toContain('原页面恢复失败')
    expect(service.getStatus().lastCompleteSyncAt).toBe(status.lastCompleteSyncAt)
  })
})

// ---------------------------------------------------------------------------
// 增量落库（边读边落库）与渐进刷新（边落库边刷新界面）
// ---------------------------------------------------------------------------

const STREAM_CHECKED_AT = '2026-11-28T12:00:00.000Z'
const STREAM_COURSE_EXTERNAL_ID = '200:301'

/** 让出足够多的微任务，确保 service.sync() 已经进入 adapter.pull()。 */
async function flushServiceMicrotasks(): Promise<void> {
  for (let index = 0; index < 25; index += 1) await Promise.resolve()
}

function streamCourseBundle(): ChaoxingPullResult['courses'][number] {
  return {
    externalId: STREAM_COURSE_EXTERNAL_ID,
    courseId: '200',
    clazzId: '301',
    cpi: '1',
    name: '线性代数',
    teacher: '李老师',
    sourceUrl: 'https://mooc1.chaoxing.com/course?courseid=200&clazzid=301',
    schedule: [
      {
        id: 'stream-session-1',
        weekday: 2,
        startTime: '10:00',
        endTime: '10:45',
        location: '教二 202',
        weeks: '1-16'
      }
    ]
  }
}

function streamSchedule(): NonNullable<ChaoxingPullResult['schedule']> {
  return {
    semesterStart: '2026-09-01',
    maxWeek: 16,
    currentWeek: 3,
    sections: [{ start: '10:00', end: '10:45' }],
    lessons: [
      {
        lessonId: 'stream-lesson-1',
        name: '线性代数',
        teacherName: '李老师',
        location: '教二 202',
        dayOfWeek: 2,
        beginNumber: 3,
        length: 1,
        weeks: '1-16',
        courseId: '200',
        weekNumbers: [3]
      }
    ]
  }
}

function streamExam(): NonNullable<ChaoxingPullResult['exams']>[number] {
  return {
    externalId: 'exam:3361',
    title: '线性代数期中考试',
    courseName: '线性代数',
    startAt: '2026-11-30T01:00:00.000Z',
    endAt: '2026-11-30T02:30:00.000Z',
    durationMinutes: 90,
    examStatus: '待考',
    answerStatus: '未作答',
    score: null,
    mode: '线上',
    sourceUrl: null
  }
}

function streamNotice(): NonNullable<ChaoxingPullResult['notices']>[number] {
  return {
    externalId: 'notice:3361',
    title: '关于线性代数调课的通知',
    body: '本周课程调整到周四同一时间。',
    category: 'course',
    sender: '李老师',
    courseName: '线性代数',
    publishedAt: '2026-11-28T00:00:00.000Z',
    read: false,
    url: null
  }
}

function streamTask(): ChaoxingPullResult['tasks'][number] {
  return {
    externalId: '200:301:work-1',
    title: '矩阵习题',
    description: '完成第三章习题',
    courseExternalId: STREAM_COURSE_EXTERNAL_ID,
    dueAt: '2026-12-05T15:59:00.000Z',
    platformStatus: '待交',
    platformStatusKind: 'not_submitted',
    sourceUrl: 'https://mooc1.chaoxing.com/work/doHomeWorkNew?workId=1',
    submittedAt: null,
    score: null,
    fullScore: null,
    teacherFeedback: null,
    attachments: []
  }
}

function streamChapters(): NonNullable<ChaoxingPullResult['chapters']>[number] {
  return {
    courseExternalId: STREAM_COURSE_EXTERNAL_ID,
    sourceUrl: 'https://mooc1.chaoxing.com/course?courseid=200&clazzid=301',
    chapters: [
      {
        externalId: 'chapter:1',
        title: '第一章 行列式',
        sortOrder: 1,
        progress: 0,
        contentSections: [],
        sections: [
          {
            externalId: 'point:1',
            title: '1.1 行列式的定义',
            sortOrder: 1,
            completed: false,
            kind: 'video'
          }
        ]
      }
    ],
    done: 0,
    total: 1
  }
}

function streamMaterialItems(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => ({
    externalId: `${prefix}-${index}`,
    name: `${prefix} ${index}.pdf`,
    kind: 'file' as const,
    fileType: 'pdf',
    size: '1.2MB',
    url: `https://mooc1.chaoxing.com/ananas/${prefix}-${index}`,
    sourceUrl: null
  }))
}

function streamMaterials(
  items = streamMaterialItems('stream', 1),
  incomplete?: boolean
): NonNullable<ChaoxingPullResult['materials']>[number] {
  return {
    courseExternalId: STREAM_COURSE_EXTERNAL_ID,
    items,
    ...(incomplete === undefined ? {} : { incomplete })
  }
}

function fullStreamResult(): ChaoxingPullResult {
  return emptyPull({
    courses: [streamCourseBundle()],
    schedule: streamSchedule(),
    exams: [streamExam()],
    notices: [streamNotice()],
    tasks: [streamTask()],
    chapters: [streamChapters()],
    materials: [streamMaterials()]
  })
}

interface ControlledPull {
  adapter: ChaoxingAdapterLike
  /** 在 pull() 尚未返回时手动推送一个切片。 */
  emit: (chunk: ChaoxingPullChunk) => void
  /** 结束 pull() 并返回最终完整结果。 */
  finish: (result?: ChaoxingPullResult) => void
}

/** 完全由测试控制节奏的适配器：切片何时到达、pull 何时返回都可精确断言。 */
function createControlledPull(defaultResult: ChaoxingPullResult = emptyPull()): ControlledPull {
  let emitChunk: ((chunk: ChaoxingPullChunk) => void) | null = null
  let resolvePull: ((result: ChaoxingPullResult) => void) | null = null
  const adapter: ChaoxingAdapterLike = {
    checkSession: async () => authCheck(),
    pull: (_signal, options) => {
      emitChunk = options?.onChunk ?? null
      return new Promise<ChaoxingPullResult>((resolve) => {
        resolvePull = resolve
      })
    }
  }
  return {
    adapter,
    emit: (chunk) => {
      if (!emitChunk) throw new Error('pull 尚未开始，无法推送切片')
      emitChunk(chunk)
    },
    finish: (result) => {
      if (!resolvePull) throw new Error('pull 尚未开始，无法结束')
      resolvePull(result ?? defaultResult)
    }
  }
}

function streamedCourse(store: StudyNextStore) {
  return store.listCourses().find((course) => course.externalId === STREAM_COURSE_EXTERNAL_ID)
}

describe('ChaoxingSessionService 增量落库', () => {
  it('七个切片在 pull 返回前逐个落库，并分别触发对应阶段的界面刷新', async () => {
    vi.useFakeTimers()
    const store = openStore()
    const phases: string[] = []
    const pull = createControlledPull(fullStreamResult())
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      (event) => phases.push(event.phase)
    )

    const syncPromise = service.sync(true, { operationId: 'stream-all' })
    await flushServiceMicrotasks()

    // courses：立即落库、立即刷新，且不写课表（课表由后续切片单独落库）。
    pull.emit({ kind: 'courses', courses: [streamCourseBundle()], checkedAt: STREAM_CHECKED_AT })
    expect(streamedCourse(store)?.name).toBe('线性代数')
    expect(streamedCourse(store)?.schedule).toHaveLength(0)
    expect(phases).toEqual(['courses'])

    // 超出 200ms 节流窗口后，每个切片都应单独通知一次。
    await vi.advanceTimersByTimeAsync(210)
    pull.emit({
      kind: 'schedule',
      courses: [streamCourseBundle()],
      schedule: streamSchedule(),
      checkedAt: STREAM_CHECKED_AT
    })
    expect(streamedCourse(store)?.schedule.length).toBeGreaterThan(0)
    expect(phases).toEqual(['courses', 'schedule'])

    await vi.advanceTimersByTimeAsync(210)
    pull.emit({ kind: 'exams', exams: [streamExam()], checkedAt: STREAM_CHECKED_AT })
    expect(store.listExams().some((exam) => exam.externalId === 'exam:3361')).toBe(true)
    expect(phases).toEqual(['courses', 'schedule', 'exams'])

    await vi.advanceTimersByTimeAsync(210)
    pull.emit({ kind: 'notices', notices: [streamNotice()], checkedAt: STREAM_CHECKED_AT })
    expect(store.listNotices().some((notice) => notice.title === '关于线性代数调课的通知')).toBe(
      true
    )
    expect(phases).toEqual(['courses', 'schedule', 'exams', 'notices'])

    await vi.advanceTimersByTimeAsync(210)
    pull.emit({
      kind: 'course_tasks',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      tasks: [streamTask()],
      checkedAt: STREAM_CHECKED_AT
    })
    const task = store.listTasks().find((item) => item.externalId === '200:301:work-1')
    expect(task?.courseId).toBe(streamedCourse(store)?.id)
    expect(phases).toEqual(['courses', 'schedule', 'exams', 'notices', 'tasks'])

    await vi.advanceTimersByTimeAsync(210)
    pull.emit({
      kind: 'course_chapters',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      chapters: streamChapters(),
      checkedAt: STREAM_CHECKED_AT
    })
    expect(
      store.listChapters().filter((chapter) => chapter.courseId === streamedCourse(store)?.id)
    ).toHaveLength(1)
    expect(store.listStudyPoints().map((point) => point.externalId)).toContain('point:1')
    expect(phases).toEqual(['courses', 'schedule', 'exams', 'notices', 'tasks', 'chapters'])

    await vi.advanceTimersByTimeAsync(210)
    pull.emit({
      kind: 'course_materials',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      materials: streamMaterials(),
      checkedAt: STREAM_CHECKED_AT
    })
    expect(
      store.listMaterials().filter((item) => item.courseId === streamedCourse(store)?.id)
    ).toHaveLength(1)
    expect(phases).toEqual([
      'courses',
      'schedule',
      'exams',
      'notices',
      'tasks',
      'chapters',
      'materials'
    ])

    // 以上断言全部发生在 pull() resolve 之前：真正“边读边落库、边落库边刷新”。
    pull.finish()
    const status = await syncPromise
    expect(status.lastOperationState).toBe('success')
    expect(status.lastCompleteSyncAt).not.toBeNull()
    expect(status.syncedCourses).toBe(1)
    expect(status.syncedTasks).toBe(1)
    expect(status.syncedChapters).toBe(1)
    expect(status.syncedExams).toBe(1)
    expect(status.syncedMaterials).toBe(1)
    expect(store.listMaterials()).toHaveLength(1)
  })

  it('200ms 内的密集切片合并成一次尾随刷新，并在同步结束后清掉定时器', async () => {
    vi.useFakeTimers()
    const store = openStore()
    const phases: string[] = []
    const pull = createControlledPull(fullStreamResult())
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      (event) => phases.push(event.phase)
    )

    const syncPromise = service.sync(true, { operationId: 'stream-throttle' })
    await flushServiceMicrotasks()

    pull.emit({ kind: 'courses', courses: [streamCourseBundle()], checkedAt: STREAM_CHECKED_AT })
    pull.emit({ kind: 'exams', exams: [streamExam()], checkedAt: STREAM_CHECKED_AT })
    pull.emit({ kind: 'notices', notices: [streamNotice()], checkedAt: STREAM_CHECKED_AT })
    // 第一个切片立即通知；同一窗口内的后续切片只保留最新阶段，等尾随定时器。
    expect(phases).toEqual(['courses'])
    // 切片本身仍然逐个落库，节流只影响通知频率。
    expect(store.listExams().some((exam) => exam.externalId === 'exam:3361')).toBe(true)
    expect(store.listNotices().some((notice) => notice.title === '关于线性代数调课的通知')).toBe(
      true
    )

    await vi.advanceTimersByTimeAsync(199)
    expect(phases).toEqual(['courses'])
    await vi.advanceTimersByTimeAsync(1)
    expect(phases).toEqual(['courses', 'notices'])

    pull.finish()
    await syncPromise
    // 同步结束的 finally 必须清掉尾随定时器：之后不再有迟到通知。
    await vi.advanceTimersByTimeAsync(1_000)
    expect(phases).toEqual(['courses', 'notices'])
  })

  it('取消之后迟到的切片被拒绝，已流式部分保留且 lastCompleteSyncAt 不前进', async () => {
    vi.useFakeTimers()
    const store = openStore()
    const pull = createControlledPull(fullStreamResult())
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      () => undefined
    )

    const syncPromise = service.sync(true, { operationId: 'stream-cancel' })
    await flushServiceMicrotasks()
    pull.emit({ kind: 'courses', courses: [streamCourseBundle()], checkedAt: STREAM_CHECKED_AT })
    expect(streamedCourse(store)?.name).toBe('线性代数')

    service.cancel('stream-cancel')
    pull.emit({ kind: 'exams', exams: [streamExam()], checkedAt: STREAM_CHECKED_AT })
    pull.emit({
      kind: 'course_tasks',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      tasks: [streamTask()],
      checkedAt: STREAM_CHECKED_AT
    })

    // 已写入的课程切片保留；取消后的考试/作业切片绝不落库。
    expect(store.listExams().some((exam) => exam.externalId === 'exam:3361')).toBe(false)
    expect(store.listTasks().some((task) => task.externalId === '200:301:work-1')).toBe(false)

    pull.finish()
    const status = await syncPromise
    expect(status.lastOperationState).toBe('cancelled')
    expect(status.lastCompleteSyncAt).toBeNull()
    expect(status.message).toContain('已读取部分的数据已更新')
    expect(store.listExams().some((exam) => exam.externalId === 'exam:3361')).toBe(false)
    expect(store.listTasks().some((task) => task.externalId === '200:301:work-1')).toBe(false)
  })

  it('账号切换（代次变化）后迟到切片同样被拒绝，且不推进 lastCompleteSyncAt', async () => {
    vi.useFakeTimers()
    const store = openStore()
    const pull = createControlledPull(fullStreamResult())
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      () => undefined
    )

    const syncPromise = service.sync(true, { operationId: 'stream-switch' })
    await flushServiceMicrotasks()
    pull.emit({ kind: 'courses', courses: [streamCourseBundle()], checkedAt: STREAM_CHECKED_AT })
    expect(streamedCourse(store)?.name).toBe('线性代数')

    // 账号切换：代次 +1、取消当前操作；之后到达的切片属于旧账号，必须丢弃。
    service.beginSessionReset()
    pull.emit({
      kind: 'course_tasks',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      tasks: [streamTask()],
      checkedAt: STREAM_CHECKED_AT
    })
    pull.emit({
      kind: 'course_materials',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      materials: streamMaterials(),
      checkedAt: STREAM_CHECKED_AT
    })
    expect(store.listTasks().some((task) => task.externalId === '200:301:work-1')).toBe(false)
    expect(store.listMaterials().filter((item) => item.externalId === 'stream-0')).toHaveLength(0)

    pull.finish()
    const status = await syncPromise
    expect(status.lastRunCommitted).toBe(false)
    expect(status.lastCompleteSyncAt).toBeNull()
    expect(service.getStatus().lastCompleteSyncAt).toBeNull()
  })

  it('incomplete 资料切片仍遵守不缩小保护，不会覆盖更完整的本地资料列表', async () => {
    vi.useFakeTimers()
    const store = openStore()
    const { course } = store.upsertProviderCourse(streamCourseBundle(), 'chaoxing')
    store.replaceProviderMaterials(course.id, streamMaterialItems('local', 3), 'chaoxing')
    const pull = createControlledPull(
      emptyPull({
        courses: [streamCourseBundle()],
        materials: [streamMaterials(streamMaterialItems('stream', 1), true)]
      })
    )
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      () => undefined
    )

    const syncPromise = service.sync(true, { operationId: 'stream-incomplete' })
    await flushServiceMicrotasks()
    pull.emit({ kind: 'courses', courses: [streamCourseBundle()], checkedAt: STREAM_CHECKED_AT })
    pull.emit({
      kind: 'course_materials',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      materials: streamMaterials(streamMaterialItems('stream', 1), true),
      checkedAt: STREAM_CHECKED_AT
    })

    const localMaterials = () => store.listMaterials().filter((item) => item.courseId === course.id)
    expect(localMaterials()).toHaveLength(3)
    expect(
      localMaterials()
        .map((item) => item.externalId)
        .sort()
    ).toEqual(['local-0', 'local-1', 'local-2'])

    pull.finish()
    await syncPromise
    expect(localMaterials()).toHaveLength(3)
    expect(
      localMaterials()
        .map((item) => item.externalId)
        .sort()
    ).toEqual(['local-0', 'local-1', 'local-2'])
  })

  it('不产生切片的适配器仍走整轮原子提交：状态写入失败时回滚并保留旧成功时间', async () => {
    const store = openStore()
    let pullResult = emptyPull()
    const service = new ChaoxingSessionService(store, {
      checkSession: async () => authCheck(),
      pull: async () => pullResult
    })

    await service.sync(true, { operationId: 'atomic-baseline' })
    const before = service.getStatus()
    const originalSetMeta = store.setMeta.bind(store)
    vi.spyOn(store, 'setMeta').mockImplementation((key, value) => {
      if (key === 'chaoxing_session_status' && value.includes('"lastRunCommitted":true')) {
        throw new Error('simulated metadata write failure')
      }
      originalSetMeta(key, value)
    })

    pullResult = emptyPull({
      courses: [
        {
          ...streamCourseBundle(),
          name: '不应落库的课程',
          schedule: []
        }
      ]
    })

    const after = await service.sync(true, { operationId: 'atomic-rollback' })
    vi.restoreAllMocks()
    expect(store.listCourses().map((course) => course.name)).not.toContain('不应落库的课程')
    expect(after.lastSyncAt).toBe(before.lastSyncAt)
    expect(after.lastCompleteSyncAt).toBe(before.lastCompleteSyncAt)
    expect(after.lastOutcome).toBe('failure')
  })

  it('课程尚未落库时延后 course_tasks 切片，不以 courseId=null 写库，最终事务补建后正确关联课程', async () => {
    const store = openStore()
    store.clearDemoData()
    const pull = createControlledPull(
      emptyPull({
        courses: [streamCourseBundle()],
        tasks: [streamTask()]
      })
    )
    const service = new ChaoxingSessionService(
      store,
      pull.adapter,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      undefined,
      () => undefined
    )

    const syncPromise = service.sync(true, { operationId: 'stream-deferred-tasks' })
    await flushServiceMicrotasks()
    // 故意在 courses 切片尚未成功落库前发送 course_tasks。
    pull.emit({
      kind: 'course_tasks',
      courseExternalId: STREAM_COURSE_EXTERNAL_ID,
      tasks: [streamTask()],
      checkedAt: STREAM_CHECKED_AT
    })
    // 课程不存在，作业不得以 courseId=null 提前落库。
    expect(store.listTasks().filter((t) => t.source === 'chaoxing')).toHaveLength(0)

    pull.finish()
    const status = await syncPromise
    expect(status.lastOutcome).toBe('success')
    const course = store.listCourses().find((c) => c.externalId === STREAM_COURSE_EXTERNAL_ID)
    const task = store.findTaskByExternalId('chaoxing', '200:301:work-1')
    expect(course).toBeTruthy()
    expect(task?.courseId).toBe(course?.id)
  })
})
