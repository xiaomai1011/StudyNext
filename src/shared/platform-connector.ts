import { JWXT_PORTAL_PARTITION, PORTAL_PARTITION, UNIPUS_PORTAL_PARTITION } from './constants'
import type { JwxtRedactedSkeletonReport } from './jwxt-contract'
import type { DataSource } from './types'

/** 全量平台连接器标识；新平台接入时只扩展此联合类型与 manifest。 */
export type PlatformConnectorId =
  | 'chaoxing'
  | 'unipus'
  | 'jwxt'
  | 'yuketang'
  | 'canvas'
  | 'mooc'
  | 'zhihuishu'
  | 'ics_subscription'

/** 当前已落地的平台连接器标识。 */
export type ActivePlatformConnectorId = 'chaoxing' | 'unipus' | 'jwxt'

export type PlatformCategory = 'lms' | 'academic' | 'calendar'

export type PlatformAuthMode = 'web_sso' | 'qr_scan' | 'campus_url' | 'api_token'

export type PlatformMaturityTier = 'verified' | 'experimental' | 'fallback' | 'planned'

export interface PlatformCapabilityFlags {
  courses: boolean
  chapters: boolean
  tasks: boolean
  exams: boolean
  schedule: boolean
  grades: boolean
  notices: boolean
  materials: boolean
  activities: boolean
  autoSync: boolean
  redactedSkeleton: boolean
}

export interface PlatformManifest {
  id: PlatformConnectorId
  label: string
  category: PlatformCategory
  authMode: PlatformAuthMode
  authModes: readonly PlatformAuthMode[]
  maturity: PlatformMaturityTier
  /** Electron 持久分区；未接入的平台为 null。 */
  partition: string | null
  capabilities: PlatformCapabilityFlags
  summary: string
}

/** 登录态探测/自动关窗状态机的统一阶段。 */
export type LoginWatchPhase =
  | 'idle'
  | 'opening'
  | 'awaiting_auth'
  | 'probing'
  | 'settling'
  | 'closing'
  | 'syncing'
  | 'ready'
  | 'error'

export interface LoginSessionProbeResult {
  phase: LoginWatchPhase
  authenticated: boolean
  loginPageDetected?: boolean
  loginRequired?: boolean
  url?: string | null
  message?: string
}

export const BUILT_IN_PLATFORM_MANIFESTS: Readonly<
  Record<ActivePlatformConnectorId, PlatformManifest>
> = {
  chaoxing: {
    id: 'chaoxing',
    label: '学习通',
    category: 'lms',
    authMode: 'web_sso',
    authModes: ['web_sso', 'qr_scan'],
    maturity: 'verified',
    partition: PORTAL_PARTITION,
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
    },
    summary: '主学习平台：课程、章节、作业、考试、通知、资料、活动与课表只读同步'
  },
  unipus: {
    id: 'unipus',
    label: 'U校园',
    category: 'lms',
    authMode: 'web_sso',
    authModes: ['web_sso'],
    maturity: 'verified',
    partition: UNIPUS_PORTAL_PARTITION,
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
    },
    summary: '第三方学习平台：教材课程、章节进度、作业考试、通知、成绩与资料只读同步'
  },
  jwxt: {
    id: 'jwxt',
    label: '教务系统',
    category: 'academic',
    authMode: 'campus_url',
    authModes: ['campus_url'],
    maturity: 'experimental',
    partition: JWXT_PORTAL_PARTITION,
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
    },
    summary: '多校教务家族：正方/强智/青果/树维只读自动同步与通用抓页、脱敏骨架兜底'
  }
}

export function listActivePlatformManifests(): PlatformManifest[] {
  return [
    BUILT_IN_PLATFORM_MANIFESTS.chaoxing,
    BUILT_IN_PLATFORM_MANIFESTS.unipus,
    BUILT_IN_PLATFORM_MANIFESTS.jwxt
  ]
}

/** 扩展平台连接器标识：雨课堂 / Canvas LMS / 中国大学 MOOC / 智慧树 / 在线 .ics 订阅源。 */
export type ExternalConnectorId = 'yuketang' | 'canvas' | 'mooc' | 'zhihuishu' | 'ics_subscription'

export const EXTERNAL_CONNECTOR_IDS = [
  'yuketang',
  'canvas',
  'mooc',
  'zhihuishu',
  'ics_subscription'
] as const satisfies readonly ExternalConnectorId[]

export type ExternalConnectorAuthState =
  | 'unconfigured'
  | 'logged_out'
  | 'authenticated'
  | 'expired'
  | 'unknown'

export type ExternalConnectorSyncState = 'idle' | 'syncing' | 'success' | 'partial' | 'failure'

export type YuketangPresetId = 'changjiang' | 'hetang' | 'standard' | 'custom'

export interface YuketangPreset {
  id: YuketangPresetId
  label: string
  baseUrl: string
}

/** 雨课堂部署形态：长江 / 荷塘（专业版）/ 标准版 / 校内私有域。 */
export const YUKETANG_PRESETS: Readonly<Record<YuketangPresetId, YuketangPreset>> = {
  changjiang: {
    id: 'changjiang',
    label: '长江雨课堂',
    baseUrl: 'https://changjiang.yuketang.cn'
  },
  hetang: { id: 'hetang', label: '荷塘雨课堂（专业版）', baseUrl: 'https://pro.yuketang.cn' },
  standard: { id: 'standard', label: '雨课堂标准版', baseUrl: 'https://www.yuketang.cn' },
  custom: { id: 'custom', label: '校内私有域（自定义）', baseUrl: '' }
}

