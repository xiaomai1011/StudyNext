import { randomUUID } from 'node:crypto'
import { redactDiagnosticText } from '@shared/diagnostics'
import type {
  Course,
  CourseLearningProgress,
  CourseScoreOverviewDto,
  SyncDataUpdatedEvent,
  SyncProgressEvent,
  UnipusLoginDetectedEvent,
  UnipusLogoutRequest,
  UnipusLogoutResult,
  UnipusSessionStatus,
  UnipusSyncRequest,
  UnipusWebLoginResult
} from '@shared/types'
import { errorMessage, UserFacingError } from '../../lib/errors'
import type { PortalService } from '../../portal/service'
import { parseUnipusCookieAuth } from '../../portal/unipus-auth'
import {
  readUnipusSessionMetadata,
  UNIPUS_BOUND_ACCOUNT_KEY,
  UNIPUS_SESSION_STATUS_KEY,
  unipusSchoolCodeSchema,
  unipusSessionMetadataSchema
} from '../../storage/domain/unipus'
import type { StudyNextStore } from '../../storage/store'
import { isUnipusAuthInterrupted, unipusAuthExpired, type UnipusClient } from './client'
import { isUnipusCourseInstanceId, unipusCourseResourceId } from './course-routes'
import {
  mergeUnipusCourseContent,
  parseUnipusCourseOutline,
  parseUnipusCourseProgress,
  parseUnipusUnitLeafProgress
} from './parsers'
import { isUnipusAuthExpired, pullUnipusData } from './pull'
import { earlierUnipusExpiry, UNIPUS_RESTORE_JWT_MARGIN_MS } from './tokens'
import type { UnipusAuthContext, UnipusCourseContentObservation, UnipusSyncData } from './types'

const DISCONNECTED_MESSAGE = '请在官方页面登录 U校园。'
const AUTH_EXPIRED_MESSAGE = 'U校园登录已过期或需要安全验证，请重新登录。'
const MINUTE_MS = 60_000
const MAX_RETRY_MINUTES = 60
const MAX_OBSERVED_RESOURCES = 4
const MAX_OBSERVED_UNITS = 64

interface ObservedCourseContent {
  instanceId: string
  classId: string | null
  outline: ReturnType<typeof parseUnipusCourseOutline>
  courseProgress: ReturnType<typeof parseUnipusCourseProgress>
  unitProgress: Map<string, NonNullable<ReturnType<typeof parseUnipusUnitLeafProgress>>>
}

function remember<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): void {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > limit) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
}

function courseResourceInstances(course: Pick<Course, 'sourceUrl' | 'learningProgress'>) {
  const primary = unipusCourseResourceId(course.sourceUrl)
  const instances = new Map(Object.entries(course.learningProgress?.courseResourceInstances ?? {}))
  const instanceId = course.learningProgress?.courseInstanceId
  if (primary && instanceId && !instances.has(primary)) instances.set(primary, instanceId)
  return { primary, instances }
}

function matchObservedCourse(
  courses: readonly Course[],
  { courseResourceId, courseInstanceId, classId }: UnipusCourseContentObservation
): { course: Course; resourceId: string } | null {
  let match: { course: Course; resourceId: string } | null = null
  for (const course of courses) {
    if (course.source !== 'unipus' || (classId && course.clazzId && classId !== course.clazzId))
      continue
    const { primary, instances } = courseResourceInstances(course)
    const candidates = courseResourceId
      ? [courseResourceId].filter((id) => {
          const known = instances.get(id)
          // The active resource-detail page can identify older records without instance metadata.
          return known ? known === courseInstanceId : id === primary
        })
      : [...instances].filter(([, instance]) => instance === courseInstanceId).map(([id]) => id)
    for (const resourceId of candidates) {
      // A textbook may be used by several classes. Never guess if the route is ambiguous.
      if (match) return null
      match = { course, resourceId }
    }
  }
  return match
}

