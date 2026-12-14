import type { z } from 'zod'
import type { DownloadOutcome } from '../../main/agent-bridge/types'
import { sanitizeMaterialText } from '@shared/agent-text'
import {
  DOCUMENT_EXTRACTOR_VERSION,
  extractDocumentText,
  type ExtractedDocumentPage
} from '../../main/materials/document-extractor'
import { readVerifiedLocalFileStat } from '../../main/materials/local-files'
import {
  describeMaterialTextCache,
  type MaterialTextCache
} from '../../main/storage/domain/material-text'
import { materialLocalFile } from '../records'
import {
  bridgeOffline,
  defineTool,
  reportBridgeFailure,
  resolveTargetCourse,
  unmatched,
  type ToolContext
} from './context'
import { downloadResult, resolveFile } from './materials'
import { contentSchema, materialSearchSchema } from './schemas'

export const materialContentTools = [
  defineTool(
    'studynext_read_material_content',
    'Read bounded pages of text from a material, task attachment, or chapter resource. Optionally download missing files through the desktop app. No OCR.',
    contentSchema,
    readMaterialContent
  ),
  defineTool(
    'studynext_search_material_text',
    'Search the local material text index, optionally indexing up to ten local files through StudyNext.',
    materialSearchSchema,
    searchMaterialContent
  )
]

function cacheMatchesFile(cache: MaterialTextCache, savePath: string): boolean {
  if (cache.extractorVersion !== DOCUMENT_EXTRACTOR_VERSION || cache.filePath !== savePath)
    return false
  const stat = readVerifiedLocalFileStat(savePath)
  return stat !== null && stat.size === cache.fileSize && stat.mtimeMs === cache.fileMtimeMs
}

function sliceSafe(text: string, maxChars: number): string {
  const last = text.charCodeAt(maxChars - 1)
  return text.slice(
    0,
    maxChars < text.length && last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars
  )
}

function limitContent(
  pages: ExtractedDocumentPage[],
  pageStart: number,
  pageEnd: number,
  pageCount: number,
  maxChars: number,
  charOffset: number
) {
  let chars = 0
  let truncated = false
  let nextPage = pageEnd + 1
  let nextCharOffset = 0
  const limited: ExtractedDocumentPage[] = []
  for (const page of pages) {
    const offset = page.pageNumber === pageStart ? charOffset : 0
    const text = sanitizeMaterialText(page.text).slice(offset)
    const remaining = maxChars - chars
    if (text.length <= remaining) {
      chars += text.length
      limited.push({ ...page, text })
      continue
    }
    truncated = true
    nextPage = page.pageNumber
    // Start later pages on the next request rather than partially returning them here.
    if (limited.length === 0) {
      const slice = sliceSafe(text, remaining)
      limited.push({ pageNumber: page.pageNumber, text: slice })
      nextCharOffset = offset + slice.length
    }
    break
  }
  return {
    pages: limited,
    truncated,
    hasMore: nextPage <= pageCount,
    nextPageStart: nextPage <= pageCount ? nextPage : null,
    nextCharOffset: nextPage <= pageCount ? nextCharOffset : null
  }
}

