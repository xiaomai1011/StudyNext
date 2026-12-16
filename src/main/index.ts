import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  shell,
  Tray
} from 'electron'
import { APP_ID, APP_NAME } from '@shared/constants'
import { IPC } from '@shared/ipc'
import {
  buildReminderToastXml,
  parseTaskActivationArgument,
  TASK_ACTIVATION_PROTOCOL
} from '@shared/task-activation'
import type {
  AppInfo,
  AppNotice,
  AppSettings,
  ChaoxingLogoutResult,
  NavigateTarget,
  ReminderFiredEvent
} from '@shared/types'
import type { StudyNextStore } from './storage/store'
import type { WorkspaceManager, WorkspaceAccount } from './storage/workspaces'
import { logoutToSafeWorkspace } from './logout-workspace'
import {
  createNotificationScheduler,
  findNextReminderAt,
  formatReminderOffset,
  type NotificationScheduler
} from './notifications/scheduler'
import { earliestIso } from './notifications/retry-policy'
import { resolveCompanionReminderExecutable } from './notifications/companion'
import { runHeadlessReminderCheck } from './notifications/headless'
import { readCurrentUserSid, SystemReminderService } from './notifications/system-reminder'
import { openHeadlessReminderWorkspace, openStartupWorkspace } from './startup-workspace'
import { SyncService } from './integrations/sync'
import { UnipusClient } from './integrations/unipus/client'
import { JwxtSessionService } from './integrations/jwxt/service'
import { JwxtPortalController } from './portal/jwxt-portal'
import { createExternalConnectors } from './integrations/external/service'
import { UnipusSessionService } from './integrations/unipus/service'
import { ChaoxingSessionService } from './integrations/chaoxing/service'
import { createChaoxingAccountAccess } from './integrations/chaoxing/account-access'
import { AgentBridgeService } from './agent-bridge/server'
import { ChaoxingSessionAdapter } from './integrations/chaoxing/adapter'
import { PortalSessionHttpClient } from './integrations/chaoxing/session-client'
import {
  ChaoxingActivityClient,
  ChaoxingActivityService,
  CourseActivityRepository
} from './integrations/chaoxing/activities'
import { PortalService } from './portal/service'
import { persistPortalPartitionSessionCookies } from './portal/session-cookies'
import { registerIpc, sendUnipusLoginDetected } from './ipc'
import { AppUpdaterService } from './lib/app-updater'
import { errorMessage, UserFacingError } from './lib/errors'
import {
  isIsolatedRuntime,
  shouldShowOsReminderNotification,
  shouldMutateHostOsIntegrations,
  shouldRegisterProtocolHandler
} from './lib/runtime-isolation'
import { ensureUserDataDirectory, userDataPathCandidates } from './lib/user-data'
import { loadWindowState, trackWindowState } from './window-state'

let mainWindow: BrowserWindow | null = null
let tray: Tray | null = null
let store: StudyNextStore | null = null
let scheduler: NotificationScheduler | null = null
let systemReminderService: SystemReminderService | null = null
let portal: PortalService | null = null
let workspaceManager: WorkspaceManager | null = null
let chaoxingService: ChaoxingSessionService | null = null
let jwxtService: JwxtSessionService | null = null
let unipusService: UnipusSessionService | null = null
let externalConnectors: ReturnType<typeof createExternalConnectors> | null = null
let unipusAutoSyncTimer: ReturnType<typeof setInterval> | null = null
let agentBridge: AgentBridgeService | null = null
let isQuitting = false
let switchingAccount = false
let installingUpdate = false
let stopWindowStateTracking: (() => void) | null = null
let lastAppliedUiZoom = 1
let pendingFocusTaskId: string | null = null
let rendererReady = false

const backgroundTestMode = process.env.STUDYNEXT_TEST_BACKGROUND === '1'
const startHidden = process.argv.includes('--hidden') || backgroundTestMode
const headlessReminderCheck = process.argv.includes('--check-reminders')
const installSystemReminders = process.argv.includes('--install-reminders')
const uninstallSystemReminders = process.argv.includes('--uninstall-reminders')
const startupFocusTaskId = parseTaskActivationArgument(process.argv)

app.setName(APP_NAME)
app.setAppUserModelId(app.isPackaged ? APP_ID : `${APP_ID}.dev`)

function registerProtocolClient(): boolean {
  if (!shouldRegisterProtocolHandler()) return false
  if (app.isPackaged) {
    return app.setAsDefaultProtocolClient(TASK_ACTIVATION_PROTOCOL)
  }
  return app.setAsDefaultProtocolClient(TASK_ACTIVATION_PROTOCOL, process.execPath, [
    app.getAppPath()
  ])
}

function removeProtocolClient(): boolean {
  if (!shouldRegisterProtocolHandler()) return false
  return app.removeAsDefaultProtocolClient(TASK_ACTIVATION_PROTOCOL)
}

