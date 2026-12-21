import type {
  JwxtCaptureKind,
  JwxtPagePreview,
  JwxtRedactedSkeletonReport,
  JwxtSkeletonSaveResult,
  JwxtSyncProgress,
  JwxtUntrustedDomain
} from './jwxt-contract'
import type { ExternalConnectorId, ExternalConnectorsApi } from './platform-connector'
import type { ScheduleAdjustment } from './schedule-rules'
import type {
  PersonalBackupExportResult,
  PersonalBackupImportResult,
  PersonalBackupPayload
} from './backup'
import type { AppUpdateCheckResult, AppUpdateState } from './update-check'

export type {
  AppUpdateCheckResult,
  AppUpdateState,
  PersonalBackupExportResult,
  PersonalBackupImportResult,
  PersonalBackupPayload,
  ScheduleAdjustment
}

export interface MaterialPdfBytesResult {
  bytes: Uint8Array
  sizeBytes: number
  sourceUrl: string
}

export type ThemeMode = 'system' | 'light' | 'dark'
export type TaskPriority = 'high' | 'medium' | 'low'
export type TaskKind = 'homework' | 'exam' | 'reading' | 'activity' | 'other'
export type TaskStatus = 'todo' | 'done'
export type TaskCompletionSource = 'local' | 'platform'
export type TaskField =
  | 'title'
  | 'description'
  | 'courseId'
  | 'priority'
  | 'kind'
  | 'status'
  | 'dueAt'
  | 'reminders'
type BuiltInDataSource = 'demo' | 'manual' | 'import' | 'chaoxing' | 'unipus' | 'jwxt'
export type DataSource = BuiltInDataSource | ExternalConnectorId
export type PlatformId = 'chaoxing' | 'unipus'
export type SyncState = 'not_configured' | 'syncing' | 'success' | 'partial' | 'failure'

export type SyncOperationKind =
  | 'manual_sync'
  | 'auto_sync'
  | 'retry_course'
  | 'submit_verify'
  | 'auth_check'

export type SyncOperationState =
  | 'success'
  | 'partial'
  | 'cached'
  | 'not_configured'
  | 'failure'
  | 'cancelled'
  | 'too_late'
  | 'busy'

export type SyncOperationStage = 'auth' | 'pull' | 'persist' | 'done'
export type ChaoxingAuthState = 'unknown' | 'logged_out' | 'authenticated' | 'expired'
export type ChaoxingTransport = 'session_fetch' | 'net_request' | 'none'
/**
 * 平台作业状态。与本地完成状态分离：
 * - not_submitted 未提交
 * - submitted 已提交（等待批阅）
 * - pending_review 待审核
 * - reviewed 已批阅/已评分
 * - done 已完成/已通过
 * - unknown 平台未给出可识别状态
 */
export type PlatformStatusKind =
  | 'not_submitted'
  | 'submitted'
  | 'pending_review'
  | 'reviewed'
  | 'done'
  | 'unknown'

export interface ChaoxingLogoutResult {
  workspaceRestarting: boolean
  status: ChaoxingSessionStatus
}

export interface ChaoxingWebLoginResult {
  status: ChaoxingSessionStatus
  accountBound: boolean
  workspaceRestarting: boolean
  platformUid: string | null
}

export interface ChaoxingAvatarUpdatedEvent {
  uid: string
  generation: number
  requestId: number
  avatarUrl: string
}

export interface ChaoxingSessionStatus {
  authState: ChaoxingAuthState
  connection: 'web_session'
  message: string
  displayName: string | null
  school: string | null
  studentId?: string | null
  avatarUrl?: string | null
  checkedAt: string | null
  lastSyncAt: string | null
  lastCompleteSyncAt?: string | null
  lastAttemptAt: string | null
  lastOutcome?:
    | 'success'
    | 'partial'
    | 'failure'
    | 'not_configured'
    | 'cancelled'
    | 'too_late'
    | null
  lastOutcomeMessage?: string | null
  lastOutcomeDetail?: string | null
  lastOutcomeAt?: string | null
  lastCourseRetryOutcome?: 'success' | 'partial' | 'failure' | 'cancelled' | null
  lastCourseRetryObservedTaskExternalIds?: string[] | null
  lastRunCached?: boolean | null
  lastRunStage?: 'auth' | 'pull' | 'persist' | 'done' | null
  lastOperationId?: string | null
  lastOperationKind?: SyncOperationKind | null
  lastOperationState?: SyncOperationState | null
  lastRunCommitted?: boolean | null
  /** 用户主动清除会话后为 true，直到本人重新登录；后台调度不得自动恢复连接。 */
  userDisconnected?: boolean
  syncedCourses: number
  syncedTasks: number
  syncedChapters: number
  syncedExams: number
  syncedNotices: number
  syncedMaterials: number
  transport: ChaoxingTransport
  httpStatus: number | null
  cookieDomainCount: number
  detail: string | null
  /** 最近一次触发安全验证时捕获的官方验证页或受阻页地址（仅 HTTPS 白名单学习通域名，绝不写入诊断/备份）。 */
  challengeUrl?: string | null
}

export type UnipusAuthState = 'unknown' | 'logged_out' | 'authenticated' | 'expired'

