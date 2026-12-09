import type { JSX } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react'
import { Modal } from './Modal'

interface UnipusLoginDialogProps {
  busy: boolean
  opening: boolean
  error: string | null
  onClose: () => void
  onReopenLoginWindow: () => void
  onComplete: () => void
}

const GUIDANCE =
  '请在弹出的 U校园 官方登录窗口完成登录（含验证码），登录成功后 StudyNext 将自动识别并开始同步，无需手动确认。'

export function UnipusLoginDialog({
  busy,
  opening,
  error,
  onClose,
  onReopenLoginWindow,
  onComplete
}: UnipusLoginDialogProps): JSX.Element {
  const waiting = !opening && !busy && !error
  return (
    <Modal
      title="登录 U校园 AI 版"
      subtitle="官方登录页 · 登录后自动识别并同步"
      closeOnEscape={!busy}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button
            type="button"
            className="btn"
            onClick={onReopenLoginWindow}
            disabled={busy || opening}
          >
            <ExternalLink size={13} /> 重新打开登录窗
          </button>
          <button type="button" className="btn" onClick={onComplete} disabled={busy || opening}>
            {busy ? <RefreshCw size={13} className="spin" /> : <CheckCircle2 size={13} />}
            {busy ? '正在连接并同步…' : '手动确认登录'}
          </button>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
        </>
      }
    >
      <div className="unipus-login-dialog">
        <div className="unipus-login-steps">
          <span className="unipus-login-step">
            <ShieldCheck size={13} aria-hidden="true" />
            {GUIDANCE}
          </span>
          <span className="unipus-login-note">
            登录全程在 U校园 官方页面完成（含极验/短信验证码）。StudyNext 只在隔离的 Chromium
            分区内保留会话，不会读取或保存你的账号密码。
          </span>
        </div>

        {opening ? (
          <div className="unipus-login-hint" role="status">
            <RefreshCw size={13} className="spin" aria-hidden="true" />
            <span>正在打开 U校园 官方登录窗口…</span>
          </div>
        ) : null}

        {waiting ? (
          <div className="unipus-login-waiting" role="status" aria-live="polite">
            <span className="unipus-login-waiting-dot" aria-hidden="true" />
            <span>正在等待官方登录完成，成功后将自动连接…</span>
          </div>
        ) : null}

        {error ? (
          <div className="unipus-login-error" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}
      </div>
    </Modal>
  )
}
