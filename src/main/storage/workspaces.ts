import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertWorkspacePath, resolveWorkspaceFilePath } from './workspace-path'

export interface WorkspaceAccount {
  id: string
  platformUid: string
  displayName?: string | null
  school?: string | null
}

export interface WorkspaceRecord {
  id: string
  accountId: string
  platformUid: string
  displayName: string | null
  school: string | null
  filePath: string
  createdAt: string
  lastUsedAt: string
  status: 'active' | 'readonly'
  migrationSource: string | null
  /**
   * A newly created account workspace has not yet had a chance to inherit the
   * verified legacy database. The next startup may replace this empty shell
   * with a VACUUM INTO migration copy; a pending workspace is never treated as
   * user-authored data.
   */
  migrationPending?: boolean
}

interface WorkspaceRegistry {
  version: 1
  activeWorkspaceId: string | null
  workspaces: WorkspaceRecord[]
  pendingSwitch: PendingAccountSwitch | null
}

export interface WorkspaceBackupResult {
  path: string
  bytes: number
  integrity: string
  tables: Record<string, number>
}

export interface PendingAccountSwitch {
  accountId: string
  workspaceId: string
  platformUid: string
  requestedAt: string
  switchId?: string
}

const REGISTRY_FILE = 'account-workspaces.json'
const REGISTRY_LOCK_FILE = 'account-workspaces.lock.sqlite'
const WORKSPACES_DIR = 'workspaces'
const MIGRATION_TABLES = [
  'courses',
  'tasks',
  'course_chapters',
  'study_points',
  'app_notices',
  'materials',
  'downloads',
  'task_reminders',
  'task_change_log',
  'exams'
] as const

/** Stable internal workspace id derived only from the verified platform UID. */
export function workspaceIdForPlatformUid(platformUid: string): string {
  const normalized = platformUid.trim()
  if (!/^[0-9A-Za-z_-]{4,80}$/.test(normalized)) {
    throw new Error('平台身份标识格式无效，无法创建账号工作区')
  }
  return `chaoxing-${createHash('sha256').update(`chaoxing:${normalized}`).digest('hex').slice(0, 24)}`
}

export function sessionAccountIdForPlatformUid(platformUid: string): string {
  return workspaceIdForPlatformUid(platformUid)
}

export function resolveVerifiedStartupAccount(
  workspaces: Pick<WorkspaceManager, 'getPendingSwitch' | 'list' | 'getActiveVerifiedAccount'>
): WorkspaceAccount | null {
  const pending = workspaces.getPendingSwitch()
  if (!pending) return workspaces.getActiveVerifiedAccount()

  const workspace = pendingWorkspace(workspaces.list(), pending)
  return workspace ? workspaceAccount(workspace) : null
}

function pendingWorkspace(
  workspaces: WorkspaceRecord[],
  pending: PendingAccountSwitch
): WorkspaceRecord | null {
  return (
    workspaces.find(
      (item) =>
        item.id === pending.workspaceId &&
        item.accountId === pending.accountId &&
        item.platformUid === pending.platformUid &&
        item.status === 'active'
    ) ?? null
  )
}

function activeWorkspace(registry: WorkspaceRegistry): WorkspaceRecord | null {
  return registry.workspaces.find((item) => item.id === registry.activeWorkspaceId) ?? null
}

function workspaceAccount(workspace: WorkspaceRecord): WorkspaceAccount | null {
  const { accountId, platformUid, displayName, school, status } = workspace
  if (
    status !== 'active' ||
    !platformUid.trim() ||
    !accountId.trim() ||
    accountId === 'local' ||
    accountId === 'legacy-readonly'
  ) {
    return null
  }
  return { id: accountId, platformUid, displayName, school }
}

function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Create a transactionally consistent SQLite copy via VACUUM INTO.
 * WAL/SHM journals are not copied as side files because VACUUM INTO reads the
 * logical database through SQLite and writes one self-contained database.
 */
export function backupSqliteDatabase(sourcePath: string, destinationPath: string): void {
  const source = resolve(sourcePath)
  const destination = resolve(destinationPath)
  if (!existsSync(source)) throw new Error(`数据库不存在：${source}`)
  if (existsSync(destination)) throw new Error(`备份目标已存在：${destination}`)
  mkdirSync(dirname(destination), { recursive: true })
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    db.exec('PRAGMA busy_timeout = 5000;')
    db.exec(`VACUUM INTO ${quoteSqlString(destination)}`)
  } finally {
    db.close()
  }
}

