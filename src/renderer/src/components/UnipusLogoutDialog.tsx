import { useState, type JSX } from 'react'
import { AlertTriangle, LogOut } from 'lucide-react'
import { Modal } from './Modal'

interface UnipusLogoutDialogProps {
  busy: boolean
  displayName: string | null
  school: string | null
  onClose: () => void
  onConfirm: (options: { clearLocalData: boolean }) => void
}

/**
 * U校园 退出确认：可选同时清理本地 U校园 缓存并解除账号绑定。
 */
export function UnipusLogoutDialog({
  busy,
  displayName,
  school,
  onClose,
  onConfirm
}: UnipusLogoutDialogProps): JSX.Element {
  const [clearLocalData, setClearLocalData] = useState(false)
  const identity = [displayName?.trim(), school?.trim()].filter(Boolean).join(' · ')

  return (
    <Modal
      title="退出 U校园 登录？"
      subtitle="隔离会话与内存凭据会被立即清除"
      closeOnEscape={!busy}
      onClose={onClose}
      footer={
        <>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="btn danger"
            onClick={() => onConfirm({ clearLocalData })}
            disabled={busy}
          >
            <LogOut size={13} /> {busy ? '正在退出…' : '退出 U校园 登录'}
          </button>
        </>
      }
    >
      <div className="unipus-logout-dialog">
        <p className="confirm-copy">
          {identity ? `即将退出「${identity}」的 U校园 会话。` : '即将退出当前 U校园 会话。'}
          退出后 StudyNext 不再自动同步 U校园 数据，直到你重新登录。
        </p>

        <label className="unipus-logout-option">
          <input
            type="checkbox"
            checked={clearLocalData}
            disabled={busy}
            onChange={(event) => setClearLocalData(event.target.checked)}
          />
          <span>同时清理本地 U校园 缓存并解除账号绑定</span>
        </label>

        {clearLocalData ? (
          <div className="confirm-warning">
            <AlertTriangle size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            已同步的 U校园
            课程、单元、作业、考试、通知与资料会从本机删除，且无法撤销；解绑后才能绑定另一个 U校园
            账号。
          </div>
        ) : (
          <div className="unipus-logout-hint">
            不勾选时保留本地缓存，重新登录同一账号后可直接继续使用。
          </div>
        )}
      </div>
    </Modal>
  )
}
