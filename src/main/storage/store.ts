import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { DEFAULT_SETTINGS } from '@shared/constants'
import type {
  AppNotice,
  AppSettings,
  BootstrapData,
  Chapter,
  Course,
  CourseLearningProgress,
  CourseScoreOverviewDto,
  DataSource,
  Exam,
  HomeworkDraftSummary,
  HomeworkSubmissionDraft,
  HomeworkSubmissionDraftUpsertInput,
  JwxtCourseLink,
  JwxtSnapshot,
  JwxtStatus,
  Material,
  MaterialLocalFile,
  OfficialEntry,
  OfficialEntryInput,
  PortalDownload,
  StudyNote,
  StudyNoteUpsertInput,
  StudyPoint,
  Task,
  TaskChange,
  TaskUpsertInput
} from '@shared/types'
import { assertWorkspacePath } from './workspace-path'
import { CURRENT_SCHEMA_VERSION, LEGACY_DATA_MIGRATION_VERSION, migrateSchema } from './migrations'
import * as demoSeed from './demo-seed'
import * as coursesDomain from './domain/courses'
import * as scoreOverviewsDomain from './domain/score-overviews'
import * as tasksDomain from './domain/tasks'
import * as backupDomain from './domain/backup'
import * as deliveriesDomain from './domain/deliveries'
import * as materialsDomain from './domain/materials-downloads'
import * as notesDomain from './domain/notes-notices-exams'
import * as homeworkDraftsDomain from './domain/homework-drafts'
import * as settingsDomain from './domain/settings'
import * as textDomain from './domain/material-text'
import * as metaDomain from './domain/meta'
import * as unipusDomain from './domain/unipus'
import * as jwxtDomain from './domain/jwxt'
import * as ext from './domain/external-connectors'
import { applyJwxtMerge } from '../integrations/jwxt/merge'
import type { NotificationDeliveryFailure } from './mappers'
import type { ImportedTaskUpsertResult } from './domain/tasks'
import { hasTable, type TransactionRunner } from './domain/common'

export type { ImportedTaskUpsertResult } from './domain/tasks'
export type { JwxtModulePayload } from './domain/jwxt'
export type { NotificationDeliveryFailure } from './mappers'

export interface StudyNextStoreOptions {
  dataDir?: string
  readOnly?: boolean
  mustExist?: boolean
  workspaceId?: string
  accountId?: string
}

// Use only inside this.tx(), which already rolls back the entire JWXT write.
const useExistingJwxtTransaction: TransactionRunner = (work) => work()

export const JWXT_SCHEDULE_CALIBRATION_VERSION = '2'
const JWXT_SCHEDULE_CALIBRATION_META_KEY = 'jwxt_schedule_calibration_v'

/**
 * Public storage facade. Schema, migrations, mappers, demo seeding and the
 * domain DAOs live in sibling modules; this class only wires them together so
 * callers keep a single, stable entry point.
 */
export class StudyNextStore {
  readonly db: DatabaseSync
  readonly readOnly: boolean
  readonly workspaceId: string | null
  readonly accountId: string | null
  /** 本工作区已授权的本地作业附件（fileId -> 绝对路径），永不接受渲染进程伪造路径。 */
  private readonly homeworkFileRegistry =
    homeworkDraftsDomain.createHomeworkFileAuthorizationRegistry()
  private readonly dataDir: string | undefined
  private transactionDepth = 0
  private readonly tx: TransactionRunner = (work) => this.runInTransaction(work)