class InvalidWorkspaceDatabaseError extends Error {}

export function verifySqliteDatabase(filePath: string): WorkspaceBackupResult {
  const path = resolve(filePath)
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 })
  try {
    const integrityRow = db.prepare('PRAGMA integrity_check').get() as
      | { integrity_check?: string }
      | undefined
    const integrity = String(integrityRow?.integrity_check ?? 'unknown')
    if (integrity !== 'ok') {
      throw new InvalidWorkspaceDatabaseError(`SQLite 完整性检查失败：${integrity}`)
    }
    const foreignKeys = db.prepare('PRAGMA foreign_key_check').all()
    if (foreignKeys.length > 0) {
      throw new InvalidWorkspaceDatabaseError(
        `SQLite 外键检查失败：${foreignKeys.length} 条异常引用`
      )
    }
    const tables: Record<string, number> = {}
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    for (const table of MIGRATION_TABLES) {
      if (!hasTable.get(table)) {
        throw new InvalidWorkspaceDatabaseError(`数据库缺少可校验的数据表 ${table}`)
      }
      tables[table] = Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count)
    }
    return { path, bytes: statSync(path).size, integrity, tables }
  } catch (error) {
    if (error instanceof Error && 'errcode' in error && typeof error.errcode === 'number') {
      const primaryCode = error.errcode & 0xff
      // SQLITE_CORRUPT or SQLITE_NOTADB. Leave busy/permission/I/O errors alone:
      // they do not establish that a destination can safely be removed.
      if (primaryCode === 11 || primaryCode === 26) {
        throw new InvalidWorkspaceDatabaseError(error.message, { cause: error })
      }
    }
    throw error
  } finally {
    db.close()
  }
}

/**
 * Publish a fully verified migration copy without ever replacing an existing
 * target. `link` is atomic and fails with EEXIST if the target appears between
 * verification and publication; unlike an `existsSync` check it cannot lose
 * the race. The temporary name is removed only after the link succeeds.
 */
export function publishMigrationFile(temporaryPath: string, targetPath: string): void {
  linkSync(temporaryPath, targetPath)
  try {
    rmSync(temporaryPath, { force: true })
  } catch {
    // The published target is already durable; a leftover temporary hardlink
    // is harmless and can be cleaned by the next migration attempt.
  }
}

/**
 * Account workspace registry.
 *
 * The registry contains only stable workspace metadata, never cookies,
 * passwords or tokens. The actual database lives under workspaces/.
 */
export class WorkspaceManager {
  private readonly dataDir: string
  private readonly registryPath: string
  private readonly workspacesDir: string

  constructor(dataDir: string) {
    this.dataDir = resolve(dataDir)
    this.registryPath = join(this.dataDir, REGISTRY_FILE)
    this.workspacesDir = join(this.dataDir, WORKSPACES_DIR)
  }

  private withRegistryLock<T>(work: () => T): T {
    // SQLite provides a cross-process lock that is released on process exit.
    // Atomic JSON rename lets headless readers take a snapshot without locking.
    mkdirSync(this.dataDir, { recursive: true })
    const lockPath = join(this.dataDir, REGISTRY_LOCK_FILE)
    assertWorkspacePath(this.dataDir, lockPath)
    const lock = new DatabaseSync(lockPath, { timeout: 5000 })
    try {
      lock.exec('BEGIN IMMEDIATE')
      return work()
    } finally {
      lock.close()
    }
  }

