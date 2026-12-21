import type { SyncProgressEvent } from '@shared/types'
import {
  detectLoginState,
  parseProfile,
  type ChaoxingExamRecord,
  type ChaoxingNoticeRecord
} from './parsers'
import {
  PortalSessionHttpClient,
  type SessionHttpClient,
  type SessionHttpResponse,
  type SessionTransport
} from './session-client'
import type { ChaoxingSchedule } from './schedule'
import { createConcurrencyLimiter, createSerialQueue, mapWithConcurrency } from './concurrency'
import {
  ChaoxingCookieApiClient,
  type AnanasPdfStatus,
  type CourseScoreOverview
} from './cookie-api'
import { collectCourseChapters, collectCourseMaterials } from './adapter/chapters-materials'
import { fetchCourseTasks, fetchTaskDetail, loadCourses } from './adapter/courses-tasks'
import {
  fetchCourseScoreOverview,
  fetchExams,
  fetchNotices,
  fetchPdfPreview,
  fetchSchedule
} from './adapter/schedule-extras'
import {
  cancelledError,
  collectCourseResults,
  createLimitedClient,
  createRunState,
  describeError,
  isBlockedResponse,
  isCancellation,
  isFatal,
  resolveBlockedChallengeUrl,
  sessionsForCourse,
  throwIfCancelled,
  toCookieTransport,
  validateHtmlResponse
} from './adapter/helpers'
import {
  abortableGap,
  abortOnFatal,
  collectCourseValue,
  emitChunk,
  requestLimited,
  rethrowRunError,
  runOnPortal,
  settleConcurrent,
  type AdapterRuntime
} from './adapter/runtime'
import {
  BASE_URL,
  COURSE_CONCURRENCY,
  ChaoxingAccessError,
  DETAIL_GAP_MS,
  MAX_CONCURRENT_REQUESTS,
  MAX_COURSES,
  REQUEST_GAP_MS,
  type ChaoxingCheckResult,
  type ChaoxingCourseChapters,
  type ChaoxingMaterialsGroup,
  type ChaoxingPullOptions,
  type ChaoxingPullResult,
  type CoursePageTokens,
  type CoursePipelineResult,
  type CourseStageResult,
  type PullContext,
  type RunState,
  type TaskDetailResult
} from './adapter/types'

export {
  CHAOXING_UNKNOWN_DUE_AT,
  MAX_FOLDER_DEPTH,
  MAX_FOLDERS_PER_COURSE,
  ChaoxingAccessError
} from './adapter/types'
export type {
  ChaoxingAccessCode,
  ChaoxingAdapterLike,
  ChaoxingCheckResult,
  ChaoxingCourseBundle,
  ChaoxingCourseChapters,
  ChaoxingMaterialsGroup,
  ChaoxingPullChunk,
  ChaoxingPullOptions,
  ChaoxingPullResult,
  ChaoxingTaskRecord
} from './adapter/types'

export class ChaoxingSessionAdapter {
  private readonly runtime: AdapterRuntime
  private lastKnownUid: string | null = null

  constructor(
    private readonly client: SessionHttpClient = new PortalSessionHttpClient(),
    private readonly coursePageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly scheduleProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly examPageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly chapterPageProvider?: (
      courseUrl: string,
      signal?: AbortSignal
    ) => Promise<string | null>,
    private readonly noticePageProvider?: (signal?: AbortSignal) => Promise<string | null>,
    private readonly materialPageProvider?: (
      courseUrl: string,
      signal?: AbortSignal
    ) => Promise<string | null>
  ) {
    this.runtime = {
      client: this.client,
      cookieApi: new ChaoxingCookieApiClient(toCookieTransport(this.client), {
        requestGapMs: REQUEST_GAP_MS
      }),
      get: (ctx, url, referer, transport) => this.get(ctx, url, referer, transport),
      requestLimited: (ctx, input) => requestLimited(this.client, ctx, input),
      runOnPortal,
      abortableGap,
      settleConcurrent,
      emit: (event) => this.onProgress?.(event),
      emitChunk,
      isCancellation,
      isFatal,
      abortOnFatal,
      // Invoke each provider with the adapter as its receiver.
      coursePageProvider: coursePageProvider && ((signal) => this.coursePageProvider!(signal)),
      scheduleProvider: scheduleProvider && ((signal) => this.scheduleProvider!(signal)),
      examPageProvider: examPageProvider && ((signal) => this.examPageProvider!(signal)),
      chapterPageProvider:
        chapterPageProvider && ((url, signal) => this.chapterPageProvider!(url, signal)),
      noticePageProvider: noticePageProvider && ((signal) => this.noticePageProvider!(signal)),
      materialPageProvider:
        materialPageProvider && ((url, signal) => this.materialPageProvider!(url, signal))
    }
  }

