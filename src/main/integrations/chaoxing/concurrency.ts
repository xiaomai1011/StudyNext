/**
 * 学习通只读同步的并发原语。
 *
 * 设计目标：
 * - 所有等待都必须可被 AbortSignal 立即打断，避免取消后仍继续请求平台；
 * - 并发度保守（默认由调用方控制，最多 3~4），不给平台制造突发流量；
 * - 任一分支出现致命错误（安全验证 / 登录失效 / 取消）时立即停止派发新任务；
 * - 不泄漏定时器与事件监听器，不产生未处理的 Promise rejection。
 */

export interface SerialQueue {
  /**
   * 串行执行任务。队列内部吞掉上一个任务的失败，因此单个任务报错不会污染后续任务。
   */
  run<T>(
    task: () => Promise<T>,
    signal?: AbortSignal | null,
    onAbortError?: () => Error
  ): Promise<T>
}

export interface MapWithConcurrencyOptions {
  signal?: AbortSignal | null
  onAbortError?: () => Error
  /**
   * 任意 worker 抛出错误时立刻回调（在 worker 内部、派发停止之前）。
   * 上层用它第一时间 abort 同一轮的其它分支，同时仍由 `mapWithConcurrency`
   * 等所有已派发 worker 结算后再 reject，避免提前释放 Portal 视图。
   */
  onError?: (error: unknown) => void
}

export interface ConcurrencyLimiter {
  /** 实际生效的最大并发数（已夹紧到 >= 1）。 */
  readonly limit: number
  /** 当前持有槽位的任务数。 */
  readonly active: number
  /** 当前在队列中等待槽位的任务数。 */
  readonly queued: number
  /**
   * 获取一个槽位后执行任务。并发上限对整轮同步全局生效。
   *
   * 排队期间取消会立刻从等待队列里移除自己、清理 abort 监听并以
   * `onAbortError()` / AbortError reject（不占槽位、不泄漏、不产生死锁）；
   * 真正启动前还会再检查一次取消，取消后绝不再发请求。
   */
  run<T>(
    task: () => Promise<T>,
    signal?: AbortSignal | null,
    onAbortError?: () => Error
  ): Promise<T>
}

interface LimiterWaiter {
  grant: () => void
}

/**
 * 请求级全局并发限流器。
 *
 * 只有“叶子 HTTP 请求”会占用槽位，外层课程/详情/子目录并发不占槽位，
 * 因此嵌套并发永远不会互相等待槽位而死锁，同时在途请求数全局不超过上限。
 * 槽位释放严格走 FIFO 唤醒，取消只影响排队中的任务。
 */
