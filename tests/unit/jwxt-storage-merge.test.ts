import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  jwxtRowKey,
  parseZfsoftExamsResponse,
  parseZfsoftScheduleResponse
} from '../../src/main/integrations/jwxt/adapters/zfsoft'
import {
  applyJwxtMerge,
  areSemestersCompatible,
  normalizeClassMatchName,
  normalizeCourseBaseName,
  normalizeCourseMatchName
} from '../../src/main/integrations/jwxt/merge'
import { upsertProviderCourse } from '../../src/main/storage/domain/courses'
import {
  JWXT_SESSION_STATUS_KEY,
  persistJwxtModulePayload
} from '../../src/main/storage/domain/jwxt'
import { upsertProviderExam } from '../../src/main/storage/domain/notes-notices-exams'
import { persistCoursesList } from '../../src/main/integrations/chaoxing/service/persistence'
import { currentSemesterLabel } from '../../src/main/storage/mappers'
import { migrateSchema } from '../../src/main/storage/migrations'
import { JWXT_SCHEDULE_CALIBRATION_VERSION, StudyNextStore } from '../../src/main/storage/store'
import { readWorkspaceSnapshot } from '../../src/mcp/reader'
import { visibleSnapshot } from '../../src/mcp/records'
import { resolveWorkspace } from '../../src/mcp/workspace'
import {
  computeJwxtGpaSummary,
  isJwxtUrlAllowed,
  maskStudentId,
  mergeEffectiveScheduleAdjustments,
  normalizeJwxtBaseUrl,
  normalizeJwxtLoginEntryUrl,
  normalizeJwxtTrustedDomains
} from '../../src/shared/jwxt-url'
import type {
  CourseSession,
  JwxtCourse,
  JwxtExam,
  JwxtGrade,
  JwxtNotice,
  JwxtProfile
} from '../../src/shared/types'
import { settingsPatchSchema } from '../../src/shared/validation'

const now = '2026-09-01T00:00:00.000Z'
const campusUrl =
  'http://jw.gzist.edu.cn/jwglxt/xtgl/index_initMenu.html?jsdm=xs&_t=1797309558779&echarts=1'
const baseUrl = 'http://jw.gzist.edu.cn/jwglxt'
const originalSchedule: CourseSession[] = [
  {
    id: 'original',
    weekday: 1,
    startTime: '08:00',
    endTime: '09:30',
    location: '在线',
    weeks: '1-10'
  }
]
const schedule: CourseSession[] = [
  {
    id: 'jwxt-session',
    weekday: 3,
    startTime: '10:00',
    endTime: '11:30',
    location: '教学楼 A101',
    weeks: '1-16'
  }
]
const profile: JwxtProfile = {
  studentName: '测试学生',
  studentIdMasked: '202301020312',
  college: '测试学院',
  major: '计算机',
  className: '一班',
  gradeYear: '2023',
  currentTerm: '2026-2027-1',
  statusLabel: '在读',
  updatedAt: now
}
const course: JwxtCourse = {
  courseKey: 'test-math',
  code: 'MATH',
  name: '高等 数学',
  teacher: '张 三',
  semester: '2026-2027-1',
  className: '一班',
  credit: 3,
  courseNature: '必修',
  schedule,
  semesterStart: '2026-08-31',
  maxWeek: 16,
  updatedAt: now
}
const grade: JwxtGrade = {
  id: 'test-grade',
  semester: '2026秋',
  courseCode: 'MATH',
  courseName: '高等数学',
  credit: 3,
  score: '90',
  numericScore: 90,
  gpa: 4,
  courseNature: '必修',
  examNature: '正常',
  passed: true,
  retake: false,
  components: [{ label: '期末', score: '92', weight: '60%' }],
  teacher: null,
  updatedAt: now
}
const exam: JwxtExam = {
  id: 'test-exam',
  semester: course.semester,
  courseName: course.name,
  title: '期末考试',
  startAt: '2026-12-15T02:00:00.000Z',
  endAt: '2026-12-15T04:00:00.000Z',
  location: 'A201',
  campus: '东校区',
  seatNumber: '05',
  mode: '闭卷',
  updatedAt: now
}
const notice: JwxtNotice = {
  id: 'test-notice',
  title: '测试通知',
  body: '开学安排',
  publishedAt: now,
  url: null,
  updatedAt: now
}
const adjustment = {
  id: 'swap',
  date: '2026-10-01',
  kind: 'swap',
  label: '补周一',
  sourceWeekday: 1,
  updatedAt: now
} as const
const progress = {
  id: 'core',
  category: '必修',
  requiredCredits: 30,
  earnedCredits: 15,
  inProgressCredits: 10,
  remainingCredits: 5,
  sortOrder: 1,
  updatedAt: now
}
const stores: StudyNextStore[] = []
const directories: string[] = []
function storeAt(path = ':memory:'): StudyNextStore {
  const store = new StudyNextStore(path)
  stores.push(store)
  return store
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('JWXT shared contracts', () => {
  it('normalizes campus HTTP, HTTPS and ZFSoft routes, and validates settings', () => {
    expect(normalizeJwxtBaseUrl(campusUrl)).toEqual({
      ok: true,
      baseUrl,
      origin: 'http://jw.gzist.edu.cn',
      hostname: 'jw.gzist.edu.cn',
      isHttp: true,
      adapterHint: 'zfsoft'
    })
    for (const route of ['xtgl', 'kbcx', 'cjcx', 'kwgl', 'xsxy', 'xsxxxggl']) {
      expect(
        normalizeJwxtBaseUrl(`https://jw.example.edu/tenant/jwglxt/${route}/query?key=ignored`)
      ).toMatchObject({
        ok: true,
        baseUrl: 'https://jw.example.edu/tenant/jwglxt',
        adapterHint: 'zfsoft'
      })
    }
    expect(normalizeJwxtBaseUrl('https://jw.example.edu/auth/login_slogin.html#s')).toMatchObject({
      baseUrl: 'https://jw.example.edu/auth',
      isHttp: false,
      adapterHint: 'zfsoft'
    })
    expect(normalizeJwxtBaseUrl('https://JW.example.edu:8443/portal///#s')).toMatchObject({
      baseUrl: 'https://jw.example.edu:8443/portal',
      isHttp: false,
      adapterHint: 'generic'
    })
    expect(
      settingsPatchSchema.parse({
        jwxtBaseUrl: campusUrl,
        jwxtTrustedDomains: [' CAS.Example.edu ', 'cas.example.edu'],
        jwxtAllowAgentAcademicRead: true,
        jwxtHideGrades: true
      })
    ).toEqual({
      jwxtBaseUrl: baseUrl,
      jwxtTrustedDomains: ['cas.example.edu'],
      jwxtAllowAgentAcademicRead: true,
      jwxtHideGrades: true
    })
    expect(settingsPatchSchema.parse({ jwxtBaseUrl: ' ' })).toEqual({ jwxtBaseUrl: '' })
    expect(settingsPatchSchema.safeParse({ jwxtTrustedDomains: ['*.example.edu'] }).success).toBe(
      false
    )
    expect(
      settingsPatchSchema.safeParse({
        jwxtTrustedDomains: Array.from({ length: 21 }, (_, i) => `sso${i}.example.edu`)
      }).success
    ).toBe(false)
  })

  it('rejects malformed/non-HTTP endpoints, userinfo, and link-local metadata', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/plain,test',
      'blob:https://jw.example.edu/s',
      'file:///C:/test',
      'ftp://jw.example.edu/',
      'https://user:pass@jw.example.edu',
      'https://@jw.example.edu',
      'https:///test',
      'https://bad-.example.edu',
      'https://jw.example.edu:0',
      'https://jw.example.edu:65536',
      'https://jw.example.edu:abc',
      'http://169.254.169.254/',
      'http://0xa9fea9fe/',
      'http://[::ffff:169.254.169.254]/',
      'http://jw.example.edu\\evil',
      'jw.example.edu'
    ]) {
      expect(normalizeJwxtBaseUrl(url), url).toMatchObject({ ok: false })
      expect(isJwxtUrlAllowed(url, baseUrl, ['example.edu']), url).toBe(false)
      expect(settingsPatchSchema.safeParse({ jwxtBaseUrl: url }).success, url).toBe(false)
    }
  })

  it('stores unified login entries with their service query and an exact host and port allowance', () => {
    const base = 'http://jw.gzist.edu.cn/jwglxt'
    const entry =
      'https://ids.gzist.edu.cn/lyuapServer/login?service=http://jw.gzist.edu.cn/sso/lyiotlogin'
    expect(normalizeJwxtLoginEntryUrl(entry + '#fragment')).toEqual({
      ok: true,
      url: entry,
      origin: 'https://ids.gzist.edu.cn',
      hostname: 'ids.gzist.edu.cn',
      isHttp: false
    })
    for (const raw of [
      'https://user@ids.gzist.edu.cn/login',
      'javascript:void(0)',
      'http://169.254.1.1/login',
      'https://invalid_host.example.edu/login',
      'https://ids.gzist.edu.cn/\\login',
      entry + '\n'
    ]) {
      expect(normalizeJwxtLoginEntryUrl(raw)).toMatchObject({ ok: false })
      expect(settingsPatchSchema.safeParse({ jwxtLoginEntryUrl: raw }).success).toBe(false)
    }
    expect(isJwxtUrlAllowed(base, base, [], entry)).toBe(true)
    expect(isJwxtUrlAllowed(entry, base, [], entry)).toBe(true)
    expect(isJwxtUrlAllowed('https://ids.gzist.edu.cn:8443/login', base, [], entry)).toBe(false)
    expect(isJwxtUrlAllowed('https://other.ids.gzist.edu.cn/login', base, [], entry)).toBe(false)
    expect(isJwxtUrlAllowed('https://unrelated.example.edu/login', base, [], entry)).toBe(false)
    expect(isJwxtUrlAllowed(entry, base, [], 'https://user@ids.gzist.edu.cn')).toBe(false)

    const store = storeAt()
    expect(store.getSettings().jwxtLoginEntryUrl).toBe('')
    expect(store.updateSettings({ jwxtLoginEntryUrl: entry + '#fragment' }).jwxtLoginEntryUrl).toBe(
      entry
    )
    expect(() => store.updateSettings({ jwxtLoginEntryUrl: entry + 'a'.repeat(2048) })).toThrow()
    expect(store.getSettings().jwxtLoginEntryUrl).toBe(entry)
  })

  it('allows only the configured host/port or explicitly trusted CAS/WebVPN domains', () => {
    expect(
      normalizeJwxtTrustedDomains([
        ' CAS.Example.EDU ',
        'cas.example.edu',
        '*.example.edu',
        'cas.example.edu/login',
        'user@cas.example.edu',
        'bad-.example.edu',
        '169.254.169.254',
        'webvpn.example.edu'
      ])
    ).toEqual(['cas.example.edu', 'webvpn.example.edu'])
    expect(
      normalizeJwxtTrustedDomains(Array.from({ length: 30 }, (_, i) => `s${i}.example.edu`))
    ).toHaveLength(20)
    const trusted = ['cas.example.edu', 'webvpn.example.edu']
    for (const url of [
      'http://jw.gzist.edu.cn/jwglxt/kbcx/index',
      'https://jw.gzist.edu.cn',
      'https://cas.example.edu/login',
      'http://sub.webvpn.example.edu:8443/login'
    ])
      expect(isJwxtUrlAllowed(url, baseUrl, trusted), url).toBe(true)
    for (const url of [
      'https://jw.gzist.edu.cn:8443',
      'https://other.jw.gzist.edu.cn',
      'https://jw.gzist.edu.cn.evil.example',
      'https://fakecas.example.edu',
      'https://webvpn.example.edu.evil.example'
    ])
      expect(isJwxtUrlAllowed(url, baseUrl, trusted), url).toBe(false)
    expect(isJwxtUrlAllowed('http://jw.example.edu:8443', 'https://jw.example.edu:8443', [])).toBe(
      true
    )
    expect(isJwxtUrlAllowed('https://jw.example.edu', 'https://jw.example.edu:8443', [])).toBe(
      false
    )
  })

  it('masks student numbers, calculates independent weighted denominators, and sorts semesters', () => {
    expect(maskStudentId(null)).toBeNull()
    expect(maskStudentId('   ')).toBeNull()
    expect(maskStudentId('123')).toBe('***')
    expect(maskStudentId('1234')).toBe('1***4')
    expect(maskStudentId('1234567')).toBe('12***67')
    expect(maskStudentId('202301020312')).toBe('2023****0312')
    const summary = computeJwxtGpaSummary([
      {
        ...grade,
        semester: '2027春',
        score: 'A',
        numericScore: null,
        credit: 2,
        gpa: 3,
        passed: null
      },
      {
        ...grade,
        semester: '2026-2027-2',
        score: '50',
        numericScore: null,
        credit: 1,
        gpa: null,
        passed: null,
        retake: true
      },
      grade,
      {
        ...grade,
        semester: '2025-2026 第二学期',
        credit: null,
        gpa: 100,
        passed: null,
        score: '待录入',
        numericScore: null
      }
    ])
    expect(summary).toMatchObject({
      weightedGpa: 3.6,
      weightedAverageScore: 80,
      totalCredits: 6,
      earnedCredits: 5,
      courseCount: 4,
      passedCount: 2,
      failedCount: 1,
      retakeCount: 1
    })
    expect(summary.bySemester[0]?.semester).toBe('2025-2026 第二学期')
    expect(summary.bySemester[1]?.semester).toBe('2026秋')
    expect(computeJwxtGpaSummary([])).toMatchObject({
      weightedAverageScore: null,
      weightedGpa: null
    })
  })

  it('normalizes semester and course labels and gives manual date adjustments precedence', () => {
    expect(normalizeCourseMatchName(' Ｃａｌｃ　１ ')).toBe('calc1')
    expect(normalizeCourseMatchName('C++')).not.toBe(normalizeCourseMatchName('C#'))
    expect(normalizeClassMatchName('程序设计基础-26计科10班(智能系统)', '程序设计基础')).toBe(
      normalizeClassMatchName('26计科10班(智能系统)', '程序设计基础')
    )
    expect(normalizeClassMatchName('程序设计基础-26计科10班(智能系统)-实践', '程序设计基础')).toBe(
      '26计科10班(智能系统)-实践'
    )
    expect(normalizeClassMatchName('程序设计基础', '程序设计基础')).toBe('程序设计基础')
    expect(normalizeCourseBaseName('职业生涯规划-GZIST')).toBe(
      normalizeCourseBaseName('职业生涯规划')
    )
    for (const variant of [
      '职业生涯规划-MOOC',
      '职业生涯规划-SPOC',
      '职业生涯规划-2026秋',
      '职业生涯规划（校本）',
      '职业生涯规划(校本)-MOOC'
    ]) {
      expect(normalizeCourseBaseName(variant)).toBe(normalizeCourseBaseName('职业生涯规划'))
    }
    for (const [distinct, base] of [
      ['高等数学Ⅰ（上）', '高等数学Ⅰ（下）'],
      ['体育Ⅰ（篮球）', '体育Ⅰ（足球）'],
      ['Python-Web', 'Python'],
      ['Python-AI', 'Python'],
      ['大学英语-III', '大学英语'],
      ['大学物理-A', '大学物理'],
      ['程序设计基础-实践', '程序设计基础']
    ] as const) {
      expect(normalizeCourseBaseName(distinct)).not.toBe(normalizeCourseBaseName(base))
    }
    for (const semester of ['2026-2027 第一学期', '2026秋', '2026-2027 秋季学期', '']) {
      expect(areSemestersCompatible('2026-2027-1', semester)).toBe(true)
    }
    for (const semester of ['2026-2027 第二学期', '2027春', '2026-2027 春季学期']) {
      expect(areSemestersCompatible('2026-2027-2', semester)).toBe(true)
      expect(areSemestersCompatible('2026-2027-1', semester)).toBe(false)
    }
    const manual = {
      id: 'manual',
      date: '2026-10-01',
      kind: 'swap',
      label: '补周五',
      sourceWeekday: 5,
      sourceWeek: 5
    } as const
    const imported = { id: 'remote', date: '2026-10-02', kind: 'holiday', label: '放假' } as const
    expect(
      mergeEffectiveScheduleAdjustments(
        [manual],
        [
          { ...imported, updatedAt: now },
          { ...imported, id: 'same-day', date: manual.date, updatedAt: now }
        ]
      )
    ).toEqual([manual, imported])
  })
})

