import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  abortableDelay,
  createConcurrencyLimiter,
  createSerialQueue,
  mapWithConcurrency
} from '../../src/main/integrations/chaoxing/concurrency'
import {
  ChaoxingAccessError,
  ChaoxingSessionAdapter
} from '../../src/main/integrations/chaoxing/adapter'
import {
  isBlockedBody,
  isBlockedResponse,
  resolveBlockedChallengeUrl
} from '../../src/main/integrations/chaoxing/adapter/helpers'
import type {
  ChaoxingPullOptions,
  ChaoxingPullResult
} from '../../src/main/integrations/chaoxing/adapter'
import {
  PortalSessionHttpClient,
  PortalUrlBlockedError
} from '../../src/main/integrations/chaoxing/session-client'
import type { SessionHttpClient } from '../../src/main/integrations/chaoxing/session-client'

/**
 * `session-client` 直接用 Electron 的 Session 与 net 模块；这里用最小替身
 * 模拟两条传输通道，以便验证逐跳白名单与真实 finalUrl。
 * 状态通过 `electronMock.state` 由各个用例驱动。
 */
const electronMock = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void

  class MiniEmitter {
    private readonly handlers = new Map<string, Handler[]>()

    on(event: string, handler: Handler): this {
      const list = this.handlers.get(event) ?? []
      list.push(handler)
      this.handlers.set(event, list)
      return this
    }

    emit(event: string, ...args: unknown[]): void {
      for (const handler of [...(this.handlers.get(event) ?? [])]) handler(...args)
    }
  }

  interface NetRequestOptions {
    url: string
    method?: string
    redirect?: string
  }

  class FakeNetRequest extends MiniEmitter {
    readonly headers: Record<string, string> = {}
    readonly options: NetRequestOptions
    aborted = false
    ended = false
    followCount = 0

    constructor(options: NetRequestOptions) {
      super()
      this.options = options
    }

    setHeader(key: string, value: string): void {
      this.headers[key] = value
    }

    write(): void {}

    end(): void {
      this.ended = true
      state.netHandler?.(this)
    }

    abort(): void {
      this.aborted = true
    }

    followRedirect(): void {
      this.followCount += 1
    }

    respond(statusCode: number, body: string): void {
      const response = new MiniEmitter() as MiniEmitter & { statusCode: number }
      response.statusCode = statusCode
      this.emit('response', response)
      response.emit('data', Buffer.from(body, 'utf8'))
      response.emit('end')
    }
  }

  interface FetchInit {
    method?: string
    redirect?: string
    headers?: Record<string, string>
    body?: string
  }

  interface FakeFetchResponse {
    status: number
    url: string
    headers: Headers
    body: null
  }

  const state = {
    fetchCalls: [] as Array<{ url: string; init: FetchInit }>,
    netRequests: [] as FakeNetRequest[],
    fetchHandler: null as null | ((url: string, init: FetchInit) => FakeFetchResponse),
    netHandler: null as null | ((request: FakeNetRequest) => void),
    cookieDomains: [] as string[]
  }

  const sessionLike = {
    fetch: async (url: string, init: FetchInit): Promise<FakeFetchResponse> => {
      state.fetchCalls.push({ url, init })
      if (!state.fetchHandler) throw new Error(`未配置 fetch 响应：${url}`)
      return state.fetchHandler(url, init)
    },
    getUserAgent: () => 'StudyNextTest/1.0',
    cookies: {
      get: async () => state.cookieDomains.map((domain) => ({ domain }))
    }
  }

  return {
    state,
    FakeNetRequest,
    electronModule: {
      session: { fromPartition: () => sessionLike },
      net: {
        request: (options: NetRequestOptions): FakeNetRequest => {
          const request = new FakeNetRequest(options)
          state.netRequests.push(request)
          return request
        }
      }
    }
  }
})

vi.mock('electron', () => electronMock.electronModule)

type FakeFetchResponse = {
  status: number
  url: string
  headers: Headers
  body: null
}

function fakeFetch(status: number, url: string, location?: string): FakeFetchResponse {
  const headers = new Headers()
  if (location) headers.set('location', location)
  return { status, url, headers, body: null }
}

const BASE_HTML =
  '<title>个人空间</title><iframe id="frame_content"></iframe><div class="personalName">测试同学</div><p>示例大学</p><input id="uid" value="10001" />'
const SCHEDULE_URL = 'https://kb.chaoxing.com/pc/curriculum/getMyLessons'
const SCHEDULE_REFERER = 'https://kb.chaoxing.com/res/pc/curriculum/schedule.html'
const NOTICE_URL = 'https://notice.chaoxing.com/pc/notice/getNoticeList'
const CHAPTER_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse'
const ROOT_MATERIAL_URL = 'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const TEST_ABORT_ERROR = (): Error => {
  const error = new Error('请求已取消')
  error.name = 'AbortError'
  return error
}

/** 可取消的假请求延迟；`ignoreAbort` 用来模拟“无法中断的在途请求”。 */
function delayForTest(ms: number, signal?: AbortSignal, ignoreAbort = false): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    if (!ignoreAbort && signal?.aborted) {
      reject(TEST_ABORT_ERROR())
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(TEST_ABORT_ERROR())
    }
    if (!ignoreAbort) signal?.addEventListener('abort', onAbort, { once: true })
  })
}

describe('学习通同步并发原语', () => {
  describe('abortableDelay', () => {
    it('到点后正常 resolve', async () => {
      const started = Date.now()
      await abortableDelay(10)
      expect(Date.now() - started).toBeGreaterThanOrEqual(5)
    })

    it('ms <= 0 立即返回，但仍先检查取消', async () => {
      await expect(abortableDelay(0)).resolves.toBeUndefined()
      const controller = new AbortController()
      controller.abort()
      await expect(abortableDelay(0, controller.signal)).rejects.toMatchObject({
        name: 'AbortError'
      })
    })

    it('已取消的 signal 立即 reject 且不再等待', async () => {
      const controller = new AbortController()
      controller.abort()
      const started = Date.now()
      await expect(abortableDelay(10_000, controller.signal)).rejects.toMatchObject({
        name: 'AbortError'
      })
      expect(Date.now() - started).toBeLessThan(1_000)
    })

    it('定时器等待期间取消会立刻 reject，并支持自定义错误', async () => {
      const controller = new AbortController()
      const pending = abortableDelay(10_000, controller.signal, () => {
        return new ChaoxingAccessError('CANCELLED', '同步已取消')
      })
      const started = Date.now()
      controller.abort()
      await expect(pending).rejects.toBeInstanceOf(ChaoxingAccessError)
      expect(Date.now() - started).toBeLessThan(1_000)
    })

    it('正常完成后移除 abort 监听，不再受后续取消影响', async () => {
      const controller = new AbortController()
      await abortableDelay(2, controller.signal)
      controller.abort()
      await expect(abortableDelay(1)).resolves.toBeUndefined()
    })
  })

  describe('createSerialQueue', () => {
    it('把重叠任务严格串行化', async () => {
      const queue = createSerialQueue()
      const order: string[] = []
      let active = 0
      let maxActive = 0
      const task = (name: string) => async (): Promise<string> => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await sleep(5)
        order.push(name)
        active -= 1
        return name
      }
      const results = await Promise.all([
        queue.run(task('a')),
        queue.run(task('b')),
        queue.run(task('c'))
      ])
      expect(order).toEqual(['a', 'b', 'c'])
      expect(maxActive).toBe(1)
      expect(results).toEqual(['a', 'b', 'c'])
    })

    it('单个任务失败不污染后续任务', async () => {
      const queue = createSerialQueue()
      await expect(
        queue.run(async () => {
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')
      await expect(queue.run(async () => 1)).resolves.toBe(1)
      await expect(queue.run(() => Promise.reject(new Error('again')))).rejects.toThrow('again')
      await expect(queue.run(async () => 2)).resolves.toBe(2)
    })

    it('排队期间取消会立刻放弃任务', async () => {
      const queue = createSerialQueue()
      const controller = new AbortController()
      let released = false
      const blocker = queue.run(async () => {
        await sleep(10)
        released = true
        return 'blocker'
      })
      let ran = false
      const queued = queue.run(
        async () => {
          ran = true
          return 'queued'
        },
        controller.signal,
        () => new ChaoxingAccessError('CANCELLED', '同步已取消')
      )
      controller.abort()
      await expect(queued).rejects.toMatchObject({ code: 'CANCELLED' })
      await expect(blocker).resolves.toBe('blocker')
      expect(released).toBe(true)
      expect(ran).toBe(false)
    })
  })

  describe('mapWithConcurrency', () => {
    it('保持输出顺序且不超过并发上限', async () => {
      let active = 0
      let maxActive = 0
      const items = [1, 2, 3, 4, 5, 6]
      const results = await mapWithConcurrency(items, 3, async (item) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await sleep(item % 2 === 0 ? 5 : 1)
        active -= 1
        return item * 10
      })
      expect(results).toEqual([10, 20, 30, 40, 50, 60])
      expect(maxActive).toBe(3)
    })

    it('并发参数被夹紧到合法范围', async () => {
      let active = 0
      let maxActive = 0
      const results = await mapWithConcurrency([1, 2, 3], 0, async (item) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await sleep(2)
        active -= 1
        return item
      })
      expect(results).toEqual([1, 2, 3])
      expect(maxActive).toBe(1)
      expect(await mapWithConcurrency([], 5, async () => 1)).toEqual([])
      expect(await mapWithConcurrency([1], 99, async (item) => item)).toEqual([1])
    })

    it('取消后停止派发新条目', async () => {
      const controller = new AbortController()
      const started: number[] = []
      const promise = mapWithConcurrency(
        [0, 1, 2, 3, 4, 5, 6, 7],
        2,
        async (item) => {
          started.push(item)
          if (item === 0) controller.abort()
          await sleep(5)
          return item
        },
        {
          signal: controller.signal,
          onAbortError: () => new ChaoxingAccessError('CANCELLED', '同步已取消')
        }
      )
      await expect(promise).rejects.toMatchObject({ code: 'CANCELLED' })
      expect(started.length).toBeLessThan(8)
    })

    it('首个错误在活跃 worker 结算后干净地抛出', async () => {
      const settled: number[] = []
      const started: number[] = []
      const promise = mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
        started.push(item)
        await sleep(2)
        settled.push(item)
        if (item === 1) throw new ChaoxingAccessError('BLOCKED', '触发安全验证')
        return item
      })
      await expect(promise).rejects.toMatchObject({ code: 'BLOCKED' })
      // 失败的 worker 与同时派发的另一个 worker 都已结算，之后的条目不再启动。
      expect(settled).toContain(0)
      expect(started).not.toContain(4)
    })

    it('onError 在首个 worker 失败时立即回调，但仍等全部 runner 结算', async () => {
      const events: string[] = []
      const onError = vi.fn(() => {
        events.push('onError')
      })
      const promise = mapWithConcurrency(
        [0, 1, 2, 3],
        2,
        async (item) => {
          if (item === 0) throw new ChaoxingAccessError('BLOCKED', '安全验证')
          await sleep(10)
          events.push(`settled-${item}`)
          return item
        },
        { onError }
      )
      await expect(promise).rejects.toMatchObject({ code: 'BLOCKED' })
      expect(onError).toHaveBeenCalledTimes(1)
      // onError 回调早于兄弟 worker 结算，但 reject 发生在它们全部结算之后。
      expect(events[0]).toBe('onError')
      expect(events).toContain('settled-1')
    })

    it('致命错误不会被同时发生的取消错误掩盖成 CANCELLED', async () => {
      const controller = new AbortController()
      const promise = mapWithConcurrency(
        [0, 1],
        2,
        async (item) => {
          if (item === 1) {
            controller.abort()
            throw new ChaoxingAccessError('BLOCKED', '安全验证')
          }
          await sleep(10)
          return item
        },
        {
          signal: controller.signal,
          onAbortError: () => new ChaoxingAccessError('CANCELLED', '取消')
        }
      )
      await expect(promise).rejects.toMatchObject({ code: 'BLOCKED' })
    })
  })

  describe('createConcurrencyLimiter', () => {
    it('严格执行全局并发上限并 FIFO 唤醒', async () => {
      const limiter = createConcurrencyLimiter(4)
      let active = 0
      let maxActive = 0
      const order: number[] = []
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) => index).map((index) =>
          limiter.run(async () => {
            active += 1
            maxActive = Math.max(maxActive, active)
            await sleep(5)
            order.push(index)
            active -= 1
            return index * 10
          })
        )
      )
      expect(results).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110])
      expect(maxActive).toBe(4)
      expect(limiter.limit).toBe(4)
      expect(limiter.active).toBe(0)
      expect(limiter.queued).toBe(0)
      // 先入队的前 4 个任务先拿到槽位。
      expect([...order.slice(0, 4)].sort((a, b) => a - b)).toEqual([0, 1, 2, 3])
    })

    it('并发上限至少为 1，并在任务失败后仍释放槽位', async () => {
      const limiter = createConcurrencyLimiter(0)
      expect(limiter.limit).toBe(1)
      await expect(
        limiter.run(async () => {
          throw new Error('boom')
        })
      ).rejects.toThrow('boom')
      expect(limiter.active).toBe(0)
      let active = 0
      let maxActive = 0
      await Promise.all(
        [0, 1, 2].map((index) =>
          limiter.run(async () => {
            active += 1
            maxActive = Math.max(maxActive, active)
            await sleep(2)
            active -= 1
            return index
          })
        )
      )
      expect(maxActive).toBe(1)
    })

    it('排队中被取消会立即出队、清理监听且不占用槽位', async () => {
      const limiter = createConcurrencyLimiter(1)
      const gate = { resolve: (): void => {} }
      const gatePromise = new Promise<void>((resolve) => {
        gate.resolve = resolve
      })
      const controller = new AbortController()
      let ran = false
      const blocker = limiter.run(async () => {
        await gatePromise
        return 'blocker'
      })
      const queued = limiter.run(
        async () => {
          ran = true
          return 'queued'
        },
        controller.signal,
        () => new ChaoxingAccessError('CANCELLED', '同步已取消')
      )
      expect(limiter.queued).toBe(1)
      controller.abort()
      await expect(queued).rejects.toMatchObject({ code: 'CANCELLED' })
      // 不必等 blocker 结束就已经出队，不会泄漏等待项。
      expect(limiter.queued).toBe(0)
      expect(ran).toBe(false)
      gate.resolve()
      await expect(blocker).resolves.toBe('blocker')
      expect(limiter.active).toBe(0)
      await expect(limiter.run(async () => 'after')).resolves.toBe('after')
    })

    it('已取消的 signal 在入队前与启动前都会被拒绝', async () => {
      const limiter = createConcurrencyLimiter(2)
      const controller = new AbortController()
      controller.abort()
      await expect(limiter.run(async () => 1, controller.signal)).rejects.toMatchObject({
        name: 'AbortError'
      })
      expect(limiter.active).toBe(0)
      expect(limiter.queued).toBe(0)
    })
  })
})

