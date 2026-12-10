import { open } from 'node:fs/promises'
import { isAllowedPortalUrl } from '../portal/security'
import { UserFacingError } from '../lib/errors'

export const MAX_PDF_PREVIEW_BYTES = 40 * 1024 * 1024
const PDF_FETCH_TIMEOUT_MS = 20_000
const MAX_PDF_REDIRECTS = 5
const ANANAS_PDF_REFERER = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const // %PDF-

export interface VerifiedPdfPayload {
  bytes: Uint8Array
  sizeBytes: number
  sourceUrl: string
}

/**
 * 校验 PDF 预览下载地址：
 * - 严格要求 HTTPS、默认端口、不含用户名密码；
 * - 仅允许学习通官方域（chaoxing.com / xuexitong.com）或 ananas 官方 CDN 域（*.cldisk.com）；
 * - 独立于登录 Portal 的 `ALLOWED_PORTAL_HOSTS`，绝不向第三方 CDN 暴露学习通登录态 Cookie。
 */
export function isAllowedPdfPreviewUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return false
    if (url.port !== '') return false
    if (url.username || url.password) return false
    const host = url.hostname.toLowerCase()
    if (host.endsWith('.cldisk.com') && host.length > '.cldisk.com'.length) return true
    return isAllowedPortalUrl(url.toString())
  } catch {
    return false
  }
}

export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.length < PDF_MAGIC.length) return false
  // 容忍极少数 PDF 开头带 UTF-8 BOM 或前导空白
  let offset = 0
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3
  }
  while (offset < Math.min(bytes.length, 32)) {
    const b = bytes[offset]
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
      offset += 1
    } else {
      break
    }
  }
  if (offset + PDF_MAGIC.length > bytes.length) return false
  for (let i = 0; i < PDF_MAGIC.length; i += 1) {
    if (bytes[offset + i] !== PDF_MAGIC[i]) return false
  }
  return true
}

/**
 * 以匿名只读方式拉取并校验 PDF 字节流，用于应用内隔离只读预览。
 * - 逐跳校验重定向白名单，防止开放重定向逃逸；
 * - 强制大小上限（40 MB）与 `%PDF-` 魔数校验，防止 HTML 错误页被当成 PDF 渲染。
 */
