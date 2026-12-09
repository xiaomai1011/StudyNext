import type { ChaoxingSessionStatus } from '@shared/types'
import { UserFacingError } from '../../lib/errors'
import type { StudyNextStore } from '../../storage/store'
import { workspaceIdForPlatformUid, type WorkspaceManager } from '../../storage/workspaces'
import type { ChaoxingSessionService } from './service'

interface AccountAccessOptions {
  store: Pick<StudyNextStore, 'readOnly' | 'accountId' | 'workspaceId'>
  workspaces: Pick<WorkspaceManager, 'getActiveVerifiedAccount'>
  chaoxing: Pick<ChaoxingSessionService, 'checkLiveIdentity' | 'getStatus'>
  isSwitchingAccount: () => boolean
  persistSessionCookies?: (() => Promise<void>) | undefined
}

export function createChaoxingAccountAccess({
  store,
  workspaces,
  chaoxing,
  isSwitchingAccount,
  persistSessionCookies
}: AccountAccessOptions) {
  const requireVerifiedActiveAccount = async (signal?: AbortSignal): Promise<void> => {
    const account = workspaces.getActiveVerifiedAccount()
    if (!account) {
      throw new UserFacingError(
        'CHAOXING_IDENTITY_UNVERIFIED',
        '当前尚未绑定学习通账号工作区，请先登录学习通。'
      )
    }
    if (
      store.readOnly ||
      store.accountId !== account.id ||
      store.workspaceId !== workspaceIdForPlatformUid(account.platformUid)
    ) {
      throw new UserFacingError(
        'CHAOXING_WORKSPACE_MISMATCH',
        '当前数据库不属于该学习通账号，已停止操作。请重启应用以载入账号工作区。'
      )
    }
    const { status, liveUid } = await chaoxing.checkLiveIdentity(signal)
    if (status.authState !== 'authenticated') {
      throw new UserFacingError('CHAOXING_NOT_AUTHENTICATED', status.message)
    }
    if (liveUid !== account.platformUid) {
      throw new UserFacingError(
        'CHAOXING_IDENTITY_MISMATCH',
        '当前学习通登录身份与目标账号不一致，已停止操作。'
      )
    }
  }

  const persistAuthenticatedSessionCookies = async (
    status: ChaoxingSessionStatus
  ): Promise<void> => {
    if (
      !persistSessionCookies ||
      status.authState !== 'authenticated' ||
      status.userDisconnected ||
      isSwitchingAccount() ||
      chaoxing.getStatus().userDisconnected
    ) {
      return
    }
    try {
      await persistSessionCookies()
    } catch {
      // A storage failure does not invalidate the current live session.
    }
  }

  return { requireVerifiedActiveAccount, persistAuthenticatedSessionCookies }
}
