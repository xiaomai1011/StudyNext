import { z } from 'zod'
import { WorkspaceReadError } from './reader'
import { sanitizeAgentResult, type Freshness } from './sanitize'
import { briefingAndTaskTools } from './tools/briefing-tasks'
import {
  createContext,
  defineTool,
  ToolError,
  unavailableFreshness,
  type ToolContext,
  type ToolDefinition,
  type ToolOptions
} from './tools/context'
import { courseRecordTools, getActivitiesTool } from './tools/courses-records'
import { materialContentTools } from './tools/material-content'
import { materialDownloadTools } from './tools/materials'
import { listNotesTool, upsertStudyNoteTool } from './tools/notes'
import { refreshDataTool } from './tools/sync'
import { WorkspaceResolutionError } from './workspace'

const tools = [
  ...briefingAndTaskTools,
  ...courseRecordTools,
  listNotesTool,
  getActivitiesTool,
  refreshDataTool,
  ...materialDownloadTools,
  ...materialContentTools,
  upsertStudyNoteTool,
  defineTool(
    'studynext_get_academic_summary',
    'Read cached JWXT grades, weighted GPA and credit progress, only if explicitly enabled in StudyNext.',
    z.strictObject({}),
    (_args, context) => context.academicSummary(),
    {},
    false
  )
]

export const toolDefinitions: ToolDefinition[] = tools.map(({ definition }) => definition)

// Keep the existing tools/list contract while accepting the platform-neutral names.
const toolAliases = new Map<string, { name: string; args: Record<string, unknown> }>([
  ['get_academic_summary', { name: 'studynext_get_academic_summary', args: {} }],
  ['studynext_get_today_brief', { name: 'studynext_get_briefing', args: {} }],
  ['studynext_list_exams', { name: 'studynext_list_exams_and_notices', args: { type: 'exams' } }],
  [
    'studynext_list_notices',
    { name: 'studynext_list_exams_and_notices', args: { type: 'notices' } }
  ],
  ['studynext_list_materials', { name: 'studynext_list_courses', args: { type: 'materials' } }],
  ['studynext_get_course_overview', { name: 'studynext_list_courses', args: { type: 'overview' } }],
  ['studynext_get_sync_status', { name: 'studynext_refresh_data', args: { scope: 'status' } }]
])

function isToolErrorResult(name: string, result: object): boolean {
  return (
    (name === 'studynext_download_file' || name === 'studynext_download_course_materials') &&
    'status' in result &&
    result.status === 'bridge_offline'
  )
}

export function createToolRegistry(options: ToolOptions) {
  return {
    definitions: toolDefinitions,
    async call(
      name: string,
      input?: unknown,
      signal?: AbortSignal
    ): Promise<{ result: unknown; isError: boolean }> {
      const alias = toolAliases.get(name)
      const tool = tools.find(({ definition }) => definition.name === (alias?.name ?? name))
      const args =
        alias &&
        (input === undefined ||
          (input !== null && typeof input === 'object' && !Array.isArray(input)))
          ? { ...input, ...alias.args }
          : input
      let context: ToolContext | undefined
      try {
        if (!tool) throw new ToolError('UNKNOWN_TOOL', 'Unknown tool.')
        const result = await tool.call(
          args,
          (demo) => (context = createContext(options, demo, signal))
        )
        return {
          result: sanitizeAgentResult(
            result,
            '',
            tool.definition.name === 'studynext_read_material_content'
          ),
          isError: isToolErrorResult(tool.definition.name, result)
        }
      } catch (error) {
        const details =
          error instanceof ToolError
            ? {
                code: error.code,
                message: error.message,
                ...(error.issues ? { issues: error.issues } : {})
              }
            : error instanceof WorkspaceReadError || error instanceof WorkspaceResolutionError
              ? { code: 'WORKSPACE_UNAVAILABLE', message: error.message }
              : { code: 'TOOL_FAILED', message: '无法读取或刷新当前 StudyNext 工作区，请重试。' }
        let freshness: Freshness | undefined
        try {
          freshness = await (context ?? createContext(options, false, signal)).freshness()
        } catch {
          // A missing, corrupt, or changing workspace must still yield a structured error.
        }
        freshness ??= unavailableFreshness(options)
        return { result: sanitizeAgentResult({ error: details, freshness }), isError: true }
      }
    }
  }
}

export type ToolRegistry = ReturnType<typeof createToolRegistry>