export interface UnipusSessionStatus {
  authState: UnipusAuthState
  connection: 'web_session'
  syncState: SyncState
  message: string
  displayName: string | null
  school: string | null
  accountBound: boolean
  userDisconnected: boolean
  checkedAt: string | null
  lastAttemptAt: string | null
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: 'success' | 'partial' | 'failure' | 'cancelled' | null
  consecutiveFailures: number
  nextRetryAt: string | null
  syncedCourses: number
  syncedTasks: number
  syncedChapters: number
  syncedExams: number
  syncedNotices: number
  syncedMaterials: number
  failedSections: number
  warnings: string[]
}

export interface UnipusWebLoginResult {
  status: UnipusSessionStatus
  accountBound: boolean
}

export interface UnipusLoginDetectedEvent {
  source?: 'view'
  outcome: 'authenticated' | 'error'
  status: UnipusSessionStatus
  accountBound: boolean
  error?: string | null
}

export interface UnipusLogoutResult {
  status: UnipusSessionStatus
  clearedLocalData: boolean
}

export interface UnipusSyncRequest {
  force?: boolean
  reason?: 'manual' | 'auto'
}

export interface UnipusLogoutRequest {
  clearLocalData?: boolean
}

export interface JwxtOpenLoginOptions {
  forceLogin?: boolean | undefined
}

export type JwxtAuthState = 'unknown' | 'logged_out' | 'authenticated' | 'expired'
export type JwxtAdapterKind = 'zfsoft' | 'qzdata' | 'kingosoft' | 'eams' | 'generic'
export type JwxtModuleName =
  | 'schedule'
  | 'grades'
  | 'exams'
  | 'academicProgress'
  | 'notices'
  | 'profile'
export type JwxtModuleState = 'unread' | 'valid' | 'empty' | 'unavailable' | 'error'

export interface JwxtModuleStatus {
  state: JwxtModuleState
  count: number
  updatedAt: string | null
  message: string | null
}

export interface JwxtProfile {
  studentName: string | null
  studentIdMasked: string | null
  college: string | null
  major: string | null
  className: string | null
  gradeYear: string | null
  currentTerm: string | null
  statusLabel: string | null
  updatedAt: string
}

export interface JwxtCourse {
  courseKey: string
  code: string
  name: string
  teacher: string
  semester: string
  className: string | null
  credit: number | null
  courseNature: string | null
  schedule: CourseSession[]
  semesterStart: string | null
  maxWeek: number
  updatedAt: string
}

export interface JwxtCourseLink {
  jwxtCourseKey: string
  targetCourseId: string | null
  matchMode: 'auto' | 'manual' | 'unlinked'
  updatedAt: string
}

export interface JwxtGradeComponent {
  label: string
  score: string
  weight: string | null
}

export interface JwxtGrade {
  id: string
  semester: string
  courseCode: string
  courseName: string
  credit: number | null
  score: string
  numericScore: number | null
  gpa: number | null
  courseNature: string | null
  examNature: string | null
  passed: boolean | null
  retake: boolean
  components: JwxtGradeComponent[]
  teacher: string | null
  updatedAt: string
}

export interface JwxtAcademicProgressItem {
  id: string
  category: string
  requiredCredits: number
  earnedCredits: number
  inProgressCredits: number
  remainingCredits: number
  sortOrder: number
  updatedAt: string
}

export interface JwxtExam {
  id: string
  semester: string
  courseName: string
  title: string
  startAt: string | null
  endAt: string | null
  location: string | null
  campus: string | null
  seatNumber: string | null
  mode: string | null
  updatedAt: string
}

export interface JwxtNotice {
  id: string
  title: string
  body: string
  publishedAt: string
  url: string | null
  updatedAt: string
}

export interface JwxtScheduleAdjustment {
  id: string
  date: string
  kind: 'holiday' | 'swap'
  label: string
  sourceWeekday?: 1 | 2 | 3 | 4 | 5 | 6 | 7
  updatedAt: string
}

export interface JwxtStatus {
  configured: boolean
  baseUrl: string | null
  isHttp: boolean
  adapterKind: JwxtAdapterKind
  authState: JwxtAuthState
  syncState: SyncState
  message: string
  checkedAt: string | null
  lastSyncAt: string | null
  lastCompleteSyncAt: string | null
  lastOutcome: 'success' | 'partial' | 'failure' | 'cancelled' | null
  modules: Record<JwxtModuleName, JwxtModuleStatus>
  warnings: string[]
}

export interface JwxtSnapshot {
  status: JwxtStatus
  profile: JwxtProfile | null
  courses: JwxtCourse[]
  links: JwxtCourseLink[]
  grades: JwxtGrade[]
  academicProgress: JwxtAcademicProgressItem[]
  exams: JwxtExam[]
  notices: JwxtNotice[]
  adjustments: JwxtScheduleAdjustment[]
}

export interface JwxtGpaSummary {
  weightedGpa: number | null
  weightedAverageScore: number | null
  totalCredits: number
  earnedCredits: number
  courseCount: number
  passedCount: number
  failedCount: number
  retakeCount: number
  bySemester: Array<{
    semester: string
    weightedGpa: number | null
    earnedCredits: number
    courseCount: number
  }>
}

export interface CourseSession {
  id: string
  weekday: 1 | 2 | 3 | 4 | 5 | 6 | 7
  startTime: string
  endTime: string
  location: string
  weeks: string
  /** Whether the clock range came from an official bell table or built-in defaults. */
  timeSource?: 'official' | 'default' | undefined
}

