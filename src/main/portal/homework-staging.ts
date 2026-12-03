import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import {
  markdownToSubmissionHtml,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  resolveAutoStageDecision
} from '@shared/homework-submission'
import type {
  HomeworkPageProbeResult,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  HomeworkStageResult
} from '@shared/types'
import { errorMessage, UserFacingError } from '../lib/errors'
import type { PortalService, PortalUrlAnchor } from './service'
import {
  UPLOAD_TOKEN_ATTRIBUTE,
  type AttachmentSnapshot,
  type CdpDomNode,
  type CdpFrameTreeNode,
  type CloudDraftTrackedResult,
  type CloudDraftTriggerResult,
  type FailedStageFile,
  type FillOutcome,
  type FrameAnchor,
  type FrameReadinessProbe,
  type HomeworkStagingDeps,
  type LoadedHomeworkContext,
  type NeedsLoginProbeOutcome,
  type RawFrameInspection,
  type UploadedStageFile,
  type UploadPreparation
} from './homework-staging-types'
import {
  buildClearUploadTokenScript,
  buildCountUploadTokenScript,
  buildFillQuestionEditorScript,
  buildFrameReadinessScript,
  buildInspectHomeworkFrameScript,
  buildInstallAlertCaptureScript,
  buildPrepareQuestionUploadScript,
  buildRestoreAlertCaptureScript,
  buildScrollTargetIntoViewScript,
  buildSnapshotQuestionAttachmentsScript,
  buildTriggerCloudDraftSaveScript,
  CDP_NODE_OWNER_URL_DECLARATION,
  collectNodesByAttribute,
  findCdpFrameUrlById,
  frameReadinessScore,
  isFrameReadinessSettled,
  normalizeAttachmentSnapshot,
  normalizeFrameReadiness,
  parseAlertMessages,
  parseCloudDraftTriggerResult,
  parseFillOutcome,
  parseRawFrameInspection,
  parseUploadPreparation
} from './homework-dom-scripts'
import {
  assertMainAndFrameUrlsMatchAnchor,
  assertUploadOwnerUrlMatchesAnchor,
  buildContentMarker,
  buildHomeworkProbeResult,
  buildNeedsLoginProbe,
  buildNeedsLoginStageResult,
  buildNeedsReviewStageResult,
  buildNothingWrittenFailure,
  buildVerifiedHomeworkAnchor,
  classifyStageOutcome,
  evaluateCloudDraftSaveOutcome,
  frameAnchorOf,
  hasNewAttachment,
  isCandidateHomeworkFrameUrl,
  normalizeHtmlForFillVerification,
  STAGING_NEEDS_LOGIN_MESSAGE,
  verifyEditorFillReadback
} from './homework-verification'

export type { AttachmentSnapshot, FrameAnchor, HomeworkStagingDeps }
export {
  buildVerifiedHomeworkAnchor,
  hasNewAttachment,
  normalizeHtmlForFillVerification,
  verifyEditorFillReadback
}

/**
 * 作业探测/暂存共用一个 Portal 视图与 CDP 会话，因此同一时刻只允许一个操作。
 * 锁在第一个 await 之前同步获取，避免双击或并发调用交错导航与上传。
 */
let activeOperationLock: { taskId: string; kind: 'probe' | 'stage' } | null = null

function acquireOperationLock(taskId: string, kind: 'probe' | 'stage'): void {
  if (activeOperationLock) {
    throw new UserFacingError(
      'HOMEWORK_STAGING_BUSY',
      activeOperationLock.taskId === taskId
        ? '正在处理该作业的提交区操作，请等待当前操作完成后再试。'
        : '另一个作业的提交区操作正在进行，请等待完成后再试。'
    )
  }
  activeOperationLock = { taskId, kind }
}

function releaseOperationLock(taskId: string, kind: 'probe' | 'stage'): void {
  if (activeOperationLock?.taskId === taskId && activeOperationLock.kind === kind) {
    activeOperationLock = null
  }
}

const FRAME_READY_POLL_MS = 200
const FRAME_READY_TIMEOUT_MS = 10_000
const UPLOAD_TIMEOUT_MS = 60_000
const UPLOAD_DOM_CONFIRM_TIMEOUT_MS = 4_000
const UPLOAD_DOM_CONFIRM_POLL_MS = 150
const CLOUD_DRAFT_SAVE_TIMEOUT_MS = 8_000

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function frameUrl(frame: Electron.WebFrameMain): string {
  try {
    return frame.url
  } catch {
    return ''
  }
}

