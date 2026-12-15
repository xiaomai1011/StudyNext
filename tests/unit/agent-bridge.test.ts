import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ChaoxingSessionStatus,
  CourseScoreOverviewDto,
  PortalDownload,
  UnipusSessionStatus
} from '@shared/types'
import { IPC } from '@shared/ipc'
import { sanitizeMaterialText } from '@shared/agent-text'
import { AgentBridgeService } from '../../src/main/agent-bridge/server'
import type { AgentBridgeDiscovery } from '../../src/main/agent-bridge/types'
import { ChaoxingActivityService } from '../../src/main/integrations/chaoxing/activities/service'
import { ChaoxingActivityClient } from '../../src/main/integrations/chaoxing/activities/client'
import { CourseActivityRepository } from '../../src/main/integrations/chaoxing/activities/repository'
import { ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'
import type { CourseActivityDraft } from '../../src/main/integrations/chaoxing/activities/types'
import { readUnipusSessionStatus } from '../../src/main/integrations/unipus/service'
import { UserFacingError } from '../../src/main/lib/errors'
import * as documentExtractor from '../../src/main/materials/document-extractor'
import { PortalService } from '../../src/main/portal/service'
import { StudyNextStore } from '../../src/main/storage/store'

vi.mock('electron', () => ({ app: { getPath: () => directory } }))

const checkedAt = '2026-12-06T12:00:00.000Z'
const signedUrl = 'https://mooc1.chaoxing.com/example?cpi=fixture-cpi&enc=fixture-enc#fragment'
const objectId = 'a'.repeat(24)
const fixtureJwt = 'eyJfixtureHeader.eyJfixturePayload.fixture-signature'
const unipusSecrets = `${fixtureJwt}\nu-openid: FIXTURE-ACCOUNT\nx-annotator-auth-token: Bearer FIXTURE-ANNOTATOR\nPORTAL_STATE_PERSISTENT={"profile":"FIXTURE-STATE"}`
const unipusStatus: UnipusSessionStatus = {
  ...readUnipusSessionStatus(null),
  authState: 'authenticated',
  syncState: 'partial',
  accountBound: true,
  lastOutcome: 'partial',
  lastSyncAt: checkedAt,
  lastCompleteSyncAt: null,
  syncedCourses: 2,
  syncedTasks: 4,
  syncedChapters: 6,
  syncedExams: 8,
  syncedNotices: 10,
  syncedMaterials: 12,
  message: `U校园部分数据已同步。\n${unipusSecrets}`
}
const status: ChaoxingSessionStatus = {
  authState: 'authenticated',
  connection: 'web_session',
  message: `读取成功 ${signedUrl}\nAuthorization: Bearer fixture-session`,
  displayName: '示例用户',
  school: '示例大学',
  studentId: '42',
  checkedAt,
  lastSyncAt: checkedAt,
  lastCompleteSyncAt: checkedAt,
  lastAttemptAt: checkedAt,
  lastOutcome: 'success',
  lastOperationState: 'success',
  syncedCourses: 1,
  syncedTasks: 2,
  syncedChapters: 3,
  syncedExams: 4,
  syncedNotices: 5,
  syncedMaterials: 6,
  transport: 'session_fetch',
  httpStatus: 200,
  cookieDomainCount: 1,
  detail: signedUrl
}

function makeFixture(directory: string) {
  const store = new StudyNextStore(join(directory, 'workspace.sqlite'))
  store.updateSettings({ downloadDirectory: directory })
  const course = store.upsertProviderCourse({
    externalId: '101:202',
    name: '数据结构',
    teacher: '',
    sourceUrl: signedUrl
  }).course
  const task = store.createTask(
    {
      title: '图论练习',
      description: '',
      courseId: course.id,
      priority: 'medium',
      kind: 'homework',
      dueAt: checkedAt,
      reminderOffsets: [],
      sourceUrl: signedUrl
    },
    {
      source: 'chaoxing',
      teacherFeedback: `参见 ${signedUrl}`,
      promptSummary: '请解释遍历算法。',
      attachments: [{ name: '题目.pdf', size: null, objectId }]
    }
  )
  store.replaceProviderMaterials(course.id, [
    { externalId: 'fixture-file', name: '讲义.pdf', kind: 'file', sourceUrl: signedUrl }
  ])
  const material = store.listMaterials()[0]
  if (!material) throw new Error('Missing fixture material')
  const repository = new CourseActivityRepository(store.db)
  const client = new ChaoxingActivityClient({
    request: async () => {
      throw new Error('Unexpected platform request in the bridge fixture')
    },
    countCookieDomains: async () => 0
  })
  const activities = new ChaoxingActivityService(client, repository)
  const activity: CourseActivityDraft = {
    externalId: '101:202:1',
    courseKey: '101:202',
    courseId: '101',
    clazzId: '202',
    courseName: course.name,
    activeId: '1',
    title: '课堂活动',
    kind: 'ordinary',
    status: 'ended',
    participation: 'unknown',
    participationLabel: null,
    requirements: [],
    startAt: checkedAt,
    endAt: null,
    completedAt: null,
    sourceUrl: signedUrl,
    source: 'chaoxing',
    platformType: null,
    platformOtherId: null
  }
  repository.upsertMany([activity], checkedAt)
  repository.recordScan({
    courseKey: activity.courseKey,
    courseName: course.name,
    status: 'partial',
    checkedAt,
    message: `重新打开 ${signedUrl}`,
    activityCount: 1
  })
  const refreshCourse = vi.spyOn(activities, 'refreshCourse')
  const refreshAll = vi.spyOn(activities, 'refreshAll')
  const singleScan = {
    courseKey: activity.courseKey,
    courseName: course.name,
    status: 'partial' as const,
    checkedAt,
    activities: [],
    warnings: [],
    error: null
  }
  refreshCourse.mockResolvedValue(singleScan)
  refreshAll.mockResolvedValue({
    checkedAt,
    results: [],
    activities: [],
    errors: [],
    warnings: [],
    stats: { courses: 0, activities: 0, active: 0, scheduled: 0, ended: 0, completed: 0 }
  })
  const overview = {
    courseKey: course.externalId ?? '',
    availability: 'ok',
    checkedAt,
    overallScore: 0,
    maxScore: 100,
    progressPercent: 30,
    warnings: [],
    weights: [],
    scoreHidden: false,
    studySummary: null
  } satisfies CourseScoreOverviewDto
  const fetchScores = vi.fn(async () => overview)
  const scoreService = new ChaoxingSessionService(store, {
    checkSession: vi.fn(),
    pull: vi.fn(),
    fetchCourseScoreOverview: fetchScores
  })
  const chaoxing = {
    getStatus: vi.fn(() => status),
    isSyncInProgress: vi.fn(() => false),
    syncWithAuthCheck: vi
      .fn<ChaoxingSessionService['syncWithAuthCheck']>()
      .mockResolvedValue(status),
    retryCourse: vi.fn().mockResolvedValue(status),
    fetchCourseScoreOverview: vi.fn(scoreService.fetchCourseScoreOverview.bind(scoreService)),
    refreshTaskDetail: vi.fn(async () => task)
  }
  // Use the real Portal subscription and download list while simulating transfer events.
  const send = vi.fn()
  const window = {
    isDestroyed: () => false,
    webContents: { send }
  } as unknown as Electron.BrowserWindow
  const portal = new PortalService(store, () => window)
  const publish = (item: PortalDownload): void => portal['recordDownload'](item)
  const downloadFile = vi.spyOn(portal, 'downloadFile')
  const downloadAttachment = vi.spyOn(portal, 'downloadAttachment')
  const unipus = {
    getStatus: vi.fn(() => unipusStatus),
    isSyncInProgress: vi.fn(() => false),
    syncWithAuthCheck: vi.fn(async () => unipusStatus),
    courseScoreOverview: vi.fn((courseId: string) => {
      const overview = store.getCourseScoreOverview(courseId)
      if (!overview) throw new Error('Missing fixture score overview')
      return overview
    })
  }
  const scheduler = { refresh: vi.fn() }
  const onStudyNotesChanged = vi.fn()
  const unexpectedErrors: string[] = []
  const onUnexpectedError = (error: unknown): void => {
    unexpectedErrors.push(
      error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : typeof error
    )
  }
  const requireVerifiedActiveAccount = vi.fn(async () => undefined)
  const persistAuthenticatedSessionCookies = vi.fn(async () => undefined)
  const isSwitchingAccount = vi.fn(() => false)
  const isInstallingUpdate = vi.fn(() => false)
  const options = {
    dataPath: directory,
    version: '0.6.0',
    workspaceId: 'account-fixture',
    workspaceMode: 'account' as const,
    store,
    portal,
    chaoxing,
    unipus,
    activities,
    scheduler,
    onStudyNotesChanged,
    onUnexpectedError,
    requireVerifiedActiveAccount,
    persistAuthenticatedSessionCookies,
    isSwitchingAccount,
    isInstallingUpdate
  }
  const bridge = new AgentBridgeService(options)
  return {
    bridge,
    options,
    unexpectedErrors,
    course,
    task,
    material,
    overview,
    fetchScores,
    downloadFile,
    downloadAttachment,
    refreshCourse,
    refreshAll,
    publish,
    send
  }
}

let directory: string
let fixture: ReturnType<typeof makeFixture>
let discovery: AgentBridgeDiscovery

function localTextMaterial(materialId: string, filename: string): string {
  fixture.options.store.db
    .prepare('UPDATE materials SET name = ? WHERE id = ?')
    .run(filename, materialId)
  const savePath = join(directory, filename)
  writeFileSync(savePath, 'text for ' + filename)
  fixture.publish(downloadRecord({ id: materialId, state: 'completed', savePath, materialId }))
  return `/v1/materials/${materialId}/extract`
}

function gate() {
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  return { ready, release }
}

function discoveryPath(): string {
  return join(directory, 'agent-bridge.json')
}

function request(
  path: string,
  { token = discovery.token, ...init }: RequestInit & { token?: string | null } = {}
): Promise<Response> {
  const headers = new Headers(init.headers)
  if (token !== null) headers.set('Authorization', `Bearer ${token}`)
  return fetch(`http://127.0.0.1:${discovery.port}${path}`, { ...init, headers })
}

function post(path: string, input?: object): Promise<Response> {
  return request(path, { method: 'POST', ...(input ? { body: JSON.stringify(input) } : {}) })
}

async function expectError(response: Response, httpStatus: number, error: string): Promise<void> {
  expect(response.status).toBe(httpStatus)
  expect(await response.json()).toEqual({ error })
}

async function expectDeclaredBodyTooLarge(
  method: string,
  path: string,
  size: number
): Promise<void> {
  const result = await new Promise<{ status: number | undefined; body: string }>(
    (resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: discovery.port,
          method,
          path,
          headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Length': size }
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => {
            body += chunk
          })
          response.on('end', () => resolve({ status: response.statusCode, body }))
          response.on('error', reject)
        }
      )
      req.on('error', reject)
      // The declared length alone must be rejected. Sending the body races the
      // intentional early close, which can reset the socket on Windows.
      req.end()
    }
  )
  expect(result.status).toBe(413)
  expect(JSON.parse(result.body)).toEqual({ error: 'BODY_TOO_LARGE' })
}

