import type { JSX } from 'react'
import { RefreshCw, ShieldAlert, X } from 'lucide-react'
import type { PortalVerificationBanner as PortalVerificationBannerState } from '../hooks/usePortalAndDownloads'

export interface PortalVerificationBannerProps {
  banner: PortalVerificationBannerState
  onRetrySync: () => void
  onOpenCoursesEntry: () => void
  onDismiss: () => void
  busy?: boolean
}

/**
 * Portal 顶栏下方的「学习通安全验证」引导条：官方页面完成滑块/图形验证后，
 * 一键重新同步即可解除限制，无需离开应用。
 */
export function PortalVerificationBanner({
  banner,
  onRetrySync,
  onOpenCoursesEntry,
  onDismiss,
  busy = false
}: PortalVerificationBannerProps): JSX.Element {
  return (
    <div className="portal-verify-banner" role="alert" aria-live="polite">
      <div className="portal-verify-banner-main">
        <ShieldAlert size={15} aria-hidden="true" />
        <span>
          <strong>学习通安全验证</strong>{' '}
          请在下方官方页面完成滑块或图形验证；若页面已正常显示且无验证提示，说明限制已解除，直接点击右侧按钮重新同步。
          {banner.detail ? (
            <span className="portal-verify-banner-detail">（{banner.detail}）</span>
          ) : null}
        </span>
      </div>

      <div className="portal-verify-banner-actions">
        <button
          type="button"
          className="portal-verify-banner-link"
          onClick={onOpenCoursesEntry}
          disabled={busy}
        >
          切到课程页
        </button>
        <button
          type="button"
          className="portal-verify-banner-cta"
          onClick={onRetrySync}
          disabled={busy}
        >
          <RefreshCw size={13} aria-hidden="true" />
          已完成验证，重新同步
        </button>
        <button
          type="button"
          className="portal-verify-banner-close"
          aria-label="关闭安全验证提示"
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