function createSystemReminderService(dataDir: string): SystemReminderService {
  return new SystemReminderService({
    dataDir,
    executablePath: process.execPath,
    companionExecutablePath: resolveCompanionReminderExecutable({
      packaged: app.isPackaged,
      repoRoot: app.getAppPath()
    }),
    appId: APP_ID,
    iconPath: pathToFileURL(resourcePath('icon.png')).toString(),
    packaged: shouldMutateHostOsIntegrations({ isPackaged: app.isPackaged }),
    sid: readCurrentUserSid()
  })
}

async function runHeadlessReminderProcess(): Promise<void> {
  const dataPath = app.getPath('userData')
  const context = openHeadlessReminderWorkspace(dataPath)
  if (!context) {
    app.exit(0)
    return
  }
  const systemReminder = createSystemReminderService(dataPath)
  const notifications: Notification[] = []
  let exitCode = 0
  try {
    await systemReminder.initialize()
    const settings = context.store.getSettings()
    const result = await runHeadlessReminderCheck({
      store: context.store,
      notify: async (event) => {
        const notification = await showHeadlessReminderNotification(event)
        notifications.push(notification)
      }
    })
    // A successful retry clears its own store row. The service error is always
    // read back from the durable queue, not inferred from this run's errors.
    const error =
      context.store.latestDeliveryError() ??
      (result.errors.length > 0 ? result.errors.slice(0, 3).join('；') : null)
    systemReminder.recordCheck({
      at: result.checkedAt,
      delivered: result.delivered,
      error
    })
    await systemReminder.syncNextTrigger({
      enabled: settings.notificationsEnabled,
      nextRunAt: result.nextReminderAt
    })
    if (result.failed > 0) exitCode = 1
  } catch (error) {
    exitCode = 1
    systemReminder.recordCheck({ error: errorMessage(error) })
    console.error(`[headless] ${errorMessage(error)}`)
  } finally {
    context.store.close()
  }
  if (notifications.length > 0) await delay(10_000)
  app.exit(exitCode)
}

async function runInstallSystemRemindersProcess(): Promise<void> {
  const dataPath = app.getPath('userData')
  const context = openStartupWorkspace(dataPath)
  let exitCode = 0
  try {
    if (context.store.readOnly) {
      throw new Error('当前数据目录为只读历史工作区，未注册系统级提醒')
    }
    const service = createSystemReminderService(dataPath)
    await service.initialize()
    const settings = context.store.getSettings()
    const nextRunAt = settings.notificationsEnabled
      ? earliestIso([
          findNextReminderAt(context.store.listTasks()),
          context.store.nextDeliveryRetryAt()
        ])
      : null
    await service.syncNextTrigger({
      enabled: settings.notificationsEnabled,
      nextRunAt
    })
  } catch (error) {
    exitCode = 1
    console.error(`[install-reminders] ${errorMessage(error)}`)
  } finally {
    context.store.close()
  }
  app.exit(exitCode)
}

async function runUninstallSystemRemindersProcess(): Promise<void> {
  try {
    const service = createSystemReminderService(app.getPath('userData'))
    await service.initialize()
    await service.removeAllOwnedTasks()
    removeProtocolClient()
  } catch (error) {
    console.error(`[uninstall-reminders] ${errorMessage(error)}`)
    app.exit(1)
    return
  }
  app.exit(0)
}

function showHeadlessReminderNotification(event: ReminderFiredEvent): Promise<Notification> {
  if (!Notification.isSupported()) {
    return Promise.reject(new Error('当前系统不支持桌面通知'))
  }
  const due = new Date(event.dueAt)
  const dueLabel = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(due)
  const course = event.courseName ? `【${event.courseName}】` : ''
  // Protocol activation, not a click callback: the headless process exits
  // before the user can interact with the Windows Action Center.
  const notification = new Notification({
    toastXml: buildReminderToastXml({
      title: `学习提醒 · ${formatReminderOffset(event.offsetMinutes)}`,
      body: `${course}《${event.taskTitle}》将于 ${dueLabel} 截止`,
      taskId: event.taskId,
      iconPath: pathToFileURL(resourcePath('icon.png')).toString()
    })
  })
  return showAndWaitForNotification(notification)
}

