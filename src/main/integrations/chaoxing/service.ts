import type {
  AnanasPdfPreviewDto,
  ChaoxingAvatarUpdatedEvent,
  ChaoxingSessionStatus,
  CourseScoreOverviewDto,
  PlatformStatusKind,
  SyncDataUpdatedEvent,
  SyncOperationKind,
  SyncOperationState,
  SyncProgressEvent,
  SyncState,
  Task
} from '@shared/types'
import { isDueAtUnknown, isPlatformTaskDone } from '@shared/domain'
import { resolveNoticeCourseName } from '@shared/notice-course'
import { UserFacingError } from '../../lib/errors'
import type { StudyNextStore } from '../../storage/store'
import type { SyncNavigationGuard, SyncNavigationResult } from '../../portal/service'
import { ChaoxingAccessError, ChaoxingSessionAdapter } from './adapter'
import type {
  ChaoxingAdapterLike,
  ChaoxingPullChunk,
  ChaoxingPullOptions,
  ChaoxingPullResult
} from './adapter'
import { resolveTaskIdentityConflicts } from './identity'
import { resolveObservedAttachments, resolveObservedField } from './field-semantics'
import { detectHomeworkSubmissionClosed, resolveDeadline } from './parsers'

const STATUS_META_KEY = 'chaoxing_session_status'
const STATUS_MAX_AGE_MS = 12 * 60 * 60 * 1000
const SHORT_CACHE_MS = 5 * 60 * 1000
const AVATAR_LOAD_TIMEOUT_MS = 3_000
/** 刚完成的鉴权检查可以复用：pull 内重复请求 /base 是纯损耗。 */
const RECENT_AUTH_CHECK_TTL_MS = 15_000
/** 课表在全量同步之间变化很小；6 小时内可复用上次课表结果。 */
const SCHEDULE_TTL_MS = 6 * 60 * 60 * 1000
const CHAOXING_SCHEDULE_SYNCED_AT_META_KEY = 'chaoxing_schedule_synced_at'
/** 上次课表对应的课程集合签名；课程增删必须让课表缓存失效。 */
const CHAOXING_SCHEDULE_COURSE_SIGNATURE_META_KEY = 'chaoxing_schedule_course_signature'
/** 增量落库后的界面刷新节流窗口：同一窗口内的多个切片合并成一次 IPC 通知。 */
const DATA_UPDATED_THROTTLE_MS = 200

/** 课程集合签名：去重排序后拼接，任何增删都会改变签名。 */
function buildCourseSignature(externalIds: readonly string[]): string {
  return [...new Set(externalIds)].sort().join(',')
}

export interface SessionSyncOutcome {
  state: Extract<SyncState, 'not_configured' | 'success' | 'partial' | 'failure'>
  message: string
  detail: string | null
  lastSuccessAt: string | null
  operationId?: string
}

/** 一次同步的最终计数；与逐切片落库后的累计值保持一致。 */
interface PersistCounts {
  courses: number
  tasks: number
  exams: number
  chapters: number
  notices: number
  materials: number
  observedTaskExternalIds: string[]
}

/**
 * 同步中途已经落库的切片记录。最终事务据此跳过重复写入，同时保证
 * `synced*` 计数与 `lastCompleteSyncAt` 等提交语义和一次性提交完全一致。
 */
interface StreamedPersistState {
  courseIdMap: Map<string, string>
  courses: boolean
  schedule: boolean
  exams: boolean
  notices: boolean
  taskCourses: Set<string>
  chapterCourses: Set<string>
  materialCourses: Set<string>
  chunksPersisted: number
  taskCount: number
  examCount: number
  chapterCount: number
  noticeCount: number
  materialCount: number
  observedTaskExternalIds: string[]
  /** 逐切片身份冲突解析产生的警告；最终提交仍要写进同步详情。 */
  warnings: string[]
}

/** 一个切片成功写库后需要补记的簿记信息。 */
type ChunkPersistMark =
  | { kind: 'courses' }
  | { kind: 'schedule' }
  | { kind: 'exams'; count: number }
  | { kind: 'notices'; count: number }
  | { kind: 'tasks'; courseExternalId: string; count: number; observedTaskExternalIds: string[] }
  | { kind: 'chapters'; courseExternalId: string; count: number }
  | { kind: 'materials'; courseExternalId: string; count: number }

/** 增量落库的入口与清理句柄；定时器必须在同步结束时统一释放。 */
interface StreamingPersister {
  streamed: StreamedPersistState
  onChunk: (chunk: ChaoxingPullChunk) => void
  dispose: () => void
}

/** 主进程操作所有权句柄：首次 await 前建立，取消/代次在异步边界统一校验。 */
export interface ChaoxingOwnedOperation {
  id: string
  kind: SyncOperationKind
  signal: AbortSignal
  generation: number
  assertActive: () => void
  commit: () => void
}

/**
 * 管理“用户本人 Web Session”的连接状态与手动同步。
 *
 * - 状态只保存非敏感摘要（昵称、学校、时间、计数），不保存 Cookie/Token。
 * - authenticated 的唯一依据是受保护资源请求成功，而不是 URL 路径。
 * - 401/403/登录页/安全验证页都会终止同步，不重试、不绕过。
 */
export class ChaoxingSessionService {
  private status: ChaoxingSessionStatus
  private activeOp: {
    id: string
    kind: SyncOperationKind
    controller: AbortController
    committed: boolean
  } | null = null
  private sessionResetting = false
  private readonly taskDetailRequests = new Map<string, AbortController>()
  private preflightOp: {
    id: string
    kind: SyncOperationKind
    controller: AbortController
    generation: number
  } | null = null
  private nextOpId = 0
  private lastPullAt = 0
  /**
   * 操作绑定的鉴权证据：只有“同一个 op 自己刚做完 check()”才允许跳过会话检查。
   * 单独的 check() 绝不给未来的 sync() 发放跳过令牌（避免账号切换/旧 UID 窗口）。
   */
  private activeAuthOpId: string | null = null
  private lastVerifiedAuth: {
    opId: string
    generation: number
    uid: string | null
    at: number
  } | null = null
  private avatarRequestId = 0
  private workspaceGeneration = 0
  /** 最近一次 `check()` 亲自确认的 UID；绝不从缓存状态推导。 */
  private lastLiveCheckUid: string | null = null

  constructor(
    private readonly store: StudyNextStore,
    private readonly adapter: ChaoxingAdapterLike = new ChaoxingSessionAdapter(),
    private readonly onSyncOutcome: (outcome: SessionSyncOutcome) => void = () => undefined,
    private readonly onProgress: (event: SyncProgressEvent) => void = () => undefined,
    private readonly navigationGuard?: SyncNavigationGuard,
    private readonly avatarProvider?: (uid: string) => Promise<string | null>,
    private readonly onAvatarUpdated?: (event: ChaoxingAvatarUpdatedEvent) => void,
    private readonly onDataUpdated?: (event: SyncDataUpdatedEvent) => void
  ) {
    this.status = this.readStatus()
    this.adapter.onProgress = (event): void => {
      this.onProgress({ ...event, ...(this.activeOp?.id ? { opId: this.activeOp.id } : {}) })
    }
  }

  private nextOperationId(kind: SyncOperationKind, explicit?: string): string {
    const normalized = explicit?.trim()
    if (normalized && normalized.length <= 200) return normalized
    return `${kind}-${Date.now()}-${++this.nextOpId}`
  }

  private resetVerifiedAuth(): void {
    this.lastVerifiedAuth = null
    // 账号切换、会话清理或同步失败后，上一次 check() 的实时 UID 证据同样失效。
    this.lastLiveCheckUid = null
    // 适配器里也可能缓存了上次鉴权得到的 UID/会话证据：账号切换或会话清理时
    // 必须一并丢弃，不能把旧账号的 UID 带到新账号。
    this.adapter.resetSessionState?.()
  }

  /**
   * 仅供“上传前实时身份校验”使用：只有在本次 `check()` 请求中由平台返回
   * 且确认仍处于登录态时才有值，绝不复用 `status.studentId` 之类的缓存字段。
   */
  getLastLiveCheckUid(): string | null {
    return this.lastLiveCheckUid
  }

  /**
   * 只有“同一操作、同一代次、TTL 内”的鉴权结果才能跳过 pull 内部的 /base 检查。
   * 返回该次鉴权确认的 UID（可能为 null），供适配器做账号一致性校验。
   */
  private hasFreshVerifiedAuth(
    opId: string,
    generation: number
  ): { verified: true; uid: string | null } | null {
    if (this.status.authState !== 'authenticated') return null
    const verified = this.lastVerifiedAuth
    if (!verified) return null
    if (verified.opId !== opId || verified.generation !== generation) return null
    if (Date.now() - verified.at >= RECENT_AUTH_CHECK_TTL_MS) return null
    return { verified: true, uid: verified.uid }
  }

  /**
   * 课表 TTL 缓存：只有上次课表确实写入过、本地课程仍带课表、且课程集合未变化时才跳过。
   * force 全量同步永不跳过。
   */
  private shouldSkipScheduleFetch(
    force: boolean,
    liveCourseExternalIds?: readonly string[]
  ): boolean {
    if (force) return false
    const syncedAtRaw = this.store.getMeta(CHAOXING_SCHEDULE_SYNCED_AT_META_KEY)
    if (!syncedAtRaw) return false
    const syncedAtMs = Date.parse(syncedAtRaw)
    if (!Number.isFinite(syncedAtMs)) return false
    if (Date.now() - syncedAtMs >= SCHEDULE_TTL_MS) return false
    const chaoxingCourses = this.store
      .listCourses()
      .filter((course) => course.source === 'chaoxing')
    const hasLocalSchedule = chaoxingCourses.some((course) => course.schedule.length > 0)
    if (!hasLocalSchedule) return false
    // 若本地仍存在“未命名课程”（例如上次解析降级导致按课名匹配课表失败），必须重拉课表。
    if (
      chaoxingCourses.some((course) => !course.name.trim() || course.name.trim() === '未命名课程')
    ) {
      return false
    }
    if (!liveCourseExternalIds) return true
    // 课程增删会改变课表内容（新课可能没有本地课表）；签名不一致必须重读。
    const storedSig = this.store.getMeta(CHAOXING_SCHEDULE_COURSE_SIGNATURE_META_KEY)
    if (!storedSig) return false
    return storedSig === buildCourseSignature(liveCourseExternalIds)
  }

