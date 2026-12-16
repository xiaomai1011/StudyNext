import { app, ipcMain, Notification, shell } from 'electron'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { encodeIpcErrorMessage } from '@shared/ipc-error'
import type { BootstrapData, UnipusLoginDetectedEvent } from '@shared/types'
import { unipusLoginDetectedEventSchema } from '@shared/validation'
import { createChaoxingAccountAccess } from './integrations/chaoxing/account-access'
import { errorMessage, UserFacingError } from './lib/errors'
import {
  buildEffectiveSyncStatus,
  createActivitiesSnapshot,
  parseInput,
  type IpcDomainContext,
  type RegisterIpcOptions
} from './ipc/context'
import { registerPlatformIpc } from './ipc/platforms'
import { registerConnectorIpc } from './ipc/connectors'
import { registerPortalAndMaterialsIpc } from './ipc/portal'
import { registerWorkspaceDataIpc } from './ipc/workspace'

/**
 * Mutating IPC channels are blocked when the application is opened against a
 * read-only historical workspace. Reads and navigation remain available.
 */
const READ_ONLY_BLOCKED_CHANNELS = new Set<string>([
  IPC.tasksCreate,
  IPC.tasksUpdate,
  IPC.tasksRemove,
  IPC.tasksSetCompleted,
  IPC.tasksSetArchived,
  IPC.tasksRefreshDetail,
  IPC.tasksDownloadAttachment,
  IPC.coursesSetFavorite,
  IPC.studySetPointCompleted,
  IPC.notesCreate,
  IPC.notesUpdate,
  IPC.notesRemove,
  IPC.noticesMarkRead,
  IPC.noticesMarkAllRead,
  IPC.settingsUpdate,
  IPC.demoReset,
  IPC.importsCsvIcs,
  IPC.importsSnapshot,
  IPC.syncRun,
  IPC.chaoxingSync,
  IPC.chaoxingRetryCourse,
  IPC.jwxtConfigure,
  IPC.jwxtOpenLogin,
  IPC.jwxtCheck,
  IPC.jwxtSync,
  IPC.jwxtTrustDomain,
  IPC.jwxtRemoveTrustedDomain,
  IPC.jwxtSetCourseLink,
  IPC.jwxtLogout,
  IPC.connectorsConfigure,
  IPC.connectorsOpenLogin,
  IPC.connectorsSync,
  IPC.connectorsLogout,
  IPC.unipusOpenLogin,
  IPC.unipusCompleteWebLogin,
  IPC.unipusSync,
  IPC.portalClearNavigationLog,
  IPC.portalDownload,
  IPC.portalCancelDownload,
  IPC.portalRetryDownload,
  IPC.portalRetryFailedDownloads,
  IPC.portalDeleteDownload,
  IPC.portalClearDownloads,
  IPC.portalChooseDownloadDirectory,
  IPC.homeworkDraftSave,
  IPC.homeworkDraftClear,
  IPC.homeworkStageToPortal,
  IPC.materialsDownload,
  IPC.materialsDownloadBatch,
  IPC.backupImport,
  IPC.notificationsRepairSystemTask,
  IPC.activitiesRefresh,
  IPC.activitiesSetCourseIgnored,
  IPC.entriesCreate,
  IPC.entriesUpdateEnabled,
  IPC.entriesRemove
])

export function sendUnipusLoginDetected(
  window: BrowserWindow | null,
  event: UnipusLoginDetectedEvent
): void {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return
  const payload = unipusLoginDetectedEventSchema.safeParse(event)
  if (payload.success) window.webContents.send(IPC.unipusLoginDetected, payload.data)
}