function pageSnapshot(contents: Electron.WebContents | null): {
  pageUrl: string
  pageTitle: string
} {
  if (!contents || contents.isDestroyed()) return { pageUrl: '', pageTitle: '' }
  try {
    return { pageUrl: contents.getURL(), pageTitle: contents.getTitle() }
  } catch {
    return { pageUrl: '', pageTitle: '' }
  }
}

/**
 * 每次探测/填写/上传前都重新确认主页面与目标 frame 仍在同一学习通官方作业上，
 * 防止用户在操作过程中被第三方页面、其它作业或其它导航接管后仍继续注入内容。
 * 比较口径：完整 origin（协议 + 主机 + 端口）+ 规范化路径 + 作业身份参数。
 */
function assertFrameStillValid(
  contents: Electron.WebContents,
  frame: Electron.WebFrameMain,
  anchor: FrameAnchor
): void {
  if (contents.isDestroyed()) {
    throw new UserFacingError('PORTAL_NOT_OPEN', '官方作业页面已关闭，请重试。')
  }
  assertMainAndFrameUrlsMatchAnchor(contents.getURL(), frameUrl(frame), anchor)
  const main = contents.mainFrame
  if (frame !== main && !main.framesInSubtree.includes(frame)) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_DETACHED',
      '作业答题区已被卸载，已停止自动填写与上传。'
    )
  }
}

function listCandidateFrames(
  contents: Electron.WebContents,
  expectedMain: PortalUrlAnchor
): Electron.WebFrameMain[] {
  const main = contents.mainFrame
  // 只在学习通官方域名下且与目标作业身份不冲突的 frame 中探测：
  // 绝不在第三方 iframe 或其它作业的 frame 里注入脚本或内容。
  return [main, ...main.framesInSubtree.filter((frame) => frame !== main)].filter((frame) =>
    isCandidateHomeworkFrameUrl(frameUrl(frame), frame === main, expectedMain)
  )
}

async function waitForHomeworkFrame(
  contents: Electron.WebContents,
  portal: PortalService,
  expectedMain: PortalUrlAnchor
): Promise<{ frame: Electron.WebFrameMain; redirectedToLogin: boolean }> {
  const startedAt = Date.now()
  const deadline = startedAt + FRAME_READY_TIMEOUT_MS
  let bestFrame: Electron.WebFrameMain = contents.mainFrame
  let bestProbe = normalizeFrameReadiness(null)
  const readinessScript = buildFrameReadinessScript()

  while (Date.now() < deadline) {
    if (contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方作业页面已关闭，请重试。')
    }
    if (portal.isCurrentPageLogin()) {
      return { frame: contents.mainFrame, redirectedToLogin: true }
    }
    if (!isCandidateHomeworkFrameUrl(contents.getURL(), true, expectedMain)) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        '作业页面在等待就绪期间发生跳转或切换到了其它作业，已停止读取与上传。'
      )
    }

    const frames = listCandidateFrames(contents, expectedMain)
    let roundBestFrame: Electron.WebFrameMain | null = null
    let roundBestProbe: FrameReadinessProbe | null = null
    let roundBestScore = -1

    for (const frame of frames) {
      try {
        const raw = (await frame.executeJavaScript(readinessScript, true)) as unknown
        const probe = normalizeFrameReadiness(raw)
        const score = frameReadinessScore(probe)
        if (score > roundBestScore) {
          roundBestScore = score
          roundBestFrame = frame
          roundBestProbe = probe
        }
      } catch {
        // 子 frame 可能尚未就绪或已卸载，继续探测其它 frame
      }
    }

    if (roundBestFrame && roundBestProbe && roundBestScore > frameReadinessScore(bestProbe)) {
      bestFrame = roundBestFrame
      bestProbe = roundBestProbe
    } else if (roundBestFrame && roundBestProbe && roundBestFrame === bestFrame) {
      bestProbe = roundBestProbe
    }

    if (isFrameReadinessSettled(bestProbe, Date.now() - startedAt)) {
      return { frame: bestFrame, redirectedToLogin: false }
    }

    await delay(FRAME_READY_POLL_MS)
  }

  return { frame: bestFrame, redirectedToLogin: portal.isCurrentPageLogin() }
}

