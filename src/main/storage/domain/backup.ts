import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  PERSONAL_BACKUP_FORMAT,
  parsePersonalBackupJson,
  type PersonalBackupImportResult,
  type PersonalBackupPayload
} from '@shared/backup'
import { redactCredentialText } from '@shared/diagnostics'
import { isDueAtUnknown, isPlatformTaskSubmitted } from '@shared/domain'
import type { Course, ScheduleAdjustment } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { TransactionRunner } from './common'
import { listCourses } from './courses'
import { createStudyNote, listStudyNotes } from './notes-notices-exams'
import { getSettings, updateSettings } from './settings'
import { createTask, listTasks, setTaskArchived } from './tasks'

/**
 * 导出用户本地个人数据（学习笔记、手动任务、已归档逾期作业标记与可移植设置）。
 * 严格不包含任何账号密码、Cookie、Token、学号、学校或本机绝对路径。
 */
export function buildPersonalBackup(
  db: DatabaseSync,
  appVersion: string,
  readOnly = false
): PersonalBackupPayload {
  const courses = listCourses(db)
  const courseById = new Map(courses.map((course) => [course.id, course]))
  const notes = listStudyNotes(db, readOnly).filter((note) => note.source !== 'demo')
  const tasks = listTasks(db)
  const manualTasks = tasks.filter((task) => task.source === 'manual')
  const archivedIds = (source: 'chaoxing' | 'unipus'): string[] => [
    ...new Set(
      tasks.flatMap((task) =>
        task.source === source &&
        task.externalId &&
        task.archivedAt &&
        task.status !== 'done' &&
        (source === 'chaoxing' ||
          /^unipus:[A-Za-z0-9_-]+:work:[A-Za-z0-9_-]{1,100}$/.test(task.externalId))
          ? [task.externalId]
          : []
      )
    )
  ]
  const archivedUnipusTaskExternalIds = archivedIds('unipus')
  const settings = getSettings(db)

  return {
    format: PERSONAL_BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    appVersion,
    notes: notes.map((note) => {
      const course = note.courseId ? courseById.get(note.courseId) : null
      return {
        id: note.id,
        title: redactCredentialText(note.title),
        content: redactCredentialText(note.content),
        kind: note.kind,
        tags: note.tags.map(redactCredentialText),
        pinned: note.pinned,
        reviewState: note.reviewState,
        courseExternalId: course?.externalId ?? null,
        courseName: course?.name ?? null,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt
      }
    }),
    manualTasks: manualTasks.map((task) => {
      const course = task.courseId ? courseById.get(task.courseId) : null
      return {
        id: task.id,
        title: redactCredentialText(task.title),
        description: redactCredentialText(task.description),
        courseExternalId: course?.externalId ?? null,
        courseName: course?.name ?? null,
        priority: task.priority,
        kind: task.kind,
        status: task.status,
        dueAt: task.dueAt,
        reminderOffsets: task.reminders.filter((r) => r.enabled).map((r) => r.offsetMinutes),
        archivedAt: task.archivedAt ?? null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
      }
    }),
    archivedPlatformTaskExternalIds: archivedIds('chaoxing'),
    ...(archivedUnipusTaskExternalIds.length > 0 ? { archivedUnipusTaskExternalIds } : {}),
    settings: {
      theme: settings.theme,
      closeToTray: settings.closeToTray,
      notificationsEnabled: settings.notificationsEnabled,
      defaultReminderOffsets: [...settings.defaultReminderOffsets],
      calendarWeekStartsOn: settings.calendarWeekStartsOn,
      catchUpMissedReminders: settings.catchUpMissedReminders,
      autoCheckUpdates: settings.autoCheckUpdates,
      autoRefreshMinutes: settings.autoRefreshMinutes,
      unipusAutoSyncEnabled: settings.unipusAutoSyncEnabled,
      uiZoom: settings.uiZoom,
      scheduleAdjustments: [...(settings.scheduleAdjustments ?? [])]
    }
  }
}

