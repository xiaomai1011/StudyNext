import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type {
  BootstrapData,
  NavigateTarget,
  SyncProgressEvent,
  UnipusSessionStatus
} from '@shared/types'
import {
  createBootstrapRefreshQueue,
  type IncrementalRefreshResult
} from '@shared/bootstrap-refresh'
import { hasIpcErrorCode } from '@shared/ipc-error'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'
import { useSyncScheduler } from './useSyncScheduler'

const UNIPUS_BUSY_WAIT_MESSAGE = '正在自动识别 U校园 登录，请稍候，无需重复点击。'

export interface UseUnipusOptions {
  api: Window['studynext']
  data: BootstrapData | null
  dataRef: MutableRefObject<BootstrapData | null>
  setData: Dispatch<SetStateAction<BootstrapData | null>>
  refreshBootstrap: () => Promise<BootstrapData>
  refreshBootstrapIncremental: () => Promise<IncrementalRefreshResult>
  getSnapshotIdentity: (snapshot: BootstrapData | null) => string | null
  notify: (kind: ToastKind, message: string) => void
  setAccountMenuOpen: (open: boolean) => void
  openPortal: (entryId: string) => void
  navigate: (target: NavigateTarget) => void
}

export interface UseUnipusResult {
  progress: SyncProgressEvent | null
  syncing: boolean
  cancelling: boolean
  loginOpen: boolean
  setLoginOpen: (open: boolean) => void
  loginOpening: boolean
  loginBusy: boolean
  loginError: string | null
  logoutOpen: boolean
  setLogoutOpen: (open: boolean) => void
  logoutBusy: boolean
  /** 低噪：U校园 过期提示只在「今天」页出现一次，用户可本次会话内忽略。 */
  expiredDismissed: boolean
  setExpiredDismissed: (dismissed: boolean) => void
  focusUnipusSettings: boolean
  setFocusUnipusSettings: (focus: boolean) => void
  authenticated: boolean
  connected: boolean
  syncEligible: boolean
  applyStatus: (status: UnipusSessionStatus) => void
  handleSync: (force?: boolean) => Promise<void>
  handleCancel: () => void
  handleCheck: () => Promise<void>
  openLoginWindow: () => void
  handleStartLogin: () => void
  handleCompleteLogin: () => Promise<void>
  handleLogoutConfirm: (options: { clearLocalData: boolean }) => Promise<void>
  handleOpenLogout: () => void
  handleOpenPortal: () => void
  recoverPendingSession: (next: BootstrapData, isAlive: () => boolean) => void
  buildTopbar: (status: UnipusSessionStatus) => {
    status: UnipusSessionStatus
    syncing: boolean
    cancelling: boolean
    progress: SyncProgressEvent | null
    handleCancelSync: () => void
    handleStartLogin: () => void
    handleOpenPortal: () => void
    handleOpenSettings: () => void
  }
  actions: {
    handleStartLogin: () => void
    handleOpenPortal: () => void
    handleSync: (force?: boolean) => Promise<void>
    handleCancel: () => void
    handleCheck: () => Promise<void>
    handleOpenLogout: () => void
    handleLogout: (options: { clearLocalData: boolean }) => Promise<void>
    syncing: boolean
    cancelling: boolean
  }
  loginDialog: {
    open: boolean
    opening: boolean
    busy: boolean
    error: string | null
    onClose: () => void
    onReopenLoginWindow: () => void
    onComplete: () => void
  }
  logoutDialog: {
    open: boolean
    busy: boolean
    onClose: () => void
    onConfirm: (options: { clearLocalData: boolean }) => void
  }
}

/**
 * U校园 连接器的渲染进程状态机。
 *
 * - 负责同步 / 取消 / 登录识别 / 退出登录 / 后台自动刷新，以及所有 U校园 专用弹窗状态。
 * - 订阅 `onLoginDetected` 与 `onSyncProgress`，保持与主进程推送一致。
 * - 所有 toast / errorMessage / `UNIPUS_BUSY` 语义与迁移前完全一致。
 */
