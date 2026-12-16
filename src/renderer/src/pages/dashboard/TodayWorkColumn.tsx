import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type JSX,
  type SetStateAction
} from 'react'
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clock3,
  CloudOff,
  ExternalLink,
  NotebookPen,
  RefreshCw,
  X
} from 'lucide-react'
import type { Course, Exam, HomeworkDraftSummary, NavigateTarget, Task } from '@shared/types'
import { dueBucket, formatRemainingCompact } from '@shared/domain'
import { TASK_KIND_LABEL } from '@shared/constants'
import type { DashboardDataCondition, DashboardEmptyCopy } from '@shared/dashboard-empty'
import {
  canArchiveOverdueTask,
  formatDraftSummaryLabel,
  getTaskPortalAction,
  getTaskStatusView,
  isPlatformTask
} from '@shared/task-state'
import { findTaskClassConflict, formatMidnightBoundaryHint } from '@shared/today-schedule'
import { buildUpcomingWorkloadForecast, findRecentGradedEcho } from '@shared/today-delight'
import type { ScheduleAdjustment } from '@shared/schedule-rules'
import { dismissScoreEchoId, readDismissedScoreEchoIds } from '../../lib/desk-state'
import { ddlBurnDown } from '../../lib/format'
import { READ_ONLY_WORKSPACE_HINT } from '../../lib/workspace-capabilities'
import { Button, DdlBurnLine, EmptyState, TaskCheckMark } from '../../ui/primitives'
import { isUnclaimedEscape } from '../../components/modal-focus'
import { SourcePill } from '../../components/SourceBadges'
import { useCourseDisplayTools } from './course-display'
import { syncBannerTone } from './OpalHeroArtwork'

interface TodayWorkColumnProps {
  workspaceId: string
  courses: Course[]
  tasks: Task[]
  exams: Exam[]
  now: Date
  readOnly: boolean
  scheduleAdjustments?: readonly ScheduleAdjustment[] | undefined
  homeworkDraftSummaries?: Readonly<Record<string, HomeworkDraftSummary>> | undefined
  dataCondition: DashboardDataCondition
  todoEmpty: DashboardEmptyCopy
  openCount: number
  overdueCount: number
  openTasks: Task[]
  sereneClearHint: string | null
  activeClearMessage: string
  setClearQuoteIndex: Dispatch<SetStateAction<number>>
  isSyncing: boolean
  onOpenExam?: ((exam: Exam) => void) | undefined
  onOpenTask: (task: Task) => void
  onOpenTaskInPortal: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onToggleTask: (task: Task) => void
  onArchiveTask?: ((task: Task, archived: boolean) => void) | undefined
  onOpenOverdueTasks: () => void
  onQuickSync: () => void
  onConnectChaoxing?: (() => void) | undefined
  onNavigate: (target: NavigateTarget) => void
}

/**
 * 首页右栏：未来 7 天工作量预测抽屉、出分回响、今日清零态与待交作业列表。
 * 抽屉开合、回响收起与手动完成的微庆祝状态都是本栏的本地状态。
 */
