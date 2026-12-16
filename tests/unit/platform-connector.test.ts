import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../src/shared/constants'
import {
  detectJwxtAdapterHintFromHtml,
  detectJwxtAdapterHintFromPath,
  isJwxtSamePortalOriginOrTrustedWebVpn,
  normalizeJwxtBaseUrl,
  resolveEffectiveJwxtAdapterKind
} from '../../src/shared/jwxt-url'
import {
  BUILT_IN_PLATFORM_MANIFESTS,
  DATA_SOURCE_LABELS,
  EXTERNAL_CONNECTOR_IDS,
  EXTERNAL_CONNECTOR_MANIFESTS,
  YUKETANG_PRESETS,
  dataSourceLabel,
  isExternalConnectorId,
  listActivePlatformManifests,
  listExternalConnectorManifests,
  type LoginWatchPhase
} from '../../src/shared/platform-connector'
import {
  externalConnectorConfigureSchema,
  externalConnectorIdSchema,
  externalConnectorLogoutSchema,
  settingsPatchSchema
} from '../../src/shared/validation'
import type { JwxtAdapterKind } from '../../src/shared/types'

const WEBVPN_ORIGIN = 'https://webvpn.school.edu.cn'
const WEBVPN_HEX = '77726476706e69737468656265737421f3f6'

describe('BUILT_IN_PLATFORM_MANIFESTS', () => {
  it('lists the three active connectors with truthful categories, partitions and capabilities', () => {
    expect(Object.keys(BUILT_IN_PLATFORM_MANIFESTS)).toEqual(['chaoxing', 'unipus', 'jwxt'])
    expect(listActivePlatformManifests().map((manifest) => manifest.id)).toEqual([
      'chaoxing',
      'unipus',
      'jwxt'
    ])

    expect(BUILT_IN_PLATFORM_MANIFESTS.chaoxing).toMatchObject({
      id: 'chaoxing',
      label: '学习通',
      category: 'lms',
      authMode: 'web_sso',
      maturity: 'verified',
      partition: 'persist:studynext-portal',
      capabilities: {
        courses: true,
        chapters: true,
        tasks: true,
        exams: true,
        schedule: true,
        grades: true,
        notices: true,
        materials: true,
        activities: true,
        autoSync: true,
        redactedSkeleton: false
      }
    })
    expect(BUILT_IN_PLATFORM_MANIFESTS.chaoxing.authModes).toContain('qr_scan')

    expect(BUILT_IN_PLATFORM_MANIFESTS.unipus).toMatchObject({
      id: 'unipus',
      label: 'U校园',
      category: 'lms',
      authMode: 'web_sso',
      maturity: 'verified',
      partition: 'persist:studynext-unipus',
      capabilities: {
        courses: true,
        chapters: true,
        tasks: true,
        exams: true,
        schedule: false,
        grades: true,
        notices: true,
        materials: true,
        activities: false,
        autoSync: true,
        redactedSkeleton: false
      }
    })

    expect(BUILT_IN_PLATFORM_MANIFESTS.jwxt).toMatchObject({
      id: 'jwxt',
      label: '教务系统',
      category: 'academic',
      authMode: 'campus_url',
      maturity: 'experimental',
      partition: 'persist:studynext-jwxt',
      capabilities: {
        courses: true,
        chapters: false,
        tasks: false,
        exams: true,
        schedule: true,
        grades: true,
        notices: true,
        materials: false,
        activities: false,
        autoSync: true,
        redactedSkeleton: true
      }
    })
  })

  it('uses the declared login-watch phases and settings override contract', () => {
    const phases: readonly LoginWatchPhase[] = [
      'idle',
      'opening',
      'awaiting_auth',
      'probing',
      'settling',
      'closing',
      'syncing',
      'ready',
      'error'
    ]
    expect(phases).toContain('awaiting_auth')
    expect(DEFAULT_SETTINGS.jwxtAdapterOverride).toBeNull()
    expect(settingsPatchSchema.parse({ jwxtAdapterOverride: 'qzdata' })).toEqual({
      jwxtAdapterOverride: 'qzdata'
    })
    expect(settingsPatchSchema.parse({ jwxtAdapterOverride: null })).toEqual({
      jwxtAdapterOverride: null
    })
    expect(settingsPatchSchema.safeParse({ jwxtAdapterOverride: 'unknown' }).success).toBe(false)
  })
})

