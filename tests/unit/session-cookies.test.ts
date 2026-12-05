import { describe, expect, it, vi } from 'vitest'
import {
  buildPersistentCookieDetails,
  CHAOXING_SESSION_COOKIE_TTL_SECONDS,
  isChaoxingCookieDomain,
  persistChaoxingSessionCookies
} from '../../src/main/portal/session-cookies'

const NOW = 1_700_000_000
const EXPIRATION = NOW + CHAOXING_SESSION_COOKIE_TTL_SECONDS

function sessionCookie(overrides: Partial<Electron.Cookie> = {}): Electron.Cookie {
  return {
    domain: '.chaoxing.com',
    name: 'test-session',
    value: 'fixture',
    path: '/',
    session: true,
    httpOnly: true,
    secure: false,
    sameSite: 'unspecified',
    ...overrides
  }
}

describe('isChaoxingCookieDomain', () => {
  it.each(['.chaoxing.com', 'i.chaoxing.com', 'xuexitong.com', ' .Mooc.XUEXITONG.COM '])(
    'accepts %s',
    (domain) => expect(isChaoxingCookieDomain(domain)).toBe(true)
  )

  it.each(['evilchaoxing.com', 'chaoxing.com.example.com', 'example.com', '', undefined])(
    'rejects %s',
    (domain) => expect(isChaoxingCookieDomain(domain)).toBe(false)
  )
})

describe('buildPersistentCookieDetails', () => {
  it('keeps the domain scope and attributes of a domain cookie', () => {
    expect(buildPersistentCookieDetails(sessionCookie(), EXPIRATION)).toEqual({
      url: 'https://chaoxing.com/',
      domain: '.chaoxing.com',
      name: 'test-session',
      value: 'fixture',
      path: '/',
      httpOnly: true,
      secure: false,
      expirationDate: EXPIRATION
    })
  })

  it('keeps a host-only cookie host-only and normalizes its path', () => {
    const details = buildPersistentCookieDetails(
      sessionCookie({ domain: 'i.chaoxing.com', hostOnly: true, path: 'invalid' }),
      EXPIRATION
    )
    expect(details).toMatchObject({ url: 'https://i.chaoxing.com/', path: '/' })
    expect(details).not.toHaveProperty('domain')
  })

  it.each<Partial<Electron.Cookie>>([
    { session: false, expirationDate: EXPIRATION },
    { domain: 'example.com' },
    { name: '' }
  ])('skips ineligible cookies (%j)', (overrides) => {
    expect(buildPersistentCookieDetails(sessionCookie(overrides), EXPIRATION)).toBeNull()
  })

  it('omits SameSite=None for an insecure cookie', () => {
    const details = buildPersistentCookieDetails(
      sessionCookie({ sameSite: 'no_restriction' }),
      EXPIRATION
    )
    expect(details).not.toBeNull()
    expect(details).not.toHaveProperty('sameSite')
  })

  it.each(['lax', 'strict', 'no_restriction'] as const)(
    'preserves SameSite %s for a secure cookie',
    (sameSite) => {
      expect(
        buildPersistentCookieDetails(
          sessionCookie({ secure: true, sameSite, path: '/portal' }),
          EXPIRATION
        )
      ).toMatchObject({
        secure: true,
        sameSite,
        path: '/portal',
        url: 'https://chaoxing.com/portal'
      })
    }
  )
})

describe('persistChaoxingSessionCookies', () => {
  it('promotes eligible session cookies, skips rejected writes, and flushes after the last write', async () => {
    const cookies = {
      get: vi
        .fn()
        .mockResolvedValue([
          sessionCookie({ name: 'rejected' }),
          sessionCookie({ name: 'persistent', session: false, expirationDate: EXPIRATION }),
          sessionCookie({ name: 'unrelated', domain: 'evilchaoxing.com' }),
          sessionCookie({ name: 'eligible', domain: 'xuexitong.com', session: false })
        ]),
      set: vi.fn().mockRejectedValueOnce(new Error('rejected cookie')).mockResolvedValue(undefined),
      flushStore: vi.fn().mockResolvedValue(undefined)
    }

    await expect(persistChaoxingSessionCookies(cookies, NOW)).resolves.toBe(1)
    expect(cookies.get).toHaveBeenCalledWith({})
    expect(cookies.set).toHaveBeenCalledTimes(2)
    expect(cookies.set).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: 'rejected' }))
    expect(cookies.set).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ name: 'eligible', expirationDate: NOW + 14 * 24 * 60 * 60 })
    )
    expect(cookies.flushStore).toHaveBeenCalledExactlyOnceWith()
    expect(cookies.set.mock.invocationCallOrder[1]).toBeLessThan(
      cookies.flushStore.mock.invocationCallOrder[0]!
    )
  })

  it('flushes even if reading cookies fails', async () => {
    const error = new Error('unavailable cookie store')
    const cookies = {
      get: vi.fn().mockRejectedValue(error),
      set: vi.fn(),
      flushStore: vi.fn().mockResolvedValue(undefined)
    }
    await expect(persistChaoxingSessionCookies(cookies, NOW)).rejects.toBe(error)
    expect(cookies.set).not.toHaveBeenCalled()
    expect(cookies.flushStore).toHaveBeenCalledExactlyOnceWith()
  })
})
