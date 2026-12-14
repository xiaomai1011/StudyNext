import { describe, expect, it, vi } from 'vitest'
import { createEmptyDefaultQuestionAnswer } from '@shared/homework-submission'
import {
  clearDraftTransaction,
  clearQuestionAnswer,
  flushDraftWrites
} from '../../src/renderer/src/components/homework-submission/draft-writes'
import { runPortalRequest } from '../../src/renderer/src/lib/portal-request'
import { parseCustomReminderMinutes } from '../../src/renderer/src/lib/task-editor-due'
import { workspaceCapabilities } from '../../src/renderer/src/lib/workspace-capabilities'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { resolve, reject, promise }
}

describe('homework draft clearing', () => {
  it('waits for the existing write, preserves dirty content on failed clear, and blocks a failed close flush', async () => {
    const dirty = { current: true }
    const pending = deferred<boolean>()
    const clear = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('clear failed'))
    const clearing = clearDraftTransaction(dirty, pending.promise, clear)
    expect(clear).not.toHaveBeenCalled()
    expect(dirty.current).toBe(true)
    pending.resolve(true)
    await expect(clearing).rejects.toThrow('clear failed')
    const failingSave = vi.fn<() => Promise<boolean>>().mockResolvedValue(false)
    await expect(flushDraftWrites(dirty, { current: null }, true, failingSave)).resolves.toBe(
      'save-failed'
    )
    expect(failingSave).toHaveBeenCalledOnce()
    await expect(
      flushDraftWrites(dirty, { current: null }, true, async () => {
        dirty.current = false
        return true
      })
    ).resolves.toBe('clean')
  })

  it('only marks clean after the clear IPC succeeds', async () => {
    const dirty = { current: true }
    const ipc = deferred<void>()
    const transaction = clearDraftTransaction(dirty, null, () => ipc.promise)
    expect(dirty.current).toBe(true)
    ipc.resolve()
    await transaction
    expect(dirty.current).toBe(false)
  })

  it('clears only the active answer without modifying the undo snapshot', () => {
    const first = {
      ...createEmptyDefaultQuestionAnswer(),
      questionKey: 'first',
      contentMarkdown: '第一题'
    }
    const second = {
      ...first,
      questionKey: 'second',
      contentMarkdown: '第二题',
      files: [
        {
          id: 'file-1',
          name: 'answer.pdf',
          sizeBytes: 50,
          filePath: 'D:/test/answer.pdf'
        }
      ]
    }
    const snapshot = [first, second]
    const cleared = clearQuestionAnswer(snapshot, 'second')
    expect(cleared[0]).toBe(first)
    expect(cleared[1]).toMatchObject({ contentMarkdown: '', files: [] })
    expect(snapshot[1]).toBe(second)
    expect(second.files).toHaveLength(1)
  })
})

describe('native portal open intent', () => {
  function fixture() {
    const layout = deferred<void>()
    let requestSeq = 1
    const open = vi.fn<() => Promise<void>>().mockResolvedValue()
    const readState = vi.fn<() => Promise<string>>().mockResolvedValue('ready')
    const report = vi.fn()
    const fail = vi.fn()
    const request = runPortalRequest({
      isCurrent: () => requestSeq === 1,
      prepare: () => undefined,
      waitForLayout: () => layout.promise,
      open,
      readState,
      report,
      fail
    })
    return {
      layout,
      open,
      readState,
      report,
      fail,
      request,
      invalidate: () => {
        requestSeq += 1
      }
    }
  }

  it('does not launch an old native view after close during layout', async () => {
    const state = fixture()
    state.invalidate()
    state.layout.resolve()
    await state.request
    expect(state.open).not.toHaveBeenCalled()
    expect(state.report).not.toHaveBeenCalled()
  })

  it('does not report a stale failure after a new request', async () => {
    const state = fixture()
    const ipc = deferred<void>()
    state.open.mockReturnValue(ipc.promise)
    state.layout.resolve()
    await vi.waitFor(() => expect(state.open).toHaveBeenCalledOnce())
    state.invalidate()
    ipc.reject(new Error('stale'))
    await state.request
    expect(state.fail).not.toHaveBeenCalled()
    expect(state.readState).not.toHaveBeenCalled()
  })
})

describe('form validation and workspace capabilities', () => {
  it.each(['37abc', '37.5', '1e2', '4', '43201', ''])(
    'rejects invalid reminder minutes %j',
    (input) => {
      expect(parseCustomReminderMinutes(input)).toBeNull()
    }
  )

  it.each([
    [' 37 ', 37],
    ['0005', 5],
    ['43200', 43200]
  ] as const)('accepts valid reminder minutes %j', (input, expected) => {
    expect(parseCustomReminderMinutes(input)).toBe(expected)
  })

  it('uses the same restrictions across write surfaces in the historical workspace', () => {
    expect(workspaceCapabilities('readonly')).toEqual({
      readOnly: true,
      canEditTask: false,
      canWriteSettings: false,
      canImport: false,
      canDownload: false,
      canManageNotes: false,
      canSync: false
    })
    expect(workspaceCapabilities().canImport).toBe(true)
  })
})