  /**
   * 常规同步（!force）的增量选项。所有跳过都保持结果等价：
   * 只在“本操作刚验证过的登录态 / 未过期的课表 / 已结算且详情不变的作业”上生效。
   * force 全量同步永远重新读取全部内容。
   */
  private buildPullOptions(force: boolean, opId: string, generation: number): ChaoxingPullOptions {
    const auth = this.hasFreshVerifiedAuth(opId, generation)
    const shouldSkipTaskDetail = force ? undefined : this.buildTerminalTaskDetailSkip()
    return {
      skipSessionCheck: auth !== null,
      ...(auth ? { verifiedUid: auth.uid } : {}),
      skipScheduleFetch: force
        ? false
        : (courseExternalIds: readonly string[]) =>
            this.shouldSkipScheduleFetch(false, courseExternalIds),
      ...(shouldSkipTaskDetail ? { shouldSkipTaskDetail } : {})
    }
  }

  /**
   * 已结算作业（已批阅/已完成、截止时间已知、且已读到分数）重复读取详情
   * 不会再产生新信息。快照在 pull 之前取，状态或证据不满足时仍完整重读。
   */
  private buildTerminalTaskDetailSkip():
    | ((externalId: string, platformStatusKind: PlatformStatusKind) => boolean)
    | undefined {
    const settled = new Map<
      string,
      {
        platformStatusKind: PlatformStatusKind
        dueAt: string
        score: string | null
        fullScore: string | null
      }
    >()
    for (const task of this.store.listTasks()) {
      if (task.source !== 'chaoxing' || !task.externalId) continue
      settled.set(task.externalId, {
        platformStatusKind: task.platformStatusKind,
        dueAt: task.dueAt,
        score: task.score,
        fullScore: task.fullScore
      })
    }
    if (settled.size === 0) return undefined
    return (externalId, platformStatusKind) => {
      if (platformStatusKind !== 'reviewed' && platformStatusKind !== 'done') return false
      const existing = settled.get(externalId)
      if (!existing) return false
      if (existing.platformStatusKind !== platformStatusKind) return false
      if (isDueAtUnknown(existing.dueAt)) return false
      return existing.score !== null || existing.fullScore !== null
    }
  }

  /**
   * 增量落库：adapter 每读到一个数据切片就立刻写入 SQLite（片内独立小事务），
   * 并通过 `onDataUpdated` 通知渲染进程静默刷新。簿记（计数、已流式课程集合）
   * 只在事务提交成功后才更新；写入失败时不标记切片，最终原子事务会重试并
   * 把真实数据库错误暴露给调用方（保持 D-006 错误可见性）。
   */
  private createStreamingPersister(
    op: { id: string; controller: AbortController },
    generation: number
  ): StreamingPersister {
    const streamed: StreamedPersistState = {
      courseIdMap: new Map(),
      courses: false,
      schedule: false,
      exams: false,
      notices: false,
      taskCourses: new Set(),
      chapterCourses: new Set(),
      materialCourses: new Set(),
      chunksPersisted: 0,
      taskCount: 0,
      examCount: 0,
      chapterCount: 0,
      noticeCount: 0,
      materialCount: 0,
      observedTaskExternalIds: [],
      warnings: []
    }
    let lastNotifyAt = 0
    let pendingNotifyTimer: ReturnType<typeof setTimeout> | null = null
    let pendingNotifyPhase: SyncDataUpdatedEvent['phase'] | null = null
    let disposed = false

    const isBlocked = (): boolean =>
      disposed ||
      generation !== this.workspaceGeneration ||
      op.controller.signal.aborted ||
      this.sessionResetting

    const publish = (phase: SyncDataUpdatedEvent['phase']): void => {
      if (generation !== this.workspaceGeneration || op.controller.signal.aborted) return
      lastNotifyAt = Date.now()
      try {
        this.onDataUpdated?.({ opId: op.id, phase })
      } catch {
        // 界面刷新回调失败绝不能影响数据同步本身。
      }
    }

    const notifyDataUpdated = (phase: SyncDataUpdatedEvent['phase']): void => {
      if (generation !== this.workspaceGeneration || op.controller.signal.aborted) return
      const elapsed = Date.now() - lastNotifyAt
      if (elapsed >= DATA_UPDATED_THROTTLE_MS) {
        if (pendingNotifyTimer !== null) {
          clearTimeout(pendingNotifyTimer)
          pendingNotifyTimer = null
          pendingNotifyPhase = null
        }
        publish(phase)
        return
      }
      // 节流窗口内只保留一个尾随定时器，最新阶段胜出：逐课程切片自然合并，
      // 不会因为课程数量多而洪水式刷新界面。
      pendingNotifyPhase = phase
      if (pendingNotifyTimer !== null) return
      pendingNotifyTimer = setTimeout(() => {
        pendingNotifyTimer = null
        const trailing = pendingNotifyPhase
        pendingNotifyPhase = null
        if (trailing) publish(trailing)
      }, DATA_UPDATED_THROTTLE_MS - elapsed)
    }

    const handlePullChunk = (chunk: ChaoxingPullChunk): void => {
      // 代次变化（账号切换）/取消/会话清理之后的迟到切片绝不落库。
      if (isBlocked()) return
      let mark: ChunkPersistMark | null = null
      let nextCourseIdMap: Map<string, string> | null = null
      try {
        const txCourseIdMap = new Map(streamed.courseIdMap)
        mark = this.store.runInTransaction((): ChunkPersistMark | null => {
          switch (chunk.kind) {
            case 'courses':
              if (chunk.courses.length === 0) return null
              // 课表可能稍后单独到达：课程切片只写课程本体，不覆盖已有课表。
              this.persistCoursesList(chunk.courses, null, txCourseIdMap)
              nextCourseIdMap = txCourseIdMap
              return { kind: 'courses' }
            case 'schedule':
              this.persistCoursesList(chunk.courses, chunk.schedule, txCourseIdMap)
              nextCourseIdMap = txCourseIdMap
              return chunk.courses.length > 0 ? { kind: 'schedule' } : null
            case 'exams':
              return { kind: 'exams', count: this.persistExamsList(chunk.exams) }
            case 'notices':
              return { kind: 'notices', count: this.persistNoticesList(chunk.notices, []) }
            case 'course_tasks': {
              // 课程尚未落库（如课程切片回滚）时延后整个作业切片，避免以 courseId=null 写库并被最终事务跳过。
              if (!this.resolveStreamedCourseId(chunk.courseExternalId, txCourseIdMap)) {
                return null
              }
              nextCourseIdMap = txCourseIdMap
              const persisted = this.persistTaskList(
                chunk.tasks,
                chunk.checkedAt,
                txCourseIdMap,
                streamed.warnings
              )
              return {
                kind: 'tasks',
                courseExternalId: chunk.courseExternalId,
                count: persisted.count,
                observedTaskExternalIds: persisted.observedTaskExternalIds
              }
            }
            case 'course_chapters': {
              if (!this.resolveStreamedCourseId(chunk.courseExternalId, txCourseIdMap)) {
                return null
              }
              nextCourseIdMap = txCourseIdMap
              return {
                kind: 'chapters',
                courseExternalId: chunk.courseExternalId,
                count: this.persistChaptersList([chunk.chapters], txCourseIdMap)
              }
            }
            case 'course_materials': {
              if (!this.resolveStreamedCourseId(chunk.courseExternalId, txCourseIdMap)) {
                return null
              }
              nextCourseIdMap = txCourseIdMap
              return {
                kind: 'materials',
                courseExternalId: chunk.courseExternalId,
                count: this.persistMaterialsList([chunk.materials], txCourseIdMap)
              }
            }
          }
        })
      } catch {
        // 增量写入失败不静默吞掉永久性数据库错误：不标记该切片，也不污染主键映射，
        // 最终原子事务会重新写入并把真实错误暴露给调用方（D-006）。
        return
      }
      if (nextCourseIdMap) {
        for (const [extId, id] of (nextCourseIdMap as Map<string, string>).entries()) {
          streamed.courseIdMap.set(extId, id)
        }
      }
      if (!mark) return
      streamed.chunksPersisted += 1
      switch (mark.kind) {
        case 'courses':
          streamed.courses = true
          break
        case 'schedule':
          streamed.schedule = true
          break
        case 'exams':
          streamed.exams = true
          streamed.examCount += mark.count
          break
        case 'notices':
          streamed.notices = true
          streamed.noticeCount += mark.count
          break
        case 'tasks':
          streamed.taskCourses.add(mark.courseExternalId)
          streamed.taskCount += mark.count
          streamed.observedTaskExternalIds.push(...mark.observedTaskExternalIds)
          break
        case 'chapters':
          streamed.chapterCourses.add(mark.courseExternalId)
          streamed.chapterCount += mark.count
          break
        case 'materials':
          streamed.materialCourses.add(mark.courseExternalId)
          streamed.materialCount += mark.count
          break
      }
      notifyDataUpdated(mark.kind)
    }

    return {
      streamed,
      onChunk: handlePullChunk,
      dispose: (): void => {
        disposed = true
        if (pendingNotifyTimer !== null) clearTimeout(pendingNotifyTimer)
        pendingNotifyTimer = null
        pendingNotifyPhase = null
      }
    }
  }

  /** 切片到达时解析课程主键；本地已有该课程时补进本轮映射。 */
  private resolveStreamedCourseId(
    courseExternalId: string,
    courseIdMap: Map<string, string>
  ): string | null {
    const known = courseIdMap.get(courseExternalId)
    if (known) return known
    const existing = this.store.findCourseByExternalId('chaoxing', courseExternalId)
    if (!existing) return null
    courseIdMap.set(courseExternalId, existing.id)
    return existing.id
  }

  private setOperationStatus(
    id: string,
    kind: SyncOperationKind,
    stage: 'auth' | 'pull' | 'persist' | 'done',
    committed: boolean,
    state: SyncOperationState | null = null
  ): void {
    this.status = {
      ...this.status,
      lastOperationId: id,
      lastOperationKind: kind,
      lastRunStage: stage,
      lastRunCommitted: committed,
      lastOperationState: state
    }
  }

