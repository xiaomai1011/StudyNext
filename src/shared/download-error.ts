export type DownloadFailureCode =
  | 'auth_expired'
  | 'not_found'
  | 'rate_limited'
  | 'network'
  | 'timeout'
  | 'disk_permission'
  | 'disk_full'
  | 'url_blocked'
  | 'server_error'
  | 'cancelled'
  | 'interrupted'
  | 'unknown'

export interface DownloadFailureReason {
  code: DownloadFailureCode
  message: string
  retryable: boolean
  suggestion: string
}

const DEFAULT_FALLBACK = '下载失败或中断'
const MAX_SUMMARY_LENGTH = 200

const URL_PATTERN = /https?:\/\/[^\s，。！？；：、（）【】《》"'<>]+/gi
const SENSITIVE_PARAM_PATTERN =
  /([?&](?:token|sign|sig|auth|enc|enc2|key|cookie|session|ticket|password|pwd)=)[^&\s#，。！？；：、]*/gi

function stripUrlSecrets(text: string): string {
  const cleanedUrls = text.replace(URL_PATTERN, (rawUrl) => {
    const queryIdx = rawUrl.indexOf('?')
    const hashIdx = rawUrl.indexOf('#')
    let cut = rawUrl.length
    if (queryIdx >= 0 && queryIdx < cut) cut = queryIdx
    if (hashIdx >= 0 && hashIdx < cut) cut = hashIdx
    return rawUrl.slice(0, cut)
  })
  return cleanedUrls.replace(SENSITIVE_PARAM_PATTERN, '$1***')
}

function truncateSafely(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  let end = maxLength - 1
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1
    }
  }
  return `${text.slice(0, end)}…`
}

export function formatDownloadFailureSummary(reason: string | null | undefined): string {
  if (typeof reason !== 'string') return DEFAULT_FALLBACK
  const cleaned = stripUrlSecrets(reason)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return DEFAULT_FALLBACK
  return truncateSafely(cleaned, MAX_SUMMARY_LENGTH)
}

function collectErrorSignals(
  error: unknown,
  depth = 0
): {
  messages: string[]
  codes: string[]
  names: string[]
} {
  if (depth > 4 || error === null || error === undefined) {
    return { messages: [], codes: [], names: [] }
  }
  if (typeof error === 'string') {
    return { messages: [error], codes: [], names: [] }
  }
  if (typeof error !== 'object') {
    return { messages: [String(error)], codes: [], names: [] }
  }
  const obj = error as {
    message?: unknown
    code?: unknown
    name?: unknown
    cause?: unknown
  }
  const messages: string[] = []
  const codes: string[] = []
  const names: string[] = []
  if (typeof obj.message === 'string' && obj.message.trim()) messages.push(obj.message.trim())
  if (typeof obj.code === 'string' && obj.code.trim()) codes.push(obj.code.trim())
  if (typeof obj.name === 'string' && obj.name.trim()) names.push(obj.name.trim())
  if (obj.cause !== undefined && obj.cause !== error) {
    const nested = collectErrorSignals(obj.cause, depth + 1)
    messages.push(...nested.messages)
    codes.push(...nested.codes)
    names.push(...nested.names)
  }
  return { messages, codes, names }
}

function buildReason(code: DownloadFailureCode, detail?: string | null): DownloadFailureReason {
  switch (code) {
    case 'auth_expired':
      return {
        code,
        message: '登录状态已失效',
        retryable: false,
        suggestion: '请在设置中重新登录学习通，然后重试下载。'
      }
    case 'url_blocked':
      return {
        code,
        message: '下载链接无效、受限或不在官方域名内',
        retryable: false,
        suggestion: '请刷新课程资料列表，或前往学习通官方页面下载。'
      }
    case 'not_found':
      return {
        code,
        message: '文件不存在或已被移除',
        retryable: false,
        suggestion: '请刷新课程资料，确认该文件在学习通官方页面是否仍可访问。'
      }
    case 'rate_limited':
      return {
        code,
        message: '请求过于频繁，已被平台限流',
        retryable: true,
        suggestion: '请稍等片刻后重试下载，避免同时并发过多任务。'
      }
    case 'timeout':
      return {
        code,
        message: '下载连接超时',
        retryable: true,
        suggestion: '请检查网络连接后重试下载。'
      }
    case 'network':
      return {
        code,
        message: '网络连接异常',
        retryable: true,
        suggestion: '请检查网络或代理设置后点击重试。'
      }
    case 'disk_permission':
      return {
        code,
        message: '没有写入下载目录的权限',
        retryable: false,
        suggestion: '请在设置中更换可写的下载目录后重试。'
      }
    case 'disk_full':
      return {
        code,
        message: '磁盘空间不足，无法保存文件',
        retryable: false,
        suggestion: '请清理磁盘空间或更换下载目录后重试。'
      }
    case 'server_error':
      return {
        code,
        message: '学习通服务器暂时异常',
        retryable: true,
        suggestion: '平台服务暂时不可用，请稍后重试下载。'
      }
    case 'cancelled':
      return {
        code,
        message: '下载已取消',
        retryable: true,
        suggestion: '如需该文件，可重新发起下载。'
      }
    case 'interrupted':
      return {
        code,
        message: '下载传输中断',
        retryable: true,
        suggestion: '请点击重试继续下载，或在官方页面下载。'
      }
    case 'unknown': {
      const sanitized = detail ? formatDownloadFailureSummary(detail) : null
      const unhelpful =
        !sanitized ||
        sanitized === DEFAULT_FALLBACK ||
        /^(?:failed|error|unknown|download failed|network error)$/i.test(sanitized)
      return {
        code,
        message: unhelpful
          ? DEFAULT_FALLBACK
          : formatDownloadFailureSummary(`${DEFAULT_FALLBACK}：${sanitized}`),
        retryable: true,
        suggestion: '请重试下载，或前往学习通官方页面获取该文件。'
      }
    }
  }
}

