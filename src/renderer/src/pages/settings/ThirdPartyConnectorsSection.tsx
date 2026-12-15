import type { JSX } from 'react'
import { ExternalLink, LogIn, LogOut, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import type {
  AppSettings,
  Course,
  JwxtSnapshot,
  UnipusAuthState,
  UnipusSessionStatus
} from '@shared/types'
import { isSyncStale } from '@shared/domain'
import { formatOptionalDateTime } from '../../lib/format'
import { JwxtConnectorCard, type JwxtConnectorActions } from './JwxtConnectorCard'

/** 设置页「第三方学习平台接入」暴露的 U校园 操作集合（由 App 注入）。 */
export interface SettingsUnipusActions {
  handleStartLogin: () => void
  handleOpenPortal: () => void
  handleSync: (force?: boolean) => Promise<void>
  handleCancel: () => void
  handleCheck: () => Promise<void>
  handleOpenLogout: () => void
  syncing: boolean
  cancelling: boolean
}

const UNIPUS_AUTH_STATE_LABEL: Record<UnipusAuthState, string> = {
  unknown: '未登录',
  logged_out: '未登录',
  authenticated: '已登录',
  expired: '登录已过期'
}

function unipusAuthStateColor(state: UnipusAuthState): string {
  if (state === 'authenticated') return 'var(--success)'
  if (state === 'expired') return 'var(--warning)'
  return 'var(--text-faint)'
}

import type { WorkspaceCapabilities } from '../../lib/workspace-capabilities'

export interface ThirdPartyConnectorsSectionProps {
  settings: AppSettings
  capabilities?: WorkspaceCapabilities
  unipus: UnipusSessionStatus
  unipusActions: SettingsUnipusActions
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  /** 教务系统快照与操作（可选）；传入时在 U校园 卡片下方渲染只读连接器。 */
  jwxt?: JwxtSnapshot | undefined
  courses?: readonly Course[] | undefined
  jwxtActions?: JwxtConnectorActions | undefined
}

/**
 * 「第三方学习平台接入（可选）」卡片：U校园 连接状态、手动同步与后台自动同步开关。
 *
 * 保持与设置页一致的标题、ARIA 标签与滚动定位结构（`third-party-connectors-title`）。
 */
export function ThirdPartyConnectorsSection({
  settings,
  unipus,
  unipusActions,
  capabilities,
  onUpdateSettings,
  jwxt,
  courses = [],
  jwxtActions
}: ThirdPartyConnectorsSectionProps): JSX.Element {
  return (
    <div
      className="third-party-connectors"
      id="settings-unipus"
      tabIndex={-1}
      aria-labelledby="third-party-connectors-title"
    >
      <div className="third-party-connectors-head">
        <h3 id="third-party-connectors-title">第三方学习平台接入（可选）</h3>
        <p>
          按需接入学习通以外的外部学习平台；接入后课程、作业、成绩与通知将自动合并到主工作区，未接入时不会打扰主界面。
        </p>
      </div>
      <div className="chaoxing-card unipus-card">
        <div className="chaoxing-card-head">
          <div>
            <div className="setting-label">U校园 AI 版</div>
            <div className="setting-desc">
              官方隔离会话只读同步 · 纯 HTTPS 接口 · 不保存账号密码
            </div>
          </div>
          <span className="chaoxing-badge">
            <span className="dot" style={{ background: unipusAuthStateColor(unipus.authState) }} />
            {UNIPUS_AUTH_STATE_LABEL[unipus.authState]}
          </span>
        </div>
        <div className="chaoxing-grid">
          <div>
            <span>账号</span>
            <strong>{unipus.displayName ?? '—'}</strong>
          </div>
          <div>
            <span>学校</span>
            <strong>{unipus.school ?? '—'}</strong>
          </div>
          <div>
            <span>最近检查</span>
            <strong>{formatOptionalDateTime(unipus.checkedAt)}</strong>
          </div>
          <div>
            <span>最近同步</span>
            <strong>{formatOptionalDateTime(unipus.lastSyncAt)}</strong>
          </div>
          <div>
            <span>课程 / 作业</span>
            <strong>
              {unipus.syncedCourses} / {unipus.syncedTasks}
            </strong>
          </div>
          <div>
            <span>单元 / 考试</span>
            <strong>
              {unipus.syncedChapters} / {unipus.syncedExams}
            </strong>
          </div>
          <div>
            <span>通知 / 资料</span>
            <strong>
              {unipus.syncedNotices} / {unipus.syncedMaterials}
            </strong>
          </div>
          <div>
            <span>数据新鲜度</span>
            <strong>
              {!unipus.lastSyncAt
                ? '尚未同步'
                : settings.autoRefreshMinutes === 0
                  ? '自动刷新已关闭'
                  : isSyncStale(unipus.lastSyncAt, settings.autoRefreshMinutes)
                    ? '数据已过期'
                    : '数据新鲜'}
            </strong>
          </div>
          <div>
            <span>账号绑定</span>
            <strong>{unipus.accountBound ? '已绑定当前工作区' : '未绑定'}</strong>
          </div>
        </div>
        <div className="setting-desc" style={{ marginTop: 8 }}>
          {unipus.message}
        </div>
        {unipus.warnings.length > 0 ? (
          <ul className="unipus-settings-warnings">
            {unipus.warnings.slice(0, 4).map((warning) => (
              <li key={warning}>
                <TriangleAlert size={12} aria-hidden="true" />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="chaoxing-actions">
          {unipus.authState === 'authenticated' ? (
            <button
              type="button"
              className="btn small"
              onClick={unipusActions.handleOpenLogout}
              disabled={unipusActions.syncing}
            >
              <LogOut size={13} /> 退出 U校园 登录
            </button>
          ) : (
            <button
              type="button"
              className="btn small primary"
              onClick={unipusActions.handleStartLogin}
              disabled={unipusActions.syncing || capabilities?.canSync === false}
            >
              <LogIn size={13} />
              {unipus.authState === 'expired' ? '重新登录 U校园' : '登录 U校园'}
            </button>
          )}
          <button
            type="button"
            className="btn small"
            onClick={() => void unipusActions.handleCheck()}
            disabled={unipusActions.syncing}
          >
            <ShieldCheck size={13} /> 检查会话
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => void unipusActions.handleSync(true)}
            disabled={
              capabilities?.canSync === false ||
              unipusActions.syncing ||
              unipus.authState !== 'authenticated'
            }
          >
            <RefreshCw size={13} className={unipusActions.syncing ? 'spin' : undefined} />
            {unipusActions.syncing ? '正在同步…' : '立即同步'}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={unipusActions.handleOpenPortal}
            disabled={unipusActions.syncing}
          >
            <ExternalLink size={13} /> 打开 U校园门户
          </button>
          {unipusActions.syncing ? (
            <button
              type="button"
              className="btn small"
              onClick={unipusActions.handleCancel}
              disabled={unipusActions.cancelling}
            >
              {unipusActions.cancelling ? '正在取消…' : '取消同步'}
            </button>
          ) : null}
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">后台自动同步 U校园</div>
            <div className="setting-desc">
              默认关闭：U校园登录凭证有效期较短，推荐需要更新数据时手动同步；开启后仅在会话有效期间按上方刷新频率自动同步，过期后立即停止。
            </div>
          </div>
          <label className="unipus-switch">
            <input
              type="checkbox"
              checked={settings.unipusAutoSyncEnabled}
              disabled={capabilities?.canWriteSettings === false}
              onChange={(event) =>
                void onUpdateSettings({ unipusAutoSyncEnabled: event.target.checked })
              }
              aria-label="后台自动同步 U校园"
            />
            <span className="unipus-switch-track" aria-hidden="true">
              <span className="unipus-switch-thumb" />
            </span>
            <span className="unipus-switch-label">
              {settings.unipusAutoSyncEnabled ? '已开启' : '已关闭'}
            </span>
          </label>
        </div>
      </div>

      {jwxtActions ? (
        <JwxtConnectorCard
          settings={settings}
          jwxt={jwxt}
          courses={courses}
          capabilities={capabilities}
          actions={jwxtActions}
          onUpdateSettings={(patch) => void onUpdateSettings(patch)}
        />
      ) : null}
    </div>
  )
}
