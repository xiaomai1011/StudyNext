import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink, ShieldCheck, X } from 'lucide-react'
import { CHAOXING_LOGIN_URL } from '@shared/constants'
import type { PortalState } from '@shared/types'
import type { ToastKind } from './ToastStack'
import { registerModal } from './modal-focus'
import { errorMessage } from '../lib/format'

interface LoginDialogProps {
  onClose: () => void
  onAuthenticated: () => void
  busy: boolean
  notify: (kind: ToastKind, message: string) => void
}

export function LoginDialog({ onClose, onAuthenticated, busy, notify }: LoginDialogProps) {
  const api = window.studynext
  const dialogId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const dismissRef = useRef({ onClose, busy })
  dismissRef.current = { onClose, busy }
  useEffect(() => {
    const element = dialogRef.current
    if (!element) return
    return registerModal({
      id: dialogId,
      element,
      onClose: () => dismissRef.current.onClose(),
      closeOnEscape: () => !dismissRef.current.busy
    })
  }, [dialogId])
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState<PortalState | null>(null)

  useLayoutEffect(() => {
    const node = stageRef.current
    if (!node) return
    const syncBounds = (): void => {
      const rect = node.getBoundingClientRect()
      if (rect.width < 8 || rect.height < 8) return
      void api.portal
        .setBounds({
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        })
        .catch(() => undefined)
    }
    syncBounds()
    const observer = new ResizeObserver(syncBounds)
    observer.observe(node)
    window.addEventListener('resize', syncBounds)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
      void api.portal.hide().catch(() => undefined)
    }
  }, [api.portal])

  useEffect(() => {
    let alive = true
    let loginPageOpened = false
    let openTriggered = false
    let finished = false
    const unsubscribe = api.portal.onState((next) => {
      setState(next)
      if (next.state === 'loading' || next.loginState === 'logged_out' || openTriggered)
        loginPageOpened = true
      if (
        loginPageOpened &&
        next.loginState === 'logged_in' &&
        next.state === 'ready' &&
        !finished
      ) {
        finished = true
        onAuthenticated()
      }
    })
    // Wait for Strict Mode's effect replay before opening the official page.
    void Promise.resolve()
      .then(() => {
        if (!alive) return undefined
        openTriggered = true
        return api.portal.openUrl(CHAOXING_LOGIN_URL)
      })
      .catch((error: unknown) => {
        if (alive) notify('error', errorMessage(error))
      })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [api.portal, notify, onAuthenticated])

  const loadFailed = state?.state === 'error' || state?.state === 'blocked'

  return createPortal(
    <div className="login-dialog-backdrop" role="dialog" aria-modal="true" aria-label="登录学习通">
      <div className="login-dialog" ref={dialogRef} tabIndex={-1}>
        <header className="login-dialog-head">
          <div>
            <div className="eyebrow">
              <ShieldCheck size={12} /> 隔离会话 · 官方登录页
            </div>
            <h2>登录学习通</h2>
            <p>账号密码和扫码均在学习通官方页面完成，StudyNext 不在本地保存你的登录密码。</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭登录窗口"
          >
            <X size={16} />
          </button>
        </header>
        <div className="login-dialog-status">
          <span
            className={`status-dot ${loadFailed ? 'error' : state?.state === 'ready' ? 'ready' : ''}`}
          />
          <span>
            {busy
              ? '正在确认学习通登录状态…'
              : loadFailed
                ? state?.error
                : state?.state === 'ready'
                  ? state.displayUrl || '学习通登录页'
                  : '正在打开学习通登录页…'}
          </span>
        </div>
        <div className="login-dialog-stage" ref={stageRef} />
        <footer className="login-dialog-foot">
          <span>登录后将进入账号的独立工作区。</span>
          {state?.loginState === 'logged_in' ? (
            <button type="button" className="btn small" onClick={onAuthenticated} disabled={busy}>
              确认登录状态
            </button>
          ) : null}
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void api.app.openExternal(CHAOXING_LOGIN_URL)
            }}
          >
            <ExternalLink size={12} /> 在浏览器打开
          </button>
          <button type="button" className="btn small" onClick={onClose} disabled={busy}>
            取消
          </button>
        </footer>
      </div>
    </div>,
    document.body
  )
}
