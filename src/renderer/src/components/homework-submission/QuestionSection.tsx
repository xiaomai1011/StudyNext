import type { JSX } from 'react'
import { Info, Paperclip, X } from 'lucide-react'
import type {
  HomeworkDraftQuestionAnswer,
  HomeworkDraftWriteMode,
  HomeworkPageProbeResult,
  HomeworkProbedQuestion
} from '@shared/types'
import { Badge, Button } from '../../ui/primitives'
import { formatPromptLines, type CarryoverDraftSnapshot } from './reconcile'

export interface QuestionSectionProps {
  probe: HomeworkPageProbeResult | null
  answers: HomeworkDraftQuestionAnswer[]
  visibleSavedAnswers: HomeworkDraftQuestionAnswer[]
  activeAnswer: HomeworkDraftQuestionAnswer
  activeProbedQuestion: HomeworkProbedQuestion | null
  carryoverDraft: CarryoverDraftSnapshot | null
  hydrated: boolean
  closing: boolean
  actionsDisabled: boolean
  onSelectQuestion: (questionKey: string) => void
  onMoveCarryover: (mode: 'move' | 'copy') => void
  onDismissCarryover: () => void
  onLoadTemplate: () => void
  onWriteModeChange: (mode: HomeworkDraftWriteMode) => void
  platformName?: string
}