  private readRegistry(): WorkspaceRegistry {
    if (!existsSync(this.registryPath)) {
      return { version: 1, activeWorkspaceId: null, workspaces: [], pendingSwitch: null }
    }
    try {
      const parsed = JSON.parse(
        readFileSync(this.registryPath, 'utf8')
      ) as Partial<WorkspaceRegistry>
      const workspaces = Array.isArray(parsed.workspaces)
        ? parsed.workspaces
            .filter(
              (item): item is WorkspaceRecord =>
                typeof item === 'object' &&
                item !== null &&
                typeof (item as WorkspaceRecord).id === 'string' &&
                typeof (item as WorkspaceRecord).accountId === 'string' &&
                typeof (item as WorkspaceRecord).platformUid === 'string' &&
                typeof (item as WorkspaceRecord).filePath === 'string'
            )
            .flatMap((record) => {
              const filePath = resolveWorkspaceFilePath(this.dataDir, record.filePath)
              return filePath === null ? [] : [{ ...record, filePath }]
            })
        : []
      const rawPending = parsed.pendingSwitch
      const pendingSwitch =
        rawPending &&
        typeof rawPending === 'object' &&
        typeof (rawPending as PendingAccountSwitch).accountId === 'string' &&
        typeof (rawPending as PendingAccountSwitch).workspaceId === 'string' &&
        typeof (rawPending as PendingAccountSwitch).platformUid === 'string' &&
        typeof (rawPending as PendingAccountSwitch).requestedAt === 'string'
          ? (rawPending as PendingAccountSwitch)
          : null
      return {
        version: 1,
        activeWorkspaceId:
          typeof parsed.activeWorkspaceId === 'string' ? parsed.activeWorkspaceId : null,
        workspaces,
        pendingSwitch
      }
    } catch {
      // A corrupt registry must not cause an account's database to be guessed.
      return { version: 1, activeWorkspaceId: null, workspaces: [], pendingSwitch: null }
    }
  }

