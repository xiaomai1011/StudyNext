import { describe, expect, it } from 'vitest'
import type { DiagnosticBundleInput } from '../../src/shared/diagnostics'
import {
  buildRedactedDiagnostics,
  redactBackupCredentialText,
  redactCredentialText,
  redactDiagnosticText,
  serializeRedactedDiagnostics
} from '../../src/shared/diagnostics'

describe('redactDiagnosticText', () => {
  it('脱敏 URL 凭据、查询串与片段', () => {
    expect(
      redactDiagnosticText('https://mooc1.chaoxing.com/visit/interaction?uid=42&token=abc123#frag')
    ).toBe('https://mooc1.chaoxing.com/visit/interaction?[REDACTED]')
    expect(redactDiagnosticText('see https://example.com/path#section for details')).toBe(
      'see https://example.com/path?[REDACTED] for details'
    )
    expect(redactDiagnosticText('https://alice:secret123@proxy.example.com/feed?k=v')).toBe(
      'https://[REDACTED]@proxy.example.com/feed?[REDACTED]'
    )
  })

  it('脱敏 Cookie / Authorization 头的整行内容', () => {
    expect(redactDiagnosticText('Cookie: _uid=1; fid=2; vc3=xyz')).toBe('Cookie: [REDACTED]')
    expect(redactDiagnosticText('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9')).toBe(
      'Authorization: [REDACTED]'
    )
  })

  it('脱敏敏感键值（学习通 Cookie 字段与常见凭据）', () => {
    expect(
      redactDiagnosticText(
        'workEnc=a stuEnc=b pEnc=c openc=d cpi=e puid=f fid=g session=h password=j pwd=k'
      )
    ).toBe(
      'workEnc=[REDACTED] stuEnc=[REDACTED] pEnc=[REDACTED] openc=[REDACTED] cpi=[REDACTED] puid=[REDACTED] fid=[REDACTED] session=[REDACTED] password=[REDACTED] pwd=[REDACTED]'
    )
    expect(redactDiagnosticText('_uid=123456')).toBe('_uid=[REDACTED]')
    expect(redactDiagnosticText('{"uid":"42","remember":true}')).toBe(
      '{"uid":"[REDACTED]","remember":true}'
    )
  })

  it('脱敏 Windows / macOS / Linux 用户主目录', () => {
    expect(
      redactDiagnosticText('C:\\Users\\Alice\\AppData\\Roaming\\StudyNext\\studynext.db')
    ).toBe('%USERPROFILE%\\AppData\\Roaming\\StudyNext\\studynext.db')
    expect(redactDiagnosticText('open /Users/Alice/Library/Application Support/StudyNext')).toBe(
      'open ~/Library/Application Support/StudyNext'
    )
    expect(redactDiagnosticText('config /home/alice/.config/studynext/app.json')).toBe(
      'config ~/.config/studynext/app.json'
    )
  })

  it('脱敏手机号与邮箱，同时不误伤普通数字', () => {
    expect(redactDiagnosticText('联系 13812345678 或 alice@example.com')).toBe(
      '联系 [PHONE] 或 [EMAIL]'
    )
    expect(redactDiagnosticText('order 20260102030405')).toBe('order 20260102030405')
  })

  it('空输入返回空字符串', () => {
    expect(redactDiagnosticText(null)).toBe('')
    expect(redactDiagnosticText(undefined)).toBe('')
    expect(redactDiagnosticText('')).toBe('')
  })
})