async function inspectHomeworkFrame(
  targetFrame: Electron.WebFrameMain
): Promise<RawFrameInspection> {
  const raw = (await targetFrame.executeJavaScript(
    buildInspectHomeworkFrameScript(),
    true
  )) as unknown
  return parseRawFrameInspection(raw)
}

async function loadAndProbeHomework(
  deps: HomeworkStagingDeps,
  taskId: string,
  onPhase?: (phase: 'opening' | 'probing', message: string) => void
): Promise<LoadedHomeworkContext | NeedsLoginProbeOutcome> {
  const task = deps.store.getTask(taskId)
  if (!task) {
    throw new UserFacingError('TASK_NOT_FOUND', '未找到对应作业任务')
  }
  const sourceUrl = task.sourceUrl?.trim()
  if (!sourceUrl) {
    throw new UserFacingError(
      'HOMEWORK_URL_MISSING',
      '该作业没有可用的学习通官方作答链接，请先同步最新作业列表。'
    )
  }

  onPhase?.('opening', '正在后台加载学习通官方作业页面…')
  let contents = await deps.portal.loadHomeworkPageForStaging(sourceUrl, { visible: false })
  let triedAutoLogin = false

  if (deps.portal.isCurrentPageLogin()) {
    triedAutoLogin = true
    const loginResult = await deps.portal.tryAutoLoginForStaging()
    if (loginResult?.ok === true) {
      contents = await deps.portal.loadHomeworkPageForStaging(sourceUrl, { visible: false })
    }
  }
  if (contents.isDestroyed() || deps.portal.isCurrentPageLogin()) {
    return { needsLogin: true, ...pageSnapshot(contents) }
  }

  const expectedMain = frameAnchorOf(sourceUrl)
  if (!expectedMain) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_UNAUTHORIZED',
      '该作业链接不属于学习通官方域名，已停止自动读取与上传。'
    )
  }

  onPhase?.('probing', '正在探测作业题目、答题框与附件控件…')
  let frameWait = await waitForHomeworkFrame(contents, deps.portal, expectedMain)
  if (frameWait.redirectedToLogin) {
    if (!triedAutoLogin) {
      triedAutoLogin = true
      const loginResult = await deps.portal.tryAutoLoginForStaging()
      if (loginResult?.ok === true) {
        contents = await deps.portal.loadHomeworkPageForStaging(sourceUrl, { visible: false })
        if (!contents.isDestroyed() && !deps.portal.isCurrentPageLogin()) {
          frameWait = await waitForHomeworkFrame(contents, deps.portal, expectedMain)
        }
      }
    }
    if (frameWait.redirectedToLogin || contents.isDestroyed() || deps.portal.isCurrentPageLogin()) {
      return { needsLogin: true, ...pageSnapshot(contents) }
    }
  }

  const anchor = buildVerifiedHomeworkAnchor(
    sourceUrl,
    contents.getURL(),
    frameUrl(frameWait.frame),
    frameWait.frame === contents.mainFrame
  )
  const raw = await inspectHomeworkFrame(frameWait.frame)
  assertFrameStillValid(contents, frameWait.frame, anchor)
  const pageUrl =
    raw.pageUrl || (!contents.isDestroyed() ? contents.getURL() : (task.sourceUrl ?? ''))
  const pageTitle =
    raw.pageTitle || (!contents.isDestroyed() ? contents.getTitle() : '') || task.title
  const probe = buildHomeworkProbeResult({ task, pageUrl, pageTitle, raw })
  deps.store.markHomeworkDraftTimestamps(taskId, { lastProbedAt: probe.probedAt })
  if (probe.submissionClosed && !deps.store.readOnly) {
    deps.store.setTaskSubmissionClosed(taskId, true)
  }
  return {
    task,
    contents,
    targetFrame: frameWait.frame,
    anchor,
    probe
  }
}

