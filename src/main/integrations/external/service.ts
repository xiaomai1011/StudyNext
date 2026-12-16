import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { JwxtRedactedSkeletonReport } from '@shared/jwxt-contract'
import { IPC } from '@shared/ipc'
import * as connectors from '@shared/platform-connector'
import { errorMessage, UserFacingError } from '../../lib/errors'
import { createLoginSessionWatcher } from '../../portal/login-session-watcher'
import * as storage from '../../storage/domain/external-connectors'
import type { StudyNextStore } from '../../storage/store'
import { buildRedactedJwxtSkeleton } from '../jwxt/skeleton-redactor'
import { ExternalPlatformPortal } from './portal'
import { getExternalPlatformAdapter } from './registry'
import { ExternalAuthExpiredError } from './types'
import type { ExternalAdapterConfig, ExternalHttpFetcher, ExternalPullContext } from './types'
type ConnectorId = connectors.ExternalConnectorId
type Snapshot = connectors.ExternalConnectorSnapshot
type ProgressEvent = connectors.ExternalConnectorProgressEvent
type ConfigInput = connectors.ExternalConnectorConfigInput
type StoredState = storage.ExternalConnectorStoredState
type StatePatch = Partial<StoredState>
type SyncEntry = { controller: AbortController; promise: Promise<Snapshot> }
type Watcher = ReturnType<typeof createLoginSessionWatcher>
const IDS = connectors.EXTERNAL_CONNECTOR_IDS
const MANIFESTS = connectors.EXTERNAL_CONNECTOR_MANIFESTS
const ZERO_COUNTS = {
  syncedCourses: 0,
  syncedTasks: 0,
  syncedExams: 0,
  syncedNotices: 0,
  syncedMaterials: 0
}
const configFromState = (state: StoredState): ExternalAdapterConfig => ({
  baseUrl: state.baseUrl,
  presetId: state.presetId,
  apiToken: storage.decryptConnectorSecret(state.encryptedApiToken)
})
function hostOf(raw: string): string | null {
  try {
    return raw ? new URL(raw).hostname : null
  } catch {
    return null
  }
}
export interface ExternalConnectorManagerOptions {
  store: StudyNextStore
  portal: ExternalPlatformPortal
  onProgress?: (event: ProgressEvent) => void
  onUpdated?: (snapshots: Snapshot[]) => void
  onDataSynced?: () => void
  onFocusMainWindow?: () => void
  loginSettleMs?: number
  now?: () => string
  delayMs?: number
}
function snapshotOf(id: ConnectorId, state: StoredState, active: boolean): Snapshot {
  const manifest = MANIFESTS[id]
  const baseUrl = state.baseUrl.trim()
  const { encryptedApiToken, ...rest } = state
  const crashed = !active && state.syncState === 'syncing'
  return {
    ...rest,
    id,
    manifest,
    configured:
      baseUrl.length > 0 || encryptedApiToken !== null || state.authState === 'authenticated',
    baseUrl,
    label: state.label.trim() || manifest.label,
    hasApiToken: Boolean(encryptedApiToken),
    warnings: [...state.warnings],
    syncState: crashed ? 'failure' : state.syncState,
    message: crashed ? '上次同步已中断。' : state.message
  }
}
export class ExternalConnectorManager {
  private readonly watchers = new Map<ConnectorId, Watcher>()
  private readonly syncs = new Map<ConnectorId, SyncEntry>()
  private suspended = false
  constructor(private readonly options: ExternalConnectorManagerOptions) {}
  private readonly now = (): string => this.options.now?.() ?? new Date().toISOString()
  private assertWritable(): void {
    if (this.options.store.readOnly)
      throw new UserFacingError('WORKSPACE_READ_ONLY', '当前工作区只读，不能修改扩展平台配置。')
  }
  private snapshot(id: ConnectorId): Snapshot {
    const state = this.options.store.getExternalConnectorState(id)
    return snapshotOf(id, state, this.syncs.has(id))
  }
  private save(id: ConnectorId, patch: StatePatch, emit = true): Snapshot {
    if (this.options.store.readOnly) {
      const state = { ...this.options.store.getExternalConnectorState(id), ...patch }
      return snapshotOf(id, state, this.syncs.has(id))
    }
    const saved = this.options.store.saveExternalConnectorState(id, patch)
    if (emit) this.options.onUpdated?.(this.listSnapshots())
    return snapshotOf(id, saved, this.syncs.has(id))
  }
  private contextFor(id: ConnectorId, state: StoredState, signal?: AbortSignal) {
    const config = configFromState(state)
    const baseUrl = getExternalPlatformAdapter(id).resolveBaseUrl(config)
    const fetcher: ExternalHttpFetcher = (url, init) =>
      this.options.portal.fetchInSession(id, url, init)
    const ctx: ExternalPullContext = { ...config, baseUrl, fetcher, nowIso: this.now() }
    if (signal) ctx.signal = signal
    if (this.options.delayMs !== undefined) ctx.delayMs = this.options.delayMs
    return ctx
  }
  listSnapshots = (): Snapshot[] => IDS.map((id) => this.snapshot(id))
  async configure(id: ConnectorId, input: ConfigInput): Promise<Snapshot> {
    this.assertWritable()
    const adapter = getExternalPlatformAdapter(id)
    const existing = this.options.store.getExternalConnectorState(id)
    let encryptedApiToken = existing.encryptedApiToken
    const newToken = input.apiToken?.trim() ?? ''
    if (input.clearToken === true) encryptedApiToken = null
    else if (newToken) encryptedApiToken = storage.encryptConnectorSecret(newToken)
    const rawPreset = (input.presetId ?? existing.presetId).trim()
    const validPreset = Object.hasOwn(connectors.YUKETANG_PRESETS, rawPreset)
    const presetId = id === 'yuketang' && !validPreset ? '' : rawPreset
    const hasPreset = id === 'yuketang' && presetId !== '' && presetId !== 'custom'
    const inputBase = input.baseUrl !== undefined ? input.baseUrl.trim() : existing.baseUrl
    const hasBase = inputBase.length > 0
    const hasToken = encryptedApiToken !== null
    const label = input.label !== undefined ? input.label.trim() : existing.label
    const autoSyncEnabled = input.autoSyncEnabled ?? existing.autoSyncEnabled
    if (input.baseUrl !== undefined && !hasBase && !hasPreset && !hasToken) {
      this.closeLogin(id)
      return this.save(id, {
        baseUrl: '',
        presetId: '',
        label,
        autoSyncEnabled,
        encryptedApiToken: null,
        authState: 'unconfigured',
        syncState: 'idle',
        accountLabel: null,
        message: '',
        warnings: [],
        checkedAt: null
      })
    }
    const canonicalBase =
      hasPreset || hasBase ? adapter.resolveBaseUrl({ baseUrl: inputBase, presetId }) : ''
    const changed =
      encryptedApiToken !== existing.encryptedApiToken || canonicalBase !== existing.baseUrl
    const patch: StatePatch = {
      baseUrl: canonicalBase,
      presetId,
      label,
      autoSyncEnabled,
      encryptedApiToken
    }
    if (changed) {
      patch.authState = 'unknown'
      patch.message = ''
      patch.warnings = []
      patch.checkedAt = null
      patch.accountLabel = null
    }
    this.save(id, patch)
    const autoVerify =
      (id === 'canvas' && newToken.length > 0 && canonicalBase.length > 0) ||
      (id === 'ics_subscription' && input.baseUrl !== undefined && hasBase)
    return autoVerify ? this.verifyAndSync(id) : this.snapshot(id)
  }
  private async verifyAndSync(id: ConnectorId): Promise<Snapshot> {
    const checked = await this.check(id)
    if (checked.authState !== 'authenticated') return checked
    try {
      return await this.sync(id)
    } catch (error) {
      const message = `${MANIFESTS[id].label} 首次同步失败：${errorMessage(error)}`
      return this.save(id, { syncState: 'failure', message })
    }
  }
  private async probe(id: ConnectorId, signal?: AbortSignal): Promise<string | null> {
    const state = this.options.store.getExternalConnectorState(id)
    const result = await getExternalPlatformAdapter(id).probeSession(
      this.contextFor(id, state, signal)
    )
    return result.accountLabel ?? null
  }
  async check(id: ConnectorId): Promise<Snapshot> {
    const label = MANIFESTS[id].label
    try {
      const accountLabel = await this.probe(id)
      const existing = this.options.store.getExternalConnectorState(id).accountLabel
      return this.save(id, {
        authState: 'authenticated',
        accountLabel: accountLabel ?? existing,
        checkedAt: this.now(),
        message: `${label} 会话有效。`
      })
    } catch (error) {
      const expired = error instanceof ExternalAuthExpiredError
      return this.save(id, {
        authState: expired ? 'expired' : 'unknown',
        checkedAt: this.now(),
        message: expired ? errorMessage(error) : `无法确认${label}会话：${errorMessage(error)}`
      })
    }
  }
  async openLogin(id: ConnectorId): Promise<void> {
    const adapter = getExternalPlatformAdapter(id)
    if (!adapter.manifest.partition)
      throw new UserFacingError('CONNECTOR_NO_LOGIN', '该连接器不支持隔离登录窗。')
    this.assertWritable()
    this.watchers.get(id)?.dispose()
    this.watchers.delete(id)
    const watcher = createLoginSessionWatcher({
      verifySession: (signal) => this.verifyLogin(id, signal),
      isAuthExpired: (error) => error instanceof ExternalAuthExpiredError,
      onAuthenticated: async () => {
        this.options.portal.closeLogin(id)
        this.options.onFocusMainWindow?.()
        await this.sync(id).catch(() => undefined)
      },
      settleMs: this.options.loginSettleMs ?? 500
    })
    this.watchers.set(id, watcher)
    watcher.arm()
    try {
      await this.options.portal.openLogin(id)
    } catch (error) {
      this.closeLogin(id)
      throw error
    }
    const label = adapter.manifest.label
    this.save(id, { message: `请在登录窗完成${label}登录，识别到登录成功后会自动同步。` })
  }
  private async verifyLogin(id: ConnectorId, signal: AbortSignal): Promise<void> {
    const label = MANIFESTS[id].label
    const existing = this.options.store.getExternalConnectorState(id).accountLabel
    try {
      const accountLabel = await this.probe(id, signal)
      if (signal.aborted) return
      this.save(id, {
        authState: 'authenticated',
        accountLabel: accountLabel ?? existing,
        checkedAt: this.now(),
        message: `已检测到${label}登录成功，正在自动同步…`
      })
    } catch (error) {
      if (signal.aborted) throw error
      const expired = error instanceof ExternalAuthExpiredError
      this.save(id, {
        authState: expired ? 'expired' : 'unknown',
        checkedAt: this.now(),
        message: expired
          ? `请继续在登录窗完成${label}登录验证…`
          : `无法确认${label}登录状态：${errorMessage(error)}`
      })
      throw error
    }
  }
  handleCandidateLogin(id: ConnectorId): Promise<void> {
    if (this.suspended) return Promise.resolve()
    return this.watchers.get(id)?.check() ?? Promise.resolve()
  }
  closeLogin(id: ConnectorId): void {
    this.watchers.get(id)?.dispose()
    this.watchers.delete(id)
    this.options.portal.closeLogin(id)
  }
  sync(id: ConnectorId): Promise<Snapshot> {
    this.assertWritable()
    const existing = this.syncs.get(id)
    if (existing) return existing.promise
    const controller = new AbortController()
    const promise = Promise.resolve()
      .then(() => this.runSync(id, controller))
      .finally(() => {
        if (this.syncs.get(id)?.controller === controller) this.syncs.delete(id)
      })
    this.syncs.set(id, { controller, promise })
    return promise
  }
  private async runSync(id: ConnectorId, controller: AbortController): Promise<Snapshot> {
    const label = MANIFESTS[id].label
    const state = this.options.store.getExternalConnectorState(id)
    const startedAt = this.now()
    this.save(id, { syncState: 'syncing', message: `正在同步${label}数据…`, warnings: [] })
    this.options.onProgress?.({ id, message: `正在同步${label}数据…`, current: 0, total: 0 })
    try {
      const ctx = this.contextFor(id, state, controller.signal)
      const payload = await getExternalPlatformAdapter(id).pullAll({
        ...ctx,
        onProgress: (progress) => {
          if (!controller.signal.aborted) this.options.onProgress?.({ id, ...progress })
        }
      })
      controller.signal.throwIfAborted()
      const counts = this.options.store.persistExternalConnectorPayload(id, payload, startedAt)
      const warnings = payload.warnings ?? []
      const partial = warnings.length > 0
      const snapshot = this.save(id, {
        authState: 'authenticated',
        accountLabel: state.accountLabel ?? payload.accountLabel ?? null,
        checkedAt: startedAt,
        lastSyncAt: startedAt,
        syncState: partial ? 'partial' : 'success',
        warnings,
        message: partial
          ? `${label}已同步，但有 ${warnings.length} 项告警：${warnings[0] ?? ''}`
          : `${label}数据已同步。`,
        syncedCourses: counts.courses,
        syncedTasks: counts.tasks,
        syncedExams: counts.exams,
        syncedNotices: counts.notices,
        syncedMaterials: counts.materials
      })
      this.options.onDataSynced?.()
      return snapshot
    } catch (error) {
      if (this.suspended) return this.snapshot(id)
      const cancelled = controller.signal.aborted
      const expired = !cancelled && error instanceof ExternalAuthExpiredError
      const detail = errorMessage(error)
      const message = cancelled ? '已取消同步。' : expired ? detail : `${label}同步失败：${detail}`
      const patch: StatePatch = { syncState: 'failure', message }
      if (expired) {
        patch.authState = 'expired'
        patch.checkedAt = this.now()
      }
      return this.save(id, patch)
    }
  }
  cancel(id: ConnectorId): Snapshot {
    const active = this.syncs.get(id)
    if (!active) return this.snapshot(id)
    active.controller.abort(new Error('扩展平台同步已取消'))
    return { ...this.snapshot(id), message: '正在取消同步…' }
  }
  async logout(id: ConnectorId, options?: { clearLocalData?: boolean }): Promise<Snapshot> {
    this.assertWritable()
    const clearLocalData = options?.clearLocalData === true
    const label = MANIFESTS[id].label
    const active = this.syncs.get(id)
    if (active) {
      active.controller.abort(new Error('扩展平台已退出登录'))
      await active.promise.catch(() => undefined)
    }
    this.closeLogin(id)
    await this.options.portal.clearSession(id)
    if (clearLocalData) this.options.store.clearExternalSourceData(id)
    const state = this.options.store.getExternalConnectorState(id)
    const hasBase = state.baseUrl.trim().length > 0
    const patch: StatePatch = {
      encryptedApiToken: null,
      authState: hasBase ? 'logged_out' : 'unconfigured',
      syncState: 'idle',
      accountLabel: null,
      warnings: [],
      checkedAt: this.now(),
      message: clearLocalData ? `已退出${label}并清除本地数据。` : `已退出${label}。`,
      ...(clearLocalData ? { ...ZERO_COUNTS, lastSyncAt: null } : {})
    }
    const snapshot = this.save(id, patch)
    if (clearLocalData) this.options.onDataSynced?.()
    return snapshot
  }
  async exportSkeleton(id: ConnectorId): Promise<JwxtRedactedSkeletonReport> {
    if (!MANIFESTS[id].capabilities.redactedSkeleton)
      throw new UserFacingError('CONNECTOR_SKELETON_UNAVAILABLE', '该连接器不支持导出脱敏骨架。')
    const state = this.options.store.getExternalConnectorState(id)
    try {
      const page = await this.options.portal.captureActivePageHtml(id)
      const hosts: Array<string | null> = [state.accountLabel, hostOf(state.baseUrl)]
      try {
        const baseUrl = getExternalPlatformAdapter(id).resolveBaseUrl(configFromState(state))
        hosts.push(hostOf(baseUrl))
      } catch {
        // 未配置 baseUrl 时仅使用已保存地址。
      }
      const knownSecrets = hosts.filter((item): item is string => Boolean(item))
      return buildRedactedJwxtSkeleton(page.html, page.url, {
        nowIso: this.now(),
        knownSecrets
      })
    } catch (error) {
      if (error instanceof ExternalAuthExpiredError)
        throw new UserFacingError('CONNECTOR_AUTH_EXPIRED', error.message)
      throw error
    }
  }
  suspend(): void {
    this.suspended = true
    for (const entry of this.syncs.values()) entry.controller.abort(new Error('扩展平台已暂停'))
    this.syncs.clear()
    for (const watcher of this.watchers.values()) watcher.dispose()
    this.watchers.clear()
    this.options.portal.suspend()
  }
  resume(): void {
    this.options.portal.resume()
    this.suspended = false
  }
}
export interface ExternalConnectorsRuntimeOptions {
  userDataDir: string
  getWindow: () => BrowserWindow | null
  onDataSynced?: () => void
}
export function createExternalConnectors(
  store: StudyNextStore,
  workspaceId: string,
  options: ExternalConnectorsRuntimeOptions
): ExternalConnectorManager {
  const send = (channel: string, payload: unknown): void => {
    const window = options.getWindow()
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
  }
  let manager: ExternalConnectorManager | null = null
  const portal = new ExternalPlatformPortal({
    getConfig: (id) => configFromState(store.getExternalConnectorState(id)),
    getTrustedSsoDomains: () => store.getSettings().trustedSsoDomains ?? [],
    ownerPath: (id) => join(options.userDataDir, `external-connector-${id}-owner.json`),
    workspaceId,
    onCandidateLogin: (id) => manager?.handleCandidateLogin(id)
  })
  manager = new ExternalConnectorManager({
    store,
    portal,
    onFocusMainWindow: () => {
      const window = options.getWindow()
      if (!window || window.isDestroyed()) return
      if (window.isMinimized()) window.restore()
      window.focus()
    },
    onProgress: (event) => send(IPC.connectorsProgress, event),
    onUpdated: (snapshots) => send(IPC.connectorsUpdated, snapshots),
    ...(options.onDataSynced ? { onDataSynced: options.onDataSynced } : {})
  })
  return manager
}
