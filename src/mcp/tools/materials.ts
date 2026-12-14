import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { Task } from '@shared/types'
import { OBJECT_ID_PATTERN } from '../../main/integrations/chaoxing/cookie-api/http'
import type { DownloadOutcome } from '../../main/agent-bridge/types'
import {
  matchesMaterialExtension,
  planBatchMaterialDownload
} from '../../main/materials/batch-download'
import { readVerifiedLocalFileSize } from '../../main/materials/local-files'
import type { AgentBridgeClient, BridgeFailure } from '../bridge-client'
import {
  attachmentLocalFile,
  bestMatches,
  byIdOrQuery,
  chapterResourceLocalFile,
  courseRef,
  courseName,
  matchesCourse,
  materialLocalFile,
  taskRef,
  type VisibleSnapshot
} from '../records'
import {
  bridgeOffline,
  courseMatches,
  defineTool,
  OFFLINE_REFRESH,
  reportBridgeFailure,
  resolveTargetCourse,
  taskLabels,
  unmatched,
  type ToolContext
} from './context'
import { batchMaterialSchema, chapterResourceSelection, text } from './schemas'

const OFFLINE_DOWNLOAD = '该文件尚未下载到本机，且 StudyNext 桌面端未运行，无法自动下载。'
const OFFLINE_DOWNLOAD_STATUS = {
  status: 'bridge_offline',
  needsBridge: true,
  errorCode: 'BRIDGE_OFFLINE'
} as const

function resolveBatchStatus(data: {
  ok: boolean
  failed: readonly unknown[]
  completed: readonly unknown[]
  alreadyLocal: readonly unknown[]
  inProgress: readonly unknown[]
}): 'ok' | 'partial' | 'failed' {
  if (data.failed.length === 0) return 'ok'
  return data.completed.length || data.alreadyLocal.length || data.inProgress.length
    ? 'partial'
    : 'failed'
}

export const materialDownloadTools = [
  defineTool(
    'studynext_download_file',
    'Locate or download a material, task attachment, or chapter resource through the desktop app. For a chapter resource, pass objectId or a filename query; courseId and sectionNumber disambiguate same-name files.',
    z
      .strictObject({
        kind: z.enum(['material', 'task_attachment', 'chapter_resource']),
        ...chapterResourceSelection,
        materialId: text.optional(),
        taskId: text.optional(),
        attachmentIndex: z.int().min(0).optional(),
        query: text.optional(),
        waitTimeoutMs: z.int().min(1000).max(120_000).default(45_000)
      })
      .refine(
        ({ kind, materialId, taskId, objectId, query }) =>
          query ||
          (kind === 'material' ? materialId : kind === 'task_attachment' ? taskId : objectId),
        'Provide query or the corresponding materialId, taskId, or objectId.'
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
        },
        {
          properties: { kind: { const: 'chapter_resource' } },
          anyOf: [{ required: ['objectId'] }, { required: ['query'] }]
        }
      ]
    }
  ),
  defineTool(
    'studynext_download_course_materials',
    'Download a bounded batch of materials, chapter resources, or both (sourceScope). Chapter-resource batches require a uniquely selected course. Offline, list verified local files.',
    batchMaterialSchema,
    downloadCourseMaterials
  )
]

interface DownloadArgs {
  kind: 'material' | 'task_attachment' | 'chapter_resource'
  courseId?: string | undefined
  objectId?: string | undefined
  sectionNumber?: string | undefined
  materialId?: string | undefined
  taskId?: string | undefined
  attachmentIndex?: number | undefined
  query?: string | undefined
  courseQuery?: string | undefined
  waitTimeoutMs: number
}

function chapterResources(data: VisibleSnapshot, inCourse: (id: string) => boolean) {
  return data.chapters
    .filter((chapter) => chapter.source === 'chaoxing' && inCourse(chapter.courseId))
    .flatMap((chapter) =>
      chapter.sections.flatMap((section) =>
        section.resources.map(({ name, size, type, objectId }) => ({
          courseId: chapter.courseId,
          courseName: courseName(data, chapter.courseId),
          sectionNumber: section.number,
          filename: name,
          objectId,
          size,
          type
        }))
      )
    )
}