function showAndWaitForNotification(
  notification: Notification,
  signal?: AbortSignal
): Promise<Notification> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('系统通知等待已取消'))
      return
    }
    const settle = (error?: unknown): void => {
      clearTimeout(timer)
      notification.removeListener('show', onShow)
      notification.removeListener('failed', onFailed)
      signal?.removeEventListener('abort', onAbort)
      if (error === undefined) resolve(notification)
      else reject(error)
    }
    const onShow = (): void => settle()
    const onAbort = (): void => settle(new Error('系统通知等待已取消'))
    const onFailed = (_event: Electron.Event, error: string): void =>
      settle(new Error(error || '系统通知创建失败'))
    const timer = setTimeout(() => settle(new Error('系统通知未在预期时间内显示')), 4_000)
    notification.once('show', onShow)
    notification.once('failed', onFailed)
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      notification.show()
    } catch (error) {
      settle(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function resolveUserDataPath(): string {
  return ensureUserDataDirectory(
    userDataPathCandidates({
      platform: process.platform,
      appData: app.getPath('appData'),
      localAppData: process.env.LOCALAPPDATA,
      override: process.env.STUDYNEXT_DATA_DIR
    })
  )
}

let startupError: Error | null = null
try {
  const userDataPath = resolveUserDataPath()
  app.setPath('userData', userDataPath)
} catch (error) {
  startupError = error instanceof Error ? error : new Error(String(error))
}

if (headlessReminderCheck || installSystemReminders || uninstallSystemReminders) {
  const mode = headlessReminderCheck
    ? 'headless'
    : installSystemReminders
      ? 'install-reminders'
      : 'uninstall-reminders'
  const run = headlessReminderCheck
    ? runHeadlessReminderProcess
    : installSystemReminders
      ? runInstallSystemRemindersProcess
      : runUninstallSystemRemindersProcess
  if (startupError) {
    console.error(`[${mode}] ${startupError.message}`)
    app.exit(1)
  } else {
    app
      .whenReady()
      .then(() => {
        if (!uninstallSystemReminders) registerProtocolClient()
        return run()
      })
      .catch((error: unknown) => {
        console.error(`[${mode}] ${errorMessage(error)}`)
        app.exit(1)
      })
  }
} else {
  const gotLock = startupError ? false : app.requestSingleInstanceLock()
  if (startupError) {
    void app.whenReady().then(() => {
      dialog.showErrorBox(
        'StudyNext 无法启动',
        `${startupError?.message ?? '本地数据目录不可用'}\n\n应用不会回退到临时目录，以免关闭后丢失课程和任务数据。`
      )
      app.quit()
    })
  } else if (!gotLock) {
    app.quit()
  } else {
    app.on('second-instance', (_event, argv) => {
      const taskId = parseTaskActivationArgument(argv)
      if (taskId) focusTaskInWindow(taskId)
      else showMainWindow()
    })
    app
      .whenReady()
      .then(() => {
        registerProtocolClient()
        return initialize()
      })
      .catch((error: unknown) => {
        console.error(`[startup] ${errorMessage(error)}`)
        dialog.showErrorBox('StudyNext 无法完成初始化', errorMessage(error))
        app.quit()
      })
  }
}

async function initialize(): Promise<void> {
  const dataPath = app.getPath('userData')
  if (isIsolatedRuntime()) app.setPath('downloads', join(dataPath, 'downloads'))
  const startup = openStartupWorkspace(dataPath)
  const { workspaces, workspace: startupWorkspace } = startup
  workspaceManager = workspaces
  store = startup.store
  portal = new PortalService(store, () => mainWindow)

  const notices = buildDemoNotices()
  const sync = new SyncService(store)
  const chaoxing = new ChaoxingSessionService(
    store,
    new ChaoxingSessionAdapter(
      undefined,
      (signal) => (portal ? portal.ensureCoursePageHtml(signal) : Promise.resolve(null)),
      (signal) => (portal ? portal.readScheduleFromPage(signal) : Promise.resolve(null)),
      (signal) => (portal ? portal.readExamListFromPage(signal) : Promise.resolve(null)),
      (courseUrl, signal) =>
        portal ? portal.readChapterHtml(courseUrl, signal) : Promise.resolve(null),
      (signal) => (portal ? portal.readNoticeListFromPage(signal) : Promise.resolve(null)),
      (courseUrl, signal) =>
        portal ? portal.readMaterialHtml(courseUrl, signal) : Promise.resolve(null)
    ),
    (outcome) => {
      sync.recordSessionResult(outcome)
    },
    (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.chaoxingSyncProgress, event)
      }
    },
    portal.createSyncNavigationGuard(),
    (uid) => (portal ? portal.readAvatarDataUrl(uid) : Promise.resolve(null)),
    (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.chaoxingAvatarUpdated, event)
      }
    },
    (event) => {
      // 同步过程中每个切片落库后都通知界面静默刷新：不清空 loading 骨架屏。
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.chaoxingSyncDataUpdated, event)
      }
    }
  )
  chaoxingService = chaoxing
  chaoxing.prepareForStartupSessionCheck(workspaces.getActiveVerifiedAccount() !== null)
  if (!store.readOnly) {
    systemReminderService = createSystemReminderService(dataPath)
    await systemReminderService.initialize()
  }
  const processScheduler = createNotificationScheduler({
    store,
    notify: showReminderNotification,
    onSchedulerEvent: (event) => {
      mainWindow?.webContents.send('event:reminder', event)
    },
    onSchedulerSettled: () => {
      // A delivery attempt can create a retry row or consume the current
      // one-shot trigger. Reposition the Windows task immediately so an app
      // quit right after the attempt cannot strand the retry.
      syncSystemReminderTrigger()
    }
  })
  const notificationScheduler: NotificationScheduler = {
    start: () => {
      const count = processScheduler.start()
      syncSystemReminderTrigger()
      return count
    },
    stop: () => processScheduler.stop(),
    refresh: () => {
      processScheduler.refresh()
      syncSystemReminderTrigger()
    },
    getStartupCatchUpCount: () => processScheduler.getStartupCatchUpCount(),
    getNextReminderAt: (tasks) => processScheduler.getNextReminderAt(tasks),
    handleSystemResume: () => processScheduler.handleSystemResume()
  }
  scheduler = notificationScheduler

  const unipus = new UnipusSessionService({
    store,
    client: new UnipusClient((url, init) => net.fetch(url, init)),
    portal,
    onLoginDetected: (event) => {
      // Reveal the app's error without discarding an otherwise retryable session.
      if (event.outcome === 'error') portal?.hideUnipusLoginWindow()
      sendUnipusLoginDetected(mainWindow, event)
    },
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.unipusSyncProgress, event)
    },
    onDataUpdated: (event) => {
      if (event.phase === 'tasks' || (event.phase === 'courses' && !event.opId))
        scheduler?.refresh()
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.unipusSyncDataUpdated, event)
    }
  })
  unipusService = unipus
  portal.setUnipusCourseContentObservedHandler((observation) =>
    unipus.ingestObservedCourseContent(observation)
  )
  portal.setUnipusAuthInterruptedHandler(() => unipus.expireSession())
  portal.setUnipusViewSessionReadyHandler((kind) => unipus.handleViewSessionReady(kind))
  portal.setUnipusLoginDetectedHandler(
    () => {
      void unipus.handleAutoLoginDetected().catch(() => undefined)
    },
    () => unipus.canHandleAutoLogin()
  )
  if (!store.readOnly) {
    unipusAutoSyncTimer = setInterval(runUnipusAutoSync, 30_000).unref()
    powerMonitor.on('resume', handleReminderResume)
    powerMonitor.on('resume', runUnipusAutoSync)
  }

  const appUpdater = new AppUpdaterService({
    userDataDir: dataPath,
    currentVersion: app.getVersion(),
    platform: process.platform,
    isPackaged: shouldMutateHostOsIntegrations({ isPackaged: app.isPackaged }),
    onStateChange: (state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.appUpdateStateEvent, state)
      }
    },
    beforeInstallAndQuit: prepareUpdateInstall,
    quitApp: () => {
      setTimeout(() => {
        isQuitting = true
        setTimeout(() => app.exit(0), 1500).unref()
        app.quit()
      }, 300)
    }
  })
  if (!isIsolatedRuntime()) appUpdater.cleanupStaleUpdateFiles()
  let startupUpdateCheckScheduled = false

  createMainWindow()
  createTray()

  const settings = store.getSettings()
  applySettings(settings)

  const activityRepository = new CourseActivityRepository(store.db, {
    readOnly: store.readOnly
  })
  const activities = new ChaoxingActivityService(
    new ChaoxingActivityClient(new PortalSessionHttpClient()),
    activityRepository
  )

  const appInfo: AppInfo = {
    version: app.getVersion(),
    platform: process.platform,
    dataPath,
    isPackaged: app.isPackaged,
    workspace: {
      id: startupWorkspace.id,
      mode:
        startupWorkspace.status === 'readonly'
          ? 'readonly'
          : startupWorkspace.accountId === 'local'
            ? 'local'
            : 'account',
      accountId: startupWorkspace.accountId === 'local' ? null : startupWorkspace.accountId
    }
  }
  const isSwitchingAccount = (): boolean => switchingAccount
  const isInstallingUpdate = (): boolean => installingUpdate
  const persistSessionCookies = (): Promise<void> =>
    persistPortalPartitionSessionCookies().then(() => undefined)

  const jwxtStore = store
  const jwxtPortal = new JwxtPortalController({
    getParentWindow: () => mainWindow,
    getConfig: () => {
      const settings = jwxtStore.getSettings()
      return {
        baseUrl: settings.jwxtBaseUrl ?? '',
        loginEntryUrl: settings.jwxtLoginEntryUrl ?? '',
        trustedDomains: settings.jwxtTrustedDomains ?? [],
        adapterOverride: settings.jwxtAdapterOverride ?? null
      }
    },
    ownerPath: join(app.getPath('userData'), 'jwxt-session-owner.json'),
    workspaceId: startupWorkspace.id,
    onLoginDetected: (url, htmlSnippet) => jwxtService?.handleLoginDetected(url, htmlSnippet),
    onAuthGateSeen: () => jwxtService?.handleAuthGateSeen(),
    onAllLoginWindowsClosed: () => jwxtService?.handleLoginWindowsClosed(),
    onUntrustedDomain: (event) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.jwxtUntrustedDomain, event)
    }
  })
  const jwxt = new JwxtSessionService({
    store: jwxtStore,
    portal: jwxtPortal,
    onFocusMainWindow: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.focus()
      }
    },
    onProgress: (event) => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.jwxtSyncProgress, event)
    },
    onDataUpdated: (snapshot) => {
      notificationScheduler.refresh()
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.jwxtDataUpdated, snapshot)
    }
  })
  jwxtService = jwxt
  externalConnectors = createExternalConnectors(jwxtStore, startupWorkspace.id, {
    userDataDir: dataPath,
    getWindow: () => mainWindow,
    onDataSynced: () => notificationScheduler.refresh()
  })

  registerIpc({
    jwxt,
    ...(externalConnectors ? { connectors: externalConnectors } : {}),
    store,
    scheduler: notificationScheduler,
    systemReminder: systemReminderService,
    sync,
    chaoxing,
    unipus,
    activities,
    workspaces,
    portal,
    getWindow: () => mainWindow,
    appUpdater,
    isInstallingUpdate,
    appInfo,
    notices,
    isSwitchingAccount,
    requestLogoutToSafeWorkspace,
    requestRestartForVerifiedAccount,
    persistSessionCookies,
    onSettingsChanged: (next) => {
      applySettings(next)
      syncSystemReminderTrigger()
      runUnipusAutoSync()
    },
    onTestNotification: () => {
      showTestNotification()
    },
    onRendererReady: () => {
      rendererReady = true
      flushPendingFocusTask()
      if (startupUpdateCheckScheduled || !app.isPackaged || isIsolatedRuntime()) return
      startupUpdateCheckScheduled = true
      setTimeout(() => {
        const { stage, checkedAt } = appUpdater.getState()
        if (
          !isQuitting &&
          !switchingAccount &&
          !installingUpdate &&
          stage === 'idle' &&
          !checkedAt &&
          store?.getSettings().autoCheckUpdates
        ) {
          void appUpdater.checkForUpdates().catch(() => undefined)
        }
      }, 5000).unref()
    },
    onDemoReset: () => {
      scheduler?.refresh()
    }
  })

  agentBridge = new AgentBridgeService({
    onStudyNotesChanged: () => {
      if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send(IPC.studyNotesUpdated)
    },
    dataPath,
    version: appInfo.version,
    workspaceId: appInfo.workspace.id,
    workspaceMode: appInfo.workspace.mode,
    store,
    portal,
    chaoxing,
    unipus,
    activities,
    scheduler: notificationScheduler,
    isSwitchingAccount,
    isInstallingUpdate,
    ...createChaoxingAccountAccess({
      store,
      workspaces,
      chaoxing,
      isSwitchingAccount,
      persistSessionCookies
    })
  })
  startAgentBridge()
  void unipus.checkAuth().catch(() => undefined)

  if (!store.readOnly) notificationScheduler.start()
  if (!Notification.isSupported()) {
    console.warn('[notifications] 系统通知不可用，DDL 提醒仍会在应用内触发')
  }

  app.on('activate', () => {
    if (mainWindow) showMainWindow()
    else createMainWindow()
  })
}

