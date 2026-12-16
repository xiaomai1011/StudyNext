import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AnanasPdfPreviewDto,
  AppNotice,
  AppSettings,
  AppUpdateCheckResult,
  AppUpdateState,
  BatchMaterialDownloadRequest,
  BatchMaterialDownloadResult,
  BatchRetryResult,
  BootstrapData,
  ChaoxingLogoutResult,
  ChaoxingSessionStatus,
  ChaoxingAvatarUpdatedEvent,
  ChaoxingWebLoginResult,
  Course,
  CourseActivitiesSnapshot,
  CourseScoreOverviewDto,
  DiagnosticExportResult,
  HomeworkDraftLocalFile,
  HomeworkPageProbeResult,
  HomeworkStageProgressEvent,
  HomeworkStageRequest,
  HomeworkStageResult,
  HomeworkSubmissionDraft,
  HomeworkSubmissionDraftUpsertInput,
  ImportResult,
  MaterialLocalFile,
  MaterialPdfBytesResult,
  OfficialEntry,
  OfficialEntryInput,
  PersonalBackupExportResult,
  PersonalBackupImportResult,
  PortalDownload,
  PortalSecurityState,
  PortalState,
  PortalSubmitEvent,
  PortalUploadEvent,
  ReminderFiredEvent,
  ScheduleIcsExportOptions,
  ScheduleIcsExportResult,
  SnapshotImportResult,
  StudyNextApi,
  StudyNote,
  StudyNoteExportResult,
  StudyNoteUpsertInput,
  SyncDataUpdatedEvent,
  SyncProgressEvent,
  SyncStatus,
  SystemReminderStatus,
  Task,
  TaskChange,
  TaskUpsertInput,
  ToggleStudyPointResult,
  UnipusLogoutResult,
  UnipusSessionStatus,
  UnipusWebLoginResult,
  WindowStateEvent
} from '@shared/types'

