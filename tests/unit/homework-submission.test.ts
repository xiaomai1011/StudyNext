import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: class {},
  dialog: {},
  net: {},
  WebContentsView: class {},
  session: {},
  shell: {}
}))

import { StudyNextStore } from '../../src/main/storage/store'
import { createHomeworkFileAuthorizationRegistry } from '../../src/main/storage/domain/homework-drafts'
import {
  buildVerifiedHomeworkAnchor,
  hasNewAttachment,
  verifyEditorFillReadback
} from '../../src/main/portal/homework-staging'
import {
  computeHomeworkProbeFingerprint,
  DEFAULT_HOMEWORK_QUESTION_KEY,
  hasMeaningfulHtmlContent,
  htmlToReadablePlainText,
  markdownToSubmissionHtml,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  MAX_HOMEWORK_FILES_PER_QUESTION,
  resolveAutoStageDecision
} from '../../src/shared/homework-submission'
import {
  homeworkStageRequestSchema,
  homeworkSubmissionDraftUpsertSchema
} from '../../src/shared/validation'
import type { HomeworkDraftQuestionAnswer, HomeworkProbedQuestion } from '../../src/shared/types'

function probedQuestion(
  overrides: Partial<HomeworkProbedQuestion> & { questionKey: string }
): HomeworkProbedQuestion {
  return {
    questionIndex: 1,
    typeLabel: '简答题',
    promptText: '请简述实验步骤',
    promptHtml: '<div>请简述实验步骤</div>',
    existingContentHtml: '',
    existingContentText: '',
    hasExistingContent: false,
    existingAttachments: [],
    hasFileUploader: false,
    fileInputIndex: null,
    ...overrides
  }
}

function stageAnswer(
  questionKey: string,
  contentMarkdown: string,
  filePaths: string[] = []
): {
  questionKey: string
  contentMarkdown: string
  writeMode: 'replace' | 'append'
  filePaths: string[]
} {
  return { questionKey, contentMarkdown, writeMode: 'replace', filePaths }
}

function draftAnswer(
  overrides: Partial<HomeworkDraftQuestionAnswer> = {}
): HomeworkDraftQuestionAnswer {
  return {
    questionKey: DEFAULT_HOMEWORK_QUESTION_KEY,
    questionIndex: 1,
    contentMarkdown: '实验报告正文',
    writeMode: 'replace',
    files: [],
    ...overrides
  }
}

function createTask(store: StudyNextStore, title: string): string {
  return store.createTask({
    title,
    description: '',
    courseId: null,
    priority: 'medium',
    kind: 'homework',
    dueAt: '2030-05-01T12:00:00.000Z',
    reminderOffsets: [60]
  }).id
}

describe('markdownToSubmissionHtml：Markdown 转 UEditor 友好 HTML', () => {
  it('把标题映射为 h2-h4 并保留段落内换行', () => {
    const html = markdownToSubmissionHtml(
      ['# 一级标题', '## 二级标题', '### 三级标题', '#### 四级标题'].join('\n\n')
    )
    expect(html).toContain('<h2>一级标题</h2>')
    expect(html).toContain('<h3>二级标题</h3>')
    expect(html).toContain('<h4>三级标题</h4>')
    expect(html.match(/<h4>/g)).toHaveLength(2)

    const paragraph = markdownToSubmissionHtml('第一行内容\n第二行内容')
    expect(paragraph).toBe('<p>第一行内容<br/>第二行内容</p>')
  })

  it('渲染行内代码与安全链接', () => {
    const html = markdownToSubmissionHtml(
      '参考 `const a = 1 < 2` 与 [官网](https://example.com/doc?a=1&b=2)'
    )
    expect(html).toContain('<code>const a = 1 &lt; 2</code>')
    expect(html).toContain(
      '<a href="https://example.com/doc?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">官网</a>'
    )
  })

  // 回归：parseInlineMarkdown 每次调用都新建 RegExp，递归解析 strong/em/del 时不会
  // 污染外层 lastIndex。此前模块级 /g 正则会导致同步死循环（4GB 堆 OOM / exit 134），
  // 因此这条用例必须在默认测试超时内同步跑完并产出精确 HTML。
  it('渲染加粗、斜体与删除线且不会因递归 lastIndex 死循环卡住', () => {
    const startedAt = Date.now()
    const html = markdownToSubmissionHtml('**加粗** *斜体* ~~删除~~')
    const elapsedMs = Date.now() - startedAt

    expect(html).toBe('<p><strong>加粗</strong> <em>斜体</em> <del>删除</del></p>')
    expect(html).toContain('<strong>加粗</strong>')
    expect(html).toContain('<em>斜体</em>')
    expect(html).toContain('<del>删除</del>')
    expect(elapsedMs).toBeLessThan(1_000)

    // 嵌套组合也必须一次性完成，不重复产出同一个 token。
    expect(markdownToSubmissionHtml('**加粗** 内容 ~~旧表述~~')).toBe(
      '<p><strong>加粗</strong> 内容 <del>旧表述</del></p>'
    )
  })

  it('支持无序列表、有序列表与任务清单标记', () => {
    const unordered = markdownToSubmissionHtml('- 甲\n- 乙')
    expect(unordered).toBe('<ul><li>甲</li><li>乙</li></ul>')

    const ordered = markdownToSubmissionHtml('1. 第一步\n2. 第二步')
    expect(ordered).toBe('<ol><li>第一步</li><li>第二步</li></ol>')

    const tasks = markdownToSubmissionHtml('- [x] 已完成项\n- [ ] 未完成项')
    expect(tasks).toBe('<ul><li>[已完成] 已完成项</li><li>[待办] 未完成项</li></ul>')
  })

  it('支持引用、围栏代码块、分隔线与表格', () => {
    const blockquote = markdownToSubmissionHtml('> 引用第一行\n> 引用第二行')
    expect(blockquote).toBe('<blockquote><p>引用第一行</p><p>引用第二行</p></blockquote>')

    const code = markdownToSubmissionHtml('```ts\nif (a < b && c > d) { run() }\n```')
    expect(code).toBe('<pre><code>if (a &lt; b &amp;&amp; c &gt; d) { run() }</code></pre>')

    expect(markdownToSubmissionHtml('---')).toBe('<hr/>')

    const table = markdownToSubmissionHtml(
      ['| 实验项 | 结果 |', '| --- | --- |', '| 连通性 | 通过 |', '| 延迟 | 12ms |'].join('\n')
    )
    expect(table).toBe(
      '<table><thead><tr><th>实验项</th><th>结果</th></tr></thead><tbody>' +
        '<tr><td>连通性</td><td>通过</td></tr><tr><td>延迟</td><td>12ms</td></tr>' +
        '</tbody></table>'
    )
  })

  it('转义原始 HTML 标签并中和 javascript: 链接（XSS 安全）', () => {
    const html = markdownToSubmissionHtml('<script>alert(1)</script>')

    expect(html).not.toContain('<script')
    expect(html).not.toContain('</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')

    const unsafeLink = markdownToSubmissionHtml('[点我](javascript:alert(1))')
    expect(unsafeLink).not.toContain('<a ')
    expect(unsafeLink).not.toContain('javascript:')
    expect(unsafeLink).toContain('点我')

    const bareUnsafeLink = markdownToSubmissionHtml('[脚本](javascript:alert)')
    expect(bareUnsafeLink).toBe('<p>脚本</p>')

    const unsafeHref = markdownToSubmissionHtml('[数据](data:text/html,hi)')
    expect(unsafeHref).not.toContain('<a ')
    expect(unsafeHref).toContain('数据')

    const imgInjection = markdownToSubmissionHtml('<img src=x onerror="alert(1)">')
    expect(imgInjection).not.toContain('<img')
    expect(imgInjection).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')

    const attributeBreakout = markdownToSubmissionHtml('[x](https://a.ex/\'" onmouseover=alert(1))')
    expect(attributeBreakout).not.toContain('onmouseover="alert(1)"')
  })

  it('空草稿返回空字符串', () => {
    expect(markdownToSubmissionHtml('')).toBe('')
    expect(markdownToSubmissionHtml('   \n\n  ')).toBe('')
  })
})

