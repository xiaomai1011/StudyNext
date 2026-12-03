import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type {
  HomeworkPageProbeResult,
  HomeworkStageProgressEvent,
  HomeworkStageResult,
  HomeworkStageReviewReason,
  Task
} from '@shared/types'
import { errorMessage } from '../../lib/format'
import {
  buildStageRequest,
  deriveReviewReasonsFromProbe,
  findMissingLocalFiles,
  LOGIN_ERROR_RE,
  reconcileAnswersWithProbe,
  type CarryoverDraftSnapshot,
  type StageFailureDetails
} from './reconcile'
import type { UseHomeworkDraftResult } from './useHomeworkDraft'

export interface UsePortalStagingOptions {
  task: Task
  readOnly: boolean
  onStaged: (result: HomeworkStageResult, task: Task) => void
  onNeedsLogin: () => void
  onRefreshTasks?: (() => void) | undefined
  notify: (type: 'success' | 'error' | 'info', text: string) => void
}

export interface UsePortalStagingResult {
  probe: HomeworkPageProbeResult | null
  reviewReasons: HomeworkStageReviewReason[]
  probing: boolean
  staging: boolean
  progress: HomeworkStageProgressEvent | null
  carryoverDraft: CarryoverDraftSnapshot | null
  setCarryoverDraft: Dispatch<SetStateAction<CarryoverDraftSnapshot | null>>
  stageError: StageFailureDetails | null
  setStageError: Dispatch<SetStateAction<StageFailureDetails | null>>
  probingLockRef: MutableRefObject<boolean>
  stagingLockRef: MutableRefObject<boolean>
  resetPortalState: () => void
  probePage: (draft: UseHomeworkDraftResult) => Promise<void>
  stageToPortal: (draft: UseHomeworkDraftResult) => Promise<void>
}

