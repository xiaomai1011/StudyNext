import { isDueAtUnknown, isPlatformTaskSubmitted } from '@shared/domain'
import {
  computeHomeworkProbeFingerprint,
  hasMeaningfulHtmlContent,
  htmlToReadablePlainText
} from '@shared/homework-submission'
import type {
  HomeworkPageProbeResult,
  HomeworkProbedQuestion,
  HomeworkStageResult,
  HomeworkStageReviewReason,
  Task
} from '@shared/types'
import { UserFacingError } from '../lib/errors'
import { isAllowedPortalUrl } from './security'
import {
  findAssignmentIdentityConflict,
  findAssignmentIdentityDrift,
  isCompatibleHomeworkPath,
  parsePortalUrlAnchor,
  type PortalUrlAnchor
} from './url-anchor'
import type {
  AttachmentSnapshot,
  CloudDraftTrackedResult,
  FailedStageFile,
  FrameAnchor,
  NeedsLoginProbeOutcome,
  RawFrameInspection
} from './homework-staging-types'

export const NEEDS_LOGIN_MESSAGE = '学习通登录状态已失效，请先完成登录后再读取作业题目与模板。'
export const STAGING_NEEDS_LOGIN_MESSAGE = '学习通登录状态已失效，请先完成登录后再上传到提交区。'

export function frameAnchorOf(url: string): PortalUrlAnchor | null {
  if (!url || !isAllowedPortalUrl(url)) return null
  return parsePortalUrlAnchor(url)
}

/**
 * 判断某个 frame URL 是否仍在学习通官方域名下，且与目标作业身份不冲突。
 * 绝不在第三方 iframe 或其它作业的 frame 里注入脚本或内容。
 */
export function isCandidateHomeworkFrameUrl(
  url: string,
  isMainFrame: boolean,
  expectedMain: PortalUrlAnchor
): boolean {
  const candidate = frameAnchorOf(url)
  if (!candidate) return false
  if (isMainFrame) {
    return (
      candidate.origin === expectedMain.origin &&
      isCompatibleHomeworkPath(candidate, expectedMain) &&
      findAssignmentIdentityDrift(candidate, expectedMain) === null
    )
  }
  if (findAssignmentIdentityConflict(candidate, expectedMain) !== null) return false
  if (
    isCompatibleHomeworkPath(candidate, expectedMain) &&
    findAssignmentIdentityDrift(candidate, expectedMain) !== null
  ) {
    return false
  }
  return true
}

/**
 * 以任务原始 `sourceUrl` 为基准构造并校验本次作业的锚点：
 * - 主页面必须保留 `sourceUrl` 携带的全部作业身份参数，绝不能接受缺失或切换的作业 ID；
 * - 目标答题 frame 若为主 frame，必须与 `sourceUrl` 完全一致；若为嵌套子 frame，
 *   不得与 `sourceUrl` 的作业身份参数冲突，且同路径时同样要求保留全部作业 ID。
 */
