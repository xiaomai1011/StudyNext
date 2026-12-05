import { Download, RefreshCw, ShieldCheck, X } from 'lucide-react'
import type { AppUpdateState } from '@shared/types'
import { formatBytes } from '../lib/format'

export function UpdateDownloadProgress({ state }: { state: AppUpdateState }) {
  const downloaded = formatBytes(state.downloadedBytes)
  const bytes =
    state.totalBytes === null ? downloaded : `${downloaded} / ${formatBytes(state.totalBytes)}`
  return (
    <span className="app-update-progress">
      <progress
        max={100}
        value={state.percent ?? undefined}
        aria-label="更新下载进度"
        aria-valuetext={bytes}
      />
      <span>{state.percent === null ? bytes : `${state.percent}% · ${bytes}`}</span>
    </span>
  )
}

interface AppUpdateBannerProps {
  state: AppUpdateState
  onDownload: () => void
  onCancel: () => void
  onInstall: () => void
  onOpenRelease: () => void
  onDismiss: () => void
}

export function AppUpdateBanner({
  state,
  onDownload,
  onCancel,
  onInstall,
  onOpenRelease,
  onDismiss
}: AppUpdateBannerProps) {
  const version = `v${state.latestVersion}`
  let content
  let actions
  switch (state.stage) {
    case 'available':
      content = (
        <>
          <Download size={14} aria-hidden="true" />
          <strong>发现新版本 {version}</strong>
        </>
      )
      actions = (
        <>
          <button
            type="button"
            className="btn small primary"
            onClick={state.canAutoInstall ? onDownload : onOpenRelease}
            disabled={!state.canAutoInstall && !state.releaseUrl}
          >
            {state.canAutoInstall ? '下载更新' : '前往下载页'}
          </button>
          {state.releaseUrl && (
            <button type="button" className="btn small ghost" onClick={onOpenRelease}>
              查看更新
            </button>
          )}
          <button
            type="button"
            className="studio-icon-btn"
            onClick={onDismiss}
            aria-label="关闭更新提示"
            title="关闭更新提示"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </>
      )
      break
    case 'downloading':
    case 'verifying':
      content = (
        <>
          <RefreshCw size={14} className="spin" aria-hidden="true" />
          <span>{state.stage === 'verifying' ? state.message : `正在下载更新 ${version}`}</span>
          {state.stage === 'downloading' && <UpdateDownloadProgress state={state} />}
        </>
      )
      actions = (
        <button type="button" className="btn small ghost" onClick={onCancel}>
          取消
        </button>
      )
      break
    case 'downloaded':
      content = (
        <>
          <ShieldCheck size={14} aria-hidden="true" />
          <strong>新版本 {version} 已下载并校验完成</strong>
        </>
      )
      actions = (
        <>
          <button type="button" className="btn small primary" onClick={onInstall}>
            立即重启并更新
          </button>
          <button type="button" className="btn small ghost" onClick={onDismiss}>
            稍后
          </button>
        </>
      )
      break
    case 'installing':
      content = (
        <>
          <RefreshCw size={14} className="spin" aria-hidden="true" />
          <span>正在退出并安装 {version}，完成后将自动重启…</span>
        </>
      )
      break
    default:
      return null
  }
  return (
    <div className="app-update-banner">
      <div className="app-update-banner-main" role="status">
        {content}
      </div>
      {actions && <div className="app-update-actions">{actions}</div>}
    </div>
  )
}