function resolveCourseIdForBackup(
  courses: readonly Course[],
  courseExternalId: string | null,
  courseName: string | null
): string | null {
  if (courseExternalId) {
    const unipus = /^unipus:(?:course|inst):/.test(courseExternalId)
    const exact = courses.find(
      (course) => course.externalId === courseExternalId && (course.source === 'unipus') === unipus
    )
    if (exact || unipus) return exact?.id ?? null
  }
  if (courseName) {
    const normalized = courseName.trim().toLowerCase()
    const matches = courses.filter((course) => course.name.trim().toLowerCase() === normalized)
    if (matches.length === 1 && matches[0]) return matches[0].id
  }
  return null
}

function manualTaskFingerprint(courseId: string | null, title: string, dueAt: string): string {
  return JSON.stringify([courseId ?? '', title.trim(), dueAt])
}

function mergeScheduleAdjustments(
  existing: readonly ScheduleAdjustment[],
  incoming: readonly ScheduleAdjustment[]
): { next: ScheduleAdjustment[]; added: number } {
  const seenKey = new Set(
    existing.map((item) => `${item.kind}|${item.date}|${item.sourceWeekday ?? ''}`)
  )
  const seenId = new Set(existing.map((item) => item.id))
  const next = [...existing]
  let added = 0
  for (const item of incoming) {
    const key = `${item.kind}|${item.date}|${item.sourceWeekday ?? ''}`
    if (seenId.has(item.id) || seenKey.has(key)) continue
    seenId.add(item.id)
    seenKey.add(key)
    next.push(item)
    added += 1
  }
  return { next, added }
}

/**
 * 以非破坏性合并方式导入 `studynext-backup-v1` 个人数据备份。
 * - 不覆盖已有同名/同内容笔记与任务，不修改平台任务完成状态，不触碰凭据与会话；
 * - 单事务执行，任一异常整体回滚。
 */
