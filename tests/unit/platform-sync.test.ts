import { describe, expect, it } from 'vitest'
import { DATA_SOURCE_LABELS } from '../../src/shared/platform-connector'
import {
  formatJwxtSyncProgress,
  isJwxtEligibleForTopbarSync,
  JWXT_MODULE_LABELS,
  resolveMultiPlatformSyncOverlay,
  resolveTopbarSyncButtonMeta,
  resolveUnifiedSyncOverlay,
  type MultiPlatformSyncOverlayState,
  type PlatformSyncChannelState,
  type UnifiedSyncOverlayInput
} from '../../src/shared/platform-sync'
import type { TopbarSyncIndicator } from '../../src/shared/sync-feedback'
import type {
  JwxtModuleName,
  JwxtModuleState,
  JwxtStatus,
  SyncProgressEvent
} from '../../src/shared/types'

const MODULE_NAMES: readonly JwxtModuleName[] = [
  'schedule',
  'grades',
  'academicProgress',
  'exams',
  'notices',
  'profile'
]

function jwxtStatus(overrides: Partial<JwxtStatus> = {}): JwxtStatus {
  return {
    configured: true,
    baseUrl: 'https://jw.example.edu',
    isHttp: false,
    adapterKind: 'zfsoft',
    authState: 'authenticated',
    syncState: 'success',
    message: '',
    checkedAt: null,
    lastSyncAt: null,
    lastCompleteSyncAt: null,
    lastOutcome: null,
    modules: {
      schedule: { state: 'valid', count: 1, updatedAt: null, message: null },
      grades: { state: 'valid', count: 1, updatedAt: null, message: null },
      academicProgress: { state: 'valid', count: 1, updatedAt: null, message: null },
      exams: { state: 'valid', count: 1, updatedAt: null, message: null },
      notices: { state: 'valid', count: 1, updatedAt: null, message: null },
      profile: { state: 'valid', count: 1, updatedAt: null, message: null }
    },
    warnings: [],
    ...overrides
  }
}

function progress(message: string, current: number, total: number): SyncProgressEvent {
  return { phase: 'courses', message, current, total }
}

function overlayInput(overrides: Partial<UnifiedSyncOverlayInput> = {}): UnifiedSyncOverlayInput {
  return {
    chaoxing: { syncing: false, cancelling: false, progress: null },
    unipus: { syncing: false, cancelling: false, progress: null },
    ...overrides
  }
}

const BASE_INDICATOR: TopbarSyncIndicator = {
  tone: 'online',
  label: '已连接学习通 · Web Session',
  tooltip: '已连接学习通 · Web Session · 点击同步'
}

describe('isJwxtEligibleForTopbarSync', () => {
  it('only allows configured, authenticated zfsoft when idle', () => {
    expect(isJwxtEligibleForTopbarSync(jwxtStatus(), false, false)).toBe(true)
    expect(isJwxtEligibleForTopbarSync(null, false, false)).toBe(false)
    expect(isJwxtEligibleForTopbarSync(undefined, false, false)).toBe(false)
    expect(isJwxtEligibleForTopbarSync(jwxtStatus({ configured: false }), false, false)).toBe(false)
    expect(isJwxtEligibleForTopbarSync(jwxtStatus({ adapterKind: 'generic' }), false, false)).toBe(
      false
    )
    for (const adapterKind of ['qzdata', 'kingosoft', 'eams'] as const)
      expect(isJwxtEligibleForTopbarSync(jwxtStatus({ adapterKind }), false, false)).toBe(true)
    expect(isJwxtEligibleForTopbarSync(jwxtStatus({ authState: 'logged_out' }), false, false)).toBe(
      false
    )
    expect(isJwxtEligibleForTopbarSync(jwxtStatus({ authState: 'expired' }), false, false)).toBe(
      false
    )
    expect(isJwxtEligibleForTopbarSync(jwxtStatus(), true, false)).toBe(false)
    expect(isJwxtEligibleForTopbarSync(jwxtStatus(), false, true)).toBe(false)
  })
})

