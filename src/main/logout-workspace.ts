import type { ChaoxingLogoutResult } from '@shared/types'
import type { ChaoxingSessionService } from './integrations/chaoxing/service'
import { UserFacingError } from './lib/errors'
import type { NotificationScheduler } from './notifications/scheduler'
import type { PortalService } from './portal/service'
import type { StudyNextStore } from './storage/store'
import type { WorkspaceManager } from './storage/workspaces'

interface LogoutWorkspaceOptions {
  store: Pick<StudyNextStore, 'accountId' | 'readOnly' | 'workspaceId'>
  workspaces: Pick<WorkspaceManager, 'clearPendingSwitch' | 'resolveStartupWorkspace'>
  portal: Pick<
    PortalService,
    | 'canSwitchAccount'
    | 'clearSession'
    | 'suspendWritesForAccountSwitch'
    | 'resumeWritesAfterAccountSwitch'
  >
  chaoxing: Pick<ChaoxingSessionService, 'resetForAccountSwitch' | 'endSessionReset' | 'getStatus'>
  scheduler: Pick<NotificationScheduler, 'stop' | 'start'> | null
  legacyPath: string
  setSwitchingAccount: (switching: boolean) => void
  scheduleRelaunch: () => void
}

export async function logoutToSafeWorkspace({
  store,
  workspaces,
  portal,
  chaoxing,
  scheduler,
  legacyPath,
  setSwitchingAccount,
  scheduleRelaunch
}: LogoutWorkspaceOptions): Promise<ChaoxingLogoutResult> {
  const safety = portal.canSwitchAccount()
  if (!safety.ok) {
    throw new UserFacingError('CHAOXING_SWITCH_BLOCKED', safety.reason ?? '当前页面不适宜切换账号')
  }

  let relaunchScheduled = false
  let writesSuspended = false
  setSwitchingAccount(true)
  try {
    chaoxing.resetForAccountSwitch()
    scheduler?.stop()
    if (store.accountId !== 'local' && !store.readOnly) {
      portal.suspendWritesForAccountSwitch()
      writesSuspended = true
    }
    await portal.clearSession()

    // Safe workspace resolution checks pending switches before considering the local fallback.
    workspaces.clearPendingSwitch()
    const safe = workspaces.resolveStartupWorkspace(null, { legacyPath })
    if (store.workspaceId !== safe.id) {
      scheduleRelaunch()
      relaunchScheduled = true
    }
    return { workspaceRestarting: relaunchScheduled, status: chaoxing.getStatus() }
  } finally {
    if (!relaunchScheduled) {
      chaoxing.endSessionReset()
      if (writesSuspended) portal.resumeWritesAfterAccountSwitch()
      setSwitchingAccount(false)
      if (!store.readOnly) scheduler?.start()
    }
  }
}
