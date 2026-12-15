import type {
  JwxtCaptureKind,
  JwxtModulePayload,
  JwxtPagePreview,
  JwxtSyncProgress
} from '@shared/jwxt-contract'
import { normalizeJwxtBaseUrl, normalizeJwxtTrustedDomains } from '@shared/jwxt-url'
import type {
  AppSettings,
  JwxtCourseLink,
  JwxtOpenLoginOptions,
  JwxtSnapshot,
  JwxtStatus
} from '@shared/types'
import { jwxtLoginEntryUrlSchema } from '@shared/validation'
import { UserFacingError } from '../../lib/errors'
import type { JwxtPortalController } from '../../portal/jwxt-portal'
import { createEmptyJwxtStatus } from '../../storage/domain/jwxt'
import type { StudyNextStore } from '../../storage/store'
import { JwxtAuthExpiredError } from './adapter'
import { parseGenericJwxtPageHtml } from './adapters/generic-page'
import { zfsoftAdapter } from './adapters/zfsoft'

interface ServiceOptions {
  store: Pick<
    StudyNextStore,
    | 'readOnly'
    | 'getSettings'
    | 'updateSettings'
    | 'getJwxtSnapshot'
    | 'saveJwxtStatus'
    | 'persistJwxtSyncAndMerge'
    | 'setJwxtCourseLink'
    | 'clearJwxtData'
  >
  portal: Pick<
    JwxtPortalController,
    | 'openLogin'
    | 'closeLogin'
    | 'approveTrustedDomainAndResume'
    | 'fetchInSession'
    | 'captureActivePageHtml'
    | 'clearSession'
    | 'suspend'
    | 'resume'
  >
  onProgress?: (event: JwxtSyncProgress) => void
  onDataUpdated?: (snapshot: JwxtSnapshot) => void
  onFocusMainWindow?: () => void
  /** Delay before completing a detected ZFSoft login so the final session cookies settle. */
  loginSettleMs?: number
  now?: () => string
  delayMs?: number
}

function union<T>(old: readonly T[], incoming: readonly T[], key: (row: T) => string): T[] {
  return [...new Map([...old, ...incoming].map((row) => [key(row), row])).values()]
}

function mergePagePayload(snapshot: JwxtSnapshot, data: JwxtModulePayload): JwxtModulePayload {
  // A captured page may be filtered or paginated. Never replace entire tables with it.
  if (data.grades?.state === 'valid')
    data.grades = {
      state: 'valid',
      data: union(snapshot.grades, data.grades.data, (row) => row.id)
    }
  if (data.exams?.state === 'valid')
    data.exams = {
      state: 'valid',
      data: union(snapshot.exams, data.exams.data, (row) => row.id)
    }
  if (data.academicProgress?.state === 'valid')
    data.academicProgress = {
      state: 'valid',
      data: union(snapshot.academicProgress, data.academicProgress.data, (row) => row.id)
    }
  if (data.schedule?.state === 'valid') {
    const byKey = new Map(snapshot.courses.map((course) => [course.courseKey, course]))
    const incoming = data.schedule.data.courses.map((course) => {
      const previous = byKey.get(course.courseKey)
      return previous
        ? {
            ...course,
            semesterStart: course.semesterStart ?? previous.semesterStart,
            schedule: union(previous.schedule, course.schedule, (row) => row.id),
            maxWeek: Math.max(previous.maxWeek, course.maxWeek)
          }
        : course
    })
    data.schedule = {
      state: 'valid',
      data: { courses: union(snapshot.courses, incoming, (row) => row.courseKey) }
    }
  }
  return data
}

export class JwxtSessionService {
  private operation: AbortController | null = null
  private activeSync = false
  private suspended = false
  private loginSyncTimer: ReturnType<typeof setTimeout> | null = null
  private verifiedInRuntime = false
  private autoSyncOnNextLogin = false
  private pendingPostLoginSync = false

  constructor(private readonly options: ServiceOptions) {}

  private clearLoginSyncTimer(): void {
    if (this.loginSyncTimer === null) return
    clearTimeout(this.loginSyncTimer)
    this.loginSyncTimer = null
  }

