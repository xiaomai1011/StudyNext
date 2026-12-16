import { useState, type JSX } from 'react'
import {
  CheckCircle2,
  Compass,
  Database,
  Download,
  ExternalLink,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Upload
} from 'lucide-react'
import { GITHUB_REPO_ISSUES_URL } from '@shared/feedback'
import type {
  AppInfo,
  AppSettings,
  AppUpdateState,
  ChaoxingSessionStatus,
  PersonalBackupImportResult
} from '@shared/types'
import { UpdateDownloadProgress } from '../../components/AppUpdateBanner'
import type { ToastKind } from '../../components/ToastStack'
import { errorMessage } from '../../lib/format'
import type { SettingsUpdater } from './helpers'

export interface DataAboutSectionProps {
  settings: AppSettings
  appInfo: AppInfo
  chaoxing: ChaoxingSessionStatus
  updateState: AppUpdateState | null
  update: SettingsUpdater
  notify: (kind: ToastKind, message: string) => void
  onCheckUpdate: () => void
  onDownloadUpdate: () => void
  onCancelUpdateDownload: () => void
  onInstallUpdate: () => void
  onOpenUpdateRelease: () => void
  onOpenQuickStart?: (() => void) | undefined
  /** 打开「问题反馈与提 Issue」弹窗（零隐私预填，一键直达 GitHub）。 */
  onOpenFeedback?: (() => void) | undefined
  onImported: () => Promise<void>
}

