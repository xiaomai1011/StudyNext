import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, posix } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'
import { getDocumentProxy } from 'unpdf'

export const DOCUMENT_EXTRACTOR_VERSION = 2

export type DocumentFormat = 'pdf' | 'pptx' | 'docx' | 'text'
export interface ExtractedDocumentPage {
  pageNumber: number
  text: string
}

interface DocumentMetadata {
  format: DocumentFormat
  pageCount: number
  fileSize: number
  fileMtimeMs: number
}

export type ExtractedDocumentResult =
  | (DocumentMetadata & { status: 'ok'; pages: ExtractedDocumentPage[]; totalChars: number })
  | (DocumentMetadata & { status: 'empty_text'; reason: string })
  | {
      status:
        | 'unsupported_format'
        | 'file_too_large'
        | 'corrupt_file'
        | 'file_not_found'
        | 'transient_error'
      reason: string
      format?: DocumentFormat
    }

const MIB = 1024 * 1024
const PAGE_CHARS = 4000
const MAX_PDF_PAGES = 500
const MAX_EXTRACTED_CHARS = 2_000_000
const MAX_ZIP_ENTRIES = 2000
const MAX_WANTED_XML_ENTRIES = 600
const TRANSIENT_IO_CODES = new Set([
  'EBUSY',
  'EAGAIN',
  'EACCES',
  'EPERM',
  'EMFILE',
  'ENFILE',
  'ETIMEDOUT',
  'EIO',
  'EXDEV'
])

class ExtractionLimitError extends Error {}

function extractionLimit(requested: number | undefined, cap: number): number {
  return requested !== undefined && Number.isSafeInteger(requested) && requested >= 0
    ? Math.min(requested, cap)
    : cap
}
const TEXT_EXTENSIONS = new Set(
  '.txt .md .markdown .csv .json .xml .yaml .yml .py .js .ts .tsx .jsx .java .c .cc .cpp .h .hpp .sql .html .css'.split(
    ' '
  )
)

function formatFor(filename: string): DocumentFormat | null {
  const ext = extname(filename).toLowerCase()
  if (ext === '.pdf' || ext === '.docx' || ext === '.pptx') return ext.slice(1) as DocumentFormat
  return TEXT_EXTENSIONS.has(ext) ? 'text' : null
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid document')
}

function virtualPages(blocks: Iterable<string>, consume: (chars: number) => void): string[] {
  const pages: string[] = []
  let page: string[] = []
  let chars = 0
  for (const block of blocks) {
    if (page.length && chars + block.length + 1 > PAGE_CHARS) {
      pages.push(page.join('\n'))
      page = []
      chars = 0
    }
    // A single long line/paragraph remains intact.
    const length = block.length + Number(page.length > 0)
    consume(length)
    chars += length
    page.push(block)
  }
  if (page.length || pages.length === 0) pages.push(page.join('\n'))
  return pages
}

function* lines(text: string): Iterable<string> {
  let start = 0
  let end = text.indexOf('\n')
  while (end !== -1) {
    yield text.slice(start, end)
    start = end + 1
    end = text.indexOf('\n', start)
  }
  yield text.slice(start)
}

function readOfficeXml(bytes: Buffer, wanted: (name: string) => boolean): Map<string, string> {
  const endSignature = 0x06054b50
  let end = bytes.length - 22
  const earliest = Math.max(0, end - 0xffff)
  for (; end >= earliest; end--) {
    if (
      bytes.readUInt32LE(end) === endSignature &&
      end + 22 + bytes.readUInt16LE(end + 20) === bytes.length
    )
      break
  }
  check(end >= earliest && bytes.readUInt32LE(end + 4) === 0)
  const count = bytes.readUInt16LE(end + 10)
  const directorySize = bytes.readUInt32LE(end + 12)
  const directoryStart = bytes.readUInt32LE(end + 16)
  check(
    count <= MAX_ZIP_ENTRIES &&
      bytes.readUInt16LE(end + 8) === count &&
      directoryStart + directorySize === end
  )

  const result = new Map<string, string>()
  let offset = directoryStart
  let total = 0
  for (let i = 0; i < count; i++) {
    check(offset + 46 <= end && bytes.readUInt32LE(offset) === 0x02014b50)
    const flags = bytes.readUInt16LE(offset + 8)
    const method = bytes.readUInt16LE(offset + 10)
    const crc = bytes.readUInt32LE(offset + 16)
    const compressed = bytes.readUInt32LE(offset + 20)
    const size = bytes.readUInt32LE(offset + 24)
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    const disk = bytes.readUInt16LE(offset + 34)
    const local = bytes.readUInt32LE(offset + 42)
    const next = offset + 46 + nameLength + extraLength + commentLength
    check(next <= end && disk === 0)
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength)
    const name = nameBytes.toString('utf8')
    offset = next
    if (!wanted(name)) continue
    check(result.size < MAX_WANTED_XML_ENTRIES)
    check(!result.has(name) && (flags & 0x2041) === 0 && (method === 0 || method === 8))
    total += size
    check(size <= 4 * MIB && total <= 24 * MIB)
    check(local + 30 <= directoryStart && bytes.readUInt32LE(local) === 0x04034b50)
    check(bytes.readUInt16LE(local + 6) === flags && bytes.readUInt16LE(local + 8) === method)
    check(bytes.readUInt16LE(local + 26) === nameLength)
    if (!(flags & 8)) {
      check(
        bytes.readUInt32LE(local + 14) === crc &&
          bytes.readUInt32LE(local + 18) === compressed &&
          bytes.readUInt32LE(local + 22) === size
      )
    }
    const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28)
    check(
      start + compressed <= directoryStart &&
        bytes.subarray(local + 30, local + 30 + nameLength).equals(nameBytes)
    )
    const data = bytes.subarray(start, start + compressed)
    const xml = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(size, 1) })
    check(xml.length === size && crc32(xml) === crc)
    result.set(name, decodeText(xml, 'xml'))
  }
  check(offset === end)
  return result
}

