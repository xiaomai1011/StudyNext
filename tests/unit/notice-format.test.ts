import { describe, expect, it } from 'vitest'
import type { AppNotice, Course } from '@shared/types'
import {
  findMatchingCoursesByName,
  groupNoticesByDate,
  parseNoticeContent,
  resolveScopedMarkReadPlan
} from '@shared/notice-format'

function makeNotice(overrides: Partial<AppNotice> = {}): AppNotice {
  return {
    id: 'notice-1',
    title: '通知标题',
    body: '通知正文',
    category: 'course',
    publishedAt: new Date(2026, 10, 25, 9, 0, 0).toISOString(),
    isDemo: false,
    source: 'chaoxing',
    sender: null,
    courseName: null,
    read: false,
    url: null,
    ...overrides
  }
}

function makeCourse(overrides: Partial<Course> = {}): Course {
  return {
    id: 'course-1',
    externalId: null,
    name: '数据结构',
    code: 'CS201',
    teacher: '张老师',
    semester: '2026秋',
    category: '专业必修',
    color: '#2563eb',
    favorite: false,
    className: '计科2301班',
    schedule: [],
    source: 'manual',
    sourceUrl: null,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-11-20T00:00:00.000Z',
    ...overrides
  }
}

describe('parseNoticeContent', () => {
  it('解析结构化考试通知并保留自由说明文本', () => {
    const body = [
      '课程名称：高等数学',
      '考试名称：2026 秋季期中考试',
      '开始时间：2026-11-27 14:00',
      '结束时间：2026-11-27 16:00',
      '考试时间：2026-11-27 14:00-16:00',
      '考试时长：120分钟',
      '考试形式：线上考试',
      '考试过程中如果出现页面卡死，请刷新页面后重新进入。'
    ].join('\r\n')

    const parsed = parseNoticeContent({
      title: '考试通知',
      body,
      category: 'course',
      courseName: '高等数学'
    })

    expect(parsed.kind).toBe('exam')
    expect(parsed.kindLabel).toBe('考试')
    expect(parsed.hasStructuredFields).toBe(true)
    expect(parsed.fields).toEqual([
      { label: '课程名称', value: '高等数学' },
      { label: '考试名称', value: '2026 秋季期中考试' },
      { label: '开始时间', value: '2026-11-27 14:00' },
      { label: '结束时间', value: '2026-11-27 16:00' },
      { label: '考试时间', value: '2026-11-27 14:00-16:00' },
      { label: '考试时长', value: '120分钟' },
      { label: '考试形式', value: '线上考试' }
    ])
    expect(parsed.detailBody).toBe('考试过程中如果出现页面卡死，请刷新页面后重新进入。')
    expect(parsed.summaryLine).toBe('2026-11-27 14:00-16:00 · 线上考试')
    expect(parsed.cleanTitle).toBe('考试通知')
  })

  it('无考试时间字段时用开始–结束与考试形式拼摘要', () => {
    const parsed = parseNoticeContent({
      title: '期末考试安排',
      body: '课程名称：高等数学 考试名称：期中考试 开始时间：2026-11-27 14:00 结束时间：2026-11-27 16:00 考试形式：线下闭卷',
      category: 'course',
      courseName: '高等数学'
    })

    expect(parsed.kind).toBe('exam')
    expect(parsed.fields).toHaveLength(5)
    expect(parsed.summaryLine).toBe('2026-11-27 14:00–2026-11-27 16:00 · 线下闭卷')
    expect(parsed.detailBody).toBe('')
  })

  it('解析结构化作业通知、清理重复前缀并优先展示截止时间', () => {
    const parsed = parseNoticeContent({
      title: '作业:《数据结构》实验三',
      body: '课程名称：数据结构\r作业名称：实验三\r截止时间：2026-11-30 23:59\r请按时提交。',
      category: 'course',
      courseName: '数据结构'
    })

    expect(parsed.kind).toBe('homework')
    expect(parsed.kindLabel).toBe('作业')
    expect(parsed.cleanTitle).toBe('实验三')
    expect(parsed.fields.map((field) => field.label)).toEqual(['课程名称', '作业名称', '截止时间'])
    expect(parsed.detailBody).toBe('请按时提交。')
    expect(parsed.summaryLine).toBe('2026-11-30 23:59')
  })

  it('拆分同行内联字段与尾随自由文本', () => {
    const parsed = parseNoticeContent({
      title: '作业提醒',
      body: '课程名称: 计算机科学与技术专业导论 作业名称: 作业3 你的作业还有24个小时就要结束，请尽快作答',
      category: 'course',
      courseName: '计算机科学与技术专业导论'
    })

    expect(parsed.kind).toBe('homework')
    expect(parsed.fields).toEqual([
      { label: '课程名称', value: '计算机科学与技术专业导论' },
      { label: '作业名称', value: '作业3' }
    ])
    expect(parsed.detailBody).toBe('你的作业还有24个小时就要结束，请尽快作答')
    expect(parsed.summaryLine).toBe('你的作业还有24个小时就要结束，请尽快作答')
  })

  it('标题仅剩重复前缀时回退原始标题且不丢课程信息', () => {
    const parsed = parseNoticeContent({
      title: '作业:《数据结构》',
      body: '请查看课程页',
      category: 'course',
      courseName: '数据结构'
    })

    expect(parsed.cleanTitle).toBe('作业:《数据结构》')
    expect(parsed.kind).toBe('homework')
    expect(parsed.summaryLine).toBe('请查看课程页')
  })

  it('无结构化字段的公告保留原始正文并规范换行', () => {
    const parsed = parseNoticeContent({
      title: '关于调整上课时间的通知',
      body: '第一行\r\n第二行',
      category: 'notice',
      courseName: null
    })

    expect(parsed.kind).toBe('announcement')
    expect(parsed.kindLabel).toBe('公告')
    expect(parsed.fields).toEqual([])
    expect(parsed.hasStructuredFields).toBe(false)
    expect(parsed.detailBody).toBe('第一行\n第二行')
    expect(parsed.summaryLine).toBe('第一行 第二行')
    expect(parsed.cleanTitle).toBe('关于调整上课时间的通知')
  })

  it('标题以作业冒号开头时归为作业类型', () => {
    const parsed = parseNoticeContent({
      title: '作业：实验四',
      body: '请于周五前提交',
      category: 'course',
      courseName: null
    })

    expect(parsed.kind).toBe('homework')
    expect(parsed.cleanTitle).toBe('实验四')
  })
})

