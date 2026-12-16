import { useEffect, useMemo, useState, type JSX } from 'react'
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileCode2,
  GraduationCap,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react'
import type {
  AppSettings,
  Course,
  JwxtAdapterKind,
  JwxtAuthState,
  JwxtCourseLink,
  JwxtModuleName,
  JwxtModuleState,
  JwxtOpenLoginOptions,
  JwxtSnapshot
} from '@shared/types'
import { JWXT_ADAPTER_CATALOG, isJwxtAutoSyncAdapterKind } from '@shared/jwxt-contract'
import { formatOptionalDateTime } from '../../lib/format'
import type { WorkspaceCapabilities } from '../../lib/workspace-capabilities'

export interface JwxtConnectorActions {
  syncing: boolean
  cancelling: boolean
  busy: boolean
  liveModuleStates: Partial<Record<JwxtModuleName, JwxtModuleState>>
  handleConfigure: (baseUrl: string, loginEntryUrl?: string) => void
  handleOpenLogin: (options?: JwxtOpenLoginOptions) => void
  handleCheck: () => void
  handleSync: () => void
  handleCancel: () => void
  handleOpenCapture: () => void
  handleOpenSkeleton: () => void
  handleOpenLogout: () => void
  handleTrustDomain: (hostname: string) => void
  handleRemoveTrustedDomain: (hostname: string) => void
  handleSetCourseLink: (
    jwxtCourseKey: string,
    targetCourseId: string | null,
    matchMode: JwxtCourseLink['matchMode']
  ) => void
  handleToggleHideGrades: (hidden: boolean) => void
}

export interface JwxtConnectorCardProps {
  settings: AppSettings
  jwxt?: JwxtSnapshot | undefined
  courses: readonly Course[]
  capabilities?: WorkspaceCapabilities | undefined
  actions: JwxtConnectorActions
  onUpdateSettings: (patch: Partial<AppSettings>) => void
}

const AUTH_STATE_LABEL: Record<JwxtAuthState, string> = {
  unknown: '未登录',
  logged_out: '未登录',
  authenticated: '会话有效',
  expired: '登录已过期'
}

const AUTH_STATE_TONE: Record<JwxtAuthState, string> = {
  unknown: 'is-idle',
  logged_out: 'is-idle',
  authenticated: 'is-ok',
  expired: 'is-warn'
}

const ADAPTER_OVERRIDE_OPTIONS: ReadonlyArray<{ value: JwxtAdapterKind; label: string }> = [
  { value: 'zfsoft', label: '正方新教务（ZFSoft）' },
  { value: 'qzdata', label: '强智教务（QZData）' },
  { value: 'kingosoft', label: '青果教务（Kingosoft）' },
  { value: 'eams', label: '树维教务（EAMS）' },
  { value: 'generic', label: '通用教务网页（手动抓页）' }
]

const MODULE_LABEL: Record<JwxtModuleName, string> = {
  schedule: '官方课表',
  grades: '成绩与绩点',
  exams: '官方考试',
  academicProgress: '培养方案',
  notices: '教务通知',
  profile: '学籍概览'
}

const MODULE_ORDER: readonly JwxtModuleName[] = [
  'schedule',
  'grades',
  'exams',
  'academicProgress',
  'notices',
  'profile'
]

const MODULE_STATE_LABEL: Record<JwxtModuleState, string> = {
  valid: '已读取',
  empty: '暂无数据',
  unread: '未读取',
  unavailable: '不可用',
  error: '读取失败'
}

function linkBadgeLabel(link: JwxtCourseLink | undefined): string {
  if (link?.matchMode === 'manual') return '手动绑定'
  if (link?.matchMode === 'unlinked') return '独立教务课程'
  if (link?.targetCourseId) return '自动合并'
  // auto 且未匹配到学习通课程：只是离线缓存的独立教务课程，不暗示已合并。
  return '未匹配 · 独立课程'
}

