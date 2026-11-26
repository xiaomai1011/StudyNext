import { z } from 'zod'

const isoTimestamp = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)), '时间格式无效')

const taskTitle = z.string().trim().min(1, '请输入任务标题').max(120, '任务标题不能超过 120 字')
const description = z.string().max(4000, '任务描述不能超过 4000 字').default('')
const courseId = z.string().uuid().nullable()
const reminderOffsets = z
  .array(
    z
      .number()
      .int()
      .min(5)
      .max(60 * 24 * 30)
  )
  .max(12, '每个任务最多设置 12 条提醒')
  .default([])

const ssoDomain = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'SSO 域名格式无效')
  .max(253, 'SSO 域名过长')
  .refine(
    (value) =>
      /^(?=.{3,253}$)(?!-)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value),
    'SSO 域名格式无效'
  )

export const taskUpsertSchema = z
  .object({
    title: taskTitle,
    description,
    courseId,
    priority: z.enum(['high', 'medium', 'low']),
    kind: z.enum(['homework', 'exam', 'reading', 'activity', 'other']),
    dueAt: isoTimestamp,
    reminderOffsets,
    status: z.enum(['todo', 'done']).optional()
  })
  .strict()

export const taskIdSchema = z.string().uuid()

export const settingsPatchSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']).optional(),
    closeToTray: z.boolean().optional(),
    launchAtLogin: z.boolean().optional(),
    notificationsEnabled: z.boolean().optional(),
    defaultReminderOffsets: z.array(z.number().int().min(5).max(43200)).max(12).optional(),
    calendarWeekStartsOn: z.union([z.literal(0), z.literal(1)]).optional(),
    catchUpMissedReminders: z.boolean().optional(),
    trustedSsoDomains: z.array(ssoDomain).max(20, '最多配置 20 个 SSO 域名').optional(),
    downloadDirectory: z.string().trim().max(500).optional(),
    autoRefreshMinutes: z.number().int().min(0).max(60).optional(),
    uiZoom: z.number().min(0.75).max(1.35).optional()
  })
  .strict()

export const favoriteSchema = z.object({ id: z.string().uuid(), favorite: z.boolean() }).strict()

export const importPayloadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    content: z
      .string()
      .min(1, '文件为空')
      .max(2 * 1024 * 1024, '导入文件不能超过 2 MB')
  })
  .strict()

export const studyPointStatusSchema = z
  .object({ id: z.string().uuid(), completed: z.boolean() })
  .strict()

const optionalEntityId = z.string().trim().min(1).max(120).nullable().optional()

const studyNoteTag = z.string().trim().min(1, '标签不能为空').max(24, '单个标签不能超过 24 字')

export const studyNoteIdSchema = z.string().trim().min(1).max(120)

export const studyNoteUpsertSchema = z
  .object({
    courseId: z.string().trim().min(1).max(120).nullable(),
    chapterId: optionalEntityId,
    taskId: optionalEntityId,
    examId: optionalEntityId,
    materialId: optionalEntityId,
    title: z.string().trim().min(1, '请输入笔记标题').max(120, '笔记标题不能超过 120 字'),
    content: z.string().max(100_000, '笔记正文不能超过 100,000 字').default(''),
    kind: z.enum(['lecture', 'review', 'draft', 'mistake']).default('lecture'),
    tags: z.array(studyNoteTag).max(12, '单篇笔记最多添加 12 个标签').default([]),
    pinned: z.boolean().optional(),
    reviewState: z.enum(['none', 'to_review', 'mastered']).optional()
  })
  .strict()

export const studyNoteExportSchema = z
  .object({
    suggestedName: z.string().trim().min(1, '请指定导出文件名').max(160),
    content: z.string().max(500_000, '导出内容过长')
  })
  .strict()

export type ParsedStudyNoteUpsert = z.infer<typeof studyNoteUpsertSchema>

export const entryInputSchema = z
  .object({
    label: z.string().trim().min(1, '请输入入口名称').max(40),
    description: z.string().trim().max(120).default(''),
    url: z.string().trim().url('请输入有效 URL').max(2048),
    kind: z.enum(['home', 'course', 'task', 'exam', 'notice', 'calendar', 'custom'])
  })
  .strict()

export type ParsedTaskUpsert = z.infer<typeof taskUpsertSchema>
