import { redactDiagnosticText, redactUnipusCredentialText } from './diagnostics'

const HTTP_URL = /https?:\/\/[^\s，。！？；：、（）【】《》"'<>`]+/gi
const CREDENTIAL_HEADER =
  /^[\t ]*(?:>[\t ]*)?(?:cookie|authorization|set-cookie)[\t ]*:[^\r\n]*(?:\r?\n[\t ]+[^\r\n]*)*(?:\r?\n|$)/gim
const CREDENTIAL_VALUE =
  /(?<![\p{L}\p{N}_-])((?:access_token|refresh_token|cx_p_token|p_auth_token|token|password|passwd|pwd|jsessionid|sessionid|_uid|workenc|stuenc|penc|openc|cookie|set-cookie|authorization)["']?[\t ]*[:=][\t ]*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|(?:bearer|basic|digest|token)[\t ]+[^\s,;&"']+|[^\s,;&"']+)/giu
const BEARER_TOKEN =
  /\b(Bearer)[\t ]+(?:eyJ[\w-]+(?:\.[\w-]+){2}|[A-Za-z0-9+/_=-]{24,})(?![\w.=-])/gi
const MATERIAL_BEARER_TOKEN = /\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi
const BASIC_TOKEN = /\bBasic[\t ]+([A-Za-z0-9+/]{8,}={0,2})(?![\w+/=])/gi

export function stripUrlQuery(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    parsed.username = ''
    parsed.password = ''
    parsed.search = ''
    parsed.hash = ''
    const decoded = decodeURIComponent(parsed.pathname)
    return redactUnipusCredentialText(decoded) === decoded ? parsed.href : null
  } catch {
    return null
  }
}

export function sanitizeTextForAgent(text: string): string {
  return redactUnipusCredentialText(text)
    .replace(CREDENTIAL_HEADER, '')
    .replace(HTTP_URL, (match: string) => {
      // Keep sentence punctuation and Markdown closing delimiters outside the URL.
      const suffix = match.match(/[)\],.!;]+$/)?.[0] ?? ''
      const url = suffix ? match.slice(0, -suffix.length) : match
      return (stripUrlQuery(url) ?? '[REDACTED]') + suffix
    })
    .replace(CREDENTIAL_VALUE, (match: string, prefix: string) => {
      // Apply the diagnostic redactor to the credential only. Treat quoted values as a whole.
      const header = 'Authorization: '
      return prefix + redactDiagnosticText(header + match.slice(prefix.length)).slice(header.length)
    })
    .replace(BEARER_TOKEN, '$1 [REDACTED]')
    .replace(BASIC_TOKEN, (match: string, encoded: string) => {
      try {
        return atob(encoded).includes(':') ? 'Basic [REDACTED]' : match
      } catch {
        return match
      }
    })
}

/** Use the same redaction for offline reads, cache writes, and search validation. */
export function sanitizeMaterialText(text: string): string {
  return redactDiagnosticText(
    sanitizeTextForAgent(text).replace(MATERIAL_BEARER_TOKEN, '$1 [REDACTED]')
  )
}
