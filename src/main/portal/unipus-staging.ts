import { z } from 'zod'
import { redactDiagnosticText } from '@shared/diagnostics'
import {
  computeHomeworkProbeFingerprint,
  normalizeHomeworkPromptSummary,
  resolveAutoStageDecision
} from '@shared/homework-submission'
import {
  isUnipusAuthInterruptionUrl,
  matchesUnipusHomeworkUrl,
  unipusHomeworkPath
} from '@shared/portal-url'
import type {
  HomeworkPageProbeResult,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  HomeworkStageResult,
  Task
} from '@shared/types'
import { UserFacingError } from '../lib/errors'
import type { StudyNextStore } from '../storage/store'
import { withHomeworkOperation } from './homework-staging'
import { buildNeedsReviewStageResult } from './homework-verification'
import { delay } from './page-scrapers'
import type { PortalService } from './service'

interface Question {
  key: string
  prompt: string
  value: string
}

interface TextWrite {
  key: string
  prompt: string
  before: string
  after: string
}

const inspectionSchema = z.object({
  questions: z.array(z.object({ key: z.string(), prompt: z.string(), value: z.string() })).max(50),
  canSubmit: z.boolean()
})

/** Serialized into the official main frame. The href check runs before any DOM access. */
function inspectOrFillHomework(expectedUrl: string, writes: TextWrite[] | null) {
  if (location.href !== expectedUrl) return null
  const visible = (element: Element): boolean => {
    const style = getComputedStyle(element)
    return (
      element.getClientRects().length > 0 &&
      style.visibility === 'visible' &&
      style.display !== 'none'
    )
  }
  const editable = (element: HTMLTextAreaElement): boolean =>
    !element.matches(':disabled') &&
    !element.readOnly &&
    !element.closest('[inert], [aria-hidden="true"], [aria-disabled="true"]') &&
    visible(element)
  const fields = (): HTMLTextAreaElement[] => {
    const marked = document.querySelectorAll<HTMLTextAreaElement>(
      'textarea.question-textarea-content'
    )
    if (marked.length > 0) return Array.from(marked).filter(editable).slice(0, 50)
    const fallback = Array.from(document.querySelectorAll<HTMLTextAreaElement>('textarea')).filter(
      editable
    )
    return fallback.length === 1 ? fallback : []
  }
  const promptSelector =
    '.question-title, .question-stem, .question-prompt, .question-description, [data-question-prompt]'
  const questionSelector =
    '.question-item, .question-wrapper, .question-container, .question-card, [data-question-id]'
  const ignored =
    'textarea, input, select, button, [role="button"], [contenteditable], iframe, nav, script, style, [hidden], [inert], [aria-hidden="true"]'
  const maxPromptLength = 4_000
  const trimPrompt = (text: string): string =>
    text
      .trim()
      .slice(0, maxPromptLength)
      .replace(/[\uD800-\uDBFF]$/, '')
      .trimEnd()
  const fallbackText = (block: Element): string => {
    if (block.closest(ignored) || !visible(block)) return ''
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let text = ''
    for (
      let node = walker.nextNode();
      node && text.length < maxPromptLength;
      node = walker.nextNode()
    ) {
      if (node.parentElement?.closest(ignored)) continue
      const part = node.textContent?.replace(/\s+/g, ' ').trim()
      if (part && !/^(?:基本信息|题目列表|收起)$/.test(part)) text += ` ${part}`
    }
    return trimPrompt(text)
  }
  const prompt = (element: HTMLTextAreaElement): string => {
    const question = element.closest(questionSelector)
    const node =
      question?.querySelector<HTMLElement>(promptSelector) ??
      element.labels?.[0] ??
      element.parentElement?.querySelector<HTMLElement>(promptSelector)
    const marked = trimPrompt(node?.innerText ?? '')
    if (marked) return marked
    const label = trimPrompt(element.getAttribute('aria-label') ?? '')
    if (label) return label

    let fieldBlock: Element | null = element
    for (let depth = 0; fieldBlock && fieldBlock !== question && depth < 5; depth += 1) {
      const parent: Element | null = fieldBlock.parentElement
      if (!parent || parent === document.body) break
      for (
        let block = fieldBlock.previousElementSibling;
        block;
        block = block.previousElementSibling
      ) {
        if (block.matches(questionSelector) || block.querySelector(`textarea, ${questionSelector}`))
          break
        const text = fallbackText(block)
        if (text) return text
      }
      fieldBlock = parent
    }
    const containerText =
      question?.querySelectorAll('textarea').length === 1 ? fallbackText(question) : ''
    return containerText
  }
  const entries = () =>
    fields().map((field, index) => ({
      field,
      key: `unipus-question-${index + 1}`,
      prompt: prompt(field)
    }))
  if (!writes) {
    return {
      questions: entries().map(({ field, key, prompt: text }) => ({
        key,
        prompt: text,
        value: field.value
      })),
      canSubmit: Array.from(
        document.querySelectorAll('button, input[type=submit], [role=button]')
      ).some(
        (button) =>
          visible(button) &&
          !button.matches(':disabled') &&
          /^(?:提交|提交作业)$/.test(
            (button.textContent || (button as HTMLInputElement).value || '').replace(/\s/g, '')
          )
      )
    }
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter) return []
  return (async () => {
    const filled: string[] = []
    for (const write of writes) {
      const { key, before, after } = write
      const entry = entries().find((candidate) => candidate.key === key)
      if (
        location.href !== expectedUrl ||
        !entry?.field.isConnected ||
        entry.prompt !== write.prompt ||
        entry.field.value !== before
      )
        continue
      const { field } = entry
      setter.call(field, after)
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('change', { bubbles: true }))
      // React may restore the controlled value after dispatch. Read the active
      // field after that turn, including when React replaced its DOM node.
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      const current = entries().find((candidate) => candidate.key === key)
      if (
        location.href !== expectedUrl ||
        current?.prompt !== write.prompt ||
        current.field.value !== after
      )
        continue
      current.field.scrollIntoView({ block: 'center' })
      filled.push(key)
    }
    return filled
  })()
}

