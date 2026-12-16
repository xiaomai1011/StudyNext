import { useEffect, useState, type JSX } from 'react'
import { BellRing, ExternalLink, RefreshCw } from 'lucide-react'
import type { AppInfo, AppSettings, BootstrapData } from '@shared/types'
import { REMINDER_MAX_MINUTES, REMINDER_MIN_MINUTES, REMINDER_PRESETS } from '@shared/constants'
import { normalizeReminderOffsets } from '@shared/domain'
import type { ToastKind } from '../../components/ToastStack'
import { errorMessage, formatOptionalDateTime } from '../../lib/format'
import type { SettingsUpdater } from './helpers'

export interface RemindersSectionProps {
  settings: AppSettings
  appInfo: AppInfo
  reminderRuntime: BootstrapData['reminderRuntime']
  update: SettingsUpdater
  notify: (kind: ToastKind, message: string) => void
}

/** 「DDL 提醒」分区：默认提前量、运行状态与 Windows 系统级提醒任务。 */
export function RemindersSection({
  settings,
  appInfo,
  reminderRuntime,
  update,
  notify
}: RemindersSectionProps): JSX.Element {
  const [systemReminderStatus, setSystemReminderStatus] = useState(reminderRuntime.system)
  const [systemReminderBusy, setSystemReminderBusy] = useState(false)

  useEffect(() => {
    setSystemReminderStatus(reminderRuntime.system)
  }, [reminderRuntime.system])

  const repairSystemReminder = async (): Promise<void> => {
    // 未开启系统通知时不会也不应注册计划任务：诚实告知，不再误报成功。
    if (!settings.notificationsEnabled) {
      notify('info', '系统通知未启用，当前未注册计划任务')
      return
    }
    setSystemReminderBusy(true)
    try {
      const status = await window.studynext.notifications.repairSystemTask()
      setSystemReminderStatus(status)
      notify(
        status.registered ? 'success' : 'info',
        status.registered
          ? 'Windows 系统级提醒任务已重新注册'
          : '系统通知未启用，当前未注册计划任务'
      )
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSystemReminderBusy(false)
    }
  }

  const toggleDefaultReminder = (minutes: number): void => {
    const next = settings.defaultReminderOffsets.includes(minutes)
      ? settings.defaultReminderOffsets.filter((value) => value !== minutes)
      : normalizeReminderOffsets([...settings.defaultReminderOffsets, minutes])
    void update({ defaultReminderOffsets: next })
  }

  // 计划任务已失效但运行状态文案尚未提醒时，补充一句可操作的引导（避免与下方区块自相矛盾）。
  const needsReregisterHint =
    systemReminderStatus.supported &&
    (!systemReminderStatus.registered || systemReminderStatus.needsReregister) &&
    !reminderRuntime.note.includes('重新注册')

  return (
    <section
      className="settings-section"
      id="settings-reminders"
      aria-labelledby="settings-reminders-title"
    >
      <div className="settings-section-head">
        <h2 id="settings-reminders-title">DDL 提醒</h2>
        <p>新建任务时默认勾选这些提前量；每个任务仍可单独调整。</p>
      </div>
      <div className="settings-rows">
        <div className="setting-row" style={{ alignItems: 'flex-start' }}>
          <div className="setting-copy">
            <div className="setting-label">默认提醒时间</div>
            <div className="setting-desc">可多选。自定义提醒在编辑任务时按分钟添加。</div>
            <div className="reminder-options" style={{ marginTop: 9 }}>
              {REMINDER_PRESETS.map((preset) => (
                <button
                  key={preset.minutes}
                  type="button"
                  className={
                    settings.defaultReminderOffsets.includes(preset.minutes)
                      ? 'reminder-option active'
                      : 'reminder-option'
                  }
                  onClick={() => toggleDefaultReminder(preset.minutes)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">提醒运行状态</div>
            <div className="setting-desc">
              {!settings.notificationsEnabled ? (
                'DDL 提醒已关闭，当前不会发送通知或触发 Windows 计划任务。'
              ) : (
                <>
                  {reminderRuntime.note}
                  {reminderRuntime.nextReminderAt
                    ? ` 下一条提醒：${new Date(reminderRuntime.nextReminderAt).toLocaleString('zh-CN')}。`
                    : ' 当前没有待触发的提醒。'}
                  {reminderRuntime.startupCatchUpCount > 0
                    ? ` 本次启动已补发 ${reminderRuntime.startupCatchUpCount} 条。`
                    : ''}
                  {reminderRuntime.systemNotificationsSupported
                    ? ''
                    : ' 当前系统不支持桌面通知，提醒仍会在应用内显示。'}
                  {needsReregisterHint ? ' 可在下方重新注册 Windows 计划任务。' : ''}
                </>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void window.studynext.settings
                .testNotification()
                .then(() => notify('success', '测试通知已发送'))
                .catch((error: unknown) => notify('error', errorMessage(error)))
            }}
          >
            <BellRing size={13} /> 发送测试通知
          </button>
        </div>
        <div className="setting-row setting-row-stack">
          <div className="setting-copy">
            <div className="setting-label">Windows 系统级提醒</div>
            <div className="setting-desc">
              {!settings.notificationsEnabled
                ? '系统通知已关闭，不会注册 Windows 检查任务。'
                : !systemReminderStatus.supported
                  ? '当前运行环境不支持系统级任务；打包后的 Windows 版本会启用。'
                  : systemReminderStatus.registered
                    ? `已注册计划任务：${systemReminderStatus.taskName ?? 'Windows 任务'}。`
                    : '计划任务尚未注册，应用完全退出后可能无法提醒。'}
              {settings.notificationsEnabled &&
                systemReminderStatus.registered &&
                systemReminderStatus.engine === 'go-companion' &&
                '（Go 轻量化伴侣引擎）'}
              {systemReminderStatus.nextRunAt
                ? ` 下一次 Windows 检查：${formatOptionalDateTime(systemReminderStatus.nextRunAt)}。`
                : ''}
              {systemReminderStatus.lastCheckAt
                ? ` 最近检查：${formatOptionalDateTime(systemReminderStatus.lastCheckAt)}。`
                : ''}
              {systemReminderStatus.lastDeliveryError
                ? ` 通知发送失败：${systemReminderStatus.lastDeliveryError}`
                : ''}
              {systemReminderStatus.lastScheduleError
                ? ` 计划任务错误：${systemReminderStatus.lastScheduleError}`
                : ''}
              {!systemReminderStatus.lastDeliveryError &&
              !systemReminderStatus.lastScheduleError &&
              systemReminderStatus.lastError
                ? ` 最近错误：${systemReminderStatus.lastError}`
                : ''}
            </div>
            <div className="settings-inline-note">
              计划任务注册成功只代表 Windows 已接受任务，不代表通知已经实际送达。
            </div>
          </div>
          <div className="setting-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn small"
              disabled={
                systemReminderBusy ||
                !systemReminderStatus.supported ||
                !settings.notificationsEnabled
              }
              title={
                settings.notificationsEnabled
                  ? undefined
                  : '请先在上方开启「启用系统通知」后再注册 Windows 计划任务'
              }
              onClick={() => void repairSystemReminder()}
            >
              <RefreshCw size={13} /> {systemReminderBusy ? '正在注册…' : '重新注册'}
            </button>
            {appInfo.platform === 'win32' ? (
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  void window.studynext.notifications
                    .openSystemSettings()
                    .then((opened) => {
                      if (!opened) {
                        notify('info', '当前环境不支持直接打开 Windows 通知设置。')
                      }
                    })
                    .catch((error: unknown) => notify('error', errorMessage(error)))
                }}
              >
                <ExternalLink size={13} /> 系统通知设置
              </button>
            ) : null}
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">提醒时间范围</div>
            <div className="setting-desc">
              支持提前 {REMINDER_MIN_MINUTES} 分钟至 {Math.round(REMINDER_MAX_MINUTES / 1440)}{' '}
              天。启用系统级提醒后，完全退出应用仍可由 Windows
              任务计划程序检查；应用重启时会补发最近 10 分钟内错过的项目。
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
