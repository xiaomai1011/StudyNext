import type { AppSettings, ChaoxingSessionStatus, SyncStatus } from '@shared/types'
import type { ScheduleAdjustment, ScheduleWeekday } from '@shared/schedule-rules'

/** 设置分区统一的写入入口：应用补丁，并在给出文案时弹出成功提示。 */
export type SettingsUpdater = (patch: Partial<AppSettings>, message?: string) => Promise<boolean>

/** 表单仅在确认写入后执行清空等成功动作。 */
export async function persistScheduleAdjustments(
  update: SettingsUpdater,
  rules: ScheduleAdjustment[],
  message: string,
  onSaved?: () => void
): Promise<void> {
  if (await update({ scheduleAdjustments: rules }, message)) onSaved?.()
}

export const SYNC_STATE_LABEL: Record<SyncStatus['state'], string> = {
  not_configured: '未配置',
  syncing: '同步中',
  success: '成功',
  partial: '部分成功',
  failure: '失败'
}

export const SNAPSHOT_SYNC_STATE_LABEL: Record<SyncStatus['state'], string> = {
  not_configured: '本地快照',
  syncing: '导入中',
  success: '快照已导入',
  partial: '快照部分导入',
  failure: '快照导入失败'
}

export const AUTH_STATE_LABEL: Record<ChaoxingSessionStatus['authState'], string> = {
  unknown: '未检查',
  logged_out: '未登录',
  authenticated: '已登录',
  expired: '登录已过期'
}

export function chaoxingAuthStateTone(
  state: ChaoxingSessionStatus['authState']
): 'is-ok' | 'is-warn' | 'is-idle' {
  if (state === 'authenticated') return 'is-ok'
  if (state === 'expired') return 'is-warn'
  return 'is-idle'
}

let pendingSettingsSectionId: string | null = null

/** 预约进入设置页后自动滚动聚焦到指定区块 ID（一次性消费）。 */
export function requestSettingsSectionFocus(sectionId: string): void {
  pendingSettingsSectionId = sectionId
}

/** 取出并清空待聚焦的设置区块 ID。 */
export function consumeSettingsSectionFocus(): string | null {
  const next = pendingSettingsSectionId
  pendingSettingsSectionId = null
  return next
}

export const SCHEDULE_WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const

export const SCHEDULE_WEEKDAY_OPTIONS: Array<{ value: ScheduleWeekday; label: string }> = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' }
]

export function authStateColor(state: ChaoxingSessionStatus['authState']): string {
  if (state === 'authenticated') return 'var(--success)'
  if (state === 'expired' || state === 'logged_out') return 'var(--warning)'
  return 'var(--text-faint)'
}

export function snapshotSyncStateLabel(state: SyncStatus['state']): string {
  return SNAPSHOT_SYNC_STATE_LABEL[state]
}
