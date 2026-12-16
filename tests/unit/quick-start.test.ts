import { describe, expect, it } from 'vitest'
import {
  QUICK_START_STEPS,
  getNextQuickStartStepId,
  getPrevQuickStartStepId,
  getQuickStartStep,
  resolveQuickStartProgress
} from '../../src/shared/quick-start'
import { searchCommandPalette } from '../../src/shared/command-search'

const countHan = (value: string): number => (value.match(/[\u4e00-\u9fff]/g) ?? []).length

const textOf = (id: (typeof QUICK_START_STEPS)[number]['id']): string => {
  const step = getQuickStartStep(id)
  return [
    step.title,
    step.railSummary,
    step.headline,
    step.description,
    step.tip,
    ...step.highlights.flatMap((item) => [item.title, item.detail])
  ].join('\n')
}

describe('Quick Start 快速开始数据与进度计算', () => {
  it('按固定顺序提供 5 个核心导览步骤且每步包含完整要点与提示', () => {
    expect(QUICK_START_STEPS).toHaveLength(5)
    expect(QUICK_START_STEPS.map((step) => step.id)).toEqual([
      'connect',
      'today',
      'courses',
      'homework',
      'shortcuts'
    ])
    for (const [index, step] of QUICK_START_STEPS.entries()) {
      expect(step.order).toBe(index + 1)
      expect(step.title.length).toBeGreaterThan(0)
      expect(step.railSummary.length).toBeGreaterThan(0)
      expect(step.headline.length).toBeGreaterThan(0)
      expect(step.description.length).toBeGreaterThan(0)
      expect(step.highlights).toHaveLength(3)
      for (const highlight of step.highlights) {
        expect(highlight.title.length).toBeGreaterThan(0)
        expect(highlight.detail.length).toBeGreaterThan(0)
      }
      expect(step.tip.length).toBeGreaterThan(0)
    }
  })

  it('导览文案保留 5 个步骤级 E2E 锚点与核心能力关键词', () => {
    const allText = QUICK_START_STEPS.map((step) => textOf(step.id)).join('\n')
    for (const keyword of [
      '教务',
      'U校园',
      '通知',
      '画廊',
      'GPA',
      '遮罩',
      'MCP',
      '备份',
      '脱敏'
    ] as const) {
      expect(allText).toContain(keyword)
    }

    // E2E（ux-improvements.spec.ts）在对应 tabpanel 内匹配的 5 个精确子串，必须原样保留。
    const connectText = textOf('connect')
    expect(connectText).toContain('通过官方页面安全登录')
    expect(connectText).toContain('多平台只读同步')
    expect(connectText).toContain('多平台只读汇聚')
    expect(connectText).toContain('学习通')
    expect(connectText).toContain('正方')
    expect(connectText).toContain('强智')
    expect(connectText).toContain('青果')
    expect(connectText).toContain('树维')
    expect(connectText).toContain('教务')
    expect(connectText).toContain('第三方多平台同时接入')
    expect(connectText).toContain('U校园')
    expect(connectText).toContain('雨课堂')
    expect(connectText).toContain('Canvas')
    expect(connectText).toContain('MOOC')
    expect(connectText).toContain('智慧树')
    expect(connectText).toContain('.ics')
    expect(connectText).toContain('密码不留存')
    expect(connectText).toContain('本机隔离与离线可用')

    const todayText = textOf('today')
    expect(todayText).toContain('打开应用先看「今天」')
    expect(todayText).toContain('午夜 00:00')
    expect(todayText).toContain('单双周')
    expect(todayText).toContain('调休')
    expect(todayText).toContain('.ics')
    expect(todayText).toContain('通知中心')
    expect(todayText).toContain('同名教学班消歧')
    expect(todayText).toContain('一键转任务')

    const coursesText = textOf('courses')
    expect(coursesText).toContain('双栏 Markdown 学习笔记')
    expect(coursesText).toContain('全宽课程画廊')
    expect(coursesText).toContain('可折叠')
    expect(coursesText).toContain('待处理 / 学习通 / U校园')
    expect(coursesText).toContain('PDF 预览')
    expect(coursesText).toContain('真实学情学分')

    const homeworkText = textOf('homework')
    expect(homeworkText).toContain('Windows 系统级离屏 DDL 提醒')
    expect(homeworkText).toContain('焦点优先卡')
    expect(homeworkText).toContain('官方页')
    expect(homeworkText).toContain('成绩单')
    expect(homeworkText).toContain('GPA')
    expect(homeworkText).toContain('加权进度条')
    expect(homeworkText).toContain('遮罩')
    expect(homeworkText).toContain('座位号')
    expect(homeworkText).toContain('Go 伴侣')

    const shortcutsText = textOf('shortcuts')
    expect(shortcutsText).toContain('全局搜索与命令')
    expect(shortcutsText).toContain('Ctrl+K')
    expect(shortcutsText).toContain('80%–150%')
    expect(shortcutsText).toContain('浅深')
    expect(shortcutsText).toContain('SQLite')
    expect(shortcutsText).toContain('脱敏诊断')
    expect(shortcutsText).toContain('只读 MCP')
  })

  it('文案保持极短标语与词组要点，长文本护栏杜绝文字墙反弹', () => {
    for (const step of QUICK_START_STEPS) {
      // title：2–6 字短标题（如「今天」「连接账号」）
      expect(step.title.length).toBeGreaterThanOrEqual(2)
      expect(step.title.length).toBeLessThanOrEqual(6)

      // railSummary：6–12 字导航词组
      expect(step.railSummary.length).toBeGreaterThanOrEqual(6)
      expect(step.railSummary.length).toBeLessThanOrEqual(12)

      // headline：10–18 汉字主标语，含英文术语时总长度不超过 24
      expect(step.headline.length).toBeGreaterThanOrEqual(10)
      expect(step.headline.length).toBeLessThanOrEqual(24)
      expect(countHan(step.headline)).toBeGreaterThanOrEqual(10)
      expect(countHan(step.headline)).toBeLessThanOrEqual(18)

      // description：12–24 字极短副标，硬上限 28
      expect(step.description.length).toBeGreaterThanOrEqual(12)
      expect(step.description.length).toBeLessThanOrEqual(28)
      expect(countHan(step.description)).toBeLessThanOrEqual(24)

      expect(step.highlights).toHaveLength(3)
      for (const highlight of step.highlights) {
        // highlight.title：4–12 汉字词组，含英文术语时总长度不超过 22
        expect(countHan(highlight.title)).toBeGreaterThanOrEqual(4)
        expect(countHan(highlight.title)).toBeLessThanOrEqual(12)
        expect(highlight.title.length).toBeLessThanOrEqual(22)
        // highlight.detail：8–18 字短语，常规硬上限 22（永不回到 40 字段落）；
        // connect 的多平台清单以「 / 」枚举，允许放宽到 40 字符但仍保持单行精炼。
        const isConnectPlatformList = step.id === 'connect' && highlight.detail.includes(' / ')
        expect(highlight.detail.length).toBeGreaterThanOrEqual(8)
        expect(highlight.detail.length).toBeLessThanOrEqual(isConnectPlatformList ? 40 : 22)
      }

      // tip：12–22 字
      expect(step.tip.length).toBeGreaterThanOrEqual(12)
      expect(step.tip.length).toBeLessThanOrEqual(22)

      // 单步文案总长度硬上限，避免长句与多段叙述回流
      const stepText = textOf(step.id)
      expect(stepText.replace(/\n/g, '').length).toBeLessThanOrEqual(180)
      expect(stepText).not.toContain('；')
      for (const highlight of step.highlights) {
        expect(highlight.detail.endsWith('。')).toBe(false)
      }
    }
  })

  it('步骤前后导航边界处理准确', () => {
    expect(getPrevQuickStartStepId('connect')).toBeNull()
    expect(getNextQuickStartStepId('connect')).toBe('today')
    expect(getPrevQuickStartStepId('courses')).toBe('today')
    expect(getNextQuickStartStepId('courses')).toBe('homework')
    expect(getNextQuickStartStepId('shortcuts')).toBeNull()
    expect(getPrevQuickStartStepId('shortcuts')).toBe('homework')
    expect(getQuickStartStep('homework').order).toBe(4)
  })

  it('冷启动空工作区与登录后已同步工作区正确计算进度标签', () => {
    const cold = resolveQuickStartProgress({
      authenticated: false,
      courseCount: 0,
      taskCount: 0,
      noteCount: 0
    })
    expect(cold.completedCount).toBe(0)
    expect(cold.totalCount).toBe(5)
    expect(cold.steps.find((step) => step.id === 'connect')).toEqual({
      id: 'connect',
      completed: false,
      statusLabel: '待连接'
    })

    const active = resolveQuickStartProgress({
      authenticated: true,
      courseCount: 6,
      taskCount: 12,
      noteCount: 3
    })
    expect(active.completedCount).toBe(4)
    expect(active.steps.find((step) => step.id === 'connect')?.completed).toBe(true)
    expect(active.steps.find((step) => step.id === 'connect')?.statusLabel).toBe('已连接')
    expect(active.steps.find((step) => step.id === 'courses')?.statusLabel).toBe('6 门课')
    expect(active.steps.find((step) => step.id === 'homework')?.statusLabel).toBe('12 项任务')
  })

  it('Ctrl+K 命令面板支持按“快速开始 / 教程”检索并在禁用时隐藏', () => {
    const baseInput = {
      scope: 'all' as const,
      courses: [],
      tasks: [],
      exams: [],
      materials: [],
      notes: [],
      notices: [],
      activities: [],
      chapters: []
    }

    const foundByTitle = searchCommandPalette({
      ...baseInput,
      query: '快速开始',
      availableActions: { 'open-quick-start': true }
    })
    expect(
      foundByTitle.items.some(
        (item) => item.target.kind === 'action' && item.target.actionId === 'open-quick-start'
      )
    ).toBe(true)

    const foundByKeyword = searchCommandPalette({
      ...baseInput,
      query: '教程',
      availableActions: { 'open-quick-start': true }
    })
    expect(
      foundByKeyword.items.some(
        (item) => item.target.kind === 'action' && item.target.actionId === 'open-quick-start'
      )
    ).toBe(true)

    const hiddenWhenDisabled = searchCommandPalette({
      ...baseInput,
      query: '快速开始',
      availableActions: { 'open-quick-start': false }
    })
    expect(
      hiddenWhenDisabled.items.some(
        (item) => item.target.kind === 'action' && item.target.actionId === 'open-quick-start'
      )
    ).toBe(false)
  })
})
