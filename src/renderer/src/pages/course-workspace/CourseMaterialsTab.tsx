import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react'
import {
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  NotebookPen,
  RotateCcw,
  Search,
  X
} from 'lucide-react'
import type { BatchRetryResult, Material, PortalDownload } from '@shared/types'
import {
  canDownloadMaterial,
  chunkBatchRetryDownloadIds,
  downloadInlineText,
  downloadStateLabel,
  filterCourseMaterials,
  filterMaterialsInFolder,
  formatDownloadBytes,
  listMaterialFolders,
  materialFolderOpenUrl,
  materialPreviewKind,
  materialTarget,
  materialTypeLabel,
  mergeBatchRetryResults,
  normalizeMaterialFolderPath,
  planBatchMaterialDownload,
  resolveMaterialDownloadState,
  summarizeBatchTransferSession,
  summarizeCourseDownloads,
  type BatchDispatchFailure,
  type BatchTrackedItem,
  type MaterialDownloadState
} from '@shared/materials'
import { errorMessage, formatOptionalDateTime } from '../../lib/format'
import { normalizePortalTargetUrl } from '@shared/portal-url'
import { DownloadQueue } from '../../components/DownloadQueue'
import { Button, EmptyState } from '../../ui/primitives'
import type {
  BatchSessionState,
  CourseDownloadsSheetProps,
  CourseMaterialsController,
  CourseMaterialsTabProps,
  UseCourseMaterialsControllerInput
} from './types'

const MATERIAL_EXTENSION_PATTERN = /\.([a-z0-9]{1,6})$/i

/** Lower-cased file extension used only for the Finder-style file-type badge. */
function materialFileExtension(name: string): string {
  return MATERIAL_EXTENSION_PATTERN.exec(name.trim())?.[1]?.toLowerCase() ?? ''
}

