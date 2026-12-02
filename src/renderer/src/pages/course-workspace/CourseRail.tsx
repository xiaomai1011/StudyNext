import { useMemo, type CSSProperties, type JSX } from 'react'
import { Download, History, Search, Star, X } from 'lucide-react'
import { getCourseClassLabel } from '@shared/course-identity'
import { resolveGlobalLastStudiedCourse } from '@shared/course-workflow'
import { listSemesterOptions } from '@shared/semesters'
import { getCourseProgress } from '@shared/study-progress'
import type { CourseRailProps, CourseRailStats } from './types'

export function CourseRail({
  courses,
  chapters,
  points,
  tasks,
  materials,
  downloads,
  query,
  onQueryChange,
  semester,
  onSemesterChange,
  favoritesOnly,
  onToggleFavoritesOnly,
  attentionOnly,
  onToggleAttentionOnly,
  filteredCourses,
  activeCourseId,
  resumeMap,
  onResumeLastStudied,
  onSelectCourse,
  showDownloads,
  onToggleDownloads,
  activeDownloads,
  failedDownloads
}: CourseRailProps): JSX.Element {
  const semesterOptions = useMemo(() => listSemesterOptions(courses), [courses])

  const lastStudiedCourse = useMemo(
    () => resolveGlobalLastStudiedCourse(courses, chapters, resumeMap),
    [chapters, courses, resumeMap]
  )

  const courseStatsMap = useMemo(() => {
    const map = new Map<string, CourseRailStats>()
    for (const course of courses) {
      const prog = getCourseProgress(course.id, chapters, points)
      const pendingTasks = tasks.filter(
        (task) =>
          task.courseId === course.id &&
          task.status !== 'done' &&
          !['submitted', 'pending_review', 'reviewed', 'done'].includes(task.platformStatusKind)
      ).length
      const materialCount = materials.filter((item) => item.courseId === course.id).length
      map.set(course.id, {
        progress: prog.percent,
        pendingTasks,
        chapterCount: prog.chapterCount,
        materialCount
      })
    }
    return map
  }, [chapters, courses, materials, points, tasks])

  return (
    <aside className="course-rail" aria-label="课程列表">
      <div className="course-rail-top">
        <label className="course-rail-search">
          <Search size={13} />
          <input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="筛选课程…"
            aria-label="筛选课程"
          />
          {query ? (
            <button
              type="button"
              className="course-rail-clear"
              aria-label="清除搜索"
              onClick={() => onQueryChange('')}
            >
              <X size={12} />
            </button>
          ) : null}
        </label>
        <div className="course-rail-filters">
          {semesterOptions.length > 1 ? (
            <select
              className="course-rail-select"
              aria-label="筛选课程学期"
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
          ) : (
            <span className="course-rail-count">{filteredCourses.length} 门课程</span>
          )}
          <button
            type="button"
            className={favoritesOnly ? 'rail-pill active' : 'rail-pill'}
            aria-pressed={favoritesOnly}
            onClick={onToggleFavoritesOnly}
          >
            <Star size={11} fill={favoritesOnly ? 'currentColor' : 'none'} />
            收藏
          </button>
          <button
            type="button"
            className={attentionOnly ? 'rail-pill active' : 'rail-pill'}
            aria-pressed={attentionOnly}
            title="仅显示有未完成章节或待交作业的课程"
            onClick={onToggleAttentionOnly}
          >
            待处理
          </button>
        </div>
        {lastStudiedCourse && lastStudiedCourse.course.id !== activeCourseId ? (
          <button
            type="button"
            className="course-rail-resume"
            title={`回到上次学习的课程：${lastStudiedCourse.course.name}`}
            onClick={() =>
              onResumeLastStudied(lastStudiedCourse.course, lastStudiedCourse.record.chapterId)
            }
          >
            <History size={12} aria-hidden="true" />
            <span className="course-rail-resume-name">
              继续上次：{lastStudiedCourse.course.name}
            </span>
          </button>
        ) : null}
      </div>

      <div className="course-rail-list">
        {filteredCourses.length === 0 ? (
          <div className="course-rail-empty">没有匹配的课程</div>
        ) : (
          filteredCourses.map((course) => {
            const stats = courseStatsMap.get(course.id)
            const isSelected = activeCourseId === course.id
            const isLastStudied = lastStudiedCourse?.course.id === course.id
            return (
              <button
                key={course.id}
                type="button"
                data-course-id={course.id}
                className={isSelected ? 'course-rail-item active' : 'course-rail-item'}
                style={{ '--course-color': course.color } as CSSProperties}
                onClick={() => onSelectCourse(course.id)}
              >
                <span className="course-rail-dot" aria-hidden="true" />
                <span className="course-rail-info">
                  <span className="course-rail-name">
                    {course.name}
                    {course.favorite ? (
                      <Star size={10} className="course-rail-star" fill="currentColor" />
                    ) : null}
                  </span>
                  <span className="course-rail-sub">
                    {course.className
                      ? getCourseClassLabel(course)
                      : course.teacher || '未标注教师'}
                    {stats && stats.chapterCount > 0 && stats.progress !== null
                      ? ` · ${stats.progress}%`
                      : ''}
                    {isLastStudied ? (
                      <span className="course-rail-recent-tag"> · 上次学习</span>
                    ) : null}
                  </span>
                  {stats && stats.chapterCount > 0 && stats.progress !== null ? (
                    <span className="course-rail-progress" aria-hidden="true">
                      <span
                        className="course-rail-progress-fill"
                        style={{ width: `${stats.progress}%`, background: course.color }}
                      />
                    </span>
                  ) : null}
                </span>
                {stats && stats.pendingTasks > 0 ? (
                  <span className="course-rail-badge" title={`${stats.pendingTasks} 项待交作业`}>
                    {stats.pendingTasks}
                  </span>
                ) : null}
              </button>
            )
          })
        )}
      </div>

      <div className="course-rail-foot">
        <button
          type="button"
          className={showDownloads ? 'rail-downloads-btn active' : 'rail-downloads-btn'}
          onClick={onToggleDownloads}
        >
          <Download size={13} />
          <span>下载管理</span>
          {activeDownloads > 0 ? (
            <span className="course-rail-badge" title={`${activeDownloads} 项正在下载`}>
              {activeDownloads}
            </span>
          ) : failedDownloads > 0 ? (
            <span
              className="course-rail-badge danger"
              title={`${failedDownloads} 项下载失败或中断`}
            >
              {failedDownloads}
            </span>
          ) : downloads.length > 0 ? (
            <span className="rail-downloads-total">{downloads.length}</span>
          ) : null}
        </button>
      </div>
    </aside>
  )
}
