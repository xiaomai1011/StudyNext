import { describe, expect, it } from 'vitest'
import {
  compareSemver,
  isSafeGithubReleaseUrl,
  parseGithubReleasePayload
} from '../../src/shared/update-check'
import { checkForGithubUpdate } from '../../src/main/lib/update-check'

describe('manual read-only GitHub release update check', () => {
  it('compares semantic versions including v prefix and prereleases', () => {
    expect(compareSemver('0.5.0', '0.5.1')).toBe(-1)
    expect(compareSemver('0.5.0', 'v0.5.0')).toBe(0)
    expect(compareSemver('0.6.0', '0.5.9')).toBe(1)
    expect(compareSemver('0.5.0-beta.1', '0.5.0')).toBe(-1)
    expect(compareSemver('0.5.0', '0.5.0-rc.1')).toBe(1)
  })

  it('validates official StudyNext GitHub release URLs strictly', () => {
    expect(
      isSafeGithubReleaseUrl('https://github.com/xiaomai1011/StudyNext/releases/tag/v0.6.0')
    ).toBe(true)
    expect(isSafeGithubReleaseUrl('https://github.com/other/repo/releases/tag/v1.0.0')).toBe(false)
    expect(isSafeGithubReleaseUrl('http://github.com/xiaomai1011/StudyNext/releases')).toBe(false)
    expect(isSafeGithubReleaseUrl('javascript:alert(1)')).toBe(false)
  })

  it('parses newer and up-to-date payloads safely', () => {
    const newer = parseGithubReleasePayload('0.5.0', {
      tag_name: 'v0.6.0',
      html_url: 'https://github.com/xiaomai1011/StudyNext/releases/tag/v0.6.0',
      published_at: '2026-12-10T08:00:00Z',
      body: '## Highlights\n- In-app PDF preview\n- Personal backup'
    })
    expect(newer.status).toBe('update_available')
    expect(newer.latestVersion).toBe('0.6.0')
    expect(newer.releaseUrl).toBe('https://github.com/xiaomai1011/StudyNext/releases/tag/v0.6.0')
    expect(newer.notesPreview).toContain('In-app PDF preview')

    // Falls back to official releases URL if payload URL is tampered
    const tampered = parseGithubReleasePayload('0.5.0', {
      tag_name: 'v0.6.1',
      html_url: 'https://evil.example.com/download'
    })
    expect(tampered.releaseUrl).toBe('https://github.com/xiaomai1011/StudyNext/releases/latest')

    const current = parseGithubReleasePayload('0.5.0', {
      tag_name: 'v0.5.0',
      html_url: 'https://github.com/xiaomai1011/StudyNext/releases/tag/v0.5.0'
    })
    expect(current.status).toBe('up_to_date')
  })

  it('handles 404 no_release, 429 rate limit, and network errors without throwing', async () => {
    const res404 = await checkForGithubUpdate(
      '0.5.0',
      async () => new Response('Not Found', { status: 404 })
    )
    expect(res404.status).toBe('no_release')

    const res429 = await checkForGithubUpdate(
      '0.5.0',
      async () => new Response('Too Many Requests', { status: 429 })
    )
    expect(res429.status).toBe('error')
    expect(res429.message).toContain('受限')

    const resNet = await checkForGithubUpdate('0.5.0', async () => {
      throw new Error('ECONNRESET')
    })
    expect(resNet.status).toBe('error')
    expect(resNet.message).toContain('无法连接')
  })
})
