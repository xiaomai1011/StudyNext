import { buildChaoxingUrl, OBJECT_ID_PATTERN, safeAnanasHttpsUrl } from './http'
import { asRecord, readFirstNonNegativeInt, readFirstString } from './parse-utils'
import type { AnanasPdfStatus, AnanasPdfStatusKind } from './types'

/**
 * 文档 / PDF 直链（`ananas/status/<objectId>`）地址构造与解析。
 */

export function buildAnanasStatusUrl(objectId: string): string | null {
  if (!OBJECT_ID_PATTERN.test(objectId)) return null
  return buildChaoxingUrl('mooc1.chaoxing.com', `/ananas/status/${objectId}`, [])
}

function normalizeAnanasStatus(value: string | null): AnanasPdfStatusKind {
  if (!value) return 'unknown'
  const normalized = value.trim().toLowerCase()
  if (normalized === 'success' || normalized === 'ok' || normalized === 'done') return 'success'
  if (
    normalized === 'converting' ||
    normalized === 'processing' ||
    normalized === 'pending' ||
    normalized === 'waiting' ||
    normalized === 'running'
  ) {
    return 'converting'
  }
  if (normalized === 'failed' || normalized === 'fail' || normalized === 'error') return 'failed'
  return 'unknown'
}

/**
 * 解析 `ananas/status/<objectId>` 的文档转换状态。
 * pdfUrl/downloadUrl 必须是允许白名单内的 HTTPS 地址，其他协议一律丢弃。
 * 缺少 objectId（且调用方未提供期望值）时返回 null。
 */
export function parseAnanasPdfStatus(
  raw: unknown,
  expectedObjectId?: string
): AnanasPdfStatus | null {
  const root = asRecord(raw)
  if (!root) return null
  const inner = asRecord(root.data)
  const record = inner ?? root

  const payloadObjectId =
    readFirstString(record, ['objectid', 'objectId', 'id']) ??
    readFirstString(root, ['objectid', 'objectId'])
  const fallbackObjectId =
    expectedObjectId && OBJECT_ID_PATTERN.test(expectedObjectId) ? expectedObjectId : null
  const objectId =
    payloadObjectId && OBJECT_ID_PATTERN.test(payloadObjectId) ? payloadObjectId : fallbackObjectId
  if (!objectId) return null

  const status = normalizeAnanasStatus(readFirstString(record, ['status', 'state', 'result']))
  const pdfUrl = safeAnanasHttpsUrl(
    readFirstString(record, ['pdf', 'pdfUrl', 'pdfurl', 'pdf_url', 'showPdf', 'showpdf'])
  )
  const downloadUrl = safeAnanasHttpsUrl(
    readFirstString(record, ['download', 'downloadUrl', 'downloadurl', 'download_url', 'src'])
  )
  const filename = readFirstString(record, ['filename', 'fileName', 'filename1', 'name'])
  const pageCount = readFirstNonNegativeInt(record, [
    'pages',
    'pageCount',
    'pagecount',
    'pageNum',
    'pagenum'
  ])
  const sizeBytes = readFirstNonNegativeInt(record, ['size', 'sizeBytes', 'sizebytes', 'length'])

  return {
    objectId,
    filename: filename ?? null,
    status,
    pdfUrl,
    downloadUrl,
    pageCount,
    sizeBytes
  }
}
