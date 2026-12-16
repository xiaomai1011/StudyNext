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

const SENTENCE_ENDINGS = new Set(['。', '！', '？', '；', ';', '!', '?'])
const DOWNLOAD_HINT = /(下载|安装包|校验|download|installer|setup|checksum|sha-?256|releases?)/i
const SKIP_SECTION_HINT = /(下载|安装|校验|sha-?256|checksum)/i

function isSkippedSectionLabel(text: string): boolean {
  const compact = text.replace(/[\s:：\-—|/、,，.。()（）【】[\]]+/g, '').toLowerCase()
  if (!compact) return false
  return SKIP_SECTION_HINT.test(compact) || compact === 'download' || compact === 'install'
}

function isStandaloneSectionLabel(rawLine: string, cleanedLine: string): boolean {
  if (cleanedLine.length > 24) return false
  const boldOnly = /^(?:\*\*|__)[^*_]+(?:\*\*|__)$/.test(rawLine.trim())
  const colonEnded = /[:：]$/.test(cleanedLine)
  return (boldOnly || colonEnded) && isSkippedSectionLabel(cleanedLine)
}

/** 清理单行 Markdown；纯下载/校验链接行返回 null 表示跳过。 */
function cleanReleaseNoteLine(rawLine: string): string | null {
  let line = rawLine.trim()
  if (!line) return null
  line = line.replace(/^(?:>\s*)+/, '')
  line = line.replace(/^#{1,6}\s*/, '')
  line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '')
  line = line.replace(/^\[[ xX]\]\s+/, '')
  const linkOnly = /^(?:\*\*|__)?\[([^\]]+)\]\(([^)]+)\)(?:\*\*|__)?$/i.exec(line)
  if (linkOnly) {
    const label = (linkOnly[1] ?? '').trim()
    const target = (linkOnly[2] ?? '').trim()
    if (!label || DOWNLOAD_HINT.test(label) || DOWNLOAD_HINT.test(target)) return null
    return label
  }
  line = line.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  line = line.replace(/`/g, '')
  line = line.replace(/https?:\/\/[^\s<>"'）】\]，。；、]*[^\s<>"'）】\]，。；、.,;:]/gi, ' ')
  line = line.replace(/\*\*|__/g, '')
  line = line.replace(/\*([^*]+)\*/g, '$1')
  line = line.replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, '$1$2')
  line = line.replace(/\s+/g, ' ').trim()
  line = line.replace(/^[\s\-–—:：·|]+/, '').trim()
  if (!line || /^[\s\-–—:：·|.。,，;；]+$/.test(line)) return null
  return line
}

function truncateReleaseNotePreview(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text
  const limit = Math.max(1, maxLength - 1)
  const prefix = text.slice(0, limit)
  let cut = -1
  for (let i = prefix.length - 1; i >= 0; i -= 1) {
    const char = prefix[i] ?? ''
    if (SENTENCE_ENDINGS.has(char)) {
      cut = i + 1
      break
    }
    if (char === '.') {
      const next = text[i + 1]
      if (next === undefined || /\s|[\u4e00-\u9fff]/.test(next)) {
        cut = i + 1
        break
      }
    }
  }
  if (cut <= 0) {
    for (let i = prefix.length - 1; i >= 0; i -= 1) {
      if (/\s/.test(prefix[i] ?? '')) {
        cut = i
        break
      }
    }
  }
  if (cut <= 0) {
    for (let i = prefix.length - 1; i >= 0; i -= 1) {
      if (/[\u4e00-\u9fff]/.test(prefix[i] ?? '')) {
        cut = i + 1
        break
      }
    }
  }
  if (cut <= 0) {
    let i = prefix.length - 1
    while (i > 0 && /[A-Za-z0-9._-]/.test(prefix[i] ?? '')) i -= 1
    cut = i > 0 ? i : limit
  }
  const truncated = prefix.slice(0, cut).replace(/[\s·、，,;；:：\-–—]+$/u, '')
  const safe = truncated || prefix.trim()
  return `${safe}…`
}

/**
 * 将 GitHub Release 原始 Markdown 正文清洗为可读的单行摘要：
 * 跳过代码块与下载/校验区块，剥离标题、列表、粗斜体、行内代码、链接与裸 URL，
 * 最多合并 3 条有效摘要行，并在自然断点处截断（绝不截出半截英文单词或版本号）。
 */
export function formatReleaseNotesPreview(rawBody: string, maxLength = 160): string | null {
  if (typeof rawBody !== 'string' || rawBody.trim().length === 0) return null
  const limit = Number.isFinite(maxLength) ? Math.max(2, Math.floor(maxLength)) : 160
  const summaryLines: string[] = []
  let inCodeFence = false
  let skipUntilHeading = false
  let skipHeadingLevel: number | null = null

  for (const rawLine of rawBody.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim()
    if (/^(?:```|~~~)/.test(trimmed)) {
      inCodeFence = !inCodeFence
      continue
    }
    if (inCodeFence || !trimmed) continue

    const heading = /^(#{1,6})\s*(.*)$/.exec(trimmed)
    if (heading) {
      const level = heading[1]?.length ?? 1
      const headingText = heading[2] ?? ''
      if (isSkippedSectionLabel(headingText)) {
        skipHeadingLevel = level
        skipUntilHeading = false
        continue
      }
      if (skipHeadingLevel !== null) {
        if (level > skipHeadingLevel) continue
        skipHeadingLevel = null
      }
      skipUntilHeading = false
    } else if (skipHeadingLevel !== null || skipUntilHeading) {
      continue
    }

    const cleaned = cleanReleaseNoteLine(trimmed)
    if (!cleaned) continue
    if (!heading && isStandaloneSectionLabel(trimmed, cleaned)) {
      skipUntilHeading = true
      continue
    }
    summaryLines.push(cleaned)
    if (summaryLines.length >= 3) break
  }

  if (summaryLines.length === 0) return null
  return truncateReleaseNotePreview(summaryLines.join(' · '), limit)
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
  const notesPreview = formatReleaseNotesPreview(rawBody)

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
