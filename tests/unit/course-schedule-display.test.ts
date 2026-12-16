import { describe, expect, it } from 'vitest'
import type { CourseSession } from '../../src/shared/types'
import {
  buildCourseHeroDial,
  COURSE_COVER_PATTERNS,
  deduplicateCourseSchedule,
  pickCourseCoverPattern
} from '../../src/renderer/src/lib/course-schedule-display'

function session(overrides: Partial<CourseSession> = {}): CourseSession {
  return {
    id: 'session-a',
    weekday: 3,
    startTime: '10:20',
    endTime: '12:00',
    location: '2-305',
    weeks: '1-16周',
    ...overrides
  }
}

describe('deduplicateCourseSchedule', () => {
  it('把平台重复下发的同一时段同一地点排课合并为一条', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'dup-1' }),
      session({ id: 'dup-2', location: ' 2-305 ' })
    ])
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      weekday: 3,
      startTime: '10:20',
      endTime: '12:00',
      location: '2-305',
      weeksLabel: '1–16周',
      sessionCount: 2
    })
  })

  it('地点不同时不合并', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'a', location: '2-305' }),
      session({ id: 'b', location: '2-306' })
    ])
    expect(result).toHaveLength(2)
    expect(result.map((item) => item.location)).toEqual(['2-305', '2-306'])
  })

  it('时段不同不合并', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'a', startTime: '10:20', endTime: '12:00' }),
      session({ id: 'b', startTime: '14:00', endTime: '15:40' })
    ])
    expect(result).toHaveLength(2)
    expect(result.map((item) => item.startTime)).toEqual(['10:20', '14:00'])
  })

  it('星期不同不合并，并按星期与开始时间排序', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'fri', weekday: 5 }),
      session({ id: 'mon-late', weekday: 1, startTime: '14:00' }),
      session({ id: 'mon-early', weekday: 1, startTime: '08:00' })
    ])
    expect(result.map((item) => item.weekday)).toEqual([1, 1, 5])
    expect(result.map((item) => item.startTime)).toEqual(['08:00', '14:00', '10:20'])
  })

  it('不同周次但单双周语义不冲突时合并出周次摘要', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'a', weeks: '1-8周' }),
      session({ id: 'b', weeks: '9-16周' })
    ])
    expect(result).toHaveLength(1)
    expect(result[0]?.weeksLabel).toBe('1–16周')
  })

  it('单双周语义冲突时保持分离', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'odd', weeks: '单周 1-15周' }),
      session({ id: 'even', weeks: '双周 2-16周' })
    ])
    expect(result).toHaveLength(2)
    expect(result.map((item) => item.weeksLabel)).toEqual(['单周 · 1–15周', '双周 · 2–16周'])
  })

  it('无法解析周次时不伪造周次摘要', () => {
    const result = deduplicateCourseSchedule([session({ weeks: '   ' })])
    expect(result).toHaveLength(1)
    expect(result[0]?.weeksLabel).toBe('')
  })

  it('空输入返回空数组', () => {
    expect(deduplicateCourseSchedule([])).toEqual([])
    expect(deduplicateCourseSchedule(null)).toEqual([])
    expect(deduplicateCourseSchedule(undefined)).toEqual([])
  })

  it('分组键稳定且唯一', () => {
    const result = deduplicateCourseSchedule([
      session({ id: 'a' }),
      session({ id: 'b', location: '2-306' })
    ])
    expect(new Set(result.map((item) => item.key)).size).toBe(result.length)
  })
})

describe('pickCourseCoverPattern', () => {
  it('同一 courseId 跨调用稳定不变', () => {
    const first = pickCourseCoverPattern('course-unipus-english-1')
    for (let index = 0; index < 20; index += 1) {
      expect(pickCourseCoverPattern('course-unipus-english-1')).toBe(first)
    }
  })

  it('始终返回四种底纹之一', () => {
    const ids = Array.from({ length: 64 }, (_, index) => `course-${index}`)
    for (const id of ids) {
      expect(COURSE_COVER_PATTERNS).toContain(pickCourseCoverPattern(id))
    }
  })

  it('不同课程能覆盖全部四种底纹', () => {
    const seen = new Set(ids(200).map((id) => pickCourseCoverPattern(id)))
    expect(seen.size).toBe(COURSE_COVER_PATTERNS.length)
  })

  it('空 id 也有确定的回落值', () => {
    expect(COURSE_COVER_PATTERNS).toContain(pickCourseCoverPattern(''))
  })
})

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `course-${index}`)
}

