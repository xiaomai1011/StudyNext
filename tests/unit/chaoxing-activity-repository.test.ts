import { describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { StudyNextStore } from '../../src/main/storage/store'
import { CourseActivityRepository } from '../../src/main/integrations/chaoxing/activities/repository'
import type { CourseActivityDraft } from '../../src/main/integrations/chaoxing/activities/types'

function draft(overrides: Partial<CourseActivityDraft> = {}): CourseActivityDraft {
  return {
    externalId: '200003001:100003001:9001',
    courseKey: '200003001:100003001',
    courseId: '200003001',
    clazzId: '100003001',
    courseName: '专业认知实习',
    activeId: '9001',
    title: '课堂签到',
    kind: 'ordinary',
    status: 'active',
    participation: 'unknown',
    participationLabel: null,
    requirements: ['unknown'],
    startAt: '2026-11-26T03:40:00.000Z',
    endAt: '2026-11-26T04:40:00.000Z',
    completedAt: null,
    sourceUrl:
      'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200003001&clazzid=100003001',
    source: 'chaoxing',
    platformType: 2,
    platformOtherId: 0,
    ...overrides
  }
}

describe('CourseActivityRepository', () => {
  it('creates its own tables and upserts activities idempotently', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    expect(repository.upsertMany([draft()], '2026-11-26T04:00:00.000Z')).toBe(1)
    expect(repository.countByCourse('200003001:100003001')).toBe(1)

    const first = repository.getByExternalId('200003001:100003001:9001')
    expect(first).toMatchObject({
      id: '200003001:100003001:9001',
      title: '课堂签到',
      status: 'active',
      participation: 'unknown'
    })

    repository.upsertMany(
      [
        draft({
          title: '更新后的签到',
          status: 'ended',
          participation: 'completed',
          participationLabel: '已签到',
          completedAt: '2026-11-26T04:20:00.000Z',
          requirements: ['photo']
        })
      ],
      '2026-11-26T04:30:00.000Z'
    )
    const second = repository.getByExternalId('200003001:100003001:9001')
    expect(second).toMatchObject({
      title: '更新后的签到',
      status: 'ended',
      participation: 'completed',
      firstSeenAt: '2026-11-26T04:00:00.000Z',
      lastSeenAt: '2026-11-26T04:30:00.000Z'
    })
    db.close()
  })

  it('never downgrades known participation or requirements to unknown', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    repository.upsertMany(
      [
        draft({ participation: 'completed', participationLabel: '已签到', requirements: ['photo'] })
      ],
      '2026-11-26T04:00:00.000Z'
    )
    repository.upsertMany(
      [draft({ participation: 'unknown', participationLabel: null, requirements: ['unknown'] })],
      '2026-11-26T04:10:00.000Z'
    )
    const stored = repository.getByExternalId('200003001:100003001:9001')
    expect(stored?.participation).toBe('completed')
    expect(stored?.participationLabel).toBe('已签到')
    expect(stored?.requirements).toEqual(['photo'])
    db.close()
  })

  it('filters and paginates activities by course, status and participation', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    repository.upsertMany(
      [
        draft({ externalId: 'a:1', courseKey: 'a', activeId: '1', status: 'active' }),
        draft({
          externalId: 'a:2',
          courseKey: 'a',
          activeId: '2',
          status: 'ended',
          participation: 'completed'
        }),
        draft({ externalId: 'b:3', courseKey: 'b', activeId: '3', status: 'scheduled' })
      ],
      '2026-11-26T04:00:00.000Z'
    )
    expect(repository.list({ courseKey: 'a' })).toHaveLength(2)
    expect(repository.list({ status: 'active' })).toHaveLength(1)
    expect(repository.list({ participation: 'completed' })).toHaveLength(1)
    expect(repository.list({ courseKey: 'a', limit: 1 })[0]?.externalId).toBe('a:1')
    db.close()
  })

  it('records per-course scans separately from activity rows', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    repository.recordScan({
      courseKey: '200003001:100003001',
      courseName: '专业认知实习',
      status: 'partial',
      checkedAt: '2026-11-26T04:00:00.000Z',
      message: '详情读取失败',
      activityCount: 2
    })
    expect(repository.getScan('200003001:100003001')).toEqual({
      courseKey: '200003001:100003001',
      courseName: '专业认知实习',
      status: 'partial',
      checkedAt: '2026-11-26T04:00:00.000Z',
      message: '详情读取失败',
      activityCount: 2
    })
    db.close()
  })

  it('coexists with the existing StudyNextStore schema without touching other tables', () => {
    const store = new StudyNextStore(':memory:')
    const repository = new CourseActivityRepository(store.db)
    repository.upsertMany([draft()], '2026-11-26T04:00:00.000Z')
    const tables = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as unknown as Array<{ name: string }>
    expect(tables.some((table) => table.name === 'course_activities')).toBe(true)
    expect(tables.some((table) => table.name === 'courses')).toBe(true)
    expect(repository.countByCourse('200003001:100003001')).toBe(1)
    store.close()
  })
})