function handleReminderResume(): void {
  if (isQuitting || switchingAccount || installingUpdate) return
  try {
    scheduler?.handleSystemResume()
  } catch (error) {
    console.error('[notifications] System resume check failed', error)
  }
}

function runUnipusAutoSync(): void {
  if (isQuitting || switchingAccount || installingUpdate) return
  void unipusService?.syncWithAuthCheck({ reason: 'auto' }).catch(() => undefined)
}

function suspendPlatformServices(): void {
  for (const service of [unipusService, jwxtService, externalConnectors]) service?.suspend()
}

function resumePlatformServices(): void {
  for (const service of [unipusService, jwxtService, externalConnectors]) service?.resume()
}

function startAgentBridge(): void {
  if (isQuitting || switchingAccount || installingUpdate) return
  void agentBridge
    ?.start()
    .catch(() => console.warn('[agent-bridge] Could not start the local bridge'))
}

async function prepareUpdateInstall(): Promise<() => void> {
  const currentStore = store
  const currentPortal = portal
  if (!currentStore || !currentPortal || switchingAccount || isQuitting) {
    throw new UserFacingError('UPDATE_INSTALL_BUSY', '应用正在切换工作区或退出，请稍后重试。')
  }
  const initialSafety = currentPortal.canSwitchAccount()
  if (!initialSafety.ok) {
    throw new UserFacingError(
      'UPDATE_INSTALL_BLOCKED',
      initialSafety.reason ?? '请先结束作业提交操作。'
    )
  }

  installingUpdate = true
  const resume = (): void => {
    if (isQuitting) return
    currentStore.reopen()
    currentPortal.resumeWritesAfterAccountSwitch()
    installingUpdate = false
    resumePlatformServices()
    startAgentBridge()
    if (!currentStore.readOnly) scheduler?.start()
  }
  try {
    await agentBridge?.stop()
    await persistPortalPartitionSessionCookies()
    const safety = currentPortal.canSwitchAccount()
    if (!safety.ok || switchingAccount || isQuitting) {
      throw new UserFacingError(
        'UPDATE_INSTALL_BLOCKED',
        safety.reason ?? '应用当前无法重启，请稍后重试。'
      )
    }
  } catch (error) {
    installingUpdate = false
    startAgentBridge()
    throw error
  }

  try {
    chaoxingService?.beginAccountSwitch()
    suspendPlatformServices()
    currentPortal.suspendWritesForAccountSwitch()
    scheduler?.stop()
    currentStore.close()
    return resume
  } catch (error) {
    resume()
    throw error
  }
}