export async function probeHomeworkPage(
  deps: HomeworkStagingDeps,
  taskId: string
): Promise<HomeworkPageProbeResult> {
  acquireOperationLock(taskId, 'probe')
  try {
    const loaded = await loadAndProbeHomework(deps, taskId)
    if ('needsLogin' in loaded) {
      return buildNeedsLoginProbe(loaded, taskId)
    }
    return loaded.probe
  } finally {
    releaseOperationLock(taskId, 'probe')
  }
}

/**
 * 写入目标答题框并回读验证。UEditor 存在时只信任 `ed.getContent()`：
 * 若编辑器实际内容为空或缺少预期文本/非文本元素，即使 textarea 被赋了值也不计为已填写。
 * 仅在页面不存在 `window.UE` 时才回退到纯 textarea 验证。
 */
async function fillQuestionEditor(
  targetFrame: Electron.WebFrameMain,
  questionKey: string,
  html: string,
  append: boolean
): Promise<FillOutcome> {
  const script = buildFillQuestionEditorScript({
    questionKey,
    html,
    append,
    marker: buildContentMarker(html)
  })
  const result = (await targetFrame.executeJavaScript(script, true)) as unknown
  return parseFillOutcome(result)
}

/**
 * 通过一次性 token 在整棵 CDP 树（含 iframe 与 shadow DOM）中定位唯一的文件输入框。
 * 0 个或多个匹配都按失败处理，绝不猜测。
 */
async function findUniqueNodeIdByToken(
  contents: Electron.WebContents,
  token: string
): Promise<number | null> {
  const docResult = (await contents.debugger.sendCommand('DOM.getDocument', {
    depth: -1,
    pierce: true
  })) as { root?: CdpDomNode }
  if (!docResult?.root) return null
  const matches = collectNodesByAttribute(docResult.root, UPLOAD_TOKEN_ATTRIBUTE, token)
  if (matches.length !== 1) return null
  const nodeId = matches[0]
  return typeof nodeId === 'number' && nodeId > 0 ? nodeId : null
}

/**
 * 解析 CDP 节点所属文档（`ownerDocument`）的 URL。即使 Chromium 不回传
 * `DOM.describeNode.frameId`，也能拿到节点实际所在文档的地址。
 */
async function resolveCdpNodeOwnerUrl(
  contents: Electron.WebContents,
  nodeId: number
): Promise<string | null> {
  const resolved = (await contents.debugger.sendCommand('DOM.resolveNode', {
    nodeId
  })) as { object?: { objectId?: string } } | undefined
  const objectId = resolved?.object?.objectId
  if (!objectId) return null
  try {
    const owner = (await contents.debugger.sendCommand('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: CDP_NODE_OWNER_URL_DECLARATION,
      returnByValue: true
    })) as { result?: { value?: unknown } } | undefined
    const value = owner?.result?.value
    return typeof value === 'string' && value ? value : null
  } finally {
    try {
      await contents.debugger.sendCommand('Runtime.releaseObject', { objectId })
    } catch {
      // 对象可能已随页面销毁而释放
    }
  }
}

/**
 * 在 `DOM.setFileInputFiles` 前最后一刻再次确认：CDP 节点的所属 frame/文档 URL
 * 仍是同一个作业页面，且 token 仍只存在于已校验的目标 frame（含 shadow root）中。
 */
async function assertUploadTargetStillValid(
  contents: Electron.WebContents,
  targetFrame: Electron.WebFrameMain,
  anchor: FrameAnchor,
  nodeId: number,
  token: string
): Promise<void> {
  assertFrameStillValid(contents, targetFrame, anchor)
  const ownerUrls: string[] = []
  // 1) 节点所属 frame（仅当 Chromium 返回 frameId 时校验）。
  try {
    const described = (await contents.debugger.sendCommand('DOM.describeNode', {
      nodeId,
      depth: 0,
      pierce: true
    })) as { node?: { frameId?: string } } | undefined
    const frameId = described?.node?.frameId
    if (frameId) {
      try {
        await contents.debugger.sendCommand('Page.enable')
      } catch {
        // 某些运行时不需要/不允许显式启用 Page 域
      }
      const tree = (await contents.debugger.sendCommand('Page.getFrameTree')) as
        | { frameTree?: CdpFrameTreeNode }
        | undefined
      const resolvedFrameUrl = findCdpFrameUrlById(tree?.frameTree, frameId)
      if (resolvedFrameUrl) ownerUrls.push(resolvedFrameUrl)
    }
  } catch {
    // frameId / frame tree 不可用时继续用文档 URL 校验
  }
  // 2) 节点所属文档 URL（所有运行时都可用，也是注入前的最后一道位置校验）。
  try {
    const documentUrl = await resolveCdpNodeOwnerUrl(contents, nodeId)
    if (documentUrl) ownerUrls.push(documentUrl)
  } catch {
    // 文档 URL 解析失败时由下方“无法确认”分支失败关闭
  }
  if (ownerUrls.length === 0) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '无法确认附件上传控件所属的页面地址，已停止上传。'
    )
  }
  for (const ownerUrl of ownerUrls) {
    assertUploadOwnerUrlMatchesAnchor(ownerUrl, anchor)
  }
  const tokenCount = (await targetFrame.executeJavaScript(
    buildCountUploadTokenScript(token),
    true
  )) as unknown
  if (tokenCount !== 1) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '附件上传控件已失效或出现多个匹配，已停止上传。'
    )
  }
  assertFrameStillValid(contents, targetFrame, anchor)
}

