import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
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

/** Check the real target, or its deepest existing ancestor before creation. */
export function isPathCanonicallyWithinDir(rootDir: string, candidatePath: string): boolean {
  const root = resolve(rootDir)
  const candidate = resolve(candidatePath)
  if (!isPathWithinDir(root, candidate)) return false
  try {
    const canonicalRoot = realpathSync.native(root)
    if (!statSync(canonicalRoot).isDirectory()) return false
    for (let current = candidate; isPathWithinDir(root, current); current = dirname(current)) {
      // Unlike stat, lstat notices dangling symlinks; don't treat them as missing.
      if (!lstatSync(current, { throwIfNoEntry: false })) continue
      const canonical = realpathSync.native(current)
      if (current !== candidate && !statSync(canonical).isDirectory()) return false
      return isPathWithinDir(canonicalRoot, canonical)
    }
    // The deepest existing ancestor is the profile root itself.
    return true
  } catch {
    return false
  }
}

export function assertWorkspacePath(dataDir: string, filePath: string): void {
  if (!isPathCanonicallyWithinDir(dataDir, filePath)) {
    throw new Error('工作区数据库路径无效。')
  }
}

/** Re-anchor copied registry paths before checking them on the local filesystem. */
export function resolveWorkspacePathLexically(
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

export function resolveWorkspaceFilePath(dataDir: string, rawFilePath: string): string | null {
  const candidate = resolveWorkspacePathLexically(dataDir, rawFilePath)
  return candidate !== null && isPathCanonicallyWithinDir(dataDir, candidate) ? candidate : null
}
