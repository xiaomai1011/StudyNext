import type { Material, MaterialLocalFile, PortalDownload } from '@shared/types'
import { normalizePortalTargetUrl } from '@shared/portal-url'
import { errorMessage } from '../lib/errors'

/**
 * 批量下载资料：主进程侧的计划器与有界并发执行器。
 *
 * 与渲染进程的 `@shared/materials#planBatchMaterialDownload` 不同，这里的计划器只依赖
 * 纯数据（资料、磁盘已验证的本地文件、下载队列），因此可以同时被 IPC 层和单元测试复用；
 * 真正的下载动作由调用方通过 `startOne` 注入，避免和 Portal 服务耦合。
 */

export type BatchMaterialDownloadSkipReason =
  | 'folder'
  | 'external_link'
  | 'already_local'
  | 'in_progress'
  | 'duplicate'
  | 'out_of_scope'

import { extname } from 'node:path'

export function matchesMaterialExtension(
  filename: string,
  extensions?: readonly string[]
): boolean {
  if (!extensions?.length) return true
  const extension = extname(filename).toLowerCase().slice(1)
  return extensions.some((value) => value.trim().replace(/^\./, '').toLowerCase() === extension)
}

export interface BatchMaterialDownloadRequest {
  /** 只处理该课程；留空/null 表示不按课程过滤。 */
  courseId?: string | null
  /** 只处理该文件夹（默认含子目录）；留空/null 表示不按目录过滤。 */
  folderPath?: string | null
  /** 显式指定的资料 ID；非空时只处理这些资料。 */
  materialIds?: string[]
  /** 默认 true：`folderPath` 命中该目录及其所有子目录。 */
  includeSubfolders?: boolean
}

export interface BatchMaterialDownloadSkippedItem {
  materialId: string
  name: string
  reason: BatchMaterialDownloadSkipReason
}

export interface BatchMaterialDownloadStartedItem {
  materialId: string
  downloadId: string
  filename: string
}

export interface BatchMaterialDownloadFailedItem {
  materialId: string
  name: string
  error: string
}

export interface BatchMaterialDownloadPlan {
  targets: Material[]
  skipped: BatchMaterialDownloadSkippedItem[]
}

export interface BatchMaterialDownloadResult {
  started: BatchMaterialDownloadStartedItem[]
  skipped: BatchMaterialDownloadSkippedItem[]
  failed: BatchMaterialDownloadFailedItem[]
}

/** 单次计划默认最多返回的目标数，避免一次点击把整门课几百个文件同时压进队列。 */
export const BATCH_MATERIAL_DOWNLOAD_DEFAULT_MAX_ITEMS = 50
export const BATCH_MATERIAL_DOWNLOAD_DEFAULT_CONCURRENCY = 2
export const BATCH_MATERIAL_DOWNLOAD_MAX_CONCURRENCY = 3

const DOWNLOADABLE_FILE_EXTENSION =
  /\.(?:pdf|docx?|pptx?|xlsx?|zip|rar|7z|tar|gz|txt|md|csv|json|xml|epub|py|java|c|cc|cpp|h|hpp|js|ts|sql|ppt|mp4|mp3|wav|png|jpe?g|gif|webp|bmp|svg)$/i

const DOWNLOAD_ENDPOINT_PATTERN = /\/(?:downloadData|download|downloadFile|fileDownload)(?:\/|$)/i

function isChaoxingFileHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return (
    host === 'pan-yz.chaoxing.com' ||
    host.endsWith('.pan-yz.chaoxing.com') ||
    host === 'ananas.chaoxing.com' ||
    host.endsWith('.ananas.chaoxing.com')
  )
}

/**
 * 判断 `kind === 'link'` 的资料是否指向学习通可下载文件。
 * 只有落在学习通文件 CDN、官方下载端点或带明确文件扩展名的链接才算可下载；
 * 普通网页外链一律跳过，避免把浏览器页面当文件下载。
 */
