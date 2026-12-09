import { type JSX } from 'react'
import { BellRing, CalendarClock, Clock3, ExternalLink, NotebookPen, Plus } from 'lucide-react'
import { errorMessage, formatDateTime, relativeTime } from '../../lib/format'
import { Badge, Button, EmptyState } from '../../ui/primitives'
import { CourseScorePanel } from '../../components/CourseScorePanel'
import type { CourseUpdatesTabProps } from './types'

export function CourseUpdatesTab({
  course,
  courseExams,
  courseNotices,
  exams,
  notices,
  ambiguous,
  scoreOverview,
  scoreLoading,
  onRefreshScore,
  onOpenOfficial,
  onOpenExamReviewNote,
  onCreateTaskFromNotice,
  onSaveNoticeAsNote,
  onViewAllExams,
  onViewAllNotices,
  notify
}: CourseUpdatesTabProps): JSX.Element {
  return (
    <div className="course-updates-pane">
      {course.source === 'chaoxing' || course.source === 'unipus' ? (
        <div style={{ marginBottom: 14 }}>
          <CourseScorePanel
            courseName={course.name}
            overview={scoreOverview}
            loading={scoreLoading}
            platform={course.source === 'unipus' ? 'unipus' : 'chaoxing'}
            {...(onRefreshScore ? { onRefresh: () => onRefreshScore(course) } : {})}
            onOpenOfficial={() => onOpenOfficial(course)}
          />
        </div>
      ) : null}
      {courseExams.length === 0 && courseNotices.length === 0 ? (
        <EmptyState
          compact
          icon={<BellRing size={18} />}
          title={ambiguous ? '存在多个同名教学班，请从跨课程视图查看' : '暂无本课考试或通知'}
          description={
            ambiguous
              ? '学习通的考试与通知记录仅提供课程名称而不含教学班 ID，为避免串班不在此处猜测归属。'
              : '同步到该课程的考试安排与课程通知会显示在这里。'
          }
          action={
            (exams.length > 0 && onViewAllExams) || (notices.length > 0 && onViewAllNotices) ? (
              <div className="course-empty-actions">
                {exams.length > 0 && onViewAllExams ? (
                  <Button variant="secondary" size="sm" onClick={onViewAllExams}>
                    <CalendarClock size={13} /> 查看全部考试（{exams.length}）
                  </Button>
                ) : null}
                {notices.length > 0 && onViewAllNotices ? (
                  <Button variant="secondary" size="sm" onClick={onViewAllNotices}>
                    <BellRing size={13} /> 打开通知收件箱（{notices.length}）
                  </Button>
                ) : null}
              </div>
            ) : undefined
          }
        />
      ) : (
        <>
          {courseExams.length > 0 ? (
            <div className="studio-subblock">
              <div className="studio-subhead-row">
                <h3 className="studio-subhead">
                  <CalendarClock size={13} /> 考试安排
                </h3>
                {onViewAllExams ? (
                  <button type="button" className="text-link" onClick={onViewAllExams}>
                    跨课程考试总览
                  </button>
                ) : null}
              </div>
              <div className="studio-flat-list">
                {courseExams.map((exam) => (
                  <div key={exam.id} className="studio-work-row">
                    <div className="studio-work-main">
                      <span className="studio-work-title">{exam.title}</span>
                      <span className="studio-work-sub">
                        {exam.startAt ? formatDateTime(exam.startAt) : '时间待确认'}
                        {exam.endAt ? ` — ${formatDateTime(exam.endAt)}` : ''}
                      </span>
                    </div>
                    <div className="studio-work-tail">
                      {exam.score ? <span className="studio-score-pill">{exam.score}</span> : null}
                      {exam.examStatus ? <Badge tone="neutral">{exam.examStatus}</Badge> : null}
                      {onOpenExamReviewNote ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          onClick={() => onOpenExamReviewNote(exam, course)}
                        >
                          <NotebookPen size={11} /> 备考笔记
                        </button>
                      ) : null}
                      {exam.sourceUrl ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          onClick={() =>
                            void window.studynext.app
                              .openExternal(exam.sourceUrl!)
                              .catch((error: unknown) => notify('error', errorMessage(error)))
                          }
                        >
                          官方页面 <ExternalLink size={11} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {courseNotices.length > 0 ? (
            <div className="studio-subblock">
              <div className="studio-subhead-row">
                <h3 className="studio-subhead">
                  <BellRing size={13} /> 课程通知
                </h3>
                {onViewAllNotices ? (
                  <button type="button" className="text-link" onClick={onViewAllNotices}>
                    查看全部通知
                  </button>
                ) : null}
              </div>
              <div className="studio-flat-list">
                {courseNotices.map((notice) => (
                  <div key={notice.id} className="studio-work-row">
                    <div className="studio-work-main">
                      <span className="studio-work-title">{notice.title}</span>
                      {notice.body ? <span className="studio-work-sub">{notice.body}</span> : null}
                    </div>
                    <div className="studio-work-tail">
                      <span className="studio-due-pill">
                        <Clock3 size={10} /> {relativeTime(notice.publishedAt)}
                      </span>
                      {onCreateTaskFromNotice ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          onClick={() => onCreateTaskFromNotice(notice, course)}
                        >
                          <Plus size={11} /> 转为任务
                        </button>
                      ) : null}
                      {onSaveNoticeAsNote ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          onClick={() => onSaveNoticeAsNote(notice, course)}
                        >
                          <NotebookPen size={11} /> 存为笔记
                        </button>
                      ) : null}
                      {notice.url ? (
                        <button
                          type="button"
                          className="studio-action-pill"
                          onClick={() =>
                            void window.studynext.app
                              .openExternal(notice.url!)
                              .catch((error: unknown) => notify('error', errorMessage(error)))
                          }
                        >
                          原页 <ExternalLink size={11} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
