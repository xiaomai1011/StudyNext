import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  PERSONAL_BACKUP_FORMAT,
  parsePersonalBackupJson,
  type PersonalBackupImportResult,
  type PersonalBackupNote,
  type PersonalBackupPayload
} from '@shared/backup'
import { redactBackupCredentialText as redactBackupText } from '@shared/diagnostics'
import { isDueAtUnknown, isPlatformTaskSubmitted } from '@shared/domain'
import type { Course, ScheduleAdjustment, StudyNote } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import { hasTable, type TransactionRunner } from './common'
import { listCourses } from './courses'
import { createStudyNote, listStudyNotes } from './notes-notices-exams'
import { getSettings, updateSettings } from './settings'
import { createTask, listTasks, setTaskArchived } from './tasks'

type NoteLinkTable = 'course_chapters' | 'tasks' | 'exams' | 'materials'
type NoteExternalLinks = Pick<
  PersonalBackupNote,
  'chapterExternalId' | 'taskExternalId' | 'examExternalId' | 'materialExternalId'
>

function noteExternalLinksReader(db: DatabaseSync, readOnly: boolean) {
  const reader = (table: NoteLinkTable) =>
    readOnly && !hasTable(db, table)
      ? null
      : db.prepare(`SELECT external_id FROM ${table} WHERE id = ?`)
  const chapters = reader('course_chapters')
  const tasks = reader('tasks')
  const exams = reader('exams')
  const materials = reader('materials')
  const externalId = (query: ReturnType<typeof reader>, id: string | null): string | null => {
    const value = id ? query?.get(id)?.external_id : null
    return typeof value === 'string' && value && !value.startsWith('jwxt:') ? value : null
  }
  return (note: StudyNote): Required<NoteExternalLinks> => ({
    chapterExternalId: externalId(chapters, note.chapterId),
    taskExternalId: externalId(tasks, note.taskId),
    examExternalId: externalId(exams, note.examId),
    materialExternalId: externalId(materials, note.materialId)
  })
}

const BACKUP_TASK_EXTERNAL_ID = /^personal-backup:[a-f0-9]{64}$/

function backupTaskExternalId(portableId: string): string {
  // Old imports already stored a canonical hash. Carry it forward without hashing it again.
  return BACKUP_TASK_EXTERNAL_ID.test(portableId)
    ? portableId
    : `personal-backup:${createHash('sha256').update(portableId).digest('hex')}`
}

function backupTaskPortableId(task: { id: string; externalId: string | null }): string {
  return task.externalId && BACKUP_TASK_EXTERNAL_ID.test(task.externalId)
    ? task.externalId
    : task.id
}

/**
 * 导出用户本地个人数据（学习笔记、手动任务、已归档逾期作业标记与可移植设置）。
 * 严格不包含任何账号密码、Cookie、Token、学号、学校或本机绝对路径。
 */
