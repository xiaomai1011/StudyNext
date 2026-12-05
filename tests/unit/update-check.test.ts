import { describe, expect, it } from 'vitest'
import {
  compareSemver,
  isSafeGithubAssetUrl,
  isSafeGithubDownloadRedirectUrl,
  isSafeGithubReleaseUrl,
  parseExpectedInstallerSha256,
  parseGithubReleasePayload
} from '../../src/shared/update-check'
import { checkForGithubUpdate } from '../../src/main/lib/update-check'

const DOWNLOAD_BASE = 'https://github.com/xiaomai1011/StudyNext/releases/download/v0.6.0'
const INSTALLER = 'StudyNext-Setup-0.6.0.exe'
const SHA256 = 'ab'.repeat(32)

function asset(name: string, url = `${DOWNLOAD_BASE}/${name}`) {
  return { name, browser_download_url: url, size: 128, digest: `sha256:${SHA256}` }
}

describe('GitHub release update check', () => {
  it('compares semantic versions including v prefix and prereleases', () => {
    expect(compareSemver('0.5.0', '0.5.1')).toBe(-1)
    expect(compareSemver('0.5.0', 'v0.5.0')).toBe(0)
    expect(compareSemver('0.6.0', '0.5.9')).toBe(1)
    expect(compareSemver('0.5.0-beta.1', '0.5.0')).toBe(-1)
    expect(compareSemver('0.5.0', '0.5.0-rc.1')).toBe(1)
    expect(compareSemver('0.5.0-beta.9', '0.5.0-beta.10')).toBe(-1)
    expect(compareSemver('0.5.0+build1', '0.5.0+build2')).toBe(0)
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

  it('requires repository-scoped initial asset URLs and HTTPS GitHub CDN redirects', () => {
    expect(isSafeGithubAssetUrl(`${DOWNLOAD_BASE}/${INSTALLER}`)).toBe(true)
    for (const host of [
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
      'github-releases.githubusercontent.com'
    ]) {
      const url = `https://${host}/test-asset?signature=test`
      expect(isSafeGithubAssetUrl(url)).toBe(false)
      expect(isSafeGithubDownloadRedirectUrl(url)).toBe(true)
      expect(isSafeGithubDownloadRedirectUrl(`http://${host}/test-asset`)).toBe(false)
    }
    for (const url of [
      `${DOWNLOAD_BASE}/../../../../other/repo/releases/download/v1/Setup.exe`,
      'https://github.com/other/StudyNext/releases/download/v0.6.0/Setup.exe',
      'https://github.com/xiaomai1011/StudyNext/releases/downloadable/Setup.exe',
      `${DOWNLOAD_BASE}/%2f..%2fSetup.exe`,
      `${DOWNLOAD_BASE.replace('https://', 'http://')}/${INSTALLER}`,
      'https://user:pass@github.com/xiaomai1011/StudyNext/releases/download/v1/Setup.exe',
      'https://github.com:8443/xiaomai1011/StudyNext/releases/download/v1/Setup.exe',
      'https://release-assets.githubusercontent.com.example.com/Setup.exe',
      'https://example.com/Setup.exe',
      null
    ]) {
      expect(isSafeGithubAssetUrl(url), String(url)).toBe(false)
      expect(isSafeGithubDownloadRedirectUrl(url), String(url)).toBe(false)
    }
  })

  it('prefers the exact installer and parses official verification assets', () => {
    const result = parseGithubReleasePayload('0.5.0', {
      tag_name: 'v0.6.0',
      assets: [
        asset('StudyNext-Setup-other.exe'),
        asset(INSTALLER, 'https://example.com/Setup.exe'),
        asset(INSTALLER),
        asset('release-manifest.json'),
        { ...asset('sha256sums.TXT'), size: 0, digest: 'sha256:abc' }
      ]
    })
    expect(result).toMatchObject({
      installerAsset: {
        name: INSTALLER,
        downloadUrl: `${DOWNLOAD_BASE}/${INSTALLER}`,
        size: 128,
        sha256: SHA256.toUpperCase()
      },
      manifestAsset: { name: 'release-manifest.json' },
      checksumsAsset: { name: 'sha256sums.TXT', size: null, sha256: null }
    })
  })

  it('falls back to a single safe installer and rejects ambiguous or unsafe names', () => {
    const installer = asset('StudyNext-Setup-0.6.0-beta.1.exe')
    const parse = (assets: unknown[]) =>
      parseGithubReleasePayload('0.5.0', { tag_name: 'v0.6.0', assets })
    expect(
      parse([installer, null, asset('../StudyNext-Setup-0.6.0.exe')]).installerAsset?.name
    ).toBe(installer.name)
    expect(parse([installer, asset('StudyNext-Setup-alt.exe')]).installerAsset).toBeNull()
    expect(parse([asset(INSTALLER, 'https://example.com/Setup.exe')]).installerAsset).toBeNull()
    expect(parseGithubReleasePayload('0.5.0', { tag_name: 'v0.6.0/../Setup.exe' }).status).toBe(
      'error'
    )
  })

  it('resolves SHA-256 from manifest, then exact checksum entry, then asset digest', () => {
    const manifestHash = 'ab'.repeat(32)
    const checksumsHash = 'cd'.repeat(32)
    const assetDigestSha256 = 'ef'.repeat(32)
    const options = {
      installerName: INSTALLER,
      expectedVersion: '0.6.0',
      checksumsText: `${assetDigestSha256}  other.exe\r\n${checksumsHash} *${INSTALLER}\r\n`,
      assetDigestSha256
    }
    const manifestPayload = {
      schemaVersion: 1,
      version: '0.6.0',
      installer: { file: INSTALLER, sha256: manifestHash, size: 128 }
    }
    expect(parseExpectedInstallerSha256({ ...options, manifestPayload })).toEqual({
      sha256: manifestHash.toUpperCase(),
      size: 128,
      source: 'manifest'
    })
    for (const invalid of [
      { ...manifestPayload, schemaVersion: '1' },
      { ...manifestPayload, version: 'v0.6.0' },
      { ...manifestPayload, installer: { ...manifestPayload.installer, file: 'other.exe' } },
      { ...manifestPayload, installer: { ...manifestPayload.installer, size: 0 } },
      { ...manifestPayload, installer: { ...manifestPayload.installer, sha256: 'bad' } }
    ]) {
      expect(parseExpectedInstallerSha256({ ...options, manifestPayload: invalid })).toEqual({
        sha256: checksumsHash.toUpperCase(),
        size: null,
        source: 'checksums'
      })
    }
    expect(
      parseExpectedInstallerSha256({ ...options, checksumsText: `${checksumsHash}  ${INSTALLER}` })
        ?.source
    ).toBe('checksums')
    expect(
      parseExpectedInstallerSha256({ ...options, checksumsText: `${checksumsHash} ${INSTALLER}` })
    ).toEqual({ sha256: assetDigestSha256.toUpperCase(), size: null, source: 'digest' })
    expect(
      parseExpectedInstallerSha256({
        ...options,
        checksumsText: `${checksumsHash}  ./${INSTALLER}`,
        assetDigestSha256: 'bad'
      })
    ).toBeNull()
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