describe('EXTERNAL_CONNECTOR_MANIFESTS', () => {
  it('lists the five external connectors in a stable order', () => {
    expect(EXTERNAL_CONNECTOR_IDS).toEqual([
      'yuketang',
      'canvas',
      'mooc',
      'zhihuishu',
      'ics_subscription'
    ])
    expect(Object.keys(EXTERNAL_CONNECTOR_MANIFESTS)).toEqual([...EXTERNAL_CONNECTOR_IDS])
    expect(listExternalConnectorManifests().map((manifest) => manifest.id)).toEqual([
      ...EXTERNAL_CONNECTOR_IDS
    ])
  })

  it('declares truthful auth modes, maturity, partitions and capabilities', () => {
    expect(EXTERNAL_CONNECTOR_MANIFESTS.yuketang).toMatchObject({
      id: 'yuketang',
      label: '雨课堂',
      category: 'lms',
      authModes: ['qr_scan', 'web_sso'],
      maturity: 'experimental',
      partition: 'persist:studynext-yuketang',
      capabilities: {
        courses: true,
        chapters: false,
        tasks: true,
        exams: true,
        schedule: false,
        grades: false,
        notices: true,
        materials: true,
        activities: false,
        autoSync: true,
        redactedSkeleton: true
      }
    })
    expect(EXTERNAL_CONNECTOR_MANIFESTS.canvas).toMatchObject({
      id: 'canvas',
      label: 'Canvas LMS',
      category: 'lms',
      authModes: ['api_token', 'web_sso'],
      maturity: 'verified',
      partition: 'persist:studynext-canvas',
      capabilities: {
        courses: true,
        chapters: false,
        tasks: true,
        exams: true,
        schedule: false,
        grades: false,
        notices: true,
        materials: false,
        activities: false,
        autoSync: true,
        redactedSkeleton: true
      }
    })
    expect(EXTERNAL_CONNECTOR_MANIFESTS.mooc).toMatchObject({
      id: 'mooc',
      label: '中国大学MOOC',
      category: 'lms',
      authModes: ['web_sso', 'qr_scan'],
      maturity: 'experimental',
      partition: 'persist:studynext-mooc',
      capabilities: {
        courses: true,
        chapters: false,
        tasks: true,
        exams: true,
        schedule: false,
        grades: false,
        notices: true,
        materials: false,
        activities: false,
        autoSync: true,
        redactedSkeleton: true
      }
    })
    expect(EXTERNAL_CONNECTOR_MANIFESTS.zhihuishu).toMatchObject({
      id: 'zhihuishu',
      label: '智慧树',
      category: 'lms',
      authModes: ['web_sso'],
      maturity: 'experimental',
      partition: 'persist:studynext-zhihuishu',
      capabilities: {
        courses: true,
        chapters: false,
        tasks: true,
        exams: true,
        schedule: false,
        grades: false,
        notices: true,
        materials: false,
        activities: false,
        autoSync: true,
        redactedSkeleton: true
      }
    })
    expect(EXTERNAL_CONNECTOR_MANIFESTS.ics_subscription).toMatchObject({
      id: 'ics_subscription',
      label: '日历订阅',
      category: 'calendar',
      authModes: ['campus_url'],
      maturity: 'verified',
      partition: null,
      capabilities: {
        courses: true,
        chapters: false,
        tasks: true,
        exams: true,
        schedule: false,
        grades: false,
        notices: false,
        materials: false,
        activities: false,
        autoSync: true,
        redactedSkeleton: false
      }
    })
  })

  it('keeps every external connector read-only, auto-syncable and free of unsupported modules', () => {
    for (const manifest of listExternalConnectorManifests()) {
      expect(manifest.capabilities.autoSync).toBe(true)
      expect(manifest.capabilities.chapters).toBe(false)
      expect(manifest.capabilities.schedule).toBe(false)
      expect(manifest.capabilities.grades).toBe(false)
      expect(manifest.capabilities.activities).toBe(false)
      expect(manifest.summary.trim().length).toBeGreaterThan(0)
    }
  })

  it('maps the four yuketang deployment presets to their base urls', () => {
    expect(YUKETANG_PRESETS.changjiang).toMatchObject({
      id: 'changjiang',
      baseUrl: 'https://changjiang.yuketang.cn'
    })
    expect(YUKETANG_PRESETS.hetang).toMatchObject({
      id: 'hetang',
      baseUrl: 'https://pro.yuketang.cn'
    })
    expect(YUKETANG_PRESETS.standard).toMatchObject({
      id: 'standard',
      baseUrl: 'https://www.yuketang.cn'
    })
    expect(YUKETANG_PRESETS.custom).toMatchObject({ id: 'custom', baseUrl: '' })
    for (const preset of Object.values(YUKETANG_PRESETS)) {
      expect(preset.label.trim().length).toBeGreaterThan(0)
    }
  })

  it('accepts only the five external connector ids', () => {
    for (const id of EXTERNAL_CONNECTOR_IDS) expect(isExternalConnectorId(id)).toBe(true)
    for (const value of [
      'chaoxing',
      'unipus',
      'jwxt',
      'local',
      'YUKETANG',
      '',
      null,
      undefined,
      1,
      {}
    ]) {
      expect(isExternalConnectorId(value)).toBe(false)
    }
  })
})

