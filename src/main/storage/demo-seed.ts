import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  BUILTIN_ENTRIES,
  COURSE_COLORS,
  DEFAULT_SETTINGS,
  UNIPUS_BUILTIN_ENTRIES
} from '@shared/constants'
import type { CourseSession, StudyPointKind } from '@shared/types'
import { localDateWithOffset } from '../lib/time'
import { currentSemesterLabel } from './mappers'
import { hasTable, type TransactionRunner } from './domain/common'
import { getMeta, setMeta, setMetaIfMissing } from './domain/meta'

export const DEMO_COURSES = [
  {
    name: '数据结构与算法',
    code: 'CS201',
    teacher: '王砚秋',
    category: '必修',
    color: COURSE_COLORS[0],
    sessions: [
      {
        weekday: 1,
        startTime: '08:00',
        endTime: '09:40',
        location: '逸夫楼 A302',
        weeks: '1-16 周'
      },
      {
        weekday: 3,
        startTime: '10:00',
        endTime: '11:40',
        location: '逸夫楼 A302',
        weeks: '1-16 周'
      }
    ]
  },
  {
    name: '计算机网络',
    code: 'CS302',
    teacher: '李明远',
    category: '必修',
    color: COURSE_COLORS[1],
    sessions: [
      {
        weekday: 2,
        startTime: '10:00',
        endTime: '11:40',
        location: '博学楼 B201',
        weeks: '1-16 周'
      },
      {
        weekday: 4,
        startTime: '14:00',
        endTime: '15:40',
        location: '博学楼 B201',
        weeks: '1-16 周'
      }
    ]
  },
  {
    name: '中国近现代史纲要',
    code: 'HIS101',
    teacher: '周璐',
    category: '通识',
    color: COURSE_COLORS[2],
    sessions: [
      { weekday: 3, startTime: '14:00', endTime: '15:40', location: '博学楼 101', weeks: '1-12 周' }
    ]
  },
  {
    name: '概率论与数理统计',
    code: 'MATH204',
    teacher: '陈嘉禾',
    category: '必修',
    color: COURSE_COLORS[3],
    sessions: [
      {
        weekday: 4,
        startTime: '08:00',
        endTime: '09:40',
        location: '理学楼 205',
        weeks: '1-16 周'
      },
      { weekday: 5, startTime: '10:00', endTime: '11:40', location: '理学楼 205', weeks: '1-16 周' }
    ]
  },
  {
    name: '数字媒体设计',
    code: 'ART210',
    teacher: '林知夏',
    category: '选修',
    color: COURSE_COLORS[4],
    sessions: [
      {
        weekday: 5,
        startTime: '15:00',
        endTime: '16:40',
        location: '创意工坊 3F',
        weeks: '1-14 周'
      }
    ]
  }
] as const

