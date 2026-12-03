import type { PortalAutoLoginResult, PortalLoginState } from '@shared/types'
import { UserFacingError } from '../lib/errors'
import {
  buildCredentialFillScript,
  buildCredentialLoginScript,
  buildLoginErrorScript,
  isChaoxingLoginUrl
} from './autofill'
import { delay, throwIfAborted } from './page-scrapers'
import { isTrustedSsoUrl } from './security'

/**
 * Only frames that are still on a Chaoxing passport/login page or on a
 * user-configured trusted campus SSO domain may ever receive credentials.
 * An official Portal content frame embedded inside the login page, and any
 * third-party iframe, must never be inspected or filled.
 */
export function listTrustedLoginFrames(
  contents: Electron.WebContents,
  trustedSsoDomains: readonly string[]
): Electron.WebFrameMain[] {
  const mainFrame = contents.mainFrame
  const frames = [mainFrame, ...mainFrame.framesInSubtree.filter((frame) => frame !== mainFrame)]
  return frames.filter((frame) => {
    let url = ''
    try {
      url = frame.url
    } catch {
      return false
    }
    if (!url) return false
    return isChaoxingLoginUrl(url) || isTrustedSsoUrl(url, trustedSsoDomains)
  })
}

export async function fillCredentialsInTrustedFrames(
  contents: Electron.WebContents,
  username: string,
  password: string,
  trustedSsoDomains: readonly string[]
): Promise<boolean> {
  const script = buildCredentialFillScript(username, password)
  for (const frame of listTrustedLoginFrames(contents, trustedSsoDomains)) {
    try {
      if ((await frame.executeJavaScript(script, true)) === true) return true
    } catch {
      // Try the next frame; the login form may live in a nested frame.
    }
  }
  return false
}

export async function fillAndSubmitLoginInTrustedFrames(
  contents: Electron.WebContents,
  username: string,
  password: string,
  trustedSsoDomains: readonly string[],
  signal?: AbortSignal
): Promise<boolean> {
  throwIfAborted(signal)
  const script = buildCredentialLoginScript(username, password)
  for (const frame of listTrustedLoginFrames(contents, trustedSsoDomains)) {
    throwIfAborted(signal)
    try {
      if ((await frame.executeJavaScript(script, true)) === true) {
        throwIfAborted(signal)
        return true
      }
    } catch (error) {
      if (signal?.aborted) throw error
      // The login form may live in a nested frame; try the next one.
    }
  }
  return false
}

export async function readLoginErrorFromTrustedFrames(
  contents: Electron.WebContents,
  trustedSsoDomains: readonly string[],
  signal?: AbortSignal
): Promise<string | null> {
  throwIfAborted(signal)
  const script = buildLoginErrorScript()
  for (const frame of listTrustedLoginFrames(contents, trustedSsoDomains)) {
    throwIfAborted(signal)
    try {
      const text = (await frame.executeJavaScript(script, true)) as unknown
      throwIfAborted(signal)
      if (typeof text === 'string' && text.trim().length > 0) return text.trim()
    } catch (error) {
      if (signal?.aborted) throw error
      // Ignore inaccessible frames.
    }
  }
  return null
}

async function waitForLoginPageReady(
  getContents: () => Electron.WebContents | null | undefined,
  getLoginState: () => PortalLoginState,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    throwIfAborted(signal)
    const contents = getContents()
    if (contents && !contents.isDestroyed() && isChaoxingLoginUrl(contents.getURL())) return true
    if (getLoginState() === 'logged_in') return false
    await delay(250)
  }
  throwIfAborted(signal)
  return false
}

