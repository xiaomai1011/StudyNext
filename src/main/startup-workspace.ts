import { join } from 'node:path'
import { StudyNextStore } from './storage/store'
import {
  resolveVerifiedStartupAccount,
  WorkspaceManager,
  type WorkspaceRecord
} from './storage/workspaces'

export interface StartupWorkspaceContext {
  dataPath: string
  workspaces: WorkspaceManager
  workspace: WorkspaceRecord
  store: StudyNextStore
}

/**
 * Resolve the exact workspace the interactive app would open. Headless
 * reminder checks must not invent a second data-directory or database path.
 */
export function openStartupWorkspace(dataPath: string): StartupWorkspaceContext {
  const workspaces = new WorkspaceManager(dataPath)
  const verifiedAccount = resolveVerifiedStartupAccount(workspaces)
  const workspace = workspaces.resolveStartupWorkspace(verifiedAccount, {
    legacyPath: join(dataPath, 'studynext.sqlite')
  })
  if (
    verifiedAccount &&
    workspace.status !== 'readonly' &&
    (workspace.accountId !== verifiedAccount.id ||
      workspace.platformUid !== verifiedAccount.platformUid)
  ) {
    throw new Error('当前账号身份与启动数据库不一致，已阻止加载可写数据库')
  }
  workspaces.clearPendingSwitch()
  const store = new StudyNextStore(workspace.filePath, {
    dataDir: dataPath,
    workspaceId: workspace.id,
    accountId: workspace.accountId,
    readOnly: workspace.status === 'readonly'
  })
  return { dataPath, workspaces, workspace, store }
}