  constructor(
    readonly filePath: string,
    options: StudyNextStoreOptions = {}
  ) {
    this.readOnly = options.readOnly === true
    this.workspaceId = options.workspaceId ?? null
    this.accountId = options.accountId ?? null
    this.dataDir = options.dataDir
    this.assertContainedPath()
    const mustExist = options.mustExist === true
    if (filePath !== ':memory:' && !this.readOnly && !mustExist) {
      mkdirSync(dirname(filePath), { recursive: true })
    }
    const databasePath = mustExist && !this.readOnly ? pathToFileURL(filePath) : filePath
    // SQLite must not create a workspace if it disappears after headless resolution.
    if (databasePath instanceof URL) databasePath.searchParams.set('mode', 'rw')
    this.db = new DatabaseSync(databasePath, { readOnly: this.readOnly })
    try {
      this.configureConnection()
      if (this.readOnly) return
      this.readWritableSchemaVersion()
      if (filePath !== ':memory:') {
        this.enableWal()
      }
      this.runInTransaction(() => {
        const version = this.readWritableSchemaVersion()
        // Even a versioned workspace may be missing tables or columns (e.g. an
        // older build rewrote it). Check and repair schema without rerunning data fixes.
        migrateSchema(this.db, version < LEGACY_DATA_MIGRATION_VERSION)
        if (version < CURRENT_SCHEMA_VERSION) {
          this.db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`)
        }
        demoSeed.seedDefaults(this.db, this.tx)
        if (
          metaDomain.getMeta(this.db, JWXT_SCHEDULE_CALIBRATION_META_KEY) !==
          JWXT_SCHEDULE_CALIBRATION_VERSION
        ) {
          if (
            hasTable(this.db, 'jwxt_courses') &&
            this.db.prepare('SELECT 1 FROM jwxt_courses LIMIT 1').get()
          ) {
            applyJwxtMerge(
              this.db,
              new Date().toISOString(),
              { schedule: true },
              useExistingJwxtTransaction
            )
          }
          metaDomain.setMeta(
            this.db,
            JWXT_SCHEDULE_CALIBRATION_META_KEY,
            JWXT_SCHEDULE_CALIBRATION_VERSION
          )
        }
      })
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  reopen(): void {
    if (this.db.isOpen) return
    this.assertContainedPath()
    this.db.open()
    try {
      this.configureConnection()
      if (!this.readOnly) this.readWritableSchemaVersion()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private readWritableSchemaVersion(): number {
    const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `数据库 schema 版本 ${version} 高于当前客户端支持的版本 ${CURRENT_SCHEMA_VERSION}，已拒绝写入以防损坏数据`
      )
    }
    return version
  }

  /** For scheduler operations that can retry later rather than block the main process. */
  withoutBusyWait<T>(work: () => T): T {
    const timeout = Number(this.db.prepare('PRAGMA busy_timeout').get()?.timeout)
    this.db.exec('PRAGMA busy_timeout = 0')
    try {
      return work()
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${timeout}`)
    }
  }

  private assertContainedPath(): void {
    if (this.dataDir !== undefined && this.filePath !== ':memory:') {
      assertWorkspacePath(this.dataDir, this.filePath)
    }
  }

  private enableWal(): void {
    const deadline = performance.now() + 5000
    while (true) {
      try {
        this.db.exec('PRAGMA journal_mode = WAL;')
        return
      } catch (error) {
        if (
          !(error instanceof Error && 'errcode' in error && error.errcode === 5) ||
          performance.now() >= deadline
        )
          throw error
        // Switching a rollback-journal database to WAL may return SQLITE_BUSY
        // immediately, without invoking SQLite's configured busy handler.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
      }
    }
  }

  private configureConnection(): void {
    this.db.exec(
      'PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;'
    )
    if (this.readOnly) this.db.exec('PRAGMA query_only = ON;')
  }

  hasDemoData(): boolean {
    return demoSeed.hasDemoData(this.db)
  }

  clearDemoData(): { courses: number; tasks: number } {
    return demoSeed.clearDemoData(this.db, this.tx)
  }

  resetDemoData(): void {
    demoSeed.resetDemoData(this.db, this.tx)
  }

  getLastSeedAt(): string | null {
    return metaDomain.getMeta(this.db, 'last_seed_at')
  }

  /** Storage-backed slice of bootstrap; session and reminder state come from IPC services. */
  getBootstrap(
    settings = this.getSettings()
  ): Omit<BootstrapData, 'syncStatus' | 'chaoxing' | 'unipus' | 'appInfo' | 'reminderRuntime'> {
    return {
      courses: this.listCourses(),
      chapters: this.listChapters(),
      studyPoints: this.listStudyPoints(),
      scoreOverviews: Object.fromEntries(
        this.listCourseScoreOverviews().map(({ courseId, overview }) => [courseId, overview])
      ),
      tasks: this.listTasks(),
      exams: this.listExams(),
      materials: this.listMaterials(),
      studyNotes: this.listStudyNotes(),
      homeworkDraftSummaries: this.listHomeworkDraftSummaries(),
      settings,
      notices: this.listNotices(),
      jwxt: this.getJwxtSnapshot(settings),
      officialEntries: this.listOfficialEntries()
    }
  }

  listCourses(): Course[] {
    return coursesDomain.listCourses(this.db)
  }

  listExams(): Exam[] {
    return notesDomain.listExams(this.db)
  }

  listMaterials(): Material[] {
    return materialsDomain.listMaterials(this.db)
  }

  getMaterial(id: string): Material | null {
    return materialsDomain.getMaterial(this.db, id)
  }

  getMaterialTextCache(materialId: string) {
    return textDomain.getMaterialTextCache(this.db, this.readOnly, materialId)
  }

  getMaterialTextPages(materialId: string, pageStart: number, pageEnd: number) {
    return textDomain.getMaterialTextPages(this.db, this.readOnly, materialId, pageStart, pageEnd)
  }

  upsertMaterialTextCache(input: textDomain.MaterialTextCacheInput) {
    return textDomain.upsertMaterialTextCache(this.db, this.tx, input)
  }

  deleteMaterialTextCache(materialId: string): void {
    textDomain.deleteMaterialTextCache(this.db, materialId)
  }

  listIndexedMaterialIds(): string[] {
    return textDomain.listIndexedMaterialIds(this.db, this.readOnly)
  }

  searchMaterialText(options: textDomain.MaterialTextSearch) {
    return textDomain.searchMaterialText(this.db, this.readOnly, options)
  }

  listStudyNotes(): StudyNote[] {
    return notesDomain.listStudyNotes(this.db, this.readOnly)
  }

  getStudyNote(id: string): StudyNote | null {
    return notesDomain.getStudyNote(this.db, this.readOnly, id)
  }

  createStudyNote(input: StudyNoteUpsertInput, portableId?: string | null): StudyNote {
    return notesDomain.createStudyNote(this.db, input, portableId)
  }

  updateStudyNote(id: string, input: StudyNoteUpsertInput): StudyNote {
    return this.runInTransaction(() => notesDomain.updateStudyNote(this.db, id, input))
  }

  createAgentStudyNote(input: StudyNoteUpsertInput): StudyNote {
    return this.runInTransaction(() => notesDomain.createAgentStudyNote(this.db, input))
  }

  updateAgentStudyNote(id: string, input: notesDomain.StudyNotePatchInput): StudyNote {
    return this.runInTransaction(() => notesDomain.updateAgentStudyNote(this.db, id, input))
  }

  deleteStudyNote(id: string): void {
    notesDomain.deleteStudyNote(this.db, id)
  }

  getHomeworkSubmissionDraft(taskId: string): HomeworkSubmissionDraft | null {
    const draft = homeworkDraftsDomain.getHomeworkSubmissionDraft(this.db, this.readOnly, taskId)
    // 重启后已持久化的草稿附件仍可继续上传：从 SQLite 读回时重新登记授权。
    this.homeworkFileRegistry.rememberDraft(draft)
    return draft
  }

  listHomeworkDraftSummaries(): Record<string, HomeworkDraftSummary> {
    return homeworkDraftsDomain.listHomeworkDraftSummaries(this.db, this.readOnly)
  }

  /**
   * 登记一个用户真实选中的本地附件，返回绝对规范路径。
   * 只应由文件选择器/拖拽或已持久化草稿调用，渲染进程无法直接触发。
   */
  authorizeHomeworkFile(fileId: string, filePath: string): string {
    return this.homeworkFileRegistry.authorize(fileId, filePath)
  }

  resolveAuthorizedHomeworkFilePath(fileId: string): string | null {
    return this.homeworkFileRegistry.resolvePath(fileId)
  }

  /** 返回已授权路径的绝对规范路径；未授权返回 null。 */
  resolveAuthorizedHomeworkPath(filePath: string): string | null {
    return this.homeworkFileRegistry.resolveAuthorizedPath(filePath)
  }

  isAuthorizedHomeworkFilePath(filePath: string): boolean {
    return this.homeworkFileRegistry.hasPath(filePath)
  }

  saveHomeworkSubmissionDraft(
    taskId: string,
    input: HomeworkSubmissionDraftUpsertInput
  ): HomeworkSubmissionDraft {
    return homeworkDraftsDomain.saveHomeworkSubmissionDraft(this.db, taskId, input)
  }

  markHomeworkDraftTimestamps(
    taskId: string,
    patch: { lastProbedAt?: string; lastStagedAt?: string }
  ): void {
    homeworkDraftsDomain.markHomeworkDraftTimestamps(this.db, this.readOnly, taskId, patch)
  }

  clearHomeworkSubmissionDraft(taskId: string): void {
    homeworkDraftsDomain.clearHomeworkSubmissionDraft(this.db, taskId)
  }

  replaceProviderMaterials(
    courseId: string,
    items: materialsDomain.ProviderMaterialInput[],
    source: DataSource = 'chaoxing'
  ): number {
    return materialsDomain.replaceProviderMaterials(this.db, courseId, items, source)
  }

  getCompletedChapterResourceDownload(objectId: string): PortalDownload | null {
    return materialsDomain.getCompletedChapterResourceDownload(this.db, objectId)
  }

  listDownloads(limit = 100, includeProgressing = false): PortalDownload[] {
    return materialsDomain.listDownloads(this.db, limit, includeProgressing)
  }

  upsertDownload(item: PortalDownload): void {
    materialsDomain.upsertDownload(this.db, item)
  }

  deleteFinishedDownloads(ids: string[]): void {
    materialsDomain.deleteFinishedDownloads(this.db, this.tx, ids)
  }

  deleteDownload(id: string): void {
    materialsDomain.deleteDownload(this.db, id)
  }

  listCompletedMaterialDownloads(): PortalDownload[] {
    return materialsDomain.listCompletedMaterialDownloads(this.db)
  }

  listCompletedMaterialDownloadsForMaterial(materialId: string): PortalDownload[] {
    return materialsDomain.listCompletedMaterialDownloadsForMaterial(this.db, materialId)
  }

  getMaterialLocalFile(materialId: string): MaterialLocalFile | null {
    return materialsDomain.getMaterialLocalFile(this.db, materialId)
  }

  listMaterialLocalFiles(): MaterialLocalFile[] {
    return materialsDomain.listMaterialLocalFiles(this.db)
  }

  upsertMaterialLocalFile(record: MaterialLocalFile): void {
    materialsDomain.upsertMaterialLocalFile(this.db, record)
  }

  deleteMaterialLocalFile(materialId: string): void {
    materialsDomain.deleteMaterialLocalFile(this.db, materialId)
  }

  listNotices(limit = 50): AppNotice[] {
    return notesDomain.listNotices(this.db, limit)
  }

  markNoticeRead(id: string): AppNotice[] {
    if (this.readOnly) {
      throw new Error('只读历史工作区不能修改通知状态')
    }
    this.runInTransaction(() => notesDomain.markNoticeRead(this.db, id))
    return this.listNotices()
  }

  markAllNoticesRead(ids?: readonly string[]): AppNotice[] {
    if (this.readOnly) {
      throw new Error('只读历史工作区不能修改通知状态')
    }
    this.runInTransaction(() => notesDomain.markAllNoticesRead(this.db, ids))
    return this.listNotices()
  }

  upsertProviderNotice(
    input: notesDomain.ProviderNoticeInput,
    source: DataSource = 'chaoxing'
  ): { created: boolean } {
    return notesDomain.upsertProviderNotice(this.db, input, source)
  }

  upsertProviderExam(
    input: notesDomain.ProviderExamInput,
    source: DataSource = 'chaoxing'
  ): { exam: Exam; created: boolean } {
    return notesDomain.upsertProviderExam(this.db, input, source)
  }

  getCourse(id: string): Course | null {
    return coursesDomain.getCourse(this.db, id)
  }

  upsertCourseScoreOverview(
    courseId: string,
    overview: CourseScoreOverviewDto,
    source: DataSource = 'chaoxing'
  ): void {
    scoreOverviewsDomain.upsertCourseScoreOverview(this.db, courseId, overview, source)
  }

  getCourseScoreOverview(courseId: string): CourseScoreOverviewDto | null {
    return scoreOverviewsDomain.getCourseScoreOverview(this.db, this.readOnly, courseId)
  }

  listCourseScoreOverviews(): Array<{ courseId: string; overview: CourseScoreOverviewDto }> {
    return scoreOverviewsDomain.listCourseScoreOverviews(this.db, this.readOnly)
  }

  /** 按来源 + 名称查找课程；用于导入任务时限定在 import 记录内匹配。 */
  findCourseByName(name: string, source?: DataSource): Course | null {
    return coursesDomain.findCourseByName(this.db, name, source)
  }

  setCourseFavorite(id: string, favorite: boolean): Course {
    return coursesDomain.setCourseFavorite(this.db, id, favorite)
  }

  /** 快照任务缺少课程引用时的兜底：只复用 import 来源的同名课程，绝不认领平台课程。 */
  createImportedCourse(name: string): Course {
    return coursesDomain.createImportedCourse(this.db, name)
  }

  listChapters(courseId?: string): Chapter[] {
    return coursesDomain.listChapters(this.db, courseId)
  }

  listStudyPoints(): StudyPoint[] {
    return coursesDomain.listStudyPoints(this.db)
  }

  getChapter(id: string): Chapter | null {
    return coursesDomain.getChapter(this.db, id)
  }

  findCourseByExternalId(source: DataSource, externalId: string): Course | null {
    return coursesDomain.findCourseByExternalId(this.db, source, externalId)
  }

  upsertSnapshotCourse(input: coursesDomain.SnapshotCourseInput): {
    course: Course
    created: boolean
  } {
    return coursesDomain.upsertSnapshotCourse(this.db, input)
  }

  upsertProviderCourse(
    input: coursesDomain.ProviderCourseInput,
    source: DataSource = 'chaoxing'
  ): { course: Course; created: boolean } {
    return coursesDomain.upsertProviderCourse(this.db, input, source)
  }

  upsertSnapshotChapter(
    input: coursesDomain.SnapshotChapterInput,
    source: DataSource = 'import'
  ): { chapter: Chapter; created: boolean } {
    return coursesDomain.upsertSnapshotChapter(this.db, input, source)
  }

  upsertSnapshotPoint(
    input: coursesDomain.SnapshotPointInput,
    source: DataSource = 'import'
  ): { point: StudyPoint; created: boolean } {
    return coursesDomain.upsertSnapshotPoint(this.db, input, source)
  }

  upsertUnipusChapter(input: coursesDomain.UnipusChapterInput): Chapter {
    return coursesDomain.upsertUnipusChapter(this.db, input)
  }

  updateUnipusCourseLearningProgress(courseId: string, progress: CourseLearningProgress): void {
    coursesDomain.updateUnipusCourseLearningProgress(this.db, courseId, progress)
  }

  deleteProviderStudyPoints(courseId: string, source: DataSource = 'chaoxing'): number {
    return coursesDomain.deleteProviderStudyPoints(this.db, courseId, source)
  }

  getStudyPoint(id: string): StudyPoint | null {
    return coursesDomain.getStudyPoint(this.db, id)
  }

  setStudyPointCompleted(id: string, completed: boolean): { point: StudyPoint; chapter: Chapter } {
    return coursesDomain.setStudyPointCompleted(this.db, id, completed)
  }

  recalculateChapterProgress(chapterId: string): Chapter {
    return coursesDomain.recalculateChapterProgress(this.db, chapterId)
  }

  listTasks(): Task[] {
    return tasksDomain.listTasks(this.db)
  }

  getTask(id: string): Task | null {
    return tasksDomain.getTask(this.db, id)
  }

  findTaskByExternalId(source: DataSource, externalId: string): Task | null {
    return tasksDomain.findTaskByExternalId(this.db, source, externalId)
  }

  /** Move a legacy snapshot exam without replacing its task ID or reminder history. */
  rekeyImportedSnapshotExam(id: string, externalId: string): void {
    this.db
      .prepare(
        "UPDATE tasks SET external_id = ? WHERE id = ? AND source = 'import' AND kind = 'exam'"
      )
      .run(externalId, id)
  }

  createTask(input: TaskUpsertInput, options: tasksDomain.CreateTaskOptions = {}): Task {
    return tasksDomain.createTask(this.db, this.tx, input, options)
  }

  updateTask(id: string, input: TaskUpsertInput): Task {
    return tasksDomain.updateTask(this.db, this.tx, id, input)
  }

  updateTaskPromptSummary(taskId: string, promptSummary: string): void {
    tasksDomain.updateTaskPromptSummary(this.db, this.readOnly, taskId, promptSummary)
  }

  upsertImportedTask(
    input: TaskUpsertInput,
    options: tasksDomain.UpsertImportedTaskOptions
  ): ImportedTaskUpsertResult {
    return tasksDomain.upsertImportedTask(this.db, this.tx, input, options)
  }

  listTaskHistory(taskId: string): TaskChange[] {
    return tasksDomain.listTaskHistory(this.db, taskId)
  }

  setTaskCompleted(id: string, completed: boolean): Task {
    return tasksDomain.setTaskCompleted(this.db, this.tx, id, completed)
  }

  setTaskArchived(id: string, archived: boolean, nowDate?: Date): Task {
    return tasksDomain.setTaskArchived(this.db, this.tx, id, archived, nowDate)
  }

  setTaskSubmissionClosed(id: string, closed: boolean): Task {
    return tasksDomain.setTaskSubmissionClosed(this.db, this.tx, id, closed)
  }

  deleteTask(id: string): void {
    tasksDomain.deleteTask(this.db, this.tx, id)
  }

  exportPersonalBackup(appVersion: string) {
    return backupDomain.buildPersonalBackup(this.db, appVersion, this.readOnly)
  }

  importPersonalBackup(rawJson: string) {
    return backupDomain.importPersonalBackup(this.db, this.tx, rawJson)
  }

  claimDelivery(input: deliveriesDomain.ClaimDeliveryInput): deliveriesDomain.DeliveryClaim | null {
    return deliveriesDomain.claimDelivery(this.db, this.tx, input)
  }

  confirmDelivery(claim: deliveriesDomain.DeliveryClaim, now: Date): boolean {
    return deliveriesDomain.confirmDelivery(this.db, this.tx, claim, now)
  }

  failDeliveryClaim(claim: deliveriesDomain.DeliveryClaim, error: string, now: Date) {
    return deliveriesDomain.failDeliveryClaim(this.db, this.tx, claim, error, now)
  }

  recordDeliveryFailure(input: deliveriesDomain.RecordDeliveryFailureInput): number {
    return this.tx(() => deliveriesDomain.recordDeliveryFailure(this.db, input))
  }

  getDeliveryFailure(dedupeKey: string): NotificationDeliveryFailure | null {
    return deliveriesDomain.getDeliveryFailure(this.db, dedupeKey)
  }

  listDueDeliveryFailures(nowIso: string, limit = 50): NotificationDeliveryFailure[] {
    return deliveriesDomain.listDueDeliveryFailures(this.db, nowIso, limit)
  }

  listDueDeliveryLeases(now: Date): deliveriesDomain.DeliverySchedule[] {
    return deliveriesDomain.listDueDeliveryLeases(this.db, now)
  }

  nextDeliveryRetryAt(now = new Date()): string | null {
    return deliveriesDomain.nextDeliveryRetryAt(this.db, now)
  }

  latestDeliveryError(): string | null {
    return deliveriesDomain.latestDeliveryError(this.db)
  }

  markDeliveryFailureExhausted(failure: NotificationDeliveryFailure): void {
    deliveriesDomain.markDeliveryFailureExhausted(this.db, failure)
  }

  clearDeliveredFailure(dedupeKey: string): void {
    deliveriesDomain.clearDeliveredFailure(this.db, dedupeKey)
  }

  hasDelivery(taskId: string, ruleId: string, dueAt: string): boolean {
    return deliveriesDomain.hasDelivery(this.db, taskId, ruleId, dueAt)
  }

  getSettings(): AppSettings {
    if (this.readOnly && !hasTable(this.db, 'settings')) return DEFAULT_SETTINGS
    return settingsDomain.getSettings(this.db)
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    return settingsDomain.updateSettings(this.db, this.tx, patch)
  }

  listOfficialEntries(includeDisabled = true): OfficialEntry[] {
    return settingsDomain.listOfficialEntries(this.db, includeDisabled)
  }

  getOfficialEntry(id: string): OfficialEntry | null {
    return settingsDomain.getOfficialEntry(this.db, id)
  }

  createOfficialEntry(input: OfficialEntryInput & { sortOrder?: number }): OfficialEntry {
    return settingsDomain.createOfficialEntry(this.db, input)
  }

  setOfficialEntryEnabled(id: string, enabled: boolean): OfficialEntry {
    return settingsDomain.setOfficialEntryEnabled(this.db, id, enabled)
  }

  deleteOfficialEntry(id: string): void {
    settingsDomain.deleteOfficialEntry(this.db, id)
  }

  getJwxtSnapshot(settings = this.getSettings()): JwxtSnapshot {
    return jwxtDomain.readJwxtSnapshot(this.db, settings)
  }

  getJwxtAcademicSummary() {
    return jwxtDomain.readJwxtAcademicSummary(this.db, this.getSettings())
  }

  saveJwxtStatus(status: JwxtStatus): void {
    if (!this.readOnly) jwxtDomain.saveJwxtStatus(this.db, status)
  }

  persistJwxtSyncAndMerge(
    payload: jwxtDomain.JwxtModulePayload,
    status?: JwxtStatus,
    nowIso = new Date().toISOString()
  ): JwxtSnapshot {
    return this.tx(() => {
      const settings = this.getSettings()
      const previous = status ?? jwxtDomain.readJwxtStatus(this.db, settings)
      const modules = jwxtDomain.persistJwxtModulePayload(
        this.db,
        payload,
        nowIso,
        useExistingJwxtTransaction
      )
      const authoritative = (module: keyof typeof modules): boolean =>
        modules[module]?.state === 'valid' || modules[module]?.state === 'empty'
      applyJwxtMerge(
        this.db,
        nowIso,
        {
          schedule: authoritative('schedule'),
          exams: authoritative('exams'),
          notices: authoritative('notices')
        },
        useExistingJwxtTransaction
      )
      this.saveJwxtStatus({ ...previous, modules: { ...previous.modules, ...modules } })
      return this.getJwxtSnapshot(settings)
    })
  }

  reapplyJwxtScheduleMerge(nowIso = new Date().toISOString()): boolean {
    if (this.readOnly || !hasTable(this.db, 'jwxt_courses')) return false
    if (!this.db.prepare('SELECT 1 FROM jwxt_courses LIMIT 1').get()) return false
    this.tx(() => {
      applyJwxtMerge(this.db, nowIso, { schedule: true }, useExistingJwxtTransaction)
    })
    return true
  }

  setJwxtCourseLink(
    jwxtCourseKey: string,
    targetCourseId: string | null,
    matchMode: JwxtCourseLink['matchMode']
  ): void {
    this.tx(() => {
      const now = new Date().toISOString()
      jwxtDomain.setJwxtCourseLink(
        this.db,
        jwxtCourseKey,
        targetCourseId,
        matchMode,
        now,
        useExistingJwxtTransaction
      )
      applyJwxtMerge(this.db, now, { schedule: true }, useExistingJwxtTransaction)
    })
  }

  clearJwxtData(): void {
    this.tx(() => jwxtDomain.clearJwxtData(this.db, useExistingJwxtTransaction))
  }

  assertUnipusAccount(openId: string): void {
    unipusDomain.assertUnipusAccount(this.db, openId)
  }

  bindUnipusAccount(openId: string): void {
    this.tx(() => unipusDomain.bindUnipusAccount(this.db, openId))
  }

  clearSourceData(source: 'unipus'): void {
    switch (source) {
      case 'unipus':
        this.tx(() => unipusDomain.clearUnipusData(this.db))
        break
    }
  }

  getExternalConnectorState(id: ext.CId) {
    return ext.readState(this.db, id)
  }
  saveExternalConnectorState(id: ext.CId, state: ext.CStateInput) {
    return ext.saveState(this.db, id, state)
  }
  persistExternalConnectorPayload(source: ext.CId, payload: ext.CPayload, now?: string) {
    return ext.persistPayload(this.db, this.tx, source, payload, now ?? new Date().toISOString())
  }
  clearExternalSourceData(source: ext.CId): void {
    this.tx(() => ext.clearData(this.db, source))
  }

  getMeta(key: string): string | null {
    return metaDomain.getMeta(this.db, key)
  }

  setMeta(key: string, value: string): void {
    // A read-only historical workspace may still record transient session
    // metadata in memory, but must never alter the archived database.
    if (this.readOnly) return
    metaDomain.setMeta(this.db, key, value)
  }

  /**
   * Runs work inside one SQLite transaction. Existing DAO methods call this
   * recursively; nested calls use SAVEPOINTs so a higher-level sync commit can
   * atomically include all writes and still roll back the whole batch.
   */
  runInTransaction<T>(work: () => T): T {
    const depth = this.transactionDepth
    const nested = depth > 0
    const savepoint = `studynext_sp_${depth + 1}`
    if (nested) {
      this.db.exec(`SAVEPOINT ${savepoint}`)
    } else {
      this.db.exec('BEGIN IMMEDIATE')
    }
    this.transactionDepth = depth + 1
    try {
      const result = work()
      if (nested) {
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`)
      } else {
        this.db.exec('COMMIT')
      }
      return result
    } catch (error) {
      if (nested) {
        this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`)
        this.db.exec(`RELEASE SAVEPOINT ${savepoint}`)
      } else {
        this.db.exec('ROLLBACK')
      }
      throw error
    } finally {
      this.transactionDepth = depth
    }
  }
}
