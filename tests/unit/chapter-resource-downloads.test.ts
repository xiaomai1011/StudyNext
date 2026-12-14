import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PORTAL_PARTITION } from '@shared/constants'
import type { PortalDownload } from '@shared/types'
import {
  assertNoActiveDownloadConflict,
  fetchChapterResourceDownloadUrl,
  uniqueFilename
} from '../../src/main/portal/download-helpers'
import { PortalService } from '../../src/main/portal/service'
import { StudyNextStore } from '../../src/main/storage/store'

const transport = vi.hoisted(() => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  return { fetch, fromPartition: vi.fn(() => ({ fetch })), request: vi.fn() }
})
vi.mock('electron', () => ({
  session: { fromPartition: transport.fromPartition },
  net: { request: transport.request }
}))

const a = 'a'.repeat(32)
const b = 'b'.repeat(32)
const referer = 'https://mooc1.chaoxing.com/mycourse/studentstudy'
const pdfReferer = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
const statusReferer = 'https://mooc1.chaoxing.com/ananas/modules/downloadfile/index.html'
const signed = 'https://d0.cldisk.com/download/file?at_=fixture-time&ak_=fixture-key'
const pdf = 'https://cdn.cldisk.com/converted.pdf'

function record(overrides: Partial<PortalDownload> = {}): PortalDownload {
  return {
    id: 'download-a',
    url: referer,
    state: 'completed',
    filename: '2.2.2-DL.zip',
    startedAt: '2026-12-10T10:30:00Z',
    completedAt: '2026-12-10T10:31:00Z',
    receivedBytes: 1,
    totalBytes: 1,
    attachmentTaskId: null,
    attachmentObjectId: a,
    attachmentFileName: 'DL.zip',
    ...overrides
  }
}

beforeEach(() => vi.resetAllMocks())