function subscribe<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => callback(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: StudyNextApi = {
  bootstrap: () => ipcRenderer.invoke(IPC.bootstrap) as Promise<BootstrapData>,
  tasks: {
    create: (input: TaskUpsertInput) => ipcRenderer.invoke(IPC.tasksCreate, input) as Promise<Task>,
    update: (id: string, input: TaskUpsertInput) =>
      ipcRenderer.invoke(IPC.tasksUpdate, id, input) as Promise<Task>,
    remove: (id: string) => ipcRenderer.invoke(IPC.tasksRemove, id) as Promise<void>,
    setCompleted: (id: string, completed: boolean) =>
      ipcRenderer.invoke(IPC.tasksSetCompleted, id, completed) as Promise<Task>,
    setArchived: (id: string, archived: boolean) =>
      ipcRenderer.invoke(IPC.tasksSetArchived, id, archived) as Promise<Task>,
    refreshDetail: (id) => ipcRenderer.invoke(IPC.tasksRefreshDetail, id) as Promise<Task>,
    history: (id: string) => ipcRenderer.invoke(IPC.tasksHistory, id) as Promise<TaskChange[]>,
    downloadAttachment: (taskId: string, attachmentIndex: number) =>
      ipcRenderer.invoke(IPC.tasksDownloadAttachment, taskId, attachmentIndex) as Promise<void>
  },
  courses: {
    setFavorite: (id: string, favorite: boolean) =>
      ipcRenderer.invoke(IPC.coursesSetFavorite, id, favorite) as Promise<Course>
  },
  materials: {
    download: (id: string) =>
      ipcRenderer.invoke(IPC.materialsDownload, id) as Promise<PortalDownload>,
    downloadBatch: (request: BatchMaterialDownloadRequest) =>
      ipcRenderer.invoke(
        IPC.materialsDownloadBatch,
        request
      ) as Promise<BatchMaterialDownloadResult>,
    localFiles: () => ipcRenderer.invoke(IPC.materialsLocalFiles) as Promise<MaterialLocalFile[]>,
    openLocal: (materialId: string) =>
      ipcRenderer.invoke(IPC.materialsOpenLocal, materialId) as Promise<void>,
    revealLocal: (materialId: string) =>
      ipcRenderer.invoke(IPC.materialsRevealLocal, materialId) as Promise<void>,
    fetchPdfPreview: (pdfUrl: string) =>
      ipcRenderer.invoke(IPC.materialsFetchPdfPreview, pdfUrl) as Promise<MaterialPdfBytesResult>,
    readLocalPdf: (materialId: string) =>
      ipcRenderer.invoke(IPC.materialsReadLocalPdf, materialId) as Promise<MaterialPdfBytesResult>,
    onLocalFilesChanged: (callback: (files: MaterialLocalFile[]) => void) =>
      subscribe<MaterialLocalFile[]>(IPC.materialsLocalFilesEvent, callback)
  },
  diagnostics: {
    exportBundle: () => ipcRenderer.invoke(IPC.diagnosticsExport) as Promise<DiagnosticExportResult>
  },
  backup: {
    exportPersonal: () =>
      ipcRenderer.invoke(IPC.backupExport) as Promise<PersonalBackupExportResult>,
    importPersonal: () =>
      ipcRenderer.invoke(IPC.backupImport) as Promise<PersonalBackupImportResult>
  },
  study: {
    setPointCompleted: (id: string, completed: boolean) =>
      ipcRenderer.invoke(IPC.studySetPointCompleted, {
        id,
        completed
      }) as Promise<ToggleStudyPointResult>
  },
  notes: {
    onUpdated: (callback) => subscribe(IPC.studyNotesUpdated, callback),
    list: () => ipcRenderer.invoke(IPC.notesList) as Promise<StudyNote[]>,
    create: (input: StudyNoteUpsertInput) =>
      ipcRenderer.invoke(IPC.notesCreate, input) as Promise<StudyNote>,
    update: (id: string, input: StudyNoteUpsertInput) =>
      ipcRenderer.invoke(IPC.notesUpdate, id, input) as Promise<StudyNote>,
    remove: (id: string) => ipcRenderer.invoke(IPC.notesRemove, id) as Promise<void>,
    exportMarkdown: (payload: { suggestedName: string; content: string }) =>
      ipcRenderer.invoke(IPC.notesExportMarkdown, payload) as Promise<StudyNoteExportResult>
  },
  notices: {
    markRead: (id: string) => ipcRenderer.invoke(IPC.noticesMarkRead, id) as Promise<AppNotice[]>,
    markAllRead: (ids?: string[]) =>
      ipcRenderer.invoke(IPC.noticesMarkAllRead, ids) as Promise<AppNotice[]>
  },
  settings: {
    update: (patch: Partial<AppSettings>) =>
      ipcRenderer.invoke(IPC.settingsUpdate, patch) as Promise<AppSettings>,
    testNotification: () => ipcRenderer.invoke(IPC.settingsTestNotification) as Promise<void>
  },
  notifications: {
    systemStatus: () =>
      ipcRenderer.invoke(IPC.notificationsSystemStatus) as Promise<SystemReminderStatus>,
    repairSystemTask: () =>
      ipcRenderer.invoke(IPC.notificationsRepairSystemTask) as Promise<SystemReminderStatus>,
    openSystemSettings: () =>
      ipcRenderer.invoke(IPC.notificationsOpenSystemSettings) as Promise<boolean>
  },
  schedule: {
    exportIcs: (options?: ScheduleIcsExportOptions) =>
      ipcRenderer.invoke(IPC.scheduleExportIcs, options) as Promise<ScheduleIcsExportResult>
  },
  activities: {
    list: (courseKey?: string) =>
      ipcRenderer.invoke(IPC.activitiesList, courseKey) as Promise<CourseActivitiesSnapshot>,
    refresh: (courseKey?: string) =>
      ipcRenderer.invoke(IPC.activitiesRefresh, courseKey) as Promise<CourseActivitiesSnapshot>,
    setCourseIgnored: (courseKey: string, ignored: boolean) =>
      ipcRenderer.invoke(IPC.activitiesSetCourseIgnored, {
        courseKey,
        ignored
      }) as Promise<CourseActivitiesSnapshot>
  },
  demo: {
    reset: () => ipcRenderer.invoke(IPC.demoReset) as Promise<void>
  },
  imports: {
    csvIcs: (payload: { fileName: string; content: string }) =>
      ipcRenderer.invoke(IPC.importsCsvIcs, payload) as Promise<ImportResult>,
    snapshot: (payload: { fileName: string; content: string }) =>
      ipcRenderer.invoke(IPC.importsSnapshot, payload) as Promise<SnapshotImportResult>
  },
  sync: {
    status: () => ipcRenderer.invoke(IPC.syncStatus) as Promise<SyncStatus>,
    run: (operationId?: string) =>
      ipcRenderer.invoke(IPC.syncRun, operationId) as Promise<SyncStatus>
  },
  chaoxing: {
    status: () => ipcRenderer.invoke(IPC.chaoxingStatus) as Promise<ChaoxingSessionStatus>,
    check: (operationId?: string) =>
      ipcRenderer.invoke(IPC.chaoxingCheck, operationId) as Promise<ChaoxingSessionStatus>,
    completeWebLogin: () =>
      ipcRenderer.invoke(IPC.chaoxingCompleteWebLogin) as Promise<ChaoxingWebLoginResult>,
    sync: (force?: boolean, operationId?: string) =>
      ipcRenderer.invoke(
        IPC.chaoxingSync,
        force === true,
        operationId
      ) as Promise<ChaoxingSessionStatus>,
    retryCourse: (courseId: string, operationId?: string) =>
      ipcRenderer.invoke(
        IPC.chaoxingRetryCourse,
        courseId,
        operationId
      ) as Promise<ChaoxingSessionStatus>,
    cancel: (operationId?: string) =>
      ipcRenderer.invoke(IPC.chaoxingCancel, operationId) as Promise<ChaoxingSessionStatus>,
    onSyncProgress: (callback: (event: SyncProgressEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: SyncProgressEvent): void => {
        callback(payload)
      }
      ipcRenderer.on(IPC.chaoxingSyncProgress, listener)
      return () => {
        ipcRenderer.removeListener(IPC.chaoxingSyncProgress, listener)
      }
    },
    onSyncDataUpdated: (callback: (event: SyncDataUpdatedEvent) => void) =>
      subscribe<SyncDataUpdatedEvent>(IPC.chaoxingSyncDataUpdated, callback),
    onAvatarUpdated: (callback: (event: ChaoxingAvatarUpdatedEvent) => void) => {
      const listener = (
        _event: Electron.IpcRendererEvent,
        payload: ChaoxingAvatarUpdatedEvent
      ): void => {
        callback(payload)
      }
      ipcRenderer.on(IPC.chaoxingAvatarUpdated, listener)
      return () => {
        ipcRenderer.removeListener(IPC.chaoxingAvatarUpdated, listener)
      }
    },
    logout: () => ipcRenderer.invoke(IPC.chaoxingLogout) as Promise<ChaoxingLogoutResult>,
    courseScoreOverview: (courseId: string) =>
      ipcRenderer.invoke(
        IPC.chaoxingCourseScoreOverview,
        courseId
      ) as Promise<CourseScoreOverviewDto>,
    pdfPreview: (objectId: string) =>
      ipcRenderer.invoke(IPC.chaoxingPdfPreview, objectId) as Promise<AnanasPdfPreviewDto | null>
  },
  jwxt: {
    snapshot: () =>
      ipcRenderer.invoke(IPC.jwxtSnapshot) as ReturnType<StudyNextApi['jwxt']['snapshot']>,
    configure: (baseUrl, loginEntryUrl, adapterOverride) =>
      ipcRenderer.invoke(
        IPC.jwxtConfigure,
        baseUrl,
        ...(loginEntryUrl === undefined && adapterOverride === undefined ? [] : [loginEntryUrl]),
        ...(adapterOverride === undefined ? [] : [adapterOverride])
      ) as ReturnType<StudyNextApi['jwxt']['configure']>,
    openLogin: (options) =>
      ipcRenderer.invoke(
        IPC.jwxtOpenLogin,
        ...(options === undefined ? [] : [options])
      ) as ReturnType<StudyNextApi['jwxt']['openLogin']>,
    closeLogin: () =>
      ipcRenderer.invoke(IPC.jwxtCloseLogin) as ReturnType<StudyNextApi['jwxt']['closeLogin']>,
    check: () => ipcRenderer.invoke(IPC.jwxtCheck) as ReturnType<StudyNextApi['jwxt']['check']>,
    sync: () => ipcRenderer.invoke(IPC.jwxtSync) as ReturnType<StudyNextApi['jwxt']['sync']>,
    cancel: () => ipcRenderer.invoke(IPC.jwxtCancel) as ReturnType<StudyNextApi['jwxt']['cancel']>,
    capturePage: (kind, commit) =>
      ipcRenderer.invoke(IPC.jwxtCapturePage, kind, commit) as ReturnType<
        StudyNextApi['jwxt']['capturePage']
      >,
    exportSkeleton: () =>
      ipcRenderer.invoke(IPC.jwxtExportSkeleton) as ReturnType<
        StudyNextApi['jwxt']['exportSkeleton']
      >,
    saveSkeletonFile: (format) =>
      ipcRenderer.invoke(
        IPC.jwxtSaveSkeletonFile,
        ...(format === undefined ? [] : [format])
      ) as ReturnType<StudyNextApi['jwxt']['saveSkeletonFile']>,
    trustDomain: (hostname) =>
      ipcRenderer.invoke(IPC.jwxtTrustDomain, hostname) as ReturnType<
        StudyNextApi['jwxt']['trustDomain']
      >,
    removeTrustedDomain: (hostname) =>
      ipcRenderer.invoke(IPC.jwxtRemoveTrustedDomain, hostname) as ReturnType<
        StudyNextApi['jwxt']['removeTrustedDomain']
      >,
    setCourseLink: (courseKey, targetCourseId, matchMode) =>
      ipcRenderer.invoke(IPC.jwxtSetCourseLink, courseKey, targetCourseId, matchMode) as ReturnType<
        StudyNextApi['jwxt']['setCourseLink']
      >,
    logout: (options) =>
      ipcRenderer.invoke(IPC.jwxtLogout, options) as ReturnType<StudyNextApi['jwxt']['logout']>,
    onSyncProgress: (callback) => subscribe(IPC.jwxtSyncProgress, callback),
    onDataUpdated: (callback) => subscribe(IPC.jwxtDataUpdated, callback),
    onUntrustedDomain: (callback) => subscribe(IPC.jwxtUntrustedDomain, callback)
  },
  unipus: {
    status: () => ipcRenderer.invoke(IPC.unipusStatus) as Promise<UnipusSessionStatus>,
    check: () => ipcRenderer.invoke(IPC.unipusCheck) as Promise<UnipusSessionStatus>,
    openLogin: () => ipcRenderer.invoke(IPC.unipusOpenLogin) as Promise<void>,
    completeWebLogin: () =>
      ipcRenderer.invoke(IPC.unipusCompleteWebLogin) as Promise<UnipusWebLoginResult>,
    onLoginDetected: (callback) => subscribe(IPC.unipusLoginDetected, callback),
    sync: (request) => ipcRenderer.invoke(IPC.unipusSync, request) as Promise<UnipusSessionStatus>,
    cancel: () => ipcRenderer.invoke(IPC.unipusCancel) as Promise<UnipusSessionStatus>,
    logout: (request) =>
      ipcRenderer.invoke(IPC.unipusLogout, request) as Promise<UnipusLogoutResult>,
    courseScoreOverview: (courseId) =>
      ipcRenderer.invoke(
        IPC.unipusCourseScoreOverview,
        courseId
      ) as Promise<CourseScoreOverviewDto>,
    onSyncProgress: (callback) => subscribe(IPC.unipusSyncProgress, callback),
    onSyncDataUpdated: (callback) => subscribe(IPC.unipusSyncDataUpdated, callback)
  },
  connectors: {
    list: () =>
      ipcRenderer.invoke(IPC.connectorsList) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['list']
      >,
    configure: (id, input) =>
      ipcRenderer.invoke(IPC.connectorsConfigure, id, input) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['configure']
      >,
    openLogin: (id) =>
      ipcRenderer.invoke(IPC.connectorsOpenLogin, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['openLogin']
      >,
    closeLogin: (id) =>
      ipcRenderer.invoke(IPC.connectorsCloseLogin, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['closeLogin']
      >,
    check: (id) =>
      ipcRenderer.invoke(IPC.connectorsCheck, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['check']
      >,
    sync: (id) =>
      ipcRenderer.invoke(IPC.connectorsSync, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['sync']
      >,
    cancel: (id) =>
      ipcRenderer.invoke(IPC.connectorsCancel, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['cancel']
      >,
    logout: (id, options) =>
      ipcRenderer.invoke(
        IPC.connectorsLogout,
        id,
        ...(options === undefined ? [] : [options])
      ) as ReturnType<NonNullable<StudyNextApi['connectors']>['logout']>,
    exportSkeleton: (id) =>
      ipcRenderer.invoke(IPC.connectorsExportSkeleton, id) as ReturnType<
        NonNullable<StudyNextApi['connectors']>['exportSkeleton']
      >,
    onProgress: (callback) => subscribe(IPC.connectorsProgress, callback),
    onUpdated: (callback) => subscribe(IPC.connectorsUpdated, callback)
  },
  portal: {
    open: (entryId: string) => ipcRenderer.invoke(IPC.portalOpen, entryId) as Promise<void>,
    openUrl: (url: string) => ipcRenderer.invoke(IPC.portalOpenUrl, url) as Promise<void>,
    hide: () => ipcRenderer.invoke(IPC.portalHide) as Promise<void>,
    close: () => ipcRenderer.invoke(IPC.portalClose) as Promise<void>,
    state: () => ipcRenderer.invoke(IPC.portalState) as Promise<PortalState>,
    back: () => ipcRenderer.invoke(IPC.portalBack) as Promise<void>,
    forward: () => ipcRenderer.invoke(IPC.portalForward) as Promise<void>,
    reload: () => ipcRenderer.invoke(IPC.portalReload) as Promise<void>,
    openInitialInBrowser: () => ipcRenderer.invoke(IPC.portalOpenInitialInBrowser) as Promise<void>,
    clearNavigationLog: () => ipcRenderer.invoke(IPC.portalClearNavigationLog) as Promise<void>,
    securityState: () =>
      ipcRenderer.invoke(IPC.portalSecurityState) as Promise<PortalSecurityState>,
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke(IPC.portalSetBounds, bounds) as Promise<void>,
    downloads: () => ipcRenderer.invoke(IPC.portalDownloads) as Promise<PortalDownload[]>,
    download: (url: string) => ipcRenderer.invoke(IPC.portalDownload, url) as Promise<void>,
    openDownload: (id: string) => ipcRenderer.invoke(IPC.portalOpenDownload, id) as Promise<void>,
    revealDownload: (id: string) =>
      ipcRenderer.invoke(IPC.portalRevealDownload, id) as Promise<void>,
    cancelDownload: (id: string) =>
      ipcRenderer.invoke(IPC.portalCancelDownload, id) as Promise<void>,
    retryDownload: (id: string) =>
      ipcRenderer.invoke(IPC.portalRetryDownload, id) as Promise<PortalDownload | null>,
    retryFailedDownloads: (options?: { courseId?: string | null; downloadIds?: string[] }) =>
      ipcRenderer.invoke(IPC.portalRetryFailedDownloads, options) as Promise<BatchRetryResult>,
    deleteDownload: (id: string) =>
      ipcRenderer.invoke(IPC.portalDeleteDownload, id) as Promise<void>,
    clearDownloads: () => ipcRenderer.invoke(IPC.portalClearDownloads) as Promise<void>,
    downloadDirectory: () => ipcRenderer.invoke(IPC.portalDownloadDirectory) as Promise<string>,
    chooseDownloadDirectory: () =>
      ipcRenderer.invoke(IPC.portalChooseDownloadDirectory) as Promise<string | null>,
    onDownload: (callback: (item: PortalDownload) => void) =>
      subscribe<PortalDownload>(IPC.portalDownloadEvent, callback),
    onUpload: (callback: (event: PortalUploadEvent) => void) =>
      subscribe<PortalUploadEvent>(IPC.portalUploadEvent, callback),
    onSubmitDetected: (callback: (event: PortalSubmitEvent) => void) =>
      subscribe<PortalSubmitEvent>(IPC.portalSubmitDetected, callback),
    onState: (callback: (state: PortalState) => void) =>
      subscribe<PortalState>(IPC.eventPortalState, callback)
  },
  homeworkSubmission: {
    getDraft: (taskId: string) =>
      ipcRenderer.invoke(IPC.homeworkDraftGet, taskId) as Promise<HomeworkSubmissionDraft | null>,
    saveDraft: (taskId: string, input: HomeworkSubmissionDraftUpsertInput) =>
      ipcRenderer.invoke(IPC.homeworkDraftSave, taskId, input) as Promise<HomeworkSubmissionDraft>,
    clearDraft: (taskId: string) =>
      ipcRenderer.invoke(IPC.homeworkDraftClear, taskId) as Promise<void>,
    pickFiles: () => ipcRenderer.invoke(IPC.homeworkPickFiles) as Promise<HomeworkDraftLocalFile[]>,
    registerDroppedFiles: (files: File[]) => {
      const paths: string[] = []
      for (const file of files) {
        try {
          const resolved = webUtils.getPathForFile(file)
          if (resolved) paths.push(resolved)
        } catch {
          // Non-file drop payloads are ignored safely.
        }
      }
      if (paths.length === 0) return Promise.resolve([])
      return ipcRenderer.invoke(IPC.homeworkRegisterDroppedFiles, paths) as Promise<
        HomeworkDraftLocalFile[]
      >
    },
    probePage: (taskId: string) =>
      ipcRenderer.invoke(IPC.homeworkProbePage, taskId) as Promise<HomeworkPageProbeResult>,
    stageToPortal: (request: HomeworkStageRequest) =>
      ipcRenderer.invoke(IPC.homeworkStageToPortal, request) as Promise<HomeworkStageResult>,
    onProgress: (callback: (event: HomeworkStageProgressEvent) => void) =>
      subscribe<HomeworkStageProgressEvent>(IPC.homeworkStageProgress, callback)
  },
  entries: {
    create: (input: OfficialEntryInput) =>
      ipcRenderer.invoke(IPC.entriesCreate, input) as Promise<OfficialEntry>,
    updateEnabled: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.entriesUpdateEnabled, id, enabled) as Promise<OfficialEntry>,
    remove: (id: string) => ipcRenderer.invoke(IPC.entriesRemove, id) as Promise<void>
  },
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    quit: () => ipcRenderer.send(IPC.windowQuit),
    isMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized) as Promise<boolean>,
    onMaximized: (callback: (event: WindowStateEvent) => void) =>
      subscribe<WindowStateEvent>(IPC.eventWindowMaximized, callback)
  },
  app: {
    onNavigate: (callback) => subscribe(IPC.eventNavigate, callback),
    onReminder: (callback: (event: ReminderFiredEvent) => void) =>
      subscribe<ReminderFiredEvent>(IPC.eventReminder, callback),
    onFocusTask: (callback: (taskId: string) => void) =>
      subscribe<string>(IPC.eventFocusTask, callback),
    rendererReady: () => ipcRenderer.send(IPC.appRendererReady),
    openDataDirectory: () => ipcRenderer.invoke(IPC.appOpenDataDirectory) as Promise<void>,
    openExternal: (url: string) => ipcRenderer.invoke(IPC.appOpenExternal, url) as Promise<void>,
    checkUpdate: () => ipcRenderer.invoke(IPC.appCheckUpdate) as Promise<AppUpdateCheckResult>,
    update: {
      state: () => ipcRenderer.invoke(IPC.appUpdateState) as Promise<AppUpdateState>,
      check: () => ipcRenderer.invoke(IPC.appUpdateCheck) as Promise<AppUpdateState>,
      download: () => ipcRenderer.invoke(IPC.appUpdateDownload) as Promise<AppUpdateState>,
      cancel: () => ipcRenderer.invoke(IPC.appUpdateCancel) as Promise<AppUpdateState>,
      installAndRestart: () =>
        ipcRenderer.invoke(IPC.appUpdateInstall) as Promise<{ ok: boolean; message: string }>,
      onState: (listener) => subscribe<AppUpdateState>(IPC.appUpdateStateEvent, listener)
    }
  }
}

contextBridge.exposeInMainWorld('studynext', api)
