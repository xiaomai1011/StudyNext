import { session } from 'electron'
import { ALLOWED_PORTAL_HOSTS, PORTAL_PARTITION } from '@shared/constants'

export const CHAOXING_SESSION_COOKIE_TTL_SECONDS = 14 * 24 * 60 * 60

export function isChaoxingCookieDomain(domain: string | undefined): boolean {
  const normalized = domain?.trim().toLowerCase().replace(/^\./, '')
  return ALLOWED_PORTAL_HOSTS.some(
    (host) => normalized === host || normalized?.endsWith(`.${host}`)
  )
}

export function buildPersistentCookieDetails(
  cookie: Electron.Cookie,
  expirationDate: number
): Electron.CookiesSetDetails | null {
  if (cookie.session !== true && cookie.expirationDate !== undefined) return null

  const rawDomain = cookie.domain?.trim()
  if (!rawDomain || !isChaoxingCookieDomain(rawDomain) || cookie.name.length === 0) return null

  const host = rawDomain.replace(/^\./, '')
  const path = cookie.path?.startsWith('/') ? cookie.path : '/'
  const { name, value, sameSite } = cookie
  const secure = cookie.secure === true
  const keepSameSite =
    sameSite === 'lax' || sameSite === 'strict' || (sameSite === 'no_restriction' && secure)

  return {
    url: `https://${host}${path}`,
    ...(rawDomain.startsWith('.') ? { domain: rawDomain } : {}),
    name,
    value,
    path,
    httpOnly: cookie.httpOnly === true,
    secure,
    expirationDate,
    ...(keepSameSite ? { sameSite } : {})
  }
}

export async function persistChaoxingSessionCookies(
  cookies: Pick<Electron.Cookies, 'get' | 'set' | 'flushStore'>,
  nowSeconds = Math.floor(Date.now() / 1000)
): Promise<number> {
  const expirationDate = nowSeconds + CHAOXING_SESSION_COOKIE_TTL_SECONDS
  let persisted = 0
  try {
    const all = await cookies.get({})
    for (const cookie of all) {
      const details = buildPersistentCookieDetails(cookie, expirationDate)
      if (!details) continue
      try {
        await cookies.set(details)
        persisted += 1
      } catch {
        // Chromium may reject individual cookies. Keep processing the remaining ones.
      }
    }
  } finally {
    await cookies.flushStore()
  }
  return persisted
}

let pendingPersistence: Promise<unknown> = Promise.resolve()

export async function persistPortalPartitionSessionCookies(): Promise<number> {
  const persistence = pendingPersistence.then(() =>
    persistChaoxingSessionCookies(session.fromPartition(PORTAL_PARTITION).cookies)
  )
  pendingPersistence = persistence.catch(() => undefined)
  return persistence
}

export async function waitForPortalSessionCookiePersistence(): Promise<void> {
  await pendingPersistence
}