function requestRestartForVerifiedAccount(account: WorkspaceAccount): void {
  const workspaces = workspaceManager
  if (!workspaces) throw new Error('应用尚未完成初始化')
  if (installingUpdate)
    throw new UserFacingError('UPDATE_INSTALLING', '更新正在安装，应用即将重启。')
  if (switchingAccount) throw new UserFacingError('ACCOUNT_SWITCHING', '账号切换正在进行，请稍候')
  switchingAccount = true
  void agentBridge?.stop()
  try {
    const workspace = workspaces.beginAccountSwitch(account)
    workspaces.setActive(workspace.id)
    chaoxingService?.beginAccountSwitch()
    suspendPlatformServices()
    scheduler?.stop()
    portal?.suspendWritesForAccountSwitch()
    scheduleRelaunch()
  } catch (error) {
    switchingAccount = false
    startAgentBridge()
    throw error
  }
}

async function requestLogoutToSafeWorkspace(): Promise<ChaoxingLogoutResult> {
  if (!store || !workspaceManager || !portal || !chaoxingService) {
    throw new Error('应用尚未完成初始化')
  }
  if (switchingAccount) throw new UserFacingError('ACCOUNT_SWITCHING', '账号切换正在进行，请稍候')
  return logoutToSafeWorkspace({
    store,
    workspaces: workspaceManager,
    portal,
    chaoxing: chaoxingService,
    scheduler,
    legacyPath: join(app.getPath('userData'), 'studynext.sqlite'),
    setSwitchingAccount: (switching) => {
      switchingAccount = switching
      if (switching) {
        suspendPlatformServices()
        void agentBridge?.stop()
      } else {
        resumePlatformServices()
        startAgentBridge()
      }
    },
    scheduleRelaunch
  })
}

