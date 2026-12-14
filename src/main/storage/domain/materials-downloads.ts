import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { DataSource, Material, MaterialLocalFile, PortalDownload } from '@shared/types'
import type { DownloadRow, MaterialLocalFileRow, MaterialRow } from '../rows'
import { mapDownloadRow, mapMaterialDownloadRow, mapMaterialRow } from '../mappers'
import type { TransactionRunner } from './common'

export interface ProviderMaterialInput {
  externalId: string
  name: string
  kind: 'folder' | 'file' | 'link'
  fileType?: string | null
  size?: string | null
  url?: string | null
  sourceUrl?: string | null
  folderPath?: string | null
  parentExternalId?: string | null
  folderDataId?: string | null
  objectId?: string | null
}

export function listMaterials(db: DatabaseSync): Material[] {
  const rows = db
    .prepare(
      `SELECT * FROM materials
         ORDER BY course_id ASC, CASE kind WHEN 'folder' THEN 0 ELSE 1 END ASC, name COLLATE NOCASE ASC`
    )
    .all() as unknown as MaterialRow[]
  return rows.map(mapMaterialRow)
}

export function getMaterial(db: DatabaseSync, id: string): Material | null {
  const row = db.prepare('SELECT * FROM materials WHERE id = ? LIMIT 1').get(id) as
    | MaterialRow
    | undefined
  return row ? mapMaterialRow(row) : null
}

export function replaceProviderMaterials(
  db: DatabaseSync,
  courseId: string,
  items: ProviderMaterialInput[],
  source: DataSource = 'chaoxing'
): number {
  const now = new Date().toISOString()
  const insert = db.prepare(
    `INSERT INTO materials
        (id, course_id, external_id, name, kind, file_type, size, url, source_url, folder_path, parent_external_id, folder_data_id, object_id, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(course_id, source, external_id) DO UPDATE SET
         name = excluded.name,
         kind = excluded.kind,
         file_type = excluded.file_type,
         size = excluded.size,
         url = excluded.url,
         source_url = excluded.source_url,
         folder_path = COALESCE(excluded.folder_path, materials.folder_path),
         parent_external_id = COALESCE(excluded.parent_external_id, materials.parent_external_id),
         folder_data_id = COALESCE(excluded.folder_data_id, materials.folder_data_id),
         object_id = COALESCE(excluded.object_id, materials.object_id),
         updated_at = excluded.updated_at`
  )
  for (const item of items) {
    insert.run(
      randomUUID(),
      courseId,
      item.externalId,
      item.name,
      item.kind,
      item.fileType ?? null,
      item.size ?? null,
      item.url ?? null,
      item.sourceUrl ?? null,
      item.folderPath ?? null,
      item.parentExternalId ?? null,
      item.folderDataId ?? null,
      item.objectId ?? null,
      source,
      now
    )
  }
  return items.length
}

function mapTrackedDownloadRow(row: DownloadRow): PortalDownload {
  const item = mapDownloadRow(row)
  // The legacy mapper only includes attachment metadata for task attachments.
  if (row.material_id == null && row.attachment_task_id == null && row.attachment_object_id) {
    return {
      ...item,
      attachmentTaskId: null,
      attachmentObjectId: row.attachment_object_id,
      attachmentFileName: row.attachment_file_name
    }
  }
  return item
}

export function listDownloads(
  db: DatabaseSync,
  limit = 100,
  includeProgressing = false
): PortalDownload[] {
  const rows = db
    .prepare(
      includeProgressing
        ? `SELECT * FROM downloads
             WHERE state = 'progressing'
                OR id IN (SELECT id FROM downloads ORDER BY started_at DESC LIMIT ?)
             ORDER BY started_at DESC`
        : 'SELECT * FROM downloads ORDER BY started_at DESC LIMIT ?'
    )
    .all(limit) as unknown as DownloadRow[]
  return rows.map(mapTrackedDownloadRow)
}

export function getCompletedChapterResourceDownload(
  db: DatabaseSync,
  objectId: string
): PortalDownload | null {
  const row = db
    .prepare(
      `SELECT * FROM downloads
       WHERE state = 'completed' AND material_id IS NULL
         AND attachment_task_id IS NULL AND attachment_object_id = ?
       ORDER BY completed_at DESC LIMIT 1`
    )
    .get(objectId) as DownloadRow | undefined
  return row ? mapTrackedDownloadRow(row) : null
}