describe('redactBackupCredentialText', () => {
  it('keeps academic prose and generic programming or protocol terms verbatim', () => {
    const raw =
      '密码：例题；手机号：校验位；临时账号：教学示例\nticket=T&password=p&passwd=q&pwd=r&rt=42'
    expect(redactBackupCredentialText(raw)).toBe(raw)
    expect(redactBackupCredentialText('Cookie:\n下一行正文')).toBe('Cookie:\n下一行正文')
    expect(redactCredentialText(raw)).not.toBe(raw)
    expect(redactDiagnosticText(raw)).not.toBe(raw)
  })

  it('redacts platform state, JWTs, URL credentials, headers and explicit platform keys', () => {
    const keys = [
      'u-openid',
      'x-annotator-auth-token',
      'ssoId',
      'openId',
      '__token',
      'jwt',
      'refresh_jwt',
      'refresh_token',
      'access_token',
      'jwtExpire',
      'rtExpire',
      'u-school',
      'schId',
      'schName',
      'schoolId',
      'schoolName'
    ]
    const input = [
      'PORTAL_STATE_PERSISTENT={"value":"fake-secret"}',
      '  continuation fake-secret',
      'jwt sample: eyJhbGciOiJIUzI1NiJ9.ZmFrZQ.c2ln',
      'https://fake-user:fake-secret@host.example/path?q=1',
      'Cookie: foo=fake-secret',
      'Set-Cookie: foo=fake-secret; Secure',
      'Authorization: Bearer fake-secret',
      keys.map((key) => `${key}="fake-secret with spaces"`).join('&'),
      '后续正文保留'
    ].join('\n')
    const redacted = redactBackupCredentialText(input)
    expect(redacted).not.toMatch(/fake-secret|fake-user|eyJ|PORTAL_STATE_PERSISTENT/)
    expect(redacted).toContain('https://[REDACTED]@host.example/path?q=1')
    expect(redacted).toContain(keys.map((key) => `${key}=[REDACTED]`).join('&'))
    expect(redacted).toContain('后续正文保留')
    expect(redactBackupCredentialText(redacted)).toBe(redacted)
  })
})

function baseInput(): DiagnosticBundleInput {
  return {
    generatedAt: '2026-01-02T03:04:05.000Z',
    app: {
      version: '0.5.0',
      platform: 'win32',
      isPackaged: true,
      workspaceMode: 'account'
    },
    counts: {
      courses: 3,
      tasks: 4,
      chapters: 5,
      studyPoints: 6,
      materials: 7,
      materialFolders: 2,
      nestedMaterials: 1,
      exams: 8,
      notices: 9,
      notes: 10,
      downloads: 11,
      activities: 12
    },
    sync: {
      authState: 'authenticated',
      transport: 'session_fetch',
      cookieDomainCount: 2,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      lastCompleteSyncAt: null,
      lastOutcome: 'success',
      lastOutcomeMessage: null,
      lastOutcomeDetail: null,
      lastError: null
    },
    activitiesHealth: {
      totalScannedCourses: 3,
      okCourses: 2,
      partialCourses: 1,
      unavailableCourses: 0,
      hasIncompleteScans: true,
      latestCheckedAt: '2026-01-01T00:30:00.000Z',
      warnings: []
    },
    downloads: {
      total: 11,
      completed: 9,
      interrupted: 1,
      cancelled: 1,
      progressing: 0,
      failureReasons: {}
    },
    reminders: {
      notificationsEnabled: true,
      systemSupported: true,
      systemRegistered: false,
      needsReregister: true,
      lastCheckAt: null,
      lastDeliveryAt: null,
      lastError: null
    },
    settings: {
      theme: 'system',
      autoRefreshMinutes: 15,
      uiZoom: 1,
      closeToTray: true,
      launchAtLogin: false,
      autoCheckUpdates: true,
      trustedSsoDomainCount: 1,
      scheduleAdjustmentCount: 2
    }
  }
}

