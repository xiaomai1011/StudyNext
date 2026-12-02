import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BootstrapData,
  Chapter,
  ChapterResource,
  Course,
  Material,
  MaterialLocalFile,
  PortalDownload,
  Task
} from '@shared/types'
import { getChapterOfficialUrl } from '@shared/course-context'
import { materialPreviewKind, materialTarget } from '@shared/materials'
import { normalizePortalTargetUrl } from '@shared/portal-url'
import { buildRecentOpenedTaskContext, type RecentOpenedTaskContext } from '@shared/sync-feedback'
import { getTaskPortalAction, resolveTaskPortalOpenFeedback } from '@shared/task-state'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'

export interface UsePortalAndDownloadsOptions {
  api: Window['studynext']
  dataRef: React.MutableRefObject<BootstrapData | null>
  notify: (kind: ToastKind, message: string) => void
  onBeforePortalOpen: () => Promise<void> | void
  onCloseTaskDetail: () => void
}

export interface UsePortalAndDownloadsResult {
  downloads: PortalDownload[]
  setDownloads: React.Dispatch<React.SetStateAction<PortalDownload[]>>
  materialLocalFiles: MaterialLocalFile[]
  portalLaunch: string | null
  setPortalLaunch: React.Dispatch<React.SetStateAction<string | null>>
  portalOverlayOpen: boolean
  setPortalOverlayOpen: React.Dispatch<React.SetStateAction<boolean>>
  portalOverlayOpenRef: React.MutableRefObject<boolean>
  lastOpenedTaskRef: React.MutableRefObject<RecentOpenedTaskContext | null>
  refreshMaterialLocalFiles: () => void
  recordTrackedDownload: (item: PortalDownload) => void
  closePortal: () => void
  openPortal: (entryId: string) => void
  handleLaunchHandled: () => void
  handleMaterialDownload: (material: Material) => void
  handleDownloadAction: (label: string, action: () => Promise<void>) => Promise<void>
  openPortalUrlWithFeedback: (
    rawUrl: string,
    successMessage: string,
    loginMessage?: string
  ) => Promise<void>
  handlePreviewMaterial: (material: Material) => Promise<void>
  handleOpenTaskInPortal: (task: Task, course?: Course | null) => Promise<void>
  handleOpenChapterInPortal: (course: Course, chapter: Chapter) => Promise<void>
  handleOpenResourceInPortal: (resource: ChapterResource) => Promise<void>
}

export function usePortalAndDownloads({
  api,
  dataRef,
  notify,
  onBeforePortalOpen,
  onCloseTaskDetail
}: UsePortalAndDownloadsOptions): UsePortalAndDownloadsResult {
  const [downloads, setDownloads] = useState<PortalDownload[]>([])
  const [materialLocalFiles, setMaterialLocalFiles] = useState<MaterialLocalFile[]>([])
  const [portalLaunch, setPortalLaunch] = useState<string | null>(null)
  const [portalOverlayOpen, setPortalOverlayOpen] = useState(false)
  const portalOverlayOpenRef = useRef(portalOverlayOpen)
  const lastOpenedTaskRef = useRef<RecentOpenedTaskContext | null>(null)
  const onBeforePortalOpenRef = useRef(onBeforePortalOpen)
  const onCloseTaskDetailRef = useRef(onCloseTaskDetail)

  onBeforePortalOpenRef.current = onBeforePortalOpen
  onCloseTaskDetailRef.current = onCloseTaskDetail

  useEffect(() => {
    portalOverlayOpenRef.current = portalOverlayOpen
  }, [portalOverlayOpen])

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
    if (!portalOverlayOpenRef.current) return
    setPortalOverlayOpen(false)
    setPortalLaunch(null)
    void api.portal.hide().catch(() => undefined)
  }, [api.portal])

  const openPortal = useCallback((entryId: string): void => {
    void onBeforePortalOpenRef.current()
    setPortalLaunch(entryId)
    setPortalOverlayOpen(true)
  }, [])

  const handleLaunchHandled = useCallback((): void => {
    setPortalLaunch(null)
  }, [])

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
      try {
        await onBeforePortalOpenRef.current()
        setPortalLaunch(null)
        setPortalOverlayOpen(true)
        await new Promise((resolve) => setTimeout(resolve, 300))
        await api.portal.openUrl(safeUrl)
        const state = await api.portal.state()
        const feedback = resolveTaskPortalOpenFeedback('course', state)
        if (feedback.status === 'error') {
          throw new Error(feedback.message)
        }
        notify('info', feedback.status === 'login_required' ? loginMessage : successMessage)
      } catch (error) {
        setPortalOverlayOpen(false)
        void api.portal.hide().catch(() => undefined)
        notify('error', errorMessage(error))
      }
    },
    [api.portal, notify]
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
      if (!action.target || action.kind === 'unavailable') {
        notify('info', action.title)
        return
      }
      lastOpenedTaskRef.current = buildRecentOpenedTaskContext(task, effectiveCourse)
      try {
        onCloseTaskDetailRef.current()
        await onBeforePortalOpenRef.current()
        setPortalLaunch(null)
        setPortalOverlayOpen(true)
        await new Promise((resolve) => setTimeout(resolve, 300))
        await api.portal.openUrl(action.target.url)
        const state = await api.portal.state()
        const feedback = resolveTaskPortalOpenFeedback(action.kind, state)
        if (feedback.status === 'error') {
          throw new Error(feedback.message)
        }
        notify('info', feedback.message)
      } catch (error) {
        setPortalOverlayOpen(false)
        void api.portal.hide().catch(() => undefined)
        notify('error', errorMessage(error))
      }
    },
    [api.portal, dataRef, notify]
  )

  const handleOpenChapterInPortal = useCallback(
    async (course: Course, chapter: Chapter): Promise<void> => {
      const target = getChapterOfficialUrl(course, chapter)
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

  const handleOpenResourceInPortal = useCallback(
    async (resource: ChapterResource): Promise<void> => {
      const extension = resource.type?.startsWith('.')
        ? resource.type
        : resource.type
          ? `.${resource.type}`
          : (resource.name.match(/\.[^.]+$/)?.[0] ?? '')
      const target =
        resource.url ??
        (resource.objectId && extension
          ? `https://p.ananas.chaoxing.com/star3/origin/${resource.objectId}${extension}`
          : null)
      if (!target) {
        notify('info', '平台只返回了文件信息，没有可打开的下载地址')
        return
      }
      if (!normalizePortalTargetUrl(target)) {
        try {
          await api.app.openExternal(target)
          notify('info', `已在系统浏览器中打开 ${resource.name}`)
        } catch (error) {
          notify('error', errorMessage(error))
        }
        return
      }
      await openPortalUrlWithFeedback(
        target,
        `已在应用内打开 ${resource.name}`,
        '学习通登录状态已失效，已跳转至登录页；请先登录后再查看章节附件'
      )
    },
    [api.app, notify, openPortalUrlWithFeedback]
  )

  return {
    downloads,
    setDownloads,
    materialLocalFiles,
    portalLaunch,
    setPortalLaunch,
    portalOverlayOpen,
    setPortalOverlayOpen,
    portalOverlayOpenRef,
    lastOpenedTaskRef,
    refreshMaterialLocalFiles,
    recordTrackedDownload,
    closePortal,
    openPortal,
    handleLaunchHandled,
    handleMaterialDownload,
    handleDownloadAction,
    openPortalUrlWithFeedback,
    handlePreviewMaterial,
    handleOpenTaskInPortal,
    handleOpenChapterInPortal,
    handleOpenResourceInPortal
  }
}
