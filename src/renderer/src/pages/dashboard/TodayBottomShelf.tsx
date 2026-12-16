import { useMemo, type CSSProperties, type JSX, type ReactNode } from 'react'
import {
  ArrowRight,
  BellRing,
  CalendarClock,
  Check,
  Clock3,
  ListChecks,
  Megaphone,
  NotebookPen,
  Pin
} from 'lucide-react'
import type {
  AppNotice,
  Course,
  CourseActivitiesSnapshot,
  NavigateTarget,
  StudyNote,
  Task
} from '@shared/types'
import { countMarkdownCheckboxes } from '@shared/markdown'
import { selectDashboardReviewNotes, STUDY_NOTE_KIND_LABEL } from '@shared/notes'
import { dashboardReviewSummary } from '@shared/dashboard-tasks'
import {
  countActionableTasksByCourse,
  prioritizeDashboardNotices,
  type UpcomingExamsResult
} from '@shared/today-schedule'
import type { WeeklyRhythmSummary } from '@shared/today-delight'
import type { DashboardDataCondition, DashboardEmptyCopy } from '@shared/dashboard-empty'
import { resolveCourseShelfMotifs } from '@shared/course-motif'
import { getTaskStatusView } from '@shared/task-state'
import { formatDateTime, relativeTime } from '../../lib/format'
import { Badge } from '../../ui/primitives'
import { CourseMotifArt } from '../../components/CourseMotifArt'
import { TodayRhythmCard } from '../../components/TodayRhythmCard'
import { TodayActivitiesCard, type CourseActivityItem } from '../../components/TodayActivitiesCard'
import { SourcePill } from '../../components/SourceBadges'
import { useCourseDisplayTools } from './course-display'
import { platformTone } from './OpalHeroArtwork'

interface TodayBottomShelfProps {
  courses: Course[]
  todayActiveCourses: Course[]
  tasks: Task[]
  studyNotes: StudyNote[]
  notices: AppNotice[]
  now: Date
  readOnly: boolean
  dataCondition: DashboardDataCondition
  reviewEmpty: DashboardEmptyCopy
  noticesEmpty: DashboardEmptyCopy
  weeklyRhythm: WeeklyRhythmSummary
  upcomingExams: UpcomingExamsResult
  activitiesSnapshot?: CourseActivitiesSnapshot | null | undefined
  activitiesLoading?: boolean | undefined
  onOpenCourse: (course: Course) => void
  onOpenTask: (task: Task) => void
  onOpenNote?: ((note: StudyNote) => void) | undefined
  onNavigate: (target: NavigateTarget) => void
  onMarkNoticeRead?: ((id: string) => Promise<void>) | undefined
  onOpenCourseByKey?: ((courseKey: string) => void) | undefined
  onOpenActivity?: ((activity: CourseActivityItem) => void) | undefined
  onRefreshActivities?: (() => void) | undefined
  onOpenActivityOfficial?: ((url: string) => void) | undefined
  /** 内嵌完整日历：由 Dashboard 注入，保持卡片架 → 日历 → 桌面书架 → 课堂活动的原始顺序。 */
  children: ReactNode
}

/**
 * 首页底部书架区：我的课程卡片架、近 7 天节拍、桌面书架（等待批阅 / 近期考试 / 待复习笔记 /
 * 最新通知）与课堂活动监测。日历由 children 注入，落在卡片架与桌面书架之间。
 */
