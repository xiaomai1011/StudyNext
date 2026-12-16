import { statSync } from 'node:fs'
import { basename } from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { isPlatformTask } from '@shared/task-state'
import type {
  AppNotice,
  AppSettings,
  BootstrapData,
  ChaoxingLogoutResult,
  ChaoxingSessionStatus,
  CourseActivitiesSnapshot,
  HomeworkDraftLocalFile,
  HomeworkStageRequest,
  HomeworkSubmissionDraftUpsertInput,
  StudyNoteUpsertInput,
  SyncStatus,
  Task,
  TaskUpsertInput
} from '@shared/types'
import {
  homeworkStageRequestSchema,
  homeworkSubmissionDraftUpsertSchema,
  settingsPatchSchema,
  type ParsedStudyNoteUpsert,
  type ParsedTaskUpsert
} from '@shared/validation'
import type { StudyNextStore } from '../storage/store'
import type { NotificationScheduler } from '../notifications/scheduler'
import type { SystemReminderService } from '../notifications/system-reminder'
import type { SyncService } from '../integrations/sync'
import type { PortalService } from '../portal/service'
import type { JwxtSessionService } from '../integrations/jwxt/service'
import type { ExternalConnectorManager } from '../integrations/external/service'
import type { UnipusSessionService } from '../integrations/unipus/service'
import type { ChaoxingSessionService } from '../integrations/chaoxing/service'
import {
  activityCoursesFromCourses,
  type ChaoxingActivityService
} from '../integrations/chaoxing/activities'
import type { AppUpdaterService } from '../lib/app-updater'
import { resolveEffectiveSyncStatus } from '../integrations/sync-status'
import { UserFacingError } from '../lib/errors'
import type { WorkspaceAccount, WorkspaceManager } from '../storage/workspaces'

export interface RegisterIpcOptions {
  store: StudyNextStore
  scheduler: NotificationScheduler
  systemReminder: SystemReminderService | null
  sync: SyncService
  chaoxing: ChaoxingSessionService
  unipus: UnipusSessionService
  jwxt: JwxtSessionService
  connectors?: ExternalConnectorManager
  activities?: ChaoxingActivityService
  workspaces: WorkspaceManager
  portal: PortalService
  getWindow: () => BrowserWindow | null
  appInfo: BootstrapData['appInfo']
  appUpdater: AppUpdaterService
  isInstallingUpdate: () => boolean
  notices: AppNotice[]
  isSwitchingAccount: () => boolean
  requestLogoutToSafeWorkspace: () => Promise<ChaoxingLogoutResult>
  requestRestartForVerifiedAccount: (account: WorkspaceAccount) => void
  persistSessionCookies?: () => Promise<void>
  onSettingsChanged: (settings: AppSettings) => void
  onTestNotification: () => void
  onDemoReset: () => void
  onRendererReady: () => void
}

export type IpcHandleFn = (
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
) => void

export type IpcHandleNoArgsFn = (channel: string, action: () => unknown) => void

export interface IpcDomainContext {
  options: RegisterIpcOptions
  handle: IpcHandleFn
  handleNoArguments: IpcHandleNoArgsFn
  requireVerifiedActiveAccount: (signal?: AbortSignal) => Promise<void>
  persistAuthenticatedSessionCookies: (status: ChaoxingSessionStatus) => Promise<void>
  verifyLiveHomeworkAccount: () => Promise<void>
  effectiveSyncStatus: (currentSession?: ChaoxingSessionStatus) => SyncStatus
  buildActivitiesSnapshot: (courseKey?: string) => CourseActivitiesSnapshot
}

export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const first = result.error.issues[0]
    throw new UserFacingError('VALIDATION', first?.message ?? '输入无效')
  }
  return result.data
}

export function parseOperationId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : undefined
}

export function toTaskUpsertInput(parsed: ParsedTaskUpsert): TaskUpsertInput {
  return {
    title: parsed.title,
    description: parsed.description,
    courseId: parsed.courseId,
    priority: parsed.priority,
    kind: parsed.kind,
    dueAt: parsed.dueAt,
    reminderOffsets: parsed.reminderOffsets,
    ...(parsed.status !== undefined ? { status: parsed.status } : {})
  }
}

