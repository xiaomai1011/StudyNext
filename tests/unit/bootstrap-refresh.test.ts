import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBootstrapRefreshQueue,
  type IncrementalRefreshResult
} from '../../src/shared/bootstrap-refresh'

describe('coalesced renderer note refreshes', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries a note refresh discarded after an unrelated local update', async () => {
    let finish!: (result: IncrementalRefreshResult) => void
    const refresh = vi
      .fn<() => Promise<IncrementalRefreshResult>>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          })
      )
      .mockResolvedValue('applied')
    const queue = createBootstrapRefreshQueue(refresh, () => 'current-workspace')
    queue.request()
    finish('discarded')
    await vi.advanceTimersByTimeAsync(49)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(2)
    await vi.runAllTimersAsync()
    expect(refresh).toHaveBeenCalledTimes(2)
    queue.dispose()
  })

  it.each(['bounded', 'unmounted', 'switched'] as const)(
    'stops retries when %s',
    async (reason) => {
      const refresh = vi
        .fn<() => Promise<IncrementalRefreshResult>>()
        .mockResolvedValue('discarded')
      let workspace = 'initial'
      const queue = createBootstrapRefreshQueue(refresh, () => workspace)
      queue.request()
      await vi.advanceTimersByTimeAsync(1)
      if (reason === 'unmounted') queue.dispose()
      if (reason === 'switched') workspace = 'another-workspace'
      await vi.runAllTimersAsync()
      expect(refresh).toHaveBeenCalledTimes(reason === 'bounded' ? 3 : 1)
      queue.dispose()
    }
  )
})
