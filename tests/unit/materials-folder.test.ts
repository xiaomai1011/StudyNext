import { describe, expect, it } from 'vitest'
import type { Material } from '../../src/shared/types'
import {
  filterMaterialsInFolder,
  getMaterialFolderSegments,
  listMaterialFolders,
  normalizeMaterialFolderPath,
  searchMaterialsAcrossFolders,
  type FolderAwareMaterial
} from '../../src/shared/materials'

function material(
  name: string,
  overrides: Partial<FolderAwareMaterial> & Pick<FolderAwareMaterial, 'id'>
): FolderAwareMaterial {
  return {
    courseId: 'course-a',
    externalId: `ext-${overrides.id}`,
    name,
    kind: 'file',
    fileType: 'pdf',
    size: '1MB',
    url: null,
    sourceUrl: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=1',
    source: 'chaoxing',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

const rootFile = material('课程说明.pdf', { id: 'root-file' })
const coursewareFolder = material('课件', {
  id: 'folder-courseware',
  kind: 'folder',
  fileType: 'afolder'
})
const handout = material('第一章讲义.pdf', { id: 'handout', folderPath: '课件' })
const chapterOneFolder = material('第一章', {
  id: 'folder-chapter-1',
  kind: 'folder',
  fileType: 'afolder',
  folderPath: '课件'
})
const lab = material('实验1.doc', { id: 'lab', fileType: 'doc', folderPath: '课件 / 第一章' })
const exercise = material('习题.pdf', { id: 'exercise', folderPath: '课件 / 第二章' })
const externalLink = material('外部链接', {
  id: 'external-link',
  kind: 'link',
  fileType: 'url',
  folderPath: '资料 / 链接'
})

const allMaterials: FolderAwareMaterial[] = [
  rootFile,
  coursewareFolder,
  handout,
  chapterOneFolder,
  lab,
  exercise,
  externalLink
]

describe('normalizeMaterialFolderPath / getMaterialFolderSegments', () => {
  it('统一分隔符、空白和重复斜杠', () => {
    expect(normalizeMaterialFolderPath(null)).toBe('')
    expect(normalizeMaterialFolderPath(undefined)).toBe('')
    expect(normalizeMaterialFolderPath('')).toBe('')
    expect(normalizeMaterialFolderPath('课件/第一章')).toBe('课件 / 第一章')
    expect(normalizeMaterialFolderPath(' 课件 \\\\ 第一章 ')).toBe('课件 / 第一章')
    expect(normalizeMaterialFolderPath('课件//第一章//')).toBe('课件 / 第一章')
    expect(normalizeMaterialFolderPath('课件 / / 第一章')).toBe('课件 / 第一章')
  })

  it('丢弃 . 与 .. 片段，避免路径穿越语义', () => {
    expect(normalizeMaterialFolderPath('A/./B/../C')).toBe('A / B / C')
    expect(normalizeMaterialFolderPath('/')).toBe('')
  })

  it('按层级返回文件夹片段', () => {
    expect(getMaterialFolderSegments({ folderPath: '课件 / 第一章' })).toEqual(['课件', '第一章'])
    expect(getMaterialFolderSegments({ folderPath: '课件/第一章' })).toEqual(['课件', '第一章'])
    expect(getMaterialFolderSegments({ folderPath: null })).toEqual([])
    expect(getMaterialFolderSegments({})).toEqual([])
  })
})

describe('listMaterialFolders', () => {
  it('列出根目录下一级文件夹，并统计直属与整棵子树数量', () => {
    const folders = listMaterialFolders(allMaterials, null)
    expect(folders.map((folder) => folder.path)).toEqual(['课件', '资料'])
    expect(folders[0]).toMatchObject({
      name: '课件',
      depth: 1,
      directItemCount: 1,
      totalItemCount: 3
    })
    expect(folders[1]).toMatchObject({
      name: '资料',
      depth: 1,
      directItemCount: 0,
      totalItemCount: 1
    })
  })

  it('支持子目录、隐式文件夹、空目录与规范化路径', () => {
    const chapterFolders = listMaterialFolders(allMaterials, '课件/')
    // zh-CN 拼音排序下“二(èr)”先于“一(yī)”，这里只断言稳定排序结果。
    expect(chapterFolders.map((folder) => folder.name)).toEqual(['第二章', '第一章'])
    expect(chapterFolders[0]).toMatchObject({
      path: '课件 / 第二章',
      depth: 2,
      directItemCount: 1,
      totalItemCount: 1
    })
    expect(chapterFolders[1]).toMatchObject({
      path: '课件 / 第一章',
      depth: 2,
      directItemCount: 1,
      totalItemCount: 1
    })

    const empty = listMaterialFolders([], '课件')
    expect(empty).toEqual([])
    expect(listMaterialFolders(allMaterials, '不存在的目录')).toEqual([])
    expect(listMaterialFolders(allMaterials, '/')).toEqual(listMaterialFolders(allMaterials, ''))
  })

  it('不会把空目录自身重复列在自己的下一级', () => {
    const emptyFolderOnly = material('空文件夹', {
      id: 'folder-empty',
      kind: 'folder',
      fileType: 'afolder'
    })
    expect(listMaterialFolders([emptyFolderOnly], '')).toHaveLength(1)
    expect(listMaterialFolders([emptyFolderOnly], '空文件夹')).toEqual([])
  })

  it('文件夹项已带自身完整路径时不会重复拼接名称', () => {
    const nested = material('第一章', {
      id: 'folder-nested',
      kind: 'folder',
      fileType: 'afolder',
      folderPath: '课件 / 第一章'
    })
    const folders = listMaterialFolders([nested], '课件')
    expect(folders.map((folder) => folder.path)).toEqual(['课件 / 第一章'])
  })
})

describe('filterMaterialsInFolder', () => {
  it('根目录只返回直属资料与文件夹项', () => {
    const root = filterMaterialsInFolder(allMaterials, '')
    expect(root.map((item) => item.id)).toEqual(['folder-courseware', 'root-file'])
    expect(filterMaterialsInFolder(allMaterials, '/')).toEqual(root)
  })

  it('进入文件夹后只返回直属内容，文件夹优先', () => {
    const chapter = filterMaterialsInFolder(allMaterials, '课件')
    expect(chapter.map((item) => item.id)).toEqual(['folder-chapter-1', 'handout'])
  })

  it('递归搜索只匹配指定文件夹子树内的资料', () => {
    expect(filterMaterialsInFolder(allMaterials, '课件', '实验').map((item) => item.id)).toEqual([
      'lab'
    ])
    expect(filterMaterialsInFolder(allMaterials, '课件', '第二章').map((item) => item.id)).toEqual([
      'exercise'
    ])
    expect(filterMaterialsInFolder(allMaterials, '资料', '第一章')).toEqual([])
    expect(filterMaterialsInFolder(allMaterials, '资料', '链接').map((item) => item.id)).toEqual([
      'external-link'
    ])
  })

  it('按名称、文件类型和完整路径匹配，并忽略大小写', () => {
    const pdfs = filterMaterialsInFolder(allMaterials, '', 'PDF')
    expect(pdfs.map((item) => item.name)).toEqual(['课程说明.pdf', '第一章讲义.pdf', '习题.pdf'])

    const links = filterMaterialsInFolder(allMaterials, '', 'url')
    expect(links.map((item) => item.id)).toEqual(['external-link'])

    const byPath = filterMaterialsInFolder(allMaterials, '', '第二章')
    expect(byPath.map((item) => item.id)).toEqual(['exercise'])
  })

  it('不存在的目录返回空数组，重复 id 只保留一条', () => {
    expect(filterMaterialsInFolder(allMaterials, '不存在')).toEqual([])
    const duplicated = [...allMaterials, rootFile]
    expect(filterMaterialsInFolder(duplicated, '').map((item) => item.id)).toEqual([
      'folder-courseware',
      'root-file'
    ])
  })

  it('兼容没有 folderPath 的旧 Material[] 数据', () => {
    const legacy: Material[] = [rootFile, coursewareFolder]
    expect(filterMaterialsInFolder(legacy, '').map((item) => item.id)).toEqual([
      'folder-courseware',
      'root-file'
    ])
  })
})

describe('searchMaterialsAcrossFolders', () => {
  it('空搜索词返回空数组，避免把全库当作搜索结果', () => {
    expect(searchMaterialsAcrossFolders(allMaterials, '')).toEqual([])
    expect(searchMaterialsAcrossFolders(allMaterials, '   ')).toEqual([])
    expect(searchMaterialsAcrossFolders(allMaterials, null)).toEqual([])
  })

  it('跨文件夹递归搜索名称、类型与路径', () => {
    expect(searchMaterialsAcrossFolders(allMaterials, '讲义').map((item) => item.id)).toEqual([
      'handout'
    ])
    expect(searchMaterialsAcrossFolders(allMaterials, '实验1').map((item) => item.id)).toEqual([
      'lab'
    ])
    expect(
      searchMaterialsAcrossFolders(allMaterials, '资料 / 链接').map((item) => item.id)
    ).toEqual(['external-link'])
    expect(searchMaterialsAcrossFolders(allMaterials, 'afolder').map((item) => item.id)).toEqual([
      'folder-courseware',
      'folder-chapter-1'
    ])
  })

  it('搜索结果按文件夹优先、路径和名称稳定排序', () => {
    const results = searchMaterialsAcrossFolders(allMaterials, 'pdf')
    expect(results.map((item) => item.name)).toEqual(['课程说明.pdf', '第一章讲义.pdf', '习题.pdf'])
  })
})