function scheduleRelaunch(): void {
  if (process.env.STUDYNEXT_TEST_NO_RELAUNCH === '1') return
  setTimeout(() => {
    isQuitting = true
    app.relaunch()
    setTimeout(() => app.exit(0), 1500).unref()
    app.quit()
  }, 700)
}

function createMainWindow(): void {
  if (!store || installingUpdate) return
  if (startupFocusTaskId) pendingFocusTaskId = startupFocusTaskId
  const state = loadWindowState(join(app.getPath('userData'), 'window-state.json'))
  const iconPath = resourcePath('icon.png')
  const initialSettings = store.getSettings()
  const initialDark =
    initialSettings.theme === 'dark' ||
    (initialSettings.theme === 'system' && nativeTheme.shouldUseDarkColors)
  const initialZoom = initialSettings.uiZoom
  lastAppliedUiZoom = initialZoom
  mainWindow = new BrowserWindow({
    ...(state.x !== undefined ? { x: state.x } : {}),
    ...(state.y !== undefined ? { y: state.y } : {}),
    width: state.width,
    height: state.height,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    ...(backgroundTestMode
      ? {
          skipTaskbar: true,
          paintWhenInitiallyHidden: true
        }
      : {}),
    frame: false,
    title: APP_NAME,
    backgroundColor: initialDark ? '#0b0d11' : '#f1f0ec',
    icon: iconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      spellcheck: false,
      ...(backgroundTestMode ? { backgroundThrottling: false } : {})
    }
  })
  mainWindow.setMenuBarVisibility(false)
  stopWindowStateTracking = trackWindowState(
    mainWindow,
    join(app.getPath('userData'), 'window-state.json')
  )

  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return
    if (initialZoom !== 1) {
      mainWindow.webContents.setZoomFactor(initialZoom)
    }
    if (backgroundTestMode) {
      // Windows 上从未显示的隐藏窗口不会推进合成帧，导致 requestAnimationFrame /
      // 平滑滚动在静默后台 E2E 中停滞。用 0 不透明度 + 鼠标穿透 + 非聚焦显示保持
      // “完全不可见、不拦截桌面点击且不抢焦点”，同时让渲染帧正常推进。
      mainWindow.setOpacity(0)
      mainWindow.setIgnoreMouseEvents(true)
      mainWindow.showInactive()
      return
    }
    if (!startHidden) {
      if (state.maximized) mainWindow.maximize()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('event:window-maximized', { maximized: true })
  })
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('event:window-maximized', { maximized: false })
  })

  mainWindow.on('close', (event) => {
    if (!isQuitting && !installingUpdate && store?.getSettings().closeToTray) {
      event.preventDefault()
      mainWindow?.hide()
    }
  })

  mainWindow.on('closed', () => {
    portal?.destroy()
    stopWindowStateTracking?.()
    stopWindowStateTracking = null
    mainWindow = null
    if (!isQuitting) app.quit()
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })

  rendererReady = false
  mainWindow.webContents.on('did-start-loading', () => {
    rendererReady = false
  })
  mainWindow.webContents.on('did-finish-load', () => {
    // The renderer still needs to mount its React listeners; it calls
    // app:renderer-ready when that handshake is complete.
    if (rendererReady) flushPendingFocusTask()
  })

  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  if (tray || backgroundTestMode) return
  const image = nativeImage.createFromPath(resourcePath('tray.png'))
  tray = new Tray(image.isEmpty() ? nativeImage.createEmpty() : image)
  tray.setToolTip(`${APP_NAME} · 学习安排一目了然`)
  tray.on('click', () => {
    if (mainWindow?.isVisible()) mainWindow.hide()
    else showMainWindow()
  })
  refreshTrayMenu()
}

