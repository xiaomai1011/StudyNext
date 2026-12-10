import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import {
  readMaterialText,
  readMaterialTextCaches,
  readMaterialTextSearch,
  readWorkspaceSessions,
  readWorkspaceSnapshot
} from '../../src/mcp/reader'
import { resolveDataDir, resolveWorkspace } from '../../src/mcp/workspace'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'studynext-mcp-reader-'))
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

function writeRegistry(overrides: Record<string, unknown>, dataDir = directory): string {
  const path = join(dataDir, 'account-workspaces.json')
  const json = JSON.stringify({ version: 1, activeWorkspaceId: null, workspaces: [], ...overrides })
  writeFileSync(path, json, 'utf8')
  return json
}

const primary = {
  id: 'primary',
  accountId: 'person-a',
  platformUid: '2468',
  status: 'active',
  filePath: 'primary.sqlite',
  displayName: '示例用户',
  school: '示例学校'
}
const other = {
  ...primary,
  id: 'other',
  accountId: 'person-b',
  platformUid: '1357',
  filePath: 'other.sqlite'
}

describe('MCP workspace selection', () => {
  it('resolves explicit paths, the environment override, and platform defaults in priority order', () => {
    const localApp = join(directory, 'local-app')
    const roaming = join(directory, 'roaming')
    const explicit = join(directory, 'explicit')
    const override = join(directory, 'override')
    const env = { LOCALAPPDATA: localApp, APPDATA: roaming }
    expect(
      resolveDataDir(explicit, { ...env, STUDYNEXT_DATA_DIR: override }, 'win32', directory)
    ).toBe(explicit)
    expect(
      resolveDataDir(undefined, { ...env, STUDYNEXT_DATA_DIR: override }, 'win32', directory)
    ).toBe(override)
    expect(resolveDataDir(undefined, env, 'win32', directory)).toBe(join(roaming, 'StudyNext'))
    mkdirSync(join(localApp, 'StudyNext'), { recursive: true })
    expect(resolveDataDir(undefined, env, 'win32', directory)).toBe(join(localApp, 'StudyNext'))
    expect(resolveDataDir(undefined, { XDG_CONFIG_HOME: roaming }, 'linux', directory)).toBe(
      join(roaming, 'StudyNext')
    )
    expect(resolveDataDir(undefined, {}, 'linux', directory)).toBe(
      join(directory, '.config', 'StudyNext')
    )
    expect(resolveDataDir(undefined, { XDG_CONFIG_HOME: roaming }, 'darwin', directory)).toBe(
      join(directory, 'Library', 'Application Support', 'StudyNext')
    )
  })

  it('selects the active verified account or the valid pending target without clearing the registry', () => {
    writeFileSync(join(directory, 'primary.sqlite'), '')
    const workspaces = [primary, other]
    writeRegistry({ activeWorkspaceId: primary.id, workspaces })
    expect(resolveWorkspace(directory)).toEqual({
      dataDir: directory,
      dbPath: join(directory, primary.filePath),
      workspaceId: primary.id,
      workspaceMode: 'account',
      displayName: primary.displayName,
      school: primary.school,
      exists: true
    })
    const pendingSwitch = {
      workspaceId: other.id,
      accountId: other.accountId,
      platformUid: other.platformUid
    }
    const saved = writeRegistry({ activeWorkspaceId: primary.id, workspaces, pendingSwitch })
    expect(resolveWorkspace(directory)).toMatchObject({
      workspaceId: other.id,
      dbPath: join(directory, other.filePath),
      exists: false
    })
    expect(readFileSync(join(directory, 'account-workspaces.json'), 'utf8')).toBe(saved)
    expect(readdirSync(directory).sort()).toEqual(['account-workspaces.json', 'primary.sqlite'])
  })

  it('reads the copied SQLite file rather than the original absolute registry path', () => {
    const original = join(directory, 'original', 'workspaces', 'primary.sqlite')
    const cloneDir = join(directory, 'clone')
    const copy = join(cloneDir, 'workspaces', 'primary.sqlite')
    mkdirSync(dirname(original), { recursive: true })
    mkdirSync(dirname(copy), { recursive: true })
    const source = new StudyNextStore(original)
    try {
      source.createImportedCourse('Copied course')
    } finally {
      source.close()
    }
    copyFileSync(original, copy)
    const clone = new StudyNextStore(copy)
    try {
      clone.createImportedCourse('Clone only')
    } finally {
      clone.close()
    }
    const saved = writeRegistry(
      { activeWorkspaceId: primary.id, workspaces: [{ ...primary, filePath: original }] },
      cloneDir
    )
    const before = readFileSync(original)
    const files = readdirSync(dirname(original)).sort()

    const workspace = resolveWorkspace(cloneDir)
    expect(workspace).toMatchObject({ dbPath: copy, exists: true })
    expect(readWorkspaceSnapshot(workspace).courses.map(({ name }) => name)).toContain('Clone only')
    expect(readFileSync(original)).toEqual(before)
    expect(readdirSync(dirname(original)).sort()).toEqual(files)
    expect(readFileSync(join(cloneDir, 'account-workspaces.json'), 'utf8')).toBe(saved)
  })

  it.each(['../escape.sqlite', '  ', '.'])('rejects an invalid database path %j', (filePath) => {
    writeRegistry({ activeWorkspaceId: primary.id, workspaces: [{ ...primary, filePath }] })
    expect(() => resolveWorkspace(directory)).toThrow('工作区数据库路径无效。')
  })

  it('fails closed on a pending identity mismatch or a corrupt registry', () => {
    writeRegistry({
      activeWorkspaceId: primary.id,
      workspaces: [primary, other],
      pendingSwitch: {
        workspaceId: other.id,
        accountId: other.accountId,
        platformUid: primary.platformUid
      }
    })
    expect(() => resolveWorkspace(directory)).toThrow('待切换工作区')
    writeFileSync(join(directory, 'account-workspaces.json'), '{')
    expect(() => resolveWorkspace(directory)).toThrow('工作区注册表无效')
  })

  it('selects registered history and uses legacy-before-local fallback only with a registry', () => {
    const local = join(directory, 'workspaces', 'local.sqlite')
    const legacy = join(directory, 'studynext.sqlite')
    expect(resolveWorkspace(directory)).toMatchObject({
      dbPath: legacy,
      exists: false,
      workspaceMode: 'readonly'
    })
    expect(readdirSync(directory)).toEqual([])
    writeFileSync(legacy, '')
    expect(resolveWorkspace(directory)).toMatchObject({ dbPath: legacy, workspaceMode: 'readonly' })
    mkdirSync(join(directory, 'workspaces'))
    writeFileSync(local, '')
    expect(resolveWorkspace(directory)).toMatchObject({
      dbPath: local,
      workspaceId: 'local-default',
      workspaceMode: 'local'
    })
    writeRegistry({ activeWorkspaceId: 'unknown' })
    expect(resolveWorkspace(directory)).toMatchObject({ dbPath: legacy, workspaceMode: 'readonly' })
    const historical = {
      ...primary,
      id: 'history',
      status: 'readonly',
      accountId: 'legacy-readonly',
      platformUid: '',
      filePath: legacy
    }
    writeRegistry({ activeWorkspaceId: historical.id, workspaces: [historical] })
    expect(resolveWorkspace(directory)).toMatchObject({
      dbPath: legacy,
      workspaceId: 'history',
      workspaceMode: 'readonly'
    })
    rmSync(legacy)
    writeRegistry({
      activeWorkspaceId: 'unverified',
      workspaces: [{ ...primary, id: 'unverified', platformUid: '' }]
    })
    expect(resolveWorkspace(directory)).toMatchObject({
      dbPath: local,
      workspaceMode: 'local',
      exists: true
    })
  })
})