export function toStudyNoteUpsertInput(parsed: ParsedStudyNoteUpsert): StudyNoteUpsertInput {
  return {
    courseId: parsed.courseId,
    ...(parsed.chapterId !== undefined ? { chapterId: parsed.chapterId } : {}),
    ...(parsed.taskId !== undefined ? { taskId: parsed.taskId } : {}),
    ...(parsed.examId !== undefined ? { examId: parsed.examId } : {}),
    ...(parsed.materialId !== undefined ? { materialId: parsed.materialId } : {}),
    title: parsed.title,
    content: parsed.content,
    kind: parsed.kind,
    tags: parsed.tags,
    ...(parsed.pinned !== undefined ? { pinned: parsed.pinned } : {}),
    ...(parsed.reviewState !== undefined ? { reviewState: parsed.reviewState } : {})
  }
}

export const homeworkTaskIdSchema = z.string().trim().min(1).max(120)

const HOMEWORK_FILE_UNAUTHORIZED_MESSAGE = '存在未通过文件选择器或拖拽授权的本地路径，已拒绝保存'

function describeHomeworkFile(filePath: string): { sizeBytes: number; exists: boolean } {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return { sizeBytes: 0, exists: false }
    return { sizeBytes: stat.size, exists: true }
  } catch {
    return { sizeBytes: 0, exists: false }
  }
}

/**
 * 将渲染进程提交的附件映射回主进程授权登记表中的规范路径。
 * `fileId` 优先（重启后从 SQLite 恢复的草稿也能命中），否则只接受已在
 * 授权集合中的真实路径；任何伪造路径一律拒绝。
 */
function resolveAuthorizedHomeworkFile(
  store: StudyNextStore,
  file: { id: string; filePath: string; name: string; sizeBytes: number }
): HomeworkDraftLocalFile {
  const byId = store.resolveAuthorizedHomeworkFilePath(file.id)
  const byPath = store.resolveAuthorizedHomeworkPath(file.filePath)
  const canonical = byId ?? byPath
  if (!canonical) {
    throw new UserFacingError('HOMEWORK_FILE_UNAUTHORIZED', HOMEWORK_FILE_UNAUTHORIZED_MESSAGE)
  }
  const canonicalPath = byId ?? store.authorizeHomeworkFile(file.id, canonical)
  const stat = describeHomeworkFile(canonicalPath)
  return {
    id: file.id,
    filePath: canonicalPath,
    name: basename(canonicalPath) || file.name,
    sizeBytes: stat.exists ? stat.sizeBytes : file.sizeBytes,
    exists: stat.exists
  }
}

export function toAuthorizedHomeworkDraftUpsertInput(
  store: StudyNextStore,
  parsed: z.infer<typeof homeworkSubmissionDraftUpsertSchema>
): HomeworkSubmissionDraftUpsertInput {
  return {
    answers: parsed.answers.map((answer) => ({
      questionKey: answer.questionKey,
      questionIndex: answer.questionIndex,
      contentMarkdown: answer.contentMarkdown,
      writeMode: answer.writeMode,
      files: answer.files.map((file) => resolveAuthorizedHomeworkFile(store, file))
    })),
    autoSaveCloudDraft: parsed.autoSaveCloudDraft,
    ...(parsed.sourceNoteId !== undefined ? { sourceNoteId: parsed.sourceNoteId } : {})
  }
}

/** 暂存请求中的附件只允许来自授权登记表（fileId 或已验证的真实路径）。 */
export function resolveAuthorizedStageAnswers(
  store: StudyNextStore,
  answers: z.infer<typeof homeworkStageRequestSchema>['answers']
): HomeworkStageRequest['answers'] {
  return answers.map((answer) => {
    const fileIds: string[] = []
    const filePaths: string[] = []
    for (const fileId of answer.fileIds ?? []) {
      const canonical = store.resolveAuthorizedHomeworkFilePath(fileId)
      if (!canonical) {
        throw new UserFacingError('HOMEWORK_FILE_UNAUTHORIZED', HOMEWORK_FILE_UNAUTHORIZED_MESSAGE)
      }
      fileIds.push(fileId)
      if (!filePaths.includes(canonical)) filePaths.push(canonical)
    }
    for (const rawPath of answer.filePaths ?? []) {
      const canonical = store.resolveAuthorizedHomeworkPath(rawPath)
      if (!canonical) {
        throw new UserFacingError('HOMEWORK_FILE_UNAUTHORIZED', HOMEWORK_FILE_UNAUTHORIZED_MESSAGE)
      }
      if (!filePaths.includes(canonical)) filePaths.push(canonical)
    }
    return {
      questionKey: answer.questionKey,
      contentMarkdown: answer.contentMarkdown,
      writeMode: answer.writeMode,
      fileIds,
      filePaths
    }
  })
}

