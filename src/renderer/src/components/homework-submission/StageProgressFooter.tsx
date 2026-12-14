import type { JSX } from 'react'
import { Loader2, RotateCcw, UploadCloud } from 'lucide-react'
import type { HomeworkStageProgressEvent } from '@shared/types'
import { Button } from '../../ui/primitives'

export interface StageProgressFooterProps {
  busy: boolean
  staging: boolean
  closing: boolean
  clearing: boolean
  probing: boolean
  readOnly: boolean
  hydrated: boolean
  savingLocal: boolean
  savedHint: string | null
  autoSaveCloudDraft: boolean
  hasReviewOrProbe: boolean
  progress: HomeworkStageProgressEvent | null
  onAutoSaveCloudDraftChange: (checked: boolean) => void
  onClearQuestion: () => void
  onClearDraft: (() => void) | undefined
  onUndoClear: (() => void) | undefined
  onSaveDraft: () => void
  onStageToPortal: () => void
  onRequestClose: () => void
  platformName?: string
}

export function StageProgressFooter({
  busy,
  staging,
  closing,
  clearing,
  probing,
  readOnly,
  hydrated,
  savingLocal,
  savedHint,
  autoSaveCloudDraft,
  hasReviewOrProbe,
  progress,
  onAutoSaveCloudDraftChange,
  onClearQuestion,
  onClearDraft,
  onUndoClear,
  onSaveDraft,
  onStageToPortal,
  onRequestClose,
  platformName = '学习通'
}: StageProgressFooterProps): JSX.Element {
  const primaryButtonLabel = staging
    ? '正在上传到提交区…'
    : hasReviewOrProbe
      ? '确认上传并暂存，去提交'
      : '一键上传到提交区并去确认'

  const progressText = clearing
    ? '正在清空本机草稿…'
    : closing
      ? '正在保存本地草稿并关闭…'
      : progress?.message ||
        (probing
          ? `正在后台打开${platformName}作业页并读取题目与模板…`
          : `正在将正文与附件填入${platformName}提交区，请稍候…`)

  const actionDisabled = busy || readOnly || !hydrated

  return (
    <>
      {busy ? (
        <div className="hw-progress-strip hw-progress-bar" role="status" aria-live="polite">
          <Loader2 size={14} className="spin" aria-hidden="true" />
          <span className="hw-progress-text">{progressText}</span>
          {progress?.fileTotal && progress.fileTotal > 0 ? (
            <span className="hw-progress-file-pill">
              附件 {progress.fileIndex ?? 0}/{progress.fileTotal}
              {progress.currentFile ? ` · ${progress.currentFile}` : ''}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="hw-footer-row">
        <div className="hw-footer-left">
          <label className="hw-autosave-check">
            <input
              type="checkbox"
              checked={autoSaveCloudDraft}
              disabled={actionDisabled}
              onChange={(event) => onAutoSaveCloudDraftChange(event.target.checked)}
            />
            <span>上传完成后自动点击一次「暂时保存」（推荐）</span>
          </label>
          {savingLocal || savedHint ? (
            <span className="hw-saved-hint" aria-live="polite">
              {savingLocal ? '正在保存本地草稿…' : savedHint}
            </span>
          ) : null}
        </div>

        <div className="hw-footer-actions">
          {/* 破坏性操作：克制的中性文字，仅 hover / focus 时才浮现危险色。 */}
          <Button
            variant="ghost"
            size="sm"
            className="hw-clear-btn"
            onClick={onClearQuestion}
            disabled={actionDisabled}
          >
            清空本题
          </Button>
          {onClearDraft ? (
            <Button
              variant="ghost"
              size="sm"
              className="hw-clear-btn"
              onClick={onClearDraft}
              disabled={actionDisabled}
            >
              清空整份草稿
            </Button>
          ) : null}
          {/* 撤销：恢复性操作，用柔和的强调色底与普通清空区分。 */}
          {onUndoClear ? (
            <Button
              variant="ghost"
              size="sm"
              className="hw-undo-btn"
              onClick={onUndoClear}
              disabled={actionDisabled}
            >
              <RotateCcw size={13} aria-hidden="true" />
              撤销清空
            </Button>
          ) : null}
          <Button variant="secondary" size="sm" onClick={onSaveDraft} disabled={actionDisabled}>
            保存草稿
          </Button>
          <Button variant="primary" size="sm" onClick={onStageToPortal} disabled={actionDisabled}>
            {staging ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <UploadCloud size={14} aria-hidden="true" />
            )}
            {primaryButtonLabel}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={onRequestClose}
            disabled={savingLocal || closing || clearing}
          >
            关闭
          </Button>
        </div>
      </div>
    </>
  )
}
