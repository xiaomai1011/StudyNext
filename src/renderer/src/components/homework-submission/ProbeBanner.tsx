import type { JSX } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileSearch,
  Loader2,
  Paperclip,
  RefreshCw,
  X
} from 'lucide-react'
import { formatRemainingCompact } from '@shared/domain'
import { DEFAULT_HOMEWORK_QUESTION_KEY } from '@shared/homework-submission'
import type {
  Course,
  HomeworkDraftQuestionAnswer,
  HomeworkPageProbeResult,
  HomeworkStageReviewReason
} from '@shared/types'
import { formatDueAt, relativeTime } from '../../lib/format'
import { Badge, Button } from '../../ui/primitives'
import type { StageFailureDetails } from './reconcile'

export interface WorkbenchTopBarProps {
  taskTitle: string
  dueAt: string
  course: Course | null
  totalStagedFiles: number
  lastStagedAt: string | null
  readOnly: boolean
  hydrated: boolean
  loadError: string | null
  busy: boolean
  probing: boolean
  probe: HomeworkPageProbeResult | null
  onReloadDraft: () => void
  onProbePage: () => void
}

export function WorkbenchTopBar({
  taskTitle,
  dueAt,
  course,
  totalStagedFiles,
  lastStagedAt,
  readOnly,
  hydrated,
  loadError,
  busy,
  probing,
  probe,
  onReloadDraft,
  onProbePage
}: WorkbenchTopBarProps): JSX.Element {
  const dueLabel = formatDueAt(dueAt)
  const remainingLabel = dueLabel ? formatRemainingCompact(dueAt) : ''

  return (
    <>
      {!hydrated && !loadError ? (
        <div className="hw-loading-strip" role="status" aria-live="polite">
          <Loader2 size={14} className="spin" aria-hidden="true" />
          <span>正在恢复本地草稿、附件与题目状态，恢复完成前暂不可编辑…</span>
        </div>
      ) : null}

      {loadError ? (
        <div className="hw-inline-error" role="alert">
          <div className="hw-inline-error-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <strong>本地草稿读取失败，已锁定编辑</strong>
            <Button variant="secondary" size="sm" onClick={onReloadDraft}>
              <RefreshCw size={12} aria-hidden="true" /> 重新加载草稿
            </Button>
          </div>
          <p className="hw-inline-error-message">{loadError}</p>
          <p className="hw-inline-error-message">
            为避免用空白草稿覆盖数据库中已保存的真实内容，恢复成功前不会启用编辑与上传；请点击「重新加载草稿」重试。
          </p>
        </div>
      ) : null}

      {/* Top Summary Bar */}
      <section className="hw-workbench-head" aria-label="作业概要">
        <div className="hw-workbench-meta">
          <h3 className="hw-task-title">{taskTitle}</h3>
          <div className="hw-task-chips">
            <Badge tone="neutral">
              {course
                ? course.className
                  ? `${course.name} · ${course.className}`
                  : course.name
                : '未关联课程'}
            </Badge>
            <span className="hw-meta-pill">
              <Clock size={12} aria-hidden="true" />
              {dueLabel
                ? `截止 ${dueLabel}${remainingLabel ? ` · ${remainingLabel}` : ''}`
                : '截止时间待确认'}
            </span>
            {totalStagedFiles > 0 ? (
              <span className="hw-meta-pill">
                <Paperclip size={12} aria-hidden="true" />
                已添加 {totalStagedFiles} 个附件
              </span>
            ) : null}
            {lastStagedAt ? (
              <Badge tone="success">
                <CheckCircle2 size={11} aria-hidden="true" /> 上次暂存 {relativeTime(lastStagedAt)}
              </Badge>
            ) : null}
            {readOnly ? <Badge tone="warning">只读模式</Badge> : null}
          </div>
        </div>

        <div className="hw-workbench-head-actions">
          <Button variant="secondary" size="sm" onClick={onProbePage} disabled={busy || !hydrated}>
            {probing ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : probe ? (
              <RefreshCw size={13} aria-hidden="true" />
            ) : (
              <FileSearch size={13} aria-hidden="true" />
            )}
            {probing ? '正在读取题目…' : probe ? '重新读取题目与模板' : '读取作业题目与模板'}
          </Button>
        </div>
      </section>
    </>
  )
}

export interface ProbeBannerProps {
  probe: HomeworkPageProbeResult | null
  reviewReasons: HomeworkStageReviewReason[]
  stageError: StageFailureDetails | null
  unmatchedAnswers: HomeworkDraftQuestionAnswer[]
  actionsDisabled: boolean
  onDismissStageError: () => void
  onMergeUnmatchedAnswer: (entry: HomeworkDraftQuestionAnswer) => void
  onIgnoreUnmatchedAnswer: (entry: HomeworkDraftQuestionAnswer) => void
  platformName?: string
}