export function buildPersonalBackup(
  db: DatabaseSync,
  appVersion: string,
  readOnly = false
): PersonalBackupPayload {
  // JWXT course keys can include private portal identifiers. Keep the user's
  // notes/tasks portable, but do not serialize their JWXT-derived references.
  const courses = listCourses(db).filter((course) => course.source !== 'jwxt')
  const courseById = new Map(courses.map((course) => [course.id, course]))
  const notes = listStudyNotes(db, readOnly).filter((note) => note.source !== 'demo')
  const noteExternalLinks = noteExternalLinksReader(db, readOnly)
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
        portableId: note.portableId ?? note.id,
        ...noteExternalLinks(note),
        title: redactBackupText(note.title),
        content: redactBackupText(note.content),
        kind: note.kind,
        tags: note.tags.map(redactBackupText),
        pinned: note.pinned,
        reviewState: note.reviewState,
        courseExternalId: course?.externalId ?? null,
        courseName: course ? redactBackupText(course.name) : null,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt
      }
    }),
    manualTasks: manualTasks.map((task) => {
      const course = task.courseId ? courseById.get(task.courseId) : null
      return {
        id: task.id,
        portableId: backupTaskPortableId(task),
        title: redactBackupText(task.title),
        description: redactBackupText(task.description),
        courseExternalId: course?.externalId ?? null,
        courseName: course ? redactBackupText(course.name) : null,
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
      scheduleAdjustments: (settings.scheduleAdjustments ?? []).map(redactAdjustmentLabel)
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
    const normalized = redactBackupText(courseName).trim().toLowerCase()
    const matches = courses.filter(
      (course) => redactBackupText(course.name).trim().toLowerCase() === normalized
    )
    if (matches.length === 1 && matches[0]) return matches[0].id
  }
  return null
}

function noteFingerprint(
  courseId: string | null,
  title: string,
  content: string,
  links: NoteExternalLinks
): string {
  return JSON.stringify([
    courseId ?? '',
    title.trim(),
    content.trim(),
    links.chapterExternalId ?? '',
    links.taskExternalId ?? '',
    links.examExternalId ?? '',
    links.materialExternalId ?? ''
  ])
}

function resolveNoteLinks(db: DatabaseSync, course: Course | undefined, note: PersonalBackupNote) {
  const resolve = (
    table: Exclude<NoteLinkTable, 'exams'>,
    externalId: string | null | undefined
  ) => {
    if (!externalId || (!course && (note.courseExternalId || note.courseName))) return null
    const matches = db
      .prepare(`SELECT id FROM ${table} WHERE course_id IS ? AND external_id = ? LIMIT 2`)
      .all(course?.id ?? null, externalId)
    const id = matches.length === 1 ? matches[0]?.id : null
    return typeof id === 'string' ? id : null
  }
  // Exams have no course_id. Match within the confirmed course by its existing course-name field.
  const examMatches =
    course && note.examExternalId
      ? db
          .prepare('SELECT id, course_name FROM exams WHERE external_id = ?')
          .all(note.examExternalId)
          .filter(
            (exam) =>
              typeof exam.course_name === 'string' &&
              exam.course_name.trim().toLowerCase() === course.name.trim().toLowerCase()
          )
      : []
  const examId = examMatches.length === 1 ? examMatches[0]?.id : null
  return {
    chapterId: resolve('course_chapters', note.chapterExternalId),
    taskId: resolve('tasks', note.taskExternalId),
    examId: typeof examId === 'string' ? examId : null,
    materialId: resolve('materials', note.materialExternalId)
  }
}

function redactAdjustmentLabel(item: ScheduleAdjustment): ScheduleAdjustment {
  return { ...item, label: redactBackupText(item.label) }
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
  let sameOriginNotes = 0
  let notesWithMissingLinks = 0
  let importedTasks = 0
  let skippedTasks = 0
  let restoredArchives = 0
  let mergedAdjustments = 0
  const warnings: string[] = []

  tx(() => {
    const courses = listCourses(db)
    const existingTasks = listTasks(db)
    const existingTaskIds = new Set(existingTasks.map((t) => t.id))
    const manualTasks = existingTasks.filter((t) => t.source === 'manual')
    const existingManualIdentities = new Set(
      manualTasks.map((task) => backupTaskExternalId(backupTaskPortableId(task)))
    )
    const existingManualFingerprints = new Set(
      manualTasks.map((t) => manualTaskFingerprint(t.courseId, redactBackupText(t.title), t.dueAt))
    )

    for (const task of payload.manualTasks) {
      const dueIso = new Date(task.dueAt).toISOString()
      const title = redactBackupText(task.title)
      const courseId = resolveCourseIdForBackup(courses, task.courseExternalId, task.courseName)
      const fingerprint = manualTaskFingerprint(courseId, title, dueIso)
      // Preserve the backup identity without using arbitrary imported IDs as local task IDs.
      const stableTaskPortableId = task.portableId ?? task.id
      const externalId = backupTaskExternalId(stableTaskPortableId)
      if (
        existingTaskIds.has(task.id) ||
        existingManualIdentities.has(externalId) ||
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
          description: redactBackupText(task.description),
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
      existingTaskIds.add(task.id)
      existingManualIdentities.add(externalId)
      existingManualFingerprints.add(fingerprint)
      importedTasks += 1
    }

    // Restore notes after tasks so an imported manual task can also be found by external ID.
    const courseById = new Map(courses.map((course) => [course.id, course]))
    const existingNotes = listStudyNotes(db, false)
    const existingNoteIds = new Set(existingNotes.map((note) => note.id))
    const existingNotePortableIds = new Set(existingNotes.map((note) => note.portableId ?? note.id))
    const noteExternalLinks = noteExternalLinksReader(db, false)
    const existingNoteFingerprints = new Set(
      existingNotes.map((note) =>
        noteFingerprint(
          note.courseId,
          redactBackupText(note.title),
          redactBackupText(note.content),
          noteExternalLinks(note)
        )
      )
    )

    for (const note of payload.notes) {
      const stablePortableId = note.portableId ?? note.id
      if (existingNoteIds.has(note.id) || existingNotePortableIds.has(stablePortableId)) {
        sameOriginNotes += 1
        skippedNotes += 1
        continue
      }
      const courseId = resolveCourseIdForBackup(courses, note.courseExternalId, note.courseName)
      const title = redactBackupText(note.title)
      const content = redactBackupText(note.content)
      const fingerprint = noteFingerprint(courseId, title, content, note)
      if (existingNoteFingerprints.has(fingerprint)) {
        skippedNotes += 1
        continue
      }

      const links = resolveNoteLinks(db, courseId ? courseById.get(courseId) : undefined, note)
      if (
        (note.chapterExternalId && !links.chapterId) ||
        (note.taskExternalId && !links.taskId) ||
        (note.examExternalId && !links.examId) ||
        (note.materialExternalId && !links.materialId)
      ) {
        notesWithMissingLinks += 1
      }
      createStudyNote(
        db,
        {
          courseId,
          ...links,
          title,
          content,
          kind: note.kind,
          tags: note.tags.map(redactBackupText),
          pinned: note.pinned,
          reviewState: note.reviewState
        },
        stablePortableId
      )
      existingNoteIds.add(note.id)
      existingNotePortableIds.add(stablePortableId)
      existingNoteFingerprints.add(fingerprint)
      importedNotes += 1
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
      (payload.settings.scheduleAdjustments ?? []).map(redactAdjustmentLabel)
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

  if (sameOriginNotes > 0) {
    warnings.push(`有 ${sameOriginNotes} 条已存在的同源笔记未覆盖，请核对本地与备份中的修改。`)
  }
  if (notesWithMissingLinks > 0) {
    warnings.push(
      `有 ${notesWithMissingLinks} 条笔记的章节/作业/考试/资料关联尚未在当前工作区找到，同步后可重新关联。`
    )
  }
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