describe('formatJwxtSyncProgress', () => {
  it('labels all six modules and defaults the message', () => {
    expect(Object.keys(JWXT_MODULE_LABELS)).toEqual(MODULE_NAMES)
    expect(formatJwxtSyncProgress({}, null)).toEqual({
      message: '正在同步教务系统数据…',
      current: 0,
      total: 6
    })
  })

  it('counts terminal module states from 0/6 through 6/6 and reuses status message', () => {
    const states: Partial<Record<JwxtModuleName, JwxtModuleState>> = {
      schedule: 'valid',
      grades: 'empty',
      exams: 'unavailable',
      notices: 'error',
      academicProgress: 'unread'
    }
    expect(formatJwxtSyncProgress(states, jwxtStatus({ message: '教务同步进行中' }))).toEqual({
      message: '教务同步进行中',
      current: 4,
      total: 6
    })
    const allTerminal = Object.fromEntries(
      MODULE_NAMES.map((name) => [name, 'valid' as const])
    ) as Partial<Record<JwxtModuleName, JwxtModuleState>>
    expect(formatJwxtSyncProgress(allTerminal, null)).toEqual({
      message: '正在同步教务系统数据…',
      current: 6,
      total: 6
    })
  })

  it('prefers the actively syncing module label over the status message', () => {
    const states = {
      schedule: 'valid',
      grades: 'syncing' as unknown as JwxtModuleState
    } as Partial<Record<JwxtModuleName, JwxtModuleState>>
    expect(formatJwxtSyncProgress(states, jwxtStatus({ message: '旧状态' }))).toEqual({
      message: '正在同步教务系统 · 成绩…',
      current: 1,
      total: 6
    })
  })
})

describe('resolveUnifiedSyncOverlay', () => {
  it('is idle when no platform is syncing', () => {
    expect(resolveUnifiedSyncOverlay(overlayInput())).toEqual({
      syncBusy: false,
      cancelling: false,
      activeIds: [],
      activeLabels: [],
      message: '',
      current: 0,
      total: 0
    })
  })

  it('shows a single platform with its exact progress or default message', () => {
    const chaoxing = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: {
          syncing: true,
          cancelling: true,
          progress: progress('正在同步课程', 2, 5)
        }
      })
    )
    expect(chaoxing).toEqual({
      syncBusy: true,
      cancelling: true,
      activeIds: ['chaoxing'],
      activeLabels: ['学习通'],
      message: '正在同步课程',
      current: 2,
      total: 5
    })
    expect(
      resolveUnifiedSyncOverlay(
        overlayInput({
          unipus: { syncing: true, cancelling: false, progress: null }
        })
      )
    ).toMatchObject({
      syncBusy: true,
      cancelling: false,
      activeIds: ['unipus'],
      activeLabels: ['U校园'],
      message: '正在后台同步 U校园 数据，你可继续浏览页面…',
      current: 0,
      total: 0
    })
    expect(
      resolveUnifiedSyncOverlay(
        overlayInput({
          chaoxing: { syncing: true, cancelling: false, progress: null }
        })
      ).message
    ).toBe('正在后台同步学习通数据，你可继续浏览页面…')
  })

  it('aggregates jwxt module progress for a single jwxt sync', () => {
    const state = resolveUnifiedSyncOverlay(
      overlayInput({
        jwxt: {
          syncing: true,
          cancelling: false,
          liveModuleStates: { schedule: 'valid', grades: 'empty' },
          status: jwxtStatus({ message: '正在读取教务数据…' })
        }
      })
    )
    expect(state).toMatchObject({
      syncBusy: true,
      activeIds: ['jwxt'],
      activeLabels: ['教务系统'],
      message: '正在读取教务数据…',
      current: 2,
      total: 6
    })
  })

  it('keeps fixed priority order and front progress while multiple platforms sync', () => {
    const two = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: {
          syncing: true,
          cancelling: true,
          progress: progress('学习通进度', 1, 4)
        },
        jwxt: {
          syncing: true,
          cancelling: false,
          liveModuleStates: { schedule: 'valid', grades: 'valid', exams: 'valid' },
          status: jwxtStatus({ message: '教务进度' })
        }
      })
    )
    expect(two).toEqual({
      syncBusy: true,
      cancelling: false,
      activeIds: ['chaoxing', 'jwxt'],
      activeLabels: ['学习通', '教务系统'],
      message: '学习通进度',
      current: 1,
      total: 4
    })

    const three = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: {
          syncing: true,
          cancelling: true,
          progress: progress('学习通进度', 1, 4)
        },
        jwxt: {
          syncing: true,
          cancelling: true,
          liveModuleStates: {},
          status: jwxtStatus({ message: '教务进度' })
        },
        unipus: {
          syncing: true,
          cancelling: true,
          progress: progress('U校园进度', 3, 7)
        }
      })
    )
    expect(three).toMatchObject({
      syncBusy: true,
      cancelling: true,
      activeIds: ['chaoxing', 'jwxt', 'unipus'],
      activeLabels: ['学习通', '教务系统', 'U校园'],
      message: '学习通进度',
      current: 1,
      total: 4
    })
  })

  it('aggregates external connector channels alongside built-in platforms', () => {
    const state = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: {
          syncing: true,
          cancelling: true,
          progress: progress('学习通进度', 1, 4)
        },
        external: [
          {
            id: 'yuketang',
            label: DATA_SOURCE_LABELS.yuketang,
            syncing: true,
            cancelling: true,
            progress: { message: '正在同步雨课堂课件', current: 2, total: 6 }
          },
          {
            id: 'canvas',
            label: DATA_SOURCE_LABELS.canvas,
            syncing: true,
            cancelling: false,
            progress: { message: 'Canvas 进度', current: 1, total: 3 }
          },
          {
            id: 'ics_subscription',
            label: DATA_SOURCE_LABELS.ics_subscription,
            syncing: false,
            cancelling: false,
            progress: { message: '', current: 0, total: 0 }
          }
        ]
      })
    )
    expect(state).toMatchObject({
      syncBusy: true,
      cancelling: false,
      activeIds: ['chaoxing', 'yuketang', 'canvas'],
      activeLabels: ['学习通', '雨课堂', 'Canvas LMS'],
      message: '学习通进度',
      current: 1,
      total: 4
    })
    expect(state.activeIds).not.toContain('ics_subscription')
  })

  it('reports an external-only sync channel with its own progress', () => {
    const state = resolveUnifiedSyncOverlay(
      overlayInput({
        external: [
          {
            id: 'mooc',
            label: DATA_SOURCE_LABELS.mooc,
            syncing: true,
            cancelling: false,
            progress: { message: '正在同步中国大学MOOC 作业', current: 3, total: 8 }
          }
        ]
      })
    )
    expect(state).toEqual({
      syncBusy: true,
      cancelling: false,
      activeIds: ['mooc'],
      activeLabels: ['中国大学MOOC'],
      message: '正在同步中国大学MOOC 作业',
      current: 3,
      total: 8
    })
  })

  it('disables cancel only when every active platform is cancelling', () => {
    const partiallyCancelling = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: { syncing: true, cancelling: true, progress: null },
        unipus: { syncing: true, cancelling: false, progress: null }
      })
    )
    expect(partiallyCancelling.cancelling).toBe(false)
    const allCancelling = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: { syncing: true, cancelling: true, progress: null },
        unipus: { syncing: true, cancelling: true, progress: null }
      })
    )
    expect(allCancelling.cancelling).toBe(true)
    const jwxtOnly = resolveUnifiedSyncOverlay(
      overlayInput({
        jwxt: {
          syncing: true,
          cancelling: true,
          liveModuleStates: {},
          status: jwxtStatus()
        }
      })
    )
    expect(jwxtOnly.cancelling).toBe(true)
  })
})

