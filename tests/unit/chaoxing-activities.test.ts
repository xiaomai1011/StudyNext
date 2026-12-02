import { describe, expect, it } from 'vitest'
import {
  buildActivityExternalId,
  buildActivityListUrl,
  CourseActivityPayloadError,
  normalizePlatformTimestamp,
  parseActivityDetailPayload,
  parseActivityListPayload,
  parseAttendanceHistoryPayload,
  parsePlatformDateTime
} from '../../src/main/integrations/chaoxing/activities/parser'
import type {
  CourseActivityCourse,
  CourseActivityDraft
} from '../../src/main/integrations/chaoxing/activities/types'

const course: CourseActivityCourse = {
  courseKey: '200003001:100003001',
  courseId: '200003001',
  clazzId: '100003001',
  courseName: '专业认知实习',
  entryUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200003001&clazzid=100003001'
}

const fixedNow = new Date('2026-11-26T04:00:00.000Z')

function listPayload(activeList: unknown[]): unknown {
  return { result: 1, data: { activeList } }
}

function candidate(overrides: Partial<CourseActivityDraft> = {}): CourseActivityDraft {
  return {
    externalId: buildActivityExternalId(course.courseKey, '9001'),
    courseKey: course.courseKey,
    courseId: course.courseId,
    clazzId: course.clazzId,
    courseName: course.courseName,
    activeId: '9001',
    title: '签到',
    kind: 'ordinary',
    status: 'active',
    participation: 'unknown',
    participationLabel: null,
    requirements: ['unknown'],
    startAt: null,
    endAt: null,
    completedAt: null,
    sourceUrl: course.entryUrl!,
    source: 'chaoxing',
    platformType: 2,
    platformOtherId: 0,
    ...overrides
  }
}

describe('activity timestamp parsing', () => {
  it('normalizes seconds and milliseconds', () => {
    expect(normalizePlatformTimestamp(1795665600)).toBe(1795665600000)
    expect(normalizePlatformTimestamp(1795665600000)).toBe(1795665600000)
    expect(normalizePlatformTimestamp('1795665600')).toBe(1795665600000)
    expect(normalizePlatformTimestamp(0)).toBeNull()
    expect(normalizePlatformTimestamp('')).toBeNull()
    expect(normalizePlatformTimestamp(null)).toBeNull()
  })

  it('parses Beijing date-time strings to ISO UTC', () => {
    expect(parsePlatformDateTime('2026-11-25 08:30:00')).toBe('2026-11-25T00:30:00.000Z')
    expect(parsePlatformDateTime('2026-11-25 01:15')).toBe('2026-11-24T17:15:00.000Z')
    expect(parsePlatformDateTime('2026-10-14 18:40:26.222')).toBe('2026-10-14T10:40:26.222Z')
    expect(parsePlatformDateTime('2026-02-30 10:00:00')).toBeNull()
    expect(parsePlatformDateTime('not a date')).toBeNull()
  })
})

