/** Node SQLite exposes numeric result codes, including extended codes. */
export function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if ('errcode' in error && typeof error.errcode === 'number') {
    const primaryCode = error.errcode & 0xff
    if (primaryCode === 5 || primaryCode === 6) return true
  }
  if (
    'code' in error &&
    typeof error.code === 'string' &&
    /^SQLITE_(BUSY|LOCKED)(?:_|$)/.test(error.code)
  ) {
    return true
  }
  return (
    'message' in error &&
    typeof error.message === 'string' &&
    /\bSQLITE_(?:BUSY|LOCKED)(?:_\w+)?\b|\bdatabase(?: table| schema)? is (?:busy|locked)\b/i.test(
      error.message
    )
  )
}