  private cancelPendingPostLoginSync(): void {
    this.pendingPostLoginSync = false
    this.clearLoginSyncTimer()
  }

  private now(): string {
    return this.options.now?.() ?? new Date().toISOString()
  }

  private assertIdle(): void {
    if (this.suspended || this.operation)
      throw new UserFacingError('JWXT_BUSY', '教务系统操作正在进行，请稍后重试。')
  }

  private assertWritable(): void {
    if (this.options.store.readOnly)
      throw new UserFacingError('WORKSPACE_READ_ONLY', '当前工作区只读，不能修改教务数据。')
  }

  private begin(writable = true): AbortController {
    if (writable) this.assertWritable()
    this.assertIdle()
    return (this.operation = new AbortController())
  }

  private setStatus(status: JwxtStatus): JwxtStatus {
    this.options.store.saveJwxtStatus(status)
    this.options.onProgress?.({ status })
    return status
  }

  getSnapshot(snapshot = this.options.store.getJwxtSnapshot()): JwxtSnapshot {
    if (!this.activeSync && snapshot.status.syncState === 'syncing') {
      // A crash can leave persisted progress behind. Nothing resumes on startup.
      return {
        ...snapshot,
        status: {
          ...snapshot.status,
          syncState: 'failure',
          lastOutcome: 'cancelled',
          message: '上次同步已中断。'
        }
      }
    }
    return snapshot
  }

  configure(rawBaseUrl: string, rawLoginEntryUrl?: string): JwxtSnapshot {
    const value = rawBaseUrl.trim()
    const url = value ? normalizeJwxtBaseUrl(value) : null
    if (url && !url.ok) throw new UserFacingError('JWXT_INVALID_URL', url.error)
    const patch: Partial<AppSettings> = { jwxtBaseUrl: url?.baseUrl ?? '' }
    if (rawLoginEntryUrl !== undefined) {
      const entry = jwxtLoginEntryUrlSchema.safeParse(rawLoginEntryUrl)
      if (!entry.success)
        throw new UserFacingError(
          'JWXT_INVALID_URL',
          '请输入有效的教务登录入口地址（最多 2048 字符）。'
        )
      patch.jwxtLoginEntryUrl = entry.data
    } else if (!value) {
      patch.jwxtLoginEntryUrl = ''
    }
    this.updateSettings(patch)
    return this.getSnapshot()
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.assertWritable()
    this.assertIdle()
    const prior = this.options.store.getSettings()
    const changed =
      patch.jwxtBaseUrl !== undefined && patch.jwxtBaseUrl !== (prior.jwxtBaseUrl ?? '')
    const loginEntryChanged =
      patch.jwxtLoginEntryUrl !== undefined &&
      patch.jwxtLoginEntryUrl !== (prior.jwxtLoginEntryUrl ?? '')
    if (changed || loginEntryChanged || patch.jwxtTrustedDomains !== undefined) this.closeLogin()
    // Domain approvals belong to the configured portal, not to any future host.
    const settings = this.options.store.updateSettings(
      changed ? { ...patch, jwxtTrustedDomains: [] } : patch
    )
    if (changed) {
      this.verifiedInRuntime = false
      this.setStatus(createEmptyJwxtStatus(settings))
    }
    return settings
  }

  private domain(raw: string): string {
    const [hostname] = normalizeJwxtTrustedDomains([raw])
    if (!hostname) throw new UserFacingError('JWXT_INVALID_DOMAIN', '请输入有效的教务信任域名。')
    return hostname
  }

  trustDomain(rawDomain: string): { trustedDomains: string[]; snapshot: JwxtSnapshot } {
    this.assertWritable()
    this.assertIdle()
    const hostname = this.domain(rawDomain)
    const settings = this.options.store.getSettings()
    if (!settings.jwxtBaseUrl)
      throw new UserFacingError('JWXT_NOT_CONFIGURED', '请先配置教务系统地址。')
    const trustedDomains = normalizeJwxtTrustedDomains([
      ...(settings.jwxtTrustedDomains ?? []),
      hostname
    ])
    if (!trustedDomains.includes(hostname))
      throw new UserFacingError('JWXT_DOMAIN_LIMIT', '信任域名已达上限，请先移除不再使用的域名。')
    this.options.store.updateSettings({ jwxtTrustedDomains: trustedDomains })
    this.options.portal.approveTrustedDomainAndResume(hostname)
    return { trustedDomains, snapshot: this.getSnapshot() }
  }