interface FakeInput {
  url: string
  method?: string
  form?: Record<string, string>
  jsonBody?: unknown
  referer?: string
  accept?: string
  transport?: string
  signal?: AbortSignal
}

interface FakeResponse {
  status: number
  finalUrl: string
  body: string
  transport: 'session_fetch'
}

interface CourseFixture {
  courseId: string
  clazzId: string
  cpi: string
  name: string
}

const COURSES: CourseFixture[] = [
  { courseId: '1001', clazzId: '2001', cpi: '3001', name: '数据结构' },
  { courseId: '1002', clazzId: '2002', cpi: '3002', name: '操作系统' },
  { courseId: '1003', clazzId: '2003', cpi: '3003', name: '计算机网络' },
  { courseId: '1004', clazzId: '2004', cpi: '3004', name: '数据库系统' }
]

function ok(body: string, status = 200): FakeResponse {
  return { status, finalUrl: 'https://mooc1.chaoxing.com/fake', body, transport: 'session_fetch' }
}

function courseListHtml(courses: CourseFixture[]): string {
  const rows = courses
    .map(
      (course) => `<li>
        <a href="/visit/stucoursemiddle?courseid=${course.courseId}&clazzid=${course.clazzId}&cpi=${course.cpi}&ismooc2=1">
          <span class="course-name" title="${course.name}">${course.name}</span>
        </a>
        <p class="line2 color3" title="张老师">张老师</p>
      </li>`
    )
    .join('')
  return `<ul class="course-list">${rows}</ul>`
}

interface WorkItem {
  workId: string
  title: string
  status: string
}

function workListHtml(items: WorkItem[]): string {
  const rows = items
    .map((item) => {
      const data = encodeURIComponent(
        `https://mooc1.chaoxing.com/mooc2/work/doHomeWork?workId=${item.workId}`
      )
      return `<li onclick="goTask(this);" data="${data}">
        <p class="overHidden2 fl">${item.title}</p>
        <p class="status fl">${item.status}</p>
      </li>`
    })
    .join('')
  return `<div class="progress"><span>1/${items.length}</span></div><ul>${rows}</ul>`
}

function detailHtml(title: string): string {
  return `<div>作业详情</div><h1>${title}</h1><div>题量：3</div><div>满分：100</div>
    <div>得分：90</div><div>提交时间：2026-11-01 10:00</div>
    <div>截止时间：2026-11-20 23:59</div><div>教师批语：完成得很好</div>`
}

function chapterHtml(title: string): string {
  return `<div class="catalog_num fl"><span><i><em>1</em></i></span></div>
    <div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="${title}"></span></a></div>
    <ul><li><div class="chapter_item" title="1.1 视频"><span class="catalog_sbar">1.1</span>
      <a onclick="toOld('1001','555','3001', 0)">进入</a></div></li></ul>
    <div>已完成任务点: <span class="x">1</span> / 2</div>`
}

function folderRow(id: string, name: string, enc = 'folder-enc'): string {
  return `<ul class="dataBody_td" type="afolder" id="${id}" dataname="${name}">
    <li class="dataBody_file" onclick="toOpen('x','afolder',${id},'','','',2,1,'154','${enc}','','1','')"></li>
  </ul>`
}

function fileRow(id: string, name: string): string {
  return `<ul class="dataBody_td" type="doc" id="${id}" dataname="${name}">
    <li class="dataBody_size_stu"> 10KB </li>
  </ul>`
}

function noticeRow(uuid: string, title: string): Record<string, unknown> {
  return { uuid, title, content: `${title}正文`, sendTime: '2026-11-01 08:00' }
}

interface HarnessConfig {
  courses?: CourseFixture[]
  workItems?: WorkItem[]
  detail?: (workId: string) => FakeResponse
  schedule?: (week: string | null) => FakeResponse
  notice?: (lastValue: number) => FakeResponse
  chapter?: (course: CourseFixture) => FakeResponse
  materialRoot?: (course: CourseFixture) => FakeResponse
  materialFolder?: (course: CourseFixture, dataId: string) => FakeResponse
  exam?: () => FakeResponse
  gear?: (course: CourseFixture) => FakeResponse
  middle?: (course: CourseFixture) => FakeResponse
  /** `visit/courses/list` 纯 HTTP 课程列表响应；缺省返回空页（迫使回退 Portal）。 */
  courseListHttp?: () => FakeResponse
  onRequest?: (input: FakeInput) => void
  /** 单个请求的模拟耗时（毫秒），默认 1ms。 */
  delays?: (input: FakeInput) => number
  /** 返回 true 的请求忽略取消，用来验证“等兄弟分支结算后才 reject”。 */
  ignoreAbort?: (input: FakeInput) => boolean
  coursePageProvider?: (signal?: AbortSignal) => Promise<string | null>
  scheduleProvider?: (signal?: AbortSignal) => Promise<string | null>
  examPageProvider?: (signal?: AbortSignal) => Promise<string | null>
  chapterPageProvider?: (url: string, signal?: AbortSignal) => Promise<string | null>
  noticePageProvider?: (signal?: AbortSignal) => Promise<string | null>
  materialPageProvider?: (url: string, signal?: AbortSignal) => Promise<string | null>
}

interface Harness {
  requests: FakeInput[]
  inputs: (needle: string) => FakeInput[]
  adapter: ChaoxingSessionAdapter
  pull: (signal?: AbortSignal, options?: ChaoxingPullOptions) => Promise<ChaoxingPullResult>
  /** 当前在途 HTTP 请求数。 */
  activeCount: () => number
  /** 本次 pull 中观测到的最大在途 HTTP 请求数。 */
  maxActiveCount: () => number
  /** 归零在途计数（用于分段观测）。 */
  resetActiveStats: () => void
}

