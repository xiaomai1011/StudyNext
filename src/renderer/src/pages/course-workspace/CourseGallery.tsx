import { useCallback, useMemo, type CSSProperties, type JSX, type MouseEvent } from 'react'
import { ArrowLeft, LayoutGrid, Search, Star, X } from 'lucide-react'
import { listSemesterOptions } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import { isTaskActionable } from '@shared/task-state'
import type {
  Chapter,
  Course,
  JwxtAcademicProgressItem,
  Material,
  StudyPoint,
  Task
} from '@shared/types'
import { SourceFilterPills, SourcePill } from '../../components/SourceBadges'
import { JwxtAcademicProgressStrip } from '../../components/JwxtAcademicProgressStrip'
import { pickCourseCoverPattern, type CourseCoverPattern } from '../../lib/course-schedule-display'
import type { SourceFilter } from '../../lib/platform-filter'
import { buildCourseSubtitleIndex, resolveCourseSubtitle } from './types'

/**
 * 课程封面底纹：极简建筑 / 纸艺几何，单色 currentColor + 低透明度，
 * 只做「气质差异」，不引入第二种颜色。
 */
export function CourseCoverPatternArt({
  pattern,
  className
}: {
  pattern: CourseCoverPattern
  className?: string | undefined
}): JSX.Element {
  return (
    <svg
      className={className ?? 'course-cover-art'}
      viewBox="0 0 260 68"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      aria-hidden="true"
    >
      {pattern === 'contour' ? (
        <g stroke="currentColor" strokeWidth="1" strokeLinecap="round">
          <path d="M-10 58c40-14 62 6 96-8s58-34 96-22 62 26 88 12" />
          <path d="M-10 46c36-12 60 6 92-6s56-30 92-18 60 22 86 10" opacity="0.7" />
          <path d="M-10 34c32-10 58 6 88-4s54-26 88-14 58 18 84 8" opacity="0.5" />
          <path d="M-10 22c28-8 56 6 84-2s52-22 84-10 56 14 82 6" opacity="0.35" />
        </g>
      ) : null}
      {pattern === 'architect' ? (
        <g stroke="currentColor" strokeWidth="1" strokeLinecap="round">
          <path d="M0 68V18M26 68V18M52 68V18M78 68V18" opacity="0.5" />
          <path d="M0 18h104M0 40h104" opacity="0.5" />
          <path d="M122 68V34a22 22 0 0 1 44 0v34" />
          <path d="M186 68V26h52v42M199 26v42M212 26v42M225 26v42" opacity="0.6" />
        </g>
      ) : null}
      {pattern === 'weave' ? (
        <g stroke="currentColor" strokeWidth="1" opacity="0.5">
          <path d="M-20 68L60-10M0 68L80-10M20 68L100-10M40 68L120-10M60 68L140-10M80 68L160-10M100 68L180-10M120 68L200-10M140 68L220-10M160 68L240-10M180 68L260-10" />
          <path d="M-20 0L60 78M0 0L80 78M20 0L100 78M40 0L120 78M60 0L140 78M80 0L160 78M100 0L180 78M120 0L200 78M140 0L220 78M160 0L240 78M180 0L260 78" />
        </g>
      ) : null}
      {pattern === 'prism' ? (
        <g stroke="currentColor" strokeWidth="1" strokeLinejoin="round">
          <path d="M130 8L190 60H70Z" />
          <path d="M130 22L170 54H90Z" opacity="0.65" />
          <path d="M130 36L150 48H110Z" opacity="0.4" />
          <path d="M18 68L58 20L98 68" opacity="0.45" />
          <path d="M202 68L242 20L282 68" opacity="0.45" />
        </g>
      ) : null}
    </svg>
  )
}

export interface CourseGalleryProps {
  courses: readonly Course[]
  /** 全量课程：用于重名消歧、学期选项与来源筛选，不受当前筛选影响。 */
  allCourses?: readonly Course[] | undefined
  activeCourseId: string | null
  activeCourseName: string | null
  chapters: readonly Chapter[]
  points: readonly StudyPoint[]
  tasks: readonly Task[]
  materials: readonly Material[]
  activityCountByCourseId?: ReadonlyMap<string, number> | undefined
  /** 教务培养方案学分进度；为空时不渲染任何额外元素。 */
  academicProgress?: readonly JwxtAcademicProgressItem[] | undefined
  readOnly?: boolean | undefined
  hasActiveFilters?: boolean | undefined
  query?: string | undefined
  onQueryChange?: ((value: string) => void) | undefined
  semester?: string | undefined
  onSemesterChange?: ((value: string) => void) | undefined
  favoritesOnly?: boolean | undefined
  onToggleFavoritesOnly?: (() => void) | undefined
  attentionOnly?: boolean | undefined
  onToggleAttentionOnly?: (() => void) | undefined
  sourceFilter?: SourceFilter | undefined
  onSourceFilterChange?: ((next: SourceFilter) => void) | undefined
  onSelectCourse: (courseId: string) => void
  onToggleFavorite: (course: Course) => void
  onBackToCourse: () => void
  onClearFilters?: (() => void) | undefined
}

