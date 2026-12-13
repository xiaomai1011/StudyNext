import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { StudyNextStore } from './storage/store'
import { WorkspaceManager, type WorkspaceRecord } from './storage/workspaces'

export interface StartupWorkspaceContext {
  dataPath: string
  workspaces: WorkspaceManager
  workspace: WorkspaceRecord
  store: StudyNextStore
}

function openWorkspaceStore(
  dataPath: string,
  workspace: WorkspaceRecord,
  mustExist = false
): StudyNextStore {
  return new StudyNextStore(workspace.filePath, {
    dataDir: dataPath,
    workspaceId: workspace.id,
    accountId: workspace.accountId,
    readOnly: workspace.status === 'readonly',
    mustExist
  })
}

export function openStartupWorkspace(dataPath: string): StartupWorkspaceContext {
  const workspaces = new WorkspaceManager(dataPath)
  const { workspace, pendingSwitch } = workspaces.resolveInteractiveStartupWorkspace(
    join(dataPath, 'studynext.sqlite')
  )
  const store = openWorkspaceStore(dataPath, workspace)
  try {
    workspaces.clearPendingSwitch(pendingSwitch)
  } catch (error) {
    store.close()
    throw error
  }
  return { dataPath, workspaces, workspace, store }
}

/** Reminder checks may update an existing DB, but only interactive startup owns the registry. */
export function openHeadlessReminderWorkspace(dataPath: string): StartupWorkspaceContext | null {
  const workspaces = new WorkspaceManager(dataPath)
  const workspace = workspaces.resolveHeadlessReminderWorkspace(join(dataPath, 'studynext.sqlite'))
  if (!workspace) return null
  try {
    const store = openWorkspaceStore(dataPath, workspace, true)
    return { dataPath, workspaces, workspace, store }
  } catch (error) {
    if (!existsSync(workspace.filePath)) return null
    throw error
  }
}
