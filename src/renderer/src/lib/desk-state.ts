const ECHO_DISMISSED_PREFIX = 'studynext:score-echo-dismissed:'

function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function readDismissedScoreEchoIds(workspaceId: string): Set<string> {
  const raw = safeGet(`${ECHO_DISMISSED_PREFIX}${workspaceId}`)
  if (!raw) return new Set()
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set()
    return new Set(parsed.filter((item): item is string => typeof item === 'string').slice(0, 60))
  } catch {
    return new Set()
  }
}

export function dismissScoreEchoId(workspaceId: string, signature: string): Set<string> {
  const next = readDismissedScoreEchoIds(workspaceId)
  // Legacy ID-only entries remain readable but cannot hide an unversioned update.
  next.add(signature)
  const trimmed = [...next].slice(-60)
  safeSet(`${ECHO_DISMISSED_PREFIX}${workspaceId}`, JSON.stringify(trimmed))
  return new Set(trimmed)
}