function makeHarness(config: HarnessConfig = {}): Harness {
  const courses = config.courses ?? [COURSES[0] as CourseFixture, COURSES[1] as CourseFixture]
  const workItems = config.workItems ?? [
    { workId: '11', title: '作业一', status: '已完成' },
    { workId: '12', title: '作业二', status: '未提交' }
  ]
  const requests: FakeInput[] = []
  const courseList = courseListHtml(courses)
  const findCourse = (input: FakeInput): CourseFixture => {
    const params = new URL(input.url).searchParams
    const courseId = params.get('courseid') ?? ''
    const clazzId = params.get('clazzid') ?? ''
    return (
      courses.find((course) => course.courseId === courseId && course.clazzId === clazzId) ??
      (COURSES[0] as CourseFixture)
    )
  }
  const handle = async (input: FakeInput): Promise<FakeResponse> => {
    config.onRequest?.(input)
    await delayForTest(
      config.delays?.(input) ?? 1,
      input.signal,
      config.ignoreAbort?.(input) ?? false
    )
    const url = input.url
    if (url.startsWith('https://i.chaoxing.com/base')) return ok(BASE_HTML)
    if (url.includes('/mooc2-ans/visit/courses/list')) {
      return (config.courseListHttp ?? (() => ok('<html></html>')))()
    }
    if (url.includes('/visit/stucoursemiddle')) {
      return (
        config.middle ??
        (() =>
          ok(
            '<input name="enc" value="course-enc"><input name="openc" value="course-openc">' +
              '<input name="t" value="course-t"><input name="workEnc" value="work-enc">'
          ))
      )(findCourse(input))
    }
    if (url.includes('/mooc2/work/list')) return ok(workListHtml(workItems))
    if (url.includes('/mooc2/work/doHomeWork')) {
      const workId = new URL(url).searchParams.get('workId') ?? ''
      return (config.detail ?? ((id: string) => ok(detailHtml(`作业${id}`))))(workId)
    }
    if (url.startsWith(SCHEDULE_URL)) {
      const week = input.form && 'week' in input.form ? (input.form.week ?? null) : null
      return (config.schedule ?? defaultSchedule)(week)
    }
    if (url.startsWith(NOTICE_URL)) {
      const body = input.jsonBody as { lastValue?: number } | undefined
      return (config.notice ?? defaultNotice)(Number(body?.lastValue ?? 0))
    }
    if (url.startsWith(CHAPTER_URL)) {
      return (config.chapter ?? (() => ok('<div>暂无章节</div>')))(findCourse(input))
    }
    if (url.includes('/coursedata/stu-datalist')) {
      const dataId = new URL(url).searchParams.get('dataId') ?? ''
      // dataId=0 是根目录（live 纯 HTTP 快路径），其它 dataId 才是子文件夹。
      if (dataId === '0') {
        return (config.materialRoot ?? (() => ok('<div>暂无资料</div>')))(findCourse(input))
      }
      return (config.materialFolder ?? (() => ok('')))(findCourse(input), dataId)
    }
    if (url.startsWith(ROOT_MATERIAL_URL)) {
      return (config.materialRoot ?? (() => ok('<div>暂无资料</div>')))(findCourse(input))
    }
    if (url.includes('/exam-ans/exam/test/examcode/examlist')) {
      return (config.exam ?? (() => ok('<ul class="exam-list"></ul>')))()
    }
    if (url.includes('/gas/clazz')) {
      return (config.gear ?? (() => ok('{}')))(findCourse(input))
    }
    return ok('<div></div>')
  }
  let activeRequests = 0
  let maxActiveRequests = 0
  const client = {
    countCookieDomains: async () => 2,
    request: async (input: FakeInput): Promise<FakeResponse> => {
      requests.push(input)
      activeRequests += 1
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests)
      try {
        return await handle(input)
      } finally {
        activeRequests -= 1
      }
    }
  }
  const adapter = new ChaoxingSessionAdapter(
    client as unknown as SessionHttpClient,
    config.coursePageProvider ?? (async () => courseList),
    config.scheduleProvider,
    config.examPageProvider,
    config.chapterPageProvider,
    config.noticePageProvider,
    config.materialPageProvider
  )
  return {
    requests,
    inputs: (needle) => requests.filter((input) => input.url.includes(needle)),
    adapter,
    pull: (signal, options) =>
      signal === undefined ? adapter.pull(undefined, options) : adapter.pull(signal, options),
    activeCount: () => activeRequests,
    maxActiveCount: () => maxActiveRequests,
    resetActiveStats: () => {
      activeRequests = 0
      maxActiveRequests = 0
    }
  }
}

function defaultSchedule(week: string | null): FakeResponse {
  const lessonArray =
    week !== null && Number(week) <= 3
      ? [
          {
            lessonId: 'L1',
            name: '数据结构',
            teacherName: '张老师',
            location: 'A101',
            dayOfWeek: 1,
            beginNumber: 1,
            length: 2,
            weeks: '',
            courseId: '1001'
          }
        ]
      : []
  return ok(
    JSON.stringify({
      result: 1,
      data: { curriculum: { maxWeek: 12, currentWeek: 1 }, lessonArray }
    })
  )
}

function defaultNotice(lastValue: number): FakeResponse {
  if (lastValue === 0) {
    return ok(JSON.stringify({ notices: { list: [noticeRow('n1', '通知一')], lastGetId: 2 } }))
  }
  if (lastValue === 2) {
    return ok(JSON.stringify({ notices: { list: [noticeRow('n2', '通知二')], lastGetId: 3 } }))
  }
  return ok(JSON.stringify({ notices: { list: [], lastGetId: 0 } }))
}

const SKIP_SESSION: ChaoxingPullOptions = { skipSessionCheck: true, skipScheduleFetch: true }

