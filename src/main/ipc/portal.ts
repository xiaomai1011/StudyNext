import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { dialog } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { MAX_HOMEWORK_ATTACHMENT_BYTES } from '@shared/homework-submission'
import type {
  BatchMaterialDownloadResult,
  HomeworkDraftLocalFile,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  MaterialPdfBytesResult
} from '@shared/types'
import {
  batchMaterialDownloadSchema,
  homeworkDroppedFilePathsSchema,
  homeworkStageRequestSchema,
  homeworkSubmissionDraftUpsertSchema
} from '@shared/validation'
import { probeHomeworkPage, stageHomeworkToPortal } from '../portal/homework-staging'
import { probeUnipusHomeworkPage, stageUnipusHomework } from '../portal/unipus-staging'
import { planBatchMaterialDownload, runBatchMaterialDownloads } from '../materials/batch-download'
import { resolveMaterialDownloadSource } from '../materials/download-source'
import { fetchVerifiedPdfBytes, readLocalVerifiedPdfBytes } from '../materials/pdf-preview'
import { UserFacingError } from '../lib/errors'
import {
  homeworkTaskIdSchema,
  parseInput,
  requireTask,
  resolveAuthorizedStageAnswers,
  toAuthorizedHomeworkDraftUpsertInput,
  type IpcDomainContext
} from './context'

/**
 * 注册内置 Portal、作业草稿暂存与课件资料下载/PDF 预览域 IPC。
 * 保持文件授权登记表与只读 PDF 预览白名单边界不变。
 */