  onProgress?: (event: SyncProgressEvent) => void

  /**
   * 兼容旧调用方；取消必须通过操作级 AbortSignal 绑定到当前请求，
   * 不能在适配器实例上保留会影响下一次同步的全局标记。
   */
  cancel(): void {}

  /**
   * 会话被清除/切换后丢掉缓存的 UID，避免下一轮“跳过登录检查”时
   * 用上一个账号的 UID 去读任务点（越权读他人进度）。
   */
  resetSessionState(): void {
    this.lastKnownUid = null
  }

  private createPullContext(
    run: RunState,
    options: ChaoxingPullOptions | undefined,
    uid: string | null
  ): PullContext {
    const signal = run.controller.signal
    const requestLimiter = createConcurrencyLimiter(MAX_CONCURRENT_REQUESTS)
    const limitedClient = createLimitedClient(this.client, requestLimiter, signal)
    return {
      portalQueue: createSerialQueue(),
      controller: run.controller,
      signal,
      externalSignal: run.externalSignal,
      requestLimiter,
      cookieApi: new ChaoxingCookieApiClient(toCookieTransport(limitedClient), {
        requestGapMs: REQUEST_GAP_MS
      }),
      uid,
      coursePageTokens: new Map<string, CoursePageTokens>(),
      fatalLatch: { value: null },
      onChunk: options?.onChunk,
      chapterGearRejected: { value: false },
      shouldSkipTaskDetail: options?.shouldSkipTaskDetail,
      dispose: run.dispose
    }
  }

  async checkSession(signal?: AbortSignal): Promise<ChaoxingCheckResult> {
    const cookieDomainCount = await this.client.countCookieDomains().catch(() => 0)
    const attempts: SessionTransport[] = ['session_fetch', 'net_request']
    let lastError: unknown = null
    for (const transport of attempts) {
      throwIfCancelled(signal)
      try {
        const response = await this.client.request({
          url: BASE_URL,
          transport,
          ...(signal ? { signal } : {})
        })
        if (isBlockedResponse(response)) {
          throw new ChaoxingAccessError(
            'BLOCKED',
            '学习通返回安全验证页，请本人在 Portal 完成验证',
            resolveBlockedChallengeUrl(response, BASE_URL)
          )
        }
        const probe = detectLoginState(response.finalUrl, response.body)
        const profile = parseProfile(response.body)
        // 成/败都要重写：账号切换或登录失效后不得保留上一个 UID。
        this.lastKnownUid = probe.state === 'authenticated' ? (profile.uid ?? null) : null
        return {
          authState: probe.state,
          message: probe.reason,
          profile,
          httpStatus: response.status,
          transport: response.transport,
          cookieDomainCount
        }
      } catch (error) {
        if (error instanceof ChaoxingAccessError) throw error
        if (signal?.aborted) throw cancelledError()
        lastError = error
      }
    }
    throw new ChaoxingAccessError(
      'NETWORK',
      lastError instanceof Error ? lastError.message : '无法连接学习通'
    )
  }

