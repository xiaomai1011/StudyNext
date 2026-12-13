import { describe, expect, it } from 'vitest'
import type { Course, CourseSession } from '../../src/shared/types'
import type { ScheduleAdjustment } from '../../src/shared/schedule-rules'
import {
  findAdjustmentForDate,
  formatWeekParityBadge,
  inferWeekParity,
  matchesScheduleWeek,
  parseScheduleWeekNumbers,
  resolveAdjustedDateSpec,
  validateScheduleAdjustment
} from '../../src/shared/schedule-rules'
import { exportCoursesScheduleToIcs } from '../../src/shared/ics-export'

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index)
}

const ODD_WEEKS = [1, 3, 5, 7, 9, 11, 13, 15]
const EVEN_WEEKS = [2, 4, 6, 8, 10, 12, 14, 16]

describe('parseScheduleWeekNumbers', () => {
  it('解析普通区间与逗号列表，并去重排序', () => {
    expect(parseScheduleWeekNumbers('1-16')).toEqual(range(1, 16))
    expect(parseScheduleWeekNumbers('1,3,5,7')).toEqual([1, 3, 5, 7])
    expect(parseScheduleWeekNumbers('1-3,5')).toEqual([1, 2, 3, 5])
    expect(parseScheduleWeekNumbers('3,1,2,3')).toEqual([1, 2, 3])
  })

  it('识别 (单)/(双)、单/双周、第…周 等单双周写法', () => {
    expect(parseScheduleWeekNumbers('1-16(单)')).toEqual(ODD_WEEKS)
    expect(parseScheduleWeekNumbers('1-16单')).toEqual(ODD_WEEKS)
    expect(parseScheduleWeekNumbers('第1-16周(单)')).toEqual(ODD_WEEKS)
    expect(parseScheduleWeekNumbers('1-16（双）')).toEqual(EVEN_WEEKS)
    expect(parseScheduleWeekNumbers('2-14（双）')).toEqual([2, 4, 6, 8, 10, 12, 14])
    expect(parseScheduleWeekNumbers('2-14双周')).toEqual([2, 4, 6, 8, 10, 12, 14])
  })

  it('混合区间支持逐段单双周与整串末尾单双周', () => {
    expect(parseScheduleWeekNumbers('1-8,10-16(双)')).toEqual([2, 4, 6, 8, 10, 12, 14, 16])
    expect(parseScheduleWeekNumbers('1-8,10-16(单)')).toEqual([1, 3, 5, 7, 11, 13, 15])
    expect(parseScheduleWeekNumbers('1-4(单),5-8(双)')).toEqual([1, 3, 6, 8])
    expect(parseScheduleWeekNumbers('1-4(单),5-8')).toEqual([1, 3, 5, 6, 7, 8])
    expect(inferWeekParity('1-4(单),5-8(双)')).toBe('custom')
    expect(formatWeekParityBadge('1-4(单),5-8(双)')).toBeNull()
  })

  it('限制在 1..60，忽略越界与非法片段', () => {
    expect(parseScheduleWeekNumbers('0,61,abc,1')).toEqual([1])
    expect(parseScheduleWeekNumbers('5-3')).toEqual([])
    expect(parseScheduleWeekNumbers('1-100')).toEqual(range(1, 60))
    expect(parseScheduleWeekNumbers('abc')).toEqual([])
  })

  it('空字符串在给出 maxWeek 时展开为 1..maxWeek，否则为空', () => {
    expect(parseScheduleWeekNumbers('')).toEqual([])
    expect(parseScheduleWeekNumbers('   ')).toEqual([])
    expect(parseScheduleWeekNumbers('', 3)).toEqual([1, 2, 3])
    expect(parseScheduleWeekNumbers('', 0)).toEqual([])
    expect(parseScheduleWeekNumbers('', 100)).toEqual(range(1, 60))
  })
})

