import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import type {
  ChaoxingSessionStatus,
  CourseScoreOverviewDto,
  PortalDownload,
  TaskUpsertInput,
  UnipusSessionStatus
} from '@shared/types'
import { AgentBridgeService } from '../../src/main/agent-bridge/server'
import { CourseActivityRepository } from '../../src/main/integrations/chaoxing/activities/repository'
import { ChaoxingActivityService } from '../../src/main/integrations/chaoxing/activities/service'
import { ChaoxingActivityClient } from '../../src/main/integrations/chaoxing/activities/client'
import type { CourseActivityDraft } from '../../src/main/integrations/chaoxing/activities/types'
import { readUnipusSessionStatus } from '../../src/main/integrations/unipus/service'
import { UserFacingError } from '../../src/main/lib/errors'
import type { PortalService } from '../../src/main/portal/service'
import type { CreateTaskOptions } from '../../src/main/storage/domain/tasks'
import { StudyNextStore } from '../../src/main/storage/store'
import { AgentBridgeClient } from '../../src/mcp/bridge-client'
import { sanitizeAgentResult } from '../../src/mcp/sanitize'
import {
  sanitizeMaterialText,
  sanitizeTextForAgent,
  stripUrlQuery
} from '../../src/shared/agent-text'
import { createToolRegistry } from '../../src/mcp/tools'

const signed =
  'https://user:fixture-password@mooc1.chaoxing.com/resource?uid=fixture-query#fragment'
const safe = 'https://mooc1.chaoxing.com/resource'
const portalUrl = `${safe}?cpi=fixture-cpi`
const noteText = `uid: an exercise, enc = a variable, school: 示例大学\n[复习资料](${signed})\nCookie: SID=fixture-cookie\n保留这一行`
const now = new Date(2026, 11, 7, 8)
const moment = (days: number, hour = 12) => new Date(2026, 11, 7 + days, hour).toISOString()
const noteTitle = '复习笔记 TESTMARK'
const workspaceId = 'fixture-workspace'
const unipusSecrets =
  'eyJmockHeader.eyJmockPayload.mock-signature\nu-openid: PRIVATE-ID\nx-annotator-auth-token: Bearer PRIVATE-ANNOTATOR\nPORTAL_STATE_PERSISTENT={"profile":"PRIVATE-PROFILE"}'
const unipusStatus: UnipusSessionStatus = {
  ...readUnipusSessionStatus(null),
  authState: 'authenticated',
  accountBound: true,
  syncState: 'partial',
  lastSyncAt: moment(0, 6),
  lastCompleteSyncAt: moment(-2),
  lastOutcome: 'partial',
  syncedCourses: 1,
  syncedTasks: 2,
  syncedChapters: 3,
  syncedExams: 4,
  syncedNotices: 5,
  syncedMaterials: 6,
  message: 'U校园部分数据已同步。',
  warnings: ['通知读取失败']
}
const sessionStatus: ChaoxingSessionStatus = {
  authState: 'authenticated',
  connection: 'web_session',
  message: '同步完成',
  displayName: '示例用户',
  school: '示例大学',
  studentId: 'fixture-account-id',
  checkedAt: moment(0, 7),
  lastSyncAt: moment(0, 7),
  lastCompleteSyncAt: moment(-1),
  lastAttemptAt: moment(0, 7),
  lastOutcome: 'partial',
  lastOperationState: 'partial',
  syncedCourses: 2,
  syncedTasks: 3,
  syncedChapters: 1,
  syncedExams: 1,
  syncedNotices: 1,
  syncedMaterials: 2,
  transport: 'session_fetch',
  httpStatus: 200,
  cookieDomainCount: 1,
  detail: signed
}

let directory: string
let store: StudyNextStore
let fixture: ReturnType<typeof seed>
let registry: ReturnType<typeof createToolRegistry>
let bridge: AgentBridgeService | undefined

function seed(store: StudyNextStore) {
  const course = store.upsertProviderCourse({
    externalId: '101:202',
    clazzId: '202',
    name: '算法 TESTMARK',
    teacher: 'School: 示例大学',
    className: 'Class A',
    semester: '2026 秋季学期',
    semesterStart: '2026-12-06',
    maxWeek: 16,
    sourceUrl: signed,
    schedule: [
      {
        id: 'odd',
        weekday: 1,
        startTime: '09:00',
        endTime: '10:00',
        location: '单双周教室',
        weeks: '1-16(单)'
      },
      {
        id: 'even',
        weekday: 1,
        startTime: '10:00',
        endTime: '11:00',
        location: '单双周教室',
        weeks: '1-16(双)'
      }
    ]
  }).course
  const remote = store.upsertProviderCourse({
    externalId: '303:404',
    clazzId: '404',
    name: '另一门课程',
    teacher: '另一位老师',
    sourceUrl: portalUrl
  }).course
  const historical = store.upsertProviderCourse({
    externalId: '505:606',
    name: '已结束学期',
    teacher: '',
    sourceUrl: null,
    semesterStart: '2021-01-01',
    maxWeek: 16
  }).course
  store.updateSettings({
    scheduleAdjustments: [
      { id: 'holiday', kind: 'holiday', date: '2026-12-07', label: '休假' },
      {
        id: 'makeup',
        kind: 'swap',
        date: '2026-12-12',
        label: '补周一',
        sourceWeekday: 1,
        sourceWeek: 1
      }
    ]
  })
  const chapter = store.upsertSnapshotChapter(
    {
      courseId: course.id,
      externalId: 'chapter',
      title: '章节 TESTMARK',
      sortOrder: 1,
      progress: 50,
      sourceUrl: signed,
      sections: [
        {
          number: '1',
          title: '概念',
          completed: false,
          pendingCount: 1,
          locked: false,
          sourceUrl: signed,
          resources: [{ name: '课件', size: null, type: null, url: signed, objectId: null }]
        }
      ]
    },
    'chaoxing'
  ).chapter
  for (const completed of [true, false]) {
    store.upsertSnapshotPoint(
      {
        courseId: course.id,
        chapterId: chapter.id,
        externalId: `point-${completed}`,
        title: `任务点 ${completed}`,
        kind: 'video',
        completed,
        durationMinutes: null,
        sortOrder: 1
      },
      'chaoxing'
    )
  }
  const createTask = (
    title: string,
    changes: Partial<TaskUpsertInput> = {},
    options: CreateTaskOptions = {}
  ) =>
    store.createTask(
      {
        title,
        description: `读取 [资料](${signed})。`,
        courseId: course.id,
        priority: 'medium',
        kind: 'homework',
        dueAt: moment(1),
        reminderOffsets: [60],
        sourceUrl: signed,
        ...changes
      },
      { source: 'chaoxing', ...options }
    )
  const task = createTask(
    '实验 A',
    {},
    {
      promptSummary: 'TESTMARK 请说明 uid: 样例与 enc=变量。',
      teacherFeedback: `参见 ${signed}`,
      attachments: [
        { name: '本地附件.pdf', size: '3 B', objectId: 'a'.repeat(24) },
        { name: '等待下载.pdf', size: null, objectId: 'b'.repeat(24) }
      ]
    }
  )
  const overdue = createTask('旧任务', { dueAt: moment(-1) })
  const unknown = createTask('待确认时间', { dueAt: UNKNOWN_DUE_AT })
  const submitted = createTask('已交', {}, { platformStatusKind: 'submitted' })
  const reviewed = createTask('已批阅', {}, { platformStatusKind: 'reviewed' })
  const archived = createTask('已截止关闭', { dueAt: moment(-2) }, { submissionClosed: true })
  const ambiguous = [createTask('同名作业'), createTask('同名作业')]
  const demoTask = createTask('DEMO TESTMARK', { dueAt: moment(0) }, { source: 'demo' })
  store.db
    .prepare('INSERT INTO task_change_log VALUES (?, ?, ?, ?, ?, ?)')
    .run(
      'change',
      task.id,
      moment(0),
      'chaoxing',
      `更新 ${signed}`,
      JSON.stringify([{ field: 'dueAt', from: UNKNOWN_DUE_AT, to: task.dueAt }])
    )
  store.saveHomeworkSubmissionDraft(task.id, {
    autoSaveCloudDraft: false,
    answers: [
      {
        questionKey: 'question',
        questionIndex: 1,
        contentMarkdown: 'PRIVATE_DRAFT_ANSWER',
        writeMode: 'replace',
        files: []
      }
    ]
  })
  store.markHomeworkDraftTimestamps(task.id, { lastProbedAt: moment(0), lastStagedAt: moment(0) })
  const exam = store.upsertProviderExam({
    externalId: 'exam',
    title: '期末 TESTMARK',
    courseName: course.name,
    startAt: moment(2),
    endAt: moment(2, 13),
    durationMinutes: 60,
    examStatus: '未开始',
    answerStatus: '未作答',
    mode: '线上',
    sourceUrl: signed
  }).exam
  store.upsertProviderNotice({
    externalId: 'notice',
    title: '资料通知',
    body: `TESTMARK 请阅读 ${signed}。`,
    courseName: course.name,
    publishedAt: moment(-1),
    read: false,
    url: signed,
    sender: '示例老师'
  })
  const note = store.createStudyNote({
    courseId: course.id,
    chapterId: chapter.id,
    taskId: task.id,
    examId: exam.id,
    title: noteTitle,
    content: noteText,
    kind: 'review',
    tags: ['TESTMARK'],
    reviewState: 'to_review',
    pinned: true
  })
  store.replaceProviderMaterials(course.id, [
    {
      externalId: 'material-local',
      name: '讲义.pdf',
      kind: 'file',
      sourceUrl: signed,
      url: signed,
      folderPath: 'TESTMARK/讲义'
    },
    { externalId: 'material-live', name: '远程讲义.pdf', kind: 'file', sourceUrl: portalUrl },
    { externalId: 'folder', name: '讲义.pdf', kind: 'folder' },
    { externalId: 'ambiguous-a', name: '共有课件.pdf', kind: 'file' }
  ])
  store.replaceProviderMaterials(remote.id, [
    { externalId: 'ambiguous-b', name: '共有课件.pdf', kind: 'file' }
  ])
  const [localMaterial, liveMaterial] = ['material-local', 'material-live'].map((externalId) =>
    store.listMaterials().find((material) => material.externalId === externalId)
  )
  if (!localMaterial || !liveMaterial) throw new Error('Missing material fixtures')
  const localMaterialPath = join(directory, '讲义.pdf')
  const localAttachmentPath = join(directory, '本地附件.pdf')
  writeFileSync(localMaterialPath, 'pdf')
  writeFileSync(localAttachmentPath, 'pdf')
  store.upsertMaterialLocalFile({
    materialId: localMaterial.id,
    courseId: course.id,
    downloadId: null,
    filename: localMaterial.name,
    savePath: localMaterialPath,
    fileSize: 3,
    downloadedAt: moment(0)
  })
  store.upsertDownload({
    id: 'attachment-download',
    filename: '本地附件.pdf',
    url: signed,
    state: 'completed',
    receivedBytes: 3,
    totalBytes: 3,
    startedAt: moment(0),
    completedAt: moment(0),
    savePath: localAttachmentPath,
    attachmentTaskId: task.id,
    attachmentObjectId: 'a'.repeat(24),
    attachmentIndex: 0
  })
  const repository = new CourseActivityRepository(store.db)
  const activity: CourseActivityDraft = {
    externalId: '101:202:1',
    courseKey: '101:202',
    courseId: '101',
    clazzId: '202',
    courseName: course.name,
    activeId: '1',
    title: '课堂活动 TESTMARK',
    kind: 'ordinary',
    status: 'active',
    participation: 'not_completed',
    participationLabel: '待完成',
    requirements: ['unknown'],
    startAt: moment(0, 7),
    endAt: moment(0, 11),
    completedAt: null,
    sourceUrl: signed,
    source: 'chaoxing',
    platformType: null,
    platformOtherId: null
  }
  repository.upsertMany(
    [
      activity,
      {
        ...activity,
        externalId: '101:202:2',
        activeId: '2',
        title: '已完成活动',
        participation: 'completed',
        completedAt: moment(0, 7)
      }
    ],
    moment(0, 7)
  )
  repository.recordScan({
    courseKey: activity.courseKey,
    courseName: activity.courseName,
    status: 'partial',
    checkedAt: moment(0, 7),
    message: `部分读取 ${signed}`,
    activityCount: 2
  })
  repository.setCourseIgnored('303:404', true)
  const overview: CourseScoreOverviewDto = {
    courseKey: '101:202',
    availability: 'ok',
    checkedAt: moment(-1),
    overallScore: 80,
    maxScore: 100,
    progressPercent: 55,
    weights: [
      {
        key: 'work',
        label: '作业',
        weightPercent: 20,
        earnedScore: 16,
        fullScore: 20,
        detail: signed
      }
    ],
    warnings: []
  }
  store.upsertCourseScoreOverview(course.id, overview)
  store.setMeta(
    'chaoxing_session_status',
    JSON.stringify({ ...sessionStatus, token: 'fixture-session-secret' })
  )
  return {
    course,
    remote,
    historical,
    chapter,
    task,
    unknown,
    overdue,
    submitted,
    reviewed,
    archived,
    ambiguous,
    demoTask,
    exam,
    note,
    localMaterial,
    liveMaterial,
    localMaterialPath,
    localAttachmentPath,
    repository,
    activity,
    overview,
    createTask
  }
}

