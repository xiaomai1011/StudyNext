import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Bell,
  BookOpen,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  Download,
  ExternalLink,
  History,
  ListChecks,
  MessageSquareText,
  Monitor,
  NotebookPen,
  Paperclip,
  Pencil,
  RefreshCw,
  Trash2,
  UploadCloud
} from 'lucide-react'
import type { Course, HomeworkSubmissionDraft, StudyNote, Task, TaskChange } from '@shared/types'
import { formatRemainingCompact } from '@shared/domain'
import { countMarkdownCheckboxes } from '@shared/markdown'
import { STUDY_NOTE_KIND_LABEL, STUDY_NOTE_REVIEW_LABEL } from '@shared/notes'
import {
  canArchiveOverdueTask,
  formatTaskShareText,
  getTaskPortalAction,
  getTaskScoreView,
  isPlatformTask,
  isTaskActionable,
  isTaskClosedOrArchived,
  platformStatusLabel
} from '@shared/task-state'
import {
  formatUnknownDueLabel,
  getTaskDetailDueBanner,
  getTaskDetailReminderLine,
  isPlaceholderTaskDescription
} from '@shared/task-workflow'
import { formatMidnightBoundaryHint } from '@shared/today-schedule'
import { dataSourceLabel } from '@shared/platform-connector'
import { Modal } from './Modal'
import { errorMessage, formatDateTime, formatDueAt, kindLabel, priorityLabel } from '../lib/format'
import { Badge, Button } from '../ui/primitives'
import { platformStatusTone, scoreTone } from '../ui/status'
import { useMinuteClock } from '../hooks/useMinuteClock'

import { READ_ONLY_WORKSPACE_HINT, type WorkspaceCapabilities } from '../lib/workspace-capabilities'

interface TaskDetailProps {
  task: Task
  course: Course | null
  linkedNotes?: StudyNote[] | undefined
  readOnly?: boolean | undefined
  capabilities?: WorkspaceCapabilities
  onClose: () => void
  onEdit: () => void
  onOpenInPortal: () => void
  onTaskRefreshed?: (task: Task) => void
  onOpenSubmissionWorkbench?: ((task: Task) => void) | undefined
  onOpenCourse?: (() => void) | undefined
  onOpenNote?: ((note: StudyNote) => void) | undefined
  onCreateTaskNote?: ((task: Task) => void) | undefined
  onDelete: () => void
  onToggle: () => Promise<void>
  onArchive?: ((archived: boolean) => Promise<void>) | undefined
}

type ScoreRingTier = 'emerald' | 'cobalt' | 'amber' | 'crimson'

const SCORE_NUMBER_RE = /-?\d+(?:\.\d+)?/

/** 仅在能解析出 0–100 百分比时返回，用于详情页成绩环。 */
function scorePercent(score: string | null, fullScore: string | null): number | null {
  const value = Number(SCORE_NUMBER_RE.exec(score ?? '')?.[0] ?? Number.NaN)
  if (!Number.isFinite(value) || value < 0) return null
  const full = Number(SCORE_NUMBER_RE.exec(fullScore ?? '')?.[0] ?? Number.NaN)
  const percent = Number.isFinite(full) && full > 0 ? (value / full) * 100 : value
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  return percent
}

function scoreRingTier(percent: number): ScoreRingTier {
  if (percent >= 90) return 'emerald'
  if (percent >= 80) return 'cobalt'
  if (percent >= 60) return 'amber'
  return 'crimson'
}

/** 附件类型辨识度：只展示真实扩展名，不猜测、不补全。 */
function attachmentTypeLabel(name: string): string {
  const dot = name.lastIndexOf('.')
  if (dot <= 0 || dot === name.length - 1) return '文件'
  const ext = name.slice(dot + 1).trim()
  if (!ext || ext.length > 5 || !/^[\da-z]+$/i.test(ext)) return '文件'
  return ext.toUpperCase()
}