export const DEMO_TASKS: ReadonlyArray<{
  title: string
  description: string
  courseIndex: number | null
  priority: 'high' | 'medium' | 'low'
  kind: 'homework' | 'exam' | 'reading' | 'activity' | 'other'
  status?: 'todo' | 'done'
  days: number
  hour: number
  minute?: number
  offsets: number[]
}> = [
  {
    title: '实验三：图的最短路径',
    description: '完成 Dijkstra 与 Bellman-Ford 的对比实验，提交代码、实验报告和运行截图。',
    courseIndex: 0,
    priority: 'high',
    kind: 'homework',
    days: 0,
    hour: 23,
    minute: 59,
    offsets: [1440, 180, 60]
  },
  {
    title: '第三章课后练习',
    description: '完成二叉树遍历与平衡树相关的 8 道课后题。',
    courseIndex: 0,
    priority: 'medium',
    kind: 'homework',
    status: 'done',
    days: -2,
    hour: 18,
    offsets: [1440, 180]
  },
  {
    title: '期中复习提纲',
    description: '整理第 1-6 章的知识点，补充复杂度分析例题。',
    courseIndex: 0,
    priority: 'medium',
    kind: 'reading',
    days: 4,
    hour: 20,
    offsets: [4320, 1440, 180]
  },
  {
    title: 'Wireshark 抓包分析',
    description: '分析 TCP 三次握手与 HTTP 请求过程，提交 pcapng 文件和 2 页说明。',
    courseIndex: 1,
    priority: 'high',
    kind: 'homework',
    days: 2,
    hour: 22,
    offsets: [1440, 180, 60]
  },
  {
    title: '第二章小测',
    description: '网络体系结构与物理层在线小测，限时 30 分钟。',
    courseIndex: 1,
    priority: 'high',
    kind: 'exam',
    days: -1,
    hour: 23,
    minute: 59,
    offsets: [1440, 60]
  },
  {
    title: '小组汇报：边缘计算',
    description: '整理边缘计算在校园网络中的应用案例，准备 8 分钟展示。',
    courseIndex: 1,
    priority: 'medium',
    kind: 'activity',
    days: 6,
    hour: 10,
    offsets: [4320, 1440]
  },
  {
    title: '辛亥革命史料整理',
    description: '从指定档案中选取三则史料，撰写 800 字分析。',
    courseIndex: 2,
    priority: 'medium',
    kind: 'reading',
    days: 3,
    hour: 23,
    minute: 59,
    offsets: [1440, 180]
  },
  {
    title: '线上讨论：近代化道路',
    description: '在讨论区回复两个同学的观点，并补充一条史料。',
    courseIndex: 2,
    priority: 'low',
    kind: 'activity',
    status: 'done',
    days: -1,
    hour: 20,
    offsets: [180]
  },
  {
    title: '第五章测验',
    description: '复习教材第五章，测验开放时间为 19:00-19:40。',
    courseIndex: 2,
    priority: 'high',
    kind: 'exam',
    days: 5,
    hour: 19,
    offsets: [4320, 1440, 180, 60]
  },
  {
    title: '习题 4.1-4.6',
    description: '完成期望与方差章节习题，重点订正第 4.5 题。',
    courseIndex: 3,
    priority: 'medium',
    kind: 'homework',
    days: 0,
    hour: 21,
    offsets: [180, 60]
  },
  {
    title: '概率论期中考试',
    description: '考场：理学楼 205。可携带一张 A4 手写公式纸。',
    courseIndex: 3,
    priority: 'high',
    kind: 'exam',
    days: 7,
    hour: 9,
    offsets: [4320, 1440, 180, 60]
  },
  {
    title: '海报概念提案',
    description: '提交 3 个视觉方向草案，每个方向包含配色、字体和参考图。',
    courseIndex: 4,
    priority: 'high',
    kind: 'homework',
    days: 1,
    hour: 15,
    offsets: [1440, 180, 60]
  },
  {
    title: 'Figma 动效练习',
    description: '完成 Smart Animate 交互原型，导出演示视频。',
    courseIndex: 4,
    priority: 'low',
    kind: 'homework',
    status: 'done',
    days: -3,
    hour: 12,
    offsets: [1440]
  },
  {
    title: '期末项目组队',
    description: '确认 4 人小组与选题方向，在课程页提交组队信息。',
    courseIndex: 4,
    priority: 'medium',
    kind: 'activity',
    days: 8,
    hour: 18,
    offsets: [4320, 1440]
  },
  {
    title: '图书馆还书',
    description: '归还《设计中的设计》和《算法导论》。',
    courseIndex: null,
    priority: 'medium',
    kind: 'other',
    days: 1,
    hour: 17,
    offsets: [180]
  }
]

export function seedDefaults(db: DatabaseSync, tx: TransactionRunner): void {
  const now = new Date().toISOString()
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(key, JSON.stringify(value))
  }
  const insertEntry = db.prepare(`
      INSERT OR IGNORE INTO official_entries
        (id, label, description, url, kind, enabled, sort_order, is_builtin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `)
  const builtinEntries = [...BUILTIN_ENTRIES, ...UNIPUS_BUILTIN_ENTRIES]
  for (const entry of builtinEntries) {
    insertEntry.run(
      entry.id,
      entry.label,
      entry.description,
      entry.url,
      entry.kind,
      entry.enabled ? 1 : 0,
      entry.sortOrder,
      entry.isBuiltin ? 1 : 0
    )
  }
  const updateBuiltinUrl = db.prepare(
    'UPDATE official_entries SET url = ? WHERE id = ? AND is_builtin = 1'
  )
  for (const entry of builtinEntries) {
    // Built-in URLs can be corrected between releases; user-created entries
    // and per-entry enabled flags are never touched here.
    updateBuiltinUrl.run(entry.url, entry.id)
  }
  setMetaIfMissing(db, 'schema_version', '3')
  if (getMeta(db, 'schema_version') === '1' || getMeta(db, 'schema_version') === '2') {
    setMeta(db, 'schema_version', '3')
  }
  ensureDemoCurriculum(db, tx)
  setMetaIfMissing(db, 'last_seed_at', now)
}

