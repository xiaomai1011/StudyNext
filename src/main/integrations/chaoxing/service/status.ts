import type { ChaoxingSessionStatus } from '@shared/types'
import { detectPortalPlatform, normalizePortalTargetUrl } from '@shared/portal-url'
import type { StudyNextStore } from '../../../storage/store'
import type { ChaoxingPullResult } from '../adapter'

const STATUS_META_KEY = 'chaoxing_session_status'
const STATUS_MAX_AGE_MS = 12 * 60 * 60 * 1000

export function sanitizeChallengeUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const normalized = normalizePortalTargetUrl(raw)
  return normalized && detectPortalPlatform(normalized) === 'chaoxing' ? normalized : null
}

export function readStatus(store: StudyNextStore): ChaoxingSessionStatus {
  const raw = store.getMeta(STATUS_META_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<ChaoxingSessionStatus>
      if (
        parsed.authState === 'unknown' ||
        parsed.authState === 'logged_out' ||
        parsed.authState === 'authenticated' ||
        parsed.authState === 'expired'
      ) {
        const checkedAt = typeof parsed.checkedAt === 'string' ? parsed.checkedAt : null
        const stale = checkedAt !== null && Date.now() - Date.parse(checkedAt) > STATUS_MAX_AGE_MS
        const authState =
          stale && parsed.authState === 'authenticated' ? 'expired' : parsed.authState
        const loggedOut = authState === 'logged_out'
        const lastOutcome =
          parsed.lastOutcome === 'success' ||
          parsed.lastOutcome === 'partial' ||
          parsed.lastOutcome === 'failure' ||
          parsed.lastOutcome === 'not_configured' ||
          parsed.lastOutcome === 'cancelled' ||
          parsed.lastOutcome === 'too_late'
            ? parsed.lastOutcome
            : null
        const challengeUrl =
          !loggedOut && lastOutcome !== 'success' && lastOutcome !== 'partial'
            ? sanitizeChallengeUrl(parsed.challengeUrl)
            : null
        return {
          authState,
          connection: 'web_session',
          message: stale
            ? '上次登录检查已超过 12 小时，请重新检查'
            : (parsed.message ?? '尚未检查学习通连接'),
          displayName: loggedOut ? null : (parsed.displayName ?? null),
          school: loggedOut ? null : (parsed.school ?? null),
          studentId: loggedOut ? null : (parsed.studentId ?? null),
          avatarUrl: loggedOut ? null : (parsed.avatarUrl ?? null),
          checkedAt,
          lastSyncAt: parsed.lastSyncAt ?? null,
          lastCompleteSyncAt: parsed.lastCompleteSyncAt ?? null,
          lastAttemptAt: parsed.lastAttemptAt ?? null,
          lastOutcome,
          lastOutcomeMessage: parsed.lastOutcomeMessage ?? null,
          lastOutcomeDetail: parsed.lastOutcomeDetail ?? null,
          lastOutcomeAt: parsed.lastOutcomeAt ?? null,
          lastCourseRetryOutcome: parsed.lastCourseRetryOutcome ?? null,
          lastCourseRetryObservedTaskExternalIds:
            parsed.lastCourseRetryObservedTaskExternalIds ?? null,
          lastRunCached: parsed.lastRunCached ?? null,
          lastRunStage: parsed.lastRunStage ?? null,
          lastRunCommitted: parsed.lastRunCommitted ?? null,
          lastOperationId: parsed.lastOperationId ?? null,
          lastOperationKind:
            parsed.lastOperationKind === 'manual_sync' ||
            parsed.lastOperationKind === 'auto_sync' ||
            parsed.lastOperationKind === 'retry_course' ||
            parsed.lastOperationKind === 'submit_verify' ||
            parsed.lastOperationKind === 'auth_check'
              ? parsed.lastOperationKind
              : null,
          lastOperationState: parsed.lastOperationState ?? null,
          userDisconnected: parsed.userDisconnected === true,
          syncedCourses: parsed.syncedCourses ?? 0,
          syncedTasks: parsed.syncedTasks ?? 0,
          syncedChapters: parsed.syncedChapters ?? 0,
          syncedExams: parsed.syncedExams ?? 0,
          syncedNotices: parsed.syncedNotices ?? 0,
          syncedMaterials: parsed.syncedMaterials ?? 0,
          transport: parsed.transport ?? 'none',
          httpStatus: parsed.httpStatus ?? null,
          cookieDomainCount: parsed.cookieDomainCount ?? 0,
          detail: parsed.detail ?? null,
          challengeUrl
        }
      }
    } catch {
      // 损坏的状态按未知处理，不影响本地数据。
    }
  }
  return {
    authState: 'unknown',
    connection: 'web_session',
    message: '尚未检查学习通连接',
    displayName: null,
    school: null,
    studentId: null,
    avatarUrl: null,
    checkedAt: null,
    lastSyncAt: null,
    lastCompleteSyncAt: null,
    lastAttemptAt: null,
    lastOutcome: null,
    lastOutcomeMessage: null,
    lastOutcomeDetail: null,
    lastOutcomeAt: null,
    lastCourseRetryOutcome: null,
    lastCourseRetryObservedTaskExternalIds: null,
    lastRunCached: null,
    lastRunStage: null,
    lastRunCommitted: null,
    lastOperationId: null,
    lastOperationKind: null,
    lastOperationState: null,
    userDisconnected: false,
    syncedCourses: 0,
    syncedTasks: 0,
    syncedChapters: 0,
    syncedExams: 0,
    syncedNotices: 0,
    syncedMaterials: 0,
    transport: 'none',
    httpStatus: null,
    cookieDomainCount: 0,
    detail: null,
    challengeUrl: null
  }
}

export function persistStatus(store: StudyNextStore, status: ChaoxingSessionStatus): void {
  store.setMeta(STATUS_META_KEY, JSON.stringify(status))
}

function isIdentityWarning(warning: string): boolean {
  return /identity_(?:unknown|conflict)|标识冲突|无法确认|身份不一致|缺少可靠平台 ID/.test(warning)
}

export function buildDetail(result: ChaoxingPullResult): string | null {
  const parts: string[] = []
  if (result.errors.length > 0) {
    const shown = result.errors.slice(0, 5).join('；')
    const omitted =
      result.errors.length > 5 ? `；另有 ${result.errors.length - 5} 条失败未显示` : ''
    parts.push(`失败：${shown}${omitted}`)
  }
  if (result.warnings.length > 0) {
    // 身份类警告优先展示，不能因为普通读取警告过多而被截掉。
    const identityWarnings = result.warnings.filter(isIdentityWarning)
    const otherWarnings = result.warnings.filter((warning) => !isIdentityWarning(warning))
    if (identityWarnings.length > 0) {
      parts.push(`身份提示：${identityWarnings.join('；')}`)
    }
    if (otherWarnings.length > 0) {
      parts.push(`提示：${otherWarnings.join('；')}`)
    }
  }
  return parts.length > 0 ? parts.join('。') : null
}

export function appendDetail(detail: string | null, message: string): string {
  return detail ? `${detail}；${message}` : message
}