describe('buildRedactedDiagnostics', () => {
  it('只输出白名单字段', () => {
    const bundle = buildRedactedDiagnostics(baseInput())

    expect(Object.keys(bundle)).toEqual([
      'schemaVersion',
      'generatedAt',
      'app',
      'counts',
      'sync',
      'activitiesHealth',
      'downloads',
      'reminders',
      'settings'
    ])
    expect(Object.keys(bundle.app)).toEqual(['version', 'platform', 'isPackaged', 'workspaceMode'])
    expect(Object.keys(bundle.sync)).toEqual([
      'authState',
      'transport',
      'cookieDomainCount',
      'lastSyncAt',
      'lastCompleteSyncAt',
      'lastOutcome',
      'lastOutcomeCode',
      'lastErrorCode',
      'hasOutcomeDetail'
    ])
    expect(Object.keys(bundle.reminders)).toEqual([
      'notificationsEnabled',
      'systemSupported',
      'systemRegistered',
      'needsReregister',
      'lastCheckAt',
      'lastDeliveryAt',
      'lastErrorCode'
    ])
    expect(Object.keys(bundle.settings)).toEqual([
      'theme',
      'autoRefreshMinutes',
      'uiZoom',
      'closeToTray',
      'launchAtLogin',
      'autoCheckUpdates',
      'trustedSsoDomainCount',
      'scheduleAdjustmentCount'
    ])
  })

  it('保留结构化的计数、状态与设置', () => {
    const bundle = buildRedactedDiagnostics(baseInput())

    expect(bundle.schemaVersion).toBe(1)
    expect(bundle.generatedAt).toBe('2026-01-02T03:04:05.000Z')
    expect(bundle.counts).toEqual({
      courses: 3,
      tasks: 4,
      chapters: 5,
      studyPoints: 6,
      materials: 7,
      materialFolders: 2,
      nestedMaterials: 1,
      exams: 8,
      notices: 9,
      notes: 10,
      downloads: 11,
      activities: 12
    })
    expect(bundle.sync.authState).toBe('authenticated')
    expect(bundle.sync.transport).toBe('session_fetch')
    expect(bundle.app.workspaceMode).toBe('account')
    expect(bundle.activitiesHealth?.okCourses).toBe(2)
    expect(bundle.settings).toEqual({
      theme: 'system',
      autoRefreshMinutes: 15,
      uiZoom: 1,
      closeToTray: true,
      launchAtLogin: false,
      autoCheckUpdates: true,
      trustedSsoDomainCount: 1,
      scheduleAdjustmentCount: 2
    })
  })

  it('非法时间戳降级为 null，活动健康为空时保持 null', () => {
    const input = baseInput()
    const bundle = buildRedactedDiagnostics({
      ...input,
      activitiesHealth: null,
      sync: { ...input.sync, lastSyncAt: 'not-a-date', lastError: '   ' }
    })
    expect(bundle.activitiesHealth).toBeNull()
    expect(bundle.sync.lastSyncAt).toBeNull()
    expect(bundle.sync.lastErrorCode).toBeNull()
  })

  it('failureReasons 归类为固定诊断错误码并合并同名计数，绝不透传原始文本', () => {
    const input = baseInput()
    const bundle = buildRedactedDiagnostics({
      ...input,
      downloads: {
        ...input.downloads,
        failureReasons: { 'token=SECRET': 2, 'network timeout': 1, 'token=OTHER': 3 }
      }
    })
    expect(bundle.downloads.failureReasons).toEqual({
      network_timeout: 1,
      other_error: 5
    })
  })

  it('自由文本中的裸课程名、任务标题与 URL 凭据绝不会进入诊断包', () => {
    const input = baseInput()
    const json = serializeRedactedDiagnostics({
      ...input,
      sync: {
        ...input.sync,
        lastOutcomeMessage: '课程「CANARY_COURSE_RAW」同步超时',
        lastOutcomeDetail: '任务「CANARY_TASK_RAW」获取失败 https://bob:pass99@cx.example.com/x',
        lastError: '读取 CANARY_COURSE_RAW 时发生 HTTP 403'
      },
      activitiesHealth: {
        ...input.activitiesHealth!,
        warnings: ['课程「CANARY_COURSE_RAW」扫描不完整：HTTP 502']
      },
      reminders: {
        ...input.reminders,
        lastError: 'EACCES: C:\\Users\\Bob\\Secret\\CANARY_TASK_RAW.log'
      }
    })
    expect(json).not.toContain('CANARY_COURSE_RAW')
    expect(json).not.toContain('CANARY_TASK_RAW')
    expect(json).not.toContain('bob:pass99')
    expect(json).not.toContain('C:\\Users\\Bob')
    const parsed = JSON.parse(json) as ReturnType<typeof buildRedactedDiagnostics>
    expect(parsed.sync.lastOutcomeCode).toBe('network_timeout')
    expect(parsed.sync.lastErrorCode).toBe('http_403')
    expect(parsed.sync.hasOutcomeDetail).toBe(true)
    expect(parsed.activitiesHealth?.warningCount).toBe(1)
    expect(parsed.activitiesHealth?.warningCodes).toEqual({ http_5xx: 1 })
    expect(parsed.reminders.lastErrorCode).toBe('disk_io_error')
  })
})