describe('inferWeekParity', () => {
  it('显式单双周标记优先', () => {
    expect(inferWeekParity('1-16(单)')).toBe('odd')
    expect(inferWeekParity('1-16单')).toBe('odd')
    expect(inferWeekParity('第1-16周(单)')).toBe('odd')
    expect(inferWeekParity('1-16（双）')).toBe('even')
    expect(inferWeekParity('2-14双周')).toBe('even')
  })

  it('根据周次集合推断单双周', () => {
    expect(inferWeekParity('1,3,5,7')).toBe('odd')
    expect(inferWeekParity('2,4,6')).toBe('even')
    expect(inferWeekParity('1-16')).toBe('all')
    expect(inferWeekParity('')).toBe('all')
    expect(inferWeekParity('1')).toBe('all')
    expect(inferWeekParity('1,2,4')).toBe('custom')
    expect(inferWeekParity('1-8,10-16')).toBe('custom')
  })
})

describe('formatWeekParityBadge', () => {
  it('只有单双周才展示徽标', () => {
    expect(formatWeekParityBadge('1-16(单)')).toBe('单周')
    expect(formatWeekParityBadge('1,3,5')).toBe('单周')
    expect(formatWeekParityBadge('1-16（双）')).toBe('双周')
    expect(formatWeekParityBadge('2,4,6')).toBe('双周')
    expect(formatWeekParityBadge('1-16')).toBeNull()
    expect(formatWeekParityBadge('1,2,4')).toBeNull()
    expect(formatWeekParityBadge('')).toBeNull()
  })
})

describe('matchesScheduleWeek', () => {
  it('按单双周与 maxWeek 语义判断命中', () => {
    expect(matchesScheduleWeek('1-16(单)', 3)).toBe(true)
    expect(matchesScheduleWeek('1-16(单)', 4)).toBe(false)
    expect(matchesScheduleWeek('2-14（双）', 2)).toBe(true)
    expect(matchesScheduleWeek('2-14（双）', 3)).toBe(false)
    expect(matchesScheduleWeek('', 5)).toBe(true)
    expect(matchesScheduleWeek('', 0)).toBe(false)
    expect(matchesScheduleWeek('', 2, 3)).toBe(true)
    expect(matchesScheduleWeek('', 5, 3)).toBe(false)
    expect(matchesScheduleWeek('1-3', 4)).toBe(false)
  })
})