describe('parseActivityListPayload', () => {
  it('parses attendance and unknown activity types without inventing completion', () => {
    const payload = listPayload([
      {
        activeId: '9001',
        nameOne: '<b>课堂签到</b>',
        activeType: 2,
        otherId: 0,
        ifphoto: 0,
        startTime: 1795664400,
        endTime: 1795668000,
        status: 1
      },
      {
        id: 9002,
        name: '课堂问卷',
        activeType: 5,
        startTime: 1795664400000,
        endTime: 1795668000000
      }
    ])
    const result = parseActivityListPayload(payload, course, { now: fixedNow })
    expect(result.skipped).toBe(0)
    expect(result.activities).toHaveLength(2)
    const signIn = result.activities.find((item) => item.activeId === '9001')
    expect(signIn).toMatchObject({
      title: '课堂签到',
      kind: 'ordinary',
      status: 'active',
      participation: 'unknown',
      startAt: '2026-11-26T03:40:00.000Z',
      endAt: '2026-11-26T04:40:00.000Z'
    })
    const other = result.activities.find((item) => item.activeId === '9002')
    expect(other).toMatchObject({ kind: 'other', title: '课堂问卷', participation: 'unknown' })
  })

  it('reads per-user completion from the real activity list payload', () => {
    const payload = listPayload([
      {
        userStatus: 1,
        nameTwo: '',
        otherId: '4',
        type: 2,
        attendNum: 43,
        activeType: 2,
        nameOne: '签到9',
        startTime: 1792819900000,
        id: 3000177167661,
        endTime: 1792821700000,
        status: 2,
        nameFour: '10-24 14:01'
      }
    ])
    const result = parseActivityListPayload(payload, course, { now: fixedNow })
    expect(result.activities[0]).toMatchObject({
      activeId: '3000177167661',
      title: '签到9',
      kind: 'position',
      status: 'ended',
      participation: 'completed',
      participationLabel: '已签到',
      platformType: 2,
      platformOtherId: 4
    })
  })

  it('does not infer sign-in completion for other activity types', () => {
    const payload = listPayload([
      {
        id: 5000182184373,
        nameOne: '课堂讨论',
        activeType: 5,
        userStatus: 1,
        startTime: 1795000162000,
        endTime: ''
      }
    ])
    const result = parseActivityListPayload(payload, course, { now: fixedNow })
    expect(result.activities[0]).toMatchObject({
      kind: 'other',
      participation: 'unknown',
      participationLabel: null
    })
  })

  it('derives scheduled and ended from platform timestamps', () => {
    const payload = listPayload([
      {
        activeId: '1',
        activeType: 2,
        otherId: 0,
        startTime: 1795669200,
        endTime: 1795672800
      },
      {
        activeId: '2',
        activeType: 2,
        otherId: 0,
        startTime: 1795658400,
        endTime: 1795662000
      },
      {
        activeId: '3',
        activeType: 5,
        status: 2,
        startTime: 1795658400,
        endTime: ''
      }
    ])
    const result = parseActivityListPayload(payload, course, { now: fixedNow })
    expect(result.activities.find((item) => item.activeId === '1')?.status).toBe('scheduled')
    expect(result.activities.find((item) => item.activeId === '2')?.status).toBe('ended')
    expect(result.activities.find((item) => item.activeId === '3')?.status).toBe('ended')
  })

  it('skips rows without an activity id and deduplicates by activeId', () => {
    const payload = listPayload([
      { name: '坏数据', activeType: 2 },
      { activeId: '9001', name: '', activeType: 2, otherId: 0, ifphoto: 0 },
      { activeId: '9001', nameOne: '重复签到', activeType: 2, otherId: 2, status: 1 }
    ])
    const result = parseActivityListPayload(payload, course, { now: fixedNow })
    expect(result.skipped).toBe(1)
    expect(result.activities).toHaveLength(1)
    expect(result.activities[0]).toMatchObject({ title: '重复签到', kind: 'qr' })
  })

  it('treats data:null as rate limited instead of an empty list', () => {
    expect(() =>
      parseActivityListPayload({ result: 1, data: null }, course, { now: fixedNow })
    ).toThrow(CourseActivityPayloadError)
    try {
      parseActivityListPayload({ result: 1, data: null }, course, { now: fixedNow })
    } catch (error) {
      expect((error as CourseActivityPayloadError).code).toBe('RATE_LIMITED')
    }
  })

  it('rejects malformed course identifiers and missing activeList', () => {
    expect(() =>
      parseActivityListPayload({ data: {} }, { ...course, courseKey: 'x' }, { now: fixedNow })
    ).toThrow('课程标识不一致')
    expect(() => parseActivityListPayload({ data: {} }, course, { now: fixedNow })).toThrow(
      '缺少 activeList'
    )
  })

  it('builds a read-only list URL with course and class ids', () => {
    const url = buildActivityListUrl(course, 1795665600000)
    expect(url).toContain('/v2/apis/active/student/activelist?')
    expect(url).toContain('courseId=200003001')
    expect(url).toContain('classId=100003001')
    expect(url).toContain('fid=0')
    expect(url).not.toContain('sign')
  })
})

