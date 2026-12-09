import { redactDiagnosticText, redactUnipusCredentialText } from '@shared/diagnostics'
import { safeDisplayUrl } from '../portal/security'

export function stripUrlQuery(url: string): string {
  const display = safeDisplayUrl(url)
  try {
    const decoded = decodeURIComponent(display)
    return redactUnipusCredentialText(decoded) === decoded ? display : '[REDACTED]'
  } catch {
    return '[REDACTED]'
  }
}

/** Apply URL cleanup before redacting credential fields in free-text summaries. */
export function sanitizeBridgeText(text: string): string {
  return redactDiagnosticText(
    text.replace(/https?:\/\/[^\s，。！？；：、（）【】《》"'<>]+/gi, stripUrlQuery)
  )
}