function linkSelectValue(link: JwxtCourseLink | undefined): string {
  if (link?.matchMode === 'manual' && link.targetCourseId) return `manual:${link.targetCourseId}`
  if (link?.matchMode === 'unlinked') return 'unlinked'
  return 'auto'
}

/**
 * 学校教务系统（只读）连接器卡片。
 *
 * 只读纪律：卡片只暴露登录 / 检查 / 同步 / 抓取当前页 / 退出，绝不提供任何
 * 选课、评教或退课入口；密码只在隔离的教务登录窗口输入，从不保存。
 */
export function JwxtConnectorCard({
  settings,
  jwxt,
  courses,
  capabilities,
  actions,
  onUpdateSettings
}: JwxtConnectorCardProps): JSX.Element {
  const {
    syncing,
    cancelling,
    busy,
    liveModuleStates,
    handleConfigure: onConfigure,
    handleOpenLogin: onOpenLogin,
    handleCheck: onCheck,
    handleSync: onSync,
    handleCancel: onCancel,
    handleOpenCapture: onOpenCapture,
    handleOpenSkeleton: onOpenSkeleton,
    handleOpenLogout: onOpenLogout,
    handleTrustDomain: onTrustDomain,
    handleRemoveTrustedDomain: onRemoveTrustedDomain,
    handleSetCourseLink: onSetCourseLink
  } = actions
  const status = jwxt?.status
  const configured = status?.configured === true
  const baseUrl = settings.jwxtBaseUrl ?? ''
  const loginEntryUrl = settings.jwxtLoginEntryUrl ?? ''
  const adapterOverride = settings.jwxtAdapterOverride ?? ''
  const trustedDomains = settings.jwxtTrustedDomains ?? []
  const [draft, setDraft] = useState(baseUrl)
  const [loginEntryDraft, setLoginEntryDraft] = useState(loginEntryUrl)
  const [domainDraft, setDomainDraft] = useState('')
  const [linksOpen, setLinksOpen] = useState(false)
  // 高级配置始终默认收起：摘要栏已有「已配入口 / N 个域」微徽章提示，首屏零压迫。
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    setDraft(baseUrl)
  }, [baseUrl])

  useEffect(() => {
    setLoginEntryDraft(loginEntryUrl)
  }, [loginEntryUrl])

  const bindableCourses = useMemo(
    () => courses.filter((course) => course.source !== 'jwxt'),
    [courses]
  )
  const linksByCourseKey = useMemo(() => {
    const map = new Map<string, JwxtCourseLink>()
    for (const link of jwxt?.links ?? []) map.set(link.jwxtCourseKey, link)
    return map
  }, [jwxt?.links])

  const moduleCount = useMemo<Record<JwxtModuleName, number>>(
    () => ({
      schedule: jwxt?.courses.length ?? 0,
      grades: jwxt?.grades.length ?? 0,
      exams: jwxt?.exams.length ?? 0,
      academicProgress: jwxt?.academicProgress.length ?? 0,
      notices: jwxt?.notices.length ?? 0,
      profile: jwxt?.profile ? 1 : 0
    }),
    [
      jwxt?.academicProgress.length,
      jwxt?.courses.length,
      jwxt?.exams.length,
      jwxt?.grades.length,
      jwxt?.notices.length,
      jwxt?.profile
    ]
  )

  const hasCachedData =
    moduleCount.schedule > 0 ||
    moduleCount.grades > 0 ||
    moduleCount.exams > 0 ||
    moduleCount.academicProgress > 0 ||
    moduleCount.notices > 0 ||
    moduleCount.profile > 0

  const canWriteSettings = capabilities?.canWriteSettings !== false
  const canSync = capabilities?.canSync !== false
  const authState: JwxtAuthState = status?.authState ?? 'unknown'
  const adapterKind = status?.adapterKind ?? 'generic'
  const adapter = JWXT_ADAPTER_CATALOG[adapterKind]
  const autoSyncSupported = isJwxtAutoSyncAdapterKind(adapterKind)
  const profile = jwxt?.profile ?? null
  const jwxtCourses = jwxt?.courses ?? []

  const trimmedDraft = draft.trim()
  const urlDirty = trimmedDraft !== baseUrl.trim()
  const trimmedLoginEntry = loginEntryDraft.trim()
  const loginEntryDirty = trimmedLoginEntry !== loginEntryUrl.trim()
  const hasLoginEntry = loginEntryUrl.trim().length > 0

  return (
    <div className="st-conn-card" data-testid="jwxt-settings-card" id="settings-jwxt" tabIndex={-1}>
      <div className="st-conn-head">
        <div className="st-conn-head-main">
          <span className="st-conn-icon is-jwxt" aria-hidden="true">
            <GraduationCap size={17} />
          </span>
          <div className="st-conn-head-copy">
            <div className="setting-label">学校教务系统（只读）</div>
            <div className="setting-desc">
              隔离窗口手动登录 · 只读同步与离线缓存 · 绝不执行选课/评教/退课 · 不保存密码
            </div>
          </div>
        </div>
        <span className={`st-conn-status ${configured ? AUTH_STATE_TONE[authState] : 'is-idle'}`}>
          <span className="dot" aria-hidden="true" />
          {configured ? AUTH_STATE_LABEL[authState] : '未配置'}
        </span>
      </div>

      <div className="jwxt-url-row">
        <input
          type="url"
          className="input jwxt-url-input"
          aria-label="教务系统地址"
          placeholder="例如：https://jw.example.edu.cn/jwglxt（正方 / 强智 / 青果 / 树维 / 通用教务均可）"
          value={draft}
          disabled={!canWriteSettings}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="button"
          className="btn small primary"
          onClick={() => onConfigure(trimmedDraft, trimmedLoginEntry)}
          disabled={!canWriteSettings || busy || (!urlDirty && !loginEntryDirty)}
        >
          <Save size={13} /> 保存地址
        </button>
        {configured ? (
          <button
            type="button"
            className="btn small"
            onClick={() => onConfigure('')}
            disabled={!canWriteSettings || busy}
          >
            清空
          </button>
        ) : null}
      </div>

      <div className={configured ? 'st-conn-vendor-row' : 'st-conn-vendor-row is-solo'}>
        {configured ? (
          <div className="jwxt-capability-pills">
            <span className="jwxt-pill" title={adapter.summary}>
              {adapter.displayName}
            </span>
            {adapter.tier === 'experimental' ? (
              <span className="jwxt-pill is-amber" title={adapter.summary}>
                实验性适配
              </span>
            ) : null}
            {status?.isHttp ? (
              <span className="jwxt-pill is-amber">校内 HTTP 连接（仅限本校主机）</span>
            ) : null}
            {hasLoginEntry ? <span className="jwxt-pill">已配置统一认证入口</span> : null}
          </div>
        ) : null}
        <label className="st-conn-vendor-picker">
          <span className="st-conn-vendor-label">教务类型</span>
          <select
            className="select st-conn-select"
            aria-label="教务系统类型"
            value={adapterOverride}
            disabled={!canWriteSettings}
            onChange={(event) =>
              onUpdateSettings({
                jwxtAdapterOverride: event.target.value
                  ? (event.target.value as JwxtAdapterKind)
                  : null
              })
            }
          >
            <option value="">自动识别（推荐）</option>
            {ADAPTER_OVERRIDE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        {adapterOverride ? <span className="st-micro-badge">手动指定</span> : null}
      </div>

      <details
        className="st-conn-advanced"
        open={advancedOpen}
        onToggle={(event) => {
          const next = event.currentTarget.open
          if (next !== advancedOpen) setAdvancedOpen(next)
        }}
      >
        <summary className="st-conn-advanced-summary">
          <span className="st-conn-advanced-title">跨校认证、SSO 与 WebVPN 高级配置</span>
          <span className="st-conn-advanced-badges">
            {hasLoginEntry ? <span className="st-micro-badge">已配入口</span> : null}
            {trustedDomains.length > 0 ? (
              <span className="st-micro-badge">{trustedDomains.length} 个域</span>
            ) : null}
          </span>
          <ChevronDown size={14} className="st-conn-advanced-chevron" aria-hidden="true" />
        </summary>
        <div className="st-conn-advanced-body">
          <div className="jwxt-login-entry">
            <div className="setting-label">统一认证 / 门户登录入口（可选）</div>
            <div className="setting-desc">
              如果学校无法直接登录教务、必须经过统一身份认证（CAS/SSO）或校内门户跳转，可填入登录入口地址（完整保留
              ?service=... 参数）。留空则直接打开教务登录页。
            </div>
            <div className="jwxt-url-row">
              <input
                type="url"
                className="input jwxt-url-input"
                aria-label="统一认证或门户登录入口地址"
                placeholder="例如：https://authserver.example.edu.cn/login?service=..."
                value={loginEntryDraft}
                disabled={!canWriteSettings}
                onChange={(event) => setLoginEntryDraft(event.target.value)}
              />
              {trimmedLoginEntry.length > 0 ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => onConfigure(baseUrl, '')}
                  disabled={!canWriteSettings || busy}
                >
                  清空入口
                </button>
              ) : null}
            </div>
          </div>

          <div className="jwxt-domains">
            <div className="setting-label">可信 SSO / WebVPN 域名</div>
            {trustedDomains.length > 0 ? (
              <div className="jwxt-domain-chips">
                {trustedDomains.map((domain) => (
                  <span className="jwxt-domain-chip" key={domain}>
                    {domain}
                    <button
                      type="button"
                      className="jwxt-domain-remove"
                      aria-label={`移除信任域名 ${domain}`}
                      onClick={() => onRemoveTrustedDomain(domain)}
                      disabled={busy || !canWriteSettings}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <div className="setting-desc">
                {
                  '尚未信任任何额外域名；遇到统一身份认证、校内门户、WebVPN 或扫码登录跳转时可在此管理可信域名。'
                }
              </div>
            )}
            <div className="jwxt-domain-add">
              <input
                type="text"
                className="input jwxt-domain-input"
                aria-label="新增可信域名"
                placeholder="例如：sso.example.edu.cn"
                value={domainDraft}
                disabled={!canWriteSettings}
                onChange={(event) => setDomainDraft(event.target.value)}
              />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  const hostname = domainDraft.trim().toLowerCase()
                  if (!hostname) return
                  setDomainDraft('')
                  onTrustDomain(hostname)
                }}
                disabled={!canWriteSettings || busy || domainDraft.trim().length === 0}
              >
                添加域名
              </button>
            </div>
          </div>
        </div>
      </details>

      <div className="st-conn-actions">
        <button
          type="button"
          className="btn small primary"
          onClick={() =>
            authState === 'authenticated' ? onOpenLogin() : onOpenLogin({ forceLogin: true })
          }
          disabled={!configured || busy}
        >
          {authState === 'authenticated' ? (
            <>
              <ExternalLink size={13} /> 打开教务页面
            </>
          ) : authState === 'expired' ? (
            <>
              <LogIn size={13} /> 重新登录教务
            </>
          ) : (
            <>
              <LogIn size={13} /> 打开教务登录页
            </>
          )}
        </button>
        {authState === 'authenticated' ? (
          <button
            type="button"
            className="btn small"
            onClick={() => onOpenLogin({ forceLogin: true })}
            disabled={!configured || syncing || busy}
            title={
              hasLoginEntry
                ? '优先打开已配置的统一认证 / 门户入口重新登录，登入后自动同步一次'
                : '重新打开教务登录页，登入后自动同步一次'
            }
          >
            <LogIn size={13} /> 重新登录
          </button>
        ) : null}
        <button
          type="button"
          className="btn small"
          onClick={onSync}
          disabled={!configured || syncing || busy || !autoSyncSupported || !canSync}
          title={
            autoSyncSupported ? adapter.summary : `${adapter.summary}（该厂商暂不支持自动读取）`
          }
        >
          <RefreshCw size={13} className={syncing ? 'spin' : undefined} />
          {syncing ? '正在同步…' : '手动同步教务'}
        </button>
        <button
          type="button"
          className="btn small"
          onClick={onCheck}
          disabled={!configured || syncing || busy}
        >
          <ShieldCheck size={13} /> 检查会话
        </button>
        {syncing ? (
          <button type="button" className="btn small" onClick={onCancel} disabled={cancelling}>
            {cancelling ? '正在取消…' : '取消同步'}
          </button>
        ) : null}
        {configured && (authState === 'authenticated' || hasCachedData) ? (
          <button
            type="button"
            className="btn small st-action-end"
            onClick={onOpenLogout}
            disabled={busy}
          >
            <LogOut size={13} /> 退出教务
          </button>
        ) : null}
      </div>

      <div className="jwxt-tools-bar">
        <span className="jwxt-tools-label">辅助工具</span>
        <button
          type="button"
          className="btn small"
          onClick={onOpenCapture}
          disabled={!configured || syncing || busy}
        >
          <Sparkles size={13} /> 抓取当前页
        </button>
        <button
          type="button"
          className="btn small"
          onClick={onOpenSkeleton}
          disabled={!configured || syncing || busy}
          title="将当前教务页面剥离学号、姓名与真实数据后导出 DOM 骨架，用于提 Issue 适配新学校"
        >
          <FileCode2 size={13} /> 导出脱敏骨架
        </button>
      </div>

      {configured && status ? (
        <>
          <div className={`jwxt-status-bar${authState === 'expired' ? ' is-warn' : ''}`}>
            <span className="jwxt-status-text">{status.message}</span>
            <span className="st-status-time">
              最近同步：{formatOptionalDateTime(status.lastSyncAt)}
            </span>
          </div>
          <div className="jwxt-module-grid">
            {MODULE_ORDER.map((moduleName) => {
              const state: JwxtModuleState =
                liveModuleStates[moduleName] ?? status.modules[moduleName]?.state ?? 'unread'
              return (
                <span className={`jwxt-module-pill is-${state}`} key={moduleName}>
                  <span className="jwxt-module-dot" aria-hidden="true" />
                  <span className="jwxt-module-name">{MODULE_LABEL[moduleName]}</span>
                  <span className="jwxt-module-count">{moduleCount[moduleName]}</span>
                  <span className="jwxt-module-state">{MODULE_STATE_LABEL[state]}</span>
                </span>
              )
            })}
          </div>
        </>
      ) : null}

      {profile ? (
        <div className="jwxt-profile-strip" aria-label="学籍概览">
          <div>
            <span>姓名</span>
            <strong>{profile.studentName ?? '—'}</strong>
          </div>
          <div>
            <span>学号</span>
            <strong>{profile.studentIdMasked ?? '—'}</strong>
          </div>
          <div>
            <span>学院</span>
            <strong>{profile.college ?? '—'}</strong>
          </div>
          <div>
            <span>专业</span>
            <strong>{profile.major ?? '—'}</strong>
          </div>
          <div>
            <span>班级</span>
            <strong>{profile.className ?? '—'}</strong>
          </div>
          <div>
            <span>年级</span>
            <strong>{profile.gradeYear ?? '—'}</strong>
          </div>
          <div>
            <span>当前学期</span>
            <strong>{profile.currentTerm ?? '—'}</strong>
          </div>
          <div>
            <span>学籍状态</span>
            <strong>{profile.statusLabel ?? '—'}</strong>
          </div>
        </div>
      ) : null}

      {jwxtCourses.length > 0 ? (
        <div className="jwxt-links-panel">
          <button
            type="button"
            className="jwxt-links-toggle"
            aria-expanded={linksOpen}
            onClick={() => setLinksOpen((open) => !open)}
          >
            <Link2 size={13} aria-hidden="true" />
            <span>课程匹配校准（{jwxtCourses.length} 门）</span>
            {linksOpen ? (
              <ChevronUp size={13} aria-hidden="true" />
            ) : (
              <ChevronDown size={13} aria-hidden="true" />
            )}
          </button>
          {linksOpen ? (
            <div className="jwxt-links-list">
              {jwxtCourses.map((course) => {
                const link = linksByCourseKey.get(course.courseKey)
                const value = linkSelectValue(link)
                return (
                  <div className="jwxt-link-row" key={course.courseKey}>
                    <div className="jwxt-link-info">
                      <strong>{course.name}</strong>
                      <span>
                        {[
                          course.teacher,
                          course.semester,
                          course.credit != null ? `${course.credit} 学分` : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span className="jwxt-link-badge">{linkBadgeLabel(link)}</span>
                    </div>
                    <select
                      className="select jwxt-link-select"
                      aria-label={`课程匹配：${course.name}`}
                      value={value}
                      disabled={busy || !canWriteSettings}
                      onChange={(event) => {
                        const next = event.target.value
                        if (next === 'auto') onSetCourseLink(course.courseKey, null, 'auto')
                        else if (next === 'unlinked')
                          onSetCourseLink(course.courseKey, null, 'unlinked')
                        else if (next.startsWith('manual:'))
                          onSetCourseLink(course.courseKey, next.slice('manual:'.length), 'manual')
                      }}
                    >
                      <option value="auto">自动按课名匹配学习通</option>
                      <option value="unlinked">保留为独立教务课程</option>
                      {bindableCourses.map((target) => (
                        <option key={target.id} value={`manual:${target.id}`}>
                          绑定到：{target.name}
                          {target.teacher ? ` · ${target.teacher}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="setting-row st-conn-toggle-row">
        <div className="setting-copy">
          <div className="setting-label">允许本机 Agent / MCP 读取教务成绩与学业进度</div>
          <div className="setting-desc">
            默认关闭。开启后，本机 MCP
            接口可只读读取离线缓存的教务成绩与培养方案；关闭时这些数据仅在你的界面内可见。
          </div>
        </div>
        <label className="unipus-switch">
          <input
            type="checkbox"
            checked={settings.jwxtAllowAgentAcademicRead === true}
            disabled={!canWriteSettings}
            onChange={(event) =>
              onUpdateSettings({ jwxtAllowAgentAcademicRead: event.target.checked })
            }
            aria-label="允许本机 Agent / MCP 读取教务成绩与学业进度"
          />
          <span className="unipus-switch-track" aria-hidden="true">
            <span className="unipus-switch-thumb" />
          </span>
          <span className="unipus-switch-label">
            {settings.jwxtAllowAgentAcademicRead === true ? '已开启' : '已关闭'}
          </span>
        </label>
      </div>

      <div className="setting-row st-conn-toggle-row">
        <div className="setting-copy">
          <div className="setting-label">成绩与绩点隐私遮罩</div>
          <div className="setting-desc">
            默认关闭。开启后「作业记录」中的教务官方成绩单会模糊显示分数、绩点与学分，直到你点击「显示分数」。
          </div>
        </div>
        <label className="unipus-switch">
          <input
            type="checkbox"
            checked={settings.jwxtHideGrades === true}
            disabled={!canWriteSettings}
            onChange={(event) => onUpdateSettings({ jwxtHideGrades: event.target.checked })}
            aria-label="成绩与绩点隐私遮罩"
          />
          <span className="unipus-switch-track" aria-hidden="true">
            <span className="unipus-switch-thumb" />
          </span>
          <span className="unipus-switch-label">
            {settings.jwxtHideGrades === true ? '已开启' : '已关闭'}
          </span>
        </label>
      </div>
    </div>
  )
}
