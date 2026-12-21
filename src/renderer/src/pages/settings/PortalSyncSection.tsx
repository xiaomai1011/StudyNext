import { useEffect, useState, type JSX } from 'react'
import {
  BookOpen,
  ChevronDown,
  ExternalLink,
  FolderOpen,
  LockKeyhole,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert
} from 'lucide-react'
import type {
  AppInfo,
  AppSettings,
  ChaoxingSessionStatus,
  Course,
  JwxtSnapshot,
  PortalSecurityState,
  SyncProgressEvent,
  SyncStatus,
  UnipusSessionStatus
} from '@shared/types'
import { isSyncStale } from '@shared/domain'
import { isChaoxingSecurityBlocked } from '@shared/sync-feedback'
import type { ManualSyncResult, SyncRunResult } from '@shared/sync-controller'
import type { ToastKind } from '../../components/ToastStack'
import { errorMessage, formatOptionalDateTime } from '../../lib/format'
import {
  ThirdPartyConnectorsSection,
  type SettingsUnipusActions
} from './ThirdPartyConnectorsSection'
import { JwxtConnectorCard, type JwxtConnectorActions } from './JwxtConnectorCard'
import type { ExternalConnectorsActions } from '../../hooks/useExternalConnectors'
import {
  AUTH_STATE_LABEL,
  SYNC_STATE_LABEL,
  chaoxingAuthStateTone,
  snapshotSyncStateLabel,
  type SettingsUpdater
} from './helpers'

import { workspaceCapabilities, type WorkspaceCapabilities } from '../../lib/workspace-capabilities'

export interface PortalSyncSectionProps {
  capabilities?: WorkspaceCapabilities
  settings: AppSettings
  syncStatus: SyncStatus
  chaoxing: ChaoxingSessionStatus
  unipus: UnipusSessionStatus
  unipusActions: SettingsUnipusActions
  appInfo: AppInfo
  accountBusy: boolean
  /** 教务系统（只读）快照与操作；可选，缺省时不渲染连接器卡片。 */
  jwxt?: JwxtSnapshot | undefined
  courses?: readonly Course[] | undefined
  jwxtActions?: JwxtConnectorActions | undefined
  /** 扩展平台连接器操作；缺省时不渲染扩展平台目录与卡片。 */
  externalConnectors?: ExternalConnectorsActions | undefined
  update: SettingsUpdater
  notify: (kind: ToastKind, message: string) => void
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  onSyncRun: () => Promise<SyncRunResult>
  onChaoxingCheck: () => Promise<ChaoxingSessionStatus>
  onChaoxingSync: (force?: boolean) => Promise<ManualSyncResult>
  onCancelSync?: (() => Promise<boolean>) | undefined
  onConnectChaoxing: () => void
  onLogout: () => void
  onOpenChaoxingHome: () => void
  /** 打开学习通验证页面并在 Portal 内展示安全验证引导条。 */
  onOpenChaoxingVerification?: (() => void) | undefined
}