export function usePortalStaging({
  task,
  readOnly,
  onStaged,
  onNeedsLogin,
  onRefreshTasks,
  notify
}: UsePortalStagingOptions): UsePortalStagingResult {
  const [probe, setProbe] = useState<HomeworkPageProbeResult | null>(null)
  const [reviewReasons, setReviewReasons] = useState<HomeworkStageReviewReason[]>([])
  const [probing, setProbing] = useState(false)
  const [staging, setStaging] = useState(false)
  const [progress, setProgress] = useState<HomeworkStageProgressEvent | null>(null)
  const [carryoverDraft, setCarryoverDraft] = useState<CarryoverDraftSnapshot | null>(null)
  const [stageError, setStageError] = useState<StageFailureDetails | null>(null)

  const stagingLockRef = useRef(false)
  const probingLockRef = useRef(false)

  const resetPortalState = useCallback((): void => {
    setProbe(null)
    setReviewReasons([])
    setCarryoverDraft(null)
    setProgress(null)
    setStageError(null)
  }, [])

  // Subscribe to staging / probing progress events for this task
  useEffect(() => {
    return window.studynext.homeworkSubmission.onProgress((event) => {
      if (event.taskId !== task.id) return
      setProgress(event)
    })
  }, [task.id])

  const probePage = async (draft: UseHomeworkDraftResult): Promise<void> => {
    if (!draft.hydrated || probingLockRef.current || stagingLockRef.current) return
    probingLockRef.current = true
    setProbing(true)
    setProgress(null)
    try {
      const result = await window.studynext.homeworkSubmission.probePage(task.id)

      if (result.needsLogin) {
        notify('info', result.warnings[0] ?? '学习通登录状态已失效，请先完成登录后重试')
        onNeedsLogin()
        return
      }

      const reconciled = reconcileAnswersWithProbe(draft.latestDraftRef.current.answers, result)
      const nextReasons = deriveReviewReasonsFromProbe(result)

      setProbe(result)
      setReviewReasons(nextReasons)
      draft.setAnswers(reconciled.answers)
      draft.setUnmatchedAnswers(reconciled.unmatchedAnswers)
      draft.setActiveQuestionKey(reconciled.activeQuestionKey)
      setCarryoverDraft(reconciled.carryover)
      setStageError(null)
      if (!readOnly) {
        draft.markDirty()
      }

      if (result.submissionClosed) {
        onRefreshTasks?.()
        notify('info', '学习通已关闭该作业作答入口，已自动移出「今天」与待交清单（保留未提交记录）')
      } else if (result.questions.length === 0) {
        notify('info', '当前作业页未检测到主观题答题框，请核对说明或前往官方页作答')
      } else {
        const extra =
          result.objectiveQuestionCount > 0
            ? `（另含 ${result.objectiveQuestionCount} 道客观题）`
            : ''
        notify('success', `已读取 ${result.questions.length} 道主观题与模板${extra}`)
      }
    } catch (error) {
      const message = errorMessage(error)
      if (LOGIN_ERROR_RE.test(message)) {
        notify('info', message)
        onNeedsLogin()
      } else {
        notify('error', message)
      }
    } finally {
      probingLockRef.current = false
      setProbing(false)
      setProgress(null)
    }
  }

  const stageToPortal = async (draft: UseHomeworkDraftResult): Promise<void> => {
    if (readOnly || stagingLockRef.current || probingLockRef.current || !draft.hydrated) return
    // Take the synchronous lock before the first await so double clicks cannot stage twice.
    stagingLockRef.current = true
    setStaging(true)
    setStageError(null)
    setProgress(null)
    try {
      // Validate missing local files before attempting upload
      const { firstMissingQuestion, missingNames } = findMissingLocalFiles(draft.answers)
      if (firstMissingQuestion) {
        draft.setActiveQuestionKey(firstMissingQuestion.questionKey)
        notify(
          'error',
          `以下本地附件已移动或删除，请先移除或重新选择：${missingNames.slice(0, 3).join('、')}${
            missingNames.length > 3 ? ` 等 ${missingNames.length} 个文件` : ''
          }`
        )
        return
      }

      // Every preserved draft must be resolved explicitly before staging.
      if (draft.unmatchedAnswers.length > 0) {
        notify(
          'info',
          `还有 ${draft.unmatchedAnswers.length} 条保留的旧草稿未处理，请先「合并到当前题」或「忽略」后再上传`
        )
        return
      }

      // Validate at least one non-empty answer or attachment
      if (!draft.hasAnyDraftContent) {
        notify('info', '请先填写作答正文或添加至少一个本地文件')
        return
      }

      // Flush local draft immediately before staging; abort when the save failed.
      const saved = await draft.persistDraftNow(true)
      if (!saved) {
        notify('error', '本地草稿保存失败，已中止上传以避免丢失作答内容')
        return
      }

      const request = buildStageRequest({
        taskId: task.id,
        probe,
        answers: draft.answers,
        autoSaveCloudDraft: draft.autoSaveCloudDraft
      })

      const result = await window.studynext.homeworkSubmission.stageToPortal(request)
      switch (result.status) {
        case 'staged':
        case 'partial': {
          draft.setLastStagedAt(new Date().toISOString())
          setCarryoverDraft(null)
          onStaged(result, task)
          break
        }
        case 'needs_review': {
          if (result.probe) {
            const reconciled = reconcileAnswersWithProbe(
              draft.latestDraftRef.current.answers,
              result.probe
            )
            setProbe(result.probe)
            draft.setAnswers(reconciled.answers)
            draft.setUnmatchedAnswers(reconciled.unmatchedAnswers)
            draft.setActiveQuestionKey(reconciled.activeQuestionKey)
            setCarryoverDraft(reconciled.carryover)
            draft.markDirty()
          }
          const reasons =
            result.reviewReasons && result.reviewReasons.length > 0
              ? result.reviewReasons
              : result.probe
                ? deriveReviewReasonsFromProbe(result.probe)
                : []
          setReviewReasons(reasons)
          setStageError(null)
          notify('info', result.message || '已读取学习通题目与模板，请确认后再上传')
          break
        }
        case 'needs_login': {
          notify('info', result.message || '当前学习通会话未登录，请先登录后重试')
          onNeedsLogin()
          break
        }
        case 'failed': {
          const message = result.message || '上传到学习通提交区失败，请稍后重试'
          setStageError({
            message,
            failedFiles: result.failedFiles.map((file) => ({
              name: file.name,
              reason: file.reason
            })),
            warnings: [...result.warnings]
          })
          notify('error', message)
          break
        }
      }
    } catch (error) {
      const message = errorMessage(error)
      setStageError({ message, failedFiles: [], warnings: [] })
      notify('error', message)
    } finally {
      stagingLockRef.current = false
      setStaging(false)
      setProgress(null)
    }
  }

  return {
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
    stagingLockRef,
    resetPortalState,
    probePage,
    stageToPortal
  }
}
