import type {
  HomeworkDraftSummary,
  HomeworkSubmissionDraft,
  PlatformStatusKind,
  PortalState,
  Task
} from './types'
import { dueBucket, isDueAtUnknown } from './domain'
import {
  detectPortalPlatform,
  isPortalLoginUrl,
  isUnipusAuthInterruptionUrl,
  normalizePortalTargetUrl
} from './portal-url'

export const PLATFORM_STATUS_LABEL: Record<PlatformStatusKind, string> = {
  not_submitted: '未提交',
  submitted: '已提交',
  pending_review: '待审核',
  reviewed: '已批阅',
  done: '已完成',
  unknown: '未知'
}

export function platformStatusLabel(kind: PlatformStatusKind): string {
  return PLATFORM_STATUS_LABEL[kind] ?? '未知'
}

export function isPlatformTask(task: Pick<Task, 'source'>): boolean {
  return task.source === 'chaoxing' || task.source === 'unipus'
}

/** 任务是否来自扩展平台连接器（雨课堂 / Canvas / MOOC / 智慧树 / .ics 订阅）。 */
export function isExternalSyncedTask(task: Pick<Task, 'source'>): boolean {
  return (
    task.source === 'yuketang' ||
    task.source === 'canvas' ||
    task.source === 'mooc' ||
    task.source === 'zhihuishu' ||
    task.source === 'ics_subscription'
  )
}

