import { z } from 'zod'
import { OBJECT_ID_PATTERN } from '../../main/integrations/chaoxing/cookie-api/http'

export const text = z.string().trim().min(1)
export const date = z.iso.date().describe('Local calendar date (YYYY-MM-DD)')
export const includeDemo = z.boolean().default(false)
export const sourceFilter = z.enum(['all', 'chaoxing', 'unipus']).default('all')
export const courseQuery = text
  .optional()
  .describe('Substring of the course name, teacher, or class')
export const limit = (max: number, defaultValue: number) =>
  z.int().min(1).max(max).default(defaultValue)
export const taskScope = z.enum([
  'actionable',
  'all',
  'overdue',
  'upcoming',
  'submitted',
  'reviewed',
  'archived'
])

const entityId = z.string().trim().min(1).max(120)
const chapterObjectId = z.string().trim().regex(OBJECT_ID_PATTERN)
export const chapterResourceSelection = {
  courseId: entityId.optional(),
  courseQuery,
  objectId: chapterObjectId.optional(),
  sectionNumber: text.max(120).optional()
}
export const batchMaterialSchema = z.strictObject({
  courseId: entityId.optional(),
  courseQuery,
  folderPath: z.string().trim().max(1000).optional(),
  includeSubfolders: z.boolean().default(true),
  extensions: z
    .array(
      z
        .string()
        .trim()
        .regex(/^\.?[a-z0-9]+$/i)
        .max(20)
    )
    .max(20)
    .optional(),
  materialIds: z.array(entityId).max(50).optional(),
  sourceScope: z.enum(['materials', 'chapter_resources', 'all']).default('materials'),
  objectIds: z.array(chapterObjectId).max(50).optional(),
  skipExisting: z.boolean().default(true),
  limit: limit(50, 20),
  waitTimeoutMs: z.int().min(0).max(60_000).default(15_000)
})
export const contentSchema = z
  .strictObject({
    kind: z.enum(['material', 'task_attachment', 'chapter_resource']).default('material'),
    ...chapterResourceSelection,
    materialId: entityId.optional(),
    taskId: entityId.optional(),
    attachmentIndex: z.int().min(0).optional(),
    query: text.optional(),
    pageStart: z.int().min(1).default(1),
    charOffset: z.int().min(0).default(0),
    force: z.boolean().default(false),
    pageEnd: z.int().min(1).optional(),
    maxChars: z.int().min(1000).max(40_000).default(16_000),
    downloadIfMissing: z.boolean().default(false)
  })
  .refine(
    (args) =>
      args.query ||
      (args.kind === 'material'
        ? args.materialId
        : args.kind === 'task_attachment'
          ? args.taskId
          : args.objectId),
    'Provide query or the corresponding materialId, taskId, or objectId.'
  )
  .refine(
    ({ pageEnd, pageStart }) => pageEnd === undefined || pageEnd >= pageStart,
    'pageEnd must not precede pageStart.'
  )
export const materialSearchSchema = z.strictObject({
  query: text.max(200),
  courseId: entityId.optional(),
  courseQuery,
  materialId: entityId.optional(),
  limit: limit(50, 15),
  indexMissing: z.boolean().default(false)
})
export const upsertNoteSchema = z.strictObject({
  noteId: entityId.optional(),
  expectedRevision: z.int().min(1).optional(),
  courseId: entityId.optional(),
  courseQuery,
  chapterId: entityId.optional(),
  taskId: entityId.optional(),
  examId: entityId.optional(),
  materialId: entityId.optional(),
  title: text.max(120),
  content: z.string().max(100_000),
  kind: z.enum(['lecture', 'review', 'draft', 'mistake']).optional(),
  tags: z.array(text.max(24)).max(12).optional(),
  pinned: z.boolean().optional(),
  reviewState: z.enum(['none', 'to_review', 'mastered']).optional()
})
