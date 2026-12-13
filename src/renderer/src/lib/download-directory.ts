import type { PortalDownload, StudyNextApi } from '@shared/types'

type PortalDirectoryApi = {
  openDownloadDirectory?: (() => Promise<void>) | undefined
}

/**
 * 打开下载保存目录。
 *
 * 新版 preload 提供 `portal.openDownloadDirectory()` 时直接调用；
 * 旧版或最小测试 mock 缺失该能力时，退化为在文件夹中定位最近一条已完成的下载，
 * 若没有任何已完成记录则抛出可读错误，由调用方转成 Toast。
 */
export async function openPortalDownloadDirectory(
  portal: StudyNextApi['portal'],
  downloads: readonly PortalDownload[]
): Promise<void> {
  const opener = (portal as unknown as PortalDirectoryApi).openDownloadDirectory
  if (typeof opener === 'function') {
    await opener()
    return
  }
  const completed = downloads.find((item) => item.state === 'completed')
  if (!completed) {
    throw new Error('暂无已完成的下载文件，无法定位下载文件夹')
  }
  await portal.revealDownload(completed.id)
}
