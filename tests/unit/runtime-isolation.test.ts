import { describe, expect, it } from 'vitest'
import {
  isIsolatedRuntime,
  shouldMutateHostOsIntegrations,
  shouldRegisterProtocolHandler
} from '../../src/main/lib/runtime-isolation'

describe('runtime isolation', () => {
  describe.each([false, true])('isPackaged=%s', (isPackaged) => {
    describe.each([
      { background: undefined, backgroundIsolated: false },
      { background: '0', backgroundIsolated: false },
      { background: '1', backgroundIsolated: true },
      { background: 'true', backgroundIsolated: false }
    ])('STUDYNEXT_TEST_BACKGROUND=$background', ({ background, backgroundIsolated }) => {
      it.each([
        { dataDir: undefined, dataDirIsolated: false },
        { dataDir: '', dataDirIsolated: false },
        { dataDir: ' \t ', dataDirIsolated: false },
        { dataDir: ' test-profile ', dataDirIsolated: true }
      ])('STUDYNEXT_DATA_DIR=$dataDir', ({ dataDir, dataDirIsolated }) => {
        const env = { STUDYNEXT_TEST_BACKGROUND: background, STUDYNEXT_DATA_DIR: dataDir }
        const isolated = backgroundIsolated || dataDirIsolated
        expect(isIsolatedRuntime(env)).toBe(isolated)
        expect(shouldRegisterProtocolHandler(env)).toBe(!isolated)
        expect(shouldMutateHostOsIntegrations({ isPackaged, env })).toBe(isPackaged && !isolated)
      })
    })
  })
})
