import { describe, expect, it } from 'vitest'
import type { CourseSession } from '@shared/types'
import {
  buildWeekPeriods,
  partitionWeekTimelineSessions,
  sessionMatchesPeriod,
  weekPeriodKey
} from '@shared/week-timetable'

function session(id: string, startTime: string, endTime: string): CourseSession {
  return {
    id,
    weekday: 1,
    startTime,
    endTime,
    location: '',
    weeks: ''
  }
}

describe('week timetable period assignment', () => {
  it('重叠但起止时间不同的课程各自只属于一个动态时间行', () => {
    const a = session('a', '20:30', '22:00')
    const b = session('b', '21:00', '22:30')
    const periods = buildWeekPeriods([a, b])

    expect(weekPeriodKey(a)).toBe('time-20:30-22:00')
    expect(weekPeriodKey(b)).toBe('time-21:00-22:30')
    expect(periods).toHaveLength(7)
    for (const item of [a, b]) {
      expect(periods.filter((period) => sessionMatchesPeriod(item, period))).toHaveLength(1)
    }
    expect(periods.some((period) => period.key === weekPeriodKey(a))).toBe(true)
    expect(periods.some((period) => period.key === weekPeriodKey(b))).toBe(true)
  })

  it('开始时间相同、结束时间不同不会被合并', () => {
    const a = session('a', '20:30', '21:30')
    const b = session('b', '20:30', '22:00')
    expect(weekPeriodKey(a)).not.toBe(weekPeriodKey(b))
    expect(buildWeekPeriods([a, b])).toHaveLength(7)
  })

  it('结束时间相同、开始时间不同不会被错误分配', () => {
    const a = session('a', '20:30', '22:00')
    const b = session('b', '21:00', '22:00')
    const periods = buildWeekPeriods([a, b])

    expect(weekPeriodKey(a)).not.toBe(weekPeriodKey(b))
    expect(periods.filter((period) => sessionMatchesPeriod(b, period))).toHaveLength(1)
    expect(sessionMatchesPeriod(b, periods.find((p) => p.key === weekPeriodKey(a))!)).toBe(false)
  })

  it('完全相同时间段的课程共用一行，但每门课只匹配一次', () => {
    const a = session('a', '20:30', '22:00')
    const b = session('b', '20:30', '22:00')
    const periods = buildWeekPeriods([a, b])
    const matches = periods.filter((period) => sessionMatchesPeriod(a, period))

    expect(weekPeriodKey(a)).toBe(weekPeriodKey(b))
    expect(periods).toHaveLength(6)
    expect(matches).toHaveLength(1)
    expect(matches[0]!.label).toBe('20:30–22:00')
  })

  it('固定五节课内的课程仍使用固定时间行', () => {
    const fixed = session('fixed', '08:30', '09:50')
    const periods = buildWeekPeriods([fixed])

    expect(weekPeriodKey(fixed)).toBe('fixed-0')
    expect(periods).toHaveLength(5)
    expect(periods.filter((period) => sessionMatchesPeriod(fixed, period))).toHaveLength(1)
  })

  it('08:00 与 10:00 开课的高校作息自动归入第 1/2 节并展示真实起止时间，不生成幽灵空行', () => {
    const s1 = session('s1', '08:00', '09:40')
    const s2 = session('s2', '10:00', '11:40')
    const periods = buildWeekPeriods([s1, s2])

    expect(weekPeriodKey(s1)).toBe('fixed-0')
    expect(weekPeriodKey(s2)).toBe('fixed-1')
    expect(periods).toHaveLength(5)
    expect(periods[0]).toMatchObject({ key: 'fixed-0', start: '08:00', end: '09:40' })
    expect(periods[1]).toMatchObject({ key: 'fixed-1', start: '10:00', end: '11:40' })
  })
})

