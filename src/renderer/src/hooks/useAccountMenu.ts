import { useCallback, useEffect, useRef, useState } from 'react'
import type { BootstrapData } from '@shared/types'
import { hasOpenModal } from '../components/modal-focus'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'

const POST_LOGIN_SYNC_KEY = 'studynext:post-login-sync'
const POST_LOGIN_SYNC_TTL_MS = 2 * 60 * 1000

function markPostLoginSync(): void {
  try {
    window.localStorage.setItem(POST_LOGIN_SYNC_KEY, String(Date.now()))
  } catch {
    // Storage may be unavailable; the regular authenticated sync path still applies.
  }
}

function consumePostLoginSyncMarker(): boolean {
  try {
    const raw = window.localStorage.getItem(POST_LOGIN_SYNC_KEY)
    if (raw === null) return false
    window.localStorage.removeItem(POST_LOGIN_SYNC_KEY)
    if (raw === '1') return true
    const timestamp = Number(raw)
    return Number.isFinite(timestamp) && Date.now() - timestamp <= POST_LOGIN_SYNC_TTL_MS
  } catch {
    return false
  }
}

interface UseAccountMenuOptions {
  api: Window['studynext']
  data: BootstrapData | null
  setData: React.Dispatch<React.SetStateAction<BootstrapData | null>>
  commandOpen: boolean
  setAutoSyncError: React.Dispatch<React.SetStateAction<string | null>>
  refreshBootstrap: () => Promise<BootstrapData>
  openPortal: (entryId: string) => void
  notify: (kind: ToastKind, message: string) => void
  onInitialSyncRequested: () => void
}

export function useAccountMenu({
  api,
  data,
  setData,
  commandOpen,
  setAutoSyncError,
  refreshBootstrap,
  openPortal,
  notify,
  onInitialSyncRequested
}: UseAccountMenuOptions) {
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [accountBusy, setAccountBusy] = useState(false)
  const [loginDialogOpen, setLoginDialogOpen] = useState(false)
  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const loginDialogOpenRef = useRef(loginDialogOpen)
  const accountBusyRef = useRef(false)
  const startupSessionCheckAttemptedRef = useRef(false)

  useEffect(() => {
    loginDialogOpenRef.current = loginDialogOpen
  }, [loginDialogOpen])

  const workspaceMode = data?.appInfo.workspace.mode
  const authState = data?.chaoxing.authState
  const userDisconnected = data?.chaoxing.userDisconnected
  const needsCourses = data?.courses.length === 0
  useEffect(() => {
    if (
      startupSessionCheckAttemptedRef.current ||
      workspaceMode !== 'account' ||
      authState !== 'unknown' ||
      userDisconnected ||
      loginDialogOpen ||
      accountBusy
    ) {
      return
    }
    startupSessionCheckAttemptedRef.current = true
    void api.chaoxing
      .check()
      .then((next) => {
        if (accountBusyRef.current || loginDialogOpenRef.current) return
        setData((previous) =>
          previous?.chaoxing.authState === 'unknown' && !previous.chaoxing.userDisconnected
            ? { ...previous, chaoxing: next }
            : previous
        )
        if (next.authState === 'authenticated') {
          setAutoSyncError(null)
          const postLoginMarker = consumePostLoginSyncMarker()
          if (!next.lastSyncAt || needsCourses || postLoginMarker) onInitialSyncRequested()
        }
      })
      .catch(() => undefined)
  }, [
    api,
    accountBusy,
    authState,
    loginDialogOpen,
    needsCourses,
    onInitialSyncRequested,
    setAutoSyncError,
    setData,
    userDisconnected,
    workspaceMode
  ])

  useEffect(() => {
    if (
      workspaceMode !== 'account' ||
      authState !== 'authenticated' ||
      userDisconnected ||
      loginDialogOpen ||
      accountBusy
    ) {
      return
    }
    if (!consumePostLoginSyncMarker()) return
    setAutoSyncError(null)
    onInitialSyncRequested()
  }, [
    accountBusy,
    authState,
    loginDialogOpen,
    onInitialSyncRequested,
    setAutoSyncError,
    userDisconnected,
    workspaceMode
  ])

  useEffect(() => {
    if (!accountMenuOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || hasOpenModal() || commandOpen) return
      event.preventDefault()
      event.stopPropagation()
      setAccountMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [accountMenuOpen, commandOpen])

  const handleOpenChaoxingHome = useCallback((): void => {
    if (accountBusyRef.current) return
    setAccountMenuOpen(false)
    openPortal('entry-home')
  }, [openPortal])

  const handleStartLogin = useCallback((): void => {
    if (accountBusyRef.current) return
    setAccountMenuOpen(false)
    loginDialogOpenRef.current = true
    setLoginDialogOpen(true)
  }, [])

  const handleLoginAuthenticated = useCallback(async (): Promise<void> => {
    if (accountBusyRef.current) return
    accountBusyRef.current = true
    setAccountBusy(true)
    let workspaceRestarting = false
    try {
      const result = await api.chaoxing.completeWebLogin()
      workspaceRestarting = result.workspaceRestarting
      if (!result.accountBound) {
        notify(
          'info',
          result.status.authState === 'authenticated'
            ? '未能确认学习通账号身份，请重试。'
            : result.status.message
        )
        return
      }
      setLoginDialogOpen(false)
      setAutoSyncError(null)
      if (workspaceRestarting) {
        markPostLoginSync()
        notify('success', '学习通登录成功，正在载入你的专属工作区…')
        return
      }
      setData((current) => (current ? { ...current, chaoxing: result.status } : current))
      await refreshBootstrap()
      notify('success', '学习通登录成功，正在同步学习数据…')
      onInitialSyncRequested()
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      if (!workspaceRestarting) {
        accountBusyRef.current = false
        setAccountBusy(false)
      }
    }
  }, [api, notify, onInitialSyncRequested, refreshBootstrap, setAutoSyncError, setData])

  const handleLogout = useCallback(async (): Promise<void> => {
    if (accountBusyRef.current) return
    accountBusyRef.current = true
    setAccountBusy(true)
    let workspaceRestarting = false
    try {
      const result = await api.chaoxing.logout()
      workspaceRestarting = result.workspaceRestarting
      setAccountMenuOpen(false)
      setAutoSyncError(null)
      if (workspaceRestarting) {
        notify('info', '已退出当前学习通账号，正在返回未登录状态以便重新登录…')
        return
      }
      setData((current) => (current ? { ...current, chaoxing: result.status } : current))
      await refreshBootstrap()
      notify('success', '已退出学习通登录')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      if (!workspaceRestarting) {
        accountBusyRef.current = false
        setAccountBusy(false)
      }
    }
  }, [api, notify, refreshBootstrap, setAutoSyncError, setData])

  return {
    accountMenuOpen,
    setAccountMenuOpen,
    accountBusy,
    accountBusyRef,
    loginDialogOpen,
    setLoginDialogOpen,
    loginDialogOpenRef,
    accountMenuRef,
    handleOpenChaoxingHome,
    handleStartLogin,
    handleLogout,
    handleLoginAuthenticated
  }
}
