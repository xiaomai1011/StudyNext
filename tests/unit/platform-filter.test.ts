import { describe, expect, it } from 'vitest'
import type { Course, Task } from '../../src/shared/types'
import * as platformFilter from '../../src/renderer/src/lib/platform-filter'

function course(overrides: Partial<Course> & Pick<Course, 'id' | 'source'>): Course {
  return {
    externalId: null,
    name: overrides.id,
    code: '',
    teacher: '',
    semester: '',
    category: '',
    color: '#5B6CFF',
    favorite: false,
    schedule: [],
    sourceUrl: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function task(overrides: Partial<Task> & Pick<Task, 'id' | 'source'>): Task {
  return {
    title: overrides.id,
    description: '',
    courseId: null,
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: '2026-01-01T00:00:00.000Z',
    completedAt: null,
    completionSource: null,
    externalId: null,
    sourceUpdatedAt: null,
    sourceUrl: null,
    platformStatus: null,
    platformStatusKind: 'unknown',
    submittedAt: null,
    score: null,
    fullScore: null,
    teacherFeedback: null,
    attachments: [],
    manualFields: [],
    fieldSources: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    reminders: [],
    ...overrides
  }
}

const mixedCourses: Course[] = [
  course({ id: 'cx-course', source: 'chaoxing' }),
  course({ id: 'up-course', source: 'unipus' }),
  course({ id: 'jwxt-course', source: 'jwxt' }),
  course({ id: 'manual-course', source: 'manual' }),
  course({ id: 'import-course', source: 'import' }),
  course({ id: 'demo-course', source: 'demo' })
]

const chaoxingOnlyCourses: Course[] = [course({ id: 'cx-course', source: 'chaoxing' })]

describe('defaults', () => {
  it('defaults to showing every source', () => {
    expect(platformFilter.DEFAULT_SOURCE_FILTER).toBe('all')
  })

  it('exposes 全部 / 学习通 / U校园 / 教务 / 扩展平台 / 本地与导入 in a stable order', () => {
    expect(platformFilter.SOURCE_FILTER_OPTIONS.map((option) => option.value)).toEqual([
      'all',
      'chaoxing',
      'unipus',
      'jwxt',
      'yuketang',
      'canvas',
      'mooc',
      'zhihuishu',
      'ics_subscription',
      'local'
    ])
    expect(platformFilter.SOURCE_FILTER_OPTIONS.map((option) => option.label)).toEqual([
      '全部',
      '学习通',
      'U校园',
      '教务',
      '雨课堂',
      'Canvas',
      '中国大学MOOC',
      '智慧树',
      '日历订阅',
      '本地与导入'
    ])
  })
})

describe('isUnipusSource', () => {
  it('only accepts the unipus source', () => {
    expect(platformFilter.isUnipusSource('unipus')).toBe(true)
    for (const source of ['chaoxing', 'jwxt', 'manual', 'import', 'demo'] as const) {
      expect(platformFilter.isUnipusSource(source)).toBe(false)
    }
    expect(platformFilter.isUnipusSource(null)).toBe(false)
    expect(platformFilter.isUnipusSource(undefined)).toBe(false)
  })
})

describe('isJwxtSource', () => {
  it('only accepts the jwxt source', () => {
    expect(platformFilter.isJwxtSource('jwxt')).toBe(true)
    for (const source of [
      'chaoxing',
      'unipus',
      'manual',
      'import',
      'demo',
      null,
      undefined
    ] as const) {
      expect(platformFilter.isJwxtSource(source)).toBe(false)
    }
  })
})

describe('hasUnipusItems / hasNonUnipusItems', () => {
  it('detects unipus rows inside a merged list', () => {
    expect(platformFilter.hasUnipusItems(mixedCourses)).toBe(true)
    expect(platformFilter.hasUnipusItems(chaoxingOnlyCourses)).toBe(false)
    expect(platformFilter.hasUnipusItems([])).toBe(false)
  })

  it('treats every non-unipus source as non-unipus', () => {
    expect(platformFilter.hasNonUnipusItems(mixedCourses)).toBe(true)
    expect(platformFilter.hasNonUnipusItems([course({ id: 'up', source: 'unipus' })])).toBe(false)
    expect(platformFilter.hasNonUnipusItems([])).toBe(false)
  })

  it('treats rows without a source as non-unipus', () => {
    expect(platformFilter.hasNonUnipusItems([{ source: undefined }])).toBe(true)
    expect(platformFilter.hasUnipusItems([{ source: undefined }])).toBe(false)
  })
})

describe('shouldShowSourceFilter', () => {
  it('renders the inline filter when multiple source groups are present', () => {
    expect(platformFilter.shouldShowSourceFilter(mixedCourses)).toBe(true)
  })

  it('hides the filter for one source with no active condition', () => {
    expect(platformFilter.shouldShowSourceFilter(chaoxingOnlyCourses)).toBe(false)
    expect(platformFilter.shouldShowSourceFilter([])).toBe(false)
  })

  it('keeps the active condition when its source disappears', () => {
    expect(platformFilter.shouldShowSourceFilter([], 'local')).toBe(true)
    expect(
      platformFilter.sourceFilterOptions(chaoxingOnlyCourses, 'local').map((option) => option.value)
    ).toEqual(['all', 'chaoxing', 'local'])
    expect(
      platformFilter.shouldShowSourceFilter([
        course({ id: 'local-only', source: 'manual' }),
        ...chaoxingOnlyCourses
      ])
    ).toBe(true)
  })

  it('shows 教务 only when the list contains JWXT data', () => {
    const jwxtOnly = [{ source: 'jwxt' }] as const
    const mixed = [...chaoxingOnlyCourses, ...jwxtOnly]
    expect(platformFilter.shouldShowSourceFilter(jwxtOnly)).toBe(false)
    expect(platformFilter.shouldShowSourceFilter(mixed)).toBe(true)
    expect(platformFilter.sourceFilterOptions(mixed, 'all').map(({ value }) => value)).toEqual([
      'all',
      'chaoxing',
      'jwxt'
    ])
    for (const active of ['all', 'jwxt'] as const) {
      expect(
        platformFilter.sourceFilterOptions(chaoxingOnlyCourses, active).map(({ value }) => value)
      ).toEqual(['all', 'chaoxing'])
    }
  })

  it('keeps external connector sources out of the local group', () => {
    for (const source of ['yuketang', 'canvas', 'mooc', 'zhihuishu', 'ics_subscription'] as const) {
      expect(platformFilter.sourceGroup(source)).toBe(source)
    }
    for (const source of ['manual', 'import', 'demo', null, undefined] as const) {
      expect(platformFilter.sourceGroup(source)).toBe('local')
    }
  })

  it('hides every external connector pill until that source has data', () => {
    const yuketangOnly = [{ source: 'yuketang' }] as const
    const mixed = [...chaoxingOnlyCourses, ...yuketangOnly]
    expect(platformFilter.shouldShowSourceFilter(yuketangOnly)).toBe(false)
    expect(platformFilter.shouldShowSourceFilter(mixed)).toBe(true)
    expect(platformFilter.sourceFilterOptions(mixed, 'all').map(({ value }) => value)).toEqual([
      'all',
      'chaoxing',
      'yuketang'
    ])
    expect(
      platformFilter.sourceFilterOptions(chaoxingOnlyCourses, 'all').map(({ value }) => value)
    ).toEqual(['all', 'chaoxing'])
    for (const active of ['yuketang', 'canvas', 'mooc', 'zhihuishu', 'ics_subscription'] as const) {
      expect(
        platformFilter.sourceFilterOptions(chaoxingOnlyCourses, active).map(({ value }) => value)
      ).toEqual(['all', 'chaoxing'])
    }
    expect(platformFilter.sourceFilterOptions(yuketangOnly, 'yuketang')).toEqual([
      { value: 'all', label: '全部' },
      { value: 'yuketang', label: '雨课堂' }
    ])
  })

  it('hides the filter when only unipus data exists', () => {
    expect(
      platformFilter.shouldShowSourceFilter([
        course({ id: 'up-a', source: 'unipus' }),
        course({ id: 'up-b', source: 'unipus' })
      ])
    ).toBe(false)
  })
})

describe('matchesSourceFilter', () => {
  it('keeps everything for the all filter', () => {
    for (const source of ['chaoxing', 'unipus', 'jwxt', 'manual', 'import', 'demo'] as const) {
      expect(platformFilter.matchesSourceFilter(source, 'all')).toBe(true)
    }
    expect(platformFilter.matchesSourceFilter(undefined, 'all')).toBe(true)
  })

  it('keeps only unipus for the unipus filter', () => {
    expect(platformFilter.matchesSourceFilter('unipus', 'unipus')).toBe(true)
    for (const source of ['chaoxing', 'manual', 'import', 'demo'] as const) {
      expect(platformFilter.matchesSourceFilter(source, 'unipus')).toBe(false)
    }
    expect(platformFilter.matchesSourceFilter(undefined, 'unipus')).toBe(false)
  })

  it('keeps JWXT separate from all other sources', () => {
    expect(platformFilter.matchesSourceFilter('jwxt', 'jwxt')).toBe(true)
    for (const filter of ['chaoxing', 'unipus', 'local'] as const) {
      expect(platformFilter.matchesSourceFilter('jwxt', filter)).toBe(false)
    }
    for (const source of [
      'chaoxing',
      'unipus',
      'manual',
      'import',
      'demo',
      null,
      undefined
    ] as const) {
      expect(platformFilter.matchesSourceFilter(source, 'jwxt')).toBe(false)
    }
  })

  it('keeps external connector sources separate from jwxt, chaoxing and local', () => {
    for (const source of ['yuketang', 'canvas', 'mooc', 'zhihuishu', 'ics_subscription'] as const) {
      expect(platformFilter.matchesSourceFilter(source, source)).toBe(true)
      for (const filter of ['chaoxing', 'unipus', 'jwxt', 'local'] as const) {
        expect(platformFilter.matchesSourceFilter(source, filter)).toBe(false)
      }
    }
    for (const source of ['chaoxing', 'jwxt', 'manual', 'demo', null, undefined] as const) {
      expect(platformFilter.matchesSourceFilter(source, 'yuketang')).toBe(false)
      expect(platformFilter.matchesSourceFilter(source, 'ics_subscription')).toBe(false)
    }
  })

  it('distinguishes chaoxing from local data', () => {
    expect(platformFilter.matchesSourceFilter('chaoxing', 'chaoxing')).toBe(true)
    for (const source of ['manual', 'import', 'demo', undefined] as const) {
      expect(platformFilter.matchesSourceFilter(source, 'chaoxing')).toBe(false)
      expect(platformFilter.matchesSourceFilter(source, 'local')).toBe(true)
    }
    expect(platformFilter.matchesSourceFilter('unipus', 'chaoxing')).toBe(false)
  })
})

describe('filterBySource', () => {
  it('returns the same array reference for the all filter', () => {
    expect(platformFilter.filterBySource(mixedCourses, 'all')).toBe(mixedCourses)
  })

  it('keeps only jwxt rows and excludes them from chaoxing', () => {
    expect(platformFilter.filterBySource(mixedCourses, 'jwxt').map(({ id }) => id)).toEqual([
      'jwxt-course'
    ])
    expect(platformFilter.filterBySource(mixedCourses, 'chaoxing').map(({ id }) => id)).toEqual([
      'cx-course'
    ])
  })

  it('keeps only unipus rows', () => {
    expect(platformFilter.filterBySource(mixedCourses, 'unipus').map((item) => item.id)).toEqual([
      'up-course'
    ])
  })

  it('keeps only manual, imported and demo rows under local', () => {
    expect(platformFilter.filterBySource(mixedCourses, 'local').map((item) => item.id)).toEqual([
      'manual-course',
      'import-course',
      'demo-course'
    ])
  })

  it('never leaks an unipus task into the chaoxing filter', () => {
    const tasks = [
      task({ id: 'cx-task', source: 'chaoxing', courseId: 'cx-course' }),
      task({ id: 'up-task', source: 'unipus', courseId: 'cx-course' }),
      task({ id: 'manual-task', source: 'manual', courseId: 'up-course' })
    ]
    expect(platformFilter.filterBySource(tasks, 'chaoxing').map((item) => item.id)).toEqual([
      'cx-task'
    ])
    expect(platformFilter.filterBySource(tasks, 'unipus').map((item) => item.id)).toEqual([
      'up-task'
    ])
  })

  it('filters external connector rows without leaking them into any other group', () => {
    const items = [
      course({ id: 'yk-course', source: 'yuketang' }),
      course({ id: 'cv-course', source: 'canvas' }),
      course({ id: 'mooc-course', source: 'mooc' }),
      course({ id: 'zhs-course', source: 'zhihuishu' }),
      course({ id: 'ics-course', source: 'ics_subscription' }),
      ...mixedCourses
    ]
    expect(platformFilter.filterBySource(items, 'yuketang').map(({ id }) => id)).toEqual([
      'yk-course'
    ])
    expect(platformFilter.filterBySource(items, 'canvas').map(({ id }) => id)).toEqual([
      'cv-course'
    ])
    expect(platformFilter.filterBySource(items, 'mooc').map(({ id }) => id)).toEqual([
      'mooc-course'
    ])
    expect(platformFilter.filterBySource(items, 'zhihuishu').map(({ id }) => id)).toEqual([
      'zhs-course'
    ])
    expect(platformFilter.filterBySource(items, 'ics_subscription').map(({ id }) => id)).toEqual([
      'ics-course'
    ])
    expect(platformFilter.filterBySource(items, 'local').map(({ id }) => id)).toEqual([
      'manual-course',
      'import-course',
      'demo-course'
    ])
    expect(platformFilter.filterBySource(items, 'jwxt').map(({ id }) => id)).toEqual([
      'jwxt-course'
    ])
  })

  it('keeps the rows when all are from the chosen source', () => {
    expect(platformFilter.filterBySource(chaoxingOnlyCourses, 'chaoxing')).toEqual(
      chaoxingOnlyCourses
    )
  })
})
