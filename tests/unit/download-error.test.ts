import { describe, expect, it } from 'vitest'
import {
  classifyDownloadFailure,
  formatDownloadFailureSummary,
  type DownloadFailureCode
} from '../../src/shared/download-error'

const HTTP_CASES: Array<{ status: number; code: DownloadFailureCode }> = [
  { status: 401, code: 'auth_expired' },
  { status: 403, code: 'url_blocked' },
  { status: 404, code: 'not_found' },
  { status: 410, code: 'not_found' },
  { status: 408, code: 'timeout' },
  { status: 418, code: 'url_blocked' },
  { status: 429, code: 'rate_limited' },
  { status: 500, code: 'server_error' },
  { status: 503, code: 'server_error' }
]

const ERROR_CASES: Array<{ message: string; code: DownloadFailureCode }> = [
  { message: 'EACCES: permission denied, open D:\\downloads\\a.pdf', code: 'disk_permission' },
  { message: 'ENOSPC: no space left on device', code: 'disk_full' },
  { message: 'ETIMEDOUT while downloading', code: 'timeout' },
  { message: 'fetch failed', code: 'network' },
  { message: 'ECONNRESET socket hang up', code: 'network' },
  { message: '429 Too Many Requests', code: 'rate_limited' },
  { message: '学习通登录状态已失效，请重新登录', code: 'auth_expired' },
  { message: '下载链接已过期', code: 'url_blocked' },
  { message: '文件不存在或已被删除', code: 'not_found' },
  { message: '连接中断，incomplete chunked read', code: 'interrupted' },
  { message: '下载已取消', code: 'cancelled' }
]

describe('classifyDownloadFailure', () => {
  it('maps HTTP statuses to stable failure codes', () => {
    for (const testCase of HTTP_CASES) {
      expect(classifyDownloadFailure({ httpStatus: testCase.status }).code).toBe(testCase.code)
    }
  })

  it('recognizes common error messages and OS error codes', () => {
    for (const testCase of ERROR_CASES) {
      expect(classifyDownloadFailure({ error: new Error(testCase.message) }).code).toBe(
        testCase.code
      )
    }
  })

  it('uses the declared download state before generic error text', () => {
    expect(
      classifyDownloadFailure({ state: 'cancelled', httpStatus: 500, error: new Error('boom') })
    ).toMatchObject({ code: 'cancelled', retryable: true })
    expect(classifyDownloadFailure({ state: 'interrupted' })).toMatchObject({
      code: 'interrupted'
    })
    expect(classifyDownloadFailure({ state: 'timeout' })).toMatchObject({ code: 'timeout' })
    expect(
      classifyDownloadFailure({
        error: Object.assign(new Error('aborted'), { name: 'AbortError' })
      })
    ).toMatchObject({ code: 'cancelled' })
  })

  it('treats a specific HTTP status as stronger evidence than a generic message', () => {
    expect(
      classifyDownloadFailure({ httpStatus: 429, error: new Error('network failure') })
    ).toMatchObject({ code: 'rate_limited', retryable: true })
    expect(
      classifyDownloadFailure({ httpStatus: 404, error: new Error('fetch failed') })
    ).toMatchObject({ code: 'not_found', retryable: false })
  })

  it('honours nested causes and object-shaped errors', () => {
    const nested = new Error('download failed', {
      cause: Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    })
    expect(classifyDownloadFailure({ error: nested }).code).toBe('disk_full')
    expect(
      classifyDownloadFailure({ error: { name: 'FetchError', message: 'getaddrinfo ENOTFOUND' } })
        .code
    ).toBe('network')
  })

  it('returns actionable copy with an honest retryable flag', () => {
    expect(classifyDownloadFailure({ httpStatus: 401 })).toEqual({
      code: 'auth_expired',
      message: '登录状态已失效',
      retryable: false,
      suggestion: '请在设置中重新登录学习通，然后重试下载。'
    })
    const unknown = classifyDownloadFailure({ error: new Error('something odd happened') })
    expect(unknown).toMatchObject({
      code: 'unknown',
      message: '下载失败或中断：something odd happened',
      retryable: true
    })
    expect(unknown.suggestion).toContain('官方页面')
  })

  it('keeps sanitized error detail without leaking URL query tokens', () => {
    const result = classifyDownloadFailure({
      error: new Error(
        '下载失败：https://mooc1.chaoxing.com/object/file?token=SECRET&sign=abc123 请重试'
      )
    })
    expect(result.code).toBe('unknown')
    expect(result.message).toContain('https://mooc1.chaoxing.com/object/file')
    expect(result.message).not.toContain('SECRET')
    expect(result.message).not.toContain('abc123')
    expect(result.message).not.toContain('token=')
  })

  it('ignores unhelpful generic details', () => {
    const result = classifyDownloadFailure({ error: new Error('failed') })
    expect(result.code).toBe('unknown')
    expect(result.message).toBe('下载失败或中断')
  })
})

describe('formatDownloadFailureSummary', () => {
  it('falls back honestly for missing or blank reasons', () => {
    expect(formatDownloadFailureSummary(null)).toBe('下载失败或中断')
    expect(formatDownloadFailureSummary(undefined)).toBe('下载失败或中断')
    expect(formatDownloadFailureSummary('')).toBe('下载失败或中断')
    expect(formatDownloadFailureSummary('   \n\t  ')).toBe('下载失败或中断')
  })

  it('keeps a short useful reason intact', () => {
    expect(formatDownloadFailureSummary('资料链接失效，请刷新列表')).toBe(
      '资料链接失效，请刷新列表'
    )
  })

  it('strips URL queries, hashes and token parameters', () => {
    const summary = formatDownloadFailureSummary(
      '下载失败 https://cdn.example.com/files/a.pdf?token=SECRET&sign=abc#frag 请重试'
    )
    expect(summary).toContain('https://cdn.example.com/files/a.pdf')
    expect(summary).not.toContain('SECRET')
    expect(summary).not.toContain('sign=')
    expect(summary).not.toContain('?')
    expect(summary).not.toContain('#')
    expect(summary).toContain('请重试')

    expect(formatDownloadFailureSummary('?token=SECRET&x=1')).toBe('?token=***&x=1')
  })

  it('stops URL stripping at Chinese sentence punctuation', () => {
    expect(
      formatDownloadFailureSummary('下载失败 https://cdn.example.com/a.pdf?token=SECRET，请重试')
    ).toBe('下载失败 https://cdn.example.com/a.pdf，请重试')
  })

  it('collapses control characters and whitespace', () => {
    expect(formatDownloadFailureSummary('第一行\n第二行\t第三行\u0000结束')).toBe(
      '第一行 第二行 第三行 结束'
    )
  })

  it('truncates safely to at most 200 characters', () => {
    const long = formatDownloadFailureSummary('中'.repeat(260))
    expect(long.length).toBe(200)
    expect(long.endsWith('…')).toBe(true)
    expect(formatDownloadFailureSummary('a'.repeat(200))).toHaveLength(200)

    const emoji = formatDownloadFailureSummary(`${'a'.repeat(198)}😀${'b'.repeat(10)}`)
    expect(emoji.length).toBeLessThanOrEqual(200)
    expect(emoji.endsWith('…')).toBe(true)
    expect(/[\uD800-\uDBFF]$/.test(emoji)).toBe(false)
  })
})
