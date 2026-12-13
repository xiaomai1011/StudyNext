import { unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PortalDownload } from '@shared/types'

export function partialDownloadPath(directory: string, id: string): string {
  return join(directory, `.studynext-${id}.part`)
}

export interface DownloadRecoveryStore {
  readonly readOnly: boolean
  listDownloads(limit?: number, includeProgressing?: boolean): PortalDownload[]
  upsertDownload(item: PortalDownload): void
}

/**
 * Reconcile downloads left behind by a previous process.
 *
 * A read-only historical workspace is an archive: unfinished downloads are
 * shown as interrupted in memory, but their files and database records are
 * never changed. Writable workspaces may clean up unfinished partial files and
 * persist the interrupted state as before.
 */
export function recoverDownloads(
  store: DownloadRecoveryStore,
  now = new Date().toISOString()
): Map<string, PortalDownload> {
  const downloads = new Map<string, PortalDownload>()
  // Queued and active downloads may outnumber the recent-history limit.
  for (const item of store.listDownloads(undefined, true)) {
    const stale = item.state === 'progressing'
    if (stale && !store.readOnly && item.savePath && !/[\\/]/.test(item.id)) {
      try {
        unlinkSync(partialDownloadPath(dirname(item.savePath), item.id))
      } catch {
        // Best-effort cleanup of an unfinished file; the record still becomes
        // interrupted so the UI does not claim a completed download.
      }
    }
    const record: PortalDownload = stale
      ? {
          ...item,
          state: 'interrupted',
          completedAt: now,
          failureReason: item.failureReason ?? '应用重启，下载任务已中断'
        }
      : item
    downloads.set(record.id, record)
    if (stale && !store.readOnly) store.upsertDownload(record)
  }
  return downloads
}
