import { isAllowedPortalUrl, isUnipusAuthInterruptionUrl } from '@shared/portal-url'
import {
  isUnipusCourseInstanceId,
  SECRET_LINK_KEY,
  SECRET_LINK_VALUE,
  UNIPUS_CONTENT_ORIGIN,
  unipusCourseResourceId,
  unipusCoursewareContext
} from '../integrations/unipus/course-routes'
import type {
  UnipusCourseContentObservation,
  UnipusCourseContentRequest
} from '../integrations/unipus/types'

const MAX_BODY_BYTES = 4 * 1024 * 1024
const MAX_PENDING_REQUESTS = 64
const MAX_BODY_READS = 8

function matchCourseRequest(rawUrl: string): UnipusCourseContentRequest | null {
  if (!rawUrl.startsWith(`${UNIPUS_CONTENT_ORIGIN}/course/api/`)) return null
  try {
    const url = new URL(rawUrl)
    if (
      url.origin !== UNIPUS_CONTENT_ORIGIN ||
      url.username ||
      url.password ||
      url.hash ||
      [...url.searchParams].some(
        ([key, value]) => SECRET_LINK_KEY.test(key) || SECRET_LINK_VALUE.test(value)
      )
    )
      return null

    const outline = /^\/course\/api\/course\/([^/]+)\/default$/.exec(url.pathname)
    const progress =
      /^\/course\/api\/v2\/course_progress\/([^/]+)\/([^/]+)(?:\/([^/]+))?\/default\/$/.exec(
        url.pathname
      )
    const instance = outline?.[1] ?? progress?.[1]
    if (!instance) return null
    const courseInstanceId = decodeURIComponent(instance)
    if (!isUnipusCourseInstanceId(courseInstanceId)) return null
    if (outline) return { kind: 'outline', courseInstanceId }

    const openId = decodeURIComponent(progress?.[3] ?? progress?.[2] ?? '')
    if (!/^[A-Za-z0-9_.:@-]{1,160}$/.test(openId)) return null
    if (progress?.[3]) {
      const unitId = decodeURIComponent(progress[2] ?? '')
      if (!/^u\d+$/i.test(unitId) && !/^[A-Za-z0-9_-]{1,40}$/.test(unitId)) return null
      return { kind: 'unit_progress', courseInstanceId, openId, unitId }
    }
    return { kind: 'course_progress', courseInstanceId, openId }
  } catch {
    return null
  }
}

function pageContext(url: string): string {
  const resourceId = unipusCourseResourceId(url)
  if (resourceId) return `resource:${resourceId}`
  const courseware = unipusCoursewareContext(url)
  return courseware
    ? `courseware:${courseware.shell}:${courseware.classId}:${courseware.courseInstanceId}:${courseware.courseResourceId ?? ''}`
    : url
}

interface PendingRequest {
  route: UnipusCourseContentRequest
  requestUrl: string
  pageUrl: string
  responseOk: boolean
}

interface NetworkEventParams {
  requestId?: string
  request?: { url?: string; method?: string }
  response?: { url?: string; status?: number }
  encodedDataLength?: number
}