describe('parseActivityDetailPayload', () => {
  it('maps photo sign-in and derives active status from server nowTime', () => {
    const detail = {
      result: 1,
      data: {
        activeId: '9001',
        courseId: 200003001,
        classId: 100003001,
        activeType: 2,
        otherId: 0,
        ifphoto: 1,
        ifopenAddress: 0,
        openCheckFaceFlag: 0,
        starttime: 1795664400,
        endtime: 1795668000,
        nowTime: 1795665600
      }
    }
    const parsed = parseActivityDetailPayload(detail, candidate(), course, { now: fixedNow })
    expect(parsed.kind).toBe('photo')
    expect(parsed.status).toBe('active')
    expect(parsed.requirements).toEqual(['photo'])
    expect(parsed.startAt).toBe('2026-11-26T03:40:00.000Z')
  })

  it('maps the real position sign-in detail with null courseId and clazzid alias', () => {
    const parsed = parseActivityDetailPayload(
      {
        result: 1,
        msg: 'success',
        data: {
          id: 3000177167661,
          courseId: null,
          clazzid: 100003001,
          activeType: 2,
          otherId: 4,
          ifphoto: 0,
          ifopenAddress: 1,
          openCheckFaceFlag: 0,
          name: '签到9',
          starttime: 1792819900000,
          endtime: 1792821700000,
          nowTime: 1795668379870,
          status: 2,
          locationText: '广东省广州市白云区太和镇穗丰村兴太三路638号 广州理工学院',
          locationRange: '500'
        }
      },
      candidate({
        activeId: '3000177167661',
        externalId: buildActivityExternalId(course.courseKey, '3000177167661')
      }),
      course,
      { now: fixedNow }
    )
    expect(parsed).toMatchObject({
      title: '签到9',
      kind: 'position',
      status: 'ended',
      requirements: ['location'],
      startAt: '2026-10-24T05:31:40.000Z',
      endAt: '2026-10-24T06:01:40.000Z'
    })
  })

  it.each([
    [2, 'qr'],
    [3, 'gesture'],
    [4, 'position'],
    [5, 'code']
  ] as const)('maps otherId %s to %s', (otherId, kind) => {
    const parsed = parseActivityDetailPayload(
      {
        result: 1,
        data: {
          activeId: '9001',
          courseId: 200003001,
          classId: 100003001,
          activeType: 2,
          otherId,
          ifphoto: 0,
          ifopenAddress: 0,
          openCheckFaceFlag: 0,
          nowTime: 1795665600
        }
      },
      candidate(),
      course,
      { now: fixedNow }
    )
    expect(parsed.kind).toBe(kind)
  })

  it('keeps unknown requirements when detail omits flags', () => {
    const parsed = parseActivityDetailPayload(
      {
        result: 1,
        data: {
          activeId: '9001',
          activeType: 2,
          otherId: 0,
          nowTime: 1795665600
        }
      },
      candidate(),
      course,
      { now: fixedNow }
    )
    expect(parsed.requirements).toContain('unknown')
  })

  it('rejects mismatched detail identifiers', () => {
    expect(() =>
      parseActivityDetailPayload(
        { result: 1, data: { activeId: '9999', activeType: 2, otherId: 0 } },
        candidate(),
        course
      )
    ).toThrow('activeId')
    expect(() =>
      parseActivityDetailPayload(
        { result: 1, data: { activeId: '9001', courseId: 1, activeType: 2, otherId: 0 } },
        candidate(),
        course
      )
    ).toThrow('courseId')
  })

  it('returns other kind for non-attendance activity types', () => {
    const parsed = parseActivityDetailPayload(
      { result: 1, data: { activeId: '9001', activeType: 5, name: '投票' } },
      candidate({ kind: 'unknown', platformType: 5 }),
      course
    )
    expect(parsed.kind).toBe('other')
    expect(parsed.title).toBe('投票')
  })
})

describe('parseAttendanceHistoryPayload', () => {
  it('marks signed and teacher-signed records as completed with Beijing time', () => {
    const result = parseAttendanceHistoryPayload(
      {
        result: 1,
        data: {
          total: 2,
          page: 1,
          list: [
            {
              activeid: '9001',
              activeType: 2,
              other_id: 0,
              userStatus: 1,
              name: '签到一',
              starttime: '2026-11-25 08:00:00',
              submittime: '2026-11-25 08:30:00'
            },
            {
              activeid: '9002',
              activeType: 2,
              other_id: 2,
              userStatus: 2,
              name: '签到二',
              submittime: '2026-11-25 09:45:00'
            }
          ]
        }
      },
      course
    )
    expect(result.available).toBe(true)
    expect(result.complete).toBe(true)
    expect(result.records).toHaveLength(2)
    expect(result.records[0]).toMatchObject({
      activeId: '9002',
      kind: 'qr',
      participation: 'completed',
      participationLabel: '教师代签',
      completedAt: '2026-11-25T01:45:00.000Z'
    })
    expect(result.records[1]).toMatchObject({
      participation: 'completed',
      participationLabel: '已签到',
      startAt: '2026-11-25T00:00:00.000Z',
      completedAt: '2026-11-25T00:30:00.000Z'
    })
  })

  it('does not claim no records when platform result is not successful', () => {
    const result = parseAttendanceHistoryPayload({ result: 0, errorMsg: '无此用户数据' }, course)
    expect(result.available).toBe(false)
    expect(result.records).toEqual([])
    expect(result.message).toContain('未返回')
  })

  it('marks partial history when returned rows are fewer than total', () => {
    const result = parseAttendanceHistoryPayload(
      {
        result: 1,
        data: {
          total: 5,
          list: [{ activeid: '1', activeType: 2, userStatus: 1, submittime: '2026-11-25 08:30:00' }]
        }
      },
      course
    )
    expect(result.complete).toBe(false)
    expect(result.message).toContain('1/5')
  })

  it('keeps non-signed userStatus as unknown participation', () => {
    const result = parseAttendanceHistoryPayload(
      {
        result: 1,
        data: {
          total: 1,
          list: [{ activeid: '1', activeType: 2, userStatus: 0, submittime: '2026-11-25 08:30:00' }]
        }
      },
      course
    )
    expect(result.records[0]?.participation).toBe('unknown')
    expect(result.records[0]?.participationLabel).toBeNull()
  })
})
