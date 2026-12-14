import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
import { blake2b } from '@noble/hashes/blake2.js'

const integrity = createRequire(__filename)('../../scripts/release-integrity.cjs') as {
  createReleaseManifest: (releaseDir: string, version: string, now?: Date) => ReleaseManifest
  verifyReleaseArtifacts: (input: {
    releaseDir: string
    version: string
    manifest: unknown
    requireManifest?: boolean
  }) => {
    ok: boolean
    checks: Array<{ label: string; ok: boolean; detail: string }>
    actual: {
      mcpBundle: ActualFile | null
      reminderCompanion: ActualFile | null
    }
  }
}

interface ActualFile {
  path: string
  size: number
  sha256: string
}

type ManifestFile = Omit<ActualFile, 'path'> & { file: string }

interface ReleaseManifest {
  schemaVersion: number
  version: string
  generatedAt: string
  installer: ManifestFile
  blockmap: ManifestFile
  extraResources?: { mcpBundle: ManifestFile; reminderCompanion: ManifestFile }
}

const VERSION = '0.5.0'
const MCP_FILE = 'resources/mcp/studynext-mcp.cjs'
const REMINDER_FILE = 'resources/companion/studynext-reminder.exe'
const roots: string[] = []

function makeBlockmap(...blocks: Buffer[]): Buffer {
  const checksums = blocks.map((block) =>
    Buffer.from(blake2b(block, { dkLen: 18 })).toString('base64')
  )
  return gzipSync(
    Buffer.from(
      JSON.stringify({
        version: '2',
        files: [{ name: 'file', offset: 0, checksums, sizes: blocks.map((block) => block.length) }]
      })
    )
  )
}

function makeReleaseDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'studynext-release-'))
  roots.push(root)
  mkdirSync(join(root, 'win-unpacked', 'resources', 'mcp'), { recursive: true })
  mkdirSync(join(root, 'win-unpacked', 'resources', 'companion'), { recursive: true })
  const installer = Buffer.from('MZ' + 'installer')
  writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe`), installer)
  writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe.blockmap`), makeBlockmap(installer))
  writeFileSync(join(root, 'win-unpacked', 'StudyNext.exe'), Buffer.from('MZ' + 'unpacked'))
  writeFileSync(join(root, 'win-unpacked', 'resources', 'app.asar'), Buffer.from('asar'))
  writeFileSync(join(root, 'win-unpacked', MCP_FILE), 'module.exports = {}')
  writeFileSync(join(root, 'win-unpacked', REMINDER_FILE), 'MZreminder')
  return root
}