function learningProgressWithInstances(
  progress: CourseLearningProgress,
  primary: string | null,
  instances: Map<string, string>
): CourseLearningProgress {
  const primaryInstance = primary ? instances.get(primary) : undefined
  return {
    finishedPoints: progress.finishedPoints,
    totalPoints: progress.totalPoints,
    continueStudyUrl: progress.continueStudyUrl,
    ...(primaryInstance ? { courseInstanceId: primaryInstance } : {}),
    ...(instances.size > 0 ? { courseResourceInstances: Object.fromEntries(instances) } : {})
  }
}

export function readUnipusSessionStatus(raw: string | null): UnipusSessionStatus {
  return sessionStatusFromMetadata(readUnipusSessionMetadata(raw))
}

function sessionStatusFromMetadata(
  { schoolId: _schoolId, ...saved }: ReturnType<typeof readUnipusSessionMetadata>,
  accountBound = false
): UnipusSessionStatus {
  // Authentication requires verification in the current process.
  let authState: UnipusSessionStatus['authState'] = 'logged_out'
  let message = DISCONNECTED_MESSAGE
  if (!saved.userDisconnected) {
    if (saved.authState === 'expired') {
      authState = 'expired'
      message = AUTH_EXPIRED_MESSAGE
    } else if (accountBound || saved.authState === 'authenticated') {
      authState = 'unknown'
      message = '等待检查 U校园登录状态。'
    }
  }
  return {
    ...saved,
    authState,
    connection: 'web_session',
    syncState: 'not_configured',
    message,
    displayName: null,
    school: null,
    accountBound
  }
}

interface SessionOperation {
  kind: 'check' | 'login' | 'sync'
  controller: AbortController
  result: Promise<UnipusSessionStatus>
}

interface UnipusServiceOptions {
  store: StudyNextStore
  client: UnipusClient
  portal: Pick<
    PortalService,
    | 'openUnipusLoginWindow'
    | 'readUnipusAuthContext'
    | 'readUnipusCookieAuth'
    | 'restoreUnipusSessionViaPortal'
    | 'syncUnipusJwtCookie'
    | 'closeUnipusLoginWindow'
    | 'canClearUnipusSession'
    | 'clearUnipusSession'
  >
  onProgress?: (event: SyncProgressEvent) => void
  onDataUpdated?: (event: SyncDataUpdatedEvent) => void
  onLoginDetected?: (event: UnipusLoginDetectedEvent) => void
}

export class UnipusSessionService {
  private status: UnipusSessionStatus
  private cachedSchoolId: string | null
  private auth: UnipusAuthContext | null = null
  private active: SessionOperation | null = null
  private autoLoginInFlight = false
  private verifiedLogins = 0
  private loggingOut = false
  private suspended = false
  private readonly observedCourseContent = new Map<string, ObservedCourseContent>()

  constructor(private readonly options: UnipusServiceOptions) {
    const saved = readUnipusSessionMetadata(options.store.getMeta(UNIPUS_SESSION_STATUS_KEY))
    const accountBound = options.store.getMeta(UNIPUS_BOUND_ACCOUNT_KEY) !== null
    this.status = sessionStatusFromMetadata(saved, accountBound)
    this.cachedSchoolId = saved.userDisconnected ? null : saved.schoolId
  }

  getStatus(): UnipusSessionStatus {
    return { ...this.status, warnings: [...this.status.warnings] }
  }

  isSyncInProgress(): boolean {
    return this.active?.kind === 'sync' && !this.active.controller.signal.aborted
  }

  openLoginWindow(): Promise<void> {
    this.requireWritable()
    if (this.autoLoginInFlight)
      throw new UserFacingError('UNIPUS_BUSY', '正在确认 U校园 登录，请稍后再试。')
    return this.options.portal.openUnipusLoginWindow(this.cachedSchoolId)
  }

  canHandleAutoLogin(): boolean {
    return !this.autoLoginInFlight && this.active === null && !this.loggingOut && !this.suspended
  }

