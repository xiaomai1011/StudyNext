import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const { parseSyncArgs, validateTargetDir, verifyAsarMatch } = createRequire(__filename)(
  '../../scripts/sync-desktop.cjs'
) as {
  parseSyncArgs: (
    args: string[],
    env: { STUDYNEXT_DESKTOP_DIR?: string }
  ) => { targetDir: string; skipBuild: boolean; noShortcuts: boolean }
  validateTargetDir: (
    targetDir: string,
    paths: { repoRoot: string; localAppData: string }
  ) => string
  verifyAsarMatch: (sourceDir: string, targetDir: string) => string
}

describe('parseSyncArgs', () => {
  it('defaults to D:\\StudyNext', () => {
    expect(parseSyncArgs([], {})).toEqual({
      targetDir: 'D:\\StudyNext',
      skipBuild: false,
      noShortcuts: false
    })
  })

  it('uses the configured directory when --dir is absent', () => {
    expect(parseSyncArgs([], { STUDYNEXT_DESKTOP_DIR: 'E:\\Apps\\StudyNext' }).targetDir).toBe(
      'E:\\Apps\\StudyNext'
    )
  })

  it('preserves spaces and lets --dir override the environment', () => {
    expect(
      parseSyncArgs(['--skip-build', '--dir', 'D:\\My Apps\\StudyNext', '--no-shortcuts'], {
        STUDYNEXT_DESKTOP_DIR: 'E:\\StudyNext'
      })
    ).toEqual({ targetDir: 'D:\\My Apps\\StudyNext', skipBuild: true, noShortcuts: true })
  })

  it('rejects unknown flags and missing directory arguments', () => {
    expect(() => parseSyncArgs(['--unknown'], {})).toThrow(/未知参数/)
    expect(() => parseSyncArgs(['--dir'], {})).toThrow(/--dir/)
    expect(() => parseSyncArgs(['--dir', '--skip-build'], {})).toThrow(/--dir/)
  })
})

describe('validateTargetDir', () => {
  const paths = {
    repoRoot: 'D:\\git-space\\StudyNext',
    localAppData: 'C:\\Users\\Test\\AppData\\Local'
  }

  it.each([
    'D:\\',
    'D:\\StudyNext\\..',
    '\\\\server\\share',
    'StudyNext',
    'D:StudyNext',
    '\\StudyNext',
    '\\\\?\\D:\\StudyNext'
  ])('rejects unsafe or non-fully-qualified path %j', (target) => {
    expect(() => validateTargetDir(target, paths)).toThrow()
  })

  it.each([
    'C:\\Users\\Test\\AppData\\Local\\StudyNext',
    'C:/Users/Test/AppData/Local/STUDYNEXT/workspaces',
    'C:\\Users\\Test\\AppData\\Local',
    'D:\\git-space\\StudyNext',
    'D:\\git-space\\StudyNext\\release\\win-unpacked',
    'D:\\git-space'
  ])('rejects path %j overlapping protected directories', (target) => {
    expect(() => validateTargetDir(target, paths)).toThrow(/不得与/)
  })

  it('accepts and normalizes a separate installation directory', () => {
    expect(validateTargetDir('D:\\StudyNext', paths)).toBe('D:\\StudyNext')
    expect(validateTargetDir('D:/Apps/StudyNext/', paths)).toBe('D:\\Apps\\StudyNext')
  })
})

describe('verifyAsarMatch', () => {
  const roots: string[] = []

  function makeAsar(contents: string) {
    const root = mkdtempSync(join(tmpdir(), 'studynext-sync-'))
    roots.push(root)
    mkdirSync(join(root, 'resources'))
    writeFileSync(join(root, 'resources', 'app.asar'), contents)
    return root
  }

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  it('returns the source SHA-256 for an identical copy', () => {
    const source = makeAsar('asar')
    const target = makeAsar('asar')
    expect(verifyAsarMatch(source, target)).toBe(createHash('sha256').update('asar').digest('hex'))
  })

  it('rejects a target with different content even when the lengths match', () => {
    const source = makeAsar('asar1')
    const target = makeAsar('asar2')
    expect(() => verifyAsarMatch(source, target)).toThrow(/SHA-256/)
  })

  it('rejects a missing target archive', () => {
    const source = makeAsar('asar')
    const target = makeAsar('asar')
    rmSync(join(target, 'resources', 'app.asar'))
    expect(() => verifyAsarMatch(source, target)).toThrow(/ENOENT/)
  })
})

it('does not enable elevation in the assisted per-user NSIS configuration', () => {
  const config = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
  const nsis = /^nsis:\r?\n((?:[ \t]+[^\r\n]*\r?\n)+)/m.exec(config)?.[1]
  expect(nsis).toMatch(/^[ \t]+perMachine: false\r?$/m)
  expect(nsis).toMatch(/^[ \t]+allowElevation: false\r?$/m)
})