function seedUnipus() {
  const course = store.upsertProviderCourse(
    {
      externalId: 'unipus:course:42',
      name: '英语 TESTMARK',
      teacher: 'U校园老师',
      sourceUrl: null,
      learningProgress: {
        finishedPoints: 95,
        totalPoints: 257,
        continueStudyUrl: 'https://ucontent.unipus.cn/book?cid=42'
      }
    },
    'unipus'
  ).course
  const chapter = store.upsertSnapshotChapter(
    {
      courseId: course.id,
      externalId: 'unipus:unit:42:u5',
      title: '阅读 TESTMARK',
      sortOrder: 0,
      progress: 25,
      learningStrategy: { caption: '必修阅读', requirement: 'required', studyEndAt: moment(3) }
    },
    'unipus'
  ).chapter
  const task = fixture.createTask(
    '英语作业 TESTMARK',
    {
      courseId: course.id,
      sourceUrl: 'https://uai.unipus.cn/app/homework/my-homework/do/42?versionId=8'
    },
    { source: 'unipus', teacherFeedback: unipusSecrets }
  )
  const exam = store.upsertProviderExam(
    {
      externalId: 'unipus:exam:42',
      title: '口语 TESTMARK',
      courseName: course.name,
      startAt: moment(1),
      endAt: moment(1, 13)
    },
    'unipus'
  ).exam
  store.upsertProviderNotice(
    {
      externalId: 'unipus:notice:42',
      title: '通知 TESTMARK',
      body: unipusSecrets,
      publishedAt: moment(-1),
      read: false
    },
    'unipus'
  )
  store.replaceProviderMaterials(
    course.id,
    [{ externalId: 'unipus:material:42', name: '讲义 TESTMARK.pdf', kind: 'file' }],
    'unipus'
  )
  store.upsertCourseScoreOverview(
    course.id,
    {
      ...fixture.overview,
      courseKey: 'unipus:course:42',
      overallScore: 52.9,
      weights: [
        {
          key: 'time',
          label: '必修学习时长',
          weightPercent: 50,
          earnedScore: 50,
          fullScore: 50,
          originScore: 100,
          progressPercent: null,
          detail: '10:44:28'
        }
      ]
    },
    'unipus'
  )
  const note = store.createStudyNote({
    courseId: course.id,
    title: '英语复习 TESTMARK',
    content: '',
    kind: 'review',
    tags: [],
    reviewState: 'to_review',
    pinned: false
  })
  const noteWithTask = store.createStudyNote({
    courseId: null,
    taskId: task.id,
    title: '作业复习 TESTMARK',
    content: '',
    kind: 'review',
    tags: [],
    reviewState: 'to_review',
    pinned: false
  })
  store.bindUnipusAccount('PRIVATE-UNIPUS-BINDING')
  store.setMeta(
    'unipus_session_status',
    JSON.stringify({ ...unipusStatus, schoolId: '32', openId: 'PRIVATE-STORED-ID' })
  )
  return { course, chapter, task, exam, note, noteWithTask }
}

function writeRegistry(id = workspaceId): void {
  writeFileSync(
    join(directory, 'account-workspaces.json'),
    JSON.stringify({
      version: 1,
      activeWorkspaceId: id,
      workspaces: [
        {
          id,
          accountId: 'fixture-account',
          platformUid: '1234',
          filePath: 'fixture.sqlite',
          status: 'active'
        }
      ]
    }),
    'utf8'
  )
}

beforeEach(() => {
  directory = mkdtempSync(join(process.cwd(), '.tmp-mcp-tools-'))
  writeRegistry()
  store = new StudyNextStore(join(directory, 'fixture.sqlite'))
  fixture = seed(store)
  registry = createToolRegistry({ dataDir: directory, now: () => now })
})