describe('validateScheduleAdjustment', () => {
  it('接受合法放假与调休规则并规范化字段', () => {
    expect(
      validateScheduleAdjustment({
        id: ' h1 ',
        date: '2026-10-01',
        kind: 'holiday',
        label: ' 国庆放假 ',
        sourceWeekday: 5
      })
    ).toEqual({
      id: 'h1',
      date: '2026-10-01',
      kind: 'holiday',
      sourceWeekday: null,
      sourceWeek: null,
      label: '国庆放假'
    })

    expect(
      validateScheduleAdjustment({
        id: 's1',
        date: '2026-10-11',
        kind: 'swap',
        sourceWeekday: 5,
        sourceWeek: 6,
        label: '调休补周五课'
      })
    ).toEqual({
      id: 's1',
      date: '2026-10-11',
      kind: 'swap',
      sourceWeekday: 5,
      sourceWeek: 6,
      label: '调休补周五课'
    })
  })

  it('拒绝非法日期、kind、星期、周次与空标签', () => {
    expect(
      validateScheduleAdjustment({ id: 'x', date: '2026-02-30', kind: 'holiday', label: '放假' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({ id: 'x', date: '2026/10/01', kind: 'holiday', label: '放假' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({ id: 'x', date: '2026-10-01', kind: 'exam', label: '放假' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({ id: 'x', date: '2026-10-01', kind: 'swap', label: '补课' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({
        id: 'x',
        date: '2026-10-01',
        kind: 'swap',
        sourceWeekday: 0,
        label: '补课'
      })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({
        id: 'x',
        date: '2026-10-01',
        kind: 'swap',
        sourceWeekday: 8,
        label: '补课'
      })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({ id: 'x', date: '2026-10-01', kind: 'holiday', label: '   ' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({ id: '  ', date: '2026-10-01', kind: 'holiday', label: '放假' })
    ).toBeNull()
    expect(
      validateScheduleAdjustment({
        id: 'x',
        date: '2026-10-01',
        kind: 'swap',
        sourceWeekday: 5,
        sourceWeek: 0,
        label: '补课'
      })
    ).toBeNull()
  })

  it('拒绝非对象输入而不是抛异常', () => {
    expect(validateScheduleAdjustment(null)).toBeNull()
    expect(validateScheduleAdjustment(undefined)).toBeNull()
    expect(validateScheduleAdjustment('2026-10-01')).toBeNull()
    expect(validateScheduleAdjustment(42)).toBeNull()
    expect(validateScheduleAdjustment([])).toBeNull()
  })

  it('label 截断到 80 字符', () => {
    const result = validateScheduleAdjustment({
      id: 'x',
      date: '2026-10-01',
      kind: 'holiday',
      label: '假'.repeat(100)
    })
    expect(result?.label).toBe('假'.repeat(80))
  })
})

describe('findAdjustmentForDate', () => {
  const adjustments: ScheduleAdjustment[] = [
    { id: 'h1', date: '2026-10-01', kind: 'holiday', label: '国庆放假' },
    { id: 's1', date: '2026-10-11', kind: 'swap', sourceWeekday: 5, label: '补周五课' }
  ]

  it('按日期命中并容忍首尾空白', () => {
    expect(findAdjustmentForDate(adjustments, '2026-10-01')?.id).toBe('h1')
    expect(findAdjustmentForDate(adjustments, ' 2026-10-11 ')?.id).toBe('s1')
    expect(findAdjustmentForDate(adjustments, '2026-10-12')).toBeNull()
  })

  it('缺失规则时返回 null', () => {
    expect(findAdjustmentForDate(undefined, '2026-10-01')).toBeNull()
    expect(findAdjustmentForDate([], '2026-10-01')).toBeNull()
  })
})

describe('resolveAdjustedDateSpec', () => {
  const adjustments: ScheduleAdjustment[] = [
    { id: 'h1', date: '2026-10-01', kind: 'holiday', label: '国庆放假' },
    { id: 's1', date: '2026-10-11', kind: 'swap', sourceWeekday: 5, label: '补周五课' }
  ]

  it('无规则时保持默认星期与周次', () => {
    expect(resolveAdjustedDateSpec('2026-10-02', 4, 5, adjustments)).toEqual({
      suppressed: false,
      effectiveWeekday: 4,
      effectiveWeek: 5,
      adjustment: null
    })
    expect(resolveAdjustedDateSpec('2026-10-02', 4, 5, undefined)).toEqual({
      suppressed: false,
      effectiveWeekday: 4,
      effectiveWeek: 5,
      adjustment: null
    })
  })

  it('放假当天停课但保留展示用的星期与周次', () => {
    const spec = resolveAdjustedDateSpec('2026-10-01', 4, 5, adjustments)
    expect(spec.suppressed).toBe(true)
    expect(spec.effectiveWeekday).toBe(4)
    expect(spec.effectiveWeek).toBe(5)
    expect(spec.adjustment?.id).toBe('h1')
  })

  it('调休把当天重定向到源星期，并沿用当天周次', () => {
    const spec = resolveAdjustedDateSpec('2026-10-11', 7, 6, adjustments)
    expect(spec.suppressed).toBe(false)
    expect(spec.effectiveWeekday).toBe(5)
    expect(spec.effectiveWeek).toBe(6)
    expect(spec.adjustment?.id).toBe('s1')
  })

  it('调休可用 sourceWeek 显式覆盖周次', () => {
    const spec = resolveAdjustedDateSpec('2026-10-11', 7, 6, [
      {
        id: 's2',
        date: '2026-10-11',
        kind: 'swap',
        sourceWeekday: 3,
        sourceWeek: 2,
        label: '补周三课'
      }
    ])
    expect(spec.effectiveWeekday).toBe(3)
    expect(spec.effectiveWeek).toBe(2)
  })
})

function session(overrides: Partial<CourseSession> = {}): CourseSession {
  return {
    id: 'session-1',
    weekday: 1,
    startTime: '08:00',
    endTime: '09:40',
    location: '教学楼 A101',
    weeks: '1-16',
    ...overrides
  }
}

function course(overrides: Partial<Course> & Pick<Course, 'id' | 'name'>): Course {
  return {
    externalId: '100:200',
    code: 'CS101',
    teacher: '张老师',
    semester: '2026 秋',
    category: '专业课',
    color: '#123456',
    favorite: false,
    schedule: [session()],
    semesterStart: '2026-09-07',
    maxWeek: 20,
    source: 'chaoxing',
    sourceUrl: 'https://mooc1.chaoxing.com/course',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides
  }
}

const FIXED_NOW = new Date('2026-01-02T03:04:05.000Z')

function unfold(content: string): string {
  return content.replace(/\r\n[ \t]/g, '')
}

describe('ICS 导出：单双周与放假/调休', () => {
  it('单双周只导出对应周次', () => {
    const oddCourse = course({
      id: 'course-odd',
      name: '单周课程',
      externalId: '5:5',
      schedule: [session({ id: 'odd', weekday: 1, weeks: '1-4(单)' })]
    })
    const evenCourse = course({
      id: 'course-even',
      name: '双周课程',
      externalId: '6:6',
      schedule: [
        session({
          id: 'even',
          weekday: 2,
          weeks: '2-4（双）',
          startTime: '10:00',
          endTime: '11:40'
        })
      ]
    })

    const result = exportCoursesScheduleToIcs([oddCourse, evenCourse], { now: FIXED_NOW })
    expect(result.eventCount).toBe(4)
    expect(result.courseCount).toBe(2)
    expect(result.skippedCourses).toEqual([])

    const content = unfold(result.content)
    // 第 1/3 周周一 08:00（北京时间）
    expect(content).toContain('DTSTART:20260907T000000Z')
    expect(content).toContain('DTSTART:20260921T000000Z')
    expect(content).not.toContain('DTSTART:20260914T000000Z')
    // 第 2/4 周周二 10:00
    expect(content).toContain('DTSTART:20260915T020000Z')
    expect(content).toContain('DTSTART:20260929T020000Z')
    expect(content).not.toContain('DTSTART:20260908T020000Z')
    expect(content).not.toContain('DTSTART:20260922T020000Z')
  })

  it('放假规则跳过当天的全部课程', () => {
    const holidayCourse = course({
      id: 'course-holiday',
      name: '放假课程',
      externalId: '7:7',
      schedule: [session({ weekday: 1, weeks: '1-3' })]
    })
    const adjustments: ScheduleAdjustment[] = [
      { id: 'h1', date: '2026-09-14', kind: 'holiday', label: '中秋放假' }
    ]

    const result = exportCoursesScheduleToIcs([holidayCourse], {
      now: FIXED_NOW,
      adjustments
    })
    expect(result.eventCount).toBe(2)
    const content = unfold(result.content)
    expect(content).toContain('DTSTART:20260907T000000Z')
    expect(content).toContain('DTSTART:20260921T000000Z')
    expect(content).not.toContain('DTSTART:20260914T000000Z')
    expect(content).not.toContain('中秋放假')
  })

  it('调休把源星期的课搬到调整日，并停掉当天原生日课', () => {
    const fridayCourse = course({
      id: 'course-fri',
      name: '周五课程',
      externalId: '3:3',
      schedule: [
        session({ id: 'fri', weekday: 5, weeks: '1-4', startTime: '14:00', endTime: '15:40' })
      ]
    })
    const saturdayCourse = course({
      id: 'course-sat',
      name: '周六课程',
      externalId: '4:4',
      schedule: [
        session({ id: 'sat', weekday: 6, weeks: '1-4', startTime: '09:00', endTime: '10:40' })
      ]
    })
    const adjustments: ScheduleAdjustment[] = [
      { id: 'swap-1', date: '2026-09-19', kind: 'swap', sourceWeekday: 5, label: '补周五课' }
    ]

    const result = exportCoursesScheduleToIcs([fridayCourse, saturdayCourse], {
      now: FIXED_NOW,
      adjustments
    })
    // 周五原生日课 4 次 + 周六原生日课 3 次（09-19 被替换）+ 调休课 1 次
    expect(result.eventCount).toBe(8)
    expect(result.courseCount).toBe(2)

    const content = unfold(result.content)
    expect(content).toContain('DTSTART:20260919T060000Z')
    expect(content).toMatch(
      /^UID:studynext-[A-Za-z0-9_.-]+\.swap-20260919-w2-d5-1400-1540\.[A-Za-z0-9_-]*@studynext\.local$/m
    )
    expect(content).toContain(
      'DESCRIPTION:[调休：补周五课]\\n教师：张老师\\n第2周 · 周五 14:00-15:40'
    )
    // 周六 09:00 的原生日课被调休替换
    expect(content).not.toContain('DTSTART:20260919T010000Z')
  })

  it('调休可用 sourceWeek 覆盖教学周', () => {
    const twoWeekCourse = course({
      id: 'course-two-weeks',
      name: '两周课程',
      externalId: '8:8',
      schedule: [
        session({ id: 'fri2', weekday: 5, weeks: '1-2', startTime: '14:00', endTime: '15:40' })
      ]
    })

    const skipped = exportCoursesScheduleToIcs([twoWeekCourse], {
      now: FIXED_NOW,
      adjustments: [
        {
          id: 'swap-a',
          date: '2026-09-19',
          kind: 'swap',
          sourceWeekday: 5,
          sourceWeek: 3,
          label: '补课'
        }
      ]
    })
    expect(skipped.eventCount).toBe(2)

    const used = exportCoursesScheduleToIcs([twoWeekCourse], {
      now: FIXED_NOW,
      adjustments: [
        {
          id: 'swap-b',
          date: '2026-09-19',
          kind: 'swap',
          sourceWeekday: 5,
          sourceWeek: 1,
          label: '补课'
        }
      ]
    })
    expect(used.eventCount).toBe(3)
    expect(unfold(used.content)).toMatch(
      /^UID:studynext-[A-Za-z0-9_.-]+\.swap-20260919-w1-d5-1400-1540\.[A-Za-z0-9_-]*@studynext\.local$/m
    )
  })

  it('缺少 sourceWeekday 的调休规则不会吞掉原生日课', () => {
    const saturdayCourse = course({
      id: 'course-sat-2',
      name: '周六课程',
      externalId: '9:9',
      schedule: [
        session({ id: 'sat2', weekday: 6, weeks: '1-2', startTime: '09:00', endTime: '10:40' })
      ]
    })
    const adjustments: ScheduleAdjustment[] = [
      { id: 'bad-swap', date: '2026-09-12', kind: 'swap', label: '坏规则' }
    ]

    const result = exportCoursesScheduleToIcs([saturdayCourse], {
      now: FIXED_NOW,
      adjustments
    })
    expect(result.eventCount).toBe(2)
    expect(unfold(result.content)).toContain('DTSTART:20260912T010000Z')
  })

  it('空 adjustments 与省略时输出完全一致', () => {
    const courses = [course({ id: 'course-stable', name: '稳定课程' })]
    const withoutAdjustments = exportCoursesScheduleToIcs(courses, { now: FIXED_NOW })
    const withEmptyAdjustments = exportCoursesScheduleToIcs(courses, {
      now: FIXED_NOW,
      adjustments: []
    })
    expect(withEmptyAdjustments.content).toBe(withoutAdjustments.content)
  })

  it('同日多条规则统一以最后一条生效，历史学期不因 sourceWeek 被导出到今年补课日', () => {
    const sameDay: ScheduleAdjustment[] = [
      { id: 'r1', date: '2026-10-01', kind: 'holiday', label: '先放假' },
      { id: 'r2', date: '2026-10-01', kind: 'swap', sourceWeekday: 5, label: '后改为补周五课' }
    ]
    expect(findAdjustmentForDate(sameDay, '2026-10-01')?.id).toBe('r2')

    const lastYearCourse = course({
      id: 'course-2025',
      name: '2025历史课程',
      externalId: '2025:1',
      semesterStart: '2025-09-01',
      maxWeek: 16,
      schedule: [
        session({ id: 'old-fri', weekday: 5, weeks: '1-16', startTime: '08:00', endTime: '09:40' })
      ]
    })
    const exported = exportCoursesScheduleToIcs([lastYearCourse], {
      now: FIXED_NOW,
      adjustments: [
        {
          id: 'swap-2026',
          date: '2026-10-10',
          kind: 'swap',
          sourceWeekday: 5,
          sourceWeek: 5,
          label: '2026年补周五课'
        }
      ]
    })
    expect(unfold(exported.content)).not.toContain('20261010')
  })
})
