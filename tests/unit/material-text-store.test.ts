import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import { migrateSchema } from '../../src/main/storage/migrations'
import {
  getMaterialTextCache,
  type MaterialTextCacheInput
} from '../../src/main/storage/domain/material-text'
import { DOCUMENT_EXTRACTOR_VERSION } from '../../src/main/materials/document-extractor'

describe('material text repository', () => {
  let store: StudyNextStore
  let courseId: string
  let materialId: string
  function cache(...text: string[]): Extract<MaterialTextCacheInput, { status: 'ok' }> {
    return {
      materialId,
      format: 'text',
      filePath: 'notes.txt',
      fileSize: 23,
      fileMtimeMs: 123.456,
      status: 'ok',
      extractedAt: '2026-12-10T00:00:00.000Z',
      pages: text.map((page, index) => ({ pageNumber: index + 1, text: page }))
    }
  }
  beforeEach(() => {
    store = new StudyNextStore(':memory:')
    courseId = store.upsertProviderCourse({
      externalId: '1:2',
      name: '算法',
      teacher: '',
      sourceUrl: null
    }).course.id
    store.replaceProviderMaterials(courseId, [
      { externalId: 'material', name: 'notes.txt', kind: 'file' }
    ])
    materialId = store.listMaterials().find((item) => item.courseId === courseId)!.id
  })
  afterEach(() => {
    store.close()
  })

  it('lists cache metadata and selected pages and searches literal phrases and short Chinese queries', () => {
    const entry = cache('算法数据与 I said "hello".', '第 2 页')
    store.upsertMaterialTextCache(entry)
    expect(store.getMaterialTextCache(materialId)).toMatchObject({
      fileMtimeMs: 123.456,
      pageCount: 2
    })
    expect(store.listIndexedMaterialIds()).toEqual([materialId])
    expect(store.getMaterialTextPages(materialId, 2, 20)).toEqual([entry.pages[1]])
    expect(store.searchMaterialText({ query: ' said "HELLO" ', courseId, limit: 2 })).toMatchObject(
      [{ materialId, courseId, pageNumber: 1, snippet: expect.stringContaining('hello') }]
    )
    expect(store.searchMaterialText({ query: '算法', materialId, limit: 1 })).toMatchObject([
      { materialId, pageNumber: 1, snippet: expect.stringContaining('算法') }
    ])
    expect(store.searchMaterialText({ query: '算法数据', courseId: 'another', limit: 3 })).toEqual(
      []
    )
    expect(store.searchMaterialText({ query: '算法数据', materialIds: [], limit: 3 })).toEqual([])
  })

  it('redacts credentials before storing text and rejects legacy raw secret matches', () => {
    const original = [
      'Public lesson',
      'Authorization: Bearer LEGACYHEADERSECRET',
      'Bearer SuPeRfAkEbEaReRtOkEnVVV89',
      'Bearer short-FiXtUrE',
      'eyJfakeheader.fakePayload.zz',
      'https://example.test/lesson?ticket=QUERY_SECRET',
      'password="薪密 fixture password"'
    ].join('\n')
    store.upsertMaterialTextCache(cache(original))
    const queries = [
      'LEGACYHEADERSECRET',
      'VV',
      'short-FiXtUrE',
      'fakePayload',
      'QUERY_SECRET',
      '薪密'
    ]
    for (const table of ['material_text_pages', 'material_text_fts']) {
      const text = String(store.db.prepare(`SELECT text FROM ${table}`).get()?.text)
      expect(text).toContain('Public lesson')
      for (const query of queries) expect(text).not.toContain(query)
      // Simulate an index created by the older version.
      store.db
        .prepare(`UPDATE ${table} SET text = ? WHERE material_id = ?`)
        .run(original, materialId)
    }
    for (const query of queries) expect(store.searchMaterialText({ query, limit: 5 })).toEqual([])
    expect(store.searchMaterialText({ query: 'lesson', limit: 5 })).toMatchObject([
      { materialId, snippet: expect.stringContaining('Public lesson') }
    ])
  })

  it('defaults to the current extractor version, updates it, and reads pre-version caches', () => {
    const entry = cache('Public lesson')
    store.upsertMaterialTextCache({ ...entry, extractorVersion: 1 })
    expect(store.getMaterialTextCache(materialId)?.extractorVersion).toBe(1)

    store.upsertMaterialTextCache(entry)
    expect(store.getMaterialTextCache(materialId)?.extractorVersion).toBe(
      DOCUMENT_EXTRACTOR_VERSION
    )

    store.db.exec('ALTER TABLE material_text_cache DROP COLUMN extractor_version')
    expect(getMaterialTextCache(store.db, true, materialId)?.extractorVersion).toBe(1)
    store.upsertMaterialTextCache(entry)
    expect(getMaterialTextCache(store.db, true, materialId)?.extractorVersion).toBe(1)
  })

  it('migrates old entries to ok and stores terminal attempts without stale text', () => {
    const entry = cache('old searchable words')
    store.upsertMaterialTextCache(entry)
    store.db.exec('ALTER TABLE material_text_cache DROP COLUMN status')
    migrateSchema(store.db)
    migrateSchema(store.db)
    expect(store.getMaterialTextCache(materialId)).toMatchObject({ status: 'ok', pageCount: 1 })
    const { pages: _pages, ...metadata } = entry
    store.upsertMaterialTextCache({ ...metadata, status: 'unsupported_format', format: null })
    expect(store.getMaterialTextCache(materialId)).toMatchObject({
      status: 'unsupported_format',
      format: null,
      fileSize: entry.fileSize,
      fileMtimeMs: entry.fileMtimeMs,
      pageCount: 0,
      totalChars: 0
    })
    expect(store.getMaterialTextPages(materialId, 1, 5)).toEqual([])
    expect(store.listIndexedMaterialIds()).toEqual([])
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM material_text_fts').get()?.n).toBe(0)
    store.upsertMaterialTextCache(entry)
    expect(store.listIndexedMaterialIds()).toEqual([materialId])
  })

  it('replaces or rolls back all rows atomically and cascades index cleanup', () => {
    store.upsertMaterialTextCache(cache('original'))
    const invalid = cache('first', 'duplicate')
    invalid.pages[1]!.pageNumber = 1
    expect(() => store.upsertMaterialTextCache(invalid)).toThrow()
    expect(store.searchMaterialText({ query: 'original', limit: 10 })).toHaveLength(1)
    expect(store.searchMaterialText({ query: 'first', limit: 10 })).toEqual([])
    store.upsertMaterialTextCache(cache('new content'))
    expect(store.searchMaterialText({ query: 'original', limit: 10 })).toEqual([])
    expect(store.searchMaterialText({ query: 'new content', limit: 10 })).toHaveLength(1)
    store.deleteMaterialTextCache(materialId)
    expect(store.getMaterialTextPages(materialId, 1, 2)).toEqual([])
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM material_text_fts').get()?.n).toBe(0)
    store.upsertMaterialTextCache(cache('again'))
    store.db.prepare('DELETE FROM materials WHERE id = ?').run(materialId)
    expect(store.getMaterialTextCache(materialId)).toBeNull()
    expect(store.db.prepare('SELECT COUNT(*) AS n FROM material_text_fts').get()?.n).toBe(0)
  })
})
