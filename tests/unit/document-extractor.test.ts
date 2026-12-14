import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractDocumentText } from '../../src/main/materials/document-extractor'

vi.mock('node:fs/promises', { spy: true })

function zip(entries: Array<{ name: string; text: string | Buffer; size?: number }>): Buffer {
  const local: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name)
    const data = typeof entry.text === 'string' ? Buffer.from(entry.text) : entry.text
    const compressed = deflateRawSync(data)
    const size = entry.size ?? data.length
    const checksum = crc32(data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(checksum, 14)
    header.writeUInt32LE(compressed.length, 18)
    header.writeUInt32LE(size, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, name, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(checksum, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(size, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    directory.push(central, name)
    offset += header.length + name.length + compressed.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(
    directory.reduce((sum, part) => sum + part.length, 0),
    12
  )
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...directory, end])
}

function pdf(pages: readonly string[]): string {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      pages.map((_, i) => 4 + i * 2 + ' 0 R').join(' ') +
      '] /Count ' +
      pages.length +
      ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((content, i) => [
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (5 + i * 2) +
        ' 0 R >>',
      '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
    ])
  ]
  let file = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = file.length
    file += index + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return String(offset).padStart(10, '0') + ' 00000 n \n'
  })
  const start = file.length
  return (
    file +
    'xref\n0 ' +
    (objects.length + 1) +
    '\n0000000000 65535 f \n' +
    offsets.join('') +
    'trailer\n<< /Size ' +
    (objects.length + 1) +
    ' /Root 1 0 R >>\nstartxref\n' +
    start +
    '\n%%EOF\n'
  )
}

