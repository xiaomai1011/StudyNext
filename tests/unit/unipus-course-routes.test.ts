import { describe, expect, it } from 'vitest'
import { resolveUnipusPortalTargetUrl } from '@shared/portal-url'
import {
  buildUnipusCoursewareUrl,
  isUnipusV3CourseInstanceId,
  preferredUnipusCoursewareBaseUrl,
  UNIPUS_CONTENT_ORIGIN,
  UNIPUS_IPUBLISH_COURSEWARE_PATH,
  UNIPUS_LEGACY_COURSEWARE_PATH,
  unipusCoursewareContext
} from '../../src/main/integrations/unipus/course-routes'
import {
  mergeUnipusCourseContent,
  parseUnipusContinueStudy,
  parseUnipusCourseOutline
} from '../../src/main/integrations/unipus/parsers'

const ipublish = UNIPUS_CONTENT_ORIGIN + UNIPUS_IPUBLISH_COURSEWARE_PATH
const exploration = UNIPUS_CONTENT_ORIGIN + UNIPUS_LEGACY_COURSEWARE_PATH
const instance = 'course-v3:fixture+book'
const route = `#/${instance}/courseware/u1/u1g1`
const fallback = 'https://uai.unipus.cn/app/cmgt/resource-detail/book'
const callback = 'https://uai.unipus.cn/app/cmgt/resource-detail/?backId=123'
const routing = `cid=9&theme=3264FA&aitutorialId=1&cloudCurriculaId=2&source=cloud&courseResourceId=book&sourceCallBackUrl=${encodeURIComponent(callback)}`