describe('groupNoticesByDate', () => {
  it('按本地自然日分入今天、昨天、本周与更早并保持组内顺序', () => {
    const now = new Date(2026, 10, 25, 12, 0, 0)
    const todayA = makeNotice({
      id: 'today-a',
      publishedAt: new Date(2026, 10, 25, 9, 0, 0).toISOString()
    })
    const todayB = makeNotice({
      id: 'today-b',
      publishedAt: new Date(2026, 10, 25, 8, 0, 0).toISOString()
    })
    const yesterday = makeNotice({
      id: 'yesterday',
      publishedAt: new Date(2026, 10, 24, 20, 0, 0).toISOString()
    })
    const thisWeek = makeNotice({
      id: 'this-week',
      publishedAt: new Date(2026, 10, 20, 8, 0, 0).toISOString()
    })
    const boundaryWeek = makeNotice({
      id: 'boundary-week',
      publishedAt: new Date(2026, 10, 19, 8, 0, 0).toISOString()
    })
    const earlier = makeNotice({
      id: 'earlier',
      publishedAt: new Date(2026, 10, 18, 8, 0, 0).toISOString()
    })
    const invalid = makeNotice({ id: 'invalid', publishedAt: 'not-a-date' })

    const groups = groupNoticesByDate(
      [todayA, yesterday, thisWeek, earlier, todayB, boundaryWeek, invalid],
      now
    )

    expect(groups.map((group) => group.bucket)).toEqual([
      'today',
      'yesterday',
      'this_week',
      'earlier'
    ])
    expect(groups.map((group) => group.label)).toEqual(['今天', '昨天', '本周', '更早'])
    expect(groups[0]?.items.map((item) => item.id)).toEqual(['today-a', 'today-b'])
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['yesterday'])
    expect(groups[2]?.items.map((item) => item.id)).toEqual(['this-week', 'boundary-week'])
    expect(groups[3]?.items.map((item) => item.id)).toEqual(['earlier', 'invalid'])
  })

  it('跨年日期正确归组且忽略空组', () => {
    const now = new Date(2027, 0, 1, 10, 0, 0)
    const yesterday = makeNotice({
      id: 'dec-31',
      publishedAt: new Date(2026, 11, 31, 23, 0, 0).toISOString()
    })
    const thisWeek = makeNotice({
      id: 'dec-27',
      publishedAt: new Date(2026, 11, 27, 8, 0, 0).toISOString()
    })
    const earlier = makeNotice({
      id: 'dec-25',
      publishedAt: new Date(2026, 11, 25, 8, 0, 0).toISOString()
    })

    const groups = groupNoticesByDate([yesterday, thisWeek, earlier], now)
    expect(groups.map((group) => group.bucket)).toEqual(['yesterday', 'this_week', 'earlier'])
    expect(groups[0]?.items[0]?.id).toBe('dec-31')
    expect(groups[1]?.items[0]?.id).toBe('dec-27')
    expect(groups[2]?.items[0]?.id).toBe('dec-25')
  })
})

