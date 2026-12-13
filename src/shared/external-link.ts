import { parseIpcError } from './ipc-error'

/** 调用系统浏览器打开外部链接的最小契约（preload 暴露的 `window.studynext.app.openExternal`）。 */
export type ExternalLinkOpener = ((url: string) => Promise<unknown> | unknown) | undefined

export interface ExternalLinkResult {
  ok: boolean
  /** 失败时的可读原因；成功时为 `null`。 */
  message: string | null
}

export const EXTERNAL_LINK_UNAVAILABLE_MESSAGE =
  '当前环境无法调用系统浏览器，请复制链接后手动打开。'
export const EXTERNAL_LINK_FAILED_MESSAGE = '系统浏览器打开失败，请稍后重试或复制链接后手动打开。'

/**
 * 统一承接 `openExternal` 的失败：调用方不再用 `void` 吞掉 rejection，
 * 而是拿到一个可展示的失败原因（Toast 或内联提示）。
 */
export async function openExternalLink(
  opener: ExternalLinkOpener,
  url: string
): Promise<ExternalLinkResult> {
  if (typeof opener !== 'function' || url.trim().length === 0) {
    return { ok: false, message: EXTERNAL_LINK_UNAVAILABLE_MESSAGE }
  }
  try {
    await opener(url)
    return { ok: true, message: null }
  } catch (error) {
    const detail = parseIpcError(error).message.trim()
    return {
      ok: false,
      message: detail
        ? `${EXTERNAL_LINK_FAILED_MESSAGE}（${detail}）`
        : EXTERNAL_LINK_FAILED_MESSAGE
    }
  }
}