describe('htmlToReadablePlainText 与 hasMeaningfulHtmlContent：可读纯文本与空内容判定', () => {
  it('剥离 script/style 与 attach-iframe，保留段落和换行', () => {
    const html =
      '<style>.x{color:red}</style><script>window.evil=1</script>' +
      '<p>第一段</p><p>第二段<br/>第二段续行</p>' +
      '<iframe class="attach-iframe" objectid="obj-1" filename="report.pdf" filesize="10"></iframe>'

    const text = htmlToReadablePlainText(html)
    expect(text).not.toContain('window.evil')
    expect(text).not.toContain('.x{color:red}')
    expect(text).not.toContain('report.pdf')
    expect(text).toBe('第一段\n第二段\n第二段续行')
  })

  it('列表项加项目符号、表格单元格用竖线分隔并解码 HTML 实体', () => {
    const listText = htmlToReadablePlainText('<ul><li>甲</li><li>乙</li></ul>')
    expect(listText).toBe('• 甲\n• 乙')

    const tableText = htmlToReadablePlainText('<table><tr><th>姓名</th><th>分数</th></tr></table>')
    expect(tableText).toBe('姓名 | 分数')

    const entities = htmlToReadablePlainText(
      '<p>&nbsp;A&amp;B &lt;tag&gt; &quot;引号&quot; &#39;单引号&#39; &#65;</p>'
    )
    expect(entities).toBe('A&B <tag> "引号" \'单引号\' A')
  })

  it('折叠连续空行且忽略空输入', () => {
    expect(htmlToReadablePlainText('')).toBe('')
    expect(htmlToReadablePlainText('<p>a</p><p></p><p>b</p>')).toBe('a\n\nb')
  })

  it('把占位标签与 &nbsp; 视为无意义内容', () => {
    expect(hasMeaningfulHtmlContent('')).toBe(false)
    expect(hasMeaningfulHtmlContent('   ')).toBe(false)
    expect(hasMeaningfulHtmlContent('<p><br/></p>')).toBe(false)
    expect(hasMeaningfulHtmlContent('<p>&nbsp;</p>')).toBe(false)
    expect(hasMeaningfulHtmlContent('<div></div><p><br></p>')).toBe(false)
    expect(hasMeaningfulHtmlContent('<iframe class="other-frame"></iframe>')).toBe(false)
  })

  it('把正文、图片与 attach-iframe 附件视为有意义内容', () => {
    expect(hasMeaningfulHtmlContent('<p>实验目的</p>')).toBe(true)
    expect(hasMeaningfulHtmlContent('纯文本内容')).toBe(true)
    expect(hasMeaningfulHtmlContent('<p><img src="https://example.com/a.png"/></p>')).toBe(true)
    expect(
      hasMeaningfulHtmlContent(
        '<p><br/></p><iframe class="attach-iframe" objectid="obj-9" filename="a.pdf"></iframe>'
      )
    ).toBe(true)
  })
})

