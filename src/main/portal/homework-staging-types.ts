import type { HomeworkPageProbeResult, HomeworkProbedAttachment, Task } from '@shared/types'
import type { StudyNextStore } from '../storage/store'
import type { PortalService, PortalUrlAnchor } from './service'

export const UPLOAD_TOKEN_ATTRIBUTE = 'data-studynext-upload-token'

export interface HomeworkProbeDeps {
  store: Pick<
    StudyNextStore,
    | 'getTask'
    | 'readOnly'
    | 'markHomeworkDraftTimestamps'
    | 'setTaskSubmissionClosed'
    | 'updateTaskPromptSummary'
  >
  portal: Pick<PortalService, 'loadHomeworkPageForStaging' | 'isCurrentPageLogin'>
}

export interface HomeworkStagingDeps extends HomeworkProbeDeps {
  store: StudyNextStore
  portal: PortalService
}

export interface FrameAnchor {
  main: PortalUrlAnchor
  frame: PortalUrlAnchor
}

export interface AttachmentSnapshot {
  /** 去重后的附件身份：有 objectId 时为 `oid:<objectId>`，否则为 `file:<文件名>|<大小>`。 */
  keys: string[]
  objectIds: string[]
  /** 容器真实 DOM 中去重后的附件节点数量（不含从 HTML 文本解析出的副本）。 */
  containerItemCount: number
}

export interface FrameReadinessProbe {
  readyState: string
  subjectiveCount: number
  eduiCount: number
  fileInputCount: number
  questionBlockCount: number
  ueReady: boolean
  hasSubmitOrSave: boolean
}

export interface RawProbedQuestion {
  questionKey: string
  questionIndex: number
  typeLabel: string
  promptHtml: string
  existingContentHtml: string
  existingAttachments: HomeworkProbedAttachment[]
  hasFileUploader: boolean
  fileInputIndex: number | null
}

export interface RawFrameInspection {
  pageUrl: string
  pageTitle: string
  questions: RawProbedQuestion[]
  objectiveQuestionCount: number
  canSaveCloudDraft: boolean
  canSubmit: boolean
}

export interface LoadedHomeworkContext {
  task: Task
  contents: Electron.WebContents
  targetFrame: Electron.WebFrameMain
  anchor: FrameAnchor
  probe: HomeworkPageProbeResult
}

export interface NeedsLoginProbeOutcome {
  needsLogin: true
  pageUrl: string
  pageTitle: string
}

export interface CdpDomNode {
  nodeId: number
  nodeName?: string
  attributes?: string[]
  children?: CdpDomNode[]
  contentDocument?: CdpDomNode
  shadowRoots?: CdpDomNode[]
}

export interface CdpFrameTreeNode {
  frame?: { id?: string; url?: string }
  childFrames?: CdpFrameTreeNode[]
}

export interface FillOutcome {
  filled: boolean
  reason: string | null
}

export interface UploadPreparation {
  ok: boolean
  reason: string | null
  before: AttachmentSnapshot
}

export interface CloudDraftTriggerResult {
  triggered: boolean
  pageHint: string
}

export interface CloudDraftTrackedResult {
  result: CloudDraftTriggerResult
  statusCode: number | null
  observedSaveRequest: boolean
}

export interface UploadedStageFile {
  name: string
  filePath: string
  questionKey: string
}

export interface FailedStageFile {
  name: string
  filePath: string
  reason: string
}

export interface FrameScriptExecutor {
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>
}

export interface CdpDebuggerClient {
  sendCommand(method: string, commandParams?: Record<string, unknown>): Promise<unknown>
}

export interface StageOutcomeState {
  probe: HomeworkPageProbeResult
  filledQuestionCount: number
  uploadedFiles: UploadedStageFile[]
  failedFiles: FailedStageFile[]
  cloudDraftSaved: boolean
  cloudDraftMessage: string | null
  warnings: string[]
}