export function useUnipus({
  api,
  data,
  dataRef,
  setData,
  refreshBootstrap,
  refreshBootstrapIncremental,
  getSnapshotIdentity,
  notify,
  setAccountMenuOpen,
  openPortal,
  navigate
}: UseUnipusOptions): UseUnipusResult {
  const [progress, setProgress] = useState<SyncProgressEvent | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [loginOpen, setLoginOpen] = useState(false)
  const [loginOpening, setLoginOpening] = useState(false)
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginError, setLoginError] = useState<string | null>(null)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [expiredDismissed, setExpiredDismissed] = useState(false)
  const [focusUnipusSettings, setFocusUnipusSettings] = useState(false)
  const busyRef = useRef(false)
  const loginOpenRef = useRef(loginOpen)

  useEffect(() => {
    loginOpenRef.current = loginOpen
  }, [loginOpen])

  // 会话恢复有效后重置忽略状态：下一次过期仍会提醒一次。
  const unipusAuthState = data?.unipus.authState
  useEffect(() => {
    if (unipusAuthState !== 'authenticated') return
    setExpiredDismissed(false)
  }, [unipusAuthState])

  const applyUnipusStatus = useCallback(
    (status: UnipusSessionStatus): void => {
      setData((previous) => (previous ? { ...previous, unipus: status } : previous))
    },
    [setData]
  )

  const handleUnipusSync = useCallback(
    async (force = true): Promise<void> => {
      if (busyRef.current) return
      busyRef.current = true
      setSyncing(true)
      try {
        const status = await api.unipus.sync({ force })
        applyUnipusStatus(status)
        await refreshBootstrap()
        if (status.authState !== 'authenticated') {
          notify('info', status.message || 'U校园 登录已失效，请重新登录')
        } else if (status.lastOutcome === 'failure') {
          notify('error', status.warnings[0] ?? status.message)
        } else if (status.lastOutcome === 'partial') {
          notify('info', status.warnings[0] ?? status.message)
        } else {
          notify('success', status.message)
        }
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        busyRef.current = false
        setSyncing(false)
        setProgress(null)
      }
    },
    [api, applyUnipusStatus, notify, refreshBootstrap]
  )

  const handleUnipusCancel = useCallback((): void => {
    setCancelling(true)
    void api.unipus
      .cancel()
      .then((status) => {
        applyUnipusStatus(status)
      })
      .catch((error: unknown) => notify('error', errorMessage(error)))
      .finally(() => setCancelling(false))
  }, [api, applyUnipusStatus, notify])

  const handleUnipusCheck = useCallback(async (): Promise<void> => {
    try {
      const status = await api.unipus.check()
      applyUnipusStatus(status)
      notify(
        status.authState === 'authenticated' ? 'success' : 'info',
        status.authState === 'authenticated'
          ? `已确认 U校园 登录态${status.displayName ? `：${status.displayName}` : ''}`
          : status.message
      )
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }, [api, applyUnipusStatus, notify])

  const openUnipusLoginWindow = useCallback((): void => {
    setLoginOpening(true)
    setLoginError(null)
    void api.unipus
      .openLogin()
      .catch((error: unknown) => setLoginError(errorMessage(error)))
      .finally(() => setLoginOpening(false))
  }, [api])

  const handleStartUnipusLogin = useCallback((): void => {
    setAccountMenuOpen(false)
    setLoginError(null)
    setLoginOpen(true)
    openUnipusLoginWindow()
  }, [openUnipusLoginWindow, setAccountMenuOpen])

  const finishUnipusLogin = useCallback(
    (status: UnipusSessionStatus): void => {
      setLoginOpen(false)
      setLoginError(null)
      void refreshBootstrap().catch((error: unknown) => notify('error', errorMessage(error)))
      if (status.syncState === 'success') {
        notify('success', 'U校园 登录成功，已完成首次同步')
      } else {
        const kind =
          status.syncState === 'failure' && status.lastOutcome !== 'cancelled' ? 'error' : 'info'
        notify(kind, `U校园 登录成功。${status.message}`)
      }
    },
    [notify, refreshBootstrap]
  )

  const handleUnipusCompleteLogin = useCallback(async (): Promise<void> => {
    if (loginBusy) return
    setLoginBusy(true)
    setLoginError(null)
    try {
      const result = await api.unipus.completeWebLogin()
      applyUnipusStatus(result.status)
      if (!result.accountBound || result.status.authState !== 'authenticated') {
        setLoginError(result.status.message || '未能确认 U校园 账号身份，请重试。')
        return
      }
      finishUnipusLogin(result.status)
    } catch (error) {
      // 自动识别进行中（或刚完成）时主进程返回忙碌态：给出等待提示，由登录识别事件收尾。
      if (hasIpcErrorCode(error, 'UNIPUS_BUSY')) {
        notify('info', UNIPUS_BUSY_WAIT_MESSAGE)
        return
      }
      setLoginError(errorMessage(error))
    } finally {
      setLoginBusy(false)
    }
  }, [api, applyUnipusStatus, finishUnipusLogin, loginBusy, notify])

  useEffect(() => {
    return api.unipus?.onLoginDetected?.((event) => {
      applyUnipusStatus(event.status)
      if (event.source === 'view') {
        setExpiredDismissed(false)
        return
      }
      if (event.outcome === 'authenticated') {
        setLoginOpen(false)
        setLoginError(null)
        setExpiredDismissed(false)
        void refreshBootstrap().catch(() => undefined)
        notify(
          'success',
          event.status.lastOutcome === 'success'
            ? '已自动识别 U校园 登录并完成同步'
            : '已自动识别 U校园 登录'
        )
        return
      }
      const message = event.error || event.status.message || 'U校园 登录识别失败'
      if (loginOpenRef.current) setLoginError(message)
      notify('error', message)
    })
  }, [api, applyUnipusStatus, notify, refreshBootstrap])

  const handleUnipusLogoutConfirm = useCallback(
    async (options: { clearLocalData: boolean }): Promise<void> => {
      setLogoutBusy(true)
      try {
        const result = await api.unipus.logout({ clearLocalData: options.clearLocalData })
        applyUnipusStatus(result.status)
        setLogoutOpen(false)
        await refreshBootstrap()
        notify(
          'success',
          result.clearedLocalData ? '已退出 U校园 登录并清理本地缓存' : '已退出 U校园 登录'
        )
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setLogoutBusy(false)
      }
    },
    [api, applyUnipusStatus, notify, refreshBootstrap]
  )

  const handleOpenUnipusLogout = useCallback((): void => {
    setAccountMenuOpen(false)
    setLogoutOpen(true)
  }, [setAccountMenuOpen])

  const handleOpenUnipusPortal = useCallback((): void => {
    setAccountMenuOpen(false)
    openPortal('entry-unipus-home')
  }, [openPortal, setAccountMenuOpen])

  useEffect(() => {
    return api.unipus.onSyncProgress((event) => {
      setProgress(event.phase === 'done' || event.phase === 'failed' ? null : event)
    })
  }, [api])

  useEffect(() => {
    const refresh = createBootstrapRefreshQueue(refreshBootstrapIncremental, () =>
      getSnapshotIdentity(dataRef.current)
    )
    const unsubscribe = api.unipus.onSyncDataUpdated(refresh.request)
    const unsubscribeNotes = api.notes.onUpdated(refresh.request)
    return () => {
      refresh.dispose()
      unsubscribe()
      unsubscribeNotes()
    }
  }, [api, refreshBootstrapIncremental, dataRef, getSnapshotIdentity])

  const recoverPendingSession = useCallback(
    (next: BootstrapData, isAlive: () => boolean): void => {
      if (
        !next.unipus.accountBound ||
        next.unipus.userDisconnected ||
        next.unipus.authState === 'authenticated'
      )
        return
      const pending = api.unipus?.check?.()
      if (!pending) return
      void pending
        .then((status) => {
          if (!isAlive()) return
          applyUnipusStatus(status)
        })
        .catch(() => undefined)
    },
    [api, applyUnipusStatus]
  )

  // U校园 后台自动刷新：与学习通完全独立，不受当前平台视图影响；
  // 会话过期或被踢下线后立即停止，直到用户重新登录。
  useSyncScheduler({
    enabled:
      Boolean(data) &&
      (data?.settings.unipusAutoSyncEnabled ?? false) &&
      (data?.settings.autoRefreshMinutes ?? 0) > 0 &&
      data?.appInfo.workspace.mode !== 'readonly' &&
      data?.unipus.authState === 'authenticated' &&
      !(data?.unipus.userDisconnected ?? true),
    intervalMinutes: data?.settings.autoRefreshMinutes ?? 0,
    getLastSyncAt: () => dataRef.current?.unipus.lastSyncAt ?? null,
    canRun: () => {
      const snapshot = dataRef.current
      return (
        snapshot?.settings.unipusAutoSyncEnabled === true &&
        !busyRef.current &&
        !loginOpenRef.current &&
        snapshot?.unipus.authState === 'authenticated' &&
        !snapshot?.unipus.userDisconnected &&
        document.visibilityState === 'visible'
      )
    },
    run: async (): Promise<boolean> => {
      const snapshot = dataRef.current
      if (
        !snapshot ||
        snapshot.unipus.authState !== 'authenticated' ||
        snapshot.unipus.userDisconnected
      ) {
        return false
      }
      busyRef.current = true
      try {
        const status = await api.unipus.sync({ reason: 'auto' })
        applyUnipusStatus(status)
        void refreshBootstrapIncremental().catch(() => undefined)
        return status.authState === 'authenticated'
      } catch {
        return false
      } finally {
        busyRef.current = false
      }
    }
  })

  const authenticated = data?.unipus.authState === 'authenticated'
  const connected =
    authenticated || data?.unipus.authState === 'expired' || Boolean(data?.unipus.accountBound)
  const syncEligible = authenticated && !data?.unipus.userDisconnected && !syncing

  const actions = {
    handleStartLogin: handleStartUnipusLogin,
    handleOpenPortal: handleOpenUnipusPortal,
    handleSync: handleUnipusSync,
    handleCancel: handleUnipusCancel,
    handleCheck: handleUnipusCheck,
    handleOpenLogout: handleOpenUnipusLogout,
    handleLogout: handleUnipusLogoutConfirm,
    syncing,
    cancelling
  }
  const loginDialog = {
    open: loginOpen,
    opening: loginOpening,
    busy: loginBusy,
    error: loginError,
    onClose: () => setLoginOpen(false),
    onReopenLoginWindow: openUnipusLoginWindow,
    onComplete: () => void handleUnipusCompleteLogin()
  }
  const logoutDialog = {
    open: logoutOpen,
    busy: logoutBusy,
    onClose: () => setLogoutOpen(false),
    onConfirm: (options: { clearLocalData: boolean }) => void handleUnipusLogoutConfirm(options)
  }
  const buildTopbar = (status: UnipusSessionStatus) => ({
    status,
    syncing,
    cancelling,
    progress,
    handleCancelSync: handleUnipusCancel,
    handleStartLogin: handleStartUnipusLogin,
    handleOpenPortal: handleOpenUnipusPortal,
    handleOpenSettings: () => {
      setAccountMenuOpen(false)
      navigate('settings')
    }
  })

  return {
    progress,
    syncing,
    cancelling,
    loginOpen,
    setLoginOpen,
    loginOpening,
    loginBusy,
    loginError,
    logoutOpen,
    setLogoutOpen,
    logoutBusy,
    expiredDismissed,
    setExpiredDismissed,
    focusUnipusSettings,
    setFocusUnipusSettings,
    authenticated,
    connected,
    syncEligible,
    applyStatus: applyUnipusStatus,
    handleSync: handleUnipusSync,
    handleCancel: handleUnipusCancel,
    handleCheck: handleUnipusCheck,
    openLoginWindow: openUnipusLoginWindow,
    handleStartLogin: handleStartUnipusLogin,
    handleCompleteLogin: handleUnipusCompleteLogin,
    handleLogoutConfirm: handleUnipusLogoutConfirm,
    handleOpenLogout: handleOpenUnipusLogout,
    handleOpenPortal: handleOpenUnipusPortal,
    recoverPendingSession,
    buildTopbar,
    actions,
    loginDialog,
    logoutDialog
  }
}