function refreshTrayMenu(): void {
  if (!tray || !store) return
  const settings = store.getSettings()
  const menu = Menu.buildFromTemplate([
    {
      label: '打开 StudyNext',
      click: () => showMainWindow()
    },
    { type: 'separator' },
    {
      label: '今日待办',
      click: () => {
        showMainWindow()
        sendNavigate('dashboard')
      }
    },
    {
      label: '任务中心',
      click: () => {
        showMainWindow()
        sendNavigate('tasks')
      }
    },
    {
      label: '课程中心',
      click: () => {
        showMainWindow()
        sendNavigate('courses')
      }
    },
    { type: 'separator' },
    {
      label: '启用 DDL 提醒',
      type: 'checkbox',
      checked: settings.notificationsEnabled,
      click: (item) => {
        if (!store || installingUpdate) return
        const next = store.updateSettings({ notificationsEnabled: item.checked })
        applySettings(next)
        scheduler?.refresh()
        refreshTrayMenu()
      }
    },
    {
      label: '打开数据目录',
      click: () => {
        void shell.openPath(app.getPath('userData'))
      }
    },
    { type: 'separator' },
    {
      label: '退出 StudyNext',
      click: () => app.quit()
    }
  ])
  tray.setContextMenu(menu)
}

function showMainWindow(): void {
  if (!mainWindow || backgroundTestMode) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function focusTaskInWindow(taskId: string): void {
  if (!mainWindow) {
    pendingFocusTaskId = taskId
    createMainWindow()
    return
  }
  pendingFocusTaskId = taskId
  showMainWindow()
  flushPendingFocusTask()
}

function flushPendingFocusTask(): void {
  const taskId = pendingFocusTaskId
  if (!taskId || !mainWindow || mainWindow.isDestroyed()) return
  if (!rendererReady || mainWindow.webContents.isLoadingMainFrame()) return
  pendingFocusTaskId = null
  showMainWindow()
  sendNavigate('tasks')
  mainWindow.webContents.send('event:focus-task', taskId)
}

function sendNavigate(target: NavigateTarget): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.webContents.send('event:navigate', target)
}

function syncSystemReminderTrigger(): void {
  if (!store || !systemReminderService || installingUpdate) return
  const currentStore = store
  const service = systemReminderService
  try {
    const trigger = currentStore.withoutBusyWait(() => {
      const settings = currentStore.getSettings()
      return {
        enabled: settings.notificationsEnabled,
        nextRunAt: settings.notificationsEnabled
          ? earliestIso([
              findNextReminderAt(currentStore.listTasks()),
              currentStore.nextDeliveryRetryAt()
            ])
          : null
      }
    })
    void service.syncNextTrigger(trigger).catch(logSystemReminderError)
  } catch (error) {
    logSystemReminderError(error)
  }
}

