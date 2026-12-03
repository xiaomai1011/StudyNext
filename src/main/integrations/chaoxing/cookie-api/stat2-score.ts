import {
  buildChaoxingUrl,
  ChaoxingCookieHttpRequester,
  extractPermissionDeniedMessage,
  isNumericId,
  isPlatformToken,
  mergeWarnings,
  throwIfAborted
} from './http'
import {
  asRecord,
  readAttribute,
  readFirstBoolean,
  readFirstNonNegativeInt,
  readFirstNumber,
  readFirstString,
  readNumberValue,
  readPercentage,
  readScore
} from './parse-utils'
import { hasStudySummaryMetrics } from './score-weights'
import type {
  ChaoxingCookieCallOptions,
  ChaoxingCourseScope,
  CourseScoreOverview,
  CourseScoreWeight,
  CourseScoreWeightsPayload,
  CourseStudySummary,
  UnknownRecord
} from './types'

/**
 * PC 学习数据统计（`stat2-ans.chaoxing.com`，无需移动端签名）：
 * 入口页 `pEnc` 提取、子接口 URL/表单构造、成绩与学习行为解析，以及隔离抓取流程。
 */

const STAT2_ANS_HOST = 'stat2-ans.chaoxing.com'
const STAT2_SIGN_URL = 'https://stat2-ans.chaoxing.com/stat2/study-data/sign'
const STAT2_PENC_PATTERN = /^[0-9a-f]{6,128}$/i
const STAT2_ENC_PATTERN = /^[A-Za-z0-9_\-+=/.]{1,512}$/

/** `stuenc` 在真实会话里可能长于 64 字符，先按常规 token 校验，再放宽长度上限。 */
function isStat2EncToken(value: string): boolean {
  if (isPlatformToken(value)) return true
  return STAT2_ENC_PATTERN.test(value)
}

function isStat2PEnc(value: string): boolean {
  return STAT2_PENC_PATTERN.test(value)
}

interface Stat2WeightField {
  /** `data.weight` 与 `data.score` 里的字段名。 */
  key: string
  label: string
  /** `data.score` 里对应的得分字段（默认与 key 相同）。 */
  scoreKey: string
}

const STAT2_WEIGHT_FIELDS: readonly Stat2WeightField[] = [
  { key: 'video', label: '章节任务点', scoreKey: 'video' },
  { key: 'ceyan', label: '章节测验', scoreKey: 'ceyan' },
  { key: 'work', label: '作业', scoreKey: 'work' },
  { key: 'test', label: '考试', scoreKey: 'test' },
  { key: 'attend', label: '签到', scoreKey: 'attend' },
  { key: 'bbs', label: '讨论', scoreKey: 'bbs' },
  { key: 'visitTime', label: '章节学习次数', scoreKey: 'visitTime' },
  { key: 'readTime', label: '阅读', scoreKey: 'readTime' },
  { key: 'active', label: '课堂互动', scoreKey: 'active' },
  { key: 'offline', label: '线下成绩', scoreKey: 'offline' },
  { key: 'pbl', label: '分组任务', scoreKey: 'pbl' },
  { key: 'liveTime', label: '直播', scoreKey: 'liveTime' },
  { key: 'onlineTime', label: '在线学习时长', scoreKey: 'onlineTime' },
  { key: 'aiEvaluate', label: 'AI实践', scoreKey: 'aiEvaluate' },
  { key: 'taskEngine', label: '任务引擎', scoreKey: 'taskEngineScore' }
]

function toUnknownArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) return []
  return value as unknown[]
}

/**
 * 权重字段是“百分数”（如 40 表示 40%），不能套用会把 1 放大成 100 的比例换算。
 * 超出 0–100 的值视为结构异常，直接丢弃而不是猜。
 */
function readStat2WeightPercent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0 || parsed > 100) return null
  return Math.round(parsed * 100) / 100
}

function stat2FullScore(weightPercent: number, maxScore: number | null): number | null {
  if (maxScore === null || maxScore <= 0) return null
  if (maxScore === 100) return weightPercent
  return Math.round(((maxScore * weightPercent) / 100) * 100) / 100
}

function stat2Percent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null || parsed < 0) return null
  return Math.round(Math.min(100, parsed) * 100) / 100
}