export function registerPortalAndMaterialsIpc(ctx: IpcDomainContext): void {
  const {
    options: { store, scheduler, unipus, portal, getWindow },
    handle,
    verifyLiveHomeworkAccount
  } = ctx

  handle(IPC.portalOpen, (_event, entryId) => {
    return portal.open(parseInput(z.string().min(1).max(120), entryId))
  })
  handle(IPC.portalOpenUrl, (_event, url) => {
    return portal.openUrl(parseInput(z.string().min(1).max(2048), url))
  })
  handle(IPC.portalHide, () => portal.hide())
  handle(IPC.portalClose, () => portal.close())
  handle(IPC.portalState, () => portal.getState())
  handle(IPC.portalBack, () => portal.back())
  handle(IPC.portalForward, () => portal.forward())
  handle(IPC.portalReload, () => portal.reload())
  handle(IPC.portalOpenInitialInBrowser, () => portal.openInitialInBrowser())
  handle(IPC.portalClearNavigationLog, () => portal.clearNavigationLog())
  handle(IPC.portalSecurityState, () => portal.getSecurityState())
  handle(IPC.portalSetBounds, (_event, bounds) => {
    const parsed = parseInput(
      z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          width: z.number().finite(),
          height: z.number().finite()
        })
        .strict(),
      bounds
    )
    portal.setBounds(parsed)
  })

  handle(IPC.portalDownloads, () => portal.listDownloads())
  handle(IPC.portalDownload, (_event, url) => {
    return portal.download(parseInput(z.string().min(1).max(2048), url))
  })
  handle(IPC.portalOpenDownload, (_event, id) => {
    return portal.openDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRevealDownload, (_event, id) => {
    return portal.revealDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalCancelDownload, (_event, id) => {
    portal.cancelDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRetryDownload, (_event, id) => {
    return portal.retryDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalRetryFailedDownloads, (_event, options) => {
    const parsed = parseInput(
      z
        .object({
          courseId: z.string().min(1).max(120).nullable().optional(),
          downloadIds: z.array(z.string().min(1).max(120)).max(200).optional()
        })
        .strict()
        .optional(),
      options
    )
    return portal.retryFailedDownloads({
      ...(parsed?.courseId !== undefined ? { courseId: parsed.courseId } : {}),
      ...(parsed?.downloadIds !== undefined ? { downloadIds: parsed.downloadIds } : {})
    })
  })
  handle(IPC.portalDeleteDownload, (_event, id) => {
    portal.deleteDownload(parseInput(z.string().min(1).max(120), id))
  })
  handle(IPC.portalClearDownloads, () => {
    portal.clearDownloads()
  })
  handle(IPC.portalDownloadDirectory, () => portal.getDownloadDirectoryPath())
  handle(IPC.portalChooseDownloadDirectory, () => portal.chooseDownloadDirectory())

  handle(IPC.homeworkDraftGet, (_event, taskId) => {
    return store.getHomeworkSubmissionDraft(parseInput(homeworkTaskIdSchema, taskId))
  })
  handle(IPC.homeworkDraftSave, (_event, taskId, input) => {
    const parsedTaskId = parseInput(homeworkTaskIdSchema, taskId)
    const parsedInput = parseInput(homeworkSubmissionDraftUpsertSchema, input)
    return store.saveHomeworkSubmissionDraft(
      parsedTaskId,
      toAuthorizedHomeworkDraftUpsertInput(store, parsedInput)
    )
  })
  handle(IPC.homeworkDraftClear, (_event, taskId) => {
    store.clearHomeworkSubmissionDraft(parseInput(homeworkTaskIdSchema, taskId))
  })

  /**
   * 把用户真实选中的文件登记到工作区授权表，并返回不透明 fileId。
   * 超过单文件上限的文件不登记（仍然回传大小，由界面提示并丢弃）。
   */
  const registerAuthorizedHomeworkFile = (
    filePath: string,
    options: { rejectOversized: boolean }
  ): HomeworkDraftLocalFile | null => {
    if (!existsSync(filePath)) return null
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(filePath)
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    const name = basename(filePath)
    if (stat.size > MAX_HOMEWORK_ATTACHMENT_BYTES) {
      if (options.rejectOversized) {
        throw new UserFacingError(
          'HOMEWORK_FILE_TOO_LARGE',
          `文件「${name}」超过学习通单文件 500 MB 上限`
        )
      }
      return { id: randomUUID(), filePath, name, sizeBytes: stat.size, exists: true }
    }
    const id = randomUUID()
    const canonical = store.authorizeHomeworkFile(id, filePath)
    return {
      id,
      filePath: canonical,
      name: basename(canonical) || name,
      sizeBytes: stat.size,
      exists: true
    }
  }

  handle(IPC.homeworkPickFiles, async (): Promise<HomeworkDraftLocalFile[]> => {
    const window = getWindow()
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择要上传到提交区的本地文件',
      properties: ['openFile', 'multiSelections']
    }
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled || result.filePaths.length === 0) return []
    const files: HomeworkDraftLocalFile[] = []
    for (const filePath of result.filePaths) {
      const file = registerAuthorizedHomeworkFile(filePath, { rejectOversized: true })
      if (file) files.push(file)
    }
    return files
  })
  handle(
    IPC.homeworkRegisterDroppedFiles,
    async (_event, rawPaths): Promise<HomeworkDraftLocalFile[]> => {
      const paths = parseInput(homeworkDroppedFilePathsSchema, rawPaths)
      const files: HomeworkDraftLocalFile[] = []
      for (const filePath of paths) {
        const file = registerAuthorizedHomeworkFile(filePath, { rejectOversized: false })
        if (file) files.push(file)
      }
      return files
    }
  )

  const unipusHomework = { store, portal, verifyAccount: () => unipus.assertHomeworkAccount() }
  const sendHomeworkProgress = (progress: HomeworkStageProgressEvent): void => {
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send(IPC.homeworkStageProgress, progress)
  }

  handle(IPC.homeworkProbePage, async (_event, taskId) => {
    const task = requireTask(store, parseInput(homeworkTaskIdSchema, taskId))
    const result =
      task.source === 'unipus'
        ? await probeUnipusHomeworkPage(unipusHomework, task)
        : await probeHomeworkPage({ store, portal }, task.id)
    if (result.submissionClosed === true) scheduler.refresh()
    return result
  })
  handle(IPC.homeworkStageToPortal, (_event, rawRequest) => {
    const parsed = parseInput(homeworkStageRequestSchema, rawRequest)
    const task = requireTask(store, parsed.taskId)
    const stageRequest: HomeworkStageRequest = {
      taskId: parsed.taskId,
      ...(parsed.confirmedReview !== undefined ? { confirmedReview: parsed.confirmedReview } : {}),
      ...(parsed.reviewedFingerprint !== undefined
        ? { reviewedFingerprint: parsed.reviewedFingerprint }
        : {}),
      autoSaveCloudDraft: parsed.autoSaveCloudDraft,
      answers:
        task.source === 'unipus'
          ? parsed.answers
          : resolveAuthorizedStageAnswers(store, parsed.answers)
    }
    if (task.source === 'unipus')
      return stageUnipusHomework(unipusHomework, task, stageRequest, sendHomeworkProgress)
    return stageHomeworkToPortal(
      { store, portal },
      stageRequest,
      sendHomeworkProgress,
      verifyLiveHomeworkAccount
    )
  })

  handle(IPC.materialsDownload, (_event, id) => {
    const materialId = parseInput(z.string().min(1).max(120), id)
    const source = resolveMaterialDownloadSource(store, materialId)
    return portal.downloadFile(source.url, source.materialName, source.referer, source.materialId)
  })
  handle(
    IPC.materialsDownloadBatch,
    async (_event, rawRequest): Promise<BatchMaterialDownloadResult> => {
      const parsed = parseInput(batchMaterialDownloadSchema, rawRequest)
      const plan = planBatchMaterialDownload({
        materials: store.listMaterials(),
        localFiles: portal.listMaterialLocalFiles(),
        activeDownloads: portal.listDownloads(),
        request: {
          ...(parsed.courseId !== undefined ? { courseId: parsed.courseId } : {}),
          ...(parsed.folderPath !== undefined ? { folderPath: parsed.folderPath } : {}),
          ...(parsed.materialIds !== undefined ? { materialIds: parsed.materialIds } : {}),
          ...(parsed.includeSubfolders !== undefined
            ? { includeSubfolders: parsed.includeSubfolders }
            : {})
        }
      })
      return runBatchMaterialDownloads(plan, (material) => {
        const source = resolveMaterialDownloadSource(store, material.id)
        return portal.downloadFile(
          source.url,
          source.materialName,
          source.referer,
          source.materialId
        )
      })
    }
  )
  handle(IPC.materialsLocalFiles, () => portal.listMaterialLocalFiles())
  handle(IPC.materialsOpenLocal, (_event, materialId) => {
    return portal.openMaterialLocalFile(parseInput(z.string().min(1).max(120), materialId))
  })
  handle(IPC.materialsRevealLocal, (_event, materialId) => {
    return portal.revealMaterialLocalFile(parseInput(z.string().min(1).max(120), materialId))
  })
  handle(IPC.materialsFetchPdfPreview, async (_event, rawUrl): Promise<MaterialPdfBytesResult> => {
    const url = parseInput(z.string().url().max(4096), rawUrl)
    return fetchVerifiedPdfBytes(url)
  })
  handle(
    IPC.materialsReadLocalPdf,
    async (_event, rawMaterialId): Promise<MaterialPdfBytesResult> => {
      const materialId = parseInput(z.string().min(1).max(120), rawMaterialId)
      const entry = portal.getMaterialLocalFile(materialId)
      if (!entry || !entry.savePath) {
        throw new UserFacingError('PDF_LOCAL_NOT_FOUND', '该资料暂无可用的本地下载文件')
      }
      return readLocalVerifiedPdfBytes(entry.savePath)
    }
  )
}