describe('resolveAutoStageDecision：自动暂存与人工复核决策', () => {
  it('单道主观题 + 空答题框：自动暂存并把 __default__ 落到真实题号', () => {
    const decision = resolveAutoStageDecision(
      { questions: [probedQuestion({ questionKey: 'answer1001' })] },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '# 实验报告\n\nSTUDYNEXT_OK')],
      false
    )

    expect(decision.decision).toBe('auto_stage')
    expect(decision.reasons).toEqual([])
    expect(decision.resolvedAnswers).toEqual([
      {
        questionKey: 'answer1001',
        contentMarkdown: '# 实验报告\n\nSTUDYNEXT_OK',
        writeMode: 'replace',
        fileIds: [],
        filePaths: []
      }
    ])
  })

  it('单道主观题 + 已有模板：未确认时进入 needs_review(existing_content)', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({
            questionKey: 'answer1001',
            existingContentHtml: '<p>老师模板</p>',
            existingContentText: '老师模板',
            hasExistingContent: true
          })
        ]
      },
      [stageAnswer('answer1001', '我的作答')],
      false
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['existing_content'])
    expect(decision.resolvedAnswers).toHaveLength(1)
  })

  it('单道主观题 + 已有模板：用户确认且审阅指纹一致后自动暂存', () => {
    const questions = [
      probedQuestion({
        questionKey: 'answer1001',
        existingContentHtml: '<p>老师模板</p>',
        existingContentText: '老师模板',
        hasExistingContent: true
      })
    ]
    const reviewedFingerprint = computeHomeworkProbeFingerprint({ questions })
    const decision = resolveAutoStageDecision(
      { questions, probeFingerprint: reviewedFingerprint },
      [stageAnswer('answer1001', '我的作答', ['C:\\tmp\\report.pdf'])],
      true,
      reviewedFingerprint
    )

    expect(decision.decision).toBe('auto_stage')
    expect(decision.reasons).toEqual([])
    expect(decision.resolvedAnswers).toEqual([
      {
        questionKey: 'answer1001',
        contentMarkdown: '我的作答',
        writeMode: 'replace',
        fileIds: [],
        filePaths: ['C:\\tmp\\report.pdf']
      }
    ])
  })

  it('多道主观题且只填了 __default__：未确认时进入 needs_review(multiple_questions)', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({ questionKey: 'answer2001', questionIndex: 1 }),
          probedQuestion({
            questionKey: 'answer2002',
            questionIndex: 2,
            typeLabel: '论述题'
          })
        ]
      },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '默认草稿')],
      false
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['multiple_questions'])
    expect(decision.resolvedAnswers).toEqual([])
  })

  it('多道主观题 + 默认答案 + 已有模板：未确认时同时提示 multiple_questions 与 existing_content', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({
            questionKey: 'answer2001',
            questionIndex: 1,
            hasExistingContent: true,
            existingContentHtml: '<p>实验目的：请填写</p>',
            existingContentText: '实验目的：请填写'
          }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2, typeLabel: '论述题' })
        ]
      },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '默认草稿')],
      false
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['multiple_questions', 'existing_content'])
    expect(decision.resolvedAnswers).toEqual([])

    // 即使点了“确认”且未带审阅指纹，只填 __default__ 的多题作业也不会被静默丢弃，
    // 同时因指纹缺失而命中已有模板提示。
    const confirmedButDefaultOnly = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({
            questionKey: 'answer2001',
            questionIndex: 1,
            hasExistingContent: true,
            existingContentText: '实验目的：请填写'
          }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
        ]
      },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '默认草稿')],
      true
    )
    expect(confirmedButDefaultOnly.decision).toBe('needs_review')
    expect(confirmedButDefaultOnly.reasons).toEqual(['multiple_questions', 'existing_content'])
    expect(confirmedButDefaultOnly.resolvedAnswers).toEqual([])
  })

  it('多道主观题按题号分配且审阅指纹一致后自动暂存', () => {
    const questions = [
      probedQuestion({ questionKey: 'answer2001', questionIndex: 1 }),
      probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
    ]
    const reviewedFingerprint = computeHomeworkProbeFingerprint({ questions })
    const decision = resolveAutoStageDecision(
      { questions, probeFingerprint: reviewedFingerprint },
      [
        stageAnswer('answer2001', '第一题作答'),
        stageAnswer('answer2002', '第二题作答', ['/tmp/lab.csv'])
      ],
      true,
      reviewedFingerprint
    )

    expect(decision.decision).toBe('auto_stage')
    expect(decision.reasons).toEqual([])
    expect(decision.resolvedAnswers.map((item) => item.questionKey)).toEqual([
      'answer2001',
      'answer2002'
    ])
    expect(decision.resolvedAnswers[1]?.filePaths).toEqual(['/tmp/lab.csv'])
  })

  it('多道主观题未确认且命中已有内容时同时提示两种原因', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({
            questionKey: 'answer2001',
            questionIndex: 1,
            hasExistingContent: true,
            existingContentText: '实验目的：请填写'
          }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
        ]
      },
      [stageAnswer('answer2001', '第一题作答')],
      false
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['existing_content'])
    expect(decision.resolvedAnswers).toHaveLength(1)
  })

  it('未映射到当前题号的非空答案必须进入 needs_review(multiple_questions)', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({ questionKey: 'answer2001', questionIndex: 1 }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
        ]
      },
      [stageAnswer('answer2001', '第一题作答'), stageAnswer('answer9999', '已失效题号的旧草稿')],
      true
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['multiple_questions'])
    expect(decision.resolvedAnswers.map((item) => item.questionKey)).toEqual(['answer2001'])

    // 只有未映射答案、没有任何可落题作答时同样不能自动暂存。
    const onlyUnmapped = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({ questionKey: 'answer2001', questionIndex: 1 }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
        ]
      },
      [stageAnswer('answer9999', '已失效题号的旧草稿')],
      true
    )
    expect(onlyUnmapped.decision).toBe('needs_review')
    expect(onlyUnmapped.reasons).toEqual(['multiple_questions'])
    expect(onlyUnmapped.resolvedAnswers).toEqual([])
  })

  it('未检测到主观题时提示 no_subjective_questions 且不返回作答映射', () => {
    const decision = resolveAutoStageDecision(
      { questions: [] },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '草稿内容')],
      true
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['no_subjective_questions'])
    expect(decision.resolvedAnswers).toEqual([])
  })

  it('空作答不会被判定为非空答案，但 0 条可落题作答绝不自动暂存', () => {
    const decision = resolveAutoStageDecision(
      {
        questions: [
          probedQuestion({ questionKey: 'answer2001', questionIndex: 1 }),
          probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })
        ]
      },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '   ')],
      true
    )

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['multiple_questions'])
    expect(decision.resolvedAnswers).toEqual([])

    // 单题 + 空作答：0 条可写入答案时只能人工确认，绝不静默 auto_stage。
    const singleEmpty = resolveAutoStageDecision(
      { questions: [probedQuestion({ questionKey: 'answer1001' })] },
      [stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '   ')],
      false
    )
    expect(singleEmpty.decision).toBe('needs_review')
    expect(singleEmpty.reasons).toEqual(['multiple_questions'])
    expect(singleEmpty.resolvedAnswers).toEqual([])
  })

  it('空 answers 在单道空题上必须返回 needs_review，不会自动暂存', () => {
    const questions = [probedQuestion({ questionKey: 'answer1001' })]
    const decision = resolveAutoStageDecision({ questions }, [], false)

    expect(decision.decision).toBe('needs_review')
    expect(decision.reasons).toEqual(['multiple_questions'])
    expect(decision.resolvedAnswers).toEqual([])

    // 即使已确认且指纹一致，0 条答案也不能变成 auto_stage。
    const fingerprint = computeHomeworkProbeFingerprint({ questions })
    const confirmedButEmpty = resolveAutoStageDecision(
      { questions, probeFingerprint: fingerprint },
      [stageAnswer('answer1001', '   ')],
      true,
      fingerprint
    )
    expect(confirmedButEmpty.decision).toBe('needs_review')
    expect(confirmedButEmpty.reasons).toEqual(['multiple_questions'])
    expect(confirmedButEmpty.resolvedAnswers).toEqual([])
  })

  it('confirmedReview 为 true 但 reviewedFingerprint 缺失或空白时必须重新审阅', () => {
    const questions = [probedQuestion({ questionKey: 'answer1001' })]
    const fingerprint = computeHomeworkProbeFingerprint({ questions })

    const missing = resolveAutoStageDecision(
      { questions },
      [stageAnswer('answer1001', '作答')],
      true
    )
    expect(missing.decision).toBe('needs_review')
    expect(missing.reasons).toEqual(['multiple_questions'])
    expect(missing.resolvedAnswers).toHaveLength(1)

    const blank = resolveAutoStageDecision(
      { questions },
      [stageAnswer('answer1001', '作答')],
      true,
      '   '
    )
    expect(blank.decision).toBe('needs_review')
    expect(blank.reasons).toEqual(['multiple_questions'])

    // 携带与当前页面一致的非空指纹时仍可自动暂存。
    const fresh = resolveAutoStageDecision(
      { questions, probeFingerprint: fingerprint },
      [stageAnswer('answer1001', '作答')],
      true,
      fingerprint
    )
    expect(fresh.decision).toBe('auto_stage')
    expect(fresh.reasons).toEqual([])
  })

  it('审阅指纹过期时必须重新回到 needs_review（即使 confirmedReview 为 true）', () => {
    const questions = [
      probedQuestion({
        questionKey: 'answer1001',
        hasExistingContent: true,
        existingContentHtml: '<p>老师模板</p>',
        existingContentText: '老师模板'
      })
    ]
    const reviewedFingerprint = computeHomeworkProbeFingerprint({ questions })

    const fresh = resolveAutoStageDecision(
      { questions, probeFingerprint: reviewedFingerprint },
      [stageAnswer('answer1001', '我的作答')],
      true,
      reviewedFingerprint
    )
    expect(fresh.decision).toBe('auto_stage')
    expect(fresh.reasons).toEqual([])

    // 远端模板被改动 → 指纹不再匹配 → 已确认的审阅必须作废。
    const changedQuestions = [
      probedQuestion({
        questionKey: 'answer1001',
        hasExistingContent: true,
        existingContentHtml: '<p>老师模板（已更新）</p>',
        existingContentText: '老师模板（已更新）'
      })
    ]
    const changedFingerprint = computeHomeworkProbeFingerprint({ questions: changedQuestions })
    expect(changedFingerprint).not.toBe(reviewedFingerprint)

    const stale = resolveAutoStageDecision(
      { questions: changedQuestions, probeFingerprint: changedFingerprint },
      [stageAnswer('answer1001', '我的作答')],
      true,
      reviewedFingerprint
    )
    expect(stale.decision).toBe('needs_review')
    expect(stale.reasons).toEqual(['existing_content'])
    expect(stale.resolvedAnswers).toHaveLength(1)

    // 显式传入不存在的指纹同样不能被信任。
    const bogus = resolveAutoStageDecision(
      { questions, probeFingerprint: reviewedFingerprint },
      [stageAnswer('answer1001', '我的作答')],
      true,
      'v1:1:deadbeef:99'
    )
    expect(bogus.decision).toBe('needs_review')
    expect(bogus.reasons).toEqual(['existing_content'])
  })
})