export function TodayBottomShelf({
  courses,
  todayActiveCourses,
  tasks,
  studyNotes,
  notices,
  now,
  readOnly,
  dataCondition,
  reviewEmpty,
  noticesEmpty,
  weeklyRhythm,
  upcomingExams,
  activitiesSnapshot,
  activitiesLoading,
  onOpenCourse,
  onOpenTask,
  onOpenNote,
  onNavigate,
  onMarkNoticeRead,
  onOpenCourseByKey,
  onOpenActivity,
  onRefreshActivities,
  onOpenActivityOfficial,
  children
}: TodayBottomShelfProps): JSX.Element {
  const { courseById, courseDisplay, courseLabel } = useCourseDisplayTools(courses)
  const platformName = '学习通'

  const pendingCountByCourse = useMemo(() => countActionableTasksByCourse(tasks), [tasks])

  const shelfCoursePool = useMemo(() => {
    const pool = todayActiveCourses.length > 0 ? todayActiveCourses : courses
    return [...pool].sort((a, b) => {
      const favorite = (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0)
      if (favorite !== 0) return favorite
      const pendingDiff =
        (pendingCountByCourse.get(b.id) ?? 0) - (pendingCountByCourse.get(a.id) ?? 0)
      if (pendingDiff !== 0) return pendingDiff
      return a.name.localeCompare(b.name)
    })
  }, [todayActiveCourses, courses, pendingCountByCourse])
  const shelfCourses = shelfCoursePool.slice(0, 4)
  // 书架封面与周课表磁贴共用同一套学科母题，保证同一门课两处图形一致。
  const shelfMotifMap = useMemo(() => resolveCourseShelfMotifs(shelfCourses), [shelfCourses])

  // 徽标计数与渲染列表来自同一次计算，避免两处规则漂移。
  const { reviewTasks, pendingReviewCount } = useMemo(() => dashboardReviewSummary(tasks), [tasks])
  const visibleReviewTasks = reviewTasks.slice(0, 4)

  const prioritizedNotices = useMemo(() => prioritizeDashboardNotices(notices, 5), [notices])
  const recentNotices = prioritizedNotices.items
  const reviewNotes = useMemo(() => selectDashboardReviewNotes(studyNotes, 3), [studyNotes])

  return (
    <>
      <div className={`opal-bottom-shelf${shelfCourses.length === 0 ? ' is-solo' : ''}`}>
        {shelfCourses.length > 0 ? (
          <section className="opal-course-shelf" aria-label="我的课程">
            <div className="opal-shelf-head">
              <h2>我的课程</h2>
              <button
                type="button"
                className="opal-shelf-link"
                onClick={() => onNavigate('courses')}
              >
                全部 {shelfCoursePool.length} 门 <span aria-hidden="true">→</span>
              </button>
            </div>
            <div className="opal-course-cards">
              {shelfCourses.map((course) => {
                const identity = courseDisplay(course)
                const pending = pendingCountByCourse.get(course.id) ?? 0
                const totalPoints = course.learningProgress?.totalPoints ?? 0
                const finishedPoints = course.learningProgress?.finishedPoints ?? 0
                const badge =
                  totalPoints > 0
                    ? `${Math.min(100, Math.round((finishedPoints / totalPoints) * 100))}%`
                    : pending > 0
                      ? `${pending} 待交`
                      : '本学期'
                const teacher = course.teacher?.trim()
                const meta = `${teacher || '未标注教师'} · ${
                  pending > 0 ? `${pending} 项待交` : `每周 ${course.schedule.length} 节`
                }`
                return (
                  <button
                    key={course.id}
                    type="button"
                    className="opal-course-cover"
                    style={{ '--course-color': course.color } as CSSProperties}
                    onClick={() => onOpenCourse(course)}
                    title={identity.fullLabel}
                  >
                    <span className="opal-course-cover-badge">{badge}</span>
                    <CourseMotifArt
                      kind={shelfMotifMap[course.id] ?? 'constellation'}
                      variant="cover"
                      className="opal-course-cover-art"
                    />
                    <span className="opal-course-cover-title">{identity.title}</span>
                    <span className="opal-course-cover-meta">{meta}</span>
                  </button>
                )
              })}
            </div>
          </section>
        ) : null}

        <div className="opal-rhythm-shelf">
          <TodayRhythmCard rhythm={weeklyRhythm} />
        </div>
      </div>

      {children}

      <aside
        className="today-column today-side-col opal-desk-shelf"
        aria-label="节拍、书桌一隅与通知"
      >
        {reviewTasks.length > 0 ? (
          <div className="today-review-block" aria-label="已提交待审核">
            <div className="studio-section-head today-review-head">
              <div className="studio-section-title today-review-title-group">
                <span className="today-review-indicator" aria-hidden="true" />
                <span className="today-review-heading">
                  <h3>等待批阅</h3>
                  <span className="today-review-heading-note">已提交 · 等待老师处理</span>
                </span>
                {pendingReviewCount > 0 ? (
                  <span
                    className="today-review-pending"
                    aria-label={`${pendingReviewCount} 项待审核`}
                  >
                    <strong>{pendingReviewCount}</strong>
                    <span>项待审核</span>
                  </span>
                ) : null}
                {pendingReviewCount === 0 || reviewTasks.length > pendingReviewCount ? (
                  <span className="studio-count-pill review" title="已提交和待审核总数">
                    {pendingReviewCount > 0
                      ? `共 ${reviewTasks.length} 项`
                      : `${reviewTasks.length} 项`}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className="today-review-all-link"
                onClick={() => onNavigate('records')}
              >
                查看全部提交 <ArrowRight size={12} />
              </button>
            </div>
            <div className="today-review-list">
              {visibleReviewTasks.map((task) => {
                const course = task.courseId ? courseById.get(task.courseId) : null
                const isPending = task.platformStatusKind === 'pending_review'
                return (
                  <button
                    key={task.id}
                    type="button"
                    className={`today-review-row${isPending ? ' is-pending' : ''}`}
                    onClick={() => onOpenTask(task)}
                  >
                    <span
                      className="today-course-dot"
                      style={{ background: course?.color ?? 'var(--ds-warning)' }}
                      aria-hidden="true"
                    />
                    <span className="today-review-copy">
                      <span className="today-review-title">{task.title}</span>
                      <span className="today-review-course">
                        {course ? courseLabel(course) : '未关联课程'}
                        <SourcePill source={task.source} />
                      </span>
                    </span>
                    <Badge
                      tone={platformTone(task.platformStatusKind)}
                      className={`today-review-badge platform-tag ${task.platformStatusKind}`}
                    >
                      <Clock3 size={11} aria-hidden="true" />
                      {getTaskStatusView(task, now).platformLabel}
                    </Badge>
                  </button>
                )
              })}
            </div>
          </div>
        ) : dataCondition === 'failure' ||
          dataCondition === 'partial' ||
          dataCondition === 'expired' ? (
          <div className="today-review-uncertain">
            <Clock3 size={13} aria-hidden="true" />
            <span>
              {reviewEmpty.title}：{reviewEmpty.description}
            </span>
          </div>
        ) : null}

        {upcomingExams.items.length > 0 ? (
          <div
            className={`today-side-block today-exam-block${upcomingExams.ongoingCount > 0 ? ' has-ongoing' : ''}`}
            aria-label="近期考试"
          >
            <div className="studio-section-head">
              <div className="studio-section-title">
                <CalendarClock size={13} aria-hidden="true" />
                <h2>近期考试</h2>
                <span className="studio-count-pill">{upcomingExams.items.length}</span>
              </div>
              <button
                type="button"
                className="today-exam-all-link"
                onClick={() => onNavigate('exams')}
              >
                全部考试 <ArrowRight size={12} />
              </button>
            </div>
            <div className="today-exam-list">
              {upcomingExams.items.map(({ exam, bucket, course, countdownLabel }) => (
                <button
                  key={exam.id}
                  type="button"
                  className="today-exam-row"
                  onClick={() => (course ? onOpenCourse(course) : onNavigate('exams'))}
                  title={course ? `进入课程「${course.name}」` : '查看考试安排'}
                >
                  <span className="today-exam-copy">
                    <span className="today-exam-title-row">
                      <span className="today-exam-title">{exam.title}</span>
                      <SourcePill source={exam.source} />
                    </span>
                    <span className="today-exam-meta">
                      {exam.courseName || '课程未标注'}
                      {exam.startAt ? ` · ${formatDateTime(exam.startAt)}` : ''}
                    </span>
                    {exam.location || exam.seatNumber ? (
                      <span className="today-exam-venue">
                        {[exam.campus, exam.location].filter(Boolean).join(' ')}
                        {exam.seatNumber ? (
                          <span className="today-exam-seat">座位 {exam.seatNumber}</span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                  <span className={`today-exam-pill${bucket === 'ongoing' ? ' is-ongoing' : ''}`}>
                    {countdownLabel}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <div className="today-desk-surface" aria-label="笔记与通知">
          {reviewNotes.items.length > 0 && onOpenNote ? (
            <div className="today-desk-section today-notes-block" aria-label="待复习与置顶笔记">
              <div className="studio-section-head">
                <div className="studio-section-title">
                  <NotebookPen size={13} aria-hidden="true" />
                  <h2>待复习笔记</h2>
                  {reviewNotes.toReviewCount > 0 ? (
                    <span className="studio-count-pill review">{reviewNotes.toReviewCount}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="today-notes-all-link"
                  onClick={() => onNavigate('courses')}
                >
                  课程空间 <ArrowRight size={12} />
                </button>
              </div>
              <div className="today-notes-list">
                {reviewNotes.items.map((note) => {
                  const course = note.courseId ? courseById.get(note.courseId) : null
                  const checklist = countMarkdownCheckboxes(note.content)
                  return (
                    <button
                      key={note.id}
                      type="button"
                      className="today-note-row"
                      onClick={() => onOpenNote(note)}
                    >
                      <span
                        className="today-course-dot"
                        style={{ background: course?.color ?? 'var(--ds-accent)' }}
                        aria-hidden="true"
                      />
                      <span className="today-note-copy">
                        <span className="today-note-title">
                          {note.pinned ? <Pin size={10} aria-hidden="true" /> : null}
                          <span>{note.title}</span>
                        </span>
                        <span className="today-note-meta">
                          {course ? courseLabel(course) : '未关联课程'} ·{' '}
                          {STUDY_NOTE_KIND_LABEL[note.kind]}
                          {checklist.total > 0 ? (
                            <span className="today-note-check">
                              <ListChecks size={10} aria-hidden="true" />
                              {checklist.checked}/{checklist.total}
                            </span>
                          ) : null}
                        </span>
                      </span>
                      {note.reviewState === 'to_review' ? (
                        <span className="nb-review-dot is-to_review">待复习</span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : null}

          <div className="today-desk-section today-notices-inline">
            <div className="studio-section-head">
              <div className="studio-section-title">
                <h2>最新通知</h2>
                {prioritizedNotices.unreadCount > 0 ? (
                  <span className="today-notice-unread-pill">
                    未读 {prioritizedNotices.unreadCount}
                  </span>
                ) : null}
              </div>
              <button type="button" className="text-link" onClick={() => onNavigate('notices')}>
                收件箱 <ArrowRight size={12} />
              </button>
            </div>

            {recentNotices.length > 0 && recentNotices.every((notice) => notice.isDemo) ? (
              <p className="today-notice-provenance">本地演示通知，不代表学习通平台数据</p>
            ) : null}

            {recentNotices.length === 0 ? (
              <div className="today-notice-empty">
                <BellRing size={15} aria-hidden="true" />
                <div className="today-notice-empty-copy">
                  <strong>{noticesEmpty.title}</strong>
                  <span>{noticesEmpty.description}</span>
                </div>
              </div>
            ) : (
              <div className="today-notice-list">
                {recentNotices.map((notice) => (
                  <button
                    key={notice.id}
                    type="button"
                    className="today-notice-row notice-item"
                    aria-label={`查看通知：${notice.title}`}
                    onClick={() => onNavigate('notices')}
                  >
                    <span className="today-notice-icon" aria-hidden="true">
                      <Megaphone size={12} />
                    </span>
                    <span className="today-notice-main">
                      <span className="today-notice-title">
                        {notice.read === false ? <span className="today-unread-dot" /> : null}
                        {notice.title}
                        <SourcePill source={notice.source} />
                      </span>
                      <span className="today-notice-meta">
                        <Clock3 size={10} />
                        {relativeTime(notice.publishedAt)} ·{' '}
                        {notice.isDemo
                          ? '演示通知'
                          : notice.courseName || notice.sender || platformName}
                      </span>
                    </span>
                    {!readOnly && onMarkNoticeRead && notice.read === false ? (
                      <span
                        className="today-notice-read-btn"
                        role="button"
                        tabIndex={-1}
                        aria-label="标记已读"
                        title="标记为已读"
                        onClick={(event) => {
                          event.stopPropagation()
                          void onMarkNoticeRead(notice.id)
                        }}
                      >
                        <Check size={12} aria-hidden="true" />
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {activitiesSnapshot &&
      (activitiesSnapshot.activities.length > 0 || activitiesSnapshot.health.hasIncompleteScans) ? (
        <section
          className="today-activities-section today-activities-block"
          aria-label="课堂活动监测"
        >
          <TodayActivitiesCard
            activities={activitiesSnapshot.activities}
            scans={activitiesSnapshot.scans}
            health={activitiesSnapshot.health}
            ignoredCourseKeys={activitiesSnapshot.ignoredCourseKeys}
            loading={activitiesLoading}
            readOnly={readOnly}
            lastCheckedAt={activitiesSnapshot.checkedAt}
            now={now}
            onRefresh={onRefreshActivities}
            onOpenCourse={onOpenCourseByKey}
            onOpenActivity={onOpenActivity}
            onOpenOfficialUrl={
              onOpenActivityOfficial
                ? (activity) => {
                    if (activity.sourceUrl) onOpenActivityOfficial(activity.sourceUrl)
                  }
                : undefined
            }
            onOpenAll={onOpenCourseByKey}
          />
        </section>
      ) : null}
    </>
  )
}