describe('bounded document extraction', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'studynext-document-'))
  })
  afterEach(() => {
    vi.clearAllMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  function fixture(name: string, data: string | Buffer) {
    const path = join(dir, name)
    writeFileSync(path, data)
    return path
  }

  it('does not open the file when extraction is already aborted', async () => {
    const path = fixture('before-open.txt', 'not read')
    const reason = new Error('cancelled')
    await expect(extractDocumentText(path, { signal: AbortSignal.abort(reason) })).rejects.toBe(
      reason
    )
    expect(open).not.toHaveBeenCalled()
  })

  it('stops between read chunks, closes the file, and propagates abort', async () => {
    const path = fixture('during-read.txt', Buffer.alloc(2 * 1024 * 1024))
    const file = await open(path, 'r')
    const controller = new AbortController()
    const reason = new Error('cancelled during read')
    const read = vi.spyOn(file, 'read').mockImplementationOnce(async () => {
      controller.abort(reason)
      return { bytesRead: 1024 * 1024, buffer: Buffer.alloc(0) }
    })
    const close = vi.spyOn(file, 'close')
    vi.mocked(open).mockResolvedValueOnce(file)

    await expect(extractDocumentText(path, { signal: controller.signal })).rejects.toBe(reason)
    expect(read).toHaveBeenCalledExactlyOnceWith(expect.any(Buffer), 0, 1024 * 1024, 0)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['EBUSY', 'EAGAIN', 'EACCES', 'EPERM', 'EMFILE', 'ENFILE', 'ETIMEDOUT', 'EIO', 'EXDEV'])(
    'reports %s from open as transient and can retry',
    async (code) => {
      const path = fixture('retry.txt', 'readable after retry')
      vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error(code), { code }))

      await expect(extractDocumentText(path)).resolves.toEqual({
        status: 'transient_error',
        format: 'text',
        reason: '文件暂时被占用或无法读取，请稍后重试。'
      })
      await expect(extractDocumentText(path)).resolves.toMatchObject({ status: 'ok' })
    }
  )

  it.each(['stat', 'read'] as const)(
    'reports a transient %s error and closes the file',
    async (method) => {
      const path = fixture('io-error.txt', 'text')
      const file = await open(path, 'r')
      vi.spyOn(file, method).mockRejectedValueOnce(Object.assign(new Error('EIO'), { code: 'EIO' }))
      const close = vi.spyOn(file, 'close')
      vi.mocked(open).mockResolvedValueOnce(file)

      await expect(extractDocumentText(path)).resolves.toMatchObject({
        status: 'transient_error',
        format: 'text'
      })
      expect(close).toHaveBeenCalledTimes(1)
    }
  )

  it.each(['size', 'mtimeMs'] as const)(
    'reports a change in file %s during reading as transient',
    async (field) => {
      const path = fixture('changing.txt', 'text')
      const file = await open(path, 'r')
      const before = await file.stat()
      const after = await file.stat()
      after[field] += field === 'size' ? -1 : 1
      vi.spyOn(file, 'stat').mockResolvedValueOnce(before).mockResolvedValueOnce(after)
      if (field === 'size') {
        // A truncated file can reach EOF before the number of bytes from the first stat.
        vi.spyOn(file, 'read').mockResolvedValueOnce({ bytesRead: 0, buffer: Buffer.alloc(0) })
      }
      vi.mocked(open).mockResolvedValueOnce(file)

      await expect(extractDocumentText(path)).resolves.toEqual({
        status: 'transient_error',
        format: 'text',
        reason: '文件在读取过程中发生变化，请稍后重试。'
      })
    }
  )

  it('reads PDF pages in order and distinguishes documents without text', async () => {
    const text = fixture(
      'report.pdf',
      pdf([
        'BT /F1 12 Tf 20 30 Td (First    page) Tj ET',
        'BT /F1 12 Tf 20 30 Td (Second page) Tj ET'
      ])
    )
    expect(await extractDocumentText(text)).toMatchObject({
      status: 'ok',
      format: 'pdf',
      pageCount: 2,
      pages: [
        { pageNumber: 1, text: 'First page' },
        { pageNumber: 2, text: 'Second page' }
      ]
    })
    expect(await extractDocumentText(fixture('empty.pdf', pdf(['q Q'])))).toMatchObject({
      status: 'empty_text',
      format: 'pdf',
      pageCount: 1
    })
    expect(await extractDocumentText(fixture('fake.pdf', 'not a PDF'))).toMatchObject({
      status: 'corrupt_file'
    })
  })

  it('rejects PDFs over the page cap and stops at the cumulative page text budget', async () => {
    const page = 'BT /F1 12 Tf 20 30 Td (First page) Tj ET'
    const tooMany = fixture('too-many.pdf', pdf(Array<string>(501).fill(page)))
    expect(await extractDocumentText(tooMany)).toMatchObject({
      status: 'file_too_large',
      reason: expect.stringContaining('页数')
    })
    const path = fixture('budget.pdf', pdf([page, page]))
    expect(await extractDocumentText(path, { maxExtractedChars: 12 })).toMatchObject({
      status: 'file_too_large',
      reason: expect.stringContaining('字符数')
    })
    expect(await extractDocumentText(path, { maxExtractedChars: 20 })).toMatchObject({
      status: 'ok',
      totalChars: 20
    })
  })

  it('applies the cumulative text budget to text, DOCX and PPTX', async () => {
    const files = [
      fixture('budget.txt', 'alpha\nbeta'),
      fixture(
        'budget.docx',
        zip([
          {
            name: 'word/document.xml',
            text: '<w:document><w:p><w:t>alpha</w:t></w:p><w:p><w:t>beta</w:t></w:p></w:document>'
          }
        ])
      ),
      fixture(
        'budget.pptx',
        zip([
          { name: 'ppt/slides/slide1.xml', text: '<p:sld><a:p><a:t>alpha</a:t></a:p></p:sld>' },
          { name: 'ppt/slides/slide2.xml', text: '<p:sld><a:p><a:t>beta</a:t></a:p></p:sld>' }
        ])
      )
    ]
    for (const file of files)
      expect(await extractDocumentText(file, { maxExtractedChars: 8 })).toMatchObject({
        status: 'file_too_large'
      })
  })

  it('normalizes UTF BOMs and paginates on line boundaries', async () => {
    const line = '甲'.repeat(2500)
    const path = fixture(
      'random-name',
      Buffer.from('\ufeff' + line + '\r\n第二行' + line, 'utf16le')
    )
    expect(await extractDocumentText(path, { filenameHint: 'code.TS' })).toMatchObject({
      status: 'ok',
      format: 'text',
      totalChars: 5003,
      pages: [
        { pageNumber: 1, text: line },
        { pageNumber: 2, text: '第二行' + line }
      ]
    })
    const be = Buffer.from('\ufeff课件', 'utf16le').swap16()
    expect(await extractDocumentText(fixture('notes.md', be))).toMatchObject({
      status: 'ok',
      pages: [{ pageNumber: 1, text: '课件' }]
    })
  })

  it.each([
    ['GBK', 'd6d0cec4', '中文'],
    ['GB18030', 'd6d0cec495328236', '中文𠀀']
  ])('decodes %s plain text', async (_, hex, expected) => {
    const path = fixture('chinese.txt', Buffer.from(hex, 'hex'))
    await expect(extractDocumentText(path)).resolves.toMatchObject({
      status: 'ok',
      format: 'text',
      pages: [{ pageNumber: 1, text: expected }]
    })
  })

  it.each([
    ['UTF-8 bytes', Buffer.from('text\0binary')],
    ['GBK bytes', Buffer.from('d6d000cec4', 'hex')],
    ['UTF-16 text', Buffer.from('\ufeff课\0件', 'utf16le')]
  ])('rejects NUL in %s as corrupt plain text', async (_, bytes) => {
    const path = fixture('binary.txt', bytes)
    await expect(extractDocumentText(path)).resolves.toMatchObject({
      status: 'corrupt_file',
      format: 'text'
    })
  })

  it('does not use the GB18030 fallback for Office XML', async () => {
    const path = fixture(
      'gbk.docx',
      zip([
        {
          name: 'word/document.xml',
          text: Buffer.concat([
            Buffer.from('<w:document><w:p><w:t>'),
            Buffer.from('d6d0cec4', 'hex'),
            Buffer.from('</w:t></w:p></w:document>')
          ])
        }
      ])
    )
    await expect(extractDocumentText(path)).resolves.toMatchObject({ status: 'corrupt_file' })
  })

  it('extracts ordered slides with runs, numeric entities, and speaker notes', async () => {
    const wrap = (text: string) => '<p:sld><a:p><a:t>' + text + '</a:t></a:p></p:sld>'
    const path = fixture(
      'slides.pptx',
      zip([
        { name: 'ppt/slides/slide10.xml', text: wrap('后 &lt; &apos;') },
        { name: 'ppt/slides/slide2.xml', text: wrap('先 &amp; &#x4E2D; &#25991;') },
        {
          name: 'ppt/notesSlides/notesSlide2.xml',
          text: '<p:notes><a:p><a:t>备</a:t><a:t>注 &quot;一&quot;</a:t></a:p></p:notes>'
        }
      ])
    )
    expect(await extractDocumentText(path)).toMatchObject({
      status: 'ok',
      format: 'pptx',
      pageCount: 2,
      pages: [
        { pageNumber: 1, text: '先 & 中 文\n[讲稿备注]\n备注 "一"' },
        { pageNumber: 2, text: "后 < '" }
      ]
    })
  })

  it('follows PPTX display order and speaker-note relationships instead of file suffixes', async () => {
    const xml = (tag: string, text: string) =>
      '<p:' + tag + '><a:p><a:t>' + text + '</a:t></a:p></p:' + tag + '>'
    const rel = (id: string, type: string, target: string) =>
      `<Relationship Target='${target}' Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Id="${id}"/>`
    const path = fixture(
      'presentation.pptx',
      zip([
        {
          name: 'ppt/presentation.xml',
          text: '<p:presentation><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId r:id="rId1" id="257"/></p:sldIdLst></p:presentation>'
        },
        {
          name: 'ppt/_rels/presentation.xml.rels',
          text:
            '<Relationships>' +
            rel('rId1', 'slide', '/ppt/slides/slide1.xml') +
            rel('rId2', 'slide', './slides/slide2.xml') +
            '</Relationships>'
        },
        { name: 'ppt/slides/slide1.xml', text: xml('sld', 'slide-one') },
        { name: 'ppt/slides/slide2.xml', text: xml('sld', 'slide-two') },
        { name: 'ppt/slides/_rels/slide1.xml.rels', text: '<Relationships/>' },
        {
          name: 'ppt/slides/_rels/slide2.xml.rels',
          text:
            '<Relationships>' +
            rel('rId3', 'notesSlide', '../notesSlides/notesSlide1.xml') +
            '</Relationships>'
        },
        { name: 'ppt/notesSlides/notesSlide1.xml', text: xml('notes', 'paired-notes') },
        { name: 'ppt/notesSlides/notesSlide2.xml', text: xml('notes', 'wrong-by-suffix') }
      ])
    )
    expect(await extractDocumentText(path)).toMatchObject({
      status: 'ok',
      pages: [
        { pageNumber: 1, text: 'slide-two\n[讲稿备注]\npaired-notes' },
        { pageNumber: 2, text: 'slide-one' }
      ]
    })
  })

  it('extracts DOCX paragraphs, inline tabs and breaks', async () => {
    const path = fixture(
      'notes.docx',
      zip([
        {
          name: 'word/document.xml',
          text: '<w:document><w:body><w:p><w:r><w:t>第</w:t><w:tab/><w:t>一</w:t><w:br/><w:t>段</w:t></w:r></w:p><w:p><w:t>第二段</w:t></w:p></w:body></w:document>'
        }
      ])
    )
    expect(await extractDocumentText(path)).toMatchObject({
      status: 'ok',
      format: 'docx',
      pages: [{ pageNumber: 1, text: '第\t一\n段\n第二段' }]
    })
  })

  const slideXml = '<p:sld><a:p><a:t>课件</a:t></a:p></p:sld>'
  const mediaEntries = (count: number) =>
    Array.from({ length: count }, (_, i) => ({ name: 'ppt/media/ignored-' + i, text: '' }))

  it('extracts a slide from a PPTX with 600 ignored media entries', async () => {
    const path = fixture(
      'media.pptx',
      zip([...mediaEntries(600), { name: 'ppt/slides/slide1.xml', text: slideXml }])
    )
    await expect(extractDocumentText(path)).resolves.toMatchObject({
      status: 'ok',
      pages: [{ pageNumber: 1, text: '课件' }]
    })
  })

  it('rejects PPTX archives exceeding the total or wanted ZIP entry cap', async () => {
    const media = fixture(
      'too-many-media.pptx',
      zip([...mediaEntries(2000), { name: 'ppt/slides/slide1.xml', text: slideXml }])
    )
    const slides = fixture(
      'too-many-slides.pptx',
      zip(
        Array.from({ length: 601 }, (_, i) => ({
          name: 'ppt/slides/slide' + (i + 1) + '.xml',
          text: slideXml
        }))
      )
    )
    await expect(extractDocumentText(media)).resolves.toMatchObject({ status: 'corrupt_file' })
    await expect(extractDocumentText(slides)).resolves.toMatchObject({ status: 'corrupt_file' })
  })

  it('rejects oversize files and ZIPs with excessive or forged sizes', async () => {
    const path = fixture('large.txt', '')
    truncateSync(path, 10 * 1024 * 1024 + 1)
    expect(await extractDocumentText(path)).toMatchObject({ status: 'file_too_large' })
    const doc = (text: string, size?: number) =>
      fixture(
        'oversized.docx',
        zip([{ name: 'word/document.xml', text, ...(size === undefined ? {} : { size }) }])
      )
    expect(await extractDocumentText(doc('x'.repeat(4 * 1024 * 1024 + 1)))).toMatchObject({
      status: 'corrupt_file'
    })
    expect(await extractDocumentText(doc('x'.repeat(50_000), 10))).toMatchObject({
      status: 'corrupt_file'
    })
    const slides = fixture(
      'slides.pptx',
      zip(
        Array.from({ length: 7 }, (_, i) => ({
          name: 'ppt/slides/slide' + i + '.xml',
          text: 'x'.repeat(4 * 1024 * 1024)
        }))
      )
    )
    expect(await extractDocumentText(slides)).toMatchObject({ status: 'corrupt_file' })
  })

  it('distinguishes missing files from unsupported formats', async () => {
    expect(await extractDocumentText(join(dir, 'missing.txt'))).toMatchObject({
      status: 'file_not_found'
    })
    expect(await extractDocumentText(join(dir, 'missing.zip'))).toMatchObject({
      status: 'unsupported_format'
    })
  })
})
