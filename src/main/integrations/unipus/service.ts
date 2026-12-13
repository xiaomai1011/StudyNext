import { randomUUID } from 'node:crypto'
import { redactDiagnosticText } from '@shared/diagnostics'
import { resolveUnipusPortalTargetUrl } from '@shared/portal-url'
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
import type { UnipusViewSessionKind } from '../../portal/unipus-portal'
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
import {
  buildUnipusCoursewareUrl,
  isUnipusCourseInstanceId,
  preferredUnipusCoursewareBaseUrl,
  unipusCourseResourceId
} from './course-routes'
import {
  mergeUnipusCourseContent,
  parseUnipusCourseOutline,
  parseUnipusCourseProgress,
  parseUnipusUnitLeafProgress
} from './parsers'
import { isUnipusAuthExpired, pullUnipusData } from './pull'
import { earlierUnipusExpiry, UNIPUS_RESTORE_JWT_MARGIN_MS } from './tokens'
import type {
  UnipusAuthContext,
  UnipusChapter,
  UnipusCourseContentObservation,
  UnipusSyncData
} from './types'

const DISCONNECTED_MESSAGE = '请在官方页面登录 U校园。'
const AUTH_EXPIRED_MESSAGE = 'U校园登录已过期或需要安全验证，请重新登录。'
const AUTH_UNAVAILABLE_MESSAGE = '暂时无法验证 U校园登录状态，请稍后重试。'

function unipusAuthUnavailable(): UserFacingError {
  return new UserFacingError('UNIPUS_UNAVAILABLE', AUTH_UNAVAILABLE_MESSAGE)
}

const MINUTE_MS = 60_000
const MAX_RETRY_MINUTES = 60
const MAX_OBSERVED_RESOURCES = 4
const MAX_OBSERVED_UNITS = 64

interface ObservedCourseContent {
  instanceId: string
  classId: string | null
  coursewareBaseUrl: string | null
  routeRevision: number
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
  instances: ReadonlyMap<string, string>,
  coursewareUrls: ReadonlyMap<string, string>
): CourseLearningProgress {
  const primaryInstance = primary ? instances.get(primary) : undefined
  return {
    finishedPoints: progress.finishedPoints,
    totalPoints: progress.totalPoints,
    continueStudyUrl: progress.continueStudyUrl,
    ...(primaryInstance ? { courseInstanceId: primaryInstance } : {}),
    ...(instances.size > 0 ? { courseResourceInstances: Object.fromEntries(instances) } : {}),
    ...(coursewareUrls.size > 0
      ? { courseResourceCoursewareUrls: Object.fromEntries(coursewareUrls) }
      : {})
  }
}

function preferredCoursewareBases(
  classId: string | null | undefined,
  instances: ReadonlyMap<string, string>,
  saved: CourseLearningProgress['courseResourceCoursewareUrls'],
  incoming?: CourseLearningProgress['courseResourceCoursewareUrls'],
  live: ReadonlyMap<string, string> = new Map()
): Map<string, string> {
  const priorUrls = new Map(Object.entries(saved ?? {}))
  const incomingUrls = new Map(Object.entries(incoming ?? {}))
  const urls = new Map<string, string>()
  for (const resourceId of new Set([...priorUrls.keys(), ...incomingUrls.keys(), ...live.keys()])) {
    const base = preferredUnipusCoursewareBaseUrl(
      resourceId,
      classId,
      instances.get(resourceId),
      live.get(resourceId),
      incomingUrls.get(resourceId),
      priorUrls.get(resourceId)
    )
    if (base) urls.set(resourceId, base)
  }
  return urls
}