function downloadRecord(overrides: Partial<PortalDownload> = {}): PortalDownload {
  return {
    id: 'download-1',
    filename: '讲义.pdf',
    url: signedUrl,
    state: 'progressing',
    receivedBytes: 0,
    totalBytes: 19,
    startedAt: checkedAt,
    completedAt: null,
    savePath: join(directory, '讲义.pdf'),
    ...overrides
  }
}

beforeEach(async () => {
  directory = mkdtempSync(join(process.cwd(), '.tmp-agent-bridge-'))
  fixture = makeFixture(directory)
  await fixture.bridge.start()
  discovery = JSON.parse(readFileSync(discoveryPath(), 'utf8')) as AgentBridgeDiscovery
})

afterEach(async () => {
  await fixture.bridge.stop()
  fixture.options.store.close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  expect(fixture.unexpectedErrors).toEqual([])
})

describe('local read-only agent bridge', () => {
  it('downloads chapter resources by course and objectId, filtering and keeping same-name files distinct', async () => {
    const {
      course,
      options: { store, portal },
      publish
    } = fixture
    const ids = ['a', 'b', 'c'].map((id) => id.repeat(32))
    const section = (number: string, filename: string, id: string | null) => ({
      number,
      title: number,
      completed: false,
      pendingCount: 0,
      locked: false,
      resources: [{ name: filename, objectId: id, url: null, type: null, size: null }]
    })
    store.upsertSnapshotChapter(
      {
        courseId: course.id,
        externalId: 'chapter',
        title: '章节',
        sortOrder: 1,
        progress: 0,
        sections: [
          section('2.2.2', 'DL.zip', ids[0]!),
          section('2.2.4', 'DL.zip', ids[1]!),
          section('2.2.5', 'Slides.PPTX', ids[2]!),
          section('2.2.6', 'missing.pdf', null),
          section('2.2.7', 'DL.zip', ids[0]!)
        ]
      },
      'chaoxing'
    )
    const start = vi
      .spyOn(portal, 'downloadChapterResource')
      .mockImplementation(async (id, name, _referer, suggestedName) => {
        const filename = suggestedName ?? name
        const savePath = join(directory, filename)
        writeFileSync(savePath, id)
        const item = downloadRecord({
          id,
          filename,
          savePath,
          state: 'completed',
          completedAt: checkedAt,
          attachmentTaskId: null,
          attachmentObjectId: id,
          attachmentFileName: name
        })
        publish(item)
        return item
      })
    const base = `/v1/courses/${course.id}/resources`
    await expectError(await post(`${base}/bad/download`), 400, 'INVALID_REQUEST')
    await expectError(
      await post(`${base}/${'e'.repeat(32)}/download`),
      404,
      'CHAPTER_RESOURCE_NOT_FOUND'
    )
    expect(
      await (await post(`${base}/download-batch`, { extensions: ['pdf', 'pptx', 'docx'] })).json()
    ).toMatchObject({
      ok: true,
      completed: [{ objectId: ids[2], filename: 'Slides.PPTX' }],
      skipped: [{ filename: 'missing.pdf', reason: 'no_object_id' }]
    })
    expect(
      await (await post(`${base}/download-batch`, { extensions: ['.zip'] })).json()
    ).toMatchObject({
      ok: true,
      completed: [
        { objectId: ids[0], filename: '2.2.2-DL.zip', sectionNumber: '2.2.2' },
        { objectId: ids[1], filename: '2.2.4-DL.zip', sectionNumber: '2.2.4' }
      ]
    })
    expect(readFileSync(join(directory, '2.2.2-DL.zip'), 'utf8')).toBe(ids[0])
    expect(readFileSync(join(directory, '2.2.4-DL.zip'), 'utf8')).toBe(ids[1])
    expect(await (await post(`${base}/${ids[1]}/download`)).json()).toMatchObject({
      status: 'already_local',
      objectId: ids[1],
      filename: '2.2.4-DL.zip'
    })
    expect(start).toHaveBeenCalledTimes(3)
    expect(
      await (await post(`${base}/${ids[1]}/download`, { skipExisting: false })).json()
    ).toMatchObject({
      status: 'completed',
      objectId: ids[1]
    })
    expect(start).toHaveBeenCalledTimes(4)
  })

  it('publishes discovery after listening and issues a new token after restart', async () => {
    expect(discovery).toEqual({
      version: 1,
      pid: process.pid,
      port: expect.any(Number),
      token: expect.stringMatching(/^[a-f0-9]{64}$/),
      workspaceId: 'account-fixture',
      startedAt: expect.any(String)
    })
    expect(discovery.port).toBeGreaterThan(0)
    expect(Number.isNaN(Date.parse(discovery.startedAt))).toBe(false)
    await fixture.bridge.stop()
    expect(existsSync(discoveryPath())).toBe(false)
    await expect(request('/v1/health')).rejects.toThrow()
    await fixture.bridge.start()
    const next = JSON.parse(readFileSync(discoveryPath(), 'utf8')) as AgentBridgeDiscovery
    expect(next.token === discovery.token).toBe(false)
  })

  it('leaves a newer descriptor intact even when the process ID matches', async () => {
    const replacement = { ...discovery, token: 'different-instance' }
    writeFileSync(discoveryPath(), JSON.stringify(replacement), 'utf8')
    await fixture.bridge.stop()
    expect(JSON.parse(readFileSync(discoveryPath(), 'utf8'))).toEqual(replacement)
  })

  it('does not publish a descriptor when stopped during startup', async () => {
    await fixture.bridge.stop()
    const starting = fixture.bridge.start()
    await fixture.bridge.stop()
    await starting
    expect(existsSync(discoveryPath())).toBe(false)
  })

  it('rejects missing and bad tokens and requests with any Origin header', async () => {
    await expectError(await request('/v1/health', { token: null }), 401, 'UNAUTHORIZED')
    await expectError(await request('/v1/health', { token: 'wrong-length' }), 401, 'UNAUTHORIZED')
    const wrong = `${discovery.token[0] === '0' ? '1' : '0'}${discovery.token.slice(1)}`
    await expectError(await request('/v1/health', { token: wrong }), 401, 'UNAUTHORIZED')
    await expectError(
      await request('/v1/health', { token: null, headers: { Origin: 'https://example.test' } }),
      403,
      'ORIGIN_FORBIDDEN'
    )
    await expectError(
      await request('/unknown', { headers: { Origin: '' } }),
      403,
      'ORIGIN_FORBIDDEN'
    )
  })

  it.each(['evil.example:12345', 'localhost', undefined])(
    'rejects an invalid or missing Host (%s) even with a valid token',
    async (host) => {
      const result = await new Promise<{ status: number | undefined; body: string }>(
        (resolve, reject) => {
          const req = httpRequest(
            {
              hostname: '127.0.0.1',
              port: discovery.port,
              path: '/v1/health',
              setHost: false,
              headers: {
                Authorization: `Bearer ${discovery.token}`,
                ...(host === undefined
                  ? {}
                  : { Host: host === 'localhost' ? `localhost:${discovery.port}` : host })
              }
            },
            (response) => {
              let body = ''
              response.setEncoding('utf8')
              response.on('data', (chunk: string) => {
                body += chunk
              })
              response.on('end', () => resolve({ status: response.statusCode, body }))
              response.on('error', reject)
            }
          )
          req.on('error', reject)
          req.end()
        }
      )
      expect(result.status).toBe(403)
      expect(JSON.parse(result.body)).toEqual({ error: 'HOST_FORBIDDEN' })
    }
  )

  it('pauses requests while switching account or installing an update', async () => {
    fixture.options.isSwitchingAccount.mockReturnValueOnce(true)
    await expectError(await request('/v1/health'), 503, 'APP_BUSY')
    fixture.options.isInstallingUpdate.mockReturnValueOnce(true)
    await expectError(await post('/v1/refresh/sync'), 503, 'APP_BUSY')
    fixture.options.isSwitchingAccount.mockReturnValueOnce(true)
    await expectError(await post('/v1/unipus/sync'), 503, 'APP_BUSY')
    fixture.options.isInstallingUpdate.mockReturnValueOnce(true)
    await expectError(await post('/v1/unipus/sync'), 503, 'APP_BUSY')
    expect(fixture.options.chaoxing.syncWithAuthCheck).not.toHaveBeenCalled()
    expect(fixture.options.unipus.syncWithAuthCheck).not.toHaveBeenCalled()
  })

  it('validates optional JSON bodies and caps declared and chunked bodies at 64 KB', async () => {
    await expectError(
      await request('/v1/refresh/sync', { method: 'POST', body: '{' }),
      400,
      'INVALID_JSON'
    )
    await expectError(await post('/v1/refresh/sync', { force: 'true' }), 400, 'INVALID_REQUEST')
    const longBody = ' '.repeat(64 * 1024 + 1)
    await expectDeclaredBodyTooLarge('POST', '/v1/refresh/sync', longBody.length)
    const chunked = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: '127.0.0.1',
          port: discovery.port,
          path: '/v1/refresh/sync',
          method: 'POST',
          headers: { Authorization: `Bearer ${discovery.token}`, 'Transfer-Encoding': 'chunked' }
        },
        (response) => {
          response.resume()
          resolve(response.statusCode)
        }
      )
      req.on('error', reject)
      req.write(longBody.slice(0, 32 * 1024))
      req.end(longBody.slice(32 * 1024))
    })
    expect(chunked).toBe(413)
    expect(fixture.options.chaoxing.syncWithAuthCheck).not.toHaveBeenCalled()
  })

  it('reports health without returning identity or session fields', async () => {
    fixture.options.chaoxing.isSyncInProgress.mockReturnValue(true)
    const response = await request('/v1/health')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      version: '0.6.0',
      workspaceId: 'account-fixture',
      workspaceMode: 'account',
      readOnly: false,
      agentNoteWriteEnabled: false,
      authState: 'authenticated',
      lastSyncAt: checkedAt,
      lastCompleteSyncAt: checkedAt,
      lastOutcome: 'success',
      syncInProgress: true,
      unipus: {
        authState: 'authenticated',
        lastSyncAt: checkedAt,
        lastCompleteSyncAt: null,
        lastOutcome: 'partial',
        accountBound: true,
        syncInProgress: false
      }
    })
  })

  it('does not expose cached academic data through the Bridge without explicit opt-in', async () => {
    const { store } = fixture.options
    store.persistJwxtSyncAndMerge({
      profile: {
        state: 'valid',
        data: {
          studentName: '测试同学',
          studentIdMasked: '111122223333',
          currentTerm: '2026-2027-2',
          college: null,
          major: null,
          className: null,
          gradeYear: null,
          statusLabel: null,
          updatedAt: '2026-09-01T00:00:00.000Z'
        }
      },
      academicProgress: {
        state: 'valid',
        data: [
          {
            id: 'private-progress',
            category: '专业必修',
            requiredCredits: 10,
            earnedCredits: 5,
            inProgressCredits: 1,
            remainingCredits: 5,
            sortOrder: 0,
            updatedAt: '2026-09-01T00:00:00.000Z'
          }
        ]
      }
    })
    await expectError(await request('/v1/academic-summary', { token: null }), 401, 'UNAUTHORIZED')
    expect(await (await request('/v1/academic-summary')).json()).toEqual({
      allowed: false,
      message: expect.stringContaining('未授权')
    })
    store.updateSettings({ jwxtAllowAgentAcademicRead: true })
    const allowed: unknown = await (await request('/v1/academic-summary')).json()
    expect(allowed).toMatchObject({
      allowed: true,
      academicProgress: [{ category: '专业必修' }],
      currentTerm: '2026-2027-2'
    })
    const serialized = JSON.stringify(allowed)
    for (const value of [
      '测试同学',
      '111122223333',
      '1111****3333',
      'studentName',
      'studentIdMasked'
    ])
      expect(serialized).not.toContain(value)
    await expectError(await post('/v1/academic-summary'), 404, 'NOT_FOUND')
  })

  it('syncs Unipus independently and redacts credential fragments from its result', async () => {
    await expectError(await post('/v1/unipus/sync', { force: 'yes' }), 400, 'INVALID_REQUEST')
    await expectError(
      await post('/v1/unipus/sync', { courseId: 'unexpected' }),
      400,
      'INVALID_REQUEST'
    )
    const response = await post('/v1/unipus/sync', { force: true })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result).toMatchObject({
      ok: true,
      authState: 'authenticated',
      syncState: 'partial',
      needsLogin: false,
      lastSyncAt: checkedAt,
      lastCompleteSyncAt: null,
      syncedCourses: 2,
      syncedTasks: 4,
      syncedChapters: 6,
      syncedExams: 8,
      syncedNotices: 10,
      syncedMaterials: 12,
      message: expect.stringContaining('部分数据已同步')
    })
    expect(JSON.stringify(result)).not.toMatch(/eyJfixture|FIXTURE-|PORTAL_STATE_PERSISTENT/)
    expect(fixture.options.unipus.syncWithAuthCheck).toHaveBeenCalledExactlyOnceWith({
      force: true
    })
    expect(fixture.options.chaoxing.syncWithAuthCheck).not.toHaveBeenCalled()
    fixture.options.unipus.syncWithAuthCheck.mockResolvedValueOnce({
      ...unipusStatus,
      authState: 'logged_out',
      syncState: 'not_configured'
    })
    expect(await (await post('/v1/unipus/sync')).json()).toMatchObject({
      ok: false,
      needsLogin: true,
      authState: 'logged_out'
    })
  })

  it('runs full sync and course retry with the shared verified account check', async () => {
    const response = await post('/v1/refresh/sync', { force: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ok: true,
      state: 'success',
      authState: 'authenticated',
      needsLogin: false,
      message: '读取成功 https://mooc1.chaoxing.com/example\nAuthorization: [REDACTED]',
      lastSyncAt: checkedAt,
      lastCompleteSyncAt: checkedAt,
      syncedCourses: 1,
      syncedTasks: 2,
      syncedChapters: 3,
      syncedExams: 4,
      syncedNotices: 5,
      syncedMaterials: 6
    })
    const beforePull = { beforePull: fixture.options.requireVerifiedActiveAccount }
    expect(fixture.options.chaoxing.syncWithAuthCheck).toHaveBeenCalledWith(true, beforePull)
    const course = await post('/v1/refresh/sync', { courseId: fixture.course.id })
    expect(course.status).toBe(200)
    expect(fixture.options.chaoxing.retryCourse).toHaveBeenCalledWith(fixture.course.id, beforePull)
    expect(fixture.options.scheduler.refresh).toHaveBeenCalledTimes(2)
    expect(fixture.options.persistAuthenticatedSessionCookies).toHaveBeenCalledTimes(2)
  })

  it('keeps unauthenticated sync outcomes unsuccessful', async () => {
    fixture.options.chaoxing.syncWithAuthCheck.mockResolvedValueOnce({
      ...status,
      authState: 'logged_out',
      lastOperationState: 'not_configured'
    })
    const response = await post('/v1/refresh/sync')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: false,
      state: 'not_configured',
      authState: 'logged_out',
      needsLogin: true
    })
    expect(fixture.options.persistAuthenticatedSessionCookies).not.toHaveBeenCalled()
    expect(fixture.options.scheduler.refresh).not.toHaveBeenCalled()
  })

  it('reports login-required when the live account check fails during a course retry', async () => {
    fixture.options.chaoxing.retryCourse.mockRejectedValueOnce(
      new UserFacingError('CHAOXING_NOT_AUTHENTICATED', '请重新登录')
    )
    const response = await post('/v1/refresh/sync', { courseId: fixture.course.id })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: false,
      state: 'not_configured',
      needsLogin: true
    })
    expect(fixture.options.persistAuthenticatedSessionCookies).not.toHaveBeenCalled()
  })

  it('rejects local writes in a read-only workspace', async () => {
    Object.defineProperty(fixture.options.store, 'readOnly', { value: true })
    await expectError(await post('/v1/notes', { title: 'Read-only' }), 409, 'WORKSPACE_READ_ONLY')
    await expectError(await post('/v1/materials/download-batch'), 409, 'WORKSPACE_READ_ONLY')
    await expectError(await post('/v1/refresh/sync'), 409, 'WORKSPACE_READ_ONLY')
    await expectError(await post('/v1/refresh/activities'), 409, 'WORKSPACE_READ_ONLY')
    await expectError(await post('/v1/unipus/sync'), 409, 'WORKSPACE_READ_ONLY')
    await expectError(
      await post(`/v1/tasks/${fixture.task.id}/refresh-detail`),
      409,
      'WORKSPACE_READ_ONLY'
    )
    await expectError(
      await post(`/v1/materials/${fixture.material.id}/download`),
      409,
      'WORKSPACE_READ_ONLY'
    )
    await expectError(
      await post(`/v1/tasks/${fixture.task.id}/attachments/0/download`),
      409,
      'WORKSPACE_READ_ONLY'
    )
    expect(fixture.downloadFile).not.toHaveBeenCalled()
    expect(fixture.downloadAttachment).not.toHaveBeenCalled()
  })

  it('returns a live score overview', async () => {
    const response = await post(`/v1/courses/${fixture.course.id}/score-overview`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(fixture.overview)
    expect(fixture.options.chaoxing.fetchCourseScoreOverview).toHaveBeenCalledWith(
      fixture.course.id,
      { beforePull: expect.any(Function), signal: expect.any(AbortSignal) }
    )
    expect(fixture.options.requireVerifiedActiveAccount).toHaveBeenCalledWith(
      expect.any(AbortSignal)
    )
    fixture.options.chaoxing.fetchCourseScoreOverview.mockResolvedValueOnce({
      ...fixture.overview,
      warnings: [`读取失败 ${signedUrl}`],
      weights: [
        {
          key: signedUrl,
          label: '作业',
          weightPercent: 30,
          earnedScore: null,
          fullScore: null,
          detail: signedUrl
        }
      ]
    })
    const partial = await post(`/v1/courses/${fixture.course.id}/score-overview`)
    expect(await partial.json()).toMatchObject({
      warnings: ['读取失败 https://mooc1.chaoxing.com/example'],
      weights: [
        { key: 'https://mooc1.chaoxing.com/example', detail: 'https://mooc1.chaoxing.com/example' }
      ]
    })
  })

  it('rejects score refresh when live-account verification reports a workspace mismatch', async () => {
    fixture.options.requireVerifiedActiveAccount.mockRejectedValueOnce(
      new UserFacingError('CHAOXING_WORKSPACE_MISMATCH', '账号工作区不匹配')
    )
    await expectError(
      await post(`/v1/courses/${fixture.course.id}/score-overview`),
      403,
      'CHAOXING_WORKSPACE_MISMATCH'
    )
    expect(fixture.fetchScores).not.toHaveBeenCalled()
    expect(fixture.options.store.getCourseScoreOverview(fixture.course.id)).toBeNull()
  })

  it('serves cached scores in a read-only workspace without making live requests', async () => {
    const path = `/v1/courses/${fixture.course.id}/score-overview`
    const { store, requireVerifiedActiveAccount } = fixture.options
    Object.defineProperty(store, 'readOnly', { value: true })
    expect(await (await post(path)).json()).toMatchObject({
      availability: 'unavailable',
      warnings: ['当前为只读历史工作区，仅展示已缓存的成绩概览。']
    })
    Object.defineProperty(store, 'readOnly', { value: false })
    store.upsertCourseScoreOverview(fixture.course.id, fixture.overview)
    Object.defineProperty(store, 'readOnly', { value: true })
    const response = await post(path)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(fixture.overview)
    expect(fixture.fetchScores).not.toHaveBeenCalled()
    expect(requireVerifiedActiveAccount).not.toHaveBeenCalled()
  })

  it('returns cached Unipus scores and task details without starting a homework timer', async () => {
    const { store, portal, chaoxing, unipus } = fixture.options
    const course = store.upsertProviderCourse(
      { externalId: 'unipus:course:42', name: '英语', teacher: '', sourceUrl: null },
      'unipus'
    ).course
    store.upsertCourseScoreOverview(
      course.id,
      {
        ...fixture.overview,
        courseKey: 'unipus:course:42',
        overallScore: 52.9,
        weights: [
          {
            key: 'reading',
            label: '学习时长',
            weightPercent: 50,
            earnedScore: 50,
            fullScore: 50,
            detail: unipusSecrets
          }
        ]
      },
      'unipus'
    )
    const task = store.createTask(
      {
        courseId: course.id,
        title: '英语作业',
        description: '',
        dueAt: checkedAt,
        priority: 'medium',
        kind: 'homework',
        reminderOffsets: [],
        sourceUrl: 'https://uai.unipus.cn/app/homework/my-homework/do/42'
      },
      { source: 'unipus', teacherFeedback: unipusSecrets }
    )
    const loadUnipus = vi.spyOn(portal, 'loadUnipusHomeworkPage')
    const loadChaoxing = vi.spyOn(portal, 'loadHomeworkPageForStaging')
    Object.defineProperty(store, 'readOnly', { value: true })
    const score = await post(`/v1/courses/${course.id}/score-overview`)
    expect(score.status).toBe(200)
    const overview = await score.json()
    expect(overview).toMatchObject({
      overallScore: 52.9,
      weights: [{ detail: expect.stringContaining('[REDACTED]') }]
    })
    expect(JSON.stringify(overview)).not.toMatch(/eyJfixture|FIXTURE-|PORTAL_STATE_PERSISTENT/)
    expect(unipus.courseScoreOverview).toHaveBeenCalledExactlyOnceWith(course.id)
    expect(chaoxing.fetchCourseScoreOverview).not.toHaveBeenCalled()
    for (const route of ['detail', 'refresh-detail']) {
      const detail = await post(`/v1/tasks/${task.id}/${route}`, { probeIfEmpty: true })
      expect(detail.status).toBe(200)
      const summary = await detail.json()
      expect(summary).toMatchObject({
        id: task.id,
        promptSummary: null,
        warnings: [expect.stringContaining('计时')]
      })
      expect(JSON.stringify(summary)).not.toMatch(
        /eyJfixture|FIXTURE-|PORTAL_STATE_PERSISTENT|\/do\//
      )
    }
    expect(loadUnipus).not.toHaveBeenCalled()
    expect(loadChaoxing).not.toHaveBeenCalled()
    expect(chaoxing.refreshTaskDetail).not.toHaveBeenCalled()
  })

  it('redacts signed activity URLs and supports both refresh scopes', async () => {
    const response = await post('/v1/refresh/activities', { courseKey: '101:202' })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      activities: [{ sourceUrl: 'https://mooc1.chaoxing.com/example' }],
      scans: [{ message: '重新打开 https://mooc1.chaoxing.com/example' }]
    })
    expect(JSON.stringify(body)).not.toContain('fixture-cpi')
    expect(fixture.refreshCourse).toHaveBeenCalledWith(
      expect.objectContaining({ courseKey: '101:202' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect((await post('/v1/refresh/activities')).status).toBe(200)
    expect(fixture.refreshAll).toHaveBeenCalledWith(
      [expect.objectContaining({ courseKey: '101:202' })],
      expect.objectContaining({ skipIgnored: true })
    )
  })

  it('refreshes task detail and returns only the requested fields', async () => {
    const response = await post(`/v1/tasks/${fixture.task.id}/refresh-detail`, {
      probeIfEmpty: true
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      id: fixture.task.id,
      title: fixture.task.title,
      dueAt: checkedAt,
      platformStatus: null,
      platformStatusKind: 'unknown',
      score: null,
      fullScore: null,
      teacherFeedback: '参见 https://mooc1.chaoxing.com/example',
      promptSummary: '请解释遍历算法。',
      attachments: [{ name: '题目.pdf', size: null, objectId }],
      submissionClosed: false
    })
    expect(fixture.options.chaoxing.refreshTaskDetail).toHaveBeenCalledWith(fixture.task.id, {
      beforePull: fixture.options.requireVerifiedActiveAccount
    })
    expect(fixture.options.scheduler.refresh).toHaveBeenCalledOnce()
  })

  it('probes a missing prompt invisibly and persists only the question text', async () => {
    const { task, options } = fixture
    options.chaoxing.refreshTaskDetail.mockResolvedValueOnce({ ...task, promptSummary: null })
    const url = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=42'
    const executeJavaScript = vi
      .fn()
      .mockResolvedValueOnce({ readyState: 'complete', subjectiveCount: 1, eduiCount: 1 })
      .mockResolvedValueOnce({
        pageUrl: url,
        questions: [
          {
            questionKey: 'answer42',
            questionIndex: 1,
            typeLabel: '简答题',
            promptHtml: '<p>请说明遍历的步骤</p>',
            existingContentHtml: '<p>这是学生已经填写的答案</p>'
          }
        ]
      })
    const frame = { url, executeJavaScript, framesInSubtree: [] }
    const contents = {
      isDestroyed: () => false,
      getURL: () => url,
      getTitle: () => task.title,
      mainFrame: frame
    }
    options.store.db
      .prepare('UPDATE tasks SET source_url = ?, prompt_summary = NULL WHERE id = ?')
      .run(url, task.id)
    const load = vi
      .spyOn(options.portal, 'loadHomeworkPageForStaging')
      .mockResolvedValue(contents as unknown as Electron.WebContents)
    const response = await post(`/v1/tasks/${task.id}/refresh-detail`, { probeIfEmpty: true })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ promptSummary: '[1. 简答题] 请说明遍历的步骤' })
    expect(JSON.stringify(body)).not.toContain('已经填写')
    expect(options.store.getTask(task.id)?.promptSummary).toBe('[1. 简答题] 请说明遍历的步骤')
    expect(load).toHaveBeenCalledWith(url, { visible: false })
  })

  it.each(['CHAOXING_WORKSPACE_MISMATCH', 'CHAOXING_NOT_AUTHENTICATED'] as const)(
    'checks the live account before network downloads but not for local files (%s)',
    async (code) => {
      const { material, options } = fixture
      const route = `/v1/materials/${material.id}/download`
      options.requireVerifiedActiveAccount.mockRejectedValue(
        new UserFacingError(code, '无法核验账号')
      )
      await expectError(await post(route), 403, code)
      expect(options.requireVerifiedActiveAccount).toHaveBeenCalledOnce()
      expect(fixture.downloadFile).not.toHaveBeenCalled()
      const savePath = join(directory, material.name)
      writeFileSync(savePath, 'local', 'utf8')
      options.store.upsertMaterialLocalFile({
        materialId: material.id,
        courseId: fixture.course.id,
        downloadId: null,
        filename: material.name,
        savePath,
        fileSize: 5,
        downloadedAt: checkedAt
      })
      Object.defineProperty(options.store, 'readOnly', { value: true })
      const response = await post(route)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        status: 'already_local',
        materialId: material.id,
        filename: material.name,
        savePath,
        fileSize: 5
      })
      expect(fixture.downloadFile).not.toHaveBeenCalled()
      expect(options.requireVerifiedActiveAccount).toHaveBeenCalledOnce()
    }
  )

  it('awaits a matching completed event and isolates throwing Portal listeners', async () => {
    const item = downloadRecord({ materialId: fixture.material.id })
    const badListener = vi.fn(() => {
      throw new Error('fixture callback failure')
    })
    const removeBadListener = fixture.options.portal.onDownloadUpdate(badListener)
    fixture.downloadFile.mockImplementationOnce(async () => {
      fixture.publish(item)
      setTimeout(() => fixture.publish({ ...item, state: 'completed', receivedBytes: 19 }), 20)
      return item
    })
    try {
      const response = await post(`/v1/materials/${fixture.material.id}/download`)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        status: 'completed',
        downloadId: item.id,
        materialId: fixture.material.id,
        filename: item.filename,
        savePath: item.savePath,
        fileSize: 19
      })
      expect(badListener).toHaveBeenCalledTimes(2)
      expect(fixture.send).toHaveBeenLastCalledWith(
        IPC.portalDownloadEvent,
        expect.objectContaining({ state: 'completed' })
      )
      expect(fixture.downloadFile).toHaveBeenCalledWith(
        signedUrl,
        item.filename,
        expect.any(String),
        fixture.material.id
      )
    } finally {
      removeBadListener()
    }
  })

  it('detects an attachment that finishes before subscription and reuses it on disk', async () => {
    const savePath = join(directory, '题目.pdf')
    const item = downloadRecord({
      filename: '题目.pdf',
      savePath,
      attachmentTaskId: fixture.task.id,
      attachmentObjectId: objectId,
      attachmentIndex: 0
    })
    fixture.downloadAttachment.mockImplementationOnce(async () => {
      writeFileSync(savePath, 'attachment', 'utf8')
      fixture.publish({ ...item, state: 'completed', receivedBytes: 10 })
      return item
    })
    const path = `/v1/tasks/${fixture.task.id}/attachments/0/download`
    const response = await post(path)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      status: 'completed',
      downloadId: item.id,
      fileSize: 10
    })
    expect(fixture.options.requireVerifiedActiveAccount).toHaveBeenCalledOnce()
    expect(fixture.downloadAttachment).toHaveBeenCalledWith(
      fixture.task.id,
      0,
      objectId,
      '题目.pdf',
      signedUrl
    )
    const cached = await post(path)
    expect(await cached.json()).toEqual({
      status: 'already_local',
      taskId: fixture.task.id,
      attachmentIndex: 0,
      filename: '题目.pdf',
      savePath,
      fileSize: 10
    })
    expect(fixture.downloadAttachment).toHaveBeenCalledOnce()
  })

  it('downloads a new object rather than reusing an older attachment at the same index', async () => {
    const savePath = join(directory, 'old-attachment.pdf')
    writeFileSync(savePath, 'old attachment')
    fixture.publish(
      downloadRecord({
        state: 'completed',
        receivedBytes: 14,
        filename: 'old-attachment.pdf',
        savePath,
        attachmentTaskId: fixture.task.id,
        attachmentObjectId: 'b'.repeat(24),
        attachmentIndex: 0
      })
    )
    const newDownload = downloadRecord({ id: 'new-attachment', attachmentObjectId: objectId })
    fixture.downloadAttachment.mockResolvedValueOnce(newDownload)

    const response = await post(`/v1/tasks/${fixture.task.id}/attachments/0/download`, {
      waitTimeoutMs: 0
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      status: 'in_progress',
      downloadId: newDownload.id
    })
    expect(fixture.downloadAttachment).toHaveBeenCalledExactlyOnceWith(
      fixture.task.id,
      0,
      objectId,
      '题目.pdf',
      signedUrl
    )
  })

  it('returns in-progress after the clamped timeout and removes its listener', async () => {
    const item = downloadRecord()
    fixture.downloadFile.mockResolvedValueOnce(item)
    const observed = vi.spyOn(fixture.options.portal, 'onDownloadUpdate')
    const response = await post(`/v1/materials/${fixture.material.id}/download`, {
      waitTimeoutMs: 0
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'in_progress', downloadId: item.id })
    expect(observed).toHaveBeenCalledOnce()
    expect(fixture.options.portal['downloadListeners'].size).toBe(0)
  })

  it('releases an outstanding download subscription on stop', async () => {
    const item = downloadRecord()
    fixture.downloadFile.mockResolvedValueOnce(item)
    const pending = post(`/v1/materials/${fixture.material.id}/download`).catch(() => null)
    await vi.waitFor(() => expect(fixture.options.portal['downloadListeners'].size).toBe(1))
    await fixture.bridge.stop()
    await pending
    expect(fixture.options.portal['downloadListeners'].size).toBe(0)
    expect(existsSync(discoveryPath())).toBe(false)
  })

  it('reports terminal failures using a sanitized reason', async () => {
    const item = downloadRecord({ state: 'interrupted', failureReason: `网络异常 ${signedUrl}` })
    fixture.downloadFile.mockResolvedValueOnce(item)
    const response = await post(`/v1/materials/${fixture.material.id}/download`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      status: 'failed',
      downloadId: item.id,
      error: '网络异常 https://mooc1.chaoxing.com/example'
    })
  })

  it('enforces note opt-in, payload bounds, partial patching, and ownership', async () => {
    const title = 'Agent 笔记'
    await expectError(await post('/v1/notes', { title }), 403, 'AGENT_NOTE_WRITE_DISABLED')
    fixture.options.store.updateSettings({ agentNoteWriteEnabled: true })
    expect(await (await request('/v1/health')).json()).toMatchObject({
      agentNoteWriteEnabled: true
    })
    await expectError(await post('/v1/notes', { title, source: 'demo' }), 400, 'INVALID_REQUEST')
    await expectError(
      await post('/v1/notes', { title, expectedRevision: 1 }),
      400,
      'INVALID_REQUEST'
    )
    const content = '中'.repeat(99_000) + '\nAuthorization: Bearer fixture-private'
    const response = await post('/v1/notes', {
      title,
      content,
      tags: ['算法'],
      taskId: fixture.task.id
    })
    expect(response.status).toBe(200)
    const note = await response.json()
    expect(note).toMatchObject({ title, agentManaged: true, source: 'manual', revision: 1 })
    expect(note.content).not.toContain('fixture-private')
    expect(fixture.options.store.getStudyNote(note.id)?.content).toBe(content)
    expect(fixture.options.onStudyNotesChanged).toHaveBeenCalledTimes(1)
    const patch = (id: string, body: object) =>
      request('/v1/notes/' + id, { method: 'PATCH', body: JSON.stringify(body) })
    await expectError(await patch(note.id, {}), 400, 'INVALID_REQUEST')
    await expectError(
      await patch(note.id, { content: 'x'.repeat(100_001) }),
      400,
      'INVALID_REQUEST'
    )
    await expectDeclaredBodyTooLarge('PATCH', '/v1/notes/' + note.id, 384 * 1024 + 1)
    await expectDeclaredBodyTooLarge('POST', '/v1/refresh/sync', Buffer.byteLength(content))
    const updated = await patch(note.id, { pinned: true, taskId: null, expectedRevision: 1 })
    expect(await updated.json()).toMatchObject({
      title,
      pinned: true,
      taskId: null,
      tags: ['算法'],
      agentManaged: true,
      revision: 2
    })
    await expectError(
      await patch(note.id, { title: 'stale', expectedRevision: 1 }),
      409,
      'NOTE_CONFLICT'
    )
    expect(fixture.options.store.getStudyNote(note.id)).toMatchObject({ title, revision: 2 })
    const manual = fixture.options.store.createStudyNote({
      courseId: null,
      title,
      content: '',
      kind: 'lecture',
      tags: []
    })
    await expectError(await patch(manual.id, { title: 'no' }), 403, 'AGENT_NOTE_MANUAL_PROTECTED')
    await expectError(await patch('missing', { title: 'no' }), 404, 'NOTE_NOT_FOUND')
    expect(fixture.options.onStudyNotesChanged).toHaveBeenCalledTimes(2)
  })

  it('validates only supplied non-null exam and material links on agent note writes', async () => {
    const { store, onStudyNotesChanged } = fixture.options
    store.updateSettings({ agentNoteWriteEnabled: true })
    const examId = store.upsertProviderExam({ externalId: 'exam-fixture', title: 'Exam' }).exam.id
    const materialId = fixture.material.id
    const title = 'Linked note'
    const links = { examId, materialId }
    for (const [field, code] of [
      ['examId', 'EXAM_NOT_FOUND'],
      ['materialId', 'MATERIAL_NOT_FOUND']
    ] as const) {
      await expectError(await post('/v1/notes', { title, ...links, [field]: 'stale' }), 404, code)
    }
    expect(onStudyNotesChanged).not.toHaveBeenCalled()
    const created = await post('/v1/notes', { title, ...links })
    expect(created.status).toBe(200)
    const note = await created.json()
    expect(note).toMatchObject(links)
    const patch = (body: object) =>
      request('/v1/notes/' + note.id, { method: 'PATCH', body: JSON.stringify(body) })
    await expectError(await patch({ examId: 'stale', title: 'Rejected' }), 404, 'EXAM_NOT_FOUND')
    await expectError(
      await patch({ materialId: 'stale', title: 'Rejected' }),
      404,
      'MATERIAL_NOT_FOUND'
    )
    expect(store.getStudyNote(note.id)).toMatchObject({ title, ...links })
    expect(onStudyNotesChanged).toHaveBeenCalledTimes(1)

    // A previously valid link may go stale; an omitted PATCH field is still unchanged.
    store.db.prepare('DELETE FROM exams WHERE id = ?').run(examId)
    expect(await (await patch({ pinned: true })).json()).toMatchObject({ pinned: true, ...links })
    expect(await (await patch({ examId: null })).json()).toMatchObject({ examId: null, materialId })
    expect(await (await patch({ materialId: null })).json()).toMatchObject({
      examId: null,
      materialId: null
    })
  })

  it('uses the fixture download directory in isolated Electron runtimes', async () => {
    vi.stubEnv('STUDYNEXT_DATA_DIR', directory)
    vi.stubEnv('STUDYNEXT_TEST_BACKGROUND', '1')
    vi.stubEnv('STUDYNEXT_TEST_ALLOW_EXTERNAL_DOWNLOAD_DIR', '0')
    const route = localTextMaterial(fixture.material.id, 'isolated.txt')
    expect(await (await post(route)).json()).toMatchObject({ status: 'ok' })
  })

  it('reports unexpected exception types without exposing error details to callers', async () => {
    vi.spyOn(fixture.options.portal, 'getMaterialLocalFile').mockImplementationOnce(() => {
      throw new TypeError('fixture private diagnostic')
    })
    await expectError(
      await post(`/v1/materials/${fixture.material.id}/extract?fixture=query`),
      500,
      'INTERNAL_ERROR'
    )
    expect(fixture.unexpectedErrors.splice(0)).toEqual(['TypeError'])
  })

  it('coalesces simultaneous extraction and keeps the shared work alive after one disconnect', async () => {
    const route = localTextMaterial(fixture.material.id, 'shared.txt')
    const work = gate()
    const original = documentExtractor.extractDocumentText
    const extract = vi
      .spyOn(documentExtractor, 'extractDocumentText')
      .mockImplementation(async (...args) => {
        await work.ready
        return original(...args)
      })
    const lookup = vi.spyOn(fixture.options.portal, 'getMaterialLocalFile')
    const controller = new AbortController()
    const first = request(route, { method: 'POST', signal: controller.signal })
    const cancelled = expect(first).rejects.toMatchObject({ name: 'AbortError' })
    // Observe the server-side socket close, not just the client's fetch rejection.
    const closed = vi.fn()
    fixture.bridge['run']?.server.once('request', (_req, res) => res.once('close', closed))
    try {
      await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1))
      const second = post(route)
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2))
      controller.abort()
      await cancelled
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
      expect(extract.mock.calls[0]?.[1]?.signal?.aborted).toBe(false)
      work.release()
      expect(await (await second).json()).toMatchObject({ status: 'ok', cached: false })
      expect(extract).toHaveBeenCalledTimes(1)
    } finally {
      controller.abort()
      work.release()
    }
  })

  it('aborts active work when the last waiter disconnects and lets a later request retry', async () => {
    const route = localTextMaterial(fixture.material.id, 'retry.txt')
    const aborted = vi.fn()
    const extract = vi
      .spyOn(documentExtractor, 'extractDocumentText')
      .mockImplementationOnce(async (_path, options) => {
        if (!options?.signal) throw new Error('Missing extraction signal')
        const signal = options.signal
        return new Promise((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted()
              reject(signal.reason)
            },
            { once: true }
          )
        })
      })
    const controller = new AbortController()
    const cancelled = expect(
      request(route, { method: 'POST', signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' })
    try {
      await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(1))
      controller.abort()
      await cancelled
      await vi.waitFor(() => expect(aborted).toHaveBeenCalledTimes(1))
      expect(await (await post(route)).json()).toMatchObject({ status: 'ok', cached: false })
      expect(extract).toHaveBeenCalledTimes(2)
    } finally {
      controller.abort()
    }
  })

  it('runs at most two extractions and skips a disconnected queued request', async () => {
    const { material, course, options } = fixture
    options.store.replaceProviderMaterials(course.id, [
      { externalId: material.externalId!, name: material.name, kind: 'file', sourceUrl: signedUrl },
      ...[1, 2, 3].map((i) => ({
        externalId: 'extra-' + i,
        name: `extra-${i}.txt`,
        kind: 'file' as const,
        sourceUrl: signedUrl
      }))
    ])
    const [first, second, skipped, last] = options.store
      .listMaterials()
      .map(({ id }, i) => localTextMaterial(id, `budget-${i}.txt`))
    if (!first || !second || !skipped || !last) throw new Error('Missing extraction fixtures')
    const work = gate()
    const original = documentExtractor.extractDocumentText
    const extract = vi
      .spyOn(documentExtractor, 'extractDocumentText')
      .mockImplementation(async (...args) => {
        await work.ready
        return original(...args)
      })
    const lookup = vi.spyOn(options.portal, 'getMaterialLocalFile')
    const controller = new AbortController()
    const running = [post(first), post(second)]
    try {
      await vi.waitFor(() => expect(extract).toHaveBeenCalledTimes(2))
      const closed = vi.fn()
      fixture.bridge['run']?.server.once('request', (_req, res) => res.once('close', closed))
      const cancelled = expect(
        request(skipped, { method: 'POST', signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(3))
      running.push(post(last))
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(4))
      expect(extract).toHaveBeenCalledTimes(2)
      controller.abort()
      await cancelled
      await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
      work.release()
      for (const response of await Promise.all(running)) {
        expect(await response.json()).toMatchObject({ status: 'ok' })
      }
      expect(extract.mock.calls.map(([path]) => path).sort()).toEqual(
        [0, 1, 3].map((i) => join(directory, `budget-${i}.txt`))
      )
    } finally {
      controller.abort()
      work.release()
      await Promise.allSettled(running)
    }
  })

  it('retries transient extraction errors without overwriting the cache and refreshes old versions', async () => {
    const { store, portal } = fixture.options
    const { id } = fixture.material
    const route = localTextMaterial(id, 'lecture.txt')
    const list = vi.spyOn(portal, 'listMaterialLocalFiles')
    expect(await (await post(`/v1/materials/${id}/download`)).json()).toMatchObject({
      status: 'already_local'
    })
    expect(await (await post(route)).json()).toMatchObject({ status: 'ok', cached: false })
    store.db
      .prepare('UPDATE material_text_cache SET extractor_version = 1 WHERE material_id = ?')
      .run(id)
    const original = store.getMaterialTextCache(id)
    const upsert = vi.spyOn(store, 'upsertMaterialTextCache')
    vi.spyOn(documentExtractor, 'extractDocumentText').mockResolvedValueOnce({
      status: 'transient_error',
      format: 'text',
      reason: 'File is temporarily unavailable.'
    })
    expect(await (await post(route)).json()).toMatchObject({
      status: 'transient_error',
      format: 'text',
      pageCount: 0,
      totalChars: 0,
      cached: false,
      extractedAt: null,
      reason: 'File is temporarily unavailable.'
    })
    expect(upsert).not.toHaveBeenCalled()
    expect(store.getMaterialTextCache(id)).toEqual(original)
    expect(await (await post(route)).json()).toMatchObject({ status: 'ok', cached: false })
    expect(store.getMaterialTextCache(id)?.extractorVersion).toBe(
      documentExtractor.DOCUMENT_EXTRACTOR_VERSION
    )
    expect(list).not.toHaveBeenCalled()
  })

  it('verifies local files, refreshes changed extraction caches, and preserves read-only cache state', async () => {
    const {
      material,
      options: { store }
    } = fixture
    const route = '/v1/materials/' + material.id + '/extract'
    await expectError(await post(route), 404, 'MATERIAL_NOT_LOCAL')
    store.db.prepare('UPDATE materials SET name = ? WHERE id = ?').run('讲义.txt', material.id)
    const savePath = join(directory, 'renamed-download')
    writeFileSync(savePath, '图论算法')
    fixture.publish(downloadRecord({ state: 'completed', savePath, materialId: material.id }))
    expect(await (await post(route)).json()).toMatchObject({
      status: 'ok',
      format: 'text',
      pageCount: 1,
      cached: false
    })
    expect(store.getMaterialTextPages(material.id, 1, 1)).toEqual([
      { pageNumber: 1, text: '图论算法' }
    ])
    expect(await (await post(route)).json()).toMatchObject({ status: 'ok', cached: true })
    writeFileSync(savePath, '新版遍历算法')
    expect(await (await post(route)).json()).toMatchObject({ status: 'ok', cached: false })
    expect(store.searchMaterialText({ query: '图论算法', limit: 5 })).toEqual([])
    Object.defineProperty(store, 'readOnly', { value: true })
    const text = '临时测试\nBearer short-FiXtUrE'
    writeFileSync(savePath, text)
    expect(await (await post(route, { force: true })).json()).toMatchObject({
      status: 'ok',
      cached: false,
      totalChars: sanitizeMaterialText(text).length
    })
    expect(store.getMaterialTextPages(material.id, 1, 1)[0]?.text).toBe('新版遍历算法')
  })

  it('filters, validates auth, and waits for a verified batch completion', async () => {
    const { material, course, options } = fixture
    const route = '/v1/materials/download-batch'
    await expectError(await post(route, { waitTimeoutMs: 60_001 }), 400, 'INVALID_REQUEST')
    options.requireVerifiedActiveAccount.mockRejectedValueOnce(
      new UserFacingError('CHAOXING_NOT_AUTHENTICATED', 'fixture')
    )
    await expectError(await post(route, { courseId: course.id }), 403, 'CHAOXING_NOT_AUTHENTICATED')
    expect(
      await (await post(route, { courseId: course.id, extensions: ['txt'] })).json()
    ).toMatchObject({ ok: true, completed: [] })
    expect(fixture.downloadFile).not.toHaveBeenCalled()
    const started = downloadRecord({ materialId: material.id })
    fixture.downloadFile.mockImplementationOnce(async () => {
      fixture.publish(started)
      setTimeout(() => {
        writeFileSync(started.savePath!, 'local file')
        fixture.publish({ ...started, state: 'completed', receivedBytes: 10 })
      }, 20)
      return started
    })
    const response = await post(route, {
      materialIds: [material.id],
      extensions: ['.PDF'],
      waitTimeoutMs: 500
    })
    expect(await response.json()).toMatchObject({
      ok: true,
      completed: [{ materialId: material.id, savePath: started.savePath, fileSize: 10 }],
      failed: []
    })
    expect(
      await (await post(route, { courseId: course.id, waitTimeoutMs: 0 })).json()
    ).toMatchObject({
      alreadyLocal: [{ materialId: material.id, savePath: started.savePath }],
      completed: []
    })
    expect(options.portal['downloadListeners'].size).toBe(0)
  })

  it('offers only the specified routes and validates attachment indices', async () => {
    await expectError(await post('/v1/settings'), 404, 'NOT_FOUND')
    await expectError(await post(`/v1/tasks/${fixture.task.id}/submit`), 404, 'NOT_FOUND')
    await expectError(
      await post(`/v1/tasks/${fixture.task.id}/attachments/-1/download`),
      400,
      'INVALID_REQUEST'
    )
    await expectError(
      await post(`/v1/tasks/${fixture.task.id}/attachments/1/download`),
      404,
      'TASK_ATTACHMENT_NOT_FOUND'
    )
  })
})
