import type {
  JwxtAcademicProgressItem,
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
