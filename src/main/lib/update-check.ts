import { parseGithubReleasePayload, type AppUpdateCheckResult } from '@shared/update-check'

const LATEST_RELEASE_API = 'https://api.github.com/repos/xiaomai1011/StudyNext/releases/latest'
const RELEASES_PAGE = 'https://github.com/xiaomai1011/StudyNext/releases'
const CHECK_TIMEOUT_MS = 8_000

/** Read the latest public release without sending credentials or device identifiers. */
export async function checkForGithubUpdate(
  currentVersion: string,
  fetchImpl: typeof fetch = fetch
): Promise<AppUpdateCheckResult> {
  let response: Response
  try {
    response = await fetchImpl(LATEST_RELEASE_API, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `StudyNext/${currentVersion}`
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
    })
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'TimeoutError'
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: RELEASES_PAGE,
      publishedAt: null,
      notesPreview: null,
      message: aborted
        ? '检查新版本超时，请稍后重试或直接访问 GitHub Releases。'
        : '无法连接 GitHub 检查更新，请检查网络或代理设置。'
    }
  }

  if (response.status === 404) {
    return {
      status: 'no_release',
      currentVersion,
      latestVersion: null,
      releaseUrl: RELEASES_PAGE,
      publishedAt: null,
      notesPreview: null,
      message: `仓库暂未发布正式 Release，当前运行版本为 v${currentVersion}。`
    }
  }

  if (response.status === 403 || response.status === 429) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: RELEASES_PAGE,
      publishedAt: null,
      notesPreview: null,
      message: 'GitHub 接口请求受限，请稍后再试或手动打开 Releases 页面查看。'
    }
  }

  if (!response.ok) {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: RELEASES_PAGE,
      publishedAt: null,
      notesPreview: null,
      message: `版本检查返回 HTTP ${response.status}，请稍后再试。`
    }
  }

  try {
    const payload: unknown = await response.json()
    return parseGithubReleasePayload(currentVersion, payload)
  } catch {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      releaseUrl: RELEASES_PAGE,
      publishedAt: null,
      notesPreview: null,
      message: 'GitHub Release 响应格式异常，请稍后再试。'
    }
  }
}