export function buildVerifiedHomeworkAnchor(
  sourceUrl: string,
  mainUrl: string,
  targetFrameUrl: string,
  isMainFrame: boolean
): FrameAnchor {
  const expectedMain = frameAnchorOf(sourceUrl)
  const actualMain = frameAnchorOf(mainUrl)
  const actualFrame = frameAnchorOf(targetFrameUrl)
  if (!expectedMain || !actualMain || !actualFrame) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_UNAUTHORIZED',
      '作业答题区不在学习通官方域名内，已停止自动填写与上传。'
    )
  }
  if (
    actualMain.origin !== expectedMain.origin ||
    !isCompatibleHomeworkPath(actualMain, expectedMain)
  ) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '作业页面在等待就绪期间发生了跳转，已停止自动填写与上传。'
    )
  }
  const mainDrift = findAssignmentIdentityDrift(actualMain, expectedMain)
  if (mainDrift !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `作业页面在等待就绪期间偏离了目标作业（${mainDrift} 不一致或缺失），已停止自动填写与上传。`
    )
  }
  if (isMainFrame) {
    if (actualFrame.origin !== actualMain.origin || actualFrame.path !== actualMain.path) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        '作业答题区在等待就绪期间发生了跳转，已停止自动填写与上传。'
      )
    }
    const frameDrift = findAssignmentIdentityDrift(actualFrame, expectedMain)
    if (frameDrift !== null) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        `作业答题区偏离了目标作业（${frameDrift} 不一致或缺失），已停止自动填写与上传。`
      )
    }
  } else {
    const conflict = findAssignmentIdentityConflict(actualFrame, expectedMain)
    if (conflict !== null) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        `作业答题子框架属于其它作业（${conflict} 不一致），已停止自动填写与上传。`
      )
    }
    if (actualFrame.path === expectedMain.path || actualFrame.path === actualMain.path) {
      const samePathDrift = findAssignmentIdentityDrift(actualFrame, expectedMain)
      if (samePathDrift !== null) {
        throw new UserFacingError(
          'HOMEWORK_NAVIGATION_INTERRUPTED',
          `作业答题子框架缺失或偏离目标作业标识（${samePathDrift}），已停止自动填写与上传。`
        )
      }
    }
  }
  // 落地验证通过后，将主页面锚点锁定到实际落地的同作业路径（仍保留 expectedMain 的全量作业 ID 约束），
  // 从而在后续探测、填写与上传阶段拒绝任何二次路径跳转。
  const lockedIds = new Map(actualMain.assignmentIds)
  for (const [name, value] of expectedMain.assignmentIds) {
    lockedIds.set(name, value)
  }
  return {
    main: {
      origin: actualMain.origin,
      path: actualMain.path,
      assignmentIds: lockedIds
    },
    frame: actualFrame
  }
}

/**
 * 校验主页面 URL 与目标答题 frame URL 仍与锁定锚点一致。
 * 比较口径：完整 origin（协议 + 主机 + 端口）+ 规范化路径 + 作业身份参数。
 */
export function assertMainAndFrameUrlsMatchAnchor(
  mainUrl: string,
  currentFrameUrl: string,
  anchor: FrameAnchor
): void {
  const currentMain = frameAnchorOf(mainUrl)
  if (!currentMain) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_UNAUTHORIZED',
      '作业页面已离开学习通官方域名，已停止自动填写与上传。'
    )
  }
  if (currentMain.origin !== anchor.main.origin || currentMain.path !== anchor.main.path) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '作业页面已发生跳转，已停止自动填写与上传。'
    )
  }
  const mainDriftedParam = findAssignmentIdentityDrift(currentMain, anchor.main)
  if (mainDriftedParam !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `作业页面已切换到其它作业（${mainDriftedParam} 不一致），已停止自动填写与上传。`
    )
  }
  const current = frameAnchorOf(currentFrameUrl)
  if (!current) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_UNAUTHORIZED',
      '作业答题区已离开学习通官方域名，已停止自动填写与上传。'
    )
  }
  if (current.origin !== anchor.frame.origin || current.path !== anchor.frame.path) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '作业答题区已发生页面跳转，已停止自动填写与上传。'
    )
  }
  const driftedParam = findAssignmentIdentityDrift(current, anchor.frame)
  if (driftedParam !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `作业答题区已切换到其它作业（${driftedParam} 不一致），已停止自动填写与上传。`
    )
  }
  const mainConflict = findAssignmentIdentityConflict(current, anchor.main)
  if (mainConflict !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `作业答题区与目标作业标识冲突（${mainConflict} 不一致），已停止自动填写与上传。`
    )
  }
}

export function assertUploadOwnerUrlMatchesAnchor(ownerUrl: string, anchor: FrameAnchor): void {
  const owner = frameAnchorOf(ownerUrl)
  if (!owner) {
    throw new UserFacingError(
      'HOMEWORK_FRAME_UNAUTHORIZED',
      '附件上传控件位于非学习通官方页面，已停止上传。'
    )
  }
  if (owner.origin !== anchor.frame.origin || owner.path !== anchor.frame.path) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      '附件上传控件所属页面已发生跳转，已停止上传。'
    )
  }
  const driftedParam = findAssignmentIdentityDrift(owner, anchor.frame)
  if (driftedParam !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `附件上传控件所属页面已切换到其它作业（${driftedParam} 不一致），已停止上传。`
    )
  }
  const mainConflict = findAssignmentIdentityConflict(owner, anchor.main)
  if (mainConflict !== null) {
    throw new UserFacingError(
      'HOMEWORK_NAVIGATION_INTERRUPTED',
      `附件上传控件所属页面与目标作业标识冲突（${mainConflict} 不一致），已停止上传。`
    )
  }
}