describe('学习通同步纯 HTTP 快路径', () => {
  describe('课表', () => {
    it('拉取 1..maxWeek 全部周次（跨过 4 周空档），并保持 4 周分块并发', async () => {
      let active = 0
      let maxActive = 0
      // 第 3~6 周为空档：旧实现的“连续 4 空周提前停止”会错过后面的第 7、8 周。
      const scheduleWithGap = (week: string | null): FakeResponse => {
        const number = week === null ? 0 : Number(week)
        const lessonArray = [1, 2, 7, 8].includes(number)
          ? [
              {
                lessonId: 'L1',
                name: '数据结构',
                teacherName: '张老师',
                location: 'A101',
                dayOfWeek: 1,
                beginNumber: 1,
                length: 2,
                weeks: '',
                courseId: '1001'
              }
            ]
          : []
        return ok(
          JSON.stringify({
            result: 1,
            data: { curriculum: { maxWeek: 12, currentWeek: 1 }, lessonArray }
          })
        )
      }
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        schedule: scheduleWithGap,
        delays: (input) => (input.url.startsWith(SCHEDULE_URL) ? 3 : 1),
        onRequest: (input) => {
          if (!input.url.startsWith(SCHEDULE_URL)) return
          if (!input.form || !('week' in input.form)) return
          active += 1
          maxActive = Math.max(maxActive, active)
          void sleep(3).then(() => {
            active -= 1
          })
        }
      })
      const result = await harness.pull(undefined, { skipSessionCheck: true })
      expect(result.warnings).toEqual([])
      const scheduleRequests = harness.inputs(SCHEDULE_URL)
      expect(scheduleRequests[0]?.referer).toBe(SCHEDULE_REFERER)
      expect(scheduleRequests[0]?.form).toEqual({})
      const weeks = scheduleRequests.slice(1).map((input) => input.form?.week)
      expect(weeks).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'])
      expect(maxActive).toBe(4)
      expect(result.schedule?.lessons).toHaveLength(1)
      expect(result.schedule?.lessons[0]?.weekNumbers).toEqual([1, 2, 7, 8])
      expect(result.courses[0]?.schedule[0]?.weeks).toBe('1-2,7-8')
    })

    it('单周失败只记一条诚实警告，不丢掉其它周', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        schedule: (week) => (week === '5' ? ok('<html>error</html>', 500) : defaultSchedule(week))
      })
      const result = await harness.pull(undefined, { skipSessionCheck: true })
      expect(result.warnings).toEqual(['课表：第 5 周读取失败，本次课表可能不完整'])
      expect(result.schedule?.lessons[0]?.weekNumbers).toEqual([1, 2, 3])
    })

    it('全部周次失败时回退 Portal 课表页，并报告 failedWeeks', async () => {
      const provider = vi.fn(async () =>
        JSON.stringify({
          curriculum: { maxWeek: 4, currentWeek: 1 },
          weeks: [
            { week: 1, lessons: [] },
            { week: 2, lessons: [] }
          ],
          failedWeeks: [3, 4]
        })
      )
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        schedule: (week) => (week === null ? defaultSchedule(null) : ok('', 500)),
        scheduleProvider: provider
      })
      const result = await harness.pull(undefined, { skipSessionCheck: true })
      expect(provider).toHaveBeenCalledTimes(1)
      expect(result.schedule?.maxWeek).toBe(4)
      expect(result.warnings).toEqual(['课表：第 3、4 周读取失败，本次课表可能不完整'])
    })

    it('全部周次失败且无 Portal 课表页时如实警告', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        schedule: (week) => (week === null ? defaultSchedule(null) : ok('', 500))
      })
      const result = await harness.pull(undefined, { skipSessionCheck: true })
      expect(result.schedule).toBeNull()
      expect(result.warnings).toEqual(['课表：课表全部周次读取失败'])
    })

    it('skipScheduleFetch 回调在 loadCourses 之后拿到真实课程集', async () => {
      const seen: string[][] = []
      const harness = makeHarness({ courses: COURSES.slice(0, 2) })
      const result = await harness.pull(undefined, {
        skipSessionCheck: true,
        skipScheduleFetch: (courseExternalIds) => {
          seen.push([...courseExternalIds])
          return true
        }
      })
      expect(seen).toEqual([['1001:2001', '1002:2002']])
      expect(harness.inputs(SCHEDULE_URL)).toHaveLength(0)
      expect(result.schedule).toBeNull()
    })

    it('skipScheduleFetch 回调返回 false 时照常读取课表', async () => {
      const harness = makeHarness({ courses: [COURSES[0] as CourseFixture] })
      const result = await harness.pull(undefined, {
        skipSessionCheck: true,
        skipScheduleFetch: () => false
      })
      expect(harness.inputs(SCHEDULE_URL).length).toBeGreaterThan(0)
      expect(result.schedule?.maxWeek).toBe(12)
    })

    it('非 JSON 或缺少学期信息时无缝回退 Portal 课表页', async () => {
      const provider = vi.fn(async () =>
        JSON.stringify({
          curriculum: { maxWeek: 4, currentWeek: 2 },
          weeks: [
            {
              week: 2,
              lessons: [
                {
                  lessonId: 'W2',
                  name: '操作系统',
                  teacherName: '李老师',
                  location: 'B202',
                  dayOfWeek: 2,
                  beginNumber: 3,
                  length: 2,
                  weeks: '2',
                  courseId: '1002'
                }
              ]
            }
          ]
        })
      )
      for (const body of ['<html>not json</html>', JSON.stringify({ result: 1, data: {} })]) {
        const harness = makeHarness({
          courses: [COURSES[1] as CourseFixture],
          schedule: () => ok(body),
          scheduleProvider: provider
        })
        const result = await harness.pull(undefined, { skipSessionCheck: true })
        expect(result.warnings).toEqual([])
        expect(result.schedule?.maxWeek).toBe(4)
        expect(result.schedule?.lessons).toHaveLength(1)
        expect(result.schedule?.lessons[0]?.name).toBe('操作系统')
      }
      expect(provider).toHaveBeenCalledTimes(2)
    })

    it('纯 HTTP 失败且没有 Portal 课表页时只记录一条警告', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        schedule: () => ok('<html>not json</html>')
      })
      const result = await harness.pull(undefined, { skipSessionCheck: true })
      expect(result.schedule).toBeNull()
      expect(result.warnings).toHaveLength(1)
      expect(result.warnings[0]).toContain('课表：')
    })

    it('skipScheduleFetch 完全跳过课表请求', async () => {
      const harness = makeHarness({ courses: [COURSES[0] as CourseFixture] })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(harness.inputs(SCHEDULE_URL)).toHaveLength(0)
      expect(result.schedule).toBeNull()
      expect(result.courses[0]?.schedule).toEqual([])
      expect(result.warnings).toEqual([])
    })
  })

  describe('通知', () => {
    it('最多 3 页并带上 JSON 请求体翻页，成功时不触碰 Portal 视图', async () => {
      const noticePageProvider = vi.fn(async () => null)
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        noticePageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const noticeRequests = harness.inputs(NOTICE_URL)
      expect(noticeRequests).toHaveLength(3)
      expect(noticeRequests.every((input) => input.method === 'POST')).toBe(true)
      expect(
        noticeRequests.map((input) => (input.jsonBody as { lastValue: number }).lastValue)
      ).toEqual([0, 2, 3])
      expect(noticeRequests[0]?.referer).toBe('https://notice.chaoxing.com/pc/notice/myNotice')
      expect(noticeRequests[0]?.accept).toBe('application/json,text/plain,*/*')
      expect(result.notices?.map((notice) => notice.title)).toEqual(['通知一', '通知二'])
      expect(noticePageProvider).not.toHaveBeenCalled()
      expect(result.warnings).toEqual([])
    })

    it('纯 HTTP 返回非 JSON 时回退 Portal 通知页', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        notice: () => ok('<html>not json</html>'),
        noticePageProvider: async () =>
          JSON.stringify({ notices: { list: [noticeRow('n9', 'Portal 通知')] } })
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(result.notices?.map((notice) => notice.title)).toEqual(['Portal 通知'])
      expect(result.warnings).toEqual([])
    })

    it('没有 Portal 通知页时如实警告，不把失败静默成“没有通知”', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        notice: () => ok('<html>not json</html>')
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(result.notices).toEqual([])
      expect(result.warnings).toEqual(['通知：通知接口未返回有效数据'])
    })

    it('Portal 通知页返回空值时如实警告', async () => {
      for (const value of [null, '', '<html>not json</html>']) {
        const harness = makeHarness({
          courses: [COURSES[0] as CourseFixture],
          notice: () => ok('<html>not json</html>'),
          noticePageProvider: async () => value
        })
        const result = await harness.pull(undefined, SKIP_SESSION)
        expect(result.notices).toEqual([])
        expect(result.warnings).toEqual(['通知：通知页未返回有效数据'])
      }
    })

    it('WAF 9010 立即中断整轮同步', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        notice: () => ok('<html>【9010】操作异常，请输入图片中的验证码</html>')
      })
      await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
        code: 'BLOCKED'
      })
    })
  })

  describe('章节', () => {
    it('复用课程 enc 直连 studentcourse，不再调用 Portal 章节页', async () => {
      const chapterPageProvider = vi.fn(async () => chapterHtml('Portal 章节'))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        chapter: () => ok(chapterHtml('第一章')),
        chapterPageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const chapterRequests = harness.inputs(CHAPTER_URL)
      expect(chapterRequests).toHaveLength(1)
      const params = new URL(chapterRequests[0]?.url ?? '').searchParams
      expect(params.get('courseid')).toBe('1001')
      expect(params.get('clazzid')).toBe('2001')
      expect(params.get('enc')).toBe('course-enc')
      expect(chapterPageProvider).not.toHaveBeenCalled()
      expect(harness.inputs('/gas/clazz')).toHaveLength(0)
      expect(result.chapters?.[0]?.chapters[0]?.title).toBe('第一章')
      expect(result.chapters?.[0]?.chapters[0]?.sections[0]?.title).toBe('1.1 视频')
      expect(result.warnings).toEqual([])
    })

    it('明确的空章节页直接跳过后续兜底与警告', async () => {
      const chapterPageProvider = vi.fn(async () => chapterHtml('Portal 章节'))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        chapter: () => ok('<div>暂无章节</div>'),
        chapterPageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(chapterPageProvider).not.toHaveBeenCalled()
      expect(harness.inputs('/gas/clazz')).toHaveLength(0)
      expect(result.chapters).toEqual([])
      expect(result.warnings).toEqual([])
    })

    it('gas/clazz 403 只触发一次熔断，后续课程直接走 Portal 章节页', async () => {
      const harness = makeHarness({
        courses: COURSES,
        chapter: () => ok('<div>章节结构需要登录后查看</div>'),
        gear: () => ok('', 403),
        chapterPageProvider: async () => chapterHtml('Portal 章节'),
        exam: () => ok('<ul class="exam-list"></ul>')
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const gearRequests = harness.inputs('/gas/clazz')
      expect(gearRequests.length).toBeGreaterThanOrEqual(1)
      expect(gearRequests.length).toBeLessThan(COURSES.length)
      expect(result.chapters).toHaveLength(COURSES.length)
      expect(result.chapters?.every((entry) => entry.chapters[0]?.title === 'Portal 章节')).toBe(
        true
      )
      expect(result.warnings).toEqual([])
    })

    it('Portal 章节页回退被串行队列保护，不会并发抢占视图', async () => {
      let active = 0
      let maxActive = 0
      const harness = makeHarness({
        courses: COURSES,
        chapter: () => ok('<div>章节结构需要登录后查看</div>'),
        chapterPageProvider: async () => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await sleep(5)
          active -= 1
          return chapterHtml('Portal 章节')
        }
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(maxActive).toBe(1)
      expect(result.chapters).toHaveLength(COURSES.length)
    })

    it('WAF 9010 让流式管道立即停止，不再发起新请求', async () => {
      const harness = makeHarness({
        courses: COURSES,
        chapter: () => ok('<html>【9010】操作异常</html>')
      })
      await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
        code: 'BLOCKED'
      })
      // 熔断后不允许再派发任何新请求（已在途的兄弟分支必须先结算）。
      const requestCount = harness.requests.length
      await sleep(60)
      expect(harness.requests.length).toBe(requestCount)
      expect(harness.activeCount()).toBe(0)
    })
  })

  describe('资料', () => {
    it('根目录直连 coursedata 并并发展开子文件夹，顺序保持确定', async () => {
      let active = 0
      let maxActive = 0
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(`${folderRow('137', '课件')}${fileRow('11', '课程说明.pdf')}`),
        materialFolder: (_course, dataId) => {
          active += 1
          maxActive = Math.max(maxActive, active)
          void sleep(3).then(() => {
            active -= 1
          })
          if (dataId === '138') return ok(fileRow('12', '讲义.pdf'))
          if (dataId === '137') {
            return ok(
              `${folderRow('138', '第一章', 'chapter-enc')}${fileRow('11', '课程说明.pdf')}`
            )
          }
          if (dataId === '139') return ok(fileRow('13', '实验.doc'))
          return ok('')
        }
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const rootRequests = harness
        .inputs('/mooc2-ans/coursedata/stu-datalist')
        .filter((input) => new URL(input.url).searchParams.get('dataId') === '0')
      expect(rootRequests).toHaveLength(1)
      const params = new URL(rootRequests[0]?.url ?? '').searchParams
      expect(params.get('courseid')).toBe('1001')
      expect(params.get('clazzid')).toBe('2001')
      expect(params.get('cpi')).toBe('3001')
      expect(params.get('ut')).toBe('s')
      expect(params.get('type')).toBe('1')
      expect(params.get('dataId')).toBe('0')
      expect(params.get('enc')).toBe('course-enc')
      expect(rootRequests[0]?.referer).toBe(
        'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist'
      )
      const items = result.materials?.[0]?.items ?? []
      expect(items.map((item) => item.externalId)).toEqual([
        'material:137',
        'material:11',
        'material:138',
        'material:12'
      ])
      expect(items.find((item) => item.externalId === 'material:12')?.folderPath).toBe(
        '课件 / 第一章'
      )
      expect(maxActive).toBeLessThanOrEqual(3)
      expect(result.warnings).toEqual([])
    })

    it('明确的空资料页直接跳过 Portal 资料页', async () => {
      const materialPageProvider = vi.fn(async () => fileRow('1', '来自 Portal.pdf'))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialPageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(materialPageProvider).not.toHaveBeenCalled()
      expect(result.materials).toEqual([])
      expect(result.warnings).toEqual([])
    })

    it('根目录检测到分页时回退 Portal 资料页，避免只拿第一页', async () => {
      const paginatedRoot = `${fileRow('21', '第一页.pdf')}<div class="pagination"><a onclick="goPage(2)">2</a></div>`
      const materialPageProvider = vi.fn(
        async () => `${fileRow('21', '第一页.pdf')}${fileRow('22', '第二页.pdf')}`
      )
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(paginatedRoot),
        materialPageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(materialPageProvider).toHaveBeenCalledTimes(1)
      const items = result.materials?.[0]?.items ?? []
      expect(items.map((item) => item.externalId)).toEqual(['material:21', 'material:22'])
    })

    it('「当前页共 N 个」大于已解析条目时同样回退', async () => {
      const materialPageProvider = vi.fn(async () => fileRow('31', '唯一一页.pdf'))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(`${fileRow('31', '第一页.pdf')}<span>当前页共 6 个</span>`),
        materialPageProvider
      })
      await harness.pull(undefined, SKIP_SESSION)
      expect(materialPageProvider).toHaveBeenCalledTimes(1)
    })

    it('没有 Portal 资料页时纯 HTTP 依然可用', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(fileRow('41', '纯 HTTP.pdf'))
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(result.materials?.[0]?.items.map((item) => item.externalId)).toEqual(['material:41'])
    })

    it('子文件夹并发展开遵守 MAX_FOLDERS_PER_COURSE 与并发上限', async () => {
      const folderIds = Array.from({ length: 18 }, (_, index) => String(900 + index))
      let active = 0
      let maxActive = 0
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(folderIds.map((id) => folderRow(id, `目录${id}`)).join('')),
        materialFolder: (_course, dataId) => {
          active += 1
          maxActive = Math.max(maxActive, active)
          void sleep(2).then(() => {
            active -= 1
          })
          return ok(fileRow(`${dataId}0`, `文件${dataId}.pdf`))
        }
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const folderRequests = harness
        .inputs('/coursedata/stu-datalist')
        .filter((input) => new URL(input.url).searchParams.get('dataId') !== '0')
      expect(folderRequests).toHaveLength(15)
      expect(folderRequests.map((input) => new URL(input.url).searchParams.get('dataId'))).toEqual(
        folderIds.slice(0, 15)
      )
      expect(maxActive).toBe(3)
      expect(result.warnings.join(' ')).toContain('仅展开前 15 个子文件夹')
    })

    it('子文件夹展开遵守 MAX_FOLDER_DEPTH 且顺序确定', async () => {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(folderRow('1', 'A', 'e1')),
        materialFolder: (_course, dataId) => {
          if (dataId === '1') return ok(`${folderRow('2', 'B', 'e2')}${fileRow('21', 'a.pdf')}`)
          if (dataId === '2') return ok(`${folderRow('3', 'C', 'e3')}${fileRow('22', 'b.pdf')}`)
          if (dataId === '3') return ok(`${folderRow('4', 'D', 'e4')}${fileRow('23', 'c.pdf')}`)
          return ok(fileRow('24', 'd.pdf'))
        }
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      const items = result.materials?.[0]?.items ?? []
      expect(items.map((item) => item.externalId)).toEqual([
        'material:1',
        'material:2',
        'material:21',
        'material:3',
        'material:22',
        'material:4',
        'material:23'
      ])
      expect(items.find((item) => item.externalId === 'material:4')?.folderPath).toBe('A / B / C')
      expect(
        harness
          .inputs('/coursedata/stu-datalist')
          .filter((input) => new URL(input.url).searchParams.get('dataId') !== '0')
          .map((input) => new URL(input.url).searchParams.get('dataId'))
      ).toEqual(['1', '2', '3'])
      expect(result.warnings.join(' ')).toContain('文件夹层级超过 3 层')
    })
  })

  describe('ChaoxingPullOptions', () => {
    it('skipSessionCheck 跳过重复的 /base 登录检查', async () => {
      const skipped = makeHarness({ courses: [COURSES[0] as CourseFixture] })
      await skipped.pull(undefined, SKIP_SESSION)
      expect(skipped.inputs('i.chaoxing.com/base')).toHaveLength(0)

      const checked = makeHarness({ courses: [COURSES[0] as CourseFixture] })
      await checked.pull(undefined, { skipScheduleFetch: true })
      expect(checked.inputs('i.chaoxing.com/base').length).toBeGreaterThanOrEqual(1)
    })

    it('shouldSkipTaskDetail 不请求详情、不占用详情配额，并标记为未读', async () => {
      const items: WorkItem[] = Array.from({ length: 22 }, (_, index) => ({
        workId: String(500 + index),
        title: index === 21 ? '需要详情' : `跳过作业${index}`,
        status: index === 21 ? '未提交' : '已完成'
      }))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        workItems: items
      })
      const skipped: string[] = []
      const result = await harness.pull(undefined, {
        ...SKIP_SESSION,
        shouldSkipTaskDetail: (externalId, platformStatusKind) => {
          if (platformStatusKind === 'done') {
            skipped.push(externalId)
            return true
          }
          return false
        }
      })
      expect(harness.inputs('/mooc2/work/doHomeWork')).toHaveLength(1)
      expect(result.warnings).toEqual([])
      expect(result.tasks).toHaveLength(22)
      const skippedTask = result.tasks.find((task) => task.title === '跳过作业0')
      expect(skippedTask).toMatchObject({ detailRead: false, score: null, attachments: [] })
      expect(skippedTask?.fieldStates).toEqual({
        score: 'unread',
        fullScore: 'unread',
        teacherFeedback: 'unread',
        submittedAt: 'unread',
        deadline: 'unread',
        attachments: 'unread',
        promptSummary: 'unread'
      })
      const detailedTask = result.tasks.find((task) => task.title === '需要详情')
      expect(detailedTask?.detailRead).toBe(true)
      expect(detailedTask?.score).toBe('90')
      expect(skipped).toHaveLength(21)
    })

    it.each([
      { status: '已批阅', requested: 20 },
      { status: '未提交', requested: 50 }
    ])('$status 作业详情达到 $requested 条的配额时给出警告', async ({ status, requested }) => {
      const items: WorkItem[] = Array.from({ length: requested + 1 }, (_, index) => ({
        workId: String(700 + index),
        title: `作业${index}`,
        status
      }))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        workItems: items
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(harness.inputs('/mooc2/work/doHomeWork')).toHaveLength(requested)
      expect(result.warnings.join(' ')).toContain(`按作业状态优先读取 ${requested} 条详情`)
    })
  })

  describe('取消', () => {
    it('课程作业并发中取消会立即停止后续请求', async () => {
      const controller = new AbortController()
      const harness = makeHarness({
        courses: COURSES,
        onRequest: (input) => {
          if (input.url.includes('/mooc2/work/doHomeWork')) controller.abort()
        }
      })
      await expect(harness.pull(controller.signal, SKIP_SESSION)).rejects.toMatchObject({
        code: 'CANCELLED'
      })
      expect(harness.inputs('/coursedata')).toHaveLength(0)
    })
  })
})

