const IPC_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/
const IPC_ERROR_PREFIX_RE = /^\[SN_ERR:([A-Z][A-Z0-9_]{1,63})\]\s*/
const IPC_ERROR_MARKER_RE = /^(?:\s*\[SN_ERR:[^\]\r\n]*\]\s*)+/
const IPC_INVOKE_PREFIX_RE = /^Error invoking remote method ['"][^'"]+['"]:\s*/i
const ERROR_NAME_PREFIX_RE = /^(?:[A-Za-z_$][\w$]*)?Error:\s*/

export interface ParsedIpcError {
  code: string | null
  message: string
}

export function encodeIpcErrorMessage(code: string, message: string): string {
  if (!IPC_ERROR_CODE_PATTERN.test(code)) return message
  return `[SN_ERR:${code}] ${message.replace(IPC_ERROR_MARKER_RE, '')}`
}

export function parseIpcError(error: unknown): ParsedIpcError {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const directCode = error && typeof error === 'object' && 'code' in error ? error.code : null

  let message = raw.trim()
  for (;;) {
    const prefix = IPC_INVOKE_PREFIX_RE.exec(message) ?? ERROR_NAME_PREFIX_RE.exec(message)
    if (!prefix) break
    message = message.slice(prefix[0].length)
  }

  const wirePrefix = IPC_ERROR_PREFIX_RE.exec(message)
  if (wirePrefix) message = message.slice(wirePrefix[0].length)

  return {
    code:
      wirePrefix?.[1] ??
      (typeof directCode === 'string' && IPC_ERROR_CODE_PATTERN.test(directCode)
        ? directCode
        : null),
    message
  }
}

export function getIpcErrorCode(error: unknown): string | null {
  return parseIpcError(error).code
}

export function hasIpcErrorCode(error: unknown, code: string): boolean {
  return getIpcErrorCode(error) === code
}
