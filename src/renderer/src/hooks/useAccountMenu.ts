import { useCallback, useEffect, useRef, useState } from 'react'
import type { BootstrapData, ChaoxingCredentialStatus } from '@shared/types'
import { hasOpenModal } from '../components/modal-focus'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'

export interface UseAccountMenuOptions {
  api: Window['studynext']
  data: BootstrapData | null
  setData: React.Dispatch<React.SetStateAction<BootstrapData | null>>
  commandOpen: boolean
  setAutoSyncError: React.Dispatch<React.SetStateAction<string | null>>
  refreshBootstrap: () => Promise<BootstrapData>
  openPortal: (entryId: string) => void
  notify: (kind: ToastKind, message: string) => void
}

export interface UseAccountMenuResult {
  credentialStatus: ChaoxingCredentialStatus | null
  accountMenuOpen: boolean
  setAccountMenuOpen: React.Dispatch<React.SetStateAction<boolean>>
  accountBusy: boolean
  loginDialogOpen: boolean
  setLoginDialogOpen: React.Dispatch<React.SetStateAction<boolean>>
  loginAccountId: string | null
  setLoginAccountId: React.Dispatch<React.SetStateAction<string | null>>
  loginAccountLabel: string | null
  setLoginAccountLabel: React.Dispatch<React.SetStateAction<string | null>>
  quickUsername: string
  setQuickUsername: React.Dispatch<React.SetStateAction<string>>
  quickPassword: string
  setQuickPassword: React.Dispatch<React.SetStateAction<string>>
  showQuickPassword: boolean
  setShowQuickPassword: React.Dispatch<React.SetStateAction<boolean>>
  quickSaving: boolean
  accountMenuRef: React.MutableRefObject<HTMLDivElement | null>
  loginDialogOpenRef: React.MutableRefObject<boolean>
  startupAutoLoginPendingRef: React.MutableRefObject<boolean>
  refreshCredentialStatus: () => Promise<void>
  handleSaveQuickAccount: () => Promise<void>
  handleOpenChaoxingHome: () => Promise<void>
  handleStartLogin: (forceClear?: boolean, accountId?: string | null) => Promise<void>
  handleSwitchAccount: (accountId: string) => Promise<void>
  handleLoginAuthenticated: () => Promise<void>
}

