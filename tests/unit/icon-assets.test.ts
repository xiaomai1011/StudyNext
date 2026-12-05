import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import type { Configuration } from 'app-builder-lib'
import { getConfig } from 'app-builder-lib/out/util/config/load'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '../..')
const windowsIcon = 'build/icon.ico'
const canonicalIcon = 'resources/icon.png'
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')

function readAsset(path: string): Buffer {
  return readFileSync(join(root, path))
}

function readPngDimensions(png: Buffer): [number, number] {
  expect(png.subarray(0, 8)).toEqual(pngSignature)
  expect(png.readUInt32BE(8)).toBe(13)
  expect(png.toString('ascii', 12, 16)).toBe('IHDR')
  return [png.readUInt32BE(16), png.readUInt32BE(20)]
}

function verifyRgbaPng(png: Buffer, width: number, height: number): void {
  // Expect 8-bit RGBA with standard compression, filtering, and no interlacing.
  expect(png.subarray(24, 29)).toEqual(Buffer.from([8, 6, 0, 0, 0]))

  const imageData: Buffer[] = []
  let lastChunk = ''
  let offset = pngSignature.length
  while (offset < png.length && lastChunk !== 'IEND') {
    const length = png.readUInt32BE(offset)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    expect(dataEnd + 4).toBeLessThanOrEqual(png.length)
    expect(crc32(png.subarray(offset + 4, dataEnd))).toBe(png.readUInt32BE(dataEnd))
    lastChunk = png.toString('ascii', offset + 4, dataStart)
    if (lastChunk === 'IDAT') imageData.push(png.subarray(dataStart, dataEnd))
    if (lastChunk === 'IEND') expect(length).toBe(0)
    offset = dataEnd + 4
  }
  expect(lastChunk).toBe('IEND')
  expect(offset).toBe(png.length)
  const rowLength = 1 + 4 * width
  const pixels = inflateSync(Buffer.concat(imageData))
  expect(pixels.length).toBe(rowLength * height)
  for (let row = 0; row < height; row++) {
    expect(pixels.readUInt8(row * rowLength)).toBeLessThanOrEqual(4)
  }
}

describe('StudyNext icon assets', () => {
  it('ships the canonical icon, its build copies, and the 32px tray icon', () => {
    for (const path of [canonicalIcon, 'resources/tray.png', 'build/icon.png', windowsIcon]) {
      expect(existsSync(join(root, path)), path).toBe(true)
    }
    expect(existsSync(join(root, 'build/studynext-shortcut.ico'))).toBe(false)
    expect(readAsset('build/icon.png').equals(readAsset(canonicalIcon))).toBe(true)
    expect(readPngDimensions(readAsset('resources/tray.png'))).toEqual([32, 32])
  })

  it('contains the seven Windows icon sizes and a valid full-size PNG frame', () => {
    const ico = readAsset(windowsIcon)
    expect(ico.subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]))
    const frameCount = ico.readUInt16LE(4)
    const directoryEnd = 6 + frameCount * 16
    expect(directoryEnd).toBeLessThan(ico.length)
    const frames = Array.from({ length: frameCount }, (_, index) => {
      const entry = 6 + index * 16
      const width = ico.readUInt8(entry) || 256
      const height = ico.readUInt8(entry + 1) || 256
      const length = ico.readUInt32LE(entry + 8)
      const offset = ico.readUInt32LE(entry + 12)
      expect(height).toBe(width)
      expect(length).toBeGreaterThan(0)
      expect(offset).toBeGreaterThanOrEqual(directoryEnd)
      expect(offset + length).toBeLessThanOrEqual(ico.length)
      return { width, length, offset }
    })
    expect(frames.map(({ width }) => width).sort((a, b) => a - b)).toEqual([
      16, 24, 32, 48, 64, 128, 256
    ])

    const fullSize = frames.find(({ width }) => width === 256)
    if (!fullSize) throw new Error('Missing full-size ICO frame')
    const png = ico.subarray(fullSize.offset, fullSize.offset + fullSize.length)
    const [width, height] = readPngDimensions(png)
    expect([width, height]).toEqual([256, 256])
    expect([width, height]).toEqual(readPngDimensions(readAsset(canonicalIcon)))
    verifyRgbaPng(png, width, height)
  })

  it('uses the same ICO for the executable, installer, uninstaller, and installer header', async () => {
    const config = await getConfig<Configuration>(
      {
        projectDir: root,
        configFilename: 'electron-builder',
        packageKey: 'build',
        packageMetadata: null
      },
      'electron-builder.yml'
    )
    expect(config?.result.win?.icon).toBe(windowsIcon)
    expect(config?.result.nsis).toMatchObject({
      installerIcon: windowsIcon,
      uninstallerIcon: windowsIcon,
      installerHeaderIcon: windowsIcon
    })
  })

  it.each(['customInstall', 'customUnInstall'])('refreshes the Windows shell in %s', (macro) => {
    const installer = readAsset('build/installer.nsh').toString('utf8')
    const body = installer.match(
      new RegExp(`^!macro ${macro}\\r?\\n([\\s\\S]*?)^!macroend\\b`, 'm')
    )?.[1]
    expect(body?.trimEnd()).toMatch(
      /System::Call 'shell32::SHChangeNotify\(i 0x8000000, i 0, p 0, p 0\)'$/
    )
  })

  it('keeps the legacy drawing code out of the generator', () => {
    const generator = readAsset('scripts/generate-icons.py').toString('utf8')
    expect(generator).not.toMatch(/graduation cap|open book/i)
  })
})
