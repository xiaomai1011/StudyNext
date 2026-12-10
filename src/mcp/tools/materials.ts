import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Task } from '@shared/types'
import {
  matchesMaterialExtension,
  planBatchMaterialDownload
} from '../../main/materials/batch-download'
import { readVerifiedLocalFileSize } from '../../main/materials/local-files'
import type { AgentBridgeClient } from '../bridge-client'
import {
  attachmentLocalFile,
  bestMatches,
  byIdOrQuery,
  courseName,
  matchesCourse,
  materialLocalFile,
  taskRef,
  type VisibleSnapshot
} from '../records'
import {
  bridgeOffline,
  defineTool,
  reportBridgeFailure,
  resolveTargetCourse,
  taskLabels,
  unmatched,
  type ToolContext
} from './context'
import { batchMaterialSchema, text } from './schemas'

const OFFLINE_DOWNLOAD = '该文件尚未下载到本机，且 StudyNext 桌面端未运行，无法自动下载。'

export const materialDownloadTools = [
  defineTool(
    'studynext_download_file',
    'Locate a local material or task attachment, or ask the desktop app to download it.',
    z
      .strictObject({
        kind: z.enum(['material', 'task_attachment']),
        materialId: text.optional(),
        taskId: text.optional(),
        attachmentIndex: z.int().min(0).optional(),
        query: text.optional(),
        waitTimeoutMs: z.int().min(1000).max(120_000).default(45_000)
      })
      .refine(
        ({ kind, materialId, taskId, query }) =>
          kind === 'material' ? materialId || query : taskId || query,
        'Provide materialId or query for a material, or taskId or query for an attachment.'
      ),
    downloadFile,
    {
      anyOf: [
        {
          properties: { kind: { const: 'material' } },
          anyOf: [{ required: ['materialId'] }, { required: ['query'] }]
        },
        {
          properties: { kind: { const: 'task_attachment' } },
          anyOf: [{ required: ['taskId'] }, { required: ['query'] }]
        }
      ]
    }
  ),
  defineTool(
    'studynext_download_course_materials',
    'Download a bounded batch of course materials, or list verified local files offline.',
    batchMaterialSchema,
    downloadCourseMaterials
  )
]

interface DownloadArgs {
  kind: 'material' | 'task_attachment'
  materialId?: string | undefined
  taskId?: string | undefined
  attachmentIndex?: number | undefined
  query?: string | undefined
  courseQuery?: string | undefined
  waitTimeoutMs: number
}

export function resolveFile(args: Omit<DownloadArgs, 'waitTimeoutMs'>, data: VisibleSnapshot) {
  const inCourse = (id: string | null) => {
    if (!args.courseQuery) return true
    const course = data.courseById.get(id ?? '')
    return course !== undefined && matchesCourse(course, args.courseQuery)
  }
  if (args.kind === 'material') {
    const materials = data.materials.filter(
      (material) => material.kind !== 'folder' && inCourse(material.courseId)
    )
    const candidates = byIdOrQuery(materials, args.materialId, args.query, (material) => [
      material.name,
      `${courseName(data, material.courseId) ?? ''} ${material.name}`
    ])
    const material = candidates.length === 1 ? candidates[0] : undefined
    if (!material)
      return {
        found: false as const,
        status: candidates.length ? 'ambiguous' : 'not_found',
        ...unmatched(
          candidates.map((item) => ({
            materialId: item.id,
            filename: item.name,
            courseName: courseName(data, item.courseId)
          }))
        )
      }
    const target = {
      materialId: material.id,
      courseName: courseName(data, material.courseId),
      filename: material.name
    }
    return {
      found: true as const,
      materialId: material.id,
      target,
      local: materialLocalFile(data, material),
      download: (client: AgentBridgeClient, timeout: number) =>
        client.downloadMaterial(material.id, timeout)
    }
  }

  const eligible = data.tasks.filter(
    (task) => inCourse(task.courseId) && (args.taskId || task.attachments.length > 0)
  )
  const attachmentLabels = (task: Task, name: string): string[] => [
    name,
    `${task.title} ${name}`,
    `${courseName(data, task.courseId) ?? ''} ${name}`
  ]
  const tasks = byIdOrQuery(eligible, args.taskId, args.query, (task) => {
    const labels = taskLabels(data, task)
    const index = args.attachmentIndex
    if (index === undefined) {
      return [...labels, ...task.attachments.flatMap(({ name }) => attachmentLabels(task, name))]
    }
    const attachment = task.attachments[index]
    return attachment ? [...labels, ...attachmentLabels(task, attachment.name)] : labels
  })
  const task = tasks.length === 1 ? tasks[0] : undefined
  if (!task)
    return {
      found: false as const,
      status: tasks.length ? 'ambiguous' : 'not_found',
      ...unmatched(tasks.map((item) => taskRef(data, item)))
    }
  const attachments = task.attachments.map((attachment, attachmentIndex) => ({
    attachmentIndex,
    name: attachment.name
  }))
  let candidates = attachments
  if (args.attachmentIndex !== undefined)
    candidates = attachments.filter((item) => item.attachmentIndex === args.attachmentIndex)
  else if (args.query) {
    const matchingNames = bestMatches(attachments, args.query, ({ name }) =>
      attachmentLabels(task, name)
    )
    if (matchingNames.length > 0) candidates = matchingNames
    else if (args.taskId) candidates = []
  }
  const attachment = candidates.length === 1 ? candidates[0] : undefined
  if (!attachment)
    return {
      found: false as const,
      status: candidates.length ? 'ambiguous' : 'not_found',
      taskId: task.id,
      ...unmatched(candidates)
    }
  const { attachmentIndex } = attachment
  const target = {
    taskId: task.id,
    attachmentIndex,
    courseName: courseName(data, task.courseId),
    filename: attachment.name
  }
  return {
    found: true as const,
    materialId: undefined,
    target,
    local: attachmentLocalFile(data, task, attachmentIndex),
    download: (client: AgentBridgeClient, timeout: number) =>
      client.downloadTaskAttachment(task.id, attachmentIndex, timeout)
  }
}