interface CourseGalleryStats {
  progress: number | null
  pendingTasks: number
  materialCount: number
  activityCount: number
}

export function CourseGallery({
  courses,
  allCourses,
  activeCourseId,
  activeCourseName,
  chapters,
  points,
  tasks,
  materials,
  activityCountByCourseId,
  academicProgress,
  readOnly = false,
  hasActiveFilters = false,
  query = '',
  onQueryChange,
  semester = '全部学期',
  onSemesterChange,
  favoritesOnly = false,
  onToggleFavoritesOnly,
  attentionOnly = false,
  onToggleAttentionOnly,
  sourceFilter = 'all',
  onSourceFilterChange,
  onSelectCourse,
  onToggleFavorite,
  onBackToCourse,
  onClearFilters
}: CourseGalleryProps): JSX.Element {
  const identityCourses = allCourses ?? courses
  const subtitleIndex = useMemo(() => buildCourseSubtitleIndex(identityCourses), [identityCourses])
  const semesterOptions = useMemo(
    () => listSemesterOptions([...identityCourses]),
    [identityCourses]
  )

  const statsMap = useMemo(() => {
    const map = new Map<string, CourseGalleryStats>()
    for (const course of courses) {
      const progress = getCourseProgress(course, [...chapters], [...points])
      const pendingTasks = tasks.filter(
        (task) => task.courseId === course.id && isTaskActionable(task)
      ).length
      const materialCount = materials.filter((item) => item.courseId === course.id).length
      map.set(course.id, {
        progress: progress.percent,
        pendingTasks,
        materialCount,
        activityCount: activityCountByCourseId?.get(course.id) ?? 0
      })
    }
    return map
  }, [activityCountByCourseId, chapters, courses, materials, points, tasks])

  const totalPending = useMemo(() => {
    let total = 0
    for (const stats of statsMap.values()) total += stats.pendingTasks
    return total
  }, [statsMap])

  // 鼠标跟随陶瓷高光：只写 CSS 变量，不触发 React 重渲染。
  const handlePointerMove = useCallback((event: MouseEvent<HTMLElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    event.currentTarget.style.setProperty('--mx', `${event.clientX - rect.left}px`)
    event.currentTarget.style.setProperty('--my', `${event.clientY - rect.top}px`)
  }, [])

  const showToolbar = Boolean(
    onQueryChange || onSemesterChange || onToggleFavoritesOnly || onToggleAttentionOnly
  )

  return (
    <div className="course-gallery">
      <header className="course-gallery-head">
        <div className="course-gallery-head-main">
          <h1 className="course-gallery-title">本学期课程空间</h1>
          <p className="course-gallery-sub">
            {semester === '全部学期' ? '全部学期' : semester} · 共 {courses.length} 门课
            {totalPending > 0 ? ` · ${totalPending} 项待交` : ' · 暂无待交作业'}
          </p>
        </div>
        {activeCourseId ? (
          <button type="button" className="course-gallery-back" onClick={onBackToCourse}>
            <ArrowLeft size={13} aria-hidden="true" />
            <span>回到{activeCourseName ? `「${activeCourseName}」` : '当前课程'}</span>
          </button>
        ) : null}
      </header>

      {showToolbar ? (
        <div className="course-gallery-toolbar">
          {onQueryChange ? (
            <label className="course-gallery-search">
              <Search size={13} aria-hidden="true" />
              <input
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                placeholder="搜索课程、教师或教学班…"
                aria-label="搜索课程"
              />
              {query ? (
                <button
                  type="button"
                  className="course-rail-clear"
                  aria-label="清除课程搜索"
                  onClick={() => onQueryChange('')}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </label>
          ) : null}
          {onSemesterChange && semesterOptions.length > 1 ? (
            <select
              className="course-gallery-select"
              aria-label="筛选画廊学期"
              value={semester}
              onChange={(event) => onSemesterChange(event.target.value)}
            >
              <option value="全部学期">全部学期</option>
              {semesterOptions.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          ) : null}
          {onToggleFavoritesOnly ? (
            <button
              type="button"
              className={favoritesOnly ? 'rail-pill active' : 'rail-pill'}
              aria-pressed={favoritesOnly}
              onClick={onToggleFavoritesOnly}
            >
              <Star size={11} fill={favoritesOnly ? 'currentColor' : 'none'} aria-hidden="true" />
              收藏
            </button>
          ) : null}
          {onToggleAttentionOnly ? (
            <button
              type="button"
              className={attentionOnly ? 'rail-pill active' : 'rail-pill'}
              aria-pressed={attentionOnly}
              onClick={onToggleAttentionOnly}
            >
              待处理
            </button>
          ) : null}
          {onSourceFilterChange ? (
            <SourceFilterPills
              className="course-gallery-source-filter"
              items={identityCourses}
              value={sourceFilter}
              onChange={onSourceFilterChange}
            />
          ) : null}
          {hasActiveFilters && onClearFilters ? (
            <button type="button" className="course-gallery-reset" onClick={onClearFilters}>
              清除筛选
            </button>
          ) : null}
        </div>
      ) : null}

      <JwxtAcademicProgressStrip items={academicProgress ?? []} />

      {courses.length === 0 ? (
        <div className="course-gallery-empty">
          <LayoutGrid size={20} aria-hidden="true" />
          <p>当前筛选条件下没有课程。</p>
          {hasActiveFilters && onClearFilters ? (
            <button type="button" className="course-gallery-clear" onClick={onClearFilters}>
              清除全部筛选
            </button>
          ) : null}
        </div>
      ) : (
        <div className="course-gallery-grid">
          {courses.map((course) => {
            const stats = statsMap.get(course.id)
            const progress = stats?.progress ?? null
            const pendingTasks = stats?.pendingTasks ?? 0
            const materialCount = stats?.materialCount ?? 0
            const activityCount = stats?.activityCount ?? 0
            const isActive = activeCourseId === course.id
            const hasNoContent =
              progress === null && pendingTasks === 0 && materialCount === 0 && activityCount === 0
            return (
              <article
                key={course.id}
                className={isActive ? 'course-gallery-card is-active' : 'course-gallery-card'}
                style={{ '--course-accent': course.color || 'var(--ds-accent)' } as CSSProperties}
                onMouseMove={handlePointerMove}
              >
                <div className="course-gallery-cover" aria-hidden="true">
                  <CourseCoverPatternArt pattern={pickCourseCoverPattern(course.id)} />
                </div>
                <span className="course-gallery-badges">
                  <SourcePill source={course.source} className="course-gallery-source" />
                </span>
                <button
                  type="button"
                  className={course.favorite ? 'course-gallery-fav active' : 'course-gallery-fav'}
                  aria-label={course.favorite ? `取消收藏 ${course.name}` : `收藏 ${course.name}`}
                  aria-pressed={course.favorite}
                  disabled={readOnly}
                  onClick={() => onToggleFavorite(course)}
                >
                  <Star size={13} fill={course.favorite ? 'currentColor' : 'none'} />
                </button>
                <button
                  type="button"
                  className="course-gallery-body"
                  onClick={() => onSelectCourse(course.id)}
                >
                  <span className="course-gallery-name">{course.name}</span>
                  <span className="course-gallery-meta">
                    {resolveCourseSubtitle(course, subtitleIndex)}
                  </span>
                  {course.credit != null || course.courseNature ? (
                    <span className="course-gallery-credit">
                      {course.credit != null ? `${course.credit} 学分` : ''}
                      {course.credit != null && course.courseNature ? ' · ' : ''}
                      {course.courseNature ?? ''}
                    </span>
                  ) : null}
                  {progress !== null ? (
                    <span className="course-gallery-progress">
                      <span className="course-gallery-progress-track" aria-hidden="true">
                        <span
                          className="course-gallery-progress-fill"
                          style={{ width: `${progress}%` }}
                        />
                      </span>
                      <span className="course-gallery-progress-pct">{progress}%</span>
                    </span>
                  ) : null}
                  <span className="course-gallery-facts">
                    {pendingTasks > 0 ? (
                      <span className="course-gallery-fact is-attention">
                        {pendingTasks} 项待交
                      </span>
                    ) : null}
                    {materialCount > 0 ? (
                      <span className="course-gallery-fact">{materialCount} 份资料</span>
                    ) : null}
                    {activityCount > 0 ? (
                      <span className="course-gallery-fact">{activityCount} 次活动</span>
                    ) : null}
                    {hasNoContent ? (
                      <span className="course-gallery-fact is-muted">暂无课程内容</span>
                    ) : null}
                  </span>
                </button>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
