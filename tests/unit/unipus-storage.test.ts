import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CourseScoreOverviewDto, DataSource, TaskUpsertInput } from '@shared/types'
import { parsePersonalBackupJson } from '@shared/backup'
import {
  buildRedactedDiagnostics,
  redactDiagnosticText,
  type DiagnosticBundleInput
} from '@shared/diagnostics'
import { StudyNextStore } from '../../src/main/storage/store'
import { migrateSchema } from '../../src/main/storage/migrations'

const checkedAt = '2026-12-08T08:00:00.000Z'
const courseFixture = { externalId: 'shared-key', name: '共同标题', teacher: '', sourceUrl: null }
const taskFixture: TaskUpsertInput = {
  title: '共同作业',
  description: '',
  courseId: null,
  priority: 'medium',
  kind: 'homework',
  dueAt: '2020-01-01T00:00:00.000Z',
  reminderOffsets: [60]
}
const scoreFixture: CourseScoreOverviewDto = {
  courseKey: 'shared-key',
  availability: 'ok',
  checkedAt,
  overallScore: 75,
  maxScore: 100,
  progressPercent: 43,
  weights: [],
  warnings: []
}
let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})
afterEach(() => store.close())

function seed(source: DataSource) {
  const { course } = store.upsertProviderCourse(courseFixture, source)
  const { chapter } = store.upsertSnapshotChapter(
    { courseId: course.id, externalId: 'shared-unit', title: '原章节', progress: 1, sortOrder: 1 },
    source
  )
  const { point } = store.upsertSnapshotPoint(
    {
      courseId: course.id,
      chapterId: chapter.id,
      externalId: 'shared-point',
      title: '原学习点',
      kind: 'reading',
      completed: false,
      durationMinutes: null,
      sortOrder: 1
    },
    source
  )
  const { task } = store.upsertImportedTask(
    { ...taskFixture, courseId: course.id },
    { externalId: 'shared-task', source }
  )
  const { exam } = store.upsertProviderExam({ externalId: 'shared-exam', title: '原考试' }, source)
  store.upsertProviderNotice(
    { externalId: 'shared-notice', title: '原通知', body: '', publishedAt: checkedAt },
    source
  )
  store.replaceProviderMaterials(
    course.id,
    [{ externalId: 'shared-material', kind: 'file', name: '原资料' }],
    source
  )
  store.upsertCourseScoreOverview(course.id, scoreFixture, source)
  return { course, chapter, point, task, exam }
}

function snapshots(source: DataSource) {
  return {
    courses: store.listCourses().filter((row) => row.source === source),
    chapters: store.listChapters().filter((row) => row.source === source),
    points: store.listStudyPoints().filter((row) => row.source === source),
    tasks: store.listTasks().filter((row) => row.source === source),
    exams: store.listExams().filter((row) => row.source === source),
    notices: store.listNotices().filter((row) => row.source === source),
    materials: store.listMaterials().filter((row) => row.source === source),
    scores: store
      .listCourseScoreOverviews()
      .filter((row) => store.getCourse(row.courseId)?.source === source)
  }
}

