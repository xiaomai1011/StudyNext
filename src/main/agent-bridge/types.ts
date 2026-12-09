import type {
  AppInfo,
  ChaoxingAuthState,
  ChaoxingSessionStatus,
  SyncOperationState,
  Task,
  UnipusSessionStatus
} from '@shared/types'

export interface AgentBridgeDiscovery {
  version: 1
  pid: number
  port: number
  token: string
  workspaceId: string
  startedAt: string
}

export interface AgentBridgeHealth {
  ok: true
  version: string
  workspaceId: string
  workspaceMode: AppInfo['workspace']['mode']
  readOnly: boolean
  authState: ChaoxingAuthState
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: string | null
  syncInProgress: boolean
  unipus?: AgentBridgeUnipusHealth | undefined
}

export type AgentBridgeUnipusHealth = Pick<
  AgentBridgeHealth,
  'lastSyncAt' | 'lastCompleteSyncAt' | 'lastOutcome' | 'syncInProgress'
> &
  Pick<UnipusSessionStatus, 'authState' | 'accountBound'>

export interface AgentBridgeSyncRequest {
  force?: boolean | undefined
  courseId?: string | undefined
}

export interface AgentBridgeUnipusSyncRequest {
  force?: boolean | undefined
}

export interface AgentBridgeActivitiesRequest {
  courseKey?: string | undefined
}

export interface AgentBridgeTaskDetailRequest {
  probeIfEmpty?: boolean | undefined
}

export interface AgentBridgeDownloadRequest {
  waitTimeoutMs?: number | undefined
}

export interface AgentBridgeSyncResult extends Pick<
  ChaoxingSessionStatus,
  | 'authState'
  | 'message'
  | 'lastSyncAt'
  | 'syncedCourses'
  | 'syncedTasks'
  | 'syncedChapters'
  | 'syncedExams'
  | 'syncedNotices'
  | 'syncedMaterials'
> {
  ok: boolean
  state: SyncOperationState
  needsLogin: boolean
  lastCompleteSyncAt: string | null
}

export interface AgentBridgeUnipusSyncResult extends Pick<
  UnipusSessionStatus,
  | 'authState'
  | 'syncState'
  | 'message'
  | 'lastSyncAt'
  | 'lastCompleteSyncAt'
  | 'syncedCourses'
  | 'syncedTasks'
  | 'syncedChapters'
  | 'syncedExams'
  | 'syncedNotices'
  | 'syncedMaterials'
> {
  ok: boolean
  needsLogin: boolean
}

export interface AgentBridgeTaskSummary extends Pick<
  Task,
  | 'id'
  | 'title'
  | 'dueAt'
  | 'platformStatus'
  | 'platformStatusKind'
  | 'score'
  | 'fullScore'
  | 'teacherFeedback'
  | 'attachments'
> {
  promptSummary: string | null
  submissionClosed: boolean
  warnings?: string[]
}

type DownloadTarget = { materialId: string } | { taskId: string; attachmentIndex: number }

type DownloadFile = { filename: string; fileSize: number }

export type AgentBridgeDownloadResult = DownloadTarget &
  DownloadFile &
  (
    | { status: 'already_local'; savePath: string }
    | {
        status: 'completed' | 'in_progress' | 'failed'
        downloadId: string
        savePath: string | null
        error?: string
      }
  )
