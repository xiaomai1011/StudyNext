import { EventEmitter } from 'node:events'
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PortalService } from '../../src/main/portal/service'
import { StudyNextStore } from '../../src/main/storage/store'
import { normalizeFilenameKey, uniqueFilename } from '../../src/main/portal/download-helpers'
import { partialDownloadPath } from '../../src/main/portal/download-recovery'
import { runBatchMaterialDownloads } from '../../src/main/materials/batch-download'
import type { Material } from '../../src/shared/types'
import { UNIPUS_PORTAL_PARTITION } from '../../src/shared/constants'

const { fromPartition, netRequest, getPath } = vi.hoisted(() => ({
  fromPartition: vi.fn(),
  netRequest: vi.fn(),
  getPath: vi.fn()
}))
vi.mock('node:fs', { spy: true })
vi.mock('electron', () => ({
  app: { getPath },
  BrowserWindow: class {},
  WebContentsView: class {},
  dialog: {},
  net: { request: netRequest },
  session: { fromPartition },
  shell: {}
}))

function fixture(platform: 'chaoxing' | 'unipus' = 'chaoxing', maxActiveNetworkDownloads = 2) {
  const store = new StudyNextStore(':memory:')
  const portal = new PortalService(store, () => null, { maxActiveNetworkDownloads })
  const session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    webRequest: {
      onBeforeRequest:
        vi.fn<
          (
            filter: Electron.WebRequestFilter,
            listener: (
              details: Pick<Electron.OnBeforeRequestListenerDetails, 'url' | 'method' | 'id'>,
              callback: (response: Electron.CallbackResponse) => void
            ) => void
          ) => void
        >(),
      onBeforeSendHeaders:
        vi.fn<
          (
            filter: Electron.WebRequestFilter,
            listener: (
              details: Pick<Electron.OnBeforeSendHeadersListenerDetails, 'url' | 'requestHeaders'>,
              callback: (response: Electron.BeforeSendResponse) => void
            ) => void
          ) => void
        >(),
      onCompleted:
        vi.fn<
          (
            filter: Electron.WebRequestFilter,
            listener: (
              details: Pick<
                Electron.OnCompletedListenerDetails,
                'url' | 'method' | 'id' | 'statusCode'
              >
            ) => void
          ) => void
        >(),
      onErrorOccurred:
        vi.fn<
          (
            filter: Electron.WebRequestFilter,
            listener: (
              details: Pick<
                Electron.OnErrorOccurredListenerDetails,
                'url' | 'method' | 'id' | 'error'
              >
            ) => void
          ) => void
        >()
    }
  })
  fromPartition.mockReturnValue(session)
  const lesson =
    platform === 'chaoxing'
      ? 'https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=fixture'
      : 'https://uai.unipus.cn/app/cmgt/resource-detail/fixture'
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => unknown) => void>(),
    close: vi.fn(),
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    isDestroyed: vi.fn(() => false),
    isLoading: vi.fn(() => false),
    loadURL: vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined),
    getURL: vi.fn((): string => lesson),
    mainFrame: { framesInSubtree: [] }
  })
  const view = { webContents: contents, setVisible: vi.fn(), setBounds: vi.fn() }
  portal['view'] = view as unknown as Electron.WebContentsView
  portal['viewPlatform'] = platform
  portal['attachSecurityHandlers'](portal['view'])
  if (platform === 'chaoxing') portal['configureSession']()
  contents.emit('did-start-loading')
  contents.emit('did-stop-loading')
  return { portal, contents, store, session, lesson }
}

afterEach(() => vi.useRealTimers())

const downloadUrl = 'https://mooc1.chaoxing.com/fixture.pdf'

class MockDownloadRequest extends EventEmitter {
  setHeader = vi.fn()
  end = vi.fn()
  abort = vi.fn(() => this.emit('abort'))

  respond(headers: Record<string, string | string[]> = {}): PassThrough {
    const response = Object.assign(new PassThrough(), {
      statusCode: 200,
      headers: { 'content-type': 'application/pdf', ...headers }
    })
    this.emit('response', response)
    return response
  }
}

