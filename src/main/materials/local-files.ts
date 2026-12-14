import { statSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Material, MaterialLocalFile, PortalDownload } from '@shared/types'
import type { StudyNextStore } from '../storage/store'

function normalizePathKey(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

type LocalFileProbe =
  | { status: 'verified'; stats: Stats }
  | { status: 'missing' | 'truncated' }
  | { status: 'unavailable'; code?: string }

export function probeLocalFile(savePath: string, expectedSize = 0): LocalFileProbe {
  try {
    const stats = statSync(savePath)
    if (!stats.isFile()) return { status: 'missing' }
    if (expectedSize > 0 && stats.size === 0) return { status: 'truncated' }
    return { status: 'verified', stats }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { status: 'missing' }
    return code === undefined ? { status: 'unavailable' } : { status: 'unavailable', code }
  }
}

/** Classifies integrity by file size only; matching sizes do not prove identical contents. */
export function classifyLocalFileIntegrity(
  savePath: string,
  expectedSize: number
): 'verified_original' | 'modified_local' | 'truncated' | 'missing' | 'unavailable' {
  const probe = probeLocalFile(savePath, expectedSize)
  if (probe.status !== 'verified') return probe.status
  return probe.stats.size === expectedSize ? 'verified_original' : 'modified_local'
}

export function readVerifiedLocalFileStat(savePath: string | null | undefined): Stats | null {
  if (!savePath) return null
  const probe = probeLocalFile(savePath)
  return probe.status === 'verified' ? probe.stats : null
}

export function readVerifiedLocalFileSize(savePath: string | null | undefined): number | null {
  return readVerifiedLocalFileStat(savePath)?.size ?? null
}

/**
 * Persists a newly completed material download into the independent `material_local_files`
 * table after verifying that the material belongs to this workspace and the file exists on disk.
 */
export function recordCompletedMaterialLocalFile(
  store: StudyNextStore,
  download: PortalDownload
): MaterialLocalFile | null {
  if (store.readOnly) return null
  if (download.state !== 'completed' || !download.materialId || !download.savePath) return null
  const material = store.getMaterial(download.materialId)
  if (!material) return null
  return recoverLocalFile(store, material, download, download.savePath)
}

function recoverLocalFile(
  store: StudyNextStore,
  material: Material,
  download: PortalDownload,
  savePath: string
): MaterialLocalFile | null {
  const probe = probeLocalFile(savePath, download.receivedBytes)
  if (probe.status !== 'verified') return null
  const record: MaterialLocalFile = {
    materialId: material.id,
    courseId: material.courseId,
    downloadId: download.id,
    filename: download.filename,
    savePath,
    fileSize: probe.stats.size,
    downloadedAt: download.completedAt ?? download.startedAt
  }
  if (!store.readOnly) store.upsertMaterialLocalFile(record)
  return record
}

/**
 * Resolves all disk-verified local material files for the current account workspace:
 * - Independent of download queue clearing and the 100-row queue cap.
 * - Verifies `statSync(savePath).isFile()` so manually deleted/moved files are never claimed as present.
 * - Automatically backfills confirmed legacy completed material downloads (unbounded query) into
 *   `material_local_files` in writable workspaces so existing users' files survive queue clearing.
 */
export function resolveVerifiedMaterialLocalFiles(
  store: StudyNextStore,
  defaultDownloadDir: string
): MaterialLocalFile[] {
  const materials = store.listMaterials()
  const materialById = new Map(materials.map((item) => [item.id, item]))
  const verified = new Map<string, MaterialLocalFile>()
  const staleMaterialIds = new Set<string>()
  const unavailableMaterialIds = new Set<string>()
  // Retain the expected size of a truncated path, so legacy download history
  // with unknown size cannot later resurrect that same damaged copy.
  const truncatedPaths = new Map<string, string>()

  // 1. Check independent persisted local-file records first
  for (const row of store.listMaterialLocalFiles()) {
    const material = materialById.get(row.materialId)
    if (!material || material.courseId !== row.courseId) {
      staleMaterialIds.add(row.materialId)
      continue
    }
    const probe = probeLocalFile(row.savePath, row.fileSize)
    if (probe.status === 'missing') {
      staleMaterialIds.add(row.materialId)
    } else if (probe.status === 'unavailable') {
      unavailableMaterialIds.add(row.materialId)
    } else if (probe.status === 'truncated') {
      truncatedPaths.set(row.materialId, normalizePathKey(row.savePath))
    } else if (probe.status === 'verified') {
      verified.set(row.materialId, { ...row, fileSize: probe.stats.size })
    }
  }

  // 2. Backfill / recover from ALL historical completed material downloads (no 100-row limit)
  for (const dl of store.listCompletedMaterialDownloads()) {
    if (
      !dl.materialId ||
      verified.has(dl.materialId) ||
      unavailableMaterialIds.has(dl.materialId)
    ) {
      continue
    }
    const material = materialById.get(dl.materialId)
    if (!material) continue
    const candidatePath = dl.savePath ?? join(defaultDownloadDir, dl.filename)
    if (normalizePathKey(candidatePath) === truncatedPaths.get(material.id)) continue
    const recovered = recoverLocalFile(store, material, dl, candidatePath)
    if (recovered) {
      verified.set(material.id, recovered)
      staleMaterialIds.delete(material.id)
    }
  }

  // 3. Prune stale rows whose files no longer exist on disk (writable workspaces only)
  if (!store.readOnly) {
    for (const staleId of staleMaterialIds) {
      store.deleteMaterialLocalFile(staleId)
    }
  }

  return [...verified.values()].sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))
}

