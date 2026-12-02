import * as electron from 'electron'
import type { WebPreferences } from 'electron'
import { PORTAL_PARTITION } from '@shared/constants'
import { isAllowedPortalUrl, upgradePortalHttpUrl } from '@shared/portal-url'

export { isAllowedPortalUrl, upgradePortalHttpUrl }

export function isTrustedSsoUrl(rawUrl: string, trustedDomains: readonly string[]): boolean {
  if (trustedDomains.length === 0) return false
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    if (url.port && url.port !== '443') return false
    const hostname = url.hostname.toLocaleLowerCase()
    return trustedDomains.some((rawDomain) => {
      const domain = rawDomain.trim().toLocaleLowerCase()
      if (!domain || domain.includes('*') || domain.includes('/')) return false
      return hostname === domain || hostname.endsWith(`.${domain}`)
    })
  } catch {
    return false
  }
}

export function isPortalNavigationAllowed(
  rawUrl: string,
  trustedSsoDomains: readonly string[]
): boolean {
  return isAllowedPortalUrl(rawUrl) || isTrustedSsoUrl(rawUrl, trustedSsoDomains)
}

export function safeDisplayUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    return `${url.origin}${url.pathname}`
  } catch {
    return ''
  }
}

export interface PortalWebPreferencesOptions {
  /** Force the DevTools gate instead of deriving it from the packaged state. */
  allowDevTools?: boolean
}

function isPackagedRuntime(): boolean {
  // In pure Node (Vitest) the electron package resolves to a path string, so
  // `app` is undefined and this safely reports "not packaged".
  return electron.app?.isPackaged === true
}

export function buildPortalWebPreferences(
  options: PortalWebPreferencesOptions = {}
): WebPreferences {
  return {
    partition: PORTAL_PARTITION,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webviewTag: false,
    spellcheck: false,
    backgroundThrottling: false,
    // Official pages are untrusted remote content: DevTools stay available
    // while developing, but must not ship in packaged builds.
    devTools: options.allowDevTools ?? !isPackagedRuntime()
  }
}

export function buildPortalSecurityState() {
  const prefs = buildPortalWebPreferences()
  return {
    sandbox: prefs.sandbox === true,
    contextIsolation: prefs.contextIsolation === true,
    nodeIntegration: prefs.nodeIntegration === true,
    hasPreload: false,
    partition: PORTAL_PARTITION
  }
}