  async handleAutoLoginDetected(): Promise<void> {
    if (!this.canHandleAutoLogin()) return
    const previousVerification = this.verifiedLogins
    this.autoLoginInFlight = true
    try {
      let event: UnipusLoginDetectedEvent
      try {
        const { status, accountBound } = await this.completeWebLogin()
        // The fallback can return an older authenticated status if the current window
        // loses its credentials before verification. That is not a new login.
        const verified = this.verifiedLogins !== previousVerification
        event =
          verified && accountBound && status.authState === 'authenticated'
            ? { outcome: 'authenticated', status, accountBound }
            : { outcome: 'error', status, accountBound, error: status.message }
      } catch (error) {
        if (error instanceof UserFacingError && error.code === 'UNIPUS_WORKSPACE_MISMATCH')
          this.options.portal.closeUnipusLoginWindow()
        const status = this.getStatus()
        event = {
          outcome: 'error',
          status,
          accountBound: status.accountBound,
          error: redactDiagnosticText(errorMessage(error))
        }
      }
      if (!this.loggingOut && !this.suspended) this.options.onLoginDetected?.(event)
    } finally {
      this.autoLoginInFlight = false
    }
  }

  async completeWebLogin(): Promise<UnipusWebLoginResult> {
    this.requireWritable()
    if (this.active?.kind === 'check') await this.active.result.catch(() => undefined)
    this.requireWritable()
    if (this.active) throw new UserFacingError('UNIPUS_BUSY', 'U校园正在检查或同步，请稍后重试。')
    let verified = false
    const status = await this.start('login', async (signal) => {
      const auth = await this.options.portal.readUnipusAuthContext('login', this.cachedSchoolId)
      signal.throwIfAborted()
      if (!auth) {
        this.update({ message: '请在官方页面完成 U校园登录。' })
        return
      }
      try {
        await this.verify(auth, signal)
        const current = await this.options.portal.readUnipusAuthContext(
          'login',
          this.cachedSchoolId
        )
        signal.throwIfAborted()
        if (!current || current.openId !== auth.openId) throw unipusAuthExpired()
        this.options.store.bindUnipusAccount(auth.openId)
      } catch (error) {
        if (signal.aborted) return
        this.recordAuthError(error)
        if (!isUnipusAuthExpired(error)) throw error
        return
      }
      this.auth = auth
      this.update(
        {
          authState: 'authenticated',
          syncState: 'not_configured',
          message: 'U校园已登录，正在准备首次同步。',
          displayName: auth.displayName,
          school: auth.schoolName,
          accountBound: true,
          userDisconnected: false,
          checkedAt: new Date().toISOString(),
          consecutiveFailures: 0,
          nextRetryAt: null,
          warnings: []
        },
        unipusSchoolCodeSchema.parse(auth.schoolId)
      )
      verified = true
      this.verifiedLogins += 1
      this.options.portal.closeUnipusLoginWindow()
    }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') return this.getStatus()
      throw error
    })
    if (!verified || !this.activeAuth()) return { status, accountBound: status.accountBound }
    const synced = await this.syncWithAuthCheck({ force: true })
    return { status: synced, accountBound: synced.accountBound }
  }

  checkAuth(): Promise<UnipusSessionStatus> {
    if (!this.canUseSession()) return Promise.resolve(this.getStatus())
    if (this.active) return this.active.result
    return this.start('check', async (signal) => {
      try {
        const auth = await this.verifySession(signal)
        if (auth) this.update({ message: 'U校园登录状态有效。' })
      } catch (error) {
        if (signal.aborted) return
        this.recordAuthError(error)
        if (error instanceof UserFacingError && error.code === 'UNIPUS_WORKSPACE_MISMATCH')
          throw error
      }
    })
  }

  syncWithAuthCheck(request: UnipusSyncRequest = {}): Promise<UnipusSessionStatus> {
    if (!this.canUseSession() || this.options.store.readOnly)
      return Promise.resolve(this.getStatus())
    const autoSettings = request.reason === 'auto' ? this.options.store.getSettings() : null
    if (
      autoSettings &&
      (!autoSettings.unipusAutoSyncEnabled || this.status.authState !== 'authenticated')
    ) {
      return Promise.resolve(this.getStatus())
    }
    const active = this.active
    if (active?.kind === 'check') {
      return active.result.then((status) =>
        active.controller.signal.aborted || status.authState !== 'authenticated'
          ? status
          : this.syncWithAuthCheck(request)
      )
    }
    if (active) return active.result
    const now = Date.now()
    if (!request.force && this.status.nextRetryAt && Date.parse(this.status.nextRetryAt) > now) {
      return Promise.resolve(this.getStatus())
    }
    if (autoSettings) {
      const lastAttempt = this.status.lastAttemptAt ? Date.parse(this.status.lastAttemptAt) : 0
      if (
        autoSettings.autoRefreshMinutes <= 0 ||
        (!this.status.nextRetryAt &&
          lastAttempt + autoSettings.autoRefreshMinutes * MINUTE_MS > now)
      ) {
        return Promise.resolve(this.getStatus())
      }
    }
    return this.start('sync', (signal) => this.runSync(signal))
  }

  cancel(): UnipusSessionStatus {
    this.active?.controller.abort()
    if (this.status.syncState === 'syncing') {
      this.update({ syncState: 'failure', lastOutcome: 'cancelled', message: '已取消 U校园同步。' })
    }
    return this.getStatus()
  }

  suspend(): void {
    this.cancel()
    this.suspended = true
    this.observedCourseContent.clear()
  }

  resume(): void {
    this.suspended = false
  }

  expireSession(): void {
    this.observedCourseContent.clear()
    if (!this.auth || this.suspended || this.loggingOut) return
    this.markExpired(AUTH_EXPIRED_MESSAGE)
    this.active?.controller.abort()
  }

  async logout(request: UnipusLogoutRequest = {}): Promise<UnipusLogoutResult> {
    if (this.loggingOut || this.suspended)
      throw new UserFacingError('UNIPUS_BUSY', 'U校园会话正在切换，请稍后重试。')
    const safety = this.options.portal.canClearUnipusSession()
    if (!safety.ok)
      throw new UserFacingError('UNIPUS_LOGOUT_BLOCKED', safety.reason ?? '请先离开 U校园作业页。')
    if (request.clearLocalData) this.requireWritable()
    this.loggingOut = true
    this.observedCourseContent.clear()
    try {
      this.cancel()
      this.auth = null
      this.update(
        {
          authState: 'logged_out',
          displayName: null,
          school: null,
          userDisconnected: true,
          syncState: 'not_configured',
          message: DISCONNECTED_MESSAGE,
          consecutiveFailures: 0,
          nextRetryAt: null,
          warnings: []
        },
        null
      )
      try {
        await this.options.portal.clearUnipusSession()
      } catch {
        throw new UserFacingError('UNIPUS_LOGOUT_FAILED', '无法清理 U校园浏览会话，请重试退出。')
      }
      const clearedLocalData = request.clearLocalData === true && !this.suspended
      if (clearedLocalData) {
        this.options.store.clearSourceData('unipus')
        this.status = readUnipusSessionStatus(null)
        this.update({ userDisconnected: true })
        this.options.onDataUpdated?.({ phase: 'courses' })
      }
      return { status: this.getStatus(), clearedLocalData }
    } finally {
      this.loggingOut = false
    }
  }

  async assertHomeworkAccount(): Promise<void> {
    const auth = this.activeAuth()
    if (!auth) throw unipusAuthExpired()
    const live = await this.options.portal.readUnipusAuthContext('view', this.cachedSchoolId)
    if (!live || this.activeAuth() !== auth) throw unipusAuthExpired()
    this.options.store.assertUnipusAccount(live.openId)
    if (live.openId !== auth.openId) throw unipusAuthExpired()
  }

  ingestObservedCourseContent(observation: UnipusCourseContentObservation): void {
    const { store } = this.options
    if (store.readOnly || !this.canUseSession() || !this.status.accountBound) return
    if (!isUnipusCourseInstanceId(observation.courseInstanceId)) return
    if (observation.openId !== undefined) {
      try {
        store.assertUnipusAccount(observation.openId)
      } catch {
        // A different account may be signed into the website. Do not cache its progress.
        return
      }
    }
    const match = matchObservedCourse(store.listCourses(), observation)
    if (!match) return
    const { course, resourceId } = match
    const { courseInstanceId, payload } = observation
    const key = `${course.id}:${resourceId}`
    const prior = this.observedCourseContent.get(key)
    const content: ObservedCourseContent =
      prior?.instanceId === courseInstanceId
        ? prior
        : {
            instanceId: courseInstanceId,
            classId: null,
            outline: null,
            courseProgress: null,
            unitProgress: new Map()
          }

    if (observation.kind === 'outline') {
      const outline = parseUnipusCourseOutline(payload)
      if (!outline) return
      content.outline = outline
    } else if (observation.kind === 'course_progress') {
      const progress = parseUnipusCourseProgress(payload)
      if (!progress) return
      content.courseProgress = progress
    } else {
      const progress = parseUnipusUnitLeafProgress(payload)
      if (!progress) return
      remember(content.unitProgress, observation.unitId, progress, MAX_OBSERVED_UNITS)
    }
    content.classId = course.clazzId ?? observation.classId ?? content.classId
    remember(this.observedCourseContent, key, content, MAX_OBSERVED_RESOURCES)
    if (!content.outline) return

    const strategyChapters = store.listChapters(course.id).flatMap((chapter) =>
      chapter.source === 'unipus' && chapter.externalId?.startsWith(`unipus:unit:${resourceId}:`)
        ? [
            {
              ...chapter,
              source: 'unipus' as const,
              externalId: chapter.externalId,
              sections: [],
              points: []
            }
          ]
        : []
    )
    const chapters = mergeUnipusCourseContent(
      { ...content, outline: content.outline },
      { courseResourceId: resourceId, courseInstanceId, classId: content.classId },
      strategyChapters,
      observation.unitId
    ).filter((chapter) => chapter.sections?.length)
    if (chapters.length === 0) return

    store.runInTransaction(() => {
      const { primary, instances } = courseResourceInstances(course)
      if (instances.get(resourceId) !== courseInstanceId) {
        instances.set(resourceId, courseInstanceId)
        store.updateUnipusCourseLearningProgress(
          course.id,
          learningProgressWithInstances(
            course.learningProgress ?? {
              finishedPoints: null,
              totalPoints: null,
              continueStudyUrl: null
            },
            primary,
            instances
          )
        )
      }
      for (const chapter of chapters) store.upsertUnipusChapter({ ...chapter, courseId: course.id })
    })
    this.options.onDataUpdated?.({ phase: 'chapters' })
  }

  courseScoreOverview(courseId: string): CourseScoreOverviewDto {
    const course = this.options.store.getCourse(courseId)
    if (course?.source === 'unipus') {
      const cached = this.options.store.getCourseScoreOverview(courseId)
      if (cached) return cached
    }
    return {
      courseKey: course?.externalId ?? courseId,
      availability: 'unavailable',
      checkedAt: new Date().toISOString(),
      overallScore: null,
      maxScore: null,
      progressPercent: null,
      weights: [],
      warnings: ['暂无 U校园课程成绩，请先同步课程。']
    }
  }

  private requireWritable(): void {
    if (this.options.store.readOnly)
      throw new UserFacingError('WORKSPACE_READ_ONLY', '当前为只读历史工作区。')
    if (this.loggingOut || this.suspended)
      throw new UserFacingError('UNIPUS_BUSY', 'U校园会话正在切换，请稍后重试。')
  }

  private canUseSession(): boolean {
    return !this.suspended && !this.loggingOut && !this.status.userDisconnected
  }

  private activeAuth(): UnipusAuthContext | null {
    return this.canUseSession() && this.status.authState === 'authenticated' ? this.auth : null
  }

  private start(
    kind: SessionOperation['kind'],
    run: (signal: AbortSignal) => Promise<void>
  ): Promise<UnipusSessionStatus> {
    const controller = new AbortController()
    const { signal } = controller
    const result = Promise.resolve()
      .then(() => (signal.aborted ? undefined : run(signal)))
      .then(() => this.getStatus())
      .finally(() => {
        if (this.active?.controller === controller) this.active = null
      })
    this.active = { kind, controller, result }
    return result
  }

  private update(patch: Partial<UnipusSessionStatus>, schoolId = this.cachedSchoolId): void {
    const next = { ...this.status, ...patch }
    if (!this.suspended) {
      const safe = unipusSessionMetadataSchema.parse({ ...next, schoolId })
      this.options.store.setMeta(UNIPUS_SESSION_STATUS_KEY, JSON.stringify(safe))
    }
    this.status = next
    this.cachedSchoolId = schoolId
  }

  private async verify(auth: UnipusAuthContext, signal: AbortSignal): Promise<void> {
    this.options.store.assertUnipusAccount(auth.openId)
    await this.options.client.check(auth, signal)
    signal.throwIfAborted()
  }

  private async verifySession(signal: AbortSignal): Promise<UnipusAuthContext | null> {
    const existing = this.activeAuth()
    const { portal, store } = this.options
    const auth = existing ?? (await portal.readUnipusCookieAuth(this.cachedSchoolId))
    signal.throwIfAborted()

    if (auth) {
      store.assertUnipusAccount(auth.openId)
      const minExpiry = Date.now() + (existing ? MINUTE_MS : 0)
      if (auth.jwtExpire === null || auth.jwtExpire > minExpiry) {
        const verified = await this.verify(auth, signal).then(
          () => true,
          (error: unknown) => {
            // Login redirects, CAPTCHA and kick-out are not refreshable JWT failures.
            if (!isUnipusAuthExpired(error) || isUnipusAuthInterrupted(error)) throw error
            return false
          }
        )
        signal.throwIfAborted()
        if (verified) return this.acceptVerifiedAuth(auth)
      }

      if (existing && (existing.refreshToken || existing.refreshTokenExpire != null)) {
        return this.acceptVerifiedAuth(await this.renewJwt(existing, signal))
      }
    }

    if (!this.status.accountBound) {
      if (auth) throw unipusAuthExpired()
      this.update({
        authState: 'logged_out',
        syncState: 'not_configured',
        message: DISCONNECTED_MESSAGE,
        checkedAt: new Date().toISOString()
      })
      return null
    }

    // check/sync share the active operation. A cookie-only context can also
    // reach this path later, when that JWT no longer suffices.
    const restored = await portal.restoreUnipusSessionViaPortal(this.cachedSchoolId, signal)
    signal.throwIfAborted()
    if (
      !restored ||
      (restored.refreshTokenExpire != null && restored.refreshTokenExpire <= Date.now())
    )
      throw unipusAuthExpired()
    if (
      restored.jwtExpire !== null &&
      restored.jwtExpire <= Date.now() + UNIPUS_RESTORE_JWT_MARGIN_MS
    ) {
      return this.acceptVerifiedAuth(await this.renewJwt(restored, signal))
    }
    await this.verify(restored, signal)
    return this.acceptVerifiedAuth(restored)
  }

  private async renewJwt(auth: UnipusAuthContext, signal: AbortSignal): Promise<UnipusAuthContext> {
    const { client, portal, store } = this.options
    const { refreshToken, refreshTokenExpire } = auth
    signal.throwIfAborted()
    if (!refreshToken || (refreshTokenExpire != null && refreshTokenExpire <= Date.now()))
      throw unipusAuthExpired()
    store.assertUnipusAccount(auth.openId)
    const refreshed = await client.refreshJwt(refreshToken, signal)
    signal.throwIfAborted()
    if (!refreshed) throw unipusAuthExpired()
    const claims = parseUnipusCookieAuth({ value: refreshed.jwt }, auth.schoolId)
    if (!claims) throw unipusAuthExpired()
    store.assertUnipusAccount(claims.openId)
    if (claims.openId !== auth.openId) throw unipusAuthExpired()
    const jwtExpire = earlierUnipusExpiry(claims.jwtExpire, refreshed.jwtExpire)
    const renewed: UnipusAuthContext = {
      ...auth,
      authorization: claims.authorization,
      schoolId: claims.schoolId,
      jwtExpire,
      refreshToken: refreshed.rt ?? refreshToken,
      refreshTokenExpire: refreshed.rtExpire ?? refreshTokenExpire ?? null
    }
    await this.verify(renewed, signal)
    // A verified JWT can still be used in memory if Chromium cannot save the cookie.
    await portal.syncUnipusJwtCookie(renewed.authorization, jwtExpire).catch(() => undefined)
    signal.throwIfAborted()
    return renewed
  }

  private acceptVerifiedAuth(auth: UnipusAuthContext): UnipusAuthContext {
    this.update(
      {
        authState: 'authenticated',
        checkedAt: new Date().toISOString(),
        displayName: auth.displayName,
        school: auth.schoolName
      },
      unipusSchoolCodeSchema.parse(auth.schoolId)
    )
    this.auth = auth
    return auth
  }

  private markExpired(message: string): void {
    this.observedCourseContent.clear()
    this.auth = null
    this.update({
      authState: 'expired',
      displayName: null,
      school: null,
      syncState: this.status.syncState === 'syncing' ? 'failure' : 'not_configured',
      lastOutcome: 'failure',
      checkedAt: new Date().toISOString(),
      nextRetryAt: null,
      message
    })
  }

  private recordAuthError(error: unknown): void {
    if (isUnipusAuthExpired(error)) this.markExpired(AUTH_EXPIRED_MESSAGE)
    else if (error instanceof UserFacingError && error.code === 'UNIPUS_WORKSPACE_MISMATCH')
      this.markExpired(error.message)
    else
      this.update({ message: '暂时无法验证 U校园登录状态。', checkedAt: new Date().toISOString() })
  }

  private async runSync(signal: AbortSignal): Promise<void> {
    const opId = randomUUID()
    const progress = (event: SyncProgressEvent): void =>
      this.options.onProgress?.({ ...event, opId })
    const timestamp = new Date().toISOString()
    let committed = false
    try {
      const auth = await this.verifySession(signal)
      if (!auth) return
      this.update({
        syncState: 'syncing',
        lastAttemptAt: timestamp,
        message: '正在同步 U校园数据…',
        warnings: []
      })
      progress({ phase: 'start', message: this.status.message, current: 0, total: 1 })
      const result = await pullUnipusData({
        client: this.options.client,
        auth,
        signal,
        checkedAt: timestamp,
        onProgress: progress
      })
      signal.throwIfAborted()
      if (result.succeeded === 0) {
        this.finishSync('failure', result.warnings, result.failed)
      } else {
        const beforeCommit = this.status
        try {
          this.options.store.runInTransaction(() => {
            const counts = this.persistData(auth, result.data)
            this.finishSync(
              result.failed > 0 ? 'partial' : 'success',
              result.warnings,
              result.failed,
              counts
            )
          })
          committed = true
        } catch (error) {
          this.status = beforeCommit
          throw error
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (isUnipusAuthExpired(error)) this.markExpired(AUTH_EXPIRED_MESSAGE)
      else if (error instanceof UserFacingError && error.code === 'UNIPUS_WORKSPACE_MISMATCH') {
        this.markExpired(error.message)
        throw error
      } else {
        const message =
          error instanceof UserFacingError && error.code === 'UNIPUS_TIMEOUT'
            ? 'U校园同步请求超时。'
            : '无法完成 U校园同步。'
        this.finishSync('failure', [message], 1)
      }
    }
    if (committed) {
      for (const phase of [
        'courses',
        'chapters',
        'materials',
        'tasks',
        'exams',
        'notices'
      ] as const) {
        this.options.onDataUpdated?.({ opId, phase })
      }
    }
    progress({
      phase: this.status.syncState === 'failure' ? 'failed' : 'done',
      message: this.status.message,
      current: 1,
      total: 1
    })
  }

  private finishSync(
    outcome: 'success' | 'partial' | 'failure',
    warnings: string[],
    failed: number,
    counts: Partial<UnipusSessionStatus> = {}
  ): void {
    const now = Date.now()
    const completedAt = new Date(now).toISOString()
    const consecutiveFailures =
      outcome === 'success' ? 0 : Math.min(this.status.consecutiveFailures + 1, 16)
    this.update({
      ...counts,
      syncState: outcome,
      message:
        outcome === 'success'
          ? 'U校园同步完成。'
          : outcome === 'partial'
            ? 'U校园部分数据已同步。'
            : 'U校园同步失败。',
      lastOutcome: outcome,
      lastSyncAt: outcome === 'failure' ? this.status.lastSyncAt : completedAt,
      lastCompleteSyncAt: outcome === 'success' ? completedAt : this.status.lastCompleteSyncAt,
      consecutiveFailures,
      nextRetryAt:
        consecutiveFailures === 0
          ? null
          : new Date(
              now + Math.min(MAX_RETRY_MINUTES, 2 ** (consecutiveFailures - 1)) * MINUTE_MS
            ).toISOString(),
      failedSections: failed,
      warnings
    })
  }

  private persistData(auth: UnipusAuthContext, data: UnipusSyncData): Partial<UnipusSessionStatus> {
    const { store } = this.options
    store.bindUnipusAccount(auth.openId)
    let syncedChapters = 0
    let syncedMaterials = 0
    for (const { course, chapters, materials, score } of data.courses) {
      const existing = store.findCourseByExternalId('unipus', course.externalId)
      const prior = existing?.learningProgress
      const { primary, instances } = courseResourceInstances(course)
      const retained = existing
        ? courseResourceInstances(existing).instances
        : new Map<string, string>()
      for (const [resourceId, instanceId] of instances) retained.set(resourceId, instanceId)
      const { id } = store.upsertProviderCourse(
        {
          ...course,
          learningProgress: learningProgressWithInstances(
            {
              finishedPoints:
                course.learningProgress.finishedPoints ?? prior?.finishedPoints ?? null,
              totalPoints: course.learningProgress.totalPoints ?? prior?.totalPoints ?? null,
              continueStudyUrl:
                course.learningProgress.continueStudyUrl ?? prior?.continueStudyUrl ?? null
            },
            primary,
            retained
          )
        },
        'unipus'
      ).course
      for (const chapter of chapters) {
        store.upsertUnipusChapter({ ...chapter, courseId: id })
        syncedChapters += 1
      }
      if (score) store.upsertCourseScoreOverview(id, score, 'unipus')
      syncedMaterials += store.replaceProviderMaterials(id, materials, 'unipus')
    }
    const offsets = store.getSettings().defaultReminderOffsets
    for (const { courseExternalId, input, platform } of data.tasks) {
      const course = courseExternalId
        ? store.findCourseByExternalId('unipus', courseExternalId)
        : null
      store.upsertImportedTask(
        { ...input, courseId: course?.id ?? null, reminderOffsets: offsets },
        platform
      )
    }
    for (const exam of data.exams) store.upsertProviderExam(exam, 'unipus')
    for (const notice of data.notices) store.upsertProviderNotice(notice, 'unipus')
    return {
      accountBound: true,
      syncedCourses: data.courses.length,
      syncedTasks: data.tasks.length,
      syncedChapters,
      syncedExams: data.exams.length,
      syncedNotices: data.notices.length,
      syncedMaterials
    }
  }
}
