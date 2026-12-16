import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createLoginSessionWatcher,
  parseLoginGateInspectionResult
} from '../../src/main/portal/login-session-watcher'

afterEach(() => {
  vi.useRealTimers()
})

describe('parseLoginGateInspectionResult', () => {
  it('accepts legacy boolean executeJavaScript mocks', () => {
    expect(parseLoginGateInspectionResult(true)).toEqual({ isLoginGate: true })
    expect(parseLoginGateInspectionResult(false)).toEqual({ isLoginGate: false })
  })

  it('normalizes object results with an optional html snippet', () => {
    expect(
      parseLoginGateInspectionResult({
        isLoginGate: false,
        htmlSnippet: '<html><body>教务首页</body></html>'
      })
    ).toEqual({
      isLoginGate: false,
      htmlSnippet: '<html><body>教务首页</body></html>'
    })
    expect(parseLoginGateInspectionResult({ isLoginGate: true, htmlSnippet: 'ignored' })).toEqual({
      isLoginGate: true,
      htmlSnippet: 'ignored'
    })
    expect(parseLoginGateInspectionResult({ isLoginGate: true })).toEqual({ isLoginGate: true })
  })

  it('falls back to not-a-login-gate for malformed values', () => {
    expect(parseLoginGateInspectionResult(undefined)).toEqual({ isLoginGate: false })
    expect(parseLoginGateInspectionResult(null)).toEqual({ isLoginGate: false })
    expect(parseLoginGateInspectionResult('true')).toEqual({ isLoginGate: false })
    expect(parseLoginGateInspectionResult({ isLoginGate: 'yes' })).toEqual({ isLoginGate: false })
  })
})

describe('createLoginSessionWatcher', () => {
  it('walks awaiting_auth -> probing -> settling -> ready and runs onAuthenticated once', async () => {
    const phases: string[] = []
    const verifySession = vi.fn<(signal: AbortSignal) => Promise<void>>(async () => {})
    const onAuthenticated = vi.fn()
    const onStillUnauthenticated = vi.fn()
    const watcher = createLoginSessionWatcher({
      verifySession,
      isAuthExpired: () => false,
      onAuthenticated,
      onStillUnauthenticated,
      onPhaseChange: (phase) => phases.push(phase)
    })
    expect(watcher.phase).toBe('idle')
    watcher.arm()
    expect(watcher.phase).toBe('awaiting_auth')
    await watcher.check()
    expect(verifySession).toHaveBeenCalledOnce()
    const signal = verifySession.mock.calls[0]?.[0]
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(signal?.aborted).toBe(false)
    expect(onAuthenticated).toHaveBeenCalledOnce()
    expect(onStillUnauthenticated).not.toHaveBeenCalled()
    expect(phases).toEqual(['awaiting_auth', 'probing', 'settling', 'ready'])
    expect(watcher.phase).toBe('ready')
  })

  it('returns to awaiting_auth without authenticating when the session probe expires', async () => {
    const expired = Object.assign(new Error('请重新登录'), { name: 'JwxtAuthExpiredError' })
    const phases: string[] = []
    const onAuthenticated = vi.fn()
    const onStillUnauthenticated = vi.fn()
    const watcher = createLoginSessionWatcher({
      verifySession: vi.fn(async () => {
        throw expired
      }),
      isAuthExpired: (error) => error === expired,
      onAuthenticated,
      onStillUnauthenticated,
      onPhaseChange: (phase) => phases.push(phase)
    })
    watcher.arm()
    await watcher.check()
    expect(onAuthenticated).not.toHaveBeenCalled()
    expect(onStillUnauthenticated).toHaveBeenCalledOnce()
    expect(watcher.phase).toBe('awaiting_auth')
    expect(phases).toEqual(['awaiting_auth', 'probing', 'awaiting_auth'])
  })

  it('deduplicates concurrent probes and orders phases with a settle delay', async () => {
    vi.useFakeTimers()
    let release: () => void = () => undefined
    const verifySession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const onAuthenticated = vi.fn()
    const watcher = createLoginSessionWatcher({
      verifySession,
      isAuthExpired: () => false,
      onAuthenticated,
      settleMs: 100
    })
    watcher.arm()
    const first = watcher.check()
    const second = watcher.check()
    expect(second).toBe(first)
    await Promise.resolve()
    expect(watcher.phase).toBe('probing')
    expect(verifySession).toHaveBeenCalledOnce()

    release()
    await Promise.resolve()
    expect(watcher.phase).toBe('settling')
    expect(onAuthenticated).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(99)
    expect(onAuthenticated).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await first
    expect(onAuthenticated).toHaveBeenCalledOnce()
    expect(watcher.phase).toBe('ready')
  })

  it('drops an in-flight probe from an older generation after arm/reset', async () => {
    let release: () => void = () => undefined
    const verifySession = vi
      .fn<(signal: AbortSignal) => Promise<void>>()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve
          })
      )
      .mockResolvedValueOnce(undefined)
    const onAuthenticated = vi.fn()
    const watcher = createLoginSessionWatcher({
      verifySession,
      isAuthExpired: () => false,
      onAuthenticated
    })
    watcher.arm()
    const stale = watcher.check()
    expect(watcher.phase).toBe('probing')
    watcher.arm()
    expect(watcher.phase).toBe('awaiting_auth')
    release()
    await stale
    expect(onAuthenticated).not.toHaveBeenCalled()

    await watcher.check()
    expect(verifySession).toHaveBeenCalledTimes(2)
    expect(onAuthenticated).toHaveBeenCalledOnce()
    expect(watcher.phase).toBe('ready')
  })

  it('honors an external AbortSignal and allows a later probe', async () => {
    const verifySession = vi
      .fn<(signal: AbortSignal) => Promise<void>>()
      .mockImplementationOnce(
        (signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
          })
      )
      .mockResolvedValueOnce(undefined)
    const onAuthenticated = vi.fn()
    const watcher = createLoginSessionWatcher({
      verifySession,
      isAuthExpired: () => false,
      onAuthenticated
    })
    watcher.arm()
    const abort = new AbortController()
    const aborted = watcher.check(abort.signal)
    expect(watcher.phase).toBe('probing')
    abort.abort(new Error('cancelled'))
    await aborted
    expect(onAuthenticated).not.toHaveBeenCalled()
    expect(watcher.phase).toBe('awaiting_auth')
    await watcher.check()
    expect(onAuthenticated).toHaveBeenCalledOnce()
    expect(watcher.phase).toBe('ready')
  })
})