/**
 * `stat2-ans` 的 JSON 通常包一层 `{status, data}`，签到接口则直接返回扁平对象。
 * `status:false` 视为平台明确拒绝，交给调用方给出诚实提示。
 */
function stat2DataRecord(value: unknown): UnknownRecord | null {
  const root = asRecord(value)
  if (!root) return null
  if (readFirstBoolean(root, ['status']) === false) return null
  return asRecord(root.data) ?? root
}

/**
 * 课程页 HTML 里携带的 `t` / `enc` 用于打开 PC 学习数据页；该页 HTML 再给出 `pEnc`。
 * 这是普通页面参数，不涉及任何签名算法。
 */
export function buildStat2StudyDataIndexUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  t?: string | null,
  stuenc?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (t !== undefined && t !== null && t !== '' && !isPlatformToken(t)) return null
  if (stuenc !== undefined && stuenc !== null && stuenc !== '' && !isStat2EncToken(stuenc)) {
    return null
  }
  return buildChaoxingUrl(STAT2_ANS_HOST, '/study-data/index', [
    ['courseid', courseId],
    ['clazzid', clazzId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['t', t ?? null],
    ['stuenc', stuenc ?? null]
  ])
}

/** 从学习数据页 HTML 中读取 `pEnc`（input 元素或内联脚本均可）。 */
export function extractStat2PEnc(html: string): string | null {
  if (typeof html !== 'string' || html === '') return null
  const tags = html.match(/<input\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const id = (readAttribute(tag, 'id') ?? '').toLowerCase()
    const name = (readAttribute(tag, 'name') ?? '').toLowerCase()
    if (id !== 'penc' && name !== 'penc') continue
    const value = (readAttribute(tag, 'value') ?? '').trim()
    if (isStat2PEnc(value)) return value
  }
  const patterns: readonly RegExp[] = [
    /\bpEnc\s*=\s*['"]([^'"]+)['"]/i,
    /\bpEnc\s*:\s*['"]([^'"]+)['"]/i,
    /(?:id|name)\s*=\s*['"]pEnc['"][^>]*value\s*=\s*['"]([^'"]+)['"]/i,
    /value\s*=\s*['"]([0-9a-f]{6,128})['"][^>]*(?:id|name)\s*=\s*['"]pEnc['"]/i
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(html)
    const candidate = (match?.[1] ?? '').trim()
    if (isStat2PEnc(candidate)) return candidate
  }
  return null
}

export function buildStat2ScoreUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/score', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc],
    ['fromData', '1']
  ])
}

export function buildStat2JobUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/job', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc]
  ])
}

export function buildStat2WorkUrl(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): string | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  return buildChaoxingUrl(STAT2_ANS_HOST, '/stat2/study-data/work', [
    ['clazzid', clazzId],
    ['courseid', courseId],
    ['cpi', cpi === '' ? null : cpi],
    ['ut', 's'],
    ['pEnc', pEnc]
  ])
}

/** 签到统计是表单 POST，参数放在请求体里，地址本身不带查询串。 */
export function buildStat2SignUrl(): string {
  return STAT2_SIGN_URL
}

function buildStat2SignForm(
  courseId: string,
  clazzId: string,
  cpi: string,
  pEnc: string
): Record<string, string> | null {
  if (!isNumericId(courseId) || !isNumericId(clazzId)) return null
  if (cpi !== '' && !isPlatformToken(cpi)) return null
  if (!isStat2PEnc(pEnc)) return null
  const form: Record<string, string> = {
    clazzid: clazzId,
    courseid: courseId,
    ut: 's',
    pEnc
  }
  if (cpi !== '') form.cpi = cpi
  return form
}

/**
 * 解析 PC 学习数据页的成绩 JSON（`stat2/study-data/score`）。
 * - `showScore === false` 时总评分数视为未公开（null），但权重仍然如实保留。
 * - 只有 `data.weight` 里真正大于 0 的权重才算成绩构成项。
 * - `data.weightList` 仅在没有任何权重时作为兜底，其 `value` 是平台给出的
 *   该项得分而不是权重比例，因此不拿来编造百分比。
 */
