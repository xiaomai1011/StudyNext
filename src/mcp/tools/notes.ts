import { z } from 'zod'
import { sanitizeTextForAgent } from '@shared/agent-text'
import { includesText, noteCourseMatches, noteInfo } from '../records'
import {
  bridgeOffline,
  defineTool,
  reportBridgeFailure,
  resolveTargetCourse,
  ToolError,
  type ToolContext
} from './context'
import { courseQuery, includeDemo, limit, text, upsertNoteSchema } from './schemas'

export const listNotesTool = defineTool(
  'studynext_list_notes',
  'Read Markdown study notes and their links to courses, chapters, tasks, and exams.',
  z.strictObject({
    courseQuery,
    query: text.optional(),
    reviewState: z.enum(['all', 'to_review', 'mastered', 'none']).default('all'),
    includeContent: z.boolean().default(true),
    limit: limit(100, 30),
    includeDemo
  }),
  (args, context) => {
    const data = context.snapshot()
    const notes = data.studyNotes
      .filter(
        (note) =>
          (args.reviewState === 'all' || note.reviewState === args.reviewState) &&
          (!args.courseQuery || noteCourseMatches(data, note, args.courseQuery)) &&
          (!args.query ||
            includesText(
              args.query,
              sanitizeTextForAgent(note.title),
              sanitizeTextForAgent(note.content),
              ...note.tags.map(sanitizeTextForAgent)
            ))
      )
      .slice(0, args.limit)
      .map((note) => noteInfo(data, note, args.includeContent))
    return { notes }
  }
)

export const upsertStudyNoteTool = defineTool(
  'studynext_upsert_study_note',
  'Create a study note or update an Agent-managed note, if explicitly enabled in StudyNext.',
  upsertNoteSchema,
  upsertStudyNote
)

async function upsertStudyNote(args: z.infer<typeof upsertNoteSchema>, context: ToolContext) {
  const { noteId, expectedRevision, courseId, courseQuery: query, ...fields } = args
  const course = resolveTargetCourse(context.snapshot(), courseId, query)
  if (course.error) return course.error
  const response = await context.live((client) =>
    client.upsertStudyNote(noteId, {
      ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
      ...(noteId === undefined
        ? {
            kind: fields.kind ?? 'review',
            reviewState: fields.reviewState ?? 'to_review',
            tags: fields.tags ?? []
          }
        : {}),
      ...(noteId !== undefined && expectedRevision !== undefined ? { expectedRevision } : {}),
      ...(course.id === undefined ? {} : { courseId: course.id })
    })
  )
  if (response.ok)
    return { status: noteId === undefined ? 'created' : 'updated', note: response.data }
  const messages: Record<string, string> = {
    AGENT_NOTE_WRITE_DISABLED: '请在 StudyNext 设置中开启「允许本地 Agent 写入笔记」。',
    AGENT_NOTE_MANUAL_PROTECTED: '该笔记由用户手动创建或已手动编辑，不能由 Agent 覆盖。',
    WORKSPACE_READ_ONLY: '当前工作区只读，不能写入笔记。',
    NOTE_NOT_FOUND: '笔记不存在或已被删除。',
    NOTE_CONFLICT: '该笔记已被更新，请重新读取最新版本后再提交更新。'
  }
  throw new ToolError(
    bridgeOffline(response) ? 'BRIDGE_OFFLINE' : response.errorCode,
    messages[response.errorCode] ?? reportBridgeFailure(context, response)
  )
}
