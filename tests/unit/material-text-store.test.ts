import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import type { MaterialTextCacheInput } from '../../src/main/storage/domain/material-text'

describe('material text repository', () => {
  let store: StudyNextStore
  let courseId: string
  let materialId: string
  function cache(...text: string[]): MaterialTextCacheInput {
    return {
      materialId,
      format: 'text',
      filePath: 'notes.txt',
      fileSize: 23,
      fileMtimeMs: 123.456,
      pageCount: text.length,
      totalChars: text.reduce((sum, page) => sum + page.length, 0),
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
