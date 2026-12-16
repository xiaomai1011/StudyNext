import { Fragment, useState, type JSX } from 'react'
import {
  CalendarSync,
  Compass,
  FileCode2,
  Layers,
  LogIn,
  LogOut,
  Presentation,
  RefreshCw,
  Save,
  ShieldCheck,
  TreePine,
  TriangleAlert
} from 'lucide-react'
import {
  EXTERNAL_CONNECTOR_MANIFESTS,
  YUKETANG_PRESETS,
  type ExternalConnectorId,
  type ExternalConnectorSnapshot,
  type YuketangPresetId
} from '@shared/platform-connector'
import { Modal } from '../../components/Modal'
import type { ExternalConnectorsActions } from '../../hooks/useExternalConnectors'
import { formatOptionalDateTime } from '../../lib/format'
import type { WorkspaceCapabilities } from '../../lib/workspace-capabilities'

type Id = ExternalConnectorId
type Snapshot = ExternalConnectorSnapshot
export type ExternalConnectorIcon = typeof Presentation

/** 扩展平台视觉元数据：图标、认证方式微胶囊与一行能力摘要。 */
export const EXTERNAL_PLATFORM_META: Readonly<
  Record<Id, { icon: ExternalConnectorIcon; authTag: string; pitch: string }>
> = {
  yuketang: { icon: Presentation, authTag: '微信扫码', pitch: '课程作业与课件同步' },
  canvas: { icon: Layers, authTag: 'Token / SSO', pitch: '官方 API 同步作业公告' },
  mooc: { icon: Compass, authTag: '官方登录', pitch: '课程测验与互评 DDL' },
  zhihuishu: { icon: TreePine, authTag: '官方登录', pitch: '课程见面课与测验 DDL' },
  ics_subscription: { icon: CalendarSync, authTag: '.ics 订阅', pitch: '作业与考试 DDL 订阅' }
}

const READ_ONLY_NOTICE: Readonly<Partial<Record<Id, string>>> = {
  mooc: '只读同步课程、测验与互评 DDL、公告；绝不刷课、不代替你作答。',
  zhihuishu: '低频只读同步课程、见面课与测验 DDL；绝不触碰视频与刷课接口。'
}

const LOGIN_LABEL: Readonly<Partial<Record<Id, string>>> = {
  yuketang: '微信扫码 / 网页登录',
  canvas: '隔离窗网页登录',
  mooc: '打开官方登录窗',
  zhihuishu: '打开官方登录窗'
}

const LOGIN_HINT = '登录窗内输入密码；识别到登录成功后自动关窗并首次同步。'
const SKELETON_HINT = '剥离账号与真实数据后导出 DOM 骨架，用于提 Issue 适配新学校。'
const GUIDE = '尚未接入：完成登录或填写配置后即可只读同步，随时可在此退出并清理。'

function statusLabel(s: Snapshot): string {
  if (s.authState === 'authenticated') return s.id === 'ics_subscription' ? '已连接' : '已登录'
  if (s.authState === 'expired') return '登录已过期'
  if (s.authState === 'unconfigured') return '未配置'
  if (s.authState === 'logged_out') return '未登录'
  return s.configured ? '已配置' : '未登录'
}

/** 已配置 / 已登录 / 已同步过的平台视为「已接入」。 */
export function isExternalActive(s: Snapshot | undefined): boolean {
  return s?.configured === true || s?.authState === 'authenticated' || Boolean(s?.lastSyncAt)
}

function statusTone(s: Snapshot): string {
  return s.authState === 'authenticated'
    ? 'is-ok'
    : s.authState === 'expired'
      ? 'is-warn'
      : 'is-idle'
}

interface ActionOptions {
  primary?: boolean | undefined
  disabled?: boolean | undefined
  title?: string | undefined
  spin?: boolean | undefined
}

function actionButton(
  label: string,
  Icon: ExternalConnectorIcon | null,
  onClick: () => void,
  o: ActionOptions
): JSX.Element {
  return (
    <button
      type="button"
      className={o.primary ? 'btn small primary' : 'btn small'}
      onClick={onClick}
      disabled={o.disabled}
      title={o.title}
    >
      {Icon ? <Icon size={13} className={o.spin ? 'spin' : undefined} /> : null}
      {label}
    </button>
  )
}

export interface PlatformTileProps {
  /** 平台标识，决定 `.st-conn-icon.is-<id>` 的色相。 */
  id: string
  label: string
  Icon: ExternalConnectorIcon
  authTag: string
  pitch: string
  onExpand: () => void
}