describe('resolveMultiPlatformSyncOverlay', () => {
  it('is idle when no channel is syncing', () => {
    const channels: PlatformSyncChannelState[] = [
      {
        id: 'chaoxing',
        label: '学习通',
        syncing: false,
        cancelling: false,
        progress: { message: '旧进度', current: 3, total: 4 }
      },
      {
        id: 'yuketang',
        label: '雨课堂',
        syncing: false,
        cancelling: true,
        progress: { message: '', current: 0, total: 0 }
      }
    ]
    expect(resolveMultiPlatformSyncOverlay(channels)).toEqual({
      syncBusy: false,
      cancelling: false,
      activeIds: [],
      activeLabels: [],
      message: '',
      current: 0,
      total: 0
    })
  })

  it('aggregates a hypothetical fourth yuketang channel with existing platforms', () => {
    type ChannelId = 'chaoxing' | 'jwxt' | 'unipus' | 'yuketang'
    const channels: PlatformSyncChannelState<ChannelId>[] = [
      {
        id: 'chaoxing',
        label: '学习通',
        syncing: true,
        cancelling: true,
        progress: { message: '学习通进度', current: 1, total: 4 }
      },
      {
        id: 'jwxt',
        label: '教务系统',
        syncing: false,
        cancelling: false,
        progress: { message: '教务进度', current: 6, total: 6 }
      },
      {
        id: 'unipus',
        label: 'U校园',
        syncing: true,
        cancelling: false,
        progress: { message: 'U校园进度', current: 3, total: 7 }
      },
      {
        id: 'yuketang',
        label: '雨课堂',
        syncing: true,
        cancelling: true,
        progress: { message: '雨课堂进度', current: 2, total: 5 }
      }
    ]
    const state: MultiPlatformSyncOverlayState<ChannelId> =
      resolveMultiPlatformSyncOverlay(channels)
    expect(state).toEqual({
      syncBusy: true,
      cancelling: false,
      activeIds: ['chaoxing', 'unipus', 'yuketang'],
      activeLabels: ['学习通', 'U校园', '雨课堂'],
      message: '学习通进度',
      current: 1,
      total: 4
    })
    expect(state.activeIds).not.toContain('jwxt')
  })

  it('marks cancelling only when every active channel is cancelling', () => {
    const base = (cancelling: boolean) => ({
      id: 'yuketang' as const,
      label: '雨课堂',
      syncing: true,
      cancelling,
      progress: { message: '雨课堂进度', current: 1, total: 3 }
    })
    const partial = resolveMultiPlatformSyncOverlay([
      base(true),
      {
        id: 'canvas' as const,
        label: 'Canvas',
        syncing: true,
        cancelling: false,
        progress: { message: 'Canvas 进度', current: 1, total: 2 }
      }
    ])
    expect(partial).toMatchObject({
      cancelling: false,
      activeIds: ['yuketang', 'canvas'],
      activeLabels: ['雨课堂', 'Canvas'],
      message: '雨课堂进度'
    })
    expect(
      resolveMultiPlatformSyncOverlay([
        base(true),
        {
          id: 'canvas' as const,
          label: 'Canvas',
          syncing: true,
          cancelling: true,
          progress: { message: 'Canvas 进度', current: 1, total: 2 }
        }
      ])
    ).toMatchObject({ cancelling: true, activeIds: ['yuketang', 'canvas'] })
  })
})