describe('Chapter resource downloads', () => {
  it('requests the original URL with the Portal login state before trying previews', async () => {
    transport.fetch.mockResolvedValueOnce(Response.json({ data: { download: signed, pdf } }))
    expect(await fetchChapterResourceDownloadUrl(a, 'deck.pptx', referer)).toEqual({
      downloadUrl: signed,
      referer: statusReferer
    })
    expect(transport.fromPartition).toHaveBeenCalledWith(PORTAL_PARTITION)
    expect(transport.fetch).toHaveBeenCalledExactlyOnceWith(
      `https://mooc1.chaoxing.com/ananas/status/${a}`,
      expect.objectContaining({
        credentials: 'include',
        cache: 'no-store',
        headers: { Referer: statusReferer }
      })
    )
  })

  it.each([
    ['tool.zip', 'download', 'd0.ananas.chaoxing.com'],
    ['setup.exe', 'download', 'd0.cldisk.com'],
    ['installer.pkg', 'http', 'd0.ananas.chaoxing.com']
  ])('upgrades the original %s URL from %s on %s', async (filename, field, host) => {
    const path = '/download/file?at_=fixture-time&ak_=fixture-key'
    transport.fetch.mockResolvedValueOnce(
      Response.json({ data: { [field]: `http://${host}${path}` } })
    )
    await expect(fetchChapterResourceDownloadUrl(a, filename, referer)).resolves.toEqual({
      downloadUrl: `https://${host}${path}`,
      referer: statusReferer
    })
    expect(transport.fetch).toHaveBeenCalledTimes(1)
  })

  it.each([
    'http://cldisk.com/a.zip',
    'http://evil.example.com/a.zip',
    'http://user@d0.cldisk.com/download/a.zip',
    'http://d0.cldisk.com:8080/download/a.zip'
  ])('rejects unsafe original URLs: %s', async (download) => {
    transport.fetch
      .mockResolvedValueOnce(Response.json({ download }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    await expect(fetchChapterResourceDownloadUrl(a, 'a.zip', referer)).rejects.toMatchObject({
      code: 'CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE'
    })
  })

  it('skips a preview URL and an unsafe alias in favor of a later original URL', async () => {
    transport.fetch.mockResolvedValueOnce(
      Response.json({
        download: pdf,
        downloadUrl: 'http://cldisk.com/a.zip',
        download_url: signed,
        pdf
      })
    )
    await expect(fetchChapterResourceDownloadUrl(a, 'a.zip', referer)).resolves.toEqual({
      downloadUrl: signed,
      referer: statusReferer
    })
  })

  it.each([
    [302, signed, signed],
    [302, signed.replace('https:', 'http:'), signed],
    [307, '/ananas/file/download/a.zip', 'https://mooc1.chaoxing.com/ananas/file/download/a.zip']
  ])(
    'accepts a signed or official download redirect (HTTP %i, %s)',
    async (status, location, expected) => {
      transport.fetch
        .mockResolvedValueOnce(Response.json({ status: 'success' }))
        .mockResolvedValueOnce(new Response(null, { status, headers: { Location: location } }))
      const result = await fetchChapterResourceDownloadUrl(a, 'a.zip', referer)
      expect(result.downloadUrl).toBe(expected)
      expect(transport.fetch).toHaveBeenCalledTimes(2)
      expect(transport.fetch).toHaveBeenLastCalledWith(
        result.referer,
        expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal) })
      )
    }
  )

  it.each([
    'https://passport2.chaoxing.com/login',
    'https://d0.cldisk.com/login',
    'https://evil.example.com/download/a.zip',
    'https://cldisk.com/download/a.zip'
  ])('rejects attachment redirects to %s without following them', async (location) => {
    transport.fetch
      .mockResolvedValueOnce(Response.json({ status: 'success' }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: location } }))
    await expect(fetchChapterResourceDownloadUrl(a, 'a.zip', referer)).rejects.toMatchObject({
      code: 'CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE'
    })
    expect(transport.fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    [signed.replace('https:', 'http:'), true],
    ['https://passport2.chaoxing.com/login', false]
  ])(
    'validates the first redirect via net.request if Electron fetch cancels it: %s',
    async (location, allowed) => {
      transport.fetch
        .mockResolvedValueOnce(Response.json({ status: 'success' }))
        .mockRejectedValueOnce(new TypeError('Redirect was cancelled'))
      const request = new EventEmitter()
      const abort = vi.fn(() => request.emit('close'))
      const followRedirect = vi.fn()
      transport.request.mockReturnValueOnce(
        Object.assign(request, {
          abort,
          followRedirect,
          end: () => request.emit('redirect', 302, 'GET', location)
        })
      )

      const result = fetchChapterResourceDownloadUrl(a, 'a.zip', referer)
      if (allowed) {
        await expect(result).resolves.toMatchObject({ downloadUrl: signed })
      } else {
        await expect(result).rejects.toMatchObject({
          code: 'CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE'
        })
      }
      expect(transport.request).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          url: expect.stringMatching(
            /^https:\/\/mooc1\.chaoxing\.com\/mooc-ans\/ueditorupload\/read\?/
          ),
          session: { fetch: transport.fetch },
          credentials: 'include',
          headers: { Referer: referer },
          redirect: 'manual'
        })
      )
      expect(abort).toHaveBeenCalledOnce()
      expect(followRedirect).not.toHaveBeenCalled()
    }
  )

  it('falls back to btnDown instead of treating a PPTX preview PDF as the original', async () => {
    transport.fetch
      .mockResolvedValueOnce(Response.json({ pdf, src: pdf }))
      .mockResolvedValueOnce(
        new Response(`<a class="btnDown" href="${signed.replace('&', '&amp;')}">下载</a>`)
      )
    const result = await fetchChapterResourceDownloadUrl(a, 'slides.pptx', referer)
    expect(result.downloadUrl).toBe(signed)
    expect(new URL(result.referer).pathname).toBe('/mooc-ans/ueditorupload/read')
    expect(new URL(result.referer).searchParams.get('objectId')).toBe(a)
    expect(transport.fetch).toHaveBeenLastCalledWith(
      result.referer,
      expect.objectContaining({
        headers: { Referer: referer }
      })
    )
  })

  it('only accepts the converted PDF as the last resort for a .pdf file', async () => {
    for (const filename of ['slides.pptx', 'slides.PDF']) {
      transport.fetch
        .mockResolvedValueOnce(Response.json({ pdf }))
        .mockResolvedValueOnce(new Response(null, { status: 404 }))
      const result = fetchChapterResourceDownloadUrl(a, filename, referer)
      if (filename.endsWith('.pptx')) {
        await expect(result).rejects.toMatchObject({
          code: 'CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE'
        })
      } else {
        await expect(result).resolves.toEqual({ downloadUrl: pdf, referer: pdfReferer })
        expect(transport.fetch).toHaveBeenNthCalledWith(
          3,
          `https://mooc1.chaoxing.com/ananas/status/${a}`,
          expect.objectContaining({ headers: { Referer: pdfReferer } })
        )
      }
    }
  })

  it('validates objectIds and reports authorization failures without signed URL details', async () => {
    await expect(
      fetchChapterResourceDownloadUrl('../invalid', 'a.zip', referer)
    ).rejects.toMatchObject({
      code: 'CHAPTER_RESOURCE_INVALID_OBJECT_ID'
    })
    expect(transport.fetch).not.toHaveBeenCalled()
    transport.fetch
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
    await expect(fetchChapterResourceDownloadUrl(a, 'a.zip', referer)).rejects.toThrow('登录状态')
  })

  it('guards active transfers by objectId, not by filename or a task attachment record', () => {
    const active = [record({ state: 'progressing' })]
    expect(() =>
      assertNoActiveDownloadConflict(active, null, {
        taskId: null,
        objectId: a,
        fileName: 'renamed.zip'
      })
    ).toThrow()
    expect(() =>
      assertNoActiveDownloadConflict(active, null, {
        taskId: null,
        objectId: b,
        fileName: 'DL.zip'
      })
    ).not.toThrow()
    expect(() =>
      assertNoActiveDownloadConflict(active, null, {
        taskId: 'task',
        objectId: a,
        fileName: 'DL.zip'
      })
    ).not.toThrow()
  })

  it('re-signs failed chapter resources after restart instead of retrying the persisted display URL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-chapter-retry-'))
    const store = new StudyNextStore(join(dir, 'workspace.sqlite'))
    try {
      const course = store.upsertProviderCourse({
        externalId: '1:2',
        name: '课程',
        teacher: '',
        sourceUrl: referer
      }).course
      store.upsertSnapshotChapter(
        {
          courseId: course.id,
          externalId: 'chapter',
          title: '章节',
          sortOrder: 1,
          progress: 0,
          sections: [
            {
              number: '2.2.2',
              title: '小节',
              pendingCount: 0,
              completed: false,
              locked: false,
              sourceUrl: referer,
              resources: [{ name: 'DL.zip', objectId: a, size: null, type: '.zip', url: null }]
            }
          ]
        },
        'chaoxing'
      )
      const failed = record({ state: 'interrupted' })
      store.upsertDownload(failed)
      const restarted = new PortalService(store, () => null)
      const dispatch = vi
        .spyOn(restarted, 'downloadFile')
        .mockResolvedValue(record({ state: 'progressing' }))
      transport.fetch.mockResolvedValueOnce(
        Response.json({ downloadUrl: signed.replace('https:', 'http:') })
      )
      await expect(restarted.retryDownload(failed.id)).resolves.toMatchObject({
        state: 'progressing'
      })
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(
        signed,
        failed.filename,
        statusReferer,
        null,
        {
          allowCdn: true,
          chapterResource: { objectId: a, fileName: 'DL.zip' }
        }
      )
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('finds and verifies an older download for the exact objectId and never overwrites a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-chapter-'))
    const store = new StudyNextStore(join(dir, 'workspace.sqlite'))
    try {
      const savePath = join(dir, '2.2.2-DL.zip')
      writeFileSync(savePath, 'original')
      store.upsertDownload(record({ savePath }))
      for (let index = 0; index < 101; index += 1) {
        store.upsertDownload(
          record({
            id: `unrelated-${index}`,
            attachmentTaskId: 'task',
            startedAt: '2026-12-11T10:30:00Z'
          })
        )
      }
      expect(store.listDownloads().some((item) => item.id === 'download-a')).toBe(false)
      const portal = new PortalService(store, () => null)
      expect(portal.getChapterResourceLocalFile(a)).toEqual({
        filename: '2.2.2-DL.zip',
        savePath,
        fileSize: 8
      })
      expect(portal.getChapterResourceLocalFile(b)).toBeNull()
      expect(uniqueFilename(dir, '2.2.2-DL.zip')).toBe('2.2.2-DL (1).zip')
      expect(uniqueFilename(dir, '2.2.4-DL.zip')).toBe('2.2.4-DL.zip')
      writeFileSync(savePath, '')
      expect(portal.getChapterResourceLocalFile(a)).toBeNull()
    } finally {
      store.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
