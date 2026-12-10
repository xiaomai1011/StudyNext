import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  fetchVerifiedPdfBytes,
  MAX_PDF_PREVIEW_BYTES,
  hasPdfMagicHeader,
  isAllowedPdfPreviewUrl,
  readLocalVerifiedPdfBytes
} from '../../src/main/materials/pdf-preview'

vi.mock('node:fs/promises', { spy: true })

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('in-app read-only PDF preview security & validation', () => {
  it('allows trusted chaoxing/xuexitong/cldisk HTTPS URLs and blocks unsafe ones', () => {
    expect(isAllowedPdfPreviewUrl('https://s3.cldisk.com/ananas/doc/sample.pdf')).toBe(true)
    expect(isAllowedPdfPreviewUrl('https://d0.ananas.chaoxing.com/download/abc.pdf')).toBe(true)
    expect(isAllowedPdfPreviewUrl('https://mooc1.xuexitong.com/files/lecture.pdf')).toBe(true)

    expect(isAllowedPdfPreviewUrl('http://s3.cldisk.com/ananas/doc/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('https://cldisk.com/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('https://evil.example.com/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('https://s3.cldisk.com.evil.com/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('https://user:pass@s3.cldisk.com/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('https://s3.cldisk.com:8443/sample.pdf')).toBe(false)
    expect(isAllowedPdfPreviewUrl('file:///C:/secret.pdf')).toBe(false)
  })

  it('validates %PDF- magic header including optional UTF-8 BOM and leading whitespace', () => {
    const plain = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n')
    expect(hasPdfMagicHeader(plain)).toBe(true)

    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, 0x20, 0x0a, ...plain])
    expect(hasPdfMagicHeader(withBom)).toBe(true)

    const html = new TextEncoder().encode('<!DOCTYPE html><html>login</html>')
    expect(hasPdfMagicHeader(html)).toBe(false)
    expect(hasPdfMagicHeader(new Uint8Array([0x25, 0x50]))).toBe(false)
  })

  it('fetches verified PDF bytes anonymously across allowed redirects and blocks redirect escapes', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n%StudyNext test\n%%EOF\n')
    const seenUrls: string[] = []
    const seenCredentials: Array<RequestCredentials | undefined> = []

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      seenUrls.push(url)
      seenCredentials.push(init?.credentials)
      if (url.includes('step1')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://s3.cldisk.com/final/lecture.pdf' }
        })
      }
      return new Response(pdfBytes, {
        status: 200,
        headers: { 'content-type': 'application/pdf' }
      })
    }

    const result = await fetchVerifiedPdfBytes(
      'https://d0.ananas.chaoxing.com/step1.pdf',
      mockFetch
    )
    expect(result.sizeBytes).toBe(pdfBytes.byteLength)
    expect(result.sourceUrl).toBe('https://s3.cldisk.com/final/lecture.pdf')
    expect(seenUrls).toEqual([
      'https://d0.ananas.chaoxing.com/step1.pdf',
      'https://s3.cldisk.com/final/lecture.pdf'
    ])
    expect(seenCredentials).toEqual(['omit', 'omit'])

    const escapeFetch: typeof fetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example.com/phish.pdf' }
      })

    await expect(
      fetchVerifiedPdfBytes('https://s3.cldisk.com/redirect.pdf', escapeFetch)
    ).rejects.toThrow(/非官方域名/)
  })

  it('rejects non-PDF error pages and oversized Content-Length responses', async () => {
    const htmlFetch: typeof fetch = async () =>
      new Response('<html><body>Expired</body></html>', { status: 200 })

    await expect(
      fetchVerifiedPdfBytes('https://s3.cldisk.com/expired.pdf', htmlFetch)
    ).rejects.toThrow(/不是有效的 PDF/)

    const hugeFetch: typeof fetch = async () =>
      new Response(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), {
        status: 200,
        headers: { 'content-length': String(50 * 1024 * 1024) }
      })

    await expect(
      fetchVerifiedPdfBytes('https://s3.cldisk.com/huge.pdf', hugeFetch)
    ).rejects.toThrow(/40 MB/)
  })

  it('rejects an oversized local PDF before reading any of its bytes', async () => {
    const read = vi.fn()
    const close = vi.fn()
    const stat = vi.fn(async () => ({ isFile: () => true, size: MAX_PDF_PREVIEW_BYTES + 1 }))
    vi.mocked(open).mockResolvedValueOnce({ read, close, stat } as unknown as Awaited<
      ReturnType<typeof open>
    >)
    await expect(readLocalVerifiedPdfBytes('oversized.pdf')).rejects.toMatchObject({
      code: 'PDF_PREVIEW_TOO_LARGE'
    })
    expect(open).toHaveBeenLastCalledWith('oversized.pdf', 'r')
    expect(stat).toHaveBeenCalledOnce()
    expect(read).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it('enforces the byte limit even when stat reports a smaller size', async () => {
    let bytesRead = 0
    const read = vi.fn(async (_buffer: Buffer, _offset: number, length: number) => {
      bytesRead += length
      return { bytesRead: length }
    })
    const close = vi.fn()
    const stat = vi.fn(async () => ({ isFile: () => true, size: 1024 }))
    vi.mocked(open).mockResolvedValueOnce({ read, close, stat } as unknown as Awaited<
      ReturnType<typeof open>
    >)
    await expect(readLocalVerifiedPdfBytes('growing.pdf')).rejects.toMatchObject({
      code: 'PDF_PREVIEW_TOO_LARGE'
    })
    expect(bytesRead).toBe(MAX_PDF_PREVIEW_BYTES + 1)
    expect(close).toHaveBeenCalledOnce()
  })

  it('reads verified local PDF files and rejects non-PDF local files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-pdf-preview-'))
    tempDirs.push(dir)

    const validPath = join(dir, 'slides.pdf')
    writeFileSync(validPath, '%PDF-1.6\nhello\n%%EOF\n', 'utf8')
    const valid = await readLocalVerifiedPdfBytes(validPath)
    expect(valid.sizeBytes).toBeGreaterThan(10)
    expect(valid.sourceUrl).toBe('')

    const invalidPath = join(dir, 'broken.pdf')
    writeFileSync(invalidPath, '<html>not pdf</html>', 'utf8')
    await expect(readLocalVerifiedPdfBytes(invalidPath)).rejects.toThrow(/不是有效的 PDF/)
  })
})
