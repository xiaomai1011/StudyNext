import { useEffect, useState, type JSX } from 'react'
import {
  Compass,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  LogIn,
  Minus,
  Moon,
  Plus,
  RotateCcw,
  Sun,
  ZoomIn
} from 'lucide-react'
import type { ChaoxingCredentialStatus, ThemeMode } from '@shared/types'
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
  credentialStatus: ChaoxingCredentialStatus | null
  accountBusy: boolean
  quickUsername: string
  quickPassword: string
  showQuickPassword: boolean
  quickSaving: boolean
  onToggleOpen: () => void
  onQuickUsernameChange: (value: string) => void
  onQuickPasswordChange: (value: string) => void
  onToggleShowQuickPassword: () => void
  onSaveQuickAccount: () => void
  onSwitchAccount: (accountId: string) => void
  onStartLogin: () => void
  onOpenDownloads: () => void
  onOpenQuickStart?: (() => void) | undefined
  onToggleTheme: () => void
  onOpenExternalHome: () => void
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
  credentialStatus,
  accountBusy,
  quickUsername,
  quickPassword,
  showQuickPassword,
  quickSaving,
  onToggleOpen,
  onQuickUsernameChange,
  onQuickPasswordChange,
  onToggleShowQuickPassword,
  onSaveQuickAccount,
  onSwitchAccount,
  onStartLogin,
  onOpenDownloads,
  onOpenQuickStart,
  onToggleTheme,
  onOpenExternalHome
}: TopbarAccountMenuProps): JSX.Element {
  return (
    <div className="studio-account-wrap" ref={menuRef}>
      <button
        type="button"
        className="studio-account-btn"
        onClick={onToggleOpen}
        aria-label={authenticated ? `学习通账号 ${accountName}` : '登录或管理账号'}
        aria-expanded={open}
      >
        <SidebarAccountAvatar src={avatarUrl} name={displayName} />
        <span className="studio-account-label">{authenticated ? accountName : '未登录'}</span>
      </button>

      {open ? (
        <div className="studio-account-popover">
          <div className="studio-account-profile">
            <SidebarAccountAvatar src={avatarUrl} name={displayName} />
            <div className="studio-account-profile-copy">
              <strong>{authenticated ? accountName : '未登录学习通'}</strong>
              <span>
                {authenticated
                  ? `${accountSchool}${accountId ? ` · ${accountId}` : ''}`
                  : '登录后自动同步课程、作业与课件'}
              </span>
            </div>
          </div>

          <div className="studio-popover-actions">
            {credentialStatus && credentialStatus.accounts.length > 0
              ? credentialStatus.accounts.map((account) => {
                  const isActive = account.id === credentialStatus.activeAccountId
                  return (
                    <button
                      key={account.id}
                      type="button"
                      className="studio-popover-item"
                      onClick={() => onSwitchAccount(account.id)}
                      disabled={isActive || accountBusy}
                      title={
                        isActive
                          ? '当前正在使用该账号'
                          : `切换到账号 ${account.displayName || account.username}`
                      }
                    >
                      <LogIn size={12} />
                      <span>{account.displayName || account.username}</span>
                      {isActive ? <em>当前</em> : null}
                    </button>
                  )
                })
              : null}
          </div>

          <form
            className="sidebar-account-form"
            onSubmit={(event) => {
              event.preventDefault()
              onSaveQuickAccount()
            }}
          >
            <input
              value={quickUsername}
              onChange={(event) => onQuickUsernameChange(event.target.value)}
              placeholder="学习通手机号或邮箱"
              autoComplete="username"
              disabled={quickSaving}
            />
            <div className="password-field">
              <input
                type={showQuickPassword ? 'text' : 'password'}
                value={quickPassword}
                onChange={(event) => onQuickPasswordChange(event.target.value)}
                placeholder="密码"
                autoComplete="current-password"
                disabled={quickSaving}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={onToggleShowQuickPassword}
                aria-label={showQuickPassword ? '隐藏密码' : '显示密码'}
              >
                {showQuickPassword ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
            <button type="submit" className="btn small" disabled={quickSaving}>
              {quickSaving ? '保存中…' : '保存账号'}
            </button>
          </form>

          <div className="studio-popover-divider" />

          <div className="studio-popover-actions">
            <button
              type="button"
              className="studio-popover-item"
              onClick={onStartLogin}
              disabled={accountBusy}
            >
              <LogIn size={13} />
              <span>{authenticated ? '登录其他学习通账号' : '立即登录学习通'}</span>
            </button>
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
        </div>
      ) : null}
    </div>
  )
}