async function snapshotQuestionAttachments(
  targetFrame: Electron.WebFrameMain,
  questionKey: string
): Promise<AttachmentSnapshot> {
  const result = (await targetFrame.executeJavaScript(
    buildSnapshotQuestionAttachmentsScript(questionKey),
    true
  )) as unknown
  return normalizeAttachmentSnapshot(result)
}

/**
 * 为单个文件生成一次性上传 token：清空旧 token、重置目标 input 的值（保证同路径
 * 重选也会触发 change）、只在本题目对应的那一个 input 上打标记，并快照上传前附件。
 */
async function prepareQuestionUpload(
  targetFrame: Electron.WebFrameMain,
  questionKey: string,
  token: string,
  allowSingleQuestionFallback: boolean
): Promise<UploadPreparation> {
  const result = (await targetFrame.executeJavaScript(
    buildPrepareQuestionUploadScript({ questionKey, token, allowSingleQuestionFallback }),
    true
  )) as unknown
  return parseUploadPreparation(result)
}

async function clearUploadToken(targetFrame: Electron.WebFrameMain): Promise<void> {
  try {
    await targetFrame.executeJavaScript(buildClearUploadTokenScript(), true)
  } catch {
    // 页面可能已卸载；残留属性只影响下一次上传的准备步骤
  }
}

async function waitForNewAttachment(
  targetFrame: Electron.WebFrameMain,
  questionKey: string,
  before: AttachmentSnapshot,
  expectedFileName?: string
): Promise<boolean> {
  const deadline = Date.now() + UPLOAD_DOM_CONFIRM_TIMEOUT_MS
  while (Date.now() < deadline) {
    await delay(UPLOAD_DOM_CONFIRM_POLL_MS)
    const current = await snapshotQuestionAttachments(targetFrame, questionKey)
    if (hasNewAttachment(current, before, expectedFileName)) return true
  }
  return false
}

async function installAlertCapture(targetFrame: Electron.WebFrameMain): Promise<void> {
  await targetFrame.executeJavaScript(buildInstallAlertCaptureScript(), true)
}

async function restoreAlertCapture(targetFrame: Electron.WebFrameMain): Promise<string[]> {
  try {
    const messages = (await targetFrame.executeJavaScript(
      buildRestoreAlertCaptureScript(),
      true
    )) as unknown
    return parseAlertMessages(messages)
  } catch {
    return []
  }
}

async function triggerCloudDraftSave(
  targetFrame: Electron.WebFrameMain
): Promise<CloudDraftTriggerResult> {
  const result = (await targetFrame.executeJavaScript(
    buildTriggerCloudDraftSaveScript(),
    true
  )) as unknown
  return parseCloudDraftTriggerResult(result)
}

async function scrollTargetIntoView(
  targetFrame: Electron.WebFrameMain,
  firstQuestionKey: string | null
): Promise<void> {
  try {
    await targetFrame.executeJavaScript(buildScrollTargetIntoViewScript(firstQuestionKey), true)
  } catch {
    // 滚动定位失败不影响已填入的内容展示
  }
}