export interface CourseLearningProgress {
  finishedPoints: number | null
  totalPoints: number | null
  continueStudyUrl: string | null
  /** Non-secret textbook instance for the primary resource-detail URL. */
  courseInstanceId?: string | null
  /** Resource-detail ID to textbook instance ID, including additional textbooks. */
  courseResourceInstances?: Readonly<Record<string, string>>
  /** Sanitized courseware launch parameters, indexed by course resource. */
  courseResourceCoursewareUrls?: Readonly<Record<string, string>>
}

export interface Course {
  id: string
  externalId: string | null
  name: string
  code: string
  teacher: string
  semester: string
  category: string
  color: string
  favorite: boolean
  clazzId?: string | null
  className?: string | null
  schedule: CourseSession[]
  semesterStart?: string | null
  maxWeek?: number
  credit?: number | null
  courseNature?: string | null
  scheduleSource?: DataSource | null
  learningProgress?: CourseLearningProgress
  source: DataSource
  sourceUrl: string | null
  createdAt: string
  updatedAt: string
}

export type StudyPointKind = 'video' | 'reading' | 'quiz' | 'discussion' | 'assignment' | 'other'

export interface ChapterResource {
  name: string
  size: string | null
  type: string | null
  url: string | null
  objectId: string | null
}

export interface ChapterSection {
  number: string
  title: string
  completed: boolean
  pendingCount: number
  locked: boolean
  kind?: StudyPointKind
  chapterId?: string | null
  sourceUrl?: string | null
  resources: ChapterResource[]
}

export interface ChapterLearningStrategy {
  caption: string | null
  requirement: 'required' | 'elective' | null
  studyEndAt: string | null
  requiredTaskCount?: number | null
  electiveTaskCount?: number | null
}

export interface Chapter {
  id: string
  courseId: string
  externalId: string | null
  title: string
  sortOrder: number
  progress: number
  lastStudiedAt: string | null
  sourceUrl: string | null
  sections: ChapterSection[]
  learningStrategy?: ChapterLearningStrategy
  source: DataSource
  createdAt: string
  updatedAt: string
}

export interface StudyPoint {
  id: string
  chapterId: string
  courseId: string
  externalId: string | null
  title: string
  kind: StudyPointKind
  status: TaskStatus
  durationMinutes: number | null
  sortOrder: number
  source: DataSource
  createdAt: string
  updatedAt: string
}

export interface ReminderRule {
  id: string
  taskId: string
  offsetMinutes: number
  enabled: boolean
  createdAt: string
}

export interface TaskChange {
  id: string
  taskId: string
  changedAt: string
  origin: DataSource | 'system'
  summary: string
  changes: Array<{ field: TaskField; from: string | null; to: string | null }>
}

export interface TaskAttachment {
  name: string
  size: string | null
  objectId: string | null
}

export type HomeworkDraftWriteMode = 'replace' | 'append'

export type HomeworkStageReviewReason =
  | 'multiple_questions'
  | 'existing_content'
  | 'no_subjective_questions'

export interface HomeworkDraftLocalFile {
  id: string
  filePath: string
  name: string
  sizeBytes: number
  exists?: boolean | undefined
}

export interface HomeworkDraftQuestionAnswer {
  questionKey: string
  questionIndex: number
  contentMarkdown: string
  writeMode: HomeworkDraftWriteMode
  files: HomeworkDraftLocalFile[]
}

export interface HomeworkSubmissionDraft {
  taskId: string
  answers: HomeworkDraftQuestionAnswer[]
  autoSaveCloudDraft: boolean
  sourceNoteId: string | null
  lastProbedAt: string | null
  lastStagedAt: string | null
  updatedAt: string
}

export interface HomeworkSubmissionDraftUpsertInput {
  answers: HomeworkDraftQuestionAnswer[]
  autoSaveCloudDraft: boolean
  sourceNoteId?: string | null
}

export interface HomeworkProbedAttachment {
  name: string
  size: string | null
  objectId: string | null
}

export interface HomeworkProbedQuestion {
  questionKey: string
  questionIndex: number
  typeLabel: string
  promptText: string
  promptHtml: string
  existingContentHtml: string
  existingContentText: string
  hasExistingContent: boolean
  existingAttachments: HomeworkProbedAttachment[]
  hasFileUploader: boolean
  fileInputIndex: number | null
}

export interface HomeworkPageProbeResult {
  taskId: string
  pageUrl: string
  pageTitle: string
  questions: HomeworkProbedQuestion[]
  objectiveQuestionCount: number
  canSaveCloudDraft: boolean
  canSubmit: boolean
  probeFingerprint: string
  needsLogin?: boolean | undefined
  /** 平台页面已确认为截止后的只读查看页且不可作答（如 /work/view）。 */
  submissionClosed?: boolean | undefined
  probedAt: string
  warnings: string[]
}

export interface HomeworkStageRequest {
  taskId: string
  confirmedReview?: boolean
  reviewedFingerprint?: string | undefined
  autoSaveCloudDraft: boolean
  answers: Array<{
    questionKey: string
    contentMarkdown: string
    writeMode: HomeworkDraftWriteMode
    fileIds?: string[] | undefined
    filePaths?: string[] | undefined
  }>
}

export interface HomeworkStageProgressEvent {
  taskId: string
  phase:
    | 'opening'
    | 'probing'
    | 'filling'
    | 'uploading'
    | 'saving_draft'
    | 'revealing'
    | 'done'
    | 'error'
  message: string
  currentFile?: string | null
  fileIndex?: number
  fileTotal?: number
}