  cancel(operationId?: string): ChaoxingSessionStatus {
    // 取消只作用于本次调用指定的 opId。没有 opId 时才取消当前所有未提交操作。
    // 已提交事务的取消请求只返回 too_late，不篡改已持久化的成功结果。
    const requested = operationId?.trim()
    const matchesPreflight = Boolean(requested && this.preflightOp?.id === requested)
    const matchesActive = Boolean(requested && this.activeOp?.id === requested)
    if (requested && !matchesPreflight && !matchesActive) return this.getStatus()
    if (this.activeOp?.committed && (!requested || matchesActive)) {
      return {
        ...this.getStatus(),
        lastOutcome: 'too_late',
        lastOutcomeMessage: '同步已提交，本次取消请求未生效'
      }
    }
    const abortPreflight = !requested || matchesPreflight
    const abortActive = !requested || matchesActive
    if (abortPreflight && this.preflightOp) {
      const preflight = this.preflightOp
      preflight.controller.abort()
      this.setOperationStatus(preflight.id, preflight.kind, 'auth', false, 'cancelled')
      this.persist()
    }
    if (abortActive && this.activeOp && !this.activeOp.committed) {
      const active = this.activeOp
      active.controller.abort()
      this.setOperationStatus(active.id, active.kind, 'pull', false, 'cancelled')
      this.persist()
      this.adapter.cancel?.()
    }
    return this.getStatus()
  }

  /**
   * Web 登录验证与同步共用操作槽。首次 await 前占用操作槽，并使用同一 opId 与代次校验。
   */
  beginOwnedOperation(kind: SyncOperationKind, operationId?: string): ChaoxingOwnedOperation {
    if (this.sessionResetting) {
      throw new UserFacingError('CHAOXING_SESSION_CLEARING', '正在清除学习通会话，请稍候')
    }
    if (this.activeOp || this.preflightOp) {
      throw new UserFacingError('CHAOXING_SYNC_BUSY', '同步正在进行，请稍候或先取消当前同步')
    }
    const op = {
      id: this.nextOperationId(kind, operationId),
      kind,
      controller: new AbortController(),
      committed: false
    }
    this.activeOp = op
    const generation = this.workspaceGeneration
    this.setOperationStatus(op.id, kind, 'auth', false, 'busy')
    this.status = { ...this.status, lastOperationState: 'busy' }
    this.persist()
    return {
      id: op.id,
      kind,
      signal: op.controller.signal,
      generation,
      assertActive: (): void => this.assertOwnedOperation(op.id, generation),
      commit: (): void => {
        if (this.activeOp?.id === op.id) {
          this.activeOp.committed = true
          this.setOperationStatus(op.id, op.kind, 'done', true, 'success')
          this.persist()
        }
      }
    }
  }

  finishOwnedOperation(operationId: string): void {
    if (this.activeOp?.id === operationId) {
      this.activeOp = null
    }
  }

  private throwIfSessionResetting(): void {
    if (this.sessionResetting) {
      throw new UserFacingError('CHAOXING_SESSION_CLEARING', '正在清除学习通会话，请稍候')
    }
  }

  /**
   * 同步槽必须由同一 owner 从鉴权阶段一路持有到 pull 结束。
   * syncWithAuthCheck 会在 preflight 仍存在时以同一 opId 调用 sync；
   * 其他任何 preflight/active 组合都必须拒绝，避免不同操作共享同一会话。
   */
  private assertSyncSlotAvailable(kind: SyncOperationKind, operationId?: string): void {
    if (this.activeOp) {
      throw new UserFacingError('CHAOXING_SYNC_BUSY', '同步正在进行，请稍候或先取消当前同步')
    }
    const preflight = this.preflightOp
    if (!preflight) return
    const requested = operationId?.trim()
    if (requested && preflight.id === requested && preflight.kind === kind) return
    throw new UserFacingError('CHAOXING_SYNC_BUSY', '同步正在进行，请稍候或先取消当前同步')
  }

  private staleOperationStatus(
    operationId: string,
    kind: SyncOperationKind,
    stage: 'auth' | 'pull' | 'persist' | 'done' = 'pull'
  ): ChaoxingSessionStatus {
    // 账号切换已有更准确的用户提示；会话清理则必须明确返回取消，
    // 不能把“已清除登录态”当成旧操作自身的失败或完成。
    return this.cancelledOperationStatus(
      operationId,
      kind,
      stage,
      this.sessionResetting ? undefined : this.status.message
    )
  }

  private cancelledOperationStatus(
    operationId: string,
    kind: SyncOperationKind,
    stage: 'auth' | 'pull' | 'persist' | 'done' = 'pull',
    message = '同步已取消，本地数据未受影响'
  ): ChaoxingSessionStatus {
    return {
      ...this.getStatus(),
      message,
      checkedAt: new Date().toISOString(),
      lastRunCached: false,
      lastRunStage: stage,
      lastRunCommitted: false,
      lastOperationId: operationId,
      lastOperationKind: kind,
      lastOperationState: 'cancelled',
      detail: null
    }
  }

  private assertOwnedOperation(operationId: string, generation: number): void {
    if (
      this.sessionResetting ||
      generation !== this.workspaceGeneration ||
      this.activeOp?.id !== operationId ||
      this.activeOp.controller.signal.aborted
    ) {
      throw new ChaoxingAccessError('CANCELLED', '同步已取消')
    }
  }

  /**
   * 清除 Portal 会话前调用：先让旧代次失效、取消未提交操作并阻断新操作，
   * 再执行真正耗时的 session.clearStorageData()/clearCache()。
   */
  beginSessionReset(): ChaoxingSessionStatus {
    this.sessionResetting = true
    this.workspaceGeneration += 1
    this.avatarRequestId += 1
    this.resetVerifiedAuth()
    this.preflightOp?.controller.abort()
    this.activeOp?.controller.abort()
    this.abortTaskDetailRequests()
    this.preflightOp = null
    this.activeOp = null
    this.adapter.cancel?.()
    // 立即发布“未登录”状态，而不是等 Portal 清理完成后才让界面知道。
    // 同步历史（lastSyncAt/lastCompleteSyncAt/lastOutcome）保留，供用户查看真实记录。
    this.status = {
      ...this.status,
      authState: 'logged_out',
      message: '已清除学习通会话，请重新登录',
      displayName: null,
      school: null,
      studentId: null,
      avatarUrl: null,
      checkedAt: new Date().toISOString(),
      lastRunCached: false,
      lastRunStage: null,
      lastRunCommitted: false,
      lastOperationId: null,
      lastOperationKind: null,
      lastOperationState: null,
      userDisconnected: true,
      transport: 'none',
      httpStatus: null,
      cookieDomainCount: 0,
      detail: null
    }
    this.persist()
    return this.getStatus()
  }

  endSessionReset(): ChaoxingSessionStatus {
    this.sessionResetting = false
    return this.getStatus()
  }

  /**
   * 统一账号切换失效入口。
   * 在任何异步等待开始前同步递增代次并取消适配器，确保旧任务后续的
   * 持久化、状态更新和事件都不会再落到新账号状态上。
   */
  beginAccountSwitch(): ChaoxingSessionStatus {
    this.workspaceGeneration += 1
    this.abortTaskDetailRequests()
    if (this.preflightOp) {
      this.preflightOp.controller.abort()
    }
    if (this.activeOp && !this.activeOp.committed) {
      this.activeOp.controller.abort()
    }
    this.adapter.cancel?.()
    return this.getStatus()
  }

  /** Block new operations until logout finishes or the process relaunches. */
  resetForAccountSwitch(): ChaoxingSessionStatus {
    this.lastPullAt = 0
    return this.beginSessionReset()
  }

  prepareForStartupSessionCheck(hasVerifiedWorkspace: boolean): void {
    if (!hasVerifiedWorkspace) {
      // Web login verification may have left an old profile in the local database.
      const { authState, studentId } = this.status
      if (authState === 'authenticated' || authState === 'expired' || studentId) {
        this.resetForAccountSwitch()
        this.endSessionReset()
      }
      return
    }
    this.status = {
      ...this.status,
      authState: 'unknown',
      message: '正在确认学习通登录状态',
      userDisconnected: false
    }
  }

  getStatus(): ChaoxingSessionStatus {
    return { ...this.status }
  }

  isSyncInProgress(): boolean {
    return (
      (this.activeOp !== null && this.activeOp.kind !== 'auth_check') ||
      (this.preflightOp !== null && this.preflightOp.kind !== 'auth_check')
    )
  }

