import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildPortalSecurityState,
  buildPortalWebPreferences,
  isAllowedPortalUrl,
  isPortalNavigationAllowed,
  isTrustedSsoUrl,
  safeDisplayUrl,
  upgradePortalHttpUrl
} from '../../src/main/portal/security'
import { isPortalLoginUrl, normalizePortalTargetUrl } from '@shared/portal-url'
import { StudyNextStore } from '../../src/main/storage/store'
import { ChaoxingAuthorizedAdapter, SyncService } from '../../src/main/integrations/sync'

let store: StudyNextStore

beforeEach(() => {
  store = new StudyNextStore(':memory:')
})

afterEach(() => {
  store.close()
})

describe('官方页面隔离层', () => {
  it('只允许学习通官方域名的 HTTPS 页面', () => {
    expect(isAllowedPortalUrl('https://i.chaoxing.com/')).toBe(true)
    expect(isAllowedPortalUrl('https://mooc1.chaoxing.com/visit/interaction')).toBe(true)
    expect(isAllowedPortalUrl('https://pan-yz.chaoxing.com/')).toBe(true)
    expect(isAllowedPortalUrl('https://www.xuexitong.com/')).toBe(true)
    expect(isAllowedPortalUrl('https://chaoxing.com.evil.example/')).toBe(false)
    expect(isAllowedPortalUrl('http://i.chaoxing.com/')).toBe(false)
    expect(isAllowedPortalUrl('https://user:pass@i.chaoxing.com/')).toBe(false)
    expect(isAllowedPortalUrl('https://evil.example/?next=chaoxing.com')).toBe(false)
    expect(isAllowedPortalUrl('javascript:alert(1)')).toBe(false)
    expect(isAllowedPortalUrl('file:///C:/Windows/win.ini')).toBe(false)
  })

  it('网页视图关闭 Node、沙箱开启且使用独立持久化会话', () => {
    const prefs = buildPortalWebPreferences()
    expect(prefs.sandbox).toBe(true)
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.nodeIntegrationInWorker).toBe(false)
    expect(prefs.nodeIntegrationInSubFrames).toBe(false)
    expect(prefs.webviewTag).toBe(false)
    expect(prefs.partition).toBe('persist:studynext-portal')
    expect(buildPortalSecurityState()).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      hasPreload: false
    })
  })

  it('学习通 http 跳转会升级为同域 HTTPS，其他域仍拒绝', () => {
    expect(upgradePortalHttpUrl('http://i.chaoxing.com/base')).toBe('https://i.chaoxing.com/base')
    expect(upgradePortalHttpUrl('https://i.chaoxing.com/base')).toBeNull()
    expect(upgradePortalHttpUrl('http://evil.example/base')).toBeNull()
    expect(upgradePortalHttpUrl('http://user:pass@i.chaoxing.com/base')).toBeNull()
    expect(normalizePortalTargetUrl('http://mooc1.chaoxing.com/work?id=1')).toBe(
      'https://mooc1.chaoxing.com/work?id=1'
    )
    expect(normalizePortalTargetUrl('https://evil.example/work')).toBeNull()
    expect(isPortalLoginUrl('https://passport2.chaoxing.com/login?fid=-1')).toBe(true)
    expect(isPortalLoginUrl('https://cas.example.edu.cn/cas/login')).toBe(true)
    expect(isPortalLoginUrl('https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew')).toBe(false)
  })

  it('展示 URL 时去除查询参数与 hash，避免泄露令牌', () => {
    expect(safeDisplayUrl('https://i.chaoxing.com/base?token=secret#/home')).toBe(
      'https://i.chaoxing.com/base'
    )
    expect(safeDisplayUrl('not a url')).toBe('')
  })

  it('校园 SSO 白名单只接受配置域名的 HTTPS 精确域或子域', () => {
    const domains = ['sso.example.edu.cn', 'cas.example.edu.cn']
    expect(isTrustedSsoUrl('https://sso.example.edu.cn/cas/login', domains)).toBe(true)
    expect(isTrustedSsoUrl('https://login.sso.example.edu.cn/cas', domains)).toBe(true)
    expect(isTrustedSsoUrl('https://sso.example.edu.cn.evil.test/cas', domains)).toBe(false)
    expect(isTrustedSsoUrl('http://sso.example.edu.cn/cas', domains)).toBe(false)
    expect(isTrustedSsoUrl('https://user:pass@sso.example.edu.cn/cas', domains)).toBe(false)
    expect(isTrustedSsoUrl('https://sso.example.edu.cn:8443/cas', domains)).toBe(false)
    expect(isTrustedSsoUrl('https://*.example.edu.cn/cas', domains)).toBe(false)
    expect(isTrustedSsoUrl('https://sso.example.edu.cn/cas', [])).toBe(false)
    expect(
      isPortalNavigationAllowed('https://sso.example.edu.cn/cas/login', ['sso.example.edu.cn'])
    ).toBe(true)
    expect(isPortalNavigationAllowed('https://i.chaoxing.com/', ['sso.example.edu.cn'])).toBe(true)
  })
})

describe('官方页面 DevTools 开关', () => {
  it('开发模式默认允许 DevTools，显式选项优先', () => {
    expect(buildPortalWebPreferences().devTools).toBe(true)
    expect(buildPortalWebPreferences({ allowDevTools: true }).devTools).toBe(true)
    expect(buildPortalWebPreferences({ allowDevTools: false }).devTools).toBe(false)
  })

  it('打包后默认关闭 DevTools，仅在显式允许时开启', async () => {
    vi.resetModules()
    vi.doMock('electron', () => ({ app: { isPackaged: true } }))
    try {
      const security = await import('../../src/main/portal/security')
      expect(security.buildPortalWebPreferences().devTools).toBe(false)
      expect(security.buildPortalWebPreferences({ allowDevTools: true }).devTools).toBe(true)
    } finally {
      vi.doUnmock('electron')
      vi.resetModules()
    }
  })
})

describe('授权同步适配器', () => {
  it('没有授权配置时返回 not_configured，绝不显示成功', async () => {
    const service = new SyncService(store)
    expect(service.getStatus().state).toBe('not_configured')
    const status = await service.run()
    expect(status.state).toBe('not_configured')
    expect(status.lastSuccessAt).toBeNull()
    expect(status.message).toContain('尚未连接')
    expect(new ChaoxingAuthorizedAdapter().isConfigured()).toBe(false)
  })

  it('适配器抛错时返回 failure，并保留本地数据', async () => {
    const failing = {
      id: 'test',
      source: 'chaoxing' as const,
      label: '测试适配器',
      isConfigured: () => true,
      pull: async () => {
        throw new Error('网络不可用')
      }
    }
    const service = new SyncService(store, failing)
    const before = store.listTasks().length
    const status = await service.run()
    expect(status.state).toBe('failure')
    expect(status.detail).toContain('网络不可用')
    expect(store.listTasks()).toHaveLength(before)
  })
})