describe('U校园 SQLite source isolation', () => {
  it.each([
    ['chaoxing', 'unipus'],
    ['unipus', 'chaoxing']
  ] as const)('preserves %s peers while writing %s data', (preserved, writing) => {
    const existing = seed(preserved)
    const active = seed(writing)
    seed('manual')
    seed('import')
    const before = snapshots(preserved)
    const manual = snapshots('manual')
    const imported = snapshots('import')
    store.upsertProviderCourse({ ...courseFixture, name: '更新课程' }, writing)
    store.upsertSnapshotChapter(
      {
        courseId: active.course.id,
        externalId: 'shared-unit',
        title: '更新章节',
        progress: 50,
        sortOrder: 1
      },
      writing
    )
    store.upsertSnapshotPoint(
      {
        courseId: active.course.id,
        chapterId: active.chapter.id,
        externalId: 'shared-point',
        title: '更新学习点',
        kind: 'reading',
        completed: true,
        durationMinutes: null,
        sortOrder: 1
      },
      writing
    )
    store.deleteProviderStudyPoints(existing.course.id, writing)
    store.upsertImportedTask(
      { ...taskFixture, title: '更新作业' },
      { externalId: 'shared-task', source: writing }
    )
    store.upsertProviderExam({ externalId: 'shared-exam', title: '更新考试' }, writing)
    store.upsertProviderNotice(
      { externalId: 'shared-notice', title: '更新通知', body: '', publishedAt: checkedAt },
      writing
    )
    store.upsertCourseScoreOverview(
      existing.course.id,
      { ...scoreFixture, overallScore: 99 },
      writing
    )
    store.replaceProviderMaterials(
      existing.course.id,
      [{ externalId: 'shared-material', kind: 'file', name: '更新资料' }],
      writing
    )
    expect(snapshots(preserved)).toEqual(before)
    expect(snapshots('manual')).toEqual(manual)
    expect(snapshots('import')).toEqual(imported)
    expect(
      store.listMaterials().filter((material) => material.courseId === existing.course.id)
    ).toHaveLength(2)
    expect(store.getCourse(active.course.id)?.name).toBe('更新课程')
    expect(() =>
      store.upsertSnapshotChapter(
        {
          courseId: existing.course.id,
          externalId: 'shared-unit',
          title: '串用章节',
          progress: 0,
          sortOrder: 0
        },
        writing
      )
    ).toThrow(/来源/)
  })

  it('removes legacy Unipus placeholder points while preserving named tasks and other sources', () => {
    const unipus = seed('unipus')
    const chaoxing = seed('chaoxing')
    const externalId = 'unipus:unit:book:u1:point:u1g1'
    const upsert = (course: typeof unipus, source: DataSource) =>
      store.upsertSnapshotPoint(
        {
          courseId: course.course.id,
          chapterId: course.chapter.id,
          externalId,
          title: '学习任务',
          kind: 'other',
          completed: false,
          durationMinutes: null,
          sortOrder: 2
        },
        source
      ).point
    const obsolete = upsert(unipus, 'unipus')
    const preserved = upsert(chaoxing, 'chaoxing')
    migrateSchema(store.db)
    migrateSchema(store.db)
    expect(store.getStudyPoint(obsolete.id)).toBeNull()
    expect(store.listStudyPoints()).toEqual(
      expect.arrayContaining([unipus.point, chaoxing.point, preserved])
    )
    expect(store.listStudyPoints()).toHaveLength(3)
  })

  it('replaces the preexisting materials uniqueness index without replacing existing rows', () => {
    const { course } = seed('chaoxing')
    const [prior] = store.listMaterials()
    store.db.exec(
      'DROP INDEX idx_materials_source_external; CREATE UNIQUE INDEX idx_materials_external ON materials(course_id, external_id)'
    )
    const second = store.db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
    expect(second.get('index', 'idx_materials_external')).toBeDefined()
    // Invoke the same idempotent migration that runs when opening an existing workspace.
    migrateSchema(store.db)
    migrateSchema(store.db)
    store.replaceProviderMaterials(
      course.id,
      [{ externalId: 'shared-material', kind: 'file', name: 'U校园资料' }],
      'unipus'
    )
    expect(store.listMaterials()).toContainEqual(prior)
    expect(store.listMaterials()).toHaveLength(2)
  })

  it('clears only Unipus rows and binding and leaves other records and metadata intact', () => {
    seed('unipus')
    seed('chaoxing')
    seed('manual')
    seed('import')
    store.bindUnipusAccount('fixture-openid')
    store.setMeta('unipus_session_status', '{"userDisconnected":false}')
    store.setMeta('chaoxing_session_status', '{"authState":"authenticated"}')
    const others = (['chaoxing', 'manual', 'import'] as const).map(snapshots)
    store.clearSourceData('unipus')
    for (const rows of Object.values(snapshots('unipus'))) expect(rows).toHaveLength(0)
    expect((['chaoxing', 'manual', 'import'] as const).map(snapshots)).toEqual(others)
    expect(store.getMeta('unipus_bound_openid')).toBeNull()
    expect(store.getMeta('unipus_session_status')).toBeNull()
    expect(store.getMeta('chaoxing_session_status')).toBe('{"authState":"authenticated"}')
  })

  it('keeps user task and note links when Chaoxing removes demo rows during a sync', () => {
    store.resetDemoData()
    const [course] = store.listCourses()
    const [task] = store.listTasks()
    if (!course || !task) throw new Error('Demo fixture missing')
    const userTask = store.createTask({ ...taskFixture, courseId: course.id })
    const userNote = store.createStudyNote({
      courseId: null,
      taskId: task.id,
      title: '保留的笔记',
      content: '',
      kind: 'lecture',
      tags: []
    })
    store.clearDemoData()
    expect(store.getTask(userTask.id)).toEqual(userTask)
    expect(store.getStudyNote(userNote.id)).toEqual(userNote)
  })

  it('blocks a cascade across a corrupt hierarchy and rolls back cleanup', () => {
    const { course } = seed('unipus')
    const { chapter } = seed('import')
    store.db
      .prepare('UPDATE course_chapters SET course_id = ? WHERE id = ?')
      .run(course.id, chapter.id)
    store.bindUnipusAccount('fixture-openid')
    expect(() => store.clearSourceData('unipus')).toThrow(/来源/)
    expect(store.getChapter(chapter.id)?.source).toBe('import')
    expect(store.getCourse(course.id)?.source).toBe('unipus')
    expect(store.getMeta('unipus_bound_openid')).toMatch(/^[a-f0-9]{64}$/)
  })

  it('reads legacy and malformed auto-sync values using the default', () => {
    store.db.exec("DELETE FROM settings WHERE key = 'unipusAutoSyncEnabled'")
    expect(store.getSettings().unipusAutoSyncEnabled).toBe(false)
    store.db.exec(`INSERT INTO settings (key, value) VALUES ('unipusAutoSyncEnabled', '"invalid"')`)
    expect(store.getSettings().unipusAutoSyncEnabled).toBe(false)
    expect(store.updateSettings({ unipusAutoSyncEnabled: true }).unipusAutoSyncEnabled).toBe(true)
    expect(store.getSettings().unipusAutoSyncEnabled).toBe(true)
  })

  it('keeps personal archive markers source-scoped and scrubs credentials in backups', () => {
    const id = 'unipus:uai:work:42'
    const unipus = store.upsertImportedTask(taskFixture, { externalId: id, source: 'unipus' }).task
    const chaoxing = store.upsertImportedTask(taskFixture, {
      externalId: id,
      source: 'chaoxing'
    }).task
    store.setTaskArchived(unipus.id, true)
    store.createStudyNote({
      courseId: null,
      title: '笔记',
      content: 'u-school: FIXTURE-SCHOOL\nAuthorization: FIXTURE-HEADER\n继续复习',
      kind: 'lecture',
      tags: []
    })
    store.updateSettings({ unipusAutoSyncEnabled: false })
    store.bindUnipusAccount('FIXTURE-ACCOUNT')
    const backupJson = JSON.stringify(store.exportPersonalBackup('0.6.0'))
    expect(backupJson).not.toMatch(/FIXTURE-/)
    expect(parsePersonalBackupJson(backupJson)).toMatchObject({
      archivedUnipusTaskExternalIds: [id],
      archivedPlatformTaskExternalIds: [],
      settings: { unipusAutoSyncEnabled: false }
    })
    store.setTaskArchived(unipus.id, false)
    expect(store.importPersonalBackup(backupJson).restoredArchives).toBe(1)
    expect(store.getTask(unipus.id)?.archivedAt).toBeTruthy()
    expect(store.getTask(chaoxing.id)?.archivedAt).toBeNull()
  })

  it('redacts Unipus headers and raw JWTs from diagnostic text', () => {
    const raw =
      'u-openid: FIXTURE-ID\nu-school: FIXTURE-SCHOOL\njwt=FIXTURE-TOKEN\neyJfixture.eyJfixture.fixture\n临时密码：FIXTURE-PASSWORD'
    expect(redactDiagnosticText(raw)).not.toMatch(/FIXTURE-|eyJ/)
    const invalid = {
      authState: 'unexpected',
      lastCompleteSyncAt: raw,
      lastOutcome: raw,
      failedSections: 2,
      autoSyncEnabled: true,
      message: raw
    }
    const input = {
      generatedAt: checkedAt,
      app: {},
      counts: {},
      sync: {},
      downloads: {},
      reminders: {},
      settings: {},
      activitiesHealth: null,
      unipus: invalid
    } as unknown as DiagnosticBundleInput
    const bundle = buildRedactedDiagnostics(input)
    expect(bundle.unipus).toEqual({
      authState: 'unknown',
      lastOutcome: 'other',
      lastCompleteSyncAt: null,
      failedSections: 2,
      autoSyncEnabled: true
    })
    expect(JSON.stringify(bundle)).not.toMatch(/FIXTURE-|eyJ/)
  })
})