/** live 实测修复：四个纯 HTTP 快路径（课程列表 / 章节签名 / 根资料 / 考试空态）。 */
describe('学习通纯 HTTP 快路径（live 实测）', () => {
  it('visit/courses/list 命中课程时完全不碰 coursePageProvider', async () => {
    const coursePageProvider = vi.fn(async () => courseListHtml([COURSES[0] as CourseFixture]))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      courseListHttp: () => ok(courseListHtml([COURSES[0] as CourseFixture])),
      coursePageProvider
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(coursePageProvider).not.toHaveBeenCalled()
    const courseListRequests = harness.inputs('/visit/courses/list')
    expect(courseListRequests).toHaveLength(1)
    const params = new URL(courseListRequests[0]?.url ?? '').searchParams
    expect(params.get('rss')).toBe('1')
    expect(params.get('start')).toBe('0')
    expect(params.get('size')).toBe('500')
    expect(params.get('catalogId')).toBe('0')
    expect(params.get('courseType')).toBe('1')
    expect(courseListRequests[0]?.referer).toBe('https://mooc2-ans.chaoxing.com/visit/interaction')
    expect(result.courses.map((course) => course.externalId)).toEqual(['1001:2001'])
  })

  it('visit/courses/list 为空或失败时无缝回退 coursePageProvider', async () => {
    for (const response of [ok('<html></html>'), ok('', 500)]) {
      const coursePageProvider = vi.fn(async () => courseListHtml([COURSES[0] as CourseFixture]))
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        courseListHttp: () => response,
        coursePageProvider
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(coursePageProvider).toHaveBeenCalledTimes(1)
      expect(result.courses.map((course) => course.externalId)).toEqual(['1001:2001'])
    }
  })

  it('visit/courses/list 返回安全验证页时直接 BLOCKED，不回退 Portal 视图', async () => {
    const coursePageProvider = vi.fn(async () => courseListHtml([COURSES[0] as CourseFixture]))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      courseListHttp: () => ok('<html><title>安全验证</title></html>'),
      coursePageProvider
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'BLOCKED' })
    expect(coursePageProvider).not.toHaveBeenCalled()
  })

  it('examlist 明确“暂无符合条件的考试”时跳过 examPageProvider', async () => {
    const examPageProvider = vi.fn(async () => '<ul class="exam-list"></ul>')
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () =>
        ok(
          '<html><head><title>考试列表</title></head><body><div class="dataTable">暂无符合条件的考试</div></body></html>'
        ),
      examPageProvider
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(examPageProvider).not.toHaveBeenCalled()
    expect(result.exams).toEqual([])
    expect(result.warnings).toEqual([])
  })

  it('裸“暂无”的考试页不当作空态，仍会回退 examPageProvider', async () => {
    const examPageProvider = vi.fn(async () => '<ul class="exam-list"></ul>')
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () => ok('<html><title>考试列表</title><div>暂无</div></html>'),
      examPageProvider
    })
    await harness.pull(undefined, SKIP_SESSION)
    expect(examPageProvider).toHaveBeenCalledTimes(1)
  })

  it('章节纯 HTTP 用小写 courseid + 课程页缓存的 t/enc/openc', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok(chapterHtml('第一章'))
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    const middleRequests = harness.inputs('/visit/stucoursemiddle')
    // stucoursemiddle 总是 302：直接要求 net_request，省一次白扔的 RTT。
    expect(middleRequests[0]?.transport).toBe('net_request')
    const chapterRequests = harness.inputs('/mooc2-ans/mycourse/studentcourse')
    expect(chapterRequests).toHaveLength(1)
    const parsed = new URL(chapterRequests[0]?.url ?? '')
    expect(parsed.searchParams.get('courseid')).toBe('1001')
    expect(parsed.searchParams.has('courseId')).toBe(false)
    expect(parsed.searchParams.get('t')).toBe('course-t')
    expect(parsed.searchParams.get('enc')).toBe('course-enc')
    expect(parsed.searchParams.get('openc')).toBe('course-openc')
    expect(chapterRequests[0]?.referer).toBe(
      'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu'
    )
    expect(result.chapters?.[0]?.chapters[0]?.title).toBe('第一章')
  })

  it('根资料走 stu-datalist?dataId=0，不再用死页面 /mooc2-ans/coursedata', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok(fileRow('41', '纯 HTTP.pdf'))
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(harness.inputs('/mooc2-ans/coursedata?')).toHaveLength(0)
    const rootRequests = harness
      .inputs('/coursedata/stu-datalist')
      .filter((input) => new URL(input.url).searchParams.get('dataId') === '0')
    expect(rootRequests).toHaveLength(1)
    expect(rootRequests[0]?.referer).toBe(
      'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist'
    )
    expect(result.materials?.[0]?.items.map((item) => item.externalId)).toEqual(['material:41'])
  })
})