export function buildUnipusHomeworkScript(
  expectedUrl: string,
  writes: TextWrite[] | null = null
): string {
  return `(${inspectOrFillHomework.toString()})(${JSON.stringify(expectedUrl)}, ${JSON.stringify(writes)})`
}

interface StagingDeps {
  store: Pick<StudyNextStore, 'updateTaskPromptSummary' | 'markHomeworkDraftTimestamps'>
  portal: Pick<PortalService, 'loadUnipusHomeworkPage'>
  verifyAccount: () => Promise<void>
}

function pageAddress(url: string): string {
  const parsed = new URL(url)
  const path = unipusHomeworkPath(url)
  if (!path) return `${parsed.origin}${parsed.pathname}`
  const params = new URLSearchParams()
  for (const key of ['workType', 'versionId']) {
    const value = parsed.searchParams.get(key)
    if (value && /^[A-Za-z0-9_-]{1,100}$/.test(value)) params.set(key, value)
  }
  return `${parsed.origin}${path}${params.size ? `?${params}` : ''}`
}

function probeResult(
  taskId: string,
  url: string,
  title: string,
  questions: Question[],
  canSubmit: boolean,
  needsLogin = false
): HomeworkPageProbeResult {
  const probe: HomeworkPageProbeResult = {
    taskId,
    pageUrl: pageAddress(url),
    pageTitle: redactDiagnosticText(title).slice(0, 160),
    questions: questions.map(({ key, prompt, value }, index) => ({
      questionKey: key,
      questionIndex: index + 1,
      typeLabel: '主观题',
      promptText: redactDiagnosticText(prompt),
      promptHtml: '',
      existingContentHtml: '',
      existingContentText: redactDiagnosticText(value),
      hasExistingContent: Boolean(value.trim()),
      existingAttachments: [],
      hasFileUploader: false,
      fileInputIndex: null
    })),
    objectiveQuestionCount: 0,
    canSaveCloudDraft: false,
    canSubmit,
    probeFingerprint: '',
    ...(needsLogin ? { needsLogin: true } : {}),
    probedAt: new Date().toISOString(),
    warnings: needsLogin
      ? ['请先在 U校园官方页面登录。']
      : questions.length
        ? []
        : ['当前页面未检测到可编辑的主观题作答框。']
  }
  // The renderer sees redacted display text. Review still detects changes to the full remote draft.
  probe.probeFingerprint = computeHomeworkProbeFingerprint({
    ...probe,
    questions: probe.questions.map((question, index) => ({
      ...question,
      existingContentText: questions[index]?.value ?? ''
    }))
  })
  return probe
}

async function inspectPage(
  deps: StagingDeps,
  task: Task
): Promise<{
  contents: Electron.WebContents
  url: string
  questions: Question[]
  probe: HomeworkPageProbeResult
}> {
  const target = task.sourceUrl ?? ''
  if (task.source !== 'unipus' || !unipusHomeworkPath(target)) {
    throw new UserFacingError('HOMEWORK_URL_MISSING', '该作业没有可用的 U校园主观题作答链接。')
  }
  const contents = await deps.portal.loadUnipusHomeworkPage(target)
  let questions: Question[] = []
  let canSubmit = false
  let url = target
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (contents.isDestroyed()) throw new UserFacingError('PORTAL_NOT_OPEN', '官方作业页面已关闭。')
    url = contents.getURL()
    if (isUnipusAuthInterruptionUrl(url)) {
      return {
        contents,
        url,
        questions: [],
        probe: probeResult(task.id, target, task.title, [], false, true)
      }
    }
    if (!matchesUnipusHomeworkUrl(url, target)) break
    let raw: unknown
    try {
      raw = await contents.mainFrame.executeJavaScript(buildUnipusHomeworkScript(url))
    } catch {
      raw = null
    }
    const parsed = inspectionSchema.safeParse(raw)
    if (parsed.success) {
      questions = parsed.data.questions
      canSubmit = parsed.data.canSubmit
      if (questions.length > 0) break
    }
    await delay(250)
  }
  const assertCurrentPage = (): void => {
    if (
      contents.isDestroyed() ||
      url !== contents.getURL() ||
      !matchesUnipusHomeworkUrl(url, target)
    ) {
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        'U校园作业页面已发生跳转，已停止读取。'
      )
    }
  }
  assertCurrentPage()
  try {
    await deps.verifyAccount()
  } catch (error) {
    if (!(error instanceof UserFacingError) || error.code !== 'UNIPUS_AUTH_EXPIRED') throw error
    return {
      contents,
      url,
      questions: [],
      probe: probeResult(task.id, target, task.title, [], false, true)
    }
  }
  assertCurrentPage()
  const probe = probeResult(task.id, url, contents.getTitle(), questions, canSubmit)
  const summary = normalizeHomeworkPromptSummary(
    probe.questions
      .filter((question) => question.promptText)
      .map((question) => `[${question.questionIndex}. 主观题] ${question.promptText}`)
      .join('\n')
  )
  if (summary) deps.store.updateTaskPromptSummary(task.id, summary)
  deps.store.markHomeworkDraftTimestamps(task.id, { lastProbedAt: probe.probedAt })
  return { contents, url, questions, probe }
}

