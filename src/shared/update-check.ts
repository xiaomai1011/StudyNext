export interface AppUpdateCheckResult {
  status: 'update_available' | 'up_to_date' | 'no_release' | 'error'
  currentVersion: string
  latestVersion: string | null
  releaseUrl: string | null
  publishedAt: string | null
  notesPreview: string | null
  message: string
}

const RELEASE_PAGE_PREFIX = 'https://github.com/xiaomai1011/StudyNext/releases'

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  prerelease: string | null
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(cleaned)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null
  }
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
  return pa.prerelease < pb.prerelease ? -1 : 1
}

export function isSafeGithubReleaseUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed.startsWith(RELEASE_PAGE_PREFIX)) return false
  try {
    const parsed = new URL(trimmed)
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname.startsWith('/xiaomai1011/StudyNext/releases')
    )
  } catch {
    return false
  }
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

  const cmp = compareSemver(currentVersion, normalizedLatest)
  if (cmp < 0) {
    return {
      status: 'update_available',
      currentVersion,
      latestVersion: normalizedLatest,
      releaseUrl,
      publishedAt,
      notesPreview,
      message: `发现新版本 v${normalizedLatest}（当前 v${currentVersion}），可前往 GitHub Release 页面下载。`
    }
  }

  return {
    status: 'up_to_date',
    currentVersion,
    latestVersion: normalizedLatest,
    releaseUrl,
    publishedAt,
    notesPreview,
    message: `当前已是最新版本 v${currentVersion}。`
  }
}
