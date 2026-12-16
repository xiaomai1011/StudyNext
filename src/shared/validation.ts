import { z } from 'zod'
import { MAX_JWXT_TRUSTED_DOMAINS } from './constants'
import {
  normalizeJwxtBaseUrl,
  normalizeJwxtLoginEntryUrl,
  normalizeJwxtTrustedDomains
} from './jwxt-url'
import { EXTERNAL_CONNECTOR_IDS } from './platform-connector'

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

const scheduleAdjustmentSchema = z
  .object({
    id: z.string().trim().min(1).max(80),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, '调整日期格式需为 YYYY-MM-DD'),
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
    label: z.string().trim().min(1, '请输入调休/停课说明').max(80)
  })
  .strict()

export const jwxtBaseUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((raw, ctx) => {
    if (!raw) return ''
    const result = normalizeJwxtBaseUrl(raw)
    if (result.ok) return result.baseUrl
    ctx.addIssue({ code: 'custom', message: result.error })
    return z.NEVER
  })

export const jwxtLoginEntryUrlSchema = z
  .string()
  .max(2048)
  .transform((raw, ctx) => {
    if (raw === '') return ''
    const result = normalizeJwxtLoginEntryUrl(raw)
    if (result.ok) return result.url
    ctx.addIssue({ code: 'custom', message: result.error })
    return z.NEVER
  })
  .pipe(z.string().max(2048))

export const jwxtAdapterOverrideSchema = z
  .enum(['zfsoft', 'qzdata', 'kingosoft', 'eams', 'generic'])
  .nullable()

export const jwxtTrustedDomainsSchema = z
  .array(
    z
      .string()
      .max(253)
      .refine(
        (value) => normalizeJwxtTrustedDomains([value]).length === 1,
        '教务系统信任域名格式无效'
      )
  )
  .max(MAX_JWXT_TRUSTED_DOMAINS)
  .transform(normalizeJwxtTrustedDomains)

export const settingsPatchSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']).optional(),
    closeToTray: z.boolean().optional(),
    launchAtLogin: z.boolean().optional(),
    autoCheckUpdates: z.boolean().optional(),
    notificationsEnabled: z.boolean().optional(),
    defaultReminderOffsets: z.array(z.number().int().min(5).max(43200)).max(12).optional(),
    calendarWeekStartsOn: z.union([z.literal(0), z.literal(1)]).optional(),
    catchUpMissedReminders: z.boolean().optional(),
    trustedSsoDomains: z.array(ssoDomain).max(20, '最多配置 20 个 SSO 域名').optional(),
    downloadDirectory: z.string().trim().max(500).optional(),
    autoRefreshMinutes: z.number().int().min(0).max(60).optional(),
    unipusAutoSyncEnabled: z.boolean().optional(),
    jwxtBaseUrl: jwxtBaseUrlSchema.optional(),
    jwxtLoginEntryUrl: jwxtLoginEntryUrlSchema.optional(),
    jwxtTrustedDomains: jwxtTrustedDomainsSchema.optional(),
    jwxtAllowAgentAcademicRead: z.boolean().optional(),
    jwxtHideGrades: z.boolean().optional(),
    jwxtAdapterOverride: jwxtAdapterOverrideSchema.optional(),
    agentNoteWriteEnabled: z.boolean().optional(),
    uiZoom: z.number().min(0.75).max(1.35).optional(),
    scheduleAdjustments: z
      .array(scheduleAdjustmentSchema)
      .max(60, '最多配置 60 条课表调休规则')
      .optional()
  })
  .strict()

const unipusSyncFields = z.object({ force: z.boolean().optional() }).strict()
export const unipusSyncSchema = unipusSyncFields.optional()
export const unipusSyncIpcSchema = unipusSyncFields
  .extend({ reason: z.enum(['manual', 'auto']).optional() })
  .optional()
export const unipusLogoutSchema = z
  .object({ clearLocalData: z.boolean().optional() })
  .strict()
  .optional()

const nullableIsoDate = z.iso.datetime().nullable()
const unipusCount = z.number().int().nonnegative()
export const unipusLoginDetectedEventSchema = z.object({
  source: z.literal('view').optional(),
  outcome: z.enum(['authenticated', 'error']),
  status: z.object({
    authState: z.enum(['unknown', 'logged_out', 'authenticated', 'expired']),
    connection: z.literal('web_session'),
    syncState: z.enum(['not_configured', 'syncing', 'success', 'partial', 'failure']),
    message: z.string(),
    displayName: z.string().nullable(),
    school: z.string().nullable(),
    accountBound: z.boolean(),
    userDisconnected: z.boolean(),
    checkedAt: nullableIsoDate,
    lastAttemptAt: nullableIsoDate,
    lastSyncAt: nullableIsoDate,
    lastCompleteSyncAt: nullableIsoDate,
    lastOutcome: z.enum(['success', 'partial', 'failure', 'cancelled']).nullable(),
    consecutiveFailures: unipusCount,
    nextRetryAt: nullableIsoDate,
    syncedCourses: unipusCount,
    syncedTasks: unipusCount,
    syncedChapters: unipusCount,
    syncedExams: unipusCount,
    syncedNotices: unipusCount,
    syncedMaterials: unipusCount,
    failedSections: unipusCount,
    warnings: z.array(z.string())
  }),
  accountBound: z.boolean(),
  error: z.string().nullable().optional()
})