function downloadFixture(maxActiveNetworkDownloads?: number, platform?: 'chaoxing' | 'unipus') {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-portal-downloads-'))
  const base = fixture(platform, maxActiveNetworkDownloads)
  getPath.mockReturnValue(dir)
  base.store.updateSettings({ downloadDirectory: dir })
  const requests: MockDownloadRequest[] = []
  netRequest.mockImplementation(() => {
    const request = new MockDownloadRequest()
    requests.push(request)
    return request
  })
  return {
    ...base,
    dir,
    requests,
    cleanup: () => {
      base.portal.destroy()
      base.store.close()
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      netRequest.mockReset()
      getPath.mockReset()
    }
  }
}

describe('portal downloads', () => {
  it('normalizes Windows reservation keys and sanitizes device names, spaces and dots', () => {
    const { dir, cleanup } = downloadFixture()
    try {
      const reservations = new Set([normalizeFilenameKey('Notes.pdf', true)])
      expect(uniqueFilename(dir, 'notes.pdf', reservations, true)).toBe('notes (1).pdf')
      expect(uniqueFilename(dir, 'notes.pdf', new Set(['Notes.pdf']), false)).toBe('notes.pdf')
      expect(uniqueFilename(dir, 'CON.pdf')).toBe('_CON.pdf')
      expect(uniqueFilename(dir, 'nul')).toBe('_nul')
      expect(uniqueFilename(dir, 'com1.old.pdf')).toBe('_com1.old.pdf')
      expect(uniqueFilename(dir, 'report. ')).toBe('report')
      expect(uniqueFilename(dir, 'report . .pdf')).toBe('report.pdf')
      expect(uniqueFilename(dir, `${'a'.repeat(135)}  aaaaa.pdf`)).toBe(`${'a'.repeat(135)}.pdf`)
    } finally {
      cleanup()
    }
  })

  it('renames a generic transfer from its response header and only releases its active name', async () => {
    const { portal, dir, requests, cleanup } = downloadFixture()
    try {
      writeFileSync(join(dir, '实验7.docx'), 'existing')
      const initial = await portal.downloadFile(downloadUrl, 'download')
      const response = requests[0]?.respond({
        'content-disposition': "attachment; filename*=UTF-8''%E5%AE%9E%E9%AA%8C7.docx"
      })
      const filename = '实验7 (1).docx'
      const savePath = join(dir, filename)
      expect(portal.listDownloads()[0]).toMatchObject({ id: initial.id, filename, savePath })
      expect(portal['reservedFilenames']).toEqual(new Set([normalizeFilenameKey(filename)]))
      const next = await portal.downloadFile(downloadUrl, 'download')
      expect(next.filename).toBe('download')

      response?.end('server file')
      await vi.waitFor(() =>
        expect(portal.listDownloads().find(({ id }) => id === initial.id)).toMatchObject({
          state: 'completed',
          filename,
          savePath
        })
      )
      expect(readFileSync(savePath, 'utf8')).toBe('server file')
      expect(readFileSync(join(dir, '实验7.docx'), 'utf8')).toBe('existing')
      expect(portal['reservedFilenames']).toEqual(new Set(['download']))
    } finally {
      cleanup()
    }
  })

  it('captures native downloads from the Unipus partition exactly once', () => {
    const { portal, lesson, session, cleanup } = downloadFixture(undefined, 'unipus')
    try {
      portal['ensureUnipusDownloadHandler']()
      expect(fromPartition).toHaveBeenLastCalledWith(UNIPUS_PORTAL_PARTITION, { cache: false })
      expect(session.listenerCount('will-download')).toBe(1)
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => '教材.pdf',
        getURL: () => lesson,
        getReceivedBytes: () => 10,
        getTotalBytes: () => 20,
        setSavePath: vi.fn(),
        cancel: vi.fn()
      })
      session.emit('will-download', {}, item)
      expect(item.setSavePath).toHaveBeenCalledOnce()
      expect(portal.listDownloads()).toMatchObject([{ filename: '教材.pdf', state: 'progressing' }])
      item.emit('done', {}, 'completed')
      expect(portal.listDownloads()).toMatchObject([{ filename: '教材.pdf', state: 'completed' }])
    } finally {
      cleanup()
    }
    expect(session.listenerCount('will-download')).toBe(0)
  })

  it.each(['link', 'copy'])(
    'publishes by %s without overwriting an intervening file',
    async (mode) => {
      const { portal, dir, requests, cleanup } = downloadFixture()
      try {
        if (mode === 'copy') {
          vi.mocked(linkSync).mockImplementationOnce(() => {
            throw Object.assign(new Error('hard links unavailable'), { code: 'EPERM' })
          })
        }
        const item = await portal.downloadFile(downloadUrl, 'notes.pdf')
        const partPath = partialDownloadPath(dir, item.id)
        const finalPath = join(dir, item.filename)
        const response = requests[0]?.respond()
        expect(existsSync(partPath)).toBe(true)
        expect(existsSync(finalPath)).toBe(false)
        writeFileSync(finalPath, 'user content')
        response?.end('downloaded content')
        const published = join(dir, 'notes (1).pdf')
        await vi.waitFor(() =>
          expect(portal.listDownloads()[0]).toMatchObject({
            state: 'completed',
            filename: 'notes (1).pdf',
            savePath: published
          })
        )
        expect(readFileSync(finalPath, 'utf8')).toBe('user content')
        expect(readFileSync(published, 'utf8')).toBe('downloaded content')
        expect(existsSync(partPath)).toBe(false)
      } finally {
        vi.mocked(linkSync).mockReset()
        cleanup()
      }
    }
  )

  it('removes an owned partial on failure but preserves a user file at the final path', async () => {
    const { portal, dir, requests, cleanup } = downloadFixture()
    try {
      const item = await portal.downloadFile(downloadUrl, 'notes.pdf')
      const partPath = partialDownloadPath(dir, item.id)
      const response = requests[0]?.respond()
      expect(existsSync(partPath)).toBe(true)
      const finalPath = join(dir, item.filename)
      writeFileSync(finalPath, 'user content')
      response?.destroy(new Error('disconnected'))
      await vi.waitFor(() => expect(portal.listDownloads()[0]?.state).toBe('interrupted'))
      expect(readFileSync(finalPath, 'utf8')).toBe('user content')
      expect(existsSync(partPath)).toBe(false)
    } finally {
      cleanup()
    }
  })

  it('cannot overwrite or remove a partial it never created', async () => {
    const { portal, dir, requests, cleanup } = downloadFixture()
    try {
      const item = await portal.downloadFile(downloadUrl, 'notes.pdf')
      const partPath = partialDownloadPath(dir, item.id)
      writeFileSync(partPath, 'existing')
      requests[0]?.respond().end('downloaded content')
      expect(portal.listDownloads()[0]?.state).toBe('interrupted')
      expect(readFileSync(partPath, 'utf8')).toBe('existing')
      expect(existsSync(join(dir, item.filename))).toBe(false)
    } finally {
      cleanup()
    }
  })

  it('shares two live slots between batches and cancels a queued transfer without starting it', async () => {
    const { portal, requests, cleanup } = downloadFixture(2)
    const materials: Material[] = Array.from({ length: 6 }, (_, index) => ({
      id: `material-${index}`,
      courseId: 'course',
      externalId: `file-${index}`,
      name: `file-${index}.pdf`,
      kind: 'file',
      fileType: 'pdf',
      size: null,
      url: null,
      sourceUrl: downloadUrl,
      folderPath: null,
      source: 'chaoxing',
      updatedAt: '2026-01-01'
    }))
    try {
      const enqueue = (material: Material) => portal.downloadFile(downloadUrl, material.name)
      const [first, second] = await Promise.all([
        runBatchMaterialDownloads({ targets: materials.slice(0, 3), skipped: [] }, enqueue),
        runBatchMaterialDownloads({ targets: materials.slice(3), skipped: [] }, enqueue)
      ])
      expect(first.started).toHaveLength(3)
      expect(second.started).toHaveLength(3)
      expect(requests).toHaveLength(2)
      const cancelled = first.started[2]
      if (!cancelled) throw new Error('Missing queued download')
      portal.cancelDownload(cancelled.downloadId)
      expect(portal.listDownloads().find((item) => item.id === cancelled.downloadId)?.state).toBe(
        'cancelled'
      )
      expect(portal['reservedFilenames'].has(normalizeFilenameKey(cancelled.filename))).toBe(false)
      for (let index = 0; index < 5; index += 1) {
        expect(requests).toHaveLength(Math.min(index + 2, 5))
        requests[index]?.respond().end('data')
        await vi.waitFor(() =>
          expect(portal.listDownloads().filter((item) => item.state === 'completed')).toHaveLength(
            index + 1
          )
        )
      }
      expect(requests).toHaveLength(5)
      expect(portal.listDownloads().find((item) => item.id === cancelled.downloadId)?.state).toBe(
        'cancelled'
      )
    } finally {
      cleanup()
    }
  })

  it('protects an interrupted live native item and releases tracking even when the record is gone', () => {
    const { portal, session, cleanup } = downloadFixture()
    const nativeItem = () =>
      Object.assign(new EventEmitter(), {
        getFilename: () => 'notes.pdf',
        getURL: () => downloadUrl,
        getReceivedBytes: () => 10,
        getTotalBytes: () => 20,
        setSavePath: vi.fn(),
        cancel: vi.fn()
      })
    try {
      const first = nativeItem()
      session.emit('will-download', {}, first)
      first.emit('updated', {}, 'interrupted')
      const record = portal.listDownloads()[0]
      if (!record) throw new Error('Missing native record')
      expect(record.state).toBe('interrupted')
      expect(() => portal.deleteDownload(record.id)).toThrow(
        expect.objectContaining({ code: 'DOWNLOAD_BUSY' })
      )
      portal.clearDownloads()
      expect(portal.listDownloads()).toEqual([record])
      first.emit('done', {}, 'interrupted')
      portal.clearDownloads()
      expect(portal.listDownloads()).toEqual([])

      const second = nativeItem()
      session.emit('will-download', {}, second)
      const missing = portal.listDownloads()[0]
      if (!missing) throw new Error('Missing native record')
      expect(missing.filename).toBe(record.filename)
      portal.cancelDownload(missing.id)
      portal['downloads'].delete(missing.id)
      second.emit('done', {}, 'interrupted')
      expect(portal['downloadItems'].size).toBe(0)
      expect(portal['cancelledDownloads'].size).toBe(0)
      expect(portal['reservedFilenames'].size).toBe(0)
    } finally {
      cleanup()
    }
  })
})

