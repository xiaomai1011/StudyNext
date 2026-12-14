import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { build } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { CURRENT_SCHEMA_VERSION } from '../../src/main/storage/migrations'
import { StudyNextStore } from '../../src/main/storage/store'

const tempDirs: string[] = []

function tempDatabase(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-storage-v05-'))
  tempDirs.push(dir)
  return join(dir, 'workspace.sqlite')
}

function columnNames(db: DatabaseSync, table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    name: string
  }>
  return rows.map((row) => row.name)
}

function readFailureReason(db: DatabaseSync, downloadId: string): string | null {
  const row = db.prepare('SELECT failure_reason FROM downloads WHERE id = ?').get(downloadId) as
    | { failure_reason: string | null }
    | undefined
  return row?.failure_reason ?? null
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('SQLite schema 迁移', () => {
  it('拒绝写入比客户端更新的数据库，原有表和版本均不变', () => {
    const file = tempDatabase()
    const raw = new DatabaseSync(file)
    try {
      raw.exec('CREATE TABLE future_data (id INTEGER); PRAGMA user_version = 999')
    } finally {
      raw.close()
    }
    expect(() => new StudyNextStore(file)).toThrow(/数据库 schema 版本 999 高于.*拒绝写入/)
    const inspected = new DatabaseSync(file, { readOnly: true })
    try {
      expect(inspected.prepare('PRAGMA user_version').get()?.user_version).toBe(999)
      expect(
        inspected.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()
      ).toEqual([{ name: 'future_data' }])
    } finally {
      inspected.close()
    }
  })
  it('initializes fresh and legacy databases with concurrent writable opens', async () => {
    // Bundle the real store (including @shared aliases) in memory for the workers.
    const result = await build({
      configFile: false,
      resolve: { alias: { '@shared': join(process.cwd(), 'src/shared') } },
      build: {
        write: false,
        ssr: 'src/main/storage/store.ts',
        rollupOptions: { output: { format: 'cjs' } }
      },
      logLevel: 'silent'
    })
    if (Array.isArray(result) || !('output' in result)) throw new Error('Expected store bundle')
    const bundle = result.output.find((entry) => entry.type === 'chunk')
    if (!bundle) throw new Error('Missing store bundle')
    const source = `${bundle.code}
      const { parentPort, workerData } = require('node:worker_threads')
      const { DatabaseSync } = require('node:sqlite')
      const ready = new Int32Array(workerData.barrier)
      const exec = DatabaseSync.prototype.exec
      let reachedWal = false
      DatabaseSync.prototype.exec = function (sql) {
        if (sql === 'PRAGMA journal_mode = WAL;' && !reachedWal) {
          reachedWal = true
          Atomics.add(ready, 0, 1)
          Atomics.notify(ready, 0)
          if (Atomics.wait(ready, 0, 1, 5000) === 'timed-out') throw new Error('Missing contender')
        }
        return exec.call(this, sql)
      }
      const store = new exports.StudyNextStore(workerData.file)
      const version = store.db.prepare('PRAGMA user_version').get().user_version
      store.close()
      parentPort.postMessage(version)
    `
    const fresh = tempDatabase()
    const legacy = tempDatabase()
    new StudyNextStore(legacy).close()
    const raw = new DatabaseSync(legacy)
    try {
      raw.exec(`
        PRAGMA user_version = 0;
        ALTER TABLE downloads DROP COLUMN failure_reason;
        DROP INDEX idx_chapters_external;
        CREATE UNIQUE INDEX idx_chapters_external
          ON course_chapters(source, external_id) WHERE external_id IS NOT NULL;
        DROP INDEX idx_points_external;
      `)
    } finally {
      raw.close()
    }
    for (const file of [fresh, legacy]) {
      const barrier = new SharedArrayBuffer(4)
      const workers = [0, 1].map(
        () => new Worker(source, { eval: true, workerData: { file, barrier } })
      )
      try {
        const versions = await Promise.all(
          workers.map(
            (worker) =>
              new Promise<unknown>((resolve, reject) => {
                worker.once('message', resolve)
                worker.once('error', reject)
              })
          )
        )
        expect(versions).toEqual([CURRENT_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION])
      } finally {
        await Promise.all(workers.map((worker) => worker.terminate()))
      }
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        expect(columnNames(db, 'downloads')).toContain('failure_reason')
        for (const index of ['idx_chapters_external', 'idx_points_external']) {
          expect(
            db
              .prepare(`PRAGMA index_info(${index})`)
              .all()
              .map((row) => row.name)
          ).toEqual(['course_id', 'source', 'external_id'])
        }
        const schema = db.prepare('PRAGMA schema_version').get()
        const reopened = new StudyNextStore(file)
        try {
          // SQLite increments schema_version on DROP/CREATE even if the final index SQL matches.
          expect(reopened.db.prepare('PRAGMA schema_version').get()).toEqual(schema)
        } finally {
          reopened.close()
        }
      } finally {
        db.close()
      }
    }
  }, 15_000)

  it('migrates only on writable open and preserves legacy notes and material text cache rows', () => {
    const file = tempDatabase()
    const initial = new StudyNextStore(file)
    let oldNoteId: string
    try {
      oldNoteId = initial.createStudyNote({
        courseId: null,
        title: '旧笔记',
        content: '旧正文',
        kind: 'lecture',
        tags: []
      }).id
      initial.db.exec(`
        INSERT INTO materials (id, course_id, external_id, name, updated_at)
          VALUES ('legacy-material', 'course', 'legacy-material', '旧资料', '2026-01-01');
        INSERT INTO material_text_cache
          (material_id, file_path, file_size, file_mtime_ms, format, page_count, total_chars, extracted_at)
          VALUES ('legacy-material', 'file.pdf', 1024, 0, 'pdf', 1, 42, '2026-01-01');
        PRAGMA user_version = 2;
        DROP INDEX idx_study_notes_portable_id;
        ALTER TABLE study_notes DROP COLUMN revision;
        ALTER TABLE study_notes DROP COLUMN portable_id;
        ALTER TABLE material_text_cache DROP COLUMN extractor_version;
      `)
    } finally {
      initial.close()
    }

    const historical = new StudyNextStore(file, { readOnly: true })
    try {
      expect(historical.getStudyNote(oldNoteId)).toMatchObject({
        title: '旧笔记',
        content: '旧正文',
        revision: 1,
        portableId: null
      })
      expect(columnNames(historical.db, 'study_notes')).not.toContain('revision')
    } finally {
      historical.close()
    }

    for (let i = 0; i < 2; i++) {
      const migrated = new StudyNextStore(file)
      try {
        expect(migrated.db.prepare('PRAGMA user_version').get()?.user_version).toBe(
          CURRENT_SCHEMA_VERSION
        )
        expect(migrated.getStudyNote(oldNoteId)).toMatchObject({
          title: '旧笔记',
          content: '旧正文',
          revision: 1,
          portableId: null
        })
        expect(
          migrated.db
            .prepare('SELECT total_chars, extractor_version FROM material_text_cache')
            .get()
        ).toEqual({ total_chars: 42, extractor_version: 1 })
        expect(migrated.db.prepare('PRAGMA index_list(study_notes)').all()).toContainEqual(
          expect.objectContaining({ name: 'idx_study_notes_portable_id', unique: 1, partial: 1 })
        )
      } finally {
        migrated.close()
      }
    }
  })

  it('rolls back schema changes and the version stamp when writable startup fails', () => {
    const file = tempDatabase()
    new StudyNextStore(file).close()
    const raw = new DatabaseSync(file)
    try {
      raw.exec(`
        PRAGMA user_version = 0;
        ALTER TABLE downloads DROP COLUMN failure_reason;
        CREATE TRIGGER reject_builtin_update BEFORE UPDATE ON official_entries BEGIN
          SELECT RAISE(ABORT, 'startup failed');
        END;
      `)

      expect(() => new StudyNextStore(file)).toThrow('startup failed')
      expect(raw.prepare('PRAGMA user_version').get()?.user_version).toBe(0)
      expect(columnNames(raw, 'downloads')).not.toContain('failure_reason')

      raw.exec('DROP TRIGGER reject_builtin_update')
      const recovered = new StudyNextStore(file)
      try {
        expect(recovered.db.prepare('PRAGMA user_version').get()?.user_version).toBe(
          CURRENT_SCHEMA_VERSION
        )
        expect(columnNames(recovered.db, 'downloads')).toContain('failure_reason')
      } finally {
        recovered.close()
      }
    } finally {
      raw.close()
    }
  })

  it('自动补齐 downloads 与 materials 的新列且不丢失历史行', () => {
    const file = tempDatabase()
    const seeded = new StudyNextStore(file)
    try {
      seeded.resetDemoData()
      const course = seeded.listCourses()[0]
      if (!course) throw new Error('demo course missing')
      const startedAt = '2026-11-01T08:00:00.000Z'
      seeded.upsertDownload({
        id: 'legacy-download-1',
        filename: '旧版资料.pdf',
        url: 'https://pan-yz.chaoxing.com/file/legacy-1',
        state: 'completed',
        receivedBytes: 1024,
        totalBytes: 1024,
        startedAt,
        completedAt: '2026-11-01T08:01:00.000Z',
        savePath: 'D:\\Downloads\\StudyNext\\旧版资料.pdf'
      })
      seeded.upsertDownload({
        id: 'legacy-download-2',
        filename: '旧版资料-副本.pdf',
        url: 'https://pan-yz.chaoxing.com/file/legacy-2',
        state: 'completed',
        receivedBytes: 2048,
        totalBytes: 2048,
        startedAt,
        completedAt: '2026-11-01T08:02:00.000Z'
      })
      seeded.replaceProviderMaterials(course.id, [
        {
          externalId: 'legacy-material',
          name: '旧版资料',
          kind: 'file',
          fileType: 'pdf',
          size: '1 MB',
          url: 'https://example.test/material.pdf'
        }
      ])
    } finally {
      seeded.close()
    }

    // Simulate a database written before v0.5: drop the four columns that the
    // migration is responsible for adding back.
    const raw = new DatabaseSync(file)
    try {
      raw.exec('ALTER TABLE downloads DROP COLUMN failure_reason')
      raw.exec('ALTER TABLE materials DROP COLUMN folder_path')
      raw.exec('ALTER TABLE materials DROP COLUMN parent_external_id')
      raw.exec('ALTER TABLE materials DROP COLUMN folder_data_id')
      expect(columnNames(raw, 'downloads')).not.toContain('failure_reason')
      expect(columnNames(raw, 'materials')).not.toContain('folder_path')
      expect(columnNames(raw, 'materials')).not.toContain('parent_external_id')
      expect(columnNames(raw, 'materials')).not.toContain('folder_data_id')
    } finally {
      raw.close()
    }

    const migrated = new StudyNextStore(file)
    try {
      expect(columnNames(migrated.db, 'downloads')).toContain('failure_reason')
      expect(columnNames(migrated.db, 'materials')).toEqual(
        expect.arrayContaining(['folder_path', 'parent_external_id', 'folder_data_id'])
      )

      const downloads = migrated.listDownloads()
      expect(downloads.map((item) => item.id)).toEqual(
        expect.arrayContaining(['legacy-download-1', 'legacy-download-2'])
      )
      const legacyDownload = downloads.find((item) => item.id === 'legacy-download-1')
      expect(legacyDownload?.filename).toBe('旧版资料.pdf')
      expect(legacyDownload?.state).toBe('completed')
      expect(legacyDownload?.savePath).toBe('D:\\Downloads\\StudyNext\\旧版资料.pdf')
      expect(legacyDownload?.failureReason).toBeUndefined()

      const legacyMaterial = migrated
        .listMaterials()
        .find((item) => item.externalId === 'legacy-material')
      expect(legacyMaterial?.name).toBe('旧版资料')
      expect(legacyMaterial?.kind).toBe('file')
      expect(legacyMaterial?.fileType).toBe('pdf')
      expect(legacyMaterial?.url).toBe('https://example.test/material.pdf')
      expect(legacyMaterial?.folderPath).toBeUndefined()
      expect(legacyMaterial?.parentExternalId).toBeUndefined()
      expect(legacyMaterial?.folderDataId).toBeUndefined()
    } finally {
      migrated.close()
    }
  })

  it('中断下载的失败原因跨重启保留，重试或完成后清空', () => {
    const file = tempDatabase()
    const base = {
      filename: '资料.pdf',
      url: 'https://pan-yz.chaoxing.com/file/download-1',
      receivedBytes: 2048,
      totalBytes: 8192,
      startedAt: '2026-11-02T09:00:00.000Z',
      completedAt: null
    }

    const first = new StudyNextStore(file)
    first.upsertDownload({
      ...base,
      id: 'download-1',
      state: 'interrupted',
      failureReason: '网络连接中断'
    })
    first.upsertDownload({
      ...base,
      id: 'download-2',
      state: 'interrupted',
      failureReason: '写入磁盘失败'
    })
    expect(first.listDownloads().find((item) => item.id === 'download-1')?.failureReason).toBe(
      '网络连接中断'
    )
    first.close()

    const reopened = new StudyNextStore(file)
    try {
      const interrupted = reopened.listDownloads().find((item) => item.id === 'download-1')
      expect(interrupted?.state).toBe('interrupted')
      expect(interrupted?.failureReason).toBe('网络连接中断')

      // Completing the download must clear the persisted reason.
      reopened.upsertDownload({
        ...base,
        id: 'download-1',
        state: 'completed',
        completedAt: '2026-11-02T09:05:00.000Z',
        savePath: 'D:\\Downloads\\StudyNext\\资料.pdf',
        failureReason: null
      })
      const completed = reopened.listDownloads().find((item) => item.id === 'download-1')
      expect(completed?.state).toBe('completed')
      expect(completed?.failureReason ?? null).toBeNull()

      // Retrying without an explicit reason also clears the old failure.
      reopened.upsertDownload({ ...base, id: 'download-2', state: 'progressing' })
      const retried = reopened.listDownloads().find((item) => item.id === 'download-2')
      expect(retried?.state).toBe('progressing')
      expect(retried?.failureReason ?? null).toBeNull()
    } finally {
      reopened.close()
    }

    const raw = new DatabaseSync(file)
    try {
      expect(readFailureReason(raw, 'download-1')).toBeNull()
      expect(readFailureReason(raw, 'download-2')).toBeNull()
    } finally {
      raw.close()
    }

    const finalStore = new StudyNextStore(file)
    try {
      const downloads = finalStore.listDownloads()
      expect(downloads.map((item) => item.id).sort()).toEqual(['download-1', 'download-2'])
      expect(downloads.every((item) => item.failureReason === undefined)).toBe(true)
      expect(downloads.find((item) => item.id === 'download-1')?.state).toBe('completed')
    } finally {
      finalStore.close()
    }
  })

  it('资料文件夹元数据跨重启保存，并在后续扁平同步时保留', () => {
    const file = tempDatabase()
    const first = new StudyNextStore(file)
    let courseId = ''
    try {
      first.resetDemoData()
      const course = first.listCourses()[0]
      if (!course) throw new Error('demo course missing')
      courseId = course.id
      first.replaceProviderMaterials(courseId, [
        {
          externalId: 'folder-courseware',
          name: '课件',
          kind: 'folder',
          fileType: 'afolder'
        },
        {
          externalId: 'file-chapter-1',
          name: '第一章讲义.pdf',
          kind: 'file',
          fileType: 'pdf',
          size: '1.2 MB',
          url: 'https://example.test/file-1.pdf',
          folderPath: '课件',
          parentExternalId: 'folder-courseware',
          folderDataId: 'data-1001'
        }
      ])
      const materials = first.listMaterials().filter((item) => item.courseId === courseId)
      const folder = materials.find((item) => item.externalId === 'folder-courseware')
      const fileMaterial = materials.find((item) => item.externalId === 'file-chapter-1')
      expect(folder?.kind).toBe('folder')
      expect(folder?.folderPath).toBeUndefined()
      expect(fileMaterial?.folderPath).toBe('课件')
      expect(fileMaterial?.parentExternalId).toBe('folder-courseware')
      expect(fileMaterial?.folderDataId).toBe('data-1001')
    } finally {
      first.close()
    }

    const reopened = new StudyNextStore(file)
    try {
      const persisted = reopened
        .listMaterials()
        .find((item) => item.externalId === 'file-chapter-1')
      expect(persisted?.folderPath).toBe('课件')
      expect(persisted?.parentExternalId).toBe('folder-courseware')
      expect(persisted?.folderDataId).toBe('data-1001')

      // A later flat sync omits folder metadata; COALESCE must keep what the
      // folder-aware sync already stored while refreshing the normal fields.
      reopened.replaceProviderMaterials(courseId, [
        {
          externalId: 'file-chapter-1',
          name: '第一章讲义（修订）.pdf',
          kind: 'file',
          fileType: 'pdf',
          url: 'https://example.test/file-1-v2.pdf'
        }
      ])
      const updated = reopened.listMaterials().find((item) => item.externalId === 'file-chapter-1')
      expect(updated?.name).toBe('第一章讲义（修订）.pdf')
      expect(updated?.url).toBe('https://example.test/file-1-v2.pdf')
      expect(updated?.folderPath).toBe('课件')
      expect(updated?.parentExternalId).toBe('folder-courseware')
      expect(updated?.folderDataId).toBe('data-1001')
    } finally {
      reopened.close()
    }
  })

  it('资料 object_id 自动迁移、跨重启保留且不被后续空值同步覆盖', () => {
    const file = tempDatabase()
    const first = new StudyNextStore(file)
    let courseId = ''
    try {
      first.resetDemoData()
      const course = first.listCourses()[0]
      if (!course) throw new Error('demo course missing')
      courseId = course.id
      first.replaceProviderMaterials(courseId, [
        {
          externalId: 'file-pdf-obj',
          name: '期中复习提纲.pdf',
          kind: 'file',
          fileType: 'pdf',
          size: '2.4 MB',
          url: 'https://example.test/review.pdf',
          objectId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
        }
      ])
    } finally {
      first.close()
    }

    const raw = new DatabaseSync(file)
    try {
      raw.exec('ALTER TABLE materials DROP COLUMN object_id')
      expect(columnNames(raw, 'materials')).not.toContain('object_id')
    } finally {
      raw.close()
    }

    const migrated = new StudyNextStore(file)
    try {
      expect(columnNames(migrated.db, 'materials')).toContain('object_id')
      migrated.replaceProviderMaterials(courseId, [
        {
          externalId: 'file-pdf-obj',
          name: '期中复习提纲.pdf',
          kind: 'file',
          fileType: 'pdf',
          size: '2.4 MB',
          url: 'https://example.test/review.pdf',
          objectId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
        }
      ])
      expect(
        migrated.listMaterials().find((item) => item.externalId === 'file-pdf-obj')?.objectId
      ).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90')

      // Subsequent sync omitting objectId must preserve existing objectId via COALESCE.
      migrated.replaceProviderMaterials(courseId, [
        {
          externalId: 'file-pdf-obj',
          name: '期中复习提纲（新版）.pdf',
          kind: 'file',
          fileType: 'pdf',
          url: 'https://example.test/review-v2.pdf'
        }
      ])
      const preserved = migrated.listMaterials().find((item) => item.externalId === 'file-pdf-obj')
      expect(preserved?.name).toBe('期中复习提纲（新版）.pdf')
      expect(preserved?.objectId).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90')
    } finally {
      migrated.close()
    }
  })
})
