import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_HOMEWORK_QUESTION_KEY } from '@shared/homework-submission'
import type { HomeworkStageRequest, Task } from '@shared/types'
import {
  buildUnipusHomeworkScript,
  probeUnipusHomeworkPage,
  stageUnipusHomework
} from '../../src/main/portal/unipus-staging'

const url = 'https://uai.unipus.cn/app/homework/my-homework/do/42?workType=1&versionId=8'
const prompt = '请写一篇关于旅行的短文。'
const draftText = '一段草稿\n"保留引号" <html> `${text}`'

function page(
  options: {
    marked?: boolean
    readOnly?: boolean
    restore?: boolean
    replaceNode?: boolean
    fallback?: 'sibling' | 'container'
    stem?: string
  } = {}
) {
  const inputEvents: string[] = []
  const scriptCalls: string[] = []
  let pageUrl = url
  const textNode = (textContent: string, excluded = false) => ({
    textContent,
    parentElement: { closest: () => excluded }
  })
  const block = {
    closest: () => null,
    matches: () => false,
    querySelector: () => null,
    getClientRects: () => [1],
    textNodes: [
      textNode('基本信息'),
      textNode(options.stem ?? prompt),
      textNode('题目列表'),
      textNode('收起'),
      textNode('提交', true),
      textNode('PRIVATE DEFAULT ANSWER', true)
    ]
  }
  const container = { ...block, querySelectorAll: () => [field] }
  const inputWrapper = {
    previousElementSibling: options.fallback === 'sibling' ? block : null,
    parentElement: container,
    querySelector: () => null
  }
  class Textarea {
    private text = ''
    isConnected = true
    labels = options.fallback ? [] : [{ innerText: prompt }]
    previousElementSibling = null
    parentElement = options.fallback ? inputWrapper : null
    readOnly = options.readOnly ?? false
    get value(): string {
      return this.text
    }
    set value(value: string) {
      this.text = value
    }
    closest = (selector: string) =>
      options.fallback && selector.startsWith('.question-item') ? container : null
    matches = () => false
    getClientRects = () => [1]
    getAttribute = () => null
    scrollIntoView = vi.fn()
    dispatchEvent = (event: Event) => {
      inputEvents.push(event.type)
      if (options.restore && event.type === 'input') this.text = ''
      if (options.replaceNode && event.type === 'change') {
        const replacement = new Textarea()
        replacement.value = this.value
        this.isConnected = false
        field = replacement
      }
      return true
    }
  }
  let field = new Textarea()
  const submit = {
    textContent: '提 交',
    matches: () => false,
    getClientRects: () => [1],
    click: vi.fn(),
    dispatchEvent: vi.fn()
  }
  const context = {
    HTMLTextAreaElement: Textarea,
    location: {
      get href() {
        return pageUrl
      }
    },
    document: {
      body: {},
      createTreeWalker: (block: { textNodes: ReturnType<typeof textNode>[] }) => {
        const nodes = block.textNodes.values()
        return { nextNode: () => nodes.next().value ?? null }
      },
      querySelectorAll: (selector: string) => {
        if (selector.startsWith('button')) return [submit]
        if (selector === 'textarea.question-textarea-content' && options.marked === false) return []
        return [field]
      }
    },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    NodeFilter: { SHOW_TEXT: 4 },
    Event,
    setTimeout
  }
  const executeJavaScript = vi.fn(async (script: string): Promise<unknown> => {
    scriptCalls.push(script)
    return runInNewContext(script, context) as unknown
  })
  const contents = {
    getURL: () => pageUrl,
    getTitle: () => '测试作业',
    isDestroyed: () => false,
    mainFrame: { executeJavaScript }
  } as unknown as Electron.WebContents
  const task = { id: 'task-unipus', source: 'unipus', sourceUrl: url, title: '测试作业' } as Task
  const deps = {
    store: { updateTaskPromptSummary: vi.fn(), markHomeworkDraftTimestamps: vi.fn() },
    portal: { loadUnipusHomeworkPage: vi.fn(async () => contents) },
    verifyAccount: vi.fn(async () => undefined)
  }
  return {
    current: () => field,
    deps,
    task,
    inputEvents,
    submit,
    executeJavaScript,
    scriptCalls,
    navigate: (next: string) => {
      pageUrl = next
    }
  }
}

function stageRequest(): HomeworkStageRequest {
  return {
    taskId: 'task-unipus',
    autoSaveCloudDraft: true,
    answers: [
      {
        questionKey: DEFAULT_HOMEWORK_QUESTION_KEY,
        contentMarkdown: draftText,
        writeMode: 'replace'
      }
    ]
  }
}

