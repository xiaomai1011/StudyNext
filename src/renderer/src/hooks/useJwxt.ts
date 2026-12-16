import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  BootstrapData,
  JwxtCourseLink,
  JwxtModuleName,
  JwxtModuleState,
  JwxtOpenLoginOptions,
  JwxtSnapshot,
  JwxtStatus
} from '@shared/types'
import type {
  JwxtCaptureKind,
  JwxtPagePreview,
  JwxtRedactedSkeletonReport,
  JwxtSyncProgress,
  JwxtUntrustedDomain
} from '@shared/jwxt-contract'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'

export interface UseJwxtOptions {
  api: Window['studynext']
  refreshBootstrap: () => Promise<BootstrapData>
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  notify: (kind: ToastKind, message: string) => void
  /** 每次主进程推送教务快照时回调：用于就地更新 bootstrap 中的 `jwxt` 切片。 */
  onJwxtSnapshot: (snapshot: JwxtSnapshot) => void
  /** 每次主进程推送进度事件时回调：用于就地更新 bootstrap 中的 `jwxt.status`（含登录落地检测）。 */
  onJwxtStatus?: (status: JwxtStatus) => void
}

export interface UseJwxtResult {
  syncing: boolean
  cancelling: boolean
  /** 任一教务操作在途（配置 / 检查 / 同步 / 抓取 / 信任域名 / 课程匹配 / 退出）。 */
  busy: boolean
  liveModuleStates: Partial<Record<JwxtModuleName, JwxtModuleState>>
  untrustedDomain: JwxtUntrustedDomain | null
  setUntrustedDomain: (value: JwxtUntrustedDomain | null) => void
  captureModalOpen: boolean
  setCaptureModalOpen: (open: boolean) => void
  captureKind: JwxtCaptureKind
  capturePreview: JwxtPagePreview | null
  captureLoading: boolean
  captureCommitting: boolean
  captureError: string | null
  logoutOpen: boolean
  setLogoutOpen: (open: boolean) => void
  /** 脱敏 DOM 骨架审计弹窗：打开即采集，报告内不含任何学号 / 姓名 / 真实数据。 */
  skeletonModalOpen: boolean
  setSkeletonModalOpen: (open: boolean) => void
  skeletonReport: JwxtRedactedSkeletonReport | null
  skeletonLoading: boolean
  skeletonSaving: boolean
  skeletonError: string | null
  handleConfigure: (baseUrl: string, loginEntryUrl?: string) => Promise<void>
  handleOpenLogin: (options?: JwxtOpenLoginOptions) => Promise<void>
  handleCheck: () => Promise<void>
  handleSync: () => Promise<void>
  handleCancel: () => Promise<void>
  handleOpenCapture: (kind?: JwxtCaptureKind) => void
  handleRunCapturePreview: (kind: JwxtCaptureKind) => Promise<void>
  handleConfirmCapture: () => Promise<void>
  handleTrustDomain: (hostname: string) => Promise<void>
  handleRemoveTrustedDomain: (hostname: string) => Promise<void>
  handleSetCourseLink: (
    jwxtCourseKey: string,
    targetCourseId: string | null,
    matchMode: JwxtCourseLink['matchMode']
  ) => Promise<void>
  handleLogout: (options: { clearLocalData: boolean }) => Promise<void>
  handleToggleHideGrades: (hidden: boolean) => void
  handleOpenSkeleton: () => void
  handleRunSkeletonCapture: () => Promise<void>
  handleSaveSkeletonFile: (format: 'json' | 'markdown') => Promise<void>
  handleCopySkeletonIssue: () => Promise<void>
}

/**
 * 教务系统（JWXT）只读连接器的渲染进程状态机。
 *
 * - 订阅主进程推送（同步进度 / 数据更新 / 未信任域名），全部使用可选链保护，
 *   最小测试 mock 或旧版 preload 缺少 `api.jwxt` 时不会抛错。
 * - 任何写入成功之后都会 `refreshBootstrap()`，让合并后的课程、考试、通知与设置
 *   立刻在整个应用内生效。
 */
