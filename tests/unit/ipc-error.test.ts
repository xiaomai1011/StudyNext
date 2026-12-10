import { describe, expect, it } from 'vitest'
import {
  encodeIpcErrorMessage,
  getIpcErrorCode,
  hasIpcErrorCode,
  parseIpcError
} from '@shared/ipc-error'
import { UserFacingError } from '../../src/main/lib/errors'
import { errorMessage } from '../../src/renderer/src/lib/format'

const message = '请稍后再试'
const wireMessage = '[SN_ERR:UNIPUS_BUSY] 请稍后再试'

describe('encodeIpcErrorMessage', () => {
  it('adds a wire prefix exactly once', () => {
    const encoded = encodeIpcErrorMessage('UNIPUS_BUSY', message)
    expect(encoded).toBe(wireMessage)
    expect(encodeIpcErrorMessage('UNIPUS_BUSY', encoded)).toBe(wireMessage)
    expect(encodeIpcErrorMessage('OTHER_CODE', encoded)).toBe(`[SN_ERR:OTHER_CODE] ${message}`)
    expect(encodeIpcErrorMessage('UNIPUS_BUSY', `  [SN_ERR:forged] ${encoded}`)).toBe(wireMessage)
  })

  it.each(['', 'A', 'unipus_busy', '0INVALID', 'A-B', 'A'.repeat(65)])(
    'leaves a message unchanged for invalid code %j',
    (code) => {
      expect(encodeIpcErrorMessage(code, message)).toBe(message)
    }
  )
})

describe('parseIpcError', () => {
  it('recognizes the direct code on an unencoded UserFacingError', () => {
    const error = new UserFacingError('UNIPUS_BUSY', message)
    expect(parseIpcError(error)).toEqual({ code: 'UNIPUS_BUSY', message })
    expect(getIpcErrorCode(error)).toBe('UNIPUS_BUSY')
    expect(hasIpcErrorCode(error, 'UNIPUS_BUSY')).toBe(true)
    expect(hasIpcErrorCode(error, 'OTHER_CODE')).toBe(false)
  })

  it('extracts the wire code through an Electron wrapper and cleans it for display', () => {
    const wrapped = new Error(
      `Error invoking remote method 'unipus:complete-web-login': UserFacingError: ${wireMessage}`
    )
    expect(parseIpcError(wrapped)).toEqual({ code: 'UNIPUS_BUSY', message })
    expect(hasIpcErrorCode(wrapped, 'UNIPUS_BUSY')).toBe(true)
    expect(errorMessage(wrapped)).toBe(message)
  })

  it('strips nested wrappers and prefers the wire code over a direct code', () => {
    const error = Object.assign(
      new Error(
        `  Error: Error invoking remote method "outer": TypeError: Error invoking remote method 'inner': UserFacingError: ${wireMessage}  `
      ),
      { code: 'OTHER_CODE' }
    )
    expect(parseIpcError(error)).toEqual({ code: 'UNIPUS_BUSY', message })
  })

  it('handles strings with or without a code and without whitespace after the prefix', () => {
    expect(parseIpcError('TypeError: [SN_ERR:UNIPUS_BUSY]请稍后再试')).toEqual({
      code: 'UNIPUS_BUSY',
      message
    })
    expect(parseIpcError(message)).toEqual({ code: null, message })
    expect(errorMessage(wireMessage)).toBe(message)
    expect(errorMessage('[SN_ERR:UNIPUS_BUSY]')).toBe('操作失败，请稍后重试')
  })

  it('leaves plain errors and invalid wire prefixes uncoded', () => {
    expect(parseIpcError(new Error(message))).toEqual({ code: null, message })
    expect(getIpcErrorCode(new Error('[SN_ERR:bad_code] message'))).toBeNull()
    expect(hasIpcErrorCode(new Error(message), 'UNIPUS_BUSY')).toBe(false)
  })

  it('accepts only a valid direct code on non-Error objects, without reading their message', () => {
    expect(parseIpcError({ code: 'VALID_CODE', message })).toEqual({
      code: 'VALID_CODE',
      message: ''
    })
    expect(parseIpcError({ code: 'not-valid', message })).toEqual({ code: null, message: '' })
  })

  it.each([undefined, null, 42, false, { code: 42 }])('handles unknown input %j', (error) => {
    expect(parseIpcError(error)).toEqual({ code: null, message: '' })
    expect(errorMessage(error)).toBe('操作失败，请稍后重试')
  })
})
