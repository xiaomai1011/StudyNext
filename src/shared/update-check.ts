export interface AppUpdateAssetInfo {
  name: string
  downloadUrl: string
  size: number | null
  sha256: string | null
}

export interface AppUpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'no_release' | 'error'
  currentVersion: string
  latestVersion: string | null
  releaseUrl: string | null
  publishedAt: string | null
  notesPreview: string | null
  message: string
  installerAsset?: AppUpdateAssetInfo | null
  manifestAsset?: AppUpdateAssetInfo | null
  checksumsAsset?: AppUpdateAssetInfo | null
}

export type AppUpdateStage =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'downloaded'
  | 'installing'
  | 'error'

export interface AppUpdateState {
  stage: AppUpdateStage
  currentVersion: string
  latestVersion: string | null
  releaseUrl: string | null
  publishedAt: string | null
  notesPreview: string | null
  canAutoInstall: boolean
  downloadedBytes: number
  totalBytes: number | null
  percent: number | null
  downloadedFilePath: string | null
  message: string
  checkedAt: string | null
}

const RELEASE_PATH = '/xiaomai1011/StudyNext/releases'
const RELEASE_PAGE_PREFIX = `https://github.com${RELEASE_PATH}`
const GITHUB_DOWNLOAD_CDN_HOSTS = new Set([
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com'
])
const INSTALLER_NAME = /^StudyNext-Setup-[0-9A-Za-z._-]+\.exe$/i
const SHA256_HEX = /^[0-9a-f]{64}$/i

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null
  }
}

export function isValidUpdateVersion(value: unknown): value is string {
  return typeof value === 'string' && parseSemver(value) !== null
}