describe('流式同步管道（ChaoxingPullChunk）', () => {
  it('先推 courses，再逐段推 schedule/exams/notices 与每门课的 tasks/chapters/materials', async () => {
    const chunks: Array<{ kind: string; courseExternalId?: string }> = []
    let resolved = false
    const emittedBeforeResolve: boolean[] = []
    const courses = COURSES.slice(0, 3)
    const harness = makeHarness({
      courses,
      chapter: () => ok(chapterHtml('第一章')),
      materialRoot: () => ok(fileRow('41', '课程资料.pdf')),
      // 课程 2 的课程页很慢：课程 1 的章节/资料不能等它。
      delays: (input) =>
        input.url.includes('/visit/stucoursemiddle') && input.url.includes('courseid=1002')
          ? 150
          : 1
    })
    const result = await harness.pull(undefined, {
      skipSessionCheck: true,
      onChunk: (chunk) => {
        emittedBeforeResolve.push(!resolved)
        chunks.push({
          kind: chunk.kind,
          ...('courseExternalId' in chunk ? { courseExternalId: chunk.courseExternalId } : {})
        })
      }
    })
    resolved = true

    // 课程集是第一个 chunk（后续所有 chunk 都在这之后才可能到达）。
    expect(chunks[0]?.kind).toBe('courses')
    const kinds = chunks.map((chunk) => chunk.kind)
    expect(kinds).toContain('schedule')
    expect(kinds).toContain('exams')
    expect(kinds).toContain('notices')
    for (const course of courses) {
      const externalId = `${course.courseId}:${course.clazzId}`
      expect(
        chunks.some(
          (chunk) => chunk.kind === 'course_tasks' && chunk.courseExternalId === externalId
        )
      ).toBe(true)
      expect(
        chunks.some(
          (chunk) => chunk.kind === 'course_chapters' && chunk.courseExternalId === externalId
        )
      ).toBe(true)
      expect(
        chunks.some(
          (chunk) => chunk.kind === 'course_materials' && chunk.courseExternalId === externalId
        )
      ).toBe(true)
    }
    // 课程 1 的章节不能排在课程 2 的作业之后：慢课程不阻塞其它课程。
    const courseOneChapters = chunks.findIndex(
      (chunk) => chunk.kind === 'course_chapters' && chunk.courseExternalId === '1001:2001'
    )
    const courseTwoTasks = chunks.findIndex(
      (chunk) => chunk.kind === 'course_tasks' && chunk.courseExternalId === '1002:2002'
    )
    expect(courseOneChapters).toBeGreaterThanOrEqual(0)
    expect(courseTwoTasks).toBeGreaterThanOrEqual(0)
    expect(courseOneChapters).toBeLessThan(courseTwoTasks)
    // 所有 chunk 都在 pull() resolve 之前送达。
    expect(emittedBeforeResolve.every((value) => value)).toBe(true)
    // 流式并发也不能突破全局 4 在途上限。
    expect(harness.maxActiveCount()).toBeGreaterThan(1)
    expect(harness.maxActiveCount()).toBeLessThanOrEqual(4)
    expect(harness.activeCount()).toBe(0)
    // 返回值仍然是确定性的完整结果。
    expect(result.courses).toHaveLength(3)
    expect(result.tasks.length).toBeGreaterThan(0)
    expect(result.chapters).toHaveLength(3)
    expect(result.materials).toHaveLength(3)
    expect(result.warnings).toEqual([])
  })

  it('pullCourse 也逐段推送 courses/course_tasks/course_chapters/course_materials', async () => {
    const kinds: string[] = []
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok(chapterHtml('第一章')),
      materialRoot: () => ok(fileRow('41', '课程资料.pdf'))
    })
    const result = await harness.adapter.pullCourse('1001:2001', undefined, {
      skipSessionCheck: true,
      onChunk: (chunk) => kinds.push(chunk.kind)
    })
    expect(kinds).toEqual(['courses', 'course_tasks', 'course_chapters', 'course_materials'])
    expect(result.chapters).toHaveLength(1)
    expect(result.materials).toHaveLength(1)
  })

  it('onChunk 回调抛错不会影响本轮同步', async () => {
    const harness = makeHarness({ courses: [COURSES[0] as CourseFixture] })
    const result = await harness.pull(undefined, {
      ...SKIP_SESSION,
      onChunk: () => {
        throw new Error('renderer boom')
      }
    })
    expect(result.courses).toHaveLength(1)
    expect(result.warnings).toEqual([])
  })
})

describe('请求级全局限流（FIX 1）', () => {
  it('课程 × 详情嵌套并发下，在途 HTTP 请求全局不超过 4', async () => {
    const harness = makeHarness({
      courses: COURSES,
      workItems: Array.from({ length: 8 }, (_, index) => ({
        workId: String(200 + index),
        title: `作业${index}`,
        status: '未提交'
      })),
      delays: (input) => (input.url.includes('/mooc2/work/doHomeWork') ? 4 : 1)
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(result.tasks).toHaveLength(COURSES.length * 8)
    expect(harness.maxActiveCount()).toBeGreaterThan(1)
    expect(harness.maxActiveCount()).toBeLessThanOrEqual(4)
    expect(harness.activeCount()).toBe(0)
  })

  it('Cookie 接口（gas/clazz）也共用同一个 4 请求上限', async () => {
    const harness = makeHarness({
      courses: COURSES,
      chapter: () => ok('<div>章节结构需要登录后查看</div>'),
      gear: () => ok('{}'),
      chapterPageProvider: async () => chapterHtml('Portal 章节'),
      delays: (input) => (input.url.includes('/gas/clazz') ? 5 : 2)
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(harness.inputs('/gas/clazz').length).toBeGreaterThan(0)
    expect(harness.maxActiveCount()).toBeLessThanOrEqual(4)
    expect(result.chapters?.length).toBe(COURSES.length)
  })
})

describe('致命错误熔断兄弟分支（FIX 2）', () => {
  it('章节分支 BLOCKED 时立即熔断同波课程，并在全部结算后才 reject', async () => {
    const harness = makeHarness({
      courses: COURSES,
      delays: (input) => {
        if (!input.url.includes('/mooc2-ans/mycourse/studentcourse')) return 1
        const courseId = new URL(input.url).searchParams.get('courseid')
        return courseId === '1001' ? 0 : 40
      },
      // 兄弟课程的在途请求无法被打断：必须等它们结算完才允许退出 pull。
      ignoreAbort: (input) => {
        if (!input.url.includes('/mooc2-ans/mycourse/studentcourse')) return false
        return new URL(input.url).searchParams.get('courseid') !== '1001'
      },
      chapter: (course) =>
        course.courseId === '1001'
          ? ok('<html>【9010】操作异常，请输入图片中的验证码</html>')
          : ok(chapterHtml(course.name))
    })
    const started = Date.now()
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'BLOCKED' })
    const elapsed = Date.now() - started
    // 兄弟分支仍在途时不能提前 reject。
    expect(elapsed).toBeGreaterThanOrEqual(25)
    expect(harness.activeCount()).toBe(0)
    const requestCount = harness.requests.length
    await sleep(60)
    expect(harness.requests.length).toBe(requestCount)
  })

  it('未登录分支（NOT_LOGGED_IN）中止整轮同步，不回退为局部警告', async () => {
    const harness = makeHarness({
      courses: COURSES,
      chapter: () =>
        ok(
          '<html><head><title>用户登录</title></head><body><input id="loginBtn" />用户登录</body></html>'
        )
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
      code: 'NOT_LOGGED_IN'
    })
    const requestCount = harness.requests.length
    await sleep(60)
    expect(harness.requests.length).toBe(requestCount)
  })

  it('课程页 401 视为登录失效并中止整轮同步', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      middle: () => ok('', 401)
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'EXPIRED' })
  })
})

describe('考试页安全验证（FIX 2）', () => {
  it('9010 WAF 立即抛 BLOCKED，不回退 examPageProvider', async () => {
    const examPageProvider = vi.fn(async () => '<ul class="exam-list"></ul>')
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () => ok('<html><div>【9010】操作异常，请输入图片中的验证码</div></html>'),
      examPageProvider
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'BLOCKED' })
    expect(examPageProvider).not.toHaveBeenCalled()
  })

  it('考试页跳转到登录页时抛 NOT_LOGGED_IN', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () => ok(LOGIN_PAGE_HTML)
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
      code: 'NOT_LOGGED_IN'
    })
  })

  it('课表兄弟分支被熔断时仍上报真正的 BLOCKED 原因，而不是 AbortError', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () => ok('<html>【9010】操作异常</html>'),
      delays: (input) => (input.url.startsWith(SCHEDULE_URL) ? 40 : 1)
    })
    await expect(harness.pull(undefined, { skipSessionCheck: true })).rejects.toMatchObject({
      code: 'BLOCKED'
    })
  })
})