describe('computeHomeworkProbeFingerprint：审阅指纹的确定性与敏感性', () => {
  const baseQuestions: HomeworkProbedQuestion[] = [
    probedQuestion({
      questionKey: 'answer1001',
      hasExistingContent: true,
      existingContentText: '实验目的：请填写',
      existingAttachments: [{ name: '模板.pdf', size: '10 KB', objectId: 'obj-1' }]
    })
  ]

  it('相同探测结果生成完全一致的指纹', () => {
    const first = computeHomeworkProbeFingerprint({ questions: baseQuestions })
    const second = computeHomeworkProbeFingerprint({ questions: baseQuestions })

    expect(first).toBe(second)
    expect(first).toMatch(/^v1:1:[0-9a-f]{8}:\d+$/)

    // 附件顺序变化不影响指纹（内部按 objectId/name 排序）。
    const reversed = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写',
          existingAttachments: [
            { name: 'b.pdf', size: '1 KB', objectId: 'obj-2' },
            { name: 'a.pdf', size: '2 KB', objectId: 'obj-1' }
          ]
        })
      ]
    })
    const reordered = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写',
          existingAttachments: [
            { name: 'a.pdf', size: '2 KB', objectId: 'obj-1' },
            { name: 'b.pdf', size: '1 KB', objectId: 'obj-2' }
          ]
        })
      ]
    })
    expect(reordered).toBe(reversed)
  })

  it('题号、已有正文或已有附件任一变化都会改变指纹', () => {
    const base = computeHomeworkProbeFingerprint({ questions: baseQuestions })

    const changedKey = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1002',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写',
          existingAttachments: [{ name: '模板.pdf', size: '10 KB', objectId: 'obj-1' }]
        })
      ]
    })
    expect(changedKey).not.toBe(base)

    const changedText = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写（老师已更新）',
          existingAttachments: [{ name: '模板.pdf', size: '10 KB', objectId: 'obj-1' }]
        })
      ]
    })
    expect(changedText).not.toBe(base)

    const addedAttachment = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写',
          existingAttachments: [
            { name: '模板.pdf', size: '10 KB', objectId: 'obj-1' },
            { name: '评分标准.pdf', size: '8 KB', objectId: 'obj-2' }
          ]
        })
      ]
    })
    expect(addedAttachment).not.toBe(base)

    const renamedAttachment = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '实验目的：请填写',
          existingAttachments: [{ name: '模板-new.pdf', size: '10 KB', objectId: 'obj-1' }]
        })
      ]
    })
    expect(renamedAttachment).not.toBe(base)

    // 题量变化也必须反映在指纹里。
    const twoQuestions = computeHomeworkProbeFingerprint({
      questions: [...baseQuestions, probedQuestion({ questionKey: 'answer2002', questionIndex: 2 })]
    })
    expect(twoQuestions).not.toBe(base)
    expect(twoQuestions.startsWith('v1:2:')).toBe(true)
  })

  it('页面 workId、题干文本与已有内容 HTML（含无纯文本的图片）变化都会改变指纹', () => {
    const questions = [probedQuestion({ questionKey: 'answer1001' })]
    const workPage =
      'https://mooc1.chaoxing.com/work/doHomeWorkNew?workId=1001&courseId=5&clazzid=9'
    const base = computeHomeworkProbeFingerprint({ questions, pageUrl: workPage })
    expect(base).toMatch(/^v1:1:[0-9a-f]{8}:\d+$/)

    // 换一道作业（workId 变化）后，同一题号/题干也不能复用旧审阅指纹。
    const otherWork = computeHomeworkProbeFingerprint({
      questions,
      pageUrl: 'https://mooc1.chaoxing.com/work/doHomeWorkNew?workId=1002&courseId=5&clazzid=9'
    })
    expect(otherWork).not.toBe(base)

    // 无关查询参数不影响指纹，避免翻页/埋点参数导致误报变更。
    const irrelevantParams = computeHomeworkProbeFingerprint({
      questions,
      pageUrl: `${workPage}&enc=tracking&t=123456`
    })
    expect(irrelevantParams).toBe(base)

    const changedPrompt = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({ questionKey: 'answer1001', promptText: '请简述实验步骤（已更新）' })
      ],
      pageUrl: workPage
    })
    expect(changedPrompt).not.toBe(base)

    // 已有内容只有图片、纯文本为空时也必须进入指纹。
    const imageHtml = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '',
          existingContentHtml: '<p><img src="https://p.ananas.chaoxing.com/a.png"/></p>'
        })
      ],
      pageUrl: workPage
    })
    const otherImageHtml = computeHomeworkProbeFingerprint({
      questions: [
        probedQuestion({
          questionKey: 'answer1001',
          hasExistingContent: true,
          existingContentText: '',
          existingContentHtml: '<p><img src="https://p.ananas.chaoxing.com/b.png"/></p>'
        })
      ],
      pageUrl: workPage
    })
    expect(otherImageHtml).not.toBe(imageHtml)
    expect(imageHtml).not.toBe(base)
  })
})

