import type { SyncProgressEvent } from '@shared/types'
import { abortableDelay } from '../concurrency'
import type { ChaoxingCookieApiClient } from '../cookie-api'
import type {
  SessionHttpClient,
  SessionHttpRequest,
  SessionHttpResponse,
  SessionTransport
} from '../session-client'
import { cancelledError, describeError, isCancellation, isFatal, isFatalShape } from './helpers'
import type { ChaoxingPullChunk, PullContext, RunState } from './types'

/** Shared operations and page providers used by the adapter's domain functions. */
export interface AdapterRuntime {
  readonly client: SessionHttpClient
  readonly cookieApi: ChaoxingCookieApiClient
  get(
    ctx: PullContext,
    url: string,
    referer?: string,
    transport?: SessionTransport
  ): Promise<SessionHttpResponse>
  requestLimited(ctx: PullContext, input: SessionHttpRequest): Promise<SessionHttpResponse>
  runOnPortal<T>(ctx: PullContext, task: () => Promise<T>): Promise<T>
  abortableGap(ms: number, ctx: PullContext): Promise<void>
  settleConcurrent<T>(tasks: ReadonlyArray<() => Promise<T>>, ctx: PullContext): Promise<T[]>
  emit(event: SyncProgressEvent): void
  emitChunk(ctx: PullContext, chunk: ChaoxingPullChunk): void
  isCancellation(error: unknown, ctx?: PullContext): boolean
  isFatal(error: unknown, ctx?: PullContext): boolean
  abortOnFatal(ctx: PullContext, error: unknown): void
  readonly coursePageProvider?: ((signal?: AbortSignal) => Promise<string | null>) | undefined
  readonly scheduleProvider?: ((signal?: AbortSignal) => Promise<string | null>) | undefined
  readonly examPageProvider?: ((signal?: AbortSignal) => Promise<string | null>) | undefined
  readonly chapterPageProvider?:
    | ((courseUrl: string, signal?: AbortSignal) => Promise<string | null>)
    | undefined
  readonly noticePageProvider?: ((signal?: AbortSignal) => Promise<string | null>) | undefined
  readonly materialPageProvider?:
    | ((courseUrl: string, signal?: AbortSignal) => Promise<string | null>)
    | undefined
}

/** 致命错误立即熔断本轮所有兄弟分支（只 abort 本次运行的控制器）。 */
export function abortOnFatal(ctx: PullContext, error: unknown): void {
  if (!isFatal(error, ctx)) return
  // 先记下根因再 abort：兄弟分支被取消后只会抛 AbortError，
  // 结算时不能用它们掩盖 BLOCKED/NOT_LOGGED_IN/EXPIRED。
  if (isFatalShape(error) && ctx.fatalLatch.value === null) ctx.fatalLatch.value = error
  ctx.controller.abort()
}

/** 用户主动取消优先，其次是本轮记录的致命根因。 */
export function rethrowRunError(run: RunState, ctx: PullContext | null, error: unknown): never {
  if (run.externalSignal?.aborted) throw cancelledError()
  if (run.controller.signal.aborted && isCancellation(error)) {
    if (ctx !== null && ctx.fatalLatch.value !== null) throw ctx.fatalLatch.value
    throw cancelledError()
  }
  throw error
}

/**
 * 推送流式分段。取消后不再推送（避免渲染层拿到半包数据）；
 * 回调自身的异常一律吞掉，不允许把 UI 问题升级成同步失败。
 */
export function emitChunk(ctx: PullContext, chunk: ChaoxingPullChunk): void {
  if (ctx.signal.aborted) return
  try {
    ctx.onChunk?.(chunk)
  } catch {
    // 回调失败不能影响本轮同步。
  }
}

/** 所有 HTTP 调用都必须经过这里：同一轮同步的在途请求数永不超过 4。 */
export function requestLimited(
  client: SessionHttpClient,
  ctx: PullContext,
  input: SessionHttpRequest
): Promise<SessionHttpResponse> {
  return ctx.requestLimiter.run(
    () => client.request({ ...input, signal: ctx.signal }),
    ctx.signal,
    cancelledError
  )
}

/** 需要独占 Portal 视图的回退调用统一走这条串行通道。 */
export function runOnPortal<T>(ctx: PullContext, task: () => Promise<T>): Promise<T> {
  return ctx.portalQueue.run(task, ctx.signal, cancelledError)
}

export async function abortableGap(ms: number, ctx: PullContext): Promise<void> {
  await abortableDelay(ms, ctx.signal, cancelledError)
}

/**
 * 并发分支结算：任一分支抛出致命错误时立即 abort 其余分支，
 * 并等所有分支（包括在跑的 Portal 回退）完全结算后才抛出第一个错误。
 * 这样 pull 不会在还有请求 / Portal 操作在途时就释放导航锁。
 */
export async function settleConcurrent<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  ctx: PullContext
): Promise<T[]> {
  if (tasks.length === 0) return []
  const settled = await Promise.allSettled(
    tasks.map(async (task) => {
      try {
        return await task()
      } catch (error) {
        abortOnFatal(ctx, error)
        throw error
      }
    })
  )
  const values: T[] = []
  let failure: unknown = null
  let failed = false
  let fatalFailure: unknown = null
  let fatalFailed = false
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      values.push(result.value)
      continue
    }
    if (!failed) {
      failed = true
      failure = result.reason
    }
    // 熔断后兄弟分支往往抛 AbortError；真正的根因（BLOCKED 等）必须优先上报。
    if (!fatalFailed && isFatalShape(result.reason)) {
      fatalFailed = true
      fatalFailure = result.reason
    }
  }
  // 用户取消优先；否则原样上抛致命错误（BLOCKED/NOT_LOGGED_IN/EXPIRED），
  // 不能因为内部已经 abort 就把它伪装成取消。
  if (ctx.externalSignal?.aborted === true) throw cancelledError()
  // 本轮已经出现过致命错误（可能是其它嵌套分支先熔断的）：根因优先。
  if (ctx.fatalLatch.value !== null) throw ctx.fatalLatch.value
  if (fatalFailed) throw fatalFailure
  if (failed) throw failure
  if (ctx.signal.aborted) throw cancelledError()
  return values
}

/**
 * 结算单门课的一个阶段：非致命失败只转成一条警告，致命错误原样上抛；
 * 有结果时先 emit 流式分段再返回。
 */
export async function collectCourseValue<T>(
  ctx: PullContext,
  warnings: string[],
  run: () => Promise<T | null>,
  emit: (value: T) => void,
  label: string
): Promise<T | null> {
  let value: T | null = null
  try {
    value = await run()
  } catch (error) {
    if (isFatal(error, ctx)) throw error
    warnings.push(`${label}：${describeError(error)}`)
  }
  if (value !== null) emit(value)
  return value
}