  removeTrustedDomain(rawDomain: string): { trustedDomains: string[]; snapshot: JwxtSnapshot } {
    this.assertWritable()
    this.assertIdle()
    const hostname = this.domain(rawDomain)
    const previous = this.options.store.getSettings().jwxtTrustedDomains ?? []
    const trustedDomains = previous.filter((item) => item !== hostname)
    if (trustedDomains.length !== previous.length) {
      this.closeLogin()
      this.options.store.updateSettings({ jwxtTrustedDomains: trustedDomains })
    }
    return { trustedDomains, snapshot: this.getSnapshot() }
  }

  async openLogin(options?: JwxtOpenLoginOptions): Promise<void> {
    const operation = this.begin()
    const previouslyArmed = this.autoSyncOnNextLogin
    let armed = false
    try {
      const { status } = this.getSnapshot()
      const forceLogin = Boolean(options?.forceLogin)
      const isLiveSession =
        !forceLogin && this.verifiedInRuntime && status.authState === 'authenticated'
      if (!isLiveSession && status.adapterKind === 'zfsoft') {
        this.autoSyncOnNextLogin = true
        armed = true
      }
      await this.options.portal.openLogin({ authenticated: isLiveSession, forceLogin })
    } catch (error) {
      if (armed && !previouslyArmed) this.autoSyncOnNextLogin = false
      throw error
    } finally {
      if (this.operation === operation) {
        this.operation = null
        this.tryRunPendingPostLoginSync()
      }
    }
  }

  closeLogin(): void {
    this.cancelPendingPostLoginSync()
    this.autoSyncOnNextLogin = false
    this.options.portal.closeLogin()
  }

  handleAuthGateSeen(): void {
    if (this.suspended || this.options.store.readOnly) return
    if (this.getSnapshot().status.adapterKind !== 'zfsoft') return
    this.autoSyncOnNextLogin = true
  }

  handleLoginWindowsClosed(): void {
    // A forced relogin window closed without finishing must not leave auto sync armed.
    if (this.pendingPostLoginSync) return
    this.autoSyncOnNextLogin = false
  }

  handleLoginDetected(): void {
    if (this.suspended || this.options.store.readOnly || this.activeSync) return
    const { status } = this.getSnapshot()
    if (!status.configured) return
    const shouldSync = status.authState !== 'authenticated' || this.autoSyncOnNextLogin
    if (!shouldSync) return
    this.autoSyncOnNextLogin = false
    this.verifiedInRuntime = true
    if (status.adapterKind !== 'zfsoft') {
      this.setStatus({
        ...status,
        authState: 'authenticated',
        checkedAt: this.now(),
        message: '已检测到教务系统登录成功，可在教务页面使用「抓取当前页」导入。'
      })
      return
    }
    this.pendingPostLoginSync = true
    this.setStatus({
      ...status,
      authState: 'authenticated',
      checkedAt: this.now(),
      message: '已检测到教务系统登录成功，正在自动同步教务数据…'
    })
    this.clearLoginSyncTimer()
    // One-shot completion of the explicit login action, never a background poll.
    this.loginSyncTimer = setTimeout(() => {
      this.loginSyncTimer = null
      this.tryRunPendingPostLoginSync()
    }, this.options.loginSettleMs ?? 800)
  }

  private tryRunPendingPostLoginSync(): void {
    // A concurrent operation keeps the pending flag so the sync is never dropped silently.
    if (!this.pendingPostLoginSync) return
    if (
      this.suspended ||
      this.options.store.readOnly ||
      this.activeSync ||
      this.operation ||
      this.loginSyncTimer
    )
      return
    // Closing the portal directly avoids clearing the pending flag via closeLogin().
    this.options.portal.closeLogin()
    this.options.onFocusMainWindow?.()
    void this.syncNow().catch(() => undefined)
  }

