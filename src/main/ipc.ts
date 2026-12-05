import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, dialog, ipcMain, Notification, shell } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { MAX_PERSONAL_BACKUP_BYTES } from '@shared/backup'
import { serializeRedactedDiagnostics } from '@shared/diagnostics'
import { MAX_HOMEWORK_ATTACHMENT_BYTES } from '@shared/homework-submission'
import { exportCoursesScheduleToIcs, sanitizeIcsFilename } from '@shared/ics-export'
import { sanitizeExportFilename } from '@shared/notes'
import type {
  AppNotice,
  AppSettings,
  AppUpdateCheckResult,
  BatchMaterialDownloadResult,
  BootstrapData,
  ChaoxingSessionStatus,
  ChaoxingWebLoginResult,
  CourseActivitiesSnapshot,
  DiagnosticExportResult,
  HomeworkDraftLocalFile,
  HomeworkStageRequest,
  HomeworkSubmissionDraftUpsertInput,
  MaterialPdfBytesResult,
  OfficialEntryInput,
  PersonalBackupExportResult,
  PersonalBackupImportResult,
  ScheduleIcsExportResult,
  StudyNoteExportResult,
  StudyNoteUpsertInput,
  SyncStatus,
  Task,
  TaskUpsertInput
} from '@shared/types'
import {
  activityCourseKeySchema,
  activityIgnoreSchema,
  ananasObjectIdSchema,
  batchMaterialDownloadSchema,
  entryInputSchema,
  homeworkDroppedFilePathsSchema,
  homeworkStageRequestSchema,
  homeworkSubmissionDraftUpsertSchema,
  importPayloadSchema,
  scheduleIcsExportSchema,
  settingsPatchSchema,
  studyNoteExportSchema,
  studyNoteIdSchema,
  studyNoteUpsertSchema,
  studyPointStatusSchema,
  taskUpsertSchema,
  type ParsedStudyNoteUpsert,
  type ParsedTaskUpsert
} from '@shared/validation'
import type { StudyNextStore } from './storage/store'
import type { NotificationScheduler } from './notifications/scheduler'
import {
  resolveSystemNotificationSettingsUri,
  type SystemReminderService
} from './notifications/system-reminder'
import { findNextReminderAt } from './notifications/scheduler'
import { earliestIso } from './notifications/retry-policy'
import type { SyncService } from './integrations/sync'
import type { PortalService } from './portal/service'
import { probeHomeworkPage, stageHomeworkToPortal } from './portal/homework-staging'
import type { ChaoxingSessionService } from './integrations/chaoxing/service'
import type { ChaoxingCredentialStore } from './integrations/chaoxing/credentials'
import {
  activityCoursesFromCourses,
  type ChaoxingActivityService
} from './integrations/chaoxing/activities'
import { importTasksFromFile } from './integrations/import'
import { importStudySnapshot } from './integrations/snapshot'
import { isAllowedPortalUrl } from './portal/security'
import { planBatchMaterialDownload, runBatchMaterialDownloads } from './materials/batch-download'
import { resolveMaterialDownloadSource } from './materials/download-source'
import { fetchVerifiedPdfBytes, readLocalVerifiedPdfBytes } from './materials/pdf-preview'
import { checkForGithubUpdate } from './lib/update-check'
import { resolveEffectiveSyncStatus } from './integrations/sync-status'
import { errorMessage, UserFacingError } from './lib/errors'
import {
  sessionAccountIdForPlatformUid,
  type WorkspaceAccount,
  type WorkspaceManager
} from './storage/workspaces'

/**
 * Mutating IPC channels are blocked when the application is opened against a
 * read-only historical workspace. Reads and navigation remain available.
 */
const READ_ONLY_BLOCKED_CHANNELS = new Set<string>([
  IPC.tasksCreate,
  IPC.tasksUpdate,
  IPC.tasksRemove,
  IPC.tasksSetCompleted,
  IPC.tasksSetArchived,
  IPC.tasksRefreshDetail,
  IPC.tasksDownloadAttachment,
  IPC.coursesSetFavorite,
  IPC.studySetPointCompleted,
  IPC.notesCreate,
  IPC.notesUpdate,
  IPC.notesRemove,
  IPC.settingsUpdate,
  IPC.demoReset,
  IPC.importsCsvIcs,
  IPC.importsSnapshot,
  IPC.syncRun,
  IPC.chaoxingSync,
  IPC.chaoxingRetryCourse,
  IPC.portalClearNavigationLog,
  IPC.portalDownload,
  IPC.portalCancelDownload,
  IPC.portalRetryDownload,
  IPC.portalRetryFailedDownloads,
  IPC.portalDeleteDownload,
  IPC.portalClearDownloads,
  IPC.portalChooseDownloadDirectory,
  IPC.homeworkDraftSave,
  IPC.homeworkDraftClear,
  IPC.homeworkStageToPortal,
  IPC.materialsDownload,
  IPC.materialsDownloadBatch,
  IPC.backupImport,
  IPC.notificationsRepairSystemTask,
  IPC.activitiesRefresh,
  IPC.activitiesSetCourseIgnored,
  IPC.entriesCreate,
  IPC.entriesUpdateEnabled,
  IPC.entriesRemove
])

interface RegisterIpcOptions {
  store: StudyNextStore
  scheduler: NotificationScheduler
  systemReminder: SystemReminderService | null
  sync: SyncService
  chaoxing: ChaoxingSessionService
  activities?: ChaoxingActivityService
  credentials: ChaoxingCredentialStore
  workspaces: WorkspaceManager
  portal: PortalService
  getWindow: () => BrowserWindow | null
  appInfo: BootstrapData['appInfo']
  notices: AppNotice[]
  isSwitchingAccount: () => boolean
  requestAccountSwitch: (
    accountId: string
  ) => Promise<import('@shared/types').ChaoxingCredentialStatus>
  requestRestartToSafeWorkspace: () => Promise<import('@shared/types').ChaoxingCredentialStatus>
  requestRestartForAccount: (
    accountId: string
  ) => Promise<import('@shared/types').ChaoxingCredentialStatus>
  requestRestartForVerifiedAccount: (account: WorkspaceAccount) => Promise<void>
  persistSessionCookies?: () => Promise<void>
  onSettingsChanged: (settings: AppSettings) => void
  onTestNotification: () => void
  onDemoReset: () => void
  onRendererReady: () => void
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const first = result.error.issues[0]
    throw new UserFacingError('VALIDATION', first?.message ?? '输入无效')
  }
  return result.data
}

function parseOperationId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : undefined
}

