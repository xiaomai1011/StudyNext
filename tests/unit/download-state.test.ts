import { describe, expect, it } from 'vitest'
import { extractContentDispositionFilename } from '../../src/main/portal/download-helpers'
import { resolveDownloadFinishState } from '../../src/main/portal/download-state'

describe('download Content-Disposition filename', () => {
  it('prefers a valid UTF-8 extended filename over the plain one', () => {
    expect(
      extractContentDispositionFilename([
        'attachment; filename="fallback.docx"',
        "attachment; filename*=UTF-8''%E5%AE%9E%E9%AA%8C7.docx"
      ])
    ).toBe('实验7.docx')
  })

  it('reads plain and percent-encoded values without retaining paths', () => {
    expect(extractContentDispositionFilename('attachment; filename="report.pdf"')).toBe(
      'report.pdf'
    )
    expect(
      extractContentDispositionFilename(
        "attachment; filename*=UTF-8''%FF; filename=folder%5Creport%20notes.pdf"
      )
    ).toBe('report notes.pdf')
    expect(
      extractContentDispositionFilename('attachment; filename="folder/report; final.pdf"')
    ).toBe('report; final.pdf')
    expect(extractContentDispositionFilename('attachment; filename=""')).toBeNull()
    expect(extractContentDispositionFilename(undefined)).toBeNull()
  })
})

describe('download finish state', () => {
  it('preserves an explicit user cancellation even when the transport reports interrupted', () => {
    expect(resolveDownloadFinishState('interrupted', true)).toBe('cancelled')
    expect(resolveDownloadFinishState('cancelled', true)).toBe('cancelled')
  })

  it('keeps network and internal failures as interrupted', () => {
    expect(resolveDownloadFinishState('interrupted', false)).toBe('interrupted')
    expect(resolveDownloadFinishState('completed', false)).toBe('completed')
  })
})