export function importPersonalBackup(
  db: DatabaseSync,
  tx: TransactionRunner,
  rawJson: string
): PersonalBackupImportResult {
  let payload: PersonalBackupPayload
  try {
    payload = parsePersonalBackupJson(rawJson)
  } catch (error) {
    throw new UserFacingError(
      'BACKUP_INVALID',
      error instanceof Error ? error.message : '备份文件解析失败'
    )
  }

  let importedNotes = 0
  let skippedNotes = 0
  let importedTasks = 0
  let skippedTasks = 0
  let restoredArchives = 0
  let mergedAdjustments = 0
  const warnings: string[] = []

  tx(() => {
    const courses = listCourses(db)
    const existingNotes = listStudyNotes(db, false)
    const existingNoteIds = new Set(existingNotes.map((n) => n.id))
    const existingNoteFingerprints = new Set(
      existingNotes.map((n) => `${n.courseId ?? ''}|${n.title.trim()}|${n.content.trim()}`)
    )

    for (const note of payload.notes) {
      const courseId = resolveCourseIdForBackup(courses, note.courseExternalId, note.courseName)
      const title = redactCredentialText(note.title)
      const content = redactCredentialText(note.content)
      const fingerprint = `${courseId ?? ''}|${title.trim()}|${content.trim()}`
      if (existingNoteIds.has(note.id) || existingNoteFingerprints.has(fingerprint)) {
        skippedNotes += 1
        continue
      }
      createStudyNote(db, {
        courseId,
        title,
        content,
        kind: note.kind,
        tags: note.tags.map(redactCredentialText),
        pinned: note.pinned,
        reviewState: note.reviewState
      })
      existingNoteFingerprints.add(fingerprint)
      importedNotes += 1
    }

    const existingTasks = listTasks(db)
    const existingTaskIds = new Set(existingTasks.map((t) => t.id))
    const manualTasks = existingTasks.filter((t) => t.source === 'manual')
    const existingManualExternalIds = new Set(manualTasks.map((t) => t.externalId))
    const existingManualFingerprints = new Set(
      manualTasks.map((t) => manualTaskFingerprint(t.courseId, t.title, t.dueAt))
    )

    for (const task of payload.manualTasks) {
      const dueIso = new Date(task.dueAt).toISOString()
      const title = redactCredentialText(task.title)
      const courseId = resolveCourseIdForBackup(courses, task.courseExternalId, task.courseName)
      const fingerprint = manualTaskFingerprint(courseId, title, dueIso)
      // Preserve the backup identity without using arbitrary imported IDs as local task IDs.
      const externalId = `personal-backup:${createHash('sha256').update(task.id).digest('hex')}`
      if (
        existingTaskIds.has(task.id) ||
        existingManualExternalIds.has(externalId) ||
        existingManualFingerprints.has(fingerprint)
      ) {
        skippedTasks += 1
        continue
      }
      createTask(
        db,
        (work) => work(),
        {
          title,
          description: redactCredentialText(task.description),
          courseId,
          priority: task.priority,
          kind: task.kind,
          status: task.status,
          dueAt: dueIso,
          reminderOffsets: task.reminderOffsets
        },
        {
          source: 'manual',
          externalId,
          archivedAt: task.status === 'todo' ? task.archivedAt : null
        }
      )
      existingManualExternalIds.add(externalId)
      existingManualFingerprints.add(fingerprint)
      importedTasks += 1
    }

    if (
      payload.archivedPlatformTaskExternalIds.length > 0 ||
      payload.archivedUnipusTaskExternalIds?.length
    ) {
      const chaoxing = new Set(payload.archivedPlatformTaskExternalIds)
      const unipus = new Set(payload.archivedUnipusTaskExternalIds)
      const now = new Date()
      for (const task of existingTasks) {
        const wanted =
          task.source === 'unipus' ? unipus : task.source === 'chaoxing' ? chaoxing : null
        if (!task.externalId || !wanted?.has(task.externalId)) continue
        if (
          task.archivedAt ||
          task.status === 'done' ||
          isPlatformTaskSubmitted(task.platformStatusKind)
        ) {
          continue
        }
        const pastDue = !isDueAtUnknown(task.dueAt) && Date.parse(task.dueAt) < now.getTime()
        if (pastDue || task.submissionClosed) {
          setTaskArchived(db, (work) => work(), task.id, true, now)
          restoredArchives += 1
        }
      }
    }

    const currentSettings = getSettings(db)
    const merged = mergeScheduleAdjustments(
      currentSettings.scheduleAdjustments ?? [],
      payload.settings.scheduleAdjustments ?? []
    )
    mergedAdjustments = merged.added
    updateSettings(db, (work) => work(), {
      theme: payload.settings.theme,
      closeToTray: payload.settings.closeToTray,
      notificationsEnabled: payload.settings.notificationsEnabled,
      defaultReminderOffsets: payload.settings.defaultReminderOffsets,
      calendarWeekStartsOn: payload.settings.calendarWeekStartsOn,
      catchUpMissedReminders: payload.settings.catchUpMissedReminders,
      autoCheckUpdates: payload.settings.autoCheckUpdates,
      autoRefreshMinutes: payload.settings.autoRefreshMinutes,
      ...(payload.settings.unipusAutoSyncEnabled !== undefined
        ? { unipusAutoSyncEnabled: payload.settings.unipusAutoSyncEnabled }
        : {}),
      uiZoom: payload.settings.uiZoom,
      scheduleAdjustments: merged.next
    })
  })

  if (payload.notes.some((n) => n.courseName && !n.courseExternalId)) {
    warnings.push(
      '部分仅按课程名匹配的笔记会在当前工作区存在同名课程时自动关联，其余归为通用笔记。'
    )
  }

  return {
    importedNotes,
    skippedNotes,
    importedTasks,
    skippedTasks,
    restoredArchives,
    mergedAdjustments,
    settingsApplied: true,
    warnings
  }
}