export function TodayWorkColumn({
  workspaceId,
  courses,
  tasks,
  exams,
  now,
  readOnly,
  scheduleAdjustments,
  homeworkDraftSummaries,
  dataCondition,
  todoEmpty,
  openCount,
  overdueCount,
  openTasks,
  sereneClearHint,
  activeClearMessage,
  setClearQuoteIndex,
  isSyncing,
  onOpenExam,
  onOpenTask,
  onOpenTaskInPortal,
  onOpenSubmissionWorkbench,
  onToggleTask,
  onArchiveTask,
  onOpenOverdueTasks,
  onQuickSync,
  onConnectChaoxing,
  onNavigate
}: TodayWorkColumnProps): JSX.Element {
  const { courseById, courseLabel } = useCourseDisplayTools(courses)

  const forecastTriggerRef = useRef<HTMLButtonElement>(null)
  const [forecastOpen, setForecastOpen] = useState(false)
  const [selectedForecastKey, setSelectedForecastKey] = useState<string | null>(null)
  const [scoreEchoOpen, setScoreEchoOpen] = useState(false)
  const [justCompletedId, setJustCompletedId] = useState<string | null>(null)
  const celebrateTimerRef = useRef<number | null>(null)
  const [dismissedEchoIds, setDismissedEchoIds] = useState<Set<string>>(() =>
    readDismissedScoreEchoIds(workspaceId)
  )

  useEffect(() => {
    return () => {
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current)
    }
  }, [])

  /**
   * 手动完成本地任务时的克制微庆祝：只给该行复选框挂一个 `is-celebrating` 类，
   * 纯 CSS 触发涟漪环与微光点；平台任务永远不参与（状态由官方同步）。
   */
  const handleToggleTask = (task: Task): void => {
    if (!isPlatformTask(task) && task.status !== 'done') {
      setJustCompletedId(task.id)
      if (celebrateTimerRef.current !== null) window.clearTimeout(celebrateTimerRef.current)
      celebrateTimerRef.current = window.setTimeout(() => {
        setJustCompletedId(null)
        celebrateTimerRef.current = null
      }, 450)
    }
    onToggleTask(task)
  }

  useEffect(() => {
    setDismissedEchoIds(readDismissedScoreEchoIds(workspaceId))
    setForecastOpen(false)
    setScoreEchoOpen(false)
  }, [workspaceId])

  const todoEmptyAction = (() => {
    if (
      dataCondition === 'failure' ||
      dataCondition === 'partial' ||
      dataCondition === 'not_synced'
    ) {
      return (
        <Button variant="secondary" size="sm" onClick={onQuickSync} disabled={isSyncing}>
          <RefreshCw size={13} className={isSyncing ? 'spin' : undefined} />
          {dataCondition === 'failure' ? '重试同步' : '立即同步'}
        </Button>
      )
    }
    if (dataCondition === 'not_connected' || dataCondition === 'expired') {
      return (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => (onConnectChaoxing ? onConnectChaoxing() : onNavigate('settings'))}
        >
          连接学习通
        </Button>
      )
    }
    return (
      <Button variant="secondary" size="sm" onClick={() => onNavigate('courses')}>
        <BookOpen size={13} /> 进入课程空间
      </Button>
    )
  })()

  const todoEmptyIcon =
    dataCondition === 'failure' ? (
      <AlertTriangle size={18} />
    ) : dataCondition === 'not_connected' || dataCondition === 'expired' ? (
      <CloudOff size={18} />
    ) : dataCondition === 'partial' ||
      dataCondition === 'not_synced' ||
      dataCondition === 'unknown' ? (
      <Clock3 size={18} />
    ) : (
      <CheckCircle2 size={18} />
    )

  const workloadForecast = useMemo(
    () => buildUpcomingWorkloadForecast(tasks, exams, now),
    [tasks, exams, now]
  )
  const closeForecast = (): void => {
    setForecastOpen(false)
    forecastTriggerRef.current?.focus()
  }
  useEffect(() => {
    if (workloadForecast.triggerLabel) return
    setForecastOpen(false)
    setSelectedForecastKey(null)
  }, [workloadForecast.triggerLabel])
  useEffect(() => {
    if (!forecastOpen) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isUnclaimedEscape(event)) return
      event.preventDefault()
      closeForecast()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [forecastOpen])
  const activeForecastDay =
    workloadForecast.days.find((day) => day.dateKey === selectedForecastKey) ??
    workloadForecast.peakDay ??
    workloadForecast.days[0] ??
    null
  const gradedEcho = useMemo(
    () => findRecentGradedEcho(tasks, courses, dismissedEchoIds, now),
    [tasks, courses, dismissedEchoIds, now]
  )

  return (
    <section className="today-column today-work-col" aria-label="待交作业与等待批阅">
      <div className="studio-section-head">
        <div className="studio-section-title">
          <h2>待交作业</h2>
          {openCount > 0 ? <span className="studio-count-pill">{openCount}</span> : null}
          {overdueCount > 0 ? (
            <button
              type="button"
              className="studio-count-pill overdue studio-count-pill-btn"
              title="查看已逾期的待交作业"
              onClick={onOpenOverdueTasks}
            >
              逾期 {overdueCount}
            </button>
          ) : null}
        </div>
        <div className="today-work-head-actions">
          {workloadForecast.triggerLabel ? (
            <button
              type="button"
              className={`today-whisper-trigger is-forecast${forecastOpen ? ' is-open' : ''}`}
              onClick={() => {
                setForecastOpen((open) => !open)
                setScoreEchoOpen(false)
              }}
              ref={forecastTriggerRef}
              aria-expanded={forecastOpen}
              title="展开未来 7 天作业截止与考试安排"
            >
              <span className="today-whisper-dot" aria-hidden="true" />
              <span>{workloadForecast.triggerLabel}</span>
            </button>
          ) : null}
          {gradedEcho ? (
            <button
              type="button"
              className={`today-whisper-trigger is-score${scoreEchoOpen ? ' is-open' : ''}`}
              onClick={() => {
                setScoreEchoOpen((open) => !open)
                setForecastOpen(false)
              }}
              aria-expanded={scoreEchoOpen}
              title="查看近期出分与老师批语"
            >
              <span className="today-whisper-dot" aria-hidden="true" />
              <span>{gradedEcho.pillLabel}</span>
            </button>
          ) : null}
          <button type="button" className="text-link" onClick={() => onNavigate('tasks')}>
            全部作业与成绩 <ArrowRight size={12} />
          </button>
        </div>
      </div>

      {forecastOpen && workloadForecast.triggerLabel ? (
        <div
          className="today-forecast-drawer"
          role="region"
          aria-label="未来 7 天作业截止与考试安排"
        >
          <div className="today-forecast-head">
            <span className="today-forecast-title">未来 7 天截止与考试</span>
            <button
              type="button"
              className="today-forecast-close"
              onClick={closeForecast}
              aria-label="关闭预测"
              title="关闭预测（Esc）"
            >
              <X size={13} aria-hidden="true" />
              <span>关闭</span>
            </button>
          </div>
          <div className="today-forecast-days">
            {workloadForecast.days.map((day) => {
              const isSelected = activeForecastDay?.dateKey === day.dateKey
              return (
                <button
                  key={day.dateKey}
                  type="button"
                  className={`today-forecast-day is-${day.level}${isSelected ? ' is-selected' : ''}`}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedForecastKey(day.dateKey)}
                >
                  <span className="today-forecast-dots" aria-hidden="true">
                    {day.totalCount === 0 ? (
                      <span className="today-forecast-dot is-empty" />
                    ) : (
                      Array.from({ length: Math.min(4, day.totalCount) }, (_, idx) => (
                        <span key={idx} className="today-forecast-dot" />
                      ))
                    )}
                  </span>
                  <span className="today-forecast-label">{day.weekdayLabel}</span>
                </button>
              )
            })}
          </div>
          <div className="today-forecast-detail">
            {activeForecastDay && activeForecastDay.items.length > 0 ? (
              <>
                <strong>
                  {activeForecastDay.weekdayLabel}（{activeForecastDay.shortDate}）·{' '}
                  {activeForecastDay.totalCount} 项
                </strong>
                <ul>
                  {activeForecastDay.items.map((item) => (
                    <li key={`${item.kind}:${item.id}`}>
                      <button
                        type="button"
                        className={`today-forecast-item is-${item.kind}`}
                        onClick={() => {
                          closeForecast()
                          if (item.kind === 'exam') {
                            const exam = exams.find((entry) => entry.id === item.id)
                            if (exam && onOpenExam) onOpenExam(exam)
                            else onNavigate('exams')
                          } else {
                            const task = tasks.find((entry) => entry.id === item.id)
                            if (task) onOpenTask(task)
                          }
                        }}
                      >
                        <span className="today-forecast-item-kind">
                          {item.kind === 'exam' ? '考试' : '作业'}
                        </span>
                        <span className="today-forecast-item-time">{item.timeLabel}</span>
                        <span className="today-forecast-item-title">{item.title}</span>
                        <span className="today-forecast-item-hint">
                          {item.kind === 'exam' ? '考试开始' : '作业截止'}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <span>{'当天没有待交作业截止或未结束考试。'}</span>
            )}
          </div>
        </div>
      ) : null}

      {scoreEchoOpen && gradedEcho ? (
        <div className="today-score-echo-slip" role="region" aria-label="近期出分与批语">
          <div className="today-score-echo-main">
            <div className="today-score-echo-head">
              <span className="today-score-echo-kicker">
                {gradedEcho.isHighScore ? '稳稳高分' : '批阅回响'}
              </span>
              <strong className="today-score-echo-title">
                {gradedEcho.courseName ? `${gradedEcho.courseName} · ` : ''}
                {gradedEcho.task.title}
              </strong>
              {gradedEcho.scoreText ? (
                <span className="today-score-echo-grade">{gradedEcho.scoreText}</span>
              ) : null}
            </div>
            {gradedEcho.feedback ? (
              <p className="today-score-echo-quote">老师批语：“{gradedEcho.feedback}”</p>
            ) : null}
          </div>
          <div className="today-score-echo-actions">
            <button type="button" className="text-link" onClick={() => onOpenTask(gradedEcho.task)}>
              查看详情
            </button>
            <button
              type="button"
              className="today-score-echo-dismiss"
              onClick={() => {
                setDismissedEchoIds(dismissScoreEchoId(workspaceId, gradedEcho.signature))
                setScoreEchoOpen(false)
              }}
              title="收起这条出分回响"
              aria-label="收起出分回响"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}

      <div className="today-work-list">
        {sereneClearHint ? (
          <div
            className={`today-clear-state today-clear-serene${openTasks.length > 0 ? ' is-inline' : ''}`}
            role="status"
          >
            <svg className="today-clear-crest" viewBox="0 0 48 48" fill="none" aria-hidden="true">
              <circle className="today-clear-ring-outer" cx="24" cy="24" r="21" />
              <circle className="today-clear-ring" cx="24" cy="24" r="17" />
              <path className="today-clear-tick" d="M16 24.5 21.5 30 32.5 18.5" />
            </svg>
            <div className="today-clear-copy">
              <div className="today-clear-headline">
                <p className="today-clear-title">今日 DDL 已清空</p>
                <span className="today-clear-hint">{sereneClearHint}</span>
              </div>
              <p className="today-clear-whisper">{activeClearMessage}</p>
            </div>
            <button
              type="button"
              className="today-clear-cycle-btn"
              onClick={() => setClearQuoteIndex((index) => index + 1)}
            >
              换一句
            </button>
          </div>
        ) : null}
        {openTasks.length === 0 && !sereneClearHint ? (
          <div className={`today-clear-state tone-${syncBannerTone(dataCondition)}`}>
            <EmptyState
              compact
              icon={todoEmptyIcon}
              title={todoEmpty.title}
              description={todoEmpty.description}
              action={todoEmptyAction}
            />
          </div>
        ) : (
          openTasks.map((task) => {
            const course = task.courseId ? courseById.get(task.courseId) : null
            const bucket = dueBucket(task, now)
            const dueMs = new Date(task.dueAt).getTime() - now.getTime()
            const isUrgentToday =
              bucket === 'today' && Number.isFinite(dueMs) && dueMs > 0 && dueMs <= 6 * 3_600_000
            const statusView = getTaskStatusView(task, now)
            const midnightHint = formatMidnightBoundaryHint(task.dueAt)
            const burn = ddlBurnDown(task, now)
            const portalAction = getTaskPortalAction(task, course)
            const draftSummary = homeworkDraftSummaries?.[task.id]
            const classConflict = findTaskClassConflict(task, courses, scheduleAdjustments)
            const showPortalAction = isPlatformTask(task) || portalAction.target !== null
            const portalClass =
              portalAction.kind === 'answer'
                ? 'today-go-btn'
                : portalAction.disabled
                  ? 'today-go-btn subtle is-disabled'
                  : 'today-go-btn subtle'
            return (
              <div
                className={`today-task-row${bucket === 'overdue' ? ' is-overdue' : isUrgentToday ? ' is-urgent' : ''}`}
                key={task.id}
              >
                <span
                  className="today-task-well"
                  style={
                    {
                      '--task-course-color': course?.color ?? 'var(--ds-accent)'
                    } as CSSProperties
                  }
                >
                  {statusView.canToggleLocal ? (
                    <button
                      type="button"
                      className={`task-check${task.id === justCompletedId ? ' is-celebrating' : ''}`}
                      aria-label="标记为完成"
                      aria-pressed={false}
                      disabled={readOnly}
                      title={readOnly ? READ_ONLY_WORKSPACE_HINT : undefined}
                      onClick={() => handleToggleTask(task)}
                    >
                      <TaskCheckMark />
                      {task.id === justCompletedId ? (
                        <span className="task-check-burst" aria-hidden="true" />
                      ) : null}
                    </button>
                  ) : (
                    <span
                      className="task-check is-static"
                      title="学习通作业状态由平台同步"
                      aria-label="学习通作业"
                    >
                      <span className="today-platform-dot" aria-hidden="true" />
                    </span>
                  )}
                </span>

                <button type="button" className="today-task-main" onClick={() => onOpenTask(task)}>
                  <span className="today-task-title">{task.title}</span>
                  <span className="today-task-meta">
                    {course ? (
                      <span
                        className="today-course-dot"
                        style={{ background: course.color }}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span>
                      {course ? courseLabel(course) : '本地任务'} · {TASK_KIND_LABEL[task.kind]}
                    </span>
                    <SourcePill source={task.source} />
                  </span>
                </button>

                <div className="today-task-tail">
                  {draftSummary ? (
                    onOpenSubmissionWorkbench ? (
                      <button
                        type="button"
                        className={`draft-stage-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          onOpenSubmissionWorkbench(task)
                        }}
                        title={
                          draftSummary.lastStagedAt
                            ? '已填入提交区，点击打开作业准备区继续核对或提交'
                            : '本地已有未提交草稿，点击打开作业准备区继续编辑'
                        }
                      >
                        <NotebookPen size={11} aria-hidden="true" />
                        <span>{formatDraftSummaryLabel(draftSummary)}</span>
                      </button>
                    ) : (
                      <span
                        className={`draft-stage-pill${draftSummary.lastStagedAt ? ' is-staged' : ''}`}
                      >
                        <NotebookPen size={11} aria-hidden="true" />
                        <span>{formatDraftSummaryLabel(draftSummary)}</span>
                      </span>
                    )
                  ) : null}
                  {classConflict ? (
                    <span
                      className="ddl-class-conflict-pill"
                      title={
                        classConflict.kind === 'during_class'
                          ? `截止时间与「${classConflict.courseName}」（${classConflict.startTime}–${classConflict.endTime}）上课重合，建议提前提交`
                          : `下课后 15 分钟内截止（${classConflict.courseName} ${classConflict.startTime}–${classConflict.endTime}），建议提前准备`
                      }
                    >
                      <AlertTriangle size={11} aria-hidden="true" />
                      <span>
                        {classConflict.kind === 'during_class' ? '上课时截止' : '下课即截止'}
                      </span>
                    </span>
                  ) : null}
                  <span className={`studio-due-pill ${isUrgentToday ? 'urgent' : bucket}`}>
                    <DdlBurnLine burn={burn} />
                    {formatRemainingCompact(task.dueAt, now)}
                  </span>
                  {midnightHint ? (
                    <span className="opal-day-deadline-boundary" title={midnightHint.fullHint}>
                      {midnightHint.shortHint}
                    </span>
                  ) : null}
                  {!readOnly && onArchiveTask && canArchiveOverdueTask(task, now) ? (
                    <button
                      type="button"
                      className="today-archive-btn"
                      onClick={() => onArchiveTask(task, true)}
                      title="已截止无法作答？移出待交并归档（保留“未提交”原貌，随时可恢复）"
                      aria-label="已截止无法作答，移出待交并归档"
                    >
                      <Archive size={12} aria-hidden="true" />
                      <span>归档</span>
                    </button>
                  ) : null}
                  {showPortalAction ? (
                    <button
                      type="button"
                      className={portalClass}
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
          })
        )}
      </div>
    </section>
  )
}
