import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { app, dialog, shell } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { MAX_PERSONAL_BACKUP_BYTES, serializePersonalBackup } from '@shared/backup'
import { serializeRedactedDiagnostics } from '@shared/diagnostics'
import { exportCoursesScheduleToIcs, sanitizeIcsFilename } from '@shared/ics-export'
import { sanitizeExportFilename } from '@shared/notes'
import { isPlatformTask } from '@shared/task-state'
import type {
  DiagnosticExportResult,
  OfficialEntryInput,
  PersonalBackupExportResult,
  PersonalBackupImportResult,
  ScheduleIcsExportResult,
  StudyNoteExportResult
} from '@shared/types'
import {
  activityCourseKeySchema,
  activityIgnoreSchema,
  entryInputSchema,
  importPayloadSchema,
  scheduleIcsExportSchema,
  settingsPatchSchema,
  studyNoteExportSchema,
  studyNoteIdSchema,
  studyNoteUpsertSchema,
  studyPointStatusSchema,
  taskUpsertSchema
} from '@shared/validation'
import { resolveSystemNotificationSettingsUri } from '../notifications/system-reminder'
import { findNextReminderAt } from '../notifications/scheduler'
import { earliestIso } from '../notifications/retry-policy'
import { activityCoursesFromCourses } from '../integrations/chaoxing/activities'
import { importTasksFromFile } from '../integrations/import'
import { importStudySnapshot } from '../integrations/snapshot'
import { detectPortalPlatform } from '../portal/security'
import { UserFacingError } from '../lib/errors'
import {
  parseInput,
  rejectPlatformTaskMutation,
  requireTask,
  toSettingsPatch,
  toStudyNoteUpsertInput,
  toTaskUpsertInput,
  type IpcDomainContext
} from './context'

/**
 * 注册工作区数据域 IPC（任务、课程、学习点、笔记、通知、课堂活动、课表导出、
 * 提醒配置、设置、导入导出、个人备份与脱敏诊断包、官方快捷入口）。
 */
export function registerWorkspaceDataIpc(ctx: IpcDomainContext): void {
  const {
    options: {
      store,
      scheduler,
      systemReminder,
      sync,
      chaoxing,
      unipus,
      jwxt,
      activities,
      portal,
      getWindow,
      appInfo,
      onSettingsChanged,
      onTestNotification,
      onDemoReset
    },
    handle,
    requireVerifiedActiveAccount,
    buildActivitiesSnapshot
  } = ctx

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
      ...(parsed?.semester !== undefined ? { semester: parsed.semester } : {}),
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
      isPlatformTask(current) &&
      parsed.status !== undefined &&
      parsed.status !== current.status
    ) {
      throw new UserFacingError(
        'TASK_PLATFORM_STATUS_LOCKED',
        `${current.source === 'unipus' ? 'U校园' : '学习通'}任务的完成状态由平台同步，不能通过本地编辑修改。`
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
    const parsed = toSettingsPatch(parseInput(settingsPatchSchema, patch))
    const settings =
      parsed.jwxtBaseUrl !== undefined ||
      parsed.jwxtLoginEntryUrl !== undefined ||
      parsed.jwxtTrustedDomains !== undefined ||
      parsed.jwxtAdapterOverride !== undefined
        ? jwxt.updateSettings(parsed)
        : store.updateSettings(parsed)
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

  handle(IPC.backupExport, async (): Promise<PersonalBackupExportResult> => {
    const payload = store.exportPersonalBackup(appInfo.version)
    let content: string
    try {
      content = serializePersonalBackup(payload)
    } catch (error) {
      throw new UserFacingError(
        'BACKUP_EXPORT_LIMIT_EXCEEDED',
        `备份必须满足 10 MB、笔记与任务各 2,000 条的上限及恢复格式；为避免导出无法恢复的文件，已中止导出。${error instanceof Error ? error.message : ''}`
      )
    }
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
    const tempPath = join(dirname(result.filePath), `.studynext-backup-${randomUUID()}.tmp`)
    const fd = openSync(tempPath, 'wx', 0o600)
    try {
      try {
        writeFileSync(fd, content, 'utf8')
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(tempPath, result.filePath)
    } catch (error) {
      rmSync(tempPath, { force: true })
      throw error
    }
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
      unipus: { ...unipus.getStatus(), autoSyncEnabled: settings.unipusAutoSyncEnabled },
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
        autoCheckUpdates: settings.autoCheckUpdates,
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
    return store.updateStudyNote(noteId, {
      ...toStudyNoteUpsertInput(parsed),
      ...(parsed.expectedRevision !== undefined
        ? { expectedRevision: parsed.expectedRevision }
        : {})
    })
  })
  handle(IPC.notesRemove, (_event, id) => {
    store.deleteStudyNote(parseInput(studyNoteIdSchema, id))
  })
  handle(IPC.noticesMarkRead, (_event, ...args) => {
    const [id] = parseInput(z.tuple([z.string().trim().min(1).max(200)]), args)
    return store.markNoticeRead(id)
  })
  handle(IPC.noticesMarkAllRead, (_event, ...args) => {
    const [ids] = parseInput(
      z.tuple([z.array(z.string().trim().min(1).max(200)).max(500).optional()]),
      args.length ? args : [undefined]
    )
    return store.markAllNoticesRead(ids)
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
    if (!detectPortalPlatform(parsed.url)) {
      throw new UserFacingError('ENTRY_URL_BLOCKED', '仅支持学习通或 U校园官方 HTTPS 域名')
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
}