export function useCourseMaterialsController({
  readOnly = false,
  course,
  materials,
  downloads,
  localFiles,
  notify,
  onRecordDownload,
  onDownloadMaterial,
  onLocateMaterial
}: UseCourseMaterialsControllerInput): CourseMaterialsController {
  const [query, setQuery] = useState('')
  const [folderPath, setFolderPath] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | 'file' | 'folder' | 'link'>('all')
  const [downloadFilter, setDownloadFilter] = useState<'all' | 'downloaded' | 'undownloaded'>('all')
  const [selectMode, setSelectMode] = useState(false)
  const [selectedMaterialIds, setSelectedMaterialIds] = useState<Set<string>>(() => new Set())
  const [batchDownloading, setBatchDownloading] = useState(false)
  const [batchSession, setBatchSession] = useState<BatchSessionState | null>(null)
  const [focusedMaterialId, setFocusedMaterialId] = useState<string | null>(null)
  const materialFocusTimerRef = useRef<number | null>(null)

  const courseId = course?.id ?? null
  const batchIdRef = useRef(0)
  const batchInFlightRef = useRef(false)
  const materialsCourseRef = useRef(courseId)
  useLayoutEffect(() => {
    materialsCourseRef.current = courseId
    batchInFlightRef.current = false
    setBatchDownloading(false)
    setBatchSession(null)
    return () => {
      batchIdRef.current += 1
    }
  }, [courseId])
  const beginBatch = (owner: string): (() => boolean) => {
    const id = ++batchIdRef.current
    batchInFlightRef.current = true
    setBatchDownloading(true)
    return () => id === batchIdRef.current && owner === materialsCourseRef.current
  }
  const finishBatch = (isCurrent: () => boolean): void => {
    if (!isCurrent()) return
    batchInFlightRef.current = false
    setBatchDownloading(false)
  }

  useEffect(() => {
    setQuery('')
    setFolderPath('')
    setKindFilter('all')
    setDownloadFilter('all')
    setSelectMode(false)
    setSelectedMaterialIds(new Set())
  }, [courseId])

  useEffect(() => {
    return () => {
      if (materialFocusTimerRef.current !== null) {
        window.clearTimeout(materialFocusTimerRef.current)
        materialFocusTimerRef.current = null
      }
    }
  }, [])

  const allCourseMaterials = useMemo(() => {
    if (!course) return []
    return filterCourseMaterials(materials, course.id)
  }, [course, materials])

  const courseHasFolders = useMemo(
    () => allCourseMaterials.some((item) => Boolean(item.folderPath?.trim())),
    [allCourseMaterials]
  )

  const materialSubFolders = useMemo(
    () => (courseHasFolders ? listMaterialFolders(allCourseMaterials, folderPath) : []),
    [allCourseMaterials, courseHasFolders, folderPath]
  )

  const materialKindCounts = useMemo(() => {
    let file = 0
    let folder = 0
    let link = 0
    for (const item of allCourseMaterials) {
      if (item.kind === 'folder') folder += 1
      else if (item.kind === 'link') link += 1
      else file += 1
    }
    return { file, folder, link, activeKinds: [file, folder, link].filter((n) => n > 0).length }
  }, [allCourseMaterials])

  const materialDownloadStateMap = useMemo(() => {
    const map = new Map<string, MaterialDownloadState>()
    for (const item of allCourseMaterials) {
      map.set(item.id, resolveMaterialDownloadState(item, downloads, localFiles))
    }
    return map
  }, [allCourseMaterials, downloads, localFiles])

  const courseDownloadSummary = useMemo(
    () => summarizeCourseDownloads(allCourseMaterials, downloads, localFiles),
    [allCourseMaterials, downloads, localFiles]
  )

  const courseMaterials = useMemo(() => {
    if (!course) return []
    const base = filterCourseMaterials(materials, course.id, {
      query,
      kind: kindFilter,
      downloadStatus: downloadFilter,
      downloads,
      localFiles
    })
    if (!courseHasFolders || !folderPath) return base
    return filterMaterialsInFolder(base, folderPath, query.trim() || null)
  }, [
    course,
    courseHasFolders,
    downloadFilter,
    downloads,
    folderPath,
    kindFilter,
    localFiles,
    materials,
    query
  ])

  const visibleDownloadableMaterials = useMemo(
    () => (readOnly ? [] : courseMaterials.filter((item) => canDownloadMaterial(item))),
    [courseMaterials, readOnly]
  )

  const visibleUndownloadedMaterials = useMemo(
    () =>
      visibleDownloadableMaterials.filter((item) => {
        const state = materialDownloadStateMap.get(item.id)
        return !state?.hasCompleted && !state?.isDownloading
      }),
    [materialDownloadStateMap, visibleDownloadableMaterials]
  )

  const batchPlan = useMemo(
    () =>
      planBatchMaterialDownload(allCourseMaterials, selectedMaterialIds, downloads, {
        localFiles
      }),
    [allCourseMaterials, downloads, localFiles, selectedMaterialIds]
  )

  // Preserve observed terminal states on batch-tracked downloads so clearing the queue
  // never causes completed/failed/cancelled items to regress back to "transferring".
  useEffect(() => {
    if (!batchSession || batchSession.trackedDownloads.length === 0) return
    const byId = new Map(downloads.map((item) => [item.id, item]))
    let changed = false
    const updatedTracked = batchSession.trackedDownloads.map((entry) => {
      const record = byId.get(entry.downloadId)
      if (!record || record.state === 'progressing') return entry
      if (entry.terminalState === record.state) return entry
      changed = true
      return { ...entry, terminalState: record.state }
    })
    if (changed) {
      setBatchSession((prev) => (prev ? { ...prev, trackedDownloads: updatedTracked } : prev))
    }
  }, [batchSession, downloads])

  const activeBatchSummary = useMemo(() => {
    if (!batchSession || !course || batchSession.courseId !== course.id) return null
    return summarizeBatchTransferSession(
      batchSession.trackedDownloads,
      batchSession.dispatchFailed,
      downloads,
      {
        courseId: course.id,
        materials: allCourseMaterials,
        localFiles
      }
    )
  }, [batchSession, course, allCourseMaterials, downloads, localFiles])

  const toggleMaterialSelected = (materialId: string): void => {
    setSelectedMaterialIds((prev) => {
      const next = new Set(prev)
      if (next.has(materialId)) next.delete(materialId)
      else next.add(materialId)
      return next
    })
  }

  const dispatchBatchMaterials = async (
    targets: Material[],
    meta: { skippedCompletedCount: number; skippedInProgressCount: number }
  ): Promise<void> => {
    if (readOnly || !course || targets.length === 0 || batchInFlightRef.current) return
    const isCurrent = beginBatch(course.id)
    const dispatchFailed: BatchDispatchFailure[] = []
    const trackedDownloads: BatchTrackedItem[] = []
    try {
      const downloadApi = window.studynext?.materials?.download
      for (const item of targets) {
        try {
          if (downloadApi) {
            const record = await downloadApi(item.id)
            if (record?.id) {
              onRecordDownload?.(record)
              trackedDownloads.push({
                downloadId: record.id,
                materialId: item.id,
                name: item.name
              })
            }
          } else {
            onDownloadMaterial(item)
          }
        } catch (error) {
          dispatchFailed.push({
            materialId: item.id,
            name: item.name,
            error: errorMessage(error)
          })
        }
      }

      if (!isCurrent()) return
      setBatchSession({
        courseId: course.id,
        trackedDownloads,
        dispatchFailed,
        skippedCompletedCount: meta.skippedCompletedCount,
        skippedInProgressCount: meta.skippedInProgressCount
      })

      const skippedParts: string[] = []
      if (meta.skippedCompletedCount > 0) {
        skippedParts.push(`跳过 ${meta.skippedCompletedCount} 项已下载`)
      }
      if (meta.skippedInProgressCount > 0) {
        skippedParts.push(`跳过 ${meta.skippedInProgressCount} 项下载中`)
      }
      const skipSuffix = skippedParts.length > 0 ? `（${skippedParts.join('，')}）` : ''
      if (dispatchFailed.length === 0) {
        notify(
          'info',
          `已提交 ${trackedDownloads.length || targets.length} 项资料至下载队列${skipSuffix}，实时传输结果见下方批次状态`
        )
        setSelectedMaterialIds(new Set())
        setSelectMode(false)
      } else if (trackedDownloads.length > 0) {
        notify(
          'error',
          `已提交 ${trackedDownloads.length} 项至下载队列，${dispatchFailed.length} 项发起失败：${dispatchFailed[0]?.error ?? '请检查登录状态'}`
        )
        setSelectedMaterialIds(new Set(dispatchFailed.map((item) => item.materialId)))
      } else {
        notify(
          'error',
          `批量下载发起失败（${dispatchFailed.length} 项）：${dispatchFailed[0]?.error ?? '请检查登录状态'}`
        )
        setSelectedMaterialIds(new Set(dispatchFailed.map((item) => item.materialId)))
      }
    } finally {
      finishBatch(isCurrent)
    }
  }

  const handleBatchDownload = async (includeCompleted = false): Promise<void> => {
    if (batchDownloading) return
    const plan = planBatchMaterialDownload(allCourseMaterials, selectedMaterialIds, downloads, {
      includeCompleted,
      localFiles
    })
    if (plan.toDownload.length === 0) {
      if (plan.skippedInProgress.length > 0) {
        notify('info', '所选资料均已在下载队列中')
      } else if (plan.skippedCompleted.length > 0) {
        notify('info', '所选资料均已有可用本地副本，可直接打开或点击「重新下载所选」')
      }
      return
    }
    await dispatchBatchMaterials(plan.toDownload, {
      skippedCompletedCount: includeCompleted ? 0 : plan.skippedCompleted.length,
      skippedInProgressCount: plan.skippedInProgress.length
    })
  }

  const handleRetryBatchFailed = async (): Promise<void> => {
    if (readOnly || !course || !activeBatchSummary || batchInFlightRef.current) return
    const downloadsById = new Map(downloads.map((item) => [item.id, item]))
    const transferRetryIds = activeBatchSummary.retryableTransferFailed
      .filter((item) => downloadsById.has(item.downloadId))
      .map((item) => item.downloadId)
    const clearedTransferMaterialIds = activeBatchSummary.retryableTransferFailed
      .filter((item) => !downloadsById.has(item.downloadId))
      .map((item) => item.materialId)
    const dispatchRetryMaterialIds = [
      ...activeBatchSummary.retryableDispatchFailed.map((item) => item.materialId),
      ...clearedTransferMaterialIds
    ]

    if (transferRetryIds.length === 0 && dispatchRetryMaterialIds.length === 0) {
      notify('info', '本批失败资料已恢复、已有可用本地副本或正在下载中，无需重复下载')
      return
    }

    const isCurrent = beginBatch(course.id)
    const nextTracked: BatchTrackedItem[] = []
    const nextDispatchFailed: BatchDispatchFailure[] = []
    const alreadyHandledMaterialIds = new Set<string>()
    let skippedCompletedCount = 0
    let skippedInProgressCount = 0

    try {
      // 1. Transfer failures still in queue: strictly go through main-process retryFailedDownloads()
      const batchRetryApi = window.studynext?.portal?.retryFailedDownloads
      if (transferRetryIds.length > 0 && batchRetryApi) {
        const retryResults: BatchRetryResult[] = []
        for (const chunk of chunkBatchRetryDownloadIds(transferRetryIds)) {
          retryResults.push(
            await batchRetryApi({
              courseId: course.id,
              downloadIds: chunk
            })
          )
        }
        const result = mergeBatchRetryResults(retryResults)
        const materialById = new Map(allCourseMaterials.map((item) => [item.id, item]))
        for (const started of result.startedItems) {
          if (started.materialId) alreadyHandledMaterialIds.add(started.materialId)
          nextTracked.push({
            downloadId: started.downloadId,
            materialId: started.materialId ?? started.downloadId,
            name:
              (started.materialId ? materialById.get(started.materialId)?.name : null) ??
              started.filename
          })
        }
        for (const fail of result.failed) {
          if (fail.materialId) alreadyHandledMaterialIds.add(fail.materialId)
          nextDispatchFailed.push({
            materialId: fail.materialId ?? fail.id,
            name: fail.filename,
            error: fail.error
          })
        }
        for (const skip of result.skipped) {
          if (skip.reason === 'already_local' || skip.reason === 'already_recovered') {
            skippedCompletedCount += 1
          } else if (skip.reason === 'in_progress') {
            skippedInProgressCount += 1
          }
        }
      }

      // 2. Dispatch failures (and cleared-queue failures): re-plan against current verified localFiles & downloads
      const remainingDispatchIds = dispatchRetryMaterialIds.filter(
        (id) => !alreadyHandledMaterialIds.has(id)
      )
      if (remainingDispatchIds.length > 0) {
        const plan = planBatchMaterialDownload(
          allCourseMaterials,
          remainingDispatchIds,
          downloads,
          {
            localFiles
          }
        )
        skippedCompletedCount += plan.skippedCompleted.length
        skippedInProgressCount += plan.skippedInProgress.length
        const downloadApi = window.studynext?.materials?.download
        for (const item of plan.toDownload) {
          try {
            if (downloadApi) {
              const record = await downloadApi(item.id)
              if (record?.id) {
                onRecordDownload?.(record)
                nextTracked.push({
                  downloadId: record.id,
                  materialId: item.id,
                  name: item.name
                })
              }
            } else {
              onDownloadMaterial(item)
            }
          } catch (error) {
            nextDispatchFailed.push({
              materialId: item.id,
              name: item.name,
              error: errorMessage(error)
            })
          }
        }
      }

      if (!isCurrent()) return
      if (nextTracked.length === 0 && nextDispatchFailed.length === 0) {
        notify('info', '本批失败资料已恢复、已有可用本地副本或正在下载中，无需重复下载')
        return
      }

      setBatchSession({
        courseId: course.id,
        trackedDownloads: nextTracked,
        dispatchFailed: nextDispatchFailed,
        skippedCompletedCount,
        skippedInProgressCount
      })

      if (nextDispatchFailed.length === 0) {
        notify('info', `已重新发起 ${nextTracked.length} 项失败下载`)
      } else if (nextTracked.length > 0) {
        notify(
          'error',
          `已重试 ${nextTracked.length} 项，${nextDispatchFailed.length} 项发起失败：${nextDispatchFailed[0]?.error ?? ''}`
        )
      } else {
        notify('error', `重试发起失败：${nextDispatchFailed[0]?.error ?? '请检查登录状态'}`)
      }
    } catch (error) {
      if (isCurrent()) notify('error', errorMessage(error))
    } finally {
      finishBatch(isCurrent)
    }
  }

  const focusMaterial = (materialId: string): void => {
    const target =
      allCourseMaterials.find((item) => item.id === materialId) ??
      materials.find((item) => item.id === materialId)
    if (target && (!course || target.courseId === course.id)) {
      // 目标资料可能位于嵌套目录，先切换目录，否则筛选后行不可见。
      setFolderPath(normalizeMaterialFolderPath(target.folderPath ?? ''))
    }
    setQuery('')
    setKindFilter('all')
    setDownloadFilter('all')
    setFocusedMaterialId(materialId)
    if (materialFocusTimerRef.current !== null) {
      window.clearTimeout(materialFocusTimerRef.current)
    }
    materialFocusTimerRef.current = window.setTimeout(() => {
      setFocusedMaterialId(null)
      materialFocusTimerRef.current = null
    }, 2600)
    // 目录切换后需要先完成一次渲染，再滚动到目标行。
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const row = document.querySelector<HTMLElement>(
          `.materials-item[data-material-id="${CSS.escape(materialId)}"]`
        )
        row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      })
    })
  }

  const handleDownloadCurrentFolderUndownloaded = async (): Promise<void> => {
    if (
      readOnly ||
      !course ||
      batchInFlightRef.current ||
      visibleUndownloadedMaterials.length === 0
    )
      return
    const downloadBatchApi = window.studynext?.materials?.downloadBatch
    if (!downloadBatchApi) {
      await dispatchBatchMaterials(visibleUndownloadedMaterials, {
        skippedCompletedCount: 0,
        skippedInProgressCount: 0
      })
      return
    }
    const isCurrent = beginBatch(course.id)
    try {
      const targetIds = visibleUndownloadedMaterials.map((item) => item.id)
      const MAX_BATCH_IDS = 50
      const startedAll: Array<{ materialId: string; downloadId: string; filename: string }> = []
      const failedAll: Array<{ materialId: string; name: string; error: string }> = []
      const skippedAll: Array<{ materialId: string; reason: string }> = []

      // 严格按当前筛选后可见的未下载资料 ID 分批提交，避免搜索过滤时误下载无关文件。
      for (let offset = 0; offset < targetIds.length; offset += MAX_BATCH_IDS) {
        const chunk = targetIds.slice(offset, offset + MAX_BATCH_IDS)
        const batchResult = await downloadBatchApi({
          courseId: course.id,
          materialIds: chunk
        })
        startedAll.push(...batchResult.started)
        failedAll.push(...batchResult.failed)
        skippedAll.push(...batchResult.skipped)
      }

      const materialById = new Map(allCourseMaterials.map((item) => [item.id, item]))
      // 主进程会为每项下载推送事件；这里只补齐 App 尚未知晓的记录，
      // 避免用较旧的快照覆盖更晚到达的进度/完成状态。
      const knownDownloadIds = new Set(downloads.map((item) => item.id))
      let records: PortalDownload[] = []
      try {
        records = (await window.studynext?.portal?.downloads?.()) ?? []
      } catch {
        records = []
      }
      const recordById = new Map(records.map((item) => [item.id, item]))
      const trackedDownloads: BatchTrackedItem[] = []
      for (const item of startedAll) {
        const record = recordById.get(item.downloadId)
        if (record && !knownDownloadIds.has(record.id)) onRecordDownload?.(record)
        trackedDownloads.push({
          downloadId: item.downloadId,
          materialId: item.materialId,
          name: materialById.get(item.materialId)?.name ?? item.filename
        })
      }
      const dispatchFailed: BatchDispatchFailure[] = failedAll.map((item) => ({
        materialId: item.materialId,
        name: item.name,
        error: item.error
      }))
      let skippedCompletedCount = 0
      let skippedInProgressCount = 0
      for (const item of skippedAll) {
        if (item.reason === 'already_local') skippedCompletedCount += 1
        else if (item.reason === 'in_progress') skippedInProgressCount += 1
      }
      if (!isCurrent()) return
      if (trackedDownloads.length === 0 && dispatchFailed.length === 0) {
        notify('info', '当前目录没有需要下载的资料')
        return
      }
      setBatchSession({
        courseId: course.id,
        trackedDownloads,
        dispatchFailed,
        skippedCompletedCount,
        skippedInProgressCount
      })
      const skippedParts: string[] = []
      if (skippedCompletedCount > 0) skippedParts.push(`跳过 ${skippedCompletedCount} 项已下载`)
      if (skippedInProgressCount > 0) skippedParts.push(`跳过 ${skippedInProgressCount} 项下载中`)
      const skipSuffix = skippedParts.length > 0 ? `（${skippedParts.join('，')}）` : ''
      if (dispatchFailed.length === 0) {
        notify(
          'info',
          `已提交 ${trackedDownloads.length} 项资料至下载队列${skipSuffix}，实时传输结果见下方批次状态`
        )
      } else if (trackedDownloads.length > 0) {
        notify(
          'error',
          `已提交 ${trackedDownloads.length} 项至下载队列，${dispatchFailed.length} 项发起失败：${dispatchFailed[0]?.error ?? '请检查登录状态'}`
        )
      } else {
        notify(
          'error',
          `批量下载发起失败（${dispatchFailed.length} 项）：${dispatchFailed[0]?.error ?? '请检查登录状态'}`
        )
      }
    } catch (error) {
      if (isCurrent()) notify('error', errorMessage(error))
    } finally {
      finishBatch(isCurrent)
    }
  }

  const selectFailedMaterials = (materialIds: readonly string[]): void => {
    setSelectMode(true)
    setSelectedMaterialIds(new Set(materialIds))
    const firstFailedId = materialIds[0]
    if (firstFailedId && course) {
      onLocateMaterial(course.id, firstFailedId)
    }
  }

  return {
    query,
    folderPath,
    kindFilter,
    downloadFilter,
    selectMode,
    selectedMaterialIds,
    batchDownloading,
    batchSession,
    batchSummary: activeBatchSummary,
    batchPlan,
    allCourseMaterials,
    courseMaterials,
    visibleDownloadableMaterials,
    visibleUndownloadedMaterials,
    kindCounts: materialKindCounts,
    hasFolders: courseHasFolders,
    subFolders: materialSubFolders,
    downloadSummary: courseDownloadSummary,
    downloadStateMap: materialDownloadStateMap,
    focusedMaterialId,
    onQueryChange: setQuery,
    onFolderPathChange: setFolderPath,
    onKindFilterChange: setKindFilter,
    onDownloadFilterChange: setDownloadFilter,
    onToggleSelectMode: () =>
      setSelectMode((open) => {
        if (open) setSelectedMaterialIds(new Set())
        return !open
      }),
    onToggleSelected: toggleMaterialSelected,
    onSelectMaterials: (ids) => setSelectedMaterialIds(new Set(ids)),
    onClearSelection: () => setSelectedMaterialIds(new Set()),
    onBatchDownload: handleBatchDownload,
    onRetryBatchFailed: handleRetryBatchFailed,
    onSelectFailedMaterials: selectFailedMaterials,
    onCloseBatchSummary: () => setBatchSession(null),
    onDownloadCurrentFolderUndownloaded: handleDownloadCurrentFolderUndownloaded,
    focusMaterial
  }
}

