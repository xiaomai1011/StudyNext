import { describe, expect, it } from 'vitest'
import {
  COURSE_MOTIF_ORDER,
  resolveCourseMotif,
  resolveCourseMotifMatch,
  resolveCourseShelfMotifs,
  type CourseMotifInput
} from '../../src/shared/course-motif'

describe('resolveCourseMotifMatch', () => {
  it.each([
    ['计算机网络', 'globe'],
    ['数据结构与算法', 'constellation'],
    ['概率论与数理统计', 'gaussian'],
    ['数字媒体设计', 'glass_layers'],
    ['中国近现代史纲要', 'scroll']
  ])('assigns demo course %s to %s', (name, kind) => {
    const course = { id: 'demo', name, source: 'demo' } satisfies CourseMotifInput
    expect(resolveCourseMotifMatch(course)).toEqual({ kind, matchedBy: 'semantic' })
    expect(resolveCourseMotif(course)).toBe(kind)
  })

  it.each([
    ['计算机组成原理', 'globe'],
    ['计算机系统结构', 'globe'],
    ['计算机图形与设计', 'glass_layers'],
    ['交互设计', 'glass_layers'],
    ['UI设计', 'glass_layers'],
    ['数学与算法', 'gaussian'],
    ['大学物理', 'lattice'],
    ['有机化学', 'lattice'],
    ['大学英语', 'waveform'],
    ['体育与健康', 'grid_pulse'],
    ['综合实训', 'grid_pulse'],
    ['Daily Mail Workshop', 'grid_pulse'],
    ['ＡＩ导论', 'constellation'],
    ['C++入门', 'constellation'],
    ['OPERATING   SYSTEM', 'globe'],
    ['Art: Studio', 'glass_layers'],
    ['Law: Seminar', 'scroll'],
    ['Lab: Seminar', 'grid_pulse'],
    ['CET-4', 'waveform'],
    ['Intro to UX', 'glass_layers'],
    ['Intro to Web', 'constellation'],
    ['Intro to SQL', 'constellation']
  ])('recognizes %s as %s', (name, kind) => {
    expect(resolveCourseMotifMatch({ id: 'course', name })).toEqual({
      kind,
      matchedBy: 'semantic'
    })
  })

  it('uses course categories and applies the same priority across both fields', () => {
    expect(
      resolveCourseMotifMatch({ id: 'course', name: '通识导论', category: 'Finance' })
    ).toEqual({
      kind: 'gaussian',
      matchedBy: 'semantic'
    })
    expect(resolveCourseMotif({ id: 'course', name: '计算机导论', category: '网络' })).toBe('globe')
  })

  it('uses the U校园 source only in the absence of a keyword match', () => {
    const course = { id: 'course', source: 'unipus' } satisfies Omit<CourseMotifInput, 'name'>
    expect(resolveCourseMotifMatch({ ...course, name: '校本通识导论' })).toEqual({
      kind: 'waveform',
      matchedBy: 'semantic'
    })
    expect(resolveCourseMotifMatch({ ...course, name: '大学物理' })).toEqual({
      kind: 'lattice',
      matchedBy: 'semantic'
    })
    expect(resolveCourseMotif({ ...course, name: '校本导论', category: '会计' })).toBe('gaussian')
  })

  it.each([
    'Startup Seminar',
    'Daily Mail Training',
    'Suite Deluxe Webinar',
    'NoSQL Seminar',
    'Lawfulness and Collaboration',
    'Acetate Seminar',
    'ai101 and 1ui'
  ])('does not match embedded ASCII keywords in %s', (name) => {
    expect(resolveCourseMotifMatch({ id: 'unknown', name }).matchedBy).toBe('fallback')
  })

  it.each(['校本通识导论', '神秘课程XYZ'])('returns a stable valid fallback for %s', (name) => {
    const course = { id: name, name, category: null, source: undefined }
    const match = resolveCourseMotifMatch(course)
    expect(match.matchedBy).toBe('fallback')
    expect(COURSE_MOTIF_ORDER).toContain(match.kind)
    expect(resolveCourseMotifMatch(course)).toEqual(match)
    expect(resolveCourseMotif(course)).toBe(match.kind)
  })

  it('hashes the first nonempty value of id, name, or the default key', () => {
    expect(resolveCourseMotif({ id: 'unknown-1', name: '校本通识导论' })).toBe('grid_pulse')
    expect(resolveCourseMotif({ id: '', name: '校本通识导论' })).toBe('gaussian')
    expect(resolveCourseMotif({ id: '', name: '' })).toBe('constellation')
  })
})

describe('resolveCourseShelfMotifs', () => {
  const collidingCourses = ['unknown-1', 'unknown-9', 'unknown-12', 'unknown-27'].map((id) => ({
    id,
    name: '校本通识导论'
  }))

  it('steps through the fallback order with wraparound for four equal hashes', () => {
    expect(collidingCourses.map(resolveCourseMotif)).toEqual(Array(4).fill('grid_pulse'))

    const result = resolveCourseShelfMotifs(collidingCourses)
    expect(result).toEqual({
      'unknown-1': 'grid_pulse',
      'unknown-9': 'constellation',
      'unknown-12': 'globe',
      'unknown-27': 'gaussian'
    })
    expect(resolveCourseShelfMotifs(collidingCourses)).toEqual(result)
  })

  it('reserves semantic slots even for courses that appear after fallback entries', () => {
    const courses = [
      ...collidingCourses.slice(0, 2),
      { id: 'sports', name: '体育与健康' },
      { id: 'algorithms', name: '数据结构与算法' }
    ]

    expect(resolveCourseShelfMotifs(courses)).toEqual({
      'unknown-1': 'globe',
      'unknown-9': 'gaussian',
      sports: 'grid_pulse',
      algorithms: 'constellation'
    })
  })

  it('keeps duplicate semantic matches and preserves the hash when all slots are taken', () => {
    const titles = [
      '计算机网络',
      '计算机组成原理',
      '数据结构与算法',
      '概率论与数理统计',
      '数字媒体设计',
      '中国近现代史纲要',
      '大学物理',
      '大学英语',
      '综合实训'
    ]
    const semanticCourses = titles.map((name) => ({ id: name, name }))
    expect(resolveCourseShelfMotifs([...collidingCourses, ...semanticCourses])).toEqual({
      'unknown-1': 'grid_pulse',
      'unknown-9': 'grid_pulse',
      'unknown-12': 'grid_pulse',
      'unknown-27': 'grid_pulse',
      计算机网络: 'globe',
      计算机组成原理: 'globe',
      数据结构与算法: 'constellation',
      概率论与数理统计: 'gaussian',
      数字媒体设计: 'glass_layers',
      中国近现代史纲要: 'scroll',
      大学物理: 'lattice',
      大学英语: 'waveform',
      综合实训: 'grid_pulse'
    })
  })

  it('uses arbitrary course ids as own properties', () => {
    const result = resolveCourseShelfMotifs([{ id: '__proto__', name: '大学物理' }])
    expect(Object.hasOwn(result, '__proto__')).toBe(true)
    expect(result['__proto__']).toBe('lattice')
    expect(resolveCourseShelfMotifs([])).toEqual({})
  })
})
