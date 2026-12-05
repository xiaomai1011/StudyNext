import { blockAround, decodeEntities, matchFirst, normalizeText, readQueryParams } from './common'

export interface ChaoxingCourseRecord {
  courseId: string
  clazzId: string
  cpi: string
  name: string
  teacher: string
  className?: string
}

function extractCourseNameFromBlock(block: string): string {
  const name =
    matchFirst(block, /course-name[^>]*title="([^"]+)"/) ??
    matchFirst(block, /class="[^"]*course-name[^"]*"[^>]*>\s*([^<]{1,80})</i) ??
    matchFirst(
      block,
      /<h3[^>]*class="[^"]*inlineBlock[^"]*"[^>]*>[\s\S]{0,500}?<a[^>]*>([^<]{2,80})<\/a>/i
    ) ??
    matchFirst(block, /<a[^>]*class="[^"]*course[^"]*"[^>]*title="([^"]+)"/i) ??
    matchFirst(block, /title="([^"]{2,80})"/)
  return normalizeText(name) ?? ''
}

function extractCourseTeacherFromBlock(block: string): string {
  const teacher =
    matchFirst(block, /class="line2 color3"[^>]*title="([^"]+)"/) ??
    matchFirst(block, /<p class="overHidden2"[^>]*>([^<]{2,20})<\/p>/)
  return normalizeText(teacher) ?? ''
}

function extractCourseClassNameFromBlock(block: string, courseName: string): string | null {
  const raw =
    matchFirst(block, /class="[^"]*\boverHidden1\b[^"]*"[^>]*>\s*([^<]{1,160})</i) ??
    matchFirst(block, /班级[:：]\s*([^<\r\n]{1,160})/)
  if (!raw) return null
  let cleaned = normalizeText(raw.replace(/^班级[:：]\s*/, ''))
  if (!cleaned) return null
  // 学习通班级名常以“课程名-班级名”开头（如 `程序设计基础-26计算机1班-实践`）；
  // 去掉与课程名完全重复的前缀，避免卡片和侧边栏重复显示并把末尾的“-实践”截断。
  if (courseName) {
    const trimmedCourse = courseName.trim()
    if (trimmedCourse && cleaned.startsWith(trimmedCourse)) {
      const stripped = cleaned
        .slice(trimmedCourse.length)
        .replace(/^[\s\-－—:：]+/, '')
        .trim()
      if (stripped) cleaned = stripped
    }
  }
  return cleaned
}

export function parseCourseList(html: string): ChaoxingCourseRecord[] {
  const courses: ChaoxingCourseRecord[] = []
  const seenIndex = new Map<string, number>()
  const anchorPattern = /href="([^"]*stucoursemiddle[^"]*)"/gi
  let match: RegExpExecArray | null
  while ((match = anchorPattern.exec(html)) !== null) {
    const rawHref = decodeEntities(match[1] ?? '')
    const params = readQueryParams(rawHref)
    const courseId = params.get('courseid')
    const clazzId = params.get('clazzid')
    if (!courseId || !clazzId) continue
    const key = `${courseId}:${clazzId}`
    const existingIdx = seenIndex.get(key)
    if (existingIdx !== undefined) {
      const existing = courses[existingIdx]
      if (existing && (!existing.name || !existing.teacher || !existing.className)) {
        const block = blockAround(html, match.index)
        if (!existing.name) {
          const rescuedName = extractCourseNameFromBlock(block)
          if (rescuedName) existing.name = rescuedName
        }
        if (!existing.teacher) {
          const rescuedTeacher = extractCourseTeacherFromBlock(block)
          if (rescuedTeacher) existing.teacher = rescuedTeacher
        }
        if (!existing.className) {
          const rescuedClass = extractCourseClassNameFromBlock(block, existing.name)
          if (rescuedClass) existing.className = rescuedClass
        }
      }
      continue
    }
    const block = blockAround(html, match.index)
    const name = extractCourseNameFromBlock(block)
    const teacher = extractCourseTeacherFromBlock(block)
    const className = extractCourseClassNameFromBlock(block, name)
    seenIndex.set(key, courses.length)
    courses.push({
      courseId,
      clazzId,
      cpi: params.get('cpi') ?? '',
      name,
      teacher,
      ...(className ? { className } : {})
    })
  }
  return courses
}

export function readHiddenValue(html: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const nameFirst = new RegExp(
    `<input[^>]*name=["']?${escaped}["']?[^>]*value=["']([^"']*)["']`,
    'i'
  )
  const valueFirst = new RegExp(
    `<input[^>]*value=["']([^"']*)["'][^>]*name=["']?${escaped}["']?`,
    'i'
  )
  return matchFirst(html, nameFirst) ?? matchFirst(html, valueFirst)
}