async function readMaterialContent(args: z.infer<typeof contentSchema>, context: ToolContext) {
  const resolved = resolveFile(args, context.snapshot())
  if (!resolved.found) {
    const { found: _found, ...failure } = resolved
    return failure
  }
  const { target, materialId } = resolved
  let savePath = resolved.local?.savePath
  if (!savePath && args.downloadIfMissing) {
    const result = await context.live<DownloadOutcome>((client) =>
      resolved.download(client, 45_000)
    )
    const downloaded = downloadResult(context, result)
    if (
      'savePath' in downloaded &&
      downloaded.savePath &&
      (downloaded.status === 'already_local' || downloaded.status === 'completed')
    ) {
      savePath = downloaded.savePath
    } else {
      return {
        ...target,
        status: 'not_downloaded',
        download: downloaded,
        message: '请等待下载完成后重试。'
      }
    }
  }
  if (!savePath)
    return {
      ...target,
      status: 'not_downloaded',
      message: '请先下载文件，或设置 downloadIfMissing 后重试。'
    }
  const { pageStart, maxChars, charOffset } = args
  const requestedEnd = args.pageEnd ?? pageStart + 9
  const pageEnd = Math.min(requestedEnd, pageStart + 19, Number.MAX_SAFE_INTEGER)
  const resultFor = (
    format: string,
    pageCount: number,
    totalChars: number,
    pages: ExtractedDocumentPage[],
    cached: boolean
  ) => {
    const limited = limitContent(pages, pageStart, pageEnd, pageCount, maxChars, charOffset)
    return {
      ...target,
      status: 'ok',
      format,
      pageCount,
      totalChars,
      cached,
      pageStart,
      ...limited,
      truncated: limited.truncated || (requestedEnd > pageEnd && limited.hasMore)
    }
  }
  if (materialId) {
    const readCache = () => context.materialText(materialId, pageStart, pageEnd)
    const fromCache = (extractedAt?: string | null) => {
      const result = readCache()
      if (!result || !cacheMatchesFile(result.cache, savePath)) return null
      if (extractedAt !== undefined && extractedAt !== result.cache.extractedAt) return null
      const { status, format, pageCount, totalChars } = result.cache
      if (status !== 'ok') return { ...target, ...describeMaterialTextCache(result.cache) }
      if (!format) return null
      return resultFor(format, pageCount, totalChars, result.pages, true)
    }
    const cached = args.force ? null : fromCache()
    if (cached) return cached
    const live = await context.live((client) => client.extractMaterial(materialId, args.force))
    if (live.ok) {
      if (live.data.status !== 'ok') return { ...target, ...live.data }
      // The read-only bridge can extract without updating an existing cache.
      const indexed = fromCache(args.force ? live.data.extractedAt : undefined)
      if (indexed) return indexed
    } else if (!bridgeOffline(live)) {
      reportBridgeFailure(context, live)
    }
  }
  const extracted = await extractDocumentText(savePath, { filenameHint: target.filename })
  if (extracted.status !== 'ok') return { ...target, ...extracted, cached: false }
  return resultFor(
    extracted.format,
    extracted.pageCount,
    extracted.pages.reduce((sum, page) => sum + sanitizeMaterialText(page.text).length, 0),
    extracted.pages.slice(pageStart - 1, pageEnd),
    false
  )
}

async function searchMaterialContent(
  args: z.infer<typeof materialSearchSchema>,
  context: ToolContext
) {
  const data = context.snapshot()
  const course = resolveTargetCourse(data, args.courseId, args.courseQuery)
  if (course.error) return course.error
  const materials = data.materials.filter(
    (item) =>
      item.kind !== 'folder' &&
      (!course.id || item.courseId === course.id) &&
      (!args.materialId || item.id === args.materialId)
  )
  if (args.materialId && materials.length === 0) return { status: 'not_found', ...unmatched([]) }
  const local = materials.flatMap((material) => {
    const file = materialLocalFile(data, material)
    return file ? [{ id: material.id, path: file.savePath }] : []
  })
  const partition = () => {
    const caches = new Map(context.materialTextCaches().map((cache) => [cache.materialId, cache]))
    const indexed: string[] = []
    const unindexed: string[] = []
    for (const { id, path } of local) {
      const cache = caches.get(id)
      if (!cache || !cacheMatchesFile(cache, path)) unindexed.push(id)
      else if (cache.status === 'ok') indexed.push(id)
    }
    return { indexed, unindexed }
  }
  let coverage = partition()
  if (args.indexMissing && coverage.unindexed.length) {
    for (const materialId of coverage.unindexed.slice(0, 10)) {
      const result = await context.live((client) => client.extractMaterial(materialId))
      if (!result.ok) {
        reportBridgeFailure(context, result)
        if (bridgeOffline(result) || result.errorCode === 'BRIDGE_WORKSPACE_MISMATCH') break
      }
    }
    coverage = partition()
  }
  const hits = context.searchMaterialText({
    query: args.query,
    materialIds: coverage.indexed,
    limit: args.limit
  })
  return {
    query: args.query,
    indexedMaterialsCount: coverage.indexed.length,
    unindexedLocalMaterialsCount: coverage.unindexed.length,
    hits
  }
}