export function QuestionSection({
  probe,
  answers,
  visibleSavedAnswers,
  activeAnswer,
  activeProbedQuestion,
  carryoverDraft,
  hydrated,
  closing,
  actionsDisabled,
  onSelectQuestion,
  onMoveCarryover,
  onDismissCarryover,
  onLoadTemplate,
  onWriteModeChange,
  platformName = '学习通'
}: QuestionSectionProps): JSX.Element {
  const showProbedTabs = Boolean(probe && probe.questions.length > 1)
  const showSavedMultiTabs = !probe && visibleSavedAnswers.length > 1
  const showCarryoverBar = Boolean(
    carryoverDraft &&
    probe &&
    probe.questions.length > 1 &&
    activeProbedQuestion &&
    activeProbedQuestion.questionKey !== probe.questions[0]?.questionKey
  )
  const showTemplateCard = Boolean(
    activeProbedQuestion &&
    (activeProbedQuestion.hasExistingContent || activeProbedQuestion.existingAttachments.length > 0)
  )
  const promptLines = activeProbedQuestion ? formatPromptLines(activeProbedQuestion.promptText) : []

  return (
    <>
      {/* Multi-Question Formatted Switcher (Probed) */}
      {showProbedTabs && probe ? (
        <div className="hw-question-tabs" role="tablist" aria-label="主观题列表">
          {probe.questions.map((question) => {
            const matched = answers.find((item) => item.questionKey === question.questionKey)
            const isActive = activeAnswer.questionKey === question.questionKey
            const hasTemplate =
              question.hasExistingContent || question.existingAttachments.length > 0
            const hasFilled = Boolean(matched && matched.contentMarkdown.trim().length > 0)
            const fileCount = matched?.files.length ?? 0

            return (
              <button
                key={question.questionKey}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={isActive ? 'hw-question-tab is-active' : 'hw-question-tab'}
                disabled={!hydrated || closing}
                onClick={() => onSelectQuestion(question.questionKey)}
              >
                <span className="hw-question-tab-label">
                  第 {question.questionIndex} 题 · {question.typeLabel || '主观题'}
                </span>
                <span className="hw-question-tab-badges">
                  {hasTemplate ? <span className="hw-q-pill-tag is-template">含模板</span> : null}
                  {hasFilled ? <span className="hw-q-pill-tag is-filled">已填</span> : null}
                  {fileCount > 0 ? (
                    <span className="hw-q-pill-tag is-files">{fileCount} 附件</span>
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Saved Multi-Question Switcher (before probing) */}
      {showSavedMultiTabs ? (
        <div className="hw-question-tabs" role="tablist" aria-label="已保存分题草稿">
          {visibleSavedAnswers.map((item) => {
            const isActive = activeAnswer.questionKey === item.questionKey
            const hasFilled = item.contentMarkdown.trim().length > 0
            return (
              <button
                key={item.questionKey}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={isActive ? 'hw-question-tab is-active' : 'hw-question-tab'}
                disabled={!hydrated || closing}
                onClick={() => onSelectQuestion(item.questionKey)}
              >
                <span className="hw-question-tab-label">第 {item.questionIndex} 题</span>
                <span className="hw-question-tab-badges">
                  {hasFilled ? <span className="hw-q-pill-tag is-filled">已填</span> : null}
                  {item.files.length > 0 ? (
                    <span className="hw-q-pill-tag is-files">{item.files.length} 附件</span>
                  ) : null}
                </span>
              </button>
            )
          })}
        </div>
      ) : null}

      {/* Objective Questions Summary */}
      {probe && probe.objectiveQuestionCount > 0 ? (
        <div className="hw-objective-hint">
          <Info size={13} aria-hidden="true" />
          <span>
            另含 <strong>{probe.objectiveQuestionCount}</strong>{' '}
            道客观题，上传后可在官方页一并勾选提交。
          </span>
        </div>
      ) : null}

      {/* Carryover Quick Move/Copy for Multi-Question Probed Drafts */}
      {showCarryoverBar && activeProbedQuestion ? (
        <div className="hw-carryover-bar">
          <span>
            读取题目之前编写的默认草稿已保留在第 1 题，可一键移入第{' '}
            {activeProbedQuestion.questionIndex} 题：
          </span>
          <div className="hw-carryover-actions">
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => onMoveCarryover('move')}
            >
              移到本题
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={actionsDisabled}
              onClick={() => onMoveCarryover('copy')}
            >
              复制到本题
            </Button>
            <button
              type="button"
              className="hw-icon-dismiss"
              aria-label="关闭草稿转移提示"
              onClick={onDismissCarryover}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      ) : null}

      {/* Per-Question Prompt Card */}
      {activeProbedQuestion ? (
        <section className="hw-prompt-card" aria-label="题目要求">
          <div className="hw-card-head">
            <div className="hw-card-head-left">
              <span className="hw-card-title">第 {activeProbedQuestion.questionIndex} 题</span>
              <Badge tone="info">{activeProbedQuestion.typeLabel || '主观题'}</Badge>
            </div>
            {!activeProbedQuestion.hasFileUploader ? (
              <Badge tone="neutral">仅支持正文作答</Badge>
            ) : null}
          </div>
          <div className="hw-prompt-body">
            {promptLines.length > 0 ? (
              promptLines.map((line, index) => (
                <p
                  key={`prompt-line-${index}`}
                  className={line.startsWith('•') ? 'hw-prompt-line is-bullet' : 'hw-prompt-line'}
                >
                  {line}
                </p>
              ))
            ) : (
              <p className="hw-prompt-empty">
                {platformName}页面未提供可解析的纯文本题干，可对照原页面或模板进行作答。
              </p>
            )}
          </div>
        </section>
      ) : null}

      {/* Existing Template / Cloud Draft Card */}
      {showTemplateCard && activeProbedQuestion ? (
        <section className="hw-template-card" aria-label={`${platformName}已有模板与云端草稿`}>
          <div className="hw-card-head">
            <div className="hw-card-head-left">
              <span className="hw-card-title">{platformName}答题框已有内容 / 模板</span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={actionsDisabled || !activeProbedQuestion.existingContentText.trim()}
              onClick={onLoadTemplate}
            >
              载入模板到编辑区
            </Button>
          </div>

          <div className="hw-template-body">
            {activeProbedQuestion.existingContentText.trim() ? (
              <pre className="hw-template-pre">{activeProbedQuestion.existingContentText}</pre>
            ) : (
              <p className="hw-template-empty">
                {platformName}原答题框包含富文本/图片或附件内容，建议核对后再选择写入方式。
              </p>
            )}

            {activeProbedQuestion.existingAttachments.length > 0 ? (
              <div className="hw-cloud-attachments">
                {activeProbedQuestion.existingAttachments.map((att, idx) => (
                  <span key={`cloud-att-${att.objectId ?? idx}`} className="hw-cloud-att-pill">
                    <Paperclip size={11} aria-hidden="true" />
                    云端已有附件：{att.name}
                    {att.size ? ` (${att.size})` : ''}
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="hw-template-mode-row">
            <span className="hw-template-mode-label">正文写入方式</span>
            <div className="hw-mode-switch" role="radiogroup" aria-label="正文写入方式">
              <button
                type="button"
                role="radio"
                aria-checked={activeAnswer.writeMode === 'append'}
                className={activeAnswer.writeMode === 'append' ? 'active' : ''}
                disabled={actionsDisabled}
                onClick={() => onWriteModeChange('append')}
              >
                追加到原内容末尾
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={activeAnswer.writeMode === 'replace'}
                className={activeAnswer.writeMode === 'replace' ? 'active' : ''}
                disabled={actionsDisabled}
                onClick={() => onWriteModeChange('replace')}
              >
                覆盖原内容
              </button>
            </div>
          </div>
        </section>
      ) : null}
    </>
  )
}
