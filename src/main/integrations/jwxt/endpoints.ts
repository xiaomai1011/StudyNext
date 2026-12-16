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

/** 强智（QZData /jsxsd）严格只读查询端点白名单。 */
export const QZDATA_ENDPOINTS = {
  home: ['GET', '/framework/xsMain.jsp', ''],
  schedule: ['GET', '/xskb/xskb_list.do', ''],
  schedulePost: ['POST', '/xskb/xskb_list.do', ''],
  grades: ['GET', '/kscj/cjcx_list', ''],
  gradesPost: ['POST', '/kscj/cjcx_list', ''],
  exams: ['GET', '/xsks/xsksap_list', ''],
  examsPost: ['POST', '/xsks/xsksap_list', ''],
  progress: ['GET', '/pyfa/topyfamx', ''],
  notices: ['GET', '/ggly/ysgg_query', ''],
  profile: ['GET', '/grxx/xsxx', '']
} as const

/** 青果（Kingosoft /jwweb）严格只读报表端点白名单。 */
export const KINGOSOFT_ENDPOINTS = {
  home: ['GET', '/MAINFRM.aspx', ''],
  menu: ['GET', '/sys/menu.aspx', ''],
  scheduleIndex: ['GET', '/znpk/Pri_StuSel.aspx', ''],
  schedule: ['GET', '/znpk/Pri_StuSel_rpt.aspx', ''],
  schedulePost: ['POST', '/znpk/Pri_StuSel_rpt.aspx', ''],
  gradesIndex: ['GET', '/xscj/Stu_MyScore.aspx', ''],
  grades: ['GET', '/xscj/Stu_MyScore_rpt.aspx', ''],
  gradesPost: ['POST', '/xscj/Stu_MyScore_rpt.aspx', ''],
  exams: ['GET', '/KSSW/stu_ksap_rpt.aspx', ''],
  examsPost: ['POST', '/KSSW/stu_ksap_rpt.aspx', ''],
  profile: ['GET', '/xsxj/Stu_MyInfo_RPT.aspx', '']
} as const

/** 树维（EAMS /eams）严格只读查询端点白名单。 */
export const EAMS_ENDPOINTS = {
  home: ['GET', '/homeExt.action', ''],
  homeFallback: ['GET', '/home.action', ''],
  scheduleIndex: ['GET', '/courseTableForStd.action', ''],
  schedule: ['POST', '/courseTableForStd!courseTable.action', ''],
  grades: ['GET', '/teach/grade/course/person!historyCourseGrade.action', 'projectType=MAJOR'],
  gradesFallback: ['GET', '/teach/grade/course/person!historyCourseGrade.action', ''],
  exams: ['GET', '/stdExamTable!examTable.action', ''],
  examsFallback: ['GET', '/stdExamTable.action', ''],
  progress: ['GET', '/myPlanCompl.action', ''],
  profile: ['GET', '/stdDetail.action', '']
} as const

const ZFSOFT_FORM_FIELDS: Readonly<Record<string, RegExp>> = {
  xnm: /^(?:\d{4})?$/,
  xqm: /^(?:3|12|16)?$/,
  kzlx: /^ck$/,
  _search: /^false$/,
  'queryModel.showCount': /^(?:100|200)$/,
  'queryModel.currentPage': /^(?:[1-9]|1\d|20)$/
}

const QZDATA_FORM_FIELDS: Readonly<Record<string, RegExp>> = {
  xnxq01id: /^(?:\d{4}-\d{4}-[123])?$/,
  kksj: /^(?:\d{4}-\d{4}-[123])?$/,
  kcxz: /^$/,
  kcmc: /^$/,
  xsfs: /^(?:all|max|min)?$/,
  zc: /^(?:[1-9]|[12]\d|30)?$/,
  sfFD: /^[01]?$/
}

const KINGOSOFT_FORM_FIELDS: Readonly<Record<string, RegExp>> = {
  Sel_XNXQ: /^(?:\d{4}[012])?$/,
  rad: /^[012]$/,
  px: /^[012]$/,
  SJ: /^[01]$/,
  txt_yzm: /^$/
}

const EAMS_FORM_FIELDS: Readonly<Record<string, RegExp>> = {
  ignoreHead: /^1$/,
  'setting.kind': /^std$/,
  startWeek: /^(?:[1-9]|[12]\d|30)?$/,
  'semester.id': /^\d{1,6}$/,
  ids: /^\d{1,12}$/,
  semesterId: /^\d{1,6}$/
}

function validateReadOnlyForm(
  body: string | undefined,
  allowedFields: Readonly<Record<string, RegExp>>
): URLSearchParams | null {
  if (!body) return null
  const form = new URLSearchParams(body)
  const fields = [...form.keys()]
  if (new Set(fields).size !== fields.length) return null
  const allSafe = [...form].every(
    ([key, value]) => Object.hasOwn(allowedFields, key) && allowedFields[key]?.test(value)
  )
  return allSafe ? form : null
}

function matchVendorEndpoints(
  basePathname: string,
  url: URL,
  init: JwxtFetchInit,
  endpoints: Record<string, readonly [string, string, string]>,
  allowedFields: Readonly<Record<string, RegExp>>,
  requireZfsoftQueryFlag = false
): boolean {
  const prefix = basePathname.replace(/\/$/, '')
  const method = init.method ?? 'GET'
  const endpoint = Object.values(endpoints).find(([epMethod, epPath, epQuery]) => {
    const expectedSearch = epQuery ? '?' + epQuery : ''
    return method === epMethod && url.pathname === prefix + epPath && url.search === expectedSearch
  })
  if (!endpoint) return false
  if (endpoint[0] === 'GET') return init.body === undefined
  const form = validateReadOnlyForm(init.body, allowedFields)
  if (!form) return false
  if (requireZfsoftQueryFlag) {
    return new URLSearchParams(url.search).get('doType') === 'query' || form.get('kzlx') === 'ck'
  }
  return true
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
  return (
    matchVendorEndpoints(base.pathname, url, init, ZFSOFT_ENDPOINTS, ZFSOFT_FORM_FIELDS, true) ||
    matchVendorEndpoints(base.pathname, url, init, QZDATA_ENDPOINTS, QZDATA_FORM_FIELDS) ||
    matchVendorEndpoints(base.pathname, url, init, KINGOSOFT_ENDPOINTS, KINGOSOFT_FORM_FIELDS) ||
    matchVendorEndpoints(base.pathname, url, init, EAMS_ENDPOINTS, EAMS_FORM_FIELDS)
  )
}
