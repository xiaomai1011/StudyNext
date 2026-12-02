import { useMemo, type JSX } from 'react'
import { CheckCircle2, Circle, Clock3, ExternalLink, FileText, Plus } from 'lucide-react'
import { TASK_KIND_LABEL } from '@shared/constants'
import { dueBucket, formatRemainingCompact } from '@shared/domain'
import {
  getTaskPortalAction,
  getTaskScoreView,
  getTaskStatusView,
  isPlatformTask,
  isTaskActionable
} from '@shared/task-state'
import { Badge, Button, EmptyState } from '../../ui/primitives'
import { platformStatusTone } from '../../ui/status'
import type { CourseTasksTabProps } from './types'

export function CourseTasksTab({
  course,
  tasks,
  taskFilter,
  onTaskFilterChange,
  onCreateTaskForCourse,
  onOpenTask,
  onOpenTaskInPortal,
  onToggleTask
}: CourseTasksTabProps): JSX.Element {
  const openCourseTaskCount = useMemo(
    () => tasks.filter((task) => isTaskActionable(task)).length,
    [tasks]
  )
  const doneCourseTaskCount = tasks.length - openCourseTaskCount

  const visibleCourseTasks = useMemo(() => {
    if (taskFilter === 'open') return tasks.filter((task) => isTaskActionable(task))
    if (taskFilter === 'done') return tasks.filter((task) => !isTaskActionable(task))
    return tasks
  }, [taskFilter, tasks])

  return (
    <div className="course-tasks-pane">
      <div className="course-pane-bar">
        <div className="course-filter-pills" role="group" aria-label="筛选本课作业">
          <button
            type="button"
            className={taskFilter === 'all' ? 'rail-pill active' : 'rail-pill'}
            aria-pressed={taskFilter === 'all'}
            onClick={() => onTaskFilterChange('all')}
          >
            全部 {tasks.length}
          </button>
          <button
            type="button"
            className={taskFilter === 'open' ? 'rail-pill active' : 'rail-pill'}
            aria-pressed={taskFilter === 'open'}
            onClick={() => onTaskFilterChange('open')}
          >
            待交 {openCourseTaskCount}
          </button>
          <button
            type="button"
            className={taskFilter === 'done' ? 'rail-pill active' : 'rail-pill'}
            aria-pressed={taskFilter === 'done'}
            onClick={() => onTaskFilterChange('done')}
          >
            已交与批阅 {doneCourseTaskCount}
          </button>
        </div>
        {onCreateTaskForCourse ? (
          <Button variant="secondary" size="sm" onClick={() => onCreateTaskForCourse(course.id)}>
            <Plus size={13} /> 新建本课任务
          </Button>
        ) : null}
      </div>
      {tasks.length === 0 ? (
        <EmptyState
          compact
          icon={<FileText size={18} />}
          title="该课程目前没有作业"
          description="同步到的学习通作业和本地创建的任务都会按紧迫度排列在这里。"
          action={
            onCreateTaskForCourse ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onCreateTaskForCourse(course.id)}
              >
                <Plus size={13} /> 新建本课任务
              </Button>
            ) : undefined
          }
        />
      ) : visibleCourseTasks.length === 0 ? (
        <EmptyState
          compact
          icon={<FileText size={18} />}
          title={taskFilter === 'open' ? '本课暂无待交作业' : '本课暂无已交或批阅记录'}
          description="切换到「全部」可查看该课程所有作业记录。"
          action={
            <Button variant="secondary" size="sm" onClick={() => onTaskFilterChange('all')}>
              查看全部作业
            </Button>
          }
        />
      ) : (
        <div className="studio-flat-list">
          {visibleCourseTasks.map((task) => {
            const statusView = getTaskStatusView(task)
            const scoreView = getTaskScoreView(task)
            const portalAction = getTaskPortalAction(task, course)
            const showPortalAction = isPlatformTask(task) || portalAction.target !== null
            const bucket = dueBucket(task)
            const actionable = isTaskActionable(task)
            const platformCompleted =
              task.platformStatusKind === 'done' ||
              task.platformStatusKind === 'reviewed' ||
              task.status === 'done'
            const platformPending =
              !platformCompleted &&
              (task.platformStatusKind === 'pending_review' ||
                task.platformStatusKind === 'submitted')
            return (
              <div key={task.id} className="studio-work-row">
                {statusView.canToggleLocal ? (
                  <button
                    type="button"
                    className={task.status === 'done' ? 'task-check checked' : 'task-check'}
                    aria-label={task.status === 'done' ? '标记为待完成' : '标记为完成'}
                    onClick={() => onToggleTask(task)}
                  >
                    <CheckCircle2 />
                  </button>
                ) : platformCompleted ? (
                  <span className="task-check is-static checked" title="学习通状态：已完成">
                    <CheckCircle2 />
                  </span>
                ) : platformPending ? (
                  <span className="task-check is-static is-pending" title="已提交，等待审核">
                    <Clock3 />
                  </span>
                ) : (
                  <span className="task-check is-static" title="学习通任务状态由平台同步">
                    <Circle />
                  </span>
                )}
                <button type="button" className="studio-work-main" onClick={() => onOpenTask(task)}>
                  <span className="studio-work-title">{task.title}</span>
                  <span className="studio-work-sub">
                    {TASK_KIND_LABEL[task.kind]}
                    {task.attachments.length > 0 ? ` · ${task.attachments.length} 个附件` : ''}
                    {task.teacherFeedback ? ` · 批语：${task.teacherFeedback}` : ''}
                  </span>
                </button>
                <div className="studio-work-tail">
                  {scoreView.state === 'graded' ? (
                    <span className="studio-score-pill">{scoreView.text}</span>
                  ) : null}
                  {statusView.platformLabel ? (
                    <Badge
                      tone={platformStatusTone(statusView.platformClass ?? 'unknown')}
                      className={`platform-tag ${statusView.platformClass ?? 'unknown'}`}
                    >
                      {statusView.platformLabel}
                    </Badge>
                  ) : null}
                  {actionable ? (
                    <span className={`studio-due-pill ${bucket}`}>
                      {formatRemainingCompact(task.dueAt)}
                    </span>
                  ) : null}
                  {showPortalAction ? (
                    <button
                      type="button"
                      className={
                        portalAction.kind === 'answer'
                          ? 'studio-action-pill primary'
                          : portalAction.disabled
                            ? 'studio-action-pill is-disabled'
                            : 'studio-action-pill'
                      }
                      onClick={() => onOpenTaskInPortal(task)}
                      disabled={portalAction.disabled}
                      aria-disabled={portalAction.disabled}
                      title={portalAction.title}
                    >
                      {portalAction.label} <ExternalLink size={11} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