/** 扩展平台共享能力基线：只读、支持自动同步与脱敏骨架，无章节/课表/成绩/活动。 */
const EXTERNAL_BASE_CAPABILITIES: PlatformCapabilityFlags = {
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

export const EXTERNAL_CONNECTOR_MANIFESTS: Readonly<Record<ExternalConnectorId, PlatformManifest>> =
  {
    yuketang: {
      id: 'yuketang',
      label: '雨课堂',
      category: 'lms',
      authMode: 'qr_scan',
      authModes: ['qr_scan', 'web_sso'],
      maturity: 'experimental',
      partition: 'persist:studynext-yuketang',
      capabilities: { ...EXTERNAL_BASE_CAPABILITIES, materials: true },
      summary:
        '雨课堂（长江 / 荷塘专业版 / 标准版 / 校内私有域）：课程、作业、考试、通知与课件只读同步'
    },
    canvas: {
      id: 'canvas',
      label: 'Canvas LMS',
      category: 'lms',
      authMode: 'api_token',
      authModes: ['api_token', 'web_sso'],
      maturity: 'verified',
      partition: 'persist:studynext-canvas',
      capabilities: { ...EXTERNAL_BASE_CAPABILITIES },
      summary: 'Canvas LMS 官方 REST API v1：课程、作业、测验与公告只读同步'
    },
    mooc: {
      id: 'mooc',
      label: '中国大学MOOC',
      category: 'lms',
      authMode: 'web_sso',
      authModes: ['web_sso', 'qr_scan'],
      maturity: 'experimental',
      partition: 'persist:studynext-mooc',
      capabilities: { ...EXTERNAL_BASE_CAPABILITIES },
      summary: '中国大学 MOOC（爱课程）：课程、作业、考试与公告只读同步'
    },
    zhihuishu: {
      id: 'zhihuishu',
      label: '智慧树',
      category: 'lms',
      authMode: 'web_sso',
      authModes: ['web_sso'],
      maturity: 'experimental',
      partition: 'persist:studynext-zhihuishu',
      capabilities: { ...EXTERNAL_BASE_CAPABILITIES },
      summary: '智慧树 / 知道：低频只读同步课程、作业、考试与通知'
    },
    ics_subscription: {
      id: 'ics_subscription',
      label: '日历订阅',
      category: 'calendar',
      authMode: 'campus_url',
      authModes: ['campus_url'],
      maturity: 'verified',
      partition: null,
      capabilities: { ...EXTERNAL_BASE_CAPABILITIES, notices: false, redactedSkeleton: false },
      summary: '在线 .ics 日历订阅（Moodle / Blackboard / 校历）：托管只读订阅，不保存令牌与 Cookie'
    }
  }

export function listExternalConnectorManifests(): PlatformManifest[] {
  return EXTERNAL_CONNECTOR_IDS.map((id) => EXTERNAL_CONNECTOR_MANIFESTS[id])
}

export function isExternalConnectorId(value: unknown): value is ExternalConnectorId {
  return typeof value === 'string' && (EXTERNAL_CONNECTOR_IDS as readonly string[]).includes(value)
}

export interface ExternalConnectorConfigInput {
  baseUrl?: string
  presetId?: string
  apiToken?: string
  clearToken?: boolean
  autoSyncEnabled?: boolean
  label?: string
}

export interface ExternalConnectorSnapshot {
  id: ExternalConnectorId
  manifest: PlatformManifest
  configured: boolean
  baseUrl: string
  presetId: string
  label: string
  hasApiToken: boolean
  authState: ExternalConnectorAuthState
  syncState: ExternalConnectorSyncState
  accountLabel: string | null
  message: string
  warnings: string[]
  checkedAt: string | null
  lastSyncAt: string | null
  syncedCourses: number
  syncedTasks: number
  syncedExams: number
  syncedNotices: number
  syncedMaterials: number
  autoSyncEnabled: boolean
}

export interface ExternalConnectorProgressEvent {
  id: ExternalConnectorId
  message: string
  current: number
  total: number
  status?: ExternalConnectorSnapshot
}

export interface ExternalConnectorsApi {
  list: () => Promise<ExternalConnectorSnapshot[]>
  configure: (
    id: ExternalConnectorId,
    input: ExternalConnectorConfigInput
  ) => Promise<ExternalConnectorSnapshot>
  openLogin: (id: ExternalConnectorId) => Promise<void>
  closeLogin: (id: ExternalConnectorId) => Promise<void>
  check: (id: ExternalConnectorId) => Promise<ExternalConnectorSnapshot>
  sync: (id: ExternalConnectorId) => Promise<ExternalConnectorSnapshot>
  cancel: (id: ExternalConnectorId) => Promise<ExternalConnectorSnapshot>
  logout: (
    id: ExternalConnectorId,
    options?: { clearLocalData?: boolean }
  ) => Promise<ExternalConnectorSnapshot>
  exportSkeleton: (id: ExternalConnectorId) => Promise<JwxtRedactedSkeletonReport>
  onProgress: (callback: (event: ExternalConnectorProgressEvent) => void) => () => void
  onUpdated: (callback: (snapshots: ExternalConnectorSnapshot[]) => void) => () => void
}

/** 全量 11 种数据来源的对外展示名称；扩展平台绝不复用「学习通」文案。 */
export const DATA_SOURCE_LABELS: Readonly<Record<DataSource, string>> = {
  demo: '演示数据',
  manual: '本地任务',
  import: '导入数据',
  chaoxing: '学习通',
  unipus: 'U校园',
  jwxt: '教务系统',
  yuketang: '雨课堂',
  canvas: 'Canvas LMS',
  mooc: '中国大学MOOC',
  zhihuishu: '智慧树',
  ics_subscription: '日历订阅'
}

export function dataSourceLabel(source: DataSource | null | undefined): string {
  return source ? DATA_SOURCE_LABELS[source] : '本地数据'
}
