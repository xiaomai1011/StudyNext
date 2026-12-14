import type { ChapterResource, PortalDownload } from '@shared/types'
import type { PortalService } from '../portal/service'
import type { StudyNextStore } from '../storage/store'
import { isAbsolute } from 'node:path'
import { mapWithConcurrency } from '../integrations/chaoxing/concurrency'
import { OBJECT_ID_PATTERN } from '../integrations/chaoxing/cookie-api/http'
import { errorMessage, UserFacingError } from '../lib/errors'
import { resolveMaterialDownloadSource } from '../materials/download-source'
import { readVerifiedLocalFileSize } from '../materials/local-files'
import {
  matchesMaterialExtension,
  planBatchMaterialDownload,
  runBatchMaterialDownloads
} from '../materials/batch-download'
import type {
  AgentBridgeBatchDownloadRequest,
  AgentBridgeBatchDownloadResult,
  AgentBridgeChapterResourceBatchDownloadRequest,
  AgentBridgeChapterResourceBatchDownloadResult,
  AgentBridgeChapterResourceDownloadRequest,
  AgentBridgeChapterResourceDownloadResult,
  AgentBridgeDownloadRequest,
  AgentBridgeDownloadResult
} from './types'
import { sanitizeBridgeText } from './redaction'

export interface BridgeDownloadServices {
  store: Pick<
    StudyNextStore,
    'listMaterials' | 'getCourse' | 'getTask' | 'listChapters' | 'readOnly'
  > &
    Partial<Pick<StudyNextStore, 'getCompletedChapterResourceDownload'>>
  portal: Pick<
    PortalService,
    | 'listMaterialLocalFiles'
    | 'listDownloads'
    | 'onDownloadUpdate'
    | 'downloadFile'
    | 'downloadAttachment'
  > &
    Partial<
      Pick<
        PortalService,
        'getMaterialLocalFile' | 'downloadChapterResource' | 'getChapterResourceLocalFile'
      >
    >
  requireVerifiedActiveAccount: (signal?: AbortSignal) => Promise<void>
}

export function requireWritableWorkspace(store: Pick<StudyNextStore, 'readOnly'>): void {
  if (store.readOnly) throw new UserFacingError('WORKSPACE_READ_ONLY', '当前为只读历史工作区。')
}

function waitForDownload(
  portal: BridgeDownloadServices['portal'],
  started: PortalDownload,
  waitTimeoutMs: number | undefined,
  signal: AbortSignal
): Promise<PortalDownload> {
  if (started.state !== 'progressing') return Promise.resolve(started)
  const timeout = Math.min(120_000, Math.max(0, waitTimeoutMs ?? 45_000))
  return new Promise((resolve, reject) => {
    let latest = started
    const cleanup = (): void => {
      clearTimeout(timer)
      unsubscribe()
      signal.removeEventListener('abort', abort)
    }
    const abort = (): void => {
      cleanup()
      reject(signal.reason)
    }
    const update = (item: PortalDownload): void => {
      if (item.id !== started.id) return
      latest = item
      if (item.state !== 'progressing') {
        cleanup()
        resolve(item)
      }
    }
    const unsubscribe = portal.onDownloadUpdate(update)
    const timer = setTimeout(() => {
      cleanup()
      resolve(latest)
    }, timeout)
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    // The transfer can finish while the Portal start call is resolving.
    try {
      const current = portal.listDownloads().find((item) => item.id === started.id)
      if (current) update(current)
    } catch (error) {
      cleanup()
      reject(error)
    }
  })
}

function downloadResult(item: PortalDownload) {
  const status =
    item.state === 'completed'
      ? 'completed'
      : item.state === 'progressing'
        ? 'in_progress'
        : 'failed'
  return {
    status,
    downloadId: item.id,
    filename: item.filename,
    savePath: item.savePath ?? null,
    fileSize:
      item.state === 'completed'
        ? (readVerifiedLocalFileSize(item.savePath) ?? item.receivedBytes)
        : item.totalBytes || item.receivedBytes,
    ...(status === 'failed' ? { error: sanitizeBridgeText(item.failureReason || item.state) } : {})
  } as const
}