export function parseStat2ScoreJson(
  raw: unknown
): (CourseScoreWeightsPayload & { showScore: boolean | null }) | null {
  const root = asRecord(raw)
  if (!root) return null
  if (readFirstBoolean(root, ['status']) === false) return null
  const data = asRecord(root.data) ?? root
  const scoreRecord = asRecord(data.score)
  const weightRecord = asRecord(data.weight)
  const showScore = readFirstBoolean(data, ['showScore', 'showscore'])
  const weightCount = weightRecord
    ? readFirstNumber(weightRecord, ['weightCount', 'weightcount'])
    : null
  const maxScore =
    weightCount !== null && weightCount > 0 ? Math.round(weightCount * 100) / 100 : null

  const weights: CourseScoreWeight[] = []
  const seen = new Set<string>()
  const pushWeight = (weight: CourseScoreWeight): void => {
    if (seen.has(weight.key)) return
    seen.add(weight.key)
    weights.push(weight)
  }

  if (weightRecord) {
    for (const field of STAT2_WEIGHT_FIELDS) {
      const weightPercent = readStat2WeightPercent(readFirstNumber(weightRecord, [field.key]))
      if (weightPercent === null || weightPercent <= 0) continue
      const label =
        field.key === 'offline'
          ? (readFirstString(weightRecord, ['offlineName', 'offlinename']) ?? field.label)
          : field.label
      pushWeight({
        key: `stat2:${field.key}`,
        label,
        weightPercent,
        earnedScore: scoreRecord ? readScore(scoreRecord[field.scoreKey]) : null,
        fullScore: stat2FullScore(weightPercent, maxScore),
        detail: null
      })
    }

    const customLists: ReadonlyArray<{ key: string; fallbackLabel: string }> = [
      { key: 'customWeightList', fallbackLabel: '自定义成绩项' },
      { key: 'offlineWeights', fallbackLabel: '线下成绩' }
    ]
    for (const list of customLists) {
      const items = toUnknownArray(weightRecord[list.key])
      items.forEach((item, index) => {
        const record = asRecord(item)
        if (!record) return
        const weightPercent = readStat2WeightPercent(
          readFirstNumber(record, ['value', 'weight', 'weightPercent', 'weightpercent', 'percent'])
        )
        if (weightPercent === null || weightPercent <= 0) return
        const name =
          readFirstString(record, ['name', 'title', 'label', 'weightName', 'weightname']) ??
          list.fallbackLabel
        pushWeight({
          key: `stat2:${list.key}:${name}:${index}`,
          label: name,
          weightPercent,
          earnedScore: readScore(readFirstNumber(record, ['score', 'myScore', 'myscore'])),
          fullScore: stat2FullScore(weightPercent, maxScore),
          detail: null
        })
      })
    }
  }

  if (weights.length === 0) {
    toUnknownArray(data.weightList).forEach((item, index) => {
      const record = asRecord(item)
      if (!record) return
      const label = readFirstString(record, ['name', 'title', 'label']) ?? `成绩项 ${index + 1}`
      const value = readScore(readFirstNumber(record, ['value', 'score', 'myScore']))
      if (value === null) return
      pushWeight({
        key: `stat2:weightList:${label}:${index}`,
        label,
        weightPercent: null,
        earnedScore: value,
        fullScore: null,
        detail: '平台仅返回该项得分，未返回权重比例'
      })
    })
  }

  const overallScore =
    showScore === false ? null : readScore(scoreRecord ? scoreRecord.score : null)
  if (weights.length === 0 && overallScore === null && maxScore === null && showScore !== false) {
    return null
  }
  return { weights, overallScore, maxScore, showScore }
}

function stat2HomeworkAverage(workScore: number | null, receivedNum: number | null): number | null {
  if (workScore === null) return null
  if (receivedNum !== null && receivedNum > 0) return workScore
  if (receivedNum === null && workScore > 0) return workScore
  return null
}

/**
 * 汇总任务点（job）、作业（work）与签到（sign）三个接口。
 *
 * 诚实 0 任务点规则：只有 `publishJobNum > 0` 时才用 `jobPer` / `jobFinishRate`
 * 计算学习进度；没有任务点时进度必须是 null，绝不显示假的 0%。
 */