export function upsertDownload(db: DatabaseSync, item: PortalDownload): void {
  db.prepare(
    `INSERT INTO downloads
          (id, filename, url, state, received_bytes, total_bytes, started_at, completed_at, save_path, material_id, attachment_task_id, attachment_object_id, attachment_file_name, attachment_index, failure_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           filename = excluded.filename,
           url = excluded.url,
           state = excluded.state,
           received_bytes = excluded.received_bytes,
           total_bytes = excluded.total_bytes,
           started_at = excluded.started_at,
           completed_at = excluded.completed_at,
           save_path = excluded.save_path,
           material_id = COALESCE(downloads.material_id, excluded.material_id),
           attachment_task_id = COALESCE(downloads.attachment_task_id, excluded.attachment_task_id),
           attachment_object_id = COALESCE(downloads.attachment_object_id, excluded.attachment_object_id),
           attachment_file_name = COALESCE(downloads.attachment_file_name, excluded.attachment_file_name),
           attachment_index = COALESCE(downloads.attachment_index, excluded.attachment_index),
           failure_reason = excluded.failure_reason`
  ).run(
    item.id,
    item.filename,
    item.url,
    item.state,
    item.receivedBytes,
    item.totalBytes,
    item.startedAt,
    item.completedAt,
    item.savePath ?? null,
    item.materialId ?? null,
    item.attachmentTaskId ?? null,
    item.attachmentObjectId ?? null,
    item.attachmentFileName ?? null,
    item.attachmentIndex ?? null,
    item.failureReason ?? null
  )
}

export function deleteFinishedDownloads(
  db: DatabaseSync,
  tx: TransactionRunner,
  ids: string[]
): void {
  if (ids.length === 0) return
  const statement = db.prepare('DELETE FROM downloads WHERE id = ?')
  tx(() => {
    for (const id of ids) statement.run(id)
  })
}

export function deleteDownload(db: DatabaseSync, id: string): void {
  db.prepare('DELETE FROM downloads WHERE id = ?').run(id)
}

export function listCompletedMaterialDownloads(db: DatabaseSync): PortalDownload[] {
  const rows = db
    .prepare(
      `SELECT * FROM downloads
         WHERE state = 'completed' AND material_id IS NOT NULL
         ORDER BY COALESCE(completed_at, started_at) DESC, started_at DESC`
    )
    .all() as unknown as DownloadRow[]
  return rows.map(mapMaterialDownloadRow)
}

export function listCompletedMaterialDownloadsForMaterial(
  db: DatabaseSync,
  materialId: string
): PortalDownload[] {
  const rows = db
    .prepare(
      `SELECT * FROM downloads
         WHERE state = 'completed' AND material_id = ?
         ORDER BY COALESCE(completed_at, started_at) DESC, started_at DESC`
    )
    .all(materialId) as unknown as DownloadRow[]
  return rows.map(mapMaterialDownloadRow)
}

function mapMaterialLocalFile(row: MaterialLocalFileRow): MaterialLocalFile {
  return {
    materialId: row.material_id,
    courseId: row.course_id,
    downloadId: row.download_id,
    filename: row.filename,
    savePath: row.save_path,
    fileSize: row.file_size,
    downloadedAt: row.downloaded_at
  }
}

export function getMaterialLocalFile(
  db: DatabaseSync,
  materialId: string
): MaterialLocalFile | null {
  try {
    const row = db
      .prepare('SELECT * FROM material_local_files WHERE material_id = ?')
      .get(materialId) as MaterialLocalFileRow | undefined
    return row ? mapMaterialLocalFile(row) : null
  } catch {
    // Legacy read-only workspace may not contain the table yet.
    return null
  }
}

export function listMaterialLocalFiles(db: DatabaseSync): MaterialLocalFile[] {
  try {
    const rows = db
      .prepare('SELECT * FROM material_local_files ORDER BY downloaded_at DESC')
      .all() as unknown as MaterialLocalFileRow[]
    return rows.map(mapMaterialLocalFile)
  } catch {
    // Legacy read-only workspace may not contain the `material_local_files` table yet.
    return []
  }
}

export function upsertMaterialLocalFile(db: DatabaseSync, record: MaterialLocalFile): void {
  db.prepare(
    `INSERT INTO material_local_files
          (material_id, course_id, download_id, filename, save_path, file_size, downloaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(material_id) DO UPDATE SET
           course_id = excluded.course_id,
           download_id = excluded.download_id,
           filename = excluded.filename,
           save_path = excluded.save_path,
           file_size = excluded.file_size,
           downloaded_at = excluded.downloaded_at`
  ).run(
    record.materialId,
    record.courseId,
    record.downloadId ?? null,
    record.filename,
    record.savePath,
    record.fileSize,
    record.downloadedAt
  )
}

export function deleteMaterialLocalFile(db: DatabaseSync, materialId: string): void {
  try {
    db.prepare('DELETE FROM material_local_files WHERE material_id = ?').run(materialId)
  } catch {
    // Ignore if table is absent in legacy database.
  }
}
