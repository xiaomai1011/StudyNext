import * as electron from 'electron'
import type { Session, WebPreferences } from 'electron'
import { extname } from 'node:path'
import { PORTAL_PARTITION, UNIPUS_PORTAL_PARTITION } from '@shared/constants'
import {
  detectPortalPlatform,
  isAllowedPortalUrl,
  isValidDnsHostname,
  upgradePortalHttpUrl
} from '@shared/portal-url'
import type { PlatformId } from '@shared/types'
import {
  decodeDownloadFilename,
  downloadBasename,
  extractContentDispositionFilename
} from './download-filename'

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
  if (isUnipusHost(rawUrl) || isChaoxingCdnUrl(rawUrl)) return false
  return isAllowedPortalUrl(rawUrl) || isTrustedSsoUrl(rawUrl, trustedSsoDomains)
}

function isChaoxingCdnDomain(hostname: string): boolean {
  return hostname === 'cldisk.com' || hostname.endsWith('.cldisk.com')
}

function isChaoxingCdnHost(hostname: string): boolean {
  return isValidDnsHostname(hostname) && isChaoxingCdnDomain(hostname)
}

function isChaoxingCdnUrl(rawUrl: string): boolean {
  try {
    return isChaoxingCdnDomain(new URL(rawUrl).hostname.replace(/\.$/, ''))
  } catch {
    return false
  }
}

export function isAllowedChaoxingSubframeUrl(
  rawUrl: string,
  trustedSsoDomains: readonly string[]
): boolean {
  if (rawUrl === 'about:blank' || rawUrl === 'about:srcdoc') return true
  const target = rawUrl.startsWith('blob:') ? rawUrl.slice('blob:'.length) : rawUrl
  if (isPortalNavigationAllowed(target, trustedSsoDomains, 'chaoxing')) return true
  try {
    const url = new URL(target)
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      isChaoxingCdnHost(url.hostname)
    )
  } catch {
    return false
  }
}

export function upgradeChaoxingResourceHttpUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl)
    if (
      url.protocol !== 'http:' ||
      url.username ||
      url.password ||
      url.port ||
      !isValidDnsHostname(url.hostname)
    )
      return null
    if (!isChaoxingCdnHost(url.hostname)) return upgradePortalHttpUrl(rawUrl)
    url.protocol = 'https:'
    return url.href
  } catch {
    return null
  }
}

const DOWNLOAD_PATH = /^\/(?:download\/|file\/download\/|ananas\/file\/download)/i
const DOWNLOAD_EXTENSION =
  /\.(?:pdf|docx?|pptx?|xlsx?|wps|et|dps|zip|rar|7z|tar|gz|txt|md|csv|rtf|epub|mp3|mp4|wav|m4a|png|jpe?g|gif|webp|bmp|svg|c|cpp|h|py|java|js|ts|json|xml|sql)$/i

export function resolveChaoxingPortalDownloadHandoffUrl(rawUrl: string): string | null {
  try {
    const url = new URL(upgradeChaoxingResourceHttpUrl(rawUrl) ?? rawUrl)
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      (url.port && url.port !== '443') ||
      !isChaoxingCdnHost(url.hostname)
    ) {
      return null
    }
    const params = url.searchParams
    const hasDownloadIntent =
      DOWNLOAD_PATH.test(url.pathname) ||
      ['fn', 'attname', 'filename', 'download', 'response-content-disposition'].some((key) =>
        params.has(key)
      ) ||
      (params.has('at_') && params.has('ak_')) ||
      DOWNLOAD_EXTENSION.test(url.pathname)
    return hasDownloadIntent ? url.href : null
  } catch {
    return null
  }
}

function parseDownloadUrl(value: string | null | undefined): URL | null {
  try {
    return value ? new URL(value) : null
  } catch {
    return null
  }
}

function filenameFromQuery(url: URL | null, keys: string[]): string | null {
  for (const key of keys) {
    const filename = downloadBasename(url?.searchParams.get(key) ?? '')
    if (filename) return filename
  }
  return null
}

export function extractPortalDownloadFilename(
  downloadUrl: string,
  refererUrl?: string | null
): string {
  const url = parseDownloadUrl(downloadUrl)
  const suggested =
    filenameFromQuery(url, ['fn', 'filename', 'attname', 'fileOriName', 'name']) ??
    extractContentDispositionFilename(
      url?.searchParams.get('response-content-disposition') ?? undefined
    ) ??
    filenameFromQuery(parseDownloadUrl(refererUrl), ['fileOriName', 'filename', 'fn'])
  if (suggested) return suggested

  const basename = downloadBasename(decodeDownloadFilename(url?.pathname.split('/').pop() ?? ''))
  return basename && /^\.[a-z0-9]+$/i.test(extname(basename)) ? basename : 'download'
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