export function parseStat2StudySummary(input: {
  job?: unknown
  work?: unknown
  sign?: unknown
}): { progressPercent: number | null; summary: CourseStudySummary } | null {
  const job = stat2DataRecord(input.job)
  const work = stat2DataRecord(input.work)
  const sign = stat2DataRecord(input.sign)

  const jobTotal = job ? readFirstNonNegativeInt(job, ['publishJobNum', 'publishjobnum']) : null
  const jobPer = job ? stat2Percent(readFirstNumber(job, ['jobPer', 'jobper'])) : null
  const jobFinishRate = job
    ? readPercentage(readFirstNumber(job, ['jobFinishRate', 'jobfinishrate']))
    : null
  const progressPercent = jobTotal !== null && jobTotal > 0 ? (jobPer ?? jobFinishRate) : null

  const receivedNum = work ? readFirstNonNegativeInt(work, ['receivedNum', 'receivednum']) : null
  const finishCount = work ? readFirstNonNegativeInt(work, ['finishCount', 'finishcount']) : null
  const workScore = work ? readScore(work.workScore) : null

  const summary: CourseStudySummary = {
    attendanceCount: sign
      ? readFirstNonNegativeInt(sign, ['attendanceCount', 'attendancecount'])
      : null,
    absenceCount: sign ? readFirstNonNegativeInt(sign, ['absenceCount', 'absencecount']) : null,
    totalSignCount: sign ? readFirstNonNegativeInt(sign, ['allCount', 'allcount']) : null,
    attendanceRate: sign ? stat2Percent(readFirstNumber(sign, ['signPer', 'signper'])) : null,
    homeworkDone: finishCount,
    homeworkTotal: receivedNum,
    homeworkAvgScore: stat2HomeworkAverage(workScore, receivedNum),
    jobDone: job ? readFirstNonNegativeInt(job, ['job']) : null,
    jobTotal,
    jobRank: job ? readFirstNonNegativeInt(job, ['jobRank', 'jobrank']) : null,
    studentCount: job ? readFirstNonNegativeInt(job, ['studentCount', 'studentcount']) : null
  }

  if (!hasStudySummaryMetrics(summary) && progressPercent === null) return null
  return { progressPercent, summary }
}

/**
 * 单个 stat2 子接口的隔离请求：任何失败（含传输异常、非 JSON、结构未识别）
 * 都只返回一条 warning，不影响其他子接口已经拿到的数据。
 */