  /**
   * 解析本次运行的身份：要么来自本轮真实登录检查，要么来自调用方刚验证过的结果。
   *
   * `verifiedUid === undefined` 时沿用上一次成功检查缓存的 UID；
   * 显式传 `null` 则明确本轮无 UID，绝不复用旧值。
   */
  private async resolveRunUid(
    run: RunState,
    options?: ChaoxingPullOptions
  ): Promise<string | null> {
    const signal = run.controller.signal
    if (options?.skipSessionCheck === true) {
      throwIfCancelled(signal)
      if (options.verifiedUid !== undefined) {
        this.lastKnownUid = options.verifiedUid
        return options.verifiedUid
      }
      return this.lastKnownUid
    }
    const check = await this.checkSession(signal)
    throwIfCancelled(signal)
    if (check.authState === 'logged_out') {
      throw new ChaoxingAccessError('NOT_LOGGED_IN', '尚未在 Portal 登录学习通')
    }
    if (check.authState !== 'authenticated') {
      throw new ChaoxingAccessError('UNEXPECTED', '无法确认学习通登录状态，请先打开 Portal 检查')
    }
    return check.profile.uid ?? null
  }

  async pull(signal?: AbortSignal, options?: ChaoxingPullOptions): Promise<ChaoxingPullResult> {
    const run = createRunState(signal)
    let ctx: PullContext | null = null
    try {
      throwIfCancelled(run.controller.signal)
      this.runtime.emit({
        phase: 'start',
        message: '正在检查学习通登录状态…',
        current: 0,
        total: 0
      })
      const uid = await this.resolveRunUid(run, options)
      ctx = this.createPullContext(run, options, uid)
      const runCtx: PullContext = ctx
      const { courses: bundles, observedCourseCount } = await loadCourses(this.runtime, runCtx)
      const omittedCourseCount = observedCourseCount - bundles.length
      throwIfCancelled(runCtx.signal)
      this.runtime.emit({
        phase: 'courses',
        message: `已获取 ${bundles.length} 门课程`,
        current: bundles.length,
        total: observedCourseCount
      })
      // 课程集一旦就绪立即推给调用方：后面的课表/作业/资料逐段落地，
      // 调用方不需要等整轮同步结束才能看到课程。
      this.runtime.emitChunk(runCtx, {
        kind: 'courses',
        courses: bundles,
        checkedAt: new Date().toISOString()
      })
      this.runtime.emit({ phase: 'schedule', message: '正在读取课表…', current: 0, total: 1 })
      this.runtime.emit({ phase: 'exams', message: '正在读取考试列表…', current: 0, total: 1 })
      this.runtime.emit({ phase: 'notices', message: '正在读取通知…', current: 0, total: 1 })
      // 课表是否跳过必须看真实课程集（TTL 回调需要课程 externalId），
      // 所以只能在 loadCourses 之后评估。
      const courseExternalIds = bundles.map((bundle) => bundle.externalId)
      const skipSchedule =
        typeof options?.skipScheduleFetch === 'function'
          ? options.skipScheduleFetch(courseExternalIds)
          : options?.skipScheduleFetch === true
      // 警告用各自的局部数组收集，最后按固定顺序合并，保证输出确定性：
      // 课表 → 考试 → 通知 → 各课程作业 → 各课程章节 → 各课程资料。
      const scheduleWarnings: string[] = []
      const examWarnings: string[] = []
      const noticeWarnings: string[] = []
      let completedCourses = 0
      let completedChapters = 0
      let completedMaterials = 0
      // 四条流共用同一个 ctx：同一个请求级全局限流器（在途 <= 4）、同一条
      // Portal 串行队列、同一个取消信号。每条流一有结果就立即 emit，
      // 彼此之间没有任何 barrier，慢课表也不会拖住任何一门课的作业。
      const streamResults = await this.runtime.settleConcurrent<unknown>(
        [
          async (): Promise<ChaoxingSchedule | null> => {
            if (skipSchedule) return null
            const schedule = await fetchSchedule(this.runtime, scheduleWarnings, runCtx)
            if (!schedule) return null
            for (const bundle of bundles) {
              bundle.schedule = sessionsForCourse(schedule, bundle)
            }
            this.runtime.emitChunk(runCtx, {
              kind: 'schedule',
              courses: bundles,
              schedule,
              checkedAt: new Date().toISOString()
            })
            return schedule
          },
          async (): Promise<ChaoxingExamRecord[]> => {
            const exams = await fetchExams(this.runtime, examWarnings, runCtx)
            this.runtime.emitChunk(runCtx, {
              kind: 'exams',
              exams,
              checkedAt: new Date().toISOString()
            })
            return exams
          },
          async (): Promise<ChaoxingNoticeRecord[]> => {
            const notices = await fetchNotices(this.runtime, noticeWarnings, runCtx)
            this.runtime.emitChunk(runCtx, {
              kind: 'notices',
              notices,
              checkedAt: new Date().toISOString()
            })
            return notices
          },
          async (): Promise<CoursePipelineResult[]> => {
            const courseCtx = runCtx
            return mapWithConcurrency(
              bundles,
              COURSE_CONCURRENCY,
              async (bundle): Promise<CoursePipelineResult> => {
                throwIfCancelled(courseCtx.signal)
                const courseResult = await fetchCourseTasks(this.runtime, bundle, courseCtx)
                completedCourses += 1
                this.runtime.emit({
                  phase: 'homework',
                  message: `正在读取作业：${bundle.name}`,
                  current: completedCourses,
                  total: bundles.length
                })
                this.runtime.emitChunk(courseCtx, {
                  kind: 'course_tasks',
                  courseExternalId: bundle.externalId,
                  tasks: courseResult.tasks,
                  checkedAt: new Date().toISOString()
                })
                await this.runtime.abortableGap(DETAIL_GAP_MS, courseCtx)
                // 本门课的章节与资料立刻并发开始，不等其它课程的作业：
                // 慢课程不会拖住已经读完作业的课程。
                const [chapterStage, materialStage] = await this.runtime.settleConcurrent<unknown>(
                  [
                    async (): Promise<CourseStageResult<ChaoxingCourseChapters>> => {
                      const warnings: string[] = []
                      let chapters: ChaoxingCourseChapters | null = null
                      try {
                        // 全量同步只读取章节目录，不逐节扫描 knowledge/cards 附件；
                        // 附件读取放在单课程重试中，避免被几十个额外请求拖慢。
                        chapters = await collectCourseChapters(
                          this.runtime,
                          bundle,
                          false,
                          warnings,
                          courseCtx
                        )
                      } catch (error) {
                        if (this.runtime.isFatal(error, courseCtx)) throw error
                        warnings.push(`章节 ${bundle.name}：${describeError(error)}`)
                      }
                      completedChapters += 1
                      this.runtime.emit({
                        phase: 'chapters',
                        message: `正在读取章节：${bundle.name}`,
                        current: completedChapters,
                        total: bundles.length
                      })
                      if (chapters) {
                        this.runtime.emitChunk(courseCtx, {
                          kind: 'course_chapters',
                          courseExternalId: bundle.externalId,
                          chapters,
                          checkedAt: new Date().toISOString()
                        })
                      }
                      return { value: chapters, warnings }
                    },
                    async (): Promise<CourseStageResult<ChaoxingMaterialsGroup>> => {
                      const warnings: string[] = []
                      let materials: ChaoxingMaterialsGroup | null = null
                      try {
                        materials = await collectCourseMaterials(
                          this.runtime,
                          bundle,
                          warnings,
                          courseCtx
                        )
                      } catch (error) {
                        if (this.runtime.isFatal(error, courseCtx)) throw error
                        warnings.push(`资料 ${bundle.name}：${describeError(error)}`)
                      }
                      completedMaterials += 1
                      this.runtime.emit({
                        phase: 'materials',
                        message: `正在读取资料：${bundle.name}`,
                        current: completedMaterials,
                        total: bundles.length
                      })
                      if (materials) {
                        this.runtime.emitChunk(courseCtx, {
                          kind: 'course_materials',
                          courseExternalId: bundle.externalId,
                          materials,
                          checkedAt: new Date().toISOString()
                        })
                      }
                      return { value: materials, warnings }
                    }
                  ],
                  courseCtx
                )
                const chapterStageResult = (chapterStage ?? {
                  value: null,
                  warnings: []
                }) as CourseStageResult<ChaoxingCourseChapters>
                const materialStageResult = (materialStage ?? {
                  value: null,
                  warnings: []
                }) as CourseStageResult<ChaoxingMaterialsGroup>
                return {
                  tasks: courseResult.tasks,
                  taskErrors: courseResult.errors,
                  taskWarnings: courseResult.warnings,
                  chapters: chapterStageResult.value,
                  chapterWarnings: chapterStageResult.warnings,
                  materials: materialStageResult.value,
                  materialWarnings: materialStageResult.warnings
                }
              },
              {
                signal: courseCtx.signal,
                onAbortError: cancelledError,
                onError: (error) => this.runtime.abortOnFatal(courseCtx, error)
              }
            )
          }
        ],
        runCtx
      )
      const schedule = (streamResults[0] ?? null) as ChaoxingSchedule | null
      const exams = (streamResults[1] ?? []) as ChaoxingExamRecord[]
      const notices = (streamResults[2] ?? []) as ChaoxingNoticeRecord[]
      const courseResults = (streamResults[3] ?? []) as CoursePipelineResult[]
      throwIfCancelled(runCtx.signal)

      const {
        tasks,
        chapters,
        materials,
        errors,
        warnings: courseWarnings
      } = collectCourseResults(courseResults)
      const warnings = [...scheduleWarnings, ...examWarnings, ...noticeWarnings, ...courseWarnings]
      if (omittedCourseCount > 0) {
        warnings.unshift(
          `课程总数（${observedCourseCount} 门）超出单次同步上限（${MAX_COURSES} 门），其余 ${omittedCourseCount} 门课程未刷新`
        )
      }
      this.runtime.emit({ phase: 'done', message: '学习通数据读取完成', current: 1, total: 1 })
      return {
        courses: bundles,
        tasks,
        exams,
        notices,
        chapters,
        materials,
        schedule,
        errors,
        warnings,
        checkedAt: new Date().toISOString()
      }
    } catch (error) {
      rethrowRunError(run, ctx, error)
    } finally {
      // 无论成功、失败还是取消，都要解绑外部 signal 的转发监听。
      run.dispose()
    }
  }

