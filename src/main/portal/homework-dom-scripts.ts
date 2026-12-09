import type { HomeworkProbedAttachment } from '@shared/types'
import {
  UPLOAD_TOKEN_ATTRIBUTE,
  type AttachmentSnapshot,
  type CdpDomNode,
  type CdpFrameTreeNode,
  type CloudDraftTriggerResult,
  type FillOutcome,
  type FrameReadinessProbe,
  type RawFrameInspection,
  type RawProbedQuestion,
  type UploadPreparation
} from './homework-staging-types'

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
      for (const el of node.querySelectorAll('[${UPLOAD_TOKEN_ATTRIBUTE}]')) {
        el.removeAttribute('${UPLOAD_TOKEN_ATTRIBUTE}')
      }
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot)
      }
    }
    walk(root)
  }
`

/**
 * 在页面内统计某个题目容器（含编辑器 iframe 与 UEditor 正文）的附件快照。
 *
 * 关键点：同一附件可能同时出现在容器 DOM、编辑器 iframe、textarea.value 与
 * `UE.getContent()` 中，因此绝不能把各处命中的数量直接相加。这里统一按
 * “附件身份”去重：有 objectId 用 `oid:<objectId>`，没有 objectId 用
 * `file:<文件名>|<大小>`，并单独统计容器真实 DOM 中的去重节点数，供页面
 * 不回传 objectId 时判断“是否真的新增了附件”。
 */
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

export const CDP_NODE_OWNER_URL_DECLARATION =
  'function () { return this.ownerDocument && this.ownerDocument.location ? String(this.ownerDocument.location.href) : "" }'

export function buildFrameReadinessScript(): string {
  return `(() => {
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
  })()`
}

export function normalizeFrameReadiness(value: unknown): FrameReadinessProbe {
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

export function frameReadinessScore(probe: FrameReadinessProbe): number {
  return (
    probe.subjectiveCount * 1000 +
    probe.eduiCount * 100 +
    probe.fileInputCount * 10 +
    probe.questionBlockCount
  )
}

export function isFrameReadinessSettled(probe: FrameReadinessProbe, elapsedMs: number): boolean {
  if (probe.subjectiveCount > 0) {
    const allEditorsMounted = probe.eduiCount >= probe.subjectiveCount
    const settledWithoutUE =
      probe.readyState === 'complete' &&
      (allEditorsMounted || (!probe.ueReady && elapsedMs >= 1200) || elapsedMs >= 2500)
    return allEditorsMounted || settledWithoutUE
  }
  if (probe.questionBlockCount > 0 && probe.readyState === 'complete' && elapsedMs >= 1200) {
    return true
  }
  if (probe.hasSubmitOrSave && probe.readyState === 'complete' && elapsedMs >= 1500) {
    return true
  }
  return false
}

export function buildInspectHomeworkFrameScript(): string {
  return `(() => {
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
          const stripSelectors = [
            '.edui-editor', 'textarea', 'script', 'style', 'input', 'button', '.webuploader-container',
            '.mark_answer', '.Py_answer', '.answerBg', '.stuAnswer', '.stem_answer', '.sub_answer',
            '.mark_key', '.mark_judge', '.mark_score', '.attach-list', '.fileList'
          ].join(', ')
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
    })()`
}

export function parseRawFrameInspection(raw: unknown): RawFrameInspection {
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

export function buildFillQuestionEditorScript(params: {
  questionKey: string
  html: string
  append: boolean
  marker: string
}): string {
  const payload = JSON.stringify({
    id: params.questionKey,
    html: params.html,
    append: params.append,
    marker: params.marker
  })
  return `(async (payload) => {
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
          .replace(/&#39;/gi, "'")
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
    })(${payload})`
}

export function parseFillOutcome(result: unknown): FillOutcome {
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
export function collectNodesByAttribute(
  root: CdpDomNode,
  attribute: string,
  value: string
): number[] {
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

export function findCdpFrameUrlById(
  node: CdpFrameTreeNode | undefined,
  frameId: string
): string | null {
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

export function buildCountUploadTokenScript(token: string): string {
  return `(() => {
      ${PAGE_FILE_INPUT_HELPERS_JS}
      const token = ${JSON.stringify(token)}
      return collectFileInputs(document).filter(
        (input) => input.getAttribute('${UPLOAD_TOKEN_ATTRIBUTE}') === token
      ).length
    })()`
}

export function emptyAttachmentSnapshot(): AttachmentSnapshot {
  return { keys: [], objectIds: [], containerItemCount: 0 }
}

export function normalizeAttachmentSnapshot(value: unknown): AttachmentSnapshot {
  if (!value || typeof value !== 'object') return emptyAttachmentSnapshot()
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

export function buildSnapshotQuestionAttachmentsScript(questionKey: string): string {
  const payload = JSON.stringify({ questionKey })
  return `(() => {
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
    })()`
}

export function buildPrepareQuestionUploadScript(params: {
  questionKey: string
  token: string
  allowSingleQuestionFallback: boolean
}): string {
  const payload = JSON.stringify(params)
  return `(() => {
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
      input.setAttribute('${UPLOAD_TOKEN_ATTRIBUTE}', token)
      return { ok: true, reason: null, before: snapshotAttachments(container, textarea) }
    })()`
}

export function parseUploadPreparation(result: unknown): UploadPreparation {
  if (!result || typeof result !== 'object') {
    return { ok: false, reason: '附件上传准备脚本未返回结果', before: emptyAttachmentSnapshot() }
  }
  const record = result as Record<string, unknown>
  return {
    ok: record.ok === true,
    reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : null,
    before: normalizeAttachmentSnapshot(record.before)
  }
}

export function buildClearUploadTokenScript(): string {
  return `(() => {
        ${PAGE_FILE_INPUT_HELPERS_JS}
        clearUploadTokens(document)
        return true
      })()`
}

export function buildInstallAlertCaptureScript(): string {
  return `(() => {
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
    })()`
}

export function buildRestoreAlertCaptureScript(): string {
  return `(() => {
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
      })()`
}

export function parseAlertMessages(messages: unknown): string[] {
  return Array.isArray(messages)
    ? messages.filter((item): item is string => typeof item === 'string')
    : []
}

export function buildTriggerCloudDraftSaveScript(): string {
  return `(() => {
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
    })()`
}

export function parseCloudDraftTriggerResult(result: unknown): CloudDraftTriggerResult {
  if (!result || typeof result !== 'object') {
    return { triggered: false, pageHint: '' }
  }
  const record = result as Record<string, unknown>
  return {
    triggered: record.triggered === true,
    pageHint: typeof record.pageHint === 'string' ? record.pageHint : ''
  }
}

export function buildScrollTargetIntoViewScript(firstQuestionKey: string | null): string {
  const payload = JSON.stringify({ firstQuestionKey })
  return `((payload) => {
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
      })(${payload})`
}
