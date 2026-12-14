import type { DatabaseSync } from 'node:sqlite'
import { sanitizeMaterialText } from '@shared/agent-text'
import {
  DOCUMENT_EXTRACTOR_VERSION,
  type DocumentFormat,
  type ExtractedDocumentPage,
  type ExtractedDocumentResult
} from '../../materials/document-extractor'
import { hasTable, type TransactionRunner } from './common'

type TerminalTextStatus = Exclude<
  ExtractedDocumentResult['status'],
  'ok' | 'file_not_found' | 'transient_error'
>

export interface MaterialTextCache {
  materialId: string
  filePath: string
  fileSize: number
  fileMtimeMs: number
  format: DocumentFormat | null
  status: 'ok' | TerminalTextStatus
  pageCount: number
  totalChars: number
  extractedAt: string
  extractorVersion: number
}

export type MaterialTextCacheInput = Omit<
  MaterialTextCache,
  'status' | 'pageCount' | 'totalChars' | 'extractorVersion'
> & { extractorVersion?: number } & (
    | { status: 'ok'; format: DocumentFormat; pages: ExtractedDocumentPage[] }
    | { status: TerminalTextStatus }
  )

const TERMINAL_REASON: Record<TerminalTextStatus, string> = {
  empty_text: '文件没有可提取的文本层。',
  unsupported_format: '不支持该文件类型。',
  file_too_large: '文件超出文本提取限制。',
  corrupt_file: '无法读取文本：文件损坏、不完整或无法访问。'
}

export function describeMaterialTextCache(cache: MaterialTextCache) {
  const { materialId, status, format, pageCount, totalChars, extractedAt } = cache
  return {
    materialId,
    status,
    format,
    pageCount,
    totalChars,
    extractedAt,
    cached: true,
    ...(status !== 'ok' ? { reason: TERMINAL_REASON[status] } : {})
  }
}

export interface MaterialTextSearch {
  query: string
  courseId?: string
  materialId?: string
  limit: number
  materialIds?: readonly string[]
}

export interface MaterialTextHit {
  materialId: string
  courseId: string
  name: string
  pageNumber: number
  snippet: string
}

function materialTextCacheColumnNames(db: DatabaseSync): ReadonlySet<string> {
  return new Set(
    db
      .prepare('PRAGMA table_info(material_text_cache)')
      .all()
      .map((column) => String(column.name))
  )
}

function hasExtractorVersionColumn(columns: ReadonlySet<string>): boolean {
  return columns.has('extractor_version')
}

function cacheStatusColumn(columns: ReadonlySet<string> | null): string {
  // MCP can read pre-migration databases without opening the app or writing to SQLite.
  return columns !== null && !columns.has('status') ? "'ok'" : 'status'
}

function cacheColumns(db: DatabaseSync, readOnly: boolean): string {
  const columns = readOnly ? materialTextCacheColumnNames(db) : null
  const extractorVersion =
    columns === null || hasExtractorVersionColumn(columns) ? 'extractor_version' : '1'
  return `material_id AS materialId, file_path AS filePath, file_size AS fileSize,
    file_mtime_ms AS fileMtimeMs, NULLIF(format, '') AS format,
    ${cacheStatusColumn(columns)} AS status, page_count AS pageCount, total_chars AS totalChars,
    extracted_at AS extractedAt, ${extractorVersion} AS extractorVersion`
}

export function getMaterialTextCache(
  db: DatabaseSync,
  readOnly: boolean,
  materialId: string
): MaterialTextCache | null {
  if (readOnly && !hasTable(db, 'material_text_cache')) return null
  return (
    (db
      .prepare(
        `SELECT ${cacheColumns(db, readOnly)} FROM material_text_cache WHERE material_id = ?`
      )
      .get(materialId) as unknown as MaterialTextCache | undefined) ?? null
  )
}

export function listMaterialTextCaches(db: DatabaseSync, readOnly: boolean): MaterialTextCache[] {
  if (readOnly && !hasTable(db, 'material_text_cache')) return []
  return db
    .prepare(`SELECT ${cacheColumns(db, readOnly)} FROM material_text_cache ORDER BY material_id`)
    .all() as unknown as MaterialTextCache[]
}

export function listIndexedMaterialIds(db: DatabaseSync, readOnly: boolean): string[] {
  if (readOnly && !hasTable(db, 'material_text_cache')) return []
  const columns = readOnly ? materialTextCacheColumnNames(db) : null
  return db
    .prepare(
      `SELECT material_id FROM material_text_cache WHERE ${cacheStatusColumn(columns)} = 'ok' ORDER BY material_id`
    )
    .all()
    .map((row) => String(row.material_id))
}

export function getMaterialTextPages(
  db: DatabaseSync,
  readOnly: boolean,
  materialId: string,
  pageStart: number,
  pageEnd: number
): ExtractedDocumentPage[] {
  if (readOnly && !hasTable(db, 'material_text_pages')) return []
  return db
    .prepare(
      `SELECT page_number AS pageNumber, text FROM material_text_pages
    WHERE material_id = ? AND page_number BETWEEN ? AND ? ORDER BY page_number`
    )
    .all(materialId, pageStart, pageEnd) as unknown as ExtractedDocumentPage[]
}