function classifyHttpStatus(status: number): DownloadFailureCode | null {
  if (status === 401) return 'auth_expired'
  if (status === 403 || status === 418) return 'url_blocked'
  if (status === 404 || status === 410) return 'not_found'
  if (status === 408) return 'timeout'
  if (status === 429) return 'rate_limited'
  if (status >= 500 && status <= 599) return 'server_error'
  return null
}

function classifyFromErrorSignals(signals: {
  messages: string[]
  codes: string[]
  names: string[]
}): DownloadFailureCode | null {
  const joinedCodes = signals.codes.join(' ').toUpperCase()
  const joinedNames = signals.names.join(' ')
  const joinedText = `${joinedCodes} ${signals.messages.join(' ')}`

  if (/\bAbortError\b/i.test(joinedNames) || /\bERR_ABORTED\b/i.test(joinedText)) {
    return 'cancelled'
  }
  if (/\b(ENOSPC|EDQUOT)\b/i.test(joinedText) || /no space left|磁盘空间不足/i.test(joinedText)) {
    return 'disk_full'
  }
  if (
    /\b(EACCES|EPERM|EROFS)\b/i.test(joinedText) ||
    /permission denied|权限不足|无法写入/i.test(joinedText)
  ) {
    return 'disk_permission'
  }
  if (
    /\b(ETIMEDOUT|ESOCKETTIMEDOUT)\b/i.test(joinedText) ||
    /timed?\s*out|超时/i.test(joinedText)
  ) {
    return 'timeout'
  }
  if (/\b429\b|too many requests|限流|频繁/i.test(joinedText)) {
    return 'rate_limited'
  }
  if (/登录.*失效|未登录|重新登录|unauthorized|\b401\b/i.test(joinedText)) {
    return 'auth_expired'
  }
  if (/不在.*域名|未授权域名|链接已过期|链接失效|blocked|forbidden|\b403\b/i.test(joinedText)) {
    return 'url_blocked'
  }
  if (/不存在|已被删除|已被移除|not found|\b404\b/i.test(joinedText)) {
    return 'not_found'
  }
  if (/已取消|cancel(?:led|ed)/i.test(joinedText)) {
    return 'cancelled'
  }
  if (/连接中断|传输中断|incomplete|interrupted/i.test(joinedText)) {
    return 'interrupted'
  }
  if (
    /\b(ECONNRESET|ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_RESET)\b/i.test(
      joinedText
    ) ||
    /fetch failed|socket hang up|network/i.test(joinedText)
  ) {
    return 'network'
  }
  return null
}

export function classifyDownloadFailure(input: {
  error?: unknown
  httpStatus?: number | null
  state?: string | null
}): DownloadFailureReason {
  const state = input.state?.trim().toLowerCase() ?? ''
  if (state === 'cancelled' || state === 'canceled') return buildReason('cancelled')
  if (state === 'timeout') return buildReason('timeout')

  if (typeof input.httpStatus === 'number' && Number.isFinite(input.httpStatus)) {
    const httpCode = classifyHttpStatus(input.httpStatus)
    if (httpCode) return buildReason(httpCode)
  }

  const signals = collectErrorSignals(input.error)
  const errorCode = classifyFromErrorSignals(signals)
  if (errorCode) return buildReason(errorCode)

  if (state === 'interrupted') return buildReason('interrupted')

  return buildReason('unknown', signals.messages[0] ?? null)
}