describe('week timeline session clipping & overflow', () => {
  const HOUR_START = 8
  const HOUR_END = 21
  const HOUR_HEIGHT = 52
  const GRID_HEIGHT = (HOUR_END - HOUR_START) * HOUR_HEIGHT

  function partition(sessions: CourseSession[]) {
    return partitionWeekTimelineSessions(
      sessions,
      (item) => item,
      HOUR_START,
      HOUR_END,
      HOUR_HEIGHT
    )
  }

  it('07:30–09:00 的课程被裁剪到 08:00–09:00 而不是被丢弃', () => {
    const early = session('early', '07:30', '09:00')
    const { visible, overflow } = partition([early])

    expect(overflow).toHaveLength(0)
    expect(visible).toHaveLength(1)
    const block = visible[0]!
    expect(block.item).toBe(early)
    // 真实起止时间保留在 session 上，供标签展示
    expect(block.session.startTime).toBe('07:30')
    expect(block.session.endTime).toBe('09:00')
    expect(block.top).toBe(0)
    expect(block.height).toBeGreaterThan(0)
    expect(block.height).toBeCloseTo(HOUR_HEIGHT - 2, 6)
    expect(block.top + block.height).toBeLessThanOrEqual(GRID_HEIGHT)
  })

  it('20:30–22:00 的课程被裁剪到 20:30–21:00 且不越出网格底部', () => {
    const late = session('late', '20:30', '22:00')
    const { visible, overflow } = partition([late])

    expect(overflow).toHaveLength(0)
    expect(visible).toHaveLength(1)
    const block = visible[0]!
    expect(block.top).toBeCloseTo(((20 * 60 + 30 - HOUR_START * 60) / 60) * HOUR_HEIGHT, 6)
    expect(block.height).toBeGreaterThan(0)
    expect(block.top + block.height).toBeLessThanOrEqual(GRID_HEIGHT)
  })

  it('完全在网格之外的课程进入 overflow 而不是被丢弃', () => {
    const before = session('before', '06:30', '07:30')
    const after = session('after', '21:15', '22:30')
    const { visible, overflow } = partition([before, after])

    expect(visible).toHaveLength(0)
    expect(overflow.map((item) => item.id)).toEqual(['before', 'after'])
  })

  it('08:00–09:40 的常规课程保持原有布局', () => {
    const normal = session('normal', '08:00', '09:40')
    const { visible, overflow } = partition([normal])

    expect(overflow).toHaveLength(0)
    const block = visible[0]!
    expect(block.top).toBe(0)
    expect(block.height).toBeCloseTo((100 / 60) * HOUR_HEIGHT - 2, 6)
  })

  it('无效或零长度时间的课程进入 overflow', () => {
    const zeroLength = session('zero', '10:00', '10:00')
    const reversed = session('reversed', '11:00', '10:00')
    const broken = session('broken', '不是时间', '也不是时间')
    const { visible, overflow } = partition([zeroLength, reversed, broken])

    expect(visible).toHaveLength(0)
    expect(overflow.map((item) => item.id)).toEqual(['zero', 'reversed', 'broken'])
  })

  it('同时保留网格内课程与溢出课程，顺序不乱', () => {
    const items = [
      session('before', '06:30', '07:30'),
      session('clipped-start', '07:30', '09:00'),
      session('normal', '08:00', '09:40'),
      session('clipped-end', '20:30', '22:00'),
      session('after', '21:15', '22:30')
    ]
    const { visible, overflow } = partition(items)

    expect(visible.map((block) => block.item.id)).toEqual([
      'clipped-start',
      'normal',
      'clipped-end'
    ])
    expect(overflow.map((item) => item.id)).toEqual(['before', 'after'])
    for (const block of visible) {
      expect(block.top).toBeGreaterThanOrEqual(0)
      expect(block.height).toBeGreaterThan(0)
      expect(block.top + block.height).toBeLessThanOrEqual(GRID_HEIGHT)
    }
  })

  it('网格参数非法时全部进入 overflow，不会静默丢弃', () => {
    const items = [session('normal', '08:00', '09:40')]
    const { visible, overflow } = partitionWeekTimelineSessions(
      items,
      (item) => item,
      HOUR_END,
      HOUR_START,
      HOUR_HEIGHT
    )

    expect(visible).toHaveLength(0)
    expect(overflow).toHaveLength(1)
  })
})