describe('CourseActivityRepository ignore management', () => {
  it('persists per-course ignore flags and excludes them only when requested', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db, {
      now: () => new Date('2026-11-26T05:00:00.000Z')
    })
    repository.upsertMany(
      [
        draft({ externalId: 'a:1:9001', courseKey: 'a:1', courseId: 'a', clazzId: '1' }),
        draft({ externalId: 'b:2:9001', courseKey: 'b:2', courseId: 'b', clazzId: '2' })
      ],
      '2026-11-26T04:00:00.000Z'
    )

    expect(repository.listIgnoredCourseKeys()).toEqual([])
    expect(repository.isCourseIgnored('a:1')).toBe(false)
    expect(repository.setCourseIgnored(' a:1 ', true)).toEqual(['a:1'])
    expect(repository.isCourseIgnored('a:1')).toBe(true)
    expect(repository.list({ excludeIgnored: true })).toHaveLength(1)
    expect(repository.list({ courseKey: 'a:1' })).toHaveLength(1)
    expect(repository.list({ excludeIgnored: false })).toHaveLength(2)

    const ignoredRow = db
      .prepare('SELECT ignored_at FROM course_activity_ignored WHERE course_key = ?')
      .get('a:1') as { ignored_at: string } | undefined
    expect(ignoredRow?.ignored_at).toBe('2026-11-26T05:00:00.000Z')

    expect(repository.setCourseIgnored('a:1', true)).toEqual(['a:1'])
    expect(repository.setCourseIgnored('a:1', false)).toEqual([])
    expect(repository.isCourseIgnored('a:1')).toBe(false)
    expect(repository.list({ excludeIgnored: true })).toHaveLength(2)
    db.close()
  })

  it('rejects an empty course key instead of writing a blank ignore row', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    expect(() => repository.setCourseIgnored('   ', true)).toThrow('课程标识不能为空。')
    expect(repository.listIgnoredCourseKeys()).toEqual([])
    db.close()
  })
})

describe('CourseActivityRepository scan health', () => {
  it('summarizes ok, partial, unavailable and never-scanned courses honestly', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    repository.recordScan({
      courseKey: 'a:1',
      courseName: '专业认知实习',
      status: 'ok',
      checkedAt: '2026-11-26T04:00:00.000Z',
      message: null,
      activityCount: 2
    })
    repository.recordScan({
      courseKey: 'b:2',
      courseName: '体育Ⅰ（篮球）',
      status: 'partial',
      checkedAt: '2026-11-26T05:00:00.000Z',
      message: '活动 9001 详情读取失败：服务暂时不可用。',
      activityCount: 1
    })
    repository.recordScan({
      courseKey: 'c:3',
      courseName: null,
      status: 'unavailable',
      checkedAt: '2026-11-26T06:00:00.000Z',
      message: '学习通登录状态已失效，请重新登录。',
      activityCount: 0
    })

    const health = repository.getScanHealth()
    expect(health).toMatchObject({
      totalScannedCourses: 3,
      okCourses: 1,
      partialCourses: 1,
      unavailableCourses: 1,
      hasIncompleteScans: true,
      latestCheckedAt: '2026-11-26T06:00:00.000Z'
    })
    expect(health.incompleteCourseKeys).toEqual(['c:3', 'b:2'])
    expect(health.warnings).toHaveLength(2)
    expect(health.warnings.join(' ')).toContain('课程「体育Ⅰ（篮球）」扫描不完整')
    expect(health.warnings.join(' ')).toContain('登录状态已失效')
    expect(health.warnings.join(' ')).toContain('不代表没有签到')
    expect(health.warnings.join(' ')).not.toContain('详情读取失败：服务暂时不可用。。')
    db.close()
  })

  it('counts requested courses with no scan as unavailable instead of pretending success', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    repository.recordScan({
      courseKey: 'a:1',
      courseName: '专业认知实习',
      status: 'ok',
      checkedAt: '2026-11-26T04:00:00.000Z',
      message: null,
      activityCount: 0
    })

    const health = repository.getScanHealth(['a:1', 'd:4', 'd:4'])
    expect(health.totalScannedCourses).toBe(2)
    expect(health.okCourses).toBe(1)
    expect(health.unavailableCourses).toBe(1)
    expect(health.hasIncompleteScans).toBe(true)
    expect(health.latestCheckedAt).toBe('2026-11-26T04:00:00.000Z')
    expect(health.incompleteCourseKeys).toEqual(['d:4'])
    expect(health.warnings).toEqual(['课程「d:4」尚未扫描，无法确认签到情况。'])
    db.close()
  })

  it('returns an empty, non-alarming summary before the first scan', () => {
    const db = new DatabaseSync(':memory:')
    const repository = new CourseActivityRepository(db)
    expect(repository.getScanHealth()).toEqual({
      totalScannedCourses: 0,
      okCourses: 0,
      partialCourses: 0,
      unavailableCourses: 0,
      hasIncompleteScans: false,
      latestCheckedAt: null,
      incompleteCourseKeys: [],
      warnings: []
    })
    db.close()
  })
})