// Apply the latest persisted launch route at commit time as well: a passive
// observation may arrive while the sync is waiting for network responses.
function applyCoursewareBase(
  chapter: UnipusChapter,
  classId: string | null | undefined,
  instances: ReadonlyMap<string, string>,
  urls: ReadonlyMap<string, string>
): UnipusChapter {
  const match = /^unipus:unit:([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/.exec(chapter.externalId)
  const resourceId = match?.[1]
  const unitId = match?.[2]
  if (!resourceId || !unitId) return chapter
  const instanceId = instances.get(resourceId)
  if (!instanceId) return chapter
  const base = preferredUnipusCoursewareBaseUrl(
    resourceId,
    classId,
    instanceId,
    urls.get(resourceId)
  )
  if (!base) return chapter
  const sourceUrl = buildUnipusCoursewareUrl(base, instanceId, unitId)
  const prefix = `${chapter.externalId}:content:`
  return {
    ...chapter,
    sourceUrl: sourceUrl ?? chapter.sourceUrl ?? null,
    ...(chapter.sections && {
      sections: chapter.sections.map((section) => {
        const path = section.chapterId
        return path?.startsWith(prefix)
          ? {
              ...section,
              sourceUrl:
                buildUnipusCoursewareUrl(base, instanceId, path.slice(prefix.length)) ??
                section.sourceUrl ??
                null
            }
          : section
      })
    })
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
  private authGeneration = 0
  private pendingViewRecovery: UnipusViewSessionKind | null = null
  private observedRouteRevision = 0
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
    if (this.active && this.active.kind !== 'check')
      throw new UserFacingError('UNIPUS_BUSY', 'U校园正在检查或同步，请稍后重试。')
    const generation = ++this.authGeneration
    if (this.active?.kind === 'check') await this.active.result.catch(() => undefined)
    this.requireWritable()
    this.assertAuthGeneration(generation)
    if (this.active) throw new UserFacingError('UNIPUS_BUSY', 'U校园正在检查或同步，请稍后重试。')
    let verified = false
    const status = await this.start('login', async (signal) => {
      const auth = await this.options.portal.readUnipusAuthContext('login', this.cachedSchoolId)
      signal.throwIfAborted()
      this.assertAuthGeneration(generation)
      if (!auth) {
        this.update({ message: '请在官方页面完成 U校园登录。' })
        return
      }
      let finalAuth = auth
      try {
        await this.verify(auth, signal)
        const current = await this.options.portal.readUnipusAuthContext(
          'login',
          this.cachedSchoolId
        )
        signal.throwIfAborted()
        if (!current || current.openId !== auth.openId) throw unipusAuthExpired()
        if (current.authorization !== auth.authorization) await this.verify(current, signal)
        finalAuth = current
        this.assertAuthGeneration(generation)
        this.options.store.bindUnipusAccount(finalAuth.openId)
      } catch (error) {
        if (signal.aborted || generation !== this.authGeneration) return
        this.recordAuthError(error)
        if (!isUnipusAuthExpired(error)) throw error
        return
      }
      this.acceptVerifiedAuth(finalAuth, {
        syncState: 'not_configured',
        message: 'U校园已登录，正在准备首次同步。',
        accountBound: true,
        userDisconnected: false,
        consecutiveFailures: 0,
        nextRetryAt: null,
        warnings: []
      })
      verified = true
      this.verifiedLogins += 1
      this.options.portal.closeUnipusLoginWindow()
      await this.options.portal
        .syncUnipusJwtCookie(finalAuth.authorization, finalAuth.jwtExpire)
        .catch(() => undefined)
    }).catch((error: unknown) => {
      if (error instanceof Error && error.name === 'AbortError') return this.getStatus()
      throw error
    })
    if (!verified || generation !== this.authGeneration || !this.activeAuth())
      return { status, accountBound: status.accountBound }
    const synced = await this.syncWithAuthCheck({ force: true })
    return { status: synced, accountBound: synced.accountBound }
  }

  handleViewSessionReady(kind: UnipusViewSessionKind = 'auth_context'): void {
    if (!this.canUseSession() || !this.status.accountBound) return
    if (this.active) {
      // Never replace a queued view identity check with a weaker background check.
      if (this.pendingViewRecovery !== 'auth_context') this.pendingViewRecovery = kind
      return
    }
    const generation = this.authGeneration
    const { authState } = this.status
    const needsRecovery = authState === 'expired' || authState === 'unknown'
    if (!needsRecovery && (kind === 'content' || authState !== 'authenticated')) return

    let verifiedView = false
    const checking =
      kind === 'content'
        ? this.checkAuth()
        : this.start('check', async (signal) => {
            const { portal, store } = this.options
            try {
              const viewAuth = await portal.readUnipusAuthContext('view', this.cachedSchoolId)
              signal.throwIfAborted()
              this.assertAuthGeneration(generation)
              if (!viewAuth) return
              store.assertUnipusAccount(viewAuth.openId)
              const verified = await this.verifyPortalAuth(viewAuth, signal, false)
              const after = await portal.readUnipusAuthContext('view', this.cachedSchoolId)
              signal.throwIfAborted()
              this.assertAuthGeneration(generation)
              if (after) store.assertUnipusAccount(after.openId)
              if (!after || after.openId !== viewAuth.openId) throw unipusAuthExpired()
              this.acceptVerifiedAuth(verified, { message: 'U校园登录状态有效。' })
              verifiedView = true
            } catch (error) {
              if (!signal.aborted && generation === this.authGeneration) this.recordAuthError(error)
            }
          })
    void checking
      .then(() => {
        const status = this.getStatus()
        if (
          (kind === 'content' || verifiedView) &&
          this.canUseSession() &&
          generation === this.authGeneration &&
          status.authState === 'authenticated'
        ) {
          this.options.onLoginDetected?.({
            source: 'view',
            outcome: 'authenticated',
            status,
            accountBound: status.accountBound
          })
        }
      })
      .catch(() => undefined)
  }

  checkAuth(): Promise<UnipusSessionStatus> {
    if (!this.canUseSession()) return Promise.resolve(this.getStatus())
    if (this.active) return this.active.result
    const generation = this.authGeneration
    return this.start('check', async (signal) => {
      try {
        this.assertAuthGeneration(generation)
        const auth = await this.verifySession(signal)
        this.assertAuthGeneration(generation)
        if (auth) this.update({ message: 'U校园登录状态有效。' })
      } catch (error) {
        if (signal.aborted || generation !== this.authGeneration) return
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
    this.authGeneration += 1
    this.pendingViewRecovery = null
    this.cancel()
    this.suspended = true
    this.observedCourseContent.clear()
  }

  resume(): void {
    this.suspended = false
  }

  expireSession(): void {
    if (this.suspended || this.loggingOut) return
    this.observedCourseContent.clear()
    this.pendingViewRecovery = null
    this.authGeneration += 1
    this.active?.controller.abort()
    if (
      this.auth ||
      this.status.authState === 'authenticated' ||
      (this.status.accountBound && this.active)
    ) {
      this.markExpired(AUTH_EXPIRED_MESSAGE)
    }
  }

  async logout(request: UnipusLogoutRequest = {}): Promise<UnipusLogoutResult> {
    if (this.loggingOut || this.suspended)
      throw new UserFacingError('UNIPUS_BUSY', 'U校园会话正在切换，请稍后重试。')
    const safety = this.options.portal.canClearUnipusSession()
    if (!safety.ok)
      throw new UserFacingError('UNIPUS_LOGOUT_BLOCKED', safety.reason ?? '请先离开 U校园作业页。')
    if (request.clearLocalData) this.requireWritable()
    this.loggingOut = true
    this.authGeneration += 1
    this.pendingViewRecovery = null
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
            coursewareBaseUrl: null,
            routeRevision: 0,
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
    const savedUrls = course.learningProgress?.courseResourceCoursewareUrls
    const savedBase =
      savedUrls && Object.hasOwn(savedUrls, resourceId) ? (savedUrls[resourceId] ?? null) : null
    content.coursewareBaseUrl = preferredUnipusCoursewareBaseUrl(
      resourceId,
      content.classId,
      courseInstanceId,
      observation.coursewareBaseUrl,
      content.coursewareBaseUrl,
      savedBase
    )
    if (
      content.coursewareBaseUrl &&
      content.coursewareBaseUrl ===
        preferredUnipusCoursewareBaseUrl(
          resourceId,
          content.classId,
          courseInstanceId,
          observation.coursewareBaseUrl
        )
    )
      content.routeRevision = ++this.observedRouteRevision
    const changedBase = savedBase !== content.coursewareBaseUrl
    remember(this.observedCourseContent, key, content, MAX_OBSERVED_RESOURCES)
    if (!content.outline && !changedBase) return

    const { primary, instances } = courseResourceInstances(course)
    const changedInstance = instances.get(resourceId) !== courseInstanceId
    instances.set(resourceId, courseInstanceId)
    const coursewareUrls = preferredCoursewareBases(course.clazzId, instances, savedUrls)
    if (content.coursewareBaseUrl) coursewareUrls.set(resourceId, content.coursewareBaseUrl)
    else coursewareUrls.delete(resourceId)

    const updated = store.runInTransaction(() => {
      const storedChapters: UnipusChapter[] = store
        .listChapters(course.id)
        .flatMap((chapter) =>
          chapter.source === 'unipus' &&
          chapter.externalId?.startsWith(`unipus:unit:${resourceId}:`)
            ? [{ ...chapter, source: 'unipus', externalId: chapter.externalId, points: [] }]
            : []
        )
      const chapters = content.outline
        ? mergeUnipusCourseContent(
            { ...content, outline: content.outline },
            {
              courseResourceId: resourceId,
              courseInstanceId,
              classId: content.classId,
              coursewareBaseUrl: content.coursewareBaseUrl
            },
            storedChapters.map((chapter) => ({ ...chapter, sections: [] })),
            changedBase ? undefined : observation.unitId
          ).filter((chapter) => chapter.sections?.length)
        : content.coursewareBaseUrl
          ? storedChapters.map((chapter) => ({
              ...applyCoursewareBase(chapter, content.classId, instances, coursewareUrls),
              coursewareRouteOnly: true
            }))
          : []
      if (chapters.length === 0 && !changedBase) return false

      if (changedBase || changedInstance) {
        store.updateUnipusCourseLearningProgress(
          course.id,
          learningProgressWithInstances(
            course.learningProgress ?? {
              finishedPoints: null,
              totalPoints: null,
              continueStudyUrl: null
            },
            primary,
            instances,
            coursewareUrls
          )
        )
      }
      for (const chapter of chapters) store.upsertUnipusChapter({ ...chapter, courseId: course.id })
      return true
    })
    if (updated) this.options.onDataUpdated?.({ phase: 'chapters' })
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
    const recover = (): void => {
      const pending = this.pendingViewRecovery
      this.pendingViewRecovery = null
      if (pending) this.handleViewSessionReady(pending)
    }
    void result.then(recover, recover)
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

  private assertAuthGeneration(generation: number): void {
    if (generation !== this.authGeneration)
      throw new DOMException('Unipus auth verification superseded', 'AbortError')
  }

  private async verifySession(signal: AbortSignal): Promise<UnipusAuthContext | null> {
    const generation = this.authGeneration
    const accept = (auth: UnipusAuthContext): UnipusAuthContext => {
      signal.throwIfAborted()
      this.assertAuthGeneration(generation)
      return this.acceptVerifiedAuth(auth)
    }
    const existing = this.activeAuth()
    let rejectedRt: string | null = null
    const { portal, store } = this.options
    const auth = existing ?? (await portal.readUnipusCookieAuth(this.cachedSchoolId))
    signal.throwIfAborted()
    this.assertAuthGeneration(generation)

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
        this.assertAuthGeneration(generation)
        if (verified) return accept(auth)
      }

      if (
        existing?.refreshToken &&
        (existing.refreshTokenExpire == null || existing.refreshTokenExpire > Date.now())
      ) {
        try {
          return accept(await this.renewJwt(existing, signal))
        } catch (error) {
          signal.throwIfAborted()
          this.assertAuthGeneration(generation)
          if (
            !this.status.accountBound ||
            !isUnipusAuthExpired(error) ||
            isUnipusAuthInterrupted(error)
          )
            throw error
          // The browser may already have rotated the rejected token. Do not retry it.
          rejectedRt = existing.refreshToken
        }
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

    // The portal only reads the embedded view on an official auth context page.
    const viewAuth = await portal.readUnipusAuthContext('view', this.cachedSchoolId)
    signal.throwIfAborted()
    this.assertAuthGeneration(generation)
    if (viewAuth) {
      try {
        return accept(await this.verifyPortalAuth(viewAuth, signal, true, rejectedRt))
      } catch (error) {
        signal.throwIfAborted()
        if (!isUnipusAuthExpired(error) || isUnipusAuthInterrupted(error)) throw error
      }
    }

    const restored = await portal.restoreUnipusSessionViaPortal(this.cachedSchoolId, signal)
    signal.throwIfAborted()
    this.assertAuthGeneration(generation)
    if (restored.status !== 'ok') {
      if (restored.status === 'interactive') throw unipusAuthExpired(true)
      throw unipusAuthUnavailable()
    }
    if (restored.auth.refreshTokenExpire != null && restored.auth.refreshTokenExpire <= Date.now())
      throw unipusAuthExpired()
    return accept(await this.verifyPortalAuth(restored.auth, signal, true, rejectedRt))
  }

  private async verifyPortalAuth(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    writeCookie = true,
    rejectedRt: string | null = null
  ): Promise<UnipusAuthContext> {
    if (auth.jwtExpire !== null && auth.jwtExpire <= Date.now() + UNIPUS_RESTORE_JWT_MARGIN_MS) {
      if (rejectedRt && auth.refreshToken === rejectedRt) throw unipusAuthExpired()
      return this.renewJwt(auth, signal, writeCookie)
    }
    await this.verify(auth, signal)
    return auth
  }

  private async renewJwt(
    auth: UnipusAuthContext,
    signal: AbortSignal,
    writeCookie = true
  ): Promise<UnipusAuthContext> {
    const generation = this.authGeneration
    const { client, portal, store } = this.options
    const { refreshToken, refreshTokenExpire } = auth
    signal.throwIfAborted()
    store.assertUnipusAccount(auth.openId)
    if (!refreshToken || (refreshTokenExpire != null && refreshTokenExpire <= Date.now()))
      throw unipusAuthExpired()
    const refreshed = await client.refreshJwt(refreshToken, signal)
    signal.throwIfAborted()
    this.assertAuthGeneration(generation)
    if (refreshed.status === 'retryable') throw unipusAuthUnavailable()
    if (refreshed.status !== 'ok') throw unipusAuthExpired(refreshed.status === 'interactive')
    const claims = parseUnipusCookieAuth({ value: refreshed.jwt }, auth.schoolId)
    if (!claims) throw unipusAuthUnavailable()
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
    this.assertAuthGeneration(generation)
    if (writeCookie)
      await portal.syncUnipusJwtCookie(renewed.authorization, jwtExpire).catch(() => undefined)
    signal.throwIfAborted()
    return renewed
  }

  private acceptVerifiedAuth(
    auth: UnipusAuthContext,
    patch: Partial<UnipusSessionStatus> = {}
  ): UnipusAuthContext {
    this.update(
      {
        authState: 'authenticated',
        checkedAt: new Date().toISOString(),
        displayName: auth.displayName,
        school: auth.schoolName,
        ...patch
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
    else this.update({ message: AUTH_UNAVAILABLE_MESSAGE, checkedAt: new Date().toISOString() })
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
      const coursewareByCourse = new Map(
        this.options.store
          .listCourses()
          .filter((course) => course.source === 'unipus')
          .map((course) => [
            course.externalId,
            new Map(Object.entries(course.learningProgress?.courseResourceCoursewareUrls ?? {}))
          ])
      )
      const routeRevision = this.observedRouteRevision
      const result = await pullUnipusData({
        client: this.options.client,
        auth,
        signal,
        checkedAt: timestamp,
        onProgress: progress,
        getCoursewareBaseUrl: (courseExternalId, resourceId) =>
          coursewareByCourse.get(courseExternalId)?.get(resourceId)
      })
      signal.throwIfAborted()
      if (result.succeeded === 0) {
        this.finishSync('failure', result.warnings, result.failed)
      } else {
        const beforeCommit = this.status
        try {
          this.options.store.runInTransaction(() => {
            const counts = this.persistData(auth, result.data, routeRevision, coursewareByCourse)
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

  private persistData(
    auth: UnipusAuthContext,
    data: UnipusSyncData,
    routeRevision: number,
    routesAtStart: ReadonlyMap<string | null, ReadonlyMap<string, string>>
  ): Partial<UnipusSessionStatus> {
    const { store } = this.options
    store.bindUnipusAccount(auth.openId)
    let syncedChapters = 0
    let syncedMaterials = 0
    for (const { course, chapters, materials, score } of data.courses) {
      const existing = store.findCourseByExternalId('unipus', course.externalId)
      const prior = existing?.learningProgress
      const { primary, instances } = courseResourceInstances(course)
      const priorInstances = existing ? courseResourceInstances(existing).instances : undefined
      const retained = new Map(priorInstances)
      for (const [resourceId, instanceId] of instances) retained.set(resourceId, instanceId)
      const live = new Map<string, string>()
      if (existing) {
        const before = routesAtStart.get(course.externalId)
        for (const [id, base] of Object.entries(prior?.courseResourceCoursewareUrls ?? {})) {
          const observed = this.observedCourseContent.get(`${existing.id}:${id}`)
          if (
            observed &&
            observed.routeRevision > routeRevision &&
            observed.instanceId === retained.get(id) &&
            observed.coursewareBaseUrl
          ) {
            live.set(id, observed.coursewareBaseUrl)
          } else if (before?.get(id) !== base && priorInstances?.get(id) === retained.get(id)) {
            live.set(id, base)
          }
        }
      }
      const coursewareUrls = preferredCoursewareBases(
        course.clazzId,
        retained,
        prior?.courseResourceCoursewareUrls,
        course.learningProgress.courseResourceCoursewareUrls,
        live
      )
      const { id } = store.upsertProviderCourse(
        {
          ...course,
          learningProgress: learningProgressWithInstances(
            {
              finishedPoints:
                course.learningProgress.finishedPoints ?? prior?.finishedPoints ?? null,
              totalPoints: course.learningProgress.totalPoints ?? prior?.totalPoints ?? null,
              continueStudyUrl:
                course.learningProgress.continueStudyUrl ??
                resolveUnipusPortalTargetUrl(prior?.continueStudyUrl, course.sourceUrl)
            },
            primary,
            retained,
            coursewareUrls
          )
        },
        'unipus'
      ).course
      for (const chapter of chapters) {
        store.upsertUnipusChapter({
          ...applyCoursewareBase(chapter, course.clazzId, retained, coursewareUrls),
          courseId: id
        })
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