  async checkSession(): Promise<JwxtStatus> {
    const status = this.getSnapshot().status
    if (!status.baseUrl) return status
    if (status.adapterKind !== 'zfsoft')
      return { ...status, message: '请手动登录，并在教务页面使用当前页读取。' }
    const operation = this.begin()
    try {
      await zfsoftAdapter.probeSession(status.baseUrl, this.options.portal.fetchInSession, {
        signal: operation.signal
      })
      operation.signal.throwIfAborted()
      this.verifiedInRuntime = true
      return this.setStatus({
        ...status,
        authState: 'authenticated',
        checkedAt: this.now(),
        message: '教务会话有效。'
      })
    } catch (error) {
      if (operation.signal.aborted) return status
      const expired = error instanceof JwxtAuthExpiredError
      if (expired) {
        this.verifiedInRuntime = false
        // An expired session must never replay the pending post-login sync.
        this.cancelPendingPostLoginSync()
      }
      return this.setStatus({
        ...status,
        authState: expired ? 'expired' : 'unknown',
        checkedAt: this.now(),
        message: expired ? error.message : '无法确认教务会话，请检查校园网络。'
      })
    } finally {
      if (this.operation === operation) {
        this.operation = null
        this.tryRunPendingPostLoginSync()
      }
    }
  }

  async syncNow(): Promise<JwxtSnapshot> {
    this.clearLoginSyncTimer()
    const { status } = this.getSnapshot()
    if (!status.baseUrl) throw new UserFacingError('JWXT_NOT_CONFIGURED', '请先配置教务系统地址。')
    if (status.adapterKind !== 'zfsoft')
      throw new UserFacingError('JWXT_CAPTURE_REQUIRED', '此教务系统请使用当前页读取。')
    const operation = this.begin()
    this.pendingPostLoginSync = false
    this.autoSyncOnNextLogin = false
    this.activeSync = true
    try {
      const syncing = this.setStatus({
        ...status,
        syncState: 'syncing',
        message: '正在读取教务数据…'
      })
      const payload = await zfsoftAdapter.pullAll(
        status.baseUrl,
        this.options.portal.fetchInSession,
        {
          nowIso: this.now(),
          signal: operation.signal,
          ...(this.options.delayMs === undefined ? {} : { delayMs: this.options.delayMs }),
          onModule: (module, moduleState) => {
            if (!operation.signal.aborted)
              this.options.onProgress?.({ status: syncing, module, moduleState })
          }
        }
      )
      operation.signal.throwIfAborted()
      const results = Object.values(payload)
      const count = results.filter(({ state }) => state === 'valid' || state === 'empty').length
      const outcome = count === results.length ? 'success' : count ? 'partial' : 'failure'
      const nowIso = this.now()
      const snapshot = this.options.store.persistJwxtSyncAndMerge(
        payload,
        {
          ...status,
          authState: count ? 'authenticated' : 'unknown',
          checkedAt: nowIso,
          syncState: outcome,
          lastSyncAt: count ? nowIso : status.lastSyncAt,
          lastCompleteSyncAt: outcome === 'success' ? nowIso : status.lastCompleteSyncAt,
          lastOutcome: outcome,
          message:
            outcome === 'success'
              ? '教务数据已同步。'
              : outcome === 'partial'
                ? '部分教务模块读取失败，已保留其旧缓存。'
                : '未读取到教务数据，已保留旧缓存。'
        },
        nowIso
      )
      this.options.onProgress?.({ status: snapshot.status })
      if (count) {
        this.verifiedInRuntime = true
        this.options.onDataUpdated?.(snapshot)
      }
      return snapshot
    } catch (error) {
      // No module writes before this operation has checked every response for auth interruption.
      if (this.suspended || this.operation !== operation) throw error
      const cancelled = operation.signal.aborted
      const expired = !cancelled && error instanceof JwxtAuthExpiredError
      if (expired) this.verifiedInRuntime = false
      this.setStatus({
        ...status,
        authState: expired ? 'expired' : status.authState,
        checkedAt: expired ? this.now() : status.checkedAt,
        syncState: cancelled
          ? status.syncState === 'syncing'
            ? 'failure'
            : status.syncState
          : 'failure',
        lastOutcome: cancelled ? 'cancelled' : 'failure',
        message: cancelled
          ? '已取消教务同步。'
          : expired
            ? error.message
            : '教务同步失败，已保留旧缓存。'
      })
      return this.getSnapshot()
    } finally {
      if (this.operation === operation) {
        this.operation = null
        this.activeSync = false
        this.tryRunPendingPostLoginSync()
      }
    }
  }