describe('DATA_SOURCE_LABELS / dataSourceLabel', () => {
  it('covers all eleven data sources without mislabeling external platforms', () => {
    expect(Object.keys(DATA_SOURCE_LABELS)).toEqual([
      'demo',
      'manual',
      'import',
      'chaoxing',
      'unipus',
      'jwxt',
      'yuketang',
      'canvas',
      'mooc',
      'zhihuishu',
      'ics_subscription'
    ])
    expect(dataSourceLabel('chaoxing')).toBe('学习通')
    expect(dataSourceLabel('yuketang')).toBe('雨课堂')
    expect(dataSourceLabel('canvas')).toBe('Canvas LMS')
    expect(dataSourceLabel('mooc')).toBe('中国大学MOOC')
    expect(dataSourceLabel('zhihuishu')).toBe('智慧树')
    expect(dataSourceLabel('ics_subscription')).toBe('日历订阅')
    for (const source of EXTERNAL_CONNECTOR_IDS) {
      expect(dataSourceLabel(source)).not.toBe('学习通')
    }
    expect(dataSourceLabel(null)).toBe('本地数据')
    expect(dataSourceLabel(undefined)).toBe('本地数据')
  })

  it('keeps external manifest labels aligned with data source labels', () => {
    for (const id of EXTERNAL_CONNECTOR_IDS) {
      expect(EXTERNAL_CONNECTOR_MANIFESTS[id].label).toBe(DATA_SOURCE_LABELS[id])
    }
  })
})

