import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

function paethPredictor(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft
  const da = Math.abs(estimate - left)
  const db = Math.abs(estimate - up)
  const dc = Math.abs(estimate - upLeft)
  if (da <= db && da <= dc) return left
  if (db <= dc) return up
  return upLeft
}

function decodeRgbaPng(png: Buffer, width: number, height: number): Buffer {
  const imageData: Buffer[] = []
  let lastChunk = ''
  let offset = pngSignature.length
  while (offset < png.length && lastChunk !== 'IEND') {
    const length = png.readUInt32BE(offset)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    const type = png.toString('ascii', offset + 4, dataStart)
    if (type === 'IDAT') imageData.push(png.subarray(dataStart, dataEnd))
    lastChunk = type
    offset = dataEnd + 4
  }
  const raw = inflateSync(Buffer.concat(imageData))
  const bpp = 4
  const stride = width * bpp
  const pixels = Buffer.alloc(stride * height)
  for (let row = 0; row < height; row++) {
    const filter = raw.readUInt8(row * (stride + 1))
    const source = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1))
    const target = pixels.subarray(row * stride, (row + 1) * stride)
    const previous = row > 0 ? pixels.subarray((row - 1) * stride, row * stride) : null
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? target.readUInt8(x - bpp) : 0
      const up = previous ? previous.readUInt8(x) : 0
      const upLeft = previous && x >= bpp ? previous.readUInt8(x - bpp) : 0
      let predictor = 0
      if (filter === 1) predictor = left
      else if (filter === 2) predictor = up
      else if (filter === 3) predictor = (left + up) >> 1
      else if (filter === 4) predictor = paethPredictor(left, up, upLeft)
      target.writeUInt8((source.readUInt8(x) + predictor) & 0xff, x)
    }
  }
  return pixels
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

  it('renders the obsidian squircle silhouette and dark titanium base', () => {
    const pixels = decodeRgbaPng(readAsset(canonicalIcon), 256, 256)
    const sample = (x: number, y: number): [number, number, number, number] => {
      const offset = (y * 256 + x) * 4
      return [
        pixels.readUInt8(offset),
        pixels.readUInt8(offset + 1),
        pixels.readUInt8(offset + 2),
        pixels.readUInt8(offset + 3)
      ]
    }
    const corners: Array<[number, number]> = [
      [0, 0],
      [255, 0],
      [0, 255],
      [255, 255]
    ]
    for (const [x, y] of corners) {
      expect(sample(x, y)[3], `corner ${x},${y}`).toBe(0)
    }
    expect(sample(128, 128)[3]).toBe(255)
    const bottom = sample(128, 240)
    expect(bottom[3]).toBe(255)
    expect(bottom[0] + bottom[1] + bottom[2]).toBeLessThan(160)
  })

  it('refreshes shell icon caches and pinned taskbar shortcuts during desktop sync', () => {
    const sync = readAsset('scripts/sync-desktop.cjs').toString('utf8')
    expect(sync).toContain('SHChangeNotify')
    expect(sync).toContain('User Pinned\\TaskBar\\StudyNext.lnk')
    expect(sync).toContain('ie4uinit.exe')
  })

  it('writes AppUserModel.ID, registers AppUserModelId, and removes hijacking Electron shortcuts', () => {
    const sync = readAsset('scripts/sync-desktop.cjs').toString('utf8')
    expect(sync).toContain('9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3')
    expect(sync).toContain('PropVariantClear')
    expect(sync).toContain('Marshal.ReleaseComObject')
    expect(sync).toContain('Software\\Classes\\AppUserModelId\\com.studynext.desktop')
    expect(sync).toContain("'IconUri'")
    expect(sync).toContain("'FF14161C'")
    expect(sync).toContain("Join-Path $programs 'Electron.lnk'")
    expect(sync).toContain('Remove-Item -LiteralPath $electronLink -Force')
  })

  it('registers and removes the AppUserModelId registry key in the NSIS installer', () => {
    const installer = readAsset('build/installer.nsh').toString('utf8')
    const install = installer.match(/^!macro customInstall\r?\n([\s\S]*?)^!macroend\b/m)?.[1] ?? ''
    const uninstall =
      installer.match(/^!macro customUnInstall\r?\n([\s\S]*?)^!macroend\b/m)?.[1] ?? ''
    expect(install).toContain(
      'WriteRegStr HKCU "Software\\Classes\\AppUserModelId\\com.studynext.desktop" "DisplayName" "StudyNext"'
    )
    expect(install).toContain(
      'WriteRegStr HKCU "Software\\Classes\\AppUserModelId\\com.studynext.desktop" "IconUri" "$INSTDIR\\resources\\icon.png"'
    )
    expect(install).toContain(
      'WriteRegStr HKCU "Software\\Classes\\AppUserModelId\\com.studynext.desktop" "IconBackgroundColor" "FF14161C"'
    )
    expect(uninstall).toContain(
      'DeleteRegKey HKCU "Software\\Classes\\AppUserModelId\\com.studynext.desktop"'
    )
  })

  it.skipIf(process.platform !== 'win32')(
    'writes System.AppUserModel.ID to a temporary shortcut with Windows PowerShell 5.1',
    () => {
      const sync = readAsset('scripts/sync-desktop.cjs').toString('utf8')
      const addTypeBlock = sync.match(/Add-Type -TypeDefinition @'[\s\S]*?\r?\n'@/)?.[0]
      expect(addTypeBlock).toBeTruthy()
      const tempDir = mkdtempSync(join(tmpdir(), 'studynext-aumid-'))
      try {
        const shortcutPath = join(tempDir, 'StudyNext.lnk')
        const quote = (value: string) => `'${value.replaceAll("'", "''")}'`
        const script = [
          "$ErrorActionPreference = 'Stop'",
          addTypeBlock,
          '$shell = New-Object -ComObject WScript.Shell',
          `$shortcut = $shell.CreateShortcut(${quote(shortcutPath)})`,
          "$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\\notepad.exe'",
          '$shortcut.Save()',
          `[StudyNext.ShortcutAppId]::SetAppUserModelId(${quote(shortcutPath)}, 'com.studynext.desktop')`,
          `$value = [StudyNext.ShortcutAppId]::GetAppUserModelId(${quote(shortcutPath)})`,
          'Write-Output $value'
        ].join('\n')
        const encoded = Buffer.from(script, 'utf16le').toString('base64')
        const result = spawnSync(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
          { encoding: 'utf8', timeout: 30000 }
        )
        expect(result.status, result.stderr || result.stdout).toBe(0)
        expect(result.stdout.trim()).toBe('com.studynext.desktop')
      } finally {
        rmSync(tempDir, { recursive: true, force: true })
      }
    }
  )
})