export function useAccountMenu({
  api,
  data,
  setData,
  commandOpen,
  setAutoSyncError,
  refreshBootstrap,
  openPortal,
  notify
}: UseAccountMenuOptions): UseAccountMenuResult {
  const [credentialStatus, setCredentialStatus] = useState<ChaoxingCredentialStatus | null>(null)
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const [accountBusy, setAccountBusy] = useState(false)
  const [loginDialogOpen, setLoginDialogOpen] = useState(false)
  const [loginAccountId, setLoginAccountId] = useState<string | null>(null)
  const [loginAccountLabel, setLoginAccountLabel] = useState<string | null>(null)
  const [quickUsername, setQuickUsername] = useState('')
  const [quickPassword, setQuickPassword] = useState('')
  const [showQuickPassword, setShowQuickPassword] = useState(false)
  const [quickSaving, setQuickSaving] = useState(false)

  const accountMenuRef = useRef<HTMLDivElement | null>(null)
  const loginDialogOpenRef = useRef(loginDialogOpen)
  const accountCheckRequestedRef = useRef(false)
  const startupAutoLoginAttemptedRef = useRef(false)
  const startupAutoLoginPendingRef = useRef(false)

  useEffect(() => {
    loginDialogOpenRef.current = loginDialogOpen
  }, [loginDialogOpen])

  const refreshCredentialStatus = useCallback(async (): Promise<void> => {
    try {
      setCredentialStatus(await api.chaoxing.credentialsStatus())
    } catch {
      // The account card is optional; a read failure must not block the app.
    }
  }, [api])

  useEffect(() => {
    void refreshCredentialStatus()
  }, [refreshCredentialStatus])

  useEffect(() => {
    if (startupAutoLoginAttemptedRef.current) return
    if (!data || !credentialStatus?.saved) return
    if (data.chaoxing.userDisconnected) return
    if (data.chaoxing.authState !== 'logged_out' && data.chaoxing.authState !== 'expired') return
    if (loginDialogOpen || accountBusy) return
    startupAutoLoginAttemptedRef.current = true
    startupAutoLoginPendingRef.current = true
    let alive = true
    void (async () => {
      try {
        const result = await api.chaoxing.autoLogin(undefined, undefined, true)
        if (!alive || !result.ok) return
        const next = await api.chaoxing.check()
        if (alive) {
          setAutoSyncError(null)
          setData((previous) => (previous ? { ...previous, chaoxing: next } : previous))
        }
      } catch {
        // A saved account can still be used from the account menu if silent login fails.
      } finally {
        startupAutoLoginPendingRef.current = false
      }
    })()
    return () => {
      alive = false
    }
  }, [api, accountBusy, credentialStatus?.saved, data, loginDialogOpen, setAutoSyncError, setData])

  useEffect(() => {
    if (!accountMenuOpen) {
      setQuickUsername('')
      setQuickPassword('')
      setShowQuickPassword(false)
    }
  }, [accountMenuOpen])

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

  useEffect(() => {
    if (
      !data ||
      data.chaoxing.authState !== 'authenticated' ||
      data.chaoxing.studentId ||
      accountCheckRequestedRef.current
    ) {
      return
    }
    accountCheckRequestedRef.current = true
    let alive = true
    void api.chaoxing
      .check()
      .then((next) => {
        if (alive) setData((previous) => (previous ? { ...previous, chaoxing: next } : previous))
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [api, data, setData])

  const handleSaveQuickAccount = useCallback(async (): Promise<void> => {
    if (quickSaving) return
    if (!quickUsername.trim() || !quickPassword) {
      notify('error', '请输入学习通账号和密码')
      return
    }
    setQuickSaving(true)
    try {
      const trimmedUser = quickUsername.trim()
      const status = await api.chaoxing.saveCredentials({
        username: trimmedUser,
        password: quickPassword
      })
      setCredentialStatus(status)
      setQuickUsername('')
      setQuickPassword('')
      const saved = status.accounts.find(
        (account) => account.username.toLowerCase() === trimmedUser.toLowerCase()
      )
      if (saved) {
        setLoginAccountId(saved.id)
        setLoginAccountLabel(saved.displayName || saved.username)
        setAccountMenuOpen(false)
        setLoginDialogOpen(true)
      }
      notify('success', '账号已保存，正在尝试自动登录')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setQuickSaving(false)
    }
  }, [api, notify, quickPassword, quickSaving, quickUsername])

  const handleOpenChaoxingHome = useCallback(async (): Promise<void> => {
    if (accountBusy) return
    setAccountBusy(true)
    setAccountMenuOpen(false)
    try {
      openPortal('entry-home')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setAccountBusy(false)
    }
  }, [accountBusy, notify, openPortal])

  const handleStartLogin = useCallback(
    async (forceClear = false, accountId: string | null = null): Promise<void> => {
      if (accountBusy) return
      setAccountBusy(true)
      try {
        if (forceClear) await api.portal.clearSession()
        const account = accountId
          ? (credentialStatus?.accounts.find((item) => item.id === accountId) ?? null)
          : null
        setLoginAccountId(account?.id ?? null)
        setLoginAccountLabel(account ? account.displayName || account.username : null)
        setAccountMenuOpen(false)
        setLoginDialogOpen(true)
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setAccountBusy(false)
      }
    },
    [accountBusy, api, credentialStatus, notify]
  )

  const handleSwitchAccount = useCallback(
    async (accountId: string): Promise<void> => {
      if (accountBusy) return
      if (accountId === credentialStatus?.activeAccountId) return
      setAccountBusy(true)
      try {
        const status = await api.chaoxing.switchAccount(accountId)
        setAccountMenuOpen(false)
        setCredentialStatus(status)
        notify('info', '正在切换到目标学习通账号，应用即将重启以载入独立工作区…')
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setAccountBusy(false)
      }
    },
    [accountBusy, api, credentialStatus?.activeAccountId, notify]
  )

  const handleLoginAuthenticated = useCallback(async (): Promise<void> => {
    setLoginDialogOpen(false)
    setLoginAccountId(null)
    setLoginAccountLabel(null)
    setAutoSyncError(null)
    try {
      const status = await api.chaoxing.check()
      setData((current) => (current ? { ...current, chaoxing: status } : current))
      await refreshBootstrap()
      notify('success', '学习通登录成功，账号信息已刷新。')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }, [api, notify, refreshBootstrap, setAutoSyncError, setData])

  return {
    credentialStatus,
    accountMenuOpen,
    setAccountMenuOpen,
    accountBusy,
    loginDialogOpen,
    setLoginDialogOpen,
    loginAccountId,
    setLoginAccountId,
    loginAccountLabel,
    setLoginAccountLabel,
    quickUsername,
    setQuickUsername,
    quickPassword,
    setQuickPassword,
    showQuickPassword,
    setShowQuickPassword,
    quickSaving,
    accountMenuRef,
    loginDialogOpenRef,
    startupAutoLoginPendingRef,
    refreshCredentialStatus,
    handleSaveQuickAccount,
    handleOpenChaoxingHome,
    handleStartLogin,
    handleSwitchAccount,
    handleLoginAuthenticated
  }
}