/** 统一平台网格格：图标 + 平台名 + 认证方式微胶囊 + 一行摘要 + 「接入」按钮。 */
export function PlatformTile({
  id,
  label,
  Icon,
  authTag,
  pitch,
  onExpand
}: PlatformTileProps): JSX.Element {
  return (
    <div className="st-tp-tile">
      <span className={`st-conn-icon is-${id}`} aria-hidden="true">
        <Icon size={15} />
      </span>
      <div className="st-tp-copy">
        <div className="st-tp-title-row">
          <div className="st-tp-title">{label}</div>
          <span className="st-micro-badge">{authTag}</span>
        </div>
        <div className="st-tp-pitch">{pitch}</div>
      </div>
      <button type="button" className="st-ext-cta" aria-label={`接入 ${label}`} onClick={onExpand}>
        接入
      </button>
    </div>
  )
}

export interface ExternalConnectorCardProps {
  snapshot: Snapshot
  actions: ExternalConnectorsActions
  capabilities?: WorkspaceCapabilities | undefined
  /** 已接入的平台不提供「收起」；仅用户手动展开的卡片可收起。 */
  active: boolean
  onCollapse: () => void
}

/** 单个扩展平台的完整连接器卡片（配置 + 状态 + 操作 + 退出确认弹窗）。 */
export function ExternalConnectorCard({
  snapshot,
  actions: c,
  capabilities,
  active,
  onCollapse
}: ExternalConnectorCardProps): JSX.Element {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [clearLocalData, setClearLocalData] = useState(false)
  const canWrite = capabilities?.canWriteSettings !== false
  const canSync = capabilities?.canSync !== false
  const id = snapshot.id
  const manifest = EXTERNAL_CONNECTOR_MANIFESTS[id]
  const Icon = EXTERNAL_PLATFORM_META[id].icon

  const draft = (key: string, fallback: string): string => drafts[key] ?? fallback
  const setDraft = (key: string, value: string): void =>
    setDrafts((current) => ({ ...current, [key]: value }))
  const dropDrafts = (...keys: string[]): void =>
    setDrafts((current) => {
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })

  const renderConfig = (): JSX.Element | null => {
    const busy = c.busyIds.includes(id) || !canWrite
    const baseKey = `${id}:base`
    const labelKey = `${id}:label`
    const tokenKey = `${id}:token`
    const isBlankIcsLabel =
      id === 'ics_subscription' &&
      !snapshot.configured &&
      snapshot.label === EXTERNAL_CONNECTOR_MANIFESTS.ics_subscription.label
    const initial = (key: string): string =>
      key === labelKey
        ? isBlankIcsLabel
          ? ''
          : snapshot.label
        : key === baseKey
          ? snapshot.baseUrl
          : ''
    const base = (): string => draft(baseKey, snapshot.baseUrl).trim()
    const label = (): string => draft(labelKey, snapshot.label).trim()
    const token = (): string => draft(tokenKey, '').trim()
    const input = (name: string, type: string, hint: string, key: string): JSX.Element => (
      <input
        type={type}
        className="input st-ext-input"
        aria-label={name}
        placeholder={hint}
        value={draft(key, initial(key))}
        disabled={busy}
        onChange={(event) => setDraft(key, event.target.value)}
      />
    )
    const save = (build: () => Parameters<typeof c.handleConfigure>[1]): void => {
      const next = build()
      dropDrafts(baseKey, labelKey, tokenKey)
      void c.handleConfigure(id, next)
    }
    if (id === 'yuketang') {
      const presetKey = `${id}:preset`
      const selected = draft(presetKey, snapshot.presetId || 'changjiang') as YuketangPresetId
      const saveCustom = (): void => save(() => ({ presetId: 'custom', baseUrl: base() }))
      return (
        <div className="st-ext-form">
          <select
            className="select st-conn-select"
            aria-label="雨课堂子站预设"
            value={selected}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value as YuketangPresetId
              if (next === 'custom') return setDraft(presetKey, next)
              dropDrafts(presetKey)
              save(() => ({ presetId: next, baseUrl: YUKETANG_PRESETS[next].baseUrl }))
            }}
          >
            {Object.values(YUKETANG_PRESETS).map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
          {selected === 'custom' ? (
            <>
              {input('雨课堂私有域', 'url', 'https://yuketang.学校.edu.cn', baseKey)}
              {actionButton('保存地址', Save, saveCustom, { disabled: busy || base() === '' })}
            </>
          ) : null}
        </div>
      )
    }
    if (id === 'canvas') {
      const saveCanvas = (): void =>
        save(() => (token() ? { baseUrl: base(), apiToken: token() } : { baseUrl: base() }))
      return (
        <>
          <div className="st-ext-form">
            {input('Canvas 域名', 'url', 'https://oc.sjtu.edu.cn 或学校 Canvas 域名', baseKey)}
            {input('Canvas 令牌', 'password', 'Personal Access Token（可选）', tokenKey)}
            {actionButton('保存并同步', Save, saveCanvas, {
              primary: true,
              disabled: busy || base() === ''
            })}
          </div>
          {snapshot.hasApiToken ? (
            <div className="st-token-badge">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>已本机加密保存令牌</span>
              <button
                type="button"
                className="st-ext-link"
                onClick={() => void c.handleConfigure(id, { clearToken: true })}
                disabled={busy}
              >
                清除令牌
              </button>
            </div>
          ) : null}
        </>
      )
    }
    if (id === 'ics_subscription') {
      const saveIcs = (): void => save(() => ({ baseUrl: base(), label: label() }))
      return (
        <div className="st-ext-form">
          {input('订阅名称', 'text', 'Moodle / Blackboard 作业日历（可选）', labelKey)}
          {input('.ics 订阅地址', 'url', 'https://moodle.学校.edu.cn/calendar.ics', baseKey)}
          {actionButton('保存并立即拉取', Save, saveIcs, {
            primary: true,
            disabled: busy || base() === ''
          })}
        </div>
      )
    }
    const notice = READ_ONLY_NOTICE[id]
    return notice ? <p className="st-ext-notice">{notice}</p> : null
  }

  const renderStatus = (): JSX.Element => {
    const progress = c.progressById[id]
    const syncing = c.syncingIds.includes(id)
    const hasMetrics = snapshot.authState === 'authenticated' || Boolean(snapshot.lastSyncAt)
    const metrics: Array<[string, string]> = [
      [id === 'ics_subscription' ? '订阅' : '账号', snapshot.accountLabel ?? snapshot.label],
      ['最近同步', formatOptionalDateTime(snapshot.lastSyncAt)],
      ['课程 / 作业', `${snapshot.syncedCourses} / ${snapshot.syncedTasks}`],
      ['考试 / 通知', `${snapshot.syncedExams} / ${snapshot.syncedNotices}`],
      ['课件', String(snapshot.syncedMaterials)]
    ]
    const count = progress && progress.total > 0 ? `（${progress.current}/${progress.total}）` : ''
    const line = syncing
      ? `${progress?.message || snapshot.message || '正在同步数据…'}${count}`
      : snapshot.message || (hasMetrics ? '' : GUIDE)
    return (
      <>
        {hasMetrics ? (
          <div className="st-conn-metrics">
            {metrics.map(([name, value]) => (
              <span className="st-metric" key={name}>
                <span>{name}</span>
                <strong>{value}</strong>
              </span>
            ))}
          </div>
        ) : null}
        {line ? <p className="st-conn-statusline">{line}</p> : null}
        {snapshot.warnings.length > 0 ? (
          <ul className="unipus-settings-warnings">
            {snapshot.warnings.slice(0, 4).map((warning) => (
              <li key={warning}>
                <TriangleAlert size={12} aria-hidden="true" />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </>
    )
  }

  const renderActions = (): JSX.Element => {
    const isIcs = id === 'ics_subscription'
    const syncing = c.syncingIds.includes(id)
    const cancelling = c.cancellingIds.includes(id)
    const locked = c.busyIds.includes(id) || syncing || !canWrite
    const syncReady = isIcs ? snapshot.configured : snapshot.authState === 'authenticated'
    const loginLabel = LOGIN_LABEL[id]
    const login = (): void => void c.handleOpenLogin(id)
    const check = (): void => void c.handleCheck(id)
    const sync = (): void => void c.handleSync(id)
    const cancel = (): void => void c.handleCancel(id)
    const skeleton = (): void => void c.handleExportSkeleton(id)
    const askLogout = (): void => {
      setClearLocalData(false)
      setLogoutOpen(true)
    }
    const syncLabel = syncing ? '正在同步…' : isIcs ? '手动刷新' : '立即同步'
    const loginOpts = { primary: id !== 'canvas', disabled: locked, title: LOGIN_HINT }
    const syncOpts = { spin: syncing, disabled: locked || !canSync || !syncReady }
    const specs: Array<[string, ExternalConnectorIcon | null, () => void, ActionOptions]> = []
    if (loginLabel) specs.push([loginLabel, LogIn, login, loginOpts])
    if (!isIcs) specs.push(['检查会话', ShieldCheck, check, { disabled: locked }])
    specs.push([syncLabel, RefreshCw, sync, syncOpts])
    if (syncing)
      specs.push([cancelling ? '正在取消…' : '取消同步', null, cancel, { disabled: cancelling }])
    if (snapshot.manifest.capabilities.redactedSkeleton)
      specs.push(['导出脱敏骨架', FileCode2, skeleton, { disabled: locked, title: SKELETON_HINT }])
    if (isExternalActive(snapshot))
      specs.push([isIcs ? '移除订阅' : '退出并清理', LogOut, askLogout, { disabled: locked }])
    return (
      <div className="st-conn-actions">
        {specs.map(([label, icon, onClick, options]) => (
          <Fragment key={label}>{actionButton(label, icon, onClick, options)}</Fragment>
        ))}
      </div>
    )
  }

  const confirmLogout = (): void => {
    void c.handleLogout(id, { clearLocalData })
    setLogoutOpen(false)
  }

  return (
    <div className="st-conn-card">
      <div className="st-conn-head">
        <div className="st-conn-head-main">
          <span className={`st-conn-icon is-${id}`} aria-hidden="true">
            <Icon size={17} />
          </span>
          <div className="st-conn-head-copy">
            <div className="setting-label">
              {manifest.label}
              <span className="st-micro-badge st-ext-tier">
                {manifest.maturity === 'verified' ? '官方协议' : '实验性适配'}
              </span>
            </div>
            <div className="setting-desc">{manifest.summary}</div>
          </div>
        </div>
        <div className="st-ext-head-side">
          <span className={`st-conn-status ${statusTone(snapshot)}`}>
            <span className="dot" aria-hidden="true" />
            {statusLabel(snapshot)}
          </span>
          {active ? null : (
            <button type="button" className="st-ext-collapse" onClick={onCollapse}>
              收起
            </button>
          )}
        </div>
      </div>
      {renderConfig()}
      {renderStatus()}
      {renderActions()}
      {logoutOpen ? (
        <Modal
          title={id === 'ics_subscription' ? '移除日历订阅' : `退出并清理${manifest.label}`}
          subtitle="将清除该平台的隔离会话与本机配置；下次使用需重新登录或重新填写。"
          onClose={() => setLogoutOpen(false)}
          footer={
            <>
              {actionButton('取消', null, () => setLogoutOpen(false), {})}
              {actionButton('确认', null, confirmLogout, {
                primary: true,
                disabled: c.busyIds.includes(id)
              })}
            </>
          }
        >
          <label className="st-ext-check">
            <input
              type="checkbox"
              checked={clearLocalData}
              onChange={(event) => setClearLocalData(event.target.checked)}
            />
            <span>同时清除本地已同步的该平台课程、任务与通知</span>
          </label>
        </Modal>
      ) : null}
    </div>
  )
}

export interface ExternalConnectorSkeletonModalProps {
  actions: ExternalConnectorsActions
}

/** 脱敏 DOM 骨架预览弹窗：与具体平台卡片解耦，统一由区域编排层挂载一次。 */
export function ExternalConnectorSkeletonModal({
  actions: c
}: ExternalConnectorSkeletonModalProps): JSX.Element | null {
  if (!c.skeletonModalOpen) return null
  const report = c.skeletonReport
  return (
    <Modal
      wide
      title="脱敏 DOM 骨架预览"
      subtitle="仅保留页面结构，不含账号、姓名与任何真实数据。"
      onClose={() => c.setSkeletonModalOpen(false)}
      footer={
        <>
          {actionButton('复制脱敏 Issue 模板', null, () => void c.handleCopySkeletonIssue(), {})}
          {actionButton('关闭', null, () => c.setSkeletonModalOpen(false), { primary: true })}
        </>
      }
    >
      {c.skeletonLoading ? (
        <p className="st-ext-report">正在采集脱敏 DOM 骨架…</p>
      ) : c.skeletonError ? (
        <p className="st-ext-report">{c.skeletonError}</p>
      ) : report ? (
        <>
          <div className="st-ext-report-chips">
            <span>遮罩单元格 {report.redactionSummary.maskedCells}</span>
            <span>剥离输入值 {report.redactionSummary.strippedInputValues}</span>
            <span>剥离脚本 {report.redactionSummary.strippedScripts}</span>
            <span>遮罩凭据 {report.redactionSummary.redactedSecrets}</span>
          </div>
          <pre className="st-ext-skeleton">{report.skeletonJson.slice(0, 4000)}</pre>
        </>
      ) : (
        <p className="st-ext-report">暂无脱敏骨架数据。</p>
      )}
    </Modal>
  )
}
