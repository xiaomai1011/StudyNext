import { useEffect, useRef } from 'react'
import { BellRing, Database, Import, Laptop, RefreshCw, Sun } from 'lucide-react'
import type {
  AppInfo,
  AppSettings,
  AppUpdateState,
  BootstrapData,
  ChaoxingSessionStatus,
  Course,
  JwxtSnapshot,
  SyncStatus,
  UnipusSessionStatus
} from '@shared/types'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'
import { PageHeader } from '../ui/primitives'
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from '@shared/settings-scroll-spy'
import type { ManualSyncResult, SyncRunResult } from '@shared/sync-controller'
import { ensureActiveNavVisible } from './settings/active-nav-visibility'
import { AppearanceSection } from './settings/AppearanceSection'
import { BehaviorSection } from './settings/BehaviorSection'
import { DataAboutSection } from './settings/DataAboutSection'
import { ImportSection } from './settings/ImportSection'
import { PortalSyncSection } from './settings/PortalSyncSection'
import { RemindersSection } from './settings/RemindersSection'
import { consumeSettingsSectionFocus } from './settings/helpers'
import type { SettingsUnipusActions } from './settings/ThirdPartyConnectorsSection'
import type { JwxtConnectorActions } from './settings/JwxtConnectorCard'
import type { ExternalConnectorsActions } from '../hooks/useExternalConnectors'
import {
  READ_ONLY_WORKSPACE_HINT,
  workspaceCapabilities,
  type WorkspaceCapabilities
} from '../lib/workspace-capabilities'
import { useSettingsScrollSpy } from './settings/use-settings-scroll-spy'

export type { SettingsUnipusActions }

interface SettingsProps {
  capabilities?: WorkspaceCapabilities
  focusUnipus?: boolean
  onUnipusFocused?: () => void
  /** 定位到教务系统连接器卡片（账号菜单 → 教务设置）。 */
  focusJwxt?: boolean
  onJwxtFocused?: (() => void) | undefined
  settings: AppSettings
  syncStatus: SyncStatus
  chaoxing: ChaoxingSessionStatus
  unipus: UnipusSessionStatus
  unipusActions: SettingsUnipusActions
  jwxt?: JwxtSnapshot | undefined
  courses?: readonly Course[] | undefined
  jwxtActions?: JwxtConnectorActions | undefined
  /** 扩展平台连接器（雨课堂 / Canvas / MOOC / 智慧树 / 日历订阅）操作；缺省时不渲染目录。 */
  externalConnectors?: ExternalConnectorsActions | undefined
  appInfo: AppInfo
  reminderRuntime: BootstrapData['reminderRuntime']
  updateState: AppUpdateState | null
  onCheckUpdate: () => void
  onDownloadUpdate: () => void
  onCancelUpdateDownload: () => void
  onInstallUpdate: () => void
  onOpenUpdateRelease: () => void
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>
  onSyncRun: () => Promise<SyncRunResult>
  onChaoxingCheck: () => Promise<ChaoxingSessionStatus>
  onChaoxingSync: (force?: boolean) => Promise<ManualSyncResult>
  onCancelSync?: () => Promise<boolean>
  accountBusy: boolean
  onConnectChaoxing: () => void
  onLogout: () => void
  onOpenChaoxingHome: () => void
  /** 打开学习通验证页面并在 Portal 内展示安全验证引导条。 */
  onOpenChaoxingVerification?: (() => void) | undefined
  onImported: () => Promise<void>
  onOpenQuickStart?: (() => void) | undefined
  /** 打开「问题反馈与提 Issue」弹窗。 */
  onOpenFeedback?: (() => void) | undefined
  notify: (kind: ToastKind, message: string) => void
}

const SETTINGS_NAV_GROUPS: Array<{
  label: string
  items: Array<{ id: SettingsSectionId; label: string; icon: typeof Sun }>
}> = [
  {
    label: '偏好',
    items: [
      { id: 'settings-appearance', label: '外观', icon: Sun },
      { id: 'settings-behavior', label: '应用行为', icon: Laptop },
      { id: 'settings-reminders', label: 'DDL 提醒', icon: BellRing }
    ]
  },
  {
    label: '连接',
    items: [{ id: 'settings-portal', label: '账号与同步', icon: RefreshCw }]
  },
  {
    label: '数据',
    items: [
      { id: 'settings-import', label: '手动导入', icon: Import },
      { id: 'settings-about', label: '数据与关于', icon: Database }
    ]
  }
]