export async function stageHomeworkToPortal(
  deps: HomeworkStagingDeps,
  request: HomeworkStageRequest,
  onProgress?: (event: HomeworkStageProgressEvent) => void,
  verifyLiveAccount?: () => Promise<void>
): Promise<HomeworkStageResult> {
  acquireOperationLock(request.taskId, 'stage')
  try {
    return await runStageHomeworkToPortal(deps, request, onProgress, verifyLiveAccount)
  } finally {
    releaseOperationLock(request.taskId, 'stage')
  }
}

async function runStageHomeworkToPortal(
  deps: HomeworkStagingDeps,
  request: HomeworkStageRequest,
  onProgress?: (event: HomeworkStageProgressEvent) => void,
  verifyLiveAccount?: () => Promise<void>
): Promise<HomeworkStageResult> {
  const emitProgress = (
    phase: HomeworkStageProgressEvent['phase'],
    message: string,
    extra?: { currentFile?: string | null; fileIndex?: number; fileTotal?: number }
  ): void => {
    if (!onProgress) return
    onProgress({
      taskId: request.taskId,
      phase,
      message,
      ...(extra?.currentFile !== undefined ? { currentFile: extra.currentFile } : {}),
      ...(extra?.fileIndex !== undefined ? { fileIndex: extra.fileIndex } : {}),
      ...(extra?.fileTotal !== undefined ? { fileTotal: extra.fileTotal } : {})
    })
  }

  const loaded = await loadAndProbeHomework(deps, request.taskId, (phase, message) => {
    emitProgress(phase, message)
  })
  if ('needsLogin' in loaded) {
    emitProgress('error', STAGING_NEEDS_LOGIN_MESSAGE)
    return buildNeedsLoginStageResult(buildNeedsLoginProbe(loaded, request.taskId))
  }

  const { contents, targetFrame, anchor, probe } = loaded
  if (probe.needsLogin) {
    emitProgress('error', STAGING_NEEDS_LOGIN_MESSAGE)
    return buildNeedsLoginStageResult(probe)
  }

  const answersWithFiles = request.answers.map((answer) => ({
    questionKey: answer.questionKey,
    contentMarkdown: answer.contentMarkdown,
    writeMode: answer.writeMode,
    fileIds: answer.fileIds ?? [],
    filePaths: answer.filePaths ?? []
  }))
  const decision = resolveAutoStageDecision(
    probe,
    answersWithFiles,
    request.confirmedReview === true,
    request.reviewedFingerprint
  )
  if (decision.decision === 'needs_review') {
    return buildNeedsReviewStageResult(probe, decision.reasons)
  }

  const warnings: string[] = [...probe.warnings]
  const uploadedFiles: UploadedStageFile[] = []
  const failedFiles: FailedStageFile[] = []
  const failedFills: string[] = []
  let filledQuestionCount = 0
  let cloudDraftSaved = false
  let cloudDraftMessage: string | null = null

  const questionByKey = new Map(probe.questions.map((q) => [q.questionKey, q]))
  const uploadQueue: UploadedStageFile[] = []

  for (const answer of decision.resolvedAnswers) {
    const question = questionByKey.get(answer.questionKey)
    for (const filePath of answer.filePaths) {
      const name = basename(filePath) || filePath
      try {
        if (!existsSync(filePath)) {
          failedFiles.push({ name, filePath, reason: '本地文件不存在或已被移动' })
          continue
        }
        const stat = statSync(filePath)
        if (!stat.isFile()) {
          failedFiles.push({ name, filePath, reason: '目标路径不是普通文件' })
          continue
        }
        if (stat.size > MAX_HOMEWORK_ATTACHMENT_BYTES) {
          failedFiles.push({ name, filePath, reason: '文件超过学习通单文件 500 MB 上限' })
          continue
        }
      } catch {
        failedFiles.push({ name, filePath, reason: '无法读取本地文件信息' })
        continue
      }

      if (!question || !question.hasFileUploader) {
        failedFiles.push({ name, filePath, reason: '该题作答区未检测到可用的附件上传控件' })
        continue
      }
      uploadQueue.push({
        questionKey: answer.questionKey,
        filePath,
        name
      })
    }
  }

  let firstFilledQuestionKey: string | null = null

  // 任何自动登录重试之后、开始写入/上传之前，再确认一次实时登录身份。
  if (verifyLiveAccount) await verifyLiveAccount()

  try {
    const answersWithText = decision.resolvedAnswers.filter(
      (item) => item.contentMarkdown.trim().length > 0
    )
    if (answersWithText.length > 0) {
      emitProgress('filling', `正在填入 ${answersWithText.length} 道主观题正文…`)
      for (const answer of answersWithText) {
        assertFrameStillValid(contents, targetFrame, anchor)
        const question = questionByKey.get(answer.questionKey)
        const questionNumber = question?.questionIndex ?? 1
        const html = markdownToSubmissionHtml(answer.contentMarkdown)
        if (!html) {
          const reasonText = `第 ${questionNumber} 题正文无法转换为可提交内容`
          failedFills.push(reasonText)
          warnings.push(`${reasonText}，请在官方页面手动核对。`)
          continue
        }
        let outcome: FillOutcome
        try {
          outcome = await fillQuestionEditor(
            targetFrame,
            answer.questionKey,
            html,
            answer.writeMode === 'append'
          )
        } catch (error) {
          if (error instanceof UserFacingError) throw error
          // 页面已跳离/卸载时必须立刻中止，绝不能继续对别的页面做后续写入或上传。
          assertFrameStillValid(contents, targetFrame, anchor)
          const reasonText = `第 ${questionNumber} 题作答框写入异常（${errorMessage(error)}）`
          failedFills.push(reasonText)
          warnings.push(`${reasonText}，请在官方页面手动核对。`)
          continue
        }
        if (outcome.filled) {
          filledQuestionCount += 1
          if (firstFilledQuestionKey === null) {
            firstFilledQuestionKey = answer.questionKey
          }
        } else {
          const detail = outcome.reason ? `（${outcome.reason}）` : ''
          const reasonText = `第 ${questionNumber} 题作答框写入未生效${detail}`
          failedFills.push(reasonText)
          warnings.push(`${reasonText}，请在官方页面手动核对。`)
        }
      }
    }

    if (uploadQueue.length > 0) {
      let attachedByUs = false
      if (!contents.debugger.isAttached()) {
        contents.debugger.attach('1.3')
        attachedByUs = true
      }
      try {
        try {
          await contents.debugger.sendCommand('DOM.enable')
        } catch {
          // DOM domain 可能已启用
        }

        const total = uploadQueue.length
        const allowSingleQuestionFallback = probe.questions.length === 1
        for (let idx = 0; idx < total; idx += 1) {
          const item = uploadQueue[idx]!
          emitProgress('uploading', `正在上传附件（${idx + 1}/${total}）：${item.name}`, {
            currentFile: item.name,
            fileIndex: idx + 1,
            fileTotal: total
          })
          assertFrameStillValid(contents, targetFrame, anchor)

          // 每个文件都使用全新的一次性 token，绝不依赖整轮暂存中持久的槽位编号。
          const uploadToken = randomUUID()
          const capture = deps.portal.beginUploadCapture()
          try {
            const prepared = await prepareQuestionUpload(
              targetFrame,
              item.questionKey,
              uploadToken,
              allowSingleQuestionFallback
            )
            if (!prepared.ok) {
              capture.cancel()
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: prepared.reason ?? '未能在页面中定位到附件上传输入框'
              })
              continue
            }

            let nodeId: number | null = null
            try {
              nodeId = await findUniqueNodeIdByToken(contents, uploadToken)
            } catch (error) {
              nodeId = null
              warnings.push(`定位附件上传输入框时出错：${errorMessage(error)}`)
            }
            if (nodeId === null) {
              capture.cancel()
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: '未能在页面中唯一定位到本题的附件上传输入框'
              })
              continue
            }

            // 注入文件前最后一刻重新校验 frame / 节点所属文档仍是同一作业页；
            // 任何漂移都直接中断整轮上传，绝不在别的页面上传文件。
            await assertUploadTargetStillValid(contents, targetFrame, anchor, nodeId, uploadToken)

            try {
              await contents.debugger.sendCommand('DOM.setFileInputFiles', {
                nodeId,
                files: [item.filePath]
              })
            } catch (error) {
              capture.cancel()
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: `注入本地文件失败：${errorMessage(error)}`
              })
              continue
            }

            const uploadEvent = await capture.waitForCompletion(UPLOAD_TIMEOUT_MS)
            if (uploadEvent === null) {
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: '附件上传超时，未收到平台完成回调'
              })
              continue
            }
            if (uploadEvent.state === 'failed') {
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: uploadEvent.message || '附件上传失败'
              })
              continue
            }

            const confirmed = await waitForNewAttachment(
              targetFrame,
              item.questionKey,
              prepared.before,
              item.name
            )
            if (!confirmed) {
              failedFiles.push({
                name: item.name,
                filePath: item.filePath,
                reason: '上传请求已完成，但页面未出现新的附件，请手动核对'
              })
              continue
            }

            uploadedFiles.push({
              name: item.name,
              filePath: item.filePath,
              questionKey: item.questionKey
            })
            if (firstFilledQuestionKey === null) {
              firstFilledQuestionKey = item.questionKey
            }
          } finally {
            capture.cancel()
            await clearUploadToken(targetFrame)
          }
        }
      } finally {
        if (attachedByUs && !contents.isDestroyed() && contents.debugger.isAttached()) {
          try {
            contents.debugger.detach()
          } catch {
            // 调试器可能已随页面销毁自动分离
          }
        }
      }
    }

    // 什么都没写进官方提交区时绝不调用 saveWork()：既不能把“空保存”当成成功，
    // 也不能覆盖云端已有草稿。此守卫必须早于自动暂时保存。
    if (filledQuestionCount === 0 && uploadedFiles.length === 0) {
      const failure = buildNothingWrittenFailure({
        failedFills,
        failedFiles,
        autoSaveCloudDraft: request.autoSaveCloudDraft
      })
      warnings.push(...failure.extraWarnings)
      emitProgress('error', failure.message)
      return {
        status: 'failed',
        message: failure.message,
        probe,
        filledQuestionCount,
        uploadedFiles,
        failedFiles,
        cloudDraftSaved,
        cloudDraftMessage,
        warnings
      }
    }

    if (request.autoSaveCloudDraft) {
      if (probe.canSaveCloudDraft) {
        emitProgress('saving_draft', '正在暂时保存到学习通云端草稿…')
        assertFrameStillValid(contents, targetFrame, anchor)
        await installAlertCapture(targetFrame)
        let capturedAlerts: string[] = []
        let tracked: CloudDraftTrackedResult | null = null
        try {
          tracked = await deps.portal.runWithCloudDraftSaveTracking<CloudDraftTriggerResult>(
            () => triggerCloudDraftSave(targetFrame),
            CLOUD_DRAFT_SAVE_TIMEOUT_MS
          )
        } finally {
          capturedAlerts = await restoreAlertCapture(targetFrame)
        }

        const evaluation = evaluateCloudDraftSaveOutcome(tracked, capturedAlerts)
        cloudDraftSaved = evaluation.cloudDraftSaved
        cloudDraftMessage = evaluation.cloudDraftMessage
        if (evaluation.warning) warnings.push(evaluation.warning)
      } else {
        warnings.push('当前作业页面未提供“暂时保存”按钮，未自动保存云端草稿。')
      }
    }

    emitProgress('revealing', '正在定位到提交区并打开学习通官方页面…')
    await scrollTargetIntoView(targetFrame, firstFilledQuestionKey)
    deps.portal.revealCurrentView()
    deps.store.markHomeworkDraftTimestamps(request.taskId, {
      lastStagedAt: new Date().toISOString()
    })

    const outcome = classifyStageOutcome({
      filledQuestionCount,
      uploadedFileCount: uploadedFiles.length,
      cloudDraftSaved,
      failedFills,
      failedFiles
    })
    warnings.push(...outcome.extraWarnings)

    emitProgress('done', outcome.message)
    return {
      status: outcome.status,
      message: outcome.message,
      probe,
      filledQuestionCount,
      uploadedFiles,
      failedFiles,
      cloudDraftSaved,
      cloudDraftMessage,
      warnings
    }
  } catch (error) {
    const message = `上传到官方提交区时发生异常：${errorMessage(error)}`
    emitProgress('error', message)
    return {
      status: 'failed',
      message,
      probe,
      filledQuestionCount,
      uploadedFiles,
      failedFiles,
      cloudDraftSaved,
      cloudDraftMessage,
      warnings
    }
  }
}
