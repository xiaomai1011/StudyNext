import { useCallback, useEffect, useRef, useState } from 'react'
import type { JwxtRedactedSkeletonReport } from '@shared/jwxt-contract'
import type * as connector from '@shared/platform-connector'
import type { PlatformSyncChannelState } from '@shared/platform-sync'
import type { BootstrapData } from '@shared/types'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'
type Id = connector.ExternalConnectorId
type Snapshot = connector.ExternalConnectorSnapshot
type Progress = connector.ExternalConnectorProgressEvent
type ConfigInput = connector.ExternalConnectorConfigInput
type ConnectorsApi = NonNullable<Window['studynext']['connectors']>
function isExternalTopbarEligible(item: Snapshot): boolean {
  return item.authState === 'authenticated' || (item.id === 'ics_subscription' && item.configured)
}
export interface UseExternalConnectorsOptions {
  api: Window['studynext']
  refreshBootstrap: () => Promise<BootstrapData>
  notify: (kind: ToastKind, message: string) => void
}
export interface ExternalConnectorsActions {
  snapshots: Snapshot[]
  loading: boolean
  syncingIds: Id[]
  cancellingIds: Id[]
  busyIds: Id[]
  progressById: Partial<Record<Id, Progress>>
  skeletonReport: JwxtRedactedSkeletonReport | null
  skeletonModalOpen: boolean
  setSkeletonModalOpen: (open: boolean) => void
  skeletonLoading: boolean
  skeletonError: string | null
  handleConfigure: (id: Id, input: ConfigInput) => Promise<void>
  handleOpenLogin: (id: Id) => Promise<void>
  handleCheck: (id: Id) => Promise<void>
  handleSync: (id: Id) => Promise<void>
  handleCancel: (id: Id) => Promise<void>
  handleLogout: (id: Id, options: { clearLocalData: boolean }) => Promise<void>
  handleExportSkeleton: (id: Id) => Promise<void>
  handleCopySkeletonIssue: () => Promise<void>
}
export interface UseExternalConnectorsResult extends ExternalConnectorsActions {
  syncChannels: PlatformSyncChannelState<Id>[]
  eligibleLabels: string[]
  syncEligible: () => void
  cancelAll: () => void
}
export function useExternalConnectors({
  api,
  refreshBootstrap,
  notify
}: UseExternalConnectorsOptions): UseExternalConnectorsResult {
  const [snapshots, setSnapshots] = useState<Snapshot[]>([])
  const [loading, setLoading] = useState(true)
  const [cancellingIds, setCancellingIds] = useState<Id[]>([])
  const [busyIds, setBusyIds] = useState<Id[]>([])
  const [progressById, setProgressById] = useState<Partial<Record<Id, Progress>>>({})
  const [skeletonModalOpen, setSkeletonModalOpen] = useState(false)
  const [skeletonReport, setSkeletonReport] = useState<JwxtRedactedSkeletonReport | null>(null)
  const [skeletonLoading, setSkeletonLoading] = useState(false)
  const [skeletonError, setSkeletonError] = useState<string | null>(null)
  const notifyRef = useRef(notify)
  notifyRef.current = notify
  const refreshBootstrapRef = useRef(refreshBootstrap)
  refreshBootstrapRef.current = refreshBootstrap
  const snapshotsRef = useRef<Snapshot[]>([])
  snapshotsRef.current = snapshots
  const applySnapshot = useCallback((snapshot: Snapshot): void => {
    setSnapshots((current) =>
      current.some((item) => item.id === snapshot.id)
        ? current.map((item) => (item.id === snapshot.id ? snapshot : item))
        : [...current, snapshot]
    )
  }, [])
  useEffect(() => {
    const connectors = api.connectors
    if (!connectors) {
      setLoading(false)
      return
    }
    let alive = true
    void connectors
      .list()
      .then((list) => {
        if (!alive) return
        snapshotsRef.current = list
        setSnapshots(list)
      })
      .catch(() => undefined)
      .finally(() => alive && setLoading(false))
    const offProgress = connectors.onProgress?.((event) => {
      setProgressById((current) => ({ ...current, [event.id]: event }))
      if (event.status) applySnapshot(event.status)
    })
    const offUpdated = connectors.onUpdated?.((list) => {
      snapshotsRef.current = list
      setSnapshots(list)
      if (!list.some((item) => item.syncState === 'syncing')) {
        setProgressById({})
        void refreshBootstrapRef.current().catch(() => undefined)
      }
    })
    return () => {
      alive = false
      offProgress?.()
      offUpdated?.()
    }
  }, [api, applySnapshot])
  const runBusy = useCallback(
    async (id: Id, run: (connectors: ConnectorsApi) => Promise<unknown>): Promise<void> => {
      const connectors = api.connectors
      if (!connectors) return
      setBusyIds((current) => (current.includes(id) ? current : [...current, id]))
      try {
        await run(connectors)
      } catch (error) {
        notifyRef.current('error', errorMessage(error))
      } finally {
        setBusyIds((current) => current.filter((item) => item !== id))
      }
    },
    [api]
  )
  const handleConfigure = useCallback(
    (id: Id, input: ConfigInput): Promise<void> =>
      runBusy(id, async (connectors) => {
        const snapshot = await connectors.configure(id, input)
        applySnapshot(snapshot)
        if (snapshot.authState === 'expired' || snapshot.syncState === 'failure')
          notifyRef.current('error', snapshot.message || '配置已保存，但验证或首次同步失败')
        else if (snapshot.configured)
          notifyRef.current('success', snapshot.message || '已保存扩展平台配置')
        else notifyRef.current('success', '已清空扩展平台配置')
      }),
    [applySnapshot, runBusy]
  )
  const handleOpenLogin = useCallback(
    (id: Id): Promise<void> => runBusy(id, (connectors) => connectors.openLogin(id)),
    [runBusy]
  )
  const handleCheck = useCallback(
    (id: Id): Promise<void> =>
      runBusy(id, async (connectors) => {
        const snapshot = await connectors.check(id)
        applySnapshot(snapshot)
        const ok = snapshot.authState === 'authenticated'
        notifyRef.current(ok ? 'success' : 'info', snapshot.message || '会话已检查')
      }),
    [applySnapshot, runBusy]
  )
  const handleSync = useCallback(
    (id: Id): Promise<void> =>
      runBusy(id, async (connectors) => {
        const snapshot = await connectors.sync(id)
        applySnapshot(snapshot)
        const ok = snapshot.syncState === 'success'
        const partial = snapshot.syncState === 'partial' || snapshot.message.includes('取消')
        notifyRef.current(
          ok ? 'success' : partial ? 'info' : 'error',
          snapshot.message || '同步结束'
        )
      }),
    [applySnapshot, runBusy]
  )
  const handleCancel = useCallback(
    async (id: Id): Promise<void> => {
      const connectors = api.connectors
      if (!connectors) return
      setCancellingIds((current) => (current.includes(id) ? current : [...current, id]))
      try {
        applySnapshot(await connectors.cancel(id))
      } catch (error) {
        notifyRef.current('error', errorMessage(error))
      } finally {
        setCancellingIds((current) => current.filter((item) => item !== id))
      }
    },
    [api, applySnapshot]
  )
  const handleLogout = useCallback(
    (id: Id, options: { clearLocalData: boolean }): Promise<void> =>
      runBusy(id, async (connectors) => {
        const snapshot = await connectors.logout(id, options)
        applySnapshot(snapshot)
        notifyRef.current('success', snapshot.message || '已退出扩展平台')
      }),
    [applySnapshot, runBusy]
  )
  const handleExportSkeleton = useCallback(
    async (id: Id): Promise<void> => {
      setSkeletonModalOpen(true)
      setSkeletonLoading(true)
      setSkeletonError(null)
      try {
        const report = await api.connectors?.exportSkeleton(id)
        setSkeletonReport(report ?? null)
        if (!report) setSkeletonError('当前版本不支持导出脱敏 DOM 骨架')
      } catch (error) {
        setSkeletonReport(null)
        setSkeletonError(errorMessage(error))
      } finally {
        setSkeletonLoading(false)
      }
    },
    [api]
  )
  const handleCopySkeletonIssue = useCallback(async (): Promise<void> => {
    const markdown = skeletonReport?.issueMarkdown
    if (!markdown) return void notifyRef.current('info', '请先采集脱敏 DOM 骨架后再复制 Issue 模板')
    try {
      await navigator.clipboard.writeText(markdown)
      notifyRef.current('success', '已复制脱敏 GitHub Issue 反馈模板')
    } catch (error) {
      notifyRef.current('error', `复制失败，可改用「保存 JSON」手动提交：${errorMessage(error)}`)
    }
  }, [skeletonReport])
  const syncEligible = useCallback((): void => {
    const connectors = api.connectors
    if (!connectors) return
    for (const item of snapshotsRef.current) {
      if (!isExternalTopbarEligible(item)) continue
      if (item.syncState === 'syncing') continue
      void connectors
        .sync(item.id)
        .then(applySnapshot)
        .catch(() => undefined)
    }
  }, [api, applySnapshot])
  const cancelAll = useCallback((): void => {
    const connectors = api.connectors
    if (!connectors) return
    for (const item of snapshotsRef.current.filter((entry) => entry.syncState === 'syncing'))
      void connectors
        .cancel(item.id)
        .then(applySnapshot)
        .catch(() => undefined)
  }, [api, applySnapshot])
  const syncingIds = snapshots.filter((item) => item.syncState === 'syncing').map((item) => item.id)
  const eligibleLabels = snapshots
    .filter(isExternalTopbarEligible)
    .map((item) => item.label || item.manifest.label)
  const syncChannels: PlatformSyncChannelState<Id>[] = snapshots.map((snapshot) => {
    const label = snapshot.label || snapshot.manifest.label
    const progress = progressById[snapshot.id]
    return {
      id: snapshot.id,
      label,
      syncing: snapshot.syncState === 'syncing',
      cancelling: cancellingIds.includes(snapshot.id),
      progress: {
        message: progress?.message || snapshot.message || `正在同步${label}数据…`,
        current: progress?.current ?? 0,
        total: progress?.total ?? 0
      }
    }
  })
  return {
    snapshots,
    loading,
    syncingIds,
    cancellingIds,
    busyIds,
    progressById,
    skeletonReport,
    skeletonModalOpen,
    setSkeletonModalOpen,
    skeletonLoading,
    skeletonError,
    handleConfigure,
    handleOpenLogin,
    handleCheck,
    handleSync,
    handleCancel,
    handleLogout,
    handleExportSkeleton,
    handleCopySkeletonIssue,
    syncChannels,
    eligibleLabels,
    syncEligible,
    cancelAll
  }
}
