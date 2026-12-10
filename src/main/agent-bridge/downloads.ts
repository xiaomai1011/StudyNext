import type { PortalDownload } from '@shared/types'
import type { PortalService } from '../portal/service'
import type { StudyNextStore } from '../storage/store'
import { UserFacingError } from '../lib/errors'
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
  AgentBridgeDownloadRequest,
  AgentBridgeDownloadResult
} from './types'
import { sanitizeBridgeText } from './redaction'

export interface BridgeDownloadServices {
  store: Pick<StudyNextStore, 'listMaterials' | 'getCourse' | 'getTask' | 'readOnly'>
  portal: Pick<
    PortalService,
    | 'listMaterialLocalFiles'
    | 'listDownloads'
    | 'onDownloadUpdate'
    | 'downloadFile'
    | 'downloadAttachment'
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
  const local = portal.listMaterialLocalFiles().find((entry) => entry.materialId === materialId)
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