export interface HomeworkStageResult {
  status: 'staged' | 'partial' | 'needs_review' | 'needs_login' | 'failed'
  message: string
  probe: HomeworkPageProbeResult | null
  reviewReasons?: HomeworkStageReviewReason[]
  filledQuestionCount: number
  uploadedFiles: Array<{ name: string; filePath: string; questionKey: string }>
  failedFiles: Array<{ name: string; filePath: string; reason: string }>
  cloudDraftSaved: boolean
  cloudDraftMessage: string | null
  warnings: string[]
}

export interface Task {
  id: string
  title: string
  description: string
  courseId: string | null
  priority: TaskPriority
  kind: TaskKind
  status: TaskStatus
  dueAt: string
  completedAt: string | null
  completionSource: TaskCompletionSource | null
  source: DataSource
  externalId: string | null
  sourceUpdatedAt: string | null
  sourceUrl: string | null
  platformStatus: string | null
  platformStatusKind: PlatformStatusKind
  /** 平台明确返回“已截止不可作答 / 只读查看页”（不改变平台未提交原貌，不伪造已完成）。 */
  submissionClosed?: boolean | undefined
  /** 用户主动将已逾期无法作答的任务归档移出待交清单的时间（ISO）；随时可恢复。 */
  archivedAt?: string | null | undefined
  submittedAt: string | null
  score: string | null
  fullScore: string | null
  teacherFeedback: string | null
  promptSummary?: string | null | undefined
  attachments: TaskAttachment[]
  manualFields: TaskField[]
  fieldSources: Partial<Record<TaskField, DataSource>>
  createdAt: string
  updatedAt: string
  reminders: ReminderRule[]
}

export interface TaskUpsertInput {
  title: string
  description: string
  courseId: string | null
  priority: TaskPriority
  kind: TaskKind
  dueAt: string
  reminderOffsets: number[]
  status?: TaskStatus
  sourceUrl?: string | null
}

export interface AppSettings {
  theme: ThemeMode
  closeToTray: boolean
  launchAtLogin: boolean
  autoCheckUpdates: boolean
  notificationsEnabled: boolean
  defaultReminderOffsets: number[]
  calendarWeekStartsOn: 0 | 1
  catchUpMissedReminders: boolean
  trustedSsoDomains: string[]
  /** 空字符串表示使用系统下载目录下的 StudyNext 文件夹。 */
  downloadDirectory: string
  /** 自动刷新间隔（分钟）；0 表示关闭。 */
  autoRefreshMinutes: number
  unipusAutoSyncEnabled: boolean
  jwxtBaseUrl?: string
  jwxtLoginEntryUrl?: string
  jwxtTrustedDomains?: string[]
  /** Explicit opt-in to agent access to academic data. */
  jwxtAllowAgentAcademicRead?: boolean
  jwxtHideGrades?: boolean
  jwxtAdapterOverride?: JwxtAdapterKind | null
  agentNoteWriteEnabled: boolean
  /** 界面缩放比例（0.75–1.35，默认 1）。 */
  uiZoom: number
  /** 节假日停课或调休补课规则。 */
  scheduleAdjustments?: ScheduleAdjustment[]
}

export interface AppNotice {
  id: string
  title: string
  body: string
  category: 'course' | 'system' | 'notice'
  publishedAt: string
  isDemo: boolean
  source?: DataSource
  sender?: string | null
  courseName?: string | null
  read?: boolean | null
  url?: string | null
}

export interface Exam {
  id: string
  externalId: string
  title: string
  courseName: string | null
  startAt: string | null
  endAt: string | null
  durationMinutes: number | null
  examStatus: string
  answerStatus: string
  score: string | null
  mode: string | null
  sourceUrl: string | null
  listUrl?: string | null
  location?: string | null
  seatNumber?: string | null
  campus?: string | null
  source: DataSource
  updatedAt: string
}

/**
 * 同步过程中某个数据切片已经落库的信号。渲染进程收到后可以静默刷新界面，
 * 不必等整轮同步结束（“边读边落库、边落库边刷新界面”）。
 */
export interface SyncDataUpdatedEvent {
  opId?: string
  phase: 'courses' | 'schedule' | 'exams' | 'notices' | 'tasks' | 'chapters' | 'materials'
}

export interface SyncProgressEvent {
  opId?: string
  phase:
    | 'start'
    | 'courses'
    | 'homework'
    | 'schedule'
    | 'exams'
    | 'chapters'
    | 'notices'
    | 'materials'
    | 'done'
    | 'failed'
  message: string
  current: number
  total: number
}

export interface Material {
  id: string
  courseId: string
  externalId: string
  name: string
  kind: 'folder' | 'file' | 'link'
  fileType: string | null
  size: string | null
  url: string | null
  sourceUrl: string | null
  folderPath?: string | null
  parentExternalId?: string | null
  folderDataId?: string | null
  objectId?: string | null
  source: DataSource
  updatedAt: string
}

export type BatchMaterialDownloadSkipReason =
  | 'folder'
  | 'external_link'
  | 'already_local'
  | 'in_progress'
  | 'duplicate'
  | 'out_of_scope'

export interface BatchMaterialDownloadRequest {
  courseId?: string | null
  folderPath?: string | null
  materialIds?: string[]
  includeSubfolders?: boolean
}

export interface BatchMaterialDownloadResult {
  started: Array<{ materialId: string; downloadId: string; filename: string }>
  skipped: Array<{ materialId: string; name: string; reason: BatchMaterialDownloadSkipReason }>
  failed: Array<{ materialId: string; name: string; error: string }>
}

