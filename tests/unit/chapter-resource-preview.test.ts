import { describe, expect, it, vi } from 'vitest'
import {
  createChapterResourceIntent,
  createChapterResourceOpener,
  type ChapterResourceIntent
} from '../../src/renderer/src/lib/chapter-resource-preview'
import type { AnanasPdfPreviewDto, ChapterResource } from '../../src/shared/types'

const objectId = 'testObject_123'
const sectionUrl = 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=123'
const originBase = 'https://p.ananas.chaoxing.com/star3/origin'
const stalePdfUrl = `${originBase}/${objectId}.pdf`
const pdfUrl = 'https://s3.cldisk.com/test/preview.pdf'
const downloadUrl = 'https://d.ananas.chaoxing.com/download/testObject_123'

function resource(overrides: Partial<ChapterResource> = {}): ChapterResource {
  return { name: '章节讲义.pdf', type: '.pdf', size: null, url: null, objectId, ...overrides }
}

function status(overrides: Partial<AnanasPdfPreviewDto> = {}): AnanasPdfPreviewDto {
  return {
    objectId,
    filename: null,
    status: 'success',
    pdfUrl,
    downloadUrl,
    pageCount: 12,
    sizeBytes: null,
    ...overrides
  }
}

type OpenerOptions = Parameters<typeof createChapterResourceOpener>[0]

function setup(intent?: ChapterResourceIntent) {
  const callbacks = {
    pdfPreview: vi.fn<NonNullable<OpenerOptions['pdfPreview']>>().mockResolvedValue(null),
    onOpenPdfPreview: vi.fn<NonNullable<OpenerOptions['onOpenPdfPreview']>>(),
    openPortalUrlWithFeedback: vi
      .fn<OpenerOptions['openPortalUrlWithFeedback']>()
      .mockResolvedValue(),
    openExternal: vi.fn<OpenerOptions['openExternal']>().mockResolvedValue(),
    notify: vi.fn<OpenerOptions['notify']>()
  }
  return {
    ...callbacks,
    open: createChapterResourceOpener({ ...callbacks, ...(intent ? { intent } : {}) })
  }
}