describe('external connector IPC validation schemas', () => {
  it('accepts only known external connector ids', () => {
    for (const id of EXTERNAL_CONNECTOR_IDS) {
      expect(externalConnectorIdSchema.parse(id)).toBe(id)
    }
    expect(externalConnectorIdSchema.safeParse('chaoxing').success).toBe(false)
    expect(externalConnectorIdSchema.safeParse('unknown').success).toBe(false)
  })

  it('bounds and strict-validates connector configuration input', () => {
    expect(externalConnectorConfigureSchema.parse({})).toEqual({})
    expect(
      externalConnectorConfigureSchema.parse({
        baseUrl: 'https://www.yuketang.cn',
        presetId: 'standard',
        apiToken: 'api-token',
        clearToken: false,
        autoSyncEnabled: true,
        label: '我的雨课堂'
      })
    ).toMatchObject({
      baseUrl: 'https://www.yuketang.cn',
      presetId: 'standard',
      autoSyncEnabled: true,
      label: '我的雨课堂'
    })
    expect(
      externalConnectorConfigureSchema.safeParse({ baseUrl: `https://a.edu/${'x'.repeat(2040)}` })
        .success
    ).toBe(false)
    expect(externalConnectorConfigureSchema.safeParse({ presetId: 'p'.repeat(41) }).success).toBe(
      false
    )
    expect(externalConnectorConfigureSchema.safeParse({ apiToken: 't'.repeat(513) }).success).toBe(
      false
    )
    expect(externalConnectorConfigureSchema.safeParse({ label: 'l'.repeat(81) }).success).toBe(
      false
    )
    expect(externalConnectorConfigureSchema.safeParse({ unknown: true }).success).toBe(false)
  })

  it('strict-validates logout options', () => {
    expect(externalConnectorLogoutSchema.parse(undefined)).toBeUndefined()
    expect(externalConnectorLogoutSchema.parse({ clearLocalData: true })).toEqual({
      clearLocalData: true
    })
    expect(externalConnectorLogoutSchema.safeParse({ unknown: true }).success).toBe(false)
  })
})

describe('WebVPN-aware JWXT URL normalization', () => {
  it('preserves the /https/<hex> WebVPN prefix and detects zfsoft', () => {
    const raw = `${WEBVPN_ORIGIN}/https/${WEBVPN_HEX}/jwglxt/xtgl/index_initMenu.html`
    expect(normalizeJwxtBaseUrl(raw)).toEqual({
      ok: true,
      baseUrl: `${WEBVPN_ORIGIN}/https/${WEBVPN_HEX}/jwglxt`,
      origin: WEBVPN_ORIGIN,
      hostname: 'webvpn.school.edu.cn',
      isHttp: false,
      adapterHint: 'zfsoft'
    })
    expect(
      detectJwxtAdapterHintFromPath(`/https/${WEBVPN_HEX}/jwglxt/xtgl/index_initMenu.html`)
    ).toBe('zfsoft')
  })

  it('normalizes qzdata, kingosoft and eams through /http or /https WebVPN prefixes', () => {
    const qz = normalizeJwxtBaseUrl(
      `${WEBVPN_ORIGIN}/http/abc123/jsxsd/xskb/xskb_list.do?xnxq01id=2026-2027-1`
    )
    expect(qz).toMatchObject({
      ok: true,
      baseUrl: `${WEBVPN_ORIGIN}/http/abc123/jsxsd`,
      adapterHint: 'qzdata'
    })
    const kingosoft = normalizeJwxtBaseUrl(
      `${WEBVPN_ORIGIN}/https/abc123/jwweb/znpk/Pri_StuSel_rpt.aspx`
    )
    expect(kingosoft).toMatchObject({
      ok: true,
      baseUrl: `${WEBVPN_ORIGIN}/https/abc123/jwweb`,
      adapterHint: 'kingosoft'
    })
    const eams = normalizeJwxtBaseUrl(`${WEBVPN_ORIGIN}/https/abc123/eams/courseTableForStd.action`)
    expect(eams).toMatchObject({
      ok: true,
      baseUrl: `${WEBVPN_ORIGIN}/https/abc123/eams`,
      adapterHint: 'eams'
    })
    expect(detectJwxtAdapterHintFromPath('/http/abc123/jsxsd/xskb/xskb_list.do')).toBe('qzdata')
    expect(detectJwxtAdapterHintFromPath('/https/abc123/jwweb/mainfrm.aspx')).toBe('kingosoft')
    expect(detectJwxtAdapterHintFromPath('/https/abc123/eams/stdDetail.action')).toBe('eams')
  })

  it('keeps standard direct deployments unchanged', () => {
    expect(
      normalizeJwxtBaseUrl('https://jw.example.edu/jwglxt/xtgl/index_initMenu.html')
    ).toMatchObject({ baseUrl: 'https://jw.example.edu/jwglxt', adapterHint: 'zfsoft' })
    expect(normalizeJwxtBaseUrl('https://jw.example.edu/jsxsd/framework/xsMain.jsp')).toMatchObject(
      {
        baseUrl: 'https://jw.example.edu/jsxsd',
        adapterHint: 'qzdata'
      }
    )
  })
})

