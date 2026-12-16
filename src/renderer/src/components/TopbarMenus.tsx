import { useEffect, useState, type JSX } from 'react'
import {
  Compass,
  Download,
  ExternalLink,
  LogIn,
  LogOut,
  MessageSquarePlus,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Settings as SettingsIcon,
  Sun,
  ZoomIn
} from 'lucide-react'
import type { ThemeMode } from '@shared/types'
import { UI_ZOOM_MAX, UI_ZOOM_MIN, UI_ZOOM_PRESETS, UI_ZOOM_STEP } from '@shared/constants'

export function SidebarAccountAvatar({
  src,
  name
}: {
  src: string | null | undefined
  name: string | null | undefined
}): JSX.Element {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  if (src && !failed) {
    return (
      <img
        className="sidebar-avatar"
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    )
  }
  return <span className="sidebar-avatar fallback">{name?.trim().slice(0, 1) || '学'}</span>
}

export interface TopbarZoomMenuProps {
  uiZoom: number
  open: boolean
  menuRef: React.MutableRefObject<HTMLDivElement | null>
  onToggleOpen: () => void
  onSetUiZoom: (nextZoom: number) => void
}

export function TopbarZoomMenu({
  uiZoom,
  open,
  menuRef,
  onToggleOpen,
  onSetUiZoom
}: TopbarZoomMenuProps): JSX.Element {
  return (
    <div className="titlebar-zoom-wrap" ref={menuRef}>
      <button
        type="button"
        className={
          open || Math.abs(uiZoom - 1) > 0.005
            ? 'titlebar-zoom-trigger active'
            : 'titlebar-zoom-trigger'
        }
        onClick={onToggleOpen}
        aria-label={`界面缩放比例 ${Math.round(uiZoom * 100)}%`}
        aria-expanded={open}
        title="调整界面缩放比例（Ctrl + / Ctrl - / Ctrl 0）"
      >
        <ZoomIn size={11} />
        <span>{Math.round(uiZoom * 100)}%</span>
      </button>
      {open ? (
        <div className="titlebar-zoom-popover" role="dialog" aria-label="调整界面缩放比例">
          <div className="titlebar-zoom-head">
            <span>界面缩放</span>
            <button
              type="button"
              className="titlebar-zoom-reset"
              disabled={Math.abs(uiZoom - 1) < 0.005}
              onClick={() => onSetUiZoom(1)}
            >
              <RotateCcw size={11} /> 100%
            </button>
          </div>
          <div className="titlebar-zoom-stepper">
            <button
              type="button"
              className="zoom-step-btn"
              aria-label="缩小界面"
              disabled={uiZoom <= UI_ZOOM_MIN + 0.001}
              onClick={() => onSetUiZoom(uiZoom - UI_ZOOM_STEP)}
            >
              <Minus size={12} />
            </button>
            <strong className="titlebar-zoom-value">{Math.round(uiZoom * 100)}%</strong>
            <button
              type="button"
              className="zoom-step-btn"
              aria-label="放大界面"
              disabled={uiZoom >= UI_ZOOM_MAX - 0.001}
              onClick={() => onSetUiZoom(uiZoom + UI_ZOOM_STEP)}
            >
              <Plus size={12} />
            </button>
          </div>
          <div className="titlebar-zoom-presets">
            {UI_ZOOM_PRESETS.map((preset) => {
              const active = Math.abs(uiZoom - preset) < 0.005
              return (
                <button
                  key={preset}
                  type="button"
                  className={active ? 'zoom-preset-btn active' : 'zoom-preset-btn'}
                  aria-pressed={active}
                  onClick={() => onSetUiZoom(preset)}
                >
                  {Math.round(preset * 100)}%
                </button>
              )
            })}
          </div>
          <div className="titlebar-zoom-hint">快捷键 Ctrl - / Ctrl + / Ctrl 0</div>
        </div>
      ) : null}
    </div>
  )
}

export interface TopbarSecondaryAccount {
  label: string
  /** 连接态：`idle` 表示已配置但尚未登录（区别于会话过期的 `expired`）。 */
  status: 'connected' | 'expired' | 'idle'
  detail: string | null
  onOpenPortal: () => void
  onRelogin: () => void
  onOpenSettings: () => void
  /** 状态胶囊文案（默认「已连接」/「已过期」/「未登录」）。 */
  statusLabel?: string | undefined
  /** 已连接时的入口文案（默认「打开 U校园」）。 */
  openLabel?: string | undefined
  /** 未连接时的入口文案（默认「重新登录」）。 */
  reloginLabel?: string | undefined
  /** 设置入口文案（默认「平台设置」）。 */
  settingsLabel?: string | undefined
}

export interface TopbarAccountMenuProps {
  open: boolean
  menuRef: React.MutableRefObject<HTMLDivElement | null>
  authenticated: boolean
  avatarUrl: string | null | undefined
  displayName: string | null | undefined
  accountName: string
  accountSchool: string
  accountId: string | null
  theme: ThemeMode
  accountBusy: boolean
  onToggleOpen: () => void
  onStartLogin: () => void
  onLogout: () => void
  onOpenDownloads: () => void
  onOpenQuickStart?: (() => void) | undefined
  /** 打开「问题反馈与提 Issue」弹窗。 */
  onOpenFeedback?: (() => void) | undefined
  onToggleTheme: () => void
  onOpenExternalHome: () => void
  /** 已接入的第三方平台（仅在已接入时传入），渲染在账号菜单底部。 */
  secondary?: TopbarSecondaryAccount | undefined
  /** 多个已接入的第三方平台（如 U校园 + 教务系统）；与 `secondary` 同时存在时依次渲染。 */
  secondaryAccounts?: readonly TopbarSecondaryAccount[] | undefined
}