export function hasDemoData(db: DatabaseSync): boolean {
  if (db.prepare("SELECT 1 FROM courses WHERE source = 'demo' LIMIT 1").get()) return true
  if (db.prepare("SELECT 1 FROM tasks WHERE source = 'demo' LIMIT 1").get()) return true
  if (
    hasTable(db, 'study_notes') &&
    db.prepare("SELECT 1 FROM study_notes WHERE source = 'demo' LIMIT 1").get()
  ) {
    return true
  }
  return false
}

function demoSemesterStartDate(reference = new Date()): string {
  const date = new Date(reference)
  date.setHours(0, 0, 0, 0)
  const mondayOffset = (date.getDay() + 6) % 7
  date.setDate(date.getDate() - mondayOffset - 28)
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function seedDemoData(db: DatabaseSync, tx: TransactionRunner): void {
  tx(() => {
    db.exec(
      'DELETE FROM study_notes; DELETE FROM notification_deliveries; DELETE FROM tasks; DELETE FROM courses;'
    )
    const insertCourse = db.prepare(`
        INSERT INTO courses
          (id, external_id, name, code, teacher, semester, category, color, favorite, schedule_json,
           semester_start, max_week, source, source_url, created_at, updated_at)
        VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'demo', NULL, ?, ?)
      `)
    const now = new Date().toISOString()
    const semester = currentSemesterLabel()
    const semesterStart = demoSemesterStartDate()
    const courseIds = DEMO_COURSES.map((course, index) => {
      const id = randomUUID()
      const schedule: CourseSession[] = course.sessions.map((session) => ({
        ...session,
        id: randomUUID()
      }))
      insertCourse.run(
        id,
        course.name,
        course.code,
        course.teacher,
        semester,
        course.category,
        course.color,
        index === 0 || index === 1 ? 1 : 0,
        JSON.stringify(schedule),
        semesterStart,
        16,
        now,
        now
      )
      return id
    })
    const insertTask = db.prepare(`
        INSERT INTO tasks
          (id, title, description, course_id, priority, kind, status, due_at, completed_at,
           source, external_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'demo', NULL, ?, ?)
      `)
    const insertReminder = db.prepare(`
        INSERT INTO task_reminders(id, task_id, offset_minutes, enabled, created_at)
        VALUES (?, ?, ?, 1, ?)
      `)
    const taskIdsByTitle = new Map<string, string>()
    for (const task of DEMO_TASKS) {
      const id = randomUUID()
      taskIdsByTitle.set(task.title, id)
      const due = localDateWithOffset(task.days, task.hour, task.minute ?? 0)
      const status = task.status ?? 'todo'
      insertTask.run(
        id,
        task.title,
        task.description,
        task.courseIndex === null ? null : (courseIds[task.courseIndex] ?? null),
        task.priority,
        task.kind,
        status,
        due.toISOString(),
        status === 'done' ? now : null,
        now,
        now
      )
      for (const offset of task.offsets) {
        insertReminder.run(randomUUID(), id, offset, now)
      }
    }
    insertDemoCurriculum(db, courseIds, now)
    insertDemoStudyNotes(db, courseIds, taskIdsByTitle, now)
    setMeta(db, 'last_seed_at', now)
  })
}

export function insertDemoCurriculum(db: DatabaseSync, courseIds: string[], now: string): void {
  const insertChapter = db.prepare(`
      INSERT INTO course_chapters
        (id, course_id, external_id, title, sort_order, progress, last_studied_at,
         source, created_at, updated_at)
      VALUES (?, ?, NULL, ?, ?, ?, ?, 'demo', ?, ?)
    `)
  const insertPoint = db.prepare(`
      INSERT INTO study_points
        (id, chapter_id, course_id, external_id, title, kind, status, duration_minutes,
         sort_order, source, created_at, updated_at)
      VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'demo', ?, ?)
    `)
  const pointTemplates: ReadonlyArray<{
    title: string
    kind: StudyPointKind
    minutes: number
  }> = [
    { title: '章节导读与学习目标', kind: 'reading', minutes: 10 },
    { title: '核心知识讲解', kind: 'video', minutes: 25 },
    { title: '章节练习', kind: 'quiz', minutes: 15 },
    { title: '拓展讨论与反思', kind: 'discussion', minutes: 10 }
  ]
  for (const [courseIndex, courseId] of courseIds.entries()) {
    for (let chapterIndex = 0; chapterIndex < 3; chapterIndex += 1) {
      const completedCount = chapterIndex === 0 ? 4 : chapterIndex === 1 ? 2 : 0
      const chapterId = randomUUID()
      const progress = (completedCount / pointTemplates.length) * 100
      const studiedAt =
        completedCount > 0
          ? new Date(Date.parse(now) - (courseIndex + 1) * 86_400_000).toISOString()
          : null
      insertChapter.run(
        chapterId,
        courseId,
        `第 ${chapterIndex + 1} 章 · ${chapterIndex === 0 ? '基础概念' : chapterIndex === 1 ? '核心方法' : '综合实践'}`,
        chapterIndex,
        progress,
        studiedAt,
        now,
        now
      )
      for (const [pointIndex, template] of pointTemplates.entries()) {
        const done = pointIndex < completedCount
        insertPoint.run(
          randomUUID(),
          chapterId,
          courseId,
          template.title,
          template.kind,
          done ? 'done' : 'todo',
          template.minutes,
          pointIndex,
          now,
          now
        )
      }
    }
  }
}

export function ensureDemoCurriculum(db: DatabaseSync, tx: TransactionRunner): void {
  const count = db.prepare('SELECT COUNT(*) AS count FROM course_chapters').get() as {
    count: number
  }
  if (Number(count.count) > 0) return
  const rows = db
    .prepare("SELECT id FROM courses WHERE source = 'demo' ORDER BY name COLLATE NOCASE ASC")
    .all() as unknown as Array<{ id: string }>
  if (rows.length === 0) return
  tx(() => {
    insertDemoCurriculum(
      db,
      rows.map((row) => row.id),
      new Date().toISOString()
    )
  })
}

/**
 * 真实学习通数据第一次同步成功后，演示数据会与真实课程/作业混在一起，
 * 让用户误以为同步没有生效。这里只清理 source='demo' 的种子数据，
 * 手动录入、导入与学习通数据都保留。
 */
export function clearDemoData(
  db: DatabaseSync,
  tx: TransactionRunner
): { courses: number; tasks: number } {
  return tx(() => {
    const demoTaskIds = (
      db
        .prepare(
          `SELECT id FROM tasks WHERE source = 'demo'
        AND NOT EXISTS (SELECT 1 FROM study_notes WHERE task_id = tasks.id AND source <> 'demo')`
        )
        .all() as unknown as Array<{ id: string }>
    ).map((row) => row.id)
    for (const taskId of demoTaskIds) {
      db.prepare('DELETE FROM task_reminders WHERE task_id = ?').run(taskId)
      db.prepare('DELETE FROM notification_deliveries WHERE task_id = ?').run(taskId)
      db.prepare('DELETE FROM notification_delivery_failures WHERE task_id = ?').run(taskId)
      db.prepare('DELETE FROM task_change_log WHERE task_id = ?').run(taskId)
    }
    db.exec(`
      DELETE FROM study_points WHERE source = 'demo';
      DELETE FROM study_notes WHERE source = 'demo'
        AND NOT EXISTS (SELECT 1 FROM homework_submission_drafts draft JOIN tasks task ON task.id = draft.task_id
          WHERE draft.source_note_id = study_notes.id AND task.source <> 'demo');
      DELETE FROM course_chapters WHERE source = 'demo'
        AND NOT EXISTS (SELECT 1 FROM study_points WHERE chapter_id = course_chapters.id)
        AND NOT EXISTS (SELECT 1 FROM study_notes WHERE chapter_id = course_chapters.id AND source <> 'demo');
      DELETE FROM tasks WHERE source = 'demo'
        AND NOT EXISTS (SELECT 1 FROM study_notes WHERE task_id = tasks.id AND source <> 'demo');
    `)
    // Legacy callers could attach non-demo chapters or points to a demo course.
    const result = db
      .prepare(
        `
      DELETE FROM courses WHERE source = 'demo'
        AND NOT EXISTS (SELECT 1 FROM course_chapters WHERE course_id = courses.id)
        AND NOT EXISTS (SELECT 1 FROM study_points WHERE course_id = courses.id)
        AND NOT EXISTS (SELECT 1 FROM tasks WHERE course_id = courses.id)
        AND NOT EXISTS (SELECT 1 FROM study_notes WHERE course_id = courses.id AND source <> 'demo')
    `
      )
      .run()
    return { courses: Number(result.changes), tasks: demoTaskIds.length }
  })
}

export function insertDemoStudyNotes(
  db: DatabaseSync,
  courseIds: string[],
  taskIdsByTitle: Map<string, string>,
  now: string
): void {
  const insertNote = db.prepare(`
      INSERT INTO study_notes
        (id, course_id, chapter_id, task_id, exam_id, material_id, title, content, kind,
         tags_json, pinned, review_state, source, created_at, updated_at)
      VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, 'demo', ?, ?)
    `)
  const findChapter = (courseId: string | undefined, sortOrder: number): string | null => {
    if (!courseId) return null
    const row = db
      .prepare('SELECT id FROM course_chapters WHERE course_id = ? AND sort_order = ? LIMIT 1')
      .get(courseId, sortOrder) as { id?: string } | undefined
    return row?.id ?? null
  }
  const baseMs = Date.parse(now)
  const dsCourseId = courseIds[0] ?? null
  const netCourseId = courseIds[1] ?? null
  const probCourseId = courseIds[3] ?? null

  if (dsCourseId) {
    insertNote.run(
      randomUUID(),
      dsCourseId,
      findChapter(dsCourseId, 1),
      taskIdsByTitle.get('实验三：图的最短路径') ?? null,
      '最短路径算法对比与实验草稿',
      [
        '# 实验三：图的最短路径',
        '',
        '## 算法复杂度对比',
        '',
        '| 算法 | 适用边权 | 时间复杂度 | 关键数据结构 |',
        '| --- | --- | --- | --- |',
        '| Dijkstra | 非负权图 | `O((V + E) log V)` | 最小优先队列 |',
        '| Bellman-Ford | 可含负权边 | `O(VE)` | 边表松弛 |',
        '',
        '## 提交前检查清单',
        '',
        '- [x] 完成邻接表存图与样例测试',
        '- [x] 验证负权环检测分支',
        '- [ ] 整理运行耗时对比截图并导出实验报告 PDF'
      ].join('\n'),
      'draft',
      JSON.stringify(['图论', '实验三']),
      1,
      'to_review',
      new Date(baseMs - 3_600_000).toISOString(),
      new Date(baseMs - 1_800_000).toISOString()
    )
  }

  if (netCourseId) {
    insertNote.run(
      randomUUID(),
      netCourseId,
      findChapter(netCourseId, 1),
      taskIdsByTitle.get('Wireshark 抓包分析') ?? null,
      'TCP 三次握手与 Wireshark 过滤速查',
      [
        '# TCP 连接与抓包要点',
        '',
        '> 实验过滤表达式：`tcp.port == 80 || http`',
        '',
        '## 三次握手状态变化',
        '',
        '1. 客户端发送 `SYN=1, seq=x`，进入 `SYN-SENT`',
        '2. 服务端回复 `SYN=1, ACK=1, seq=y, ack=x+1`，进入 `SYN-RCVD`',
        '3. 客户端回复 `ACK=1, seq=x+1, ack=y+1`，双方进入 `ESTABLISHED`',
        '',
        '## 实验记录',
        '',
        '- [x] 捕获本地访问 HTTP 页面完整握手包',
        '- [ ] 标注每个报文的 `seq` 与 `ack` 递增关系'
      ].join('\n'),
      'lecture',
      JSON.stringify(['TCP', '抓包']),
      0,
      'none',
      new Date(baseMs - 86_400_000).toISOString(),
      new Date(baseMs - 7_200_000).toISOString()
    )
  }

  if (probCourseId) {
    insertNote.run(
      randomUUID(),
      probCourseId,
      findChapter(probCourseId, 2),
      taskIdsByTitle.get('概率论期中考试') ?? null,
      '概率论期中考试 · 核心公式复习清单',
      [
        '# 期中考试复习提纲',
        '',
        '> 考场：理学楼 205 · 可携带一张 A4 手写公式纸',
        '',
        '## 必背分布与性质',
        '',
        '- [x] 条件概率、全概率公式与贝叶斯公式',
        '- [x] 常见离散分布（二项、泊松、几何）的期望与方差',
        '- [ ] 连续型随机变量联合密度与边缘密度求法',
        '- [ ] 协方差、相关系数及独立性判定易错题复盘'
      ].join('\n'),
      'review',
      JSON.stringify(['期中', '公式纸']),
      1,
      'to_review',
      new Date(baseMs - 172_800_000).toISOString(),
      new Date(baseMs - 3_600_000).toISOString()
    )
  }
}

export function resetDemoData(db: DatabaseSync, tx: TransactionRunner): void {
  seedDemoData(db, tx)
  setMeta(db, 'demo_initialized', '1')
}