const CANARY = {
  displayName: 'CANARY_DISPLAY_9f3a',
  school: 'CANARY_SCHOOL_9f3a',
  studentId: 'CANARY_STUDENT_9f3a',
  username: 'canary_user_9f3a',
  password: 'CANARY_PASSWORD_9f3a',
  avatarToken: 'CANARY_AVATAR_TOKEN_9f3a',
  courseName: 'CANARY_COURSE_9f3a',
  taskTitle: 'CANARY_TASK_9f3a',
  cookie: 'CANARY_COOKIE_9f3a',
  homeUser: 'CANARY_HOME_9f3a',
  phone: '13900001111',
  email: 'canary9f3a@example.com',
  token: 'CANARY_TOKEN_9f3a'
} as const

function canaryInput(): DiagnosticBundleInput {
  const base = baseInput()
  const polluted = {
    ...base,
    // 模拟调用方顺手塞进来的原始 PII：构建器必须完全忽略这些字段。
    displayName: CANARY.displayName,
    school: CANARY.school,
    studentId: CANARY.studentId,
    course: { name: CANARY.courseName },
    task: { title: CANARY.taskTitle },
    avatarUrl: `https://cdn.example.com/avatar.png?token=${CANARY.avatarToken}`,
    dataPath: `C:\\Users\\${CANARY.homeUser}\\AppData\\Roaming\\StudyNext`,
    sync: {
      ...base.sync,
      lastOutcomeMessage: `login failed token=${CANARY.token} cookie=${CANARY.cookie}`,
      lastOutcomeDetail: `home=C:\\Users\\${CANARY.homeUser}\\AppData\\Roaming\\StudyNext phone=${CANARY.phone}`,
      lastError: `username=${CANARY.username} password=${CANARY.password}`
    },
    activitiesHealth: {
      ...base.activitiesHealth,
      hasIncompleteScans: true,
      totalScannedCourses: 3,
      okCourses: 2,
      partialCourses: 1,
      unavailableCourses: 0,
      latestCheckedAt: null,
      warnings: [
        `avatar https://cdn.example.com/avatar.png?token=${CANARY.avatarToken}`,
        `call ${CANARY.phone}`,
        `mail ${CANARY.email}`
      ]
    },
    downloads: {
      ...base.downloads,
      failureReasons: { [`token=${CANARY.token}`]: 2 }
    }
  }
  return polluted as DiagnosticBundleInput
}

describe('serializeRedactedDiagnostics', () => {
  it('输出 2 空格缩进、结尾带 LF 的合法 JSON', () => {
    const serialized = serializeRedactedDiagnostics(baseInput())
    expect(serialized.endsWith('\n')).toBe(true)
    expect(serialized).not.toContain('\r\n')
    expect(serialized).toContain('\n  "schemaVersion": 1,')
    expect(() => JSON.parse(serialized)).not.toThrow()
  })

  it('绝不泄漏注入的 PII / 密钥 canary，且仅输出固定诊断码与聚合计数', () => {
    const serialized = serializeRedactedDiagnostics(canaryInput())

    for (const canary of Object.values(CANARY)) {
      expect(serialized).not.toContain(canary)
    }

    const parsed = JSON.parse(serialized) as {
      sync: {
        lastOutcomeCode: string | null
        lastErrorCode: string | null
        hasOutcomeDetail: boolean
      }
      activitiesHealth: { warningCount: number; warningCodes: Record<string, number> } | null
      downloads: { failureReasons: Record<string, number> }
    }
    expect(parsed.sync.lastOutcomeCode).toBe('auth_expired')
    expect(parsed.sync.lastErrorCode).toBe('other_error')
    expect(parsed.sync.hasOutcomeDetail).toBe(true)
    expect(parsed.activitiesHealth?.warningCount).toBe(3)
    expect(parsed.activitiesHealth?.warningCodes).toEqual({ other_error: 3 })
    expect(parsed.downloads.failureReasons).toEqual({ other_error: 2 })
  })
})
