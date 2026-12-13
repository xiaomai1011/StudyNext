import { normalizePortalTargetUrl } from '@shared/portal-url'
import type { AnanasPdfPreviewDto, ChapterResource } from '@shared/types'
import { errorMessage } from './format'

const ANANAS_OBJECT_ID = /^[a-zA-Z0-9_-]{8,64}$/
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'])

function getResourceExtension({ type, name }: ChapterResource): string {
  const declaredType = type?.trim().toLowerCase() ?? ''
  if (/^\.[a-z0-9]+$/.test(declaredType)) return declaredType
  return (
    name
      .trim()
      .toLowerCase()
      .match(/\.[a-z0-9]+$/)?.[0] ?? (/^[a-z0-9]+$/.test(declaredType) ? `.${declaredType}` : '')
  )
}

function isAnanasOriginUrl(rawUrl: string): boolean {
  try {
    const { hostname, pathname } = new URL(rawUrl)
    return (
      hostname === 'p.ananas.chaoxing.com' &&
      (pathname.startsWith('/star3/origin/') || pathname.startsWith('/star4/'))
    )
  } catch {
    return false
  }
}

function directResourceUrl(
  url: string | null,
  objectId: string | null,
  extension: string
): string | null {
  const isImage = IMAGE_EXTENSIONS.has(extension)
  if (url) return isImage || !isAnanasOriginUrl(url) ? url : null
  // Ananas origin URLs only support images; documents must go through status.
  return isImage && objectId
    ? `https://p.ananas.chaoxing.com/star3/origin/${objectId}${extension}`
    : null
}

interface ChapterPdfPreviewTarget {
  title: string
  pdfUrl: string
  pageCount: number | null
  canDownload: boolean
  onDownload?: () => void
  onOpenFallbackSection?: (() => void) | undefined
}

/**
 * 章节附件打开意图：每次新的打开请求都会让此前所有在途请求失效，
 * 关闭预览弹窗、打开其它预览或离开当前页签/课程时调用 invalidate()。
 */
export interface ChapterResourceIntent {
  /** 申请一个新的意图令牌，同时作废此前所有在途请求。 */
  next: () => number
  /** 作废当前所有在途请求（不发起新的打开请求）。 */
  invalidate: () => void
  isCurrent: (token: number) => boolean
}

export function createChapterResourceIntent(): ChapterResourceIntent {
  let latest = 0
  return {
    next: () => {
      latest += 1
      return latest
    },
    invalidate: () => {
      latest += 1
    },
    isCurrent: (token) => token === latest
  }
}

interface ChapterResourceOpenOptions {
  pdfPreview?: ((objectId: string) => Promise<AnanasPdfPreviewDto | null>) | undefined
  onOpenPdfPreview?: ((target: ChapterPdfPreviewTarget) => void) | undefined
  openPortalUrlWithFeedback: (url: string, message: string, loginMessage?: string) => Promise<void>
  openExternal: (url: string) => Promise<void>
  notify: (kind: 'info' | 'error', message: string) => void
  /** 可选：传入后，被更新意图取代的慢请求会静默放弃，不再打开弹窗、跳转或提示。 */
  intent?: ChapterResourceIntent | undefined
}

export function createChapterResourceOpener({
  pdfPreview,
  onOpenPdfPreview,
  openPortalUrlWithFeedback,
  openExternal,
  notify,
  intent
}: ChapterResourceOpenOptions): (
  resource: ChapterResource,
  fallbackSectionUrl?: string | null
) => Promise<void> {
  const pendingKeys = new Set<string>()

  return async (resource, fallbackSectionUrl) => {
    const { name, url } = resource
    const extension = getResourceExtension(resource)
    const objectId =
      resource.objectId && ANANAS_OBJECT_ID.test(resource.objectId) ? resource.objectId : null
    const key = objectId ?? url ?? JSON.stringify([fallbackSectionUrl, name])
    if (pendingKeys.has(key)) return
    pendingKeys.add(key)
    // 只有真正发起新请求才申请新令牌；重复点击同一附件仍然合并到在途请求。
    const token = intent ? intent.next() : null
    const isStale = (): boolean =>
      intent !== undefined && token !== null && !intent.isCurrent(token)
    const sectionUrl = normalizePortalTargetUrl(fallbackSectionUrl)

    const openResourceUrl = async (target: string): Promise<void> => {
      const portalUrl = normalizePortalTargetUrl(target)
      if (portalUrl) {
        await openPortalUrlWithFeedback(
          portalUrl,
          `已在应用内打开 ${name}`,
          '学习通登录状态已失效，已跳转至登录页；请先登录后再查看章节附件'
        )
      } else {
        await openExternal(target)
        notify('info', `已在系统浏览器中打开 ${name}`)
      }
    }

    try {
      if (objectId && !IMAGE_EXTENSIONS.has(extension) && pdfPreview) {
        let status: AnanasPdfPreviewDto | null = null
        try {
          status = await pdfPreview(objectId)
        } catch {
          // An unavailable status endpoint should not prevent opening the official section.
        }
        // 慢请求返回时用户可能已经打开其它附件、关闭弹窗或离开当前页面：静默放弃。
        if (isStale()) return
        if (status?.status === 'success' && status.pdfUrl) {
          const { pdfUrl, downloadUrl, pageCount } = status
          if (onOpenPdfPreview) {
            onOpenPdfPreview({
              title: name,
              pdfUrl,
              pageCount,
              canDownload: Boolean(downloadUrl),
              ...(sectionUrl && {
                onOpenFallbackSection: () => {
                  void openPortalUrlWithFeedback(sectionUrl, '已打开所属章节页面').catch(
                    (error: unknown) => notify('error', errorMessage(error))
                  )
                }
              }),
              ...(downloadUrl
                ? {
                    onDownload: () => {
                      void openExternal(downloadUrl).catch((err: unknown) =>
                        notify('error', errorMessage(err))
                      )
                    }
                  }
                : {})
            })
          } else {
            await openResourceUrl(pdfUrl)
          }
          return
        }
        if (status?.status === 'converting') {
          notify('info', '该资料正在转码，请稍后再试或进入章节页面查看。')
          return
        }
        if (status?.downloadUrl) {
          await openExternal(status.downloadUrl)
          notify('info', `已在系统浏览器打开「${name}」下载链接`)
          return
        }
      }

      const target = directResourceUrl(url, objectId, extension)
      if (target) {
        if (isStale()) return
        await openResourceUrl(target)
        return
      }
      if (sectionUrl) {
        if (isStale()) return
        await openPortalUrlWithFeedback(
          sectionUrl,
          `未能直接解析「${name}」在线预览，已打开所属章节页面`
        )
        return
      }
      if (isStale()) return
      notify('info', '该章节附件暂不支持直接在线预览，请点击该小节「去学习」在官方页面查看或下载。')
    } catch (error) {
      if (isStale()) return
      notify('error', errorMessage(error))
    } finally {
      pendingKeys.delete(key)
    }
  }
}