export function requireTask(store: StudyNextStore, id: string): Task {
  const task = store.getTask(id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

export function rejectPlatformTaskMutation(task: Task, action: string): void {
  if (!isPlatformTask(task)) return
  throw new UserFacingError(
    'TASK_PLATFORM_READ_ONLY',
    `${task.source === 'unipus' ? 'U校园' : '学习通'}任务的${action}由平台同步，不能在本地修改。`
  )
}

export function toSettingsPatch(parsed: z.infer<typeof settingsPatchSchema>): Partial<AppSettings> {
  const patch: Partial<AppSettings> = {}
  if (parsed.theme !== undefined) patch.theme = parsed.theme
  if (parsed.closeToTray !== undefined) patch.closeToTray = parsed.closeToTray
  if (parsed.launchAtLogin !== undefined) patch.launchAtLogin = parsed.launchAtLogin
  if (parsed.autoCheckUpdates !== undefined) patch.autoCheckUpdates = parsed.autoCheckUpdates
  if (parsed.notificationsEnabled !== undefined)
    patch.notificationsEnabled = parsed.notificationsEnabled
  if (parsed.defaultReminderOffsets !== undefined)
    patch.defaultReminderOffsets = parsed.defaultReminderOffsets
  if (parsed.calendarWeekStartsOn !== undefined)
    patch.calendarWeekStartsOn = parsed.calendarWeekStartsOn
  if (parsed.catchUpMissedReminders !== undefined)
    patch.catchUpMissedReminders = parsed.catchUpMissedReminders
  if (parsed.trustedSsoDomains !== undefined) patch.trustedSsoDomains = parsed.trustedSsoDomains
  if (parsed.downloadDirectory !== undefined) patch.downloadDirectory = parsed.downloadDirectory
  if (parsed.autoRefreshMinutes !== undefined) patch.autoRefreshMinutes = parsed.autoRefreshMinutes
  if (parsed.unipusAutoSyncEnabled !== undefined)
    patch.unipusAutoSyncEnabled = parsed.unipusAutoSyncEnabled
  if (parsed.jwxtBaseUrl !== undefined) patch.jwxtBaseUrl = parsed.jwxtBaseUrl
  if (parsed.jwxtLoginEntryUrl !== undefined) patch.jwxtLoginEntryUrl = parsed.jwxtLoginEntryUrl
  if (parsed.jwxtTrustedDomains !== undefined) patch.jwxtTrustedDomains = parsed.jwxtTrustedDomains
  if (parsed.jwxtAllowAgentAcademicRead !== undefined)
    patch.jwxtAllowAgentAcademicRead = parsed.jwxtAllowAgentAcademicRead
  if (parsed.jwxtHideGrades !== undefined) patch.jwxtHideGrades = parsed.jwxtHideGrades
  if (parsed.jwxtAdapterOverride !== undefined)
    patch.jwxtAdapterOverride = parsed.jwxtAdapterOverride
  if (parsed.agentNoteWriteEnabled !== undefined)
    patch.agentNoteWriteEnabled = parsed.agentNoteWriteEnabled
  if (parsed.uiZoom !== undefined) patch.uiZoom = Math.round(parsed.uiZoom * 100) / 100
  if (parsed.scheduleAdjustments !== undefined) {
    patch.scheduleAdjustments = parsed.scheduleAdjustments.map((item) => ({
      id: item.id,
      date: item.date,
      kind: item.kind,
      label: item.label,
      ...(item.sourceWeekday !== undefined ? { sourceWeekday: item.sourceWeekday } : {}),
      ...(item.sourceWeek !== undefined ? { sourceWeek: item.sourceWeek } : {})
    }))
  }
  return patch
}

/** 重启后由持久化的学习通会话状态补齐内存中的同步状态。 */
export function buildEffectiveSyncStatus(
  sync: SyncService,
  chaoxing: ChaoxingSessionService,
  currentSession?: ChaoxingSessionStatus
): SyncStatus {
  const sessionStatus = currentSession ?? chaoxing.getStatus()
  const operationState =
    sessionStatus.lastRunCached === true
      ? 'cached'
      : (sessionStatus.lastOperationState ??
        (sessionStatus.lastOutcome === 'too_late'
          ? 'too_late'
          : sessionStatus.lastOutcome === 'cancelled'
            ? 'cancelled'
            : (sessionStatus.lastOutcome ??
              (sync.getStatus().state === 'syncing' ? 'busy' : null))))

  if (currentSession) {
    // 同步操作响应必须只由本次操作的持久化回执构造。Portal 恢复期间可能
    // 发生快照导入、会话清理或新的同步；这些后续状态不得污染原调用结果。
    const state: SyncStatus['state'] =
      operationState === 'success' || operationState === 'cached' || operationState === 'too_late'
        ? 'success'
        : operationState === 'partial'
          ? 'partial'
          : operationState === 'failure'
            ? 'failure'
            : operationState === 'not_configured'
              ? 'not_configured'
              : operationState === 'busy'
                ? 'syncing'
                : currentSession.authState === 'authenticated'
                  ? 'failure'
                  : 'not_configured'
    return {
      state,
      message: currentSession.message,
      source: 'chaoxing',
      lastAttemptAt: currentSession.lastOutcomeAt ?? currentSession.lastAttemptAt,
      lastSuccessAt:
        currentSession.lastCompleteSyncAt ??
        (currentSession.lastOutcome === 'success' && currentSession.lastRunCommitted === true
          ? currentSession.lastSyncAt
          : null),
      detail: currentSession.detail ?? currentSession.lastOutcomeDetail ?? null,
      snapshot: null,
      cached: operationState === 'cached',
      operationId: currentSession.lastOperationId ?? null,
      operationKind: currentSession.lastOperationKind ?? null,
      operationState,
      stage: currentSession.lastRunStage ?? null,
      committed: currentSession.lastRunCommitted ?? null
    }
  }

  const status = resolveEffectiveSyncStatus(sync.getStatus(), sessionStatus)
  return {
    ...status,
    operationId: sessionStatus.lastOperationId ?? null,
    operationKind: sessionStatus.lastOperationKind ?? null,
    operationState,
    stage: sessionStatus.lastRunStage ?? null,
    committed: sessionStatus.lastRunCommitted ?? null,
    ...(sessionStatus.lastRunCached === true
      ? {
          cached: true,
          message: sessionStatus.message,
          detail: sessionStatus.detail ?? status.detail
        }
      : operationState === 'cancelled' || operationState === 'too_late'
        ? {
            message: sessionStatus.message,
            detail: sessionStatus.detail ?? status.detail
          }
        : {})
  }
}

export function createActivitiesSnapshot(
  store: StudyNextStore,
  activities: ChaoxingActivityService | undefined,
  courseKey?: string
): CourseActivitiesSnapshot {
  const trackedCourses = activityCoursesFromCourses(store.listCourses())
  const trackedKeys = courseKey ? [courseKey] : trackedCourses.map((item) => item.courseKey)
  if (!activities) {
    return {
      activities: [],
      scans: [],
      health: {
        totalScannedCourses: 0,
        okCourses: 0,
        partialCourses: 0,
        unavailableCourses: 0,
        hasIncompleteScans: false,
        latestCheckedAt: null,
        incompleteCourseKeys: [],
        warnings: []
      },
      ignoredCourseKeys: [],
      checkedAt: null
    }
  }
  const list = activities.getActivities(courseKey ? { courseKey } : {})
  const scans = activities.listScans()
  const health = activities.getScanHealth(trackedKeys)
  return {
    activities: list,
    scans: courseKey ? scans.filter((scan) => scan.courseKey === courseKey) : scans,
    health,
    ignoredCourseKeys: activities.getIgnoredCourseKeys(),
    checkedAt: health.latestCheckedAt
  }
}