  private writeRegistry(registry: WorkspaceRegistry): void {
    mkdirSync(dirname(this.registryPath), { recursive: true })
    const temporary = `${this.registryPath}.tmp-${randomUUID()}`
    try {
      writeFileSync(temporary, JSON.stringify(registry, null, 2), 'utf8')
      renameSync(temporary, this.registryPath)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  list(): WorkspaceRecord[] {
    return this.readRegistry().workspaces
  }

  getActive(): WorkspaceRecord | null {
    return activeWorkspace(this.readRegistry())
  }

  getActiveVerifiedAccount(): WorkspaceAccount | null {
    const workspace = this.getActive()
    return workspace ? workspaceAccount(workspace) : null
  }

  findForPlatformUid(platformUid: string): WorkspaceRecord | null {
    return this.readRegistry().workspaces.find((item) => item.platformUid === platformUid) ?? null
  }

  findForAccount(accountId: string): WorkspaceRecord | null {
    return this.readRegistry().workspaces.find((item) => item.accountId === accountId) ?? null
  }

  /**
   * Create (or return) the independent workspace for a verified account.
   * The database is created empty and initialized by StudyNextStore on first boot.
   */
  ensureWorkspaceForAccount(account: WorkspaceAccount): WorkspaceRecord {
    return this.withRegistryLock(() => {
      const registry = this.readRegistry()
      const workspace = this.ensureAccountWorkspace(registry, account)
      this.writeRegistry(registry)
      return workspace
    })
  }

  private ensureAccountWorkspace(
    registry: WorkspaceRegistry,
    account: WorkspaceAccount
  ): WorkspaceRecord {
    const platformUid = account.platformUid.trim()
    if (!platformUid) throw new Error('不能为未验证身份创建可写工作区')
    const id = workspaceIdForPlatformUid(platformUid)
    const existing = registry.workspaces.find((item) => item.id === id)
    const now = new Date().toISOString()
    if (existing) {
      if (existing.platformUid !== platformUid) {
        throw new Error('工作区 ID 与平台身份映射冲突，已停止创建')
      }
      existing.accountId = account.id
      existing.displayName = account.displayName ?? existing.displayName
      existing.school = account.school ?? existing.school
      existing.lastUsedAt = now
      return existing
    }
    const filePath = join(this.workspacesDir, `${id}.sqlite`)
    assertWorkspacePath(this.dataDir, filePath)
    const record: WorkspaceRecord = {
      id,
      accountId: account.id,
      platformUid,
      displayName: account.displayName ?? null,
      school: account.school ?? null,
      filePath,
      createdAt: now,
      lastUsedAt: now,
      status: 'active',
      migrationSource: null,
      migrationPending: false
    }
    registry.workspaces.push(record)
    return record
  }

  setActive(workspaceId: string): WorkspaceRecord {
    return this.withRegistryLock(() => {
      const registry = this.readRegistry()
      const workspace = registry.workspaces.find((item) => item.id === workspaceId)
      if (!workspace) throw new Error('账号工作区不存在')
      workspace.lastUsedAt = new Date().toISOString()
      registry.activeWorkspaceId = workspace.id
      this.writeRegistry(registry)
      return workspace
    })
  }

  /**
   * Copy the legacy database into a verified account workspace, never moving or
   * deleting the original and never replacing an existing target.
   *
   * This is an explicit migration operation, not a startup shortcut. Last-login
   * UID in the legacy database is not sufficient evidence to claim every row in
   * a shared historical database, so startup never calls this automatically.
   */
  migrateLegacyForVerifiedAccount(
    account: WorkspaceAccount,
    legacyPath: string,
    beforePublish?: (temporaryPath: string) => void
  ): WorkspaceRecord {
    assertWorkspacePath(this.dataDir, legacyPath)
    const workspace = this.ensureWorkspaceForAccount(account)
    if (existsSync(workspace.filePath)) {
      throw new Error('目标工作区已存在，禁止自动覆盖或删除已有数据')
    }
    const source = verifySqliteDatabase(legacyPath)
    const temporary = `${workspace.filePath}.migrating-${randomUUID()}`
    mkdirSync(dirname(workspace.filePath), { recursive: true })
    try {
      backupSqliteDatabase(legacyPath, temporary)
      const copied = verifySqliteDatabase(temporary)
      for (const table of MIGRATION_TABLES) {
        if ((source.tables[table] ?? null) !== (copied.tables[table] ?? null)) {
          throw new Error(`历史数据库迁移校验失败：表 ${table} 计数不一致`)
        }
      }
      beforePublish?.(temporary)
      publishMigrationFile(temporary, workspace.filePath)
    } catch (error) {
      // Only the temporary copy is removed. The source and any target database
      // remain untouched.
      rmSync(temporary, { force: true })
      rmSync(`${temporary}-wal`, { force: true })
      rmSync(`${temporary}-shm`, { force: true })
      throw error
    }
    return this.withRegistryLock(() => {
      const registry = this.readRegistry()
      const stored = registry.workspaces.find((item) => item.id === workspace.id)
      if (stored) {
        stored.migrationSource = legacyPath
        stored.migrationPending = false
        stored.status = 'active'
        stored.lastUsedAt = new Date().toISOString()
        this.writeRegistry(registry)
      }
      return stored ?? workspace
    })
  }

  /** Preserve an unattributed legacy database as a read-only historical workspace copy. */
  createLegacyReadonlyWorkspace(legacyPath: string): WorkspaceRecord {
    return this.withRegistryLock(() => {
      assertWorkspacePath(this.dataDir, legacyPath)
      const id = `legacy-${createHash('sha256')
        .update(`legacy:${resolve(legacyPath)}`)
        .digest('hex')
        .slice(0, 16)}`
      const registry = this.readRegistry()
      const existing = registry.workspaces.find((item) => item.id === id)
      const destination = join(this.workspacesDir, `${id}.sqlite`)
      assertWorkspacePath(this.dataDir, destination)
      this.ensureHistoricalCopy(legacyPath, destination)
      if (
        existing?.filePath === destination &&
        existing.status === 'readonly' &&
        existing.accountId === 'legacy-readonly'
      )
        return existing

      const now = new Date().toISOString()
      const record: WorkspaceRecord = {
        id,
        accountId: 'legacy-readonly',
        platformUid: '',
        displayName: '历史数据（只读）',
        school: null,
        filePath: destination,
        createdAt: existing?.createdAt ?? now,
        lastUsedAt: now,
        status: 'readonly',
        migrationSource: legacyPath
      }
      registry.workspaces = registry.workspaces.filter((item) => item.id !== id)
      registry.workspaces.push(record)
      this.writeRegistry(registry)
      return record
    })
  }

  private ensureHistoricalCopy(legacyPath: string, destination: string): void {
    const replaceBroken = existsSync(destination)
    if (replaceBroken) {
      try {
        verifySqliteDatabase(destination)
        return
      } catch (error) {
        if (!(error instanceof InvalidWorkspaceDatabaseError)) throw error
      }
      verifySqliteDatabase(legacyPath)
    }

    const temporary = `${destination}.${randomUUID()}.tmp`
    try {
      backupSqliteDatabase(legacyPath, temporary)
      verifySqliteDatabase(temporary)
      // Only remove a proven-broken copy, and only after its replacement has
      // been verified. Other current managers cannot publish while we hold the lock.
      if (replaceBroken) rmSync(destination)
      publishMigrationFile(temporary, destination)
    } finally {
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        rmSync(temporary + suffix, { force: true })
      }
    }
  }

  /**
   * Local workspace for a fresh install. It must never reuse a pre-existing
   * legacy database path: a database with unknown ownership is handled as a
   * read-only historical copy elsewhere.
   */
  ensureLocalWorkspace(): WorkspaceRecord {
    return this.withRegistryLock(() => {
      const id = 'local-default'
      const registry = this.readRegistry()
      const localPath = join(this.workspacesDir, 'local.sqlite')
      assertWorkspacePath(this.dataDir, localPath)
      const now = new Date().toISOString()
      let workspace = registry.workspaces.find((item) => item.id === id)
      if (!workspace) {
        workspace = {
          id,
          accountId: 'local',
          platformUid: '',
          displayName: '本机工作区',
          school: null,
          filePath: localPath,
          createdAt: now,
          lastUsedAt: now,
          status: 'active',
          migrationSource: null,
          migrationPending: false
        }
        registry.workspaces.push(workspace)
      } else if (workspace.filePath !== localPath) {
        workspace.filePath = localPath
        workspace.migrationSource = null
        workspace.status = 'active'
      }
      workspace.lastUsedAt = now
      registry.activeWorkspaceId = id
      this.writeRegistry(registry)
      return workspace
    })
  }

  /** Record the target of a controlled account switch before the app restarts. */
  beginAccountSwitch(account: WorkspaceAccount): WorkspaceRecord {
    return this.withRegistryLock(() => {
      const registry = this.readRegistry()
      const workspace = this.ensureAccountWorkspace(registry, account)
      registry.pendingSwitch = {
        accountId: workspace.accountId,
        workspaceId: workspace.id,
        platformUid: workspace.platformUid,
        requestedAt: new Date().toISOString(),
        switchId: randomUUID()
      }
      this.writeRegistry(registry)
      return workspace
    })
  }

  getPendingSwitch(): PendingAccountSwitch | null {
    return this.readRegistry().pendingSwitch
  }

  clearPendingSwitch(observed = this.getPendingSwitch()): void {
    if (!observed) return
    this.withRegistryLock(() => {
      const registry = this.readRegistry()
      const pending = registry.pendingSwitch
      if (
        !pending ||
        pending.accountId !== observed.accountId ||
        pending.workspaceId !== observed.workspaceId ||
        pending.platformUid !== observed.platformUid ||
        pending.requestedAt !== observed.requestedAt ||
        pending.switchId !== observed.switchId
      )
        return

      registry.pendingSwitch = null
      this.writeRegistry(registry)
    })
  }

  /** Snapshot the interactive selection and the exact switch (if any) it is opening. */
  resolveInteractiveStartupWorkspace(legacyPath: string): {
    workspace: WorkspaceRecord
    pendingSwitch: PendingAccountSwitch | null
  } {
    const registry = this.readRegistry()
    const pendingSwitch = registry.pendingSwitch
    const workspace = this.resolveStartup(registry, this.verifiedWorkspace(registry), {
      legacyPath
    })
    return { workspace, pendingSwitch }
  }

  /** Select an existing writable workspace without creating anything or updating the registry. */
  resolveHeadlessReminderWorkspace(legacyPath: string): WorkspaceRecord | null {
    const registry = this.readRegistry()
    const verified = this.verifiedWorkspace(registry)
    const active = activeWorkspace(registry)
    const selected =
      registry.pendingSwitch || verified
        ? this.existingAccountWorkspace(registry, verified)
        : active?.id === 'local-default' &&
            active.accountId === 'local' &&
            active.status === 'active' &&
            active.filePath === join(this.workspacesDir, 'local.sqlite') &&
            !existsSync(legacyPath)
          ? active
          : null

    return selected && statSync(selected.filePath, { throwIfNoEntry: false })?.isFile()
      ? selected
      : null
  }

  private verifiedWorkspace(registry: WorkspaceRegistry): WorkspaceAccount | null {
    const workspace = registry.pendingSwitch
      ? pendingWorkspace(registry.workspaces, registry.pendingSwitch)
      : activeWorkspace(registry)
    return workspace ? workspaceAccount(workspace) : null
  }

  private existingAccountWorkspace(
    registry: WorkspaceRegistry,
    account: WorkspaceAccount | null
  ): WorkspaceRecord | null {
    if (!account) return null
    const workspace = registry.pendingSwitch
      ? pendingWorkspace(registry.workspaces, registry.pendingSwitch)
      : registry.workspaces.find((item) => item.platformUid === account.platformUid)
    return workspace?.status === 'active' &&
      workspace.accountId === account.id &&
      workspace.platformUid === account.platformUid
      ? workspace
      : null
  }

  /**
   * Resolve the startup workspace. A verified active account always uses its
   * own workspace; an existing database with unknown ownership is read-only.
   */
  resolveStartupWorkspace(
    activeAccount: WorkspaceAccount | null,
    options: { legacyPath?: string; fallbackWorkspaceId?: string } = {}
  ): WorkspaceRecord {
    return this.resolveStartup(this.readRegistry(), activeAccount, options)
  }

  private resolveStartup(
    registry: WorkspaceRegistry,
    activeAccount: WorkspaceAccount | null,
    options: { legacyPath?: string; fallbackWorkspaceId?: string }
  ): WorkspaceRecord {
    if (options.legacyPath) {
      mkdirSync(this.dataDir, { recursive: true })
      assertWorkspacePath(this.dataDir, options.legacyPath)
    }
    const pending = registry.pendingSwitch
    if (pending) {
      if (
        !activeAccount ||
        activeAccount.id !== pending.accountId ||
        activeAccount.platformUid !== pending.platformUid
      ) {
        throw new Error('待切换账号的身份与当前登录身份不一致，已阻止加载目标数据库')
      }
      const workspace = this.existingAccountWorkspace(registry, activeAccount)
      if (!workspace) {
        throw new Error('待切换账号的工作区校验失败，已阻止加载')
      }
      this.setActive(workspace.id)
      return workspace
    }
    if (activeAccount?.platformUid) {
      if (registry.workspaces.some((item) => item.platformUid === activeAccount.platformUid)) {
        const existing = this.existingAccountWorkspace(registry, activeAccount)
        if (!existing) {
          throw new Error('账号身份与数据库工作区不匹配，已阻止加载可写数据库')
        }
        this.setActive(existing.id)
        return existing
      }
      // Never claim or auto-migrate the legacy database from a last-login UID.
      // Preserve it separately as read-only history and start a fresh account
      // workspace. An explicit migration decision must be made outside startup.
      if (options.legacyPath && existsSync(options.legacyPath)) {
        this.createLegacyReadonlyWorkspace(options.legacyPath)
      }
      const accountWorkspace = this.ensureWorkspaceForAccount(activeAccount)
      this.setActive(accountWorkspace.id)
      return accountWorkspace
    }
    if (options.fallbackWorkspaceId) {
      const fallback = registry.workspaces.find((item) => item.id === options.fallbackWorkspaceId)
      if (fallback && fallback.status === 'active') {
        this.setActive(fallback.id)
        return fallback
      }
    }
    if (options.legacyPath && existsSync(options.legacyPath)) {
      // Any pre-existing database without a verified active account is
      // preserved read-only. It is never used as a writable local workspace.
      const readonly = this.createLegacyReadonlyWorkspace(options.legacyPath)
      this.setActive(readonly.id)
      return readonly
    }
    return this.ensureLocalWorkspace()
  }
}

/** Read the last verified session UID from legacy app_meta. */
export function readLegacySessionUid(legacyPath: string): string | null {
  if (!existsSync(legacyPath)) return null
  const db = new DatabaseSync(legacyPath, { readOnly: true })
  try {
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = 'chaoxing_session_status'")
      .get() as { value?: string } | undefined
    if (!row?.value) return null
    const parsed = JSON.parse(row.value) as { studentId?: unknown }
    return typeof parsed.studentId === 'string' && /^\d{1,20}$/.test(parsed.studentId)
      ? parsed.studentId
      : null
  } catch {
    return null
  } finally {
    db.close()
  }
}

/** Copy a database file for tests without touching the source. */
export function copySqliteForTest(sourcePath: string, destinationPath: string): void {
  mkdirSync(dirname(destinationPath), { recursive: true })
  copyFileSync(sourcePath, destinationPath)
}