async function waitForAutoLoginOutcome(
  getContents: () => Electron.WebContents | null | undefined,
  getLoginState: () => PortalLoginState,
  getTrustedSsoDomains: () => readonly string[],
  timeoutMs: number,
  signal?: AbortSignal
): Promise<PortalAutoLoginResult> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    throwIfAborted(signal)
    if (getLoginState() === 'logged_in') {
      return { ok: true, message: '学习通登录成功', needsManual: false }
    }
    const contents = getContents()
    const error =
      contents && !contents.isDestroyed()
        ? await readLoginErrorFromTrustedFrames(contents, getTrustedSsoDomains(), signal)
        : null
    throwIfAborted(signal)
    if (error) return { ok: false, message: error, needsManual: true }
    await delay(500)
  }
  throwIfAborted(signal)
  return {
    ok: false,
    message: '登录未完成，可能需要验证码或二次验证，请在官方页面完成。',
    needsManual: true
  }
}

export interface PortalAutoLoginDeps {
  nextGeneration: () => number
  isCurrentGeneration: (generation: number) => boolean
  getCredentials: (accountId?: string) => Promise<{ username: string; password: string } | null>
  getLoginState: () => PortalLoginState
  hasView: () => boolean
  getContents: () => Electron.WebContents | null | undefined
  getTrustedSsoDomains: () => readonly string[]
  canSwitchAccount: () => { ok: boolean; reason: string | null }
  clearSession: (signal?: AbortSignal) => Promise<void>
  openHomeHidden: (signal?: AbortSignal) => Promise<void>
}

export async function runPortalAutoLogin(
  deps: PortalAutoLoginDeps,
  accountId?: string,
  signal?: AbortSignal
): Promise<PortalAutoLoginResult> {
  throwIfAborted(signal)
  const generation = deps.nextGeneration()
  const stale = (): PortalAutoLoginResult => ({
    ok: false,
    message: '登录请求已被更新的登录操作替代，本次结果已丢弃。',
    needsManual: true
  })
  const credentials = await deps.getCredentials(accountId)
  throwIfAborted(signal)
  if (!credentials) {
    throw new UserFacingError('CHAOXING_CREDENTIAL_MISSING', '请先在账号菜单中保存学习通账号和密码')
  }
  // SEC-002: 不能因为 Portal 仍处于 logged_in 就把当前会话当作目标账号。
  // 每次明确发起自动登录前都先清除隔离会话，再让目标账号重新登录。
  if (deps.getLoginState() === 'logged_in' || deps.hasView()) {
    const safety = deps.canSwitchAccount()
    if (!safety.ok) {
      return { ok: false, message: safety.reason ?? '当前页面不适宜切换账号', needsManual: true }
    }
    await deps.clearSession(signal)
  }
  throwIfAborted(signal)
  if (!deps.isCurrentGeneration(generation)) return stale()
  const contents = deps.getContents()
  if (!contents || contents.isDestroyed() || !isChaoxingLoginUrl(contents.getURL())) {
    await deps.openHomeHidden(signal)
  }
  throwIfAborted(signal)
  if (!deps.isCurrentGeneration(generation)) return stale()
  if (!(await waitForLoginPageReady(deps.getContents, deps.getLoginState, 12_000, signal))) {
    return {
      ok: false,
      message: '未能打开学习通登录页，请手动完成登录。',
      needsManual: true
    }
  }
  throwIfAborted(signal)
  if (!deps.isCurrentGeneration(generation)) return stale()
  const activeContents = deps.getContents()
  const submitted =
    activeContents && !activeContents.isDestroyed()
      ? await fillAndSubmitLoginInTrustedFrames(
          activeContents,
          credentials.username,
          credentials.password,
          deps.getTrustedSsoDomains(),
          signal
        )
      : false
  if (!submitted) {
    return {
      ok: false,
      message: '未找到学习通登录表单，请手动完成登录。',
      needsManual: true
    }
  }
  throwIfAborted(signal)
  const result = await waitForAutoLoginOutcome(
    deps.getContents,
    deps.getLoginState,
    deps.getTrustedSsoDomains,
    25_000,
    signal
  )
  throwIfAborted(signal)
  return deps.isCurrentGeneration(generation) ? result : stale()
}
