export type IncrementalRefreshResult = 'applied' | 'discarded' | 'failed'

/** Coalesce update notifications and retry briefly when a local revision wins the race. */
export function createBootstrapRefreshQueue(
  refresh: () => Promise<IncrementalRefreshResult>,
  getIdentity: () => string | null
) {
  let disposed = false
  let inFlight = false
  let queued: { identity: string | null } | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const run = async (identity: string | null, retries: number): Promise<void> => {
    if (disposed || getIdentity() !== identity) return
    inFlight = true
    const result = await refresh().catch(() => 'failed')
    inFlight = false
    if (disposed) return
    const next = queued
    queued = undefined
    if (next) {
      void run(next.identity, 2)
    } else if (result === 'discarded' && retries > 0 && getIdentity() === identity) {
      retryTimer = setTimeout(() => {
        retryTimer = undefined
        void run(identity, retries - 1)
      }, 50)
    }
  }

  return {
    request(): void {
      if (disposed) return
      const identity = getIdentity()
      if (inFlight) {
        queued = { identity }
      } else {
        clearTimeout(retryTimer)
        retryTimer = undefined
        void run(identity, 2)
      }
    },
    dispose(): void {
      disposed = true
      queued = undefined
      clearTimeout(retryTimer)
    }
  }
}