export const externalConnectorIdSchema = z.enum(EXTERNAL_CONNECTOR_IDS)

export const externalConnectorConfigureSchema = z
  .object({
    baseUrl: z.string().trim().max(2048).optional(),
    presetId: z.string().trim().max(40).optional(),
    apiToken: z.string().max(512).optional(),
    clearToken: z.boolean().optional(),
    autoSyncEnabled: z.boolean().optional(),
    label: z.string().trim().max(80).optional()
  })
  .strict()

export const externalConnectorLogoutSchema = z
  .object({ clearLocalData: z.boolean().optional() })
  .strict()
  .optional()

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

const noteFieldsSchema = z
  .object({
    courseId: z.string().trim().min(1).max(120).nullable(),
    chapterId: optionalEntityId,
    taskId: optionalEntityId,
    examId: optionalEntityId,
    materialId: optionalEntityId,
    title: z.string().trim().min(1, '请输入笔记标题').max(120, '笔记标题不能超过 120 字'),
    content: z.string().max(100_000, '笔记正文不能超过 100,000 字'),
    kind: z.enum(['lecture', 'review', 'draft', 'mistake']),
    tags: z.array(studyNoteTag).max(12, '单篇笔记最多添加 12 个标签'),
    pinned: z.boolean().optional(),
    reviewState: z.enum(['none', 'to_review', 'mastered']).optional(),
    expectedRevision: z.number().int().min(1).optional()
  })
  .strict()

export const studyNoteUpsertSchema = noteFieldsSchema.extend({
  content: noteFieldsSchema.shape.content.default(''),
  kind: noteFieldsSchema.shape.kind.default('lecture'),
  tags: noteFieldsSchema.shape.tags.default([])
})

export const studyNotePatchSchema = noteFieldsSchema
  .partial()
  .refine(({ expectedRevision: _expectedRevision, ...fields }) =>
    Object.values(fields).some((field) => field !== undefined)
  )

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

export const scheduleIcsExportSchema = z
  .object({
    courseId: z.string().trim().min(1).max(120).nullable().optional(),
    semester: z.string().trim().min(1).max(120).nullable().optional(),
    reminderMinutes: z.number().int().min(0).max(1440).nullable().optional()
  })
  .strict()
  .optional()

export const activityCourseKeySchema = z
  .string()
  .trim()
  .regex(/^\d{1,20}:\d{1,20}$/, '课程活动标识格式无效')

export const activityIgnoreSchema = z
  .object({
    courseKey: activityCourseKeySchema,
    ignored: z.boolean()
  })
  .strict()

export const ananasObjectIdSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{8,64}$/, '课件对象 ID 无效')

export const batchMaterialDownloadSchema = z
  .object({
    courseId: z.string().trim().min(1).max(120).nullable().optional(),
    folderPath: z.string().trim().max(400).nullable().optional(),
    materialIds: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
    includeSubfolders: z.boolean().optional()
  })
  .strict()

const homeworkLocalFileSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    filePath: z.string().trim().min(1).max(1024),
    name: z.string().trim().min(1).max(260),
    sizeBytes: z
      .number()
      .int()
      .min(0)
      .max(500 * 1024 * 1024),
    exists: z.boolean().optional()
  })
  .strict()

const homeworkQuestionAnswerSchema = z
  .object({
    questionKey: z.string().trim().min(1).max(120),
    questionIndex: z.number().int().min(1).max(200),
    contentMarkdown: z.string().max(100_000, '单题正文不能超过 100,000 字'),
    writeMode: z.enum(['replace', 'append']),
    files: z.array(homeworkLocalFileSchema).max(20, '单题最多添加 20 个附件')
  })
  .strict()

export const homeworkSubmissionDraftUpsertSchema = z
  .object({
    answers: z.array(homeworkQuestionAnswerSchema).max(50, '单份作业最多保存 50 道主观题草稿'),
    autoSaveCloudDraft: z.boolean(),
    sourceNoteId: z.string().trim().min(1).max(120).nullable().optional()
  })
  .strict()

export const homeworkDroppedFilePathsSchema = z
  .array(z.string().trim().min(1).max(1024))
  .max(20, '单次最多拖拽 20 个附件')

export const homeworkStageRequestSchema = z
  .object({
    taskId: z.string().trim().min(1).max(120),
    confirmedReview: z.boolean().optional(),
    reviewedFingerprint: z.string().trim().min(1).max(200).optional(),
    autoSaveCloudDraft: z.boolean(),
    answers: z
      .array(
        z
          .object({
            questionKey: z.string().trim().min(1).max(120),
            contentMarkdown: z.string().max(100_000),
            writeMode: z.enum(['replace', 'append']),
            fileIds: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
            filePaths: z.array(z.string().trim().min(1).max(1024)).max(20).optional()
          })
          .strict()
      )
      .max(50)
  })
  .strict()

export type ParsedTaskUpsert = z.infer<typeof taskUpsertSchema>
