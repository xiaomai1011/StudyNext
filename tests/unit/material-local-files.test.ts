import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import { planBatchMaterialDownload } from '../../src/main/materials/batch-download'
import {
  classifyLocalFileIntegrity,
  invalidateMissingDownloadLocalFile,
  recordCompletedMaterialLocalFile,
  resolveVerifiedMaterialLocalFile,
  resolveVerifiedMaterialLocalFiles
} from '../../src/main/materials/local-files'

vi.mock('node:fs', { spy: true })

const tempDirs: string[] = []
const stores: StudyNextStore[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'studynext-unit-local-files-'))
  tempDirs.push(dir)
  return dir
}

function openStore(dbPath: string, readOnly = false): StudyNextStore {
  const store = new StudyNextStore(dbPath, { readOnly })
  stores.push(store)
  return store
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(statSync).mockReset()
  while (stores.length > 0) {
    try {
      stores.pop()?.close()
    } catch {
      // Already closed earlier in the test to simulate restart.
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

function seedCourseAndMaterial(
  store: StudyNextStore,
  courseExtId: string,
  materialExtId: string,
  name: string
): { courseId: string; materialId: string } {
  const { course } = store.upsertProviderCourse({
    externalId: courseExtId,
    name: `课程 ${courseExtId}`,
    teacher: '张老师',
    sourceUrl: `https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=${courseExtId}&clazzid=1&cpi=1`,
    clazzId: '1'
  })
  store.replaceProviderMaterials(course.id, [
    {
      externalId: materialExtId,
      name,
      kind: 'file',
      fileType: 'pdf',
      size: '1 MB',
      sourceUrl: `https://p.ananas.chaoxing.com/star3/origin/${materialExtId}.pdf`
    }
  ])
  const mat = store
    .listMaterials()
    .find((item) => item.courseId === course.id && item.externalId === materialExtId)
  if (!mat) throw new Error('material missing')
  return { courseId: course.id, materialId: mat.id }
}

describe('persistent verified material local files', () => {
  it.each(['EACCES', 'EIO', 'ENOENT'])('classifies %s before pruning a local-file row', (code) => {
    const dir = makeTempDir()
    const store = openStore(join(dir, 'workspace.sqlite'))
    const { courseId, materialId } = seedCourseAndMaterial(
      store,
      '501:1',
      'material:5011',
      'test.pdf'
    )
    const row = {
      courseId,
      materialId,
      downloadId: 'matching-download',
      filename: 'test.pdf',
      savePath: join(dir, 'test.pdf'),
      fileSize: 42,
      downloadedAt: '2026-11-20T10:00:00.000Z'
    }
    vi.mocked(statSync).mockImplementation(() => {
      throw Object.assign(new Error(code), { code })
    })
    expect(classifyLocalFileIntegrity(row.savePath, row.fileSize)).toBe(
      code === 'ENOENT' ? 'missing' : 'unavailable'
    )
    store.upsertMaterialLocalFile(row)
    expect(resolveVerifiedMaterialLocalFiles(store, dir)).toEqual([])
    expect(store.getMaterialLocalFile(materialId)).toEqual(code === 'ENOENT' ? null : row)
    store.upsertMaterialLocalFile(row)
    expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)).toBeNull()
    expect(store.getMaterialLocalFile(materialId)).toEqual(code === 'ENOENT' ? null : row)
    if (code !== 'ENOENT') {
      expect(
        invalidateMissingDownloadLocalFile(
          store,
          dir,
          { id: 'matching-download', materialId },
          row.savePath
        )
      ).toBe(false)
      expect(store.getMaterialLocalFile(materialId)).toEqual(row)
    }
  })

  it.each([0, 321])(
    'verifies actual zero-byte files against the expected size (%s bytes)',
    (size) => {
      const dir = makeTempDir()
      const dbPath = join(dir, 'workspace.sqlite')
      const store = openStore(dbPath)
      const { materialId } = seedCourseAndMaterial(store, '504:1', 'material:5041', 'test.pdf')
      const savePath = join(dir, 'test.pdf')
      const download = {
        id: 'downloaded-file',
        materialId,
        savePath,
        filename: 'test.pdf',
        state: 'completed' as const,
        receivedBytes: size,
        totalBytes: size,
        url: 'https://mooc1.chaoxing.com/test.pdf',
        startedAt: '2026-11-20T10:00:00.000Z',
        completedAt: '2026-11-20T10:00:01.000Z'
      }
      writeFileSync(savePath, Buffer.alloc(size))
      store.upsertDownload(download)
      expect(recordCompletedMaterialLocalFile(store, download)?.fileSize).toBe(size)
      expect(classifyLocalFileIntegrity(savePath, size)).toBe('verified_original')
      writeFileSync(savePath, Buffer.alloc(size + 1))
      expect(classifyLocalFileIntegrity(savePath, size)).toBe('modified_local')
      expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)?.fileSize).toBe(size + 1)
      writeFileSync(savePath, '')
      expect(classifyLocalFileIntegrity(savePath, size)).toBe(
        size > 0 ? 'truncated' : 'verified_original'
      )
      const localFiles = resolveVerifiedMaterialLocalFiles(store, dir)
      const plan = planBatchMaterialDownload({
        materials: store.listMaterials(),
        localFiles,
        activeDownloads: store.listDownloads(),
        request: {}
      })
      if (size > 0) {
        expect(localFiles).toEqual([])
        expect(plan.targets.map((target) => target.id)).toEqual([materialId])
        expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)).toBeNull()
        expect(
          resolveVerifiedMaterialLocalFile(openStore(dbPath, true), dir, materialId)
        ).toBeNull()
        store.deleteMaterialLocalFile(materialId)
        // Both legacy recovery and newly completed download recording must reject it too.
        expect(resolveVerifiedMaterialLocalFiles(store, dir)).toEqual([])
        expect(recordCompletedMaterialLocalFile(store, download)).toBeNull()
      } else {
        expect(localFiles[0]?.fileSize).toBe(0)
        expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)?.fileSize).toBe(0)
        expect(plan.targets).toEqual([])
      }
    }
  )

  it('recovers only the requested material without scanning or mutating unrelated rows', () => {
    const dir = makeTempDir()
    const store = openStore(join(dir, 'workspace.sqlite'))
    const { materialId } = seedCourseAndMaterial(store, '502:1', 'material:5021', 'test.pdf')
    const other = seedCourseAndMaterial(store, '503:1', 'material:5031', 'other.pdf')
    const savePath = join(dir, 'test.pdf')
    writeFileSync(savePath, 'fixture')
    store.upsertDownload({
      id: 'requested',
      materialId,
      filename: 'test.pdf',
      savePath,
      state: 'completed',
      url: 'https://mooc1.chaoxing.com/test.pdf',
      receivedBytes: 7,
      totalBytes: 7,
      startedAt: '2026-11-20T10:00:00.000Z',
      completedAt: '2026-11-20T10:00:01.000Z'
    })
    store.upsertMaterialLocalFile({
      ...other,
      downloadId: null,
      filename: 'other.pdf',
      savePath: join(dir, 'other.pdf'),
      fileSize: 10,
      downloadedAt: '2026-11-20T10:00:00.000Z'
    })
    const wholeCollection = [
      vi.spyOn(store, 'listMaterials'),
      vi.spyOn(store, 'listMaterialLocalFiles'),
      vi.spyOn(store, 'listCompletedMaterialDownloads')
    ]
    const histories = vi.spyOn(store, 'listCompletedMaterialDownloadsForMaterial')
    const localFiles = vi.spyOn(store, 'getMaterialLocalFile')
    expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)).toMatchObject({
      materialId,
      savePath
    })
    expect(histories).toHaveBeenCalledExactlyOnceWith(materialId)
    expect(localFiles).toHaveBeenCalledExactlyOnceWith(materialId)
    for (const query of wholeCollection) expect(query).not.toHaveBeenCalled()
    expect(store.getMaterialLocalFile(other.materialId)).not.toBeNull()
  })

  it('survives queue clearing without deleting user files and drops missing files after manual deletion', () => {
    const dir = makeTempDir()
    const dbPath = join(dir, 'workspace.sqlite')
    const store = openStore(dbPath)
    const { materialId } = seedCourseAndMaterial(store, '100:1', 'material:1001', '第一章.pdf')

    const filePath = join(dir, '第一章.pdf')
    writeFileSync(filePath, '%PDF-1.4 chapter 1')

    const completedDownload = {
      id: 'dl-1',
      filename: '第一章.pdf',
      url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=1001',
      state: 'completed' as const,
      receivedBytes: 18,
      totalBytes: 18,
      startedAt: '2026-11-20T10:00:00.000Z',
      completedAt: '2026-11-20T10:00:02.000Z',
      savePath: filePath,
      materialId
    }
    store.upsertDownload(completedDownload)
    const saved = recordCompletedMaterialLocalFile(store, completedDownload)
    expect(saved?.materialId).toBe(materialId)

    // Clear finished downloads from queue: queue becomes empty, user file stays intact, local copy remains verified
    store.deleteFinishedDownloads(['dl-1'])
    expect(store.listDownloads()).toHaveLength(0)
    expect(existsSync(filePath)).toBe(true)

    const afterClear = resolveVerifiedMaterialLocalFiles(store, dir)
    expect(afterClear).toHaveLength(1)
    expect(afterClear[0]?.materialId).toBe(materialId)
    expect(afterClear[0]?.savePath).toBe(filePath)

    // Manually delete file on disk -> no longer recognized as available local file, stale row pruned
    unlinkSync(filePath)
    expect(resolveVerifiedMaterialLocalFiles(store, dir)).toEqual([])
    expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)).toBeNull()
    expect(store.listMaterialLocalFiles()).toEqual([])
  })

  it('recovers completed downloads beyond the 100-row queue cap across restarts and enforces workspace isolation', () => {
    const dir = makeTempDir()
    const dbPathA = join(dir, 'account-a.sqlite')
    const dbPathB = join(dir, 'account-b.sqlite')

    const storeA = openStore(dbPathA)
    const { materialId: matA } = seedCourseAndMaterial(
      storeA,
      '200:1',
      'material:2001',
      '历史讲义.pdf'
    )
    const fileA = join(dir, '历史讲义.pdf')
    writeFileSync(fileA, '%PDF-1.4 legacy copy')

    // Seed old completed download ONLY in `downloads` (simulating pre-N-006-R legacy data) + 110 newer downloads
    storeA.upsertDownload({
      id: 'dl-legacy-1',
      filename: '历史讲义.pdf',
      url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=2001',
      state: 'completed',
      receivedBytes: 20,
      totalBytes: 20,
      startedAt: '2026-01-01T00:00:00.000Z',
      completedAt: '2026-01-01T00:00:05.000Z',
      savePath: fileA,
      materialId: matA
    })
    for (let i = 0; i < 110; i += 1) {
      const ts = new Date(Date.parse('2026-02-01T00:00:00.000Z') + i * 60_000).toISOString()
      storeA.upsertDownload({
        id: `dl-filler-${i}`,
        filename: `other-${i}.pdf`,
        url: `https://mooc1.chaoxing.com/other/${i}`,
        state: 'interrupted',
        receivedBytes: 0,
        totalBytes: 0,
        startedAt: ts,
        completedAt: ts
      })
    }
    storeA.close()

    // Reopen storeA (restart): queue(100) no longer contains dl-legacy-1, yet local-file resolver recovers it!
    const reopenedA = openStore(dbPathA)
    expect(reopenedA.listDownloads(100).some((item) => item.id === 'dl-legacy-1')).toBe(false)

    const verifiedA = resolveVerifiedMaterialLocalFiles(reopenedA, dir)
    expect(verifiedA).toHaveLength(1)
    expect(verifiedA[0]?.materialId).toBe(matA)
    expect(verifiedA[0]?.savePath).toBe(fileA)
    // Backfilled into independent table so even clearing all downloads keeps it
    expect(reopenedA.listMaterialLocalFiles()).toHaveLength(1)

    // Read-only reopen also works cleanly without throwing
    const readOnlyA = openStore(dbPathA, true)
    expect(resolveVerifiedMaterialLocalFiles(readOnlyA, dir)).toHaveLength(1)

    // Separate account workspace B never sees account A's local file
    const storeB = openStore(dbPathB)
    seedCourseAndMaterial(storeB, '200:1', 'material:2001', '历史讲义.pdf')
    expect(resolveVerifiedMaterialLocalFiles(storeB, dir)).toEqual([])
  })

  it('invalidates only the matching missing download/path and never wipes a newer valid copy index', () => {
    const dir = makeTempDir()
    const store = openStore(join(dir, 'multi-copy.sqlite'))
    const { materialId } = seedCourseAndMaterial(store, '300:1', 'material:3001', '双副本讲义.pdf')

    const oldPath = join(dir, '双副本讲义.pdf')
    const newPath = join(dir, '双副本讲义 (1).pdf')
    writeFileSync(oldPath, '%PDF-1.4 old')
    writeFileSync(newPath, '%PDF-1.4 new')

    const oldDl = {
      id: 'dl-old',
      filename: '双副本讲义.pdf',
      url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=3001',
      state: 'completed' as const,
      receivedBytes: 12,
      totalBytes: 12,
      startedAt: '2026-11-20T10:00:00.000Z',
      completedAt: '2026-11-20T10:00:01.000Z',
      savePath: oldPath,
      materialId
    }
    const newDl = {
      id: 'dl-new',
      filename: '双副本讲义 (1).pdf',
      url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=3001',
      state: 'completed' as const,
      receivedBytes: 12,
      totalBytes: 12,
      startedAt: '2026-11-21T10:00:00.000Z',
      completedAt: '2026-11-21T10:00:01.000Z',
      savePath: newPath,
      materialId
    }
    store.upsertDownload(oldDl)
    store.upsertDownload(newDl)
    recordCompletedMaterialLocalFile(store, oldDl)
    recordCompletedMaterialLocalFile(store, newDl)

    // Delete old copy only, keeping new copy on disk
    unlinkSync(oldPath)
    const changed = invalidateMissingDownloadLocalFile(store, dir, oldDl, oldPath)
    expect(changed).toBe(false)
    const remaining = resolveVerifiedMaterialLocalFile(store, dir, materialId)
    expect(remaining?.downloadId).toBe('dl-new')
    expect(remaining?.savePath).toBe(newPath)

    // Now delete the active new copy -> invalidating dl-new clears the stale index cleanly
    unlinkSync(newPath)
    const changedAfterNewMissing = invalidateMissingDownloadLocalFile(store, dir, newDl, newPath)
    expect(changedAfterNewMissing).toBe(true)
    expect(resolveVerifiedMaterialLocalFile(store, dir, materialId)).toBeNull()
  })
})