export interface DiagnosticExportResult {
  saved: boolean
  filePath: string | null
  bytes: number
}

export interface ScheduleIcsExportOptions {
  courseId?: string | null
  semester?: string | null
  reminderMinutes?: number | null
}

export interface ScheduleIcsExportResult {
  saved: boolean
  filePath: string | null
  eventCount: number
  courseCount: number
  skippedCourses: string[]
}

export type CourseActivityKind =
  | 'ordinary'
  | 'photo'
  | 'qr'
  | 'gesture'
  | 'position'
  | 'code'
  | 'other'
  | 'unknown'

export type CourseActivityStatus = 'scheduled' | 'active' | 'ended' | 'unknown'
export type CourseActivityParticipation = 'completed' | 'not_completed' | 'unknown'
export type CourseActivityRequirement = 'photo' | 'location' | 'face' | 'qr' | 'code' | 'unknown'
export type CourseActivityScanStatus = 'ok' | 'partial' | 'unavailable'

export interface CourseActivityDto {
  id: string
  externalId: string
  courseKey: string
  courseId: string
  clazzId: string
  courseName: string | null
  activeId: string
  title: string
  kind: CourseActivityKind
  status: CourseActivityStatus
  participation: CourseActivityParticipation
  participationLabel: string | null
  requirements: CourseActivityRequirement[]
  startAt: string | null
  endAt: string | null
  completedAt: string | null
  sourceUrl: string
  source: 'chaoxing'
  platformType: number | null
  platformOtherId: number | null
  firstSeenAt: string
  lastSeenAt: string
  updatedAt: string
}

export interface CourseActivityScanDto {
  courseKey: string
  courseName: string | null
  status: CourseActivityScanStatus
  checkedAt: string
  message: string | null
  activityCount: number
}

export interface CourseActivityHealthDto {
  totalScannedCourses: number
  okCourses: number
  partialCourses: number
  unavailableCourses: number
  hasIncompleteScans: boolean
  latestCheckedAt: string | null
  incompleteCourseKeys: string[]
  warnings: string[]
}

export interface CourseActivitiesSnapshot {
  activities: CourseActivityDto[]
  scans: CourseActivityScanDto[]
  health: CourseActivityHealthDto
  ignoredCourseKeys: string[]
  checkedAt: string | null
}

export interface CourseScoreWeightDto {
  key: string
  label: string
  weightPercent: number | null
  earnedScore: number | null
  fullScore: number | null
  originScore?: number | null
  progressPercent?: number | null
  detail: string | null
}

export interface CourseStudySummaryDto {
  attendanceCount: number | null
  absenceCount: number | null
  totalSignCount: number | null
  attendanceRate: number | null
  homeworkDone: number | null
  homeworkTotal: number | null
  homeworkAvgScore: number | null
  jobDone: number | null
  jobTotal: number | null
  jobRank: number | null
  studentCount: number | null
}

export interface CourseScoreOverviewDto {
  courseKey: string
  availability: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
  weights: CourseScoreWeightDto[]
  scoreHidden?: boolean | undefined
  studySummary?: CourseStudySummaryDto | null
  warnings: string[]
}

export interface AnanasPdfPreviewDto {
  objectId: string
  filename: string | null
  status: 'success' | 'converting' | 'failed' | 'unknown'
  pdfUrl: string | null
  downloadUrl: string | null
  pageCount: number | null
  sizeBytes: number | null
}

export type StudyNoteKind = 'lecture' | 'review' | 'draft' | 'mistake'
export type StudyNoteReviewState = 'none' | 'to_review' | 'mastered'

export interface StudyNote {
  id: string
  revision?: number
  portableId?: string | null
  courseId: string | null
  chapterId: string | null
  taskId: string | null
  examId: string | null
  materialId: string | null
  title: string
  content: string
  kind: StudyNoteKind
  tags: string[]
  pinned: boolean
  reviewState: StudyNoteReviewState
  source: 'demo' | 'manual'
  agentManaged: boolean
  createdAt: string
  updatedAt: string
}

export interface StudyNoteUpsertInput {
  courseId: string | null
  chapterId?: string | null
  taskId?: string | null
  examId?: string | null
  materialId?: string | null
  title: string
  content: string
  kind: StudyNoteKind
  tags: string[]
  pinned?: boolean
  reviewState?: StudyNoteReviewState
  expectedRevision?: number | undefined
}

export interface StudyNoteExportResult {
  saved: boolean
  filePath: string | null
}

export interface SnapshotInfo {
  importedAt: string
  fileName: string
  courses: number
  chapters: number
  points: number
  tasks: number
}

export interface SyncStatus {
  state: SyncState
  message: string
  source: DataSource | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  detail: string | null
  snapshot: SnapshotInfo | null
  cached?: boolean
  operationId?: string | null
  operationKind?: SyncOperationKind | null
  operationState?: SyncOperationState | null
  stage?: SyncOperationStage | null
  committed?: boolean | null
}

/**
 * Structured result returned by every sync operation entry point. The legacy
 * status fields remain available for compatibility, but renderers must use this
 * operation envelope for ownership, progress and final-state decisions.
 */
export interface SyncOperationResult {
  operationId: string
  kind: SyncOperationKind
  state: SyncOperationState
  stage: SyncOperationStage
  committed: boolean
  cached: boolean
  message: string
  detail: string | null
  startedAt: string
  finishedAt: string | null
  status: SyncStatus | null
  session: ChaoxingSessionStatus | null
}

