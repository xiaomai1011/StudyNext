import { describe, expect, it } from 'vitest'
import type { Course, CourseSession } from '../../src/shared/types'
import { exportCoursesScheduleToIcs, sanitizeIcsFilename } from '../../src/shared/ics-export'
import { scheduleIcsExportSchema } from '../../src/shared/validation'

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

function events(content: string): string[] {
  const blocks = unfold(content).split('BEGIN:VEVENT').slice(1)
  return blocks.map((block) => `BEGIN:VEVENT${block.split('END:VEVENT')[0] ?? ''}`)
}

function physicalLines(content: string): string[] {
  return content.split('\r\n').filter((line) => line.length > 0)
}

function propertyValue(content: string, name: string): string | null {
  const match = new RegExp(`^${name}:(.*)$`, 'm').exec(unfold(content))
  return match?.[1] ?? null
}

describe('ICS 课程表导出', () => {
  it('只导出选中学期，缺省、null 或 all 仍导出全部学期', () => {
    const courses = [
      course({ id: 'autumn', name: '秋季课', semester: ' 2026 秋 ' }),
      course({ id: 'spring', name: '春季课', semester: '2027 春' }),
      course({ id: 'unknown', name: '无开学日', semester: '2027 春', semesterStart: null })
    ]
    const selected = exportCoursesScheduleToIcs(courses, { semester: '2026 秋', now: FIXED_NOW })
    expect(selected.courseCount).toBe(1)
    expect(selected.eventCount).toBe(16)
    expect(selected.content).toContain('SUMMARY:秋季课')
    expect(selected.content).not.toContain('SUMMARY:春季课')
    expect(selected.skippedCourses).toEqual([])
    expect(
      exportCoursesScheduleToIcs(courses, { semester: '2026 秋', courseId: 'spring' }).eventCount
    ).toBe(0)

    const all = exportCoursesScheduleToIcs(courses, { now: FIXED_NOW })
    expect(all.eventCount).toBe(32)
    expect(exportCoursesScheduleToIcs(courses, { semester: null, now: FIXED_NOW })).toEqual(all)
    expect(exportCoursesScheduleToIcs(courses, { semester: 'all', now: FIXED_NOW })).toEqual(all)
  })

  it('IPC 校验接受学期、全部学期和缺省值，拒绝空值及非字符串', () => {
    expect(scheduleIcsExportSchema.parse({ semester: ' 2026 秋 ' })).toEqual({
      semester: '2026 秋'
    })
    expect(scheduleIcsExportSchema.parse({ semester: null })).toEqual({ semester: null })
    expect(scheduleIcsExportSchema.parse({ semester: 'all' })).toEqual({ semester: 'all' })
    expect(scheduleIcsExportSchema.parse(undefined)).toBeUndefined()
    expect(scheduleIcsExportSchema.safeParse({ semester: ' ' }).success).toBe(false)
    expect(scheduleIcsExportSchema.safeParse({ semester: 2026 }).success).toBe(false)
  })

  it('按学期开始日期展开周次并换算为 UTC 时间', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'course-a',
          name: '数据结构',
          externalId: '100:200',
          schedule: [
            session({
              weekday: 3,
              weeks: '1-2,4',
              startTime: '08:00',
              endTime: '09:40',
              location: '教学楼 A101'
            })
          ]
        })
      ],
      { now: FIXED_NOW, timeZone: 'Asia/Shanghai' }
    )

    expect(result.eventCount).toBe(3)
    expect(result.courseCount).toBe(1)
    expect(result.skippedCourses).toEqual([])
    expect(result.suggestedFilename).toBe('学习通课表.ics')

    const content = unfold(result.content)
    expect(content).toContain('BEGIN:VCALENDAR')
    expect(content).toContain('VERSION:2.0')
    expect(content).toContain('PRODID:-//StudyNext//Course Schedule Export//ZH-CN')
    expect(content).toContain('X-WR-CALNAME:学习通课表')
    // 第 1 周周三 = 2026-09-09，北京时间 08:00 = UTC 00:00
    expect(content).toContain('DTSTART:20260909T000000Z')
    expect(content).toContain('DTEND:20260909T014000Z')
    expect(content).toContain('DTSTART:20260916T000000Z')
    expect(content).toContain('DTSTART:20260930T000000Z')
    expect(content).not.toContain('20260923T000000Z')

    const first = events(result.content)[0] ?? ''
    expect(propertyValue(first, 'UID')).toMatch(
      /^studynext-[A-Za-z0-9_.-]+\.w1-d3-0800-0940\.[A-Za-z0-9_-]+@studynext\.local$/
    )
    expect(first).toContain('SUMMARY:数据结构')
    expect(first).toContain('LOCATION:教学楼 A101')
    expect(first).toContain('DESCRIPTION:教师：张老师\\n第1周 · 周三 08:00-09:40')
    expect(first).toContain('学习通课表 · 由 StudyNext 导出')
    expect(first).toContain('BEGIN:VALARM')
    expect(first).toContain('ACTION:DISPLAY')
    expect(first).toContain('TRIGGER:-PT30M')
  })

  it('输出 CRLF、结尾换行，并对长中文行做 75 字节折行', () => {
    const longName = '计算机科学与技术专业综合实践课程设计（含实验与课程报告）'.repeat(4)
    const result = exportCoursesScheduleToIcs(
      [course({ id: 'course-long', name: longName, teacher: '很长的教师名称'.repeat(6) })],
      { now: FIXED_NOW }
    )

    expect(result.content.endsWith('END:VCALENDAR\r\n')).toBe(true)
    expect(result.content.replace(/\r\n/g, '')).not.toContain('\n')

    const encoder = new TextEncoder()
    const lines = physicalLines(result.content)
    expect(lines.length).toBeGreaterThan(10)
    for (const line of lines) {
      expect(encoder.encode(line).length).toBeLessThanOrEqual(75)
    }
    // 续行必须以单个空格开头；折叠后再展开必须还原完整内容。
    const continuations = lines.filter((line, index) => index > 0 && line.startsWith(' '))
    expect(continuations.length).toBeGreaterThan(0)
    expect(unfold(result.content)).toContain(`SUMMARY:${longName}`)
    expect(unfold(result.content)).toContain(`DESCRIPTION:教师：${'很长的教师名称'.repeat(6)}`)
  })

  it('RFC 5545 转义反斜杠、分号、逗号与换行', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'course-escape',
          name: '算法, 设计; 实验\\A',
          schedule: [session({ location: '教学楼\nA101' })]
        })
      ],
      { now: FIXED_NOW }
    )

    const content = unfold(result.content)
    expect(content).toContain('SUMMARY:算法\\, 设计\\; 实验\\\\A')
    expect(content).toContain('LOCATION:教学楼\\nA101')
  })

  it('缺少或非法 semesterStart 时如实跳过，不伪造日期', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({ id: 'course-ok', name: '有日期课程', schedule: [session({ weeks: '1' })] }),
        course({ id: 'course-missing', name: '缺少日期课程', semesterStart: null }),
        course({ id: 'course-invalid', name: '非法日期课程', semesterStart: '2026-02-30' })
      ],
      { now: FIXED_NOW }
    )

    expect(result.eventCount).toBe(1)
    expect(result.courseCount).toBe(1)
    expect(result.skippedCourses).toEqual(['缺少日期课程', '非法日期课程'])
    expect(unfold(result.content)).not.toContain('缺少日期课程')
    expect(unfold(result.content)).not.toContain('非法日期课程')
    // 仍然是结构完整的日历，而不是半截文本。
    expect(result.content.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true)
    expect(result.content.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })

  it('支持 courseId 过滤，只导出指定课程', () => {
    const courseA = course({ id: 'course-a', name: '课程 A', externalId: '1:1' })
    const courseB = course({
      id: 'course-b',
      name: '课程 B',
      externalId: '2:2',
      schedule: [session({ weekday: 2, weeks: '2' })]
    })

    const onlyB = exportCoursesScheduleToIcs([courseA, courseB], {
      now: FIXED_NOW,
      courseId: courseB.id
    })
    expect(onlyB.eventCount).toBe(1)
    expect(onlyB.courseCount).toBe(1)
    expect(unfold(onlyB.content)).toContain('SUMMARY:课程 B')
    expect(unfold(onlyB.content)).not.toContain('SUMMARY:课程 A')

    const none = exportCoursesScheduleToIcs([courseA, courseB], {
      now: FIXED_NOW,
      courseId: 'missing-course'
    })
    expect(none.eventCount).toBe(0)
    expect(none.courseCount).toBe(0)
    expect(none.skippedCourses).toEqual([])
  })

  it('提醒分钟数支持默认 30、显式自定义与关闭', () => {
    const base = [course({ id: 'course-remind', name: '提醒课程' })]

    const custom = exportCoursesScheduleToIcs(base, { now: FIXED_NOW, reminderMinutes: 10 })
    expect(unfold(custom.content)).toContain('TRIGGER:-PT10M')

    const disabledNull = exportCoursesScheduleToIcs(base, {
      now: FIXED_NOW,
      reminderMinutes: null
    })
    expect(unfold(disabledNull.content)).not.toContain('BEGIN:VALARM')

    const disabledZero = exportCoursesScheduleToIcs(base, { now: FIXED_NOW, reminderMinutes: 0 })
    expect(unfold(disabledZero.content)).not.toContain('BEGIN:VALARM')
  })

  it('解析压缩周次：区间、单周、重复与非法片段', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'course-weeks',
          name: '周次课程',
          schedule: [
            session({
              weekday: 1,
              weeks: '1-2, 4, 2, 0, 61, abc',
              startTime: '10:00',
              endTime: '11:40'
            })
          ]
        })
      ],
      { now: FIXED_NOW }
    )
    expect(result.eventCount).toBe(3)
    const stamps = events(result.content)
      .map((event) => /^DTSTART:(\d{8}T\d{6}Z)$/m.exec(event)?.[1] ?? '')
      .filter((value) => value.length > 0)
    expect(stamps).toEqual(['20260907T020000Z', '20260914T020000Z', '20260928T020000Z'])
  })

  it('空周次按领域语义展开到课程 maxWeek；缺少 maxWeek 时跳过', () => {
    const emptyWeeksCourse = course({
      id: 'course-empty-weeks',
      name: '空周次课程',
      maxWeek: 2,
      schedule: [session({ weeks: '' })]
    })
    const expanded = exportCoursesScheduleToIcs([emptyWeeksCourse], { now: FIXED_NOW })
    expect(expanded.eventCount).toBe(2)
    expect(expanded.courseCount).toBe(1)

    const noMaxWeekCourse = course({
      id: 'course-empty-weeks-2',
      name: '无周次上限课程',
      schedule: [session({ weeks: '' })]
    })
    delete noMaxWeekCourse.maxWeek
    const withoutMaxWeek = exportCoursesScheduleToIcs([noMaxWeekCourse], { now: FIXED_NOW })
    expect(withoutMaxWeek.eventCount).toBe(0)
    expect(withoutMaxWeek.skippedCourses).toEqual(['无周次上限课程'])
  })

  it('非法时间或空课表不会产出事件，并记录跳过课程', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'course-bad-time',
          name: '坏时间课程',
          schedule: [session({ startTime: '8:00', endTime: '25:00' })]
        }),
        course({
          id: 'course-reversed',
          name: '结束早于开始课程',
          schedule: [session({ startTime: '10:00', endTime: '09:00' })]
        }),
        course({ id: 'course-empty', name: '空课表课程', schedule: [] })
      ],
      { now: FIXED_NOW }
    )

    expect(result.eventCount).toBe(0)
    expect(result.courseCount).toBe(0)
    expect(result.skippedCourses).toEqual(['坏时间课程', '结束早于开始课程', '空课表课程'])
    expect(result.content).not.toContain('BEGIN:VEVENT')
  })

  it('使用固定 now 生成稳定 DTSTAMP，重复调用结果完全一致', () => {
    const courses = [course({ id: 'course-stable', name: '稳定课程' })]
    const first = exportCoursesScheduleToIcs(courses, { now: FIXED_NOW })
    const second = exportCoursesScheduleToIcs(courses, { now: FIXED_NOW })

    expect(first.content).toBe(second.content)
    expect(propertyValue(first.content, 'DTSTAMP')).toBe('20260102T030405Z')
    expect(propertyValue(first.content, 'UID')).toMatch(
      /^studynext-[A-Za-z0-9_.-]+@studynext\.local$/
    )
  })

  it('timeZone 决定墙上时间换算，非法时区回退北京时间', () => {
    const utc = exportCoursesScheduleToIcs([course({ id: 'course-utc', name: 'UTC 课程' })], {
      now: FIXED_NOW,
      timeZone: 'UTC'
    })
    expect(unfold(utc.content)).toContain('DTSTART:20260907T080000Z')

    const fallback = exportCoursesScheduleToIcs([course({ id: 'course-utc', name: 'UTC 课程' })], {
      now: FIXED_NOW,
      timeZone: 'Not/A-Time-Zone'
    })
    expect(unfold(fallback.content)).toContain('DTSTART:20260907T000000Z')
  })

  it('reuses timezone rules without losing the offset change across spring DST', () => {
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'dst',
          name: 'DST',
          semesterStart: '2026-02-23',
          schedule: [session({ weekday: 7, startTime: '03:30', endTime: '04:30', weeks: '1-2' })]
        })
      ],
      { now: FIXED_NOW, timeZone: 'America/Los_Angeles' }
    )

    expect(events(result.content).map((event) => propertyValue(event, 'DTSTART'))).toEqual([
      '20260301T113000Z',
      '20260308T103000Z'
    ])
  })

  it('exports colliding legacy course keys and identical external IDs with stable distinct UIDs', () => {
    const courses = ['A/B', 'A-B', 'A/B'].map((externalId, index) =>
      course({
        id: `course-${index}`,
        name: `Course ${index}`,
        externalId,
        schedule: [session({ weeks: '1' })]
      })
    )
    const options = { now: FIXED_NOW }
    const first = exportCoursesScheduleToIcs(courses, options)
    const uids = events(first.content).map((event) => propertyValue(event, 'UID'))

    expect(first.eventCount).toBe(3)
    expect(first.courseCount).toBe(3)
    expect(first.skippedCourses).toEqual([])
    expect(new Set(uids).size).toBe(3)
    expect(exportCoursesScheduleToIcs(courses, options).content).toBe(first.content)
    for (const [index, item] of courses.entries()) {
      expect(uids[index]).toMatch(/^studynext-[A-Za-z0-9_.-]+@studynext\.local$/)
      const scoped = exportCoursesScheduleToIcs(courses, { ...options, courseId: item.id })
      expect(propertyValue(scoped.content, 'UID')).toBe(uids[index])
    }
  })

  it('retains simultaneous sessions of a course when end time or location differs', () => {
    const base = session({ weeks: '1' })
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'overlap',
          name: 'Overlap',
          schedule: [base, { ...base, endTime: '10:00' }, { ...base, location: 'A-101' }]
        })
      ],
      { now: FIXED_NOW }
    )
    expect(result.eventCount).toBe(3)
    expect(new Set(events(result.content).map((event) => propertyValue(event, 'UID'))).size).toBe(3)
  })

  it('同一课程的重复节次按稳定 UID 去重', () => {
    const duplicate = session({ weekday: 5, weeks: '3' })
    const result = exportCoursesScheduleToIcs(
      [
        course({
          id: 'course-duplicate',
          name: '重复节次课程',
          schedule: [duplicate, { ...duplicate }]
        })
      ],
      { now: FIXED_NOW }
    )
    expect(result.eventCount).toBe(1)
    expect(events(result.content)).toHaveLength(1)
  })

  it('自定义日历名写入 X-WR-CALNAME 与建议文件名', () => {
    const result = exportCoursesScheduleToIcs([course({ id: 'course-name', name: '命名课程' })], {
      now: FIXED_NOW,
      calendarName: '2026 秋 / 我的课表? '
    })
    expect(unfold(result.content)).toContain('X-WR-CALNAME:2026 秋 / 我的课表?')
    expect(result.suggestedFilename).toBe('2026 秋 - 我的课表.ics')
  })
})

describe('sanitizeIcsFilename', () => {
  it('替换非法字符、压缩空白并去除结尾点号', () => {
    expect(sanitizeIcsFilename('学习通 课表/2026:春?')).toBe('学习通 课表-2026-春')
    expect(sanitizeIcsFilename('课表. . ')).toBe('课表')
    expect(sanitizeIcsFilename('a\\b|c*d"e<f>g')).toBe('a-b-c-d-e-f-g')
  })

  it('去掉已有 .ics 扩展名', () => {
    expect(sanitizeIcsFilename('studynext.ics')).toBe('studynext')
    expect(sanitizeIcsFilename('课表.ICS')).toBe('课表')
  })

  it('空名称回退到默认文件名', () => {
    expect(sanitizeIcsFilename('')).toBe('studynext-schedule')
    expect(sanitizeIcsFilename('   ')).toBe('studynext-schedule')
    expect(sanitizeIcsFilename('...')).toBe('studynext-schedule')
  })

  it('限制文件名长度，避免超出文件系统上限', () => {
    const long = '课'.repeat(200)
    const result = sanitizeIcsFilename(long)
    expect([...result].length).toBe(80)
    expect(result).toBe('课'.repeat(80))
  })
})
