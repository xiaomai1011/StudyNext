import * as electron from 'electron'
import type { Session, WebPreferences } from 'electron'
import { PORTAL_PARTITION, UNIPUS_PORTAL_PARTITION } from '@shared/constants'
import { detectPortalPlatform, isAllowedPortalUrl, upgradePortalHttpUrl } from '@shared/portal-url'
import type { PlatformId } from '@shared/types'

export { detectPortalPlatform, isAllowedPortalUrl, upgradePortalHttpUrl }

export function portalPartition(platform: PlatformId): string {
  return platform === 'unipus' ? UNIPUS_PORTAL_PARTITION : PORTAL_PARTITION
}

export function denyPortalPermissions(
  portalSession: Pick<Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>
): void {
  // Deny all permissions, including media, mediaKeySystem, geolocation and notifications.
  portalSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  portalSession.setPermissionCheckHandler(() => false)
}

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
  trustedSsoDomains: readonly string[],
  platform: PlatformId = 'chaoxing'
): boolean {
  if (platform === 'unipus') return isAllowedPortalUrl(rawUrl, 'unipus')
  // A configured campus SSO domain cannot move Unipus into the Chaoxing partition.
  if (isUnipusHost(rawUrl)) return false
  return isAllowedPortalUrl(rawUrl) || isTrustedSsoUrl(rawUrl, trustedSsoDomains)
}

function isUnipusHost(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.replace(/\.$/, '')
    return hostname === 'unipus.cn' || hostname.endsWith('.unipus.cn')
  } catch {
    return false
  }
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
  partition?: string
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
    partition: options.partition ?? PORTAL_PARTITION,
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

export function buildPortalSecurityState(partition = PORTAL_PARTITION) {
  const prefs = buildPortalWebPreferences({ partition })
  return {
    sandbox: prefs.sandbox === true,
    contextIsolation: prefs.contextIsolation === true,
    nodeIntegration: prefs.nodeIntegration === true,
    hasPreload: false,
    partition
  }
}
