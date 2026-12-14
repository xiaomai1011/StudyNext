/**
 * 诊断包构建器：只允许严格白名单字段进入输出，绝不透传任何自由文本。
 *
 * 约束：诊断包用于排查问题，绝不能包含姓名、学校、学号、账号、密码、头像、
 * 课程名、任务标题、Cookie/Token、URL 凭据或原始用户目录。所有错误与警告
 * 均映射为固定枚举错误码和聚合计数，避免自由文本正则漏网。
 */

import type { ChaoxingAuthState, ChaoxingTransport, ThemeMode, UnipusSessionStatus } from './types'

export type DiagnosticWorkspaceMode = 'account' | 'local' | 'readonly'

export type DiagnosticOutcomeCode =
  | 'success'
  | 'partial'
  | 'failure'
  | 'cancelled'
  | 'not_configured'
  | 'syncing'
  | 'other'

export type DiagnosticIssueCode =
  | 'auth_expired'
  | 'security_verification'
  | 'cancelled'
  | 'network_timeout'
  | 'network_error'
  | 'http_403'
  | 'http_404'
  | 'http_5xx'
  | 'disk_io_error'
  | 'parse_error'
  | 'partial_sync'
  | 'sync_ok'
  | 'other_error'

export interface DiagnosticAppSection {
  version: string
  platform: string
  isPackaged: boolean
  workspaceMode: DiagnosticWorkspaceMode
}

export interface DiagnosticCountsSection {
  courses: number
  tasks: number
  chapters: number
  studyPoints: number
  materials: number
  materialFolders: number
  nestedMaterials: number
  exams: number
  notices: number
  notes: number
  downloads: number
  activities: number
}

export interface DiagnosticSyncInput {
  authState: ChaoxingAuthState
  transport: ChaoxingTransport
  cookieDomainCount: number
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: string | null
  lastOutcomeMessage: string | null
  lastOutcomeDetail: string | null
  lastError: string | null
}

export interface DiagnosticSyncSection {
  authState: ChaoxingAuthState
  transport: ChaoxingTransport
  cookieDomainCount: number
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: DiagnosticOutcomeCode | null
  lastOutcomeCode: DiagnosticIssueCode | null
  lastErrorCode: DiagnosticIssueCode | null
  hasOutcomeDetail: boolean
}

export interface DiagnosticActivitiesHealthInput {
  totalScannedCourses: number
  okCourses: number
  partialCourses: number
  unavailableCourses: number
  hasIncompleteScans: boolean
  latestCheckedAt: string | null
  warnings: string[]
}

export interface DiagnosticActivitiesHealthSection {
  totalScannedCourses: number
  okCourses: number
  partialCourses: number
  unavailableCourses: number
  hasIncompleteScans: boolean
  latestCheckedAt: string | null
  warningCount: number
  warningCodes: Record<string, number>
}

export interface DiagnosticDownloadsSection {
  total: number
  completed: number
  interrupted: number
  cancelled: number
  progressing: number
  failureReasons: Record<string, number>
}

export interface DiagnosticRemindersInput {
  notificationsEnabled: boolean
  systemSupported: boolean
  systemRegistered: boolean
  needsReregister: boolean
  lastCheckAt: string | null
  lastDeliveryAt: string | null
  lastError: string | null
}

export interface DiagnosticRemindersSection {
  notificationsEnabled: boolean
  systemSupported: boolean
  systemRegistered: boolean
  needsReregister: boolean
  lastCheckAt: string | null
  lastDeliveryAt: string | null
  lastErrorCode: DiagnosticIssueCode | null
}

export interface DiagnosticSettingsSection {
  theme: ThemeMode
  autoRefreshMinutes: number
  uiZoom: number
  closeToTray: boolean
  launchAtLogin: boolean
  autoCheckUpdates: boolean
  trustedSsoDomainCount: number
  scheduleAdjustmentCount: number
}

interface DiagnosticUnipusSection {
  authState: UnipusSessionStatus['authState']
  lastOutcome: DiagnosticOutcomeCode | null
  lastCompleteSyncAt: string | null
  failedSections: number
  autoSyncEnabled: boolean
}

