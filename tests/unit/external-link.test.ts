import { describe, expect, it } from 'vitest'
import {
  EXTERNAL_LINK_FAILED_MESSAGE,
  EXTERNAL_LINK_UNAVAILABLE_MESSAGE,
  openExternalLink
} from '@shared/external-link'

describe('openExternalLink failure feedback', () => {
  it('resolves ok when the opener succeeds', async () => {
    const seen: string[] = []
    const result = await openExternalLink((url) => {
      seen.push(url)
      return Promise.resolve()
    }, 'https://example.com/a.pdf')

    expect(result).toEqual({ ok: true, message: null })
    expect(seen).toEqual(['https://example.com/a.pdf'])
  })

  it('turns a rejected opener into a readable failure instead of an unhandled rejection', async () => {
    const result = await openExternalLink(
      () =>
        Promise.reject(new Error("Error invoking remote method 'app:openExternal': spawn ENOENT")),
      'https://example.com/a.pdf'
    )

    expect(result.ok).toBe(false)
    expect(result.message).toContain(EXTERNAL_LINK_FAILED_MESSAGE)
    expect(result.message).toContain('spawn ENOENT')
    expect(result.message).not.toContain('Error invoking remote method')
  })

  it('keeps a plain fallback message when the rejection carries no detail', async () => {
    const result = await openExternalLink(() => {
      throw new Error('')
    }, 'https://example.com/a.pdf')

    expect(result).toEqual({ ok: false, message: EXTERNAL_LINK_FAILED_MESSAGE })
  })

  it('reports unavailable when the preload bridge is missing or the url is blank', async () => {
    await expect(openExternalLink(undefined, 'https://example.com/a.pdf')).resolves.toEqual({
      ok: false,
      message: EXTERNAL_LINK_UNAVAILABLE_MESSAGE
    })
    await expect(openExternalLink(() => Promise.resolve(), '   ')).resolves.toEqual({
      ok: false,
      message: EXTERNAL_LINK_UNAVAILABLE_MESSAGE
    })
  })
})