async function getStat2Json<T>(
  requester: ChaoxingCookieHttpRequester,
  url: string | null,
  form: Record<string, string> | undefined,
  label: string,
  options: ChaoxingCookieCallOptions,
  parse: (raw: unknown) => T | null
): Promise<{ value: T | null; warning: string | null }> {
  if (!url) return { value: null, warning: `${label}地址无效` }
  if (form !== undefined && !requester.hasPostForm()) {
    return { value: null, warning: `${label}需要 POST 表单请求，当前会话传输不支持` }
  }
  try {
    const response = await requester.request(url, form, label, options, 'json')
    if (!response.ok || response.body === null) {
      return { value: null, warning: response.warnings[0] ?? `${label}暂未获取` }
    }
    let payload: unknown
    try {
      payload = JSON.parse(response.body)
    } catch {
      return { value: null, warning: `${label}响应不是有效 JSON` }
    }
    const value = parse(payload)
    if (value === null) {
      const deniedMessage = extractPermissionDeniedMessage(payload)
      return {
        value: null,
        warning: deniedMessage
          ? `${label}暂未对当前 Web 会话开放（${deniedMessage}），可在官方页面查看`
          : `${label}响应结构未识别`
      }
    }
    return { value, warning: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : '请求失败'
    return { value: null, warning: `${label}请求失败：${message}` }
  }
}

/**
 * 通过 PC 学习数据页（`stat2-ans.chaoxing.com`）读取成绩构成与学习统计。
 *
 * 流程（全部只读，无任何签名算法）：
 * 1. 打开 `/study-data/index`，从 HTML 里读出页面自己的 `pEnc`；
 * 2. 用同源 `Referer` 分别请求 score / job / work / sign；
 * 3. 任何一个子接口失败都只影响它自己，不会丢弃其他已成功的数据。
 *
 * 入口页或 `pEnc` 缺失时返回 null；其余情况返回诚实的 overview。
 */
export async function fetchStat2PcStudyDataOverview(
  requester: ChaoxingCookieHttpRequester,
  scope: ChaoxingCourseScope & { t?: string | null; stuenc?: string | null },
  options: ChaoxingCookieCallOptions = {}
): Promise<CourseScoreOverview | null> {
  throwIfAborted(options.signal)
  const cpi = scope.cpi ?? ''
  const indexUrl = buildStat2StudyDataIndexUrl(
    scope.courseId,
    scope.clazzId,
    cpi,
    scope.t ?? null,
    scope.stuenc ?? null
  )
  if (!indexUrl) return null

  const indexResponse = await requester.request(
    indexUrl,
    undefined,
    '学习数据入口',
    options,
    'text'
  )
  throwIfAborted(options.signal)
  if (!indexResponse.ok || indexResponse.body === null) return null
  const pEnc = extractStat2PEnc(indexResponse.body)
  if (!pEnc) return null

  const subOptions: ChaoxingCookieCallOptions = {
    referer: indexUrl,
    ...(options.signal ? { signal: options.signal } : {})
  }

  const scoreResult = await getStat2Json(
    requester,
    buildStat2ScoreUrl(scope.courseId, scope.clazzId, cpi, pEnc),
    undefined,
    '成绩构成',
    subOptions,
    parseStat2ScoreJson
  )
  throwIfAborted(options.signal)
  const jobResult = await getStat2Json(
    requester,
    buildStat2JobUrl(scope.courseId, scope.clazzId, cpi, pEnc),
    undefined,
    '任务点统计',
    subOptions,
    (raw) => stat2DataRecord(raw)
  )
  throwIfAborted(options.signal)
  const workResult = await getStat2Json(
    requester,
    buildStat2WorkUrl(scope.courseId, scope.clazzId, cpi, pEnc),
    undefined,
    '作业统计',
    subOptions,
    (raw) => stat2DataRecord(raw)
  )
  throwIfAborted(options.signal)
  const signForm = buildStat2SignForm(scope.courseId, scope.clazzId, cpi, pEnc)
  const signResult =
    signForm === null
      ? { value: null, warning: '签到统计请求参数无效' }
      : await getStat2Json(
          requester,
          buildStat2SignUrl(),
          signForm,
          '签到统计',
          subOptions,
          (raw) => stat2DataRecord(raw)
        )
  throwIfAborted(options.signal)

  const study = parseStat2StudySummary({
    job: jobResult.value,
    work: workResult.value,
    sign: signResult.value
  })
  const studySummary = study && hasStudySummaryMetrics(study.summary) ? study.summary : null
  const weights = scoreResult.value?.weights ?? []
  const scoreHidden = scoreResult.value?.showScore === false
  const overallScore = scoreHidden ? null : (scoreResult.value?.overallScore ?? null)
  const maxScore = scoreResult.value?.maxScore ?? null
  const progressPercent = study?.progressPercent ?? null

  const warnings = mergeWarnings(
    [scoreResult.warning, jobResult.warning, workResult.warning, signResult.warning].filter(
      (warning): warning is string => warning !== null
    )
  )
  const pushWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }
  if (scoreHidden) {
    pushWarning('教师暂未向学生公开本课程总评分数')
  } else if (overallScore === null) {
    pushWarning('课程总评成绩暂未获取')
  }
  if (weights.length === 0) {
    pushWarning('未读取到成绩构成权重，部分课程可能未对学生开放该配置')
  }
  if (progressPercent === null) {
    pushWarning(
      studySummary?.jobTotal === 0 ? '本课程暂无任务点，学习进度不适用' : '课程学习进度暂未获取'
    )
  }

  const hasAnyData =
    scoreHidden ||
    weights.length > 0 ||
    overallScore !== null ||
    maxScore !== null ||
    progressPercent !== null ||
    studySummary !== null

  let availability: CourseScoreOverview['availability']
  if (!hasAnyData) {
    availability = 'unavailable'
  } else if (warnings.length > 0 || overallScore === null || progressPercent === null) {
    availability = 'partial'
  } else {
    availability = 'ok'
  }

  return {
    courseKey: `${scope.courseId}:${scope.clazzId}`,
    availability,
    checkedAt: new Date(requester.now()).toISOString(),
    overallScore,
    maxScore,
    progressPercent,
    weights,
    warnings,
    ...(scoreHidden ? { scoreHidden: true } : {}),
    studySummary
  }
}