export interface DiagnosticBundle {
  schemaVersion: 1
  generatedAt: string
  app: DiagnosticAppSection
  counts: DiagnosticCountsSection
  sync: DiagnosticSyncSection
  unipus?: DiagnosticUnipusSection
  activitiesHealth: DiagnosticActivitiesHealthSection | null
  downloads: DiagnosticDownloadsSection
  reminders: DiagnosticRemindersSection
  settings: DiagnosticSettingsSection
}

export interface DiagnosticBundleInput {
  generatedAt?: string | undefined
  app: DiagnosticAppSection
  counts: DiagnosticCountsSection
  sync: DiagnosticSyncInput
  unipus?: Pick<
    UnipusSessionStatus,
    'authState' | 'lastOutcome' | 'lastCompleteSyncAt' | 'failedSections'
  > & { autoSyncEnabled: boolean }
  activitiesHealth: DiagnosticActivitiesHealthInput | null
  downloads: DiagnosticDownloadsSection
  reminders: DiagnosticRemindersInput
  settings: DiagnosticSettingsSection
}

/** `https://user:pass@host/path` -> `https://[REDACTED]@host/path` */
const URL_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@"'<>]+)@/gi

/** `https://host/path?query#fragment` -> `https://host/path?[REDACTED]` */
const URL_QUERY_RE = /\b([a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi

/** Cookie / Authorization 头通常是整行敏感，直接吞掉剩余行内容。 */
const HEADER_SECRET_RE = /(?<![A-Za-z0-9])(cookie|set-cookie|authorization)(\s*[:=]\s*)([^\r\n]*)/gi
const JWT_RE = /\beyJ[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){1,2}/g
const UNIPUS_PORTAL_STATE_RE = /\bPORTAL_STATE_PERSISTENT\b[^\r\n]*(?:\r?\n[\t ]+[^\r\n]*)*/gi
const UNIPUS_CREDENTIAL_RE =
  /(?<![\w-])((?:u-openid|x-annotator-auth-token|ssoId|openId|__token|jwt|rt|refresh_jwt|refresh[_-]?token)["']?[\t ]*[:=][\t ]*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|(?:Bearer|Basic|Digest|Token)[\t ]+[^\s,;&"'<>]+|[^\s,;&"'<>]+)/gi

const ACCOUNT_CREDENTIAL_RE =
  /((?:临时账号|登录账号|临时密码|初始密码|登录密码|密码|手机号)\s*[:：=]\s*)[^\s，。；,;]+/g

/**
 * 敏感键值：学习通 Cookie 使用 `_uid` / `fid` / `pEnc` / `workEnc` / `stuEnc` / `openc` /
 * `cpi` 等命名；另外补充 username/school 等 PII 键，避免错误文本里夹带身份信息。
 */
const SENSITIVE_KEY_RE =
  /(?<![A-Za-z0-9])(workenc|stuenc|penc|openc|access_token|refresh_token|set-cookie|cookie|authorization|sessionid|jsessionid|displayname|studentid|avatarurl|username|userid|password|passwd|token|session|school|avatar|realname|nickname|puid|mobile|phone|email|pwd|enc|cpi|uid|fid|auth)(["']?\s*[:=]\s*["']?)((?:Bearer|Basic|Digest|Token)\s+[^\s,;&"']+|[^\s,;&"']+)/gi
const PORTAL_CREDENTIAL_KEY_RE =
  /(?<![\w-])(authorization|set-cookie|cookie|access_token|refresh_token|jwtExpire|rtExpire|u-school|schId|schName|schoolId|schoolName|password|passwd|pwd|ticket)(["']?[\t ]*[:=][\t ]*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|(?:Bearer|Basic|Digest|Token)[\t ]+[^\s,;&"']+|[^\s,;&"'<>]+)/gi

// Horizontal whitespace keeps an empty header from consuming the following line.
const BACKUP_HEADER_SECRET_RE =
  /(?<![A-Za-z0-9-])(cookie|set-cookie|authorization)([\t ]*[:=][\t ]*)[^\r\n]+/gi
const BACKUP_CREDENTIAL_KEY_RE =
  /(?<![\w-])((?:u-openid|x-annotator-auth-token|ssoId|openId|__token|jwt|refresh_jwt|refresh_token|access_token|jwtExpire|rtExpire|u-school|schId|schName|schoolId|schoolName)["']?[\t ]*[:=][\t ]*)(?:"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|(?:Bearer|Basic|Digest|Token)[\t ]+[^\s,;&"'<>]+|[^\s,;&"'<>]+)/gi

/** Backup text must remain useful as study material: only scrub high-confidence credentials. */
export function redactBackupCredentialText(raw: string): string {
  return raw
    .replace(UNIPUS_PORTAL_STATE_RE, '[REDACTED]')
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]@')
    .replace(BACKUP_HEADER_SECRET_RE, '$1$2[REDACTED]')
    .replace(BACKUP_CREDENTIAL_KEY_RE, '$1[REDACTED]')
    .replace(JWT_RE, '[REDACTED]')
}

export function redactUnipusCredentialText(text: string): string {
  return text
    .replace(UNIPUS_PORTAL_STATE_RE, '[REDACTED]')
    .replace(UNIPUS_CREDENTIAL_RE, '$1[REDACTED]')
    .replace(JWT_RE, '[REDACTED]')
}

/** Scrub credentials in otherwise portable text while retaining ordinary URLs and paths. */
export function redactCredentialText(raw: string): string {
  return redactUnipusCredentialText(raw)
    .replace(URL_CREDENTIALS_RE, '$1[REDACTED]@')
    .replace(HEADER_SECRET_RE, '$1$2[REDACTED]')
    .replace(PORTAL_CREDENTIAL_KEY_RE, '$1$2[REDACTED]')
    .replace(ACCOUNT_CREDENTIAL_RE, '$1[REDACTED]')
}

const WINDOWS_HOME_RE = /(?<![A-Za-z0-9])[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>]+/g
const MAC_HOME_RE = /(?<![A-Za-z0-9._-])\/Users\/[^/\s"'<>]+/g
const LINUX_HOME_RE = /(?<![A-Za-z0-9._-])\/home\/[^/\s"'<>]+/g
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g

const SAFE_VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/
const KNOWN_PLATFORMS = new Set([
  'win32',
  'darwin',
  'linux',
  'freebsd',
  'openbsd',
  'sunos',
  'aix',
  'android'
])

/**
 * 对任意自由文本做脱敏：URL 凭据/查询串/片段、Cookie/Token/密码等键值、
 * 用户主目录、手机号与邮箱。返回 `''` 表示输入为空。
 */
export function redactDiagnosticText(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0) return ''

  let text = redactCredentialText(raw.replace(URL_QUERY_RE, '$1?[REDACTED]'))
  text = text.replace(
    SENSITIVE_KEY_RE,
    (_match: string, key: string, separator: string) => `${key}${separator}[REDACTED]`
  )
  text = text.replace(WINDOWS_HOME_RE, '%USERPROFILE%')
  text = text.replace(MAC_HOME_RE, '~')
  text = text.replace(LINUX_HOME_RE, '~')
  text = text.replace(EMAIL_RE, '[EMAIL]')
  text = text.replace(PHONE_RE, '[PHONE]')
  return text
}

/**
 * 将任意同步/下载/提醒文本归类为封闭的固定诊断错误码，彻底杜绝课程名、
 * 任务标题、URL 凭据或本机路径等自由文本进入诊断包。
 */
export function classifyDiagnosticCode(raw: string | null | undefined): DiagnosticIssueCode | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()

  if (/已取消|cancel|abort/.test(lower)) return 'cancelled'
  if (/验证码|安全验证|风控|滑块|captcha|waf|verify/.test(lower)) return 'security_verification'
  if (
    /未登录|登录已过期|登录过期|会话已失效|登录状态|unauthorized|http\s*401|expired|not_authenticated|login failed/.test(
      lower
    )
  ) {
    return 'auth_expired'
  }
  if (/http\s*403|\b403\b|forbidden|无权限|拒绝访问/.test(lower)) return 'http_403'
  if (/http\s*404|\b404\b|not found|不存在/.test(lower)) return 'http_404'
  if (/http\s*5\d\d|\b50[0234]\b|server error|服务异常/.test(lower)) return 'http_5xx'
  if (/超时|timeout|timed out|etimedout/.test(lower)) return 'network_timeout'
  if (
    /网络|断开|连接|network|fetch failed|econnreset|econnrefused|enotfound|err_blocked|err_internet|err_connection/.test(
      lower
    )
  ) {
    return 'network_error'
  }
  if (/磁盘|写入|目录|路径|eacces|eperm|enoent|enospc|disk|filesystem|file/.test(lower)) {
    return 'disk_io_error'
  }
  if (/解析|json|结构未识别|parse|html/.test(lower)) return 'parse_error'
  if (/部分|不完整|partial|未获取|缺失/.test(lower)) return 'partial_sync'
  if (/^(成功|已完成|已同步|ok|success)$/.test(lower)) return 'sync_ok'
  return 'other_error'
}

function toCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function normalizeVersion(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  return SAFE_VERSION_RE.test(trimmed) ? trimmed : 'unknown'
}

function normalizePlatform(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return KNOWN_PLATFORMS.has(trimmed) ? trimmed : 'unknown'
}

function normalizeTimestamp(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Date.parse(trimmed)
  if (!Number.isFinite(parsed)) return null
  return new Date(parsed).toISOString()
}

function normalizeWorkspaceMode(value: string): DiagnosticWorkspaceMode {
  switch (value) {
    case 'account':
      return 'account'
    case 'readonly':
      return 'readonly'
    default:
      return 'local'
  }
}

function normalizeAuthState(value: string): ChaoxingAuthState {
  switch (value) {
    case 'logged_out':
      return 'logged_out'
    case 'authenticated':
      return 'authenticated'
    case 'expired':
      return 'expired'
    default:
      return 'unknown'
  }
}

function normalizeTransport(value: string): ChaoxingTransport {
  switch (value) {
    case 'session_fetch':
      return 'session_fetch'
    case 'net_request':
      return 'net_request'
    default:
      return 'none'
  }
}

function normalizeOutcome(value: string | null | undefined): DiagnosticOutcomeCode | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().toLowerCase()
  if (!trimmed) return null
  switch (trimmed) {
    case 'success':
    case 'partial':
    case 'failure':
    case 'cancelled':
    case 'not_configured':
    case 'syncing':
      return trimmed
    default:
      return 'other'
  }
}

function normalizeTheme(value: string): ThemeMode {
  switch (value) {
    case 'light':
      return 'light'
    case 'dark':
      return 'dark'
    default:
      return 'system'
  }
}

function classifyFailureReasons(
  raw: Readonly<Record<string, number>> | undefined
): Record<string, number> {
  const result: Record<string, number> = {}
  if (!raw || typeof raw !== 'object') return result
  for (const key of Object.keys(raw).sort()) {
    const count = toCount(raw[key] ?? 0)
    const code = classifyDiagnosticCode(key) ?? 'other_error'
    result[code] = (result[code] ?? 0) + count
  }
  return result
}

function buildActivitiesHealth(
  section: DiagnosticActivitiesHealthInput | null
): DiagnosticActivitiesHealthSection | null {
  if (!section) return null
  const warningCodes: Record<string, number> = {}
  let warningCount = 0
  if (Array.isArray(section.warnings)) {
    for (const warning of section.warnings) {
      const code = classifyDiagnosticCode(warning)
      if (!code) continue
      warningCount += 1
      warningCodes[code] = (warningCodes[code] ?? 0) + 1
    }
  }
  return {
    totalScannedCourses: toCount(section.totalScannedCourses),
    okCourses: toCount(section.okCourses),
    partialCourses: toCount(section.partialCourses),
    unavailableCourses: toCount(section.unavailableCourses),
    hasIncompleteScans: section.hasIncompleteScans === true,
    latestCheckedAt: normalizeTimestamp(section.latestCheckedAt),
    warningCount,
    warningCodes
  }
}

/** 构建严格白名单 + 固定错误码的脱敏诊断包（不含任何自由文本）。 */
export function buildRedactedDiagnostics(input: DiagnosticBundleInput): DiagnosticBundle {
  return {
    schemaVersion: 1,
    generatedAt: normalizeTimestamp(input.generatedAt) ?? new Date().toISOString(),
    app: {
      version: normalizeVersion(input.app.version),
      platform: normalizePlatform(input.app.platform),
      isPackaged: input.app.isPackaged === true,
      workspaceMode: normalizeWorkspaceMode(input.app.workspaceMode)
    },
    counts: {
      courses: toCount(input.counts.courses),
      tasks: toCount(input.counts.tasks),
      chapters: toCount(input.counts.chapters),
      studyPoints: toCount(input.counts.studyPoints),
      materials: toCount(input.counts.materials),
      materialFolders: toCount(input.counts.materialFolders),
      nestedMaterials: toCount(input.counts.nestedMaterials),
      exams: toCount(input.counts.exams),
      notices: toCount(input.counts.notices),
      notes: toCount(input.counts.notes),
      downloads: toCount(input.counts.downloads),
      activities: toCount(input.counts.activities)
    },
    sync: {
      authState: normalizeAuthState(input.sync.authState),
      transport: normalizeTransport(input.sync.transport),
      cookieDomainCount: toCount(input.sync.cookieDomainCount),
      lastSyncAt: normalizeTimestamp(input.sync.lastSyncAt),
      lastCompleteSyncAt: normalizeTimestamp(input.sync.lastCompleteSyncAt),
      lastOutcome: normalizeOutcome(input.sync.lastOutcome),
      lastOutcomeCode: classifyDiagnosticCode(
        input.sync.lastOutcomeMessage ?? input.sync.lastOutcomeDetail
      ),
      lastErrorCode: classifyDiagnosticCode(input.sync.lastError),
      hasOutcomeDetail: Boolean(input.sync.lastOutcomeDetail?.trim())
    },
    ...(input.unipus
      ? {
          unipus: {
            authState: normalizeAuthState(input.unipus.authState),
            lastOutcome: normalizeOutcome(input.unipus.lastOutcome),
            lastCompleteSyncAt: normalizeTimestamp(input.unipus.lastCompleteSyncAt),
            failedSections: toCount(input.unipus.failedSections),
            autoSyncEnabled: input.unipus.autoSyncEnabled === true
          }
        }
      : {}),
    activitiesHealth: buildActivitiesHealth(input.activitiesHealth),
    downloads: {
      total: toCount(input.downloads.total),
      completed: toCount(input.downloads.completed),
      interrupted: toCount(input.downloads.interrupted),
      cancelled: toCount(input.downloads.cancelled),
      progressing: toCount(input.downloads.progressing),
      failureReasons: classifyFailureReasons(input.downloads.failureReasons)
    },
    reminders: {
      notificationsEnabled: input.reminders.notificationsEnabled === true,
      systemSupported: input.reminders.systemSupported === true,
      systemRegistered: input.reminders.systemRegistered === true,
      needsReregister: input.reminders.needsReregister === true,
      lastCheckAt: normalizeTimestamp(input.reminders.lastCheckAt),
      lastDeliveryAt: normalizeTimestamp(input.reminders.lastDeliveryAt),
      lastErrorCode: classifyDiagnosticCode(input.reminders.lastError)
    },
    settings: {
      theme: normalizeTheme(input.settings.theme),
      autoRefreshMinutes: toCount(input.settings.autoRefreshMinutes),
      uiZoom:
        Number.isFinite(input.settings.uiZoom) && input.settings.uiZoom > 0
          ? Math.round(input.settings.uiZoom * 100) / 100
          : 1,
      closeToTray: input.settings.closeToTray === true,
      launchAtLogin: input.settings.launchAtLogin === true,
      autoCheckUpdates: input.settings.autoCheckUpdates === true,
      trustedSsoDomainCount: toCount(input.settings.trustedSsoDomainCount),
      scheduleAdjustmentCount: toCount(input.settings.scheduleAdjustmentCount)
    }
  }
}

/** 序列化为 2 空格缩进、结尾带 LF 的 JSON 文本。 */
export function serializeRedactedDiagnostics(input: DiagnosticBundleInput): string {
  return `${JSON.stringify(buildRedactedDiagnostics(input), null, 2)}\n`
}