export function probeUnipusHomeworkPage(
  deps: StagingDeps,
  task: Task
): Promise<HomeworkPageProbeResult> {
  return withHomeworkOperation(task.id, 'probe', async () => (await inspectPage(deps, task)).probe)
}

export function stageUnipusHomework(
  deps: StagingDeps,
  task: Task,
  request: HomeworkStageRequest,
  onProgress: (event: HomeworkStageProgressEvent) => void
): Promise<HomeworkStageResult> {
  return withHomeworkOperation(task.id, 'stage', async () => {
    const emit = (phase: HomeworkStageProgressEvent['phase'], message: string): void =>
      onProgress({ taskId: task.id, phase, message })
    emit('opening', '正在打开 U校园官方作业页面…')
    const { contents, url, questions, probe } = await inspectPage(deps, task)
    const result = {
      probe,
      filledQuestionCount: 0,
      uploadedFiles: [],
      failedFiles: [],
      cloudDraftSaved: false,
      cloudDraftMessage: null,
      warnings: [...probe.warnings]
    }
    if (probe.needsLogin) {
      const message = '请先在 U校园官方页面登录。'
      emit('error', message)
      return { ...result, status: 'needs_login', message }
    }
    if (request.answers.some((answer) => answer.fileIds?.length || answer.filePaths?.length)) {
      return {
        ...result,
        status: 'failed',
        message: 'U校园暂存仅支持文本草稿，请在官方页面处理附件。'
      }
    }
    const decision = resolveAutoStageDecision(
      probe,
      request.answers,
      request.confirmedReview === true,
      request.reviewedFingerprint
    )
    if (decision.decision === 'needs_review')
      return buildNeedsReviewStageResult(probe, decision.reasons)
    const writes = decision.resolvedAnswers.flatMap(
      ({ questionKey, contentMarkdown, writeMode }) => {
        const question = questions.find(({ key }) => key === questionKey)
        if (!question || !contentMarkdown.trim()) return []
        const text = contentMarkdown.replace(/\r\n?/g, '\n')
        const after = writeMode === 'append' && question.value ? `${question.value}\n${text}` : text
        return [{ key: questionKey, prompt: question.prompt, before: question.value, after }]
      }
    )
    if (new Set(writes.map(({ key }) => key)).size !== writes.length) {
      return { ...result, status: 'failed', message: '同一道主观题有多份草稿，请核对后重试。' }
    }
    emit('filling', '正在填入 U校园主观题草稿…')
    if (contents.isDestroyed() || contents.getURL() !== url)
      throw new UserFacingError(
        'HOMEWORK_NAVIGATION_INTERRUPTED',
        'U校园作业页面已发生跳转，已停止暂存。'
      )
    let written: unknown
    try {
      written = await contents.mainFrame.executeJavaScript(buildUnipusHomeworkScript(url, writes))
    } catch {
      written = null
    }
    const verified = z.array(z.string()).safeParse(written)
    const filled = verified.success ? new Set(verified.data) : new Set<string>()
    const filledQuestionCount = writes.filter(({ key }) => filled.has(key)).length
    if (filledQuestionCount > 0)
      deps.store.markHomeworkDraftTimestamps(task.id, { lastStagedAt: new Date().toISOString() })
    const status =
      filledQuestionCount === 0
        ? 'failed'
        : filledQuestionCount === writes.length
          ? 'staged'
          : 'partial'
    const message =
      status === 'staged'
        ? '草稿已回填，请在 U校园官方页面核对并手动提交。'
        : status === 'partial'
          ? '部分草稿已回填，请在 U校园官方页面核对。'
          : '未能验证草稿回填，请在 U校园官方页面核对。'
    emit(status === 'failed' ? 'error' : 'done', message)
    return { ...result, status, message, filledQuestionCount }
  })
}
