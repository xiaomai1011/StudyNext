import { z } from 'zod'
import { DEFAULT_SETTINGS, UI_ZOOM_MAX, UI_ZOOM_MIN } from './constants'
import { validateScheduleAdjustment } from './schedule-rules'
import type {
  AppSettings,
  ScheduleAdjustment,
  StudyNoteKind,
  StudyNoteReviewState,
  TaskKind,
  TaskPriority,
  TaskStatus
} from './types'

export const PERSONAL_BACKUP_FORMAT = 'studynext-backup-v1' as const
export const MAX_PERSONAL_BACKUP_BYTES = 10 * 1024 * 1024

export interface PersonalBackupNote {
  id: string
  portableId?: string | null
  chapterExternalId?: string | null
  taskExternalId?: string | null
  examExternalId?: string | null
  materialExternalId?: string | null
  title: string
  content: string
  kind: StudyNoteKind
  tags: string[]
  pinned: boolean
  reviewState: StudyNoteReviewState
  courseExternalId: string | null
  courseName: string | null
  createdAt: string
  updatedAt: string
}

export interface PersonalBackupManualTask {
  id: string
  portableId?: string | null
  title: string
  description: string
  courseExternalId: string | null
  courseName: string | null
  priority: TaskPriority
  kind: TaskKind
  status: TaskStatus
  dueAt: string
  reminderOffsets: number[]
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export type PortableBackupSettings = Pick<
  AppSettings,
  | 'theme'
  | 'closeToTray'
  | 'notificationsEnabled'
  | 'defaultReminderOffsets'
  | 'calendarWeekStartsOn'
  | 'catchUpMissedReminders'
  | 'autoCheckUpdates'
  | 'autoRefreshMinutes'
  | 'uiZoom'
  | 'scheduleAdjustments'
> &
  Partial<Pick<AppSettings, 'unipusAutoSyncEnabled'>>

export interface PersonalBackupPayload {
  format: typeof PERSONAL_BACKUP_FORMAT
  exportedAt: string
  appVersion: string
  notes: PersonalBackupNote[]
  manualTasks: PersonalBackupManualTask[]
  archivedPlatformTaskExternalIds: string[]
  archivedUnipusTaskExternalIds?: string[]
  settings: PortableBackupSettings
}

export interface PersonalBackupExportResult {
  saved: boolean
  path?: string
  noteCount: number
  taskCount: number
  adjustmentCount: number
}

export interface PersonalBackupImportResult {
  cancelled?: boolean
  importedNotes: number
  skippedNotes: number
  importedTasks: number
  skippedTasks: number
  restoredArchives: number
  mergedAdjustments: number
  settingsApplied: boolean
  warnings: string[]
}

const isoDateString = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => Number.isFinite(Date.parse(v)), '无效的时间格式')

const portableIdSchema = z.string().trim().min(1).max(120).nullable().optional()
const noteLinkExternalIdSchema = z.string().min(1).max(200).nullable().optional()

const personalBackupNoteSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    portableId: portableIdSchema,
    chapterExternalId: noteLinkExternalIdSchema,
    taskExternalId: noteLinkExternalIdSchema,
    examExternalId: noteLinkExternalIdSchema,
    materialExternalId: noteLinkExternalIdSchema,
    content: z.string().max(200_000),
    kind: z.enum(['lecture', 'review', 'draft', 'mistake']),
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    pinned: z.boolean(),
    reviewState: z.enum(['none', 'to_review', 'mastered']),
    courseExternalId: z.string().trim().max(160).nullable(),
    courseName: z.string().trim().max(160).nullable(),
    createdAt: isoDateString,
    updatedAt: isoDateString
  })
  .strict()

const personalBackupManualTaskSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(200),
    portableId: portableIdSchema,
    description: z.string().max(10_000),
    courseExternalId: z.string().trim().max(160).nullable(),
    courseName: z.string().trim().max(160).nullable(),
    priority: z.enum(['high', 'medium', 'low']),
    kind: z.enum(['homework', 'exam', 'reading', 'activity', 'other']),
    status: z.enum(['todo', 'done']),
    dueAt: isoDateString,
    reminderOffsets: z.array(z.number().int().min(5).max(43_200)).max(12),
    archivedAt: isoDateString.nullable().optional().default(null),
    createdAt: isoDateString,
    updatedAt: isoDateString
  })
  .strict()

const scheduleAdjustmentBackupSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    kind: z.enum(['holiday', 'swap']),
    sourceWeekday: z
      .union([
        z.literal(1),
        z.literal(2),
        z.literal(3),
        z.literal(4),
        z.literal(5),
        z.literal(6),
        z.literal(7)
      ])
      .nullable()
      .optional(),
    sourceWeek: z.number().int().min(1).max(60).nullable().optional(),
    label: z.string().trim().min(1).max(80)
  })
  .strict()
  .transform((item, ctx): ScheduleAdjustment => {
    const validated = validateScheduleAdjustment(item)
    if (!validated) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '无效的调休规则' })
      return z.NEVER
    }
    return validated
  })

const portableSettingsSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']),
    closeToTray: z.boolean(),
    notificationsEnabled: z.boolean(),
    defaultReminderOffsets: z.array(z.number().int().min(5).max(43_200)).max(12),
    calendarWeekStartsOn: z.union([z.literal(0), z.literal(1)]),
    catchUpMissedReminders: z.boolean(),
    autoCheckUpdates: z.boolean().optional().default(DEFAULT_SETTINGS.autoCheckUpdates),
    autoRefreshMinutes: z.number().int().min(0).max(180),
    unipusAutoSyncEnabled: z.boolean().optional(),
    // Legacy backups may carry this field; never copy it to portable settings.
    agentNoteWriteEnabled: z.boolean().optional(),
    uiZoom: z.number().min(UI_ZOOM_MIN).max(UI_ZOOM_MAX),
    scheduleAdjustments: z.array(scheduleAdjustmentBackupSchema).max(200).optional()
  })
  .strict()

export const personalBackupSchema = z
  .object({
    format: z.literal(PERSONAL_BACKUP_FORMAT),
    exportedAt: isoDateString,
    appVersion: z.string().trim().min(1).max(40),
    notes: z.array(personalBackupNoteSchema).max(2000),
    manualTasks: z.array(personalBackupManualTaskSchema).max(2000),
    archivedPlatformTaskExternalIds: z.array(z.string().trim().min(1).max(200)).max(2000),
    archivedUnipusTaskExternalIds: z.array(z.string().trim().min(1).max(200)).max(2000).optional(),
    settings: portableSettingsSchema
  })
  .strict()

/** Use the import path to reject exports that could not be restored. */
export function serializePersonalBackup(payload: PersonalBackupPayload): string {
  const serialized = JSON.stringify(payload, null, 2)
  parsePersonalBackupJson(serialized)
  return serialized
}

export function parsePersonalBackupJson(rawText: string): PersonalBackupPayload {
  if (new TextEncoder().encode(rawText).byteLength > MAX_PERSONAL_BACKUP_BYTES) {
    throw new Error('备份文件超过 10 MB 上限，已拒绝导入。')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式。')
  }
  const checked = personalBackupSchema.safeParse(parsed)
  if (!checked.success) {
    const first = checked.error.issues[0]
    throw new Error(
      `备份文件格式不匹配（需为 ${PERSONAL_BACKUP_FORMAT}）：${first?.message ?? '字段校验失败'}`
    )
  }
  const data = checked.data
  return {
    format: data.format,
    exportedAt: data.exportedAt,
    appVersion: data.appVersion,
    notes: data.notes.map(
      ({
        portableId,
        chapterExternalId,
        taskExternalId,
        examExternalId,
        materialExternalId,
        ...note
      }) => ({
        ...note,
        ...(portableId !== undefined ? { portableId } : {}),
        ...(chapterExternalId !== undefined ? { chapterExternalId } : {}),
        ...(taskExternalId !== undefined ? { taskExternalId } : {}),
        ...(examExternalId !== undefined ? { examExternalId } : {}),
        ...(materialExternalId !== undefined ? { materialExternalId } : {})
      })
    ),
    manualTasks: data.manualTasks.map(({ portableId, ...task }) => ({
      ...task,
      ...(portableId !== undefined ? { portableId } : {}),
      archivedAt: task.archivedAt ?? null
    })),
    archivedPlatformTaskExternalIds: data.archivedPlatformTaskExternalIds,
    ...(data.archivedUnipusTaskExternalIds
      ? { archivedUnipusTaskExternalIds: data.archivedUnipusTaskExternalIds }
      : {}),
    settings: {
      theme: data.settings.theme,
      closeToTray: data.settings.closeToTray,
      notificationsEnabled: data.settings.notificationsEnabled,
      defaultReminderOffsets: data.settings.defaultReminderOffsets,
      calendarWeekStartsOn: data.settings.calendarWeekStartsOn,
      catchUpMissedReminders: data.settings.catchUpMissedReminders,
      autoCheckUpdates: data.settings.autoCheckUpdates,
      autoRefreshMinutes: data.settings.autoRefreshMinutes,
      ...(data.settings.unipusAutoSyncEnabled !== undefined
        ? { unipusAutoSyncEnabled: data.settings.unipusAutoSyncEnabled }
        : {}),
      uiZoom: data.settings.uiZoom,
      ...(data.settings.scheduleAdjustments !== undefined
        ? { scheduleAdjustments: data.settings.scheduleAdjustments }
        : {})
    }
  }
}
