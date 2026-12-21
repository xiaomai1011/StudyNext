import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  BootstrapData,
  Chapter,
  ChapterResource,
  Course,
  Material,
  MaterialLocalFile,
  PortalDownload,
  PortalState,
  Task
} from '@shared/types'
import { getChapterOfficialUrl } from '@shared/course-context'
import { resolveChapterOfficialDestination } from '@shared/course-workflow'
import { materialPreviewKind, materialTarget } from '@shared/materials'
import { detectPortalPlatform, normalizePortalTargetUrl } from '@shared/portal-url'
import { buildRecentOpenedTaskContext, type RecentOpenedTaskContext } from '@shared/sync-feedback'
import { getTaskPortalAction, resolveTaskPortalOpenFeedback } from '@shared/task-state'
import type { PdfPreviewTarget } from '../components/PdfPreviewModal'
import type { ToastKind } from '../components/ToastStack'
import {
  createChapterResourceIntent,
  createChapterResourceOpener
} from '../lib/chapter-resource-preview'
import { openPortalDownloadDirectory } from '../lib/download-directory'
import { runPortalRequest } from '../lib/portal-request'
import { errorMessage } from '../lib/format'

export interface PortalVerificationBanner {
  targetUrl: string
  detail: string | null
}

const CHAOXING_VERIFICATION_FALLBACK_URL = 'https://mooc1.chaoxing.com/visit/interaction'

export interface UsePortalAndDownloadsOptions {
  api: Window['studynext']
  dataRef: React.MutableRefObject<BootstrapData | null>
  notify: (kind: ToastKind, message: string) => void
  onBeforePortalOpen: () => Promise<void> | void
  onCloseTaskDetail: () => void
  onOpenPdfPreview?: (target: PdfPreviewTarget) => void
}

export interface UsePortalAndDownloadsResult {
  downloads: PortalDownload[]
  setDownloads: React.Dispatch<React.SetStateAction<PortalDownload[]>>
  materialLocalFiles: MaterialLocalFile[]
  portalLaunch: string | null
  setPortalLaunch: React.Dispatch<React.SetStateAction<string | null>>
  portalOverlayOpen: boolean
  setPortalOverlayOpen: React.Dispatch<React.SetStateAction<boolean>>
  portalVerificationBanner: PortalVerificationBanner | null
  setPortalVerificationBanner: React.Dispatch<React.SetStateAction<PortalVerificationBanner | null>>
  portalOverlayOpenRef: React.MutableRefObject<boolean>
  lastOpenedTaskRef: React.MutableRefObject<RecentOpenedTaskContext | null>
  refreshMaterialLocalFiles: () => void
  /** 重新拉取下载记录，保证顶栏角标与 Portal / 课程页的下载列表一致。 */
  refreshDownloads: () => void
  recordTrackedDownload: (item: PortalDownload) => void
  closePortal: () => void
  openPortal: (entryId: string) => void
  handleLaunchHandled: (entryId: string) => void
  invalidatePendingPortal: () => void
  handleMaterialDownload: (material: Material) => void
  handleDownloadAction: (label: string, action: () => Promise<void>) => Promise<void>
  /** 打开下载保存目录（全局弹窗、课程页与作业页共用）。 */
  handleOpenDownloadDirectory: () => void
  handleOpenDownload: (download: PortalDownload) => void
  handleRevealDownload: (download: PortalDownload) => void
  handleCancelDownload: (download: PortalDownload) => void
  handleRetryDownload: (download: PortalDownload) => void
  handleRetryAllFailedDownloads: (
    courseId: string | null,
    failedDownloads: PortalDownload[]
  ) => Promise<void>
  handleDeleteDownload: (download: PortalDownload) => void
  handleClearDownloads: () => void
  openPortalUrlWithFeedback: (
    rawUrl: string,
    successMessage: string,
    loginMessage?: string
  ) => Promise<void>
  handlePreviewMaterial: (material: Material) => Promise<void>
  handleOpenTaskInPortal: (task: Task, course?: Course | null) => Promise<void>
  handleOpenChapterInPortal: (course: Course, chapter: Chapter) => Promise<void>
  handleOpenResourceInPortal: (
    resource: ChapterResource,
    fallbackSectionUrl?: string | null
  ) => Promise<void>
  handleOpenChaoxingVerification: () => Promise<void>
  /** 作废在途的章节附件预览请求（关闭弹窗、打开其它预览、离开当前页签/课程时调用）。 */
  invalidateChapterResourceIntent: () => void
}