describe('Zod 校验：作业草稿与暂存请求', () => {
  const validDraft = {
    answers: [draftAnswer()],
    autoSaveCloudDraft: true
  }

  it('接受合法草稿载荷', () => {
    expect(homeworkSubmissionDraftUpsertSchema.safeParse(validDraft).success).toBe(true)

    const withFile = homeworkSubmissionDraftUpsertSchema.safeParse({
      answers: [
        draftAnswer({
          files: [
            {
              id: 'file-1',
              filePath: 'C:\\tmp\\实验报告.pdf',
              name: '实验报告.pdf',
              sizeBytes: 2048,
              exists: true
            }
          ]
        })
      ],
      autoSaveCloudDraft: false,
      sourceNoteId: 'note-1'
    })
    expect(withFile.success).toBe(true)
  })

  it('拒绝超过 500MB 的附件、超过 20 个附件、超过 50 道题与非法写入模式', () => {
    const oversized = homeworkSubmissionDraftUpsertSchema.safeParse({
      answers: [
        draftAnswer({
          files: [
            {
              id: 'big',
              filePath: 'C:\\tmp\\big.iso',
              name: 'big.iso',
              sizeBytes: MAX_HOMEWORK_ATTACHMENT_BYTES + 1
            }
          ]
        })
      ],
      autoSaveCloudDraft: true
    })
    expect(oversized.success).toBe(false)

    const tooManyFiles = homeworkSubmissionDraftUpsertSchema.safeParse({
      answers: [
        draftAnswer({
          files: Array.from({ length: MAX_HOMEWORK_FILES_PER_QUESTION + 1 }, (_item, idx) => ({
            id: `f-${idx}`,
            filePath: `C:\\tmp\\f-${idx}.txt`,
            name: `f-${idx}.txt`,
            sizeBytes: idx
          }))
        })
      ],
      autoSaveCloudDraft: true
    })
    expect(tooManyFiles.success).toBe(false)

    const tooManyAnswers = homeworkSubmissionDraftUpsertSchema.safeParse({
      answers: Array.from({ length: 51 }, (_item, idx) =>
        draftAnswer({ questionKey: `answer-${idx}`, questionIndex: idx + 1 })
      ),
      autoSaveCloudDraft: true
    })
    expect(tooManyAnswers.success).toBe(false)

    const badWriteMode = homeworkSubmissionDraftUpsertSchema.safeParse({
      answers: [draftAnswer({ writeMode: 'overwrite' as never })],
      autoSaveCloudDraft: true
    })
    expect(badWriteMode.success).toBe(false)

    const extraKey = homeworkSubmissionDraftUpsertSchema.safeParse({
      ...validDraft,
      unexpected: true
    })
    expect(extraKey.success).toBe(false)
  })

  it('接受合法的暂存请求并拒绝非法字段', () => {
    const validRequest = {
      taskId: 'task-1',
      confirmedReview: true,
      autoSaveCloudDraft: true,
      answers: [
        {
          questionKey: 'answer1001',
          contentMarkdown: '正文',
          writeMode: 'replace' as const,
          filePaths: ['C:\\tmp\\attachment.txt']
        }
      ]
    }
    expect(homeworkStageRequestSchema.safeParse(validRequest).success).toBe(true)

    expect(
      homeworkStageRequestSchema.safeParse({
        ...validRequest,
        answers: [{ ...validRequest.answers[0], writeMode: 'overwrite' }]
      }).success
    ).toBe(false)

    expect(
      homeworkStageRequestSchema.safeParse({
        ...validRequest,
        answers: [
          {
            ...validRequest.answers[0],
            filePaths: Array.from({ length: 21 }, (_item, idx) => `C:\\tmp\\${idx}.txt`)
          }
        ]
      }).success
    ).toBe(false)

    expect(homeworkStageRequestSchema.safeParse({ ...validRequest, taskId: '   ' }).success).toBe(
      false
    )
  })
})