function isDownloadableMaterialLink(material: Material): boolean {
  const raw = (material.url ?? material.sourceUrl ?? '').trim()
  if (!raw) return false
  const normalized = normalizePortalTargetUrl(raw)
  if (!normalized) return false
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch {
    return false
  }
  if (isChaoxingFileHost(parsed.hostname)) return true
  if (DOWNLOAD_ENDPOINT_PATTERN.test(parsed.pathname)) return true
  return DOWNLOADABLE_FILE_EXTENSION.test(parsed.pathname)
}

/**
 * 目录路径归一化：按 `/` 拆分、逐段 trim、丢弃空段，再用平台约定的 ` / ` 连接。
 * 这样 `课件/第一章`、` / 课件 / 第一章 / ` 与 `课件 / 第一章` 会被视为同一目录。
 * 空值/纯斜杠返回 null（表示“不按目录过滤”）。
 */
function normalizeFolderPath(value: string | null | undefined): string | null {
  const segments = (value ?? '')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
  return segments.length > 0 ? segments.join(' / ') : null
}

function normalizeRequestedIds(ids: readonly string[] | undefined): Set<string> | null {
  if (!ids) return null
  const unique = new Set<string>()
  for (const id of ids) {
    const trimmed = id.trim()
    if (trimmed) unique.add(trimmed)
  }
  return unique.size > 0 ? unique : null
}

function normalizeMaxItems(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return BATCH_MATERIAL_DOWNLOAD_DEFAULT_MAX_ITEMS
  }
  return Math.max(0, Math.trunc(value))
}

function skipItem(
  material: Material,
  reason: BatchMaterialDownloadSkipReason
): BatchMaterialDownloadSkippedItem {
  return { materialId: material.id, name: material.name, reason }
}

function matchesScope(
  material: Material,
  scope: { courseId: string; folderPath: string | null; includeSubfolders: boolean }
): boolean {
  if (scope.courseId && material.courseId !== scope.courseId) return false
  if (!scope.folderPath) return true
  const materialFolder = normalizeFolderPath(material.folderPath)
  if (!materialFolder) return false
  if (materialFolder === scope.folderPath) return true
  if (!scope.includeSubfolders) return false
  return materialFolder.startsWith(`${scope.folderPath} / `)
}

/**
 * 把当前工作区的资料、本地文件与下载队列折算成一次批量下载计划。
 *
 * 跳过原因（按判定顺序）：
 * - `out_of_scope`：显式 `materialIds` 指定、但被 `courseId`/`folderPath` 排除；
 *   未显式指定的资料只是不参与计划，不会被塞进 skipped。
 * - `duplicate`：同一 `material.id` 或同一 `courseId:externalId` 已出现过。
 * - `folder`：文件夹不能直接下载。
 * - `external_link`：`kind === 'link'` 且不是学习通可下载文件地址（普通网页外链）。
 * - `already_local`：`localFiles` 中已有磁盘已验证的本地副本。
 * - `in_progress`：下载队列里已有 `state === 'progressing'` 的同资料任务。
 *
 * 单次最多返回 `maxItems`（默认 50）个目标；超出的合格资料既不会进入 `targets`，
 * 也不会被塞进 `skipped` 伪装成某个跳过原因，调用方可用相同 request 继续计划下一批。
 */