export function usePortalAndDownloads({
  api,
  dataRef,
  notify,
  onBeforePortalOpen,
  onCloseTaskDetail,
  onOpenPdfPreview
}: UsePortalAndDownloadsOptions): UsePortalAndDownloadsResult {
  const [downloads, setDownloads] = useState<PortalDownload[]>([])
  const [materialLocalFiles, setMaterialLocalFiles] = useState<MaterialLocalFile[]>([])
  const [portalLaunch, setPortalLaunch] = useState<string | null>(null)
  const [portalOverlayOpen, setPortalOverlayState] = useState(false)
  const [portalVerificationBanner, setPortalVerificationBanner] =
    useState<PortalVerificationBanner | null>(null)
  const portalOverlayOpenRef = useRef(false)
  const portalRequestSeqRef = useRef(0)
  const setPortalOverlayOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>(
    (next) => {
      portalRequestSeqRef.current += 1
      const open = typeof next === 'function' ? next(portalOverlayOpenRef.current) : next
      portalOverlayOpenRef.current = open
      setPortalOverlayState(open)
    },
    []
  )
  const lastOpenedTaskRef = useRef<RecentOpenedTaskContext | null>(null)
  const onBeforePortalOpenRef = useRef(onBeforePortalOpen)
  const onCloseTaskDetailRef = useRef(onCloseTaskDetail)

  onBeforePortalOpenRef.current = onBeforePortalOpen
  onCloseTaskDetailRef.current = onCloseTaskDetail

  useEffect(
    () => () => {
      portalRequestSeqRef.current += 1
    },
    []
  )

  const applyMaterialLocalFiles = useCallback((files: MaterialLocalFile[]): void => {
    setMaterialLocalFiles((previous) => {
      if (
        previous.length === files.length &&
        previous.every((item, index) => {
          const next = files[index]
          return (
            next &&
            item.materialId === next.materialId &&
            item.courseId === next.courseId &&
            item.downloadId === next.downloadId &&
            item.savePath === next.savePath &&
            item.fileSize === next.fileSize &&
            item.downloadedAt === next.downloadedAt
          )
        })
      ) {
        return previous
      }
      return files
    })
  }, [])

  const refreshMaterialLocalFiles = useCallback((): void => {
    void api.materials
      .localFiles()
      .then((files) => {
        applyMaterialLocalFiles(files)
      })
      .catch(() => {
        // 本地资料索引是辅助信息，不应阻塞主流程。
      })
  }, [api, applyMaterialLocalFiles])

  const recordTrackedDownload = useCallback((item: PortalDownload): void => {
    setDownloads((previous) => [item, ...previous.filter((entry) => entry.id !== item.id)])
  }, [])

  const refreshDownloads = useCallback((): void => {
    void api.portal
      .downloads()
      .then((items) => {
        setDownloads(items)
      })
      .catch(() => {
        // 下载记录是辅助信息，不应阻塞主流程。
      })
  }, [api.portal])

  useEffect(() => {
    let alive = true
    void api.portal
      .downloads()
      .then((items) => {
        if (alive) setDownloads(items)
      })
      .catch(() => {
        // 下载记录是辅助信息，不应阻塞应用启动。
      })
    void api.materials
      .localFiles()
      .then((files) => {
        if (alive) applyMaterialLocalFiles(files)
      })
      .catch(() => undefined)
    const unsubscribe = api.portal.onDownload((item) => {
      if (alive) recordTrackedDownload(item)
    })
    const unsubscribeLocalFiles = api.materials.onLocalFilesChanged((files) => {
      if (alive) applyMaterialLocalFiles(files)
    })
    const handleWindowFocus = (): void => {
      if (!alive) return
      void api.materials
        .localFiles()
        .then((files) => {
          if (alive) applyMaterialLocalFiles(files)
        })
        .catch(() => undefined)
    }
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      alive = false
      unsubscribe()
      unsubscribeLocalFiles()
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [api, applyMaterialLocalFiles, recordTrackedDownload])

  const closePortal = useCallback((): void => {
    setPortalVerificationBanner(null)
    if (!portalOverlayOpenRef.current) return
    setPortalOverlayOpen(false)
    setPortalLaunch(null)
    void api.portal.hide().catch(() => undefined)
  }, [api.portal, setPortalOverlayOpen])

  const openPortal = useCallback(
    (entryId: string): void => {
      setPortalOverlayOpen(true)
      setPortalLaunch(null)
      const seq = portalRequestSeqRef.current
      const isCurrent = (): boolean =>
        seq === portalRequestSeqRef.current && portalOverlayOpenRef.current
      void Promise.resolve()
        .then(() => onBeforePortalOpenRef.current())
        .then(() => {
          if (isCurrent()) setPortalLaunch(entryId)
        })
        .catch((error: unknown) => {
          if (!isCurrent()) return
          closePortal()
          notify('error', errorMessage(error))
        })
    },
    [closePortal, notify, setPortalOverlayOpen]
  )

  const invalidatePendingPortal = useCallback((): void => {
    portalRequestSeqRef.current += 1
    setPortalLaunch(null)
  }, [])

  const handleLaunchHandled = useCallback(
    (entryId: string): void => {
      const seq = portalRequestSeqRef.current
      const isCurrent = (): boolean =>
        seq === portalRequestSeqRef.current && portalOverlayOpenRef.current
      if (!isCurrent()) return
      setPortalLaunch(null)
      void api.portal.open(entryId).catch((error: unknown) => {
        if (isCurrent()) notify('error', errorMessage(error))
      })
    },
    [api.portal, notify]
  )

  const handleMaterialDownload = useCallback(
    (material: Material): void => {
      notify('info', `正在发起下载 ${material.name}`)
      // 下载完成前 IPC 不会返回；保留在当前课程资料视图中并用行内进度与左侧下载角标反馈。
      void api.materials.download(material.id).catch((error: unknown) => {
        notify('error', errorMessage(error))
      })
    },
    [api.materials, notify]
  )

  const handleDownloadAction = useCallback(
    async (label: string, action: () => Promise<void>): Promise<void> => {
      try {
        await action()
        notify('success', label)
      } catch (error) {
        notify('error', errorMessage(error))
      }
    },
    [notify]
  )

  const handleOpenDownloadDirectory = useCallback((): void => {
    void openPortalDownloadDirectory(api.portal, downloads)
      .then(() => notify('success', '已打开下载文件夹'))
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }, [api.portal, downloads, notify])

  const handleOpenDownload = useCallback(
    (download: PortalDownload): void => {
      void handleDownloadAction('已打开文件', () => api.portal.openDownload(download.id))
    },
    [api.portal, handleDownloadAction]
  )

  const handleRevealDownload = useCallback(
    (download: PortalDownload): void => {
      void handleDownloadAction('已在文件夹中定位', () => api.portal.revealDownload(download.id))
    },
    [api.portal, handleDownloadAction]
  )

  const handleCancelDownload = useCallback(
    (download: PortalDownload): void => {
      void handleDownloadAction('已取消下载', async () => api.portal.cancelDownload(download.id))
    },
    [api.portal, handleDownloadAction]
  )

  const handleRetryDownload = useCallback(
    (download: PortalDownload): void => {
      notify('info', '正在重新发起下载')
      void api.portal
        .retryDownload(download.id)
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [api.portal, notify]
  )

  const handleRetryAllFailedDownloads = useCallback(
    async (courseId: string | null, failedDownloads: PortalDownload[]): Promise<void> => {
      if (failedDownloads.length === 0) return
      try {
        const result = await api.portal.retryFailedDownloads({
          courseId,
          downloadIds: failedDownloads.map((item) => item.id)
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
    },
    [api.portal, notify]
  )

  const handleDeleteDownload = useCallback(
    (download: PortalDownload): void => {
      void handleDownloadAction('已删除下载记录', async () => {
        await api.portal.deleteDownload(download.id)
        setDownloads((previous) => previous.filter((item) => item.id !== download.id))
      })
    },
    [api.portal, handleDownloadAction]
  )

  const handleClearDownloads = useCallback((): void => {
    void handleDownloadAction('已清除未进行中的下载记录', async () => {
      await api.portal.clearDownloads()
      setDownloads((previous) => previous.filter((item) => item.state === 'progressing'))
    })
  }, [api.portal, handleDownloadAction])

  const openPortalIntent = useCallback(
    async (url: string, getFeedback: (state: PortalState) => string): Promise<void> => {
      setPortalLaunch(null)
      setPortalOverlayOpen(true)
      const seq = portalRequestSeqRef.current
      const isCurrent = (): boolean =>
        seq === portalRequestSeqRef.current && portalOverlayOpenRef.current
      await runPortalRequest({
        isCurrent,
        prepare: () => onBeforePortalOpenRef.current(),
        waitForLayout: () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve())
            })
          ),
        open: () => api.portal.openUrl(url),
        readState: () => api.portal.state(),
        report: (state) => notify('info', getFeedback(state)),
        fail: (error) => {
          closePortal()
          notify('error', errorMessage(error))
        }
      })
    },
    [api.portal, closePortal, notify, setPortalOverlayOpen]
  )

  const handleOpenChaoxingVerification = useCallback(async (): Promise<void> => {
    const chaoxing = dataRef.current?.chaoxing
    const normalized = normalizePortalTargetUrl(chaoxing?.challengeUrl)
    const targetUrl =
      normalized && detectPortalPlatform(normalized) === 'chaoxing'
        ? normalized
        : CHAOXING_VERIFICATION_FALLBACK_URL
    setPortalVerificationBanner({
      targetUrl,
      detail: chaoxing?.lastOutcomeDetail ?? chaoxing?.detail ?? null
    })
    await openPortalIntent(targetUrl, (state) =>
      resolveTaskPortalOpenFeedback('course', state).status === 'login_required'
        ? '学习通登录状态已失效，请在官方页面重新登录'
        : '已打开学习通验证页面，完成验证后点击顶部「已完成验证，重新同步」'
    )
  }, [dataRef, openPortalIntent])

  const openPortalUrlWithFeedback = useCallback(
    async (
      rawUrl: string,
      successMessage: string,
      loginMessage = '学习通登录状态已失效，已跳转至登录页；请先完成登录'
    ): Promise<void> => {
      const safeUrl = normalizePortalTargetUrl(rawUrl)
      if (!safeUrl) {
        notify('error', '该链接不属于学习通官方域名，无法在应用内打开')
        return
      }
      await openPortalIntent(safeUrl, (state) => {
        const feedback = resolveTaskPortalOpenFeedback('course', state)
        if (feedback.status === 'error') throw new Error(feedback.message)
        return feedback.status === 'login_required' ? loginMessage : successMessage
      })
    },
    [notify, openPortalIntent]
  )

  const handlePreviewMaterial = useCallback(
    async (material: Material): Promise<void> => {
      const target = materialTarget(material)
      if (!target) {
        notify('info', '该资料没有可预览的地址，请从官方页面打开。')
        return
      }
      const previewKind = materialPreviewKind(material)
      if (previewKind === 'external' && !normalizePortalTargetUrl(target)) {
        try {
          await api.app.openExternal(target)
          notify('info', '已在系统浏览器中打开该链接')
        } catch (error) {
          notify('error', errorMessage(error))
        }
        return
      }
      await openPortalUrlWithFeedback(
        target,
        previewKind === 'external'
          ? '已在学习通官方页面打开该文件。'
          : '已打开资料预览；若浏览器不支持该文件类型，请下载后打开。',
        '学习通登录状态已失效，已跳转至登录页；请先登录后再查看资料'
      )
    },
    [api.app, notify, openPortalUrlWithFeedback]
  )

  const handleOpenTaskInPortal = useCallback(
    async (task: Task, course?: Course | null): Promise<void> => {
      const effectiveCourse =
        course ??
        (task.courseId
          ? (dataRef.current?.courses.find((item) => item.id === task.courseId) ?? null)
          : null)
      const action = getTaskPortalAction(task, effectiveCourse)
      const { kind } = action
      if (!action.target || kind === 'unavailable') {
        notify('info', action.title)
        return
      }
      lastOpenedTaskRef.current = buildRecentOpenedTaskContext(task, effectiveCourse)
      onCloseTaskDetailRef.current()
      await openPortalIntent(action.target.url, (state) => {
        const feedback = resolveTaskPortalOpenFeedback(kind, state)
        if (feedback.status === 'error') throw new Error(feedback.message)
        return feedback.message
      })
    },
    [dataRef, notify, openPortalIntent]
  )

  const handleOpenChapterInPortal = useCallback(
    async (course: Course, chapter: Chapter): Promise<void> => {
      const target =
        course.source === 'unipus'
          ? resolveChapterOfficialDestination(course, chapter).url
          : getChapterOfficialUrl(course, chapter)
      if (!target) {
        notify('error', '该章节没有可用的学习通页面地址，请先同步课程')
        return
      }
      await openPortalUrlWithFeedback(
        target,
        '已在学习通打开章节页面',
        '学习通登录状态已失效，已跳转至登录页；请先登录后再继续学习'
      )
    },
    [notify, openPortalUrlWithFeedback]
  )

  const pdfPreview = api.chaoxing?.pdfPreview
  const { openExternal } = api.app
  const chapterResourceIntent = useMemo(() => createChapterResourceIntent(), [])
  const invalidateChapterResourceIntent = useCallback((): void => {
    chapterResourceIntent.invalidate()
  }, [chapterResourceIntent])
  const handleOpenResourceInPortal = useMemo(
    () =>
      createChapterResourceOpener({
        pdfPreview,
        onOpenPdfPreview,
        openPortalUrlWithFeedback,
        openExternal,
        notify,
        intent: chapterResourceIntent
      }),
    [
      pdfPreview,
      onOpenPdfPreview,
      openPortalUrlWithFeedback,
      openExternal,
      notify,
      chapterResourceIntent
    ]
  )

  return {
    downloads,
    setDownloads,
    materialLocalFiles,
    portalLaunch,
    setPortalLaunch,
    portalOverlayOpen,
    setPortalOverlayOpen,
    portalVerificationBanner,
    setPortalVerificationBanner,
    portalOverlayOpenRef,
    lastOpenedTaskRef,
    refreshMaterialLocalFiles,
    refreshDownloads,
    recordTrackedDownload,
    closePortal,
    openPortal,
    handleLaunchHandled,
    invalidatePendingPortal,
    handleMaterialDownload,
    handleDownloadAction,
    handleOpenDownloadDirectory,
    handleOpenDownload,
    handleRevealDownload,
    handleCancelDownload,
    handleRetryDownload,
    handleRetryAllFailedDownloads,
    handleDeleteDownload,
    handleClearDownloads,
    openPortalUrlWithFeedback,
    handlePreviewMaterial,
    handleOpenTaskInPortal,
    handleOpenChapterInPortal,
    handleOpenResourceInPortal,
    handleOpenChaoxingVerification,
    invalidateChapterResourceIntent
  }
}