export function Settings({
  capabilities,
  focusUnipus,
  onUnipusFocused,
  focusJwxt,
  onJwxtFocused,
  settings,
  syncStatus,
  chaoxing,
  unipus,
  unipusActions,
  jwxt,
  courses,
  jwxtActions,
  externalConnectors,
  appInfo,
  reminderRuntime,
  updateState,
  onCheckUpdate,
  onDownloadUpdate,
  onCancelUpdateDownload,
  onInstallUpdate,
  onOpenUpdateRelease,
  onUpdateSettings,
  onSyncRun,
  onChaoxingCheck,
  onChaoxingSync,
  onCancelSync,
  accountBusy,
  onConnectChaoxing,
  onLogout,
  onOpenChaoxingHome,
  onOpenChaoxingVerification,
  onImported,
  onOpenQuickStart,
  onOpenFeedback,
  notify
}: SettingsProps) {
  const permissions = capabilities ?? workspaceCapabilities(appInfo.workspace.mode)
  const navRef = useRef<HTMLElement | null>(null)
  const { activeId, scrollToSection } = useSettingsScrollSpy({
    sectionIds: SETTINGS_SECTION_IDS,
    navRef
  })

  useEffect(() => {
    const nav = navRef.current
    if (!nav) return

    ensureActiveNavVisible(nav, activeId)
    // A width change can switch the rail between vertical and horizontal
    // layouts without changing activeId, so watch the nav itself as well.
    const observer = new ResizeObserver(() => {
      ensureActiveNavVisible(nav, activeId)
    })
    observer.observe(nav)
    return () => observer.disconnect()
  }, [activeId])

  useEffect(() => {
    const targetId = consumeSettingsSectionFocus()
    if (!targetId) return
    let revealFrame: number | null = null
    const frame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => {
        const section = document.getElementById(targetId)
        section?.focus({ preventScroll: true })
        section?.scrollIntoView({ block: 'start' })
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (revealFrame !== null) cancelAnimationFrame(revealFrame)
    }
  }, [])

  useEffect(() => {
    if (!focusUnipus) return
    // Finish route-level scroll restoration before revealing the connector.
    let revealFrame: number | null = null
    const frame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => {
        const section = document.getElementById('settings-unipus')
        section?.focus({ preventScroll: true })
        section?.scrollIntoView({ block: 'start' })
        onUnipusFocused?.()
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (revealFrame !== null) cancelAnimationFrame(revealFrame)
    }
  }, [focusUnipus, onUnipusFocused])

  useEffect(() => {
    if (!focusJwxt) return
    let revealFrame: number | null = null
    const frame = requestAnimationFrame(() => {
      revealFrame = requestAnimationFrame(() => {
        const section = document.getElementById('settings-jwxt')
        section?.focus({ preventScroll: true })
        section?.scrollIntoView({ block: 'start' })
        onJwxtFocused?.()
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (revealFrame !== null) cancelAnimationFrame(revealFrame)
    }
  }, [focusJwxt, onJwxtFocused])

  const update = async (patch: Partial<AppSettings>, message?: string): Promise<boolean> => {
    try {
      await onUpdateSettings(patch)
      if (message) notify('success', message)
      return true
    } catch (error) {
      notify('error', errorMessage(error))
      return false
    }
  }

  return (
    <div className="page settings-page ds-settings-page">
      <PageHeader
        title="偏好与数据"
        subtitle="控制外观、提醒规则、多平台连接、同步隐私与本地数据。所有设置仅保存在本机。"
      />

      {permissions.readOnly ? <p role="status">{READ_ONLY_WORKSPACE_HINT}</p> : null}
      <div className="settings-layout">
        <nav ref={navRef} className="settings-nav" aria-label="设置分区">
          {SETTINGS_NAV_GROUPS.map((group) => (
            <div key={group.label} className="settings-nav-group">
              <div className="settings-nav-label">{group.label}</div>
              {group.items.map((item) => {
                const Icon = item.icon
                const active = activeId === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={active ? 'settings-nav-item active' : 'settings-nav-item'}
                    aria-controls={item.id}
                    aria-current={active ? 'location' : undefined}
                    data-settings-nav={item.id}
                    onClick={() => scrollToSection(item.id)}
                  >
                    <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
        <div className="settings-content">
          {/* 只读工作区：控件保持可点击，由主进程拒绝写入并回传干净的错误提示（不泄露 IPC 原文）。 */}
          <AppearanceSection settings={settings} update={update} />
          <BehaviorSection
            settings={settings}
            update={update}
            notify={notify}
            readOnly={permissions.readOnly}
          />
          <RemindersSection
            settings={settings}
            appInfo={appInfo}
            reminderRuntime={reminderRuntime}
            update={update}
            notify={notify}
          />
          <PortalSyncSection
            capabilities={permissions}
            settings={settings}
            syncStatus={syncStatus}
            chaoxing={chaoxing}
            unipus={unipus}
            unipusActions={unipusActions}
            jwxt={jwxt}
            courses={courses}
            jwxtActions={jwxtActions}
            externalConnectors={externalConnectors}
            appInfo={appInfo}
            accountBusy={accountBusy}
            update={update}
            notify={notify}
            onUpdateSettings={onUpdateSettings}
            onSyncRun={onSyncRun}
            onChaoxingCheck={onChaoxingCheck}
            onChaoxingSync={onChaoxingSync}
            onCancelSync={onCancelSync}
            onConnectChaoxing={onConnectChaoxing}
            onLogout={onLogout}
            onOpenChaoxingHome={onOpenChaoxingHome}
            onOpenChaoxingVerification={onOpenChaoxingVerification}
          />
          <ImportSection capabilities={permissions} onImported={onImported} notify={notify} />
          <DataAboutSection
            settings={settings}
            appInfo={appInfo}
            chaoxing={chaoxing}
            updateState={updateState}
            update={update}
            notify={notify}
            onCheckUpdate={onCheckUpdate}
            onDownloadUpdate={onDownloadUpdate}
            onCancelUpdateDownload={onCancelUpdateDownload}
            onInstallUpdate={onInstallUpdate}
            onOpenUpdateRelease={onOpenUpdateRelease}
            onOpenQuickStart={onOpenQuickStart}
            onOpenFeedback={onOpenFeedback}
            onImported={onImported}
          />
        </div>
      </div>
    </div>
  )
}