export function upsertMaterialTextCache(
  db: DatabaseSync,
  tx: TransactionRunner,
  input: MaterialTextCacheInput
): Pick<MaterialTextCache, 'pageCount' | 'totalChars'> {
  const { materialId, filePath, fileSize, fileMtimeMs, format, extractedAt, status } = input
  const pages =
    status === 'ok'
      ? input.pages.map(({ pageNumber, text }) => ({
          pageNumber,
          text: sanitizeMaterialText(text)
        }))
      : []
  const pageCount = pages.length
  const totalChars = pages.reduce((sum, page) => sum + page.text.length, 0)
  tx(() => {
    const hasVersion = hasExtractorVersionColumn(materialTextCacheColumnNames(db))
    db.prepare('DELETE FROM material_text_fts WHERE material_id = ?').run(materialId)
    db.prepare('DELETE FROM material_text_pages WHERE material_id = ?').run(materialId)
    db.prepare(
      `INSERT INTO material_text_cache
      (material_id, file_path, file_size, file_mtime_ms, format, status, page_count, total_chars, extracted_at${hasVersion ? ', extractor_version' : ''})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${hasVersion ? ', ?' : ''})
      ON CONFLICT(material_id) DO UPDATE SET file_path = excluded.file_path,
        file_size = excluded.file_size, file_mtime_ms = excluded.file_mtime_ms, format = excluded.format,
        status = excluded.status, page_count = excluded.page_count, total_chars = excluded.total_chars,
        extracted_at = excluded.extracted_at${hasVersion ? ', extractor_version = excluded.extractor_version' : ''}`
    ).run(
      materialId,
      filePath,
      fileSize,
      fileMtimeMs,
      format ?? '',
      status,
      pageCount,
      totalChars,
      extractedAt,
      ...(hasVersion ? [input.extractorVersion ?? DOCUMENT_EXTRACTOR_VERSION] : [])
    )
    const page = db.prepare(
      'INSERT INTO material_text_pages (material_id, page_number, text) VALUES (?, ?, ?)'
    )
    const fts = db.prepare(
      'INSERT INTO material_text_fts (material_id, page_number, text) VALUES (?, ?, ?)'
    )
    for (const { pageNumber, text } of pages) {
      page.run(materialId, pageNumber, text)
      fts.run(materialId, pageNumber, text)
    }
  })
  return { pageCount, totalChars }
}

export function deleteMaterialTextCache(db: DatabaseSync, materialId: string): void {
  db.prepare('DELETE FROM material_text_cache WHERE material_id = ?').run(materialId)
}

export function searchMaterialText(
  db: DatabaseSync,
  readOnly: boolean,
  options: MaterialTextSearch
): MaterialTextHit[] {
  const q = options.query.trim()
  if (!q || options.materialIds?.length === 0) return []
  const trigram = [...q].length >= 3 && !q.includes('\0')
  const table = trigram ? 'material_text_fts' : 'material_text_pages'
  if (readOnly && (!hasTable(db, table) || !hasTable(db, 'materials'))) return []
  const params: (string | number)[] = [trigram ? '"' + q.replace(/"/g, '""') + '"' : q]
  const conditions = [trigram ? 'material_text_fts MATCH ?' : 'instr(lower(p.text), lower(?)) > 0']
  if (options.courseId !== undefined) {
    conditions.push('m.course_id = ?')
    params.push(options.courseId)
  }
  if (options.materialId !== undefined) {
    conditions.push('m.id = ?')
    params.push(options.materialId)
  }
  if (options.materialIds !== undefined) {
    conditions.push('m.id IN (SELECT value FROM json_each(?))')
    params.push(JSON.stringify(options.materialIds))
  }
  params.push(Math.min(50, Math.max(1, Math.trunc(options.limit))))
  const rows = db
    .prepare(
      `SELECT m.id AS materialId, m.course_id AS courseId, m.name,
      p.page_number AS pageNumber,
      ${trigram ? "snippet(material_text_fts, 2, '', '', '…', 56)" : 'p.text'} AS snippet
      ${trigram ? ', p.text AS fullText' : ''}
    FROM ${table} p JOIN materials m ON m.id = p.material_id
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${trigram ? 'rank, ' : ''}m.id, p.page_number LIMIT ?`
    )
    .all(...params) as unknown as (MaterialTextHit & { fullText?: string })[]
  const query = q.toLowerCase()
  return rows.flatMap(({ fullText, ...row }) => {
    const original = fullText ?? row.snippet
    const safeText = sanitizeMaterialText(original)
    const at = safeText.toLowerCase().indexOf(query)
    if (at === -1) return []
    let snippet = row.snippet
    if (!trigram || original !== safeText) {
      snippet = safeText
      const start = Math.max(0, at - 90)
      const end = Math.min(snippet.length, at + q.length + 90)
      snippet =
        (start > 0 ? '…' : '') + snippet.slice(start, end) + (end < snippet.length ? '…' : '')
    }
    return [{ ...row, snippet: snippet.replace(/\s+/g, ' ').trim() }]
  })
}