describe('chapter attachment opening', () => {
  it.each([
    resource(),
    resource({ name: '课程演示.PPTX', type: null }),
    resource({ url: stalePdfUrl })
  ])('resolves $name (stored URL: $url) through Ananas and opens the PDF modal', async (file) => {
    const h = setup()
    h.pdfPreview.mockResolvedValue(status())

    await h.open(file, sectionUrl)

    expect(h.pdfPreview).toHaveBeenCalledExactlyOnceWith(objectId)
    expect(h.onOpenPdfPreview).toHaveBeenCalledExactlyOnceWith({
      title: file.name,
      pdfUrl,
      pageCount: 12,
      canDownload: true,
      onDownload: expect.any(Function),
      onOpenFallbackSection: expect.any(Function)
    })
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()

    h.onOpenPdfPreview.mock.calls[0]?.[0].onDownload?.()
    expect(h.openExternal).toHaveBeenCalledExactlyOnceWith(downloadUrl)
    h.onOpenPdfPreview.mock.calls[0]?.[0].onOpenFallbackSection?.()
    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      sectionUrl,
      expect.any(String)
    )
  })

  it('omits the download action when the preview has no download URL', async () => {
    const h = setup()
    h.pdfPreview.mockResolvedValue(status({ downloadUrl: null }))

    await h.open(resource(), 'https://fixture.invalid/section')

    expect(h.onOpenPdfPreview).toHaveBeenCalledExactlyOnceWith({
      title: '章节讲义.pdf',
      pdfUrl,
      pageCount: 12,
      canDownload: false
    })
  })

  it('reports an external download error from the modal action', async () => {
    const h = setup()
    h.pdfPreview.mockResolvedValue(status())
    h.openExternal.mockRejectedValue(new Error('浏览器不可用'))

    await h.open(resource())
    h.onOpenPdfPreview.mock.calls[0]?.[0].onDownload?.()
    await Promise.resolve()

    expect(h.notify).toHaveBeenCalledExactlyOnceWith('error', '浏览器不可用')
  })

  it('opens a resolved preview in the Portal or browser if the modal is unavailable', async () => {
    const h = setup()
    const open = createChapterResourceOpener({ ...h, onOpenPdfPreview: undefined })
    const officialPdfUrl = 'https://mooc1.chaoxing.com/test/preview.pdf'

    h.pdfPreview.mockResolvedValueOnce(status({ pdfUrl: officialPdfUrl }))
    await open(resource({ url: stalePdfUrl }), sectionUrl)
    h.pdfPreview.mockResolvedValueOnce(status())
    await open(resource({ url: stalePdfUrl }), sectionUrl)

    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      officialPdfUrl,
      expect.any(String),
      expect.any(String)
    )
    expect(h.openExternal).toHaveBeenCalledExactlyOnceWith(pdfUrl)
    expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
  })

  it.each(['exe', 'zip'])('opens the status download URL for .%s', async (ext) => {
    const h = setup()
    const file = resource({
      name: `附件.${ext}`,
      type: ext,
      url: `${originBase}/${objectId}.${ext}`
    })
    h.pdfPreview.mockResolvedValue(status({ status: 'failed', pdfUrl: null }))

    await h.open(file, sectionUrl)

    expect(h.pdfPreview).toHaveBeenCalledExactlyOnceWith(objectId)
    expect(h.openExternal).toHaveBeenCalledExactlyOnceWith(downloadUrl)
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(
      'info',
      `已在系统浏览器打开「${file.name}」下载链接`
    )
    expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
  })

  it('notifies when conversion is pending without opening a URL', async () => {
    const h = setup()
    h.pdfPreview.mockResolvedValue(status({ status: 'converting', pdfUrl: null }))

    await h.open(resource({ url: stalePdfUrl }), sectionUrl)

    expect(h.pdfPreview).toHaveBeenCalledExactlyOnceWith(objectId)
    expect(h.notify).toHaveBeenCalledExactlyOnceWith(
      'info',
      '该资料正在转码，请稍后再试或进入章节页面查看。'
    )
    expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()
  })

  it.each([null, stalePdfUrl, `https://p.ananas.chaoxing.com/star4/${objectId}/origin.pdf`])(
    'uses the section when no preview or download exists (stored URL: %s)',
    async (url) => {
      const h = setup()
      h.pdfPreview.mockResolvedValueOnce(null)

      await h.open(resource({ url }), sectionUrl)

      expect(h.pdfPreview).toHaveBeenCalledExactlyOnceWith(objectId)
      expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
        sectionUrl,
        '未能直接解析「章节讲义.pdf」在线预览，已打开所属章节页面'
      )
      expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
      expect(h.openExternal).not.toHaveBeenCalled()
    }
  )

  it('falls back without a raw error if the status request fails', async () => {
    const h = setup()
    h.pdfPreview.mockRejectedValue(new Error('offline'))

    await h.open(resource({ url: stalePdfUrl }), sectionUrl)

    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      sectionUrl,
      expect.any(String)
    )
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()
  })

  it('does not require the status API to fall back to the section', async () => {
    const h = setup()
    const open = createChapterResourceOpener({ ...h, pdfPreview: undefined })

    await open(resource({ url: stalePdfUrl }), sectionUrl)

    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      sectionUrl,
      expect.any(String)
    )
    expect(h.openExternal).not.toHaveBeenCalled()
  })

  it('gives guidance instead of opening a broken origin or an untrusted section URL', async () => {
    const h = setup()
    await h.open(
      resource({ objectId: 'invalid/id', url: stalePdfUrl }),
      'https://example.test/section'
    )

    expect(h.pdfPreview).not.toHaveBeenCalled()
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledExactlyOnceWith('info', expect.stringContaining('去学习'))
  })

  it('preserves a valid direct URL before the section fallback', async () => {
    const h = setup()
    const official = 'https://mooc1.chaoxing.com/test/document.pdf'
    const external = 'https://example.test/document.pdf'
    h.pdfPreview.mockResolvedValue(status({ status: 'success', pdfUrl: null, downloadUrl: null }))

    await h.open(resource({ url: official }), sectionUrl)
    await h.open(resource({ url: external }), sectionUrl)

    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      official,
      expect.any(String),
      expect.any(String)
    )
    expect(h.openExternal).toHaveBeenCalledExactlyOnceWith(external)
    expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
  })

  it.each([
    { name: '课程图示', type: '.PNG', url: null, expected: `${originBase}/${objectId}.png` },
    { name: '图示.JPG', type: null, url: null, expected: `${originBase}/${objectId}.jpg` },
    {
      name: '图示.JPG',
      type: 'image/jpeg',
      url: `${originBase}/stored.JPEG`,
      expected: `${originBase}/stored.JPEG`
    }
  ])('keeps the origin path for image $name', async ({ name, type, url, expected }) => {
    const h = setup()

    await h.open(resource({ name, type, url }), sectionUrl)

    expect(h.pdfPreview).not.toHaveBeenCalled()
    expect(h.openPortalUrlWithFeedback).toHaveBeenCalledExactlyOnceWith(
      expected,
      expect.any(String),
      expect.any(String)
    )
    expect(h.openExternal).not.toHaveBeenCalled()
  })

  it('coalesces repeated in-flight requests for the same object and allows retries', async () => {
    const h = setup()
    let resolveStatus!: (result: AnanasPdfPreviewDto) => void
    const pending = new Promise<AnanasPdfPreviewDto>((resolve) => {
      resolveStatus = resolve
    })
    h.pdfPreview.mockReturnValueOnce(pending)
    const file = resource({ url: stalePdfUrl })

    const first = h.open(file, sectionUrl)
    await h.open({ ...file, name: '同一附件.pdf', url: null }, sectionUrl)
    expect(h.pdfPreview).toHaveBeenCalledExactlyOnceWith(objectId)

    const otherId = 'otherObject_456'
    await h.open(resource({ objectId: otherId }), sectionUrl)
    expect(h.pdfPreview).toHaveBeenNthCalledWith(2, otherId)

    resolveStatus(status())
    await first
    expect(h.onOpenPdfPreview).toHaveBeenCalledTimes(1)

    await h.open(file, sectionUrl)
    expect(h.pdfPreview).toHaveBeenNthCalledWith(3, objectId)
  })

  it('drops a slow preview once a newer attachment intent supersedes it', async () => {
    const h = setup(createChapterResourceIntent())
    let resolveSlow!: (result: AnanasPdfPreviewDto) => void
    const slow = new Promise<AnanasPdfPreviewDto>((resolve) => {
      resolveSlow = resolve
    })
    h.pdfPreview.mockReturnValueOnce(slow)
    const slowFile = resource({ objectId: 'slowObject_123', name: '慢速讲义.pdf' })
    const fastFile = resource({ objectId: 'fastObject_456', name: '快速讲义.pdf' })

    const slowOpen = h.open(slowFile, sectionUrl)
    h.pdfPreview.mockResolvedValueOnce(status({ objectId: 'fastObject_456' }))
    await h.open(fastFile, sectionUrl)

    expect(h.onOpenPdfPreview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ title: '快速讲义.pdf', pdfUrl })
    )

    resolveSlow(status({ objectId: 'slowObject_123' }))
    await slowOpen

    // 慢请求不得覆盖新意图：不开弹窗、不跳转、不提示。
    expect(h.onOpenPdfPreview).toHaveBeenCalledTimes(1)
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()

    // 被放弃的请求仍然释放去重键，可以重新点击。
    h.pdfPreview.mockResolvedValueOnce(null)
    await h.open(slowFile, sectionUrl)
    expect(h.pdfPreview).toHaveBeenCalledTimes(3)
  })

  it('drops an in-flight preview after the intent is invalidated', async () => {
    const intent = createChapterResourceIntent()
    const h = setup(intent)
    let resolveStatus!: (result: AnanasPdfPreviewDto) => void
    const pending = new Promise<AnanasPdfPreviewDto>((resolve) => {
      resolveStatus = resolve
    })
    h.pdfPreview.mockReturnValueOnce(pending)

    const opening = h.open(resource({ url: stalePdfUrl }), sectionUrl)
    // 用户关闭预览弹窗、打开其它预览或离开当前页签/课程。
    intent.invalidate()
    resolveStatus(status())
    await opening

    expect(h.onOpenPdfPreview).not.toHaveBeenCalled()
    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.openExternal).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })

  it('drops a superseded preview that would otherwise fall back to the section', async () => {
    const intent = createChapterResourceIntent()
    const h = setup(intent)
    let resolveSlow!: (result: AnanasPdfPreviewDto | null) => void
    const slow = new Promise<AnanasPdfPreviewDto | null>((resolve) => {
      resolveSlow = resolve
    })
    h.pdfPreview.mockReturnValueOnce(slow)

    const slowOpen = h.open(resource({ objectId: 'slowObject_123' }), sectionUrl)
    intent.invalidate()
    resolveSlow(null)
    await slowOpen

    expect(h.openPortalUrlWithFeedback).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
  })
})
