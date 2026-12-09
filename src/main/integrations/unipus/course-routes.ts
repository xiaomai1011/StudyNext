export const UNIPUS_CONTENT_ORIGIN = 'https://ucontent.unipus.cn'
export const UNIPUS_COURSEWARE_PATH = '/_explorationpc_default/pc.html'

export function isUnipusCourseInstanceId(value: string): boolean {
  return /^[A-Za-z0-9_.:+-]{1,180}$/.test(value) && value !== '.' && value !== '..'
}

export function unipusCourseResourceId(rawUrl: string | null): string | null {
  if (!rawUrl) return null
  try {
    const url = new URL(rawUrl)
    if (url.origin !== 'https://uai.unipus.cn' || url.username || url.password) return null
    return (
      /^\/app\/cmgt\/resource-detail\/([A-Za-z0-9_-]{1,100})\/?$/.exec(url.pathname)?.[1] ?? null
    )
  } catch {
    return null
  }
}

export function unipusCoursewareContext(
  rawUrl: string
): { courseInstanceId: string; classId: string } | null {
  try {
    const url = new URL(rawUrl)
    if (
      url.origin !== UNIPUS_CONTENT_ORIGIN ||
      url.pathname !== UNIPUS_COURSEWARE_PATH ||
      url.username ||
      url.password
    )
      return null
    const instance = /^#\/([^/]+)\/courseware(?:\/|$)/.exec(url.hash)?.[1]
    const [classId, duplicateClassId] = url.searchParams.getAll('cid')
    if (
      !instance ||
      !classId ||
      duplicateClassId !== undefined ||
      !/^[A-Za-z0-9_-]{1,100}$/.test(classId)
    )
      return null
    const courseInstanceId = decodeURIComponent(instance)
    return isUnipusCourseInstanceId(courseInstanceId) ? { courseInstanceId, classId } : null
  } catch {
    return null
  }
}