export function detectSubmissionClosed(params: {
  task: Task
  pageUrl: string
  questionCount: number
  canSubmit: boolean
  canSaveCloudDraft: boolean
  nowMs?: number
}): { isReadOnlyWorkView: boolean; submissionClosed: boolean } {
  const { task, pageUrl, questionCount, canSubmit, canSaveCloudDraft } = params
  const nowMs = params.nowMs ?? Date.now()
  const isReadOnlyWorkView = /\/work\/(?:view|selectWorkQuestionYiPiYue)(?:[/?#]|$)/i.test(pageUrl)
  const dueMs = Date.parse(task.dueAt)
  const pastDue = !isDueAtUnknown(task.dueAt) && Number.isFinite(dueMs) && dueMs < nowMs
  const unsubmitted = task.status !== 'done' && !isPlatformTaskSubmitted(task.platformStatusKind)
  const submissionClosed =
    questionCount === 0 &&
    !canSubmit &&
    !canSaveCloudDraft &&
    isReadOnlyWorkView &&
    pastDue &&
    unsubmitted
  return { isReadOnlyWorkView, submissionClosed }
}

export function buildProbeWarnings(params: {
  questionCount: number
  objectiveQuestionCount: number
  isReadOnlyWorkView: boolean
  submissionClosed: boolean
}): string[] {
  const { questionCount, objectiveQuestionCount, isReadOnlyWorkView, submissionClosed } = params
  const warnings: string[] = []
  if (questionCount === 0) {
    if (submissionClosed) {
      warnings.push(
        '学习通已将该作业切为只读查看页（已截止不可作答），已自动移出「今天」待交清单；若老师后续开放补交，可在「作业 → 已截止归档」中恢复。'
      )
    } else if (isReadOnlyWorkView) {
      warnings.push(
        '当前作业页为学习通只读查看页（已截止或已提交），不支持自动填写与上传；若老师开放补交请在官方页核对。'
      )
    } else if (objectiveQuestionCount > 0) {
      warnings.push('当前作业页面仅检测到客观题，未发现主观题作答框。')
    } else {
      warnings.push('未能识别到主观题作答框，该作业可能已截止、已提交或采用特殊页面结构。')
    }
  }
  return warnings
}

export function buildHomeworkProbeResult(params: {
  task: Task
  pageUrl: string
  pageTitle: string
  raw: RawFrameInspection
}): HomeworkPageProbeResult {
  const { task, pageUrl, pageTitle, raw } = params
  const questions: HomeworkProbedQuestion[] = raw.questions.map((q) => {
    const promptText = htmlToReadablePlainText(q.promptHtml) || '主观题作答区'
    const existingContentText = htmlToReadablePlainText(q.existingContentHtml)
    const hasExistingContent =
      hasMeaningfulHtmlContent(q.existingContentHtml) || q.existingAttachments.length > 0
    return {
      questionKey: q.questionKey,
      questionIndex: q.questionIndex,
      typeLabel: q.typeLabel,
      promptText,
      promptHtml: q.promptHtml,
      existingContentHtml: q.existingContentHtml,
      existingContentText,
      hasExistingContent,
      existingAttachments: q.existingAttachments,
      hasFileUploader: q.hasFileUploader,
      fileInputIndex: q.fileInputIndex
    }
  })

  const { isReadOnlyWorkView, submissionClosed } = detectSubmissionClosed({
    task,
    pageUrl,
    questionCount: questions.length,
    canSubmit: raw.canSubmit,
    canSaveCloudDraft: raw.canSaveCloudDraft
  })

  const warnings = buildProbeWarnings({
    questionCount: questions.length,
    objectiveQuestionCount: raw.objectiveQuestionCount,
    isReadOnlyWorkView,
    submissionClosed
  })

  return {
    taskId: task.id,
    pageUrl,
    pageTitle,
    questions,
    objectiveQuestionCount: raw.objectiveQuestionCount,
    canSaveCloudDraft: raw.canSaveCloudDraft,
    canSubmit: raw.canSubmit,
    probeFingerprint: computeHomeworkProbeFingerprint({ pageUrl, questions }),
    ...(submissionClosed ? { submissionClosed: true } : {}),
    probedAt: new Date().toISOString(),
    warnings
  }
}

export function buildNeedsLoginProbe(
  outcome: NeedsLoginProbeOutcome,
  taskId: string
): HomeworkPageProbeResult {
  return {
    taskId,
    pageUrl: outcome.pageUrl,
    pageTitle: outcome.pageTitle,
    questions: [],
    objectiveQuestionCount: 0,
    canSaveCloudDraft: false,
    canSubmit: false,
    probeFingerprint: 'needs-login',
    needsLogin: true,
    probedAt: new Date().toISOString(),
    warnings: [NEEDS_LOGIN_MESSAGE]
  }
}

export function buildReviewMessage(
  reasons: readonly HomeworkStageReviewReason[],
  questionCount: number
): string {
  if (reasons.includes('no_subjective_questions')) {
    return '当前作业页面未检测到主观题作答框（可能为纯客观题、已截止或已提交），请先确认页面状态。'
  }
  const parts: string[] = []
  if (reasons.includes('multiple_questions')) {
    parts.push(`检测到 ${questionCount} 道主观题，请先逐题确认正文与附件分配`)
  }
  if (reasons.includes('existing_content')) {
    parts.push('目标作答框中已存在内容（如老师模板或云端草稿），请确认覆盖或追加模式')
  }
  return parts.length > 0 ? `${parts.join('；')}。` : '请先核对题目与作答配置后再上传到提交区。'
}

/**
 * 写入回读校验使用的 HTML 归一化：去掉不可见/附件节点与全部标签，解码常见
 * 实体后再移除所有空白。页面内的回读校验必须使用完全相同的逻辑（包括
 * `normalizeForVerification`），否则 Markdown 列表（`• `）、表格（` | `）等
 * 结构会因为“可读文本”与“标签剥离文本”的差异被误判为写入失败。
 */
export function normalizeHtmlForFillVerification(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<iframe[^>]*class=["'][^"']*attach-iframe[^"']*["'][^>]*>[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, '')
}

export function buildContentMarker(html: string): string {
  const normalized = normalizeHtmlForFillVerification(html)
  if (normalized.length <= 64) return normalized
  // 只取开头一段做“包含”判断；同时避免切在代理对中间导致永远匹配失败。
  let marker = normalized.slice(0, 64)
  const lastUnit = marker.charCodeAt(marker.length - 1)
  if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) marker = marker.slice(0, -1)
  return marker
}

function countHtmlTag(raw: string, tag: 'hr' | 'img'): number {
  const regex = tag === 'hr' ? /<hr\b/gi : /<img\b/gi
  return (String(raw || '').match(regex) ?? []).length
}

function hasVerifiableEditorContent(raw: string): boolean {
  const str = String(raw || '')
  if (/<img\b/i.test(str) || /<hr\b/i.test(str) || /<iframe\b[^>]*attach-iframe/i.test(str)) {
    return true
  }
  return normalizeHtmlForFillVerification(str).length > 0
}

/**
 * 写入回读校验（Node 端纯函数版本，供单元测试直接覆盖，页面内校验逻辑与之严格一致）：
 * - 有文本内容时，要求回读归一化文本包含预期 marker，且若同时写入了 `<hr>`/`<img>`，
 *   对应元素数量也必须满足追加/覆盖后的最小预期；
 * - 纯非文本内容（如仅 `<hr/>`）时，绝不能因为编辑器里原本就有旧文本而误判成功：
 *   追加模式要求目标元素数严格增加，覆盖模式要求目标元素存在且无残留旧文本。
 */
export function verifyEditorFillReadback(params: {
  currentHtml: string
  writtenHtml: string
  liveHtml: string
  append: boolean
}): boolean {
  const { currentHtml, writtenHtml, liveHtml, append } = params
  if (!hasVerifiableEditorContent(liveHtml)) return false
  const marker = buildContentMarker(writtenHtml)
  const expectedHr = countHtmlTag(writtenHtml, 'hr')
  const expectedImg = countHtmlTag(writtenHtml, 'img')
  const beforeHr = countHtmlTag(currentHtml, 'hr')
  const afterHr = countHtmlTag(liveHtml, 'hr')
  const beforeImg = countHtmlTag(currentHtml, 'img')
  const afterImg = countHtmlTag(liveHtml, 'img')
  const appendingToExisting = append && hasVerifiableEditorContent(currentHtml)
  const normalizedLive = normalizeHtmlForFillVerification(liveHtml)

  if (marker) {
    if (!normalizedLive.includes(marker)) return false
    if (expectedHr > 0 && afterHr < (appendingToExisting ? beforeHr + expectedHr : expectedHr)) {
      return false
    }
    if (
      expectedImg > 0 &&
      afterImg < (appendingToExisting ? beforeImg + expectedImg : expectedImg)
    ) {
      return false
    }
    return true
  }

  if (expectedHr === 0 && expectedImg === 0) return false
  if (appendingToExisting) {
    return afterHr === beforeHr + expectedHr && afterImg === beforeImg + expectedImg
  }
  return afterHr === expectedHr && afterImg === expectedImg && normalizedLive.length === 0
}

function normalizeAttachmentNameForMatch(value: string | undefined): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase()
}

/**
 * 只有“严格的全新附件身份”才算上传成功：
 * 1. 页面回传了全新的 `objectId`（`oid:<id>` 不在上传前集合中）；
 * 2. 页面不回传 `objectId` 时，必须出现严格新增的 `file:<文件名>|<大小>` 键，
 *    且当调用方提供了预期文件名时该键的文件名部分必须匹配预期文件；
 * 3. 若上传前后的附件身份集合完全一致，即使容器 DOM 节点数增加（例如同一旧附件被
 *    重复渲染到编辑器 iframe）也绝不能计为新上传成功。
 */
export function hasNewAttachment(
  after: AttachmentSnapshot,
  before: AttachmentSnapshot,
  expectedFileName?: string
): boolean {
  const beforeKeys = new Set(before.keys)
  if (after.objectIds.some((id) => !beforeKeys.has(`oid:${id}`))) return true
  const expectedName = normalizeAttachmentNameForMatch(expectedFileName)
  return after.keys.some((key) => {
    if (!key.startsWith('file:') || beforeKeys.has(key)) return false
    if (!expectedName) return true
    const rawName = key.slice('file:'.length).split('|')[0] ?? ''
    const normalizedName = normalizeAttachmentNameForMatch(rawName)
    return normalizedName === expectedName
  })
}

export function formatFailedFiles(
  failedFiles: ReadonlyArray<{ name: string; reason: string }>
): string {
  return failedFiles
    .slice(0, 3)
    .map((file) => `${file.name}（${file.reason}）`)
    .join('、')
}

export function buildNothingWrittenFailure(params: {
  failedFills: readonly string[]
  failedFiles: ReadonlyArray<{ name: string; reason: string }>
  autoSaveCloudDraft: boolean
}): { message: string; extraWarnings: string[] } {
  const failureDetails: string[] = [...params.failedFills]
  if (params.failedFiles.length > 0) {
    failureDetails.push(`附件：${formatFailedFiles(params.failedFiles)}`)
  }
  const message =
    failureDetails.length > 0
      ? `未能向官方提交区写入任何内容：${failureDetails.join('；')}。请在官方页面手动填写或上传。`
      : '未能向官方提交区写入任何内容，请在官方页面手动填写或上传。'
  const extraWarnings = params.autoSaveCloudDraft ? ['未写入任何内容，已跳过自动“暂时保存”。'] : []
  return { message, extraWarnings }
}

export function evaluateCloudDraftSaveOutcome(
  tracked: CloudDraftTrackedResult | null,
  capturedAlerts: readonly string[]
): {
  cloudDraftSaved: boolean
  cloudDraftMessage: string | null
  warning: string | null
} {
  // 页面 alert 明确报错时，即使 HTTP 200 也不能认为云端草稿已保存。
  const failureAlert =
    capturedAlerts.find((text) => /失败|错误|无效|异常|过期|超时|error|fail/i.test(text)) ?? null
  // 只承认本轮真实观察到并成功响应的保存请求；页面上的“保存成功”旧文案
  // 或残留提示一律不作为暂存成功依据。
  const acknowledged =
    failureAlert === null &&
    tracked !== null &&
    tracked.observedSaveRequest &&
    tracked.statusCode !== null &&
    tracked.statusCode >= 200 &&
    tracked.statusCode < 300
  if (acknowledged) {
    return {
      cloudDraftSaved: true,
      cloudDraftMessage: '已自动暂时保存到学习通云端草稿',
      warning: null
    }
  }
  if (failureAlert !== null) {
    return {
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warning: `平台提示暂时保存失败：${failureAlert}`
    }
  }
  if (tracked === null || !tracked.result.triggered) {
    return {
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warning: '未在页面中触发“暂时保存”入口，请在官方页面手动点击暂时保存或提交。'
    }
  }
  if (tracked.observedSaveRequest && tracked.statusCode !== null) {
    return {
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warning: `自动暂时保存返回异常响应（HTTP ${tracked.statusCode}），请在官方页面手动点击“暂时保存”或“提交”。`
    }
  }
  return {
    cloudDraftSaved: false,
    cloudDraftMessage: null,
    warning: '已触发“暂时保存”，但未观察到平台保存请求的成功响应，请在官方页面核对后再手动提交。'
  }
}

export function classifyStageOutcome(params: {
  filledQuestionCount: number
  uploadedFileCount: number
  cloudDraftSaved: boolean
  failedFills: readonly string[]
  failedFiles: ReadonlyArray<FailedStageFile>
}): {
  status: 'staged' | 'partial'
  message: string
  extraWarnings: string[]
} {
  const { filledQuestionCount, uploadedFileCount, cloudDraftSaved, failedFills, failedFiles } =
    params
  const summaryParts: string[] = []
  if (filledQuestionCount > 0) summaryParts.push(`已填入 ${filledQuestionCount} 道题正文`)
  if (uploadedFileCount > 0) summaryParts.push(`已上传 ${uploadedFileCount} 个附件`)
  if (cloudDraftSaved) summaryParts.push('已暂存云端草稿')

  // 任何一道题的正文写入失败、或任何附件未上传，都只能是 partial，
  // 绝不能在 message 里假装全部写入成功。
  const extraWarnings: string[] = []
  const partialDetails: string[] = [...failedFills]
  if (failedFills.length > 0) {
    extraWarnings.push(`以下题目的正文未能写入：${failedFills.join('；')}`)
  }
  if (failedFiles.length > 0) {
    extraWarnings.push(`以下附件未能上传：${formatFailedFiles(failedFiles)}`)
    for (const file of failedFiles) {
      partialDetails.push(`${file.name}（${file.reason}）`)
    }
  }
  const partial = partialDetails.length > 0
  const message = partial
    ? `${summaryParts.join('，')}。但以下内容未能写入：${partialDetails.join('；')}。请在官方提交区核对后手动补填/补传，再点击提交。`
    : `${summaryParts.join('，')}。请在官方提交区核对后手动点击提交。`

  return {
    status: partial ? 'partial' : 'staged',
    message,
    extraWarnings
  }
}

export function buildNeedsLoginStageResult(probe: HomeworkPageProbeResult): HomeworkStageResult {
  return {
    status: 'needs_login',
    message: STAGING_NEEDS_LOGIN_MESSAGE,
    probe,
    filledQuestionCount: 0,
    uploadedFiles: [],
    failedFiles: [],
    cloudDraftSaved: false,
    cloudDraftMessage: null,
    warnings: [...probe.warnings]
  }
}

export function buildNeedsReviewStageResult(
  probe: HomeworkPageProbeResult,
  reasons: HomeworkStageReviewReason[]
): HomeworkStageResult {
  return {
    status: 'needs_review',
    message: buildReviewMessage(reasons, probe.questions.length),
    probe,
    reviewReasons: reasons,
    filledQuestionCount: 0,
    uploadedFiles: [],
    failedFiles: [],
    cloudDraftSaved: false,
    cloudDraftMessage: null,
    warnings: [...probe.warnings]
  }
}