export function registerIpc(options: RegisterIpcOptions): void {
  const {
    store,
    scheduler,
    systemReminder,
    sync,
    chaoxing,
    unipus,
    jwxt,
    activities,
    workspaces,
    getWindow,
    appInfo,
    appUpdater,
    isInstallingUpdate,
    notices,
    isSwitchingAccount,
    persistSessionCookies
  } = options

  const isAuthorizedMainWindowEvent = (
    event: IpcMainEvent | IpcMainInvokeEvent,
    window = getWindow()
  ): boolean => {
    if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id) return false
    const mainFrame = window.webContents.mainFrame
    return !mainFrame || event.senderFrame === mainFrame
  }

  const handle = (
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!isAuthorizedMainWindowEvent(event)) {
        throw new Error('请求来源无效')
      }
      if (isInstallingUpdate()) {
        throw new UserFacingError(
          'UPDATE_INSTALLING',
          encodeIpcErrorMessage('UPDATE_INSTALLING', '更新正在安装，应用即将重启，请稍候。')
        )
      }
      if (isSwitchingAccount()) {
        throw new UserFacingError(
          'ACCOUNT_SWITCHING',
          encodeIpcErrorMessage('ACCOUNT_SWITCHING', '正在切换学习通账号，应用即将重启，请稍候')
        )
      }
      if (store.readOnly && READ_ONLY_BLOCKED_CHANNELS.has(channel)) {
        throw new UserFacingError(
          'WORKSPACE_READ_ONLY',
          encodeIpcErrorMessage(
            'WORKSPACE_READ_ONLY',
            '当前打开的是只读历史工作区，不能修改任务、设置、下载或提醒；请登录账号进入独立工作区。'
          )
        )
      }
      try {
        return await handler(event, ...args)
      } catch (error) {
        if (error instanceof UserFacingError) {
          throw new UserFacingError(error.code, encodeIpcErrorMessage(error.code, error.message))
        }
        const code =
          error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code
            : error instanceof Error
              ? error.name
              : 'UNKNOWN_ERROR'
        console.error(`[ipc:${channel}] failed (${code})`)
        throw new Error(errorMessage(error))
      }
    })
  }

  const handleNoArguments = (channel: string, action: () => unknown): void => {
    handle(channel, (_event, ...args) => {
      parseInput(z.tuple([]), args)
      return action()
    })
  }

  const { requireVerifiedActiveAccount, persistAuthenticatedSessionCookies } =
    createChaoxingAccountAccess({
      store,
      workspaces,
      chaoxing,
      isSwitchingAccount,
      persistSessionCookies
    })

  const verifyLiveHomeworkAccount = async (): Promise<void> => {
    // Local homework staging has no account workspace to match against.
    if (
      !store.readOnly &&
      store.accountId === 'local' &&
      store.workspaceId === 'local-default' &&
      !workspaces.getActiveVerifiedAccount()
    ) {
      return
    }
    await requireVerifiedActiveAccount()
  }

  const effectiveSyncStatus = (currentSession?: Parameters<typeof buildEffectiveSyncStatus>[2]) =>
    buildEffectiveSyncStatus(sync, chaoxing, currentSession)

  const buildActivitiesSnapshot = (courseKey?: string) =>
    createActivitiesSnapshot(store, activities, courseKey)

  handle(IPC.bootstrap, () => {
    const stored = store.getBootstrap()
    const { tasks, settings } = stored
    const systemStatus = systemReminder?.getStatus() ?? {
      supported: false,
      taskName: null,
      registered: false,
      executablePath: null,
      nextRunAt: null,
      lastCheckAt: null,
      lastDeliveryAt: null,
      lastError: null,
      lastDeliveryError: null,
      lastScheduleError: null,
      needsReregister: false
    }
    const systemActive =
      settings.notificationsEnabled &&
      systemStatus.supported &&
      systemStatus.registered &&
      !systemStatus.needsReregister
    const note = !settings.notificationsEnabled
      ? 'DDL 提醒已关闭，当前不会发送通知或注册系统计划任务。'
      : systemActive
        ? '应用运行时由进程内调度器提醒；完全退出后由 Windows 任务计划程序启动无界面检查。'
        : systemStatus.supported && systemStatus.needsReregister
          ? '应用运行时由进程内调度器提醒；Windows 计划任务需要重新注册，修复前退出应用后可能无法提醒。'
          : systemStatus.supported && !systemStatus.registered
            ? '应用运行时由进程内调度器提醒；Windows 计划任务尚未注册成功，当前退出应用后不会触发提醒。'
            : '提醒仅在 StudyNext 运行期间调度；完全退出应用后定时器停止，不会在退出后发送通知。重新启动时会检查并补发最近 10 分钟内错过的提醒。'
    const bootstrap: BootstrapData = {
      ...stored,
      notices: stored.notices.length > 0 ? stored.notices : store.hasDemoData() ? notices : [],
      syncStatus: effectiveSyncStatus(),
      chaoxing: chaoxing.getStatus(),
      unipus: unipus.getStatus(),
      ...(jwxt ? { jwxt: jwxt.getSnapshot(stored.jwxt) } : {}),
      appInfo,
      reminderRuntime: {
        mode: systemActive ? 'system_task' : 'process_running',
        note,
        systemNotificationsSupported: Notification.isSupported(),
        startupCatchUpCount: scheduler.getStartupCatchUpCount(),
        nextReminderAt: scheduler.getNextReminderAt(tasks),
        system: systemStatus
      }
    }
    return bootstrap
  })

  const ctx: IpcDomainContext = {
    options,
    handle,
    handleNoArguments,
    requireVerifiedActiveAccount,
    persistAuthenticatedSessionCookies,
    verifyLiveHomeworkAccount,
    effectiveSyncStatus,
    buildActivitiesSnapshot
  }

  registerWorkspaceDataIpc(ctx)
  registerPlatformIpc(ctx)
  registerPortalAndMaterialsIpc(ctx)
  if (options.connectors) registerConnectorIpc(ctx)

  handleNoArguments(IPC.appCheckUpdate, () => appUpdater.checkForRelease())
  handleNoArguments(IPC.appUpdateState, () => appUpdater.getState())
  handleNoArguments(IPC.appUpdateCheck, () => appUpdater.checkForUpdates())
  handleNoArguments(IPC.appUpdateDownload, () => appUpdater.downloadUpdate())
  handleNoArguments(IPC.appUpdateCancel, () => appUpdater.cancelDownload())
  handleNoArguments(IPC.appUpdateInstall, () => appUpdater.installUpdateAndRestart())

  handle(IPC.windowIsMaximized, () => {
    const window = getWindow()
    return window ? window.isMaximized() : false
  })

  handle(IPC.appOpenDataDirectory, async () => {
    const message = await shell.openPath(appInfo.dataPath)
    if (message) throw new UserFacingError('OPEN_DIRECTORY_FAILED', message)
  })

  handle(IPC.appOpenExternal, async (_event, rawUrl) => {
    const url = parseInput(z.string().url(), rawUrl)
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new UserFacingError('URL_BLOCKED', '仅允许打开 HTTP(S) 链接')
    }
    await shell.openExternal(url)
  })

  const onMainWindowEvent = (channel: string, listener: (window: BrowserWindow) => void): void => {
    ipcMain.on(channel, (event) => {
      const window = getWindow()
      if (window && isAuthorizedMainWindowEvent(event, window)) listener(window)
    })
  }
  onMainWindowEvent(IPC.appRendererReady, () => options.onRendererReady())
  onMainWindowEvent(IPC.windowMinimize, (window) => window.minimize())
  onMainWindowEvent(IPC.windowToggleMaximize, (window) => {
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  onMainWindowEvent(IPC.windowClose, (window) => window.close())
  onMainWindowEvent(IPC.windowQuit, () => app.quit())
}