export function TaskDetail({
  task,
  course,
  linkedNotes = [],
  capabilities,
  readOnly = capabilities?.readOnly ?? false,
  onClose,
  onEdit,
  onOpenInPortal,
  onTaskRefreshed,
  onOpenSubmissionWorkbench,
  onOpenCourse,
  onOpenNote,
  onCreateTaskNote,
  onDelete,
  onToggle,
  onArchive
}: TaskDetailProps) {
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState<TaskChange[]>([])
  const [historyState, setHistoryState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [historyNonce, setHistoryNonce] = useState(0)
  const [attachmentBusyIndex, setAttachmentBusyIndex] = useState<number | null>(null)
  const [refreshingDetail, setRefreshingDetail] = useState(false)
  const autoRefreshedTaskRef = useRef<string | null>(null)
  const [attachmentNotice, setAttachmentNotice] = useState<{
    tone: 'success' | 'error'
    text: string
  } | null>(null)
  const [submissionDraft, setSubmissionDraft] = useState<HomeworkSubmissionDraft | null>(null)
  const [copiedShare, setCopiedShare] = useState(false)
  const copyTimerRef = useRef<number | null>(null)
  const now = useMinuteClock()

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    }
  }, [])

  const handleCopyShareText = useCallback(async () => {
    const text = formatTaskShareText(task, course?.name)
    try {
      await navigator.clipboard.writeText(text)
      setCopiedShare(true)
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedShare(false)
      }, 1800)
    } catch {
      setAttachmentNotice({ tone: 'error', text: '复制到剪贴板失败，请手动复制任务标题与截止时间' })
    }
  }, [course?.name, task])

  const done = task.status === 'done'
  const actionable = isTaskActionable(task)
  const closedOrArchived = isTaskClosedOrArchived(task)
  const canArchiveOverdue = canArchiveOverdueTask(task)
  // 与倒计时共用同一分钟时钟，避免 dueBanner 与倒计时胶囊在同一分钟边界上互相矛盾。
  const dueBanner = getTaskDetailDueBanner(task, now)
  const dueLabel = formatDueAt(task.dueAt)
  const midnightHint = formatMidnightBoundaryHint(task.dueAt)
  const remainingText = dueLabel ? formatRemainingCompact(task.dueAt, now) : ''
  /**
   * dueBanner.label 已内含倒计时（今天/3 天内/稍后/已逾期）时不再重复渲染倒计时胶囊，
   * 只在 banner 未覆盖倒计时信息时补一个独立胶囊，杜绝「3 天内截止 · 2 天 3 小时后截止」+ 重复倒计时。
   */
  const showStandaloneCountdown =
    actionable && remainingText !== '' && !dueBanner.label.includes(remainingText)
  const reminderLine = getTaskDetailReminderLine(task)
  const platformTask = isPlatformTask(task)
  const chaoxingTask = task.source === 'chaoxing'
  const canRefreshDetail = chaoxingTask && !readOnly && Boolean(task.sourceUrl)
  const shouldAutoRefreshDetail =
    canRefreshDetail &&
    !closedOrArchived &&
    task.attachments.length === 0 &&
    (task.platformStatusKind === 'not_submitted' ||
      task.platformStatusKind === 'unknown' ||
      task.platformStatusKind === 'pending_review')
  const scoreView = getTaskScoreView(task)
  const scoreRing = scoreView.state === 'graded' ? scorePercent(task.score, task.fullScore) : null
  const portalAction = getTaskPortalAction(task, course)
  const primaryPortal = portalAction.kind === 'answer'
  const draftFileCount = submissionDraft?.answers.reduce((sum, a) => sum + a.files.length, 0) ?? 0
  const hasDraftText =
    submissionDraft?.answers.some((a) => a.contentMarkdown.trim().length > 0) ?? false
  const hasDraft = draftFileCount > 0 || hasDraftText
  const supportsWorkbench = Boolean(
    onOpenSubmissionWorkbench && (task.kind === 'homework' || chaoxingTask)
  )
  const showActionStage =
    supportsWorkbench && (actionable || hasDraft || (!platformTask && !closedOrArchived))
  const meaningfulDescription = isPlaceholderTaskDescription(task.description)
    ? ''
    : task.description.trim()
  const platformLabel = platformStatusLabel(task.platformStatusKind)
  const showSeparatePlatformPill =
    platformTask && !dueBanner.label.startsWith(platformLabel) && platformLabel !== '未同步'
  const isGradedOrFeedback = Boolean(task.teacherFeedback || scoreView.state === 'graded')

  useEffect(() => {
    let active = true
    setSubmissionDraft(null)
    const request = window.studynext?.homeworkSubmission?.getDraft?.(task.id)
    if (!request) return
    void request
      .then((draft) => {
        if (!active) return
        setSubmissionDraft(draft)
      })
      .catch(() => {
        if (!active) return
        setSubmissionDraft(null)
      })
    return () => {
      active = false
    }
  }, [task.id])

  useEffect(() => {
    let active = true
    setHistoryState('loading')
    void window.studynext.tasks
      .history(task.id)
      .then((rows) => {
        if (!active) return
        setHistory(rows)
        setHistoryState('ready')
      })
      .catch(() => {
        if (!active) return
        setHistory([])
        setHistoryState('error')
      })
    return () => {
      active = false
    }
  }, [task.id, task.updatedAt, historyNonce])

  const refreshDetail = useCallback(
    async (quiet: boolean): Promise<void> => {
      if (!window.studynext.tasks.refreshDetail) return
      setRefreshingDetail(true)
      if (!quiet) setAttachmentNotice(null)
      try {
        const next = await window.studynext.tasks.refreshDetail(task.id)
        onTaskRefreshed?.(next)
        if (!quiet) setAttachmentNotice({ tone: 'success', text: '已刷新学习通作业详情。' })
        setHistoryNonce((n) => n + 1)
      } catch (error) {
        if (!quiet) setAttachmentNotice({ tone: 'error', text: errorMessage(error) })
      } finally {
        setRefreshingDetail(false)
      }
    },
    [onTaskRefreshed, task.id]
  )

  useEffect(() => {
    if (!shouldAutoRefreshDetail || autoRefreshedTaskRef.current === task.id) return
    autoRefreshedTaskRef.current = task.id
    void refreshDetail(true)
  }, [refreshDetail, shouldAutoRefreshDetail, task.id])

  const toggle = async (): Promise<void> => {
    setBusy(true)
    try {
      await onToggle()
    } finally {
      setBusy(false)
    }
  }

  const handleArchiveToggle = async (archived: boolean): Promise<void> => {
    if (!onArchive) return
    setBusy(true)
    try {
      await onArchive(archived)
      setHistoryNonce((n) => n + 1)
    } finally {
      setBusy(false)
    }
  }

  const downloadAttachment = async (index: number): Promise<void> => {
    setAttachmentBusyIndex(index)
    setAttachmentNotice(null)
    try {
      await window.studynext.tasks.downloadAttachment(task.id, index)
      setAttachmentNotice({
        tone: 'success',
        text: `已开始下载：${task.attachments[index]?.name ?? '附件'}`
      })
    } catch (error) {
      setAttachmentNotice({ tone: 'error', text: errorMessage(error) })
    } finally {
      setAttachmentBusyIndex(null)
    }
  }

  const openExternal = (): void => {
    if (portalAction.target) {
      void window.studynext.app.openExternal(portalAction.target.url)
    }
  }

  const openLabel = portalAction.label
  const degradedEntryNotice = !platformTask
    ? null
    : portalAction.kind === 'unavailable'
      ? {
          tone: 'warning' as const,
          title: '没有可用的官方入口',
          body: `${portalAction.title}；不会猜测或构造官方 URL。`
        }
      : portalAction.kind === 'course'
        ? {
            tone: 'info' as const,
            title: '作业原页不可用，已降级到课程页',
            body: '该入口指向所属课程，进入课程后请在平台内自行定位作业。'
          }
        : null
  const confirmedOfficialSubmission =
    platformTask &&
    Boolean(
      task.submittedAt ||
      ['submitted', 'pending_review', 'reviewed', 'done'].includes(task.platformStatusKind)
    )
  const showScoreFact = platformTask || scoreView.state === 'graded' || Boolean(task.fullScore)
  const factColumns = 1 + (task.submittedAt ? 1 : 0) + (showScoreFact ? 1 : 0)

  const sourceLabel =
    task.source === 'demo'
      ? '演示数据'
      : task.source === 'manual'
        ? '手动创建'
        : task.source === 'import'
          ? '本地学习快照'
          : task.source === 'unipus'
            ? 'U校园 Web Session'
            : task.source === 'chaoxing'
              ? '学习通 Web Session'
              : `${dataSourceLabel(task.source)} 只读同步`

  return (
    <Modal
      title="任务详情"
      {...(readOnly ? { subtitle: READ_ONLY_WORKSPACE_HINT } : {})}
      onClose={onClose}
      footer={
        <>
          {platformTask ? (
            <span className="b2-footer-meta">
              {dataSourceLabel(task.source)}同步
              {task.manualFields.length > 0
                ? ` · 已保留 ${task.manualFields.length} 项本地修改`
                : ''}
            </span>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="b2-detail-delete"
              onClick={onDelete}
              disabled={readOnly}
              title="删除本地任务"
              aria-label="删除任务"
            >
              <Trash2 size={14} /> 删除
            </Button>
          )}
          <span className="spacer" />
          {platformTask ? (
            <>
              <Button variant="secondary" size="sm" onClick={onEdit} disabled={readOnly}>
                <Pencil size={14} /> 编辑提醒与备注
              </Button>
              {!showActionStage ? (
                <>
                  {supportsWorkbench &&
                  onOpenSubmissionWorkbench &&
                  (!closedOrArchived || hasDraft) ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenSubmissionWorkbench(task)}
                      disabled={readOnly && !hasDraft}
                    >
                      <UploadCloud size={14} /> 草稿与上传
                    </Button>
                  ) : null}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={openExternal}
                    disabled={!portalAction.target}
                    title={portalAction.target ? '在浏览器打开' : portalAction.title}
                  >
                    <ExternalLink size={14} /> 在浏览器打开
                  </Button>
                  <Button
                    variant={primaryPortal ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={onOpenInPortal}
                    disabled={portalAction.disabled}
                    aria-disabled={portalAction.disabled}
                    title={portalAction.title}
                  >
                    <Monitor size={14} /> {openLabel}
                  </Button>
                </>
              ) : null}
            </>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={onEdit} disabled={readOnly}>
                <Pencil size={14} /> 编辑
              </Button>
              <Button
                variant={done ? 'secondary' : 'primary'}
                size="sm"
                onClick={() => void toggle()}
                disabled={busy || readOnly}
              >
                {done ? <Circle size={14} /> : <CheckCircle2 size={14} />}
                {done ? '标记为待完成' : '标记为完成'}
              </Button>
            </>
          )}
        </>
      }
    >
      <div
        className="b2-detail-body"
        style={{ '--detail-accent': course?.color ?? 'var(--ds-accent)' } as CSSProperties}
      >
        <header className="b2-detail-hero">
          <div className="b2-detail-hero-main">
            <h2 className="b2-detail-title">{task.title}</h2>
            <div className="b2-detail-pills">
              {confirmedOfficialSubmission ? <Badge tone="success">官方已确认提交</Badge> : null}
              {showSeparatePlatformPill ? (
                <Badge tone={platformStatusTone(task.platformStatusKind)}>{platformLabel}</Badge>
              ) : !platformTask ? (
                <Badge tone={done ? 'success' : 'neutral'}>{done ? '已完成' : '未完成'}</Badge>
              ) : null}
              <span className={`b2-detail-due is-${dueBanner.tone}`}>{dueBanner.label}</span>
              {showStandaloneCountdown ? (
                <span className="b2-detail-countdown">{remainingText}</span>
              ) : null}
              <span className="b2-detail-kind-pill">{kindLabel(task.kind)}</span>
              {task.priority === 'high' ? (
                <Badge tone="danger">{priorityLabel(task.priority)}</Badge>
              ) : null}
            </div>
            <div className="b2-detail-course-line">
              <BookOpen size={13} aria-hidden="true" />
              {course && onOpenCourse ? (
                <button
                  type="button"
                  className="link-button"
                  onClick={onOpenCourse}
                  title="进入该课程空间查看章节与资料"
                >
                  {course.name}
                </button>
              ) : (
                <span>{course?.name ?? '未关联课程'}</span>
              )}
              {course?.className ? (
                <span className="b2-detail-class" title={course.className}>
                  {course.className}
                </span>
              ) : null}
              <button
                type="button"
                className={`task-copy-share-btn${copiedShare ? ' is-copied' : ''}`}
                onClick={() => void handleCopyShareText()}
                title={`复制提醒文案：${formatTaskShareText(task, course?.name)}`}
                aria-label="复制任务提醒文案"
              >
                {copiedShare ? (
                  <Check size={12} aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                <span>{copiedShare ? '已复制' : '复制提醒'}</span>
              </button>
            </div>
          </div>
          {scoreView.state === 'graded' ? (
            <div className="b2-hero-score" data-score-state={scoreView.state}>
              {scoreRing !== null ? (
                <svg
                  className={`b2-score-ring is-${scoreRingTier(scoreRing)}`}
                  viewBox="0 0 36 36"
                  fill="none"
                  aria-hidden="true"
                >
                  <circle className="b2-score-ring-track" cx="18" cy="18" r="15" />
                  <circle
                    className="b2-score-ring-arc"
                    cx="18"
                    cy="18"
                    r="15"
                    pathLength={100}
                    style={{ '--ring-fill': `${Math.round(scoreRing)}` } as CSSProperties}
                  />
                </svg>
              ) : null}
              <div className="b2-hero-score-copy">
                <strong className={`b2-score ${scoreTone(scoreView.state)}`}>
                  {scoreView.text}
                </strong>
                <span>已出分</span>
              </div>
            </div>
          ) : null}
        </header>

        {task.teacherFeedback ? (
          <section className="b2-detail-section b2-feedback-section" aria-label="教师批语">
            <div className="n7-detail-review-head">
              <h3>
                <MessageSquareText size={13} aria-hidden="true" /> 教师批语
              </h3>
            </div>
            <blockquote className="b2-detail-feedback">{task.teacherFeedback}</blockquote>
          </section>
        ) : null}

        {closedOrArchived ? (
          <section className="b2-entry-notice is-archived" aria-label="已截止归档状态说明">
            <div className="b2-entry-notice-icon">
              <Archive size={15} />
            </div>
            <div className="b2-entry-notice-copy">
              <strong>
                {task.submissionClosed
                  ? `${dataSourceLabel(task.source)}已关闭该作业作答入口`
                  : '已归档移出待交清单'}
              </strong>
              <p>
                {task.submissionClosed
                  ? '该逾期作业已自动移出「今天」与待交提醒，仍保留“未提交”原始记录、不计为已完成；若老师后续开放补交或延长截止，同步后将自动恢复。'
                  : '该逾期作业已移出「今天」与待交提醒，仍保留“未提交”原始记录、不计为已完成；若老师延长截止时间，同步后将自动恢复。'}
              </p>
            </div>
            {onArchive && !readOnly ? (
              <div className="b2-entry-notice-actions">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleArchiveToggle(false)}
                  disabled={busy}
                >
                  <ArchiveRestore size={14} /> 恢复到待交
                </Button>
              </div>
            ) : null}
          </section>
        ) : canArchiveOverdue && onArchive && !readOnly ? (
          <section className="b2-entry-notice is-overdue-archive" aria-label="逾期作业归档选项">
            <div className="b2-entry-notice-icon">
              <Archive size={15} />
            </div>
            <div className="b2-entry-notice-copy">
              <strong>已截止无法作答？可移出待交清单</strong>
              <p>
                将不再挂在「今天」和顶部待交计数中，同时诚实保留平台“未提交”记录（不伪造完成）；若老师开放补交可随时恢复。
              </p>
            </div>
            <div className="b2-entry-notice-actions">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void handleArchiveToggle(true)}
                disabled={busy}
              >
                <Archive size={14} /> 已截止 · 移出待交
              </Button>
            </div>
          </section>
        ) : null}

        {showActionStage && onOpenSubmissionWorkbench ? (
          <section className="hw-stage-entry-card" aria-label="作业提交准备">
            <div className="hw-stage-entry-main">
              <span className="hw-stage-entry-icon" aria-hidden="true">
                <UploadCloud size={18} />
              </span>
              <div className="hw-stage-entry-copy">
                <div className="hw-stage-entry-badges">
                  <strong>本地草稿与一键上传提交区</strong>
                  {hasDraft ? (
                    <Badge tone="info">
                      已备稿{draftFileCount > 0 ? ` · ${draftFileCount} 个附件` : ''}
                    </Badge>
                  ) : null}
                  {submissionDraft?.lastStagedAt ? (
                    <Badge tone="success">已填入提交区</Badge>
                  ) : null}
                </div>
                <span>
                  {chaoxingTask
                    ? '本地编辑正文与附件，自动读题并填入学习通提交区，最后由你确认提交。'
                    : '可在本地保存作业正文草稿与待交文件清单，随时整理核对。'}
                </span>
              </div>
            </div>
            <div className="hw-stage-entry-action">
              <Button
                variant="primary"
                size="sm"
                onClick={() => onOpenSubmissionWorkbench(task)}
                disabled={readOnly && !hasDraft}
              >
                <UploadCloud size={14} />
                {hasDraft ? '继续编辑并上传' : '准备提交（草稿与附件）'}
              </Button>
              {chaoxingTask ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={onOpenInPortal}
                    disabled={portalAction.disabled}
                    aria-disabled={portalAction.disabled}
                    title={portalAction.title}
                  >
                    <Monitor size={14} /> {openLabel}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={openExternal}
                    disabled={!portalAction.target}
                    title={portalAction.target ? '在浏览器打开' : portalAction.title}
                  >
                    <ExternalLink size={14} /> 在浏览器打开
                  </Button>
                </>
              ) : null}
            </div>
          </section>
        ) : null}

        {degradedEntryNotice ? (
          <section className={`b2-entry-notice is-${degradedEntryNotice.tone}`}>
            <div className="b2-entry-notice-icon">
              {portalAction.target ? <ExternalLink size={15} /> : <AlertTriangle size={15} />}
            </div>
            <div>
              <strong>{degradedEntryNotice.title}</strong>
              <p>{degradedEntryNotice.body}</p>
            </div>
          </section>
        ) : null}

        <section className={`b2-detail-facts cols-${factColumns}`} aria-label="任务信息">
          <div className="b2-fact">
            <div className="b2-fact-label">
              <CalendarClock size={12} aria-hidden="true" /> 截止时间
            </div>
            <div
              className={`b2-fact-value${actionable && dueBanner.tone === 'overdue' ? ' is-overdue' : ''}`}
            >
              {dueLabel || formatUnknownDueLabel(task)}
            </div>
            {midnightHint ? (
              <div className="b2-fact-midnight" title={midnightHint.fullHint}>
                {midnightHint.fullHint}
              </div>
            ) : null}
            {reminderLine ? (
              <div className="b2-fact-reminder">
                <Bell size={11} aria-hidden="true" />
                <span>{reminderLine.label}</span>
                <button
                  type="button"
                  className="b2-inline-link"
                  onClick={onEdit}
                  disabled={readOnly}
                >
                  {reminderLine.actionLabel}
                </button>
              </div>
            ) : null}
          </div>
          {task.submittedAt ? (
            <div className="b2-fact">
              <div className="b2-fact-label">提交时间</div>
              <div className="b2-fact-value">{formatDateTime(task.submittedAt)}</div>
            </div>
          ) : null}
          {showScoreFact ? (
            <div className="b2-fact">
              <div className="b2-fact-label">成绩</div>
              <div className="b2-fact-value" data-score-state={scoreView.state}>
                <span className={`b2-score ${scoreTone(scoreView.state)}`}>{scoreView.text}</span>
              </div>
            </div>
          ) : null}
        </section>

        {meaningfulDescription ? (
          <section className="b2-detail-section">
            <h3>作业说明</h3>
            <p className="b2-detail-description">{meaningfulDescription}</p>
          </section>
        ) : null}

        {task.attachments.length > 0 || canRefreshDetail ? (
          <section className="b2-detail-section">
            <h3>
              <Paperclip size={13} aria-hidden="true" /> 题目附件（{task.attachments.length}）
            </h3>
            {canRefreshDetail ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={refreshingDetail || attachmentBusyIndex !== null}
                onClick={() => void refreshDetail(false)}
              >
                <RefreshCw size={12} aria-hidden="true" />
                {refreshingDetail ? '正在刷新…' : '刷新题目与附件'}
              </Button>
            ) : null}
            <ul className="b2-detail-attachments">
              {task.attachments.map((attachment, index) => {
                const canDownload =
                  chaoxingTask &&
                  !readOnly &&
                  !refreshingDetail &&
                  Boolean(attachment.objectId) &&
                  attachmentBusyIndex === null
                return (
                  <li
                    key={`${attachment.objectId ?? attachment.name}-${attachment.name}`}
                    className="b2-attachment-row"
                  >
                    <div className="b2-attachment-info">
                      <Download size={13} aria-hidden="true" />
                      <span className="b2-attachment-type">
                        {attachmentTypeLabel(attachment.name)}
                      </span>
                      <span className="b2-attachment-name">{attachment.name}</span>
                      {attachment.size ? (
                        <span className="b2-attachment-size">{attachment.size}</span>
                      ) : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      className="b2-attachment-download"
                      disabled={!canDownload}
                      title={
                        !chaoxingTask
                          ? '该任务不支持从这里下载附件'
                          : !attachment.objectId
                            ? '平台没有返回附件标识'
                            : '通过学习通会话下载到本机'
                      }
                      onClick={() => void downloadAttachment(index)}
                    >
                      <Download size={12} />
                      {attachmentBusyIndex === index ? '正在准备…' : '下载'}
                    </Button>
                  </li>
                )
              })}
            </ul>
            {attachmentNotice ? (
              <p className={`b2-attachment-notice is-${attachmentNotice.tone}`}>
                {attachmentNotice.text}
              </p>
            ) : null}
          </section>
        ) : null}

        {onCreateTaskNote || linkedNotes.length > 0 ? (
          <section className="b2-detail-section nb-task-notes-section">
            {linkedNotes.length === 0 ? (
              <div className="b2-notes-bar">
                <div className="b2-notes-bar-copy">
                  <NotebookPen size={14} aria-hidden="true" />
                  <strong>课程笔记</strong>
                  <span>
                    {isGradedOrFeedback
                      ? '一键沉淀本次成绩与教师批语'
                      : '记录解题思路或考前复盘要点'}
                  </span>
                </div>
                {onCreateTaskNote ? (
                  <Button
                    variant={isGradedOrFeedback ? 'primary' : 'secondary'}
                    size="sm"
                    onClick={() => onCreateTaskNote(task)}
                  >
                    <NotebookPen size={12} />
                    {isGradedOrFeedback ? '整理批语到笔记' : '新建关联笔记'}
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <div className="b2-history-head">
                  <h3>
                    <NotebookPen size={13} aria-hidden="true" /> 课程笔记（{linkedNotes.length}）
                  </h3>
                  {onCreateTaskNote ? (
                    <Button variant="secondary" size="sm" onClick={() => onCreateTaskNote(task)}>
                      <NotebookPen size={12} />
                      {isGradedOrFeedback ? '整理批语到笔记' : '新建关联笔记'}
                    </Button>
                  ) : null}
                </div>
                <div className="nb-linked-note-list">
                  {linkedNotes.map((note) => {
                    const checklist = countMarkdownCheckboxes(note.content)
                    return (
                      <button
                        key={note.id}
                        type="button"
                        className="nb-linked-note-row"
                        onClick={() => onOpenNote?.(note)}
                      >
                        <span className="nb-linked-note-title">{note.title}</span>
                        <span className="nb-linked-note-meta">
                          <span>{STUDY_NOTE_KIND_LABEL[note.kind]}</span>
                          {note.reviewState !== 'none' ? (
                            <span className={`nb-review-dot is-${note.reviewState}`}>
                              {STUDY_NOTE_REVIEW_LABEL[note.reviewState]}
                            </span>
                          ) : null}
                          {checklist.total > 0 ? (
                            <span className="nb-checklist-pill">
                              <ListChecks size={10} aria-hidden="true" />
                              {checklist.checked}/{checklist.total}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </>
            )}
          </section>
        ) : null}

        <details className="b2-more-drawer">
          <summary className="b2-more-summary">
            <ChevronRight size={13} className="b2-more-chevron" aria-hidden="true" />
            <span>
              更多信息与变更记录
              {historyState === 'ready' && history.length > 0 ? `（${history.length} 条）` : ''}
            </span>
          </summary>

          <div className="b2-more-body">
            <div className="b2-detail-state-grid" aria-label="任务状态详情">
              <div className="b2-state-panel">
                <span className="b2-state-label">平台状态</span>
                <div className="b2-state-value">
                  <Badge tone={platformStatusTone(task.platformStatusKind)}>{platformLabel}</Badge>
                  {task.platformStatus && task.platformStatus !== platformLabel ? (
                    <span className="b2-state-raw">原文：{task.platformStatus}</span>
                  ) : null}
                </div>
              </div>
              <div className="b2-state-panel">
                <span className="b2-state-label">本地状态</span>
                <div className="b2-state-value">
                  <Badge tone={done ? 'success' : 'neutral'}>{done ? '已完成' : '未完成'}</Badge>
                  <span className="b2-state-raw">
                    {task.completionSource === 'platform'
                      ? '平台同步'
                      : task.completionSource === 'local'
                        ? '本地标记'
                        : '未标记'}
                  </span>
                </div>
              </div>
            </div>

            <div className="b2-more-meta">
              <span>数据来源：{sourceLabel}</span>
              <span>创建于 {formatDateTime(task.createdAt)}</span>
              {task.externalId ? (
                <span className="b2-more-id">
                  外部标识：<code>{task.externalId}</code>
                </span>
              ) : null}
            </div>

            <div className="b2-history-block">
              <div className="b2-history-head">
                <span className="b2-history-label">
                  <History size={12} aria-hidden="true" /> 最近变更
                </span>
                {historyState === 'error' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setHistoryNonce((value) => value + 1)}
                  >
                    重试
                  </Button>
                ) : null}
              </div>
              {historyState === 'loading' ? (
                <p className="b2-history-state">正在读取变更历史…</p>
              ) : historyState === 'error' ? (
                <p className="b2-history-state is-error">变更历史读取失败。</p>
              ) : history.length === 0 ? (
                <p className="b2-history-state">暂无变更记录。</p>
              ) : (
                <div className="b2-history-list">
                  {history.slice(0, 6).map((change) => (
                    <div className="b2-history-row" key={change.id}>
                      <span>{formatDateTime(change.changedAt)}</span>
                      <span>{change.summary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </details>
      </div>
    </Modal>
  )
}