export function isHttpUrl(value: string | null | undefined): value is string {
  if (!value || !value.trim()) return false
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export interface TaskOpenTarget {
  url: string
  kind: 'task' | 'course'
}

/**
 * Returns a safe Portal target for the embedded viewer, aligned with the strict
 * Portal allowlist (`ALLOWED_PORTAL_HOSTS`). A valid task URL wins; if missing
 * or outside the allowlist, a valid course URL is used as an explicit fallback.
 * No URL is ever inferred from titles or other mutable fields.
 */
export function getTaskOpenTarget(
  task: Pick<Task, 'sourceUrl'>,
  course: Pick<Task, 'sourceUrl'> | { sourceUrl: string | null } | null | undefined
): TaskOpenTarget | null {
  const taskUrl = normalizePortalTargetUrl(task.sourceUrl)
  if (taskUrl) {
    return { url: taskUrl, kind: 'task' }
  }
  const courseUrl = normalizePortalTargetUrl(course?.sourceUrl)
  if (courseUrl) {
    return { url: courseUrl, kind: 'course' }
  }
  return null
}

const TERMINAL_PLATFORM_STATUS: ReadonlySet<PlatformStatusKind> = new Set([
  'submitted',
  'pending_review',
  'reviewed',
  'done'
])

/**
 * True when an unsubmitted/unfinished task has been closed by the platform
 * (e.g. Chaoxing read-only `/work/view` after deadline) or explicitly archived
 * by the user after missing the deadline. Never implies completion.
 */
export function isTaskClosedOrArchived(
  task: Pick<Task, 'status' | 'platformStatusKind' | 'submissionClosed' | 'archivedAt'>
): boolean {
  if (task.status === 'done' || TERMINAL_PLATFORM_STATUS.has(task.platformStatusKind)) {
    return false
  }
  return Boolean(task.submissionClosed) || Boolean(task.archivedAt)
}

/** A task can open the homework answer flow only while it is still actionable. */
export function isTaskActionable(
  task: Pick<Task, 'status' | 'platformStatusKind' | 'submissionClosed' | 'archivedAt'>
): boolean {
  return (
    task.status !== 'done' &&
    !TERMINAL_PLATFORM_STATUS.has(task.platformStatusKind) &&
    !task.submissionClosed &&
    !task.archivedAt
  )
}

/** Only overdue tasks that are still in the actionable queue can be archived by the user. */
export function canArchiveOverdueTask(task: Task, now = new Date()): boolean {
  return isTaskActionable(task) && dueBucket(task, now) === 'overdue'
}

export type TaskPortalActionKind = 'answer' | 'view' | 'course' | 'unavailable'

export interface TaskPortalAction {
  kind: TaskPortalActionKind
  label: '去作答' | '查看作业' | '打开课程页' | '无可用入口'
  title: string
  disabled: boolean
  target: TaskOpenTarget | null
}

/**
 * Single source of truth for a portal action. The label depends on the task's
 * current state AND the destination that will actually be opened:
 * - a task page is actionable only while the platform status is non-terminal;
 * - a course page is an explicit fallback, never presented as homework intake;
 * - no safe URL means a disabled control with a concrete reason.
 */
export function getTaskPortalAction(
  task: Pick<
    Task,
    'status' | 'platformStatusKind' | 'sourceUrl' | 'submissionClosed' | 'archivedAt'
  >,
  course: Pick<Task, 'sourceUrl'> | { sourceUrl: string | null } | null | undefined
): TaskPortalAction {
  const target = getTaskOpenTarget(task, course)
  if (!target) {
    return {
      kind: 'unavailable',
      label: '无可用入口',
      title: '学习通未提供该作业或课程的官方入口，请从所属课程页进入',
      disabled: true,
      target: null
    }
  }
  if (target.kind === 'course') {
    return {
      kind: 'course',
      label: '打开课程页',
      title: '该作业缺少原页入口，将打开所属课程页；请在课程内定位作业',
      disabled: false,
      target
    }
  }
  if (isTaskActionable(task)) {
    return {
      kind: 'answer',
      label: '去作答',
      title: '在应用内打开学习通作业页并作答',
      disabled: false,
      target
    }
  }
  if (isTaskClosedOrArchived(task)) {
    return {
      kind: 'view',
      label: '查看作业',
      title: task.submissionClosed
        ? '学习通已截止关闭作答，在应用内查看原题与说明'
        : '该逾期作业已归档移出待交，在应用内查看作业原页',
      disabled: false,
      target
    }
  }
  return {
    kind: 'view',
    label: '查看作业',
    title: '在应用内查看学习通作业原页与提交记录',
    disabled: false,
    target
  }
}

export interface TaskPortalOpenFeedback {
  status: 'opened' | 'login_required' | 'error'
  message: string
}

/**
 * Classifies the actual Portal state after `portal.openUrl()` finishes.
 * A login redirect lands with `state: 'ready'` and `loginState: 'logged_out'`
 * (or on a passport/SSO URL) and must never be reported as ready to answer.
 */
export function resolveTaskPortalOpenFeedback(
  actionKind: Exclude<TaskPortalActionKind, 'unavailable'>,
  portalState: Pick<
    PortalState,
    'state' | 'loginState' | 'loggedIn' | 'url' | 'displayUrl' | 'error'
  >
): TaskPortalOpenFeedback {
  if (
    portalState.state === 'error' ||
    portalState.state === 'blocked' ||
    portalState.state === 'idle'
  ) {
    return {
      status: 'error',
      message: portalState.error ?? '学习通页面打开失败'
    }
  }
  const landedUrl = (portalState.url || portalState.displayUrl || '').trim()
  const platform = detectPortalPlatform(landedUrl)
  const redirectedOffPortal = landedUrl.length > 0 && platform === null
  const needsLogin =
    portalState.loginState === 'logged_out' ||
    portalState.loggedIn === false ||
    (platform === 'unipus'
      ? isUnipusAuthInterruptionUrl(landedUrl)
      : isPortalLoginUrl(landedUrl)) ||
    redirectedOffPortal
  if (needsLogin) {
    return {
      status: 'login_required',
      message:
        actionKind === 'answer'
          ? '学习通登录状态已失效，已跳转至登录页；请先完成登录后再进入作业作答'
          : actionKind === 'view'
            ? '学习通登录状态已失效，已跳转至登录页；请先完成登录后再查看作业'
            : '学习通登录状态已失效，已跳转至登录页；请先完成登录后再进入课程页'
    }
  }
  return {
    status: 'opened',
    message:
      actionKind === 'answer'
        ? '已在官方页面打开作业，可直接编辑、上传附件并提交'
        : actionKind === 'view'
          ? '已打开作业原页；该任务当前不可再次作答，仅可查看提交记录'
          : '该作业缺少原页，已打开所属课程页，请从课程进入作业'
  }
}

export interface TaskStatusView {
  bucket: ReturnType<typeof dueBucket>
  overdue: boolean
  closedOrArchived: boolean
  closedLabel: string | null
  platformLabel: string | null
  platformClass: PlatformStatusKind | null
  localLabel: string | null
  showLocalPill: boolean
  canToggleLocal: boolean
}

/**
 * Single source of truth for task status presentation. Platform status, local
 * completion and due state are separate dimensions and never overwrite one another.
 */
export function getTaskStatusView(task: Task, now = new Date()): TaskStatusView {
  const bucket = dueBucket(task, now)
  const closedOrArchived = isTaskClosedOrArchived(task)
  const overdue = task.status !== 'done' && !closedOrArchived && bucket === 'overdue'
  const platform = isPlatformTask(task)
  const platformDone = task.platformStatusKind === 'done' || task.platformStatusKind === 'reviewed'
  const mismatch = platform && platformDone !== (task.status === 'done')
  return {
    bucket,
    overdue,
    closedOrArchived,
    closedLabel: closedOrArchived ? (task.submissionClosed ? '已关闭作答' : '已归档') : null,
    platformLabel: platform ? platformStatusLabel(task.platformStatusKind) : null,
    platformClass: platform ? task.platformStatusKind : null,
    localLabel: task.status === 'done' ? '已完成' : '未完成',
    showLocalPill: platform ? mismatch : task.status === 'done',
    canToggleLocal: !platform
  }
}

export function formatTaskScore(
  score: string | null | undefined,
  fullScore: string | null | undefined,
  platformStatusKind?: PlatformStatusKind
): string {
  const normalizedScore = score?.trim() ?? ''
  const normalizedFull = fullScore?.trim() ?? ''
  if (normalizedScore !== '') {
    return normalizedFull ? `${normalizedScore} / ${normalizedFull}` : normalizedScore
  }
  if (normalizedFull !== '') {
    return `未出分 / ${normalizedFull}`
  }
  if (platformStatusKind === 'reviewed' || platformStatusKind === 'done') {
    return '成绩未读取'
  }
  return '未评分'
}

export interface TaskScoreView {
  text: string
  hasScore: boolean
  state: 'graded' | 'ungraded' | 'unread'
}

export function getTaskScoreView(
  task: Pick<Task, 'score' | 'fullScore' | 'platformStatusKind'>
): TaskScoreView {
  const hasScore = (task.score?.trim() ?? '') !== ''
  const hasFullScore = (task.fullScore?.trim() ?? '') !== ''
  const text = formatTaskScore(task.score, task.fullScore, task.platformStatusKind)
  return {
    text,
    hasScore: hasScore || hasFullScore,
    state: hasScore ? 'graded' : text === '成绩未读取' ? 'unread' : 'ungraded'
  }
}

export function summarizeHomeworkDraft(
  draft: HomeworkSubmissionDraft | null | undefined
): HomeworkDraftSummary | null {
  if (!draft) return null
  let textLength = 0
  let fileCount = 0
  for (const answer of draft.answers) {
    textLength += answer.contentMarkdown.trim().length
    fileCount += answer.files.length
  }
  const hasText = textLength > 0
  if (!hasText && fileCount === 0 && !draft.lastStagedAt) return null
  return {
    taskId: draft.taskId,
    hasText,
    textLength,
    fileCount,
    updatedAt: draft.updatedAt,
    lastStagedAt: draft.lastStagedAt
  }
}

export function formatDraftSummaryLabel(summary: HomeworkDraftSummary): string {
  if (summary.lastStagedAt) {
    return '已填入官方提交区（未提交）'
  }
  if (summary.hasText && summary.fileCount > 0) {
    return `已保存到本机 · ${summary.fileCount} 个附件`
  }
  if (summary.fileCount > 0) {
    return `已保存到本机 · ${summary.fileCount} 个附件`
  }
  return '已保存到本机'
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatTaskShareText(
  task: Pick<Task, 'title' | 'dueAt'>,
  courseName?: string | null
): string {
  const cleanTitle = task.title.trim() || '未命名任务'
  const cleanCourse = courseName?.trim() ?? ''
  const prefix = cleanCourse ? `【${cleanCourse}】` : ''
  let duePart = '截止时间待确认'
  if (!isDueAtUnknown(task.dueAt)) {
    const due = new Date(task.dueAt)
    if (Number.isFinite(due.getTime())) {
      duePart = `截止 ${due.getMonth() + 1}月${due.getDate()}日 ${pad2(due.getHours())}:${pad2(due.getMinutes())}`
    }
  }
  return `${prefix}${cleanTitle}｜${duePart}`
}