export async function downloadMaterial(
  { store, portal, requireVerifiedActiveAccount }: BridgeDownloadServices,
  materialId: string,
  { waitTimeoutMs }: AgentBridgeDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeDownloadResult> {
  const local = portal.getMaterialLocalFile
    ? portal.getMaterialLocalFile(materialId)
    : portal.listMaterialLocalFiles().find((entry) => entry.materialId === materialId)
  const localSize = readVerifiedLocalFileSize(local?.savePath)
  if (local && localSize !== null) {
    return {
      status: 'already_local',
      materialId,
      filename: local.filename,
      savePath: local.savePath,
      fileSize: localSize
    }
  }
  requireWritableWorkspace(store)
  signal.throwIfAborted()
  const source = resolveMaterialDownloadSource(store, materialId)
  await requireVerifiedActiveAccount(signal)
  signal.throwIfAborted()
  const started = await portal.downloadFile(
    source.url,
    source.materialName,
    source.referer,
    source.materialId
  )
  return {
    materialId,
    ...downloadResult(await waitForDownload(portal, started, waitTimeoutMs, signal))
  }
}

export async function downloadBatchMaterials(
  { store, portal, requireVerifiedActiveAccount }: BridgeDownloadServices,
  input: AgentBridgeBatchDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeBatchDownloadResult> {
  requireWritableWorkspace(store)
  signal.throwIfAborted()
  await requireVerifiedActiveAccount(signal)
  signal.throwIfAborted()
  if (input.courseId && !store.getCourse(input.courseId)) {
    throw new UserFacingError('COURSE_NOT_FOUND', '课程不存在')
  }
  const localFiles = portal.listMaterialLocalFiles().flatMap((file) => {
    const fileSize = readVerifiedLocalFileSize(file.savePath)
    return fileSize === null ? [] : [{ ...file, fileSize }]
  })
  const activeDownloads = portal.listDownloads()
  const plan = planBatchMaterialDownload({
    materials:
      input.materialIds?.length === 0
        ? []
        : store
            .listMaterials()
            .filter((item) => matchesMaterialExtension(item.name, input.extensions)),
    localFiles,
    activeDownloads,
    maxItems: input.limit ?? 20,
    request: {
      ...(input.courseId !== undefined ? { courseId: input.courseId } : {}),
      ...(input.folderPath !== undefined ? { folderPath: input.folderPath } : {}),
      ...(input.includeSubfolders !== undefined
        ? { includeSubfolders: input.includeSubfolders }
        : {}),
      ...(input.materialIds !== undefined ? { materialIds: input.materialIds } : {})
    }
  })
  const started = new Map<string, PortalDownload>()
  const result = await runBatchMaterialDownloads(
    plan,
    async (material) => {
      const source = resolveMaterialDownloadSource(store, material.id)
      const item = await portal.downloadFile(
        source.url,
        source.materialName,
        source.referer,
        source.materialId
      )
      started.set(item.id, item)
      return item
    },
    { signal }
  )
  signal.throwIfAborted()
  const byLocalId = new Map(localFiles.map((file) => [file.materialId, file]))
  const byActiveMaterial = new Map(
    activeDownloads
      .filter((item) => item.state === 'progressing')
      .map((item) => [item.materialId, item])
  )
  const output: AgentBridgeBatchDownloadResult = {
    ok: true,
    alreadyLocal: [],
    completed: [],
    inProgress: [],
    failed: result.failed.map((item) => ({
      ...item,
      name: sanitizeBridgeText(item.name),
      error: sanitizeBridgeText(item.error)
    })),
    skipped: []
  }
  for (const item of result.skipped) {
    const file = byLocalId.get(item.materialId)
    const active = byActiveMaterial.get(item.materialId)
    if (
      item.reason === 'already_local' &&
      file &&
      readVerifiedLocalFileSize(file.savePath) !== null
    ) {
      const { materialId, filename, savePath, fileSize } = file
      output.alreadyLocal.push({
        status: 'already_local',
        materialId,
        filename: sanitizeBridgeText(filename),
        savePath,
        fileSize
      })
    } else if (item.reason === 'in_progress' && active) {
      output.inProgress.push({
        ...downloadResult(active),
        filename: sanitizeBridgeText(active.filename),
        materialId: item.materialId,
        savePath: null
      })
    } else {
      output.skipped.push({ ...item, name: sanitizeBridgeText(item.name) })
    }
  }
  const wait = input.waitTimeoutMs ?? 15_000
  const settled = await Promise.all(
    result.started.map(async ({ materialId, downloadId }) => ({
      materialId,
      item: await waitForDownload(portal, started.get(downloadId)!, wait, signal)
    }))
  )
  for (const { materialId, item } of settled) {
    const details = {
      materialId,
      ...downloadResult(item),
      filename: sanitizeBridgeText(item.filename)
    }
    const fileSize = readVerifiedLocalFileSize(item.savePath)
    if (details.status === 'completed' && fileSize !== null && item.savePath) {
      output.completed.push({ ...details, fileSize, savePath: item.savePath })
    } else if (details.status === 'in_progress') {
      output.inProgress.push({ ...details, savePath: null })
    } else {
      output.failed.push({
        materialId,
        name: details.filename,
        error: details.error ?? 'MATERIAL_NOT_LOCAL'
      })
    }
  }
  output.ok = output.failed.length === 0
  return output
}

interface CourseChapterResource {
  courseId: string
  chapterId: string
  chapterTitle: string
  sectionNumber: string
  sectionTitle: string
  sectionUrl: string
  resource: ChapterResource
  suggestedFilename: string
}

export function collectCourseChapterResources(
  store: BridgeDownloadServices['store'],
  courseId: string
): CourseChapterResource[] {
  const course = store.getCourse(courseId)
  if (!course) throw new UserFacingError('COURSE_NOT_FOUND', '课程不存在')
  const entries = store
    .listChapters(courseId)
    .filter((chapter) => chapter.courseId === courseId && chapter.source === 'chaoxing')
    .flatMap((chapter) =>
      chapter.sections.flatMap((section) =>
        section.resources.map((resource) => ({
          courseId,
          chapterId: chapter.id,
          chapterTitle: chapter.title,
          sectionNumber: section.number,
          sectionTitle: section.title,
          sectionUrl:
            section.sourceUrl ??
            chapter.sourceUrl ??
            course.sourceUrl ??
            'https://mooc1.chaoxing.com/',
          resource,
          suggestedFilename: resource.name.trim()
        }))
      )
    )
  const counts = new Map<string, number>()
  for (const { suggestedFilename } of entries) {
    const key = suggestedFilename.toLowerCase()
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const entry of entries) {
    if ((counts.get(entry.suggestedFilename.toLowerCase()) ?? 0) > 1) {
      entry.suggestedFilename = `${entry.sectionNumber}-${entry.suggestedFilename}`
    }
  }
  return entries
}

function chapterResourceTarget(entry: CourseChapterResource, objectId: string) {
  return { courseId: entry.courseId, sectionNumber: entry.sectionNumber, objectId }
}

function existingChapterResource({ portal, store }: BridgeDownloadServices, objectId: string) {
  const tracked = portal.getChapterResourceLocalFile
    ? portal.getChapterResourceLocalFile(objectId)
    : (store.getCompletedChapterResourceDownload?.(objectId) ??
      portal
        .listDownloads()
        .find(
          (item) =>
            item.state === 'completed' &&
            !item.materialId &&
            item.attachmentTaskId == null &&
            item.attachmentObjectId === objectId
        ))
  const path = tracked?.savePath
  if (!tracked || !path || !isAbsolute(path)) return null
  const fileSize = readVerifiedLocalFileSize(path)
  return fileSize !== null && fileSize > 0
    ? { status: 'already_local' as const, filename: tracked.filename, savePath: path, fileSize }
    : null
}

function activeChapterResource(portal: BridgeDownloadServices['portal'], objectId: string) {
  return portal
    .listDownloads()
    .find(
      (item) =>
        item.state === 'progressing' &&
        !item.materialId &&
        item.attachmentTaskId == null &&
        item.attachmentObjectId === objectId
    )
}

async function startChapterResource(
  portal: BridgeDownloadServices['portal'],
  entry: CourseChapterResource,
  objectId: string
): Promise<PortalDownload> {
  if (!portal.downloadChapterResource) {
    throw new UserFacingError('CHAPTER_RESOURCE_DOWNLOAD_UNAVAILABLE', '桌面端无法下载章节附件。')
  }
  try {
    return await portal.downloadChapterResource(
      objectId,
      entry.resource.name,
      entry.sectionUrl,
      entry.suggestedFilename
    )
  } catch (error) {
    if (error instanceof UserFacingError && error.code === 'DOWNLOAD_BUSY') {
      const active = activeChapterResource(portal, objectId)
      if (active) return active
    }
    throw error
  }
}

function chapterTransferResult(item: PortalDownload) {
  const result = downloadResult(item)
  if (result.status === 'completed') {
    const size = readVerifiedLocalFileSize(result.savePath)
    if (!result.savePath || !isAbsolute(result.savePath) || size === null || size <= 0) {
      return { ...result, status: 'failed' as const, savePath: null, error: 'LOCAL_FILE_MISSING' }
    }
    return { ...result, fileSize: size }
  }
  return { ...result, savePath: null }
}

export async function downloadChapterResource(
  services: BridgeDownloadServices,
  courseId: string,
  objectId: string,
  input: AgentBridgeChapterResourceDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeChapterResourceDownloadResult> {
  const { store, portal, requireVerifiedActiveAccount } = services
  const entry = collectCourseChapterResources(store, courseId).find(
    (entry) => entry.resource.objectId === objectId
  )
  if (!entry) throw new UserFacingError('CHAPTER_RESOURCE_NOT_FOUND', '课程中不存在该章节附件。')
  const target = chapterResourceTarget(entry, objectId)
  if (input.skipExisting !== false) {
    const local = existingChapterResource(services, objectId)
    if (local) return { ...target, ...local }
  }
  requireWritableWorkspace(store)
  signal.throwIfAborted()
  await requireVerifiedActiveAccount(signal)
  signal.throwIfAborted()
  const started =
    activeChapterResource(portal, objectId) ?? (await startChapterResource(portal, entry, objectId))
  return {
    ...target,
    ...chapterTransferResult(await waitForDownload(portal, started, input.waitTimeoutMs, signal))
  }
}

export async function downloadBatchChapterResources(
  services: BridgeDownloadServices,
  courseId: string,
  input: AgentBridgeChapterResourceBatchDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeChapterResourceBatchDownloadResult> {
  const { store, portal, requireVerifiedActiveAccount } = services
  requireWritableWorkspace(store)
  const entries = collectCourseChapterResources(store, courseId)
  signal.throwIfAborted()
  await requireVerifiedActiveAccount(signal)
  signal.throwIfAborted()
  const output: AgentBridgeChapterResourceBatchDownloadResult = {
    ok: true,
    alreadyLocal: [],
    completed: [],
    inProgress: [],
    failed: [],
    skipped: []
  }
  const requested = input.objectIds ? new Set(input.objectIds) : null
  const seen = new Set<string>()
  const limit = Math.min(input.limit ?? 20, 50)
  const planned: { entry: CourseChapterResource; objectId: string }[] = []
  for (const entry of entries) {
    const { objectId, name, type } = entry.resource
    if (requested && (!objectId || !requested.has(objectId))) continue
    const extensionName =
      /\.[^./\\]+$/.test(name) || !type ? name : `${name}.${type.replace(/^\./, '')}`
    if (!matchesMaterialExtension(extensionName, input.extensions)) continue
    const filename = sanitizeBridgeText(entry.suggestedFilename)
    const skipped = { courseId, sectionNumber: entry.sectionNumber, objectId, filename }
    if (!objectId || !OBJECT_ID_PATTERN.test(objectId)) {
      output.skipped.push({ ...skipped, reason: objectId ? 'invalid_object_id' : 'no_object_id' })
      continue
    }
    if (seen.has(objectId)) continue
    seen.add(objectId)
    const target = chapterResourceTarget(entry, objectId)
    const local = input.skipExisting !== false && existingChapterResource(services, objectId)
    const active = activeChapterResource(portal, objectId)
    if (local) output.alreadyLocal.push({ ...target, ...local })
    else if (active)
      output.inProgress.push({ ...target, ...downloadResult(active), savePath: null })
    else if (planned.length >= limit) output.skipped.push({ ...skipped, reason: 'limit' })
    else planned.push({ entry, objectId })
  }
  // Limit signed URL resolution to two concurrent requests; the Portal's
  // shared download queue independently bounds active disk/network transfers.
  const started = await mapWithConcurrency(
    planned,
    2,
    async ({ entry, objectId }) => {
      signal.throwIfAborted()
      const target = chapterResourceTarget(entry, objectId)
      try {
        const item = await startChapterResource(portal, entry, objectId)
        return { target, item } as const
      } catch (error) {
        signal.throwIfAborted()
        return {
          target,
          error: sanitizeBridgeText(errorMessage(error)),
          filename: sanitizeBridgeText(entry.suggestedFilename)
        } as const
      }
    },
    { signal }
  )
  const results = await Promise.all(
    started.map(async (result) => {
      if (!('item' in result) || !result.item) return result
      return {
        target: result.target,
        transfer: chapterTransferResult(
          await waitForDownload(portal, result.item, input.waitTimeoutMs ?? 15_000, signal)
        )
      }
    })
  )
  for (const result of results) {
    const { target } = result
    if ('transfer' in result) {
      const resolved = { ...target, ...result.transfer }
      if (resolved.status === 'completed') output.completed.push(resolved)
      else if (resolved.status === 'in_progress') output.inProgress.push(resolved)
      else
        output.failed.push({
          ...target,
          filename: resolved.filename,
          error: resolved.error ?? 'DOWNLOAD_FAILED'
        })
    } else {
      output.failed.push({ ...target, filename: result.filename, error: result.error })
    }
  }
  output.ok = output.failed.length === 0
  return output
}

export async function downloadTaskAttachment(
  { store, portal, requireVerifiedActiveAccount }: BridgeDownloadServices,
  taskId: string,
  attachmentIndex: number,
  { waitTimeoutMs }: AgentBridgeDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeDownloadResult> {
  const task = store.getTask(taskId)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  if (task.source !== 'chaoxing') {
    throw new UserFacingError('TASK_ATTACHMENT_LOCAL', '本地任务没有平台附件可下载。')
  }
  const attachment = task.attachments[attachmentIndex]
  if (!attachment) throw new UserFacingError('TASK_ATTACHMENT_NOT_FOUND', '附件不存在。')
  if (!attachment.objectId) {
    throw new UserFacingError('TASK_ATTACHMENT_NO_OBJECT_ID', '该附件没有可用的平台标识。')
  }
  for (const item of portal.listDownloads()) {
    if (
      item.state !== 'completed' ||
      item.attachmentTaskId !== taskId ||
      item.attachmentObjectId !== attachment.objectId ||
      !item.savePath
    )
      continue
    const fileSize = readVerifiedLocalFileSize(item.savePath)
    if (fileSize !== null) {
      return {
        status: 'already_local',
        taskId,
        attachmentIndex,
        filename: item.filename,
        savePath: item.savePath,
        fileSize
      }
    }
  }
  requireWritableWorkspace(store)
  await requireVerifiedActiveAccount(signal)
  signal.throwIfAborted()
  const started = await portal.downloadAttachment(
    taskId,
    attachmentIndex,
    attachment.objectId,
    attachment.name,
    task.sourceUrl ?? 'https://mooc1.chaoxing.com/'
  )
  return {
    taskId,
    attachmentIndex,
    ...downloadResult(await waitForDownload(portal, started, waitTimeoutMs, signal))
  }
}