function resolveLocalFolderPath(item: Material): string {
  const parentPath = normalizeMaterialFolderPath(item.folderPath)
  const name = item.name.trim()
  if (!name) return parentPath
  if (parentPath && parentPath.split(' / ').at(-1) === name) {
    return parentPath
  }
  return normalizeMaterialFolderPath(parentPath ? `${parentPath} / ${name}` : name)
}

export function CourseMaterialsTab({
  readOnly = false,
  course,
  controller,
  downloads,
  localFiles,
  notes,
  activeDownloads,
  failedDownloads,
  officialUrl,
  onOpenDownloadManager,
  onOpenOfficial,
  onOpenPortalUrl,
  notify,
  onOpenLocalMaterial,
  onRevealLocalMaterial,
  onOpenDownload,
  onRevealDownload,
  onCancelDownload,
  onRetryDownload,
  onDownloadMaterial,
  onPreviewMaterial,
  onOpenPdfPreview,
  onOpenMaterialNote
}: CourseMaterialsTabProps): JSX.Element {
  const {
    query,
    folderPath,
    kindFilter,
    downloadFilter,
    selectMode,
    selectedMaterialIds,
    batchDownloading,
    batchSession,
    batchSummary,
    batchPlan,
    allCourseMaterials,
    courseMaterials,
    visibleDownloadableMaterials,
    visibleUndownloadedMaterials,
    kindCounts,
    hasFolders,
    subFolders,
    downloadSummary,
    downloadStateMap,
    focusedMaterialId
  } = controller

  /** 当前是否处于目录 / 类型 / 关键词的局部范围：局部范围下绝不能声称「全课已下载」。 */
  const isScopedView = Boolean(folderPath) || kindFilter !== 'all' || query.trim() !== ''

  const noteCountByMaterialId = useMemo(() => {
    const map = new Map<string, number>()
    for (const note of notes) {
      if (!note.materialId) continue
      map.set(note.materialId, (map.get(note.materialId) ?? 0) + 1)
    }
    return map
  }, [notes])

  const [previewingId, setPreviewingId] = useState<string | null>(null)
  const previewRequestSeq = useRef(0)
  const mountedRef = useRef(false)
  const previewCourseId = course?.id
  const previewCourseRef = useRef(previewCourseId)
  useLayoutEffect(() => {
    mountedRef.current = true
    previewCourseRef.current = previewCourseId
    setPreviewingId(null)
    return () => {
      mountedRef.current = false
      previewRequestSeq.current += 1
    }
  }, [previewCourseId])

  const handleOnlinePdfPreview = async (item: Material, hasLocalCopy: boolean): Promise<void> => {
    if (!item.objectId || item.courseId !== previewCourseId) return
    const pdfPreview = window.studynext?.chaoxing?.pdfPreview
    if (!pdfPreview) {
      notify('info', '当前版本暂不支持在线 PDF 预览，请下载后查看')
      return
    }
    const seq = ++previewRequestSeq.current
    const isCurrent = (): boolean =>
      mountedRef.current &&
      seq === previewRequestSeq.current &&
      previewCourseRef.current === item.courseId
    setPreviewingId(item.id)
    try {
      const result = await pdfPreview(item.objectId)
      if (!isCurrent()) return
      if (result && result.status === 'success' && result.pdfUrl) {
        const pdfUrl = result.pdfUrl
        const pageSuffix = result.pageCount ? `（共 ${result.pageCount} 页）` : ''
        if (onOpenPdfPreview) {
          onOpenPdfPreview({
            title: item.name,
            pdfUrl,
            pageCount: result.pageCount,
            canDownload: !readOnly && canDownloadMaterial(item) && !hasLocalCopy,
            onDownload: () => onDownloadMaterial(item)
          })
        } else if (onOpenPortalUrl && normalizePortalTargetUrl(pdfUrl)) {
          onOpenPortalUrl(pdfUrl, `已打开「${item.name}」在线 PDF 预览${pageSuffix}`)
        } else {
          await window.studynext?.app?.openExternal(pdfUrl)
          if (isCurrent()) notify('info', `已在系统浏览器打开「${item.name}」PDF 预览${pageSuffix}`)
        }
      } else {
        notify(
          'info',
          result?.status === 'converting'
            ? '该资料正在转换，请稍后再试'
            : '该资料暂不支持在线 PDF 预览，请下载后查看'
        )
      }
    } catch (error) {
      if (isCurrent()) notify('error', errorMessage(error))
    } finally {
      if (isCurrent()) setPreviewingId(null)
    }
  }

  return (
    <div className="course-materials-pane">
      {hasFolders ? (
        <div
          className="course-folder-breadcrumbs"
          role="navigation"
          aria-label="资料文件夹路径"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
            marginBottom: 10
          }}
        >
          <button
            type="button"
            className={folderPath === '' ? 'rail-pill active' : 'rail-pill'}
            onClick={() => controller.onFolderPathChange('')}
          >
            <FolderOpen size={12} aria-hidden="true" /> 全部目录
          </button>
          {normalizeMaterialFolderPath(folderPath)
            .split(' / ')
            .filter(Boolean)
            .map((segment, index, parts) => {
              const targetPath = parts.slice(0, index + 1).join(' / ')
              const isCurrent = targetPath === normalizeMaterialFolderPath(folderPath)
              return (
                <button
                  key={targetPath}
                  type="button"
                  className={isCurrent ? 'rail-pill active' : 'rail-pill'}
                  onClick={() => controller.onFolderPathChange(targetPath)}
                >
                  <ChevronRight size={11} aria-hidden="true" /> {segment}
                </button>
              )
            })}
          {subFolders.map((folder) => (
            <button
              key={folder.path}
              type="button"
              className="rail-pill"
              onClick={() => controller.onFolderPathChange(folder.path)}
              title={`进入文件夹：${folder.path}`}
            >
              <Folder size={12} aria-hidden="true" /> {folder.name} ({folder.totalItemCount})
            </button>
          ))}
        </div>
      ) : null}
      <div className="course-pane-bar">
        <div className="course-pane-tools">
          <span className="course-progress-caption">
            {courseMaterials.length === allCourseMaterials.length
              ? `共 ${allCourseMaterials.length} 项资料`
              : `显示 ${courseMaterials.length} / ${allCourseMaterials.length} 项`}
          </span>
          {kindCounts.activeKinds > 1 ? (
            <div className="course-filter-pills" role="group" aria-label="按资料类型筛选">
              <button
                type="button"
                className={kindFilter === 'all' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={kindFilter === 'all'}
                onClick={() => controller.onKindFilterChange('all')}
              >
                全部
              </button>
              {kindCounts.file > 0 ? (
                <button
                  type="button"
                  className={kindFilter === 'file' ? 'rail-pill active' : 'rail-pill'}
                  aria-pressed={kindFilter === 'file'}
                  onClick={() => controller.onKindFilterChange('file')}
                >
                  文件 {kindCounts.file}
                </button>
              ) : null}
              {kindCounts.folder > 0 ? (
                <button
                  type="button"
                  className={kindFilter === 'folder' ? 'rail-pill active' : 'rail-pill'}
                  aria-pressed={kindFilter === 'folder'}
                  onClick={() => controller.onKindFilterChange('folder')}
                >
                  文件夹 {kindCounts.folder}
                </button>
              ) : null}
              {kindCounts.link > 0 ? (
                <button
                  type="button"
                  className={kindFilter === 'link' ? 'rail-pill active' : 'rail-pill'}
                  aria-pressed={kindFilter === 'link'}
                  onClick={() => controller.onKindFilterChange('link')}
                >
                  链接 {kindCounts.link}
                </button>
              ) : null}
            </div>
          ) : null}
          {downloadSummary.downloadableMaterialCount > 0 ? (
            <div className="course-filter-pills" role="group" aria-label="按下载状态筛选">
              <button
                type="button"
                className={downloadFilter === 'undownloaded' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={downloadFilter === 'undownloaded'}
                onClick={() =>
                  controller.onDownloadFilterChange(
                    downloadFilter === 'undownloaded' ? 'all' : 'undownloaded'
                  )
                }
              >
                未下载 {downloadSummary.undownloadedMaterialCount}
              </button>
              <button
                type="button"
                className={downloadFilter === 'downloaded' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={downloadFilter === 'downloaded'}
                onClick={() =>
                  controller.onDownloadFilterChange(
                    downloadFilter === 'downloaded' ? 'all' : 'downloaded'
                  )
                }
              >
                已下载 {downloadSummary.downloadedMaterialCount}
              </button>
            </div>
          ) : null}
        </div>
        <div className="course-pane-tools">
          {downloadSummary.downloadableMaterialCount > 0 ? (
            <button
              type="button"
              className={selectMode ? 'rail-pill active' : 'rail-pill'}
              aria-pressed={selectMode}
              onClick={controller.onToggleSelectMode}
            >
              {selectMode ? '退出批量' : '批量选择'}
            </button>
          ) : null}
          {!selectMode && visibleUndownloadedMaterials.length > 0 ? (
            <button
              type="button"
              className="rail-pill"
              disabled={batchDownloading}
              title={
                folderPath
                  ? `下载当前目录及子目录中未下载的 ${visibleUndownloadedMaterials.length} 项资料`
                  : `下载本课未下载的 ${visibleUndownloadedMaterials.length} 项资料`
              }
              onClick={() => void controller.onDownloadCurrentFolderUndownloaded()}
            >
              <Download size={11} />
              {batchDownloading
                ? '正在发起…'
                : folderPath
                  ? `下载本目录 (${visibleUndownloadedMaterials.length})`
                  : `下载未下载 (${visibleUndownloadedMaterials.length})`}
            </button>
          ) : null}
          <label className="mini-search">
            <Search size={12} />
            <input
              value={query}
              onChange={(event) => controller.onQueryChange(event.target.value)}
              placeholder="搜索课件文件名…"
              aria-label="搜索课件"
            />
            {query ? (
              <button
                type="button"
                className="course-rail-clear"
                aria-label="清除资料搜索"
                onClick={() => controller.onQueryChange('')}
              >
                <X size={11} />
              </button>
            ) : null}
          </label>
        </div>
      </div>
      {downloadSummary.total > 0 ||
      downloadSummary.downloadedMaterialCount > 0 ||
      activeDownloads > 0 ||
      failedDownloads > 0 ? (
        <div className="materials-download-strip" role="status" aria-live="polite">
          <span className="materials-download-strip-text">
            {downloadSummary.active > 0
              ? `本课 ${downloadSummary.active} 项下载中`
              : downloadSummary.downloadedMaterialCount > 0
                ? `本课已下载 ${downloadSummary.downloadedMaterialCount} / ${downloadSummary.downloadableMaterialCount} 项资料`
                : '本课暂无本地已下载资料'}
            {downloadSummary.failed > 0 ? ` · ${downloadSummary.failed} 项失败或中断` : ''}
          </span>
          <button type="button" className="text-link" onClick={onOpenDownloadManager}>
            打开下载管理
            {activeDownloads > 0
              ? `（${activeDownloads} 进行中）`
              : failedDownloads > 0
                ? `（${failedDownloads} 失败）`
                : ''}
          </button>
        </div>
      ) : null}
      {batchSummary && batchSession ? (
        <div
          className={
            batchSummary.retryableFailedMaterialIds.length > 0
              ? 'materials-batch-summary has-failure'
              : 'materials-batch-summary'
          }
          role="region"
          aria-label="批量下载结果"
        >
          <div className="materials-batch-summary-main">
            <strong>
              {!batchSummary.isSettled
                ? `本批次传输中：已完成 ${batchSummary.succeeded.length}，进行中 ${batchSummary.transferring.length}`
                : batchSummary.cleared.length > 0 &&
                    batchSummary.succeeded.length === 0 &&
                    batchSummary.allFailedMaterialIds.length === 0
                  ? `本批次记录已清理（${batchSummary.cleared.length} 项）`
                  : batchSummary.allFailedMaterialIds.length > 0
                    ? `本批次结束：成功 ${batchSummary.succeeded.length} 项`
                    : `本批次已完成：成功下载 ${batchSummary.succeeded.length} 项`}
            </strong>
            {batchSummary.dispatchFailed.length > 0 ? (
              <span className="batch-summary-error">
                发起失败 {batchSummary.dispatchFailed.length} 项（
                {batchSummary.dispatchFailed.map((item) => item.name).join('、')}）
              </span>
            ) : null}
            {batchSummary.transferFailed.length > 0 ? (
              <span className="batch-summary-error">
                传输失败 {batchSummary.transferFailed.length} 项（
                {batchSummary.transferFailed.map((item) => item.name).join('、')}）
              </span>
            ) : null}
            {batchSummary.cancelled.length > 0 ? (
              <span>已取消 {batchSummary.cancelled.length} 项</span>
            ) : null}
            {batchSummary.cleared.length > 0 ? (
              <span>记录已清理 {batchSummary.cleared.length} 项</span>
            ) : null}
            {batchSummary.allFailedMaterialIds.length > 0 &&
            batchSummary.retryableFailedMaterialIds.length === 0 ? (
              <span>原失败项已恢复或正在下载</span>
            ) : null}
            {batchSession.skippedCompletedCount > 0 ? (
              <span>已跳过 {batchSession.skippedCompletedCount} 项已有本地副本</span>
            ) : null}
          </div>
          <div className="materials-batch-summary-actions">
            {batchSummary.retryableFailedMaterialIds.length > 0 ? (
              <>
                <button
                  type="button"
                  className="rail-pill"
                  onClick={() =>
                    controller.onSelectFailedMaterials(batchSummary.retryableFailedMaterialIds)
                  }
                >
                  选中失败项 ({batchSummary.retryableFailedMaterialIds.length})
                </button>
                <button
                  type="button"
                  className="rail-pill active"
                  disabled={batchDownloading}
                  onClick={() => void controller.onRetryBatchFailed()}
                >
                  <RotateCcw size={11} /> 重试本批失败 (
                  {batchSummary.retryableFailedMaterialIds.length})
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="course-rail-clear"
              aria-label="关闭批次结果提示"
              onClick={controller.onCloseBatchSummary}
            >
              <X size={12} />
            </button>
          </div>
        </div>
      ) : null}
      {selectMode ? (
        <div className="materials-batch-bar" role="region" aria-label="批量下载工具栏">
          <div className="materials-batch-info">
            <strong>已选 {selectedMaterialIds.size} 项</strong>
            {batchPlan.skippedCompleted.length > 0 ? (
              <span>其中 {batchPlan.skippedCompleted.length} 项已下载（默认跳过防重复）</span>
            ) : null}
            {batchPlan.skippedInProgress.length > 0 ? (
              <span>{batchPlan.skippedInProgress.length} 项下载中</span>
            ) : null}
          </div>
          <div className="materials-batch-actions">
            <button
              type="button"
              className="rail-pill"
              disabled={visibleUndownloadedMaterials.length === 0}
              onClick={() =>
                controller.onSelectMaterials(visibleUndownloadedMaterials.map((item) => item.id))
              }
            >
              全选未下载 ({visibleUndownloadedMaterials.length})
            </button>
            <button
              type="button"
              className="rail-pill"
              disabled={visibleDownloadableMaterials.length === 0}
              onClick={() =>
                controller.onSelectMaterials(visibleDownloadableMaterials.map((item) => item.id))
              }
            >
              全选可下载 ({visibleDownloadableMaterials.length})
            </button>
            {selectedMaterialIds.size > 0 ? (
              <button type="button" className="rail-pill" onClick={controller.onClearSelection}>
                清空
              </button>
            ) : null}
            {batchPlan.toDownload.length > 0 ? (
              <Button
                variant="primary"
                size="sm"
                disabled={batchDownloading}
                onClick={() => void controller.onBatchDownload(false)}
              >
                <Download size={12} />
                {batchDownloading ? '正在发起…' : `批量下载 (${batchPlan.toDownload.length})`}
              </Button>
            ) : batchPlan.skippedCompleted.length > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={batchDownloading}
                onClick={() => void controller.onBatchDownload(true)}
              >
                <RotateCcw size={12} />
                {batchDownloading
                  ? '正在发起…'
                  : `重新下载所选 (${batchPlan.skippedCompleted.length})`}
              </Button>
            ) : (
              <Button variant="secondary" size="sm" disabled>
                <Download size={12} /> 请先选择资料
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {courseMaterials.length === 0 ? (
        <EmptyState
          compact
          icon={<Folder size={18} />}
          title={
            allCourseMaterials.length === 0
              ? '暂无课程资料'
              : downloadFilter === 'downloaded' && !query.trim()
                ? '本课还没有已下载资料'
                : downloadFilter === 'undownloaded' && !query.trim()
                  ? isScopedView
                    ? '当前目录/筛选下没有未下载资料'
                    : '本课可下载资料已全部下载'
                  : '没有匹配的资料'
          }
          description={
            allCourseMaterials.length === 0
              ? '老师上传在学习通资料栏中的课件、文档与链接会同步到这里。'
              : downloadFilter === 'downloaded' && !query.trim()
                ? '下载后的课件会显示在这里，支持直接本地打开与定位目录。'
                : downloadFilter === 'undownloaded' && !query.trim()
                  ? isScopedView
                    ? '这里只是当前目录或筛选范围；返回全部资料后可以继续批量下载。'
                    : '切换到「全部」或「已下载」可直接打开本地文件。'
                  : '试试调整关键词或清除类型与下载状态筛选。'
          }
          action={
            allCourseMaterials.length > 0 ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  controller.onQueryChange('')
                  controller.onKindFilterChange('all')
                  controller.onDownloadFilterChange('all')
                  controller.onFolderPathChange('')
                }}
              >
                {isScopedView ? '返回全部资料' : '重置筛选'}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="studio-flat-list">
          {courseMaterials.map((item) => {
            const target = materialTarget(item)
            const previewKind = materialPreviewKind(item)
            const opensInPortal = Boolean(target && normalizePortalTargetUrl(target))
            const downloadable = !readOnly && canDownloadMaterial(item)
            const folderUrl = materialFolderOpenUrl(item, officialUrl)
            const trimmedFolderPath = item.folderPath?.trim() ?? ''
            const showFolderContext =
              trimmedFolderPath.length > 0 && (!folderPath || query.trim().length > 0)
            const targetFolderPath = item.kind === 'folder' ? resolveLocalFolderPath(item) : ''
            const hasSyncedFolderItems =
              item.kind === 'folder' &&
              targetFolderPath.length > 0 &&
              allCourseMaterials.some((candidate) => {
                if (candidate.id === item.id) return false
                const candidateFolder = normalizeMaterialFolderPath(candidate.folderPath)
                return (
                  candidateFolder === targetFolderPath ||
                  candidateFolder.startsWith(`${targetFolderPath} / `)
                )
              })
            const dlState =
              downloadStateMap.get(item.id) ??
              resolveMaterialDownloadState(item, downloads, localFiles)
            const download = dlState.latest
            const localFile = dlState.localFile
            const hasLocalCopy = dlState.hasCompleted
            const isDownloading = dlState.isDownloading
            const isSelected = selectedMaterialIds.has(item.id)
            const isFocused = focusedMaterialId === item.id
            const showOnlinePreview =
              item.kind !== 'folder' && Boolean(item.objectId) && !hasLocalCopy
            const showGenericPreview =
              Boolean(target) &&
              previewKind !== 'none' &&
              !(showOnlinePreview && previewKind !== 'external')
            const Icon = item.kind === 'folder' ? Folder : item.kind === 'link' ? Link2 : FileText
            const fileExt = item.kind === 'file' ? materialFileExtension(item.name) : ''
            return (
              <div
                key={item.id}
                data-material-id={item.id}
                data-file-ext={fileExt}
                data-focused={isFocused ? 'true' : undefined}
                className={[
                  'materials-item',
                  'studio-material-row',
                  isSelected ? 'selected' : '',
                  isFocused ? 'focused' : '',
                  isFocused ? 'is-focused' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {selectMode ? (
                  <input
                    type="checkbox"
                    className="materials-select-check"
                    checked={isSelected}
                    disabled={!downloadable}
                    aria-label={`选择 ${item.name}`}
                    title={
                      downloadable ? `选择 ${item.name}` : '文件夹或非学习通官方链接不支持批量下载'
                    }
                    onChange={() => controller.onToggleSelected(item.id)}
                  />
                ) : null}
                <span className="studio-mat-icon">
                  <Icon size={15} />
                </span>
                <div
                  className="studio-work-main materials-main"
                  title={
                    previewKind === 'external'
                      ? opensInPortal
                        ? '该文件不支持应用内预览，将在学习通官方页面打开'
                        : '该链接不在学习通域名，将在系统浏览器打开'
                      : undefined
                  }
                >
                  <span className="studio-work-title">{item.name}</span>
                  <span className="studio-work-sub">
                    {materialTypeLabel(item)}
                    {showFolderContext ? ` · 目录：${trimmedFolderPath}` : ''}
                    {item.size ? ` · ${item.size}` : ''}
                    {item.updatedAt ? ` · ${formatOptionalDateTime(item.updatedAt)}` : ''}
                  </span>
                </div>
                <div className="studio-work-tail">
                  {download ? (
                    <span
                      className={`download-inline-state ${download.state}${
                        download.state === 'completed' && !hasLocalCopy ? ' is-missing-local' : ''
                      }`}
                      title={
                        download.state === 'completed' && !hasLocalCopy
                          ? '历史下载记录已完成，但本地文件已被移动或删除，请重新下载'
                          : downloadStateLabel(download)
                      }
                    >
                      {download.state === 'completed' && !hasLocalCopy
                        ? '已完成 · 本地已移除'
                        : downloadInlineText(download)}
                    </span>
                  ) : localFile ? (
                    <span
                      className="download-inline-state completed"
                      title={`本地已保存：${localFile.savePath}`}
                    >
                      已下载 · {formatDownloadBytes(localFile.fileSize)}
                    </span>
                  ) : null}
                  {isDownloading && dlState.active ? (
                    <button
                      type="button"
                      className="studio-action-pill"
                      onClick={() => onCancelDownload(dlState.active!)}
                      disabled={readOnly}
                    >
                      <X size={11} /> 取消
                    </button>
                  ) : null}
                  {hasLocalCopy ? (
                    <>
                      {onOpenPdfPreview && /\.pdf$/i.test(localFile?.savePath || item.name) ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          aria-label={`应用内预览 PDF ${item.name}`}
                          title="在应用内只读预览已下载的 PDF"
                          onClick={() =>
                            onOpenPdfPreview({
                              title: item.name,
                              localMaterialId: item.id
                            })
                          }
                        >
                          <Eye size={11} /> 应用内预览
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={
                          isDownloading ? 'studio-action-pill' : 'studio-action-pill primary'
                        }
                        aria-label={`打开已下载文件 ${item.name}`}
                        onClick={() => {
                          if (onOpenLocalMaterial) {
                            onOpenLocalMaterial(item.id)
                          } else if (dlState.completed) {
                            onOpenDownload(dlState.completed)
                          }
                        }}
                      >
                        打开文件
                      </button>
                      <button
                        type="button"
                        className="studio-action-pill icon-only"
                        title="打开所在文件夹"
                        aria-label={`定位 ${item.name} 所在文件夹`}
                        onClick={() => {
                          if (onRevealLocalMaterial) {
                            onRevealLocalMaterial(item.id)
                          } else if (dlState.completed) {
                            onRevealDownload(dlState.completed)
                          }
                        }}
                      >
                        <FolderOpen size={11} />
                      </button>
                    </>
                  ) : null}
                  {dlState.canRetryLatest && download ? (
                    <button
                      type="button"
                      className="studio-action-pill"
                      onClick={() => onRetryDownload(download)}
                      disabled={readOnly}
                    >
                      <RotateCcw size={11} /> 重试
                    </button>
                  ) : null}
                  {item.kind === 'folder' ? (
                    <>
                      {hasSyncedFolderItems ? (
                        <button
                          type="button"
                          className="studio-action-pill primary"
                          title={`进入本地已同步目录「${targetFolderPath}」`}
                          onClick={() => controller.onFolderPathChange(targetFolderPath)}
                        >
                          <FolderOpen size={11} /> 进入目录
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={
                          folderUrl ? 'studio-action-pill' : 'studio-action-pill is-disabled'
                        }
                        disabled={!folderUrl}
                        aria-disabled={!folderUrl}
                        title={
                          folderUrl
                            ? '文件夹内容需在学习通官方页面浏览'
                            : '缺少可用的学习通官方课程入口'
                        }
                        onClick={() => {
                          if (!folderUrl) return
                          if (onOpenPortalUrl) {
                            onOpenPortalUrl(
                              folderUrl,
                              `已在官方页面打开目录，请查找「${item.name}」`
                            )
                          } else {
                            onOpenOfficial(course)
                          }
                        }}
                      >
                        <ExternalLink size={11} /> 官方页浏览
                      </button>
                    </>
                  ) : null}
                  {showOnlinePreview ? (
                    <button
                      type="button"
                      className="studio-action-pill"
                      disabled={previewingId === item.id}
                      aria-label={`在线预览 ${item.name}`}
                      title={`在线 PDF 预览 ${item.name}`}
                      onClick={() => void handleOnlinePdfPreview(item, hasLocalCopy)}
                    >
                      <Eye size={11} /> {previewingId === item.id ? '解析中…' : '在线预览'}
                    </button>
                  ) : null}
                  {showGenericPreview ? (
                    <button
                      type="button"
                      className="studio-action-pill"
                      aria-label={
                        previewKind === 'external'
                          ? opensInPortal
                            ? `在官方页面打开 ${item.name}`
                            : `在浏览器打开 ${item.name}`
                          : `预览 ${item.name}`
                      }
                      title={
                        previewKind === 'external'
                          ? opensInPortal
                            ? '该文件不支持应用内预览，将在学习通官方页面打开'
                            : '该链接不在学习通域名，将在系统浏览器打开'
                          : `预览 ${item.name}`
                      }
                      onClick={() => onPreviewMaterial(item)}
                    >
                      {previewKind === 'external' ? (
                        <>
                          <ExternalLink size={11} /> {opensInPortal ? '官方页打开' : '外部打开'}
                        </>
                      ) : (
                        <>
                          <Eye size={11} /> 预览
                        </>
                      )}
                    </button>
                  ) : null}
                  {downloadable ? (
                    <button
                      type="button"
                      className={
                        isDownloading
                          ? 'studio-action-pill is-disabled'
                          : hasLocalCopy
                            ? 'studio-action-pill'
                            : 'studio-action-pill primary'
                      }
                      disabled={isDownloading}
                      aria-disabled={isDownloading}
                      aria-label={hasLocalCopy ? `重新下载 ${item.name}` : `下载 ${item.name}`}
                      title={
                        hasLocalCopy
                          ? '该资料已有可用本地副本，点击将重新下载新副本'
                          : `下载 ${item.name}`
                      }
                      onClick={() => onDownloadMaterial(item)}
                    >
                      {hasLocalCopy ? (
                        <>
                          <RotateCcw size={11} /> {isDownloading ? '下载中…' : '重新下载'}
                        </>
                      ) : (
                        <>
                          <Download size={11} /> {isDownloading ? '下载中…' : '下载'}
                        </>
                      )}
                    </button>
                  ) : null}
                  {onOpenMaterialNote && item.kind !== 'folder' ? (
                    <button
                      type="button"
                      className="studio-action-pill icon-only"
                      aria-label={`为 ${item.name} 记笔记`}
                      title={
                        (noteCountByMaterialId.get(item.id) ?? 0) > 0
                          ? `打开该课件关联笔记（${noteCountByMaterialId.get(item.id)} 篇）`
                          : `为课件「${item.name}」记笔记`
                      }
                      onClick={() => onOpenMaterialNote(course, item)}
                    >
                      <NotebookPen size={11} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function CourseDownloadsSheet({
  readOnly = false,
  downloads,
  localFiles,
  courses,
  materials,
  activeCourseId,
  downloadDirectory,
  onLocateMaterial,
  onOpen,
  onReveal,
  onCancel,
  onRetry,
  onDelete,
  onClear,
  onClose,
  notify
}: CourseDownloadsSheetProps): JSX.Element {
  const handleRetryAllFailed = async (
    courseId: string | null,
    failedItems: PortalDownload[]
  ): Promise<void> => {
    if (failedItems.length === 0) return
    const batchRetryApi = window.studynext?.portal?.retryFailedDownloads
    if (batchRetryApi) {
      try {
        const result = await batchRetryApi({
          courseId,
          downloadIds: failedItems.map((item) => item.id)
        })
        const started = result.startedDownloadIds.length
        const failed = result.failed.length
        const skipped = result.skipped.length
        if (started === 0 && failed === 0) {
          notify('info', '没有需要重试的失败任务（已排除进行中、已恢复或已有本地副本的记录）')
        } else if (failed === 0) {
          notify(
            'info',
            `已重新发起 ${started} 项失败下载${skipped > 0 ? `（跳过 ${skipped} 项无需重试）` : ''}`
          )
        } else if (started > 0) {
          notify(
            'error',
            `已重试 ${started} 项，仍有 ${failed} 项发起失败：${result.failed[0]?.error ?? ''}`
          )
        } else {
          notify('error', `重试发起失败：${result.failed[0]?.error ?? '请稍后再试'}`)
        }
      } catch (error) {
        notify('error', errorMessage(error))
      }
      return
    }
    for (const item of failedItems) {
      onRetry(item)
    }
  }

  return (
    <div className="course-downloads-sheet">
      <div className="course-downloads-head">
        <h3>下载管理</h3>
        <button type="button" className="btn ghost small" onClick={onClose}>
          <X size={13} /> 返回课程
        </button>
      </div>
      <DownloadQueue
        readOnly={readOnly}
        downloads={downloads}
        localFiles={localFiles}
        courses={courses}
        materials={materials}
        activeCourseId={activeCourseId}
        downloadDirectory={downloadDirectory}
        onLocateMaterial={onLocateMaterial}
        onRetryAllFailed={(courseId, items) => void handleRetryAllFailed(courseId, items)}
        onOpen={onOpen}
        onReveal={onReveal}
        onCancel={onCancel}
        onRetry={onRetry}
        onDelete={onDelete}
        onClear={onClear}
      />
    </div>
  )
}
