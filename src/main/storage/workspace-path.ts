import { existsSync } from 'node:fs'
import { posix, win32 } from 'node:path'

export function isPathWithinDir(
  rootDir: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  const path = platform === 'win32' ? win32 : posix
  const root = path.resolve(rootDir)
  const candidate = path.resolve(candidatePath)
  const relative = path.relative(
    platform === 'win32' ? root.toLowerCase() : root,
    platform === 'win32' ? candidate.toLowerCase() : candidate
  )
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** Resolve a registered SQLite path without following it into another profile. */
export function resolveWorkspaceFilePath(
  dataDir: string,
  rawFilePath: string,
  options?: { existsSync?: (p: string) => boolean; platform?: NodeJS.Platform }
): string | null {
  const raw = rawFilePath.trim()
  if (!raw || raw.includes('\0')) return null

  const platform = options?.platform ?? process.platform
  const path = platform === 'win32' ? win32 : posix
  const root = path.resolve(dataDir)
  const isWithinRoot = (candidate: string): boolean => isPathWithinDir(root, candidate, platform)
  const windowsAbsolute = /^[a-z]:[\\/]|^\\\\/i.test(raw)
  if (!path.isAbsolute(raw) && !windowsAbsolute) {
    // Drive-relative paths are not portable relative paths (e.g. C:cache.sqlite).
    if (/^[a-z]:/i.test(raw)) return null
    const candidate = path.resolve(root, raw)
    return isWithinRoot(candidate) ? candidate : null
  }
  // Foreign Windows absolute paths must never be resolved relative to a POSIX cwd.
  if (path.isAbsolute(raw)) {
    const candidate = path.resolve(raw)
    if (isWithinRoot(candidate)) return candidate
  }

  const segments = raw.split(/[\\/]/)
  const base = segments.pop()
  const parentName = segments.pop()?.toLowerCase()
  if (!base || base === '.' || base === '..') return null
  const atRoot = path.join(root, base)
  const inWorkspaces = path.join(root, 'workspaces', base)
  const exists = options?.existsSync ?? existsSync
  let reanchored = inWorkspaces
  if (parentName !== 'workspaces') {
    if (exists(atRoot) || (!exists(inWorkspaces) && base.toLowerCase() === 'studynext.sqlite')) {
      reanchored = atRoot
    }
  }
  return isWithinRoot(reanchored) ? reanchored : null
}