  cancelSync(): JwxtStatus {
    if (this.activeSync && this.operation) {
      this.operation.abort()
      return { ...this.getSnapshot().status, message: '正在取消教务同步…' }
    }
    return this.getSnapshot().status
  }

  async captureCurrentPage(kind: JwxtCaptureKind, commit: boolean): Promise<JwxtPagePreview> {
    const operation = this.begin(commit)
    const status = this.getSnapshot().status
    try {
      const page = await this.options.portal.captureActivePageHtml()
      operation.signal.throwIfAborted()
      const now = this.now()
      const preview = parseGenericJwxtPageHtml(page.html, page.url, kind, now)
      if (commit && preview.detectedKind) {
        const previous = this.getSnapshot()
        const payload = mergePagePayload(previous, { ...preview.payload })
        const snapshot = this.options.store.persistJwxtSyncAndMerge(
          payload,
          {
            ...previous.status,
            authState: 'authenticated',
            checkedAt: now,
            syncState: 'partial',
            lastOutcome: 'partial',
            lastSyncAt: now,
            message: '已导入当前页面教务数据。'
          },
          now
        )
        this.options.onDataUpdated?.(snapshot)
      }
      return preview
    } catch (error) {
      if (error instanceof JwxtAuthExpiredError) {
        if (!operation.signal.aborted && !this.options.store.readOnly)
          this.setStatus({
            ...status,
            authState: 'expired',
            checkedAt: this.now(),
            message: error.message
          })
        throw new UserFacingError('JWXT_AUTH_EXPIRED', error.message)
      }
      throw error
    } finally {
      if (this.operation === operation) {
        this.operation = null
        this.tryRunPendingPostLoginSync()
      }
    }
  }

  setCourseLink(
    jwxtCourseKey: string,
    targetCourseId: string | null,
    matchMode: JwxtCourseLink['matchMode']
  ): JwxtSnapshot {
    this.assertWritable()
    this.assertIdle()
    this.options.store.setJwxtCourseLink(jwxtCourseKey, targetCourseId, matchMode)
    const snapshot = this.getSnapshot()
    this.options.onDataUpdated?.(snapshot)
    return snapshot
  }

  async logout(options?: { clearLocalData?: boolean }): Promise<JwxtSnapshot> {
    this.assertWritable()
    const operation = this.begin()
    try {
      this.closeLogin()
      this.verifiedInRuntime = false
      await this.options.portal.clearSession()
      operation.signal.throwIfAborted()
      if (options?.clearLocalData) this.options.store.clearJwxtData()
      this.setStatus({
        ...this.getSnapshot().status,
        authState: 'logged_out',
        checkedAt: this.now(),
        message: '已退出教务系统。'
      })
      const snapshot = this.getSnapshot()
      this.options.onDataUpdated?.(snapshot)
      return snapshot
    } finally {
      if (this.operation === operation) {
        this.operation = null
        this.tryRunPendingPostLoginSync()
      }
    }
  }

  suspend(): void {
    this.suspended = true
    this.autoSyncOnNextLogin = false
    this.cancelPendingPostLoginSync()
    this.operation?.abort()
    this.operation = null
    this.activeSync = false
    this.options.portal.suspend()
  }

  resume(): void {
    this.options.portal.resume()
    this.suspended = false
  }
}
