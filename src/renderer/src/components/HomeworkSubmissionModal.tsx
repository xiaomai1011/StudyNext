import { useCallback, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import { ShieldCheck } from 'lucide-react'
import {
  formatAttachmentBytes,
  MAX_HOMEWORK_ATTACHMENT_BYTES,
  MAX_HOMEWORK_FILES_PER_QUESTION
} from '@shared/homework-submission'
import type {
  Course,
  HomeworkDraftQuestionAnswer,
  HomeworkDraftSummary,
  HomeworkDraftWriteMode,
  HomeworkProbedQuestion,
  HomeworkStageResult,
  StudyNote,
  Task
} from '@shared/types'
import { errorMessage } from '../lib/format'
import { Modal } from './Modal'
import { AttachmentsPane } from './homework-submission/AttachmentsPane'
import { EditorSection } from './homework-submission/EditorSection'
import { PendingImportNoteBanner } from './homework-submission/NotesImportSection'
import { ProbeBanner, WorkbenchTopBar } from './homework-submission/ProbeBanner'
import { QuestionSection } from './homework-submission/QuestionSection'
import {
  appendMarkdown,
  clampAnswerContent,
  mergeLocalFiles,
  partitionLocalFilesBySize,
  planAnswerMerge,
  sameFileSet
} from './homework-submission/reconcile'
import { StageProgressFooter } from './homework-submission/StageProgressFooter'
import { useHomeworkDraft } from './homework-submission/useHomeworkDraft'
import { usePortalStaging } from './homework-submission/usePortalStaging'

export interface HomeworkSubmissionModalProps {
  task: Task
  course: Course | null
  linkedNotes: StudyNote[]
  initialImportNote?: StudyNote | null | undefined
  readOnly?: boolean | undefined
  onClose: () => void
  onStaged: (result: HomeworkStageResult, task: Task) => void
  onNeedsLogin: () => void
  onRefreshTasks?: (() => void) | undefined
  onDraftSummaryChange?:
    | ((taskId: string, summary: HomeworkDraftSummary | null) => void)
    | undefined
  notify: (type: 'success' | 'error' | 'info', text: string) => void
}

const MODAL_SUBTITLE =
  '在本地整理作答正文与待交附件，一键填入学习通提交区并暂存，最终提交始终由你本人确认'

const UNIPUS_MODAL_SUBTITLE =
  '在本地撰写作文/翻译等主观题草稿，一键回填到 U校园 官方作答框并回读校验，最终提交始终由你本人确认'

export function HomeworkSubmissionModal({
  task,
  course,
  linkedNotes,
  initialImportNote = null,
  readOnly = false,
  onClose,
  onStaged,
  onNeedsLogin,
  onRefreshTasks,
  onDraftSummaryChange,
  notify
}: HomeworkSubmissionModalProps): JSX.Element {
  const [editorView, setEditorView] = useState<'edit' | 'preview'>('edit')
  const [closing, setClosing] = useState(false)
  const [noteMenuOpen, setNoteMenuOpen] = useState(false)
  const [clearScope, setClearScope] = useState<'question' | 'all' | null>(null)
  const cancelClearRef = useRef<HTMLButtonElement>(null)
  const closeLockRef = useRef(false)
  const draftMutationEpochRef = useRef(0)
  const isUnipusTask = task.source === 'unipus'
  const platformName = isUnipusTask ? 'U校园' : '学习通'

  const portal = usePortalStaging({
    task,
    readOnly,
    onStaged,
    onNeedsLogin,
    onRefreshTasks,
    notify
  })

  const draft = useHomeworkDraft({
    taskId: task.id,
    initialImportNote,
    readOnly,
    notify,
    onResetTaskState: portal.resetPortalState,
    onDraftSummaryChange
  })

  const {
    answers,
    setAnswers,
    autoSaveCloudDraft,
    setAutoSaveCloudDraft,
    setSourceNoteId,
    setActiveQuestionKey,
    savingLocal,
    savedHint,
    lastStagedAt,
    hydrated,
    loadError,
    pendingImportNote,
    setPendingImportNote,
    unmatchedAnswers,
    setUnmatchedAnswers,
    visibleSavedAnswers,
    activeAnswer,
    totalStagedFiles,
    markDirty,
    reloadDraft,
    persistDraftNow,
    clearLocalDraft,
    clearing,
    clearingRef,
    flushPendingDraftForClose
  } = draft

  const {
    probe,
    reviewReasons,
    probing,
    staging,
    progress,
    carryoverDraft,
    setCarryoverDraft,
    stageError,
    setStageError,
    probingLockRef,
    stagingLockRef
  } = portal

  const busy = probing || staging || closing || clearing

  const activeProbedQuestion: HomeworkProbedQuestion | null = useMemo(() => {
    if (!probe || probe.questions.length === 0) return null
    return probe.questions.find((item) => item.questionKey === activeAnswer.questionKey) ?? null
  }, [probe, activeAnswer.questionKey])

  const updateActiveAnswer = useCallback(
    (updater: (current: HomeworkDraftQuestionAnswer) => HomeworkDraftQuestionAnswer) => {
      if (
        readOnly ||
        !hydrated ||
        closeLockRef.current ||
        stagingLockRef.current ||
        clearingRef.current
      )
        return
      markDirty()
      const targetKey = activeAnswer.questionKey
      setAnswers((prev) => {
        const index = prev.findIndex((item) => item.questionKey === targetKey)
        if (index === -1) {
          return [...prev, updater(activeAnswer)]
        }
        return prev.map((item, idx) => (idx === index ? updater(item) : item))
      })
    },
    [activeAnswer, hydrated, markDirty, readOnly, setAnswers, stagingLockRef, clearingRef]
  )

  const handleContentChange = (value: string) => {
    updateActiveAnswer((current) => ({
      ...current,
      contentMarkdown: clampAnswerContent(value)
    }))
  }

  const handleWriteModeChange = (mode: HomeworkDraftWriteMode) => {
    updateActiveAnswer((current) => ({ ...current, writeMode: mode }))
  }

  const handleLoadTemplateToEditor = () => {
    if (!activeProbedQuestion || readOnly || busy || !hydrated) return
    const templateText = activeProbedQuestion.existingContentText.trim()
    if (!templateText) {
      notify('info', `${platformName}原答题框中没有可载入的纯文本模板内容`)
      return
    }
    updateActiveAnswer((current) => ({
      ...current,
      contentMarkdown: clampAnswerContent(templateText),
      writeMode: 'replace'
    }))
    setEditorView('edit')
    notify('info', `已将${platformName}模板载入编辑区，已切换为“覆盖原内容”模式`)
  }

  const applyNoteToActiveQuestion = (note: StudyNote, mode: 'replace' | 'append') => {
    if (readOnly || !hydrated) return
    const text = note.content.trim()
    if (!text) {
      notify('info', `笔记《${note.title}》暂无正文内容`)
      return
    }
    updateActiveAnswer((current) => {
      const nextContent = mode === 'replace' ? text : appendMarkdown(current.contentMarkdown, text)
      return {
        ...current,
        contentMarkdown: clampAnswerContent(nextContent)
      }
    })
    setSourceNoteId(note.id)
    setNoteMenuOpen(false)
    notify(
      'success',
      mode === 'replace'
        ? `已用笔记《${note.title}》覆盖当前作答`
        : `已将笔记《${note.title}》追加到当前作答`
    )
  }

  const handleApplyPendingImportNote = (mode: 'replace' | 'append') => {
    if (!pendingImportNote) return
    applyNoteToActiveQuestion(pendingImportNote, mode)
    setPendingImportNote(null)
  }

  const handleMoveCarryoverToQuestion = (mode: 'move' | 'copy'): void => {
    if (!carryoverDraft || !probe || probe.questions.length < 2 || readOnly || !hydrated) return
    const firstKey = probe.questions[0]?.questionKey
    const targetKey = activeAnswer.questionKey
    if (!firstKey || targetKey === firstKey) return
    const target = answers.find((item) => item.questionKey === targetKey) ?? activeAnswer
    if (target.questionKey === firstKey) return

    // Compute the would-be merge up front so we can refuse to clear Q1 when the
    // target cannot hold the whole carryover (text truncation / file cap).
    const plan = planAnswerMerge(target, carryoverDraft)

    // The saved carryover snapshot may be stale if the user already edited Q1 after
    // probing. Only clear Q1 when it still matches the original snapshot exactly.
    const firstAnswer = answers.find((item) => item.questionKey === firstKey)
    const firstStillMatchesCarryover =
      !firstAnswer ||
      (firstAnswer.contentMarkdown.trim() === carryoverDraft.contentMarkdown.trim() &&
        sameFileSet(firstAnswer.files, carryoverDraft.files))
    const shouldMove = mode === 'move' && firstStillMatchesCarryover && plan.fitsFully

    markDirty()
    setAnswers((prev) =>
      prev.map((item) => {
        if (item.questionKey === targetKey) {
          return {
            ...item,
            contentMarkdown: clampAnswerContent(plan.appendedContent),
            files: plan.mergedFiles.next
          }
        }
        if (shouldMove && item.questionKey === firstKey) {
          return {
            ...item,
            contentMarkdown: '',
            files: []
          }
        }
        return item
      })
    )

    if (!plan.fitsFully) {
      // Only part of the draft fit: keep Q1 + the carryover snapshot intact so no
      // content can be lost, and tell the user why nothing was cleared.
      notify(
        'info',
        `第 ${activeAnswer.questionIndex} 题的正文或附件已达上限，本次仅复制了可容纳的部分；第 1 题默认草稿已完整保留，请先精简该题后再转移`
      )
      return
    }
    if (shouldMove) {
      setCarryoverDraft(null)
      notify('success', `已将默认草稿移动到第 ${activeAnswer.questionIndex} 题`)
      return
    }
    if (mode === 'move') {
      notify(
        'info',
        `已将原草稿复制到第 ${activeAnswer.questionIndex} 题；因第 1 题已有新编辑，未清空第 1 题内容`
      )
      return
    }
    notify('success', `已将默认草稿复制到第 ${activeAnswer.questionIndex} 题`)
  }

  const handleMergeUnmatchedAnswer = (entry: HomeworkDraftQuestionAnswer): void => {
    if (readOnly || !hydrated) return
    const target =
      answers.find((item) => item.questionKey === activeAnswer.questionKey) ?? activeAnswer
    if (entry.questionKey === target.questionKey) {
      setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
      return
    }

    const plan = planAnswerMerge(target, entry)
    if (!plan.fitsFully) {
      notify(
        'info',
        `当前题的正文或附件已达上限，未合并原第 ${entry.questionIndex} 题草稿；该草稿仍完整保留，可先精简当前题后重试`
      )
      return
    }

    markDirty()
    // Drop the merged draft from BOTH lists so saving + re-probing can never
    // resurrect an already-merged (or ignored) draft.
    setAnswers((prev) => {
      const rest = prev.filter((item) => item.questionKey !== entry.questionKey)
      const mergedTarget = {
        ...target,
        contentMarkdown: plan.appendedContent,
        files: plan.mergedFiles.next
      }
      if (!rest.some((item) => item.questionKey === target.questionKey)) {
        return [...rest, mergedTarget]
      }
      return rest.map((item) =>
        item.questionKey === target.questionKey ? { ...item, ...mergedTarget } : item
      )
    })
    setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    notify('success', `已将保留的第 ${entry.questionIndex} 题草稿合并到当前题`)
  }

  const handleIgnoreUnmatchedAnswer = (entry: HomeworkDraftQuestionAnswer): void => {
    if (readOnly || !hydrated) return
    markDirty()
    setAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    setUnmatchedAnswers((prev) => prev.filter((item) => item.questionKey !== entry.questionKey))
    notify('info', `已忽略保留的第 ${entry.questionIndex} 题草稿，不会写入${platformName}`)
  }

  const handlePickFiles = async () => {
    if (readOnly || busy || !hydrated) return
    if (activeAnswer.files.length >= MAX_HOMEWORK_FILES_PER_QUESTION) {
      notify('info', `单题最多添加 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个本地附件`)
      return
    }
    const epoch = draftMutationEpochRef.current
    try {
      const picked = await window.studynext.homeworkSubmission.pickFiles()
      if (epoch !== draftMutationEpochRef.current || picked.length === 0) return

      const { oversized, valid } = partitionLocalFilesBySize(picked)
      if (oversized.length > 0) {
        notify(
          'error',
          `以下文件超过 ${formatAttachmentBytes(MAX_HOMEWORK_ATTACHMENT_BYTES)} 上限，已跳过：${oversized
            .map((file) => file.name)
            .join('、')}`
        )
      }
      if (valid.length === 0) return

      const merged = mergeLocalFiles(activeAnswer.files, valid)
      if (merged.addedCount > 0) {
        updateActiveAnswer((current) => ({ ...current, files: merged.next }))
      }
      if (merged.truncatedCount > 0) {
        notify(
          'info',
          `已添加 ${merged.addedCount} 个附件；单题上限为 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个，超出部分已忽略`
        )
      } else if (merged.duplicateCount > 0 && merged.addedCount === 0) {
        notify('info', '所选文件已在当前题附件列表中')
      }
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleRemoveFile = (fileId: string) => {
    if (readOnly || busy) return
    updateActiveAnswer((current) => ({
      ...current,
      files: current.files.filter((file) => file.id !== fileId)
    }))
  }

  const handleDropFiles = async (dropped: File[]): Promise<void> => {
    if (readOnly || busy || !hydrated || dropped.length === 0) return

    const epoch = draftMutationEpochRef.current
    try {
      // Electron 45 removed `File.path`; resolve real paths through the preload bridge.
      const registered = await window.studynext.homeworkSubmission.registerDroppedFiles(dropped)
      if (epoch !== draftMutationEpochRef.current) return
      if (registered.length === 0) {
        notify('info', '未识别到本地文件路径，请点击「选择本地文件」按钮添加')
        return
      }

      const { oversized, valid } = partitionLocalFilesBySize(registered)
      if (oversized.length > 0) {
        notify(
          'error',
          `以下文件超过 ${formatAttachmentBytes(MAX_HOMEWORK_ATTACHMENT_BYTES)} 上限，已跳过：${oversized
            .map((file) => file.name)
            .join('、')}`
        )
      }
      if (valid.length === 0) return

      const merged = mergeLocalFiles(activeAnswer.files, valid)
      if (merged.addedCount > 0) {
        updateActiveAnswer((current) => ({ ...current, files: merged.next }))
        notify('success', `已添加 ${merged.addedCount} 个本地附件`)
      } else if (merged.duplicateCount > 0) {
        notify('info', '拖入的文件已在附件列表中')
      }

      if (merged.truncatedCount > 0) {
        notify('info', `单题最多支持 ${MAX_HOMEWORK_FILES_PER_QUESTION} 个附件，超出部分已忽略`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const multipleQuestions = answers.length > 1 || (probe?.questions.length ?? 0) > 1
  const clearQuestion = (): void => {
    draftMutationEpochRef.current += 1
    draft.clearCurrentQuestion(activeAnswer.questionKey)
    setCarryoverDraft(null)
    setStageError(null)
  }
  const affectedAnswers = clearScope === 'question' ? [activeAnswer] : answers
  const confirmClear = (): void => {
    if (readOnly || busy || !hydrated || !clearScope) return
    setClearScope(null)
    if (clearScope === 'question') {
      clearQuestion()
    } else {
      draftMutationEpochRef.current += 1
      void clearLocalDraft(probe, () => {
        setCarryoverDraft(null)
        setStageError(null)
      })
    }
  }

  const handleRequestClose = async (): Promise<void> => {
    if (closeLockRef.current || clearingRef.current) return
    if (stagingLockRef.current || probingLockRef.current) {
      notify(
        'info',
        stagingLockRef.current
          ? `正在上传到${platformName}提交区，请等待完成`
          : '正在读取作业题目，请稍候'
      )
      return
    }
    closeLockRef.current = true
    setClosing(true)
    try {
      const flushed = await flushPendingDraftForClose()
      if (!flushed) return
      onClose()
    } finally {
      closeLockRef.current = false
      setClosing(false)
    }
  }

  const actionsDisabled = readOnly || busy || !hydrated

  return (
    <Modal
      wide
      title="作业准备与一键上传"
      subtitle={isUnipusTask ? UNIPUS_MODAL_SUBTITLE : MODAL_SUBTITLE}
      dismissible={!busy}
      onClose={() => void handleRequestClose()}
      footer={
        <StageProgressFooter
          busy={busy}
          staging={staging}
          closing={closing}
          clearing={clearing}
          probing={probing}
          readOnly={readOnly}
          hydrated={hydrated}
          savingLocal={savingLocal}
          savedHint={savedHint}
          autoSaveCloudDraft={autoSaveCloudDraft}
          hasReviewOrProbe={reviewReasons.length > 0 || probe !== null}
          progress={progress}
          onAutoSaveCloudDraftChange={(checked) => {
            markDirty()
            setAutoSaveCloudDraft(checked)
          }}
          onClearQuestion={() => (multipleQuestions ? clearQuestion() : setClearScope('question'))}
          onClearDraft={multipleQuestions ? () => setClearScope('all') : undefined}
          onUndoClear={draft.canUndoClear ? draft.undoClear : undefined}
          onSaveDraft={() => void persistDraftNow(false)}
          onStageToPortal={() => {
            if (!clearingRef.current) void portal.stageToPortal(draft)
          }}
          onRequestClose={() => void handleRequestClose()}
          platformName={platformName}
        />
      }
    >
      <div
        className="hw-workbench"
        {...(course?.color ? { style: { '--hw-accent': course.color } as CSSProperties } : {})}
      >
        {isUnipusTask ? (
          <div className="hw-unipus-notice" role="note">
            <ShieldCheck size={14} aria-hidden="true" />
            <div>
              <strong>U校园 主观题草稿暂存</strong>
              <span>
                草稿会被回填到官方作答框（<code>textarea.question-textarea-content</code>
                ）并回读校验文本是否一致；StudyNext 仅回填草稿，不会自动点击提交。
                请在官方页面核对无误后亲手点击「提交」。
              </span>
            </div>
          </div>
        ) : null}

        <WorkbenchTopBar
          taskTitle={task.title}
          dueAt={task.dueAt}
          course={course}
          totalStagedFiles={totalStagedFiles}
          lastStagedAt={lastStagedAt}
          readOnly={readOnly}
          hydrated={hydrated}
          loadError={loadError}
          busy={busy}
          probing={probing}
          probe={probe}
          onReloadDraft={reloadDraft}
          onProbePage={() => void portal.probePage(draft)}
        />

        <PendingImportNoteBanner
          pendingImportNote={pendingImportNote}
          disabled={actionsDisabled}
          onApply={handleApplyPendingImportNote}
          onDismiss={() => setPendingImportNote(null)}
        />

        <ProbeBanner
          probe={probe}
          reviewReasons={reviewReasons}
          stageError={stageError}
          unmatchedAnswers={unmatchedAnswers}
          actionsDisabled={actionsDisabled}
          onDismissStageError={() => setStageError(null)}
          onMergeUnmatchedAnswer={handleMergeUnmatchedAnswer}
          onIgnoreUnmatchedAnswer={handleIgnoreUnmatchedAnswer}
          platformName={platformName}
        />

        <QuestionSection
          probe={probe}
          answers={answers}
          visibleSavedAnswers={visibleSavedAnswers}
          activeAnswer={activeAnswer}
          activeProbedQuestion={activeProbedQuestion}
          carryoverDraft={carryoverDraft}
          hydrated={hydrated}
          closing={closing}
          actionsDisabled={actionsDisabled}
          onSelectQuestion={setActiveQuestionKey}
          onMoveCarryover={handleMoveCarryoverToQuestion}
          onDismissCarryover={() => setCarryoverDraft(null)}
          onLoadTemplate={handleLoadTemplateToEditor}
          onWriteModeChange={handleWriteModeChange}
          platformName={platformName}
        />

        <EditorSection
          contentMarkdown={activeAnswer.contentMarkdown}
          editorView={editorView}
          linkedNotes={linkedNotes}
          noteMenuOpen={noteMenuOpen}
          readOnly={readOnly}
          busy={busy}
          hydrated={hydrated}
          onEditorViewChange={setEditorView}
          onNoteMenuOpenChange={setNoteMenuOpen}
          onApplyNote={applyNoteToActiveQuestion}
          onContentChange={handleContentChange}
          onExternalLinkError={(message) => notify('error', message)}
        />

        {isUnipusTask ? null : (
          <AttachmentsPane
            files={activeAnswer.files}
            showNoFileUploaderNotice={Boolean(
              activeProbedQuestion && !activeProbedQuestion.hasFileUploader
            )}
            disabled={actionsDisabled}
            onPickFiles={() => void handlePickFiles()}
            onDropFiles={(dropped) => void handleDropFiles(dropped)}
            onRemoveFile={handleRemoveFile}
          />
        )}
      </div>
      {clearScope ? (
        <Modal
          title={clearScope === 'all' ? '清空整份草稿？' : '清空本题？'}
          onClose={() => setClearScope(null)}
          initialFocus={cancelClearRef}
          footer={
            <div className="hw-confirm-footer">
              <button
                type="button"
                className="btn hw-confirm-cancel"
                ref={cancelClearRef}
                onClick={() => setClearScope(null)}
              >
                取消
              </button>
              <button type="button" className="btn danger hw-confirm-danger" onClick={confirmClear}>
                确认清空
              </button>
            </div>
          }
        >
          <div className="hw-confirm-body">
            <p className="hw-confirm-scope">
              涉及 {affectedAnswers.length} 题 · 有正文{' '}
              {affectedAnswers.filter((answer) => answer.contentMarkdown.trim()).length} 题 ·{' '}
              {affectedAnswers.reduce((sum, answer) => sum + answer.files.length, 0)} 个附件
            </p>
            <p className="hw-confirm-note">
              仅清空本机草稿，不影响官方网页已保存内容。关闭窗口前可撤销一次。
            </p>
          </div>
        </Modal>
      ) : null}
    </Modal>
  )
}
