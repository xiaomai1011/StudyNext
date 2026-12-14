import type { AppInfo } from '@shared/types'

/** Renderer mirrors the audited write restrictions in main/ipc.ts; IPC remains authoritative. */
export interface WorkspaceCapabilities {
  readonly readOnly: boolean
  readonly canEditTask: boolean
  readonly canWriteSettings: boolean
  readonly canImport: boolean
  readonly canDownload: boolean
  readonly canManageNotes: boolean
  readonly canSync: boolean
}

export const READ_ONLY_WORKSPACE_HINT = '当前为只读历史工作区，可查看和导出，不能修改本地数据。'

export function workspaceCapabilities(mode?: AppInfo['workspace']['mode']): WorkspaceCapabilities {
  const readOnly = mode === 'readonly'
  return {
    readOnly,
    canEditTask: !readOnly,
    canWriteSettings: !readOnly,
    canImport: !readOnly,
    canDownload: !readOnly,
    canManageNotes: !readOnly,
    canSync: !readOnly
  }
}