describe('detectJwxtAdapterHintFromHtml', () => {
  it('detects zfsoft on a non-/jwglxt root deployment', () => {
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/portal/home',
        '<a href="xtgl/index_initMenu.html">首页</a><form data-gnmkdm="N215"></form>'
      )
    ).toEqual({ vendor: 'zfsoft', signatures: ['html:zfsoft-route'] })
  })

  it('detects qzdata on a non-/jsxsd root deployment', () => {
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/academic/home',
        '<table id="kbtable"></table><form action="framework/xsMain.jsp"></form>'
      )
    ).toEqual({ vendor: 'qzdata', signatures: ['html:qzdata-jsxsd'] })
  })

  it('detects kingosoft on a non-/jwweb root deployment', () => {
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/academic/home',
        '<iframe src="MAINFRM.aspx"></iframe><div>青果软件</div>'
      )
    ).toEqual({ vendor: 'kingosoft', signatures: ['html:kingosoft-aspx'] })
  })

  it('detects eams on a non-/eams root deployment', () => {
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/academic/home',
        '<script>new TaskActivity("x", 1, 2)</script>'
      )
    ).toEqual({ vendor: 'eams', signatures: ['html:eams-action'] })
  })

  it('combines URL and HTML scores, dedupes signatures, and falls back to generic', () => {
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/jwglxt/xtgl/index_initMenu.html',
        '<table id="kbtable"></table>'
      )
    ).toEqual({
      vendor: 'zfsoft',
      signatures: ['url:zfsoft', 'html:qzdata-jsxsd']
    })
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/custom',
        '<html><body>nothing recognizable</body></html>'
      )
    ).toEqual({ vendor: 'generic', signatures: [] })
    expect(
      detectJwxtAdapterHintFromHtml(
        'https://jw.example.edu/custom',
        '<a href="/jwglxt/a"></a><a href="/jwglxt/b"></a>'
      )
    ).toEqual({ vendor: 'zfsoft', signatures: ['html:zfsoft-route'] })
  })

  it('ignores HTML signatures beyond the first 400,000 characters', () => {
    const html = `${'x'.repeat(400_000)}<table id="kbtable"></table>`
    expect(detectJwxtAdapterHintFromHtml('https://jw.example.edu/custom', html)).toEqual({
      vendor: 'generic',
      signatures: []
    })
  })
})

