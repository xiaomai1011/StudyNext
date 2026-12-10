import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { openStartupWorkspace } from '../../src/main/startup-workspace'
import { StudyNextStore } from '../../src/main/storage/store'
import {
  isPathWithinDir,
  resolveWorkspaceFilePath,
  resolveWorkspacePathLexically
} from '../../src/main/storage/workspace-path'
import { resolveWorkspace } from '../../src/mcp/workspace'

describe('registry database path containment', () => {
  it('requires a strict descendant and compares Windows paths without case', () => {
    expect(isPathWithinDir('/profile', '/profile/file.sqlite', 'linux')).toBe(true)
    expect(isPathWithinDir('/profile', '/profile', 'linux')).toBe(false)
    expect(isPathWithinDir('/profile', '/profile-backup/file.sqlite', 'linux')).toBe(false)
    expect(isPathWithinDir('/profile', '/PROFILE/file.sqlite', 'linux')).toBe(false)
    expect(isPathWithinDir('C:\\Profile', 'c:\\PROFILE\\file.sqlite', 'win32')).toBe(true)
    expect(isPathWithinDir('C:\\Profile', 'D:\\Profile\\file.sqlite', 'win32')).toBe(false)
  })

  it.each(['../escape.sqlite', 'sub/../../escape.sqlite', '.', ' ', 'C:drive.sqlite', 'bad\0path'])(
    'rejects invalid relative paths: %j',
    (raw) => {
      expect(resolveWorkspacePathLexically('/profile', raw, { platform: 'linux' })).toBeNull()
    }
  )

  it('normalizes relative paths and preserves contained absolute paths', () => {
    expect(
      resolveWorkspacePathLexically('/profile', ' sub/../active.sqlite ', { platform: 'linux' })
    ).toBe('/profile/active.sqlite')
    expect(
      resolveWorkspacePathLexically('/profile', '/profile/nested/active.sqlite', {
        platform: 'linux'
      })
    ).toBe('/profile/nested/active.sqlite')
    expect(
      resolveWorkspacePathLexically('C:\\Profile', 'c:\\PROFILE\\active.sqlite', {
        platform: 'win32'
      })
    ).toBe(win32.resolve('c:\\PROFILE\\active.sqlite'))
    expect(
      resolveWorkspacePathLexically('C:\\Profile', '..\\escape.sqlite', { platform: 'win32' })
    ).toBeNull()
  })

  it.each([
    {
      raw: '/old/workspaces/a.sqlite',
      atRoot: true,
      underWorkspaces: true,
      expected: 'workspaces/a.sqlite'
    },
    {
      raw: 'C:\\old\\Workspaces\\a.sqlite',
      atRoot: false,
      underWorkspaces: false,
      expected: 'workspaces/a.sqlite'
    },
    {
      raw: '\\\\server\\share\\WORKSPACES\\a.sqlite',
      atRoot: false,
      underWorkspaces: false,
      expected: 'workspaces/a.sqlite'
    },
    { raw: '/old/cache/a.sqlite', atRoot: true, underWorkspaces: true, expected: 'a.sqlite' },
    {
      raw: '/old/cache/studynext.sqlite',
      atRoot: false,
      underWorkspaces: true,
      expected: 'workspaces/studynext.sqlite'
    },
    {
      raw: '/old/cache/STUDYNEXT.sqlite',
      atRoot: false,
      underWorkspaces: false,
      expected: 'STUDYNEXT.sqlite'
    },
    {
      raw: '/old/cache/a.sqlite',
      atRoot: false,
      underWorkspaces: false,
      expected: 'workspaces/a.sqlite'
    }
  ])('re-anchors $raw to $expected', ({ raw, atRoot, underWorkspaces, expected }) => {
    const base = posix.basename(raw.replaceAll('\\', '/'))
    expect(
      resolveWorkspacePathLexically('/profile', raw, {
        platform: 'linux',
        existsSync: (candidate) =>
          (atRoot && candidate === posix.join('/profile', base)) ||
          (underWorkspaces && candidate === posix.join('/profile', 'workspaces', base))
      })
    ).toBe(posix.join('/profile', expected))
  })

  it('rejects an external junction for registered and default SQLite paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'studynext-profile-'))
    const external = mkdtempSync(join(tmpdir(), 'studynext-external-'))
    const sentinel = join(external, 'local.sqlite')
    const link = join(root, 'workspaces')
    try {
      const db = new DatabaseSync(sentinel)
      try {
        db.exec("CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES ('untouched');")
      } finally {
        db.close()
      }
      const original = readFileSync(sentinel)
      symlinkSync(external, link, process.platform === 'win32' ? 'junction' : 'dir')
      expect(resolveWorkspaceFilePath(root, 'workspaces/local.sqlite')).toBeNull()
      expect(resolveWorkspaceFilePath(root, 'workspaces/new/deep.sqlite')).toBeNull()
      expect(() => resolveWorkspace(root)).toThrow('工作区数据库路径无效。')
      expect(() => openStartupWorkspace(root)).toThrow('工作区数据库路径无效。')
      expect(() => new StudyNextStore(join(link, 'new', 'deep.sqlite'), { dataDir: root })).toThrow(
        '工作区数据库路径无效。'
      )

      writeFileSync(
        join(root, 'account-workspaces.json'),
        JSON.stringify({
          version: 1,
          activeWorkspaceId: 'active',
          workspaces: [
            {
              id: 'active',
              accountId: 'account',
              platformUid: '1234',
              status: 'active',
              filePath: '/old/workspaces/local.sqlite'
            }
          ]
        }),
        'utf8'
      )
      expect(() => resolveWorkspace(root)).toThrow('工作区数据库路径无效。')
      expect(readFileSync(sentinel)).toEqual(original)
      expect(readdirSync(external)).toEqual(['local.sqlite'])
    } finally {
      rmSync(root, { recursive: true, force: true })
      rmSync(external, { recursive: true, force: true })
    }
  })

  it.each(['/old/workspaces/', 'C:\\old\\.', '\\\\server\\share\\..'])(
    'rejects external paths without a usable filename: %j',
    (raw) => {
      expect(resolveWorkspacePathLexically('/profile', raw, { platform: 'linux' })).toBeNull()
    }
  )
})