function logSystemReminderError(error: unknown): void {
  console.warn(`[notifications] 系统级提醒注册失败：${errorMessage(error)}`)
}

function applySettings(settings: AppSettings): void {
  nativeTheme.themeSource = settings.theme
  if (mainWindow && !mainWindow.isDestroyed()) {
    const isDark =
      settings.theme === 'dark' || (settings.theme === 'system' && nativeTheme.shouldUseDarkColors)
    mainWindow.setBackgroundColor(isDark ? '#0b0d11' : '#f1f0ec')
    if (settings.uiZoom !== lastAppliedUiZoom) {
      lastAppliedUiZoom = settings.uiZoom
      mainWindow.webContents.setZoomFactor(settings.uiZoom)
    }
  }
  if (shouldMutateHostOsIntegrations({ isPackaged: app.isPackaged })) {
    app.setLoginItemSettings({
      openAtLogin: settings.launchAtLogin,
      args: ['--hidden']
    })
  }
  refreshTrayMenu()
}

async function showReminderNotification(
  event: ReminderFiredEvent,
  signal: AbortSignal
): Promise<void> {
  if (!shouldShowOsReminderNotification() || !Notification.isSupported()) {
    // The scheduler still emits the in-app reminder event; only the OS-level
    // notification is unavailable on this platform/session.
    return
  }
  const due = new Date(event.dueAt)
  const dueLabel = new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(due)
  const notification = new Notification({
    title: `学习提醒 · ${formatReminderOffset(event.offsetMinutes)}`,
    body: `${event.courseName ? `【${event.courseName}】` : ''}《${event.taskTitle}》将于 ${dueLabel} 截止`,
    icon: resourcePath('icon.png')
  })
  notification.on('click', () => {
    showMainWindow()
    sendNavigate('tasks')
    mainWindow?.webContents.send('event:focus-task', event.taskId)
  })
  await showAndWaitForNotification(notification, signal)
}

function showTestNotification(): void {
  if (!Notification.isSupported()) {
    throw new Error('当前系统不支持桌面通知')
  }
  const body = systemReminderService?.getStatus().supported
    ? '通知可用。应用运行期间实时提醒，完全退出后由 Windows 任务计划程序继续检查到期任务。'
    : '通知可用。应用运行期间自动调度提醒，重新打开时会补发最近 10 分钟内错过的提醒。'
  const notification = new Notification({
    title: 'StudyNext 通知测试',
    body,
    icon: resourcePath('icon.png')
  })
  notification.show()
}

function buildDemoNotices(): AppNotice[] {
  const now = Date.now()
  const items: Array<{
    id: string
    title: string
    body: string
    category: AppNotice['category']
    hoursAgo: number
  }> = [
    {
      id: 'demo-notice-1',
      title: '数据结构：实验三已发布',
      body: '实验三「图的最短路径」已发布，截止时间以任务中心为准。',
      category: 'course',
      hoursAgo: 2
    },
    {
      id: 'demo-notice-2',
      title: '计算机网络：第二章小测提醒',
      body: '小测将在课程页面开放，请提前检查网络与设备。',
      category: 'course',
      hoursAgo: 7
    },
    {
      id: 'demo-notice-3',
      title: '数字媒体设计：海报提案要求更新',
      body: '老师补充了色彩规范与提交格式，请查看任务详情。',
      category: 'notice',
      hoursAgo: 26
    },
    {
      id: 'demo-notice-4',
      title: '概率论：期中考试考场安排',
      body: '考场为理学楼 205，可携带一张 A4 手写公式纸。',
      category: 'notice',
      hoursAgo: 50
    },
    {
      id: 'demo-notice-5',
      title: 'StudyNext 演示数据',
      body: '当前课程、任务与通知均为本地演示数据，不代表学习通真实数据。',
      category: 'system',
      hoursAgo: 72
    }
  ]
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    body: item.body,
    category: item.category,
    publishedAt: new Date(now - item.hoursAgo * 60 * 60 * 1000).toISOString(),
    isDemo: true
  }))
}

function resourcePath(fileName: string): string {
  return app.isPackaged
    ? join(process.resourcesPath, fileName)
    : join(app.getAppPath(), 'resources', fileName)
}

app.on('before-quit', () => {
  isQuitting = true
  void agentBridge?.stop()
  chaoxingService?.beginAccountSwitch()
  suspendPlatformServices()
  if (unipusAutoSyncTimer) {
    clearInterval(unipusAutoSyncTimer)
    unipusAutoSyncTimer = null
    powerMonitor.removeListener('resume', handleReminderResume)
    powerMonitor.removeListener('resume', runUnipusAutoSync)
  }
  scheduler?.stop()
  portal?.destroy()
  tray?.destroy()
  tray = null
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  if (store?.db.isOpen) store.close()
  store = null
})

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
})