describe('SQLite 作业草稿持久化', () => {
  it('保存草稿、回填文件存在性、更新时间戳、重启持久化、级联删除与清空', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-hw-draft-'))
    const dbFile = join(dir, 'workspace.db')
    const realFile = join(dir, 'studynext-e2e-attachment.txt')
    const missingFile = join(dir, 'already-moved-report.pdf')
    writeFileSync(realFile, 'x'.repeat(2048), 'utf8')

    try {
      const store = new StudyNextStore(dbFile)
      const taskId = createTask(store, '单题主观作业草稿')

      expect(store.getHomeworkSubmissionDraft(taskId)).toBeNull()

      const saved = store.saveHomeworkSubmissionDraft(taskId, {
        answers: [
          draftAnswer({
            files: [
              {
                id: 'file-real',
                filePath: realFile,
                name: 'studynext-e2e-attachment.txt',
                sizeBytes: 10
              },
              {
                id: 'file-missing',
                filePath: missingFile,
                name: 'already-moved-report.pdf',
                sizeBytes: 4096
              }
            ]
          })
        ],
        autoSaveCloudDraft: true,
        sourceNoteId: null
      })

      expect(saved.taskId).toBe(taskId)
      expect(saved.autoSaveCloudDraft).toBe(true)
      expect(saved.answers).toHaveLength(1)
      const files = saved.answers[0]?.files ?? []
      expect(files).toHaveLength(2)
      expect(files[0]).toMatchObject({
        id: 'file-real',
        name: 'studynext-e2e-attachment.txt',
        filePath: realFile,
        sizeBytes: 2048,
        exists: true
      })
      expect(files[1]).toMatchObject({
        id: 'file-missing',
        name: 'already-moved-report.pdf',
        filePath: missingFile,
        exists: false
      })

      store.markHomeworkDraftTimestamps(taskId, { lastProbedAt: '2026-01-02T03:04:05.000Z' })
      let draft = store.getHomeworkSubmissionDraft(taskId)
      expect(draft?.lastProbedAt).toBe('2026-01-02T03:04:05.000Z')
      expect(draft?.lastStagedAt).toBeNull()

      store.markHomeworkDraftTimestamps(taskId, { lastStagedAt: '2026-01-03T04:05:06.000Z' })
      draft = store.getHomeworkSubmissionDraft(taskId)
      expect(draft?.lastStagedAt).toBe('2026-01-03T04:05:06.000Z')
      expect(draft?.answers[0]?.contentMarkdown).toBe('实验报告正文')

      store.close()

      const reopened = new StudyNextStore(dbFile)
      try {
        const persisted = reopened.getHomeworkSubmissionDraft(taskId)
        expect(persisted).not.toBeNull()
        expect(persisted?.lastProbedAt).toBe('2026-01-02T03:04:05.000Z')
        expect(persisted?.lastStagedAt).toBe('2026-01-03T04:05:06.000Z')
        expect(persisted?.answers[0]?.files[0]?.exists).toBe(true)
        expect(persisted?.answers[0]?.writeMode).toBe('replace')

        reopened.deleteTask(taskId)
        expect(reopened.getHomeworkSubmissionDraft(taskId)).toBeNull()

        const clearedTaskId = createTask(reopened, '清空草稿任务')
        reopened.saveHomeworkSubmissionDraft(clearedTaskId, {
          answers: [draftAnswer()],
          autoSaveCloudDraft: false
        })
        expect(reopened.getHomeworkSubmissionDraft(clearedTaskId)?.answers).toHaveLength(1)
        reopened.clearHomeworkSubmissionDraft(clearedTaskId)
        expect(reopened.getHomeworkSubmissionDraft(clearedTaskId)).toBeNull()
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('只有时间戳时也会创建空草稿行并保留已有时间戳', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-hw-stamp-'))
    const dbFile = join(dir, 'workspace.db')
    try {
      const store = new StudyNextStore(dbFile)
      try {
        const taskId = createTask(store, '仅探测时间戳任务')
        store.markHomeworkDraftTimestamps(taskId, { lastProbedAt: '2026-02-01T00:00:00.000Z' })

        const created = store.getHomeworkSubmissionDraft(taskId)
        expect(created).not.toBeNull()
        expect(created?.answers).toEqual([])
        expect(created?.lastProbedAt).toBe('2026-02-01T00:00:00.000Z')
        expect(created?.autoSaveCloudDraft).toBe(true)

        store.saveHomeworkSubmissionDraft(taskId, {
          answers: [draftAnswer({ contentMarkdown: '更新后的正文' })],
          autoSaveCloudDraft: false
        })
        const updated = store.getHomeworkSubmissionDraft(taskId)
        expect(updated?.lastProbedAt).toBe('2026-02-01T00:00:00.000Z')
        expect(updated?.autoSaveCloudDraft).toBe(false)
        expect(updated?.answers[0]?.contentMarkdown).toBe('更新后的正文')
      } finally {
        store.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('授权登记表只解析已登记路径，读取持久化草稿时自动重新登记', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-hw-auth-'))
    const dbFile = join(dir, 'workspace.db')
    const authorizedFile = join(dir, 'authorized-report.pdf')
    const unregisteredFile = join(dir, 'unregistered-secret.txt')
    writeFileSync(authorizedFile, 'pdf-bytes', 'utf8')
    writeFileSync(unregisteredFile, 'do-not-touch', 'utf8')
    const authorizedPath = resolve(authorizedFile)
    const unregisteredPath = resolve(unregisteredFile)
    const fileSize = 9

    let taskId = ''
    try {
      const store = new StudyNextStore(dbFile)
      try {
        // 未登记前：fileId 与路径都解析不到，任何路径都不算已授权。
        expect(store.resolveAuthorizedHomeworkFilePath('file-a')).toBeNull()
        expect(store.resolveAuthorizedHomeworkPath(authorizedPath)).toBeNull()
        expect(store.isAuthorizedHomeworkFilePath(authorizedPath)).toBe(false)
        expect(store.isAuthorizedHomeworkFilePath(unregisteredPath)).toBe(false)

        // 只有文件选择器/拖拽才会调用 authorizeHomeworkFile。
        expect(store.authorizeHomeworkFile('file-a', authorizedFile)).toBe(authorizedPath)
        expect(store.resolveAuthorizedHomeworkFilePath('file-a')).toBe(authorizedPath)
        expect(store.resolveAuthorizedHomeworkPath(authorizedFile)).toBe(authorizedPath)
        expect(store.isAuthorizedHomeworkFilePath(authorizedPath)).toBe(true)

        // 未登记路径依旧被拒绝，伪造 fileId 也拿不到别人的路径。
        expect(store.resolveAuthorizedHomeworkPath(unregisteredPath)).toBeNull()
        expect(store.isAuthorizedHomeworkFilePath(unregisteredPath)).toBe(false)
        expect(store.resolveAuthorizedHomeworkFilePath('forged-file-id')).toBeNull()

        taskId = createTask(store, '授权登记任务')
        const saved = store.saveHomeworkSubmissionDraft(taskId, {
          answers: [
            draftAnswer({
              files: [
                {
                  id: 'file-a',
                  filePath: authorizedPath,
                  name: 'authorized-report.pdf',
                  sizeBytes: 0
                }
              ]
            })
          ],
          autoSaveCloudDraft: true
        })
        expect(saved.answers[0]?.files[0]).toMatchObject({
          id: 'file-a',
          filePath: authorizedPath,
          exists: true,
          sizeBytes: fileSize
        })
      } finally {
        store.close()
      }

      // 重启后内存登记表清空，getDraft 读回持久化草稿时必须重新登记，
      // 否则云端暂存阶段会因 HOMEWORK_FILE_UNAUTHORIZED 拒绝上传。
      const reopened = new StudyNextStore(dbFile)
      try {
        expect(reopened.resolveAuthorizedHomeworkFilePath('file-a')).toBeNull()
        expect(reopened.isAuthorizedHomeworkFilePath(authorizedPath)).toBe(false)

        const draft = reopened.getHomeworkSubmissionDraft(taskId)
        expect(draft).not.toBeNull()
        expect(draft?.answers[0]?.files[0]).toMatchObject({
          id: 'file-a',
          filePath: authorizedPath,
          name: 'authorized-report.pdf',
          exists: true,
          sizeBytes: fileSize
        })

        expect(reopened.resolveAuthorizedHomeworkFilePath('file-a')).toBe(authorizedPath)
        expect(reopened.resolveAuthorizedHomeworkPath(authorizedPath)).toBe(authorizedPath)
        expect(reopened.isAuthorizedHomeworkFilePath(authorizedPath)).toBe(true)
        // 重新登记只覆盖草稿里真实存在的附件，不会顺手放行其它路径。
        expect(reopened.resolveAuthorizedHomeworkPath(unregisteredPath)).toBeNull()
        expect(reopened.isAuthorizedHomeworkFilePath(unregisteredPath)).toBe(false)
      } finally {
        reopened.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })

  it('只读历史数据库缺少 homework_submission_drafts 时优雅返回 null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-hw-legacy-'))
    const legacyFile = join(dir, 'studynext.sqlite')
    try {
      const legacy = new DatabaseSync(legacyFile)
      try {
        legacy.exec(
          'CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL);' +
            "INSERT INTO tasks (id, title) VALUES ('legacy-task', '历史只读任务');"
        )
      } finally {
        legacy.close()
      }

      const readOnly = new StudyNextStore(legacyFile, { readOnly: true })
      try {
        expect(readOnly.readOnly).toBe(true)
        expect(readOnly.getHomeworkSubmissionDraft('legacy-task')).toBeNull()
        expect(() =>
          readOnly.markHomeworkDraftTimestamps('legacy-task', {
            lastStagedAt: '2026-01-01T00:00:00.000Z'
          })
        ).not.toThrow()
        expect(readOnly.getHomeworkSubmissionDraft('legacy-task')).toBeNull()
      } finally {
        readOnly.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})

describe('createHomeworkFileAuthorizationRegistry：授权登记表容量与回收', () => {
  it('byId 超出容量淘汰旧条目时同步清理 byPath 中的孤儿授权', () => {
    const registry = createHomeworkFileAuthorizationRegistry()
    const baseDir = join(tmpdir(), 'studynext-hw-registry')
    const firstId = 'file-first'
    const firstPath = join(baseDir, 'first-report.pdf')

    expect(registry.authorize(firstId, firstPath)).toBe(resolve(firstPath))
    expect(registry.resolvePath(firstId)).toBe(resolve(firstPath))
    expect(registry.hasPath(firstPath)).toBe(true)

    // 容量上限为 2000：再登记 2000 个文件即触发一次最旧条目淘汰。
    for (let index = 0; index < 2_000; index += 1) {
      registry.authorize(`file-${index}`, join(baseDir, `bulk-${index}.pdf`))
    }

    expect(registry.resolvePath(firstId)).toBeNull()
    // 已从 byId 淘汰的路径也必须从 byPath 移除，否则会留下无上限的隐形授权。
    expect(registry.hasPath(firstPath)).toBe(false)
    expect(registry.resolveAuthorizedPath(firstPath)).toBeNull()
    // 仍在容量内且最近登记的条目应保持可解析。
    expect(registry.hasPath(join(baseDir, 'bulk-1999.pdf'))).toBe(true)
    expect(registry.resolvePath('file-1999')).toBe(resolve(join(baseDir, 'bulk-1999.pdf')))
  })
})

describe('暂存核心安全与回读回归校验', () => {
  it('已匹配答案与非空 __default__ 并存时必须返回 needs_review，绝不静默丢弃默认草稿', () => {
    const multiQuestions = [
      probedQuestion({ questionKey: 'answer1001', questionIndex: 1 }),
      probedQuestion({ questionKey: 'answer1002', questionIndex: 2 })
    ]
    const pageUrl = 'https://mooc1.chaoxing.com/work/doHomeWorkNew?workId=101&courseId=5'
    const fingerprint = computeHomeworkProbeFingerprint({ questions: multiQuestions, pageUrl })

    const multiDecision = resolveAutoStageDecision(
      { questions: multiQuestions, pageUrl },
      [
        stageAnswer('answer1001', '第一题已填写内容'),
        stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '之前保留的默认草稿')
      ],
      true,
      fingerprint
    )
    expect(multiDecision.decision).toBe('needs_review')
    expect(multiDecision.reasons).toContain('multiple_questions')

    // 单题页面同时存在真实题号答案与非空 __default__ 时同样需要人工合并，不能覆盖两次或丢弃。
    const singleQuestions = [probedQuestion({ questionKey: 'answer1001', questionIndex: 1 })]
    const singleFp = computeHomeworkProbeFingerprint({ questions: singleQuestions, pageUrl })
    const singleDecision = resolveAutoStageDecision(
      { questions: singleQuestions, pageUrl },
      [
        stageAnswer('answer1001', '第一题已填写内容'),
        stageAnswer(DEFAULT_HOMEWORK_QUESTION_KEY, '旧默认草稿')
      ],
      true,
      singleFp
    )
    expect(singleDecision.decision).toBe('needs_review')
    expect(singleDecision.reasons).toContain('multiple_questions')
  })

  it('verifyEditorFillReadback 严格拒绝被忽略的 <hr/> 写入并接受真实写入', () => {
    const hrHtml = markdownToSubmissionHtml('---')
    expect(hrHtml).toBe('<hr/>')

    // 覆盖模式：编辑器忽略 setContent 仍保留旧文本，必须判为未生效。
    expect(
      verifyEditorFillReadback({
        currentHtml: '<p>旧答案正文</p>',
        writtenHtml: hrHtml,
        liveHtml: '<p>旧答案正文</p>',
        append: false
      })
    ).toBe(false)

    // 覆盖模式：旧文本还带有一条旧 <hr/> 但正文未被替换掉，也必须判为未生效。
    expect(
      verifyEditorFillReadback({
        currentHtml: '<p>旧答案正文</p><hr/>',
        writtenHtml: hrHtml,
        liveHtml: '<p>旧答案正文</p><hr/>',
        append: false
      })
    ).toBe(false)

    // 覆盖模式：原本有两条 <hr/>，要求替换为一条 <hr/> 却被编辑器忽略，必须判为未生效。
    expect(
      verifyEditorFillReadback({
        currentHtml: '<hr/><hr/>',
        writtenHtml: hrHtml,
        liveHtml: '<hr/><hr/>',
        append: false
      })
    ).toBe(false)

    // 追加模式：编辑器未新增 <hr/>，必须判为未生效。
    expect(
      verifyEditorFillReadback({
        currentHtml: '<p>旧答案正文</p><hr/>',
        writtenHtml: hrHtml,
        liveHtml: '<p>旧答案正文</p><hr/>',
        append: true
      })
    ).toBe(false)

    // 真实覆盖与真实追加均应通过校验。
    expect(
      verifyEditorFillReadback({
        currentHtml: '<p>旧答案正文</p>',
        writtenHtml: hrHtml,
        liveHtml: '<hr/>',
        append: false
      })
    ).toBe(true)
    expect(
      verifyEditorFillReadback({
        currentHtml: '<p>旧答案正文</p>',
        writtenHtml: hrHtml,
        liveHtml: '<p>旧答案正文</p><p><br/></p><hr/>',
        append: true
      })
    ).toBe(true)

    // Markdown 列表与表格同样通过回读校验。
    const listAndTable = markdownToSubmissionHtml(
      '- 第一项\n- 第二项\n\n| 列A | 列B |\n| --- | --- |\n| 1 | 2 |'
    )
    expect(
      verifyEditorFillReadback({
        currentHtml: '',
        writtenHtml: listAndTable,
        liveHtml: listAndTable,
        append: false
      })
    ).toBe(true)
  })

  it('hasNewAttachment 拒绝无 objectId 时仅节点重复渲染造成的计数增长', () => {
    const before = {
      keys: ['file:old.txt|10B'],
      objectIds: [],
      containerItemCount: 1
    }
    // 同一旧附件被重复渲染导致 containerItemCount 增至 2，但附件集合毫无变化 → 必须拒绝。
    expect(
      hasNewAttachment(
        {
          keys: ['file:old.txt|10B'],
          objectIds: [],
          containerItemCount: 2
        },
        before,
        'report.pdf'
      )
    ).toBe(false)

    // 无 objectId 但出现了匹配预期文件名的新 file 键 → 接受。
    expect(
      hasNewAttachment(
        {
          keys: ['file:old.txt|10B', 'file:report.pdf|2KB'],
          objectIds: [],
          containerItemCount: 2
        },
        before,
        'report.pdf'
      )
    ).toBe(true)

    // 新 file 键的文件名与上传目标不符（含子串匹配 old-report.pdf）→ 必须严格拒绝。
    expect(
      hasNewAttachment(
        {
          keys: ['file:old.txt|10B', 'file:unrelated.png|2KB'],
          objectIds: [],
          containerItemCount: 2
        },
        before,
        'report.pdf'
      )
    ).toBe(false)
    expect(
      hasNewAttachment(
        {
          keys: ['file:old.txt|10B', 'file:old-report.pdf|10'],
          objectIds: [],
          containerItemCount: 2
        },
        before,
        'report.pdf'
      )
    ).toBe(false)

    // 出现全新 objectId → 接受。
    expect(
      hasNewAttachment(
        {
          keys: ['file:old.txt|10B', 'oid:obj-new-1'],
          objectIds: ['obj-new-1'],
          containerItemCount: 2
        },
        before,
        'report.pdf'
      )
    ).toBe(true)
  })

  it('buildVerifiedHomeworkAnchor 拒绝缺失或切换作业 ID 的落地页与子框架', () => {
    const sourceUrl =
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=101&courseId=501'

    // 落地页丢掉了 workId → 拒绝。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        sourceUrl,
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=501',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=501',
        true
      )
    ).toThrow(/workid/i)

    // 落地页切换到了另一份作业 → 拒绝。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        sourceUrl,
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=202&courseId=501',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=202&courseId=501',
        true
      )
    ).toThrow(/workid/i)

    // 嵌套子 frame 属于另一份作业 → 拒绝。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        sourceUrl,
        sourceUrl,
        'https://mooc1.chaoxing.com/work/doHomeWorkNew?workId=202&courseId=501',
        false
      )
    ).toThrow(/workid/i)

    // 完整保留全部作业 ID 的正常落地页 → 通过，并锚定原始 sourceUrl 的作业 ID。
    const anchor = buildVerifiedHomeworkAnchor(sourceUrl, sourceUrl, sourceUrl, true)
    expect(anchor.main.assignmentIds.get('workid')).toBe('101')
    expect(anchor.main.assignmentIds.get('courseid')).toBe('501')
  })

  it('buildVerifiedHomeworkAnchor 允许学习通同作业 /work/task 到 /work/dowork 或 /work/view 的官方跳转，仍拒绝非作业路径与 ID 漂移', () => {
    const taskEntryUrl =
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=200001001&classId=100001001&workId=50001001&answerId=60001001'
    const doWorkUrl =
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=200001001&classId=100001001&workId=50001001&answerId=60001001'
    const viewUrl =
      'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?courseId=200001001&classId=100001001&workId=50001001&answerId=60001001'

    // 真实学习通正常作答重定向：/work/task → /work/dowork，保留全部作业 ID → 允许并锁定落地路径。
    const doWorkAnchor = buildVerifiedHomeworkAnchor(taskEntryUrl, doWorkUrl, doWorkUrl, true)
    expect(doWorkAnchor.main.path).toBe('/mooc-ans/mooc2/work/dowork')
    expect(doWorkAnchor.main.assignmentIds.get('workid')).toBe('50001001')
    expect(doWorkAnchor.main.assignmentIds.get('answerid')).toBe('60001001')

    // 已截止/已提交作业重定向到只读查看页：/work/task → /work/view → 允许（由探测阶段识别只读态）。
    const viewAnchor = buildVerifiedHomeworkAnchor(taskEntryUrl, viewUrl, viewUrl, true)
    expect(viewAnchor.main.path).toBe('/mooc-ans/mooc2/work/view')

    // 跳转到非作业路径（即使携带同 workId）→ 拒绝。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        taskEntryUrl,
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/course/home?courseId=200001001&classId=100001001&workId=50001001&answerId=60001001',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/course/home?courseId=200001001&classId=100001001&workId=50001001&answerId=60001001',
        true
      )
    ).toThrow(/跳转/)

    // 跳转到 /work/dowork 但切换了 workId → 拒绝。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        taskEntryUrl,
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=200001001&classId=100001001&workId=99999999&answerId=60001001',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=200001001&classId=100001001&workId=99999999&answerId=60001001',
        true
      )
    ).toThrow(/workid/i)

    // 入口 URL 未携带具体作业 ID 时不允许跨路径重定向。
    expect(() =>
      buildVerifiedHomeworkAnchor(
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?courseId=200001001',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=200001001',
        'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=200001001',
        true
      )
    ).toThrow(/跳转/)
  })
})
