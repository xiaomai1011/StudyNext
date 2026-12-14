import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CourseScoreOverviewDto } from '@shared/types'
import type { ChaoxingAdapterLike } from '../../src/main/integrations/chaoxing/adapter'
import { ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'
import { migrateSchema } from '../../src/main/storage/migrations'
import { StudyNextStore } from '../../src/main/storage/store'

import { mergeScoreOverviews } from '../../src/renderer/src/lib/score-overviews'

it('keeps the existing renderer overview when manual refresh returns unavailable', () => {
  expect(mergeScoreOverviews({ a: overview }, { a: unavailable, b: unavailable })).toEqual({
    a: overview,
    b: unavailable
  })
  const refreshed = { ...overview, checkedAt: unavailable.checkedAt, overallScore: 42 }
  expect(mergeScoreOverviews({ a: overview }, { a: refreshed })).toEqual({ a: refreshed })
})

const checkedAt = '2026-12-06T12:00:00.000Z'
const overview: CourseScoreOverviewDto = {
  courseKey: '101:202',
  availability: 'ok',
  checkedAt,
  overallScore: 0,
  maxScore: 100,
  progressPercent: 42.5,
  scoreHidden: false,
  weights: [
    { key: 'job', label: '任务点', weightPercent: 40, earnedScore: 0, fullScore: 40, detail: null }
  ],
  studySummary: {
    attendanceCount: 0,
    absenceCount: 1,
    totalSignCount: 1,
    attendanceRate: 0,
    homeworkDone: 1,
    homeworkTotal: 5,
    homeworkAvgScore: 72,
    jobDone: 0,
    jobTotal: 10,
    jobRank: null,
    studentCount: 30
  },
  warnings: ['示例提示']
}

const unavailable: CourseScoreOverviewDto = {
  courseKey: overview.courseKey,
  availability: 'unavailable',
  checkedAt: '2026-12-06T12:01:00.000Z',
  overallScore: null,
  maxScore: null,
  progressPercent: null,
  weights: [],
  warnings: ['暂时不可用']
}

let directory: string
let store: StudyNextStore
let courseId: string

beforeEach(() => {
  directory = mkdtempSync(join(process.cwd(), '.tmp-score-overviews-'))
  store = new StudyNextStore(join(directory, 'workspace.sqlite'))
  courseId = store.upsertProviderCourse({
    externalId: overview.courseKey,
    name: '数据结构',
    teacher: '',
    sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?cpi=303',
    clazzId: '202'
  }).course.id
})

afterEach(() => {
  if (store.db.isOpen) store.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('course score overview cache', () => {
  it('round-trips a score overview across reopen and cascades course deletion', () => {
    expect(store.getCourseScoreOverview(courseId)).toBeNull()
    store.upsertCourseScoreOverview(courseId, overview)
    store.close()
    store = new StudyNextStore(join(directory, 'workspace.sqlite'))
    expect(store.getCourseScoreOverview(courseId)).toEqual(overview)
    expect(store.listCourseScoreOverviews()).toEqual([{ courseId, overview }])
    store.db.prepare('DELETE FROM courses WHERE id = ?').run(courseId)
    expect(store.listCourseScoreOverviews()).toEqual([])
  })

  it('creates missing cache tables on migration and skips migration on read-only opens', () => {
    store.db.exec('DROP TABLE course_score_overviews')
    store.close()
    const readOnly = new StudyNextStore(join(directory, 'workspace.sqlite'), { readOnly: true })
    try {
      expect(readOnly.getCourseScoreOverview(courseId)).toBeNull()
      expect(readOnly.listCourseScoreOverviews()).toEqual([])
    } finally {
      readOnly.close()
    }
    store.reopen()
    migrateSchema(store.db)
    store.upsertCourseScoreOverview(courseId, overview)
    migrateSchema(store.db)
    expect(store.getCourseScoreOverview(courseId)).toEqual(overview)
  })

  it.each(['ok', 'partial'] as const)(
    'preserves %s results when a later fetch is unavailable',
    (availability) => {
      const prior = { ...overview, availability }
      store.upsertCourseScoreOverview(courseId, unavailable)
      expect(store.getCourseScoreOverview(courseId)?.availability).toBe('unavailable')
      store.upsertCourseScoreOverview(courseId, prior)
      store.upsertCourseScoreOverview(courseId, unavailable)
      expect(store.getCourseScoreOverview(courseId)).toEqual(prior)
    }
  )

  it('persists successful service fetches and returns a later unavailable result without clearing the cache', async () => {
    const checkSession: ChaoxingAdapterLike['checkSession'] = async () => {
      throw new Error('The score adapter handles session access')
    }
    const pull: ChaoxingAdapterLike['pull'] = async () => ({
      courses: [],
      tasks: [],
      errors: [],
      warnings: [],
      checkedAt
    })
    const fetchCourseScoreOverview = vi
      .fn()
      .mockResolvedValueOnce(overview)
      .mockResolvedValueOnce(unavailable)
    const service = new ChaoxingSessionService(store, {
      checkSession,
      pull,
      fetchCourseScoreOverview
    })
    await expect(service.fetchCourseScoreOverview(courseId)).resolves.toEqual(overview)
    expect(fetchCourseScoreOverview).toHaveBeenCalledWith(
      expect.objectContaining({ courseId: '101', clazzId: '202', cpi: '303' }),
      expect.any(AbortSignal)
    )
    await expect(service.fetchCourseScoreOverview(courseId)).resolves.toEqual(unavailable)
    expect(store.getCourseScoreOverview(courseId)).toEqual(overview)
  })
})