describe('resolveTopbarSyncButtonMeta', () => {
  it('uses the generic busy label and joined platform list for concurrent syncs', () => {
    const overlay = resolveUnifiedSyncOverlay(
      overlayInput({
        chaoxing: {
          syncing: true,
          cancelling: false,
          progress: progress('学习通进度', 1, 4)
        },
        jwxt: {
          syncing: true,
          cancelling: false,
          liveModuleStates: {},
          status: jwxtStatus({ message: '教务进度' })
        }
      })
    )
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay,
        unipusAuthenticated: true,
        unipusConnected: true,
        jwxtAuthenticated: true,
        jwxtAutoSyncSupported: true
      })
    ).toEqual({
      label: '正在同步平台数据',
      tooltip: '正在同步 学习通、教务系统 · 学习通进度'
    })

    const single = resolveUnifiedSyncOverlay(
      overlayInput({
        unipus: {
          syncing: true,
          cancelling: false,
          progress: progress('U校园进度', 1, 2)
        }
      })
    )
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: single,
        unipusAuthenticated: false,
        unipusConnected: false,
        jwxtAuthenticated: false,
        jwxtAutoSyncSupported: false
      })
    ).toEqual({
      label: '正在同步平台数据',
      tooltip: 'U校园进度'
    })
  })

  it('appends extra external synced labels after built-in platforms', () => {
    const idle = resolveUnifiedSyncOverlay(overlayInput())
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: idle,
        unipusAuthenticated: false,
        unipusConnected: false,
        jwxtAuthenticated: true,
        jwxtAutoSyncSupported: true,
        extraSyncedLabels: ['雨课堂', 'Canvas LMS', '雨课堂', '  ']
      })
    ).toEqual({
      label: BASE_INDICATOR.label,
      tooltip: `${BASE_INDICATOR.tooltip} · 同时同步 教务系统、雨课堂、Canvas LMS`
    })
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: idle,
        unipusAuthenticated: true,
        unipusConnected: true,
        jwxtAuthenticated: false,
        jwxtAutoSyncSupported: false,
        extraSyncedLabels: []
      }).tooltip
    ).toBe(`${BASE_INDICATOR.tooltip} · 同时同步 U校园`)
  })

  it('surfaces external platform labels in the busy tooltip', () => {
    const overlay = resolveUnifiedSyncOverlay(
      overlayInput({
        external: [
          {
            id: 'yuketang',
            label: DATA_SOURCE_LABELS.yuketang,
            syncing: true,
            cancelling: false,
            progress: progress('正在同步雨课堂数据…', 1, 5)
          }
        ]
      })
    )
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay,
        unipusAuthenticated: false,
        unipusConnected: false,
        jwxtAuthenticated: false,
        jwxtAutoSyncSupported: false
      })
    ).toEqual({ label: '正在同步平台数据', tooltip: '正在同步雨课堂数据…' })
  })

  it('appends only connected, authenticated, auto-sync capable extra platforms', () => {
    const idle = resolveUnifiedSyncOverlay(overlayInput())
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: idle,
        unipusAuthenticated: false,
        unipusConnected: false,
        jwxtAuthenticated: false,
        jwxtAutoSyncSupported: false
      })
    ).toEqual({
      label: BASE_INDICATOR.label,
      tooltip: BASE_INDICATOR.tooltip
    })
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: idle,
        unipusAuthenticated: true,
        unipusConnected: false,
        jwxtAuthenticated: true,
        jwxtAutoSyncSupported: false
      }).tooltip
    ).toBe(BASE_INDICATOR.tooltip)
    expect(
      resolveTopbarSyncButtonMeta({
        baseIndicator: BASE_INDICATOR,
        overlay: idle,
        unipusAuthenticated: true,
        unipusConnected: true,
        jwxtAuthenticated: true,
        jwxtAutoSyncSupported: true
      })
    ).toEqual({
      label: BASE_INDICATOR.label,
      tooltip: `${BASE_INDICATOR.tooltip} · 同时同步 U校园、教务系统`
    })
  })
})