export async function fetchVerifiedPdfBytes(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<VerifiedPdfPayload> {
  let currentUrl = rawUrl.trim()
  if (!isAllowedPdfPreviewUrl(currentUrl)) {
    throw new UserFacingError(
      'PDF_PREVIEW_URL_BLOCKED',
      '该 PDF 预览地址不在受信任的官方域范围内。'
    )
  }

  let response: Response | null = null
  for (let hop = 0; hop <= MAX_PDF_REDIRECTS; hop += 1) {
    let nextRes: Response
    try {
      nextRes = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: {
          Accept: 'application/pdf,*/*;q=0.8',
          Referer: ANANAS_PDF_REFERER
        },
        signal: AbortSignal.timeout(PDF_FETCH_TIMEOUT_MS)
      })
    } catch (error) {
      const aborted = error instanceof Error && error.name === 'TimeoutError'
      throw new UserFacingError(
        'PDF_PREVIEW_FETCH_FAILED',
        aborted
          ? 'PDF 预览加载超时，请重试或下载到本地查看。'
          : 'PDF 预览请求失败，请检查网络或下载到本地查看。'
      )
    }

    if (nextRes.status >= 300 && nextRes.status < 400) {
      const location = nextRes.headers.get('location')
      if (!location) {
        throw new UserFacingError('PDF_PREVIEW_REDIRECT_INVALID', 'PDF 预览重定向地址无效。')
      }
      let resolved: string
      try {
        resolved = new URL(location, currentUrl).toString()
      } catch {
        throw new UserFacingError('PDF_PREVIEW_REDIRECT_INVALID', 'PDF 预览重定向地址无效。')
      }
      if (!isAllowedPdfPreviewUrl(resolved)) {
        throw new UserFacingError(
          'PDF_PREVIEW_URL_BLOCKED',
          'PDF 预览跳转到非官方域名，已拦截；如需查看请下载到本地。'
        )
      }
      currentUrl = resolved
      continue
    }

    response = nextRes
    break
  }

  if (!response) {
    throw new UserFacingError(
      'PDF_PREVIEW_REDIRECT_LIMIT',
      'PDF 预览重定向次数过多，请下载到本地查看。'
    )
  }
  if (!response.ok) {
    throw new UserFacingError(
      'PDF_PREVIEW_HTTP_ERROR',
      `PDF 预览加载失败（HTTP ${response.status}），可尝试下载到本地查看。`
    )
  }

  const contentLength = Number(response.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_PDF_PREVIEW_BYTES) {
    throw new UserFacingError(
      'PDF_PREVIEW_TOO_LARGE',
      '该 PDF 文件超过 40 MB 在线预览上限，请下载到本地使用系统阅读器查看。'
    )
  }

  const buffer = await readBoundedBytes(response, MAX_PDF_PREVIEW_BYTES)
  if (!hasPdfMagicHeader(buffer)) {
    throw new UserFacingError(
      'PDF_PREVIEW_INVALID_CONTENT',
      '返回内容不是有效的 PDF 文档（可能链接已过期或需要重新同步），请重试或下载查看。'
    )
  }

  return {
    bytes: buffer,
    sizeBytes: buffer.byteLength,
    sourceUrl: currentUrl
  }
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) {
    const ab = await response.arrayBuffer()
    if (ab.byteLength > maxBytes) {
      throw new UserFacingError(
        'PDF_PREVIEW_TOO_LARGE',
        '该 PDF 文件超过 40 MB 在线预览上限，请下载到本地使用系统阅读器查看。'
      )
    }
    return new Uint8Array(ab)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new UserFacingError(
          'PDF_PREVIEW_TOO_LARGE',
          '该 PDF 文件超过 40 MB 在线预览上限，请下载到本地使用系统阅读器查看。'
        )
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

function localPdfTooLarge(): UserFacingError {
  return new UserFacingError(
    'PDF_PREVIEW_TOO_LARGE',
    '该本地 PDF 超过 40 MB 应用内预览上限，请点击「打开本地文件」用系统阅读器查看。'
  )
}

async function readBoundedLocalPdf(savePath: string): Promise<Uint8Array> {
  const handle = await open(savePath, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error('Not a regular file')
    if (stat.size > MAX_PDF_PREVIEW_BYTES) throw localPdfTooLarge()

    const chunks: Buffer[] = []
    let total = 0
    const chunkSize = 64 * 1024
    while (true) {
      // Read at most one byte beyond the limit to detect growth after stat().
      const chunk = Buffer.allocUnsafe(Math.min(chunkSize, MAX_PDF_PREVIEW_BYTES + 1 - total))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > MAX_PDF_PREVIEW_BYTES) throw localPdfTooLarge()
      // Keep only the bytes read, without retaining a larger buffer for a short read.
      chunks.push(bytesRead === chunk.length ? chunk : Buffer.from(chunk.subarray(0, bytesRead)))
    }
    const raw = Buffer.concat(chunks, total)
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } finally {
    await handle.close()
  }
}

/** 读取本机已下载的受登记 PDF 文件用于应用内只读预览。 */
export async function readLocalVerifiedPdfBytes(savePath: string): Promise<VerifiedPdfPayload> {
  let bytes: Uint8Array
  try {
    bytes = await readBoundedLocalPdf(savePath)
  } catch (error) {
    if (error instanceof UserFacingError) throw error
    throw new UserFacingError('PDF_LOCAL_NOT_FOUND', '本地 PDF 文件不存在或已被移动，请重新下载。')
  }
  if (!hasPdfMagicHeader(bytes)) {
    throw new UserFacingError(
      'PDF_PREVIEW_INVALID_CONTENT',
      '本地文件不是有效的 PDF 文档，请用系统默认应用打开或重新下载。'
    )
  }
  return {
    bytes,
    sizeBytes: bytes.byteLength,
    sourceUrl: ''
  }
}