describe('JWXT v4 storage and merge', () => {
  it('creates all new tables on fresh and legacy v3 workspaces without losing data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-jwxt-v3-'))
    directories.push(dir)
    const path = join(dir, 'workspace.sqlite')
    const db = new DatabaseSync(path)
    try {
      migrateSchema(db)
      db.exec(`
        ALTER TABLE courses DROP COLUMN credit;
        ALTER TABLE courses DROP COLUMN course_nature;
        ALTER TABLE courses DROP COLUMN schedule_source;
        ALTER TABLE exams DROP COLUMN location;
        ALTER TABLE exams DROP COLUMN campus;
        ALTER TABLE exams DROP COLUMN seat_number;
        ALTER TABLE exams DROP COLUMN jwxt_exam_id;
        DROP TABLE jwxt_profile; DROP TABLE jwxt_courses; DROP TABLE jwxt_course_links;
        DROP TABLE jwxt_grades; DROP TABLE jwxt_exams; DROP TABLE jwxt_notices;
        DROP TABLE jwxt_schedule_adjustments; DROP TABLE jwxt_academic_progress;
        PRAGMA user_version = 3;
      `)
      upsertProviderCourse(db, {
        externalId: 'legacy',
        name: '旧课程',
        teacher: '',
        sourceUrl: null
      })
    } finally {
      db.close()
    }
    const readOnly = new StudyNextStore(path, { readOnly: true })
    try {
      expect(readOnly.getJwxtSnapshot().courses).toEqual([])
      expect(readOnly.listCourses()[0]?.credit).toBeNull()
    } finally {
      readOnly.close()
    }
    const migrated = storeAt(path)
    expect(migrated.listCourses()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          externalId: 'legacy',
          credit: null,
          courseNature: null,
          scheduleSource: null
        })
      ])
    )
    for (const store of [migrated, storeAt()]) {
      expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(4)
      expect(
        store.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'jwxt_*'")
          .all()
      ).toHaveLength(8)
      expect(
        store.db
          .prepare('PRAGMA table_info(exams)')
          .all()
          .map(({ name }) => name)
      ).toEqual(expect.arrayContaining(['location', 'seat_number', 'campus']))
    }
  })

  it('independently persists all six modules and preserves cached data on unread, unavailable, and error', () => {
    const store = storeAt()
    expect(store.getSettings()).toMatchObject({
      jwxtBaseUrl: '',
      jwxtTrustedDomains: [],
      jwxtAllowAgentAcademicRead: false,
      jwxtHideGrades: false
    })
    store.updateSettings({
      jwxtBaseUrl: campusUrl,
      jwxtTrustedDomains: [' CAS.Example.edu ', 'cas.example.edu'],
      jwxtHideGrades: true
    })
    expect(store.getSettings()).toMatchObject({
      jwxtBaseUrl: baseUrl,
      jwxtTrustedDomains: ['cas.example.edu'],
      jwxtHideGrades: true
    })
    const initial = store.getJwxtSnapshot().status
    const result = store.persistJwxtSyncAndMerge(
      {
        schedule: { state: 'valid', data: { courses: [course], adjustments: [adjustment] } },
        grades: { state: 'valid', data: [grade] },
        exams: { state: 'valid', data: [exam] },
        notices: { state: 'valid', data: [notice] },
        academicProgress: { state: 'valid', data: [progress] },
        profile: { state: 'valid', data: profile }
      },
      { ...initial, authState: 'authenticated', warnings: ['token=private-token-value'] },
      now
    )
    expect(result).toMatchObject({
      profile: { ...profile, studentIdMasked: '2023****0312' },
      grades: [grade],
      courses: [course],
      academicProgress: [progress],
      exams: [exam],
      notices: [notice],
      adjustments: [adjustment]
    })
    expect(result.status).toMatchObject({
      configured: true,
      baseUrl,
      isHttp: true,
      authState: 'authenticated'
    })
    expect(result.status.warnings.join()).not.toContain('private-token-value')
    expect(Object.values(result.status.modules)).toEqual(
      Array.from({ length: 6 }, () => ({ state: 'valid', count: 1, updatedAt: now, message: null }))
    )
    expect(store.getBootstrap().jwxt).toEqual(store.getJwxtSnapshot())
    const partial = store.persistJwxtSyncAndMerge(
      {
        profile: { state: 'unread' },
        schedule: { state: 'unavailable' },
        grades: { state: 'error', message: 'token=private-token-value' },
        academicProgress: { state: 'empty' },
        exams: { state: 'empty' },
        notices: { state: 'empty' }
      },
      undefined,
      now
    )
    expect(partial).toMatchObject({
      profile: result.profile,
      courses: [course],
      grades: [grade],
      adjustments: [adjustment],
      academicProgress: [],
      exams: [],
      notices: []
    })
    expect(partial.status.modules.grades).toMatchObject({ state: 'error' })
    expect(partial.status.modules.grades.message).not.toContain('private-token-value')
    expect(store.listExams().some((row) => row.source === 'jwxt')).toBe(false)
    expect(store.listNotices().some((row) => row.source === 'jwxt')).toBe(false)
    store.persistJwxtSyncAndMerge({
      grades: { state: 'valid', data: [{ ...grade, score: '95', numericScore: 95 }] }
    })
    expect(store.getJwxtSnapshot().grades[0]?.score).toBe('95')
    store.setMeta(JWXT_SESSION_STATUS_KEY, 'invalid JSON')
    expect(store.getJwxtSnapshot().status.authState).toBe('unknown')
  })

  it('uses memory temp storage and clears all eight JWXT tables in a file-backed workspace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-jwxt-clear-'))
    directories.push(dir)
    const store = storeAt(join(dir, 'workspace.sqlite'))
    expect(store.db.prepare('PRAGMA temp_store').get()?.temp_store).toBe(2)

    store.persistJwxtSyncAndMerge({
      profile: { state: 'valid', data: profile },
      schedule: { state: 'valid', data: { courses: [course], adjustments: [adjustment] } },
      grades: { state: 'valid', data: [grade] },
      academicProgress: { state: 'valid', data: [progress] },
      exams: { state: 'valid', data: [exam] },
      notices: { state: 'valid', data: [notice] }
    })
    store.setJwxtCourseLink(course.courseKey, null, 'unlinked')

    const tables = [
      'jwxt_profile',
      'jwxt_courses',
      'jwxt_course_links',
      'jwxt_grades',
      'jwxt_academic_progress',
      'jwxt_exams',
      'jwxt_notices',
      'jwxt_schedule_adjustments'
    ]
    const rowCounts = () =>
      tables.map((table) => store.db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count)
    expect(rowCounts()).toEqual(tables.map(() => 1))

    store.clearJwxtData()
    expect(rowCounts()).toEqual(tables.map(() => 0))
    expect(store.getMeta(JWXT_SESSION_STATUS_KEY)).toBeNull()
  })

  it('auto-matches by semester/name and breaks ties by teacher without replacing provider entities', () => {
    const store = storeAt()
    const provider = (externalId: string, teacher: string, semester = '2026秋') =>
      upsertProviderCourse(store.db, {
        externalId,
        name: '高等数学',
        teacher,
        semester,
        schedule: originalSchedule,
        semesterStart: null,
        maxWeek: 10,
        sourceUrl: 'https://i.chaoxing.com/base'
      }).course
    const target = provider('one', '张三')
    const other = provider('two', '李四')
    const wrongSemester = provider('three', '张三', '2027春')
    store.db
      .prepare(
        `
      INSERT INTO tasks (id, title, course_id, priority, kind, status, due_at, created_at, updated_at)
      VALUES ('linked-task', '测试任务', ?, 'low', 'homework', 'todo', ?, ?, ?)
    `
      )
      .run(target.id, now, now, now)
    store.db
      .prepare(
        `
      INSERT INTO course_chapters (id, course_id, title, source, created_at, updated_at)
      VALUES ('linked-chapter', ?, '测试章节', 'chaoxing', ?, ?)
    `
      )
      .run(target.id, now, now)
    const offline = { ...course, courseKey: 'offline', name: '实验课' }
    persistJwxtModulePayload(store.db, {
      schedule: { state: 'valid', data: { courses: [course, offline] } }
    })
    applyJwxtMerge(store.db, now)
    const link = store.getJwxtSnapshot().links.find((row) => row.jwxtCourseKey === course.courseKey)
    expect(link).toMatchObject({ targetCourseId: target.id, matchMode: 'auto' })
    const merged = store.listCourses().find(({ id }) => id === target.id)
    expect(merged).toMatchObject({
      source: 'chaoxing',
      sourceUrl: target.sourceUrl,
      credit: 3,
      courseNature: '必修',
      scheduleSource: 'jwxt',
      schedule,
      maxWeek: 16,
      semesterStart: course.semesterStart
    })
    expect(
      store
        .listCourses()
        .filter(({ id }) => id === other.id || id === wrongSemester.id)
        .every((row) => row.scheduleSource === null)
    ).toBe(true)
    expect(store.getTask('linked-task')?.courseId).toBe(target.id)
    expect(store.listChapters().find(({ id }) => id === 'linked-chapter')?.courseId).toBe(target.id)
    const standalone = store.listCourses().find((row) => row.externalId === 'offline')
    expect(standalone).toMatchObject({
      source: 'jwxt',
      scheduleSource: 'jwxt',
      schedule,
      credit: 3
    })
    provider('one', '张三')
    expect(store.listCourses().find(({ id }) => id === target.id)?.schedule).toEqual(schedule)
    applyJwxtMerge(store.db, now)
    expect(store.listCourses().find((row) => row.externalId === 'offline')).toMatchObject({
      id: standalone?.id,
      color: standalone?.color
    })
    store.clearJwxtData()
    expect(store.listCourses().find(({ id }) => id === target.id)).toMatchObject({
      schedule: originalSchedule,
      semesterStart: null,
      maxWeek: 10,
      scheduleSource: null,
      credit: null
    })
    expect(store.listCourses().some((row) => row.source === 'jwxt')).toBe(false)
  })

  it('merges same-name same-teacher theory and practice classes by teaching class and cleans stale JWXT rows', () => {
    const store = storeAt()
    const provider = (externalId: string, className: string) =>
      upsertProviderCourse(store.db, {
        externalId,
        name: '程序设计基础',
        teacher: '王五',
        semester: '2026-2027-1',
        className,
        schedule: originalSchedule,
        semesterStart: null,
        maxWeek: 10,
        sourceUrl: 'https://i.chaoxing.com/base'
      }).course
    const jwxtCourse = (courseKey: string, className: string) => ({
      ...course,
      courseKey,
      name: '程序设计基础',
      teacher: '王五',
      semester: '2026-2027-1',
      className
    })
    const theory = jwxtCourse('jwxt-theory', '程序设计基础-26计科10班(智能系统)')
    const practice = jwxtCourse('jwxt-practice', '程序设计基础-26计科10班(智能系统)-实践')
    // The first sync runs before any platform course exists, so both teaching
    // classes were persisted as standalone JWXT projections.
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [theory, practice] } }
    })
    expect(
      store
        .listCourses()
        .filter((row) => row.source === 'jwxt')
        .map((row) => row.externalId)
        .sort()
    ).toEqual(['jwxt-practice', 'jwxt-theory'])
    const theoryProvider = provider('theory', '26计科10班(智能系统)')
    const practiceProvider = provider('practice', '26计科10班(智能系统)-实践')
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [theory, practice] } }
    })
    const links = store.getJwxtSnapshot().links
    expect(links.find((row) => row.jwxtCourseKey === 'jwxt-theory')).toMatchObject({
      targetCourseId: theoryProvider.id,
      matchMode: 'auto'
    })
    expect(links.find((row) => row.jwxtCourseKey === 'jwxt-practice')).toMatchObject({
      targetCourseId: practiceProvider.id,
      matchMode: 'auto'
    })
    for (const [id, teacher] of [
      [theoryProvider.id, '王五'],
      [practiceProvider.id, '王五']
    ] as const) {
      expect(store.getCourse(id)).toMatchObject({
        source: 'chaoxing',
        teacher,
        scheduleSource: 'jwxt',
        schedule
      })
    }
    // No notes, tasks, chapters or materials hang off the stale projections, so
    // mergeCourses drops them instead of leaving duplicate cards in the timetable.
    expect(store.listCourses().some((row) => row.source === 'jwxt')).toBe(false)
  })

  it('never guesses a teaching class when only one of two classes matches, in any input order', () => {
    const run = (order: readonly string[]) => {
      const store = storeAt()
      const provider = (externalId: string, className: string) =>
        upsertProviderCourse(store.db, {
          externalId,
          name: '程序设计基础',
          teacher: '王五',
          semester: '2026-2027-1',
          className,
          schedule: originalSchedule,
          semesterStart: null,
          maxWeek: 10,
          sourceUrl: null
        }).course
      const theoryProvider = provider('theory', '26计科10班(智能系统)')
      const practiceProvider = provider('practice', '26计科10班(智能系统)-实践')
      const byKey: Record<string, JwxtCourse> = {
        theory: {
          ...course,
          courseKey: 'jwxt-theory',
          name: '程序设计基础',
          teacher: '王五',
          semester: '2026-2027-1',
          className: '程序设计基础-26计科10班(智能系统)'
        },
        // A third teaching class that matches neither platform class name.
        extra: {
          ...course,
          courseKey: 'jwxt-extra',
          name: '程序设计基础',
          teacher: '王五',
          semester: '2026-2027-1',
          className: '程序设计基础-26计科10班(智能系统)-研讨'
        }
      }
      store.persistJwxtSyncAndMerge({
        schedule: { state: 'valid', data: { courses: order.map((key) => byKey[key]!) } }
      })
      const links = store.getJwxtSnapshot().links
      const standalone = store.listCourses().find((row) => row.externalId === 'jwxt-extra')
      return {
        theory: links.find((row) => row.jwxtCourseKey === 'jwxt-theory'),
        extra: links.find((row) => row.jwxtCourseKey === 'jwxt-extra'),
        theoryProvider: store.getCourse(theoryProvider.id),
        practiceProvider: store.getCourse(practiceProvider.id),
        standalone
      }
    }
    for (const order of [
      ['theory', 'extra'],
      ['extra', 'theory']
    ]) {
      const result = run(order)
      expect(result.theory).toMatchObject({ targetCourseId: result.theoryProvider?.id })
      expect(result.extra).toMatchObject({ targetCourseId: null, matchMode: 'auto' })
      expect(result.standalone).toMatchObject({ source: 'jwxt' })
      expect(result.theoryProvider?.scheduleSource).toBe('jwxt')
      // The practice class is never mis-bound to the unmatched teaching class.
      expect(result.practiceProvider).toMatchObject({
        scheduleSource: null,
        schedule: originalSchedule
      })
    }
  })

  it('falls back to a unique suffix-tolerant match and refuses every ambiguous or distinguishing name', () => {
    const run = (jwxtName: string, providerNames: readonly string[]) => {
      const store = storeAt()
      const providers = providerNames.map(
        (name, index) =>
          upsertProviderCourse(store.db, {
            externalId: `provider-${index}`,
            name,
            teacher: '李四',
            semester: '2026秋',
            schedule: originalSchedule,
            semesterStart: null,
            maxWeek: 10,
            sourceUrl: null
          }).course
      )
      store.persistJwxtSyncAndMerge({
        schedule: {
          state: 'valid',
          data: {
            courses: [
              {
                ...course,
                courseKey: 'jwxt-pass3',
                name: jwxtName,
                teacher: '张三',
                semester: '2026-2027-1'
              }
            ]
          }
        }
      })
      return {
        link: store.getJwxtSnapshot().links.find((row) => row.jwxtCourseKey === 'jwxt-pass3'),
        providers: providers.map((row) => store.getCourse(row.id)),
        standalone: store.listCourses().filter((row) => row.source === 'jwxt')
      }
    }

    const merged = run('职业生涯规划', ['职业生涯规划-GZIST'])
    expect(merged.link).toMatchObject({
      targetCourseId: merged.providers[0]?.id,
      matchMode: 'auto'
    })
    expect(merged.providers[0]).toMatchObject({ scheduleSource: 'jwxt', schedule })
    expect(merged.standalone).toEqual([])

    for (const [jwxtName, providerName] of [
      ['高等数学Ⅰ（上）', '高等数学Ⅰ（下）'],
      ['体育Ⅰ（篮球）', '体育Ⅰ（足球）'],
      ['Python', 'Python-Web'],
      ['Python', 'Python-AI'],
      ['大学英语', '大学英语-III'],
      ['大学物理', '大学物理-A'],
      ['Python', 'Python-OS'],
      ['Python', 'Python-DB'],
      ['Python', 'Python-EE'],
      ['Python', 'Python-CS'],
      ['Python', 'Python-Java'],
      ['Python', 'Python-I'],
      ['Python', 'Python-II']
    ] as const) {
      const result = run(jwxtName, [providerName])
      expect(result.link).toMatchObject({ targetCourseId: null })
      expect(result.providers[0]).toMatchObject({
        scheduleSource: null,
        schedule: originalSchedule
      })
      expect(result.standalone).toHaveLength(1)
    }

    const ambiguous = run('职业生涯规划', ['职业生涯规划-MOOC', '职业生涯规划-SPOC'])
    expect(ambiguous.link).toMatchObject({ targetCourseId: null })
    expect(ambiguous.providers.map((row) => row?.scheduleSource)).toEqual([null, null])
    expect(ambiguous.standalone).toHaveLength(1)
  })

  it('respects manual bindings, restores on unlink and target changes, and retains local tasks on stale courses', () => {
    const store = storeAt()
    const unipus = upsertProviderCourse(
      store.db,
      {
        externalId: 'unipus-test',
        name: '重命名课程',
        teacher: '',
        sourceUrl: null,
        schedule: originalSchedule,
        semesterStart: '2026-09-07',
        maxWeek: 12
      },
      'unipus'
    ).course
    const payload = { schedule: { state: 'valid', data: { courses: [course] } } } as const
    store.persistJwxtSyncAndMerge(payload)
    store.setJwxtCourseLink(course.courseKey, unipus.id, 'manual')
    store.persistJwxtSyncAndMerge(payload)
    expect(store.getJwxtSnapshot().links[0]).toMatchObject({
      targetCourseId: unipus.id,
      matchMode: 'manual'
    })
    expect(store.listCourses().find(({ id }) => id === unipus.id)?.schedule).toEqual(schedule)
    store.setJwxtCourseLink(course.courseKey, null, 'unlinked')
    store.persistJwxtSyncAndMerge(payload)
    expect(store.getJwxtSnapshot().links[0]).toMatchObject({
      targetCourseId: null,
      matchMode: 'unlinked'
    })
    expect(store.listCourses().find(({ id }) => id === unipus.id)).toMatchObject({
      schedule: originalSchedule,
      semesterStart: '2026-09-07',
      maxWeek: 12,
      scheduleSource: null
    })
    const offline = store.listCourses().find((row) => row.externalId === course.courseKey)
    expect(offline?.source).toBe('jwxt')
    store.db
      .prepare(
        `
      INSERT INTO tasks (id, title, course_id, priority, kind, status, due_at, created_at, updated_at)
      VALUES ('user-task', '保留任务', ?, 'low', 'homework', 'todo', ?, ?, ?)
    `
      )
      .run(offline?.id ?? null, now, now, now)
    store.persistJwxtSyncAndMerge({ schedule: { state: 'empty' } })
    expect(store.getJwxtSnapshot().courses).toEqual([])
    expect(store.getTask('user-task')?.courseId).toBe(offline?.id)
    expect(store.listCourses().find(({ id }) => id === offline?.id)).toBeDefined()
    store.clearJwxtData()
    expect(store.getTask('user-task')?.courseId).toBeNull()
    expect(store.getMeta(JWXT_SESSION_STATUS_KEY)).toBeNull()
    expect(store.getJwxtSnapshot().links).toEqual([])
  })

  it('deduplicates nearby exams, upserts separate exams, and preserves the notice read state', () => {
    const store = storeAt()
    const provider = upsertProviderExam(store.db, {
      externalId: 'provider-exam',
      title: '线上考试',
      courseName: '高等数学',
      startAt: '2026-12-15T00:00:00.000Z',
      sourceUrl: 'https://i.chaoxing.com/exam'
    }).exam
    const offline = { ...exam, id: 'offline-exam', startAt: '2026-12-15T08:00:00.000Z' }
    store.persistJwxtSyncAndMerge({
      exams: { state: 'valid', data: [exam, offline] },
      notices: { state: 'valid', data: [notice] }
    })
    expect(store.listExams().find(({ id }) => id === provider.id)).toMatchObject({
      source: 'chaoxing',
      sourceUrl: provider.sourceUrl,
      location: 'A201',
      campus: '东校区',
      seatNumber: '05'
    })
    expect(store.listExams().filter((row) => row.source === 'jwxt')).toEqual([
      expect.objectContaining({
        externalId: 'jwxt:offline-exam',
        location: 'A201',
        seatNumber: '05'
      })
    ])
    const first = store.listNotices().find((row) => row.source === 'jwxt')
    store.db.prepare('UPDATE app_notices SET is_read = 1 WHERE id = ?').run(first?.id ?? '')
    store.persistJwxtSyncAndMerge({
      notices: { state: 'valid', data: [{ ...notice, title: '更新后通知' }] }
    })
    expect(store.listNotices().find((row) => row.source === 'jwxt')).toMatchObject({
      id: first?.id,
      title: '更新后通知',
      read: true
    })
    store.clearJwxtData()
    expect(store.listExams()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: provider.id,
          location: null,
          seatNumber: null,
          sourceUrl: provider.sourceUrl
        })
      ])
    )
    expect(store.listExams().some((row) => row.source === 'jwxt')).toBe(false)
    expect(store.listNotices().some((row) => row.source === 'jwxt')).toBe(false)
  })

  it('rolls back cache writes and projections together when merge fails', () => {
    const store = storeAt()
    store.db.exec(`
      CREATE TRIGGER fail_jwxt_projection BEFORE INSERT ON courses
      WHEN NEW.source = 'jwxt' BEGIN SELECT RAISE(ABORT, 'forced test failure'); END;
    `)
    expect(() =>
      store.persistJwxtSyncAndMerge({
        schedule: { state: 'valid', data: { courses: [course] } },
        grades: { state: 'valid', data: [grade] }
      })
    ).toThrow('forced test failure')
    expect(store.getJwxtSnapshot()).toMatchObject({ courses: [], grades: [] })
    expect(store.getMeta(JWXT_SESSION_STATUS_KEY)).toBeNull()
  })

  it('does not expose JWXT-generated records or linked schedule/seat details through existing MCP reads without opt-in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-jwxt-agent-'))
    directories.push(dir)
    const store = storeAt(join(dir, 'workspaces', 'local.sqlite'))
    const provider = upsertProviderCourse(store.db, {
      externalId: 'provider-course',
      name: course.name,
      teacher: course.teacher,
      semester: course.semester,
      schedule: originalSchedule,
      semesterStart: null,
      maxWeek: 10,
      sourceUrl: null
    }).course
    const providerExam = upsertProviderExam(store.db, {
      externalId: 'provider-exam',
      title: exam.title,
      courseName: exam.courseName,
      startAt: exam.startAt
    }).exam
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: { courses: [course, { ...course, courseKey: 'offline', name: '离线课程' }] }
      },
      exams: { state: 'valid', data: [exam] },
      notices: { state: 'valid', data: [notice] }
    })
    const read = () => visibleSnapshot(readWorkspaceSnapshot(resolveWorkspace(dir)), false)
    const hidden = read()
    expect(hidden.courses.some((row) => row.source === 'jwxt')).toBe(false)
    expect(hidden.notices.some((row) => row.source === 'jwxt')).toBe(false)
    expect(hidden.courses.find(({ id }) => id === provider.id)).toMatchObject({
      schedule: originalSchedule,
      semesterStart: null,
      maxWeek: 10,
      scheduleSource: null,
      credit: null
    })
    expect(hidden.exams.find(({ id }) => id === providerExam.id)?.seatNumber).toBeNull()
    store.updateSettings({ jwxtAllowAgentAcademicRead: true })
    const visible = read()
    expect(visible.courses.some((row) => row.source === 'jwxt')).toBe(true)
    expect(visible.notices.some((row) => row.source === 'jwxt')).toBe(true)
    expect(visible.courses.find(({ id }) => id === provider.id)?.schedule).toEqual(schedule)
    expect(visible.exams.find(({ id }) => id === providerExam.id)?.seatNumber).toBe(exam.seatNumber)
  })

  it('exports no JWXT settings, academic records, or student identifiers', () => {
    const store = storeAt()
    store.updateSettings({
      jwxtBaseUrl: campusUrl,
      jwxtLoginEntryUrl: 'https://ids.example.edu/login?service=private-callback',
      jwxtTrustedDomains: ['cas.example.edu'],
      jwxtAllowAgentAcademicRead: true,
      jwxtHideGrades: true
    })
    store.persistJwxtSyncAndMerge({
      profile: { state: 'valid', data: profile },
      grades: { state: 'valid', data: [grade] },
      schedule: {
        state: 'valid',
        data: { courses: [{ ...course, courseKey: profile.studentIdMasked ?? '' }] }
      }
    })
    const standalone = store.listCourses().find((row) => row.source === 'jwxt')
    store.db
      .prepare(
        `
      INSERT INTO tasks (id, title, course_id, priority, kind, status, due_at, created_at, updated_at)
      VALUES ('backup-user-task', '保留个人任务', ?, 'low', 'homework', 'todo', ?, ?, ?)
    `
      )
      .run(standalone?.id ?? null, now, now, now)
    const backup = JSON.stringify(store.exportPersonalBackup('1.0.0'))
    expect(backup).toContain('保留个人任务')
    for (const secret of [
      'jwxtBaseUrl',
      'jwxtLoginEntryUrl',
      'ids.example.edu',
      'private-callback',
      'jwxtTrustedDomains',
      'jwxtAllowAgentAcademicRead',
      'jwxtHideGrades',
      'jwxt_profile',
      'jwxt_grades',
      'jwxt_academic_progress',
      'jw.gzist.edu.cn',
      'cas.example.edu',
      '202301020312',
      '2023****0312',
      '测试学生',
      'test-grade'
    ])
      expect(backup).not.toContain(secret)
  })

  it('preserves or inherits semester_start when JWXT omits it and self-heals wiped links', () => {
    const store = storeAt()
    const provider = upsertProviderCourse(store.db, {
      externalId: 'math-provider',
      name: '高等数学',
      teacher: '张三',
      semester: '2026秋',
      schedule: originalSchedule,
      semesterStart: '2026-08-31',
      maxWeek: 10,
      sourceUrl: null
    }).course
    const undated = { ...course, semesterStart: null }
    const standaloneUndated = {
      ...course,
      courseKey: 'offline-undated',
      name: '独立无日期课程',
      semester: '2026-2027-1',
      semesterStart: null
    }
    const payload = {
      schedule: { state: 'valid', data: { courses: [undated, standaloneUndated] } }
    } as const
    store.persistJwxtSyncAndMerge(payload)
    expect(store.getCourse(provider.id)?.semesterStart).toBe('2026-08-31')
    const standalone = () => store.listCourses().find((row) => row.externalId === 'offline-undated')
    expect(standalone()?.semesterStart).toBe('2026-08-31')

    // Simulate the historical bug that wiped the linked course's semester_start to NULL.
    store.db.prepare('UPDATE courses SET semester_start = NULL WHERE id = ?').run(provider.id)
    store.persistJwxtSyncAndMerge(payload)
    expect(store.getCourse(provider.id)?.semesterStart).toBe('2026-08-31')

    store.clearJwxtData()
    expect(store.getCourse(provider.id)).toMatchObject({
      schedule: originalSchedule,
      semesterStart: '2026-08-31',
      scheduleSource: null
    })
  })

  it('keeps exam identity and linked study notes across display-title changes', () => {
    const store = storeAt()
    const legacyExam: JwxtExam = {
      id: jwxtRowKey(
        '2026-2027-1',
        '高等数学',
        '期末考',
        '2026-12-28T01:00:00.000Z',
        'A101',
        '闭卷'
      ),
      semester: '2026-2027-1',
      courseName: '高等数学',
      title: '期末考',
      startAt: '2026-12-28T01:00:00.000Z',
      endAt: '2026-12-28T03:00:00.000Z',
      location: 'A101',
      campus: null,
      seatNumber: null,
      mode: '闭卷',
      updatedAt: now
    }
    store.persistJwxtSyncAndMerge({ exams: { state: 'valid', data: [legacyExam] } })
    const synced = store.listExams().find((row) => row.source === 'jwxt')
    expect(synced).toMatchObject({ externalId: 'jwxt:' + legacyExam.id, title: '期末考' })
    const note = store.createStudyNote({
      courseId: null,
      examId: synced?.id ?? null,
      title: '考前复习笔记',
      content: '重点公式',
      kind: 'review',
      tags: []
    })
    const [reparsed] = parseZfsoftExamsResponse(
      {
        items: [
          {
            kcmc: '高等数学',
            ksmc: '期末考',
            xnm: 2026,
            xqm: 3,
            kssj: '2026-12-28(09:00-11:00)',
            cdmc: 'A101',
            ksfs: '闭卷'
          }
        ]
      },
      now
    )
    expect(reparsed).toMatchObject({ id: legacyExam.id, title: '高等数学 · 期末考' })
    store.persistJwxtSyncAndMerge({ exams: { state: 'valid', data: [reparsed!] } })
    expect(store.listExams().filter((row) => row.source === 'jwxt')).toEqual([
      expect.objectContaining({ id: synced?.id, title: '高等数学 · 期末考' })
    ])
    expect(store.getStudyNote(note.id)?.examId).toBe(synced?.id)
  })

  it('inherits semester_start from previously persisted standalone JWXT courses', () => {
    const store = storeAt()
    const first = {
      ...course,
      courseKey: 'offline-first',
      name: '独立课程A',
      semesterStart: '2026-08-31'
    }
    const second = {
      ...course,
      courseKey: 'offline-second',
      name: '独立课程B',
      semesterStart: null
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [first] } }
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'offline-first')?.semesterStart
    ).toBe('2026-08-31')
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: { courses: [{ ...first, semesterStart: null }, second] }
      }
    })
    const courses = store.listCourses()
    expect(courses.find((row) => row.externalId === 'offline-first')?.semesterStart).toBe(
      '2026-08-31'
    )
    expect(courses.find((row) => row.externalId === 'offline-second')?.semesterStart).toBe(
      '2026-08-31'
    )
  })

  it('uses restored semester_start instead of stale pre-restore target dates when rematching', () => {
    const store = storeAt()
    const provider = upsertProviderCourse(store.db, {
      externalId: 'math-provider-restore',
      name: '高等数学',
      teacher: '张三',
      semester: '2026-2027-1',
      schedule: originalSchedule,
      semesterStart: '2026-08-31',
      maxWeek: 10,
      sourceUrl: null
    }).course
    const courseA = {
      ...course,
      courseKey: 'jwxt-a',
      name: '高等数学',
      teacher: '张三',
      semesterStart: '2026-09-07',
      maxWeek: 16
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [courseA] } }
    })
    expect(store.getCourse(provider.id)).toMatchObject({
      scheduleSource: 'jwxt',
      semesterStart: '2026-09-07'
    })
    const courseB = {
      ...course,
      courseKey: 'jwxt-b',
      name: '高等数学',
      teacher: '张三',
      semesterStart: null,
      maxWeek: 16
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [courseB] } }
    })
    expect(store.getCourse(provider.id)).toMatchObject({
      scheduleSource: 'jwxt',
      semesterStart: '2026-08-31',
      maxWeek: 16
    })
    expect(store.getJwxtSnapshot().links[0]).toMatchObject({
      jwxtCourseKey: 'jwxt-b',
      targetCourseId: provider.id
    })
  })

  it('does not let a cross-semester manual link vote or inherit semester starts across terms', () => {
    const store = storeAt()
    const historical = upsertProviderCourse(store.db, {
      externalId: 'historical-math',
      name: '高等数学',
      teacher: '',
      semester: '2025-2026-1',
      schedule: originalSchedule,
      semesterStart: '2025-09-01',
      maxWeek: 18,
      sourceUrl: null
    }).course
    const manualCourse = {
      ...course,
      courseKey: 'jwxt-2026',
      name: '高等数学',
      teacher: '',
      semester: '2026-2027-1',
      semesterStart: null,
      maxWeek: 16
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [manualCourse] } }
    })
    store.setJwxtCourseLink(manualCourse.courseKey, historical.id, 'manual')
    expect(store.getCourse(historical.id)?.scheduleSource).toBe('jwxt')
    store.db.prepare('UPDATE courses SET semester_start = NULL WHERE id = ?').run(historical.id)
    const standalone = {
      ...course,
      courseKey: 'jwxt-undated',
      name: '独立无日期课程',
      teacher: '',
      semester: '2026-2027-1',
      semesterStart: null
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [manualCourse, standalone] } }
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'jwxt-undated')?.semesterStart
    ).toBeNull()
    expect(store.getCourse(historical.id)?.semesterStart).toBeNull()
  })

  it('uses the majority valid semester_start per normalized term with latest-date tie-break', () => {
    const store = storeAt()
    const addProvider = (externalId: string, name: string, semesterStart: string) =>
      upsertProviderCourse(store.db, {
        externalId,
        name,
        teacher: '',
        semester: '2026-2027-1',
        schedule: [],
        semesterStart,
        maxWeek: 18,
        sourceUrl: null
      }).course
    addProvider('a', '其他课程A', '2026-08-31')
    addProvider('b', '其他课程B', '2026-08-31')
    addProvider('c', '其他课程C', '2026-09-07')
    const undatedStandalone = {
      ...course,
      courseKey: 'offline-majority',
      name: '独立统计课程',
      semester: '2026-2027 秋季学期',
      semesterStart: null
    }
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [undatedStandalone] } }
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'offline-majority')?.semesterStart
    ).toBe('2026-08-31')

    const tieStore = storeAt()
    const addTieProvider = (externalId: string, name: string, semesterStart: string) =>
      upsertProviderCourse(tieStore.db, {
        externalId,
        name,
        teacher: '',
        semester: '2026-2027-1',
        schedule: [],
        semesterStart,
        maxWeek: 18,
        sourceUrl: null
      }).course
    addTieProvider('a', '其他课程A', '2026-08-31')
    addTieProvider('b', '其他课程B', '2026-09-07')
    tieStore.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            {
              ...course,
              courseKey: 'offline-tie',
              name: '独立平票课程',
              semester: '2026-2027 秋季学期',
              semesterStart: null
            }
          ]
        }
      }
    })
    expect(
      tieStore.listCourses().find((row) => row.externalId === 'offline-tie')?.semesterStart
    ).toBe('2026-09-07')
  })
})