describe('resolveScopedMarkReadPlan', () => {
  const unreadA = makeNotice({ id: 'unread-a', read: false })
  const unreadB = makeNotice({ id: 'unread-b', read: false })
  const unreadC = makeNotice({ id: 'unread-c', read: false })
  const readOne = makeNotice({ id: 'read-1', read: true })
  const unknownRead = makeNotice({ id: 'null-read', read: null })

  it('未筛选时计划作用于全部未读', () => {
    const plan = resolveScopedMarkReadPlan(
      [unreadA, readOne, unreadB],
      [unreadA, readOne, unreadB],
      false
    )
    expect(plan).toEqual({
      visible: true,
      disabled: false,
      scoped: false,
      ids: undefined,
      targetCount: 2,
      label: '全部标为已读'
    })
  })

  it('未筛选且只读时禁用按钮，无未读时隐藏', () => {
    expect(resolveScopedMarkReadPlan([unreadA], [unreadA], false, true).disabled).toBe(true)
    const hidden = resolveScopedMarkReadPlan([readOne, unknownRead], [readOne, unknownRead], false)
    expect(hidden.visible).toBe(false)
    expect(hidden.scoped).toBe(false)
    expect(hidden.ids).toBeUndefined()
    expect(hidden.targetCount).toBe(0)
  })

  it('有筛选时只统计可见未读，绝不回落为 undefined 清空全局未读', () => {
    const plan = resolveScopedMarkReadPlan([unreadA, unreadB, unreadC], [unreadB, readOne], true)
    expect(plan).toEqual({
      visible: true,
      disabled: false,
      scoped: true,
      ids: ['unread-b'],
      targetCount: 1,
      label: '当前结果已读 (1)'
    })
    expect(plan.ids).toBeDefined()
  })

  it('有筛选但当前结果无未读时返回明确空计划', () => {
    const plan = resolveScopedMarkReadPlan([unreadA, unreadB], [readOne, unknownRead], true)
    expect(plan).toEqual({
      visible: false,
      disabled: true,
      scoped: true,
      ids: [],
      targetCount: 0,
      label: '当前结果无未读'
    })
  })

  it('有筛选且只读时禁用可见未读计划', () => {
    const plan = resolveScopedMarkReadPlan([unreadA, unreadB], [unreadA], true, true)
    expect(plan.disabled).toBe(true)
    expect(plan.ids).toEqual(['unread-a'])
  })
})

describe('findMatchingCoursesByName', () => {
  const courses = [
    makeCourse({ id: 'c1', name: '数据结构' }),
    makeCourse({ id: 'c2', name: ' 数据结构 ' }),
    makeCourse({ id: 'c3', name: '高等数学' })
  ]

  it('返回全部同名课程以支持重名教学班人工选择', () => {
    expect(findMatchingCoursesByName(courses, '数据结构').map((course) => course.id)).toEqual([
      'c1',
      'c2'
    ])
    expect(findMatchingCoursesByName(courses, ' 高等数学 ').map((course) => course.id)).toEqual([
      'c3'
    ])
  })

  it('空名称、空白名称或无匹配时返回空数组', () => {
    expect(findMatchingCoursesByName(courses, null)).toEqual([])
    expect(findMatchingCoursesByName(courses, undefined)).toEqual([])
    expect(findMatchingCoursesByName(courses, '   ')).toEqual([])
    expect(findMatchingCoursesByName(courses, '线性代数')).toEqual([])
  })
})