function decodeText(bytes: Buffer, kind: 'plain' | 'xml'): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  // UTF-16 commonly contains zero bytes; validate decoded characters instead.
  if (kind === 'plain' && encoding === 'utf-8') check(!bytes.includes(0))
  let text: string
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch (error) {
    if (kind !== 'plain' || encoding !== 'utf-8' || !(error instanceof TypeError)) throw error
    text = new TextDecoder('gb18030', { fatal: true }).decode(bytes)
  }
  if (kind === 'plain') check(!text.includes('\0'))
  return text
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeXml(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (entity, name: string) => {
    if (!name.startsWith('#')) return XML_ENTITIES[name] ?? entity
    const codePoint = name.startsWith('#x')
      ? Number.parseInt(name.slice(2), 16)
      : Number(name.slice(1))
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity
    return String.fromCodePoint(codePoint)
  })
}

function* paragraphs(xml: string, prefix: 'a' | 'w'): Iterable<string> {
  // Scan tags once instead of backtracking over unmatched paragraph starts.
  const tags = /<!--|<\?|<!\[CDATA\[|<(\/?)([aw]):(p|t|tab|br)(?=[\s/>])[^<>]*>/g
  let paragraph: string[] | undefined
  let textStart: number | undefined
  for (let match = tags.exec(xml); match !== null; match = tags.exec(xml)) {
    const marker = match[0]
    if (marker === '<!--' || marker === '<?' || marker === '<![CDATA[') {
      const close = marker === '<!--' ? '-->' : marker === '<?' ? '?>' : ']]>'
      const end = xml.indexOf(close, tags.lastIndex)
      check(end !== -1)
      if (textStart !== undefined) {
        paragraph?.push(decodeXml(xml.slice(textStart, match.index)))
        if (marker === '<![CDATA[') paragraph?.push(xml.slice(tags.lastIndex, end))
        textStart = end + close.length
      }
      tags.lastIndex = end + close.length
      continue
    }
    if (match[2] !== prefix) continue
    const closing = match[1] === '/'
    const selfClosing = match[0].endsWith('/>')
    switch (match[3]) {
      case 'p':
        if (paragraph) yield paragraph.join('')
        paragraph = closing || selfClosing ? undefined : []
        textStart = undefined
        break
      case 't':
        if (closing && textStart !== undefined)
          paragraph?.push(decodeXml(xml.slice(textStart, match.index)))
        textStart =
          !closing && !selfClosing && paragraph ? match.index + match[0].length : undefined
        break
      case 'tab':
      case 'br':
        if (!closing && prefix === 'w') paragraph?.push(match[3] === 'tab' ? '\t' : '\n')
    }
  }
}

const PRESENTATION = 'ppt/presentation.xml'
const PRESENTATION_RELS = 'ppt/_rels/presentation.xml.rels'
const SLIDE = /^ppt\/slides\/[^/]+\.xml$/
const NUMERIC_SLIDE = /^ppt\/slides\/slide(\d+)\.xml$/
const NOTES = /^ppt\/notesSlides\/[^/]+\.xml$/
const SLIDE_RELS = /^ppt\/slides\/_rels\/[^/]+\.xml\.rels$/

function* officeTags(xml: string, tag: RegExp): Iterable<Map<string, string>> {
  // Ignore markup examples inside XML comments, CDATA and processing instructions.
  const tokens = new RegExp('<!--|<\\?|<!\\[CDATA\\[|' + tag.source, 'g')
  for (let match = tokens.exec(xml); match !== null; match = tokens.exec(xml)) {
    const marker = match[0]
    const close =
      marker === '<!--' ? '-->' : marker === '<?' ? '?>' : marker === '<![CDATA[' ? ']]>' : ''
    if (close) {
      const end = xml.indexOf(close, tokens.lastIndex)
      check(end !== -1)
      tokens.lastIndex = end + close.length
      continue
    }
    const attrs = new Map<string, string>()
    for (const [, name, double, single] of marker.matchAll(
      /\s([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    )) {
      if (name) attrs.set(name, decodeXml(double ?? single ?? ''))
    }
    yield attrs
  }
}

function* relatedParts(
  xml: string,
  ownerPart: string,
  relationshipType: 'slide' | 'notesSlide',
  pathPattern: RegExp
): Iterable<[string, string]> {
  for (const attrs of officeTags(xml, /<(?:[\w.-]+:)?Relationship(?=[\s/>])[^<>]*>/)) {
    if (
      !attrs.get('Type')?.endsWith('/' + relationshipType) ||
      attrs.get('TargetMode') === 'External'
    )
      continue
    const id = attrs.get('Id')
    const target = attrs.get('Target')
    if (!id || !target || /[:\\?#]/.test(target)) continue
    const path = posix.resolve('/', posix.dirname(ownerPart), target).slice(1)
    if (pathPattern.test(path)) yield [id, path]
  }
}

function slideOrder(xml: Map<string, string>): string[] {
  const relationships = new Map(
    relatedParts(xml.get(PRESENTATION_RELS) ?? '', PRESENTATION, 'slide', SLIDE)
  )
  const ordered = new Set<string>()
  for (const attrs of officeTags(xml.get(PRESENTATION) ?? '', /<p:sldId(?=[\s/>])[^<>]*>/)) {
    const id = attrs.get('r:id')
    const path = id ? relationships.get(id) : undefined
    if (path && xml.has(path)) ordered.add(path)
  }
  if (ordered.size) return [...ordered]
  return [...xml.keys()]
    .flatMap((name) => {
      const number = NUMERIC_SLIDE.exec(name)?.[1]
      return number === undefined ? [] : [{ name, number: Number(number) }]
    })
    .sort((a, b) => a.number - b.number)
    .map(({ name }) => name)
}

function slideNotes(xml: Map<string, string>, slidePath: string): string {
  const rels = xml.get('ppt/slides/_rels/' + posix.basename(slidePath) + '.rels')
  if (rels !== undefined) {
    for (const [, path] of relatedParts(rels, slidePath, 'notesSlide', NOTES)) {
      const notes = xml.get(path)
      if (notes !== undefined) return notes
    }
    return ''
  }
  const suffix = NUMERIC_SLIDE.exec(slidePath)?.[1]
  return suffix === undefined ? '' : (xml.get('ppt/notesSlides/notesSlide' + suffix + '.xml') ?? '')
}

function joinParagraphs(xml: string, consume: (chars: number) => void): string {
  const parts: string[] = []
  for (const part of paragraphs(xml, 'a')) {
    consume(part.length + Number(parts.length > 0))
    parts.push(part)
  }
  return parts.join('\n').trim()
}

async function extract(
  bytes: Buffer,
  format: DocumentFormat,
  maxPages: number,
  maxExtractedChars: number,
  signal: AbortSignal | undefined
): Promise<string[]> {
  let total = 0
  const consume = (chars: number): void => {
    total += chars
    if (total > maxExtractedChars) throw new ExtractionLimitError('文档超出文本提取字符数限制。')
  }
  if (format === 'text')
    return virtualPages(lines(decodeText(bytes, 'plain').replace(/\r\n?/g, '\n')), consume)
  if (format === 'pdf') {
    check(bytes.subarray(0, 5).equals(Buffer.from('%PDF-')))
    const pdf = await getDocumentProxy(new Uint8Array(bytes), {
      stopAtErrors: true,
      useSystemFonts: false,
      useWasm: false
    })
    try {
      if (pdf.numPages > maxPages) throw new ExtractionLimitError('PDF 超出文本提取页数限制。')
      const pages: string[] = []
      signal?.throwIfAborted()
      for (let p = 1; p <= pdf.numPages; p++) {
        signal?.throwIfAborted()
        const page = await pdf.getPage(p)
        try {
          signal?.throwIfAborted()
          const { items } = await page.getTextContent()
          signal?.throwIfAborted()
          const parts: string[] = []
          for (const item of items) {
            if (!('str' in item)) continue
            consume(item.str.length + Number(item.hasEOL))
            if (item.str) parts.push(item.str)
            if (item.hasEOL) parts.push('\n')
          }
          pages.push(
            parts
              .join('')
              .replace(/[^\S\n]+/g, ' ')
              .replace(/ *\n */g, '\n')
              .trim()
          )
        } finally {
          page.cleanup()
        }
      }
      return pages
    } finally {
      await pdf.loadingTask.destroy()
    }
  }
  if (format === 'docx') {
    const xml = readOfficeXml(bytes, (name) => name === 'word/document.xml').get(
      'word/document.xml'
    )
    check(xml && /<w:document(?=[\s>])/.test(xml))
    return virtualPages(paragraphs(xml, 'w'), consume)
  }
  const xml = readOfficeXml(
    bytes,
    (name) =>
      name === PRESENTATION ||
      name === PRESENTATION_RELS ||
      SLIDE.test(name) ||
      SLIDE_RELS.test(name) ||
      NOTES.test(name)
  )
  const slides = slideOrder(xml)
  check(slides.length > 0)
  return slides.map((name) => {
    const body = xml.get(name)
    check(body && /<p:sld(?=[\s>])/.test(body))
    const text = joinParagraphs(body, consume)
    const notes = joinParagraphs(slideNotes(xml, name), consume)
    if (!notes) return text
    const label = (text ? '\n' : '') + '[讲稿备注]\n'
    consume(label.length)
    return text + label + notes
  })
}

export async function extractDocumentText(
  filePath: string,
  options?: {
    filenameHint?: string
    maxPages?: number
    maxExtractedChars?: number
    signal?: AbortSignal
  }
): Promise<ExtractedDocumentResult> {
  const signal = options?.signal
  signal?.throwIfAborted()
  const format =
    formatFor(options?.filenameHint ?? filePath) ??
    (options?.filenameHint && !extname(options.filenameHint) ? formatFor(filePath) : null)
  if (!format) return { status: 'unsupported_format', reason: '不支持该文件类型。' }
  let bytes: Buffer
  let fileSize: number
  let fileMtimeMs: number
  try {
    const file = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await file.stat()
      signal?.throwIfAborted()
      if (!stat.isFile()) return { status: 'file_not_found', reason: '未找到本地文件。' }
      fileSize = stat.size
      fileMtimeMs = stat.mtimeMs
      if (fileSize > (format === 'text' ? 10 : 40) * MIB) {
        return { status: 'file_too_large', format, reason: '文件超出文本提取大小限制。' }
      }
      bytes = Buffer.alloc(fileSize)
      let position = 0
      while (position < fileSize) {
        signal?.throwIfAborted()
        const length = Math.min(MIB, fileSize - position)
        const { bytesRead } = await file.read(bytes, position, length, position)
        if (bytesRead === 0) break
        position += bytesRead
      }
      signal?.throwIfAborted()
      const after = await file.stat()
      signal?.throwIfAborted()
      if (after.size !== fileSize || after.mtimeMs !== fileMtimeMs) {
        return {
          status: 'transient_error',
          format,
          reason: '文件在读取过程中发生变化，请稍后重试。'
        }
      }
      check(position === fileSize)
    } finally {
      await file.close()
    }
  } catch (error) {
    signal?.throwIfAborted()
    const code = (error as NodeJS.ErrnoException | null | undefined)?.code ?? ''
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(code)) {
      return { status: 'file_not_found', reason: '未找到本地文件。' }
    }
    if (TRANSIENT_IO_CODES.has(code)) {
      return {
        status: 'transient_error',
        format,
        reason: '文件暂时被占用或无法读取，请稍后重试。'
      }
    }
    return { status: 'corrupt_file', format, reason: '无法读取文本：文件损坏、不完整或无法访问。' }
  }

  try {
    signal?.throwIfAborted()
    const extracted = await extract(
      bytes,
      format,
      extractionLimit(options?.maxPages, MAX_PDF_PAGES),
      extractionLimit(options?.maxExtractedChars, MAX_EXTRACTED_CHARS),
      signal
    )
    signal?.throwIfAborted()
    const pages = extracted.map((text, index) => ({ pageNumber: index + 1, text }))
    const metadata = { format, pageCount: pages.length, fileSize, fileMtimeMs }
    if (!pages.some(({ text }) => text.trim())) {
      return { ...metadata, status: 'empty_text', reason: '文件没有可提取的文本层。' }
    }
    return {
      ...metadata,
      status: 'ok',
      pages,
      totalChars: pages.reduce((total, page) => total + page.text.length, 0)
    }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof ExtractionLimitError)
      return { status: 'file_too_large', format, reason: error.message }
    return { status: 'corrupt_file', format, reason: '无法读取文本：文件损坏、不完整或无法访问。' }
  }
}
