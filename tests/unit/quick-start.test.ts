import { describe, expect, it } from 'vitest'
import {
  QUICK_START_STEPS,
  getNextQuickStartStepId,
  getPrevQuickStartStepId,
  getQuickStartStep,
  resolveQuickStartProgress
} from '../../src/shared/quick-start'
import { searchCommandPalette } from '../../src/shared/command-search'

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
      expect(step.headline.length).toBeGreaterThan(0)
      expect(step.description.length).toBeGreaterThan(0)
      expect(step.highlights.length).toBeGreaterThanOrEqual(3)
      expect(step.tip.length).toBeGreaterThan(0)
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