describe('buildCourseHeroDial', () => {
  it('有真实进度时展示学习进度环', () => {
    expect(buildCourseHeroDial({ progress: { percent: 37, done: 95, total: 257 } })).toEqual({
      tone: 'progress',
      display: '37%',
      label: '学习进度',
      sub: '95/257 任务点',
      ringRatio: 0.37
    })
  })

  it('进度为 null 时不伪造 0% 或 100%，回落到作业完成度', () => {
    const dial = buildCourseHeroDial({
      progress: { percent: null, done: 0, total: 0 },
      totalTasks: 8,
      completedTasks: 3,
      pendingTasks: 5
    })
    expect(dial).toEqual({
      tone: 'tasks',
      display: '3/8',
      label: '5 项待交',
      sub: null,
      ringRatio: 0.375
    })
  })

  it('作业全部交齐时诚实标记为作业已清', () => {
    const dial = buildCourseHeroDial({ totalTasks: 4, completedTasks: 4, pendingTasks: 0 })
    expect(dial.label).toBe('作业已清')
    expect(dial.display).toBe('4/4')
    expect(dial.ringRatio).toBe(1)
  })

  it('无作业但有课件资料时展示资料体量，且不虚构环比例', () => {
    expect(buildCourseHeroDial({ materialCount: 100, activityCount: 32 })).toEqual({
      tone: 'materials',
      display: '100',
      label: '份课件资料',
      sub: '32 次课堂活动',
      ringRatio: null
    })
  })

  it('只有课件资料时给出随时查阅提示', () => {
    const dial = buildCourseHeroDial({ materialCount: 12 })
    expect(dial.sub).toBe('随时查阅')
    expect(dial.ringRatio).toBeNull()
  })

  it('只有课堂活动时展示活动脉搏', () => {
    expect(buildCourseHeroDial({ activityCount: 1 })).toEqual({
      tone: 'activities',
      display: '1',
      label: '次课堂活动',
      sub: null,
      ringRatio: null
    })
  })

  it('完全没有数据时展示等待同步而不是 0%', () => {
    expect(buildCourseHeroDial({})).toEqual({
      tone: 'idle',
      display: '—',
      label: '等待同步',
      sub: null,
      ringRatio: null
    })
  })

  it('进度 0% 是真实读数而非缺失值', () => {
    const dial = buildCourseHeroDial({ progress: { percent: 0, done: 0, total: 12 } })
    expect(dial.tone).toBe('progress')
    expect(dial.display).toBe('0%')
    expect(dial.ringRatio).toBe(0)
  })

  it('环比例被夹紧到 0–1', () => {
    const dial = buildCourseHeroDial({ totalTasks: 2, completedTasks: 9 })
    expect(dial.ringRatio).toBe(1)
  })

  it('存在待审核任务且无待交时不误报作业已清', () => {
    const dial = buildCourseHeroDial({
      totalTasks: 5,
      completedTasks: 3,
      pendingTasks: 0,
      reviewingTasks: 2
    })
    expect(dial).toEqual({
      tone: 'tasks',
      display: '3/5',
      label: '暂无待交',
      sub: '2 项待审核',
      ringRatio: 0.6
    })
  })

  it('全部任务已归档且未完成时不绘制 100% 完成环', () => {
    const dial = buildCourseHeroDial({
      totalTasks: 3,
      completedTasks: 0,
      pendingTasks: 0,
      archivedTasks: 3,
      reviewingTasks: 0
    })
    expect(dial).toEqual({
      tone: 'tasks',
      display: '0/3',
      label: '3 项已归档',
      sub: '无待交作业',
      ringRatio: null
    })
  })

  it('部分完成且有归档任务时说明归档数量', () => {
    const dial = buildCourseHeroDial({
      totalTasks: 5,
      completedTasks: 2,
      pendingTasks: 0,
      archivedTasks: 3,
      reviewingTasks: 0
    })
    expect(dial).toEqual({
      tone: 'tasks',
      display: '2/5',
      label: '暂无待交',
      sub: '3 项已归档',
      ringRatio: 0.4
    })
  })
})