  /**
   * 设置页“检查同步”的入口：鉴权检查本身也必须是一个可取消操作。
   * 旧实现先单独 await check()，取消信号在鉴权阶段没有活动操作可绑定，
   * 鉴权完成后仍会继续 pull；这里用 preflight op 覆盖整个鉴权窗口。
   */
  async syncWithAuthCheck(
    force = false,
    options: {
      beforePull?: (signal: AbortSignal) => Promise<void>
      operationId?: string
      operationKind?: SyncOperationKind
    } = {}
  ): Promise<ChaoxingSessionStatus> {
    this.throwIfSessionResetting()
    if (this.activeOp || this.preflightOp) {
      throw new UserFacingError('CHAOXING_SYNC_BUSY', '同步正在进行，请稍候或先取消当前同步')
    }
    const kind = options.operationKind ?? 'manual_sync'
    const op = {
      id: this.nextOperationId(kind, options.operationId),
      kind,
      controller: new AbortController(),
      generation: this.workspaceGeneration
    }
    this.preflightOp = op
    this.setOperationStatus(op.id, kind, 'auth', false)
    // check() 的记录必须绑定到这个操作：否则一个早先的独立鉴权可能让后续
    // sync() 跳过必要的会话检查（Portal 账号切换 / 陈旧 UID 窗口）。
    this.activeAuthOpId = op.id
    try {
      const checked = await this.check(op.controller.signal)
      if (op.generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, kind, 'auth')
      }
      if (op.controller.signal.aborted) {
        return this.cancelledOperationStatus(op.id, kind, 'auth')
      }
      if (checked.authState !== 'authenticated') {
        this.setOperationStatus(op.id, kind, 'auth', false)
        this.persist()
        return {
          ...checked,
          lastRunStage: 'auth',
          lastRunCached: false,
          lastOperationId: op.id,
          lastOperationKind: kind,
          lastOperationState: 'not_configured'
        }
      }
      this.setOperationStatus(op.id, kind, 'pull', false)
      const result = await this.sync(force, {
        ...options,
        operationId: op.id,
        operationKind: kind
      })
      if (result.lastOperationState === 'cancelled') return result
      return result
    } catch (error) {
      if (op.controller.signal.aborted) {
        return this.cancelledOperationStatus(op.id, kind, 'pull')
      }
      throw error
    } finally {
      if (this.preflightOp?.id === op.id) this.preflightOp = null
      if (this.activeAuthOpId === op.id) this.activeAuthOpId = null
    }
  }

  async checkWithOperation(operationId?: string): Promise<ChaoxingSessionStatus> {
    this.throwIfSessionResetting()
    if (this.preflightOp || this.activeOp) {
      throw new UserFacingError('CHAOXING_SYNC_BUSY', '同步正在进行，请稍候或先取消当前同步')
    }
    const op = {
      id: this.nextOperationId('auth_check', operationId),
      kind: 'auth_check' as const,
      controller: new AbortController(),
      generation: this.workspaceGeneration
    }
    this.preflightOp = op
    this.setOperationStatus(op.id, 'auth_check', 'auth', false)
    try {
      const result = await this.check(op.controller.signal)
      return {
        ...result,
        lastOperationId: op.id,
        lastOperationKind: 'auth_check',
        lastOperationState: result.authState === 'authenticated' ? 'success' : 'not_configured',
        lastRunStage: 'auth',
        lastRunCommitted: false
      }
    } finally {
      if (this.preflightOp?.id === op.id) this.preflightOp = null
    }
  }

  async check(signal?: AbortSignal): Promise<ChaoxingSessionStatus> {
    const { status } = await this.checkLiveIdentity(signal)
    return status
  }

  /**
   * 原子返回本次实时鉴权请求的会话状态与平台返回的 UID。
   * 两者严格来自同一次 `adapter.checkSession()` 响应，绝不会受并发 `check()` 覆盖。
   */
  async checkLiveIdentity(
    signal?: AbortSignal
  ): Promise<{ status: ChaoxingSessionStatus; liveUid: string | null }> {
    this.throwIfSessionResetting()
    const generation = this.workspaceGeneration
    const previous = this.status
    // 只在本次 check 真正证明登录态时记录平台返回的 UID（不是上一条状态）。
    let verifiedUid: string | null = null
    let liveUid: string | null = null
    let callStatus: ChaoxingSessionStatus | null = null
    // 每次 check 都先作废上一次的实时 UID 证据：调用方只能依赖本次请求
    // 亲自确认的身份，网络失败或非登录态都必须是“没有证据”。
    this.lastLiveCheckUid = null
    try {
      const result = await this.adapter.checkSession(signal)
      if (signal?.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      if (generation !== this.workspaceGeneration) {
        return { status: this.getStatus(), liveUid: null }
      }
      const authState =
        result.authState === 'authenticated'
          ? 'authenticated'
          : result.authState === 'logged_out'
            ? previous.authState === 'authenticated'
              ? 'expired'
              : 'logged_out'
            : 'unknown'
      const loggedOut = authState === 'logged_out'
      verifiedUid = result.profile.uid ?? null
      liveUid = authState === 'authenticated' ? verifiedUid : null
      this.lastLiveCheckUid = liveUid
      const avatarUid = result.profile.uid ?? previous.studentId ?? null
      const shouldLoadAvatar = Boolean(!loggedOut && avatarUid && this.avatarProvider)
      if (generation !== this.workspaceGeneration) {
        this.lastLiveCheckUid = null
        return { status: this.getStatus(), liveUid: null }
      }
      const sameAvatarIdentity = !!avatarUid && previous.studentId === avatarUid
      const cachedAvatar =
        sameAvatarIdentity && previous.avatarUrl?.startsWith('data:image/')
          ? previous.avatarUrl
          : null
      // 只覆盖本次鉴权负责的字段；保留并发 retry/sync 已写入的课程回读证据。
      callStatus = {
        ...this.status,
        authState,
        message:
          authState === 'expired'
            ? '学习通登录态已失效，请重新登录'
            : authState === 'logged_out'
              ? '尚未登录学习通，请点击登录'
              : result.message,
        displayName: loggedOut ? null : (result.profile.name ?? this.status.displayName),
        school: loggedOut ? null : (result.profile.school ?? this.status.school),
        studentId: loggedOut ? null : (result.profile.uid ?? this.status.studentId ?? null),
        avatarUrl: loggedOut
          ? null
          : (cachedAvatar ??
            (result.profile.uid
              ? `https://photo.chaoxing.com/p/${result.profile.uid}_80`
              : (this.status.avatarUrl ?? null))),
        checkedAt: new Date().toISOString(),
        transport: result.transport,
        httpStatus: result.httpStatus,
        cookieDomainCount: result.cookieDomainCount,
        userDisconnected:
          authState === 'authenticated' ? false : (this.status.userDisconnected ?? false),
        detail:
          authState === 'authenticated'
            ? null
            : '仅当受保护页面请求成功时才会显示已登录；不会依据 URL 猜测。'
      }
      this.status = callStatus
      if (shouldLoadAvatar && avatarUid) {
        // 头像不是身份核验的前置条件：后台独立加载并限时，绝不阻塞 check()/取消。
        this.loadAvatarInBackground(avatarUid, generation)
      }
    } catch (error) {
      liveUid = null
      this.lastLiveCheckUid = null
      if (generation !== this.workspaceGeneration) {
        return { status: this.getStatus(), liveUid: null }
      }
      if (signal?.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      callStatus = {
        ...this.status,
        authState: 'unknown',
        message: '无法确认学习通登录状态',
        checkedAt: new Date().toISOString(),
        transport: 'none',
        httpStatus: null,
        detail: error instanceof Error ? error.message : '未知错误'
      }
      this.status = callStatus
    }
    if (generation !== this.workspaceGeneration) {
      this.lastLiveCheckUid = null
      return { status: this.getStatus(), liveUid: null }
    }
    if (callStatus.authState === 'authenticated' && this.activeAuthOpId !== null) {
      // 只有“当前操作自己的 check”才能成为后续 pull 的跳过依据。
      this.lastVerifiedAuth = {
        opId: this.activeAuthOpId,
        generation,
        uid: verifiedUid,
        at: Date.now()
      }
    } else {
      // 独立 check()（无活跃操作）或非登录态：绝不给未来的 sync() 发跳过令牌。
      this.lastVerifiedAuth = null
    }
    this.persist()
    return { status: { ...callStatus }, liveUid }
  }

  private loadAvatarInBackground(uid: string, generation: number): void {
    const provider = this.avatarProvider
    if (!provider) return
    const requestId = ++this.avatarRequestId
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AVATAR_LOAD_TIMEOUT_MS)
    })
    void Promise.race([provider(uid).catch(() => null), timeout])
      .then((avatarUrl) => {
        if (timer) clearTimeout(timer)
        if (!avatarUrl || generation !== this.workspaceGeneration) return
        if (requestId !== this.avatarRequestId || this.status.authState !== 'authenticated') return
        // 头像缓存只能跨同一 UID 复用；账号切换后迟到的旧 UID 结果不得发布。
        if (this.status.studentId !== uid) return
        this.status = { ...this.status, avatarUrl }
        this.persist()
        this.onAvatarUpdated?.({
          uid,
          generation,
          requestId,
          avatarUrl
        })
      })
      .catch(() => undefined)
  }

  async sync(
    force = false,
    options: {
      beforePull?: (signal: AbortSignal) => Promise<void>
      operationId?: string
      operationKind?: SyncOperationKind
    } = {}
  ): Promise<ChaoxingSessionStatus> {
    this.throwIfSessionResetting()
    const kind = options.operationKind ?? 'manual_sync'
    this.assertSyncSlotAvailable(kind, options.operationId)
    if (
      !force &&
      this.lastPullAt > 0 &&
      Date.now() - this.lastPullAt < SHORT_CACHE_MS &&
      this.status.authState === 'authenticated' &&
      this.status.lastSyncAt
    ) {
      const opId = this.nextOperationId(kind, options.operationId)
      const cachedStatus: ChaoxingSessionStatus = {
        ...this.status,
        lastRunCached: true,
        lastRunStage: 'done',
        lastRunCommitted: false,
        lastOperationId: opId,
        lastOperationKind: kind,
        lastOperationState: 'cached',
        message: '最近 5 分钟内已同步，本次使用短期缓存；如需强制刷新请在设置页点击“仅同步学习通”。'
      }
      this.onProgress({ phase: 'done', message: cachedStatus.message, current: 0, total: 0, opId })
      return cachedStatus
    }
    const op = {
      id: this.nextOperationId(kind, options.operationId),
      kind,
      controller: new AbortController(),
      committed: false
    }
    this.activeOp = op
    const generation = this.workspaceGeneration
    const streaming = this.createStreamingPersister(op, generation)
    const startedAt = new Date().toISOString()
    this.status = {
      ...this.status,
      lastAttemptAt: startedAt,
      lastRunCached: false,
      lastRunStage: 'pull',
      lastRunCommitted: false,
      lastOperationId: op.id,
      lastOperationKind: kind,
      lastOperationState: 'busy',
      message: '正在通过 Web Session 读取学习通数据…'
    }
    this.persist()
    this.onProgress({
      phase: 'start',
      message: '正在通过 Web Session 读取学习通数据…',
      current: 0,
      total: 0,
      opId: op.id
    })
    let navigationResult: SyncNavigationResult | null = null
    let failed = false
    let committedResult: ChaoxingSessionStatus | null = null
    let terminalResult: ChaoxingSessionStatus | null = null
    try {
      if (options.beforePull) {
        // 本操作自己的鉴权阶段：beforePull 里完成的 check() 才能为本次 pull 减负。
        this.activeAuthOpId = op.id
        try {
          await options.beforePull(op.controller.signal)
        } catch (error) {
          if (op.controller.signal.aborted) {
            throw new ChaoxingAccessError('CANCELLED', '同步已取消')
          }
          throw error
        } finally {
          if (this.activeAuthOpId === op.id) this.activeAuthOpId = null
        }
      }
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, kind)
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      await this.navigationGuard?.begin(op.id)
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, kind)
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      const result = await this.adapter.pull(op.controller.signal, {
        ...this.buildPullOptions(force, op.id, generation),
        onChunk: streaming.onChunk
      })
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, kind)
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      this.setOperationStatus(op.id, kind, 'persist', false)
      const committed = this.store.runInTransaction(() => {
        const counts = this.persistResult(
          result,
          streaming.streamed.chunksPersisted > 0 ? streaming.streamed : null
        )
        const now = new Date().toISOString()
        // 只有本次真的读到完整课表时才刷新 TTL；空课表或带“课表：”警告的
        // 不完整结果绝不能盖章，否则 6 小时内都不会重读课表。
        const hasScheduleWarning = result.warnings.some((warning) => warning.startsWith('课表：'))
        if (result.schedule && result.schedule.lessons.length > 0 && !hasScheduleWarning) {
          this.store.setMeta(CHAOXING_SCHEDULE_SYNCED_AT_META_KEY, now)
          this.store.setMeta(
            CHAOXING_SCHEDULE_COURSE_SIGNATURE_META_KEY,
            buildCourseSignature(result.courses.map((course) => course.externalId))
          )
        }
        const partial = result.errors.length > 0 || result.warnings.length > 0
        const message = partial
          ? `同步完成，${counts.courses} 门课程、${counts.tasks} 项作业、${counts.chapters} 个章节、${counts.exams} 场考试、${counts.notices} 条通知、${counts.materials} 个资料；部分数据读取失败`
          : `同步完成，${counts.courses} 门课程、${counts.tasks} 项作业、${counts.chapters} 个章节、${counts.exams} 场考试、${counts.notices} 条通知、${counts.materials} 个资料`
        const detail = buildDetail(result)
        const nextStatus: ChaoxingSessionStatus = {
          ...this.status,
          authState: 'authenticated',
          message,
          checkedAt: now,
          lastRunCached: false,
          lastRunStage: 'done',
          lastRunCommitted: true,
          lastOperationId: op.id,
          lastOperationKind: kind,
          lastOperationState: partial ? 'partial' : 'success',
          lastSyncAt: now,
          lastCompleteSyncAt: partial ? (this.status.lastCompleteSyncAt ?? null) : now,
          lastOutcome: partial ? 'partial' : 'success',
          lastOutcomeMessage: message,
          lastOutcomeDetail: detail,
          lastOutcomeAt: now,
          lastCourseRetryOutcome: null,
          lastCourseRetryObservedTaskExternalIds: null,
          syncedCourses: counts.courses,
          syncedTasks: counts.tasks,
          syncedChapters: counts.chapters,
          syncedExams: counts.exams,
          syncedNotices: counts.notices,
          syncedMaterials: counts.materials,
          detail
        }
        this.persistStatus(nextStatus)
        return { counts, message, detail, status: nextStatus }
      })
      this.status = committed.status
      // 本次 COMMIT 的回执必须与后续 Portal 恢复、会话清理和活动槽释放隔离。
      committedResult = { ...committed.status }
      op.committed = true
      this.lastPullAt = Date.now()
      this.onSyncOutcome({
        state: this.status.lastOutcome === 'partial' ? 'partial' : 'success',
        message: committed.message,
        detail: committed.detail,
        lastSuccessAt:
          this.status.lastOutcome === 'partial'
            ? (this.status.lastCompleteSyncAt ?? null)
            : this.status.lastSyncAt,
        operationId: op.id
      })
    } catch (error) {
      if (error instanceof UserFacingError) throw error
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, kind)
      }
      const access = error instanceof ChaoxingAccessError ? error : null
      if (access?.code === 'NOT_LOGGED_IN' || access?.code === 'EXPIRED') {
        // 登录态已不可用，后续 pull 必须重新请求 /base 验证。
        this.resetVerifiedAuth()
      }
      const cancelled =
        access?.code === 'CANCELLED' ||
        op.controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      failed = !cancelled
      const authState =
        access?.code === 'NOT_LOGGED_IN' || access?.code === 'EXPIRED'
          ? this.status.authState === 'authenticated'
            ? 'expired'
            : 'logged_out'
          : this.status.authState
      const failedAt = new Date().toISOString()
      // 已落库的切片不能假装“本地数据未受影响”：取消提示必须诚实说明差异。
      const streamedPartial = streaming.streamed.chunksPersisted > 0
      const failureMessage =
        access?.code === 'BLOCKED'
          ? '学习通要求安全验证，自动同步已停止，请本人在 Portal 处理'
          : access?.code === 'NOT_LOGGED_IN'
            ? '尚未在 Portal 登录学习通'
            : cancelled
              ? streamedPartial
                ? '同步已取消（已读取部分的数据已更新，其余本地数据未受影响）'
                : '同步已取消，本地数据未受影响'
              : '同步失败，本地数据未受影响'
      const failureDetail = error instanceof Error ? error.message : '未知错误'
      this.status = {
        ...this.status,
        authState,
        message: failureMessage,
        checkedAt: failedAt,
        lastRunCached: false,
        lastRunStage: 'pull',
        lastRunCommitted: false,
        lastOperationId: op.id,
        lastOperationKind: kind,
        lastOperationState: cancelled
          ? 'cancelled'
          : access?.code === 'NOT_LOGGED_IN'
            ? 'not_configured'
            : 'failure',
        ...(cancelled
          ? {}
          : {
              lastOutcome:
                access?.code === 'NOT_LOGGED_IN'
                  ? ('not_configured' as const)
                  : ('failure' as const),
              lastOutcomeMessage: failureMessage,
              lastOutcomeDetail: failureDetail,
              lastOutcomeAt: failedAt
            }),
        lastCourseRetryOutcome: null,
        lastCourseRetryObservedTaskExternalIds: null,
        detail: failureDetail
      }
      // 本次操作的终态必须在进入 Portal 恢复前冻结；恢复期间会话被清理、
      // 账号切换或新的同步操作都不得改写原调用方看到的回执。
      terminalResult = { ...this.status }
      if (!cancelled) {
        this.onSyncOutcome({
          state: access?.code === 'NOT_LOGGED_IN' ? 'not_configured' : 'failure',
          message: this.status.message,
          detail: this.status.detail,
          lastSuccessAt: this.status.lastCompleteSyncAt ?? null,
          operationId: op.id
        })
      }
    } finally {
      // 任何情况下都不能留下尾随刷新定时器（完成/取消/账号切换/异常）。
      streaming.dispose()
      if (generation === this.workspaceGeneration) {
        try {
          navigationResult = (await this.navigationGuard?.end(op.id)) ?? null
        } catch {
          navigationResult = { restored: false, message: '同步完成，但原页面恢复失败' }
        }
        this.recordNavigationRestoreNote(navigationResult, committedResult !== null, generation)
      }
      if (this.activeOp?.id === op.id) {
        this.activeOp = null
        this.onProgress({
          phase: failed ? 'failed' : 'done',
          message: committedResult?.message ?? this.status.message,
          current: 0,
          total: 0,
          opId: op.id
        })
      }
    }
    // 已提交或已到达终态的结果是本次调用的不可变回执；即使 Portal 恢复期间
    // 会话被清理，也不能把新会话的 logged_out 状态返回给原调用方。
    return committedResult ?? terminalResult ?? this.getStatus()
  }

  async retryCourse(
    courseId: string,
    options: {
      beforePull?: (signal: AbortSignal) => Promise<void>
      operationId?: string
    } = {}
  ): Promise<ChaoxingSessionStatus> {
    this.throwIfSessionResetting()
    if (this.activeOp || this.preflightOp) {
      throw new UserFacingError('CHAOXING_RETRY_BUSY', '同步正在进行，请稍后自动重试')
    }
    const course = this.store.getCourse(courseId)
    if (!course || course.source !== 'chaoxing' || !course.externalId) {
      throw new UserFacingError('CHAOXING_RETRY_FAILED', '该课程不是学习通同步课程，无法重试')
    }
    if (!this.adapter.pullCourse) {
      throw new UserFacingError('CHAOXING_RETRY_FAILED', '当前适配器不支持单课程重试')
    }
    const op = {
      id: this.nextOperationId('retry_course', options.operationId),
      kind: 'retry_course' as const,
      controller: new AbortController(),
      committed: false
    }
    this.activeOp = op
    const generation = this.workspaceGeneration
    const streaming = this.createStreamingPersister(op, generation)
    const startedAt = new Date().toISOString()
    this.status = {
      ...this.status,
      lastAttemptAt: startedAt,
      lastRunCached: false,
      lastRunStage: 'pull',
      lastRunCommitted: false,
      lastOperationId: op.id,
      lastOperationKind: 'retry_course',
      lastOperationState: 'busy',
      message: `正在重试课程：${course.name}…`
    }
    this.persist()
    this.onProgress({
      phase: 'start',
      message: this.status.message,
      current: 0,
      total: 0,
      opId: op.id
    })
    let navigationResult: SyncNavigationResult | null = null
    let failed = false
    let committedResult: ChaoxingSessionStatus | null = null
    let retryEvidence: {
      outcome: 'success' | 'partial'
      observedTaskExternalIds: string[]
    } | null = null
    try {
      if (options.beforePull) {
        // 单课程重试同样只信任本操作自己的鉴权结果。
        this.activeAuthOpId = op.id
        try {
          await options.beforePull(op.controller.signal)
        } catch (error) {
          if (op.controller.signal.aborted) {
            throw new ChaoxingAccessError('CANCELLED', '同步已取消')
          }
          throw error
        } finally {
          if (this.activeAuthOpId === op.id) this.activeAuthOpId = null
        }
      }
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, 'retry_course')
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      await this.navigationGuard?.begin(op.id)
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, 'retry_course')
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      // 单课程重试只复用本操作刚完成的鉴权检查；课表与作业详情永不跳过。
      const auth = this.hasFreshVerifiedAuth(op.id, generation)
      const pullOptions: ChaoxingPullOptions = {
        skipSessionCheck: auth !== null,
        ...(auth ? { verifiedUid: auth.uid } : {}),
        onChunk: streaming.onChunk
      }
      const result = await this.adapter.pullCourse(
        course.externalId,
        op.controller.signal,
        pullOptions
      )
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, 'retry_course')
      }
      if (op.controller.signal.aborted) {
        throw new ChaoxingAccessError('CANCELLED', '同步已取消')
      }
      this.setOperationStatus(op.id, 'retry_course', 'persist', false)
      const committed = this.store.runInTransaction(() => {
        const counts = this.persistResult(
          result,
          streaming.streamed.chunksPersisted > 0 ? streaming.streamed : null
        )
        const materialCount = (result.materials ?? []).reduce(
          (sum, group) => sum + group.items.length,
          0
        )
        const now = new Date().toISOString()
        const partial = result.errors.length > 0 || result.warnings.length > 0
        const detail = buildDetail(result)
        const nextStatus: ChaoxingSessionStatus = {
          ...this.status,
          authState: 'authenticated',
          message: partial
            ? `课程重试完成：${course.name}，${counts.tasks} 项作业、${counts.chapters} 个章节、${materialCount} 个资料；部分数据读取失败`
            : `课程重试完成：${course.name}，${counts.tasks} 项作业、${counts.chapters} 个章节、${materialCount} 个资料`,
          checkedAt: now,
          lastRunCached: false,
          lastRunStage: 'done',
          lastRunCommitted: true,
          lastOperationId: op.id,
          lastOperationKind: 'retry_course',
          lastOperationState: partial ? 'partial' : 'success',
          // 单课程重试只记录本次单课结果与本次回读到的作业标识，不覆盖全量同步状态。
          lastCourseRetryOutcome: partial ? 'partial' : 'success',
          lastCourseRetryObservedTaskExternalIds: counts.observedTaskExternalIds,
          detail
        }
        this.persistStatus(nextStatus)
        return { counts, partial, status: nextStatus }
      })
      this.status = committed.status
      committedResult = { ...committed.status }
      op.committed = true
      const { counts, partial } = committed
      retryEvidence = {
        outcome: partial ? 'partial' : 'success',
        observedTaskExternalIds: counts.observedTaskExternalIds
      }
      // 单课程重试是局部操作，不更新全局 SyncStatus，避免覆盖上一次全量同步结果。
    } catch (error) {
      failed = true
      if (error instanceof UserFacingError) throw error
      if (generation !== this.workspaceGeneration) {
        return this.staleOperationStatus(op.id, 'retry_course')
      }
      const access = error instanceof ChaoxingAccessError ? error : null
      if (access?.code === 'NOT_LOGGED_IN' || access?.code === 'EXPIRED') {
        // 登录态已不可用：后续 pull 必须重新请求 /base，且不得保留旧账号 UID。
        this.resetVerifiedAuth()
      }
      const cancelled =
        access?.code === 'CANCELLED' ||
        op.controller.signal.aborted ||
        (error instanceof Error && error.name === 'AbortError')
      this.status = {
        ...this.status,
        message:
          access?.code === 'BLOCKED'
            ? '学习通要求安全验证，自动同步已停止，请本人在 Portal 处理'
            : cancelled
              ? streaming.streamed.chunksPersisted > 0
                ? '同步已取消（已读取部分的数据已更新，其余本地数据未受影响）'
                : '同步已取消，本地数据未受影响'
              : '课程重试失败，本地数据未受影响',
        checkedAt: new Date().toISOString(),
        lastRunCached: false,
        lastRunStage: 'done',
        lastRunCommitted: false,
        lastOperationId: op.id,
        lastOperationKind: 'retry_course',
        lastOperationState: cancelled ? 'cancelled' : 'failure',
        lastCourseRetryOutcome: cancelled ? 'cancelled' : 'failure',
        lastCourseRetryObservedTaskExternalIds: null,
        detail: error instanceof Error ? error.message : '未知错误'
      }
      if (cancelled) return this.getStatus()
      throw new UserFacingError('CHAOXING_RETRY_FAILED', this.status.message)
    } finally {
      // 任何情况下都不能留下尾随刷新定时器（完成/取消/账号切换/异常）。
      streaming.dispose()
      if (generation === this.workspaceGeneration) {
        try {
          navigationResult = (await this.navigationGuard?.end(op.id)) ?? null
        } catch {
          navigationResult = { restored: false, message: '同步完成，但原页面恢复失败' }
        }
        this.recordNavigationRestoreNote(navigationResult, committedResult !== null, generation)
      }
      if (this.activeOp?.id === op.id) {
        this.activeOp = null
        this.onProgress({
          phase: failed ? 'failed' : 'done',
          message: committedResult?.message ?? this.status.message,
          current: 0,
          total: 0,
          opId: op.id
        })
      }
    }
    const resultStatus = committedResult ?? this.getStatus()
    return retryEvidence
      ? {
          ...resultStatus,
          lastCourseRetryOutcome: retryEvidence.outcome,
          lastCourseRetryObservedTaskExternalIds: retryEvidence.observedTaskExternalIds
        }
      : resultStatus
  }

  /**
   * Portal 恢复失败的事实必须让用户看到，但两件事不能发生：
   * - 已提交的 committedResult 是不可变回执，不能在恢复阶段被回写；
   * - 会话代次已变化（清理 / 账号切换）时不得写入新账号的状态。
   */
  private recordNavigationRestoreNote(
    navigationResult: SyncNavigationResult | null,
    committed: boolean,
    generation: number
  ): void {
    if (generation !== this.workspaceGeneration) return
    if (!committed) {
      if (navigationResult?.message) {
        this.status = {
          ...this.status,
          detail: appendDetail(this.status.detail, navigationResult.message)
        }
      }
      this.persist()
      return
    }
    if (navigationResult && !navigationResult.restored && navigationResult.message) {
      this.status = {
        ...this.status,
        detail: appendDetail(this.status.detail, navigationResult.message)
      }
      this.persist()
    }
  }

  /**
   * 最终提交：把本次 pull 的完整结果写入数据库。`streamed` 非空说明同步过程中
   * 已经逐切片落库过，这里只补写未流式（或流式失败）的切片，并用同样的规则
   * 重算计数，保证状态回执与一次性提交完全等价。
   */
  private persistResult(
    result: ChaoxingPullResult,
    streamed: StreamedPersistState | null = null
  ): PersistCounts {
    for (const warning of streamed?.warnings ?? []) {
      if (!result.warnings.includes(warning)) result.warnings.push(warning)
    }
    const courseIdMap = new Map<string, string>()
    const courses = result.courses.length
    // 课程切片只写课程本体；课表切片缺失时需要再补一次（连同课表一起写入）。
    const needsCourseWrite = !streamed?.courses || (Boolean(result.schedule) && !streamed.schedule)
    if (needsCourseWrite) {
      this.persistCoursesList(result.courses, result.schedule, courseIdMap)
    } else {
      for (const bundle of result.courses) {
        const existing = this.store.findCourseByExternalId('chaoxing', bundle.externalId)
        if (existing) courseIdMap.set(bundle.externalId, existing.id)
      }
    }

    let tasks = 0
    let observedTaskExternalIds: string[] = []
    if (streamed) {
      const remainingTasks = result.tasks.filter(
        (task) => !streamed.taskCourses.has(task.courseExternalId)
      )
      const persisted = this.persistTaskList(
        remainingTasks,
        result.checkedAt,
        courseIdMap,
        result.warnings
      )
      tasks = streamed.taskCount + persisted.count
      observedTaskExternalIds = [
        ...streamed.observedTaskExternalIds,
        ...persisted.observedTaskExternalIds
      ]
    } else {
      const persisted = this.persistTaskList(
        result.tasks,
        result.checkedAt,
        courseIdMap,
        result.warnings
      )
      tasks = persisted.count
      observedTaskExternalIds = persisted.observedTaskExternalIds
    }

    const exams = streamed?.exams ? streamed.examCount : this.persistExamsList(result.exams ?? [])

    let chapters = 0
    if (streamed) {
      const remainingChapters = (result.chapters ?? []).filter(
        (bundle) => !streamed.chapterCourses.has(bundle.courseExternalId)
      )
      chapters = streamed.chapterCount + this.persistChaptersList(remainingChapters, courseIdMap)
    } else {
      chapters = this.persistChaptersList(result.chapters ?? [], courseIdMap)
    }

    const notices = Math.max(
      streamed?.notices
        ? streamed.noticeCount
        : this.persistNoticesList(
            result.notices ?? [],
            result.courses.map((course) => course.name)
          ),
      this.store.listNotices().length
    )

    let materialUpserts = 0
    if (streamed) {
      const remainingMaterials = (result.materials ?? []).filter(
        (group) => !streamed.materialCourses.has(group.courseExternalId)
      )
      materialUpserts =
        streamed.materialCount + this.persistMaterialsList(remainingMaterials, courseIdMap)
    } else {
      materialUpserts = this.persistMaterialsList(result.materials ?? [], courseIdMap)
    }
    const materials = Math.max(materialUpserts, this.store.listMaterials().length)

    return {
      courses,
      tasks,
      exams,
      chapters,
      notices,
      materials,
      observedTaskExternalIds
    }
  }

  /** 课程列表落库（可选写入课表）。增量切片与最终提交共用，避免两套逻辑漂移。 */
  private persistCoursesList(
    courses: ChaoxingPullResult['courses'],
    schedule: ChaoxingPullResult['schedule'],
    courseIdMap: Map<string, string>
  ): number {
    if (courses.length > 0) {
      // 真实数据到达后移除演示种子，避免“同步成功但界面仍显示演示课程”。
      this.store.clearDemoData()
    }
    let persisted = 0
    for (const bundle of courses) {
      const { course } = this.store.upsertProviderCourse(
        {
          externalId: bundle.externalId,
          name: bundle.name,
          teacher: bundle.teacher,
          sourceUrl: bundle.sourceUrl,
          clazzId: bundle.clazzId,
          ...(bundle.className ? { className: bundle.className } : {}),
          ...(schedule
            ? {
                schedule: bundle.schedule,
                semesterStart: schedule.semesterStart,
                maxWeek: schedule.maxWeek
              }
            : {})
        },
        'chaoxing'
      )
      courseIdMap.set(bundle.externalId, course.id)
      persisted += 1
    }
    return persisted
  }

  /** 作业列表落库（DATA-012 三态 + 身份冲突解析）。切片与最终提交共用。 */
  private persistTaskList(
    tasks: ChaoxingPullResult['tasks'],
    checkedAt: string,
    courseIdMap: Map<string, string>,
    warnings: string[]
  ): { count: number; observedTaskExternalIds: string[] } {
    const reminderOffsets = this.store.getSettings().defaultReminderOffsets
    // 同一作业可能在列表页出现多次（桌面/移动两套 DOM）。这里按 externalId 去重，
    // 但同一教学班内“无平台 ID 的同名作业”会得到相同 externalId：此时必须按页面
    // 稳定参数区分并显式报告冲突，不能由 Map 静默保留最后一条。
    const resolved = resolveTaskIdentityConflicts(tasks, (baseId) => {
      return this.store
        .listTasks()
        .filter(
          (task) =>
            task.source === 'chaoxing' &&
            typeof task.externalId === 'string' &&
            (task.externalId === baseId || task.externalId.startsWith(`${baseId}:`))
        )
        .map((task) => ({
          externalId: task.externalId as string,
          sourceUrl: task.sourceUrl,
          ...(task.platformStatus ? { platformStatus: task.platformStatus } : {})
        }))
    })
    for (const warning of resolved.warnings) {
      if (!warnings.includes(warning)) warnings.push(warning)
    }
    const uniqueTasks = resolved.records
    const observedTaskExternalIds: string[] = []
    let count = 0
    for (const record of uniqueTasks) {
      observedTaskExternalIds.push(record.externalId)
      const existing = this.store.findTaskByExternalId('chaoxing', record.externalId)
      const detailRead = record.detailRead !== false
      const keepExistingDueAt =
        (!detailRead || isDueAtUnknown(record.dueAt)) && existing && !isDueAtUnknown(existing.dueAt)
          ? existing.dueAt
          : record.dueAt
      // DATA-012：按“未读取 / 读到有效值 / 平台明确为空”三态决定是否覆盖旧值。
      // 没有 fieldStates 的旧夹具只能按“实际有值才视为已读取”保守处理；
      // detailRead 不能单独证明所有字段都已可靠读取（CP3-04）。
      const states = record.fieldStates ?? {
        score: record.score !== null ? ('present' as const) : ('unread' as const),
        fullScore: record.fullScore !== null ? ('present' as const) : ('unread' as const),
        teacherFeedback:
          record.teacherFeedback !== null && record.teacherFeedback.trim().length > 0
            ? ('present' as const)
            : ('unread' as const),
        submittedAt: record.submittedAt !== null ? ('present' as const) : ('unread' as const),
        deadline: !isDueAtUnknown(record.dueAt) ? ('present' as const) : ('unread' as const),
        attachments: record.attachments.length > 0 ? ('present' as const) : ('unread' as const)
      }
      const score = resolveObservedField(
        { state: states.score, value: record.score },
        existing?.score
      )
      const fullScore = resolveObservedField(
        { state: states.fullScore, value: record.fullScore },
        existing?.fullScore
      )
      const teacherFeedback = resolveObservedField(
        { state: states.teacherFeedback, value: record.teacherFeedback },
        existing?.teacherFeedback
      )
      const promptSummary = record.promptSummary
      const canUpdatePrompt =
        typeof promptSummary === 'string' &&
        (record.fieldStates?.promptSummary ?? 'present') === 'present'
      const submittedAt = resolveObservedField(
        { state: states.submittedAt, value: record.submittedAt },
        existing?.submittedAt
      )
      const attachments = resolveObservedAttachments(
        { state: states.attachments, value: record.attachments },
        existing?.attachments
      )
      this.store.upsertImportedTask(
        {
          title: record.title,
          description:
            (!detailRead || record.description.trim().length === 0) && existing !== null
              ? existing.description
              : record.description,
          courseId: courseIdMap.get(record.courseExternalId) ?? null,
          priority: 'medium',
          kind: 'homework',
          status: isPlatformTaskDone(record.platformStatusKind) ? 'done' : 'todo',
          dueAt: keepExistingDueAt,
          reminderOffsets,
          sourceUrl: record.sourceUrl ?? existing?.sourceUrl ?? null
        },
        {
          externalId: record.externalId,
          source: 'chaoxing',
          sourceUpdatedAt: checkedAt,
          platformStatus: record.platformStatus,
          platformStatusKind: record.platformStatusKind,
          ...(record.submissionClosed !== undefined
            ? { submissionClosed: record.submissionClosed }
            : {}),
          ...(submittedAt !== undefined ? { submittedAt } : {}),
          ...(score !== undefined ? { score } : {}),
          ...(fullScore !== undefined ? { fullScore } : {}),
          ...(teacherFeedback !== undefined ? { teacherFeedback } : {}),
          ...(canUpdatePrompt ? { promptSummary } : {}),
          ...(attachments !== undefined ? { attachments } : {})
        }
      )
      count += 1
    }
    return { count, observedTaskExternalIds }
  }

  private persistMaterialsList(
    groups: NonNullable<ChaoxingPullResult['materials']>,
    courseIdMap: Map<string, string>
  ): number {
    let count = 0
    for (const group of groups) {
      const courseId = courseIdMap.get(group.courseExternalId)
      if (!courseId) continue
      if (group.incomplete === true) {
        // 本次资料页读取不完整（分页被截断/某页失败）：绝不能用更小的集合
        // 覆盖一份更完整的本地列表，否则一次瞬时失败会“删掉”用户资料。
        const existingCount = this.store
          .listMaterials()
          .filter((item) => item.courseId === courseId).length
        if (existingCount > group.items.length) continue
      }
      count += this.store.replaceProviderMaterials(courseId, group.items, 'chaoxing')
    }
    return count
  }

  private persistNoticesList(
    notices: NonNullable<ChaoxingPullResult['notices']>,
    courseNames: readonly string[]
  ): number {
    const knownCourseNames = Array.from(
      new Set([...courseNames, ...this.store.listCourses().map((course) => course.name)])
    )
    let count = 0
    for (const notice of notices) {
      const courseName = resolveNoticeCourseName({
        title: notice.title,
        body: notice.body,
        sender: notice.sender,
        currentCourseName: notice.courseName,
        knownCourseNames
      })
      this.store.upsertProviderNotice(
        {
          ...notice,
          courseName,
          category: courseName ? 'course' : notice.category === 'system' ? 'system' : 'notice'
        },
        'chaoxing'
      )
      count += 1
    }
    return count
  }

  private persistChaptersList(
    bundles: NonNullable<ChaoxingPullResult['chapters']>,
    courseIdMap: Map<string, string>
  ): number {
    let chapters = 0
    for (const bundle of bundles) {
      const courseId = courseIdMap.get(bundle.courseExternalId)
      if (!courseId) continue
      // 不在这里物理删除 study_points。total 为 0 可能是“明确无任务点”，
      // 也可能是页面未完整加载；无法可靠区分时必须保留已有学习点和本地状态。
      const existingChapters = this.store
        .listChapters()
        .filter((item) => item.courseId === courseId)

      for (const chapter of bundle.chapters) {
        const existingChapter = existingChapters.find(
          (item) => item.externalId === chapter.externalId
        )
        // 全量同步不扫描章节附件；已有附件在本次结果为空时保留，避免被覆盖丢失。
        const sections = chapter.contentSections.map((section) => {
          const existingSection = existingChapter?.sections.find(
            (item) => item.number === section.number
          )
          return {
            ...section,
            resources:
              section.resources.length > 0 ? section.resources : (existingSection?.resources ?? [])
          }
        })

        const { chapter: stored } = this.store.upsertSnapshotChapter(
          {
            courseId,
            externalId: chapter.externalId,
            title: chapter.title,
            sortOrder: chapter.sortOrder,
            progress: chapter.progress,
            sourceUrl: bundle.sourceUrl,
            sections
          },
          'chaoxing'
        )
        for (const section of chapter.sections) {
          this.store.upsertSnapshotPoint(
            {
              chapterId: stored.id,
              courseId,
              externalId: section.externalId,
              title: section.title,
              kind: section.kind,
              completed: section.completed,
              durationMinutes: null,
              sortOrder: section.sortOrder
            },
            'chaoxing'
          )
        }
        chapters += 1
      }
    }
    return chapters
  }

  private persistExamsList(exams: NonNullable<ChaoxingPullResult['exams']>): number {
    let count = 0
    for (const record of exams) {
      this.store.upsertProviderExam(
        {
          externalId: record.externalId,
          title: record.title,
          courseName: record.courseName,
          startAt: record.startAt,
          endAt: record.endAt,
          durationMinutes: record.durationMinutes,
          examStatus: record.examStatus,
          answerStatus: record.answerStatus,
          score: record.score,
          mode: record.mode,
          sourceUrl: record.sourceUrl
        },
        'chaoxing'
      )
      count += 1
    }
    return count
  }

  private readStatus(): ChaoxingSessionStatus {
    const raw = this.store.getMeta(STATUS_META_KEY)
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<ChaoxingSessionStatus>
        if (
          parsed.authState === 'unknown' ||
          parsed.authState === 'logged_out' ||
          parsed.authState === 'authenticated' ||
          parsed.authState === 'expired'
        ) {
          const checkedAt = typeof parsed.checkedAt === 'string' ? parsed.checkedAt : null
          const stale = checkedAt !== null && Date.now() - Date.parse(checkedAt) > STATUS_MAX_AGE_MS
          const authState =
            stale && parsed.authState === 'authenticated' ? 'expired' : parsed.authState
          const loggedOut = authState === 'logged_out'
          const lastOutcome =
            parsed.lastOutcome === 'success' ||
            parsed.lastOutcome === 'partial' ||
            parsed.lastOutcome === 'failure' ||
            parsed.lastOutcome === 'not_configured' ||
            parsed.lastOutcome === 'cancelled' ||
            parsed.lastOutcome === 'too_late'
              ? parsed.lastOutcome
              : null
          return {
            authState,
            connection: 'web_session',
            message: stale
              ? '上次登录检查已超过 12 小时，请重新检查'
              : (parsed.message ?? '尚未检查学习通连接'),
            displayName: loggedOut ? null : (parsed.displayName ?? null),
            school: loggedOut ? null : (parsed.school ?? null),
            studentId: loggedOut ? null : (parsed.studentId ?? null),
            avatarUrl: loggedOut ? null : (parsed.avatarUrl ?? null),
            checkedAt,
            lastSyncAt: parsed.lastSyncAt ?? null,
            lastCompleteSyncAt: parsed.lastCompleteSyncAt ?? null,
            lastAttemptAt: parsed.lastAttemptAt ?? null,
            lastOutcome,
            lastOutcomeMessage: parsed.lastOutcomeMessage ?? null,
            lastOutcomeDetail: parsed.lastOutcomeDetail ?? null,
            lastOutcomeAt: parsed.lastOutcomeAt ?? null,
            lastCourseRetryOutcome: parsed.lastCourseRetryOutcome ?? null,
            lastCourseRetryObservedTaskExternalIds:
              parsed.lastCourseRetryObservedTaskExternalIds ?? null,
            lastRunCached: parsed.lastRunCached ?? null,
            lastRunStage: parsed.lastRunStage ?? null,
            lastRunCommitted: parsed.lastRunCommitted ?? null,
            lastOperationId: parsed.lastOperationId ?? null,
            lastOperationKind:
              parsed.lastOperationKind === 'manual_sync' ||
              parsed.lastOperationKind === 'auto_sync' ||
              parsed.lastOperationKind === 'retry_course' ||
              parsed.lastOperationKind === 'submit_verify' ||
              parsed.lastOperationKind === 'auth_check'
                ? parsed.lastOperationKind
                : null,
            lastOperationState: parsed.lastOperationState ?? null,
            userDisconnected: parsed.userDisconnected === true,
            syncedCourses: parsed.syncedCourses ?? 0,
            syncedTasks: parsed.syncedTasks ?? 0,
            syncedChapters: parsed.syncedChapters ?? 0,
            syncedExams: parsed.syncedExams ?? 0,
            syncedNotices: parsed.syncedNotices ?? 0,
            syncedMaterials: parsed.syncedMaterials ?? 0,
            transport: parsed.transport ?? 'none',
            httpStatus: parsed.httpStatus ?? null,
            cookieDomainCount: parsed.cookieDomainCount ?? 0,
            detail: parsed.detail ?? null
          }
        }
      } catch {
        // 损坏的状态按未知处理，不影响本地数据。
      }
    }
    return {
      authState: 'unknown',
      connection: 'web_session',
      message: '尚未检查学习通连接',
      displayName: null,
      school: null,
      studentId: null,
      avatarUrl: null,
      checkedAt: null,
      lastSyncAt: null,
      lastCompleteSyncAt: null,
      lastAttemptAt: null,
      lastOutcome: null,
      lastOutcomeMessage: null,
      lastOutcomeDetail: null,
      lastOutcomeAt: null,
      lastCourseRetryOutcome: null,
      lastCourseRetryObservedTaskExternalIds: null,
      lastRunCached: null,
      lastRunStage: null,
      lastRunCommitted: null,
      lastOperationId: null,
      lastOperationKind: null,
      lastOperationState: null,
      userDisconnected: false,
      syncedCourses: 0,
      syncedTasks: 0,
      syncedChapters: 0,
      syncedExams: 0,
      syncedNotices: 0,
      syncedMaterials: 0,
      transport: 'none',
      httpStatus: null,
      cookieDomainCount: 0,
      detail: null
    }
  }

  async fetchCourseScoreOverview(
    courseId: string,
    options: { beforePull?: (signal: AbortSignal) => Promise<void>; signal?: AbortSignal } = {}
  ): Promise<CourseScoreOverviewDto> {
    const course = this.store.getCourse(courseId)
    const checkedAt = new Date().toISOString()
    if (this.store.readOnly) {
      return (
        this.store.getCourseScoreOverview(courseId) ?? {
          courseKey: course?.externalId ?? courseId,
          availability: 'unavailable',
          checkedAt,
          overallScore: null,
          maxScore: null,
          progressPercent: null,
          weights: [],
          warnings: ['当前为只读历史工作区，仅展示已缓存的成绩概览。']
        }
      )
    }
    this.throwIfSessionResetting()
    const generation = this.workspaceGeneration
    const signal = options.signal ?? new AbortController().signal
    const checkCurrentWorkspace = (): void => {
      if (signal.aborted || generation !== this.workspaceGeneration) {
        throw new ChaoxingAccessError('CANCELLED', '课程成绩查询已取消')
      }
    }
    if (!course || course.source !== 'chaoxing' || !course.externalId) {
      return {
        courseKey: course?.externalId ?? courseId,
        availability: 'unavailable',
        checkedAt,
        overallScore: null,
        maxScore: null,
        progressPercent: null,
        weights: [],
        warnings: ['该课程不是学习通同步课程，无法拉取平时分权重与成绩构成。']
      }
    }
    const parts = course.externalId.split(':')
    const platformCourseId = parts[0]?.trim() ?? ''
    const clazzId = (course.clazzId ?? parts[1] ?? '').trim()
    if (!platformCourseId || !clazzId) {
      return {
        courseKey: course.externalId,
        availability: 'unavailable',
        checkedAt,
        overallScore: null,
        maxScore: null,
        progressPercent: null,
        weights: [],
        warnings: ['课程缺少平台 courseId/clazzId，请先重新同步课程。']
      }
    }
    if (!this.adapter.fetchCourseScoreOverview) {
      return {
        courseKey: `${platformCourseId}:${clazzId}`,
        availability: 'unavailable',
        checkedAt,
        overallScore: null,
        maxScore: null,
        progressPercent: null,
        weights: [],
        warnings: ['当前适配器未启用成绩构成查询。']
      }
    }
    let cpi = ''
    try {
      cpi = new URL(course.sourceUrl ?? '').searchParams.get('cpi') ?? ''
    } catch {
      cpi = ''
    }
    checkCurrentWorkspace()
    await options.beforePull?.(signal)
    checkCurrentWorkspace()
    const result = await this.adapter.fetchCourseScoreOverview(
      {
        courseId: platformCourseId,
        clazzId,
        ...(cpi ? { cpi } : {}),
        courseName: course.name,
        userId: this.status.studentId ?? null
      },
      signal
    )
    checkCurrentWorkspace()
    if (
      !this.store.readOnly &&
      (result.availability === 'ok' || result.availability === 'partial')
    ) {
      this.store.upsertCourseScoreOverview(courseId, result)
    }
    return result
  }

  private abortTaskDetailRequests(): void {
    for (const controller of this.taskDetailRequests.values()) controller.abort()
  }

  async refreshTaskDetail(
    taskId: string,
    options: { beforePull?: (signal: AbortSignal) => Promise<void> } = {}
  ): Promise<Task> {
    this.throwIfSessionResetting()
    if (this.store.readOnly) {
      throw new UserFacingError('WORKSPACE_READ_ONLY', '当前为只读历史工作区。')
    }
    const task = this.store.getTask(taskId)
    if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
    if (task.source !== 'chaoxing' || !task.sourceUrl || !task.externalId) {
      throw new UserFacingError('TASK_DETAIL_UNAVAILABLE', '该任务没有可刷新的学习通作业详情。')
    }
    if (!this.adapter.fetchTaskDetail) {
      throw new UserFacingError('TASK_DETAIL_UNAVAILABLE', '当前无法读取学习通作业详情。')
    }
    if (this.taskDetailRequests.has(taskId)) {
      throw new UserFacingError('TASK_DETAIL_BUSY', '该任务正在刷新，请稍候。')
    }
    const controller = new AbortController()
    const { signal } = controller
    this.taskDetailRequests.set(taskId, controller)
    try {
      await options.beforePull?.(signal)
      if (signal.aborted) throw new ChaoxingAccessError('CANCELLED', '作业详情刷新已取消')
      const result = await this.adapter.fetchTaskDetail(task.sourceUrl, signal)
      if (signal.aborted) throw new ChaoxingAccessError('CANCELLED', '作业详情刷新已取消')
      const current = this.store.getTask(taskId)
      if (current?.externalId !== task.externalId || current.sourceUrl !== task.sourceUrl) {
        throw new UserFacingError('TASK_DETAIL_CHANGED', '该任务已更新，请重新打开后刷新。')
      }
      const { detail, checkedAt } = result
      if (current.sourceUpdatedAt && Date.parse(current.sourceUpdatedAt) > Date.parse(checkedAt)) {
        return current
      }
      const now = new Date(checkedAt)
      const dueAt =
        (detail.fields.deadline === 'present' && resolveDeadline(detail.deadlineText, now)) ||
        current.dueAt
      const submissionClosed =
        current.platformStatusKind === 'not_submitted' || current.platformStatusKind === 'unknown'
          ? (result.submissionClosed ??
            detectHomeworkSubmissionClosed({
              listStatus: current.platformStatus,
              finalUrl: result.finalUrl,
              detailHtml: result.body,
              dueAt,
              now
            }))
          : undefined
      const score = resolveObservedField(
        { state: detail.fields.score, value: detail.score },
        current.score
      )
      const fullScore = resolveObservedField(
        {
          state: detail.fields.fullScore,
          value: detail.fullScore === null ? null : String(detail.fullScore)
        },
        current.fullScore
      )
      const submittedAtValue = resolveDeadline(
        detail.submittedAtText?.replace(/(\d{2}:\d{2}):\d{2}$/, '$1') ?? null,
        now
      )
      const submittedAt = resolveObservedField(
        {
          state:
            detail.fields.submittedAt === 'present' && submittedAtValue === null
              ? 'unread'
              : detail.fields.submittedAt,
          value: submittedAtValue
        },
        current.submittedAt
      )
      const teacherFeedback = resolveObservedField(
        { state: detail.fields.teacherFeedback, value: detail.teacherFeedback },
        current.teacherFeedback
      )
      const promptSummary = detail.fields.promptSummary === 'present' ? detail.promptSummary : null
      const attachments = resolveObservedAttachments(
        { state: detail.fields.attachments, value: detail.attachments },
        current.attachments
      )
      return this.store.upsertImportedTask(
        {
          title: current.title,
          description: current.description,
          courseId: current.courseId,
          priority: current.priority,
          kind: current.kind,
          dueAt,
          reminderOffsets: current.reminders.map((reminder) => reminder.offsetMinutes)
        },
        {
          source: 'chaoxing',
          externalId: task.externalId,
          sourceUpdatedAt: checkedAt,
          ...(submissionClosed !== undefined ? { submissionClosed } : {}),
          ...(score !== undefined ? { score } : {}),
          ...(fullScore !== undefined ? { fullScore } : {}),
          ...(submittedAt !== undefined ? { submittedAt } : {}),
          ...(teacherFeedback !== undefined ? { teacherFeedback } : {}),
          ...(promptSummary ? { promptSummary } : {}),
          ...(attachments !== undefined ? { attachments } : {})
        }
      ).task
    } finally {
      this.taskDetailRequests.delete(taskId)
    }
  }

  async fetchPdfPreview(objectId: string): Promise<AnanasPdfPreviewDto | null> {
    if (!this.adapter.fetchPdfPreview) return null
    return this.adapter.fetchPdfPreview(objectId)
  }

  private persistStatus(status: ChaoxingSessionStatus): void {
    this.store.setMeta(STATUS_META_KEY, JSON.stringify(status))
  }

  private persist(): void {
    this.persistStatus(this.status)
  }
}

function isIdentityWarning(warning: string): boolean {
  return /identity_(?:unknown|conflict)|标识冲突|无法确认|身份不一致|缺少可靠平台 ID/.test(warning)
}

export function buildDetail(result: ChaoxingPullResult): string | null {
  const parts: string[] = []
  if (result.errors.length > 0) {
    const shown = result.errors.slice(0, 5).join('；')
    const omitted =
      result.errors.length > 5 ? `；另有 ${result.errors.length - 5} 条失败未显示` : ''
    parts.push(`失败：${shown}${omitted}`)
  }
  if (result.warnings.length > 0) {
    // 身份类警告优先展示，不能因为普通读取警告过多而被截掉。
    const identityWarnings = result.warnings.filter(isIdentityWarning)
    const otherWarnings = result.warnings.filter((warning) => !isIdentityWarning(warning))
    if (identityWarnings.length > 0) {
      parts.push(`身份提示：${identityWarnings.join('；')}`)
    }
    if (otherWarnings.length > 0) {
      parts.push(`提示：${otherWarnings.join('；')}`)
    }
  }
  return parts.length > 0 ? parts.join('。') : null
}

function appendDetail(detail: string | null, message: string): string {
  return detail ? `${detail}；${message}` : message
}