describe('Unipus subjective homework staging', () => {
  it('probes the prompt and fills through the prototype setter with exact readback', async () => {
    const fixture = page({ replaceNode: true })
    const overriddenSetter = vi.fn()
    // A React-style value tracker proxies the native getter on the instance.
    const descriptor = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(fixture.current()),
      'value'
    )
    if (!descriptor?.get) throw new Error('Missing fixture getter')
    Object.defineProperty(fixture.current(), 'value', {
      get: descriptor.get,
      set: overriddenSetter,
      configurable: true
    })
    const probe = await probeUnipusHomeworkPage(fixture.deps, fixture.task)
    expect(probe).toMatchObject({
      canSubmit: true,
      canSaveCloudDraft: false,
      questions: [{ promptText: prompt, hasFileUploader: false }]
    })
    expect(fixture.deps.store.updateTaskPromptSummary).toHaveBeenCalledWith(
      fixture.task.id,
      `[1. 主观题] ${prompt}`
    )
    const result = await stageUnipusHomework(fixture.deps, fixture.task, stageRequest(), vi.fn())
    expect(result).toMatchObject({
      status: 'staged',
      filledQuestionCount: 1,
      cloudDraftSaved: false,
      message: expect.stringContaining('手动提交')
    })
    expect(fixture.current().value).toBe(draftText)
    expect(overriddenSetter).not.toHaveBeenCalled()
    expect(fixture.inputEvents).toEqual(['input', 'change'])
    expect(fixture.current().scrollIntoView).toHaveBeenCalledOnce()
    expect(fixture.submit.click).not.toHaveBeenCalled()
    expect(fixture.submit.dispatchEvent).not.toHaveBeenCalled()
    expect(fixture.scriptCalls.join('\n')).not.toMatch(/\.click\(|\.submit\(|requestSubmit|fetch\(/)
  })

  it.each(['sibling', 'container'] as const)(
    'extracts an unlabeled question from the %s without controls or answers',
    async (fallback) => {
      const fixture = page({ fallback })
      fixture.current().value = 'PRIVATE TYPED ANSWER'
      const probe = await probeUnipusHomeworkPage(fixture.deps, fixture.task)
      expect(probe.questions[0]?.promptText).toBe(prompt)
      expect(fixture.deps.store.updateTaskPromptSummary).toHaveBeenCalledWith(
        fixture.task.id,
        `[1. 主观题] ${prompt}`
      )
    }
  )

  it('caps the fallback prompt without splitting a Unicode code point', async () => {
    const stem = '题'.repeat(3999)
    const fixture = page({ fallback: 'sibling', stem: `${stem}📚补充` })
    const probe = await probeUnipusHomeworkPage(fixture.deps, fixture.task)
    expect(probe.questions[0]?.promptText).toBe(stem)
  })

  it('uses an unambiguous editable textarea fallback and detects a controlled value revert', async () => {
    const fixture = page({ marked: false, restore: true })
    const result = await stageUnipusHomework(fixture.deps, fixture.task, stageRequest(), vi.fn())
    expect(result).toMatchObject({
      status: 'failed',
      filledQuestionCount: 0,
      cloudDraftSaved: false
    })
    expect(fixture.current().value).toBe('')
    expect(fixture.current().scrollIntoView).not.toHaveBeenCalled()
    expect(fixture.submit.click).not.toHaveBeenCalled()
  })

  it('requires explicit review of existing content and never overwrites a changed question', async () => {
    const fixture = page()
    fixture.current().value = '已有草稿'
    const request = stageRequest()
    const result = await stageUnipusHomework(fixture.deps, fixture.task, request, vi.fn())
    expect(result).toMatchObject({ status: 'needs_review', reviewReasons: ['existing_content'] })
    expect(fixture.current().value).toBe('已有草稿')
    const script = buildUnipusHomeworkScript(url, [
      { key: 'unipus-question-1', before: '已有草稿', after: draftText, prompt: '另一道题' }
    ])
    expect(await fixture.executeJavaScript(script)).toEqual([])
    expect(fixture.current().value).toBe('已有草稿')
  })

  it('refuses another homework route or a readonly input', async () => {
    const fixture = page({ readOnly: true })
    expect(await fixture.executeJavaScript(buildUnipusHomeworkScript(url))).toMatchObject({
      questions: []
    })
    fixture.navigate(url.replace('/42?', '/43?'))
    await expect(
      stageUnipusHomework(fixture.deps, fixture.task, stageRequest(), vi.fn())
    ).rejects.toMatchObject({ code: 'HOMEWORK_NAVIGATION_INTERRUPTED' })
    expect(fixture.deps.store.updateTaskPromptSummary).not.toHaveBeenCalled()
    expect(fixture.inputEvents).toHaveLength(0)
  })
})
