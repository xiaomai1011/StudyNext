import { isUnipusAuthInterruptionUrl } from '@shared/portal-url'
import {
  earlierUnipusExpiry,
  isUnipusJwt,
  readUnipusRefreshToken,
  unipusTokenExpiry as expiry
} from '../integrations/unipus/tokens'
import type { UnipusAuthContext } from '../integrations/unipus/types'

const AUTH_ORIGINS = new Set(['https://ucloud.unipus.cn', 'https://uai.unipus.cn'])
export const UNIPUS_AUTH_SNAPSHOT_SCRIPT = `(() => {
  if (location.origin !== 'https://ucloud.unipus.cn' && location.origin !== 'https://uai.unipus.cn') return null;
  try {
    return { url: location.href, portal: localStorage.getItem('PORTAL_STATE_PERSISTENT'), token: localStorage.getItem('__token') };
  } catch { return null; }
})()`

export function isUnipusAuthContextPage(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      !url.username &&
      !url.password &&
      AUTH_ORIGINS.has(url.origin) &&
      !isUnipusAuthInterruptionUrl(raw)
    )
  } catch {
    return false
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string' || value.length > 250_000) return value
  try {
    return JSON.parse(value) as unknown
  } catch {
    return value
  }
}

function id(...values: unknown[]): string | null {
  for (const value of values) {
    const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
    if (typeof text === 'string' && /^[A-Za-z0-9_.:@-]{1,160}$/.test(text)) return text
  }
  return null
}

function jwt(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value !== 'string') continue
    const raw = value.trim().replace(/^Bearer\s+/i, '')
    if (isUnipusJwt(raw)) return raw
  }
  return null
}

function profileString(value: unknown): string | null {
  return typeof value === 'string' ? value.trim().slice(0, 160) || null : null
}

function jwtClaims(authorization: string): Record<string, unknown> {
  return record(
    parseJson(Buffer.from(authorization.split('.')[1] ?? '', 'base64url').toString('utf8'))
  )
}

export function parseUnipusCookieAuth(
  cookie: Pick<Electron.Cookie, 'value' | 'expirationDate'>,
  cachedSchoolId: string | null
): UnipusAuthContext | null {
  const authorization = jwt(cookie.value)
  if (!authorization) return null
  const claims = jwtClaims(authorization)
  const openId = id(
    claims.ssoId,
    claims.openId,
    claims.openid,
    claims.sub,
    claims.userId,
    claims.uid
  )
  const schoolId = id(claims.schId, claims.schoolId, cachedSchoolId)
  if (!openId || !schoolId) return null
  const claimExpiry = expiry(claims.exp)
  const cookieExpiry = expiry(cookie.expirationDate)
  return {
    authorization,
    openId,
    schoolId,
    displayName: null,
    schoolName: null,
    jwtExpire: earlierUnipusExpiry(claimExpiry, cookieExpiry)
  }
}

export function parseUnipusAuthSnapshot(
  snapshot: unknown,
  cookieJwt?: string,
  cachedSchoolId?: string | null
): UnipusAuthContext | null {
  const { url, portal, token: rawToken } = record(snapshot)
  if (typeof url !== 'string' || !isUnipusAuthContextPage(url)) return null
  const decoded = record(parseJson(portal))
  const state = record(parseJson(decoded.state ?? decoded))
  const token = parseJson(rawToken)
  const tokenRecord = record(token)
  const tokenInfo = record(parseJson(state.tokenInfo))
  // The official refresh flow updates tokenInfo and __token, not legacy Authorization.
  const infoJwt = jwt(tokenInfo.jwt)
  const recordJwt = jwt(tokenRecord.jwt)
  const authorization =
    infoJwt ?? recordJwt ?? jwt(state.Authorization, tokenRecord.Authorization, token, cookieJwt)
  if (!authorization) return null

  // Claims help detect mixed accounts in stale portal storage. The HTTPS account
  // check still validates the JWT before its identity is bound or used to sync.
  const claims = jwtClaims(authorization)
  const claimOpenId = id(
    claims.ssoId,
    claims.openId,
    claims.openid,
    claims.sub,
    claims.userId,
    claims.uid
  )
  const storedOpenId = id(state.ssoId, state.openId, tokenRecord.ssoId, tokenRecord.openId)
  if (claimOpenId && storedOpenId && claimOpenId !== storedOpenId) return null
  const openId = claimOpenId ?? storedOpenId
  const schoolId = id(
    state.schId,
    state.schoolId,
    tokenRecord.schId,
    claims.schId,
    claims.schoolId,
    cachedSchoolId
  )
  if (!openId || !schoolId) return null
  const portalExpiry =
    (infoJwt === authorization ? expiry(tokenInfo.jwtExpire) : null) ??
    (recordJwt === authorization ? expiry(tokenRecord.jwtExpire) : null)
  return {
    authorization,
    openId,
    schoolId,
    displayName: profileString(state.name),
    schoolName: profileString(state.schName),
    jwtExpire: earlierUnipusExpiry(expiry(claims.exp), portalExpiry),
    refreshToken: readUnipusRefreshToken(tokenInfo.rt ?? tokenRecord.rt),
    refreshTokenExpire: expiry(tokenInfo.rtExpire) ?? expiry(tokenRecord.rtExpire)
  }
}