  async fetchTaskDetail(sourceUrl: string, signal?: AbortSignal): Promise<TaskDetailResult> {
    const ctx = this.createPullContext(createRunState(signal), undefined, null)
    return fetchTaskDetail(this.runtime, sourceUrl, ctx)
  }

  async fetchCourseScoreOverview(
    scope: {
      courseId: string
      clazzId: string
      cpi?: string
      courseName?: string
      userId?: string | null
    },
    signal?: AbortSignal
  ): Promise<CourseScoreOverview> {
    return fetchCourseScoreOverview(this.runtime, scope, signal)
  }

  async fetchPdfPreview(objectId: string, signal?: AbortSignal): Promise<AnanasPdfStatus | null> {
    return fetchPdfPreview(this.runtime, objectId, signal)
  }

  /** 仅重试一门课程的作业、章节与资料，用于失败后的局部恢复。 */
  async pullCourse(
    courseExternalId: string,
    signal?: AbortSignal,
    options?: ChaoxingPullOptions
  ): Promise<ChaoxingPullResult> {
    const run = createRunState(signal)
    let ctx: PullContext | null = null
    try {
      throwIfCancelled(run.controller.signal)
      this.runtime.emit({
        phase: 'start',
        message: '正在检查学习通登录状态…',
        current: 0,
        total: 0
      })
      const uid = await this.resolveRunUid(run, options)
      ctx = this.createPullContext(run, options, uid)
      const runCtx: PullContext = ctx
      const { courses } = await loadCourses(this.runtime, runCtx)
      throwIfCancelled(runCtx.signal)
      const course = courses.find((item) => item.externalId === courseExternalId)
      if (!course) {
        throw new ChaoxingAccessError('PARSE', '课程列表中未找到该课程，请先完整同步一次')
      }
      this.runtime.emitChunk(runCtx, {
        kind: 'courses',
        courses: [course],
        checkedAt: new Date().toISOString()
      })
      this.runtime.emit({
        phase: 'homework',
        message: `正在重试课程：${course.name}`,
        current: 1,
        total: 1
      })
      const courseResult = await fetchCourseTasks(this.runtime, course, runCtx)
      this.runtime.emitChunk(runCtx, {
        kind: 'course_tasks',
        courseExternalId: course.externalId,
        tasks: courseResult.tasks,
        checkedAt: new Date().toISOString()
      })
      throwIfCancelled(runCtx.signal)
      const warnings: string[] = []
      this.runtime.emit({ phase: 'chapters', message: '正在重试章节…', current: 1, total: 1 })
      // 单课程重试会额外扫描 knowledge/cards 附件，补齐全量同步不做的部分。
      const chapters = await collectCourseValue(
        runCtx,
        warnings,
        () => collectCourseChapters(this.runtime, course, true, warnings, runCtx),
        (value) =>
          this.runtime.emitChunk(runCtx, {
            kind: 'course_chapters',
            courseExternalId: course.externalId,
            chapters: value,
            checkedAt: new Date().toISOString()
          }),
        `章节 ${course.name}`
      )
      throwIfCancelled(runCtx.signal)
      this.runtime.emit({ phase: 'materials', message: '正在重试资料…', current: 1, total: 1 })
      const materials = await collectCourseValue(
        runCtx,
        warnings,
        () => collectCourseMaterials(this.runtime, course, warnings, runCtx),
        (value) =>
          this.runtime.emitChunk(runCtx, {
            kind: 'course_materials',
            courseExternalId: course.externalId,
            materials: value,
            checkedAt: new Date().toISOString()
          }),
        `资料 ${course.name}`
      )
      throwIfCancelled(runCtx.signal)
      this.runtime.emit({ phase: 'done', message: '单课程重试完成', current: 1, total: 1 })
      return {
        courses: [course],
        tasks: courseResult.tasks,
        exams: [],
        notices: [],
        chapters: chapters ? [chapters] : [],
        materials: materials ? [materials] : [],
        schedule: null,
        errors: [...courseResult.errors],
        warnings: [...courseResult.warnings, ...warnings],
        checkedAt: new Date().toISOString()
      }
    } catch (error) {
      rethrowRunError(run, ctx, error)
    } finally {
      run.dispose()
    }
  }

  /**
   * 通用 HTML GET。任何“登录失效 / 安全验证 / 登录页”都必须先于状态码判断被识别：
   * - 登录页（`logged_out`）→ 致命 `NOT_LOGGED_IN`；
   * - 401 → 致命 `EXPIRED`；
   * - 403：`stu-datalist` 子目录属于单目录无权访问，降级为非致命 `NETWORK`
   *   （保留父级资料）；其它 403 视为登录失效，致命。
   */
  private get(
    ctx: PullContext,
    url: string,
    referer?: string,
    transport?: SessionTransport
  ): Promise<SessionHttpResponse> {
    return this.runtime
      .requestLimited(ctx, {
        url,
        ...(referer ? { referer } : {}),
        ...(transport ? { transport } : {}),
        accept: 'text/html,*/*;q=0.8'
      })
      .then((response) => validateHtmlResponse(response, url))
  }
}
