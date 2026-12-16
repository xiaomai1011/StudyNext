import type {
  JwxtAcademicProgressItem,
  JwxtAdapterKind,
  JwxtCourse,
  JwxtExam,
  JwxtGrade,
  JwxtModuleName,
  JwxtModuleState,
  JwxtNotice,
  JwxtProfile,
  JwxtScheduleAdjustment,
  JwxtStatus
} from './types'

export type JwxtAdapterTier = 'verified' | 'experimental' | 'fallback'

export interface JwxtAdapterDescriptor {
  kind: JwxtAdapterKind
  shortName: string
  displayName: string
  tier: JwxtAdapterTier
  supportsAutoSync: boolean
  summary: string
}

export const JWXT_ADAPTER_CATALOG: Readonly<Record<JwxtAdapterKind, JwxtAdapterDescriptor>> = {
  zfsoft: {
    kind: 'zfsoft',
    shortName: '正方新教务',
    displayName: '正方新教务（自动 6 模块）',
    tier: 'verified',
    supportsAutoSync: true,
    summary: '自动只读同步课表、成绩、考试、培养方案、通知与学籍概览'
  },
  qzdata: {
    kind: 'qzdata',
    shortName: '强智教务',
    displayName: '强智教务（自动读取 · 实验性）',
    tier: 'experimental',
    supportsAutoSync: true,
    summary: '适配标准 /jsxsd 只读页面；若学校魔改结构，可配合「抓取当前页」或导出脱敏骨架反馈'
  },
  kingosoft: {
    kind: 'kingosoft',
    shortName: '青果教务',
    displayName: '青果教务（自动读取 · 实验性）',
    tier: 'experimental',
    supportsAutoSync: true,
    summary: '适配标准 /jwweb 只读报表页；若学校魔改结构，可配合「抓取当前页」或导出脱敏骨架反馈'
  },
  eams: {
    kind: 'eams',
    shortName: '树维 EAMS',
    displayName: '树维 EAMS（自动读取 · 实验性）',
    tier: 'experimental',
    supportsAutoSync: true,
    summary:
      '适配标准 /eams 只读课表与成绩页；若学校魔改结构，可配合「抓取当前页」或导出脱敏骨架反馈'
  },
  generic: {
    kind: 'generic',
    shortName: '通用教务',
    displayName: '通用教务网页（当前页只读抓取）',
    tier: 'fallback',
    supportsAutoSync: false,
    summary: '打开教务页面后点击「抓取当前页」识别表格，或一键导出脱敏 DOM 骨架协助社区适配'
  }
}

export function isJwxtAutoSyncAdapterKind(kind: JwxtAdapterKind | null | undefined): boolean {
  if (!kind) return false
  return JWXT_ADAPTER_CATALOG[kind]?.supportsAutoSync === true
}

export interface JwxtSkeletonFormField {
  tag: 'input' | 'select' | 'textarea'
  type: string
  name: string
  id: string
  optionCount?: number | undefined
  termSample?: readonly string[] | undefined
}

export interface JwxtSkeletonForm {
  id: string
  method: string
  actionPath: string
  actionQueryKeys: readonly string[]
  fields: readonly JwxtSkeletonFormField[]
}

export interface JwxtSkeletonTable {
  id: string
  className: string
  rowCount: number
  colCount: number
  headers: readonly string[]
  sampleRowShapes: readonly (readonly string[])[]
}

export interface JwxtSkeletonOutlineNode {
  selector: string
  children?: readonly JwxtSkeletonOutlineNode[] | undefined
}

export interface JwxtRedactedSkeletonReport {
  schemaVersion: 1
  capturedAt: string
  detectedVendorHint: JwxtAdapterKind
  matchedSignatures: readonly string[]
  pageTitleRedacted: string
  pagePath: string
  queryKeys: readonly string[]
  framePaths: readonly string[]
  forms: readonly JwxtSkeletonForm[]
  tables: readonly JwxtSkeletonTable[]
  navPaths: readonly string[]
  domOutline: readonly JwxtSkeletonOutlineNode[]
  redactionSummary: {
    maskedCells: number
    strippedInputValues: number
    strippedScripts: number
    redactedSecrets: number
  }
  skeletonJson: string
  issueMarkdown: string
}

export interface JwxtSkeletonSaveResult {
  saved: boolean
  filePath: string | null
  bytes: number
}

export type JwxtModuleResult<T> =
  | { state: 'valid'; data: T; message?: string }
  | { state: 'empty' | 'unread' | 'unavailable' | 'error'; message?: string }

export interface JwxtModulePayload {
  schedule?: JwxtModuleResult<{
    courses: readonly JwxtCourse[]
    adjustments?: readonly JwxtScheduleAdjustment[]
  }>
  grades?: JwxtModuleResult<readonly JwxtGrade[]>
  academicProgress?: JwxtModuleResult<readonly JwxtAcademicProgressItem[]>
  exams?: JwxtModuleResult<readonly JwxtExam[]>
  notices?: JwxtModuleResult<readonly JwxtNotice[]>
  profile?: JwxtModuleResult<JwxtProfile>
}

export const JWXT_CAPTURE_KINDS = [
  'auto',
  'schedule',
  'grades',
  'exams',
  'academicProgress'
] as const
export type JwxtCaptureKind = (typeof JWXT_CAPTURE_KINDS)[number]

export interface JwxtPagePreview {
  detectedKind: Exclude<JwxtCaptureKind, 'auto'> | null
  summary: string
  payload: JwxtModulePayload
}

export interface JwxtSyncProgress {
  status: JwxtStatus
  module?: JwxtModuleName
  moduleState?: JwxtModuleState
}

export interface JwxtUntrustedDomain {
  origin: string
  hostname: string
  displayUrl: string
}
