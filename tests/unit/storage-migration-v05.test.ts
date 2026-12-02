import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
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

describe('v0.5 之前数据库的存储迁移', () => {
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