/** Best-effort observation of completed GETs; never intercept or change the page's requests. */
export function observeUnipusCourseContent(
  contents: Electron.WebContents,
  onObserved: (observation: UnipusCourseContentObservation) => void,
  onStopped: () => void
): (() => void) | null {
  let cdp: Electron.Debugger
  try {
    if (contents.isDestroyed()) return null
    cdp = contents.debugger
    if (cdp.isAttached()) return null
    cdp.attach('1.3')
  } catch {
    return null
  }

  const pending = new Map<string, PendingRequest>()
  let stopped = false
  let bodyReads = 0
  const onDetach = (): void => stop(false)
  const onDestroyed = (): void => stop()
  function stop(detach = true): void {
    if (stopped) return
    stopped = true
    pending.clear()
    cdp.off('message', onMessage)
    cdp.off('detach', onDetach)
    contents.off('destroyed', onDestroyed)
    try {
      if (detach && cdp.isAttached()) cdp.detach()
    } catch {
      // The debugger may already be gone with the view.
    }
    onStopped()
  }

  const isCurrent = (pageUrl: string): boolean => {
    if (stopped || contents.isDestroyed()) return false
    const current = contents.getURL()
    return !isUnipusAuthInterruptionUrl(current) && pageContext(current) === pageContext(pageUrl)
  }

  async function readBody(requestId: string, { route, pageUrl }: PendingRequest): Promise<void> {
    bodyReads += 1
    try {
      const response: { body?: unknown; base64Encoded?: boolean } = await cdp.sendCommand(
        'Network.getResponseBody',
        { requestId }
      )
      if (!isCurrent(pageUrl) || typeof response.body !== 'string') return
      let body = response.body
      if (response.base64Encoded) {
        if (body.length > 4 * Math.ceil(MAX_BODY_BYTES / 3)) return
        const decoded = Buffer.from(body, 'base64')
        if (decoded.length > MAX_BODY_BYTES) return
        body = decoded.toString('utf8')
      } else if (Buffer.byteLength(body, 'utf8') > MAX_BODY_BYTES) return

      const courseware = unipusCoursewareContext(pageUrl)
      onObserved({
        ...route,
        courseResourceId: unipusCourseResourceId(pageUrl) ?? courseware?.courseResourceId ?? null,
        coursewareBaseUrl:
          courseware?.courseInstanceId === route.courseInstanceId ? courseware.baseUrl : null,
        ...(courseware?.courseInstanceId === route.courseInstanceId
          ? { classId: courseware.classId }
          : {}),
        payload: JSON.parse(body) as unknown
      })
    } catch {
      // Missing, evicted or invalid responses must not interfere with browsing.
    } finally {
      bodyReads -= 1
    }
  }

  function onMessage(
    _event: Electron.Event,
    method: string,
    params: NetworkEventParams,
    sessionId: string
  ): void {
    const requestId = params?.requestId
    if (stopped || sessionId || !requestId) return
    if (method === 'Network.requestWillBeSent') {
      // CDP reuses the ID across redirects; require the final request itself to match.
      pending.delete(requestId)
      const requestUrl = params.request?.url
      if (params.request?.method !== 'GET' || !requestUrl) return
      const route = matchCourseRequest(requestUrl)
      if (!route || pending.size >= MAX_PENDING_REQUESTS || contents.isDestroyed()) return
      const pageUrl = contents.getURL()
      if (!isAllowedPortalUrl(pageUrl, 'unipus') || isUnipusAuthInterruptionUrl(pageUrl)) return
      pending.set(requestId, { route, requestUrl, pageUrl, responseOk: false })
      return
    }
    const request = pending.get(requestId)
    if (!request) return
    if (method === 'Network.responseReceived') {
      if (params.response?.status === 200 && params.response.url === request.requestUrl) {
        request.responseOk = true
      } else {
        pending.delete(requestId)
      }
    } else if (method === 'Network.loadingFailed') {
      pending.delete(requestId)
    } else if (method === 'Network.loadingFinished') {
      pending.delete(requestId)
      if (
        request.responseOk &&
        (params.encodedDataLength ?? 0) <= MAX_BODY_BYTES &&
        bodyReads < MAX_BODY_READS &&
        isCurrent(request.pageUrl)
      )
        void readBody(requestId, request)
    }
  }

  try {
    contents.once('destroyed', onDestroyed)
    cdp.once('detach', onDetach)
    cdp.on('message', onMessage)
    void cdp
      .sendCommand('Network.enable', {
        maxTotalBufferSize: 4 * MAX_BODY_BYTES,
        maxResourceBufferSize: MAX_BODY_BYTES
      })
      .catch(() => stop())
    return () => stop()
  } catch {
    stop()
    return null
  }
}