describe('JWXT cross-source campus bell calibration', () => {
  const session = (
    id: string,
    weekday: CourseSession['weekday'],
    startTime: string,
    endTime: string,
    weeks = '1-16',
    location = '教学楼'
  ): CourseSession => ({ id, weekday, startTime, endTime, weeks, location })

  const addProvider = (
    store: StudyNextStore,
    externalId: string,
    name: string,
    schedule: CourseSession[],
    semester = '2026-2027-1',
    semesterStart: string | null = null
  ) =>
    upsertProviderCourse(store.db, {
      externalId,
      name,
      teacher: '',
      semester,
      schedule,
      semesterStart,
      maxWeek: 16,
      sourceUrl: null
    }).course

  const jwxtCourse = (
    courseKey: string,
    name: string,
    sessions: CourseSession[],
    semester = '2026-2027-1'
  ): JwxtCourse => ({
    ...course,
    courseKey,
    code: courseKey,
    name,
    teacher: '',
    semester,
    className: '测试班',
    schedule: sessions
  })

  const times = (schedule: CourseSession[] | undefined) =>
    schedule?.map((item) => [item.weekday, item.startTime, item.endTime])

  it('calibrates default JWXT periods from matched provider schedules, including cross-period and standalone courses', () => {
    const store = storeAt()
    const mathOriginal = [
      session('math-1', 1, '08:20', '10:00', '1-8', '线上'),
      session('math-2', 3, '10:20', '12:00', '1-8', '线上')
    ]
    const physicsOriginal = [session('physics-1', 5, '18:40', '20:00', '1-8', '线上')]
    const spanOriginal = [
      session('span-1', 2, '08:20', '10:00', '1-8', '线上'),
      session('span-2', 2, '10:20', '12:00', '1-8', '线上'),
      session('span-3', 4, '08:20', '17:40', '1-8', '线上')
    ]
    const math = addProvider(store, 'math-provider', '高等数学', mathOriginal)
    const physics = addProvider(store, 'physics-provider', '大学物理', physicsOriginal)
    const span = addProvider(store, 'span-provider', '跨节课程', spanOriginal)
    const jwxtMath = jwxtCourse('jwxt-math', '高等数学', [
      session('m-1', 1, '08:00', '09:40'),
      session('m-2', 3, '10:00', '11:40')
    ])
    const jwxtPhysics = jwxtCourse('jwxt-physics', '大学物理', [
      session('p-1', 5, '19:00', '20:40')
    ])
    const jwxtSpan = jwxtCourse('jwxt-span', '跨节课程', [
      session('s-1', 2, '08:00', '11:40'),
      session('s-2', 4, '08:00', '17:40')
    ])
    const standalone = jwxtCourse('jwxt-standalone', '独立教务课程', [
      session('o-1', 6, '08:00', '09:40'),
      session('o-2', 7, '19:00', '20:40')
    ])
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: { courses: [jwxtMath, jwxtPhysics, jwxtSpan, standalone] }
      }
    })
    expect(times(store.getCourse(math.id)?.schedule)).toEqual([
      [1, '08:20', '10:00'],
      [3, '10:20', '12:00']
    ])
    expect(times(store.getCourse(physics.id)?.schedule)).toEqual([[5, '18:40', '20:00']])
    expect(times(store.getCourse(span.id)?.schedule)).toEqual([
      [2, '08:20', '12:00'],
      [4, '08:20', '17:40']
    ])
    expect(
      times(store.listCourses().find((row) => row.externalId === 'jwxt-standalone')?.schedule)
    ).toEqual([
      [6, '08:20', '10:00'],
      [7, '18:40', '20:00']
    ])
    expect(
      times(store.getJwxtSnapshot().courses.find((row) => row.courseKey === 'jwxt-span')?.schedule)
    ).toEqual([
      [2, '08:00', '11:40'],
      [4, '08:00', '17:40']
    ])
    const previous = store.db
      .prepare(
        'SELECT previous_schedule_json AS previous FROM jwxt_course_links WHERE jwxt_course_key = ?'
      )
      .get('jwxt-math') as { previous: string } | undefined
    expect(JSON.parse(previous?.previous ?? 'null')).toEqual(mathOriginal)
  })

  it('calibrates a second campus bell schedule without configuration', () => {
    const store = storeAt()
    const first = addProvider(store, 'c1', '课程一', [session('c1-1', 1, '08:30', '10:05')])
    const second = addProvider(store, 'c2', '课程二', [session('c2-1', 2, '14:30', '16:05')])
    const third = addProvider(store, 'c3', '课程三', [session('c3-1', 3, '19:30', '21:05')])
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            jwxtCourse('jwxt-c1', '课程一', [session('j1', 1, '08:00', '09:40')]),
            jwxtCourse('jwxt-c2', '课程二', [session('j2', 2, '14:00', '15:40')]),
            jwxtCourse('jwxt-c3', '课程三', [session('j3', 3, '19:00', '20:40')]),
            jwxtCourse('jwxt-standalone', '独立课程', [session('j4', 4, '14:00', '15:40')])
          ]
        }
      }
    })
    expect(times(store.getCourse(first.id)?.schedule)).toEqual([[1, '08:30', '10:05']])
    expect(times(store.getCourse(second.id)?.schedule)).toEqual([[2, '14:30', '16:05']])
    expect(times(store.getCourse(third.id)?.schedule)).toEqual([[3, '19:30', '21:05']])
    expect(
      times(store.listCourses().find((row) => row.externalId === 'jwxt-standalone')?.schedule)
    ).toEqual([[4, '14:30', '16:05']])
  })

  it('keeps calibration idempotent across three repeated sync and merge passes', () => {
    const store = storeAt()
    const original = [
      session('math-1', 1, '08:20', '10:00', '1-8', '线上'),
      session('math-2', 3, '10:20', '12:00', '1-8', '线上')
    ]
    const math = addProvider(store, 'math-provider', '高等数学', original)
    const jwxtMath = jwxtCourse('jwxt-math', '高等数学', [
      session('m-1', 1, '08:00', '09:40'),
      session('m-2', 3, '10:00', '11:40')
    ])
    const standalone = jwxtCourse('jwxt-standalone', '独立教务课程', [
      session('o-1', 6, '08:00', '09:40')
    ])
    const payload = {
      schedule: {
        state: 'valid' as const,
        data: { courses: [jwxtMath, standalone] }
      }
    }
    const snapshots: unknown[] = []
    for (let pass = 0; pass < 3; pass += 1) {
      store.persistJwxtSyncAndMerge(payload)
      snapshots.push({
        merged: store.getCourse(math.id)?.schedule.map(({ id, weekday, startTime, endTime }) => ({
          id,
          weekday,
          startTime,
          endTime
        })),
        standalone: store
          .listCourses()
          .find((row) => row.externalId === 'jwxt-standalone')
          ?.schedule.map(({ id, weekday, startTime, endTime }) => ({
            id,
            weekday,
            startTime,
            endTime
          }))
      })
    }
    expect(snapshots[1]).toEqual(snapshots[0])
    expect(snapshots[2]).toEqual(snapshots[1])
    expect(snapshots[2]).toEqual({
      merged: [
        { id: 'm-1', weekday: 1, startTime: '08:20', endTime: '10:00' },
        { id: 'm-2', weekday: 3, startTime: '10:20', endTime: '12:00' }
      ],
      standalone: [{ id: 'o-1', weekday: 6, startTime: '08:20', endTime: '10:00' }]
    })
    const previous = store.db
      .prepare(
        'SELECT previous_schedule_json AS previous FROM jwxt_course_links WHERE jwxt_course_key = ?'
      )
      .get('jwxt-math') as { previous: string } | undefined
    expect(JSON.parse(previous?.previous ?? 'null')).toEqual(original)
  })

  it('does not let cross-semester manual links pollute the current semester calibration', () => {
    const store = storeAt()
    const historical = addProvider(
      store,
      'historical',
      '历史课程',
      [session('h-1', 1, '09:00', '10:40')],
      '2025-2026-1'
    )
    const jwxtHistory = jwxtCourse('jwxt-history', '历史课程', [
      session('jh-1', 1, '08:00', '09:40')
    ])
    const standalone = jwxtCourse('jwxt-current-standalone', '当前独立课程', [
      session('jc-1', 1, '08:00', '09:40')
    ])
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [jwxtHistory] } }
    })
    store.setJwxtCourseLink(jwxtHistory.courseKey, historical.id, 'manual')
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [jwxtHistory, standalone] } }
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'jwxt-current-standalone')?.schedule[0]
    ).toMatchObject({ startTime: '08:00', endTime: '09:40' })
  })

  it('keeps default periods for pure JWXT courses without provider references', () => {
    const store = storeAt()
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            jwxtCourse('jwxt-pure', '纯教务课程', [
              session('pure-1', 1, '08:00', '09:40'),
              session('pure-2', 2, '14:00', '15:40')
            ])
          ]
        }
      }
    })
    expect(store.listCourses().find((row) => row.externalId === 'jwxt-pure')?.schedule).toEqual([
      expect.objectContaining({ weekday: 1, startTime: '08:00', endTime: '09:40' }),
      expect.objectContaining({ weekday: 2, startTime: '14:00', endTime: '15:40' })
    ])
  })

  it('never overrides official JWXT clocks or lets them vote in calibration', () => {
    const store = storeAt()
    const officialProvider = addProvider(store, 'official-provider', '官方课程', [
      session('op-1', 1, '08:20', '10:00', '1-16', '线上')
    ])
    const rowProvider = addProvider(store, 'row-provider', '行内课程', [
      session('rp-1', 2, '08:20', '10:00', '1-16', '线上')
    ])
    const parsed = parseZfsoftScheduleResponse(
      {
        jcList: [
          { jcdm: '1', kssj: '08:00', jssj: '08:45' },
          { jcdm: '2', kssj: '08:55', jssj: '09:40' },
          { jcdm: '3', kssj: '10:00', jssj: '10:45' },
          { jcdm: '4', kssj: '10:55', jssj: '11:40' }
        ],
        kbList: [
          {
            kcmc: '官方课程',
            kch: 'O1',
            jxb_id: 'o1',
            xqj: 1,
            jcs: '1-2',
            zcd: '1-16周',
            cdmc: '教学楼'
          },
          {
            kcmc: '行内课程',
            kch: 'O2',
            jxb_id: 'o2',
            xqj: 2,
            jcs: '1-2',
            zcd: '1-16周',
            cdmc: '教学楼',
            kssj: '08:00',
            jssj: '09:40'
          }
        ]
      },
      now,
      '2026-2027-1'
    )
    expect(parsed.courses).toHaveLength(2)
    expect(parsed.courses.every((row) => row.schedule[0]?.timeSource === 'official')).toBe(true)
    const standalone = jwxtCourse('jwxt-official-standalone', '独立默认课程', [
      session('os-1', 1, '08:00', '09:40')
    ])
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [...parsed.courses, standalone] } }
    })
    expect(times(store.getCourse(officialProvider.id)?.schedule)).toEqual([[1, '08:00', '09:40']])
    expect(times(store.getCourse(rowProvider.id)?.schedule)).toEqual([[2, '08:00', '09:40']])
    expect(
      times(
        store.listCourses().find((row) => row.externalId === 'jwxt-official-standalone')?.schedule
      )
    ).toEqual([[1, '08:00', '09:40']])
    expect(store.getCourse(officialProvider.id)?.schedule[0]).not.toHaveProperty('timeSource')
    const persisted = store.getJwxtSnapshot().courses.find((row) => row.name === '官方课程')
    expect(persisted?.schedule[0]).toMatchObject({
      startTime: '08:00',
      endTime: '09:40',
      timeSource: 'official'
    })
  })

  it('rejects ambiguous same-day JWXT periods that compete for one provider slot', () => {
    const store = storeAt()
    const provider = addProvider(store, 'ambiguous-provider', '歧义课程', [
      session('ap-1', 1, '08:25', '09:10', '1-16')
    ])
    const ambiguous = jwxtCourse('jwxt-ambiguous', '歧义课程', [
      session('am-1', 1, '08:00', '08:45', '1-16'),
      session('am-2', 1, '08:55', '09:40', '1-16')
    ])
    const standalone = jwxtCourse('jwxt-ambiguous-other', '其他默认课程', [
      session('ao-1', 1, '08:00', '08:45', '1-16')
    ])
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [ambiguous, standalone] } }
    })
    expect(times(store.getCourse(provider.id)?.schedule)).toEqual([
      [1, '08:00', '08:45'],
      [1, '08:55', '09:40']
    ])
    expect(
      times(store.listCourses().find((row) => row.externalId === 'jwxt-ambiguous-other')?.schedule)
    ).toEqual([[1, '08:00', '08:45']])
  })

  it('matches one of two adjacent JWXT periods when disjoint weeks remove ambiguity', () => {
    const store = storeAt()
    const provider = addProvider(store, 'week-provider', '周次课程', [
      session('wp-1', 1, '08:25', '09:10', '4')
    ])
    const weekly = jwxtCourse('jwxt-weekly', '周次课程', [
      session('wm-1', 1, '08:00', '08:45', '4'),
      session('wm-2', 1, '08:55', '09:40', '5')
    ])
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [weekly] } }
    })
    expect(times(store.getCourse(provider.id)?.schedule)).toEqual([
      [1, '08:25', '09:10'],
      [1, '08:55', '09:40']
    ])
  })

  it('recalibrates existing local workspaces on open without network access', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-jwxt-calibration-'))
    directories.push(dir)
    const path = join(dir, 'workspace.sqlite')
    const original = [session('orig-1', 1, '08:20', '10:00', '1-16', '线上')]
    const legacy = [session('m-1', 1, '08:00', '09:40')]
    let providerId = ''
    const initial = new StudyNextStore(path)
    try {
      const provider = addProvider(initial, 'math-provider', '高等数学', original)
      providerId = provider.id
      const jwxt = jwxtCourse('jwxt-math', '高等数学', legacy)
      const standalone = jwxtCourse('jwxt-standalone', '独立课程', [
        session('s-1', 2, '08:00', '09:40')
      ])
      initial.persistJwxtSyncAndMerge({
        schedule: { state: 'valid', data: { courses: [jwxt, standalone] } }
      })
      initial.db
        .prepare('UPDATE courses SET schedule_json = ?, schedule_source = ? WHERE id = ?')
        .run(JSON.stringify(legacy), 'jwxt', providerId)
      initial.db
        .prepare(
          "UPDATE courses SET schedule_json = ?, schedule_source = 'jwxt' WHERE source = 'jwxt'"
        )
        .run(JSON.stringify([session('s-1', 2, '08:00', '09:40')]))
      const previous = initial.db
        .prepare(
          'SELECT previous_schedule_json AS previous FROM jwxt_course_links WHERE jwxt_course_key = ?'
        )
        .get('jwxt-math') as { previous: string } | undefined
      expect(JSON.parse(previous?.previous ?? 'null')).toEqual(original)
      initial.db.prepare("DELETE FROM app_meta WHERE key = 'jwxt_schedule_calibration_v'").run()
    } finally {
      initial.close()
    }

    const reopened = storeAt(path)
    expect(times(reopened.getCourse(providerId)?.schedule)).toEqual([[1, '08:20', '10:00']])
    expect(
      times(reopened.listCourses().find((row) => row.externalId === 'jwxt-standalone')?.schedule)
    ).toEqual([[2, '08:20', '10:00']])
    expect(reopened.getMeta('jwxt_schedule_calibration_v')).toBe(JWXT_SCHEDULE_CALIBRATION_VERSION)
  })

  it('reapplies calibration when chaoxing schedule arrives after a JWXT sync', () => {
    const store = storeAt()
    const semester = currentSemesterLabel()
    const standalone = jwxtCourse(
      'jwxt-order',
      '同步顺序课程',
      [session('order-1', 1, '08:00', '09:40')],
      semester
    )
    store.persistJwxtSyncAndMerge({
      schedule: { state: 'valid', data: { courses: [standalone] } }
    })
    expect(
      times(store.listCourses().find((row) => row.externalId === 'jwxt-order')?.schedule)
    ).toEqual([[1, '08:00', '09:40']])

    const realSchedule = [session('cx-1', 1, '08:30', '10:05', '1-16', '线上')]
    const bundle = {
      externalId: 'chaoxing-order',
      courseId: 'course-order',
      clazzId: 'clazz-order',
      cpi: 'cpi-order',
      name: '同步顺序课程',
      teacher: '',
      sourceUrl:
        'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=course-order&clazzid=clazz-order',
      schedule: realSchedule
    }
    const schedulePayload = {
      semesterStart: '2026-08-31',
      maxWeek: 16,
      currentWeek: 1,
      sections: [],
      lessons: []
    }
    expect(persistCoursesList(store, [bundle], schedulePayload, new Map())).toBe(1)
    const provider = store.findCourseByExternalId('chaoxing', 'chaoxing-order')
    expect(provider).not.toBeNull()
    expect(times(provider?.schedule)).toEqual([[1, '08:30', '10:05']])
    expect(store.listCourses().some((row) => row.externalId === 'jwxt-order')).toBe(false)
    const link = store.db
      .prepare(
        'SELECT previous_schedule_json AS previous FROM jwxt_course_links WHERE jwxt_course_key = ?'
      )
      .get('jwxt-order') as { previous: string } | undefined
    expect(JSON.parse(link?.previous ?? 'null')).toEqual(realSchedule)

    const refreshedSchedule = [session('cx-2', 1, '09:00', '10:35', '1-16', '线上')]
    persistCoursesList(
      store,
      [{ ...bundle, schedule: refreshedSchedule }],
      { ...schedulePayload, currentWeek: 2 },
      new Map()
    )
    expect(times(store.getCourse(provider?.id ?? '')?.schedule)).toEqual([[1, '09:00', '10:35']])
    const refreshedLink = store.db
      .prepare(
        'SELECT previous_schedule_json AS previous FROM jwxt_course_links WHERE jwxt_course_key = ?'
      )
      .get('jwxt-order') as { previous: string } | undefined
    expect(JSON.parse(refreshedLink?.previous ?? 'null')).toEqual(refreshedSchedule)
  })

  const linkRow = (store: StudyNextStore, courseKey: string) =>
    store.db
      .prepare(
        `SELECT previous_schedule_json AS previousScheduleJson,
                previous_semester_start AS previousSemesterStart,
                previous_max_week AS previousMaxWeek
           FROM jwxt_course_links WHERE jwxt_course_key = ?`
      )
      .get(courseKey) as
      | {
          previousScheduleJson: string | null
          previousSemesterStart: string | null
          previousMaxWeek: number | null
        }
      | undefined

  it('never overwrites a complete previous_schedule_json backup with a partial chaoxing schedule', () => {
    const store = storeAt()
    const original = [session('partial-orig', 1, '08:20', '10:00', '1-16', '线上')]
    const provider = addProvider(
      store,
      'partial-provider',
      '残缺周次课程',
      original,
      '2026-2027-1',
      '2026-08-31'
    )
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            jwxtCourse('jwxt-partial', '残缺周次课程', [session('jp-1', 1, '08:00', '09:40')])
          ]
        }
      }
    })
    expect(JSON.parse(linkRow(store, 'jwxt-partial')?.previousScheduleJson ?? 'null')).toEqual(
      original
    )

    // 部分周次读取失败：绝不拿残缺课表覆写已有完整备份。
    const partial = [session('partial-2', 1, '09:00', '10:35', '1-16', '线上')]
    upsertProviderCourse(store.db, {
      externalId: 'partial-provider',
      name: '残缺周次课程',
      teacher: '',
      semester: '2026-2027-1',
      schedule: partial,
      semesterStart: '2026-08-31',
      maxWeek: 16,
      sourceUrl: null,
      scheduleComplete: false
    })
    expect(JSON.parse(linkRow(store, 'jwxt-partial')?.previousScheduleJson ?? 'null')).toEqual(
      original
    )
    expect(times(store.getCourse(provider.id)?.schedule)).toEqual([[1, '08:20', '10:00']])

    // 完整刷新（默认 scheduleComplete=true）仍会正常刷新备份。
    upsertProviderCourse(store.db, {
      externalId: 'partial-provider',
      name: '残缺周次课程',
      teacher: '',
      semester: '2026-2027-1',
      schedule: partial,
      semesterStart: '2026-08-31',
      maxWeek: 16,
      sourceUrl: null
    })
    expect(JSON.parse(linkRow(store, 'jwxt-partial')?.previousScheduleJson ?? 'null')).toEqual(
      partial
    )
  })

  it('keeps old-term backups when a new-term chaoxing schedule arrives', () => {
    const store = storeAt()
    const original = [session('old-orig', 2, '08:20', '10:00', '1-16', '线上')]
    addProvider(
      store,
      'old-term-provider',
      '旧学期课程',
      original,
      '2025-2026 秋季学期',
      '2025-09-01'
    )
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            jwxtCourse(
              'jwxt-old-term',
              '旧学期课程',
              [session('jo-1', 2, '08:00', '09:40')],
              '2025-2026 秋季学期'
            )
          ]
        }
      }
    })
    const before = linkRow(store, 'jwxt-old-term')
    expect(JSON.parse(before?.previousScheduleJson ?? 'null')).toEqual(original)
    expect(before?.previousSemesterStart).toBe('2025-09-01')

    // 新学期学习通课表（semesterStart 2026-08-31）不得污染旧学期备份。
    upsertProviderCourse(store.db, {
      externalId: 'old-term-provider',
      name: '旧学期课程',
      teacher: '',
      semester: '2025-2026 秋季学期',
      schedule: [session('new-term', 2, '09:00', '10:35', '1-16', '线上')],
      semesterStart: '2026-08-31',
      maxWeek: 16,
      sourceUrl: null
    })
    const after = linkRow(store, 'jwxt-old-term')
    expect(JSON.parse(after?.previousScheduleJson ?? 'null')).toEqual(original)
    expect(after?.previousSemesterStart).toBe('2025-09-01')
  })

  it('adopts a corrected chaoxing semester start for linked and same-term JWXT courses', () => {
    const store = storeAt()
    const provider = addProvider(
      store,
      'corrected-provider',
      '开学日期课程',
      [session('cp-orig', 1, '08:20', '10:00', '1-16', '线上')],
      '2026-2027-1',
      '2026-09-07'
    )
    store.persistJwxtSyncAndMerge({
      schedule: {
        state: 'valid',
        data: {
          courses: [
            {
              ...jwxtCourse('jwxt-corrected', '开学日期课程', [
                session('jc-1', 1, '08:00', '09:40')
              ]),
              semesterStart: null
            },
            {
              ...jwxtCourse('jwxt-corrected-peer', '同学期无日期课程', [
                session('jp-1', 3, '08:00', '09:40')
              ]),
              semesterStart: null
            }
          ]
        }
      }
    })
    expect(store.getCourse(provider.id)).toMatchObject({
      scheduleSource: 'jwxt',
      semesterStart: '2026-09-07'
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'jwxt-corrected-peer')?.semesterStart
    ).toBe('2026-09-07')

    // 学习通把开学日期从 2026-09-07 更正为 2026-08-31。
    upsertProviderCourse(store.db, {
      externalId: 'corrected-provider',
      name: '开学日期课程',
      teacher: '',
      semester: '2026-2027-1',
      schedule: [session('cp-new', 1, '08:30', '10:05', '1-16', '线上')],
      semesterStart: '2026-08-31',
      maxWeek: 16,
      sourceUrl: null
    })
    expect(linkRow(store, 'jwxt-corrected')?.previousSemesterStart).toBe('2026-08-31')

    expect(store.reapplyJwxtScheduleMerge()).toBe(true)
    expect(store.getCourse(provider.id)).toMatchObject({
      scheduleSource: 'jwxt',
      semesterStart: '2026-08-31'
    })
    expect(
      store.listCourses().find((row) => row.externalId === 'jwxt-corrected-peer')?.semesterStart
    ).toBe('2026-08-31')
  })
})