/** 「数据与关于」分区：数据目录、快速开始、备份、诊断与版本更新。 */
export function DataAboutSection({
  settings,
  appInfo,
  updateState,
  update,
  notify,
  onCheckUpdate,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onOpenUpdateRelease,
  onOpenQuickStart,
  onOpenFeedback,
  onImported
}: DataAboutSectionProps): JSX.Element {
  const [exportingDiagnostics, setExportingDiagnostics] = useState(false)
  const [backupExporting, setBackupExporting] = useState(false)
  const [backupImporting, setBackupImporting] = useState(false)
  const [backupImportResult, setBackupImportResult] = useState<PersonalBackupImportResult | null>(
    null
  )
  // 导出失败（如超出 10 MB / 2,000 条上限）时保留内联原因，避免 Toast 消失后无处可查。
  const [backupExportError, setBackupExportError] = useState<string | null>(null)
  const updateStage = updateState?.stage ?? 'idle'
  const updateTransferring = updateStage === 'downloading' || updateStage === 'verifying'
  const updateBusy =
    updateStage === 'checking' || updateTransferring || updateStage === 'installing'
  const showReleaseLink = Boolean(
    updateState?.releaseUrl && ['available', 'downloaded', 'error'].includes(updateStage)
  )
  const manualDownload = updateStage === 'available' && !updateState?.canAutoInstall

  const exportDiagnostics = async (): Promise<void> => {
    setExportingDiagnostics(true)
    try {
      const result = await window.studynext.diagnostics.exportBundle()
      if (result.saved && result.filePath) {
        notify('success', `已导出脱敏诊断包：${result.filePath}`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setExportingDiagnostics(false)
    }
  }

  const handleExportPersonalBackup = async (): Promise<void> => {
    setBackupExportError(null)
    setBackupExporting(true)
    try {
      const result = await window.studynext.backup.exportPersonal()
      if (result.saved) {
        notify(
          'success',
          `已导出个人备份（笔记 ${result.noteCount} 篇、手动任务 ${result.taskCount} 条、调休规则 ${result.adjustmentCount} 条）`
        )
      }
    } catch (error) {
      const message = errorMessage(error)
      setBackupExportError(message)
      notify('error', message)
    } finally {
      setBackupExporting(false)
    }
  }

  const handleImportPersonalBackup = async (): Promise<void> => {
    if (appInfo.workspace.mode === 'readonly') {
      notify('info', '只读历史工作区不支持导入合并，请先切换到正常账号工作区。')
      return
    }
    setBackupExportError(null)
    setBackupImporting(true)
    try {
      const result = await window.studynext.backup.importPersonal()
      if (!result.cancelled) {
        setBackupImportResult(result)
        await onImported()
        notify(
          'success',
          `已合并个人备份：新增笔记 ${result.importedNotes} 篇、任务 ${result.importedTasks} 条、恢复归档 ${result.restoredArchives} 项`
        )
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBackupImporting(false)
    }
  }

  return (
    <section
      className="settings-section"
      id="settings-about"
      aria-labelledby="settings-about-title"
    >
      <div className="settings-section-head">
        <h2 id="settings-about-title">数据与关于</h2>
        <p>本地数据位置、快速开始指南、脱敏诊断与应用版本信息。</p>
      </div>
      <div className="settings-rows">
        <div className="info-grid">
          <div className="info-box">
            <span>应用版本</span>
            <strong>StudyNext {appInfo.version}</strong>
          </div>
          <div className="info-box">
            <span>运行平台</span>
            <strong>
              {appInfo.platform} · {appInfo.isPackaged ? '安装版' : '开发版'}
            </strong>
          </div>
          <div className="info-box" style={{ gridColumn: '1 / -1' }}>
            <span>数据工作区</span>
            <strong>
              {appInfo.workspace.mode === 'local'
                ? '本机工作区（未绑定学习通账号）'
                : appInfo.workspace.mode === 'readonly'
                  ? '历史数据（只读）'
                  : `账号独立数据库 · ${appInfo.workspace.id}`}
            </strong>
          </div>
          <div className="info-box" style={{ gridColumn: '1 / -1' }}>
            <span>数据目录</span>
            <strong>{appInfo.dataPath}</strong>
          </div>
        </div>
        {onOpenQuickStart ? (
          <div className="setting-row">
            <div className="setting-copy">
              <div className="setting-label">快速开始与功能指南</div>
              <div className="setting-desc">
                重新打开 5
                步实景交互导览，回顾多平台连接、今日工作台、课程空间、作业成绩与隐私边界。
              </div>
            </div>
            <button type="button" className="btn small" onClick={onOpenQuickStart}>
              <Compass size={13} /> 打开快速开始
            </button>
          </div>
        ) : null}
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">打开本地数据目录</div>
            <div className="setting-desc">
              SQLite 数据库、窗口状态与会话数据均保存在此目录，不会自动上传。
            </div>
          </div>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              void window.studynext.app
                .openDataDirectory()
                .catch((error: unknown) => notify('error', errorMessage(error)))
            }}
          >
            <Database size={13} /> 打开目录
          </button>
        </div>
        <div className="setting-row setting-row-stack">
          <div className="setting-copy">
            <div className="setting-label">个人数据备份与迁移</div>
            <div className="setting-desc">
              导出或非破坏合并学习笔记、手动任务、已归档状态与调休偏好（JSON
              格式，绝不含密码、Cookie 与学号）。
            </div>
          </div>
          <div className="setting-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn small"
              disabled={backupExporting}
              onClick={() => void handleExportPersonalBackup()}
            >
              <Download size={13} />
              {backupExporting ? '导出中…' : '导出备份 (.json)'}
            </button>
            <button
              type="button"
              className="btn small ghost"
              disabled={backupImporting || appInfo.workspace.mode === 'readonly'}
              title={
                appInfo.workspace.mode === 'readonly'
                  ? '只读历史工作区不支持导入合并'
                  : '从 StudyNext 个人备份 JSON 非破坏合并数据'
              }
              onClick={() => void handleImportPersonalBackup()}
            >
              <Upload size={13} />
              {backupImporting ? '合并中…' : '导入并合并'}
            </button>
          </div>
          {backupExportError ? (
            <div
              className="import-result failure settings-inline-banner"
              role="alert"
              style={{ fontSize: 12 }}
            >
              备份导出失败：{backupExportError}
            </div>
          ) : null}
          {backupImportResult ? (
            <div className="import-result success settings-inline-banner" role="status">
              <div>
                新增笔记 {backupImportResult.importedNotes}（跳过重复{' '}
                {backupImportResult.skippedNotes}）· 新增手动任务 {backupImportResult.importedTasks}
                （跳过重复 {backupImportResult.skippedTasks}
                ）· 恢复归档 {backupImportResult.restoredArchives} · 合并调休规则{' '}
                {backupImportResult.mergedAdjustments}
              </div>
              {backupImportResult.warnings.length > 0 ? (
                <div className="import-warning" style={{ fontSize: 12 }}>
                  <div>合并告警（共 {backupImportResult.warnings.length} 条）：</div>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                    {backupImportResult.warnings.slice(0, 8).map((warning, index) => (
                      <li key={`${index}-${warning}`}>{warning}</li>
                    ))}
                  </ul>
                  {backupImportResult.warnings.length > 8 ? (
                    <div>另有 {backupImportResult.warnings.length - 8} 条告警未展示。</div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">导出脱敏诊断包</div>
            <div className="setting-desc">
              生成不含 Cookie、密码、令牌、学号、学校和本机路径的 JSON
              诊断报告，便于反馈同步或课表问题。
            </div>
          </div>
          <button
            type="button"
            className="btn small"
            disabled={exportingDiagnostics}
            onClick={() => void exportDiagnostics()}
          >
            <ShieldCheck size={13} />
            {exportingDiagnostics ? '导出中…' : '导出诊断包'}
          </button>
        </div>
        <div className="setting-row setting-row-stack">
          <div className="app-update-heading">
            <div className="setting-copy">
              <div className="setting-label">版本更新检查</div>
              <div className="setting-desc">
                当前版本 v{appInfo.version}
                {updateStage === 'idle' && !updateState?.checkedAt ? ' · 尚未检查更新' : ''}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              className="app-update-preference"
              aria-checked={settings.autoCheckUpdates}
              disabled={appInfo.workspace.mode === 'readonly'}
              onClick={() => void update({ autoCheckUpdates: !settings.autoCheckUpdates })}
            >
              启动时自动检查更新
              <span
                className={settings.autoCheckUpdates ? 'switch on' : 'switch'}
                aria-hidden="true"
              />
            </button>
          </div>
          <div className="setting-actions app-update-actions">
            <button
              type="button"
              className="btn small"
              disabled={updateBusy}
              onClick={onCheckUpdate}
            >
              <RefreshCw size={13} className={updateStage === 'checking' ? 'spin' : undefined} />{' '}
              检查新版本
            </button>
            {updateStage === 'available' && updateState?.canAutoInstall && (
              <button type="button" className="btn small primary" onClick={onDownloadUpdate}>
                <Download size={13} /> 下载更新
              </button>
            )}
            {updateTransferring && (
              <button type="button" className="btn small ghost" onClick={onCancelUpdateDownload}>
                取消下载
              </button>
            )}
            {updateStage === 'downloaded' && (
              <button type="button" className="btn small primary" onClick={onInstallUpdate}>
                立即重启并更新
              </button>
            )}
            {showReleaseLink && (
              <button
                type="button"
                className={`btn small ${manualDownload ? 'primary' : 'ghost'}`}
                onClick={onOpenUpdateRelease}
              >
                <ExternalLink size={13} /> {manualDownload ? '前往下载页' : '前往 GitHub Releases'}
              </button>
            )}
          </div>
          {updateState && (updateStage !== 'idle' || updateState.checkedAt) && (
            <div
              className={`import-result settings-inline-banner ${updateStage === 'error' ? 'failure' : ''}`}
              role="status"
            >
              <div className="app-update-status">
                {(updateStage === 'up_to_date' || updateStage === 'downloaded') && (
                  <CheckCircle2 size={13} aria-hidden="true" />
                )}
                <span>{updateState.message}</span>
              </div>
              {updateStage === 'downloading' && <UpdateDownloadProgress state={updateState} />}
              {updateState.notesPreview && (
                <div className="settings-inline-note">更新摘要：{updateState.notesPreview}</div>
              )}
            </div>
          )}
        </div>
        <div className="setting-row">
          <div className="setting-copy">
            <div className="setting-label">问题反馈与社区支持</div>
            <div className="setting-desc">
              遇到异常、新学校教务不兼容或想接入雨课堂/Canvas 等新平台？一键带脱敏环境提 Issue。
            </div>
          </div>
          <div className="setting-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {onOpenFeedback ? (
              <button type="button" className="btn small" onClick={onOpenFeedback}>
                <MessageSquarePlus size={13} /> 反馈问题 / 提 Issue
              </button>
            ) : null}
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                void window.studynext.app
                  .openExternal(GITHUB_REPO_ISSUES_URL)
                  .catch((error: unknown) => notify('error', errorMessage(error)))
              }}
            >
              <ExternalLink size={13} /> 浏览 GitHub Issues
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
