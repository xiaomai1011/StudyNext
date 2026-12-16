import { isJwxtAutoSyncAdapterKind } from './jwxt-contract'
import type { ExternalConnectorId } from './platform-connector'
import type { TopbarSyncIndicator } from './sync-feedback'
import type { JwxtModuleName, JwxtModuleState, JwxtStatus, SyncProgressEvent } from './types'

export type PlatformSyncId = 'chaoxing' | 'unipus' | 'jwxt' | ExternalConnectorId

export interface PlatformSyncChannelProgress {
  message: string
  current: number
  total: number
}

export const JWXT_MODULE_LABELS: Readonly<Record<JwxtModuleName, string>> = {
  schedule: '课表',
  grades: '成绩',
  academicProgress: '学分进度',
  exams: '考试',
  notices: '通知',
  profile: '学籍'
}

const JWXT_MODULE_ORDER: readonly JwxtModuleName[] = [
  'schedule',
  'grades',
  'academicProgress',
  'exams',
  'notices',
  'profile'
]

const JWXT_TERMINAL_STATES: ReadonlySet<JwxtModuleState> = new Set<JwxtModuleState>([
  'valid',
  'empty',
  'unavailable',
  'error'
])

const CHAOXING_SYNC_DEFAULT_MESSAGE = '正在后台同步学习通数据，你可继续浏览页面…'
const UNIPUS_SYNC_DEFAULT_MESSAGE = '正在后台同步 U校园 数据，你可继续浏览页面…'
const JWXT_SYNC_DEFAULT_MESSAGE = '正在同步教务系统数据…'

const PLATFORM_LABELS: Readonly<Record<PlatformSyncId, string>> = {
  chaoxing: '学习通',
  jwxt: '教务系统',
  unipus: 'U校园',
  yuketang: '雨课堂',
  canvas: 'Canvas LMS',
  mooc: '中国大学MOOC',
  zhihuishu: '智慧树',
  ics_subscription: '日历订阅'
}

/**
 * 教务系统只在已配置、已登录且支持自动同步的适配器上参与顶栏自动同步，
 * 通用抓取模式、未登录或忙碌状态下一律保持静默，绝不触发无端报错或弹窗。
 */
export function isJwxtEligibleForTopbarSync(
  status: JwxtStatus | null | undefined,
  busy: boolean,
  syncing: boolean
): boolean {
  if (!status?.configured) return false
  return (
    isJwxtAutoSyncAdapterKind(status.adapterKind) &&
    status.authState === 'authenticated' &&
    !busy &&
    !syncing
  )
}

export function formatJwxtSyncProgress(
  liveModuleStates: Partial<Record<JwxtModuleName, JwxtModuleState>>,
  status?: JwxtStatus | null
): PlatformSyncChannelProgress {
  let current = 0
  for (const moduleName of JWXT_MODULE_ORDER) {
    const state = liveModuleStates[moduleName]
    if (state && JWXT_TERMINAL_STATES.has(state)) current += 1
  }
  let syncingModule: JwxtModuleName | null = null
  for (const moduleName of JWXT_MODULE_ORDER) {
    const state = liveModuleStates[moduleName] as string | undefined
    if (state === 'syncing') {
      syncingModule = moduleName
      break
    }
  }
  const statusMessage = status?.message?.trim() ?? ''
  const message = syncingModule
    ? `正在同步教务系统 · ${JWXT_MODULE_LABELS[syncingModule]}…`
    : statusMessage || JWXT_SYNC_DEFAULT_MESSAGE
  return { message, current, total: JWXT_MODULE_ORDER.length }
}

export interface UnifiedSyncOverlayInput {
  chaoxing: { syncing: boolean; cancelling: boolean; progress: SyncProgressEvent | null }
  unipus: { syncing: boolean; cancelling: boolean; progress: SyncProgressEvent | null }
  jwxt?: {
    syncing: boolean
    cancelling: boolean
    liveModuleStates: Partial<Record<JwxtModuleName, JwxtModuleState>>
    status?: JwxtStatus | null
  }
  /** 扩展平台连接器通道（雨课堂 / Canvas / MOOC / 智慧树 / .ics 订阅）。 */
  external?: readonly PlatformSyncChannelState<ExternalConnectorId>[]
}

export interface UnifiedSyncOverlayState {
  syncBusy: boolean
  cancelling: boolean
  activeIds: PlatformSyncId[]
  activeLabels: string[]
  message: string
  current: number
  total: number
}