/** 「学习通与同步」分区：连接卡片、第三方接入、同步状态、SSO 域名与安全基线。 */
export function PortalSyncSection({
  capabilities,
  settings,
  syncStatus,
  chaoxing,
  unipus,
  unipusActions,
  appInfo,
  accountBusy,
  jwxt,
  courses,
  jwxtActions,
  externalConnectors,
  update,
  notify,
  onUpdateSettings,
  onSyncRun,
  onChaoxingCheck,
  onChaoxingSync,
  onCancelSync,
  onConnectChaoxing,
  onLogout,
  onOpenChaoxingHome,
  onOpenChaoxingVerification
}: PortalSyncSectionProps): JSX.Element {
  const permissions = capabilities ?? workspaceCapabilities(appInfo.workspace.mode)
  const [security, setSecurity] = useState<PortalSecurityState | null>(null)
  const [busy, setBusy] = useState(false)
  const [syncingChaoxing, setSyncingChaoxing] = useState(false)
  const [syncProgress, setSyncProgress] = useState<SyncProgressEvent | null>(null)
  const [domainsDraft, setDomainsDraft] = useState<string | null>(null)
  const ssoDomainsText = domainsDraft ?? settings.trustedSsoDomains.join('\n')
  const [ssoSaving, setSsoSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void window.studynext.portal
      .securityState()
      .then((next) => {
        if (alive) setSecurity(next)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const unsubscribe = window.studynext.chaoxing.onSyncProgress((event) => {
      setSyncProgress(event)
    })
    return unsubscribe
  }, [])

  const runSync = async (): Promise<void> => {
    setBusy(true)
    setSyncingChaoxing(true)
    try {
      const result = await onSyncRun()
      notify(result.toastKind, result.message)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusy(false)
      setSyncingChaoxing(false)
    }
  }

  const checkChaoxing = async (): Promise<void> => {
    setBusy(true)
    try {
      const status = await onChaoxingCheck()
      if (status.authState === 'authenticated') {
        notify(
          'success',
          `已确认学习通登录态${status.displayName ? `：${status.displayName}` : ''}`
        )
      } else if (status.authState === 'expired') {
        notify('info', '学习通登录态已过期，请在 Portal 中重新登录。')
      } else if (status.authState === 'logged_out') {
        notify('info', '尚未在 Portal 登录学习通。')
      } else {
        notify('info', status.message)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const syncChaoxing = async (): Promise<void> => {
    setBusy(true)
    setSyncingChaoxing(true)
    try {
      const result = await onChaoxingSync(true)
      notify(result.toastKind, result.message)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusy(false)
      setSyncingChaoxing(false)
    }
  }

  const cancelChaoxingSync = async (): Promise<void> => {
    try {
      if (onCancelSync) {
        await onCancelSync()
      } else {
        await window.studynext.chaoxing.cancel()
        notify('info', '正在请求取消当前同步…')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const chooseDownloadDirectory = async (): Promise<void> => {
    try {
      const directory = await window.studynext.portal.chooseDownloadDirectory()
      if (!directory) return
      await onUpdateSettings({ downloadDirectory: directory })
      notify('success', `资料下载目录已更新：${directory}`)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const saveSsoDomains = async (): Promise<void> => {
    const domains = [
      ...new Set(
        ssoDomainsText
          .split(/[\s,;]+/)
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean)
      )
    ]
    setSsoSaving(true)
    try {
      await onUpdateSettings({ trustedSsoDomains: domains })
      setDomainsDraft((current) => (current === domainsDraft ? null : current))
      notify('success', domains.length > 0 ? '校园 SSO 域名已保存' : '校园 SSO 域名已清空')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSsoSaving(false)
    }
  }

  const chaoxingConnected = chaoxing.authState === 'authenticated' || Boolean(chaoxing.lastSyncAt)
  const chaoxingFreshness = !chaoxing.lastSyncAt
    ? '尚未同步'
    : settings.autoRefreshMinutes === 0
      ? '自动刷新已关闭'
      : isSyncStale(chaoxing.lastSyncAt, settings.autoRefreshMinutes)
        ? '数据已过期'
        : '数据新鲜'
  const showSyncBanner = syncStatus.state === 'failure' || syncStatus.state === 'partial'
  // 未登录态下「仅同步学习通」仍需可见但恒为禁用；提前求值避免 JSX 分支内的类型收窄报错。
  const chaoxingSyncDisabled =
    !permissions.canSync || busy || accountBusy || chaoxing.authState !== 'authenticated'

  return (
    <section
      className="settings-section"
      id="settings-portal"
      aria-labelledby="settings-portal-title"
    >
      <div className="settings-section-head">
        <h2 id="settings-portal-title">账号与同步</h2>
        <p>
          接入学习通、学校教务系统与第三方学习平台。保留隔离的 Web Session，不在本地保存登录密码。
        </p>
      </div>
      <div className="settings-rows">
        {/* 上半部分：平台连接卡（学习通 / U校园 / 教务） */}
        <div className="st-conn-stack">
          <div className="st-conn-card">
            <div className="st-conn-head">
              <div className="st-conn-head-main">
                <span className="st-conn-icon is-chaoxing" aria-hidden="true">
                  <BookOpen size={17} />
                </span>
                <div className="st-conn-head-copy">
                  <div className="setting-label">学习通连接</div>
                  <div className="setting-desc">官方隔离会话 · 课表/课程/作业/通知只读同步</div>
                </div>
              </div>
              <span className={`st-conn-status ${chaoxingAuthStateTone(chaoxing.authState)}`}>
                <span className="dot" aria-hidden="true" />
                {AUTH_STATE_LABEL[chaoxing.authState]}
              </span>
            </div>

            {chaoxingConnected ? (
              <>
                <div className="st-conn-metrics">
                  <span className="st-metric">
                    <span>账号</span>
                    <strong>{chaoxing.displayName ?? '—'}</strong>
                  </span>
                  <span className="st-metric">
                    <span>学校</span>
                    <strong>{chaoxing.school ?? '—'}</strong>
                  </span>
                  <span className="st-metric">
                    <span>最近同步</span>
                    <strong>{formatOptionalDateTime(chaoxing.lastSyncAt)}</strong>
                  </span>
                  <span className="st-metric">
                    <span>课程 / 作业</span>
                    <strong>
                      {chaoxing.syncedCourses} / {chaoxing.syncedTasks}
                    </strong>
                  </span>
                  <span className="st-metric">
                    <span>章节 / 考试</span>
                    <strong>
                      {chaoxing.syncedChapters} / {chaoxing.syncedExams}
                    </strong>
                  </span>
                  <span className="st-metric">
                    <span>通知 / 资料</span>
                    <strong>
                      {chaoxing.syncedNotices} / {chaoxing.syncedMaterials}
                    </strong>
                  </span>
                </div>
                <p className="st-conn-statusline">
                  {chaoxing.message}
                  {chaoxing.detail ? ` ${chaoxing.detail}` : ''}
                  <span className="st-micro-badge">{chaoxingFreshness}</span>
                </p>
              </>
            ) : chaoxing.authState === 'expired' && chaoxing.message ? (
              <p className="st-conn-statusline">
                {chaoxing.message}
                {chaoxing.detail ? ` ${chaoxing.detail}` : ''}
                <span className="st-micro-badge">{chaoxingFreshness}</span>
              </p>
            ) : (
              <p className="st-conn-statusline">
                尚未连接学习通。登录后可只读同步课程、作业、章节、考试、通知与资料。
              </p>
            )}

            <div className="st-conn-actions">
              {isChaoxingSecurityBlocked(chaoxing) ? (
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => (onOpenChaoxingVerification ?? onOpenChaoxingHome)()}
                  disabled={accountBusy}
                >
                  <ShieldAlert size={13} /> 去学习通处理验证
                </button>
              ) : null}
              {chaoxing.authState === 'authenticated' ? (
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => void syncChaoxing()}
                  disabled={
                    !permissions.canSync ||
                    busy ||
                    accountBusy ||
                    chaoxing.authState !== 'authenticated'
                  }
                >
                  <RefreshCw size={13} className={syncingChaoxing ? 'spin' : undefined} />{' '}
                  仅同步学习通
                </button>
              ) : (
                <button
                  type="button"
                  className="btn small primary"
                  onClick={onConnectChaoxing}
                  disabled={accountBusy}
                >
                  <LogIn size={13} /> 登录学习通
                </button>
              )}
              <button
                type="button"
                className="btn small"
                onClick={() => void checkChaoxing()}
                disabled={busy || accountBusy}
              >
                <ShieldCheck size={13} /> 检查登录状态
              </button>
              {chaoxing.authState === 'authenticated' ? null : (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void syncChaoxing()}
                  disabled={chaoxingSyncDisabled}
                >
                  <RefreshCw size={13} /> 仅同步学习通
                </button>
              )}
              <button
                type="button"
                className="btn small"
                onClick={onOpenChaoxingHome}
                disabled={accountBusy}
              >
                <ExternalLink size={13} /> 打开学习通官方页面
              </button>
              {syncingChaoxing ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void cancelChaoxingSync()}
                >
                  取消同步
                </button>
              ) : null}
              {chaoxing.authState === 'authenticated' ? (
                <button
                  type="button"
                  className="btn small st-action-end"
                  onClick={onLogout}
                  disabled={accountBusy}
                >
                  <LogOut size={13} /> 退出登录 / 切换账号
                </button>
              ) : null}
            </div>

            {syncProgress ? (
              <div className="chaoxing-progress">
                <span>{syncProgress.message}</span>
                <span>
                  {syncProgress.total > 0 ? `${syncProgress.current}/${syncProgress.total}` : ''}
                </span>
              </div>
            ) : null}

            <p className="st-conn-note">
              同步会短暂切换官方页面读取数据；结束后会尝试恢复同步前的页面。如果同步期间你主动操作了页面，应用不会覆盖你的操作。
            </p>
          </div>

          {jwxtActions ? (
            <JwxtConnectorCard
              settings={settings}
              jwxt={jwxt}
              courses={courses ?? []}
              capabilities={permissions}
              actions={jwxtActions}
              onUpdateSettings={(patch) => void onUpdateSettings(patch)}
            />
          ) : null}

          <ThirdPartyConnectorsSection
            settings={settings}
            unipus={unipus}
            capabilities={permissions}
            unipusActions={unipusActions}
            onUpdateSettings={onUpdateSettings}
            externalConnectors={externalConnectors}
          />
        </div>

        {/* 下半部分：跨平台通用的同步 / SSO / 本机协作 */}
        <div className="st-subpanel">
          <div className="st-subpanel-head">
            <h3>同步、SSO 与本机协作</h3>
            <p>以下设置对全部已接入平台同时生效，与具体平台无关。</p>
          </div>

          {showSyncBanner ? (
            <div
              className="sync-banner"
              style={
                syncStatus.state === 'failure' ? { background: 'var(--danger-soft)' } : undefined
              }
            >
              <TriangleAlert />
              <span>
                <strong>
                  {syncStatus.source === 'import'
                    ? snapshotSyncStateLabel(syncStatus.state)
                    : SYNC_STATE_LABEL[syncStatus.state]}
                  ：
                </strong>{' '}
                {syncStatus.message}{' '}
                {syncStatus.lastSuccessAt
                  ? `${syncStatus.source === 'import' ? '上次导入' : '上次成功'}：${new Date(syncStatus.lastSuccessAt).toLocaleString('zh-CN')}。`
                  : ''}
              </span>
              <button
                type="button"
                className="btn small"
                style={{ marginLeft: 'auto' }}
                onClick={() => void runSync()}
                disabled={busy || !permissions.canSync}
              >
                <RefreshCw size={13} /> 检查同步
              </button>
              {syncingChaoxing ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void cancelChaoxingSync()}
                >
                  取消同步
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="st-subpanel-rows">
            <div className="setting-row">
              <div className="setting-copy">
                <div className="setting-label">自动刷新</div>
                <div className="setting-desc">
                  前台运行时按间隔检查学习通数据；从后台恢复或启动时也会检查一次。设为关闭后仍可手动同步。
                </div>
              </div>
              <select
                className="select"
                value={settings.autoRefreshMinutes}
                disabled={!permissions.canWriteSettings}
                onChange={(event) =>
                  void onUpdateSettings({ autoRefreshMinutes: Number(event.target.value) })
                }
                aria-label="自动刷新间隔"
              >
                <option value={0}>关闭</option>
                <option value={3}>每 3 分钟</option>
                <option value={5}>每 5 分钟</option>
                <option value={10}>每 10 分钟</option>
                <option value={15}>每 15 分钟</option>
              </select>
            </div>

            <div className="setting-row">
              <div className="setting-copy">
                <div className="setting-label">资料下载目录</div>
                <div className="setting-desc">
                  {settings.downloadDirectory || '默认保存在系统下载目录下的 StudyNext 文件夹'}
                </div>
              </div>
              <div className="st-conn-actions">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void chooseDownloadDirectory()}
                  disabled={!permissions.canDownload}
                >
                  <FolderOpen size={13} /> 选择目录
                </button>
                {settings.downloadDirectory ? (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => void onUpdateSettings({ downloadDirectory: '' })}
                    disabled={!permissions.canWriteSettings}
                  >
                    恢复默认
                  </button>
                ) : null}
              </div>
            </div>

            <div className="setting-row">
              <div className="setting-copy">
                <div className="setting-label" id="agent-note-write-label">
                  允许本地 Agent 写入笔记
                </div>
                <div className="setting-desc">
                  默认关闭。开启后，本机 MCP 接口可新建笔记并更新它自己写入的笔记；
                  你手动编辑过的笔记会转为个人笔记，接口不再覆盖。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-labelledby="agent-note-write-label"
                aria-checked={settings.agentNoteWriteEnabled}
                className={settings.agentNoteWriteEnabled ? 'switch on' : 'switch'}
                disabled={!permissions.canWriteSettings}
                onClick={() =>
                  void update({ agentNoteWriteEnabled: !settings.agentNoteWriteEnabled })
                }
              />
            </div>
          </div>

          <div className="st-sso-form">
            <label className="st-sso-label" htmlFor="sso-domains">
              校园 SSO 域名（可选）
            </label>
            <textarea
              id="sso-domains"
              className="textarea st-sso-textarea"
              rows={2}
              value={ssoDomainsText}
              disabled={!permissions.canWriteSettings}
              onChange={(event) => setDomainsDraft(event.target.value)}
              placeholder={'例如：sso.example.edu.cn\n多个域名可换行或逗号分隔'}
            />
            <div className="st-sso-hint">
              允许各平台官方登录页跳转至本校 HTTPS 统一认证域名（支持子域，不支持 http 或通配符）。
            </div>
            <div className="st-sso-actions">
              <button
                type="button"
                className="btn small"
                onClick={() => void saveSsoDomains()}
                disabled={ssoSaving || !permissions.canWriteSettings}
              >
                <Save size={13} /> {ssoSaving ? '保存中…' : '保存 SSO 域名'}
              </button>
              <span className="st-sso-tip">留空表示仅允许平台官方域名。</span>
            </div>
          </div>
        </div>

        <details className="st-security-disclosure">
          <summary className="st-security-summary">
            <LockKeyhole size={13} aria-hidden="true" />
            <span>隔离沙箱与会话安全详情</span>
            <ChevronDown size={13} className="st-conn-advanced-chevron" aria-hidden="true" />
          </summary>
          <div className="security-grid st-security-grid">
            <div className="security-item">
              <strong>sandbox</strong>
              {security ? String(security.sandbox) : '检查中'}
            </div>
            <div className="security-item">
              <strong>contextIsolation</strong>
              {security ? String(security.contextIsolation) : '检查中'}
            </div>
            <div className="security-item">
              <strong>nodeIntegration</strong>
              {security ? String(security.nodeIntegration) : '检查中'}
            </div>
            <div className="security-item">
              <strong>会话分区</strong>
              {security?.partition ?? 'persist:studynext-portal'}
            </div>
          </div>
        </details>
      </div>
    </section>
  )
}