export function useJwxt({
  api,
  refreshBootstrap,
  updateSettings,
  notify,
  onJwxtSnapshot,
  onJwxtStatus
}: UseJwxtOptions): UseJwxtResult {
  const [syncing, setSyncing] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [opBusy, setOpBusy] = useState(false)
  const [liveModuleStates, setLiveModuleStates] = useState<
    Partial<Record<JwxtModuleName, JwxtModuleState>>
  >({})
  const [untrustedDomain, setUntrustedDomain] = useState<JwxtUntrustedDomain | null>(null)
  const [captureModalOpen, setCaptureModalOpen] = useState(false)
  const [captureKind, setCaptureKind] = useState<JwxtCaptureKind>('auto')
  const [capturePreview, setCapturePreview] = useState<JwxtPagePreview | null>(null)
  const [captureLoading, setCaptureLoading] = useState(false)
  const [captureCommitting, setCaptureCommitting] = useState(false)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [skeletonModalOpen, setSkeletonModalOpen] = useState(false)
  const [skeletonReport, setSkeletonReport] = useState<JwxtRedactedSkeletonReport | null>(null)
  const [skeletonLoading, setSkeletonLoading] = useState(false)
  const [skeletonSaving, setSkeletonSaving] = useState(false)
  const [skeletonError, setSkeletonError] = useState<string | null>(null)

  const onJwxtSnapshotRef = useRef(onJwxtSnapshot)
  onJwxtSnapshotRef.current = onJwxtSnapshot
  const onJwxtStatusRef = useRef(onJwxtStatus)
  onJwxtStatusRef.current = onJwxtStatus
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  /** 上一次「登录成功自动同步」提示的去重键：重启应用或显式重新登录时不再吞掉提示。 */
  const lastLoginToastKeyRef = useRef<string | null>(null)
  const refreshBootstrapRef = useRef(refreshBootstrap)
  refreshBootstrapRef.current = refreshBootstrap

  const applySnapshot = useCallback((snapshot: JwxtSnapshot): void => {
    onJwxtSnapshotRef.current(snapshot)
  }, [])

  const refresh = useCallback(async (): Promise<void> => {
    await refreshBootstrapRef.current()
  }, [])

  useEffect(() => {
    const jwxt = api.jwxt
    if (!jwxt) return
    const offProgress = jwxt.onSyncProgress?.((event: JwxtSyncProgress) => {
      const status = event.status
      if (status) {
        // 无 module 的进度事件也要落地：自动登录检测（handleLoginDetected）只推送 status。
        onJwxtStatusRef.current?.(status)
        if (
          !event.module &&
          status.authState === 'authenticated' &&
          typeof status.message === 'string' &&
          status.message.includes('已检测到教务系统登录成功')
        ) {
          const toastKey = `${status.checkedAt ?? ''}|${status.message}`
          if (lastLoginToastKeyRef.current !== toastKey) {
            lastLoginToastKeyRef.current = toastKey
            notifyRef.current('success', status.message)
          }
        }
      }
      const moduleName = event.module
      const moduleState = event.moduleState
      if (!moduleName || !moduleState) return
      setLiveModuleStates((current) => ({ ...current, [moduleName]: moduleState }))
    })
    const offData = jwxt.onDataUpdated?.((snapshot: JwxtSnapshot) => {
      applySnapshot(snapshot)
      void refresh().catch(() => undefined)
    })
    const offUntrusted = jwxt.onUntrustedDomain?.((event: JwxtUntrustedDomain) => {
      setUntrustedDomain(event)
    })
    return () => {
      offProgress?.()
      offData?.()
      offUntrusted?.()
    }
  }, [api, applySnapshot, refresh])

  const handleConfigure = useCallback(
    async (baseUrl: string, loginEntryUrl?: string): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setOpBusy(true)
      try {
        const snapshot =
          loginEntryUrl === undefined
            ? await jwxt.configure(baseUrl)
            : await jwxt.configure(baseUrl, loginEntryUrl)
        applySnapshot(snapshot)
        await refresh()
        notify('success', baseUrl.trim() ? '已保存教务系统配置' : '已清空教务系统地址')
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setOpBusy(false)
      }
    },
    [api, applySnapshot, notify, refresh]
  )

  const handleOpenLogin = useCallback(
    async (options?: JwxtOpenLoginOptions): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      try {
        if (options === undefined) {
          await jwxt.openLogin()
        } else {
          await jwxt.openLogin(options)
        }
      } catch (error) {
        notify('error', errorMessage(error))
      }
    },
    [api, notify]
  )

  const handleCheck = useCallback(async (): Promise<void> => {
    const jwxt = api.jwxt
    if (!jwxt) return
    setOpBusy(true)
    try {
      const status = await jwxt.check()
      await refresh()
      notify(
        status.authState === 'authenticated' ? 'success' : 'info',
        status.message || (status.authState === 'authenticated' ? '教务会话有效' : '教务会话未登录')
      )
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setOpBusy(false)
    }
  }, [api, notify, refresh])

  const handleSync = useCallback(async (): Promise<void> => {
    const jwxt = api.jwxt
    if (!jwxt) return
    setSyncing(true)
    setCancelling(false)
    setLiveModuleStates({})
    try {
      const snapshot = await jwxt.sync()
      applySnapshot(snapshot)
      await refresh()
      const outcome = snapshot.status.lastOutcome
      if (outcome === 'success') {
        notify('success', '教务数据已同步')
      } else if (outcome === 'partial') {
        notify('info', '部分教务模块读取失败，已保留旧缓存')
      } else if (outcome === 'cancelled') {
        notify('info', '已取消教务同步')
      } else {
        notify('error', snapshot.status.warnings[0] ?? snapshot.status.message)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSyncing(false)
      setCancelling(false)
    }
  }, [api, applySnapshot, notify, refresh])

  const handleCancel = useCallback(async (): Promise<void> => {
    const jwxt = api.jwxt
    if (!jwxt) return
    setCancelling(true)
    try {
      await jwxt.cancel()
    } catch (error) {
      notify('error', errorMessage(error))
      setCancelling(false)
    }
  }, [api, notify])

  const handleRunCapturePreview = useCallback(
    async (kind: JwxtCaptureKind): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setCaptureKind(kind)
      setCaptureLoading(true)
      setCaptureError(null)
      try {
        const preview = await jwxt.capturePage(kind, false)
        setCapturePreview(preview)
      } catch (error) {
        setCapturePreview(null)
        setCaptureError(errorMessage(error))
      } finally {
        setCaptureLoading(false)
      }
    },
    [api]
  )

  const handleOpenCapture = useCallback(
    (kind?: JwxtCaptureKind): void => {
      const next: JwxtCaptureKind = kind ?? 'auto'
      setCaptureKind(next)
      setCapturePreview(null)
      setCaptureError(null)
      setCaptureModalOpen(true)
      void handleRunCapturePreview(next)
    },
    [handleRunCapturePreview]
  )

  const handleConfirmCapture = useCallback(async (): Promise<void> => {
    const jwxt = api.jwxt
    if (!jwxt) return
    setCaptureCommitting(true)
    try {
      await jwxt.capturePage(captureKind, true)
      await refresh()
      setCaptureModalOpen(false)
      setCapturePreview(null)
      setCaptureError(null)
      notify('success', '已导入当前页面教务数据')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setCaptureCommitting(false)
    }
  }, [api, captureKind, notify, refresh])

  const handleRunSkeletonCapture = useCallback(async (): Promise<void> => {
    setSkeletonLoading(true)
    setSkeletonError(null)
    try {
      const report = await api.jwxt?.exportSkeleton()
      if (!report) {
        setSkeletonReport(null)
        setSkeletonError('当前版本不支持导出脱敏 DOM 骨架')
        return
      }
      setSkeletonReport(report)
    } catch (error) {
      setSkeletonReport(null)
      setSkeletonError(errorMessage(error))
    } finally {
      setSkeletonLoading(false)
    }
  }, [api])

  const handleOpenSkeleton = useCallback((): void => {
    setSkeletonModalOpen(true)
    void handleRunSkeletonCapture()
  }, [handleRunSkeletonCapture])

  const handleSaveSkeletonFile = useCallback(
    async (format: 'json' | 'markdown'): Promise<void> => {
      setSkeletonSaving(true)
      try {
        const result = await api.jwxt?.saveSkeletonFile(format)
        if (!result) {
          setSkeletonError('当前版本不支持保存脱敏 DOM 骨架')
          return
        }
        if (result.saved) {
          notify('success', `已保存脱敏骨架文件${result.filePath ? `：${result.filePath}` : ''}`)
        } else {
          notify('info', '已取消保存脱敏骨架文件')
        }
      } catch (error) {
        setSkeletonError(errorMessage(error))
        notify('error', errorMessage(error))
      } finally {
        setSkeletonSaving(false)
      }
    },
    [api, notify]
  )

  const handleCopySkeletonIssue = useCallback(async (): Promise<void> => {
    const markdown = skeletonReport?.issueMarkdown
    if (!markdown) {
      notify('info', '请先采集脱敏 DOM 骨架后再复制 Issue 模板')
      return
    }
    try {
      await navigator.clipboard.writeText(markdown)
      notify('success', '已复制脱敏 GitHub Issue 反馈模板')
    } catch (error) {
      notify('error', `复制失败，可改用「保存 JSON」手动提交：${errorMessage(error)}`)
    }
  }, [notify, skeletonReport])

  const handleTrustDomain = useCallback(
    async (hostname: string): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setOpBusy(true)
      try {
        const result = await jwxt.trustDomain(hostname)
        applySnapshot(result.snapshot)
        await refresh()
        setUntrustedDomain(null)
        notify('success', `已信任域名 ${hostname}，正在继续打开`)
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setOpBusy(false)
      }
    },
    [api, applySnapshot, notify, refresh]
  )

  const handleRemoveTrustedDomain = useCallback(
    async (hostname: string): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setOpBusy(true)
      try {
        const result = await jwxt.removeTrustedDomain(hostname)
        applySnapshot(result.snapshot)
        await refresh()
        notify('info', `已移除信任域名 ${hostname}`)
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setOpBusy(false)
      }
    },
    [api, applySnapshot, notify, refresh]
  )

  const handleSetCourseLink = useCallback(
    async (
      jwxtCourseKey: string,
      targetCourseId: string | null,
      matchMode: JwxtCourseLink['matchMode']
    ): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setOpBusy(true)
      try {
        const snapshot = await jwxt.setCourseLink(jwxtCourseKey, targetCourseId, matchMode)
        applySnapshot(snapshot)
        await refresh()
        notify('success', '已更新课程匹配关系')
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setOpBusy(false)
      }
    },
    [api, applySnapshot, notify, refresh]
  )

  const handleLogout = useCallback(
    async (options: { clearLocalData: boolean }): Promise<void> => {
      const jwxt = api.jwxt
      if (!jwxt) return
      setOpBusy(true)
      try {
        const snapshot = await jwxt.logout(options)
        applySnapshot(snapshot)
        await refresh()
        setLogoutOpen(false)
        notify('success', '已退出教务系统')
      } catch (error) {
        notify('error', errorMessage(error))
      } finally {
        setOpBusy(false)
      }
    },
    [api, applySnapshot, notify, refresh]
  )

  const handleToggleHideGrades = useCallback(
    (hidden: boolean): void => {
      void updateSettings({ jwxtHideGrades: hidden }).catch((error: unknown) =>
        notify('error', errorMessage(error))
      )
    },
    [notify, updateSettings]
  )

  const busy =
    syncing ||
    cancelling ||
    opBusy ||
    captureLoading ||
    captureCommitting ||
    skeletonLoading ||
    skeletonSaving

  return {
    syncing,
    cancelling,
    busy,
    liveModuleStates,
    untrustedDomain,
    setUntrustedDomain,
    captureModalOpen,
    setCaptureModalOpen,
    captureKind,
    capturePreview,
    captureLoading,
    captureCommitting,
    captureError,
    logoutOpen,
    setLogoutOpen,
    handleConfigure,
    handleOpenLogin,
    handleCheck,
    handleSync,
    handleCancel,
    handleOpenCapture,
    handleRunCapturePreview,
    handleConfirmCapture,
    handleTrustDomain,
    handleRemoveTrustedDomain,
    handleSetCourseLink,
    handleLogout,
    handleToggleHideGrades,
    skeletonModalOpen,
    setSkeletonModalOpen,
    skeletonReport,
    skeletonLoading,
    skeletonSaving,
    skeletonError,
    handleOpenSkeleton,
    handleRunSkeletonCapture,
    handleSaveSkeletonFile,
    handleCopySkeletonIssue
  }
}
