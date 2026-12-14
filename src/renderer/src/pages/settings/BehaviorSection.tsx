import { useState, type FormEvent, type JSX } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { AppSettings } from '@shared/types'
import {
  validateScheduleAdjustment,
  type ScheduleAdjustmentKind,
  type ScheduleWeekday
} from '@shared/schedule-rules'
import type { ToastKind } from '../../components/ToastStack'
import {
  persistScheduleAdjustments,
  SCHEDULE_WEEKDAY_LABELS,
  SCHEDULE_WEEKDAY_OPTIONS,
  type SettingsUpdater
} from './helpers'

export interface BehaviorSectionProps {
  settings: AppSettings
  readOnly: boolean
  update: SettingsUpdater
  notify: (kind: ToastKind, message: string) => void
}

/** 「应用行为」分区：托盘、开机启动、通知、补发、每周起始日与课表调休规则。 */
export function BehaviorSection({
  settings,
  update,
  notify,
  readOnly
}: BehaviorSectionProps): JSX.Element {
  const [adjustmentDate, setAdjustmentDate] = useState('')
  const [adjustmentKind, setAdjustmentKind] = useState<ScheduleAdjustmentKind>('holiday')
  const [adjustmentWeekday, setAdjustmentWeekday] = useState<ScheduleWeekday>(1)
  const [adjustmentSourceWeek, setAdjustmentSourceWeek] = useState('')
  const [adjustmentLabel, setAdjustmentLabel] = useState('')
  const [savingAdjustment, setSavingAdjustment] = useState(false)
  const adjustmentDisabled = readOnly || savingAdjustment

  const scheduleAdjustments = settings.scheduleAdjustments ?? []

  const addScheduleAdjustment = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (adjustmentDisabled) return
    const label = adjustmentLabel.trim()
    if (!adjustmentDate) {
      notify('info', '请先选择调休或放假日期')
      return
    }
    if (!label) {
      notify('info', '请填写调休说明，例如「国庆放假」')
      return
    }
    const weekText = adjustmentSourceWeek.trim()
    const sourceWeek = weekText ? Number(weekText) : null
    const candidate = {
      id: `adj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      date: adjustmentDate,
      kind: adjustmentKind,
      label,
      ...(adjustmentKind === 'swap' ? { sourceWeekday: adjustmentWeekday } : {}),
      ...(adjustmentKind === 'swap' && sourceWeek !== null ? { sourceWeek } : {})
    }
    const validated = validateScheduleAdjustment(candidate)
    if (!validated) {
      notify('error', '规则不合法：请检查日期、星期与教学周次（需在 1–60 之间）。')
      return
    }
    // One rule per date: the newest edit replaces any earlier rule on that day.
    const next = [
      ...scheduleAdjustments.filter((item) => item.date !== validated.date),
      validated
    ].sort((a, b) => a.date.localeCompare(b.date))
    setSavingAdjustment(true)
    try {
      await persistScheduleAdjustments(update, next, '已保存课表调休规则', () => {
        setAdjustmentDate('')
        setAdjustmentSourceWeek('')
        setAdjustmentLabel('')
      })
    } finally {
      setSavingAdjustment(false)
    }
  }

  const removeScheduleAdjustment = async (id: string): Promise<void> => {
    if (adjustmentDisabled) return
    const remaining = scheduleAdjustments.filter((item) => item.id !== id)
    setSavingAdjustment(true)
    try {
      await update({ scheduleAdjustments: remaining }, '已删除课表调休规则')
    } finally {
      setSavingAdjustment(false)
    }
  }

  return (
    <section
      className="settings-section"
      id="settings-behavior"
      aria-labelledby="settings-behavior-title"
    >
      <div className="settings-section-head">
        <h2 id="settings-behavior-title">应用行为</h2>
        <p>控制关闭窗口、开机启动和提示方式。</p>
      </div>
      <div className="settings-rows">
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">关闭窗口时最小化到托盘</div>
            <div className="setting-desc">
              关闭后应用仍在运行，DDL 提醒可继续触发；可从托盘菜单彻底退出。
            </div>
          </div>
          <button
            type="button"
            className={settings.closeToTray ? 'switch on' : 'switch'}
            aria-label="切换关闭到托盘"
            aria-pressed={settings.closeToTray}
            onClick={() => void update({ closeToTray: !settings.closeToTray })}
          />
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">开机时启动</div>
            <div className="setting-desc">
              登录 Windows 后自动启动；设置只在打包版本中注册系统登录项。
            </div>
          </div>
          <button
            type="button"
            className={settings.launchAtLogin ? 'switch on' : 'switch'}
            aria-label="切换开机启动"
            aria-pressed={settings.launchAtLogin}
            onClick={() => void update({ launchAtLogin: !settings.launchAtLogin })}
          />
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">启用系统通知</div>
            <div className="setting-desc">
              关闭后不会发送 DDL 提醒；任务仍会保留并显示在仪表盘。
            </div>
          </div>
          <button
            type="button"
            className={settings.notificationsEnabled ? 'switch on' : 'switch'}
            aria-label="切换系统通知"
            aria-pressed={settings.notificationsEnabled}
            onClick={() => void update({ notificationsEnabled: !settings.notificationsEnabled })}
          />
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">启动时补发错过的提醒</div>
            <div className="setting-desc">
              应用重启时，仅补发最近 10 分钟内本应触发的提醒，避免旧提醒集中弹出。
            </div>
          </div>
          <button
            type="button"
            className={settings.catchUpMissedReminders ? 'switch on' : 'switch'}
            aria-label="切换启动补发提醒"
            aria-pressed={settings.catchUpMissedReminders}
            onClick={() =>
              void update({ catchUpMissedReminders: !settings.catchUpMissedReminders })
            }
          />
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">每周起始日</div>
            <div className="setting-desc">影响周课表与日历月视图的排列；不改变教学周次的计算。</div>
          </div>
          <select
            className="select"
            value={settings.calendarWeekStartsOn}
            onChange={(event) =>
              void update({ calendarWeekStartsOn: Number(event.target.value) === 0 ? 0 : 1 })
            }
          >
            <option value={1}>周一</option>
            <option value={0}>周日</option>
          </select>
        </div>

        <div className="setting-block schedule-adjust-block">
          <div className="schedule-adjust-head">
            <div className="setting-copy">
              <div className="setting-label">课表调休与放假覆盖</div>
              <div className="setting-desc">
                放假停课会隐藏当天课程；调休补课让当天按指定星期的课表上课。规则同时作用于今日课程、周课表与
                .ics 导出，同一天只保留一条。
              </div>
            </div>
          </div>
          {scheduleAdjustments.length > 0 ? (
            <ul className="schedule-adjust-list">
              {scheduleAdjustments.map((item) => (
                <li className="schedule-adjust-row" key={item.id}>
                  <span className="schedule-adjust-date">{item.date}</span>
                  <span className={`schedule-adjust-badge is-${item.kind}`}>
                    {item.kind === 'holiday'
                      ? '放假停课'
                      : `补周${SCHEDULE_WEEKDAY_LABELS[(item.sourceWeekday ?? 1) - 1] ?? '一'}课`}
                  </span>
                  {item.kind === 'swap' && item.sourceWeek ? (
                    <span className="schedule-adjust-week">第 {item.sourceWeek} 周</span>
                  ) : null}
                  <span className="schedule-adjust-label" title={item.label}>
                    {item.label}
                  </span>
                  <button
                    type="button"
                    className="schedule-adjust-remove"
                    disabled={adjustmentDisabled}
                    aria-label={`删除规则 ${item.label}`}
                    onClick={() => void removeScheduleAdjustment(item.id)}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="schedule-adjust-empty">还没有调休规则，默认按课表周次上课。</div>
          )}
          <form
            className="schedule-adjust-form"
            onSubmit={(event) => void addScheduleAdjustment(event)}
          >
            <input
              type="date"
              className="schedule-adjust-input"
              aria-label="调休或放假日期"
              disabled={adjustmentDisabled}
              value={adjustmentDate}
              onChange={(event) => setAdjustmentDate(event.target.value)}
            />
            <select
              className="select schedule-adjust-select"
              aria-label="规则类型"
              disabled={adjustmentDisabled}
              value={adjustmentKind}
              onChange={(event) =>
                setAdjustmentKind(event.target.value === 'swap' ? 'swap' : 'holiday')
              }
            >
              <option value="holiday">放假停课</option>
              <option value="swap">调休补课</option>
            </select>
            {adjustmentKind === 'swap' ? (
              <>
                <select
                  className="select schedule-adjust-select"
                  aria-label="按星期几课表"
                  disabled={adjustmentDisabled}
                  value={adjustmentWeekday}
                  onChange={(event) => {
                    const next = Number(event.target.value)
                    setAdjustmentWeekday(next >= 1 && next <= 7 ? (next as ScheduleWeekday) : 1)
                  }}
                >
                  {SCHEDULE_WEEKDAY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={60}
                  className="schedule-adjust-input schedule-adjust-week-input"
                  placeholder="周次(可选)"
                  aria-label="指定教学周(可选)"
                  disabled={adjustmentDisabled}
                  value={adjustmentSourceWeek}
                  onChange={(event) => setAdjustmentSourceWeek(event.target.value)}
                />
              </>
            ) : null}
            <input
              type="text"
              maxLength={80}
              className="schedule-adjust-input schedule-adjust-label-input"
              placeholder="如：国庆放假 / 调休补周五课"
              aria-label="调休说明"
              disabled={adjustmentDisabled}
              value={adjustmentLabel}
              onChange={(event) => setAdjustmentLabel(event.target.value)}
            />
            <button type="submit" className="btn small" disabled={adjustmentDisabled}>
              <Plus size={13} /> 添加规则
            </button>
          </form>
        </div>
      </div>
    </section>
  )
}