async function downloadFile(args: DownloadArgs, context: ToolContext) {
  const resolved = resolveFile(args, context.snapshot())
  if (!resolved.found) {
    const { found: _found, ...failure } = resolved
    return failure
  }
  // Reuse the same target resolution and download path for both tools.
  const { target, local, download } = resolved
  if (local) return { status: 'already_local', ...target, ...local }
  const result = await context.live((client) => download(client, args.waitTimeoutMs))
  return { ...target, ...downloadResult(context, result) }
}

async function downloadCourseMaterials(
  args: z.infer<typeof batchMaterialSchema>,
  context: ToolContext
) {
  const data = context.snapshot()
  const course = resolveTargetCourse(data, args.courseId, args.courseQuery)
  if (course.error) return course.error
  const { courseQuery: _query, courseId: _id, ...input } = args
  const materials = (input.materialIds?.length === 0 ? [] : data.materials).filter((material) =>
    matchesMaterialExtension(material.name, input.extensions)
  )
  // Send explicit IDs only when provided; otherwise the live workspace applies the same filters.
  // Demo rows cannot be downloaded via the normal material source resolver.
  const online = await context.live((client) =>
    client.downloadCourseMaterials({ ...input, courseId: course.id })
  )
  if (online.ok) return { status: 'ok', ...online.data }
  const message = reportBridgeFailure(context, online)
  const localFiles = materials.flatMap((material) => {
    const file = materialLocalFile(data, material)
    return file
      ? [
          {
            ...file,
            materialId: material.id,
            courseId: material.courseId,
            downloadId: null,
            downloadedAt: ''
          }
        ]
      : []
  })
  const plan = planBatchMaterialDownload({
    materials,
    localFiles,
    activeDownloads: [],
    maxItems: input.limit,
    request: {
      ...(course.id === undefined ? {} : { courseId: course.id }),
      ...(input.folderPath === undefined ? {} : { folderPath: input.folderPath }),
      includeSubfolders: input.includeSubfolders,
      ...(input.materialIds === undefined ? {} : { materialIds: input.materialIds })
    }
  })
  const byId = new Map(localFiles.map((file) => [file.materialId, file]))
  return {
    status: bridgeOffline(online) ? 'bridge_offline' : 'failed',
    ok: false,
    errorCode: online.errorCode,
    message,
    alreadyLocal: plan.skipped
      .filter((item) => item.reason === 'already_local')
      .slice(0, args.limit)
      .map(({ materialId }) => {
        const file = byId.get(materialId)!
        return {
          status: 'already_local',
          materialId,
          filename: file.filename,
          savePath: file.savePath,
          fileSize: file.fileSize
        }
      }),
    completed: [],
    inProgress: [],
    failed: [],
    skipped: plan.skipped.filter((item) => item.reason !== 'already_local')
  }
}

export function downloadResult(
  context: ToolContext,
  result: Awaited<ReturnType<AgentBridgeClient['downloadMaterial']>>
) {
  if (result.ok) {
    const { status, filename, savePath, fileSize } = result.data
    if (
      (status === 'completed' || status === 'already_local') &&
      (!savePath || !isAbsolute(savePath) || readVerifiedLocalFileSize(savePath) === null)
    ) {
      const message = '下载文件已移动或不存在，无法确认本地路径。'
      context.warn(message)
      return { status: 'failed', errorCode: 'LOCAL_FILE_MISSING', message }
    }
    return {
      status,
      filename,
      savePath,
      fileSize,
      ...('downloadId' in result.data ? { downloadId: result.data.downloadId } : {}),
      ...('error' in result.data ? { error: result.data.error } : {})
    }
  }
  if (bridgeOffline(result)) {
    context.warn(OFFLINE_DOWNLOAD)
    return { status: 'bridge_offline', message: OFFLINE_DOWNLOAD }
  }
  return {
    status: 'failed',
    httpStatus: result.status,
    errorCode: result.errorCode,
    message: reportBridgeFailure(context, result)
  }
}