describe('resolveEffectiveJwxtAdapterKind', () => {
  it('prefers a valid manual override over URL and HTML detection', () => {
    expect(
      resolveEffectiveJwxtAdapterKind(
        'https://jw.example.edu/jsxsd/xskb/xskb_list.do',
        'zfsoft',
        'eams'
      )
    ).toBe('zfsoft')
    expect(
      resolveEffectiveJwxtAdapterKind(
        'https://jw.example.edu/jwglxt/xtgl/index_initMenu.html',
        'generic',
        'qzdata'
      )
    ).toBe('generic')
    const invalidOverride = 'not-a-vendor' as unknown as JwxtAdapterKind
    expect(
      resolveEffectiveJwxtAdapterKind('https://jw.example.edu/custom', invalidOverride, 'kingosoft')
    ).toBe('kingosoft')
  })

  it('uses the URL path hint before HTML detection and falls back cleanly', () => {
    expect(
      resolveEffectiveJwxtAdapterKind(
        'https://jw.example.edu/jsxsd/xskb/xskb_list.do',
        null,
        'kingosoft'
      )
    ).toBe('qzdata')
    expect(
      resolveEffectiveJwxtAdapterKind(
        `${WEBVPN_ORIGIN}/https/${WEBVPN_HEX}/eams/courseTableForStd.action`,
        undefined,
        'zfsoft'
      )
    ).toBe('eams')
    expect(resolveEffectiveJwxtAdapterKind('https://jw.example.edu/custom', null, 'eams')).toBe(
      'eams'
    )
    expect(resolveEffectiveJwxtAdapterKind('https://jw.example.edu/custom', null, 'generic')).toBe(
      'generic'
    )
    expect(resolveEffectiveJwxtAdapterKind(null, null, null)).toBe('generic')
    expect(resolveEffectiveJwxtAdapterKind(undefined, undefined, undefined)).toBe('generic')
  })
})

describe('isJwxtSamePortalOriginOrTrustedWebVpn', () => {
  it('allows same hostname and port, including HTTP to HTTPS default-port upgrades', () => {
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://jw.example.edu/jwglxt/xtgl/index_initMenu.html',
        'http://jw.example.edu',
        []
      )
    ).toBe(true)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://jw.example.edu:8443/custom',
        'http://jw.example.edu:8443',
        []
      )
    ).toBe(true)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://jw.example.edu/custom',
        'http://jw.example.edu:8443',
        []
      )
    ).toBe(false)
  })

  it('allows explicitly trusted domains only on academic context or WebVPN proxy paths', () => {
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://jw.school.edu.cn/jwglxt/xtgl/index_initMenu.html',
        'https://jw.example.edu',
        ['school.edu.cn']
      )
    ).toBe(true)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        `${WEBVPN_ORIGIN}/https/${WEBVPN_HEX}/jwglxt/xtgl/index_initMenu.html`,
        'https://jw.example.edu',
        ['webvpn.school.edu.cn']
      )
    ).toBe(true)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        `${WEBVPN_ORIGIN}/http/abc123/portal/home`,
        'https://jw.example.edu',
        ['school.edu.cn']
      )
    ).toBe(true)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://jw.school.edu.cn/dashboard',
        'https://jw.example.edu',
        ['school.edu.cn']
      )
    ).toBe(false)
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://example.edu.evil.com/jwglxt/xtgl/index_initMenu.html',
        'https://jw.example.edu',
        ['example.edu']
      )
    ).toBe(false)
  })

  it('rejects untrusted hosts, userinfo and link-local metadata addresses', () => {
    expect(
      isJwxtSamePortalOriginOrTrustedWebVpn(
        'https://evil.example.com/jwglxt/xtgl/index_initMenu.html',
        'https://jw.example.edu',
        ['school.edu.cn']
      )
    ).toBe(false)
    for (const candidate of [
      'https://user:pass@jw.example.edu/jwglxt/xtgl/index_initMenu.html',
      'https://user@jw.example.edu/jwglxt/xtgl/index_initMenu.html',
      'http://169.254.169.254/latest/meta-data',
      'http://169.254.1.1/jwglxt/xtgl/index_initMenu.html',
      'http://0xa9fea9fe/',
      'http://[::ffff:169.254.169.254]/',
      'javascript:alert(1)',
      'file:///C:/jwglxt/index.html'
    ]) {
      expect(
        isJwxtSamePortalOriginOrTrustedWebVpn(candidate, 'https://jw.example.edu', ['example.edu']),
        candidate
      ).toBe(false)
    }
  })
})