function check(root: string, manifest: unknown) {
  return integrity.verifyReleaseArtifacts({ releaseDir: root, version: VERSION, manifest })
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('hardens packaged Electron fuses while retaining packaged smoke test and file support', () => {
  const config = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
  const fuses = /^electronFuses:\r?\n((?:[ \t]+[^\r\n]*\r?\n)+)/m.exec(config)?.[1]
  expect(fuses).toMatch(/^[ \t]+runAsNode: false\r?$/m)
  expect(fuses).toMatch(/^[ \t]+enableCookieEncryption: true\r?$/m)
  expect(fuses).toMatch(/^[ \t]+enableNodeOptionsEnvironmentVariable: false\r?$/m)
  expect(fuses).toMatch(/^[ \t]+onlyLoadAppFromAsar: true\r?$/m)
  expect(fuses).not.toMatch(/^[ \t]+enableNodeCliInspectArguments: false\r?$/m)
  expect(fuses).not.toMatch(/^[ \t]+grantFileProtocolExtraPrivileges: false\r?$/m)
})

describe('release-integrity build manifest', () => {
  it('accepts a complete release with a matching build-time manifest', () => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const result = check(root, manifest)
    expect(result.ok).toBe(true)
    for (const [key, file] of [
      ['mcpBundle', MCP_FILE],
      ['reminderCompanion', REMINDER_FILE]
    ] as const) {
      const path = join(root, 'win-unpacked', file)
      const contents = readFileSync(path)
      const size = contents.length
      const sha256 = createHash('sha256').update(contents).digest('hex').toUpperCase()
      expect(manifest.extraResources?.[key]).toEqual({ file, size, sha256 })
      expect(result.actual[key]).toEqual({ path, size, sha256 })
    }
  })

  const resourceCases = [
    { file: MCP_FILE, label: 'mcp bundle' },
    { file: REMINDER_FILE, label: 'reminder companion' }
  ]

  it.each(resourceCases)('rejects a missing $label', ({ file, label }) => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const path = join(root, 'win-unpacked', file)
    rmSync(path)
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual({ label: `${label} exists`, ok: false, detail: path })
  })

  it.each(resourceCases)('rejects an empty $label', ({ file, label }) => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const path = join(root, 'win-unpacked', file)
    writeFileSync(path, '')
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual({ label: `${label} exists`, ok: false, detail: path })
  })

  it('rejects a reminder companion without an MZ header even if its hash matches', () => {
    const root = makeReleaseDir()
    const path = join(root, 'win-unpacked', REMINDER_FILE)
    writeFileSync(path, 'not-MZ')
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual({
      label: 'reminder companion has MZ header',
      ok: false,
      detail: path
    })
  })

  it.each(resourceCases)('detects tampering with the $label', ({ file, label }) => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const path = join(root, 'win-unpacked', file)
    const contents = readFileSync(path)
    writeFileSync(path, Buffer.concat([contents.subarray(0, -1), Buffer.from('!')]))
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(
      expect.objectContaining({ label: `${label} size matches build manifest`, ok: true })
    )
    expect(result.checks).toContainEqual(
      expect.objectContaining({ label: `${label} sha256 matches build manifest`, ok: false })
    )

    writeFileSync(path, contents.subarray(0, -1))
    expect(check(root, manifest).checks).toContainEqual(
      expect.objectContaining({ label: `${label} size matches build manifest`, ok: false })
    )
  })

  it('accepts a legacy manifest but still checks that both packaged resources are usable', () => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    delete manifest.extraResources
    expect(check(root, manifest).ok).toBe(true)

    const mcpPath = join(root, 'win-unpacked', MCP_FILE)
    const reminderPath = join(root, 'win-unpacked', REMINDER_FILE)
    rmSync(mcpPath)
    writeFileSync(reminderPath, 'not-MZ')
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual({ label: 'mcp bundle exists', ok: false, detail: mcpPath })
    expect(result.checks).toContainEqual({
      label: 'reminder companion has MZ header',
      ok: false,
      detail: reminderPath
    })
  })

  it.each([
    { field: 'file', value: 'studynext-mcp.cjs' },
    { field: 'size', value: 0 },
    { field: 'size', value: 1.5 },
    { field: 'sha256', value: 'a'.repeat(64) },
    { field: 'sha256', value: 'A'.repeat(63) }
  ])('rejects malformed extra resource metadata ($field = $value)', ({ field, value }) => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const result = check(root, {
      ...manifest,
      extraResources: {
        ...manifest.extraResources,
        mcpBundle: { ...manifest.extraResources?.mcpBundle, [field]: value }
      }
    })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        label: 'release manifest is valid',
        ok: false,
        detail: expect.stringContaining(`manifest.extraResources.mcpBundle.${field}`)
      })
    )
  })

  it.each([null, {}])('rejects incomplete extraResources metadata (%j)', (extraResources) => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const result = check(root, { ...manifest, extraResources })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(
      expect.objectContaining({
        label: 'release manifest is valid',
        ok: false,
        detail: expect.stringContaining('manifest.extraResources')
      })
    )
  })

  it.each(['', 'M'])('rejects a short MZ header (%j)', (header) => {
    const root = makeReleaseDir()
    writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe`), header)
    expect(check(root, null).checks).toContainEqual(
      expect.objectContaining({ label: 'installer has MZ header', ok: false })
    )
  })

  it('hashes consecutive blocks across read-chunk boundaries', () => {
    const root = makeReleaseDir()
    const blocks = [Buffer.from('MZ'), Buffer.alloc(1024 * 1024 + 13, 0x41), Buffer.from('tail')]
    const installer = Buffer.concat(blocks)
    writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe`), installer)
    writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe.blockmap`), makeBlockmap(...blocks))
    const manifest = integrity.createReleaseManifest(root, VERSION)
    expect(manifest.installer.sha256).toBe(
      createHash('sha256').update(installer).digest('hex').toUpperCase()
    )
    expect(check(root, manifest).ok).toBe(true)
  })

  it('rejects a release without a manifest', () => {
    const root = makeReleaseDir()
    const result = check(root, null)
    expect(result.ok).toBe(false)
    expect(result.checks.some((item) => item.label === 'release manifest exists' && !item.ok)).toBe(
      true
    )
  })

  it('rejects a truncated installer even when the manifest was generated before truncation', () => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    writeFileSync(join(root, `StudyNext-Setup-${VERSION}.exe`), Buffer.from('MZ'))
    const result = check(root, manifest)
    expect(result.ok).toBe(false)
    expect(
      result.checks.some(
        (item) => item.label === 'installer size matches build manifest' && !item.ok
      )
    ).toBe(true)
  })

  it('rejects a manifest with the wrong installer size or sha256', () => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    manifest.installer.size += 1
    expect(check(root, manifest).ok).toBe(false)

    const manifest2 = integrity.createReleaseManifest(root, VERSION)
    manifest2.installer.sha256 = '0'.repeat(64)
    expect(check(root, manifest2).ok).toBe(false)
  })

  it('rejects a mismatched blockmap and malformed checksum fields', () => {
    const root = makeReleaseDir()
    const manifest = integrity.createReleaseManifest(root, VERSION)
    const malformed = integrity.createReleaseManifest(root, VERSION)
    writeFileSync(
      join(root, `StudyNext-Setup-${VERSION}.exe.blockmap`),
      Buffer.from('different-blockmap')
    )
    expect(check(root, manifest).ok).toBe(false)

    malformed.blockmap.sha256 = 'not-a-sha256'
    expect(check(root, malformed).ok).toBe(false)
  })

  it('rejects malformed or non-covering blockmaps before generating a manifest', () => {
    const root = makeReleaseDir()
    const installerPath = join(root, `StudyNext-Setup-${VERSION}.exe`)
    const blockmapPath = join(root, `StudyNext-Setup-${VERSION}.exe.blockmap`)

    writeFileSync(blockmapPath, Buffer.from('not-gzip'))
    expect(() => integrity.createReleaseManifest(root, VERSION)).toThrow(/blockmap 校验失败/)

    const installer = Buffer.from('MZ' + 'another-installer')
    writeFileSync(installerPath, installer)
    writeFileSync(blockmapPath, makeBlockmap(Buffer.from('MZ' + 'wrong-installer')))
    expect(() => integrity.createReleaseManifest(root, VERSION)).toThrow(/blockmap 校验失败/)

    writeFileSync(blockmapPath, makeBlockmap(installer))
    writeFileSync(installerPath, Buffer.from('MZ'))
    expect(() => integrity.createReleaseManifest(root, VERSION)).toThrow(/blockmap 校验失败/)
  })
})
