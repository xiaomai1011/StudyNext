import { describe, expect, it } from 'vitest'
import type { Material, MaterialLocalFile, PortalDownload } from '../../src/shared/types'
import {
  planBatchMaterialDownload,
  runBatchMaterialDownloads,
  type BatchMaterialDownloadPlan,
  type BatchMaterialDownloadRequest
} from '../../src/main/materials/batch-download'

function material(overrides: Partial<Material> & Pick<Material, 'id' | 'name'>): Material {
  return {
    courseId: 'course-a',
    externalId: `material:${overrides.id}`,
    kind: 'file',
    fileType: 'pdf',
    size: '1 MB',
    url: null,
    sourceUrl: 'https://p.ananas.chaoxing.com/star3/origin/file.pdf',
    folderPath: null,
    source: 'chaoxing',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function download(overrides: Partial<PortalDownload> & Pick<PortalDownload, 'id'>): PortalDownload {
  return {
    filename: 'file.pdf',
    url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=1',
    state: 'progressing',
    receivedBytes: 0,
    totalBytes: 100,
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    materialId: null,
    ...overrides
  }
}

function localFile(materialId: string, courseId = 'course-a'): MaterialLocalFile {
  return {
    materialId,
    courseId,
    downloadId: `dl-${materialId}`,
    filename: `${materialId}.pdf`,
    savePath: `/downloads/${materialId}.pdf`,
    fileSize: 1024,
    downloadedAt: '2026-01-01T00:00:00.000Z'
  }
}

function plan(
  materials: readonly Material[],
  request: BatchMaterialDownloadRequest,
  options: {
    localFiles?: readonly MaterialLocalFile[]
    activeDownloads?: readonly PortalDownload[]
    maxItems?: number
  } = {}
): BatchMaterialDownloadPlan {
  return planBatchMaterialDownload({
    materials,
    localFiles: options.localFiles ?? [],
    activeDownloads: options.activeDownloads ?? [],
    request,
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems })
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function makeMaterials(count: number): Material[] {
  return Array.from({ length: count }, (_, index) =>
    material({ id: `m${index + 1}`, name: `资料${index + 1}.pdf` })
  )
}

describe('批量资料下载计划器', () => {
  it('计划普通文件与学习通可下载链接，跳过文件夹和网页外链', () => {
    const materials = [
      material({ id: 'm-file', name: '讲义.pdf' }),
      material({
        id: 'm-folder',
        name: '课件',
        kind: 'folder',
        fileType: 'afolder',
        url: null,
        sourceUrl: null
      }),
      material({ id: 'm-web', name: '课程网页', kind: 'link', url: 'https://example.com/page' }),
      material({
        id: 'm-cdn',
        name: '资料.pdf',
        kind: 'link',
        url: 'https://p.ananas.chaoxing.com/star3/origin/abc.pdf'
      }),
      material({
        id: 'm-endpoint',
        name: '下载端点',
        kind: 'link',
        url: 'https://mooc1.chaoxing.com/coursedata/downloadData?dataId=1'
      }),
      material({
        id: 'm-page',
        name: '学习通页面',
        kind: 'link',
        url: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1'
      })
    ]

    const result = plan(materials, {})

    expect(result.targets.map((item) => item.id)).toEqual(['m-file', 'm-cdn', 'm-endpoint'])
    expect(result.skipped).toEqual([
      { materialId: 'm-folder', name: '课件', reason: 'folder' },
      { materialId: 'm-web', name: '课程网页', reason: 'external_link' },
      { materialId: 'm-page', name: '学习通页面', reason: 'external_link' }
    ])
  })

  it('跳过磁盘已验证的本地副本与进行中的下载，但重新计划失败/已完成记录', () => {
    const materials = [
      material({ id: 'm-local', name: '已有.pdf' }),
      material({ id: 'm-busy', name: '下载中.pdf' }),
      material({ id: 'm-failed', name: '失败.pdf' }),
      material({ id: 'm-done', name: '已完成.pdf' })
    ]

    const result = plan(
      materials,
      {},
      {
        localFiles: [localFile('m-local')],
        activeDownloads: [
          download({ id: 'dl-busy', materialId: 'm-busy', state: 'progressing' }),
          download({ id: 'dl-failed', materialId: 'm-failed', state: 'interrupted' }),
          download({
            id: 'dl-done',
            materialId: 'm-done',
            state: 'completed',
            completedAt: '2026-01-02T00:00:00.000Z'
          })
        ]
      }
    )

    expect(result.targets.map((item) => item.id)).toEqual(['m-failed', 'm-done'])
    expect(result.skipped).toEqual([
      { materialId: 'm-local', name: '已有.pdf', reason: 'already_local' },
      { materialId: 'm-busy', name: '下载中.pdf', reason: 'in_progress' }
    ])
  })

  it('按 material.id 与 courseId:externalId 去重', () => {
    const materials = [
      material({ id: 'm1', name: '第一章.pdf', externalId: 'material:1001' }),
      material({ id: 'm1', name: '第一章副本.pdf', externalId: 'material:1002' }),
      material({ id: 'm2', name: '第一章重复.pdf', externalId: 'material:1001' }),
      material({
        id: 'm3',
        name: '第一章.pdf',
        externalId: 'material:1001',
        courseId: 'course-b'
      })
    ]

    const result = plan(materials, {})

    expect(result.targets.map((item) => item.id)).toEqual(['m1', 'm3'])
    expect(result.skipped).toEqual([
      { materialId: 'm1', name: '第一章副本.pdf', reason: 'duplicate' },
      { materialId: 'm2', name: '第一章重复.pdf', reason: 'duplicate' }
    ])
  })

  it('按目录路径过滤，支持精确匹配与包含子目录，并归一化斜杠/空格', () => {
    const materials = [
      material({ id: 'root', name: '根目录.pdf', folderPath: null }),
      material({ id: 'chapter', name: '第一章.pdf', folderPath: '课件 / 第一章' }),
      material({ id: 'nested', name: '第一节.pdf', folderPath: '课件 / 第一章 / 第一节' }),
      material({ id: 'second', name: '第二章.pdf', folderPath: '课件 / 第二章' }),
      material({ id: 'other', name: '其他.pdf', folderPath: '其他' })
    ]

    const exact = plan(materials, { folderPath: ' / 课件/第一章/ ', includeSubfolders: false })
    expect(exact.targets.map((item) => item.id)).toEqual(['chapter'])
    expect(exact.skipped).toEqual([])

    const withChildren = plan(materials, { folderPath: '课件/第一章' })
    expect(withChildren.targets.map((item) => item.id)).toEqual(['chapter', 'nested'])

    const rootOnly = plan(materials, { folderPath: '   ' })
    expect(rootOnly.targets).toHaveLength(5)
  })

  it('按课程过滤，并把显式请求但越界的资料标记为 out_of_scope', () => {
    const materials = [
      material({ id: 'a1', name: 'A1.pdf', courseId: 'course-a', folderPath: '课件' }),
      material({ id: 'b1', name: 'B1.pdf', courseId: 'course-b', folderPath: '课件' }),
      material({ id: 'a2', name: 'A2.pdf', courseId: 'course-a', folderPath: '其他' }),
      material({ id: 'a3', name: 'A3.pdf', courseId: 'course-a', folderPath: '其他' })
    ]

    const result = plan(materials, {
      courseId: ' course-a ',
      folderPath: '/课件/',
      materialIds: ['a1', 'b1', 'a2']
    })

    expect(result.targets.map((item) => item.id)).toEqual(['a1'])
    // a3 未被显式请求：只是不参与计划，不会被伪装成 out_of_scope
    expect(result.skipped).toEqual([
      { materialId: 'b1', name: 'B1.pdf', reason: 'out_of_scope' },
      { materialId: 'a2', name: 'A2.pdf', reason: 'out_of_scope' }
    ])

    const courseOnly = plan(materials, { courseId: 'course-b' })
    expect(courseOnly.targets.map((item) => item.id)).toEqual(['b1'])
  })

  it('目标数量受 maxItems 限制（默认 50），超出的合格资料不会被错误归类', () => {
    const capped = plan(makeMaterials(5), {}, { maxItems: 2 })
    expect(capped.targets.map((item) => item.id)).toEqual(['m1', 'm2'])
    expect(capped.skipped).toEqual([])

    const defaultCap = plan(makeMaterials(55), {})
    expect(defaultCap.targets).toHaveLength(50)
    expect(defaultCap.skipped).toEqual([])
  })
})

describe('批量资料下载执行器', () => {
  it('默认并发为 2，启动全部目标并保持计划顺序', async () => {
    const materials = makeMaterials(6)
    const batch = plan(materials, {})
    let active = 0
    let maxActive = 0

    const result = await runBatchMaterialDownloads(batch, async (item) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await delay(5)
      active -= 1
      return download({ id: `dl-${item.id}`, materialId: item.id, filename: item.name })
    })

    expect(maxActive).toBe(2)
    expect(result.started).toEqual([
      { materialId: 'm1', downloadId: 'dl-m1', filename: '资料1.pdf' },
      { materialId: 'm2', downloadId: 'dl-m2', filename: '资料2.pdf' },
      { materialId: 'm3', downloadId: 'dl-m3', filename: '资料3.pdf' },
      { materialId: 'm4', downloadId: 'dl-m4', filename: '资料4.pdf' },
      { materialId: 'm5', downloadId: 'dl-m5', filename: '资料5.pdf' },
      { materialId: 'm6', downloadId: 'dl-m6', filename: '资料6.pdf' }
    ])
    expect(result.skipped).toEqual([])
    expect(result.failed).toEqual([])
  })

  it('并发参数被夹在 1..3', async () => {
    const materials = makeMaterials(5)

    const runWith = async (concurrency: number): Promise<number> => {
      let active = 0
      let maxActive = 0
      await runBatchMaterialDownloads(
        plan(materials, {}),
        async (item) => {
          active += 1
          maxActive = Math.max(maxActive, active)
          await delay(2)
          active -= 1
          return download({ id: `dl-${item.id}`, materialId: item.id })
        },
        { concurrency }
      )
      return maxActive
    }

    expect(await runWith(9)).toBe(3)
    expect(await runWith(0)).toBe(1)
    expect(await runWith(Number.NaN)).toBe(2)
  })

  it('完成顺序不同也按计划顺序返回 started', async () => {
    const materials = makeMaterials(3)
    const result = await runBatchMaterialDownloads(
      plan(materials, {}),
      async (item) => {
        const index = Number(item.id.slice(1))
        await delay(20 - index * 5)
        return download({ id: `dl-${item.id}`, materialId: item.id })
      },
      { concurrency: 3 }
    )

    expect(result.started.map((item) => item.materialId)).toEqual(['m1', 'm2', 'm3'])
  })

  it('单个资料失败被隔离，其余资料继续下载，skipped 原样返回', async () => {
    const materials = [
      material({ id: 'm0', name: '课件', kind: 'folder', fileType: 'afolder' }),
      ...makeMaterials(4)
    ]
    const batch = plan(materials, {})
    const attempted: string[] = []

    const result = await runBatchMaterialDownloads(
      batch,
      async (item) => {
        attempted.push(item.id)
        if (item.id === 'm2') throw new Error('网络错误')
        if (item.id === 'm4') throw 'boom'
        return download({ id: `dl-${item.id}`, materialId: item.id, filename: item.name })
      },
      { concurrency: 2 }
    )

    expect(attempted.sort()).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(result.started.map((item) => item.materialId)).toEqual(['m1', 'm3'])
    expect(result.failed).toEqual([
      { materialId: 'm2', name: '资料2.pdf', error: '网络错误' },
      { materialId: 'm4', name: '资料4.pdf', error: '发生未知错误' }
    ])
    expect(result.skipped).toEqual([{ materialId: 'm0', name: '课件', reason: 'folder' }])
  })

  it('signal 已取消时不启动任何下载', async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0

    const result = await runBatchMaterialDownloads(
      plan(makeMaterials(3), {}),
      async (item) => {
        calls += 1
        return download({ id: `dl-${item.id}`, materialId: item.id })
      },
      { signal: controller.signal }
    )

    expect(calls).toBe(0)
    expect(result.started).toEqual([])
    expect(result.failed).toEqual([])
    expect(result.skipped).toEqual([])
  })

  it('运行中取消后不再启动新目标，但保留在途下载结果', async () => {
    const controller = new AbortController()
    const calls: string[] = []

    const result = await runBatchMaterialDownloads(
      plan(makeMaterials(3), {}),
      async (item) => {
        calls.push(item.id)
        controller.abort()
        await delay(1)
        return download({ id: `dl-${item.id}`, materialId: item.id, filename: item.name })
      },
      { concurrency: 2, signal: controller.signal }
    )

    expect(calls).toEqual(['m1'])
    expect(result.started).toEqual([
      { materialId: 'm1', downloadId: 'dl-m1', filename: '资料1.pdf' }
    ])
    expect(result.failed).toEqual([])
  })
})
