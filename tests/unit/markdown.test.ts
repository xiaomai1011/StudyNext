import { describe, expect, it } from 'vitest'
import {
  countMarkdownCheckboxes,
  extractMarkdownPlainText,
  parseInlineMarkdown,
  parseMarkdown,
  toggleMarkdownCheckbox
} from '../../src/shared/markdown'

describe('Markdown 纯解析与交互清单引擎', () => {
  it('解析标题、引用、代码块、表格、有序列表与待办清单', () => {
    const md = [
      '# 第一章 概述',
      '',
      '> 重点：**时间复杂度** 与 `O(n log n)`',
      '',
      '- [x] 阅读教材',
      '- [ ] 完成习题',
      '',
      '1. 第一步',
      '2. 第二步',
      '',
      '| 算法 | 复杂度 |',
      '| --- | --- |',
      '| 归并排序 | O(n log n) |',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '---'
    ].join('\n')

    const blocks = parseMarkdown(md)
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'blockquote',
      'list',
      'list',
      'table',
      'code',
      'hr'
    ])

    const taskList = blocks[2]
    expect(taskList?.type).toBe('list')
    if (taskList?.type === 'list') {
      expect(taskList.ordered).toBe(false)
      expect(taskList.items).toEqual([
        { text: '阅读教材', lineIndex: 4, checked: true },
        { text: '完成习题', lineIndex: 5, checked: false }
      ])
    }

    const table = blocks[4]
    expect(table?.type).toBe('table')
    if (table?.type === 'table') {
      expect(table.headers).toEqual(['算法', '复杂度'])
      expect(table.rows).toEqual([['归并排序', 'O(n log n)']])
    }
  })

  it('行内解析拒绝 javascript: / data: / file: 危险链接，仅放行 HTTP(S)', () => {
    const safe = parseInlineMarkdown('参考 [官方文档](https://example.com/docs) 与 `code`')
    expect(
      safe.some((token) => token.type === 'link' && token.href === 'https://example.com/docs')
    ).toBe(true)

    const unsafe = parseInlineMarkdown(
      '[点我](javascript:alert(1)) [本地](file:///C:/Windows/win.ini) [数据](data:text/html,hi)'
    )
    expect(unsafe.some((token) => token.type === 'link')).toBe(false)
    expect(
      unsafe
        .filter((token) => token.type === 'text')
        .map((token) => token.text)
        .join('')
    ).toContain('点我')
  })

  it('toggleMarkdownCheckbox 精确切换指定行并保留换行符风格', () => {
    const crlf = '# 清单\r\n- [ ] 第一项\r\n- [x] 第二项'
    const toggled = toggleMarkdownCheckbox(crlf, 1)
    expect(toggled).toBe('# 清单\r\n- [x] 第一项\r\n- [x] 第二项')

    const toggledBack = toggleMarkdownCheckbox(toggled, 2)
    expect(toggledBack).toBe('# 清单\r\n- [x] 第一项\r\n- [ ] 第二项')

    // Non-checkbox line remains unchanged
    expect(toggleMarkdownCheckbox(crlf, 0)).toBe(crlf)
  })

  it('countMarkdownCheckboxes 忽略围栏代码块内的复选框文本', () => {
    const md = [
      '- [x] 真实已完成',
      '- [ ] 真实待完成',
      '```md',
      '- [ ] 代码示例不应计入',
      '- [x] 也不应计入',
      '```',
      '- [X] 大写 X 也算完成'
    ].join('\n')

    expect(countMarkdownCheckboxes(md)).toEqual({ checked: 2, total: 3 })
  })

  it('extractMarkdownPlainText 清理语法并按上限截断', () => {
    const plain = extractMarkdownPlainText('## 标题\n- [ ] **重点** [链接](https://a.com)', 40)
    expect(plain).toBe('标题 重点 链接')
    expect(extractMarkdownPlainText('一二三四五六七八九十', 5)).toBe('一二三四…')
  })
})