/**
 * 比较两个语义化版本号：返回 -1（a < b）、0（a == b）、1（a > b）。
 * 正式版高于同主次补丁号的预发布版（例如 0.5.0 > 0.5.0-beta.1）。
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1
  if (pa.prerelease === pb.prerelease) return 0
  if (pa.prerelease === null) return 1
  if (pb.prerelease === null) return -1
  const otherParts = pb.prerelease.split('.')
  for (const [index, part] of pa.prerelease.split('.').entries()) {
    const other = otherParts[index]
    if (other === undefined) return 1
    if (part === other) continue
    const numeric = /^\d+$/.test(part)
    const otherNumeric = /^\d+$/.test(other)
    if (numeric !== otherNumeric) return numeric ? -1 : 1
    if (numeric && part.length !== other.length) return part.length < other.length ? -1 : 1
    return part < other ? -1 : 1
  }
  return -1
}

function parseHttpsUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== 'string') return null
  try {
    const url = new URL(rawUrl)
    return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null
  } catch {
    return null
  }
}

export function isSafeGithubReleaseUrl(rawUrl: unknown): rawUrl is string {
  const url = parseHttpsUrl(rawUrl)
  return (
    url?.hostname === 'github.com' &&
    (url.pathname === RELEASE_PATH || url.pathname.startsWith(`${RELEASE_PATH}/`))
  )
}

export function isSafeGithubAssetUrl(rawUrl: unknown): rawUrl is string {
  const url = parseHttpsUrl(rawUrl)
  return (
    url?.hostname === 'github.com' &&
    url.pathname.startsWith(`${RELEASE_PATH}/download/`) &&
    !/%2f|%5c/i.test(url.pathname)
  )
}

export function isSafeGithubDownloadRedirectUrl(rawUrl: unknown): rawUrl is string {
  const url = parseHttpsUrl(rawUrl)
  return (
    isSafeGithubAssetUrl(rawUrl) || (url !== null && GITHUB_DOWNLOAD_CDN_HOSTS.has(url.hostname))
  )
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

function normalizeSha256(value: unknown): string | null {
  return typeof value === 'string' && SHA256_HEX.test(value) ? value.toUpperCase() : null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function parseReleaseAssets(assets: unknown[], version: string) {
  const safeAssets = assets.flatMap((value): AppUpdateAssetInfo[] => {
    const asset = asRecord(value)
    if (typeof asset?.name !== 'string' || !isSafeGithubAssetUrl(asset.browser_download_url)) {
      return []
    }
    const digest =
      typeof asset.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest) : null
    return [
      {
        name: asset.name,
        downloadUrl: asset.browser_download_url.trim(),
        size: positiveInteger(asset.size),
        sha256: normalizeSha256(digest?.[1])
      }
    ]
  })
  const installers = safeAssets.filter((asset) => INSTALLER_NAME.test(asset.name))
  return {
    installerAsset:
      safeAssets.find((asset) => asset.name === `StudyNext-Setup-${version}.exe`) ??
      (installers.length === 1 ? (installers[0] ?? null) : null),
    manifestAsset: safeAssets.find((asset) => asset.name === 'release-manifest.json') ?? null,
    checksumsAsset:
      safeAssets.find((asset) => asset.name.toLowerCase() === 'sha256sums.txt') ?? null
  }
}

export function parseExpectedInstallerSha256({
  installerName,
  expectedVersion,
  manifestPayload,
  checksumsText,
  assetDigestSha256
}: {
  installerName: string
  expectedVersion: string
  manifestPayload?: unknown
  checksumsText?: string | null
  assetDigestSha256?: string | null
}): { sha256: string; size: number | null; source: 'manifest' | 'checksums' | 'digest' } | null {
  const manifest = asRecord(manifestPayload)
  if (manifest?.schemaVersion === 1 && manifest.version === expectedVersion) {
    const installer = asRecord(manifest.installer)
    const sha256 = normalizeSha256(installer?.sha256)
    const size = positiveInteger(installer?.size)
    if (installer?.file === installerName && sha256 && size !== null) {
      return { sha256, size, source: 'manifest' }
    }
  }

  for (const line of checksumsText?.split(/\r?\n/) ?? []) {
    const match = /^([0-9a-f]{64}) [ *](.+)$/i.exec(line)
    if (match?.[1] && match[2] === installerName) {
      return { sha256: match[1].toUpperCase(), size: null, source: 'checksums' }
    }
  }

  const sha256 = normalizeSha256(assetDigestSha256)
  return sha256 ? { sha256, size: null, source: 'digest' } : null
}

export function parseGithubReleasePayload(
  currentVersion: string,
  payload: unknown
): AppUpdateCheckResult {
  if (!payload || typeof payload !== 'object') {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      notesPreview: null,
      message: '未能解析 GitHub Release 响应数据。'
    }
  }
  const record = payload as Record<string, unknown>
  const tagName = typeof record.tag_name === 'string' ? record.tag_name.trim() : ''
  if (!tagName || !parseSemver(tagName)) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: null,
      publishedAt: null,
      notesPreview: null,
      message: '最新版本信息缺少有效版本号。'
    }
  }
  const normalizedLatest = tagName.replace(/^v/i, '')
  const releaseUrl = isSafeGithubReleaseUrl(record.html_url)
    ? record.html_url.trim()
    : `${RELEASE_PAGE_PREFIX}/latest`
  const publishedAt =
    typeof record.published_at === 'string' && Number.isFinite(Date.parse(record.published_at))
      ? record.published_at
      : null
  const rawBody = typeof record.body === 'string' ? record.body.trim() : ''
  const notesPreview = rawBody
    ? rawBody
        .replace(/\r\n/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 4)
        .join(' · ')
        .slice(0, 220)
    : null

  const updateAvailable = compareSemver(currentVersion, normalizedLatest) < 0
  return {
    status: updateAvailable ? 'update_available' : 'up_to_date',
    currentVersion,
    latestVersion: normalizedLatest,
    releaseUrl,
    publishedAt,
    notesPreview,
    message: updateAvailable
      ? `发现新版本 v${normalizedLatest}（当前 v${currentVersion}），可前往 GitHub Release 页面下载。`
      : `当前已是最新版本 v${currentVersion}。`,
    ...(Array.isArray(record.assets) ? parseReleaseAssets(record.assets, normalizedLatest) : {})
  }
}