export function createConcurrencyLimiter(maxConcurrent: number): ConcurrencyLimiter {
  const requested = Number.isFinite(maxConcurrent) ? Math.floor(maxConcurrent) : 1
  const limit = Math.max(1, requested)
  const waiters: LimiterWaiter[] = []
  let active = 0

  const pump = (): void => {
    while (active < limit && waiters.length > 0) {
      const next = waiters.shift()
      if (!next) return
      next.grant()
    }
  }

  const run = <T>(
    task: () => Promise<T>,
    signal?: AbortSignal | null,
    onAbortError?: () => Error
  ): Promise<T> => {
    const makeAbortError = (): Error => (onAbortError ? onAbortError() : createAbortError())
    if (signal?.aborted) return Promise.reject(makeAbortError())
    return new Promise<T>((resolve, reject) => {
      let started = false
      const runTask = (): void => {
        active += 1
        void (async () => {
          try {
            const value = await task()
            resolve(value)
          } catch (error) {
            reject(error)
          } finally {
            active = Math.max(0, active - 1)
            pump()
          }
        })()
      }
      const onAbort = (): void => {
        if (started) return
        const index = waiters.indexOf(waiter)
        if (index >= 0) waiters.splice(index, 1)
        signal?.removeEventListener('abort', onAbort)
        reject(makeAbortError())
      }
      const waiter: LimiterWaiter = {
        grant: () => {
          if (started) return
          started = true
          signal?.removeEventListener('abort', onAbort)
          // 启动前再检查一次：排队期间被取消的任务绝不占用槽位、绝不发请求。
          if (signal?.aborted) {
            reject(makeAbortError())
            return
          }
          runTask()
        }
      }
      if (active < limit && waiters.length === 0) {
        waiter.grant()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      waiters.push(waiter)
    })
  }

  return {
    limit,
    get active(): number {
      return active
    },
    get queued(): number {
      return waiters.length
    },
    run
  }
}

export function createAbortError(message = '操作已取消'): Error {
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

/**
 * 可取消的延时。已取消时立即 reject；`ms <= 0` 时（先做取消检查）立即 resolve。
 * 两条路径都会清理 timeout 与 abort 监听，避免长同步里堆积定时器。
 */
export function abortableDelay(
  ms: number,
  signal?: AbortSignal | null,
  onAbortError?: () => Error
): Promise<void> {
  const makeAbortError = (): Error => (onAbortError ? onAbortError() : createAbortError())
  if (signal?.aborted) return Promise.reject(makeAbortError())
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', onAbort)
    }
    const settle = (action: () => void): void => {
      if (settled) return
      settled = true
      cleanup()
      action()
    }
    const onAbort = (): void => settle(() => reject(makeAbortError()))
    timer = setTimeout(() => settle(resolve), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 单通道串行队列：把需要独占 Portal WebContentsView 的回退调用排成一条队，
 * 保证并发快路径不会同时操作同一个视图。
 */
export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    run<T>(
      task: () => Promise<T>,
      signal?: AbortSignal | null,
      onAbortError?: () => Error
    ): Promise<T> {
      const makeAbortError = (): Error => (onAbortError ? onAbortError() : createAbortError())
      // 等待前与真正执行前各检查一次，取消后不再把任务塞进队列头部。
      if (signal?.aborted) return Promise.reject(makeAbortError())
      const execute = async (): Promise<T> => {
        if (signal?.aborted) throw makeAbortError()
        return task()
      }
      const result = tail.then(execute)
      // 队列尾永远处于 resolved 状态，单个任务失败不会阻塞后续任务。
      tail = result.then(
        () => undefined,
        () => undefined
      )
      return result
    }
  }
}

/**
 * 有界并发 map：输出顺序与输入顺序一致，任意时刻并发 worker 数不超过上限。
 * 一旦 signal 取消或任一 worker 失败，立即停止派发新条目；等已派发的 worker
 * 全部结算后再以第一个错误 reject（不会留下未处理的 rejection）。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  options?: MapWithConcurrencyOptions
): Promise<R[]> {
  const count = items.length
  if (count === 0) return []
  const requested = Number.isFinite(concurrency) ? Math.floor(concurrency) : 1
  const limit = Math.max(1, Math.min(requested >= 1 ? requested : 1, count))
  const signal = options?.signal ?? null
  const makeAbortError = (): Error =>
    options?.onAbortError ? options.onAbortError() : createAbortError()
  const results = new Array<R>(count)
  let nextIndex = 0
  let failed = false
  let firstError: unknown = null

  const runWorker = async (): Promise<void> => {
    for (;;) {
      if (failed) return
      if (signal?.aborted) {
        failed = true
        firstError = makeAbortError()
        return
      }
      if (nextIndex >= count) return
      const index = nextIndex
      nextIndex += 1
      try {
        results[index] = await worker(items[index] as T, index)
      } catch (error) {
        if (!failed) {
          failed = true
          firstError = error
          // 先记录首个错误再通知上层：上层可以安全地 abort 其余分支，
          // 而这里仍然会等所有已派发 worker 结算后才 reject。
          try {
            options?.onError?.(error)
          } catch {
            // 通知回调自身的失败不能影响错误传播。
          }
        }
        return
      }
    }
  }

  const runners: Array<Promise<void>> = []
  for (let slot = 0; slot < limit; slot += 1) runners.push(runWorker())
  // 等所有已派发的 worker 完全结算，绝不留下仍在跑的请求。
  await Promise.all(runners)

  // 首个错误优先：它可能是 BLOCKED/NOT_LOGGED_IN 这类必须原样上报的致命错误，
  // 不能被同时发生的取消错误覆盖成 CANCELLED。
  if (failed) throw firstError
  if (signal?.aborted) throw makeAbortError()
  return results
}
