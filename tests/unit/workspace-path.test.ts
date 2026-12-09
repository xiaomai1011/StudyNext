import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isPathWithinDir, resolveWorkspaceFilePath } from '../../src/main/storage/workspace-path'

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
      expect(resolveWorkspaceFilePath('/profile', raw, { platform: 'linux' })).toBeNull()
    }
  )

  it('normalizes relative paths and preserves contained absolute paths', () => {
    expect(
      resolveWorkspaceFilePath('/profile', ' sub/../active.sqlite ', { platform: 'linux' })
    ).toBe('/profile/active.sqlite')
    expect(
      resolveWorkspaceFilePath('/profile', '/profile/nested/active.sqlite', { platform: 'linux' })
    ).toBe('/profile/nested/active.sqlite')
    expect(
      resolveWorkspaceFilePath('C:\\Profile', 'c:\\PROFILE\\active.sqlite', { platform: 'win32' })
    ).toBe(win32.resolve('c:\\PROFILE\\active.sqlite'))
    expect(
      resolveWorkspaceFilePath('C:\\Profile', '..\\escape.sqlite', { platform: 'win32' })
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
      resolveWorkspaceFilePath('/profile', raw, {
        platform: 'linux',
        existsSync: (candidate) =>
          (atRoot && candidate === posix.join('/profile', base)) ||
          (underWorkspaces && candidate === posix.join('/profile', 'workspaces', base))
      })
    ).toBe(posix.join('/profile', expected))
  })

  it.each(['/old/workspaces/', 'C:\\old\\.', '\\\\server\\share\\..'])(
    'rejects external paths without a usable filename: %j',
    (raw) => {
      expect(resolveWorkspaceFilePath('/profile', raw, { platform: 'linux' })).toBeNull()
    }
  )
})