afterEach(async () => {
  await bridge?.stop()
  bridge = undefined
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

async function run(tool: string, args: object = {}): Promise<unknown> {
  const response = await registry.call(`studynext_${tool}`, args)
  expect(response).toMatchObject({
    isError: false,
    result: { freshness: { workspaceId, dbExists: true, warnings: expect.any(Array) } }
  })
  return response.result
}

async function runOfflineDownload(
  tool: 'download_file' | 'download_course_materials',
  args: object
): Promise<unknown> {
  const response = await registry.call(`studynext_${tool}`, args)
  expect(response).toMatchObject({
    isError: true,
    result: {
      status: 'bridge_offline',
      needsBridge: true,
      errorCode: 'BRIDGE_OFFLINE',
      alreadyLocal: expect.any(Array),
      message: expect.any(String),
      freshness: {
        workspaceId,
        dbExists: true,
        bridgeConnected: false,
        warnings: expect.any(Array)
      }
    }
  })
  return response.result
}

function addTextMaterial(content: string) {
  store.replaceProviderMaterials(fixture.course.id, [
    {
      externalId: 'text-material',
      name: '笔记资料.txt',
      kind: 'file',
      folderPath: '课件 / 第 1 章'
    }
  ])
  const material = store.listMaterials().find((item) => item.externalId === 'text-material')!
  const savePath = join(directory, material.name)
  writeFileSync(savePath, content)
  store.upsertMaterialLocalFile({
    materialId: material.id,
    courseId: material.courseId,
    filename: material.name,
    savePath,
    fileSize: Buffer.byteLength(content),
    downloadId: null,
    downloadedAt: moment(0)
  })
  return { material, savePath }
}

describe('StudyNext cache queries', () => {
  it('reports sanitized totalChars on an offline read without trusting a legacy cache', async () => {
    const text = '公开课件\nBearer short-FiXtUrE'
    const { material, savePath } = addTextMaterial(text)
    const { fileSize } = store.getMaterialLocalFile(material.id)!
    store.upsertMaterialTextCache({
      materialId: material.id,
      filePath: savePath,
      fileSize,
      fileMtimeMs: statSync(savePath).mtimeMs,
      extractedAt: moment(0),
      format: 'text',
      status: 'ok',
      extractorVersion: 1,
      pages: [{ pageNumber: 1, text: 'stale cache' }]
    })
    const sanitized = sanitizeMaterialText(text)
    expect(await run('read_material_content', { materialId: material.id })).toMatchObject({
      status: 'ok',
      cached: false,
      totalChars: sanitized.length,
      pages: [{ pageNumber: 1, text: sanitized }]
    })
    expect(store.getMaterialTextCache(material.id)?.extractorVersion).toBe(1)
  })

  it('exposes seventeen tools, reads local text offline without writing SQLite, and bounds pagination', async () => {
    // The academic-summary tool is listed even when academic access is disabled.
    expect(registry.definitions).toHaveLength(17)
    expect(
      registry.definitions.some((tool) => tool.name === 'studynext_get_academic_summary')
    ).toBe(true)
    const lines = Array.from({ length: 23 }, (_, index) => '第' + index + '页' + '课'.repeat(2100))
    const { material, savePath } = addTextMaterial(
      'Cookie: SID=offline-private\n' + lines.join('\n')
    )
    const result = await run('read_material_content', {
      materialId: material.id,
      pageEnd: 30,
      maxChars: 1000
    })
    expect(result).toMatchObject({
      status: 'ok',
      cached: false,
      truncated: true,
      hasMore: true,
      nextPageStart: 1,
      nextCharOffset: 1000,
      pages: [{ pageNumber: 1, text: expect.stringMatching(/^第0页/) }]
    })
    expect(JSON.stringify(result)).not.toContain('offline-private')
    expect(store.getMaterialTextCache(material.id)).toBeNull()
    expect(
      await runOfflineDownload('download_course_materials', {
        courseQuery: '算法',
        folderPath: '课件',
        extensions: ['TXT']
      })
    ).toMatchObject({
      alreadyLocal: [{ materialId: material.id, savePath }]
    })
    expect(
      await runOfflineDownload('download_course_materials', {
        courseQuery: '算法',
        folderPath: '课件',
        includeSubfolders: false
      })
    ).toMatchObject({
      alreadyLocal: []
    })
    expect(
      await run('search_material_text', {
        materialId: material.id,
        query: '第0页',
        indexMissing: true
      })
    ).toMatchObject({
      indexedMaterialsCount: 0,
      unindexedLocalMaterialsCount: 1,
      hits: []
    })
    expect(
      await registry.call('studynext_upsert_study_note', { title: 'offline', content: '' })
    ).toMatchObject({
      isError: true,
      result: { error: { code: 'BRIDGE_OFFLINE' } }
    })
  })
  it('builds the briefing with holiday suppression, next makeup class, and actionable items', async () => {
    expect(await run('get_briefing', { refresh: true })).toMatchObject({
      date: '2026-12-07',
      dayAdjustment: { kind: 'holiday' },
      todayClasses: [],
      nextUpcomingClass: { date: '2026-12-12', session: { id: 'odd' } },
      urgentTasks: expect.arrayContaining([expect.objectContaining({ id: fixture.overdue.id })]),
      unknownDueTaskCount: 1,
      upcomingExams: {
        items: [expect.objectContaining({ exam: expect.objectContaining({ id: fixture.exam.id }) })]
      },
      recentNotices: { unreadCount: 1, items: [expect.objectContaining({ title: '资料通知' })] },
      activeActivities: {
        activities: [expect.objectContaining({ title: fixture.activity.title })],
        health: { partialCourses: 1 }
      },
      notesToReview: [expect.objectContaining({ id: fixture.note.id })],
      freshness: {
        lastOutcome: 'partial',
        staleMinutes: 60,
        bridgeConnected: false,
        warnings: expect.arrayContaining([expect.stringContaining('桌面端当前未运行')])
      }
    })
  })

  it('uses teaching week parity, holiday and makeup rules, and case-insensitive course filters', async () => {
    const expected = Array.from({ length: 8 }, (_, offset) => ({
      date: `2026-12-${String(7 + offset).padStart(2, '0')}`,
      sessions:
        offset === 5
          ? [expect.objectContaining({ session: expect.objectContaining({ id: 'odd' }) })]
          : offset === 7
            ? [expect.objectContaining({ session: expect.objectContaining({ id: 'even' }) })]
            : []
    }))
    expect(
      await run('get_schedule', { startDate: '2026-12-07', days: 8, courseQuery: 'class a' })
    ).toMatchObject({
      startDate: '2026-12-07',
      days: expected
    })
    expect(await run('get_briefing', { date: '2026-12-14' })).toMatchObject({
      todayClasses: [expect.objectContaining({ session: expect.objectContaining({ id: 'even' }) })]
    })
    expect(
      await registry.call('studynext_get_schedule', { startDate: '2026-02-30' })
    ).toMatchObject({ isError: true })
  })

  it('normalizes unknown due dates, filters workflow scopes, and verifies attachment paths', async () => {
    expect(await run('list_tasks', { query: '待确认' })).toMatchObject({
      tasks: [{ id: fixture.unknown.id, dueAt: null, dueAtUnknown: true }]
    })
    expect(await run('list_tasks', { scope: 'upcoming', query: '待确认' })).toMatchObject({
      tasks: []
    })
    expect(await run('list_tasks', { scope: 'overdue' })).toMatchObject({
      tasks: [{ id: fixture.overdue.id }]
    })
    expect(await run('list_tasks', { scope: 'submitted' })).toMatchObject({
      tasks: [{ id: fixture.submitted.id }]
    })
    expect(await run('list_tasks', { scope: 'reviewed' })).toMatchObject({
      tasks: [{ id: fixture.reviewed.id }]
    })
    expect(await run('list_tasks', { scope: 'archived' })).toMatchObject({
      tasks: [{ id: fixture.archived.id }]
    })
    expect(await run('list_tasks', { query: '实验 A', courseQuery: 'class a' })).toMatchObject({
      tasks: [
        {
          id: fixture.task.id,
          sourceUrl: safe,
          teacherFeedback: `参见 ${safe}`,
          hasLocalDraft: true,
          attachments: [{ localPath: fixture.localAttachmentPath }, { localPath: null }]
        }
      ]
    })
    expect(await run('list_tasks', { query: 'DEMO TESTMARK' })).toMatchObject({ tasks: [] })
    expect(await run('list_tasks', { query: 'demo testmark', includeDemo: true })).toMatchObject({
      tasks: [{ id: fixture.demoTask.id, source: 'demo' }]
    })
  })

  it('handles ambiguous task names and returns details, sanitized history, links, and draft metadata only', async () => {
    expect(await run('get_task_detail', { query: '同名作业' })).toMatchObject({
      matched: false,
      ambiguous: true,
      candidates: expect.arrayContaining(
        fixture.ambiguous.map(({ id }) => expect.objectContaining({ id }))
      )
    })
    const detail = await run('get_task_detail', { taskId: fixture.task.id })
    expect(detail).toMatchObject({
      matched: true,
      task: {
        id: fixture.task.id,
        description: `读取 [资料](${safe})。`,
        promptSummary: 'TESTMARK 请说明 uid: 样例与 enc=变量。',
        reminders: [{ offsetMinutes: 60 }]
      },
      changeHistory: expect.arrayContaining([
        expect.objectContaining({
          summary: `更新 ${safe}`,
          changes: [{ field: 'dueAt', from: null, to: fixture.task.dueAt }]
        })
      ]),
      linkedNotes: [{ title: noteTitle }],
      draftSummary: { answerCount: 1, lastProbedAt: moment(0), lastStagedAt: moment(0) }
    })
    expect(JSON.stringify(detail)).not.toContain('PRIVATE_DRAFT_ANSWER')
    expect(JSON.stringify(detail)).not.toContain(UNKNOWN_DUE_AT)
  })

  it('lists optional course details, progress, local materials, and cache availability', async () => {
    const result = await run('list_courses', {
      activeOnly: true,
      query: 'school:',
      includeChapters: true,
      includeMaterials: true,
      includeScores: true
    })
    expect(result).toMatchObject({
      courses: [
        {
          id: fixture.course.id,
          teacher: 'School: 示例大学',
          sourceUrl: safe,
          pendingTaskCount: 5,
          progressSummary: {
            hasStudyPoints: true,
            donePoints: 1,
            totalPoints: 2,
            percent: 50,
            chapterCount: 1
          },
          chapters: [
            {
              id: fixture.chapter.id,
              sourceUrl: safe,
              sections: [{ sourceUrl: safe, resources: [{ url: null }] }],
              studyPoints: expect.arrayContaining([expect.objectContaining({ status: 'done' })])
            }
          ],
          materials: expect.arrayContaining([
            expect.objectContaining({
              id: fixture.localMaterial.id,
              folderPath: 'TESTMARK/讲义',
              localPath: fixture.localMaterialPath,
              url: safe,
              sourceUrl: safe
            })
          ]),
          scoreOverview: { overallScore: 80, weights: [{ detail: safe }] }
        }
      ]
    })
    const all = await run('list_courses', { activeOnly: true })
    expect(all).toMatchObject({
      courses: expect.arrayContaining([
        expect.objectContaining({ id: fixture.course.id }),
        expect.objectContaining({ id: fixture.remote.id })
      ])
    })
    expect(JSON.stringify(all)).not.toContain(fixture.historical.id)
    const scores = await run('get_course_scores')
    expect(scores).toMatchObject({
      courses: expect.arrayContaining([
        expect.objectContaining({
          course: expect.objectContaining({ id: fixture.remote.id }),
          cached: false,
          scoreOverview: null
        }),
        expect.objectContaining({
          course: expect.objectContaining({ id: fixture.course.id }),
          cached: true
        })
      ])
    })
    expect(
      await run('get_course_scores', { courseId: fixture.remote.id, refresh: false })
    ).toMatchObject({ scoreOverview: null, cached: false, liveRefreshed: false })
  })

  it('classifies exams and returns full unread notice content with cleaned URLs', async () => {
    expect(
      await run('list_exams_and_notices', { courseQuery: 'class a', unreadOnly: true, days: 3 })
    ).toMatchObject({
      exams: [{ id: fixture.exam.id, bucket: 'upcoming', durationMinutes: 60, sourceUrl: safe }],
      notices: [
        {
          title: '资料通知',
          body: `TESTMARK 请阅读 ${safe}。`,
          read: false,
          category: 'course',
          url: safe
        }
      ]
    })
    expect(await run('list_exams_and_notices', { type: 'exams', days: 1 })).toMatchObject({
      exams: [],
      notices: []
    })
  })

  it('searches all eight entity types and excludes demo records by default', async () => {
    const search = await run('search', { query: 'testmark' })
    expect(search).toMatchObject({
      totalMatches: 9,
      results: expect.arrayContaining([
        expect.objectContaining({ kind: 'course' }),
        expect.objectContaining({ kind: 'task' }),
        expect.objectContaining({ kind: 'chapter' }),
        expect.objectContaining({ kind: 'material', localPath: fixture.localMaterialPath }),
        expect.objectContaining({ kind: 'exam' }),
        expect.objectContaining({ kind: 'notice' }),
        expect.objectContaining({ kind: 'note' }),
        expect.objectContaining({ kind: 'activity', sourceUrl: safe })
      ])
    })
    expect(JSON.stringify(search)).not.toContain('DEMO TESTMARK')
    expect(await run('search', { query: 'DEMO TESTMARK', includeDemo: true })).toMatchObject({
      totalMatches: 1
    })
  })

  it('merges platform entities and exact source filters while keeping manual and imported records in all', async () => {
    const unipus = seedUnipus()
    const manual = fixture.createTask(
      '手动任务 TESTMARK',
      { courseId: unipus.course.id },
      { source: 'manual' }
    )
    const imported = store.createImportedCourse('导入课程 TESTMARK')
    expect(await run('list_tasks', { scope: 'all', query: 'TESTMARK' })).toMatchObject({
      tasks: expect.arrayContaining(
        [fixture.task, unipus.task, manual].map(({ id, source }) =>
          expect.objectContaining({ id, source })
        )
      )
    })
    expect(
      await run('list_tasks', {
        scope: 'all',
        query: 'TESTMARK',
        source: 'unipus',
        includeDemo: true
      })
    ).toMatchObject({ tasks: [{ id: unipus.task.id, source: 'unipus' }] })
    expect(
      await run('list_tasks', { scope: 'all', query: 'TESTMARK', source: 'chaoxing' })
    ).toMatchObject({ tasks: [{ id: fixture.task.id, source: 'chaoxing' }] })
    expect(await run('list_courses', { query: 'TESTMARK' })).toMatchObject({
      courses: expect.arrayContaining(
        [fixture.course, unipus.course, imported].map(({ id, source }) =>
          expect.objectContaining({ id, source })
        )
      )
    })
    expect(
      await run('list_courses', { source: 'unipus', includeChapters: true, includeScores: true })
    ).toMatchObject({
      courses: [
        {
          id: unipus.course.id,
          source: 'unipus',
          chapters: [{ id: unipus.chapter.id, learningStrategy: { requirement: 'required' } }],
          scoreOverview: { source: 'unipus', overallScore: 52.9 }
        }
      ]
    })
    expect(await run('list_exams_and_notices')).toMatchObject({
      exams: expect.arrayContaining([
        expect.objectContaining({ id: unipus.exam.id, source: 'unipus' }),
        expect.objectContaining({ id: fixture.exam.id, source: 'chaoxing' })
      ]),
      notices: expect.arrayContaining([
        expect.objectContaining({ source: 'unipus' }),
        expect.objectContaining({ source: 'chaoxing' })
      ])
    })
    expect(await run('list_exams', { source: 'chaoxing' })).toMatchObject({
      exams: [{ id: fixture.exam.id, source: 'chaoxing' }],
      notices: []
    })
    expect(await run('list_notices', { source: 'unipus' })).toMatchObject({
      exams: [],
      notices: [{ source: 'unipus' }]
    })
    expect(await run('list_materials', { query: '讲义', source: 'unipus' })).toMatchObject({
      materials: [{ name: '讲义 TESTMARK.pdf', source: 'unipus' }]
    })
    const search = await run('search', { query: 'TESTMARK', source: 'unipus', includeDemo: true })
    expect(search).toMatchObject({
      totalMatches: 8,
      results: expect.arrayContaining([
        ...['course', 'task', 'chapter', 'exam', 'notice', 'material'].map((kind) =>
          expect.objectContaining({ kind, source: 'unipus' })
        ),
        ...[unipus.note, unipus.noteWithTask].map(({ id }) =>
          expect.objectContaining({ kind: 'note', id, source: 'manual' })
        )
      ])
    })
    expect(search).not.toMatchObject({
      results: expect.arrayContaining([expect.objectContaining({ source: 'chaoxing' })])
    })
    const briefing = await run('get_today_brief', { source: 'unipus' })
    expect(briefing).toMatchObject({
      urgentTasks: expect.arrayContaining([
        expect.objectContaining({ id: unipus.task.id, source: 'unipus' })
      ]),
      upcomingExams: { items: [{ exam: { source: 'unipus' }, course: { id: unipus.course.id } }] },
      activeActivities: { activities: [] },
      notesToReview: expect.arrayContaining([expect.objectContaining({ id: unipus.note.id })]),
      freshness: {
        unipus: { authState: 'authenticated', accountBound: true, lastOutcome: 'partial' }
      }
    })
  })

  it('returns the Unipus course overview and both offline sync statuses using whitelisted data', async () => {
    const { course, task } = seedUnipus()
    const result = await run('get_course_overview', { courseId: course.id })
    expect(result).not.toHaveProperty('chapterResourceScanHint')
    expect(result).toMatchObject({
      matched: true,
      course: {
        id: course.id,
        source: 'unipus',
        learningProgress: { finishedPoints: 95 },
        progressSummary: {
          hasStudyPoints: true,
          donePoints: 95,
          totalPoints: 257,
          percent: 37,
          chapterCount: 1
        }
      },
      chapters: [{ learningStrategy: { caption: '必修阅读' }, studyPoints: [] }],
      scoreOverview: {
        source: 'unipus',
        weights: [{ originScore: 100, progressPercent: null, detail: '10:44:28' }]
      }
    })
    const detail = await run('get_task_detail', {
      taskId: task.id,
      refresh: true,
      probeIfEmpty: true
    })
    expect(detail).toMatchObject({
      task: { id: task.id, source: 'unipus', promptSummary: null },
      freshness: { warnings: [expect.stringContaining('计时')] }
    })
    expect(JSON.stringify(detail)).not.toMatch(/eyJmock|PRIVATE-|PORTAL_STATE_PERSISTENT/)
    const summary = await run('get_sync_status')
    expect(summary).toMatchObject({
      authState: 'authenticated',
      chaoxing: { authState: 'authenticated', lastOutcome: 'partial', syncedTasks: 3 },
      unipus: {
        authState: 'authenticated',
        accountBound: true,
        lastSyncAt: moment(0, 6),
        lastCompleteSyncAt: moment(-2),
        lastOutcome: 'partial',
        syncedCourses: 1,
        syncedTasks: 2,
        syncedChapters: 3,
        syncedExams: 4,
        syncedNotices: 5,
        syncedMaterials: 6,
        warnings: ['通知读取失败']
      }
    })
    expect(JSON.stringify(summary)).not.toMatch(/PRIVATE-|schoolId|fixture-session-secret/)
    expect(
      sanitizeAgentResult({
        'u-openid': 'PRIVATE-VALUE',
        nested: {
          PORTAL_STATE_PERSISTENT: { anything: 'PRIVATE-STATE' },
          'x-annotator-auth-token': 'PRIVATE-TOKEN',
          jwt: 'PRIVATE-JWT'
        },
        text: unipusSecrets
      })
    ).toEqual({
      nested: {},
      text: '[REDACTED]\nu-openid: [REDACTED]\nx-annotator-auth-token: [REDACTED]\n[REDACTED]'
    })
  })

  it('returns linked study notes and preserves Markdown apart from credentials and URL secrets', async () => {
    expect(
      await run('list_notes', { courseQuery: '算法', reviewState: 'to_review', query: 'VARIABLE' })
    ).toMatchObject({
      notes: [
        {
          title: noteTitle,
          revision: 1,
          chapterTitle: fixture.chapter.title,
          taskTitle: fixture.task.title,
          examTitle: fixture.exam.title,
          courseName: fixture.course.name,
          pinned: true,
          content: `uid: an exercise, enc = a variable, school: 示例大学\n[复习资料](${safe})\n保留这一行`
        }
      ]
    })
    for (const query of ['fixture-query', 'fixture-cookie']) {
      expect(await run('list_notes', { query, includeContent: false })).toMatchObject({ notes: [] })
    }
    const abbreviated = await run('list_notes', { courseQuery: '算法', includeContent: false })
    expect(JSON.stringify(abbreviated)).not.toContain('"content"')
    expect(await run('list_notes', { courseQuery: '算法', reviewState: 'none' })).toMatchObject({
      notes: []
    })
    expect(
      sanitizeTextForAgent(
        'Authorization: Bearer derived-secret\nSet-Cookie: abc=def\npassword="example pass [REDACTED]"\nschool: 示例大学'
      )
    ).toBe('password=[REDACTED]\nschool: 示例大学')
    expect(sanitizeTextForAgent('Basic programming is useful. uid=variable and enc: example')).toBe(
      'Basic programming is useful. uid=variable and enc: example'
    )
    expect(sanitizeTextForAgent('Basic dGVzdDp0ZXN0')).toBe('Basic [REDACTED]')
    expect(stripUrlQuery('file:///not-an-http-url')).toBeNull()
    expect(stripUrlQuery('https://uai.unipus.cn/resource/u-openid%3DPRIVATE-ID')).toBeNull()
    expect(
      sanitizeAgentResult({
        savePath: 'C:/downloads/eyJmockHeader.eyJmockPayload.mock-signature.pdf'
      })
    ).toEqual({ savePath: 'C:/downloads/[REDACTED].pdf' })
  })

  it('reports local activity scan health and returns only unfinished live activities for activeOnly', async () => {
    expect(await run('get_activities', { courseQuery: 'class a', activeOnly: true })).toMatchObject(
      {
        activities: [
          { title: fixture.activity.title, participation: 'not_completed', sourceUrl: safe }
        ],
        health: { partialCourses: 1, totalScannedCourses: 1 },
        scans: [{ message: `部分读取 ${safe}` }]
      }
    )
    expect(await run('get_activities', { courseQuery: 'missing' })).toMatchObject({
      activities: [],
      health: { totalScannedCourses: 0 }
    })
  })

  it('degrades refresh and downloads while offline, and returns already-local files and ambiguity', async () => {
    expect(await run('refresh_data')).toMatchObject({
      ok: false,
      bridgeConnected: false,
      needsLogin: false,
      message: expect.stringContaining('桌面端当前未运行')
    })
    expect(
      await run('download_file', { kind: 'material', query: `${fixture.course.name} 讲义.pdf` })
    ).toMatchObject({
      status: 'already_local',
      materialId: fixture.localMaterial.id,
      filename: '讲义.pdf',
      savePath: fixture.localMaterialPath,
      fileSize: 3
    })
    expect(
      await run('download_file', { kind: 'task_attachment', query: '本地附件.pdf' })
    ).toMatchObject({
      status: 'already_local',
      taskId: fixture.task.id,
      attachmentIndex: 0,
      savePath: fixture.localAttachmentPath
    })
    expect(
      await runOfflineDownload('download_file', {
        kind: 'task_attachment',
        taskId: fixture.task.id,
        query: '等待下载'
      })
    ).toMatchObject({ attachmentIndex: 1, alreadyLocal: [] })
    expect(
      await runOfflineDownload('download_file', {
        kind: 'material',
        materialId: fixture.liveMaterial.id
      })
    ).toMatchObject({ alreadyLocal: [], message: expect.stringContaining('无法自动下载') })
    expect(await run('download_file', { kind: 'material', query: '共有课件.pdf' })).toMatchObject({
      status: 'ambiguous',
      ambiguous: true,
      candidates: [expect.any(Object), expect.any(Object)]
    })
    rmSync(fixture.localMaterialPath)
    expect(
      await runOfflineDownload('download_file', {
        kind: 'material',
        materialId: fixture.localMaterial.id
      })
    ).toMatchObject({ alreadyLocal: [] })
  })

  it('suggests a chapter resource scan only while a chapter with section IDs has no resources', async () => {
    const courseId = fixture.course.id
    const overview = () => run('list_courses', { type: 'overview', courseId })
    const chapter = {
      courseId,
      externalId: 'unscanned',
      title: '机器学习',
      sortOrder: 2,
      progress: 0
    }
    const parent = {
      number: '2.1',
      title: '机器学习',
      chapterId: '12345',
      completed: false,
      pendingCount: 0,
      locked: false,
      resources: []
    }
    const child = { ...parent, number: '2.1.1', chapterId: '12346' }
    expect(await overview()).not.toHaveProperty('chapterResourceScanHint')
    store.upsertSnapshotChapter({ ...chapter, sections: [parent, child] }, 'chaoxing')
    expect(await overview()).toHaveProperty(
      'chapterResourceScanHint',
      expect.stringContaining('force: true')
    )

    const resource = {
      name: '讲义.pdf',
      size: null,
      type: null,
      url: null,
      objectId: 'e'.repeat(32)
    }
    store.upsertSnapshotChapter(
      { ...chapter, sections: [parent, { ...child, resources: [resource] }] },
      'chaoxing'
    )
    expect(await overview()).not.toHaveProperty('chapterResourceScanHint')
  })
})

async function startBridge(id = workspaceId, initialUnipus?: UnipusSessionStatus) {
  let status = sessionStatus
  let currentUnipus = initialUnipus ?? readUnipusSessionStatus(null)
  const unipus = {
    getStatus: vi.fn(() => currentUnipus),
    isSyncInProgress: () => false,
    syncWithAuthCheck: vi.fn(async () => currentUnipus),
    courseScoreOverview: vi.fn((courseId: string) => {
      const overview = store.getCourseScoreOverview(courseId)
      if (!overview) throw new Error('Missing Unipus score fixture')
      return overview
    })
  }
  const sync = async () => {
    status = {
      ...sessionStatus,
      lastOutcome: 'success',
      lastOperationState: 'success',
      lastSyncAt: moment(0, 8),
      lastCompleteSyncAt: moment(0, 8)
    }
    store.setMeta('chaoxing_session_status', JSON.stringify(status))
    fixture.createTask('NEW_BRIEFING_TASK')
    return status
  }
  const score = async (courseId: string): Promise<CourseScoreOverviewDto> => {
    const overview = {
      ...fixture.overview,
      courseKey: courseId === fixture.remote.id ? '303:404' : '101:202',
      checkedAt: moment(0, 8),
      overallScore: 92,
      weights: []
    }
    store.upsertCourseScoreOverview(courseId, overview)
    return overview
  }
  const chaoxing = {
    getStatus: vi.fn(() => status),
    isSyncInProgress: () => false,
    syncWithAuthCheck: vi.fn(sync),
    retryCourse: vi.fn(async (_courseId: string) => sync()),
    fetchCourseScoreOverview: vi.fn(score),
    refreshTaskDetail: vi.fn(async (taskId: string) => {
      store.updateTaskPromptSummary(taskId, 'Realtime prompt with uid: a data field')
      const task = store.getTask(taskId)
      if (!task) throw new Error('Missing task fixture')
      return task
    })
  }
  const activities = new ChaoxingActivityService(
    new ChaoxingActivityClient({
      request: async () => {
        throw new Error('Unexpected platform request')
      },
      countCookieDomains: async () => 0
    }),
    fixture.repository
  )
  const refreshActivityCourse = vi
    .spyOn(activities, 'refreshCourse')
    .mockImplementation(async (course) => {
      const updated = { ...fixture.activity, title: '最新课堂活动', courseName: course.courseName }
      fixture.repository.upsertMany([updated], moment(0, 8))
      fixture.repository.recordScan({
        courseKey: course.courseKey,
        courseName: course.courseName,
        status: 'ok',
        checkedAt: moment(0, 8),
        message: null,
        activityCount: 2
      })
      return {
        courseKey: course.courseKey,
        courseName: course.courseName,
        status: 'ok',
        checkedAt: moment(0, 8),
        activities: [],
        warnings: [],
        error: null
      }
    })
  const createDownload = (filename: string, target: Partial<PortalDownload>) => {
    const savePath = join(directory, filename)
    writeFileSync(savePath, 'new pdf')
    const item: PortalDownload = {
      id: `download-${filename}`,
      filename,
      url: signed,
      state: 'completed',
      receivedBytes: 7,
      totalBytes: 7,
      startedAt: moment(0),
      completedAt: moment(0),
      savePath,
      ...target
    }
    store.upsertDownload(item)
    return item
  }
  const downloadListeners = new Set<(download: PortalDownload) => void>()
  const portal = {
    listDownloads: () => store.listDownloads(),
    listMaterialLocalFiles: () => store.listMaterialLocalFiles(),
    onDownloadUpdate: (listener: (download: PortalDownload) => void) => {
      downloadListeners.add(listener)
      return () => downloadListeners.delete(listener)
    },
    downloadFile: vi.fn(
      async (
        _url: string,
        filename: string,
        _referer?: string,
        materialId?: string | null
      ): Promise<PortalDownload> => {
        const savePath = join(directory, filename)
        const item: PortalDownload = {
          id: `download-${filename}`,
          filename,
          url: signed,
          state: 'progressing',
          receivedBytes: 0,
          totalBytes: 7,
          startedAt: moment(0),
          completedAt: null,
          savePath,
          materialId: materialId ?? null
        }
        store.upsertDownload(item)
        setImmediate(() => {
          const completed = createDownload(filename, { materialId: materialId ?? null })
          for (const listener of downloadListeners) listener(completed)
        })
        return item
      }
    ),
    downloadChapterResource: vi.fn(
      async (objectId: string, name: string, _referer: string, filename?: string) =>
        createDownload(filename ?? name, {
          attachmentTaskId: null,
          attachmentObjectId: objectId,
          attachmentFileName: name
        })
    ),
    downloadAttachment: vi.fn(
      async (taskId: string, attachmentIndex: number, attachmentObjectId: string, name: string) =>
        createDownload(name, { attachmentTaskId: taskId, attachmentIndex, attachmentObjectId })
    ),
    loadHomeworkPageForStaging: vi.fn<PortalService['loadHomeworkPageForStaging']>(),
    isCurrentPageLogin: () => false
  }
  bridge = new AgentBridgeService({
    dataPath: directory,
    version: '0.6.0',
    workspaceId: id,
    workspaceMode: 'account',
    store,
    portal,
    chaoxing,
    ...(initialUnipus ? { unipus } : {}),
    activities,
    scheduler: { refresh: () => undefined },
    requireVerifiedActiveAccount: async () => undefined,
    persistAuthenticatedSessionCookies: async () => undefined,
    isSwitchingAccount: () => false,
    isInstallingUpdate: () => false
  })
  await bridge.start()
  return {
    chaoxing,
    unipus,
    setUnipusStatus: (next: UnipusSessionStatus) => {
      currentUnipus = next
    },
    portal,
    refreshActivityCourse,
    setStatus: (next: ChaoxingSessionStatus) => {
      status = next
    }
  }
}

describe('StudyNext tools against AgentBridgeService', () => {
  it('lists chapter download metadata, resolves same-name attachments and downloads and reads by objectId', async () => {
    const { portal } = await startBridge()
    const courseId = fixture.course.id
    const a = 'a'.repeat(32)
    const b = 'b'.repeat(32)
    const slide = 'c'.repeat(32)
    const textId = 'd'.repeat(32)
    const imageId = 'e'.repeat(32)
    const origin = 'https://p.ananas.chaoxing.com/star3/origin'
    const section = (
      number: string,
      name: string,
      objectId: string,
      url: string | null = null
    ) => ({
      number,
      title: number,
      completed: false,
      pendingCount: 0,
      locked: false,
      resources: [{ name, size: '1 KB', type: null, url, objectId }]
    })
    store.upsertSnapshotChapter(
      {
        courseId,
        externalId: 'resources',
        title: '资源',
        sortOrder: 2,
        progress: 0,
        sections: [
          section('2.2.2', 'DL.zip', a, `${origin}/${a}`),
          section('2.2.4', 'DL.zip', b),
          section('2.2.5', 'slides.pptx', slide, `${origin}/preview.pdf`),
          section('2.2.6', 'transcript.txt', textId),
          section('2.2.7', 'diagram.png', imageId, `${origin}/${imageId}`)
        ]
      },
      'chaoxing'
    )
    const overview = await run('list_courses', { type: 'overview', courseId })
    expect(overview).toMatchObject({
      chapters: expect.arrayContaining([
        expect.objectContaining({
          sections: expect.arrayContaining([
            expect.objectContaining({
              number: '2.2.2',
              resources: [
                expect.objectContaining({
                  objectId: a,
                  downloadable: true,
                  requiresBridge: true,
                  directUrlUsable: false,
                  url: null
                })
              ]
            }),
            expect.objectContaining({
              number: '2.2.5',
              resources: [
                expect.objectContaining({
                  objectId: slide,
                  downloadable: true,
                  requiresBridge: true,
                  directUrlUsable: false,
                  url: null,
                  urlMismatchNote: 'raw_src_is_preview_pdf_use_objectId_download',
                  localFile: null
                })
              ]
            }),
            expect.objectContaining({
              number: '2.2.7',
              resources: [
                expect.objectContaining({
                  objectId: imageId,
                  directUrlUsable: true,
                  url: `${origin}/${imageId}`
                })
              ]
            })
          ])
        })
      ])
    })
    expect(
      await run('download_file', { kind: 'material', query: 'DL.zip', courseId })
    ).toMatchObject({
      status: 'not_found',
      hint: expect.stringContaining('chapter_resource'),
      chapterResourceMatches: [
        { objectId: a, sectionNumber: '2.2.2' },
        { objectId: b, sectionNumber: '2.2.4' }
      ]
    })
    expect(
      await run('download_file', { kind: 'chapter_resource', courseId, query: 'DL.zip' })
    ).toMatchObject({
      status: 'ambiguous',
      candidates: [
        { objectId: a, size: '1 KB' },
        { objectId: b, size: '1 KB' }
      ]
    })
    expect(
      await run('download_file', {
        kind: 'chapter_resource',
        courseId,
        sectionNumber: '2.2.4',
        query: 'DL.zip'
      })
    ).toMatchObject({
      status: 'completed',
      objectId: b,
      filename: '2.2.4-DL.zip'
    })
    expect(
      await run('download_course_materials', {
        sourceScope: 'chapter_resources',
        courseId,
        objectIds: [a, b]
      })
    ).toMatchObject({
      alreadyLocal: [{ objectId: b, filename: '2.2.4-DL.zip' }],
      completed: [{ objectId: a, filename: '2.2.2-DL.zip' }]
    })
    expect(
      await run('read_material_content', {
        kind: 'chapter_resource',
        courseId,
        objectId: textId,
        downloadIfMissing: true
      })
    ).toMatchObject({
      status: 'ok',
      objectId: textId,
      pages: [{ pageNumber: 1, text: 'new pdf' }]
    })
    expect(
      await run('download_course_materials', {
        sourceScope: 'all',
        courseId,
        materialIds: [],
        objectIds: [b]
      })
    ).toMatchObject({
      ok: true,
      alreadyLocal: [{ objectId: b }],
      materials: { completed: [] },
      chapterResources: { ok: true }
    })
    expect(portal.downloadChapterResource).toHaveBeenCalledTimes(3)

    const denied = new UserFacingError('CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE', '附件不可用')
    portal.downloadChapterResource.mockRejectedValueOnce(denied)
    expect(
      await run('download_course_materials', {
        sourceScope: 'chapter_resources',
        courseId,
        objectIds: [b, slide]
      })
    ).toMatchObject({
      status: 'partial',
      ok: false,
      alreadyLocal: [{ objectId: b }],
      failed: [{ objectId: slide }]
    })
    portal.downloadChapterResource.mockRejectedValueOnce(denied)
    expect(
      await run('download_course_materials', {
        sourceScope: 'all',
        courseId,
        materialIds: [fixture.liveMaterial.id],
        objectIds: [slide]
      })
    ).toMatchObject({
      status: 'partial',
      ok: false,
      completed: [{ materialId: fixture.liveMaterial.id }],
      failed: [{ objectId: slide }],
      materials: { status: 'ok' },
      chapterResources: { status: 'failed' }
    })

    await bridge?.stop()
    expect(
      await runOfflineDownload('download_course_materials', {
        sourceScope: 'chapter_resources',
        courseId,
        objectIds: [b]
      })
    ).toMatchObject({
      alreadyLocal: [{ objectId: b, savePath: join(directory, '2.2.4-DL.zip') }]
    })
    expect(
      await runOfflineDownload('download_course_materials', {
        sourceScope: 'all',
        courseId,
        materialIds: [fixture.localMaterial.id],
        objectIds: [b]
      })
    ).toMatchObject({
      ok: false,
      alreadyLocal: [
        { materialId: fixture.localMaterial.id, savePath: fixture.localMaterialPath },
        { objectId: b, savePath: join(directory, '2.2.4-DL.zip') }
      ]
    })
  })

  it('builds and searches a durable text index only through the bridge, including invalidation', async () => {
    await startBridge()
    const { material, savePath } = addTextMaterial(
      '快速排序\n\nAuthorization: Bearer fixture-private\n掌握快速排序。'
    )
    const materialId = material.id
    expect(
      await run('search_material_text', { materialId, query: '快速排序', indexMissing: true })
    ).toMatchObject({
      indexedMaterialsCount: 1,
      unindexedLocalMaterialsCount: 0,
      hits: [{ materialId, pageNumber: 1 }]
    })
    const read = await run('read_material_content', { query: material.name, courseQuery: '算法' })
    expect(read).toMatchObject({ status: 'ok', cached: true, hasMore: false, nextPageStart: null })
    expect(JSON.stringify(read)).not.toContain('fixture-private')
    store.db
      .prepare('UPDATE material_text_cache SET extractor_version = 1 WHERE material_id = ?')
      .run(materialId)
    expect(await run('search_material_text', { materialId, query: '排序' })).toMatchObject({
      indexedMaterialsCount: 0,
      unindexedLocalMaterialsCount: 1,
      hits: []
    })
    expect(await run('read_material_content', { materialId })).toMatchObject({
      status: 'ok',
      cached: true,
      totalChars: sanitizeMaterialText(
        '快速排序\n\nAuthorization: Bearer fixture-private\n掌握快速排序。'
      ).length
    })
    expect(store.getMaterialTextCache(materialId)?.extractorVersion).toBeGreaterThan(1)
    writeFileSync(savePath, '堆排序')
    expect(await run('search_material_text', { materialId, query: '排序' })).toMatchObject({
      indexedMaterialsCount: 0,
      unindexedLocalMaterialsCount: 1,
      hits: []
    })
    expect(await run('read_material_content', { materialId })).toMatchObject({
      status: 'ok',
      cached: true,
      pages: [{ pageNumber: 1, text: '堆排序' }]
    })
    await bridge?.stop()
    expect(await run('search_material_text', { materialId, query: '排序' })).toMatchObject({
      indexedMaterialsCount: 1,
      hits: [{ materialId, snippet: '堆排序' }]
    })
  })

  it('resumes an oversized single page with the exact continuation offset', async () => {
    await startBridge()
    const head = 'a'.repeat(999)
    const tail = '📚' + 'b'.repeat(499) + ' final'
    const { material } = addTextMaterial(head + tail)
    const request = { materialId: material.id, maxChars: 1000 }
    const first = await run('read_material_content', request)
    expect(first).toMatchObject({
      status: 'ok',
      truncated: true,
      hasMore: true,
      nextPageStart: 1,
      nextCharOffset: head.length,
      pages: [{ pageNumber: 1, text: head }]
    })
    const cursor = first as { nextPageStart: number; nextCharOffset: number }
    expect(
      await run('read_material_content', {
        ...request,
        pageStart: cursor.nextPageStart,
        charOffset: cursor.nextCharOffset
      })
    ).toMatchObject({
      status: 'ok',
      truncated: false,
      hasMore: false,
      nextPageStart: null,
      nextCharOffset: null,
      pages: [{ pageNumber: 1, text: tail }]
    })
  })

  it('does not expose indexed credentials or matches from legacy rows on either search path', async () => {
    await startBridge()
    const text =
      '公开课件\nBearer AbCDSecretTokenZZUU7777777\nhttps://example.test/lesson?ticket=PQPrivateQuery'
    const { material } = addTextMaterial(text)
    const materialId = material.id
    expect(
      await run('search_material_text', { materialId, query: '公开课件', indexMissing: true })
    ).toMatchObject({
      hits: [{ materialId }]
    })
    const assertNoHits = async () => {
      for (const query of ['SecretToken', 'ZZ', 'PrivateQuery', 'PQ']) {
        expect(await run('search_material_text', { materialId, query })).toMatchObject({ hits: [] })
      }
    }
    await assertNoHits()
    for (const table of ['material_text_pages', 'material_text_fts']) {
      const stored = store.db
        .prepare(`SELECT text FROM ${table} WHERE material_id = ?`)
        .get(materialId)
      expect(stored?.text).not.toMatch(/SecretToken|PrivateQuery/)
      store.db.prepare(`UPDATE ${table} SET text = ? WHERE material_id = ?`).run(text, materialId)
    }
    await assertNoHits()
  })

  it('records terminal indexing attempts and reaches valid files in the next batch', async () => {
    await startBridge()
    const { id: courseId } = store.createImportedCourse('索引覆盖测试')
    const badNames = Array.from(
      { length: 11 },
      (_, i) => `a${i.toString().padStart(2, '0')}.${i % 2 ? 'txt' : 'zip'}`
    )
    const entries = [...badNames, 'z-valid.txt'].map((name) => ({
      externalId: name,
      name,
      kind: 'file' as const
    }))
    store.replaceProviderMaterials(courseId, entries)
    const paths = new Map<string, string>()
    for (const material of store.listMaterials().filter((item) => item.courseId === courseId)) {
      const text = material.name === 'z-valid.txt' ? '全文可搜索' : ''
      const savePath = join(directory, material.name)
      paths.set(material.name, savePath)
      writeFileSync(savePath, text)
      store.upsertMaterialLocalFile({
        materialId: material.id,
        courseId,
        filename: material.name,
        savePath,
        fileSize: Buffer.byteLength(text),
        downloadId: null,
        downloadedAt: moment(0)
      })
    }
    const args = { courseId, query: '全文可搜索', indexMissing: true }
    expect(await run('search_material_text', args)).toMatchObject({
      hits: [],
      indexedMaterialsCount: 0,
      unindexedLocalMaterialsCount: 2
    })
    const valid = store.listMaterials().find(({ name }) => name === 'z-valid.txt')!
    expect(await run('search_material_text', args)).toMatchObject({
      hits: [{ materialId: valid.id }],
      indexedMaterialsCount: 1,
      unindexedLocalMaterialsCount: 0
    })
    const empty = store.listMaterials().find(({ name }) => name === 'a01.txt')!
    const unsupported = store.listMaterials().find(({ name }) => name === 'a00.zip')!
    const cache = store.getMaterialTextCache(empty.id)
    expect(cache).toMatchObject({ status: 'empty_text', pageCount: 0, totalChars: 0 })
    expect(store.getMaterialTextCache(unsupported.id)).toMatchObject({
      status: 'unsupported_format'
    })
    expect(await run('read_material_content', { materialId: empty.id })).toMatchObject({
      status: 'empty_text',
      cached: true,
      extractedAt: cache?.extractedAt
    })
    expect(await run('read_material_content', { materialId: empty.id, force: true })).toMatchObject(
      {
        status: 'empty_text',
        cached: false
      }
    )
    writeFileSync(paths.get(empty.name)!, '全文可搜索')
    expect(await run('search_material_text', args)).toMatchObject({
      hits: expect.arrayContaining([
        { materialId: empty.id, courseId, name: empty.name, pageNumber: 1, snippet: '全文可搜索' }
      ]),
      indexedMaterialsCount: 2,
      unindexedLocalMaterialsCount: 0
    })
  })

  it('reports a partial material batch when a download fails but another file is local', async () => {
    const { portal } = await startBridge()
    const { course, liveMaterial, localMaterial } = fixture
    portal.downloadFile.mockRejectedValueOnce(new Error('附件不可用'))
    expect(
      await run('download_course_materials', {
        courseId: course.id,
        materialIds: [localMaterial.id, liveMaterial.id]
      })
    ).toMatchObject({
      status: 'partial',
      ok: false,
      alreadyLocal: [{ materialId: localMaterial.id }],
      failed: [{ materialId: liveMaterial.id }]
    })
  })

  it('starts scoped batch downloads and reports unmatched or ambiguous courses', async () => {
    const { portal } = await startBridge()
    const courseId = fixture.course.id
    expect(
      await run('download_course_materials', {
        courseId,
        materialIds: [fixture.liveMaterial.id],
        waitTimeoutMs: 500
      })
    ).toMatchObject({
      status: 'ok',
      completed: [
        {
          materialId: fixture.liveMaterial.id,
          savePath: join(directory, fixture.liveMaterial.name)
        }
      ]
    })
    expect(portal.downloadFile).toHaveBeenCalledTimes(1)
    expect(
      await run('download_course_materials', { courseQuery: 'not in workspace' })
    ).toMatchObject({ status: 'not_found' })
    store.createImportedCourse('算法补充课')
    expect(await run('download_course_materials', { courseQuery: '算法' })).toMatchObject({
      status: 'ambiguous'
    })
    expect(portal.downloadFile).toHaveBeenCalledTimes(1)
  })

  it('creates and patches Agent notes, but reports disabled and manual ownership errors', async () => {
    await startBridge()
    const fields = { title: '独立 Agent 笔记', content: '复习', courseQuery: '算法' }
    expect(await registry.call('studynext_upsert_study_note', fields)).toMatchObject({
      isError: true,
      result: { error: { code: 'AGENT_NOTE_WRITE_DISABLED' } }
    })
    store.updateSettings({ agentNoteWriteEnabled: true })
    expect(await run('upsert_study_note', { ...fields, expectedRevision: 99 })).toMatchObject({
      status: 'created',
      note: {
        courseId: fixture.course.id,
        agentManaged: true,
        kind: 'review',
        reviewState: 'to_review'
      }
    })
    const note = store.listStudyNotes().find((item) => item.title === fields.title)!
    await run('upsert_study_note', {
      ...fields,
      noteId: note.id,
      expectedRevision: 1,
      kind: 'lecture',
      reviewState: 'mastered',
      tags: ['lecture'],
      pinned: true
    })
    expect(
      await registry.call('studynext_upsert_study_note', {
        ...fields,
        noteId: note.id,
        expectedRevision: 1
      })
    ).toMatchObject({
      isError: true,
      result: { error: { code: 'NOTE_CONFLICT' } }
    })
    expect(
      await run('upsert_study_note', {
        noteId: note.id,
        title: '改标题',
        content: '新内容',
        expectedRevision: 2
      })
    ).toMatchObject({
      status: 'updated',
      note: {
        id: note.id,
        courseId: fixture.course.id,
        content: '新内容',
        agentManaged: true,
        kind: 'lecture',
        reviewState: 'mastered',
        tags: ['lecture'],
        pinned: true
      }
    })
    expect(await run('list_notes', { query: '改标题' })).toMatchObject({
      notes: [{ id: note.id, agentManaged: true, revision: 3 }]
    })
    store.updateStudyNote(note.id, { ...note, title: '用户修改' })
    expect(
      await registry.call('studynext_upsert_study_note', { ...fields, noteId: note.id })
    ).toMatchObject({
      isError: true,
      result: { error: { code: 'AGENT_NOTE_MANUAL_PROTECTED' } }
    })
    Object.defineProperty(store, 'readOnly', { value: true })
    expect(await registry.call('studynext_upsert_study_note', fields)).toMatchObject({
      isError: true,
      result: { error: { code: 'WORKSPACE_READ_ONLY' } }
    })
  })
  it('refreshes the briefing and sync data and uses the new database contents and freshness', async () => {
    const { chaoxing } = await startBridge()
    expect(await run('get_briefing', { refresh: true })).toMatchObject({
      urgentTasks: expect.arrayContaining([
        expect.objectContaining({ title: 'NEW_BRIEFING_TASK' })
      ]),
      freshness: {
        bridgeConnected: true,
        bridgeWorkspaceMatch: true,
        lastCompleteSyncAt: moment(0, 8),
        lastOutcome: 'success',
        staleMinutes: 0
      }
    })
    expect(chaoxing.syncWithAuthCheck.mock.calls).toEqual([[false, expect.any(Object)]])
    chaoxing.retryCourse.mockResolvedValueOnce({
      ...sessionStatus,
      checkedAt: moment(0, 8),
      lastCourseRetryOutcome: 'partial',
      detail: '提示：章节附件 数据结构：1 个小节读取失败（1.2）'
    })
    expect(
      await run('refresh_data', { scope: 'course', courseQuery: 'class a', force: true })
    ).toMatchObject({
      ok: true,
      needsLogin: false,
      state: 'partial',
      lastSyncAt: moment(0, 7),
      checkedAt: moment(0, 8),
      courseRefreshedAt: moment(0, 8),
      warnings: ['提示：章节附件 数据结构：1 个小节读取失败（1.2）'],
      freshness: {
        warnings: expect.arrayContaining(['提示：章节附件 数据结构：1 个小节读取失败（1.2）'])
      }
    })
    expect(chaoxing.retryCourse.mock.calls).toEqual([[fixture.course.id, expect.any(Object)]])
  })

  it('refreshes each source independently and both together without treating missing Unipus login as a failed Chaoxing sync', async () => {
    const { unipus, chaoxing, setUnipusStatus } = await startBridge(workspaceId, unipusStatus)
    expect(await run('refresh_data', { source: 'chaoxing', force: true })).toMatchObject({
      ok: true,
      state: 'success'
    })
    expect(chaoxing.syncWithAuthCheck).toHaveBeenCalledExactlyOnceWith(true, expect.any(Object))
    expect(unipus.syncWithAuthCheck).not.toHaveBeenCalled()
    expect(await run('refresh_data', { source: 'unipus', force: true })).toMatchObject({
      ok: true,
      unipus: { syncState: 'partial', needsLogin: false }
    })
    expect(unipus.syncWithAuthCheck).toHaveBeenCalledExactlyOnceWith({ force: true })
    expect(chaoxing.syncWithAuthCheck).toHaveBeenCalledTimes(1)
    expect(await run('refresh_data')).toMatchObject({
      ok: true,
      chaoxing: { state: 'success' },
      unipus: { syncState: 'partial' }
    })
    setUnipusStatus({ ...unipusStatus, authState: 'logged_out', syncState: 'not_configured' })
    expect(await run('refresh_data', { source: 'all' })).toMatchObject({
      ok: true,
      needsLogin: false,
      chaoxing: { ok: true },
      unipus: { ok: false, needsLogin: true },
      freshness: { unipus: { authState: 'logged_out', accountBound: true } }
    })
    setUnipusStatus({ ...readUnipusSessionStatus(null), accountBound: false })
    unipus.syncWithAuthCheck.mockClear()
    expect(await run('refresh_data')).toMatchObject({ ok: true, unipus: null })
    expect(unipus.syncWithAuthCheck).not.toHaveBeenCalled()
  })

  it('uses live platform status with cached counters and reads Unipus scores without a live refresh', async () => {
    const { course } = seedUnipus()
    const { unipus, chaoxing } = await startBridge(workspaceId, {
      ...unipusStatus,
      authState: 'expired',
      lastSyncAt: null
    })
    expect(await run('refresh_data', { scope: 'status' })).toMatchObject({
      chaoxing: { authState: 'authenticated' },
      unipus: { authState: 'expired', syncedTasks: 2, lastSyncAt: null, warnings: ['通知读取失败'] }
    })
    expect(await run('get_course_scores', { courseId: course.id, refresh: true })).toMatchObject({
      cached: true,
      liveRefreshed: false,
      scoreOverview: { source: 'unipus', overallScore: 52.9 }
    })
    expect(unipus.courseScoreOverview).toHaveBeenCalledExactlyOnceWith(course.id)
    expect(chaoxing.fetchCourseScoreOverview).not.toHaveBeenCalled()
    expect(unipus.syncWithAuthCheck).not.toHaveBeenCalled()
  })

  it('fetches and caches scores on demand, leaves cached-only results offline, and reloads refreshed task details', async () => {
    const { chaoxing, portal } = await startBridge()
    expect(await run('get_course_scores', { courseId: fixture.course.id })).toMatchObject({
      cached: true,
      liveRefreshed: false,
      scoreOverview: { overallScore: 80 }
    })
    expect(chaoxing.fetchCourseScoreOverview).not.toHaveBeenCalled()
    expect(await run('get_course_scores', { courseId: fixture.remote.id })).toMatchObject({
      cached: true,
      liveRefreshed: true,
      scoreOverview: { overallScore: 92 }
    })
    expect(
      await run('get_course_scores', { courseId: fixture.remote.id, refresh: false })
    ).toMatchObject({ cached: true, liveRefreshed: false, scoreOverview: { overallScore: 92 } })
    expect(
      await run('get_task_detail', { taskId: fixture.task.id, refresh: true, probeIfEmpty: true })
    ).toMatchObject({ task: { promptSummary: 'Realtime prompt with uid: a data field' } })
    expect(chaoxing.refreshTaskDetail).toHaveBeenCalledTimes(1)
    expect(portal.loadHomeworkPageForStaging).not.toHaveBeenCalled()
  })

  it('scopes activity refresh and reports partial and login states honestly', async () => {
    const { chaoxing, refreshActivityCourse, setStatus } = await startBridge()
    expect(
      await run('get_activities', { courseQuery: 'class a', refresh: true, activeOnly: true })
    ).toMatchObject({
      activities: [{ title: '最新课堂活动' }],
      health: { okCourses: 1, hasIncompleteScans: false }
    })
    expect(refreshActivityCourse).toHaveBeenCalledWith(
      expect.objectContaining({ courseKey: '101:202' }),
      expect.any(Object)
    )
    expect(
      await run('refresh_data', { scope: 'activities', courseId: fixture.course.id })
    ).toMatchObject({ ok: true, health: { okCourses: 1 } })
    const expired = {
      ...sessionStatus,
      authState: 'expired' as const,
      lastOperationState: 'not_configured' as const
    }
    setStatus(expired)
    chaoxing.syncWithAuthCheck.mockResolvedValueOnce(expired)
    const login = {
      ok: false,
      bridgeConnected: true,
      needsLogin: true,
      message: '学习通登录会话已过期或未登录，请在 StudyNext 内重新登录后再刷新。'
    }
    expect(await run('refresh_data')).toMatchObject({
      ...login,
      freshness: { authState: 'expired', lastOutcome: 'partial' }
    })
    chaoxing.syncWithAuthCheck.mockRejectedValueOnce(
      new UserFacingError('CHAOXING_WORKSPACE_MISMATCH', 'fixture')
    )
    expect(await run('refresh_data')).toMatchObject({
      ok: false,
      status: 403,
      errorCode: 'CHAOXING_WORKSPACE_MISMATCH',
      needsLogin: false
    })
  })

  it('downloads materials and attachments through the bridge and reuses existing files without a transfer', async () => {
    const { portal } = await startBridge()
    expect(
      await run('download_file', { kind: 'material', materialId: fixture.localMaterial.id })
    ).toMatchObject({ status: 'already_local' })
    expect(portal.downloadFile).not.toHaveBeenCalled()
    expect(
      await run('download_file', {
        kind: 'material',
        materialId: fixture.liveMaterial.id,
        waitTimeoutMs: 1000
      })
    ).toMatchObject({
      status: 'completed',
      savePath: join(directory, fixture.liveMaterial.name),
      fileSize: 7,
      freshness: { bridgeWorkspaceMatch: true }
    })
    expect(portal.downloadFile).toHaveBeenCalledTimes(1)
    expect(
      await run('download_file', {
        kind: 'task_attachment',
        taskId: fixture.task.id,
        attachmentIndex: 1
      })
    ).toMatchObject({
      status: 'completed',
      attachmentIndex: 1,
      savePath: join(directory, '等待下载.pdf')
    })
    expect(portal.downloadAttachment).toHaveBeenCalledTimes(1)
    await bridge?.stop()
    expect(
      await run('download_file', {
        kind: 'task_attachment',
        taskId: fixture.task.id,
        attachmentIndex: 1
      })
    ).toMatchObject({ status: 'already_local' })
  })

  it('keeps an in-progress single download a successful tool call', async () => {
    const { portal } = await startBridge()
    const { liveMaterial } = fixture
    portal.downloadFile.mockResolvedValueOnce({
      id: 'in-progress-download',
      filename: liveMaterial.name,
      url: safe,
      state: 'progressing',
      receivedBytes: 0,
      totalBytes: 7,
      startedAt: moment(0),
      completedAt: null
    })
    expect(
      await run('download_file', {
        kind: 'material',
        materialId: liveMaterial.id,
        waitTimeoutMs: 1000
      })
    ).toMatchObject({ status: 'in_progress', downloadId: 'in-progress-download' })
  })

  it('never sends a POST or uses health from another workspace', async () => {
    const { chaoxing } = await startBridge('other-workspace')
    expect(await run('refresh_data')).toMatchObject({
      ok: false,
      errorCode: 'BRIDGE_WORKSPACE_MISMATCH',
      freshness: { authState: 'authenticated', bridgeConnected: true, bridgeWorkspaceMatch: false }
    })
    expect(chaoxing.syncWithAuthCheck).not.toHaveBeenCalled()
  })

  it('handles an unavailable or unauthorized peer and a 403 login response without leaking the token', async () => {
    const client = new AgentBridgeClient(directory)
    expect(await client.checkHealth()).toEqual({ connected: false, reason: 'ENOENT' })
    const token = 'f'.repeat(64)
    let authorized = false
    const server = createServer((request, response) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`)
      expect(request.headers.origin).toBeUndefined()
      response.setHeader('Content-Type', 'application/json')
      if (request.method === 'POST') {
        response.writeHead(403).end(JSON.stringify({ error: 'CHAOXING_NOT_AUTHENTICATED' }))
      } else if (authorized) {
        response.end(
          JSON.stringify({
            ok: true,
            version: '0.6.0',
            workspaceId,
            workspaceMode: 'account',
            readOnly: false,
            authState: 'expired',
            lastSyncAt: null,
            lastCompleteSyncAt: null,
            lastOutcome: null,
            syncInProgress: false
          })
        )
      } else {
        response.writeHead(401).end(JSON.stringify({ error: 'UNAUTHORIZED' }))
      }
    })
    try {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Missing HTTP fixture address')
      writeFileSync(
        join(directory, 'agent-bridge.json'),
        JSON.stringify({
          version: 1,
          pid: process.pid,
          port: address.port,
          token,
          workspaceId,
          startedAt: moment(0)
        }),
        'utf8'
      )
      expect(await client.checkHealth()).toEqual({ connected: false, reason: 'UNAUTHORIZED' })
      authorized = true
      const result = await run('refresh_data')
      expect(result).toMatchObject({
        ok: false,
        bridgeConnected: true,
        needsLogin: true,
        status: 403,
        errorCode: 'CHAOXING_NOT_AUTHENTICATED',
        freshness: {
          authState: 'expired',
          lastSyncAt: null,
          lastCompleteSyncAt: null,
          lastOutcome: null
        }
      })
      expect(JSON.stringify(result)).not.toContain(token)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    expect(await client.checkHealth()).toEqual({ connected: false, reason: 'ECONNREFUSED' })
  })
})