describe('Chaoxing preview transport', () => {
  it.each(['will-navigate', 'will-redirect', 'popup'] as const)(
    'hands off a CDN file through %s without loading or blocking the Portal',
    (navigation) => {
      const { portal, contents, requests, cleanup } = downloadFixture()
      try {
        const url = 'https://d0.cldisk.com/download/abc?at_=1&ak_=2&fn=实验7.docx'
        contents.emit('did-start-loading')
        if (navigation === 'popup') {
          const handler = contents.setWindowOpenHandler.mock.lastCall?.[0]
          expect(handler?.({ url })).toEqual({ action: 'deny' })
        } else {
          const preventDefault = vi.fn()
          contents.emit(navigation, { url, isMainFrame: true, preventDefault })
          expect(preventDefault).toHaveBeenCalledOnce()
        }
        expect(contents.loadURL).not.toHaveBeenCalled()
        expect(portal.getState()).toMatchObject({
          state: 'ready',
          error: null,
          navigationLog: [
            {
              action: 'open',
              url: 'https://d0.cldisk.com/download/abc',
              allowed: true,
              reason: '已自动接管至应用内下载管理'
            }
          ]
        })
        expect(requests).toHaveLength(1)
        expect(portal.listDownloads()).toMatchObject([
          { filename: '实验7.docx', state: 'progressing' }
        ])
      } finally {
        cleanup()
      }
    }
  )

  it('uses the upgraded official preview referer for an HTTP CDN download with no filename', () => {
    const { portal, contents, requests, cleanup } = downloadFixture()
    try {
      const referer = 'http://mooc1.chaoxing.com/mooc-ans/ueditorupload/read?fileOriName=实验7.docx'
      const handoffUrl = 'https://d0.cldisk.com/download/abc'
      contents.getURL.mockReturnValue(referer)
      const preventDefault = vi.fn()
      contents.emit('will-navigate', { url: handoffUrl.replace('https:', 'http:'), preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      expect(requests).toHaveLength(1)
      expect(portal['cdnReferers'].get(handoffUrl)).toBe(
        new URL(referer.replace('http:', 'https:')).href
      )
      expect(portal.listDownloads()).toMatchObject([{ filename: '实验7.docx' }])
    } finally {
      cleanup()
    }
  })

  it('surfaces a rejected handoff without blocking the Portal or leaving a download record', async () => {
    const { portal, contents, requests, cleanup } = downloadFixture()
    try {
      portal.suspendWritesForAccountSwitch()
      const preventDefault = vi.fn()
      contents.emit('will-navigate', {
        url: 'https://d0.cldisk.com/download/abc',
        preventDefault
      })
      expect(preventDefault).toHaveBeenCalledOnce()
      await vi.waitFor(() =>
        expect(portal.getState()).toMatchObject({
          state: 'ready',
          error: '正在切换学习通账号，已停止下载'
        })
      )
      expect(requests).toHaveLength(0)
      expect(portal.listDownloads()).toEqual([])
    } finally {
      cleanup()
    }
  })

  it.each(['https://media.cldisk.com/preview', 'https://evil.invalid/download/a.docx'])(
    'blocks top-level redirects to %s without starting a download',
    (url) => {
      const { portal, contents, requests, cleanup } = downloadFixture()
      try {
        const preventDefault = vi.fn()
        contents.emit('will-redirect', { url, isMainFrame: true, preventDefault })
        expect(preventDefault).toHaveBeenCalledOnce()
        expect(portal.getState().state).toBe('blocked')
        expect(requests).toHaveLength(0)
        expect(portal.listDownloads()).toEqual([])
      } finally {
        cleanup()
      }
    }
  )

  it('isolates both Electron 45 and positional subframe redirects from top-level navigation', () => {
    const { portal, contents, store } = fixture()
    try {
      const allowed = vi.fn()
      const denied = vi.fn()
      contents.emit(
        'will-redirect',
        { isMainFrame: false, url: 'https://media.cldisk.com/preview', preventDefault: allowed },
        'https://invalid.example',
        false,
        true
      )
      contents.emit(
        'will-redirect',
        { preventDefault: denied },
        'https://fixture.invalid/frame',
        false,
        false
      )
      expect(allowed).not.toHaveBeenCalled()
      expect(denied).toHaveBeenCalledOnce()
      expect(contents.loadURL).not.toHaveBeenCalled()
      expect(portal.getState()).toMatchObject({
        state: 'ready',
        navigationLog: [
          { action: 'blocked', allowed: false, reason: '子框架跳转目标不在允许范围内' }
        ]
      })
      for (const name of ['will-frame-navigate', 'will-redirect']) {
        for (const host of ['mooc1.chaoxing.com', 'www.xuexitong.com', 'media.cldisk.com']) {
          const preventDefault = vi.fn()
          contents.emit(name, { isMainFrame: false, url: `http://${host}/preview`, preventDefault })
          expect(preventDefault).not.toHaveBeenCalled()
        }
        const preventDefault = vi.fn()
        contents.emit(name, {
          isMainFrame: false,
          url: 'https://fixture.invalid/frame',
          preventDefault
        })
        expect(preventDefault).toHaveBeenCalledOnce()
        expect(portal.getState().state).toBe('ready')
      }
      expect(contents.loadURL).not.toHaveBeenCalled()

      store.updateSettings({ trustedSsoDomains: ['cldisk.com'] })
      const main = vi.fn()
      contents.emit(
        'will-redirect',
        { preventDefault: main },
        'http://i.chaoxing.com/base',
        false,
        true
      )
      expect(main).toHaveBeenCalledOnce()
      expect(contents.loadURL).toHaveBeenCalledExactlyOnceWith('https://i.chaoxing.com/base')
      contents.emit('will-redirect', {
        isMainFrame: true,
        url: 'https://media.cldisk.com/preview',
        preventDefault: main
      })
      expect(main).toHaveBeenCalledTimes(2)
      expect(portal.getState().state).toBe('blocked')
    } finally {
      store.close()
    }
  })

  it('extends the only request hook and tracks redirected upload success, error and teardown', async () => {
    const { portal, session, store } = fixture()
    try {
      portal['configureSession']()
      const hook = session.webRequest.onBeforeRequest
      expect(hook).toHaveBeenCalledOnce()
      expect(hook.mock.lastCall?.[0].urls).toEqual(
        expect.arrayContaining(
          ['chaoxing.com', 'xuexitong.com', 'cldisk.com'].flatMap((host) => [
            `http://${host}/*`,
            `http://*.${host}/*`
          ])
        )
      )
      const before = hook.mock.lastCall?.[1]
      if (!before) throw new Error('Missing request listener')
      for (const [input, expected] of [
        ['http://chaoxing.com/ananas/video', 'https://chaoxing.com/ananas/video'],
        ['http://www.xuexitong.com/picture', 'https://www.xuexitong.com/picture'],
        ['http://media.cldisk.com:80/picture?size=1', 'https://media.cldisk.com/picture?size=1'],
        ['http://media.cldisk.com:81/picture', null],
        ['http://user@cldisk.com/picture', null],
        ['http://-media.cldisk.com/picture', null],
        ['http://cldisk.com.example/picture', null]
      ] as const) {
        const callback = vi.fn()
        before({ url: input, method: 'GET', id: 1 }, callback)
        expect(callback).toHaveBeenCalledExactlyOnceWith(expected ? { redirectURL: expected } : {})
      }
      const complete = session.webRequest.onCompleted.mock.lastCall?.[1]
      const fail = session.webRequest.onErrorOccurred.mock.lastCall?.[1]
      if (!complete || !fail) throw new Error('Missing completion listeners')
      const emit = vi.spyOn(portal, 'emitUpload' as never)
      const request = {
        url: 'https://mooc1.chaoxing.com/upload-ans/ueditorupload/file',
        method: 'POST',
        id: 2
      }
      const callback = vi.fn()
      before({ ...request, url: request.url.replace('https:', 'http:') }, callback)
      expect(callback).toHaveBeenCalledExactlyOnceWith({ redirectURL: request.url })
      expect(portal.canSwitchAccount().ok).toBe(true)
      before(request, vi.fn())
      before(request, vi.fn())
      expect(portal.canSwitchAccount().ok).toBe(false)
      expect(emit).toHaveBeenCalledOnce()
      const redirectedUrl = 'https://mooc1.chaoxing.com/upload-confirmation'
      expect(session.webRequest.onCompleted.mock.lastCall?.[0]).toEqual({ urls: ['*://*/*'] })
      expect(session.webRequest.onErrorOccurred.mock.lastCall?.[0]).toEqual({ urls: ['*://*/*'] })
      complete({ ...request, url: redirectedUrl, method: 'GET', statusCode: 200 })
      fail({ ...request, error: 'duplicate' })
      expect(portal.canSwitchAccount().ok).toBe(true)
      expect(emit).toHaveBeenCalledTimes(2)
      before({ ...request, id: 3 }, vi.fn())
      fail({ ...request, id: 3, url: redirectedUrl, method: 'GET', error: 'failed' })
      expect(portal.canSwitchAccount().ok).toBe(true)
      const capture = portal.beginUploadCapture().waitForCompletion()
      before({ ...request, id: 4 }, vi.fn())
      portal.destroy()
      expect(portal.canSwitchAccount().ok).toBe(true)
      expect(emit).toHaveBeenCalledTimes(5)
      await expect(capture).resolves.toBeNull()
    } finally {
      store.close()
    }
  })

  it('preserves the page Referer regardless of casing and honors explicit download overrides', () => {
    const { portal, session, store } = fixture()
    try {
      const send = session.webRequest.onBeforeSendHeaders.mock.lastCall?.[1]
      if (!send) throw new Error('Missing header listener')
      const url = 'https://media.cldisk.com/fixture.pdf'
      const ref = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
      const callback = vi.fn()
      send({ url, requestHeaders: { referer: ref } }, callback)
      expect(callback).toHaveBeenLastCalledWith({ requestHeaders: { referer: ref } })
      send({ url, requestHeaders: { Referer: ref } }, callback)
      expect(callback).toHaveBeenLastCalledWith({ requestHeaders: { Referer: ref } })
      send({ url, requestHeaders: { referer: '' } }, callback)
      expect(callback).toHaveBeenLastCalledWith({
        requestHeaders: { Referer: 'https://mooc1.chaoxing.com/' }
      })
      portal['cdnReferers'].set(url, 'https://mooc1.chaoxing.com/download')
      send({ url, requestHeaders: { referer: ref } }, callback)
      expect(callback).toHaveBeenLastCalledWith({
        requestHeaders: { Referer: 'https://mooc1.chaoxing.com/download' }
      })
    } finally {
      store.close()
    }
  })

  it.each(['did-stop-loading', 'did-finish-load', 'destroyed', 'timeout'])(
    'settles ERR_ABORTED on %s and removes temporary listeners',
    async (end) => {
      vi.useFakeTimers()
      const { portal, contents, store, lesson } = fixture()
      try {
        const baseline = ['did-stop-loading', 'did-finish-load', 'destroyed'].map((name) =>
          contents.listenerCount(name)
        )
        contents.loadURL.mockRejectedValueOnce(new Error('ERR_ABORTED (-3)'))
        contents.isLoading.mockReturnValue(true)
        const opening = portal.openUrl(lesson)
        await Promise.resolve()
        expect(contents.listenerCount('did-finish-load')).toBe(1)
        if (end === 'destroyed') contents.isDestroyed.mockReturnValue(true)
        else contents.emit('did-navigate', {}, lesson)
        if (end === 'timeout') await vi.advanceTimersByTimeAsync(5_000)
        else contents.emit(end)
        await expect(opening).resolves.toBeUndefined()
        expect(
          ['did-stop-loading', 'did-finish-load', 'destroyed'].map((name) =>
            contents.listenerCount(name)
          )
        ).toEqual(baseline)
        if (end !== 'destroyed') expect(portal.getState().displayUrl).toBe(lesson.split('?')[0])
      } finally {
        store.close()
      }
    }
  )

  it.each(['chaoxing', 'unipus'] as const)(
    'rejects a cancelled %s open that never commits and accepts a committed redirect',
    async (platform) => {
      const { portal, contents, store, lesson } = fixture(platform)
      try {
        const next = new URL('new', lesson).href
        contents.loadURL.mockRejectedValueOnce(new Error('ERR_ABORTED'))
        await expect(portal.openUrl(next)).rejects.toMatchObject({ code: 'PORTAL_LOAD_FAILED' })
        contents.loadURL.mockImplementationOnce(async () => {
          contents.getURL.mockReturnValue(next)
          contents.emit('did-navigate-in-page', {}, next, true)
          throw new Error('ERR_ABORTED')
        })
        await expect(portal.openUrl(next)).resolves.toBeUndefined()
        contents.loadURL.mockImplementationOnce(async () => {
          contents.emit('did-navigate', {}, next)
          contents.emit('did-fail-load', {}, -105, 'fixture failure', next, true)
          throw new Error('ERR_ABORTED')
        })
        await expect(portal.openUrl(next)).rejects.toMatchObject({ code: 'PORTAL_LOAD_FAILED' })
      } finally {
        store.close()
      }
    }
  )

  it.each(['chaoxing', 'unipus'] as const)(
    'does not report an abort when a newer %s open supersedes it',
    async (platform) => {
      const { portal, contents, store, lesson } = fixture(platform)
      try {
        let abortOld = (): void => undefined
        const old = new Promise<void>((_resolve, reject) => {
          abortOld = () => reject(new Error('ERR_ABORTED'))
        })
        contents.loadURL.mockReturnValueOnce(old)
        const opening = portal.openUrl(new URL('old', lesson).href)
        await portal.openUrl(new URL('new', lesson).href)
        abortOld()
        await expect(opening).resolves.toBeUndefined()
      } finally {
        store.close()
      }
    }
  )

  it('still rejects non-abort failures when reusing the view', async () => {
    const { portal, contents, store, lesson } = fixture()
    try {
      const failure = new Error('ERR_NAME_NOT_RESOLVED')
      contents.loadURL.mockRejectedValueOnce(failure)
      await expect(portal.openUrl(lesson)).rejects.toBe(failure)
    } finally {
      store.close()
    }
  })
})