function toTaskUpsertInput(parsed: ParsedTaskUpsert): TaskUpsertInput {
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

function toStudyNoteUpsertInput(parsed: ParsedStudyNoteUpsert): StudyNoteUpsertInput {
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

const homeworkTaskIdSchema = z.string().trim().min(1).max(120)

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

function toAuthorizedHomeworkDraftUpsertInput(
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
function resolveAuthorizedStageAnswers(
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

function requireTask(store: StudyNextStore, id: string): Task {
  const task = store.getTask(id)
  if (!task) throw new UserFacingError('TASK_NOT_FOUND', '任务不存在')
  return task
}

function rejectPlatformTaskMutation(task: Task, action: string): void {
  if (task.source !== 'chaoxing') return
  throw new UserFacingError(
    'TASK_PLATFORM_READ_ONLY',
    `学习通任务的${action}由平台同步，不能在本地修改。`
  )
}

function toSettingsPatch(parsed: z.infer<typeof settingsPatchSchema>): Partial<AppSettings> {
  const patch: Partial<AppSettings> = {}
  if (parsed.theme !== undefined) patch.theme = parsed.theme
  if (parsed.closeToTray !== undefined) patch.closeToTray = parsed.closeToTray
  if (parsed.launchAtLogin !== undefined) patch.launchAtLogin = parsed.launchAtLogin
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

export function registerIpc(options: RegisterIpcOptions): void {
  const {
    store,
    scheduler,
    systemReminder,
    sync,
    chaoxing,
    activities,
    credentials,
    workspaces,
    portal,
    getWindow,
    appInfo,
    notices,
    isSwitchingAccount,
    requestAccountSwitch,
    requestRestartToSafeWorkspace,
    requestRestartForAccount,
    requestRestartForVerifiedAccount,
    persistSessionCookies,
    onSettingsChanged,
    onTestNotification,
    onDemoReset
  } = options

  const handle = (
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ): void => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      const window = getWindow()
      if (!window || window.isDestroyed() || event.sender.id !== window.webContents.id) {
        throw new Error('请求来源无效')
      }
      if (isSwitchingAccount() && channel !== IPC.chaoxingCredentialsStatus) {
        throw new UserFacingError('ACCOUNT_SWITCHING', '正在切换学习通账号，应用即将重启，请稍候')
      }
      if (store.readOnly && READ_ONLY_BLOCKED_CHANNELS.has(channel)) {
        throw new UserFacingError(
          'WORKSPACE_READ_ONLY',
          '当前打开的是只读历史工作区，不能修改任务、设置、下载或提醒；请登录账号进入独立工作区。'
        )
      }
      try {
        return await handler(event, ...args)
      } catch (error) {
        if (!(error instanceof UserFacingError)) {
          const code =
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof (error as { code?: unknown }).code === 'string'
              ? (error as { code: string }).code
              : error instanceof Error
                ? error.name
                : 'UNKNOWN_ERROR'
          console.error(`[ipc:${channel}] failed (${code})`)
        }
        throw new Error(errorMessage(error))
      }
    })
  }

  const requireVerifiedActiveAccount = async (
    signal?: AbortSignal,
    allowLocalHomework = false
  ): Promise<void> => {
    const credentialStatus = await credentials.status()
    const activeCred = credentialStatus.accounts.find(
      (item) => item.id === credentialStatus.activeAccountId
    )
    const activeWorkspace = workspaces.getActive?.() ?? null
    const verifiedWorkspace =
      activeWorkspace?.status === 'active' &&
      activeWorkspace.platformUid?.trim() &&
      activeWorkspace.accountId?.trim() &&
      activeWorkspace.accountId !== 'local' &&
      activeWorkspace.accountId !== 'legacy-readonly'
        ? activeWorkspace
        : null
    if (
      allowLocalHomework &&
      !credentialStatus.activeAccountId &&
      !verifiedWorkspace &&
      (!store.accountId || store.accountId === 'local')
    ) {
      return
    }

    const mismatch = (): UserFacingError =>
      new UserFacingError(
        'CHAOXING_WORKSPACE_MISMATCH',
        '当前数据库不属于该学习通账号，已停止操作。请重启应用以载入账号工作区。'
      )
    let expectedAccount: Pick<WorkspaceAccount, 'id' | 'platformUid'>
    if (
      verifiedWorkspace &&
      store.workspaceId === verifiedWorkspace.id &&
      store.accountId === verifiedWorkspace.accountId
    ) {
      if (activeCred?.platformUid && activeCred.platformUid !== verifiedWorkspace.platformUid) {
        throw mismatch()
      }
      expectedAccount = {
        id: verifiedWorkspace.accountId,
        platformUid: verifiedWorkspace.platformUid
      }
    } else if (activeCred?.platformUid) {
      if (store.accountId !== activeCred.id || verifiedWorkspace) throw mismatch()
      expectedAccount = { id: activeCred.id, platformUid: activeCred.platformUid }
    } else {
      throw new UserFacingError(
        'CHAOXING_IDENTITY_UNVERIFIED',
        activeCred
          ? '当前学习通账号尚未完成身份校验，请重新登录。'
          : '当前尚未绑定学习通账号工作区，请先登录学习通。'
      )
    }
    if (store.readOnly || store.accountId === 'local' || store.accountId === 'legacy-readonly') {
      throw mismatch()
    }
    const { status, liveUid } = chaoxing.checkLiveIdentity
      ? await chaoxing.checkLiveIdentity(signal)
      : await chaoxing.check(signal).then((status) => ({ status, liveUid: status.studentId }))
    if (status.authState !== 'authenticated') {
      throw new UserFacingError('CHAOXING_NOT_AUTHENTICATED', status.message)
    }
    if (liveUid !== expectedAccount.platformUid) {
      throw new UserFacingError(
        'CHAOXING_IDENTITY_MISMATCH',
        '当前学习通登录身份与目标账号不一致，已停止操作。'
      )
    }
  }

  const verifyLiveHomeworkAccount = (): Promise<void> =>
    requireVerifiedActiveAccount(undefined, true)

  const persistAuthenticatedSessionCookies = async (
    status: ChaoxingSessionStatus
  ): Promise<void> => {
    if (
      !persistSessionCookies ||
      status.authState !== 'authenticated' ||
      status.userDisconnected ||
      isSwitchingAccount() ||
      chaoxing.getStatus().userDisconnected
    ) {
      return
    }
    try {
      await persistSessionCookies()
    } catch {
      // A storage failure does not invalidate the current live session.
    }
  }

  /** 重启后由持久化的学习通会话状态补齐内存中的同步状态。 */
  const effectiveSyncStatus = (currentSession?: ChaoxingSessionStatus): SyncStatus => {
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

  handle(IPC.bootstrap, () => {
    const bootstrap: BootstrapData = {
      courses: store.listCourses(),
      chapters: store.listChapters(),
      studyPoints: store.listStudyPoints(),
      tasks: store.listTasks(),
      exams: store.listExams(),
      materials: store.listMaterials(),
      studyNotes: store.listStudyNotes(),
      settings: store.getSettings(),
      notices: (() => {
        const providerNotices = store.listNotices()
        if (providerNotices.length > 0) return providerNotices
        return store.hasDemoData() ? notices : []
      })(),
      syncStatus: effectiveSyncStatus(),
      chaoxing: chaoxing.getStatus(),
      officialEntries: store.listOfficialEntries(),
      appInfo,
      reminderRuntime: {
        mode: systemReminder?.getStatus().supported ? 'system_task' : 'process_running',
        note: systemReminder?.getStatus().supported
          ? '应用运行时由进程内调度器提醒；完全退出后由 Windows 任务计划程序启动无界面检查。'
          : '提醒仅在 StudyNext 运行期间调度；完全退出应用后定时器停止，不会在退出后发送通知。重新启动时会检查并补发最近 10 分钟内错过的提醒。',
        systemNotificationsSupported: Notification.isSupported(),
        startupCatchUpCount: scheduler.getStartupCatchUpCount(),
        nextReminderAt: scheduler.getNextReminderAt(),
        system: systemReminder?.getStatus() ?? {
          supported: false,
          taskName: null,
          registered: false,
          executablePath: null,
          nextRunAt: null,
          lastCheckAt: null,
          lastDeliveryAt: null,
          lastError: null,
          lastDeliveryError: null,
          lastScheduleError: null,
          needsReregister: false
        }
      }
    }
    return bootstrap
  })

  handle(IPC.notificationsSystemStatus, async () => {
    if (!systemReminder) return null
    return systemReminder.refreshStatus()
  })

  handle(IPC.notificationsRepairSystemTask, async () => {
    if (!systemReminder) {
      throw new UserFacingError('SYSTEM_REMINDER_UNSUPPORTED', '当前环境不支持 Windows 系统级提醒')
    }
    const settings = store.getSettings()
    const status = await systemReminder.repair({
      enabled: settings.notificationsEnabled,
      nextRunAt: settings.notificationsEnabled
        ? earliestIso([findNextReminderAt(store.listTasks()), store.nextDeliveryRetryAt()])
        : null
    })
    scheduler.refresh()
    return status
  })

  handle(IPC.notificationsOpenSystemSettings, async () => {
    const uri = resolveSystemNotificationSettingsUri()
    if (!uri) return false
    await shell.openExternal(uri)
    return true
  })

  handle(IPC.scheduleExportIcs, async (_event, rawOptions): Promise<ScheduleIcsExportResult> => {
    const parsed = parseInput(scheduleIcsExportSchema, rawOptions)
    const adjustments = store.getSettings().scheduleAdjustments
    const exported = exportCoursesScheduleToIcs(store.listCourses(), {
      ...(parsed?.courseId !== undefined ? { courseId: parsed.courseId } : {}),
      ...(parsed?.reminderMinutes !== undefined ? { reminderMinutes: parsed.reminderMinutes } : {}),
      ...(adjustments && adjustments.length > 0 ? { adjustments } : {})
    })
    if (exported.eventCount === 0) {
      return {
        saved: false,
        filePath: null,
        eventCount: 0,
        courseCount: exported.courseCount,
        skippedCourses: exported.skippedCourses
      }
    }
    const window = getWindow()
    const baseName = sanitizeIcsFilename(exported.suggestedFilename.replace(/\.ics$/i, ''))
    const defaultPath = join(app.getPath('documents'), `${baseName}.ics`)
    const dialogOptions: Electron.SaveDialogOptions = {
      title: '导出课表日历（.ics）',
      defaultPath,
      filters: [{ name: 'iCalendar 日历文件', extensions: ['ics'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) {
      return {
        saved: false,
        filePath: null,
        eventCount: exported.eventCount,
        courseCount: exported.courseCount,
        skippedCourses: exported.skippedCourses
      }
    }
    writeFileSync(result.filePath, exported.content, 'utf8')
    return {
      saved: true,
      filePath: result.filePath,
      eventCount: exported.eventCount,
      courseCount: exported.courseCount,
      skippedCourses: exported.skippedCourses
    }
  })

  const buildActivitiesSnapshot = (courseKey?: string): CourseActivitiesSnapshot => {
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

  handle(IPC.activitiesList, (_event, rawCourseKey?: unknown) => {
    const courseKey =
      rawCourseKey === undefined || rawCourseKey === null || rawCourseKey === ''
        ? undefined
        : parseInput(activityCourseKeySchema, rawCourseKey)
    return buildActivitiesSnapshot(courseKey)
  })

  handle(IPC.activitiesRefresh, async (_event, rawCourseKey?: unknown) => {
    if (!activities) return buildActivitiesSnapshot()
    const courseKey =
      rawCourseKey === undefined || rawCourseKey === null || rawCourseKey === ''
        ? undefined
        : parseInput(activityCourseKeySchema, rawCourseKey)
    const trackedCourses = activityCoursesFromCourses(store.listCourses())
    if (courseKey) {
      const target = trackedCourses.find((item) => item.courseKey === courseKey)
      if (!target) {
        throw new UserFacingError('ACTIVITY_COURSE_NOT_FOUND', '未找到对应的学习通课程')
      }
      await activities.refreshCourse(target)
      return buildActivitiesSnapshot(courseKey)
    }
    if (trackedCourses.length > 0) {
      await activities.refreshAll(trackedCourses, { skipIgnored: true })
    }
    return buildActivitiesSnapshot()
  })

  handle(IPC.activitiesSetCourseIgnored, (_event, rawPayload) => {
    const parsed = parseInput(activityIgnoreSchema, rawPayload)
    activities?.setCourseIgnored(parsed.courseKey, parsed.ignored)
    return buildActivitiesSnapshot()
  })

  handle(IPC.tasksCreate, (_event, input) => {
    const parsed = parseInput(taskUpsertSchema, input)
    const task = store.createTask(toTaskUpsertInput(parsed))
    scheduler.refresh()
    return task
  })

  handle(IPC.tasksUpdate, (_event, id, input) => {
    const taskId = parseInput(z.string().uuid(), id)
    const parsed = parseInput(taskUpsertSchema, input)
    const current = requireTask(store, taskId)
    if (
      current.source === 'chaoxing' &&
      parsed.status !== undefined &&
      parsed.status !== current.status
    ) {
      throw new UserFacingError(
        'TASK_PLATFORM_STATUS_LOCKED',
        '学习通任务的完成状态由平台同步，不能通过本地编辑修改。'
      )
    }
    const task = store.updateTask(taskId, toTaskUpsertInput(parsed))
    scheduler.refresh()
    return task
  })

  handle(IPC.tasksRemove, (_event, id) => {
    const taskId = parseInput(z.string().uuid(), id)
    rejectPlatformTaskMutation(requireTask(store, taskId), '删除')
    store.deleteTask(taskId)
    scheduler.refresh()
  })

  handle(IPC.tasksSetCompleted, (_event, id, completed) => {
    const taskId = parseInput(z.string().uuid(), id)
    rejectPlatformTaskMutation(requireTask(store, taskId), '完成状态')
    const task = store.setTaskCompleted(taskId, parseInput(z.boolean(), completed))
    scheduler.refresh()
    return task
  })

  handle(IPC.tasksSetArchived, (_event, id, archived) => {
    const taskId = parseInput(z.string().uuid(), id)
    requireTask(store, taskId)
    const task = store.setTaskArchived(taskId, parseInput(z.boolean(), archived))
    scheduler.refresh()
    return task
  })

  handle(IPC.tasksRefreshDetail, async (_event, id) => {
    const taskId = parseInput(z.string().uuid(), id)
    const task = await chaoxing.refreshTaskDetail(taskId, {
      beforePull: requireVerifiedActiveAccount
    })
    scheduler.refresh()
    return task
  })

  handle(IPC.tasksHistory, (_event, id) => {
    return store.listTaskHistory(parseInput(z.string().uuid(), id))
  })

  handle(IPC.tasksDownloadAttachment, async (_event, taskId, attachmentIndex) => {
    await requireVerifiedActiveAccount()
    const task = requireTask(store, parseInput(z.string().uuid(), taskId))
    if (task.source !== 'chaoxing') {
      throw new UserFacingError('TASK_ATTACHMENT_LOCAL', '本地任务没有平台附件可下载。')
    }
    const index = parseInput(z.number().int().min(0), attachmentIndex)
    const attachment = task.attachments[index]
    if (!attachment) {
      throw new UserFacingError('TASK_ATTACHMENT_NOT_FOUND', '附件不存在，可能已被平台更新。')
    }
    if (!attachment.objectId) {
      throw new UserFacingError(
        'TASK_ATTACHMENT_NO_OBJECT_ID',
        '该附件没有可用的平台标识，无法下载。'
      )
    }
    await portal.downloadAttachment(
      task.id,
      index,
      attachment.objectId,
      attachment.name,
      task.sourceUrl ?? 'https://mooc1.chaoxing.com/'
    )
  })

  handle(IPC.coursesSetFavorite, (_event, id, favorite) => {
    return store.setCourseFavorite(
      parseInput(z.string().uuid(), id),
      parseInput(z.boolean(), favorite)
    )
  })

  handle(IPC.studySetPointCompleted, (_event, input) => {
    const parsed = parseInput(studyPointStatusSchema, input)
    return store.setStudyPointCompleted(parsed.id, parsed.completed)
  })

  handle(IPC.settingsUpdate, (_event, patch) => {
    const settings = store.updateSettings(toSettingsPatch(parseInput(settingsPatchSchema, patch)))
    onSettingsChanged(settings)
    scheduler.refresh()
    return settings
  })

  handle(IPC.settingsTestNotification, () => {
    onTestNotification()
  })

  handle(IPC.demoReset, () => {
    store.resetDemoData()
    scheduler.refresh()
    onDemoReset()
  })

  handle(IPC.importsCsvIcs, (_event, payload) => {
    const parsed = parseInput(importPayloadSchema, payload)
    const result = importTasksFromFile(store, parsed)
    scheduler.refresh()
    return result
  })

  handle(IPC.importsSnapshot, (_event, payload) => {
    const parsed = parseInput(importPayloadSchema, payload)
    const result = importStudySnapshot(store, parsed)
    sync.recordSnapshotImport(result)
    scheduler.refresh()
    return result
  })

  handle(IPC.syncStatus, () => effectiveSyncStatus())
  handle(IPC.syncRun, async (_event, operationId?: unknown) => {
    const opId = parseOperationId(operationId)
    const status = await chaoxing.syncWithAuthCheck(false, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    if (status.lastOperationState === 'cancelled') {
      return effectiveSyncStatus(status)
    }
    if (status.lastRunStage === 'auth' && status.authState !== 'authenticated') {
      sync.recordSessionResult({
        state: 'not_configured',
        message: '请先在 Portal 登录学习通，再执行同步',
        detail: status.detail ?? status.message,
        lastSuccessAt: status.lastCompleteSyncAt ?? null
      })
    }
    if (status.authState === 'authenticated') scheduler.refresh()
    await persistAuthenticatedSessionCookies(status)
    return effectiveSyncStatus(status)
  })

  handle(IPC.chaoxingStatus, () => chaoxing.getStatus())
  handle(IPC.chaoxingCheck, async (_event, operationId?: unknown) => {
    const status = await chaoxing.checkWithOperation(parseOperationId(operationId))
    await persistAuthenticatedSessionCookies(status)
    return status
  })
  handle(IPC.chaoxingCompleteWebLogin, async (_event, ...args): Promise<ChaoxingWebLoginResult> => {
    parseInput(z.tuple([]), args)
    const op = chaoxing.beginOwnedOperation('auth_check')
    try {
      const { status, liveUid } = await chaoxing.checkLiveIdentity(op.signal)
      op.assertActive()
      if (status.authState !== 'authenticated' || !liveUid) {
        return { status, accountBound: false, workspaceRestarting: false, platformUid: null }
      }
      await persistAuthenticatedSessionCookies(status)
      op.assertActive()
      const credentialStatus = await credentials.status()
      op.assertActive()
      const matched = credentialStatus.accounts.find((account) => account.platformUid === liveUid)
      const targetAccount = {
        id: matched?.id ?? sessionAccountIdForPlatformUid(liveUid),
        platformUid: liveUid,
        displayName: status.displayName,
        school: status.school
      }
      if (matched) {
        await credentials.bindIdentityAndActivate(
          matched.id,
          status.displayName,
          status.school,
          liveUid,
          op.signal
        )
      } else if (credentialStatus.activeAccountId) {
        await credentials.clearActive(credentialStatus.activeAccountId, op.signal)
      }
      const workspace = workspaces.ensureWorkspaceForAccount(targetAccount)
      workspaces.setActive(workspace.id)
      op.commit()
      const workspaceRestarting =
        store.readOnly || store.workspaceId !== workspace.id || store.accountId !== targetAccount.id
      if (workspaceRestarting) await requestRestartForVerifiedAccount(targetAccount)
      return { status, accountBound: true, workspaceRestarting, platformUid: liveUid }
    } finally {
      chaoxing.finishOwnedOperation(op.id)
    }
  })
  handle(IPC.chaoxingSync, async (_event, force, operationId?: unknown) => {
    const opId = parseOperationId(operationId)
    const status = await chaoxing.sync(force === true, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    await persistAuthenticatedSessionCookies(status)
    scheduler.refresh()
    return status
  })
  handle(IPC.chaoxingRetryCourse, async (_event, courseId, operationId?: unknown) => {
    if (typeof courseId !== 'string' || courseId.length === 0 || courseId.length > 200) {
      throw new Error('课程 ID 无效')
    }
    const opId = parseOperationId(operationId)
    const status = await chaoxing.retryCourse(courseId, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    scheduler.refresh()
    return status
  })
  handle(IPC.chaoxingCancel, (_event, operationId?: unknown) =>
    chaoxing.cancel(parseOperationId(operationId))
  )
  handle(IPC.chaoxingCourseScoreOverview, (_event, courseId) =>
    chaoxing.fetchCourseScoreOverview(parseInput(z.string().trim().min(1).max(120), courseId))
  )
  handle(IPC.chaoxingPdfPreview, (_event, objectId) =>
    chaoxing.fetchPdfPreview(parseInput(ananasObjectIdSchema, objectId))
  )

  handle(IPC.chaoxingCredentialsStatus, () => credentials.status())
  handle(IPC.chaoxingCredentialsSave, (_event, input) => {
    const parsed = parseInput(
      z.object({
        username: z.string().trim().min(1, '请输入学习通账号').max(120),
        password: z.string().min(1, '请输入学习通密码').max(200)
      }),
      input
    )
    return credentials.save(parsed.username, parsed.password)
  })
  handle(IPC.chaoxingCredentialsClear, async () => {
    const before = await credentials.status()
    const removesWorkspaceCredential = before.accounts.some(
      (account) => account.id === store.accountId
    )
    if (removesWorkspaceCredential) {
      const safety = portal.canSwitchAccount()
      if (!safety.ok) {
        throw new UserFacingError(
          'CHAOXING_SWITCH_BLOCKED',
          safety.reason ?? '当前页面不适宜切换账号'
        )
      }
    }
    const status = await credentials.clear()
    if (removesWorkspaceCredential) await requestRestartToSafeWorkspace()
    return status
  })
  handle(IPC.chaoxingCredentialsFill, () => portal.fillCredentials())
  handle(
    IPC.chaoxingAutoLogin,
    async (_event, requestedAccountId, operationId?: unknown, automatic?: unknown) => {
      if (automatic === true && chaoxing.getStatus().userDisconnected) {
        return {
          ok: false,
          message: '用户已主动断开学习通连接，后台不会自动登录；请手动重新连接。',
          needsManual: true
        }
      }
      const requested =
        typeof requestedAccountId === 'string' && requestedAccountId.length > 0
          ? parseInput(z.string().max(120), requestedAccountId)
          : null
      // 首次异步等待前占用统一操作槽；账号切换、清会话和取消都通过同一 opId 失效。
      const op = chaoxing.beginOwnedOperation('auto_login', parseOperationId(operationId))
      let identityCommitted = false
      try {
        const before = await credentials.status()
        op.assertActive()
        const previousActiveId = before.activeAccountId
        const accountId = requested ?? before.activeAccountId
        if (!accountId) {
          throw new UserFacingError('CHAOXING_CREDENTIAL_MISSING', '请先保存学习通账号和密码')
        }
        const target = await credentials.getAccount(accountId)
        op.assertActive()
        if (!target)
          throw new UserFacingError('CHAOXING_CREDENTIAL_MISSING', '找不到目标学习通账号')
        if (
          automatic === true &&
          appInfo.workspace?.mode === 'account' &&
          store.accountId !== target.id
        ) {
          return { ok: false, message: '请重新登录当前工作区对应的学习通账号。', needsManual: true }
        }

        const result = await portal.autoLogin(accountId, op.signal)
        op.assertActive()
        if (!result.ok) return result

        const { status, liveUid: uid } = await chaoxing.checkLiveIdentity(op.signal)
        op.assertActive()
        if (status.authState !== 'authenticated' || !uid) {
          await portal.clearSession()
          throw new UserFacingError(
            'CHAOXING_IDENTITY_UNVERIFIED',
            '登录成功但平台未返回可靠身份标识，已停止写入，请重新登录。'
          )
        }
        if (target.platformUid && target.platformUid !== uid) {
          await portal.clearSession()
          throw new UserFacingError(
            'CHAOXING_IDENTITY_MISMATCH',
            '登录身份与目标账号不一致，已停止写入，请确认账号后重新登录。'
          )
        }
        await persistAuthenticatedSessionCookies(status)
        op.assertActive()
        const current = await credentials.status()
        op.assertActive()
        if (current.activeAccountId !== previousActiveId) {
          await portal.clearSession()
          throw new UserFacingError(
            'CHAOXING_ACCOUNT_CHANGED',
            '登录期间账号已切换，本次结果已丢弃。'
          )
        }
        await credentials.bindIdentityAndActivate(
          accountId,
          status.displayName,
          status.school,
          uid,
          op.signal
        )
        op.commit()
        identityCommitted = true
        // 身份已经原子提交后不再用可取消断言阻断工作区激活；否则会出现
        // “凭据已绑定、工作区未激活”的半完成状态。取消只应阻止提交前的副作用。
        const verifiedAccount = await credentials.getAccount(accountId)
        if (verifiedAccount?.platformUid) {
          const workspace = workspaces.ensureWorkspaceForAccount({
            id: verifiedAccount.id,
            platformUid: verifiedAccount.platformUid,
            displayName: verifiedAccount.displayName,
            school: verifiedAccount.school
          })
          workspaces.setActive(workspace.id)
          if (store.accountId !== verifiedAccount.id || store.workspaceId !== workspace.id) {
            await requestRestartForAccount(verifiedAccount.id)
            return { ...result, workspaceRestarting: true }
          }
        }
        return result
      } catch (error) {
        if (op.signal.aborted && !identityCommitted) {
          throw new UserFacingError('CHAOXING_AUTO_LOGIN_CANCELLED', '同步已取消')
        }
        throw error
      } finally {
        chaoxing.finishOwnedOperation(op.id)
      }
    }
  )
  handle(IPC.chaoxingCredentialsRemove, async (_event, id) => {
    const parsedId = parseInput(z.string().min(1).max(120), id)
    const wasActive = store.accountId === parsedId
    if (wasActive) {
      const safety = portal.canSwitchAccount()
      if (!safety.ok) {
        throw new UserFacingError(
          'CHAOXING_SWITCH_BLOCKED',
          safety.reason ?? '当前页面不适宜切换账号'
        )
      }
    }
    const status = await credentials.remove(parsedId)
    if (wasActive) await requestRestartToSafeWorkspace()
    return status
  })
  handle(IPC.chaoxingCredentialsActivate, async (_event, id) => {
    return requestAccountSwitch(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.chaoxingSwitchAccount, async (_event, id) => {
    return requestAccountSwitch(parseInput(z.string().min(1).max(120), id))
  })

  handle(IPC.portalOpen, (_event, entryId) => {
    return portal.open(parseInput(z.string().min(1).max(120), entryId))
  })
  handle(IPC.portalOpenUrl, (_event, url) => {
    return portal.openUrl(parseInput(z.string().min(1).max(2048), url))
  })
  handle(IPC.portalHide, () => portal.hide())
  handle(IPC.portalClose, () => portal.close())
  handle(IPC.portalState, () => portal.getState())
  handle(IPC.portalBack, () => portal.back())
  handle(IPC.portalForward, () => portal.forward())
  handle(IPC.portalReload, () => portal.reload())
  handle(IPC.portalOpenInitialInBrowser, () => portal.openInitialInBrowser())
  handle(IPC.portalClearSession, async () => {
    // 必须先于首次 await 使旧会话代次失效并中止旧操作；清理期间新操作会被拒绝。
    chaoxing.beginSessionReset()
    try {
      await portal.clearSession()
    } finally {
      chaoxing.endSessionReset()
    }
  })
  handle(IPC.portalClearNavigationLog, () => portal.clearNavigationLog())
  handle(IPC.portalSecurityState, () => portal.getSecurityState())
  handle(IPC.portalSetBounds, (_event, bounds) => {
    const parsed = parseInput(
      z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          width: z.number().finite(),
          height: z.number().finite()
        })
        .strict(),
      bounds
    )
    portal.setBounds(parsed)
  })

  handle(IPC.portalDownloads, () => portal.listDownloads())
  handle(IPC.portalDownload, (_event, url) => {
    return portal.download(parseInput(z.string().min(1).max(2048), url))
  })
  handle(IPC.portalOpenDownload, (_event, id) => {
    return portal.openDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRevealDownload, (_event, id) => {
    return portal.revealDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalCancelDownload, (_event, id) => {
    portal.cancelDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRetryDownload, (_event, id) => {
    return portal.retryDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRetryFailedDownloads, (_event, options) => {
    const parsed = parseInput(
      z
        .object({
          courseId: z.string().min(1).max(120).nullable().optional(),
          downloadIds: z.array(z.string().min(1).max(120)).max(200).optional()
        })
        .strict()
        .optional(),
      options
    )
    return portal.retryFailedDownloads({
      ...(parsed?.courseId !== undefined ? { courseId: parsed.courseId } : {}),
      ...(parsed?.downloadIds !== undefined ? { downloadIds: parsed.downloadIds } : {})
    })
  })
  handle(IPC.portalDeleteDownload, (_event, id) => {
    portal.deleteDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalClearDownloads, () => {
    portal.clearDownloads()
  })
  handle(IPC.portalDownloadDirectory, () => portal.getDownloadDirectoryPath())
  handle(IPC.portalChooseDownloadDirectory, () => portal.chooseDownloadDirectory())

  handle(IPC.homeworkDraftGet, (_event, taskId) => {
    return store.getHomeworkSubmissionDraft(parseInput(homeworkTaskIdSchema, taskId))
  })
  handle(IPC.homeworkDraftSave, (_event, taskId, input) => {
    const parsedTaskId = parseInput(homeworkTaskIdSchema, taskId)
    const parsedInput = parseInput(homeworkSubmissionDraftUpsertSchema, input)
    return store.saveHomeworkSubmissionDraft(
      parsedTaskId,
      toAuthorizedHomeworkDraftUpsertInput(store, parsedInput)
    )
  })
  handle(IPC.homeworkDraftClear, (_event, taskId) => {
    store.clearHomeworkSubmissionDraft(parseInput(homeworkTaskIdSchema, taskId))
  })

  /**
   * 把用户真实选中的文件登记到工作区授权表，并返回不透明 fileId。
   * 超过单文件上限的文件不登记（仍然回传大小，由界面提示并丢弃）。
   */
  const registerAuthorizedHomeworkFile = (
    filePath: string,
    options: { rejectOversized: boolean }
  ): HomeworkDraftLocalFile | null => {
    if (!existsSync(filePath)) return null
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(filePath)
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    const name = basename(filePath)
    if (stat.size > MAX_HOMEWORK_ATTACHMENT_BYTES) {
      if (options.rejectOversized) {
        throw new UserFacingError(
          'HOMEWORK_FILE_TOO_LARGE',
          `文件「${name}」超过学习通单文件 500 MB 上限`
        )
      }
      return { id: randomUUID(), filePath, name, sizeBytes: stat.size, exists: true }
    }
    const id = randomUUID()
    const canonical = store.authorizeHomeworkFile(id, filePath)
    return {
      id,
      filePath: canonical,
      name: basename(canonical) || name,
      sizeBytes: stat.size,
      exists: true
    }
  }

  handle(IPC.homeworkPickFiles, async (): Promise<HomeworkDraftLocalFile[]> => {
    const window = getWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择要上传到提交区的本地文件',
      properties: ['openFile', 'multiSelections']
    }
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || result.filePaths.length === 0) return []
    const files: HomeworkDraftLocalFile[] = []
    for (const filePath of result.filePaths) {
      const file = registerAuthorizedHomeworkFile(filePath, { rejectOversized: true })
      if (file) files.push(file)
    }
    return files
  })
  handle(
    IPC.homeworkRegisterDroppedFiles,
    async (_event, rawPaths): Promise<HomeworkDraftLocalFile[]> => {
      const paths = parseInput(homeworkDroppedFilePathsSchema, rawPaths)
      const files: HomeworkDraftLocalFile[] = []
      for (const filePath of paths) {
        const file = registerAuthorizedHomeworkFile(filePath, { rejectOversized: false })
        if (file) files.push(file)
      }
      return files
    }
  )
  handle(IPC.homeworkProbePage, (_event, taskId) => {
    return probeHomeworkPage({ store, portal }, parseInput(homeworkTaskIdSchema, taskId))
  })
  handle(IPC.homeworkStageToPortal, (_event, rawRequest) => {
    const parsed = parseInput(homeworkStageRequestSchema, rawRequest)
    const stageRequest: HomeworkStageRequest = {
      taskId: parsed.taskId,
      ...(parsed.confirmedReview !== undefined ? { confirmedReview: parsed.confirmedReview } : {}),
      ...(parsed.reviewedFingerprint !== undefined
        ? { reviewedFingerprint: parsed.reviewedFingerprint }
        : {}),
      autoSaveCloudDraft: parsed.autoSaveCloudDraft,
      answers: resolveAuthorizedStageAnswers(store, parsed.answers)
    }
    return stageHomeworkToPortal(
      { store, portal },
      stageRequest,
      (progress) => {
        const win = getWindow()
        if (win && !win.isDestroyed()) {
          win.webContents.send(IPC.homeworkStageProgress, progress)
        }
      },
      verifyLiveHomeworkAccount
    )
  })

  handle(IPC.materialsDownload, (_event, id) => {
    const materialId = parseInput(z.string().min(1).max(120), id)
    const source = resolveMaterialDownloadSource(store, materialId)
    return portal.downloadFile(source.url, source.materialName, source.referer, source.materialId)
  })
  handle(
    IPC.materialsDownloadBatch,
    async (_event, rawRequest): Promise<BatchMaterialDownloadResult> => {
      const parsed = parseInput(batchMaterialDownloadSchema, rawRequest)
      const plan = planBatchMaterialDownload({
        materials: store.listMaterials(),
        localFiles: portal.listMaterialLocalFiles(),
        activeDownloads: portal.listDownloads(),
        request: {
          ...(parsed.courseId !== undefined ? { courseId: parsed.courseId } : {}),
          ...(parsed.folderPath !== undefined ? { folderPath: parsed.folderPath } : {}),
          ...(parsed.materialIds !== undefined ? { materialIds: parsed.materialIds } : {}),
          ...(parsed.includeSubfolders !== undefined
            ? { includeSubfolders: parsed.includeSubfolders }
            : {})
        }
      })
      return runBatchMaterialDownloads(
        plan,
        (material) => {
          const source = resolveMaterialDownloadSource(store, material.id)
          return portal.downloadFile(
            source.url,
            source.materialName,
            source.referer,
            source.materialId
          )
        },
        { concurrency: 2 }
      )
    }
  )
  handle(IPC.materialsLocalFiles, () => portal.listMaterialLocalFiles())
  handle(IPC.materialsOpenLocal, (_event, materialId) => {
    return portal.openMaterialLocalFile(parseInput(z.string().min(1).max(120), materialId))
  })
  handle(IPC.materialsRevealLocal, (_event, materialId) => {
    return portal.revealMaterialLocalFile(parseInput(z.string().min(1).max(120), materialId))
  })
  handle(IPC.materialsFetchPdfPreview, async (_event, rawUrl): Promise<MaterialPdfBytesResult> => {
    const url = parseInput(z.string().url().max(4096), rawUrl)
    return fetchVerifiedPdfBytes(url)
  })
  handle(
    IPC.materialsReadLocalPdf,
    async (_event, rawMaterialId): Promise<MaterialPdfBytesResult> => {
      const materialId = parseInput(z.string().min(1).max(120), rawMaterialId)
      const entry = portal.listMaterialLocalFiles().find((item) => item.materialId === materialId)
      if (!entry || !entry.savePath) {
        throw new UserFacingError('PDF_LOCAL_NOT_FOUND', '该资料暂无可用的本地下载文件')
      }
      return readLocalVerifiedPdfBytes(entry.savePath)
    }
  )

  handle(IPC.backupExport, async (): Promise<PersonalBackupExportResult> => {
    const payload = store.exportPersonalBackup(appInfo.version)
    const content = JSON.stringify(payload, null, 2)
    const window = getWindow()
    const stamp = new Date().toISOString().slice(0, 10)
    const defaultPath = join(app.getPath('documents'), `studynext-backup-${stamp}.json`)
    const dialogOptions: Electron.SaveDialogOptions = {
      title: '导出个人数据备份（JSON）',
      defaultPath,
      filters: [{ name: 'StudyNext 个人备份', extensions: ['json'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) {
      return {
        saved: false,
        noteCount: payload.notes.length,
        taskCount: payload.manualTasks.length,
        adjustmentCount: payload.settings.scheduleAdjustments?.length ?? 0
      }
    }
    writeFileSync(result.filePath, content, 'utf8')
    return {
      saved: true,
      path: result.filePath,
      noteCount: payload.notes.length,
      taskCount: payload.manualTasks.length,
      adjustmentCount: payload.settings.scheduleAdjustments?.length ?? 0
    }
  })

  handle(IPC.backupImport, async (): Promise<PersonalBackupImportResult> => {
    const window = getWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '导入并合并 StudyNext 个人备份（JSON）',
      properties: ['openFile'],
      filters: [{ name: 'StudyNext 个人备份', extensions: ['json'] }]
    }
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    const filePath = result.filePaths[0]
    if (result.canceled || !filePath) {
      return {
        cancelled: true,
        importedNotes: 0,
        skippedNotes: 0,
        importedTasks: 0,
        skippedTasks: 0,
        restoredArchives: 0,
        mergedAdjustments: 0,
        settingsApplied: false,
        warnings: []
      }
    }
    if (!existsSync(filePath)) {
      throw new UserFacingError('BACKUP_FILE_MISSING', '所选备份文件不存在或已被移动')
    }
    const stats = statSync(filePath)
    if (stats.size > MAX_PERSONAL_BACKUP_BYTES) {
      throw new UserFacingError('BACKUP_TOO_LARGE', '备份文件超过 10 MB 上限，无法导入')
    }
    const raw = readFileSync(filePath, 'utf8')
    const importResult = store.importPersonalBackup(raw)
    if (importResult.settingsApplied) {
      onSettingsChanged(store.getSettings())
    }
    scheduler.refresh()
    return importResult
  })

  handle(IPC.appCheckUpdate, async (): Promise<AppUpdateCheckResult> => {
    return checkForGithubUpdate(appInfo.version)
  })

  handle(IPC.diagnosticsExport, async (): Promise<DiagnosticExportResult> => {
    const settings = store.getSettings()
    const courses = store.listCourses()
    const materials = store.listMaterials()
    const downloads = portal.listDownloads()
    const cxStatus = chaoxing.getStatus()
    const systemStatus = systemReminder ? systemReminder.getStatus() : null
    const activitiesSnap = activities ? buildActivitiesSnapshot() : null
    const failureReasons: Record<string, number> = {}
    let completed = 0
    let interrupted = 0
    let cancelled = 0
    let progressing = 0
    for (const item of downloads) {
      if (item.state === 'completed') completed += 1
      else if (item.state === 'interrupted') interrupted += 1
      else if (item.state === 'cancelled') cancelled += 1
      else if (item.state === 'progressing') progressing += 1
      if (item.failureReason) {
        failureReasons[item.failureReason] = (failureReasons[item.failureReason] ?? 0) + 1
      }
    }
    const content = serializeRedactedDiagnostics({
      app: {
        version: appInfo.version,
        platform: appInfo.platform,
        isPackaged: appInfo.isPackaged,
        workspaceMode: appInfo.workspace.mode
      },
      counts: {
        courses: courses.length,
        tasks: store.listTasks().length,
        chapters: store.listChapters().length,
        studyPoints: store.listStudyPoints().length,
        materials: materials.length,
        materialFolders: materials.filter((item) => item.kind === 'folder').length,
        nestedMaterials: materials.filter((item) => Boolean(item.folderPath)).length,
        exams: store.listExams().length,
        notices: store.listNotices().length,
        notes: store.listStudyNotes().length,
        downloads: downloads.length,
        activities: activitiesSnap ? activitiesSnap.activities.length : 0
      },
      sync: {
        authState: cxStatus.authState,
        transport: cxStatus.transport,
        cookieDomainCount: cxStatus.cookieDomainCount,
        lastSyncAt: cxStatus.lastSyncAt,
        lastCompleteSyncAt: cxStatus.lastCompleteSyncAt ?? null,
        lastOutcome: cxStatus.lastOutcome ?? null,
        lastOutcomeMessage: cxStatus.lastOutcomeMessage ?? null,
        lastOutcomeDetail: cxStatus.lastOutcomeDetail ?? null,
        lastError: cxStatus.detail ?? null
      },
      activitiesHealth: activitiesSnap
        ? {
            totalScannedCourses: activitiesSnap.health.totalScannedCourses,
            okCourses: activitiesSnap.health.okCourses,
            partialCourses: activitiesSnap.health.partialCourses,
            unavailableCourses: activitiesSnap.health.unavailableCourses,
            hasIncompleteScans: activitiesSnap.health.hasIncompleteScans,
            latestCheckedAt: activitiesSnap.health.latestCheckedAt,
            warnings: activitiesSnap.health.warnings
          }
        : null,
      downloads: {
        total: downloads.length,
        completed,
        interrupted,
        cancelled,
        progressing,
        failureReasons
      },
      reminders: {
        notificationsEnabled: settings.notificationsEnabled,
        systemSupported: systemStatus?.supported ?? false,
        systemRegistered: systemStatus?.registered ?? false,
        needsReregister: systemStatus?.needsReregister ?? false,
        lastCheckAt: systemStatus?.lastCheckAt ?? null,
        lastDeliveryAt: systemStatus?.lastDeliveryAt ?? null,
        lastError: systemStatus?.lastError ?? null
      },
      settings: {
        theme: settings.theme,
        autoRefreshMinutes: settings.autoRefreshMinutes,
        uiZoom: settings.uiZoom,
        closeToTray: settings.closeToTray,
        launchAtLogin: settings.launchAtLogin,
        trustedSsoDomainCount: settings.trustedSsoDomains.length,
        scheduleAdjustmentCount: settings.scheduleAdjustments?.length ?? 0
      }
    })
    const window = getWindow()
    const stamp = new Date().toISOString().slice(0, 10)
    const defaultPath = join(app.getPath('documents'), `studynext-diagnostics-${stamp}.json`)
    const dialogOptions: Electron.SaveDialogOptions = {
      title: '导出脱敏诊断包（JSON）',
      defaultPath,
      filters: [{ name: 'JSON 诊断文件', extensions: ['json'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) {
      return { saved: false, filePath: null, bytes: 0 }
    }
    writeFileSync(result.filePath, content, 'utf8')
    return { saved: true, filePath: result.filePath, bytes: Buffer.byteLength(content, 'utf8') }
  })

  handle(IPC.notesList, () => store.listStudyNotes())
  handle(IPC.notesCreate, (_event, input) => {
    const parsed = parseInput(studyNoteUpsertSchema, input)
    return store.createStudyNote(toStudyNoteUpsertInput(parsed))
  })
  handle(IPC.notesUpdate, (_event, id, input) => {
    const noteId = parseInput(studyNoteIdSchema, id)
    const parsed = parseInput(studyNoteUpsertSchema, input)
    return store.updateStudyNote(noteId, toStudyNoteUpsertInput(parsed))
  })
  handle(IPC.notesRemove, (_event, id) => {
    store.deleteStudyNote(parseInput(studyNoteIdSchema, id))
  })
  handle(IPC.notesExportMarkdown, async (_event, payload): Promise<StudyNoteExportResult> => {
    const parsed = parseInput(studyNoteExportSchema, payload)
    const window = getWindow()
    const baseName = sanitizeExportFilename(parsed.suggestedName.replace(/\.md$/i, ''))
    const defaultPath = join(app.getPath('documents'), `${baseName}.md`)
    const dialogOptions: Electron.SaveDialogOptions = {
      title: '导出学习笔记（Markdown）',
      defaultPath,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) {
      return { saved: false, filePath: null }
    }
    writeFileSync(result.filePath, parsed.content, 'utf8')
    return { saved: true, filePath: result.filePath }
  })

  handle(IPC.entriesCreate, (_event, input) => {
    const parsed = parseInput(entryInputSchema, input) as OfficialEntryInput
    if (!isAllowedPortalUrl(parsed.url)) {
      throw new UserFacingError('ENTRY_URL_BLOCKED', '仅支持学习通官方 HTTPS 域名')
    }
    return store.createOfficialEntry(parsed)
  })

  handle(IPC.entriesUpdateEnabled, (_event, id, enabled) => {
    return store.setOfficialEntryEnabled(
      parseInput(z.string().min(1).max(120), id),
      parseInput(z.boolean(), enabled)
    )
  })

  handle(IPC.entriesRemove, (_event, id) => {
    store.deleteOfficialEntry(parseInput(z.string().min(1).max(120), id))
  })

  handle(IPC.windowIsMaximized, () => {
    const window = getWindow()
    return window ? window.isMaximized() : false
  })

  handle(IPC.appOpenDataDirectory, async () => {
    const message = await shell.openPath(appInfo.dataPath)
    if (message) throw new UserFacingError('OPEN_DIRECTORY_FAILED', message)
  })

  handle(IPC.appOpenExternal, async (_event, rawUrl) => {
    const url = parseInput(z.string().url(), rawUrl)
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new UserFacingError('URL_BLOCKED', '仅允许打开 HTTP(S) 链接')
    }
    await shell.openExternal(url)
  })

  ipcMain.on(IPC.appRendererReady, () => options.onRendererReady())

  ipcMain.on(IPC.windowMinimize, () => getWindow()?.minimize())
  ipcMain.on(IPC.windowToggleMaximize, () => {
    const window = getWindow()
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  ipcMain.on(IPC.windowClose, () => getWindow()?.close())
  ipcMain.on(IPC.windowQuit, () => {
    app.quit()
  })
}
