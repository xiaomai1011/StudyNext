import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import { isDueAtUnknown, isPlatformTaskSubmitted } from '@shared/domain'
import {
  computeHomeworkProbeFingerprint,
  hasMeaningfulHtmlContent,
  htmlToReadablePlainText,
  markdownToSubmissionHtml,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  resolveAutoStageDecision
} from '@shared/homework-submission'
import type {
  HomeworkPageProbeResult,
  HomeworkProbedAttachment,
  HomeworkProbedQuestion,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  HomeworkStageResult,
  HomeworkStageReviewReason,
  Task
} from '@shared/types'
import { errorMessage, UserFacingError } from '../lib/errors'
import type { StudyNextStore } from '../storage/store'
import {
  findAssignmentIdentityConflict,
  findAssignmentIdentityDrift,
  isCompatibleHomeworkPath,
  parsePortalUrlAnchor,
  type PortalService,
  type PortalUrlAnchor
} from './service'
import { isAllowedPortalUrl } from './security'

export interface HomeworkStagingDeps {
  store: StudyNextStore
  portal: PortalService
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

interface FrameReadinessProbe {
  readyState: string
  subjectiveCount: number
  eduiCount: number
  fileInputCount: number
  questionBlockCount: number
  ueReady: boolean
  hasSubmitOrSave: boolean
}

interface RawProbedQuestion {
  questionKey: string
  questionIndex: number
  typeLabel: string
  promptHtml: string
  existingContentHtml: string
  existingAttachments: HomeworkProbedAttachment[]
  hasFileUploader: boolean
  fileInputIndex: number | null
}

interface RawFrameInspection {
  pageUrl: string
  pageTitle: string
  questions: RawProbedQuestion[]
  objectiveQuestionCount: number
  canSaveCloudDraft: boolean
  canSubmit: boolean
}

interface LoadedHomeworkContext {
  task: Task
  contents: Electron.WebContents
  targetFrame: Electron.WebFrameMain
  anchor: FrameAnchor
  probe: HomeworkPageProbeResult
}

interface NeedsLoginProbeOutcome {
  needsLogin: true
  pageUrl: string
  pageTitle: string
}

interface CdpDomNode {
  nodeId: number
  nodeName?: string
  attributes?: string[]
  children?: CdpDomNode[]
  contentDocument?: CdpDomNode
  shadowRoots?: CdpDomNode[]
}

export interface FrameAnchor {
  main: PortalUrlAnchor
  frame: PortalUrlAnchor
}

export interface AttachmentSnapshot {
  /** 去重后的附件身份：有 objectId 时为 `oid:<objectId>`，否则为 `file:<文件名>|<大小>`。 */
  keys: string[]
  objectIds: string[]
  /** 容器真实 DOM 中去重后的附件节点数量（不含从 HTML 文本解析出的副本）。 */
  containerItemCount: number
}

const FRAME_READY_POLL_MS = 200
const FRAME_READY_TIMEOUT_MS = 10_000
const UPLOAD_TIMEOUT_MS = 60_000
const UPLOAD_DOM_CONFIRM_TIMEOUT_MS = 4_000
const UPLOAD_DOM_CONFIRM_POLL_MS = 150
const CLOUD_DRAFT_SAVE_TIMEOUT_MS = 8_000
const UPLOAD_TOKEN_ATTRIBUTE = 'data-studynext-upload-token'

/**
 * 页面内递归收集文件输入框（含 open shadow root），并按 WebUploader 优先级
 * 挑选本题候选。探测与上传准备必须使用完全相同的候选集合，否则“探测到可上传”
 * 与“实际可唯一定位”会不一致。
 */
const PAGE_FILE_INPUT_HELPERS_JS = `
  const collectFileInputs = (root, bucket) => {
    const results = bucket || []
    const seen = new Set(results)
    const walk = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return
      if (node.shadowRoot) walk(node.shadowRoot)
      for (const input of node.querySelectorAll('input[type="file"]')) {
        if (seen.has(input)) continue
        seen.add(input)
        results.push(input)
      }
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot)
      }
    }
    walk(root)
    return results
  }
  const isWebUploaderInput = (input) => {
    if (!input) return false
    if (input.getAttribute('name') === 'file') return true
    const className = typeof input.className === 'string' ? input.className : ''
    if (className.split(/\\s+/).indexOf('webuploader-element-invisible') >= 0) return true
    try {
      return !!(input.closest('#pickfiles, #pickfiles2'))
    } catch (error) {
      return false
    }
  }
  const pickQuestionFileInputs = (container) => {
    const candidates = collectFileInputs(container)
    const preferred = candidates.filter(isWebUploaderInput)
    return preferred.length > 0 ? preferred : candidates
  }
  const clearUploadTokens = (root) => {
    const walk = (node) => {
      if (!node || typeof node.querySelectorAll !== 'function') return
      if (node.shadowRoot) walk(node.shadowRoot)
      for (const el of node.querySelectorAll('[data-studynext-upload-token]')) {
        el.removeAttribute('data-studynext-upload-token')
      }
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot)
      }
    }
    walk(root)
  }
`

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

function frameAnchorOf(url: string): PortalUrlAnchor | null {
  if (!url || !isAllowedPortalUrl(url)) return null
  return parsePortalUrlAnchor(url)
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
  const currentMain = frameAnchorOf(contents.getURL())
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
  const current = frameAnchorOf(frameUrl(frame))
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
  return [main, ...main.framesInSubtree.filter((frame) => frame !== main)].filter((frame) => {
    const candidate = frameAnchorOf(frameUrl(frame))
    if (!candidate) return false
    if (frame === main) {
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
  })
}

function normalizeFrameReadiness(value: unknown): FrameReadinessProbe {
  if (!value || typeof value !== 'object') {
    return {
      readyState: '',
      subjectiveCount: 0,
      eduiCount: 0,
      fileInputCount: 0,
      questionBlockCount: 0,
      ueReady: false,
      hasSubmitOrSave: false
    }
  }
  const record = value as Record<string, unknown>
  return {
    readyState: typeof record.readyState === 'string' ? record.readyState : '',
    subjectiveCount: typeof record.subjectiveCount === 'number' ? record.subjectiveCount : 0,
    eduiCount: typeof record.eduiCount === 'number' ? record.eduiCount : 0,
    fileInputCount: typeof record.fileInputCount === 'number' ? record.fileInputCount : 0,
    questionBlockCount:
      typeof record.questionBlockCount === 'number' ? record.questionBlockCount : 0,
    ueReady: record.ueReady === true,
    hasSubmitOrSave: record.hasSubmitOrSave === true
  }
}

function frameReadinessScore(probe: FrameReadinessProbe): number {
  return (
    probe.subjectiveCount * 1000 +
    probe.eduiCount * 100 +
    probe.fileInputCount * 10 +
    probe.questionBlockCount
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

  while (Date.now() < deadline) {
    if (contents.isDestroyed()) {
      throw new UserFacingError('PORTAL_NOT_OPEN', '官方作业页面已关闭，请重试。')
    }
    if (portal.isCurrentPageLogin()) {
      return { frame: contents.mainFrame, redirectedToLogin: true }
    }
    const currentMain = frameAnchorOf(contents.getURL())
    if (
      !currentMain ||
      currentMain.origin !== expectedMain.origin ||
      !isCompatibleHomeworkPath(currentMain, expectedMain) ||
      findAssignmentIdentityDrift(currentMain, expectedMain) !== null
    ) {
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
        const raw = (await frame.executeJavaScript(
          `(() => {
            const textareas = Array.from(
              document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')
            )
            const subjectiveCount = new Set(textareas).size
            const eduiCount = document.querySelectorAll('.edui-editor').length
            const fileInputCount = document.querySelectorAll('input[type="file"]').length
            const questionBlockCount = document.querySelectorAll(
              '.questionLi, .TiMu, .mark_item'
            ).length
            const ueReady =
              typeof window.UE === 'object' &&
              window.UE !== null &&
              typeof window.UE.getEditor === 'function'
            const hasSubmitOrSave =
              typeof window.saveWork === 'function' ||
              typeof window.btnBlueSubmit === 'function'
            return {
              readyState: document.readyState || '',
              subjectiveCount,
              eduiCount,
              fileInputCount,
              questionBlockCount,
              ueReady,
              hasSubmitOrSave
            }
          })()`,
          true
        )) as unknown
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

    const elapsed = Date.now() - startedAt
    if (bestProbe.subjectiveCount > 0) {
      const allEditorsMounted = bestProbe.eduiCount >= bestProbe.subjectiveCount
      const settledWithoutUE =
        bestProbe.readyState === 'complete' &&
        (allEditorsMounted || (!bestProbe.ueReady && elapsed >= 1200) || elapsed >= 2500)
      if (allEditorsMounted || settledWithoutUE) {
        return { frame: bestFrame, redirectedToLogin: false }
      }
    } else if (
      bestProbe.questionBlockCount > 0 &&
      bestProbe.readyState === 'complete' &&
      elapsed >= 1200
    ) {
      return { frame: bestFrame, redirectedToLogin: false }
    } else if (
      bestProbe.hasSubmitOrSave &&
      bestProbe.readyState === 'complete' &&
      elapsed >= 1500
    ) {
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
    `(() => {
      ${PAGE_FILE_INPUT_HELPERS_JS}
      const uniqueTextareas = []
      const seenTextareas = new Set()
      for (const el of document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')) {
        if (!seenTextareas.has(el)) {
          seenTextareas.add(el)
          uniqueTextareas.push(el)
        }
      }

      const allFileInputs = collectFileInputs(document)

      const cleanText = (value) =>
        String(value || '')
          .replace(/\\s+/g, ' ')
          .trim()

      const extractAttachmentsFromRoot = (root, bucket, seenKeys) => {
        if (!root) return
        const pushItem = (name, size, objectId) => {
          const cleanName = cleanText(name)
          const cleanObj = cleanText(objectId) || null
          const cleanSize = cleanText(size) || null
          if (!cleanName && !cleanObj) return
          const dedupeKey = cleanObj ? 'obj:' + cleanObj : 'name:' + cleanName
          if (seenKeys.has(dedupeKey)) return
          seenKeys.add(dedupeKey)
          bucket.push({
            name: cleanName || cleanObj || '未命名附件',
            size: cleanSize,
            objectId: cleanObj
          })
        }
        for (const iframe of root.querySelectorAll('iframe.attach-iframe')) {
          pushItem(
            iframe.getAttribute('filename') ||
              iframe.getAttribute('data-filename') ||
              iframe.getAttribute('title'),
            iframe.getAttribute('filesize') || iframe.getAttribute('data-filesize'),
            iframe.getAttribute('objectid') || iframe.getAttribute('data-objectid')
          )
        }
        for (const item of root.querySelectorAll('[data-attach-name], .attach-item')) {
          const sizeEl = item.querySelector('.size, .attach-size, .file-size')
          pushItem(
            item.getAttribute('data-attach-name') ||
              item.getAttribute('filename') ||
              item.getAttribute('title') ||
              item.textContent,
            item.getAttribute('data-attach-size') ||
              item.getAttribute('filesize') ||
              (sizeEl ? sizeEl.textContent : ''),
            item.getAttribute('objectid') ||
              item.getAttribute('data-objectid') ||
              item.getAttribute('data-object-id')
          )
        }
      }

      const usedKeys = new Set()
      const questions = uniqueTextareas.map((textarea, idx) => {
        const rawId = cleanText(textarea.id)
        const rawName = cleanText(textarea.getAttribute('name'))
        let questionKey = rawId || rawName || 'answer_' + idx
        if (usedKeys.has(questionKey)) {
          questionKey = questionKey + '_' + idx
        }
        usedKeys.add(questionKey)

        const container =
          textarea.closest(
            '.questionLi, .padBom50, .TiMu, .mark_item, .singleQuesId, [data-question-id]'
          ) || textarea.parentElement

        let typeLabel = '主观题'
        if (container) {
          const typeEl = container.querySelector(
            '.colorShallow, .type_tit, .questionType, .newZy_TItle, [data-question-type]'
          )
          const parsedLabel = cleanText(typeEl ? typeEl.textContent : '')
          if (parsedLabel) {
            typeLabel = parsedLabel.replace(/^[（([【]+|[）)\\]】]+$/g, '').trim() || '主观题'
          }
        }

        let promptHtml = ''
        if (container) {
          const promptEl = container.querySelector(
            '.mark_name, .qtContent, .Zy_TItle, .question-title, .title, [data-question-prompt]'
          )
          const sourceEl = promptEl || container
          const clone = sourceEl.cloneNode(true)
          const stripSelectors = promptEl
            ? '.edui-editor, textarea, script, style, .webuploader-container, input'
            : '.edui-editor, textarea, script, style, .webuploader-container, input, .stem_answer, .answerBg, .sub_answer, .attach-list, .fileList'
          for (const node of clone.querySelectorAll(stripSelectors)) {
            node.remove()
          }
          promptHtml = String(clone.innerHTML || '').trim()
        }

        let existingContentHtml = ''
        let readFromUE = false
        try {
          const ue = window.UE
          const editorId = rawId || questionKey
          if (ue && typeof ue.getEditor === 'function' && editorId) {
            const ed = ue.getEditor(editorId)
            if (ed && typeof ed.getContent === 'function') {
              const content = String(ed.getContent() || '')
              if (ed.isReady || content.trim().length > 0) {
                existingContentHtml = content
                readFromUE = true
              } else if (ed.body && typeof ed.body.innerHTML === 'string') {
                existingContentHtml = ed.body.innerHTML
                readFromUE = true
              }
            }
          }
        } catch {
          readFromUE = false
        }

        const editorIframe =
          (container ? container.querySelector('.edui-editor iframe') : null) ||
          document.getElementById('ueditor_' + idx)
        if (!readFromUE || existingContentHtml.trim().length === 0) {
          try {
            const iframeBody =
              editorIframe &&
              editorIframe.tagName === 'IFRAME' &&
              editorIframe.contentDocument &&
              editorIframe.contentDocument.body
                ? String(editorIframe.contentDocument.body.innerHTML || '')
                : ''
            if (iframeBody.trim().length > 0) {
              existingContentHtml = iframeBody
            } else if (!readFromUE && typeof textarea.value === 'string') {
              existingContentHtml = textarea.value
            }
          } catch {
            if (!readFromUE && typeof textarea.value === 'string') {
              existingContentHtml = textarea.value
            }
          }
        }
        if (existingContentHtml.trim().length === 0 && typeof textarea.value === 'string' && textarea.value.trim().length > 0) {
          existingContentHtml = textarea.value
        }

        const existingAttachments = []
        const seenAttach = new Set()
        if (container) {
          extractAttachmentsFromRoot(container, existingAttachments, seenAttach)
        }
        try {
          if (
            editorIframe &&
            editorIframe.tagName === 'IFRAME' &&
            editorIframe.contentDocument
          ) {
            extractAttachmentsFromRoot(
              editorIframe.contentDocument,
              existingAttachments,
              seenAttach
            )
          }
        } catch {
          // 忽略不可访问的 iframe
        }
        if (existingContentHtml) {
          const tempDiv = document.createElement('div')
          tempDiv.innerHTML = existingContentHtml
          extractAttachmentsFromRoot(tempDiv, existingAttachments, seenAttach)
        }

        let fileInput = null
        if (container) {
          // 多个候选时仍标记为“存在上传控件”，让上传准备阶段给出精确报错。
          const candidates = pickQuestionFileInputs(container)
          fileInput = candidates.length > 0 ? candidates[0] : null
        }
        if (!fileInput && uniqueTextareas.length === 1 && allFileInputs.length > 0) {
          fileInput = allFileInputs[0]
        }
        const fileInputIndex = fileInput ? allFileInputs.indexOf(fileInput) : null

        return {
          questionKey,
          questionIndex: idx + 1,
          typeLabel,
          promptHtml,
          existingContentHtml,
          existingAttachments,
          hasFileUploader: fileInput !== null,
          fileInputIndex
        }
      })

      const blockCandidates = Array.from(document.querySelectorAll('.questionLi, .TiMu, .mark_item'))
      const blockSet = new Set(blockCandidates)
      const topBlocks = blockCandidates.filter((el) => {
        let parent = el.parentElement
        while (parent) {
          if (blockSet.has(parent)) return false
          parent = parent.parentElement
        }
        return true
      })
      let objectiveQuestionCount = 0
      for (const block of topBlocks) {
        const hasSubjective =
          block.querySelector('textarea[id^="answer"], textarea[name^="answer"]') !== null
        if (hasSubjective) continue
        const hasObjective =
          block.querySelector('input[type="radio"], input[type="checkbox"]') !== null
        if (hasObjective) objectiveQuestionCount += 1
      }

      const actionControls = Array.from(
        document.querySelectorAll(
          'a, button, input[type="button"], input[type="submit"], span.jb_btn, .saveBtn, .submitBtn'
        )
      )
      const controlText = (el) => {
        if (el.tagName === 'INPUT') return cleanText(el.value)
        return cleanText(el.textContent)
      }
      const canSaveCloudDraft =
        typeof window.saveWork === 'function' ||
        actionControls.some((el) => controlText(el).includes('暂时保存'))
      const canSubmit =
        typeof window.btnBlueSubmit === 'function' ||
        actionControls.some((el) => controlText(el).includes('提交'))

      return {
        pageUrl: location.href || '',
        pageTitle: document.title || '',
        questions,
        objectiveQuestionCount,
        canSaveCloudDraft,
        canSubmit
      }
    })()`,
    true
  )) as unknown

  if (!raw || typeof raw !== 'object') {
    return {
      pageUrl: '',
      pageTitle: '',
      questions: [],
      objectiveQuestionCount: 0,
      canSaveCloudDraft: false,
      canSubmit: false
    }
  }
  const record = raw as Record<string, unknown>
  const rawQuestions = Array.isArray(record.questions) ? record.questions : []
  const questions: RawProbedQuestion[] = []
  for (const item of rawQuestions) {
    if (!item || typeof item !== 'object') continue
    const q = item as Record<string, unknown>
    const rawAttachments = Array.isArray(q.existingAttachments) ? q.existingAttachments : []
    const existingAttachments: HomeworkProbedAttachment[] = []
    for (const att of rawAttachments) {
      if (!att || typeof att !== 'object') continue
      const a = att as Record<string, unknown>
      const name = typeof a.name === 'string' && a.name.trim() ? a.name.trim() : '未命名附件'
      existingAttachments.push({
        name,
        size: typeof a.size === 'string' && a.size.trim() ? a.size.trim() : null,
        objectId: typeof a.objectId === 'string' && a.objectId.trim() ? a.objectId.trim() : null
      })
    }
    const fileInputIndex =
      typeof q.fileInputIndex === 'number' && Number.isInteger(q.fileInputIndex)
        ? q.fileInputIndex
        : null
    questions.push({
      questionKey:
        typeof q.questionKey === 'string' && q.questionKey.trim()
          ? q.questionKey.trim()
          : `answer_${questions.length}`,
      questionIndex:
        typeof q.questionIndex === 'number' && Number.isFinite(q.questionIndex)
          ? Math.max(1, Math.floor(q.questionIndex))
          : questions.length + 1,
      typeLabel:
        typeof q.typeLabel === 'string' && q.typeLabel.trim() ? q.typeLabel.trim() : '主观题',
      promptHtml: typeof q.promptHtml === 'string' ? q.promptHtml : '',
      existingContentHtml: typeof q.existingContentHtml === 'string' ? q.existingContentHtml : '',
      existingAttachments,
      hasFileUploader: q.hasFileUploader === true && fileInputIndex !== null,
      fileInputIndex
    })
  }
  return {
    pageUrl: typeof record.pageUrl === 'string' ? record.pageUrl : '',
    pageTitle: typeof record.pageTitle === 'string' ? record.pageTitle : '',
    questions,
    objectiveQuestionCount:
      typeof record.objectiveQuestionCount === 'number' &&
      Number.isFinite(record.objectiveQuestionCount)
        ? Math.max(0, Math.floor(record.objectiveQuestionCount))
        : 0,
    canSaveCloudDraft: record.canSaveCloudDraft === true,
    canSubmit: record.canSubmit === true
  }
}

function buildProbeResult(
  task: Task,
  contents: Electron.WebContents,
  raw: RawFrameInspection
): HomeworkPageProbeResult {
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

  const pageUrl =
    raw.pageUrl || (!contents.isDestroyed() ? contents.getURL() : (task.sourceUrl ?? ''))
  const pageTitle =
    raw.pageTitle || (!contents.isDestroyed() ? contents.getTitle() : '') || task.title

  const isReadOnlyWorkView = /\/work\/(?:view|selectWorkQuestionYiPiYue)(?:[/?#]|$)/i.test(pageUrl)
  const dueMs = Date.parse(task.dueAt)
  const pastDue = !isDueAtUnknown(task.dueAt) && Number.isFinite(dueMs) && dueMs < Date.now()
  const unsubmitted = task.status !== 'done' && !isPlatformTaskSubmitted(task.platformStatusKind)
  const submissionClosed =
    questions.length === 0 &&
    !raw.canSubmit &&
    !raw.canSaveCloudDraft &&
    isReadOnlyWorkView &&
    pastDue &&
    unsubmitted

  const warnings: string[] = []
  if (questions.length === 0) {
    if (submissionClosed) {
      warnings.push(
        '学习通已将该作业切为只读查看页（已截止不可作答），已自动移出「今天」待交清单；若老师后续开放补交，可在「作业 → 已截止归档」中恢复。'
      )
    } else if (isReadOnlyWorkView) {
      warnings.push(
        '当前作业页为学习通只读查看页（已截止或已提交），不支持自动填写与上传；若老师开放补交请在官方页核对。'
      )
    } else if (raw.objectiveQuestionCount > 0) {
      warnings.push('当前作业页面仅检测到客观题，未发现主观题作答框。')
    } else {
      warnings.push('未能识别到主观题作答框，该作业可能已截止、已提交或采用特殊页面结构。')
    }
  }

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

const NEEDS_LOGIN_MESSAGE = '学习通登录状态已失效，请先完成登录后再读取作业题目与模板。'

function buildNeedsLoginProbe(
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
  const probe = buildProbeResult(task, contents, raw)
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

function buildReviewMessage(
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

interface FillOutcome {
  filled: boolean
  reason: string | null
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

function buildContentMarker(html: string): string {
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
  const payload = JSON.stringify({
    id: questionKey,
    html,
    append,
    marker: buildContentMarker(html)
  })
  const result = (await targetFrame.executeJavaScript(
    `(async (payload) => {
      const { id, html, append, marker } = payload
      const findTextarea = () => {
        const byId = document.getElementById(id)
        if (byId && byId.tagName === 'TEXTAREA') return byId
        const all = Array.from(
          document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')
        )
        return all.find((el) => el.id === id || el.getAttribute('name') === id) || null
      }
      const normalizeForVerification = (raw) =>
        String(raw || '')
          .replace(/<script[\\s\\S]*?<\\/script>/gi, ' ')
          .replace(/<style[\\s\\S]*?<\\/style>/gi, ' ')
          .replace(
            /<iframe[^>]*class=["'][^"']*attach-iframe[^"']*["'][^>]*>[\\s\\S]*?<\\/iframe>/gi,
            ' '
          )
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .replace(/&amp;/gi, '&')
          .replace(/&lt;/gi, '<')
          .replace(/&gt;/gi, '>')
          .replace(/&quot;/gi, '"')
          .replace(/&#39;/g, "'")
          .replace(/\\s+/g, '')
      const hasContent = (raw) => {
        const str = String(raw || '')
        if (
          /<img\\b/i.test(str) ||
          /<hr\\b/i.test(str) ||
          /<iframe\\b[^>]*attach-iframe/i.test(str)
        ) {
          return true
        }
        return normalizeForVerification(str).length > 0
      }
      const countHr = (raw) => (String(raw || '').match(/<hr\\b/gi) || []).length
      const countImg = (raw) => (String(raw || '').match(/<img\\b/gi) || []).length
      const expectedHr = countHr(html)
      const expectedImg = countImg(html)
      const matchesWrite = (live, before) => {
        if (!hasContent(live)) return false
        const beforeHr = countHr(before)
        const afterHr = countHr(live)
        const beforeImg = countImg(before)
        const afterImg = countImg(live)
        const appendingToExisting = append && hasContent(before)
        const normalizedLive = normalizeForVerification(live)
        if (marker) {
          if (!normalizedLive.includes(marker)) return false
          if (expectedHr > 0 && afterHr < (appendingToExisting ? beforeHr + expectedHr : expectedHr)) {
            return false
          }
          if (expectedImg > 0 && afterImg < (appendingToExisting ? beforeImg + expectedImg : expectedImg)) {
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

      const textarea = findTextarea()
      if (!textarea) return { filled: false, reason: '未找到目标题目的答题框' }

      const ue = window.UE
      const editorId = textarea.id || id
      if (ue && typeof ue.getEditor === 'function' && editorId) {
        let ed = null
        try {
          ed = ue.getEditor(editorId)
        } catch {
          ed = null
        }
        if (!ed || typeof ed.setContent !== 'function') {
          return { filled: false, reason: 'UEditor 实例不可用，未写入正文' }
        }
        if (!ed.isReady && typeof ed.ready === 'function') {
          await new Promise((resolve) => {
            const timer = setTimeout(() => resolve(false), 2000)
            try {
              ed.ready(() => {
                clearTimeout(timer)
                resolve(true)
              })
            } catch {
              clearTimeout(timer)
              resolve(false)
            }
          })
        }
        if (!ed.isReady && !ed.body) {
          return { filled: false, reason: 'UEditor 未就绪，未写入正文' }
        }
        let current = ''
        let finalHtml = html
        try {
          current = typeof ed.getContent === 'function' ? String(ed.getContent() || '') : ''
          if (append && hasContent(current)) {
            finalHtml = current + '<p><br/></p>' + html
          }
          ed.setContent(finalHtml, false)
          if (typeof ed.sync === 'function') ed.sync()
        } catch (error) {
          return {
            filled: false,
            reason: 'UEditor 写入异常：' + String(error && error.message ? error.message : error)
          }
        }
        let live = ''
        try {
          live = typeof ed.getContent === 'function' ? String(ed.getContent() || '') : ''
        } catch (error) {
          return {
            filled: false,
            reason: 'UEditor 回读异常：' + String(error && error.message ? error.message : error)
          }
        }
        if (!hasContent(live)) {
          return { filled: false, reason: 'UEditor 回读内容为空，正文未真正写入' }
        }
        if (!matchesWrite(live, current)) {
          return { filled: false, reason: 'UEditor 回读内容与预期正文不一致' }
        }
        if (textarea.value !== live) {
          textarea.value = live
          textarea.dispatchEvent(new Event('input', { bubbles: true }))
          textarea.dispatchEvent(new Event('change', { bubbles: true }))
        }
        return { filled: true, reason: null }
      }

      // 页面没有 UEditor：回退到纯 textarea 赋值并回读验证。
      const current = String(textarea.value || '')
      const finalHtml = append && hasContent(current) ? current + '<p><br/></p>' + html : html
      textarea.value = finalHtml
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
      textarea.dispatchEvent(new Event('change', { bubbles: true }))
      const live = String(textarea.value || '')
      if (!hasContent(live)) {
        return { filled: false, reason: '答题框回读内容为空，正文未真正写入' }
      }
      if (!matchesWrite(live, current)) {
        return { filled: false, reason: '答题框回读内容与预期正文不一致' }
      }
      return { filled: true, reason: null }
    })(${payload})`,
    true
  )) as unknown
  if (!result || typeof result !== 'object') {
    return { filled: false, reason: '答题框写入脚本未返回结果' }
  }
  const record = result as Record<string, unknown>
  return {
    filled: record.filled === true,
    reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : null
  }
}

/**
 * 递归遍历 DOM 快照（含 iframe 文档与 shadow root），收集带指定属性的节点。
 */
function collectNodesByAttribute(root: CdpDomNode, attribute: string, value: string): number[] {
  const matches: number[] = []
  const visited = new Set<CdpDomNode>()
  const walk = (node: CdpDomNode | undefined): void => {
    if (!node || visited.has(node)) return
    visited.add(node)
    const attributes = node.attributes
    if (Array.isArray(attributes)) {
      for (let index = 0; index + 1 < attributes.length; index += 2) {
        if (
          attributes[index] === attribute &&
          attributes[index + 1] === value &&
          typeof node.nodeId === 'number'
        ) {
          matches.push(node.nodeId)
        }
      }
    }
    if (node.contentDocument) walk(node.contentDocument)
    if (Array.isArray(node.shadowRoots)) {
      for (const shadow of node.shadowRoots) walk(shadow)
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child)
    }
  }
  walk(root)
  return matches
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

interface CdpFrameTreeNode {
  frame?: { id?: string; url?: string }
  childFrames?: CdpFrameTreeNode[]
}

function findCdpFrameUrlById(node: CdpFrameTreeNode | undefined, frameId: string): string | null {
  if (!node) return null
  if (node.frame?.id === frameId) {
    return typeof node.frame.url === 'string' ? node.frame.url : ''
  }
  if (!Array.isArray(node.childFrames)) return null
  for (const child of node.childFrames) {
    const found = findCdpFrameUrlById(child, frameId)
    if (found !== null) return found
  }
  return null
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
      functionDeclaration:
        'function () { return this.ownerDocument && this.ownerDocument.location ? String(this.ownerDocument.location.href) : "" }',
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

function assertUploadOwnerUrlMatchesAnchor(ownerUrl: string, anchor: FrameAnchor): void {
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
      const frameUrl = findCdpFrameUrlById(tree?.frameTree, frameId)
      if (frameUrl) ownerUrls.push(frameUrl)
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
    `(() => {
      ${PAGE_FILE_INPUT_HELPERS_JS}
      const token = ${JSON.stringify(token)}
      return collectFileInputs(document).filter(
        (input) => input.getAttribute('${UPLOAD_TOKEN_ATTRIBUTE}') === token
      ).length
    })()`,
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

/** 在页面内统计某个题目容器（含编辑器 iframe 与 UEditor 正文）的附件快照。
 *
 * 关键点：同一附件可能同时出现在容器 DOM、编辑器 iframe、textarea.value 与
 * `UE.getContent()` 中，因此绝不能把各处命中的数量直接相加。这里统一按
 * “附件身份”去重：有 objectId 用 `oid:<objectId>`，没有 objectId 用
 * `file:<文件名>|<大小>`，并单独统计容器真实 DOM 中的去重节点数，供页面
 * 不回传 objectId 时判断“是否真的新增了附件”。 */
const ATTACHMENT_SNAPSHOT_JS = `
  const cleanAttachmentText = (value) => String(value || '').replace(/\\s+/g, ' ').trim()
  const attachmentKeyOf = (name, size, objectId) => {
    const oid = cleanAttachmentText(objectId)
    if (oid) return 'oid:' + oid
    const fileName = cleanAttachmentText(name)
    const fileSize = cleanAttachmentText(size)
    if (!fileName && !fileSize) return ''
    return 'file:' + fileName + '|' + fileSize
  }
  const snapshotAttachments = (container, textarea) => {
    const keys = new Set()
    const objectIds = new Set()
    const seenNodes = new Set()
    let containerItemCount = 0

    const recordNode = (node, countContainerItem) => {
      if (!node || seenNodes.has(node)) return
      seenNodes.add(node)
      const sizeEl =
        typeof node.querySelector === 'function'
          ? node.querySelector('.size, .attach-size, .file-size')
          : null
      const name =
        node.getAttribute('filename') ||
        node.getAttribute('data-filename') ||
        node.getAttribute('data-attach-name') ||
        node.getAttribute('title') ||
        (node.textContent ? String(node.textContent) : '')
      const size =
        node.getAttribute('filesize') ||
        node.getAttribute('data-filesize') ||
        node.getAttribute('data-attach-size') ||
        (sizeEl ? String(sizeEl.textContent || '') : '')
      const objectId =
        node.getAttribute('objectid') ||
        node.getAttribute('data-objectid') ||
        node.getAttribute('data-object-id') ||
        ''
      const key = attachmentKeyOf(name, size, objectId)
      if (!key) return
      keys.add(key)
      const cleanObjectId = cleanAttachmentText(objectId)
      if (cleanObjectId) objectIds.add(cleanObjectId)
      if (countContainerItem) containerItemCount += 1
    }

    const recordRoot = (root, countContainerItem) => {
      if (!root || typeof root.querySelectorAll !== 'function') return
      for (const node of root.querySelectorAll(
        'iframe.attach-iframe, .attach-item, [data-uploaded-file]'
      )) {
        recordNode(node, countContainerItem)
      }
    }

    // 同一份 HTML（textarea 与 UEditor 正文）可能重复出现，用附件身份去重；
    // 解析出的节点不属于容器真实 DOM，不参与 containerItemCount。
    const recordHtml = (html) => {
      const text = String(html || '')
      if (!text) return
      let temp = null
      try {
        temp = document.createElement('div')
        temp.innerHTML = text
      } catch (error) {
        return
      }
      recordRoot(temp, false)
    }

    if (container) {
      recordRoot(container, true)
      for (const frame of container.querySelectorAll('.edui-editor iframe')) {
        try {
          if (frame.contentDocument) recordRoot(frame.contentDocument, true)
        } catch (error) {
          /* 忽略不可访问的编辑器 iframe */
        }
      }
    }
    if (textarea) recordHtml(textarea.value)
    try {
      const ue = window.UE
      const editorId = textarea && textarea.id
      if (ue && typeof ue.getEditor === 'function' && editorId) {
        const ed = ue.getEditor(editorId)
        if (ed && typeof ed.getContent === 'function') recordHtml(ed.getContent())
      }
    } catch (error) {
      /* 忽略未就绪的 UEditor */
    }
    return {
      keys: Array.from(keys),
      objectIds: Array.from(objectIds),
      containerItemCount
    }
  }
`

function emptySnapshot(): AttachmentSnapshot {
  return { keys: [], objectIds: [], containerItemCount: 0 }
}

function normalizeSnapshot(value: unknown): AttachmentSnapshot {
  if (!value || typeof value !== 'object') return emptySnapshot()
  const record = value as Record<string, unknown>
  const collectStrings = (raw: unknown): string[] => {
    const out: string[] = []
    if (!Array.isArray(raw)) return out
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim())
    }
    return out
  }
  return {
    keys: collectStrings(record.keys),
    objectIds: collectStrings(record.objectIds),
    containerItemCount:
      typeof record.containerItemCount === 'number' && Number.isFinite(record.containerItemCount)
        ? Math.max(0, Math.floor(record.containerItemCount))
        : 0
  }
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

async function snapshotQuestionAttachments(
  targetFrame: Electron.WebFrameMain,
  questionKey: string
): Promise<AttachmentSnapshot> {
  const payload = JSON.stringify({ questionKey })
  const result = (await targetFrame.executeJavaScript(
    `(() => {
      ${ATTACHMENT_SNAPSHOT_JS}
      const { questionKey } = ${payload}
      const byId = document.getElementById(questionKey)
      const all = Array.from(
        document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')
      )
      const textarea =
        byId && byId.tagName === 'TEXTAREA'
          ? byId
          : all.find(
              (el) => el.id === questionKey || el.getAttribute('name') === questionKey
            ) || null
      const container = textarea
        ? textarea.closest(
            '.questionLi, .padBom50, .TiMu, .mark_item, .singleQuesId, [data-question-id]'
          ) || textarea.parentElement
        : null
      return snapshotAttachments(container, textarea)
    })()`,
    true
  )) as unknown
  return normalizeSnapshot(result)
}

interface UploadPreparation {
  ok: boolean
  reason: string | null
  before: AttachmentSnapshot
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
  const payload = JSON.stringify({ questionKey, token, allowSingleQuestionFallback })
  const result = (await targetFrame.executeJavaScript(
    `(() => {
      ${ATTACHMENT_SNAPSHOT_JS}
      ${PAGE_FILE_INPUT_HELPERS_JS}
      const { questionKey, token, allowSingleQuestionFallback } = ${payload}
      const emptyBefore = { keys: [], objectIds: [], containerItemCount: 0 }
      clearUploadTokens(document)
      const byId = document.getElementById(questionKey)
      const all = Array.from(
        document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')
      )
      const textarea =
        byId && byId.tagName === 'TEXTAREA'
          ? byId
          : all.find(
              (el) => el.id === questionKey || el.getAttribute('name') === questionKey
            ) || null
      if (!textarea) {
        return { ok: false, reason: '未找到目标题目的答题框', before: emptyBefore }
      }
      const container =
        textarea.closest(
          '.questionLi, .padBom50, .TiMu, .mark_item, .singleQuesId, [data-question-id]'
        ) || textarea.parentElement
      if (!container) {
        return { ok: false, reason: '未找到目标题目的答题容器', before: emptyBefore }
      }
      // 递归收集（含 open shadow root）本题的所有候选文件输入框，优先
      // WebUploader 专用控件；数量不是恰好 1 个时失败关闭，绝不猜测。
      let candidates = pickQuestionFileInputs(container)
      if (candidates.length === 0 && allowSingleQuestionFallback) {
        candidates = pickQuestionFileInputs(document)
      }
      if (candidates.length === 0) {
        return {
          ok: false,
          reason: '未找到本题的文件上传控件',
          before: emptyBefore
        }
      }
      if (candidates.length > 1) {
        return {
          ok: false,
          reason: '本题检测到多个候选文件上传控件，无法唯一确定目标，请在官方页手动上传',
          before: emptyBefore
        }
      }
      const input = candidates[0]
      input.value = ''
      input.setAttribute('data-studynext-upload-token', token)
      return { ok: true, reason: null, before: snapshotAttachments(container, textarea) }
    })()`,
    true
  )) as unknown
  if (!result || typeof result !== 'object') {
    return { ok: false, reason: '附件上传准备脚本未返回结果', before: emptySnapshot() }
  }
  const record = result as Record<string, unknown>
  return {
    ok: record.ok === true,
    reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : null,
    before: normalizeSnapshot(record.before)
  }
}

async function clearUploadToken(targetFrame: Electron.WebFrameMain): Promise<void> {
  try {
    await targetFrame.executeJavaScript(
      `(() => {
        ${PAGE_FILE_INPUT_HELPERS_JS}
        clearUploadTokens(document)
        return true
      })()`,
      true
    )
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
  await targetFrame.executeJavaScript(
    `(() => {
      if (!window.__studynextOrigAlert) {
        window.__studynextOrigAlert = window.alert
      }
      window.__studynextAlertMessages = []
      if (window.__studynextAlertRestoreTimer) {
        clearTimeout(window.__studynextAlertRestoreTimer)
      }
      window.alert = function (msg) {
        if (Array.isArray(window.__studynextAlertMessages)) {
          window.__studynextAlertMessages.push(String(msg == null ? '' : msg))
        }
      }
      window.__studynextAlertRestoreTimer = setTimeout(() => {
        if (window.__studynextOrigAlert) {
          window.alert = window.__studynextOrigAlert
          delete window.__studynextOrigAlert
        }
        delete window.__studynextAlertRestoreTimer
      }, 12000)
    })()`,
    true
  )
}

async function restoreAlertCapture(targetFrame: Electron.WebFrameMain): Promise<string[]> {
  try {
    const messages = (await targetFrame.executeJavaScript(
      `(() => {
        if (window.__studynextAlertRestoreTimer) {
          clearTimeout(window.__studynextAlertRestoreTimer)
          delete window.__studynextAlertRestoreTimer
        }
        if (window.__studynextOrigAlert) {
          window.alert = window.__studynextOrigAlert
          delete window.__studynextOrigAlert
        }
        const captured = Array.isArray(window.__studynextAlertMessages)
          ? [...window.__studynextAlertMessages]
          : []
        delete window.__studynextAlertMessages
        return captured
      })()`,
      true
    )) as unknown
    return Array.isArray(messages)
      ? messages.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

async function triggerCloudDraftSave(
  targetFrame: Electron.WebFrameMain
): Promise<{ triggered: boolean; pageHint: string }> {
  const result = (await targetFrame.executeJavaScript(
    `(() => {
      let triggered = false
      try {
        if (typeof window.saveWork === 'function') {
          window.saveWork()
          triggered = true
        } else {
          const candidates = Array.from(
            document.querySelectorAll(
              'a, button, input[type="button"], input[type="submit"], span.jb_btn, .saveBtn'
            )
          )
          const btn = candidates.find((el) => {
            const label = el.tagName === 'INPUT' ? String(el.value || '') : String(el.textContent || '')
            return label.includes('暂时保存')
          })
          if (btn && typeof btn.click === 'function') {
            btn.click()
            triggered = true
          }
        }
      } catch {
        triggered = false
      }
      const bodyText = document.body ? String(document.body.innerText || '') : ''
      const match = bodyText.match(/(?:保存成功|暂存成功|草稿已保存)/)
      return { triggered, pageHint: match ? match[0] : '' }
    })()`,
    true
  )) as unknown
  if (!result || typeof result !== 'object') {
    return { triggered: false, pageHint: '' }
  }
  const record = result as Record<string, unknown>
  return {
    triggered: record.triggered === true,
    pageHint: typeof record.pageHint === 'string' ? record.pageHint : ''
  }
}

async function scrollTargetIntoView(
  targetFrame: Electron.WebFrameMain,
  firstQuestionKey: string | null
): Promise<void> {
  try {
    const payload = JSON.stringify({ firstQuestionKey })
    await targetFrame.executeJavaScript(
      `((payload) => {
        const { firstQuestionKey } = payload
        let target = null
        if (firstQuestionKey) {
          const ta =
            document.getElementById(firstQuestionKey) ||
            Array.from(
              document.querySelectorAll('textarea[id^="answer"], textarea[name^="answer"]')
            ).find((el) => el.id === firstQuestionKey || el.getAttribute('name') === firstQuestionKey)
          if (ta) {
            target =
              ta.closest('.questionLi, .padBom50, .TiMu, .mark_item, .singleQuesId') ||
              (ta.parentElement && ta.parentElement.querySelector('.edui-editor')) ||
              ta
          }
        }
        if (!target) {
          const candidates = Array.from(
            document.querySelectorAll(
              'a, button, input[type="button"], input[type="submit"], span.jb_btn, .submitBtn'
            )
          )
          target =
            candidates.find((el) => {
              const label =
                el.tagName === 'INPUT' ? String(el.value || '') : String(el.textContent || '')
              return label.includes('提交')
            }) || null
        }
        if (target && typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }
      })(${payload})`,
      true
    )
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

function formatFailedFiles(failedFiles: ReadonlyArray<{ name: string; reason: string }>): string {
  return failedFiles
    .slice(0, 3)
    .map((file) => `${file.name}（${file.reason}）`)
    .join('、')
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
    const message = '学习通登录状态已失效，请先完成登录后再上传到提交区。'
    emitProgress('error', message)
    return {
      status: 'needs_login',
      message,
      probe: buildNeedsLoginProbe(loaded, request.taskId),
      filledQuestionCount: 0,
      uploadedFiles: [],
      failedFiles: [],
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warnings: [NEEDS_LOGIN_MESSAGE]
    }
  }

  const { contents, targetFrame, anchor, probe } = loaded
  if (probe.needsLogin) {
    const message = '学习通登录状态已失效，请先完成登录后再上传到提交区。'
    emitProgress('error', message)
    return {
      status: 'needs_login',
      message,
      probe,
      filledQuestionCount: 0,
      uploadedFiles: [],
      failedFiles: [],
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warnings: [...probe.warnings]
    }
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
    return {
      status: 'needs_review',
      message: buildReviewMessage(decision.reasons, probe.questions.length),
      probe,
      reviewReasons: decision.reasons,
      filledQuestionCount: 0,
      uploadedFiles: [],
      failedFiles: [],
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warnings: [...probe.warnings]
    }
  }

  const warnings: string[] = [...probe.warnings]
  const uploadedFiles: Array<{ name: string; filePath: string; questionKey: string }> = []
  const failedFiles: Array<{ name: string; filePath: string; reason: string }> = []
  const failedFills: string[] = []
  let filledQuestionCount = 0
  let cloudDraftSaved = false
  let cloudDraftMessage: string | null = null

  const questionByKey = new Map(probe.questions.map((q) => [q.questionKey, q]))
  const uploadQueue: Array<{
    questionKey: string
    filePath: string
    name: string
  }> = []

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
      const failureDetails: string[] = [...failedFills]
      if (failedFiles.length > 0) failureDetails.push(`附件：${formatFailedFiles(failedFiles)}`)
      const failureMessage =
        failureDetails.length > 0
          ? `未能向官方提交区写入任何内容：${failureDetails.join('；')}。请在官方页面手动填写或上传。`
          : '未能向官方提交区写入任何内容，请在官方页面手动填写或上传。'
      if (request.autoSaveCloudDraft) {
        warnings.push('未写入任何内容，已跳过自动“暂时保存”。')
      }
      emitProgress('error', failureMessage)
      return {
        status: 'failed',
        message: failureMessage,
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
        let tracked: {
          result: { triggered: boolean; pageHint: string }
          statusCode: number | null
          observedSaveRequest: boolean
        } | null = null
        try {
          tracked = await deps.portal.runWithCloudDraftSaveTracking<{
            triggered: boolean
            pageHint: string
          }>(() => triggerCloudDraftSave(targetFrame), CLOUD_DRAFT_SAVE_TIMEOUT_MS)
        } finally {
          capturedAlerts = await restoreAlertCapture(targetFrame)
        }

        // 页面 alert 明确报错时，即使 HTTP 200 也不能认为云端草稿已保存。
        const failureAlert =
          capturedAlerts.find((text) => /失败|错误|无效|异常|过期|超时|error|fail/i.test(text)) ??
          null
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
          cloudDraftSaved = true
          cloudDraftMessage = '已自动暂时保存到学习通云端草稿'
        } else if (failureAlert !== null) {
          cloudDraftSaved = false
          cloudDraftMessage = null
          warnings.push(`平台提示暂时保存失败：${failureAlert}`)
        } else if (tracked === null || !tracked.result.triggered) {
          cloudDraftSaved = false
          warnings.push('未在页面中触发“暂时保存”入口，请在官方页面手动点击暂时保存或提交。')
        } else if (tracked.observedSaveRequest && tracked.statusCode !== null) {
          cloudDraftSaved = false
          warnings.push(
            `自动暂时保存返回异常响应（HTTP ${tracked.statusCode}），请在官方页面手动点击“暂时保存”或“提交”。`
          )
        } else {
          cloudDraftSaved = false
          warnings.push(
            '已触发“暂时保存”，但未观察到平台保存请求的成功响应，请在官方页面核对后再手动提交。'
          )
        }
      } else {
        warnings.push('当前作业页面未提供“暂时保存”按钮，未自动保存云端草稿。')
      }
    }

    const summaryParts: string[] = []
    if (filledQuestionCount > 0) summaryParts.push(`已填入 ${filledQuestionCount} 道题正文`)
    if (uploadedFiles.length > 0) summaryParts.push(`已上传 ${uploadedFiles.length} 个附件`)
    if (cloudDraftSaved) summaryParts.push('已暂存云端草稿')

    emitProgress('revealing', '正在定位到提交区并打开学习通官方页面…')
    await scrollTargetIntoView(targetFrame, firstFilledQuestionKey)
    deps.portal.revealCurrentView()
    deps.store.markHomeworkDraftTimestamps(request.taskId, {
      lastStagedAt: new Date().toISOString()
    })

    // 任何一道题的正文写入失败、或任何附件未上传，都只能是 partial，
    // 绝不能在 message 里假装全部写入成功。
    const partialDetails: string[] = [...failedFills]
    if (failedFills.length > 0) {
      warnings.push(`以下题目的正文未能写入：${failedFills.join('；')}`)
    }
    if (failedFiles.length > 0) {
      warnings.push(`以下附件未能上传：${formatFailedFiles(failedFiles)}`)
      for (const file of failedFiles) {
        partialDetails.push(`${file.name}（${file.reason}）`)
      }
    }
    const partial = partialDetails.length > 0
    const finalMessage = partial
      ? `${summaryParts.join('，')}。但以下内容未能写入：${partialDetails.join('；')}。请在官方提交区核对后手动补填/补传，再点击提交。`
      : `${summaryParts.join('，')}。请在官方提交区核对后手动点击提交。`

    emitProgress('done', finalMessage)
    return {
      status: partial ? 'partial' : 'staged',
      message: finalMessage,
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
