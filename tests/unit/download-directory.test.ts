import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveDownloadDirectory } from '../../src/main/portal/download-helpers'
import { StudyNextStore } from '../../src/main/storage/store'

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath } }))

let dataDir: string
let external: string
let downloads: string
let store: StudyNextStore

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'studynext-download-profile-'))
  external = mkdtempSync(join(tmpdir(), 'studynext-download-external-'))
  downloads = join(dataDir, 'downloads')
  getPath.mockImplementation((name: string) => (name === 'userData' ? dataDir : downloads))
  store = new StudyNextStore(':memory:')
  vi.stubEnv('STUDYNEXT_TEST_BACKGROUND', '0')
  vi.stubEnv('STUDYNEXT_DATA_DIR', dataDir)
  vi.stubEnv('STUDYNEXT_TEST_ALLOW_EXTERNAL_DOWNLOAD_DIR', '0')
})

afterEach(() => {
  store.close()
  vi.unstubAllEnvs()
  for (const dir of [dataDir, external]) rmSync(dir, { recursive: true, force: true })
})

describe('isolated download directory', () => {
  it('ignores an external path persisted in a cloned profile unless opted in', () => {
    const custom = join(external, 'real-profile-downloads')
    store.updateSettings({ downloadDirectory: custom })
    expect(resolveDownloadDirectory(store)).toBe(downloads)
    expect(existsSync(custom)).toBe(false)
    vi.stubEnv('STUDYNEXT_TEST_ALLOW_EXTERNAL_DOWNLOAD_DIR', '1')
    expect(resolveDownloadDirectory(store)).toBe(custom)
  })

  it('keeps a configured path inside the profile', () => {
    const custom = join(dataDir, 'configured')
    store.updateSettings({ downloadDirectory: custom })
    expect(resolveDownloadDirectory(store)).toBe(custom)
  })

  it('falls back for a configured junction and rejects an escaping default junction', () => {
    const custom = join(dataDir, 'configured')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(external, custom, linkType)
    store.updateSettings({ downloadDirectory: join(custom, 'nested') })
    expect(resolveDownloadDirectory(store, { create: false })).toBe(downloads)
    symlinkSync(external, downloads, linkType)
    expect(() => resolveDownloadDirectory(store)).toThrow('测试下载目录必须位于隔离数据目录内。')
    expect(existsSync(join(external, 'nested'))).toBe(false)
  })

  it('enforces containment in background mode without a data-dir override', () => {
    vi.stubEnv('STUDYNEXT_DATA_DIR', '')
    vi.stubEnv('STUDYNEXT_TEST_BACKGROUND', '1')
    store.updateSettings({ downloadDirectory: external })
    expect(resolveDownloadDirectory(store)).toBe(downloads)
  })
})