export function planBatchMaterialDownload(input: {
  materials: readonly Material[]
  localFiles: readonly MaterialLocalFile[]
  activeDownloads: readonly PortalDownload[]
  request: BatchMaterialDownloadRequest
  maxItems?: number
}): BatchMaterialDownloadPlan {
  const maxItems = normalizeMaxItems(input.maxItems)
  const requestedIds = normalizeRequestedIds(input.request.materialIds)
  const courseId = input.request.courseId?.trim() ?? ''
  const folderPath = normalizeFolderPath(input.request.folderPath)
  const includeSubfolders = input.request.includeSubfolders !== false

  const localMaterialIds = new Set(input.localFiles.map((item) => item.materialId))
  const progressingMaterialIds = new Set<string>()
  for (const download of input.activeDownloads) {
    if (download.state === 'progressing' && download.materialId) {
      progressingMaterialIds.add(download.materialId)
    }
  }

  const targets: Material[] = []
  const skipped: BatchMaterialDownloadSkippedItem[] = []
  const seenMaterialIds = new Set<string>()
  const seenExternalIds = new Set<string>()

  for (const material of input.materials) {
    if (requestedIds && !requestedIds.has(material.id)) continue
    if (!matchesScope(material, { courseId, folderPath, includeSubfolders })) {
      if (requestedIds) skipped.push(skipItem(material, 'out_of_scope'))
      continue
    }

    const externalKey = `${material.courseId}:${material.externalId}`
    if (seenMaterialIds.has(material.id) || seenExternalIds.has(externalKey)) {
      skipped.push(skipItem(material, 'duplicate'))
      continue
    }
    seenMaterialIds.add(material.id)
    seenExternalIds.add(externalKey)

    if (material.kind === 'folder') {
      skipped.push(skipItem(material, 'folder'))
      continue
    }
    if (material.kind === 'link' && !isDownloadableMaterialLink(material)) {
      skipped.push(skipItem(material, 'external_link'))
      continue
    }
    if (localMaterialIds.has(material.id)) {
      skipped.push(skipItem(material, 'already_local'))
      continue
    }
    if (progressingMaterialIds.has(material.id)) {
      skipped.push(skipItem(material, 'in_progress'))
      continue
    }
    if (targets.length >= maxItems) continue
    targets.push(material)
  }

  return { targets, skipped }
}

function normalizeConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return BATCH_MATERIAL_DOWNLOAD_DEFAULT_CONCURRENCY
  }
  const truncated = Math.trunc(value)
  if (truncated < 1) return 1
  if (truncated > BATCH_MATERIAL_DOWNLOAD_MAX_CONCURRENCY) {
    return BATCH_MATERIAL_DOWNLOAD_MAX_CONCURRENCY
  }
  return truncated
}

type BatchMaterialDownloadOutcome =
  | { readonly ok: true; readonly item: BatchMaterialDownloadStartedItem }
  | { readonly ok: false; readonly item: BatchMaterialDownloadFailedItem }

/**
 * 以有界并发为计划中的目标创建下载记录。
 *
 * - `concurrency` 只限制同时调用 `startOne` 的次数（1..3，默认 2）；
 *   PortalService 的共享队列限制实际传输并发，包括多批任务同时入队时。
 * - 单个资料失败只记录到 `failed`，不影响其余资料；
 * - `signal` 触发后不再启动新目标，已调用的 `startOne` 仍会等待返回并计入结果；
 *   因取消而未启动的目标既不在 `started` 也不在 `failed` 中，仍保留在 `plan.targets`。
 * - `started`/`failed` 按 `plan.targets` 顺序返回，与完成先后无关。
 */
export async function runBatchMaterialDownloads(
  plan: BatchMaterialDownloadPlan,
  startOne: (material: Material) => Promise<PortalDownload>,
  options: { concurrency?: number; signal?: AbortSignal } = {}
): Promise<BatchMaterialDownloadResult> {
  const concurrency = normalizeConcurrency(options.concurrency)
  const signal = options.signal
  const targets = plan.targets
  const outcomes = new Array<BatchMaterialDownloadOutcome | null>(targets.length).fill(null)

  let nextIndex = 0
  const runWorker = async (): Promise<void> => {
    while (!signal?.aborted) {
      const index = nextIndex
      nextIndex += 1
      if (index >= targets.length) return
      const material = targets[index]
      if (!material) continue
      try {
        const download = await startOne(material)
        outcomes[index] = {
          ok: true,
          item: {
            materialId: material.id,
            downloadId: download.id,
            filename: download.filename
          }
        }
      } catch (error) {
        outcomes[index] = {
          ok: false,
          item: { materialId: material.id, name: material.name, error: errorMessage(error) }
        }
      }
    }
  }

  const workerCount = Math.min(concurrency, targets.length)
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

  const started: BatchMaterialDownloadStartedItem[] = []
  const failed: BatchMaterialDownloadFailedItem[] = []
  for (const outcome of outcomes) {
    if (!outcome) continue
    if (outcome.ok) started.push(outcome.item)
    else failed.push(outcome.item)
  }

  return { started, skipped: [...plan.skipped], failed }
}
