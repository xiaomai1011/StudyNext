import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { userDataPathCandidates } from '../main/lib/user-data'
import {
  isPathCanonicallyWithinDir,
  resolveWorkspaceFilePath
} from '../main/storage/workspace-path'
import type { WorkspaceRecord } from '../main/storage/workspaces'

export class WorkspaceResolutionError extends Error {}

export interface ResolvedWorkspace {
  dataDir: string
  dbPath: string
  workspaceId: string
  workspaceMode: 'account' | 'local' | 'readonly'
  displayName: string | null
  school: string | null
  exists: boolean
}

const registrySchema = z.object({
  version: z.literal(1),
  activeWorkspaceId: z.string().nullish(),
  workspaces: z
    .array(
      z.object({
        id: z.string().min(1),
        accountId: z.string(),
        platformUid: z.string(),
        status: z.enum(['active', 'readonly']),
        filePath: z.string(),
        displayName: z.string().nullish(),
        school: z.string().nullish()
      })
    )
    .default([]),
  pendingSwitch: z
    .object({ accountId: z.string(), workspaceId: z.string(), platformUid: z.string() })
    .nullish()
})

type WorkspaceIdentity = Pick<WorkspaceRecord, 'accountId' | 'platformUid' | 'status'>

function verified(workspace: WorkspaceIdentity): boolean {
  return (
    workspace.status === 'active' &&
    !!workspace.platformUid.trim() &&
    !!workspace.accountId.trim() &&
    workspace.accountId !== 'local' &&
    workspace.accountId !== 'legacy-readonly'
  )
}

export function resolveDataDir(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
  home = homedir()
): string {
  const override = explicit?.trim() || env.STUDYNEXT_DATA_DIR?.trim()
  if (override) return resolve(override)
  if (platform === 'win32') {
    const candidates = userDataPathCandidates({
      platform,
      appData: env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'),
      localAppData: env.LOCALAPPDATA
    })
    return (
      candidates.find((candidate) =>
        statSync(candidate, { throwIfNoEntry: false })?.isDirectory()
      ) ?? candidates[candidates.length - 1]!
    )
  }
  const appData =
    platform === 'darwin'
      ? join(home, 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME?.trim() || join(home, '.config')
  return resolve(appData, 'StudyNext')
}

export function resolveWorkspace(dataDir: string): ResolvedWorkspace {
  const root = resolve(dataDir)
  const local = join(root, 'workspaces', 'local.sqlite')
  const legacy = join(root, 'studynext.sqlite')
  const describe = (
    dbPath: string,
    workspaceId: string,
    workspaceMode: ResolvedWorkspace['workspaceMode'],
    displayName: string | null,
    school: string | null = null
  ): ResolvedWorkspace => {
    const rootExists = !!lstatSync(root, { throwIfNoEntry: false })
    if (rootExists && !isPathCanonicallyWithinDir(root, dbPath)) {
      throw new WorkspaceResolutionError('工作区数据库路径无效。')
    }
    return {
      dataDir: root,
      dbPath,
      workspaceId,
      workspaceMode,
      displayName,
      school,
      exists: rootExists && (statSync(dbPath, { throwIfNoEntry: false })?.isFile() ?? false)
    }
  }
  const localWorkspace = (): ResolvedWorkspace =>
    describe(local, 'local-default', 'local', '本机工作区')
  const legacyWorkspace = (): ResolvedWorkspace => {
    const id = `legacy-${createHash('sha256').update(`legacy:${legacy}`).digest('hex').slice(0, 16)}`
    return describe(legacy, id, 'readonly', '历史数据（只读）')
  }

  let contents: string
  try {
    contents = readFileSync(join(root, 'account-workspaces.json'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const fallback = localWorkspace()
      return fallback.exists ? fallback : legacyWorkspace()
    }
    throw new WorkspaceResolutionError('无法读取工作区注册表。')
  }
  let registry: z.infer<typeof registrySchema>
  try {
    registry = registrySchema.parse(JSON.parse(contents))
  } catch {
    throw new WorkspaceResolutionError('工作区注册表无效。')
  }

  const describeRecord = (record: (typeof registry.workspaces)[number]): ResolvedWorkspace => {
    const dbPath = resolveWorkspaceFilePath(root, record.filePath)
    if (dbPath === null) throw new WorkspaceResolutionError('工作区数据库路径无效。')
    return describe(
      dbPath,
      record.id,
      record.status === 'readonly' ? 'readonly' : 'account',
      record.displayName ?? null,
      record.school ?? null
    )
  }
  const pending = registry.pendingSwitch
  if (pending) {
    const target = registry.workspaces.find((item) => item.id === pending.workspaceId)
    if (
      !target ||
      !verified(target) ||
      target.accountId !== pending.accountId ||
      target.platformUid !== pending.platformUid
    ) {
      throw new WorkspaceResolutionError('待切换工作区与已验证账号不一致。')
    }
    return describeRecord(target)
  }

  const active = registry.workspaces.find((item) => item.id === registry.activeWorkspaceId)
  if (active?.status === 'readonly') return describeRecord(active)
  if (active && verified(active)) {
    const selected = registry.workspaces.find((item) => item.platformUid === active.platformUid)
    if (!selected || selected.status !== 'active' || selected.accountId !== active.accountId) {
      throw new WorkspaceResolutionError('工作区与已验证账号不一致。')
    }
    return describeRecord(selected)
  }

  const history = legacyWorkspace()
  return history.exists ? history : localWorkspace()
}