export function ProbeBanner({
  probe,
  reviewReasons,
  stageError,
  unmatchedAnswers,
  actionsDisabled,
  onDismissStageError,
  onMergeUnmatchedAnswer,
  onIgnoreUnmatchedAnswer,
  platformName = '学习通'
}: ProbeBannerProps): JSX.Element {
  return (
    <>
      {/* Review Banner */}
      {reviewReasons.length > 0 ? (
        <div className="hw-review-banner" role="alert">
          <div className="hw-review-banner-icon" aria-hidden="true">
            <AlertTriangle size={16} />
          </div>
          <div className="hw-review-banner-body">
            <div className="hw-review-banner-title">上传前请先核对{platformName}题目与模板</div>
            <ul className="hw-review-banner-list">
              {reviewReasons.includes('multiple_questions') ? (
                <li>
                  检测到该作业共有 {probe?.questions.length ?? 0}{' '}
                  道主观题，已读取并按题号排好版，请逐题核对作答正文与待交文件后点击确认上传。
                </li>
              ) : null}
              {reviewReasons.includes('existing_content') ? (
                <li>
                  检测到目标答题框中已有内容（如老师模板或云端草稿），已在下方展示原内容；你可以一键「载入模板到编辑区」或在原内容后「追加」/「覆盖」。
                </li>
              ) : null}
              {reviewReasons.includes('no_subjective_questions') ? (
                <li>
                  当前作业页未检测到主观题富文本答题框（可能全为客观题或已截止），建议直接进入官方页面作答。
                </li>
              ) : null}
            </ul>
            {probe && probe.warnings.length > 0 ? (
              <div className="hw-review-warnings">
                {probe.warnings.map((warning, idx) => (
                  <span key={`probe-warn-${idx}`} className="hw-review-warning-item">
                    · {warning}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Staging Failure Details (kept open so the user can retry) */}
      {stageError ? (
        <div className="hw-inline-error" role="alert">
          <div className="hw-inline-error-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <strong>本次上传未完成，可修正后重试</strong>
            <button
              type="button"
              className="hw-icon-dismiss"
              aria-label="关闭失败详情"
              onClick={onDismissStageError}
            >
              <X size={14} />
            </button>
          </div>
          <p className="hw-inline-error-message">{stageError.message}</p>
          {stageError.failedFiles.length > 0 ? (
            <ul className="hw-inline-error-list">
              {stageError.failedFiles.map((file, idx) => (
                <li key={`stage-failed-${idx}-${file.name}`}>
                  <span className="hw-inline-error-file">{file.name}</span>
                  <span className="hw-inline-error-reason">{file.reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {stageError.warnings.length > 0 ? (
            <div className="hw-inline-error-warnings">
              {stageError.warnings.map((warning, idx) => (
                <span key={`stage-warn-${idx}`}>· {warning}</span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Preserved drafts that no longer match a probed question */}
      {unmatchedAnswers.length > 0 ? (
        <section className="hw-unmatched-banner" aria-label="保留的未匹配草稿">
          <div className="hw-unmatched-head">
            <AlertTriangle size={15} aria-hidden="true" />
            <div className="hw-unmatched-head-copy">
              <strong>检测到 {unmatchedAnswers.length} 条未匹配到当前题号的本地草稿</strong>
              <span>
                已完整保留正文与附件，不会自动删除或写入{platformName}；请合并到当前题或手动忽略。
              </span>
            </div>
          </div>
          <ul className="hw-unmatched-list">
            {unmatchedAnswers.map((entry) => {
              const snippet = entry.contentMarkdown.trim()
              return (
                <li key={`unmatched-${entry.questionKey}`} className="hw-unmatched-item">
                  <div className="hw-unmatched-info">
                    <span className="hw-unmatched-label">
                      {entry.questionKey === DEFAULT_HOMEWORK_QUESTION_KEY
                        ? '原默认草稿'
                        : `原第 ${entry.questionIndex} 题`}
                      {entry.files.length > 0 ? ` · ${entry.files.length} 个附件` : ''}
                    </span>
                    <span className="hw-unmatched-snippet">
                      {snippet
                        ? `${snippet.slice(0, 120)}${snippet.length > 120 ? '…' : ''}`
                        : '（仅包含本地附件）'}
                    </span>
                  </div>
                  <div className="hw-unmatched-actions">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => onMergeUnmatchedAnswer(entry)}
                    >
                      合并到当前题
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={actionsDisabled}
                      onClick={() => onIgnoreUnmatchedAnswer(entry)}
                    >
                      忽略
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}
    </>
  )
}
