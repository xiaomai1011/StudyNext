import { win32 } from 'node:path'

export function decodeDownloadFilename(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function downloadBasename(value: string): string | null {
  // Treat both styles of path separator alike, regardless of the host OS.
  const name = win32.basename(value.trim()).trim()
  return name && name !== '.' && name !== '..' ? name : null
}

export function extractContentDispositionFilename(
  header: string | string[] | undefined
): string | null {
  const values = typeof header === 'string' ? [header] : (header ?? [])
  let fallback: string | null = null
  for (const value of values) {
    const parameters = value.slice(value.indexOf(';') + 1)
    for (const match of parameters.matchAll(
      /(?:^|;)\s*([^;=\s]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))/g
    )) {
      const key = match[1]?.toLowerCase()
      const raw = (match[2]?.replace(/\\(["\\])/g, '$1') ?? match[3] ?? '').trim()
      if (key === 'filename*') {
        const encoded = /^utf-8'[^']*'(.*)$/i.exec(raw)?.[1]
        if (!encoded) continue
        try {
          const name = downloadBasename(decodeURIComponent(encoded))
          if (name) return name
        } catch {
          // A malformed extended value should not hide a valid plain filename.
        }
      } else if (key === 'filename') {
        fallback ??= downloadBasename(decodeDownloadFilename(raw))
      }
    }
  }
  return fallback
}
