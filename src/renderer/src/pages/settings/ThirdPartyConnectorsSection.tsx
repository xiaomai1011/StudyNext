import { useState, type JSX } from 'react'
import {
  ExternalLink,
  Languages,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import type { AppSettings, UnipusAuthState, UnipusSessionStatus } from '@shared/types'
import { isSyncStale } from '@shared/domain'
import {
  EXTERNAL_CONNECTOR_IDS,
  EXTERNAL_CONNECTOR_MANIFESTS,
  type ExternalConnectorId
} from '@shared/platform-connector'
import { formatOptionalDateTime } from '../../lib/format'
import {
  EXTERNAL_PLATFORM_META,
  ExternalConnectorCard,
  ExternalConnectorSkeletonModal,
  PlatformTile,
  isExternalActive
} from './ExternalConnectorsList'
import type { ExternalConnectorsActions } from '../../hooks/useExternalConnectors'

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

const UNIPUS_LABEL = 'U校园 AI 版'
const UNIPUS_AUTH_TAG = '官方会话'
const UNIPUS_PITCH = '课程、作业、单元与考试只读同步'

const UNIPUS_AUTH_STATE_LABEL: Record<UnipusAuthState, string> = {
  unknown: '未登录',
  logged_out: '未登录',
  authenticated: '已登录',
  expired: '登录已过期'
}

const UNIPUS_AUTH_STATE_TONE: Record<UnipusAuthState, string> = {
  unknown: 'is-idle',
  logged_out: 'is-idle',
  authenticated: 'is-ok',
  expired: 'is-warn'
}

function unipusFreshnessLabel(lastSyncAt: string | null, autoRefreshMinutes: number): string {
  if (!lastSyncAt) return '尚未同步'
  if (autoRefreshMinutes === 0) return '自动刷新已关闭'
  return isSyncStale(lastSyncAt, autoRefreshMinutes) ? '数据已过期' : '数据新鲜'
}

import type { WorkspaceCapabilities } from '../../lib/workspace-capabilities'

export interface ThirdPartyConnectorsSectionProps {
  settings: AppSettings
  capabilities?: WorkspaceCapabilities
  unipus: UnipusSessionStatus
  unipusActions: SettingsUnipusActions
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  /** 扩展平台连接器操作；缺省时只展示 U校园 一个平台。 */
  externalConnectors?: ExternalConnectorsActions | undefined
}

/**
 * 「第三方学习平台接入（可选）」统一入口：U校园 AI 版 + 雨课堂 + Canvas LMS +
 * 中国大学MOOC + 智慧树 + 日历订阅 全部收敛在此，支持多平台同时展开与同时接入。
 *
 * 保持与设置页一致的标题、ARIA 标签与滚动定位结构（`third-party-connectors-title`）。
 */
export function ThirdPartyConnectorsSection({
  settings,
  unipus,
  unipusActions,
  capabilities,
  onUpdateSettings,
  externalConnectors
}: ThirdPartyConnectorsSectionProps): JSX.Element {
  const [unipusExpanded, setUnipusExpanded] = useState(false)
  const [expandedIds, setExpandedIds] = useState<ExternalConnectorId[]>([])

  const unipusConnected = unipus.authState === 'authenticated' || Boolean(unipus.lastSyncAt)
  const unipusActive = unipusConnected || unipus.authState === 'expired'
  const unipusCardVisible = unipusActive || unipusExpanded
  // 未登录态下「立即同步」仍需可见但恒为禁用；提前求值避免 JSX 分支内的类型收窄报错。
  const unipusSyncDisabled =
    capabilities?.canSync === false || unipusActions.syncing || unipus.authState !== 'authenticated'

  const externalIds: readonly ExternalConnectorId[] = externalConnectors
    ? EXTERNAL_CONNECTOR_IDS
    : []
  const snapshotOf = (id: ExternalConnectorId) =>
    externalConnectors?.snapshots.find((item) => item.id === id)
  const activeIds = externalIds.filter((id) => isExternalActive(snapshotOf(id)))
  const cardIds = externalIds.filter((id) => activeIds.includes(id) || expandedIds.includes(id))
  const tileIds = externalIds.filter((id) => !cardIds.includes(id))

  const connectedCount = (unipusActive ? 1 : 0) + activeIds.length
  const totalCount = 1 + externalIds.length
  const showGrid = !unipusCardVisible || tileIds.length > 0

  const expandExternal = (id: ExternalConnectorId): void =>
    setExpandedIds((current) => (current.includes(id) ? current : [...current, id]))
  const collapseExternal = (id: ExternalConnectorId): void =>
    setExpandedIds((current) => current.filter((item) => item !== id))

  return (
    <div
      className="third-party-connectors"
      id="settings-unipus"
      tabIndex={-1}
      aria-labelledby="third-party-connectors-title"
    >
      <div className="third-party-connectors-head st-tp-head">
        <div className="st-tp-head-main">
          <h3 id="third-party-connectors-title">第三方学习平台接入（可选）</h3>
          <p>
            除学习通与教务系统外的外部学习平台统一在此接入；支持同时接入多个平台，未接入时不打扰主界面。
          </p>
        </div>
        <span className="st-tp-count">
          {connectedCount > 0 ? `已接入 ${connectedCount} / ${totalCount}` : '支持多平台同时接入'}
        </span>
      </div>

      <div className="st-conn-stack">
        {unipusCardVisible ? (
          <div className="st-conn-card">
            <div className="st-conn-head">
              <div className="st-conn-head-main">
                <span className="st-conn-icon is-unipus" aria-hidden="true">
                  <Languages size={17} />
                </span>
                <div className="st-conn-head-copy">
                  <div className="setting-label">{UNIPUS_LABEL}</div>
                  <div className="setting-desc">
                    官方隔离会话只读同步 · 纯 HTTPS 接口 · 不保存账号密码
                  </div>
                </div>
              </div>
              <div className="st-ext-head-side">
                <span className={`st-conn-status ${UNIPUS_AUTH_STATE_TONE[unipus.authState]}`}>
                  <span className="dot" aria-hidden="true" />
                  {UNIPUS_AUTH_STATE_LABEL[unipus.authState]}
                </span>
                {unipusActive ? null : (
                  <button
                    type="button"
                    className="st-ext-collapse"
                    onClick={() => setUnipusExpanded(false)}
                  >
                    收起
                  </button>
                )}
              </div>
            </div>

            {unipusConnected ? (
              <div className="st-conn-metrics">
                <span className="st-metric">
                  <span>账号</span>
                  <strong>{unipus.displayName ?? '—'}</strong>
                </span>
                <span className="st-metric">
                  <span>学校</span>
                  <strong>{unipus.school ?? '—'}</strong>
                </span>
                <span className="st-metric">
                  <span>最近同步</span>
                  <strong>{formatOptionalDateTime(unipus.lastSyncAt)}</strong>
                </span>
                <span className="st-metric">
                  <span>课程 / 作业</span>
                  <strong>
                    {unipus.syncedCourses} / {unipus.syncedTasks}
                  </strong>
                </span>
                <span className="st-metric">
                  <span>单元 / 考试</span>
                  <strong>
                    {unipus.syncedChapters} / {unipus.syncedExams}
                  </strong>
                </span>
                <span className="st-metric">
                  <span>通知 / 资料</span>
                  <strong>
                    {unipus.syncedNotices} / {unipus.syncedMaterials}
                  </strong>
                </span>
                <span className="st-metric">
                  <span>账号绑定</span>
                  <strong>{unipus.accountBound ? '已绑定当前工作区' : '未绑定'}</strong>
                </span>
              </div>
            ) : unipus.authState === 'expired' && unipus.message ? (
              <p className="st-conn-statusline">{unipus.message}</p>
            ) : (
              <p className="st-conn-statusline">
                尚未连接 U校园。登录后可只读同步课程、作业、单元、考试、通知与资料。
              </p>
            )}

            {unipusConnected ? (
              <p className="st-conn-statusline">
                {unipus.message}
                <span className="st-micro-badge">
                  {unipusFreshnessLabel(unipus.lastSyncAt, settings.autoRefreshMinutes)}
                </span>
              </p>
            ) : null}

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

            <div className="st-conn-actions">
              {unipus.authState === 'authenticated' ? (
                <button
                  type="button"
                  className="btn small primary"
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
              {unipus.authState === 'authenticated' ? null : (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void unipusActions.handleSync(true)}
                  disabled={unipusSyncDisabled}
                >
                  <RefreshCw size={13} /> 立即同步
                </button>
              )}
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
              {unipus.authState === 'authenticated' ? (
                <button
                  type="button"
                  className="btn small st-action-end"
                  onClick={unipusActions.handleOpenLogout}
                  disabled={unipusActions.syncing}
                >
                  <LogOut size={13} /> 退出 U校园 登录
                </button>
              ) : null}
            </div>

            <div className="setting-row st-conn-toggle-row">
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
        ) : null}

        {externalConnectors
          ? cardIds.map((id) => {
              const snapshot = snapshotOf(id)
              if (!snapshot) return null
              return (
                <ExternalConnectorCard
                  key={id}
                  snapshot={snapshot}
                  actions={externalConnectors}
                  capabilities={capabilities}
                  active={activeIds.includes(id)}
                  onCollapse={() => collapseExternal(id)}
                />
              )
            })
          : null}

        {showGrid ? (
          <div className="st-tp-grid">
            {unipusCardVisible ? null : (
              <PlatformTile
                id="unipus"
                label={UNIPUS_LABEL}
                Icon={Languages}
                authTag={UNIPUS_AUTH_TAG}
                pitch={UNIPUS_PITCH}
                onExpand={() => setUnipusExpanded(true)}
              />
            )}
            {tileIds.map((id) => (
              <PlatformTile
                key={id}
                id={id}
                label={EXTERNAL_CONNECTOR_MANIFESTS[id].label}
                Icon={EXTERNAL_PLATFORM_META[id].icon}
                authTag={EXTERNAL_PLATFORM_META[id].authTag}
                pitch={EXTERNAL_PLATFORM_META[id].pitch}
                onExpand={() => expandExternal(id)}
              />
            ))}
          </div>
        ) : null}
      </div>

      {externalConnectors ? <ExternalConnectorSkeletonModal actions={externalConnectors} /> : null}
    </div>
  )
}
