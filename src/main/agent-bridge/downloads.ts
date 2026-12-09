import { existsSync } from 'node:fs'
import type { PortalDownload } from '@shared/types'
import type { PortalService } from '../portal/service'
import type { StudyNextStore } from '../storage/store'
import { UserFacingError } from '../lib/errors'
import { resolveMaterialDownloadSource } from '../materials/download-source'
import { readVerifiedLocalFileSize } from '../materials/local-files'
import type { AgentBridgeDownloadRequest, AgentBridgeDownloadResult } from './types'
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
  const timeout = Math.min(120_000, Math.max(1000, waitTimeoutMs ?? 45_000))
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
  { store, portal }: BridgeDownloadServices,
  materialId: string,
  { waitTimeoutMs }: AgentBridgeDownloadRequest,
  signal: AbortSignal
): Promise<AgentBridgeDownloadResult> {
  const local = portal.listMaterialLocalFiles().find((entry) => entry.materialId === materialId)
  if (local && existsSync(local.savePath)) {
    return {
      status: 'already_local',
      materialId,
      filename: local.filename,
      savePath: local.savePath,
      fileSize: local.fileSize
    }
  }
  requireWritableWorkspace(store)
  signal.throwIfAborted()
  const source = resolveMaterialDownloadSource(store, materialId)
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
      (item.attachmentObjectId !== attachment.objectId &&
        item.attachmentIndex !== attachmentIndex) ||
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
