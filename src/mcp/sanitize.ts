import { sanitizeTextForAgent, stripUrlQuery } from '@shared/agent-text'
import { redactUnipusCredentialText } from '@shared/diagnostics'
import { isDueAtUnknown } from '@shared/domain'
import type { ChaoxingAuthState } from '@shared/types'
import type { BridgeConnection } from './bridge-client'
import type { CachedSession, CachedUnipusSession } from './reader'
import type { AgentBridgeUnipusHealth } from '../main/agent-bridge/types'
import type { ResolvedWorkspace } from './workspace'

const SECRET_FIELD =
  /^(?:access[_-]?token|refresh[_-]?token|token|password|passwd|pwd|authorization|set[_-]?cookie|cookies?|session[_-]?id|jwt|rt|refresh_jwt|__token|(?:u-)?openid|ssoid|x-annotator-auth-token|PORTAL_STATE_PERSISTENT)$/i

export function normalizeTaskDueAt(dueAt: string): { dueAt: string | null; dueAtUnknown: boolean } {
  return isDueAtUnknown(dueAt)
    ? { dueAt: null, dueAtUnknown: true }
    : { dueAt, dueAtUnknown: false }
}

export interface Freshness {
  workspaceId: string
  workspaceMode: ResolvedWorkspace['workspaceMode']
  dbExists: boolean
  authState: ChaoxingAuthState
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: string | null
  staleMinutes: number | null
  bridgeConnected: boolean
  bridgeWorkspaceMatch: boolean
  unipus?: Omit<AgentBridgeUnipusHealth, 'syncInProgress'>
  warnings: string[]
}

export function bridgeMatchesWorkspace(
  connection: BridgeConnection,
  workspace: ResolvedWorkspace
): boolean {
  return (
    connection.connected &&
    connection.health.workspaceId === workspace.workspaceId &&
    connection.health.workspaceMode === workspace.workspaceMode
  )
}

export function buildFreshness(
  workspace: ResolvedWorkspace,
  session: CachedSession,
  unipusSession: CachedUnipusSession,
  connection: BridgeConnection,
  now: Date,
  warnings: readonly string[]
): Freshness {
  const bridgeWorkspaceMatch = bridgeMatchesWorkspace(connection, workspace)
  const live = connection.connected && bridgeWorkspaceMatch ? connection.health : null
  const {
    authState,
    accountBound,
    lastCompleteSyncAt,
    lastOutcome,
    lastSyncAt: unipusSyncAt
  } = live?.unipus ?? unipusSession
  const lastSyncAt = live ? live.lastSyncAt : session.lastSyncAt
  const lastSyncMs = lastSyncAt ? Date.parse(lastSyncAt) : Number.NaN
  return {
    workspaceId: workspace.workspaceId,
    workspaceMode: workspace.workspaceMode,
    dbExists: workspace.exists,
    authState: live?.authState ?? session.authState,
    lastSyncAt,
    lastCompleteSyncAt: live ? live.lastCompleteSyncAt : (session.lastCompleteSyncAt ?? null),
    lastOutcome: live ? live.lastOutcome : (session.lastOutcome ?? null),
    staleMinutes: Number.isFinite(lastSyncMs)
      ? Math.max(0, Math.floor((now.getTime() - lastSyncMs) / 60_000))
      : null,
    bridgeConnected: connection.connected,
    bridgeWorkspaceMatch,
    unipus: { authState, accountBound, lastCompleteSyncAt, lastOutcome, lastSyncAt: unipusSyncAt },
    warnings: [
      ...new Set([
        ...(!workspace.exists ? ['当前工作区还没有本地 SQLite 缓存。'] : []),
        ...(connection.connected && !bridgeWorkspaceMatch
          ? ['桌面端与当前查询工作区不一致，实时操作不可用。']
          : []),
        ...warnings
      ])
    ]
  }
}

/** Final output boundary for nested free text and explicit URL fields. */
export function sanitizeAgentResult(
  value: unknown,
  key = '',
  preserveMaterialPages = false
): unknown {
  if (typeof value === 'string') {
    if (key === 'url' || key.endsWith('Url')) return stripUrlQuery(value)
    if (key === 'savePath' || key === 'localPath') {
      return /^https?:\/\//i.test(value) ? stripUrlQuery(value) : redactUnipusCredentialText(value)
    }
    return sanitizeTextForAgent(value)
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeAgentResult(item, key))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !SECRET_FIELD.test(name))
        .map(([name, item]) => [
          name,
          // Material content is already sanitized as full pages before cursor slicing.
          preserveMaterialPages && name === 'pages' ? item : sanitizeAgentResult(item, name)
        ])
    )
  }
  return value
}