describe('PortalSessionHttpClient 重定向白名单（FIX 3）', () => {
  beforeEach(() => {
    electronMock.state.fetchCalls = []
    electronMock.state.netRequests = []
    electronMock.state.fetchHandler = null
    electronMock.state.netHandler = null
    electronMock.state.cookieDomains = []
  })

  it('初始地址不在白名单内直接拒绝，不发起任何请求', async () => {
    const client = new PortalSessionHttpClient()
    await expect(client.request({ url: 'https://evil.example.com/x' })).rejects.toBeInstanceOf(
      PortalUrlBlockedError
    )
    expect(electronMock.state.fetchCalls).toHaveLength(0)
    expect(electronMock.state.netRequests).toHaveLength(0)
  })

  it('session_fetch 拦截非白名单重定向，不重试也不回退 net_request', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.fetchHandler = (url) => fakeFetch(302, url, 'https://evil.example.com/steal')
    await expect(client.request({ url: 'https://i.chaoxing.com/base' })).rejects.toBeInstanceOf(
      PortalUrlBlockedError
    )
    expect(electronMock.state.fetchCalls).toHaveLength(1)
    expect(electronMock.state.netRequests).toHaveLength(0)
  })

  it('session_fetch 跟随同域相对重定向并返回真实 finalUrl', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.fetchHandler = (url) =>
      url.endsWith('/base') ? fakeFetch(302, url, '/base2') : fakeFetch(200, url)
    const response = await client.request({ url: 'https://i.chaoxing.com/base' })
    expect(response.finalUrl).toBe('https://i.chaoxing.com/base2')
    expect(response.transport).toBe('session_fetch')
    expect(electronMock.state.fetchCalls.map((call) => call.url)).toEqual([
      'https://i.chaoxing.com/base',
      'https://i.chaoxing.com/base2'
    ])
    expect(electronMock.state.fetchCalls.every((call) => call.init.redirect === 'manual')).toBe(
      true
    )
  })

  it('303 切换成 GET 并丢弃请求体，307 保留 POST 与请求体', async () => {
    const client = new PortalSessionHttpClient()
    const calls: Array<{ url: string; method?: string; body?: string }> = []
    electronMock.state.fetchHandler = (url, init) => {
      calls.push({
        url,
        ...(init.method ? { method: init.method } : {}),
        ...(init.body !== undefined ? { body: init.body } : {})
      })
      if (url.endsWith('/first')) return fakeFetch(303, url, '/second')
      if (url.endsWith('/keep')) return fakeFetch(307, url, '/keep2')
      return fakeFetch(200, url)
    }
    await client.request({
      url: 'https://mooc1.chaoxing.com/first',
      method: 'POST',
      jsonBody: { a: 1 }
    })
    await client.request({
      url: 'https://mooc1.chaoxing.com/keep',
      method: 'POST',
      jsonBody: { a: 1 }
    })
    expect(calls[1]).toMatchObject({
      url: 'https://mooc1.chaoxing.com/second',
      method: 'GET'
    })
    expect(calls[1]?.body).toBeUndefined()
    expect(calls[3]).toMatchObject({
      url: 'https://mooc1.chaoxing.com/keep2',
      method: 'POST'
    })
    expect(calls[3]?.body).toBe(JSON.stringify({ a: 1 }))
  })

  it('重定向次数超过上限时报错而不是无限跟随', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.fetchHandler = (url) => fakeFetch(302, url, '/loop')
    await expect(
      client.request({ url: 'https://i.chaoxing.com/base', transport: 'session_fetch' })
    ).rejects.toThrow('重定向次数过多')
    // GET 最多重试一次：2 次尝试 × 11 跳（首跳 + 10 次跟随）后必须放弃。
    expect(electronMock.state.fetchCalls.length).toBe(22)
    expect(electronMock.state.netRequests).toHaveLength(0)
  })

  it('net_request 拦截非白名单重定向并 abort', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.netHandler = (request) => {
      request.emit('redirect', 302, 'GET', 'https://evil.example.com/steal')
    }
    await expect(
      client.request({ url: 'https://i.chaoxing.com/base', transport: 'net_request' })
    ).rejects.toBeInstanceOf(PortalUrlBlockedError)
    expect(electronMock.state.netRequests[0]?.aborted).toBe(true)
    expect(electronMock.state.netRequests[0]?.followCount).toBe(0)
  })

  it('net_request 返回真实重定向后的 finalUrl', async () => {
    const client = new PortalSessionHttpClient()
    const nextUrl = 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1'
    electronMock.state.netHandler = (request) => {
      request.emit('redirect', 302, 'GET', nextUrl)
      request.respond(200, '<html>ok</html>')
    }
    const response = await client.request({
      url: 'https://i.chaoxing.com/base',
      transport: 'net_request'
    })
    expect(response.finalUrl).toBe(nextUrl)
    expect(response.status).toBe(200)
    expect(response.body).toBe('<html>ok</html>')
    expect(electronMock.state.netRequests[0]?.followCount).toBe(1)
  })

  it('Electron 45 的 Redirect was cancelled 无缝切到 net_request（即使点名 session_fetch）', async () => {
    const client = new PortalSessionHttpClient()
    // 真实 Electron 45 行为：session.fetch + redirect:'manual' 遇到 3xx 直接抛错。
    electronMock.state.fetchHandler = () => {
      throw new TypeError('Redirect was cancelled')
    }
    const redirectUrl = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=1'
    electronMock.state.netHandler = (request) => {
      request.emit('redirect', 302, 'GET', redirectUrl)
      request.respond(200, '<html>course</html>')
    }
    const response = await client.request({
      url: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1',
      transport: 'session_fetch'
    })
    expect(response.transport).toBe('net_request')
    expect(response.status).toBe(200)
    expect(response.body).toBe('<html>course</html>')
    // net.request 逐跳跟随后的真实 finalUrl（不是原始 URL）。
    expect(response.finalUrl).toBe(redirectUrl)
    expect(electronMock.state.fetchCalls).toHaveLength(1)
    const netRequest = electronMock.state.netRequests[0]
    expect(netRequest?.followCount).toBe(1)
    expect(netRequest?.options.redirect).toBe('manual')
  })

  it('Redirect was cancelled 的 net 回退仍然逐跳校验白名单', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.fetchHandler = () => {
      throw new TypeError('Redirect was cancelled')
    }
    electronMock.state.netHandler = (request) => {
      request.emit('redirect', 302, 'GET', 'https://evil.example.com/steal')
    }
    await expect(
      client.request({
        url: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1',
        transport: 'session_fetch'
      })
    ).rejects.toBeInstanceOf(PortalUrlBlockedError)
    expect(electronMock.state.fetchCalls).toHaveLength(1)
    expect(electronMock.state.netRequests[0]?.aborted).toBe(true)
    expect(electronMock.state.netRequests[0]?.followCount).toBe(0)
  })
})

const GEAR_JSON = JSON.stringify({
  data: [
    {
      course: {
        data: [
          {
            knowledge: {
              data: [
                { id: '101', name: '第一章 导论', layer: 1, indexorder: '1', jobcount: 2 },
                { id: '102', name: '1.1 课程介绍', layer: 2, indexorder: '1.1', jobcount: 3 },
                { id: '201', name: '第二章 方法', layer: 1, indexorder: '2', jobcount: 1 }
              ]
            }
          }
        ]
      }
    }
  ]
})

const LOGIN_PAGE_HTML =
  '<html><head><title>用户登录</title></head><body><input id="loginBtn" />用户登录</body></html>'

describe('UID 绑定与会话重置（FIX 4）', () => {
  const base: ChaoxingPullOptions = { skipSessionCheck: true, skipScheduleFetch: true }

  it('verifiedUid 绑定任务点请求，resetSessionState 后不再复用旧 UID', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok('<div>章节结构需要登录后查看</div>'),
      gear: () => ok(GEAR_JSON)
    })
    await harness.pull(undefined, { ...base, verifiedUid: '88888' })
    const firstRound = harness.inputs('/job/myjobsnodesmap')
    expect(firstRound.length).toBeGreaterThan(0)
    expect(firstRound[0]?.form?.userid).toBe('88888')

    // 未显式传 verifiedUid 时沿用刚验证过的 UID。
    await harness.pull(undefined, base)
    expect(harness.inputs('/job/myjobsnodesmap')).toHaveLength(firstRound.length * 2)
    expect(harness.inputs('/job/myjobsnodesmap')[firstRound.length]?.form?.userid).toBe('88888')

    // 会话被清除：旧 UID 必须丢掉，不能再拿它去读任务点。
    harness.adapter.resetSessionState()
    await harness.pull(undefined, base)
    expect(harness.inputs('/job/myjobsnodesmap')).toHaveLength(firstRound.length * 2)

    // 显式 null 同样禁止复用旧 UID。
    await harness.pull(undefined, { ...base, verifiedUid: '99999' })
    expect(harness.inputs('/job/myjobsnodesmap')).toHaveLength(firstRound.length * 3)
    expect(harness.inputs('/job/myjobsnodesmap').at(-1)?.form?.userid).toBe('99999')
    harness.adapter.resetSessionState()
    await harness.pull(undefined, { ...base, verifiedUid: null })
    expect(harness.inputs('/job/myjobsnodesmap')).toHaveLength(firstRound.length * 3)
  })

  it('checkSession 变成未登录后清空缓存的 UID', async () => {
    let loggedOut = false
    const requests: FakeInput[] = []
    const client = {
      countCookieDomains: async () => 2,
      request: async (input: FakeInput): Promise<FakeResponse> => {
        requests.push(input)
        if (input.url.startsWith('https://i.chaoxing.com/base')) {
          return loggedOut ? ok(LOGIN_PAGE_HTML) : ok(BASE_HTML)
        }
        if (input.url.includes('/gas/clazz')) return ok(GEAR_JSON)
        if (input.url.includes('/mooc2-ans/mycourse/studentcourse')) {
          return ok('<div>章节结构需要登录后查看</div>')
        }
        return ok('{}')
      }
    }
    const adapter = new ChaoxingSessionAdapter(client as unknown as SessionHttpClient, async () =>
      courseListHtml([COURSES[0] as CourseFixture])
    )
    await adapter.pull(undefined, { ...base, verifiedUid: '88888' })
    const withUid = requests.filter((input) => input.url.includes('/job/myjobsnodesmap'))
    expect(withUid).toHaveLength(1)
    expect(withUid[0]?.form?.userid).toBe('88888')

    loggedOut = true
    const check = await adapter.checkSession()
    expect(check.authState).toBe('logged_out')

    await adapter.pull(undefined, base)
    expect(requests.filter((input) => input.url.includes('/job/myjobsnodesmap'))).toHaveLength(1)
  })
})

describe('资料不完整时不得覆盖本地（FIX 5）', () => {
  const paginatedRoot = `${fileRow('21', '第一页.pdf')}<div class="pagination"><a onclick="goPage(2)">2</a></div>`

  it('根目录分页且没有 Portal 资料页时保留本地资料，不返回截断的首页', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok(paginatedRoot)
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(result.materials).toEqual([])
    expect(result.warnings.join(' ')).toContain('根目录存在分页且无法读取后续页')
    expect(result.warnings.join(' ')).toContain('已保留本地已有资料')
  })

  it('根目录分页但 Portal 资料页读取失败时保留本地资料', async () => {
    for (const value of [null, '', '<div>加载中</div>']) {
      const harness = makeHarness({
        courses: [COURSES[0] as CourseFixture],
        materialRoot: () => ok(paginatedRoot),
        materialPageProvider: async () => value
      })
      const result = await harness.pull(undefined, SKIP_SESSION)
      expect(result.materials).toEqual([])
      expect(result.warnings.join(' ')).toContain('根目录存在分页，但完整页码读取失败')
    }
  })

  it('Portal 资料页返回截断标记时保留本地资料', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok(paginatedRoot),
      materialPageProvider: async () =>
        `${fileRow('21', '第一页.pdf')}${fileRow('22', '第二页.pdf')}<div data-studynext-materials-truncated="1"></div>`
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(result.materials).toEqual([])
    expect(result.warnings.join(' ')).toContain('资料页数超过单次读取上限')
  })

  it('子文件夹失败时保留父级资料并标记 incomplete', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () =>
        ok(`${folderRow('137', '课件', 'folder-enc')}${fileRow('11', '课程说明.pdf')}`),
      materialFolder: () => ok('', 403)
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    const group = result.materials?.[0]
    expect(group?.items.map((item) => item.externalId)).toEqual(['material:137', 'material:11'])
    expect(group?.incomplete).toBe(true)
    expect(result.warnings.join(' ')).toContain('子文件夹「课件」读取失败')
  })

  it('全部子文件夹成功时不标记 incomplete', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok(folderRow('137', '课件', 'folder-enc')),
      materialFolder: (_course, dataId) =>
        dataId === '137' ? ok(fileRow('12', '讲义.pdf')) : ok('')
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(result.materials?.[0]?.items.map((item) => item.externalId)).toEqual([
      'material:137',
      'material:12'
    ])
    expect(result.materials?.[0]?.incomplete).toBeUndefined()
  })
})

