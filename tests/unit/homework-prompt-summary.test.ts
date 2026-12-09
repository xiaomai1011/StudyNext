import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { TaskUpsertInput } from '@shared/types'
import type {
  ChaoxingAdapterLike,
  ChaoxingTaskRecord
} from '../../src/main/integrations/chaoxing/adapter'
import {
  extractHomeworkPromptSummary,
  parseHomeworkDetail
} from '../../src/main/integrations/chaoxing/parsers/homework'
import { ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'
import { StudyNextStore } from '../../src/main/storage/store'

const sourceUrl = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/task?workId=42'
const input: TaskUpsertInput = {
  title: '图论练习',
  description: '',
  courseId: null,
  priority: 'medium',
  kind: 'homework',
  dueAt: '2030-12-06T12:00:00.000Z',
  reminderOffsets: [],
  sourceUrl
}

const detailHeader = '<h1>作业详情</h1><div>题量：3</div><div>满分：100</div>'

describe('homework prompt summaries', () => {
  it('extracts known Chaoxing stem structures, deduplicates nested matches and decodes entities', () => {
    const detail = parseHomeworkDetail(`${detailHeader}
      <div class="mark_item"><div class="mark_name"><p><span title="a > b">比较 A &amp; B 两种方法</span></p></div></div>
      <div class="TiMu"><div class='Zy_TItle'><span class="stem_content">解释二叉树深度&#x3002;</span></div></div>
      <div class=questionLi><h3>证明&nbsp;命题成立。</h3><div class="answerBg">不应显示</div></div>
      <div class="mark_name">比较 A &amp; B 两种方法</div>`)
    expect(detail.promptSummary).toBe('比较 A & B 两种方法\n解释二叉树深度。\n证明 命题成立。')
    expect(detail.fields.promptSummary).toBe('present')
  })

  it('limits fallback to numbered blocks after metadata and strips private answer markup', () => {
    const html = `
      <p>1. 作业列表中的无关导航</p>${detailHeader}
      <p>1. 请说明图的遍历流程。</p>
      <div class="mark_answer"><div><p>2. 旧答案内容</p></div><div class="mark_name">误导题干</div></div>
      <div class='Py_answer'><p>3. 节点内的旧答案</p></div>
      <div class=stuAnswer>一、这里是学生的答案</div>
      <!-- <div class="stem_content">注释中的假题干</div> -->
      <script>const html = '<p>2. 脚本中的假题干</p>'</script>
      <style>.mark_name { content: '一、样式中的假题干' }</style>
      <textarea>2. 编辑框中的答案</textarea><input value="一、表单值">
      <p>2、请给出最短路径的定义。 我的答案：应排除</p>
      <div>一、比较两种实现的空间复杂度。</div>
      <p>三. 返回</p>`
    expect(extractHomeworkPromptSummary(html)).toBe(
      '1. 请说明图的遍历流程。\n2、请给出最短路径的定义。\n一、比较两种实现的空间复杂度。'
    )
  })

  it('treats chrome and absent details as unread', () => {
    expect(
      parseHomeworkDetail(
        `${detailHeader}<div class="mark_name">提交作业</div><div class="stem_content">是 否</div>`
      )
    ).toMatchObject({
      promptSummary: null,
      fields: { promptSummary: 'unread' }
    })
    expect(extractHomeworkPromptSummary('<p>1. 无关列表里的编号条目</p>')).toBeNull()
  })

  it('caps long stems at 2000 UTF-16 code units without splitting a surrogate pair', () => {
    const text = `题${'字'.repeat(1997)}🧪后续题干`
    const summary = extractHomeworkPromptSummary(`<div class="mark_name">${text}</div>`)
    expect(summary).toBe(`题${'字'.repeat(1997)}…`)
    expect(summary?.length).toBeLessThanOrEqual(2000)
  })

  it('preserves summaries on both unchanged and changed task upserts with empty observations', () => {
    const store = new StudyNextStore(':memory:')
    try {
      const options = { externalId: '101:202:42', source: 'chaoxing' as const }
      const { task } = store.upsertImportedTask(input, {
        ...options,
        promptSummary: '  请说明遍历流程  '
      })
      expect(task.promptSummary).toBe('请说明遍历流程')
      expect(
        store.upsertImportedTask(input, { ...options, promptSummary: null }).task.promptSummary
      ).toBe('请说明遍历流程')
      expect(
        store.upsertImportedTask(
          { ...input, title: '图论练习更新' },
          { ...options, promptSummary: '  ' }
        ).task.promptSummary
      ).toBe('请说明遍历流程')
      expect(
        store.upsertImportedTask(input, { ...options, promptSummary: '请解释新的遍历步骤' }).task
          .promptSummary
      ).toBe('请解释新的遍历步骤')
      store.updateTaskPromptSummary(task.id, ` ${'题'.repeat(2100)} `)
      store.updateTaskPromptSummary(task.id, '  ')
      expect(store.getTask(task.id)?.promptSummary).toBe(`${'题'.repeat(1999)}…`)
    } finally {
      store.close()
    }
  })

  it('maps the missing column in old read-only workspaces and adds it when migrated', () => {
    const directory = mkdtempSync(join(process.cwd(), '.tmp-homework-prompt-'))
    const path = join(directory, 'workspace.sqlite')
    const writable = new StudyNextStore(path)
    try {
      const task = writable.createTask(input, { promptSummary: '描述题干' })
      writable.db.exec('ALTER TABLE tasks DROP COLUMN prompt_summary')
      writable.close()
      const readOnly = new StudyNextStore(path, { readOnly: true })
      try {
        readOnly.updateTaskPromptSummary(task.id, '只读不能更新')
        expect(readOnly.getTask(task.id)?.promptSummary).toBeNull()
      } finally {
        readOnly.close()
      }
      const migrated = new StudyNextStore(path)
      try {
        migrated.updateTaskPromptSummary(task.id, '迁移后补充题干')
        expect(migrated.getTask(task.id)?.promptSummary).toBe('迁移后补充题干')
      } finally {
        migrated.close()
      }
    } finally {
      if (writable.db.isOpen) writable.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('persists prompts from a full sync and detail refresh, preserving them when those reads are partial', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const checkedAt = '2026-12-06T12:00:00.000Z'
      const externalId = '101:202:42'
      const course = {
        externalId: '101:202',
        courseId: '101',
        clazzId: '202',
        cpi: '303',
        name: '数据结构',
        teacher: '',
        sourceUrl,
        schedule: []
      }
      const record: ChaoxingTaskRecord = {
        externalId,
        courseExternalId: course.externalId,
        title: input.title,
        description: input.description,
        dueAt: input.dueAt,
        platformStatus: '未提交',
        platformStatusKind: 'not_submitted',
        sourceUrl,
        submittedAt: null,
        score: null,
        fullScore: null,
        teacherFeedback: null,
        attachments: [],
        promptSummary: '第一次读取的题干',
        fieldStates: {
          score: 'unread',
          fullScore: 'unread',
          teacherFeedback: 'unread',
          submittedAt: 'unread',
          deadline: 'present',
          attachments: 'unread',
          promptSummary: 'present'
        }
      }
      let detailHtml = '<div class="mark_name">刷新后的题目正文</div>'
      const adapter: ChaoxingAdapterLike = {
        checkSession: async () => ({
          authState: 'authenticated',
          message: '已登录',
          profile: { name: null, school: null, uid: '42', fid: null },
          httpStatus: 200,
          transport: 'session_fetch',
          cookieDomainCount: 1
        }),
        pull: async () => ({
          courses: [course],
          tasks: [record],
          errors: [],
          warnings: [],
          checkedAt
        }),
        fetchTaskDetail: async () => ({
          detail: parseHomeworkDetail(detailHtml),
          finalUrl: sourceUrl,
          body: detailHtml,
          checkedAt
        })
      }
      const service = new ChaoxingSessionService(store, adapter)
      await service.sync(true)
      const task = store.findTaskByExternalId('chaoxing', externalId)
      expect(task?.promptSummary).toBe('第一次读取的题干')
      if (!task) throw new Error('Homework missing')
      record.promptSummary = '未能确认的题目正文'
      if (record.fieldStates) record.fieldStates.promptSummary = 'unread'
      await service.sync(true)
      expect(store.getTask(task.id)?.promptSummary).toBe('第一次读取的题干')
      expect((await service.refreshTaskDetail(task.id)).promptSummary).toBe('刷新后的题目正文')
      detailHtml = '<div class="loading">正在加载</div>'
      expect((await service.refreshTaskDetail(task.id)).promptSummary).toBe('刷新后的题目正文')
    } finally {
      store.close()
    }
  })
})