describe('MCP read-only SQLite', () => {
  it('handles optional historical columns and tables without seeding, migrating, or creating WAL sidecars', () => {
    const dbPath = join(directory, 'cache #1.sqlite')
    const writer = new DatabaseSync(dbPath)
    try {
      writer.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE tasks (id TEXT, title TEXT, description TEXT, course_id TEXT, priority TEXT,
          kind TEXT, status TEXT, source TEXT, due_at TEXT, platform_status_kind TEXT);
        INSERT INTO tasks VALUES ('task', '旧作业', '', NULL, 'low', 'homework', 'todo', 'manual', '2026-12-07T11:00:00.000Z', 'pending');
        CREATE TABLE app_meta (key TEXT, value TEXT);
        INSERT INTO app_meta VALUES ('chaoxing_session_status', '{"authState":"expired","lastOutcome":"partial","token":"test-credential"}');
      `)
    } finally {
      writer.close()
    }
    const saved = writeRegistry({
      activeWorkspaceId: primary.id,
      workspaces: [{ ...primary, filePath: dbPath }]
    })
    const before = readFileSync(dbPath)
    const files = readdirSync(directory).sort()
    const data = readWorkspaceSnapshot(resolveWorkspace(directory))
    expect(data.tasks).toMatchObject([
      {
        title: '旧作业',
        promptSummary: null,
        platformStatusKind: 'not_submitted',
        reminders: [],
        attachments: []
      }
    ])
    expect(data.activities).toEqual([])
    expect(data.activityScans).toEqual([])
    expect(data.ignoredCourseKeys).toEqual([])
    expect(data.studyNotes).toEqual([])
    expect(data.materialLocalFiles).toEqual([])
    const workspace = resolveWorkspace(directory)
    expect(readMaterialText(workspace, 'missing', 1, 20)).toBeNull()
    expect(readMaterialTextCaches(workspace)).toEqual([])
    expect(readMaterialTextSearch(workspace, { query: '算法', limit: 5 })).toEqual([])
    expect(readMaterialTextSearch(workspace, { query: '算法资料', limit: 5 })).toEqual([])
    expect(data.taskChangeLog).toEqual([])
    expect(data.scoreOverviews.size).toBe(0)
    expect(data.homeworkDraftByTaskId.size).toBe(0)
    expect(data.unipusSession).toMatchObject({
      authState: 'unknown',
      accountBound: false,
      syncedCourses: 0,
      warnings: []
    })
    expect(data.session).toEqual({
      authState: 'expired',
      lastOutcome: 'partial',
      lastSyncAt: null,
      lastCompleteSyncAt: null,
      syncedCourses: 0,
      syncedTasks: 0,
      syncedChapters: 0,
      syncedExams: 0,
      syncedNotices: 0,
      syncedMaterials: 0
    })
    expect(readFileSync(dbPath)).toEqual(before)
    expect(readFileSync(join(directory, 'account-workspaces.json'), 'utf8')).toBe(saved)
    expect(readdirSync(directory).sort()).toEqual(files)
  })

  it('reads live text index commits and sanitizes before clipping excerpts', () => {
    const store = new StudyNextStore(join(directory, primary.filePath))
    try {
      writeRegistry({ activeWorkspaceId: primary.id, workspaces: [primary] })
      const course = store.createImportedCourse('Text scope')
      store.replaceProviderMaterials(course.id, [
        { externalId: 'fixture', name: 'note.md', kind: 'file' }
      ])
      const materialId = store.listMaterials().find(({ courseId }) => course.id === courseId)!.id
      const text = 'public searchable content\nAuthorization: Bearer FIXTURE-LONG-PRIVATE-DATA'
      store.upsertMaterialTextCache({
        materialId,
        format: 'text',
        status: 'ok',
        filePath: join(directory, 'note.md'),
        fileMtimeMs: 12,
        fileSize: text.length,
        extractedAt: '2026-12-10T00:00:00.000Z',
        pages: [{ pageNumber: 1, text }]
      })
      store.db.exec('ALTER TABLE material_text_cache DROP COLUMN status')
      const workspace = resolveWorkspace(directory)
      expect(readMaterialText(workspace, materialId, 1, 1)).toMatchObject({
        cache: { status: 'ok' },
        pages: [{ pageNumber: 1, text: 'public searchable content\n' }]
      })
      expect(readMaterialTextSearch(workspace, { query: 'searchable', limit: 5 })).toMatchObject([
        { materialId, snippet: 'public searchable content' }
      ])
      expect(readMaterialTextSearch(workspace, { query: 'LONG-PRIVATE', limit: 5 })).toEqual([])
    } finally {
      store.close()
    }
  })

  it('sees new WAL commits and resolves the active workspace on a later query', () => {
    const store = new StudyNextStore(join(directory, primary.filePath))
    const secondary = new StudyNextStore(join(directory, other.filePath))
    try {
      const workspaces = [primary, other]
      writeRegistry({ activeWorkspaceId: primary.id, workspaces })
      const course = store.createImportedCourse('First WAL commit')
      expect(readWorkspaceSnapshot(resolveWorkspace(directory)).courses).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: course.id })])
      )
      store.createImportedCourse('Second WAL commit')
      expect(
        readWorkspaceSnapshot(resolveWorkspace(directory)).courses.map(({ name }) => name)
      ).toContain('Second WAL commit')
      secondary.createImportedCourse('Another account')
      writeRegistry({ activeWorkspaceId: other.id, workspaces })
      const names = readWorkspaceSnapshot(resolveWorkspace(directory)).courses.map(
        ({ name }) => name
      )
      expect(names).toContain('Another account')
      expect(names).not.toContain('Second WAL commit')
      expect(store.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()).toMatchObject({ busy: 0 })
    } finally {
      store.close()
      secondary.close()
    }
  })

  it('returns a whitelisted Unipus status and only the presence of an account binding', () => {
    const store = new StudyNextStore(join(directory, primary.filePath))
    try {
      writeRegistry({ activeWorkspaceId: primary.id, workspaces: [primary] })
      store.setMeta('unipus_bound_openid', 'fixture-private-account-digest')
      store.setMeta(
        'unipus_session_status',
        JSON.stringify({
          authState: 'authenticated',
          lastSyncAt: '2026-12-08T08:00:00.000Z',
          lastCompleteSyncAt: '2026-12-07T08:00:00.000Z',
          lastOutcome: 'partial',
          syncedCourses: 3,
          syncedTasks: 4,
          syncedChapters: 5,
          syncedExams: 6,
          syncedNotices: 7,
          syncedMaterials: 8,
          warnings: ['课程读取失败', 'u-openid: PRIVATE-WARNING-ID'],
          authorization: 'fixture-private-auth',
          schoolId: '32'
        })
      )
      const workspace = resolveWorkspace(directory)
      const { unipusSession } = readWorkspaceSnapshot(workspace)
      expect(unipusSession).toEqual({
        authState: 'authenticated',
        accountBound: true,
        lastSyncAt: '2026-12-08T08:00:00.000Z',
        lastCompleteSyncAt: '2026-12-07T08:00:00.000Z',
        lastOutcome: 'partial',
        syncedCourses: 3,
        syncedTasks: 4,
        syncedChapters: 5,
        syncedExams: 6,
        syncedNotices: 7,
        syncedMaterials: 8,
        warnings: ['课程读取失败', 'u-openid: [REDACTED]']
      })
      expect(readWorkspaceSessions(workspace).unipusSession).toEqual(unipusSession)
      store.setMeta(
        'unipus_session_status',
        '{"authState":"authenticated","userDisconnected":true}'
      )
      expect(readWorkspaceSessions(workspace).unipusSession).toMatchObject({
        authState: 'logged_out',
        accountBound: true
      })
    } finally {
      store.close()
    }
  })

  it('reports an uncheckpointed WAL without a shared-memory file without creating files', () => {
    const live = join(directory, 'live.sqlite')
    const legacy = join(directory, 'studynext.sqlite')
    const writer = new DatabaseSync(live)
    try {
      writer.exec(
        'PRAGMA journal_mode = WAL; CREATE TABLE test (id); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO test VALUES (1);'
      )
      copyFileSync(live, legacy)
      copyFileSync(`${live}-wal`, `${legacy}-wal`)
      const files = readdirSync(directory).sort()
      expect(() => readWorkspaceSnapshot(resolveWorkspace(directory))).toThrow(
        'SQLite 缓存需要由 StudyNext 恢复'
      )
      expect(readdirSync(directory).sort()).toEqual(files)
    } finally {
      writer.close()
    }
  })
})