describe('Unipus courseware routes', () => {
  it('identifies both exact shells, keeping only validated non-secret launch selectors', () => {
    expect(isUnipusV3CourseInstanceId(instance)).toBe(true)
    expect(isUnipusV3CourseInstanceId('course-v3:bad/instance')).toBe(false)
    expect(isUnipusV3CourseInstanceId('course-v2:legacy')).toBe(false)
    const observed = unipusCoursewareContext(`${ipublish}?${routing}&jwt=fixture&invalid=3${route}`)
    expect(observed).toEqual({
      shell: 'ipublish',
      classId: '9',
      courseResourceId: 'book',
      courseInstanceId: instance,
      baseUrl: `${ipublish}?${routing}`
    })
    expect(unipusCoursewareContext(`${exploration}?cid=9&appid=116${route}`)).toMatchObject({
      shell: 'exploration',
      classId: '9',
      courseResourceId: null,
      baseUrl: `${exploration}?cid=9&appid=116`
    })
    expect(buildUnipusCoursewareUrl(observed?.baseUrl ?? '', instance, 'u1/u1g2')).toBe(
      `${ipublish}?${routing}#/${instance}/courseware/u1/u1g2`
    )
    expect(
      unipusCoursewareContext(
        `${ipublish}?cid=9&theme=a&theme=b&courseResourceId=a&courseResourceId=b${route}`
      )
    ).toMatchObject({ courseResourceId: null, baseUrl: `${ipublish}?cid=9` })
  })

  it.each([
    ipublish.replace('ucontent.unipus.cn', 'ucontent.unipus.cn.fixture.invalid') + '?cid=9',
    ipublish.replace('https://', 'https://user@') + '?cid=9',
    ipublish.replace('https:', 'http:') + '?cid=9',
    ipublish + '/?cid=9',
    ipublish + '?cid=9&cid=10',
    ipublish + '?cid=x%2F9',
    ipublish + '?courseResourceId=book'
  ])('rejects malformed courseware context %s', (base) => {
    expect(unipusCoursewareContext(base + route)).toBeNull()
    expect(buildUnipusCoursewareUrl(base, instance, 'u1')).toBeNull()
  })

  it.each(['../u1', 'u1//u2', '%2e%2e', 'u1?token=1', '/u1', 'u1#target'])(
    'rejects unsafe hash path %s',
    (path) => {
      expect(buildUnipusCoursewareUrl(`${ipublish}?cid=9`, instance, path)).toBeNull()
    }
  )

  it.each([
    'http://uai.unipus.cn/app/cmgt/resource-detail/',
    'https://user@uai.unipus.cn/app/cmgt/resource-detail/',
    'https://uai.unipus.cn.invalid/app/cmgt/resource-detail/',
    callback + '&session=fixture',
    callback + '&%2574oken=fixture',
    callback + '&x=Bearer%20fixture',
    callback + '&x=eyJhbGciOiJIUzI1NiJ9.e30.fixture',
    callback + '&x=https%3A%2F%2Fuai.unipus.cn%2F',
    callback + '&x=https%253A%252F%252Fuai.unipus.cn%252F',
    callback + '#/route?ticket=fixture'
  ])('drops an unsafe observed callback and rejects it in continue links: %s', (unsafe) => {
    const url = `${ipublish}?cid=9&sourceCallBackUrl=${encodeURIComponent(unsafe)}${route}`
    expect(unipusCoursewareContext(url)?.baseUrl).toBe(`${ipublish}?cid=9`)
    expect(parseUnipusContinueStudy({ continueStudyData: { url, unitId: 'u1' } })).toEqual({
      unitId: 'u1',
      launchContext: null,
      url: null
    })
  })

  it('allows an official callback exclusively on a textbook shell and drops unknown callback selectors', () => {
    const url = `${ipublish}?${routing}${route}`
    const parse = (url: string) =>
      parseUnipusContinueStudy({ continueStudyData: { url, path: 'u1/u1g1' } }).url
    expect(parse(url)).toBe(url)
    expect(
      parse(url.replace(ipublish, exploration).replace('course-v3:', 'course-v2:'))
    ).not.toBeNull()
    expect(parse(url.replace(UNIPUS_IPUBLISH_COURSEWARE_PATH, '/other.html'))).toBeNull()
    expect(parse(url.replace('sourceCallBackUrl', 'next'))).toBeNull()
    expect(
      parse(
        url.replace(encodeURIComponent(callback), encodeURIComponent(callback + '&unknown=value'))
      )
    ).toBe(url)
    expect(parse(fallback)).toBe(fallback)
  })

  it('requires ipublish for a 5.0 instance while still allowing legacy fallback for older instances', () => {
    const legacyBase = `${exploration}?cid=9&appid=116`
    const currentBase = `${ipublish}?cid=9&courseResourceId=book`
    const v2 = 'course-v2:fixture+book'

    expect(preferredUnipusCoursewareBaseUrl('book', '9', instance, legacyBase)).toBeNull()
    expect(preferredUnipusCoursewareBaseUrl('book', '9', instance, legacyBase, currentBase)).toBe(
      currentBase
    )
    expect(preferredUnipusCoursewareBaseUrl('book', '9', v2, legacyBase, currentBase)).toBe(
      currentBase
    )
    expect(preferredUnipusCoursewareBaseUrl('book', '9', v2, legacyBase)).toBe(legacyBase)
  })

  it('falls back to the resource page for 5.0 chapters and sections given only a legacy base', () => {
    const outline = parseUnipusCourseOutline({
      code: 0,
      course: {
        units: [
          {
            id: 'u1',
            title: 'Unit 1',
            nodes: [{ id: 'u1g1', title: 'Reading', tab_type: 'text' }]
          }
        ]
      }
    })
    if (!outline) throw new Error('missing fixture outline')

    expect(
      mergeUnipusCourseContent(
        { outline, courseProgress: null },
        {
          courseResourceId: 'book',
          courseInstanceId: instance,
          classId: '9',
          coursewareBaseUrl: `${exploration}?cid=9&appid=116`
        },
        []
      )
    ).toMatchObject([{ sourceUrl: fallback, sections: [{ sourceUrl: fallback }] }])
  })

  it('recovers pre-sync saved 5.0 links without changing working destinations', () => {
    expect(resolveUnipusPortalTargetUrl(`${exploration}?cid=9${route}`, fallback)).toBe(fallback)
    const working = `${ipublish}?${routing}${route}`
    expect(resolveUnipusPortalTargetUrl(working, fallback)).toBe(working)
    const legacy = `${exploration}?cid=9${route.replace('course-v3:', 'course-v2:')}`
    expect(resolveUnipusPortalTargetUrl(legacy, fallback)).toBe(legacy)
    expect(
      resolveUnipusPortalTargetUrl(
        `${exploration}?cid=9${route}`,
        fallback.replace('https://', 'http://')
      )
    ).toBe(`${exploration}?cid=9${route}`)
  })
})