export interface OfficialEntry {
  id: string
  label: string
  description: string
  url: string
  kind: 'home' | 'course' | 'task' | 'exam' | 'notice' | 'calendar' | 'custom'
  enabled: boolean
  sortOrder: number
  isBuiltin: boolean
}

export interface OfficialEntryInput {
  label: string
  description: string
  url: string
  kind: OfficialEntry['kind']
}

export interface AppInfo {
  version: string
  platform: string
  dataPath: string
  isPackaged: boolean
  workspace: {
    id: string
    mode: 'account' | 'local' | 'readonly'
    accountId: string | null
  }
}

export interface SystemReminderStatus {
  supported: boolean
  taskName: string | null
  registered: boolean
  engine?: 'go-companion' | 'electron'
  executablePath: string | null
  nextRunAt: string | null
  lastCheckAt: string | null
  lastDeliveryAt: string | null
  lastDeliveryError: string | null
  lastScheduleError: string | null
  lastError: string | null
  needsReregister: boolean
}

export interface HomeworkDraftSummary {
  taskId: string
  hasText: boolean
  textLength: number
  fileCount: number
  updatedAt: string
  lastStagedAt: string | null
}

export interface BootstrapData {
  courses: Course[]
  chapters: Chapter[]
  studyPoints: StudyPoint[]
  scoreOverviews: Record<string, CourseScoreOverviewDto>
  tasks: Task[]
  exams: Exam[]
  materials: Material[]
  studyNotes: StudyNote[]
  homeworkDraftSummaries?: Record<string, HomeworkDraftSummary>
  settings: AppSettings
  notices: AppNotice[]
  syncStatus: SyncStatus
  chaoxing: ChaoxingSessionStatus
  unipus: UnipusSessionStatus
  jwxt?: JwxtSnapshot
  officialEntries: OfficialEntry[]
  appInfo: AppInfo
  reminderRuntime: {
    mode: 'process_running' | 'system_task'
    note: string
    systemNotificationsSupported: boolean
    startupCatchUpCount: number
    nextReminderAt: string | null
    system: SystemReminderStatus
  }
}

export interface ImportResult {
  state: 'success' | 'partial' | 'failure'
  importedCourses: number
  importedTasks: number
  skipped: number
  warnings: string[]
  message: string
}

export interface SnapshotImportResult {
  state: 'success' | 'partial' | 'failure'
  importedCourses: number
  updatedCourses: number
  importedChapters: number
  importedPoints: number
  importedTasks: number
  updatedTasks: number
  deadlineChanges: number
  conflicts: number
  skipped: number
  warnings: string[]
  message: string
  snapshot: SnapshotInfo | null
}

export interface ToggleStudyPointResult {
  point: StudyPoint
  chapter: Chapter
}

export interface ReminderFiredEvent {
  taskId: string
  taskTitle: string
  courseName?: string | null
  dueAt: string
  offsetMinutes: number
  firedAt: string
}

export type PortalLoadState = 'idle' | 'loading' | 'ready' | 'blocked' | 'error'
export type PortalLoginState = 'unknown' | 'logged_out' | 'logged_in'

export interface PortalNavigationEvent {
  id: string
  at: string
  action: 'navigate' | 'redirect' | 'blocked' | 'open'
  url: string
  displayUrl: string
  allowed: boolean
  reason: string | null
}

export interface PortalState {
  entryId: string | null
  url: string
  displayUrl: string
  title: string
  state: PortalLoadState
  canGoBack: boolean
  canGoForward: boolean
  loggedIn: boolean | null
  loginState: PortalLoginState
  navigationLog: PortalNavigationEvent[]
  error: string | null
}

export interface PortalDownload {
  id: string
  filename: string
  url: string
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  receivedBytes: number
  totalBytes: number
  startedAt: string
  completedAt: string | null
  savePath?: string
  materialId?: string | null
  attachmentTaskId?: string | null
  attachmentObjectId?: string | null
  attachmentFileName?: string | null
  attachmentIndex?: number | null
  failureReason?: string | null
}

export interface MaterialLocalFile {
  materialId: string
  courseId: string
  downloadId: string | null
  filename: string
  savePath: string
  fileSize: number
  downloadedAt: string
}

export type BatchRetrySkipReason =
  | 'already_local'
  | 'in_progress'
  | 'duplicate_source'
  | 'out_of_scope'
  | 'already_recovered'

export interface BatchRetryResult {
  startedDownloadIds: string[]
  startedMaterialIds: string[]
  startedItems: Array<{
    downloadId: string
    materialId: string | null
    filename: string
  }>
  skipped: Array<{ id: string; reason: BatchRetrySkipReason }>
  failed: Array<{ id: string; filename: string; materialId: string | null; error: string }>
}

export interface PortalSubmitEvent {
  url: string
  platformCourseId: string | null
  platformClazzId?: string | null
  platformWorkId?: string | null
  detectedAt: string
}

export interface PortalUploadEvent {
  state: 'started' | 'completed' | 'failed'
  url: string
  statusCode: number | null
  message: string
  detectedAt: string
}

export interface PortalSecurityState {
  sandbox: boolean
  contextIsolation: boolean
  nodeIntegration: boolean
  hasPreload: boolean
  partition: string
}

export interface PortalOpenRequest {
  entryId: string
}

