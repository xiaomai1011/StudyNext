import type {
  AnanasPdfPreviewDto,
  ChaoxingAvatarUpdatedEvent,
  ChaoxingSessionStatus,
  CourseScoreOverviewDto,
  SyncDataUpdatedEvent,
  SyncOperationKind,
  SyncOperationState,
  SyncProgressEvent,
  SyncState,
  Task
} from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { StudyNextStore } from '../../storage/store'
import type { SyncNavigationGuard, SyncNavigationResult } from '../../portal/service'
import { ChaoxingAccessError, ChaoxingSessionAdapter } from './adapter'
import type { ChaoxingAdapterLike, ChaoxingPullOptions } from './adapter'
import { fetchCourseScoreOverview } from './service/course-scores'
import { persistResult } from './service/persistence'
import { appendDetail, buildDetail, persistStatus, readStatus } from './service/status'
import { buildTerminalTaskDetailSkip, createStreamingPersister } from './service/streaming'
import { persistTaskDetail } from './service/task-detail'

export { buildDetail }

const SHORT_CACHE_MS = 5 * 60 * 1000
const AVATAR_LOAD_TIMEOUT_MS = 3_000
/** 刚完成的鉴权检查可以复用：pull 内重复请求 /base 是纯损耗。 */
const RECENT_AUTH_CHECK_TTL_MS = 15_000
/** 课表在全量同步之间变化很小；6 小时内可复用上次课表结果。 */
const SCHEDULE_TTL_MS = 6 * 60 * 60 * 1000
const CHAOXING_SCHEDULE_SYNCED_AT_META_KEY = 'chaoxing_schedule_synced_at'
/** 上次课表对应的课程集合签名；课程增删必须让课表缓存失效。 */
const CHAOXING_SCHEDULE_COURSE_SIGNATURE_META_KEY = 'chaoxing_schedule_course_signature'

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
    this.status = readStatus(this.store)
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
    const shouldSkipTaskDetail = force ? undefined : buildTerminalTaskDetailSkip(this.store)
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
  private createStreamingPersister(
    op: { id: string; controller: AbortController },
    generation: number
  ) {
    return createStreamingPersister(this.store, op, {
      isCurrentWorkspace: () => generation === this.workspaceGeneration,
      isSessionResetting: () => this.sessionResetting,
      onDataUpdated: (event) => this.onDataUpdated?.(event)
    })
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
      detail: null,
      challengeUrl: null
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
        challengeUrl: authState === 'logged_out' ? null : (this.status.challengeUrl ?? null),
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
      const blocked = error instanceof ChaoxingAccessError && error.code === 'BLOCKED'
      callStatus = {
        ...this.status,
        authState: 'unknown',
        message: blocked
          ? '学习通要求安全验证，自动同步已停止，请本人在 Portal 处理'
          : '无法确认学习通登录状态',
        challengeUrl: blocked
          ? (error.challengeUrl ?? this.status.challengeUrl ?? null)
          : (this.status.challengeUrl ?? null),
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
        const counts = persistResult(
          this.store,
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
          challengeUrl: null,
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
        persistStatus(this.store, nextStatus)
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
        detail: failureDetail,
        challengeUrl:
          access?.code === 'BLOCKED'
            ? (access.challengeUrl ?? null)
            : cancelled
              ? (this.status.challengeUrl ?? null)
              : null
      }
      this.persist()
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
        const counts = persistResult(
          this.store,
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
          challengeUrl: null,
          detail
        }
        persistStatus(this.store, nextStatus)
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
        detail: error instanceof Error ? error.message : '未知错误',
        challengeUrl:
          access?.code === 'BLOCKED'
            ? (access.challengeUrl ?? null)
            : (this.status.challengeUrl ?? null)
      }
      this.persist()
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

  fetchCourseScoreOverview(
    courseId: string,
    options: { beforePull?: (signal: AbortSignal) => Promise<void>; signal?: AbortSignal } = {}
  ): Promise<CourseScoreOverviewDto> {
    return fetchCourseScoreOverview(this.store, this.adapter, courseId, options, {
      begin: () => {
        this.throwIfSessionResetting()
        const generation = this.workspaceGeneration
        return (signal) => {
          if (signal.aborted || generation !== this.workspaceGeneration) {
            throw new ChaoxingAccessError('CANCELLED', '课程成绩查询已取消')
          }
        }
      },
      studentId: () => this.status.studentId ?? null
    })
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
      return persistTaskDetail(this.store, current, task.externalId, result)
    } finally {
      this.taskDetailRequests.delete(taskId)
    }
  }

  async fetchPdfPreview(objectId: string): Promise<AnanasPdfPreviewDto | null> {
    if (!this.adapter.fetchPdfPreview) return null
    return this.adapter.fetchPdfPreview(objectId)
  }

  private persist(): void {
    persistStatus(this.store, this.status)
  }
}