describe('空页面判定与通知失败（FIX 7）', () => {
  it('裸“暂无”不被当成空章节页，会继续尝试 Portal 章节页', async () => {
    const chapterPageProvider = vi.fn(async () => chapterHtml('Portal 章节'))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok('<div>暂无</div>'),
      chapterPageProvider
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(chapterPageProvider).toHaveBeenCalledTimes(1)
    expect(result.chapters?.[0]?.chapters[0]?.title).toBe('Portal 章节')
  })

  it('明确的空章节文案仍然直接跳过兜底', async () => {
    const chapterPageProvider = vi.fn(async () => chapterHtml('Portal 章节'))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok('<div>暂无章节</div>'),
      chapterPageProvider
    })
    await harness.pull(undefined, SKIP_SESSION)
    expect(chapterPageProvider).not.toHaveBeenCalled()
  })

  it('裸“暂无”不被当成空资料页，会继续尝试 Portal 资料页', async () => {
    const materialPageProvider = vi.fn(async () => fileRow('51', '来自 Portal.pdf'))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok('<div>暂无</div>'),
      materialPageProvider
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(materialPageProvider).toHaveBeenCalledTimes(1)
    expect(result.materials?.[0]?.items.map((item) => item.externalId)).toEqual(['material:51'])
  })

  it('安全验证页里的“暂无资料”不会当成空页面，而是致命 BLOCKED', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ok('<html><title>安全验证</title><div>暂无资料</div></html>')
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'BLOCKED' })
  })

  it('章节页返回登录页时抛 NOT_LOGGED_IN，不会当成空章节', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      chapter: () => ok(LOGIN_PAGE_HTML)
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
      code: 'NOT_LOGGED_IN'
    })
  })

  it('根资料 dataId=0 返回 401/403 时抛 EXPIRED 触发整轮止损，不降级回退', async () => {
    const materialPageProvider = vi.fn(async () => fileRow('51', '不应回退.pdf'))
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      materialRoot: () => ({
        status: 403,
        finalUrl: 'https://mooc2-ans.chaoxing.com/mooc2-ans/coursedata/stu-datalist?dataId=0',
        body: '<html>403</html>',
        transport: 'session_fetch'
      }),
      materialPageProvider
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({ code: 'EXPIRED' })
    expect(materialPageProvider).not.toHaveBeenCalled()
  })

  it('外部取消优先于内部熔断：某分支先触发 BLOCKED 后用户取消，仍返回 CANCELLED', async () => {
    const controller = new AbortController()
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      notice: () => ok('<html><title>安全验证</title><div>【9010】</div></html>'),
      exam: () => ok('<html><body>shell</body></html>'),
      // 模拟兄弟分支正在结算（例如 Portal 视图尚未返回）期间用户主动点击取消。
      examPageProvider: async () => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        controller.abort()
        return '<html><title>考试列表</title><div>暂无符合条件的考试</div></html>'
      }
    })
    await expect(harness.pull(controller.signal, SKIP_SESSION)).rejects.toMatchObject({
      code: 'CANCELLED'
    })
  })

  it('Portal 考试回退返回无法识别的 HTML 时记录告警而不是静默当作 0 场考试', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      exam: () => ok('<html><body>unexpected shell</body></html>'),
      examPageProvider: async () => '<html><body>broken layout</body></html>'
    })
    const result = await harness.pull(undefined, SKIP_SESSION)
    expect(result.exams).toEqual([])
    expect(result.warnings.some((w) => w.includes('考试：'))).toBe(true)
  })

  it('net_request 重定向目标 URL 非法时在回调内捕获并安全中止请求', async () => {
    const client = new PortalSessionHttpClient()
    electronMock.state.netHandler = (request) => {
      request.emit('redirect', 302, 'GET', 'http://[invalid-host')
    }
    await expect(
      client.request({ url: 'https://i.chaoxing.com/base', transport: 'net_request' })
    ).rejects.toBeInstanceOf(PortalUrlBlockedError)
    expect(electronMock.state.netRequests[0]?.aborted).toBe(true)
    expect(electronMock.state.netRequests[0]?.followCount).toBe(0)
  })
})

describe('安全验证页识别与 challengeUrl 解析', () => {
  it('识别常见安全验证页、重定向与极简脚本', () => {
    const cases = [
      '<html>antispiderShowVerify</html>',
      '<form action="/antispiderShowVerify.ac"></form>',
      '<html><script>location.href="/antispiderShowVerify.ac";</script></html>',
      '<html>【9010】</html>',
      '<html>操作异常，请输入图片中的验证码</html>',
      '<html><head><title>安全验证</title></head></html>',
      '<html><div id="antispiderBox"></div></html>',
      '<html><script>window.open("/antispiderShowVerify.ac")</script></html>'
    ]
    for (const body of cases) expect(isBlockedBody(body)).toBe(true)
  })

  it('完整业务页面内联脚本被动引用 antispiderShowVerify 不误报', () => {
    const normal = `<html><body>
      <input name="workEnc" value="x">
      <iframe id="frame_content"></iframe>
      <div data-workid="12" class="chapter_item"></div>
      <script>if (html.indexOf('antispiderShowVerify') >= 0) { console.log('guard') }</script>
    </body></html>`
    expect(isBlockedBody(normal)).toBe(false)
  })

  it('业务页面脚本执行跳转时仍识别为安全验证', () => {
    const redirect = `<html><body><div class="course-list"></div>
      <script>location.href = '/antispiderShowVerify.ac';</script></body></html>`
    expect(isBlockedBody(redirect)).toBe(true)
  })

  it('isBlockedResponse 同时检查 finalUrl 与 body', () => {
    expect(
      isBlockedResponse({
        finalUrl: 'https://mooc1.chaoxing.com/antispiderShowVerify.ac',
        body: '<html></html>'
      })
    ).toBe(true)
    expect(isBlockedResponse({ finalUrl: 'https://mooc1.chaoxing.com/x', body: '【9010】' })).toBe(
      true
    )
    expect(
      isBlockedResponse({ finalUrl: 'https://mooc1.chaoxing.com/x', body: '<div>ok</div>' })
    ).toBe(false)
  })

  it('resolveBlockedChallengeUrl 优先 finalUrl，其次显式路径，最后回退可浏览页面', () => {
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://mooc1.chaoxing.com/antispiderShowVerify.ac?x=1',
          body: '<html></html>'
        },
        'https://i.chaoxing.com/base'
      )
    ).toBe('https://mooc1.chaoxing.com/antispiderShowVerify.ac?x=1')
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://mooc1.chaoxing.com/mooc2/work/list',
          body: '<form action="/antispiderShowVerify.ac"></form>'
        },
        'https://i.chaoxing.com/base'
      )
    ).toBe('https://mooc1.chaoxing.com/antispiderShowVerify.ac')
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://notice.chaoxing.com/pc/notice/getNoticeList',
          body: '<html>【9010】</html>'
        },
        'https://notice.chaoxing.com/pc/notice/myNotice'
      )
    ).toBe('https://notice.chaoxing.com/pc/notice/myNotice')
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://kb.chaoxing.com/pc/curriculum/getMyLessons',
          body: '<html>【9010】</html>'
        },
        SCHEDULE_REFERER
      )
    ).toBe(SCHEDULE_REFERER)
  })

  it('resolveBlockedChallengeUrl 拒绝非学习通域名、凭据与 javascript 链接', () => {
    const fallback = 'https://mooc1.chaoxing.com/visit/interaction'
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://mooc1.chaoxing.com/mooc2/work/list',
          body: '<a href="https://evil.example.com/antispiderShowVerify.ac">go</a>'
        },
        fallback
      )
    ).toBe(fallback)
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://mooc1.chaoxing.com/mooc2/work/list',
          body: '<a href="https://user:pass@mooc1.chaoxing.com/antispiderShowVerify.ac">go</a>'
        },
        fallback
      )
    ).toBe(fallback)
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://mooc1.chaoxing.com/mooc2/work/list',
          body: '<script>location.href = "javascript:alert(1)//antispiderShowVerify"</script>'
        },
        fallback
      )
    ).toBe(fallback)
    expect(
      resolveBlockedChallengeUrl(
        {
          finalUrl: 'https://evil.example.com/antispiderShowVerify',
          body: 'antispiderShowVerify'
        },
        'https://evil.example.com/fallback'
      )
    ).toBeNull()
  })

  it('课表 POST 接口被安全验证拦截时 challengeUrl 落到可浏览课表页', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      schedule: () => ok('<html>【9010】操作异常</html>'),
      exam: () =>
        ok(
          '<html><head><title>考试列表</title></head><body><div class="dataTable">暂无符合条件的考试</div></body></html>'
        )
    })
    await expect(harness.pull(undefined, { skipSessionCheck: true })).rejects.toMatchObject({
      code: 'BLOCKED',
      challengeUrl: SCHEDULE_REFERER
    })
  })

  it('通知 POST 接口被安全验证拦截时 challengeUrl 落到可浏览通知页', async () => {
    const harness = makeHarness({
      courses: [COURSES[0] as CourseFixture],
      notice: () => ok('<html>【9010】操作异常</html>'),
      exam: () =>
        ok(
          '<html><head><title>考试列表</title></head><body><div class="dataTable">暂无符合条件的考试</div></body></html>'
        )
    })
    await expect(harness.pull(undefined, SKIP_SESSION)).rejects.toMatchObject({
      code: 'BLOCKED',
      challengeUrl: 'https://notice.chaoxing.com/pc/notice/myNotice'
    })
  })
})