const SECONDARY_STATUS_LABEL: Record<TopbarSecondaryAccount['status'], string> = {
  connected: '已连接',
  expired: '已过期',
  idle: '未登录'
}

const SECONDARY_STATUS_TONE: Record<TopbarSecondaryAccount['status'], string> = {
  connected: 'ok',
  expired: 'warn',
  idle: 'idle'
}

function SecondaryAccountBlock({ account }: { account: TopbarSecondaryAccount }): JSX.Element {
  const connected = account.status === 'connected'
  return (
    <div className="studio-popover-secondary">
      <div className="studio-popover-divider" />
      <div className="studio-popover-secondary-head">
        <span className="studio-popover-secondary-name">{account.label}</span>
        <span className={`studio-popover-status ${SECONDARY_STATUS_TONE[account.status]}`}>
          {account.statusLabel ?? SECONDARY_STATUS_LABEL[account.status]}
        </span>
      </div>
      {account.detail ? (
        <div className="studio-popover-secondary-detail">{account.detail}</div>
      ) : null}
      <div className="studio-popover-secondary-actions">
        {connected ? (
          <button type="button" className="studio-popover-item" onClick={account.onOpenPortal}>
            <ExternalLink size={13} />
            <span>{account.openLabel ?? '打开 U校园'}</span>
          </button>
        ) : (
          <button type="button" className="studio-popover-item" onClick={account.onRelogin}>
            <LogIn size={13} />
            <span>{account.reloginLabel ?? '重新登录'}</span>
          </button>
        )}
        <button type="button" className="studio-popover-item" onClick={account.onOpenSettings}>
          <SettingsIcon size={13} />
          <span>{account.settingsLabel ?? '平台设置'}</span>
        </button>
      </div>
    </div>
  )
}

export function TopbarAccountMenu({
  open,
  menuRef,
  authenticated,
  avatarUrl,
  displayName,
  accountName,
  accountSchool,
  accountId,
  theme,
  accountBusy,
  onToggleOpen,
  onStartLogin,
  onLogout,
  onOpenDownloads,
  onOpenQuickStart,
  onOpenFeedback,
  onToggleTheme,
  onOpenExternalHome,
  secondary,
  secondaryAccounts
}: TopbarAccountMenuProps): JSX.Element {
  return (
    <div className="studio-account-wrap" ref={menuRef}>
      <button
        type="button"
        className="studio-account-btn"
        onClick={onToggleOpen}
        aria-label={authenticated ? `学习通账号 ${accountName}` : '学习通账号菜单'}
        aria-expanded={open}
      >
        <SidebarAccountAvatar
          src={authenticated ? avatarUrl : null}
          name={authenticated ? displayName : null}
        />
        <span className="studio-account-label">{authenticated ? accountName : '未登录'}</span>
      </button>

      {open ? (
        <div className="studio-account-popover">
          <div className="studio-account-profile">
            <SidebarAccountAvatar
              src={authenticated ? avatarUrl : null}
              name={authenticated ? displayName : null}
            />
            <div className="studio-account-profile-copy">
              <strong>{authenticated ? accountName : '未登录学习通'}</strong>
              <span>
                {authenticated
                  ? [accountSchool, accountId].filter(Boolean).join(' · ')
                  : '登录后自动同步课程、作业与课件'}
              </span>
            </div>
          </div>

          <div className="studio-popover-actions">
            <button
              type="button"
              className="studio-popover-item"
              onClick={authenticated ? onLogout : onStartLogin}
              disabled={accountBusy}
            >
              {authenticated ? <LogOut size={13} /> : <LogIn size={13} />}
              <span>{authenticated ? '退出登录 / 切换账号' : '登录学习通'}</span>
            </button>
            <div className="studio-popover-divider" />
            <button type="button" className="studio-popover-item" onClick={onOpenDownloads}>
              <Download size={13} />
              <span>下载管理</span>
            </button>
            {onOpenQuickStart ? (
              <button type="button" className="studio-popover-item" onClick={onOpenQuickStart}>
                <Compass size={13} />
                <span>快速开始指南</span>
              </button>
            ) : null}
            {onOpenFeedback ? (
              <button type="button" className="studio-popover-item" onClick={onOpenFeedback}>
                <MessageSquarePlus size={13} />
                <span>反馈问题 / 提 Issue</span>
              </button>
            ) : null}
            <button type="button" className="studio-popover-item" onClick={onToggleTheme}>
              {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
              <span>
                切换主题（当前：
                {theme === 'system' ? '跟随系统' : theme === 'dark' ? '深色' : '浅色'}）
              </span>
            </button>
            <button type="button" className="studio-popover-item" onClick={onOpenExternalHome}>
              <ExternalLink size={13} />
              <span>在浏览器打开学习通</span>
            </button>
          </div>

          {secondary ? <SecondaryAccountBlock account={secondary} /> : null}
          {secondaryAccounts?.map((account) => (
            <SecondaryAccountBlock key={account.label} account={account} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
