import type { JwxtFetchInit } from './adapter'

export const ZFSOFT_ENDPOINTS = {
  term: ['GET', '/kbcx/xskbcx_cxXskbcxIndex.html', 'gnmkdm=N2151'],
  schedule: ['POST', '/kbcx/xskbcx_cxXsgrkb.html', 'gnmkdm=N2151'],
  scheduleFallback: ['POST', '/kbcx/xskbcx_cxXsKb.html', 'gnmkdm=N2151'],
  bellTimes: ['POST', '/kbcx/xskbcx_cxRjc.html', 'gnmkdm=N2151'],
  bellTimesGet: ['GET', '/kbcx/xskbcx_cxRjc.html', 'gnmkdm=N2151'],
  bellTimesFallback: ['POST', '/kbcx/cxRjc.html', 'gnmkdm=N2151'],
  bellTimesFallbackGet: ['GET', '/kbcx/cxRjc.html', 'gnmkdm=N2151'],
  grades: ['POST', '/cjcx/cjcx_cxXsgrcj.html', 'doType=query&gnmkdm=N305005'],
  gradesFallback: ['POST', '/cjcx/cjcx_cxDgXscj.html', 'doType=query&gnmkdm=N305005'],
  exams: ['POST', '/kwgl/kscx_cxXsksxxIndex.html', 'doType=query&gnmkdm=N358105'],
  examsAltGnmkdm: ['POST', '/kwgl/kscx_cxXsksxxIndex.html', 'doType=query&gnmkdm=N358110'],
  examsFallback: ['POST', '/kwgl/kscx_cxXsksxx.html', 'doType=query&gnmkdm=N358105'],
  progress: ['GET', '/xsxy/xsxyqk_cxXsxyqkIndex.html', 'gnmkdm=N105515'],
  progressQuery: ['POST', '/xsxy/xsxyqk_cxXsxyqkIndex.html', 'doType=query&gnmkdm=N105515'],
  progressFallback: ['POST', '/xsxy/xsxyqk_cxJxzxjhxfyqKcxx.html', 'doType=query&gnmkdm=N105515'],
  notices: ['GET', '/xtgl/index_cxNews.html', 'localeKey=zh_CN&gnmkdm=index'],
  adjustments: ['POST', '/kbcx/xskbcx_cxXstkxx.html', 'doType=query&gnmkdm=N2151'],
  profile: ['GET', '/xsxxxggl/xsgrxxwh_cxXsgrxx.html', 'gnmkdm=N100801']
} as const

const FORM_FIELDS: Readonly<Record<string, RegExp>> = {
  xnm: /^(?:\d{4})?$/,
  xqm: /^(?:3|12|16)?$/,
  kzlx: /^ck$/,
  _search: /^false$/,
  'queryModel.showCount': /^(?:100|200)$/,
  'queryModel.currentPage': /^(?:[1-9]|1\d|20)$/
}

export function isJwxtReadRequest(baseUrl: string, url: URL, init: JwxtFetchInit): boolean {
  const base = new URL(baseUrl)
  if (
    url.hostname !== base.hostname ||
    url.port !== base.port ||
    url.username ||
    url.password ||
    url.hash
  )
    return false
  const endpoint = Object.values(ZFSOFT_ENDPOINTS).find(
    ([method, path, query]) =>
      (init.method ?? 'GET') === method &&
      url.pathname === base.pathname.replace(/\/$/, '') + path &&
      url.search === '?' + query
  )
  if (!endpoint) return false
  if (endpoint[0] === 'GET') return init.body === undefined
  if (!init.body) return false
  const form = new URLSearchParams(init.body)
  const fields = [...form.keys()]
  if (
    new Set(fields).size !== fields.length ||
    ![...form].every(
      ([key, value]) => Object.hasOwn(FORM_FIELDS, key) && FORM_FIELDS[key]?.test(value)
    )
  )
    return false
  return new URLSearchParams(url.search).get('doType') === 'query' || form.get('kzlx') === 'ck'
}