function chapterResourceMatches(
  data: VisibleSnapshot,
  args: Omit<DownloadArgs, 'waitTimeoutMs'>,
  inCourse: (id: string) => boolean
) {
  const resources = chapterResources(data, inCourse).filter(
    (item) => !args.sectionNumber || item.sectionNumber === args.sectionNumber
  )
  const matches = args.objectId
    ? resources.filter((item) => item.objectId === args.objectId)
    : bestMatches(resources, args.query, (item) => [
        item.filename,
        `${item.courseName ?? ''} ${item.filename}`
      ])
  const seen = new Set<string>()
  return matches.filter((item) => {
    if (!item.objectId) return true
    const key = JSON.stringify([item.courseId, item.objectId])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function resolveFile(args: Omit<DownloadArgs, 'waitTimeoutMs'>, data: VisibleSnapshot) {
  const inCourse = (id: string | null) => {
    if (args.courseId && id !== args.courseId) return false
    if (!args.courseQuery) return true
    const course = data.courseById.get(id ?? '')
    return course !== undefined && matchesCourse(course, args.courseQuery)
  }
  if (args.kind === 'chapter_resource') {
    const candidates = chapterResourceMatches(data, args, inCourse)
    const target = candidates.length === 1 ? candidates[0] : undefined
    if (!target)
      return {
        found: false as const,
        status: candidates.length ? 'ambiguous' : 'not_found',
        ...unmatched(candidates)
      }
    const { objectId, courseId } = target
    if (!objectId || !OBJECT_ID_PATTERN.test(objectId))
      return {
        found: false as const,
        ...target,
        status: 'failed',
        errorCode: 'CHAPTER_RESOURCE_NO_OBJECT_ID',
        message: '该章节附件没有可用的平台标识，无法通过桌面端下载。'
      }
    return {
      found: true as const,
      materialId: undefined,
      target,
      local: chapterResourceLocalFile(data, objectId),
      download: (client: AgentBridgeClient, timeout: number) =>
        client.downloadChapterResource(courseId, objectId, timeout)
    }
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
    if (!material) {
      const chapterResourceMatchesForQuery = candidates.length
        ? []
        : chapterResourceMatches(data, args, inCourse).slice(0, 20)
      return {
        found: false as const,
        status: candidates.length ? 'ambiguous' : 'not_found',
        ...unmatched(
          candidates.map((item) => ({
            materialId: item.id,
            filename: item.name,
            courseName: courseName(data, item.courseId)
          }))
        ),
        ...(chapterResourceMatchesForQuery.length
          ? {
              hint: '资料库未命中，但找到章节附件。请改用 studynext_download_file，并指定 kind: "chapter_resource" 和 objectId。',
              chapterResourceMatches: chapterResourceMatchesForQuery
            }
          : {})
      }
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
  const result = await context.live<DownloadOutcome>((client) =>
    download(client, args.waitTimeoutMs)
  )
  const outcome = downloadResult(context, result)
  return {
    ...target,
    ...outcome,
    ...(outcome.status === 'bridge_offline' ? { alreadyLocal: [] } : {})
  }
}

async function downloadCourseMaterials(
  args: z.infer<typeof batchMaterialSchema>,
  context: ToolContext
) {
  const data = context.snapshot()
  if (args.sourceScope === 'materials') return downloadMaterialsBatch(args, context, data)
  const candidates = courseMatches(data, args.courseId, args.courseQuery)
  const courseId = candidates.length === 1 ? candidates[0]?.id : undefined
  if (args.sourceScope === 'chapter_resources') {
    return courseId
      ? downloadChapterBatch(args, context, data, courseId)
      : {
          status: candidates.length > 1 ? 'ambiguous' : 'not_found',
          ...unmatched(candidates.map(courseRef))
        }
  }
  const materials = await downloadMaterialsBatch(args, context, data, courseId)
  if (!courseId || !('alreadyLocal' in materials)) {
    return {
      ...materials,
      chapterResources: {
        status: candidates.length > 1 ? 'ambiguous' : 'not_found',
        ...unmatched(candidates.map(courseRef))
      }
    }
  }
  const chapterResources = await downloadChapterBatch(args, context, data, courseId)
  const merged = {
    ok: materials.ok && chapterResources.ok,
    alreadyLocal: [...materials.alreadyLocal, ...chapterResources.alreadyLocal],
    completed: [...materials.completed, ...chapterResources.completed],
    inProgress: [...materials.inProgress, ...chapterResources.inProgress],
    failed: [...materials.failed, ...chapterResources.failed],
    skipped: [...materials.skipped, ...chapterResources.skipped]
  }
  const offline =
    materials.status === 'bridge_offline' || chapterResources.status === 'bridge_offline'
  const bridgeFailed = 'errorCode' in materials || 'errorCode' in chapterResources
  return {
    ...merged,
    ...(offline
      ? { ...OFFLINE_DOWNLOAD_STATUS, message: OFFLINE_REFRESH }
      : { status: bridgeFailed ? 'failed' : resolveBatchStatus(merged) }),
    materials,
    chapterResources
  }
}

async function downloadChapterBatch(
  {
    objectIds,
    extensions,
    limit,
    skipExisting,
    waitTimeoutMs
  }: z.infer<typeof batchMaterialSchema>,
  context: ToolContext,
  data: VisibleSnapshot,
  courseId: string
) {
  const online = await context.live((client) =>
    client.downloadCourseChapterResources(courseId, {
      objectIds,
      extensions,
      limit,
      skipExisting,
      waitTimeoutMs
    })
  )
  if (online.ok) return { ...online.data, status: resolveBatchStatus(online.data) }
  const offline = bridgeOffline(online)
  const message = reportBridgeFailure(context, online)
  const requested = objectIds ? new Set(objectIds) : null
  const seen = new Set<string>()
  const alreadyLocal = []
  if (skipExisting && offline) {
    for (const entry of chapterResources(data, (id) => id === courseId)) {
      const { objectId, filename, type, sectionNumber } = entry
      const extensionName =
        /\.[^./\\]+$/.test(filename) || !type ? filename : `${filename}.${type.replace(/^\./, '')}`
      if (
        !objectId ||
        seen.has(objectId) ||
        (requested && !requested.has(objectId)) ||
        !matchesMaterialExtension(extensionName, extensions)
      )
        continue
      seen.add(objectId)
      const file = chapterResourceLocalFile(data, objectId)
      if (file)
        alreadyLocal.push({ ...file, status: 'already_local', courseId, sectionNumber, objectId })
      if (alreadyLocal.length >= limit) break
    }
  }
  return {
    ...(offline
      ? OFFLINE_DOWNLOAD_STATUS
      : { status: 'failed' as const, errorCode: online.errorCode }),
    ok: false,
    message,
    alreadyLocal,
    completed: [],
    inProgress: [],
    failed: [],
    skipped: []
  }
}

async function downloadMaterialsBatch(
  {
    courseQuery,
    courseId,
    sourceScope: _scope,
    objectIds: _objects,
    skipExisting: _skip,
    ...input
  }: z.infer<typeof batchMaterialSchema>,
  context: ToolContext,
  data: VisibleSnapshot,
  resolvedCourseId?: string
) {
  const course = resolvedCourseId
    ? { id: resolvedCourseId }
    : resolveTargetCourse(data, courseId, courseQuery)
  if (course.error) return course.error
  const materials = (input.materialIds?.length === 0 ? [] : data.materials).filter((material) =>
    matchesMaterialExtension(material.name, input.extensions)
  )
  // Send explicit IDs only when provided; otherwise the live workspace applies the same filters.
  // Demo rows cannot be downloaded via the normal material source resolver.
  const online = await context.live((client) =>
    client.downloadCourseMaterials({ ...input, courseId: course.id })
  )
  if (online.ok) return { ...online.data, status: resolveBatchStatus(online.data) }
  const offline = bridgeOffline(online)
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
    ...(offline
      ? OFFLINE_DOWNLOAD_STATUS
      : { status: 'failed' as const, errorCode: online.errorCode }),
    ok: false,
    message,
    alreadyLocal: plan.skipped
      .filter((item) => item.reason === 'already_local')
      .slice(0, input.limit)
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
  result: { ok: true; data: DownloadOutcome } | BridgeFailure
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
    return { ...OFFLINE_DOWNLOAD_STATUS, message: OFFLINE_DOWNLOAD }
  }
  return {
    status: 'failed',
    httpStatus: result.status,
    errorCode: result.errorCode,
    message: reportBridgeFailure(context, result)
  }
}