export interface PlatformSyncChannelState<TId extends string = string> {
  id: TId
  label: string
  syncing: boolean
  cancelling: boolean
  progress: PlatformSyncChannelProgress
}

export interface MultiPlatformSyncOverlayState<TId extends string = string> {
  syncBusy: boolean
  cancelling: boolean
  activeIds: TId[]
  activeLabels: string[]
  message: string
  current: number
  total: number
}

export function resolveMultiPlatformSyncOverlay<TId extends string>(
  channels: readonly PlatformSyncChannelState<TId>[]
): MultiPlatformSyncOverlayState<TId> {
  const active = channels.filter((channel) => channel.syncing)
  const activeIds = active.map((channel) => channel.id)
  const activeLabels = active.map((channel) => channel.label)
  const primary = active[0]
  if (!primary) {
    return {
      syncBusy: false,
      cancelling: false,
      activeIds,
      activeLabels,
      message: '',
      current: 0,
      total: 0
    }
  }
  return {
    syncBusy: true,
    cancelling: active.every((channel) => channel.cancelling),
    activeIds,
    activeLabels,
    message: primary.progress.message,
    current: primary.progress.current,
    total: primary.progress.total
  }
}

function channelProgress(
  progress: SyncProgressEvent | null,
  defaultMessage: string
): PlatformSyncChannelProgress {
  return {
    message: progress?.message?.trim() || defaultMessage,
    current: progress?.current ?? 0,
    total: progress?.total ?? 0
  }
}

export function resolveUnifiedSyncOverlay(input: UnifiedSyncOverlayInput): UnifiedSyncOverlayState {
  const channels: PlatformSyncChannelState<PlatformSyncId>[] = [
    {
      id: 'chaoxing',
      label: PLATFORM_LABELS.chaoxing,
      syncing: input.chaoxing.syncing,
      cancelling: input.chaoxing.cancelling,
      progress: channelProgress(input.chaoxing.progress, CHAOXING_SYNC_DEFAULT_MESSAGE)
    },
    {
      id: 'jwxt',
      label: PLATFORM_LABELS.jwxt,
      syncing: Boolean(input.jwxt?.syncing),
      cancelling: Boolean(input.jwxt?.cancelling),
      progress: formatJwxtSyncProgress(input.jwxt?.liveModuleStates ?? {}, input.jwxt?.status)
    },
    {
      id: 'unipus',
      label: PLATFORM_LABELS.unipus,
      syncing: input.unipus.syncing,
      cancelling: input.unipus.cancelling,
      progress: channelProgress(input.unipus.progress, UNIPUS_SYNC_DEFAULT_MESSAGE)
    }
  ]
  for (const channel of input.external ?? []) {
    channels.push({
      id: channel.id,
      label: channel.label || PLATFORM_LABELS[channel.id],
      syncing: channel.syncing,
      cancelling: channel.cancelling,
      progress: channel.progress
    })
  }
  return resolveMultiPlatformSyncOverlay(channels)
}

export interface TopbarSyncButtonMetaInput {
  baseIndicator: TopbarSyncIndicator
  overlay: UnifiedSyncOverlayState
  unipusAuthenticated: boolean
  unipusConnected: boolean
  jwxtAuthenticated: boolean
  jwxtAutoSyncSupported: boolean
  /** 已接入且启用自动同步的扩展平台展示名（如「雨课堂」「Canvas LMS」）。 */
  extraSyncedLabels?: readonly string[]
}

export interface TopbarSyncButtonMeta {
  label: string
  tooltip: string
}

export function resolveTopbarSyncButtonMeta(
  input: TopbarSyncButtonMetaInput
): TopbarSyncButtonMeta {
  const { baseIndicator, overlay } = input
  if (overlay.syncBusy) {
    return {
      label: '正在同步平台数据',
      tooltip:
        overlay.activeLabels.length > 1
          ? `正在同步 ${overlay.activeLabels.join('、')} · ${overlay.message}`
          : overlay.message
    }
  }
  const extras: string[] = []
  if (input.unipusConnected && input.unipusAuthenticated) extras.push('U校园')
  if (input.jwxtAuthenticated && input.jwxtAutoSyncSupported) extras.push('教务系统')
  for (const label of input.extraSyncedLabels ?? []) {
    const clean = label.trim()
    if (clean && !extras.includes(clean)) extras.push(clean)
  }
  return {
    label: baseIndicator.label,
    tooltip: extras.length
      ? `${baseIndicator.tooltip} · 同时同步 ${extras.join('、')}`
      : baseIndicator.tooltip
  }
}