export function resolveVerifiedMaterialLocalFile(
  store: StudyNextStore,
  defaultDownloadDir: string,
  materialId: string
): MaterialLocalFile | null {
  const material = store.getMaterial(materialId)
  const row = store.getMaterialLocalFile(materialId)
  let truncatedPath: string | undefined
  if (material) {
    if (row && material.courseId === row.courseId) {
      const probe = probeLocalFile(row.savePath, row.fileSize)
      if (probe.status === 'verified') return { ...row, fileSize: probe.stats.size }
      if (probe.status === 'unavailable') return null
      if (probe.status === 'truncated') truncatedPath = normalizePathKey(row.savePath)
    }
    for (const download of store.listCompletedMaterialDownloadsForMaterial(materialId)) {
      const path = download.savePath ?? join(defaultDownloadDir, download.filename)
      if (normalizePathKey(path) === truncatedPath) continue
      const recovered = recoverLocalFile(store, material, download, path)
      if (recovered) return recovered
    }
  }
  if (row && !truncatedPath && !store.readOnly) store.deleteMaterialLocalFile(materialId)
  return null
}

/**
 * Invalidates a persisted `material_local_files` entry ONLY when it actually points to the
 * missing `download.id` or `missingPath`. If the material already has a valid newer copy
 * indexed at a different path/downloadId, that valid index is preserved untouched.
 * Returns true if the verified local-files set changed (caller should emit an update event).
 */
export function invalidateMissingDownloadLocalFile(
  store: StudyNextStore,
  defaultDownloadDir: string,
  download: Pick<PortalDownload, 'id' | 'materialId'>,
  missingPath: string
): boolean {
  if (store.readOnly || !download.materialId) return false
  const existing = store.getMaterialLocalFile(download.materialId)
  if (!existing) return false

  const matchesDownloadId = existing.downloadId !== null && existing.downloadId === download.id
  const matchesPath =
    Boolean(missingPath) && normalizePathKey(existing.savePath) === normalizePathKey(missingPath)

  if (
    (!matchesDownloadId && !matchesPath) ||
    probeLocalFile(existing.savePath).status !== 'missing'
  ) {
    return false
  }

  store.deleteMaterialLocalFile(download.materialId)
  // Re-resolve so another surviving completed copy (if any) can cleanly take over.
  resolveVerifiedMaterialLocalFile(store, defaultDownloadDir, download.materialId)
  return true
}
