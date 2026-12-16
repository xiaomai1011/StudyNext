import type { LoginWatchPhase } from '@shared/platform-connector'

export interface LoginGateInspection {
  isLoginGate: boolean
  htmlSnippet?: string
}

export const MULTI_FRAME_LOGIN_GATE_SCRIPT = `(() => {
  const MAX_SNIPPET = 160000;
  const roots = [document];
  for (const node of Array.from(document.querySelectorAll('iframe, frame'))) {
    try {
      const win = node.contentWindow;
      if (!win || !win.location || win.location.origin !== location.origin) continue;
      const child = win.document;
      if (child && child.documentElement) roots.push(child);
    } catch (error) {
      continue;
    }
  }
  let visibleText = '';
  for (const doc of roots) {
    const body = doc.body || doc.documentElement;
    if (body && typeof body.innerText === 'string') visibleText += ' ' + body.innerText;
    else if (body && typeof body.textContent === 'string') visibleText += ' ' + body.textContent;
  }
  const hasLoginButton = (doc) => {
    for (const el of Array.from(doc.querySelectorAll('button, input[type=submit], input[type=button], a'))) {
      const label = ((el.textContent || '') + ' ' + (el.getAttribute('value') || '')).trim();
      if (/登录|登陆|login|sign\\s*in/i.test(label)) return true;
    }
    return false;
  };
  for (const doc of roots) {
    if (doc.querySelector && doc.querySelector('input[type=password]')) return { isLoginGate: true };
  }
  for (const doc of roots) {
    for (const input of Array.from(doc.querySelectorAll('input[name], input[id]'))) {
      const key = (input.getAttribute('name') || '') + ' ' + (input.getAttribute('id') || '');
      if (!/captcha|yzm|verifycode|checkcode/i.test(key)) continue;
      if ((input.closest && input.closest('form')) || doc.querySelector('form') || hasLoginButton(doc)) {
        return { isLoginGate: true };
      }
    }
  }
  const homeMarker = /退出|安全退出|注销|课表|成绩查询/;
  if (/扫码登录|微信扫码|企业微信登录|统一身份认证/.test(visibleText) && !homeMarker.test(visibleText)) {
    return { isLoginGate: true };
  }
  let html = '';
  for (const doc of roots) {
    const root = doc.documentElement;
    if (root && typeof root.outerHTML === 'string') html += (html ? '\\n' : '') + root.outerHTML;
    if (html.length >= MAX_SNIPPET) break;
  }
  return { isLoginGate: false, htmlSnippet: html.slice(0, MAX_SNIPPET) };
})()`

export function parseLoginGateInspectionResult(raw: unknown): LoginGateInspection {
  if (raw === true) return { isLoginGate: true }
  if (raw === false) return { isLoginGate: false }
  if (typeof raw === 'object' && raw !== null) {
    const candidate = raw as { isLoginGate?: unknown; htmlSnippet?: unknown }
    if (typeof candidate.isLoginGate === 'boolean') {
      return {
        isLoginGate: candidate.isLoginGate,
        ...(typeof candidate.htmlSnippet === 'string' ? { htmlSnippet: candidate.htmlSnippet } : {})
      }
    }
  }
  return { isLoginGate: false }
}

export interface LoginSessionWatcherOptions {
  verifySession: (signal: AbortSignal) => Promise<void> | void
  isAuthExpired?: (error: unknown) => boolean
  onAuthenticated: () => void | Promise<void>
  onStillUnauthenticated?: () => void
  onPhaseChange?: (phase: LoginWatchPhase) => void
  settleMs?: number
}

export interface LoginSessionWatcher {
  readonly phase: LoginWatchPhase
  getPhase: () => LoginWatchPhase
  arm: () => void
  check: (signal?: AbortSignal) => Promise<void>
  probe: (signal?: AbortSignal) => Promise<void>
  reset: () => void
  dispose: () => void
}

function defaultIsAuthExpired(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  const message = error instanceof Error ? error.message : ''
  return /(?:auth|session).*expir|expired|unauthorized|\b40[13]\b/i.test(`${name} ${message}`)
}

function waitForSettle(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      cleanup()
      reject(signal.reason ?? new Error('Login session watcher aborted'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export function createLoginSessionWatcher(
  options: LoginSessionWatcherOptions
): LoginSessionWatcher {
  const isAuthExpired = options.isAuthExpired ?? defaultIsAuthExpired
  let phase: LoginWatchPhase = 'idle'
  let generation = 0
  let activeToken: { controller: AbortController } | null = null
  let inFlight: Promise<void> | null = null
  let disposed = false

  const setPhase = (next: LoginWatchPhase): void => {
    if (phase === next) return
    phase = next
    options.onPhaseChange?.(next)
  }

  const abortActive = (): void => {
    generation += 1
    activeToken?.controller.abort(new Error('Login session watcher reset'))
    activeToken = null
    inFlight = null
  }

  const runCheck = (externalSignal?: AbortSignal): Promise<void> => {
    if (disposed) return Promise.resolve()
    if (inFlight) return inFlight
    if (externalSignal?.aborted) {
      setPhase('awaiting_auth')
      return Promise.resolve()
    }
    if (phase === 'probing' || phase === 'settling' || phase === 'ready') return Promise.resolve()
    if (phase === 'idle') setPhase('awaiting_auth')
    const currentGeneration = ++generation
    const controller = new AbortController()
    const token = { controller }
    activeToken = token
    let detachExternal: (() => void) | null = null
    if (externalSignal) {
      const onExternalAbort = (): void => controller.abort(externalSignal.reason)
      if (externalSignal.aborted) controller.abort(externalSignal.reason)
      else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true })
        detachExternal = () => externalSignal.removeEventListener('abort', onExternalAbort)
      }
    }
    setPhase('probing')
    const settleMs = Math.max(0, options.settleMs ?? 0)
    const stopIfAborted = (): boolean => {
      if (currentGeneration !== generation) return true
      if (!controller.signal.aborted) return false
      setPhase('awaiting_auth')
      return true
    }
    const run = (async () => {
      if (stopIfAborted()) return
      await options.verifySession(controller.signal)
      if (stopIfAborted()) return
      setPhase('settling')
      if (settleMs > 0) await waitForSettle(settleMs, controller.signal)
      if (stopIfAborted()) return
      await options.onAuthenticated()
      if (stopIfAborted()) return
      setPhase('ready')
    })()
      .catch((error: unknown) => {
        if (stopIfAborted()) return
        setPhase('awaiting_auth')
        if (isAuthExpired(error)) options.onStillUnauthenticated?.()
      })
      .finally(() => {
        detachExternal?.()
        if (activeToken === token) activeToken = null
        if (inFlight === run) inFlight = null
      })
    inFlight = run
    return run
  }

  return {
    get phase() {
      return phase
    },
    getPhase: () => phase,
    arm: () => {
      if (disposed) return
      abortActive()
      setPhase('awaiting_auth')
    },
    check: runCheck,
    probe: runCheck,
    reset: () => {
      abortActive()
      setPhase('idle')
    },
    dispose: () => {
      abortActive()
      setPhase('idle')
      disposed = true
    }
  }
}