export interface WindowStateEvent {
  maximized: boolean
}

export type NavigateTarget =
  | 'dashboard'
  | 'study'
  | 'courses'
  | 'tasks'
  | 'exams'
  | 'materials'
  | 'records'
  | 'notices'
  | 'calendar'
  | 'settings'

export interface StudyNextApi {
  bootstrap: () => Promise<BootstrapData>
  tasks: {
    create: (input: TaskUpsertInput) => Promise<Task>
    update: (id: string, input: TaskUpsertInput) => Promise<Task>
    remove: (id: string) => Promise<void>
    setCompleted: (id: string, completed: boolean) => Promise<Task>
    setArchived: (id: string, archived: boolean) => Promise<Task>
    refreshDetail: (id: string) => Promise<Task>
    history: (id: string) => Promise<TaskChange[]>
    downloadAttachment: (taskId: string, attachmentIndex: number) => Promise<void>
  }
  courses: {
    setFavorite: (id: string, favorite: boolean) => Promise<Course>
  }
  materials: {
    download: (id: string) => Promise<PortalDownload>
    downloadBatch: (request: BatchMaterialDownloadRequest) => Promise<BatchMaterialDownloadResult>
    localFiles: () => Promise<MaterialLocalFile[]>
    openLocal: (materialId: string) => Promise<void>
    revealLocal: (materialId: string) => Promise<void>
    fetchPdfPreview: (pdfUrl: string) => Promise<MaterialPdfBytesResult>
    readLocalPdf: (materialId: string) => Promise<MaterialPdfBytesResult>
    onLocalFilesChanged: (callback: (files: MaterialLocalFile[]) => void) => () => void
  }
  diagnostics: {
    exportBundle: () => Promise<DiagnosticExportResult>
  }
  backup: {
    exportPersonal: () => Promise<PersonalBackupExportResult>
    importPersonal: () => Promise<PersonalBackupImportResult>
  }
  study: {
    setPointCompleted: (id: string, completed: boolean) => Promise<ToggleStudyPointResult>
  }
  notes: {
    onUpdated: (callback: () => void) => () => void
    list: () => Promise<StudyNote[]>
    create: (input: StudyNoteUpsertInput) => Promise<StudyNote>
    update: (id: string, input: StudyNoteUpsertInput) => Promise<StudyNote>
    remove: (id: string) => Promise<void>
    exportMarkdown: (payload: {
      suggestedName: string
      content: string
    }) => Promise<StudyNoteExportResult>
  }
  notices: {
    markRead: (id: string) => Promise<AppNotice[]>
    markAllRead: (ids?: string[]) => Promise<AppNotice[]>
  }
  settings: {
    update: (patch: Partial<AppSettings>) => Promise<AppSettings>
    testNotification: () => Promise<void>
  }
  notifications: {
    systemStatus: () => Promise<SystemReminderStatus>
    repairSystemTask: () => Promise<SystemReminderStatus>
    openSystemSettings: () => Promise<boolean>
  }
  schedule: {
    exportIcs: (options?: ScheduleIcsExportOptions) => Promise<ScheduleIcsExportResult>
  }
  activities: {
    list: (courseKey?: string) => Promise<CourseActivitiesSnapshot>
    refresh: (courseKey?: string) => Promise<CourseActivitiesSnapshot>
    setCourseIgnored: (courseKey: string, ignored: boolean) => Promise<CourseActivitiesSnapshot>
  }
  demo: {
    reset: () => Promise<void>
  }
  imports: {
    csvIcs: (payload: { fileName: string; content: string }) => Promise<ImportResult>
    snapshot: (payload: { fileName: string; content: string }) => Promise<SnapshotImportResult>
  }
  sync: {
    status: () => Promise<SyncStatus>
    run: (operationId?: string) => Promise<SyncStatus>
  }
  chaoxing: {
    status: () => Promise<ChaoxingSessionStatus>
    check: (operationId?: string) => Promise<ChaoxingSessionStatus>
    completeWebLogin: () => Promise<ChaoxingWebLoginResult>
    sync: (force?: boolean, operationId?: string) => Promise<ChaoxingSessionStatus>
    retryCourse: (courseId: string, operationId?: string) => Promise<ChaoxingSessionStatus>
    cancel: (operationId?: string) => Promise<ChaoxingSessionStatus>
    onSyncProgress: (callback: (event: SyncProgressEvent) => void) => () => void
    onSyncDataUpdated: (callback: (event: SyncDataUpdatedEvent) => void) => () => void
    onAvatarUpdated: (callback: (event: ChaoxingAvatarUpdatedEvent) => void) => () => void
    logout: () => Promise<ChaoxingLogoutResult>
    courseScoreOverview: (courseId: string) => Promise<CourseScoreOverviewDto>
    pdfPreview: (objectId: string) => Promise<AnanasPdfPreviewDto | null>
  }
  jwxt: {
    snapshot: () => Promise<JwxtSnapshot>
    configure: (
      baseUrl: string,
      loginEntryUrl?: string,
      adapterOverride?: JwxtAdapterKind | null
    ) => Promise<JwxtSnapshot>
    openLogin: (options?: JwxtOpenLoginOptions) => Promise<void>
    closeLogin: () => Promise<void>
    check: () => Promise<JwxtStatus>
    sync: () => Promise<JwxtSnapshot>
    cancel: () => Promise<JwxtStatus>
    capturePage: (kind: JwxtCaptureKind, commit: boolean) => Promise<JwxtPagePreview>
    exportSkeleton: () => Promise<JwxtRedactedSkeletonReport>
    saveSkeletonFile: (format?: 'json' | 'markdown') => Promise<JwxtSkeletonSaveResult>
    trustDomain: (hostname: string) => Promise<{ trustedDomains: string[]; snapshot: JwxtSnapshot }>
    removeTrustedDomain: (
      hostname: string
    ) => Promise<{ trustedDomains: string[]; snapshot: JwxtSnapshot }>
    setCourseLink: (
      jwxtCourseKey: string,
      targetCourseId: string | null,
      matchMode: JwxtCourseLink['matchMode']
    ) => Promise<JwxtSnapshot>
    logout: (options?: { clearLocalData?: boolean }) => Promise<JwxtSnapshot>
    onSyncProgress: (callback: (event: JwxtSyncProgress) => void) => () => void
    onDataUpdated: (callback: (snapshot: JwxtSnapshot) => void) => () => void
    onUntrustedDomain: (callback: (event: JwxtUntrustedDomain) => void) => () => void
  }
  unipus: {
    status: () => Promise<UnipusSessionStatus>
    check: () => Promise<UnipusSessionStatus>
    openLogin: () => Promise<void>
    completeWebLogin: () => Promise<UnipusWebLoginResult>
    onLoginDetected: (callback: (event: UnipusLoginDetectedEvent) => void) => () => void
    sync: (request?: UnipusSyncRequest) => Promise<UnipusSessionStatus>
    cancel: () => Promise<UnipusSessionStatus>
    logout: (request?: UnipusLogoutRequest) => Promise<UnipusLogoutResult>
    courseScoreOverview: (courseId: string) => Promise<CourseScoreOverviewDto>
    onSyncProgress: (callback: (event: SyncProgressEvent) => void) => () => void
    onSyncDataUpdated: (callback: (event: SyncDataUpdatedEvent) => void) => () => void
  }
  connectors?: ExternalConnectorsApi
  portal: {
    open: (entryId: string) => Promise<void>
    openUrl: (url: string) => Promise<void>
    hide: () => Promise<void>
    close: () => Promise<void>
    state: () => Promise<PortalState>
    back: () => Promise<void>
    forward: () => Promise<void>
    reload: () => Promise<void>
    openInitialInBrowser: () => Promise<void>
    clearNavigationLog: () => Promise<void>
    securityState: () => Promise<PortalSecurityState>
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) => Promise<void>
    downloads: () => Promise<PortalDownload[]>
    download: (url: string) => Promise<void>
    openDownload: (id: string) => Promise<void>
    revealDownload: (id: string) => Promise<void>
    cancelDownload: (id: string) => Promise<void>
    retryDownload: (id: string) => Promise<PortalDownload | null>
    retryFailedDownloads: (options?: {
      courseId?: string | null
      downloadIds?: string[]
    }) => Promise<BatchRetryResult>
    deleteDownload: (id: string) => Promise<void>
    clearDownloads: () => Promise<void>
    downloadDirectory: () => Promise<string>
    chooseDownloadDirectory: () => Promise<string | null>
    onDownload: (callback: (item: PortalDownload) => void) => () => void
    onUpload: (callback: (event: PortalUploadEvent) => void) => () => void
    onSubmitDetected: (callback: (event: PortalSubmitEvent) => void) => () => void
    onState: (callback: (state: PortalState) => void) => () => void
  }
  homeworkSubmission: {
    getDraft: (taskId: string) => Promise<HomeworkSubmissionDraft | null>
    saveDraft: (
      taskId: string,
      input: HomeworkSubmissionDraftUpsertInput
    ) => Promise<HomeworkSubmissionDraft>
    clearDraft: (taskId: string) => Promise<void>
    pickFiles: () => Promise<HomeworkDraftLocalFile[]>
    registerDroppedFiles: (files: File[]) => Promise<HomeworkDraftLocalFile[]>
    probePage: (taskId: string) => Promise<HomeworkPageProbeResult>
    stageToPortal: (request: HomeworkStageRequest) => Promise<HomeworkStageResult>
    onProgress: (callback: (event: HomeworkStageProgressEvent) => void) => () => void
  }
  entries: {
    create: (input: OfficialEntryInput) => Promise<OfficialEntry>
    updateEnabled: (id: string, enabled: boolean) => Promise<OfficialEntry>
    remove: (id: string) => Promise<void>
  }
  window: {
    minimize: () => void
    toggleMaximize: () => void
    close: () => void
    quit: () => void
    isMaximized: () => Promise<boolean>
    onMaximized: (callback: (event: WindowStateEvent) => void) => () => void
  }
  app: {
    onNavigate: (callback: (target: NavigateTarget) => void) => () => void
    onReminder: (callback: (event: ReminderFiredEvent) => void) => () => void
    onFocusTask: (callback: (taskId: string) => void) => () => void
    rendererReady: () => void
    openDataDirectory: () => Promise<void>
    openExternal: (url: string) => Promise<void>
    checkUpdate: () => Promise<AppUpdateCheckResult>
    update: {
      state: () => Promise<AppUpdateState>
      check: () => Promise<AppUpdateState>
      download: () => Promise<AppUpdateState>
      cancel: () => Promise<AppUpdateState>
      installAndRestart: () => Promise<{ ok: boolean; message: string }>
      onState: (listener: (state: AppUpdateState) => void) => () => void
    }
  }
}
