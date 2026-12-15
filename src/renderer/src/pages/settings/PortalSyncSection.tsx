import { useEffect, useState, type JSX } from 'react'
import {
  ExternalLink,
  FolderOpen,
  LockKeyhole,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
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
import type { ManualSyncResult, SyncRunResult } from '@shared/sync-controller'
import type { ToastKind } from '../../components/ToastStack'
import { errorMessage, formatOptionalDateTime } from '../../lib/format'
import {
  ThirdPartyConnectorsSection,
  type SettingsUnipusActions
} from './ThirdPartyConnectorsSection'
import type { JwxtConnectorActions } from './JwxtConnectorCard'
import {
  AUTH_STATE_LABEL,
  SYNC_STATE_LABEL,
  authStateColor,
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
  update,
  notify,
  onUpdateSettings,
  onSyncRun,
  onChaoxingCheck,
  onChaoxingSync,
  onCancelSync,
  onConnectChaoxing,
  onLogout,
  onOpenChaoxingHome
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

  return (
    <section
      className="settings-section"
      id="settings-portal"
      aria-labelledby="settings-portal-title"
    >
      <div className="settings-section-head">
        <h2 id="settings-portal-title">账号与同步</h2>
        <p>
          使用学习通官方网页或扫码登录。StudyNext 保留隔离的 Web
          Session，不在本地保存登录密码。课程、任务和设置按学习通 UID 隔离。
        </p>
      </div>
      <div className="settings-rows">
        <div className="chaoxing-card">
          <div className="chaoxing-card-head">
            <div>
              <div className="setting-label">学习通连接</div>
              <div className="setting-desc">
                Web Session 只读同步 · 传输：
                {chaoxing.transport === 'none'
                  ? '未建立'
                  : chaoxing.transport === 'session_fetch'
                    ? 'session.fetch'
                    : 'net.request'}
              </div>
            </div>
            <span className="chaoxing-badge">
              <span className="dot" style={{ background: authStateColor(chaoxing.authState) }} />
              {AUTH_STATE_LABEL[chaoxing.authState]}
            </span>
          </div>
          <div className="chaoxing-grid">
            <div>
              <span>账号</span>
              <strong>{chaoxing.displayName ?? '—'}</strong>
            </div>
            <div>
              <span>学校</span>
              <strong>{chaoxing.school ?? '—'}</strong>
            </div>
            <div>
              <span>最近检查</span>
              <strong>{formatOptionalDateTime(chaoxing.checkedAt)}</strong>
            </div>
            <div>
              <span>最近同步</span>
              <strong>{formatOptionalDateTime(chaoxing.lastSyncAt)}</strong>
            </div>
            <div>
              <span>已同步课程</span>
              <strong>{chaoxing.syncedCourses}</strong>
            </div>
            <div>
              <span>已同步作业</span>
              <strong>{chaoxing.syncedTasks}</strong>
            </div>
            <div>
              <span>数据新鲜度</span>
              <strong>
                {!chaoxing.lastSyncAt
                  ? '尚未同步'
                  : settings.autoRefreshMinutes === 0
                    ? '自动刷新已关闭'
                    : isSyncStale(chaoxing.lastSyncAt, settings.autoRefreshMinutes)
                      ? '数据已过期'
                      : '数据新鲜'}
              </strong>
            </div>
          </div>
          {chaoxing.lastSyncAt ? (
            <div className="setting-desc" style={{ marginTop: 8 }}>
              最近一次覆盖：{chaoxing.syncedCourses} 门课程 · {chaoxing.syncedTasks} 项作业 ·{' '}
              {chaoxing.syncedChapters} 个章节 · {chaoxing.syncedExams} 场考试 ·{' '}
              {chaoxing.syncedNotices} 条通知 · {chaoxing.syncedMaterials} 个资料
            </div>
          ) : null}
          <div className="setting-desc" style={{ marginTop: 8 }}>
            {chaoxing.message}
            {chaoxing.detail ? ` ${chaoxing.detail}` : ''}
          </div>
          <div className="chaoxing-actions">
            {chaoxing.authState === 'authenticated' ? (
              <button type="button" className="btn small" onClick={onLogout} disabled={accountBusy}>
                <LogOut size={13} /> 退出登录 / 切换账号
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
            <button
              type="button"
              className="btn small"
              onClick={() => void syncChaoxing()}
              disabled={
                !permissions.canSync ||
                busy ||
                accountBusy ||
                chaoxing.authState !== 'authenticated'
              }
            >
              <RefreshCw size={13} /> 仅同步学习通
            </button>
            <button
              type="button"
              className="btn small"
              onClick={onOpenChaoxingHome}
              disabled={accountBusy}
            >
              <ExternalLink size={13} /> 打开学习通官方页面
            </button>
            {syncingChaoxing ? (
              <button type="button" className="btn small" onClick={() => void cancelChaoxingSync()}>
                取消同步
              </button>
            ) : null}
          </div>
          <div className="setting-desc" style={{ marginTop: 8 }}>
            同步会短暂切换官方页面读取数据；结束后会尝试恢复同步前的页面。如果同步期间你主动操作了页面，应用不会覆盖你的操作。
          </div>
          {syncProgress ? (
            <div className="chaoxing-progress">
              <span>{syncProgress.message}</span>
              <span>
                {syncProgress.total > 0 ? `${syncProgress.current}/${syncProgress.total}` : ''}
              </span>
            </div>
          ) : null}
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
            <div className="chaoxing-actions">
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
            onClick={() => void update({ agentNoteWriteEnabled: !settings.agentNoteWriteEnabled })}
          />
        </div>

        <ThirdPartyConnectorsSection
          settings={settings}
          unipus={unipus}
          capabilities={permissions}
          unipusActions={unipusActions}
          onUpdateSettings={onUpdateSettings}
          jwxt={jwxt}
          courses={courses}
          jwxtActions={jwxtActions}
        />

        {!(chaoxing.authState === 'authenticated' && syncStatus.state === 'not_configured') ? (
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
              <button type="button" className="btn small" onClick={() => void cancelChaoxingSync()}>
                取消同步
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="settings-form" style={{ marginTop: 14 }}>
          <div className="field full">
            <label className="label" htmlFor="sso-domains">
              校园 SSO 域名（可选）
            </label>
            <textarea
              id="sso-domains"
              className="textarea"
              rows={4}
              value={ssoDomainsText}
              disabled={!permissions.canWriteSettings}
              onChange={(event) => setDomainsDraft(event.target.value)}
              placeholder={'例如：sso.example.edu.cn\n多个域名可换行或逗号分隔'}
            />
            <div className="hint">
              仅用于允许官方登录页跳转到你所在学校的 HTTPS 统一认证域名；支持子域，不支持
              http、通配符或任意第三方站点。登录仍由你在官方页面手动完成。
            </div>
          </div>
          <div className="settings-actions">
            <button
              type="button"
              className="btn small"
              onClick={() => void saveSsoDomains()}
              disabled={ssoSaving || !permissions.canWriteSettings}
            >
              <Save size={13} /> {ssoSaving ? '保存中…' : '保存 SSO 域名'}
            </button>
            <span className="hint">留空表示只允许学习通官方域名。</span>
          </div>
        </div>

        <div className="security-card">
          <div className="security-title">
            <LockKeyhole /> 兼容层安全基线
          </div>
          <div className="security-grid">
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
          <div style={{ marginTop: 10, display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                void window.studynext.app
                  .openDataDirectory()
                  .catch((error: unknown) => notify('error', errorMessage(error)))
              }}
            >
              <FolderOpen size={13} /> 打开数据目录
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
