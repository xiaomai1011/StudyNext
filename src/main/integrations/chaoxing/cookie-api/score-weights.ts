import { buildChaoxingUrl, isNumericId, isPlatformToken } from './http'
import {
  asRecord,
  readFirstNumber,
  readFirstString,
  readNumberValue,
  readPercentage,
  readScore
} from './parse-utils'
import type {
  CourseScoreDetail,
  CourseScoreOverview,
  CourseScoreOverviewInput,
  CourseScoreWeight,
  CourseScoreWeightsPayload,
  CourseStudySummary,
  UnknownRecord
} from './types'

/**
 * 成绩构成 / 学生成绩明细（移动端接口）的地址构造、纯解析器与总览合并。
 */

const DEFAULT_SCORE_HOST = 'mooc1-api.chaoxing.com'

export function buildScoreWeightsUrl(
  courseId: string,
  classId: string,
  host: string = DEFAULT_SCORE_HOST
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  return buildChaoxingUrl(host, '/scoreAnalysis/phone/getweights', [
    ['courseid', courseId],
    ['clazzid', classId]
  ])
}

export function buildCourseDetailStdUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl(
    'mooc1-api.chaoxing.com',
    '/phone/moocAnalysis/coursedetails-std-client',
    [
      ['courseid', courseId],
      ['clazzid', classId],
      ['cpi', cpi ?? null]
    ]
  )
}

export function buildSelfScoreDetailUrl(
  courseId: string,
  classId: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/phone/moocanalysis/selfscoredetail', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['cpi', cpi ?? null]
  ])
}

export function buildStudyInfoUrl(
  courseId: string,
  classId: string,
  uid: string,
  cpi?: string | null
): string | null {
  if (!isNumericId(courseId) || !isNumericId(classId) || !isNumericId(uid)) return null
  if (cpi && !isPlatformToken(cpi)) return null
  return buildChaoxingUrl('mooc1-api.chaoxing.com', '/widget/userStudyInfo/studyInfo', [
    ['courseid', courseId],
    ['clazzid', classId],
    ['uid', uid],
    ['cpi', cpi ?? null]
  ])
}

const STUDY_SUMMARY_KEYS = [
  'attendanceCount',
  'absenceCount',
  'totalSignCount',
  'attendanceRate',
  'homeworkDone',
  'homeworkTotal',
  'homeworkAvgScore',
  'jobDone',
  'jobTotal',
  'jobRank',
  'studentCount'
] as const

/** 至少有一项真实数值时才算“有学习数据”，全 null 视为未知。 */
export function hasStudySummaryMetrics(
  summary: CourseStudySummary | null | undefined
): summary is CourseStudySummary {
  if (!summary) return false
  return STUDY_SUMMARY_KEYS.some((key) => summary[key] !== null)
}

const WEIGHT_FIELD_KEYS = [
  'weight',
  'weightPercent',
  'weightpercent',
  'proportion',
  'percent',
  'ratio',
  'rate',
  'percentage'
] as const

const WEIGHT_LABEL_KEYS = [
  'name',
  'title',
  'label',
  'weightName',
  'weightname',
  'itemName',
  'itemname',
  'typeName',
  'typename'
] as const

const WEIGHT_KEY_KEYS = ['key', 'id', 'code', 'type', 'itemKey', 'itemkey'] as const
const WEIGHT_EARNED_KEYS = [
  'score',
  'myScore',
  'myscore',
  'earnedScore',
  'earnedscore',
  'userScore',
  'userscore',
  'stuScore',
  'stuscore',
  'gotScore',
  'gotscore'
] as const
const WEIGHT_FULL_KEYS = [
  'fullScore',
  'fullscore',
  'totalScore',
  'totalscore',
  'maxScore',
  'maxscore',
  'scoreFull',
  'scorefull',
  'allScore'
] as const
const OVERALL_SCORE_KEYS = [
  'overallScore',
  'overallscore',
  'totalScore',
  'totalscore',
  'score',
  'myScore',
  'myscore',
  'averageScore',
  'averagescore',
  'avgScore'
] as const
const MAX_SCORE_KEYS = [
  'fullScore',
  'fullscore',
  'maxScore',
  'maxscore',
  'totalFullScore',
  'totalfullscore',
  'scoreFull',
  'scorefull'
] as const

function looksLikeWeightItem(record: UnknownRecord): boolean {
  return (
    readFirstNumber(record, WEIGHT_FIELD_KEYS) !== null ||
    readFirstNumber(record, WEIGHT_EARNED_KEYS) !== null ||
    readFirstString(record, WEIGHT_LABEL_KEYS) !== null
  )
}

function collectRecordArrays(value: unknown, depth: number, out: unknown[][]): void {
  if (depth > 4) return
  const record = asRecord(value)
  if (!record) return
  for (const key of [
    'data',
    'list',
    'weights',
    'weightList',
    'weightlist',
    'scoreList',
    'scorelist',
    'rows',
    'items',
    'result',
    'scoreDetail',
    'scoredetail'
  ] as const) {
    const child = record[key]
    if (Array.isArray(child)) {
      out.push(child)
    } else if (child !== undefined && child !== null) {
      collectRecordArrays(child, depth + 1, out)
    }
  }
}

function parseWeightItems(raw: unknown): CourseScoreWeight[] {
  const arrays: unknown[][] = []
  if (Array.isArray(raw)) arrays.push(raw)
  collectRecordArrays(raw, 0, arrays)

  for (const array of arrays) {
    const records: UnknownRecord[] = []
    for (const item of array) {
      const record = asRecord(item)
      if (record && looksLikeWeightItem(record)) records.push(record)
    }
    if (records.length === 0) continue
    const weights: CourseScoreWeight[] = []
    const seen = new Set<string>()
    records.forEach((record, index) => {
      const weightPercent = readPercentage(readFirstNumber(record, WEIGHT_FIELD_KEYS))
      if (weightPercent === null && readFirstNumber(record, WEIGHT_EARNED_KEYS) === null) return
      const label = readFirstString(record, WEIGHT_LABEL_KEYS) ?? ''
      const explicitKey = readFirstString(record, WEIGHT_KEY_KEYS)
      const key = explicitKey ?? (label ? `weight:${label}` : `weight:${index}`)
      if (seen.has(key)) return
      seen.add(key)
      weights.push({
        key,
        label: label || explicitKey || `成绩项 ${index + 1}`,
        weightPercent: weightPercent ?? 0,
        earnedScore: readScore(readFirstNumber(record, WEIGHT_EARNED_KEYS)),
        fullScore: readScore(readFirstNumber(record, WEIGHT_FULL_KEYS)),
        detail: readFirstString(record, [
          'detail',
          'desc',
          'description',
          'remark',
          'memo',
          'explain'
        ])
      })
    })
    if (weights.length > 0) return weights
  }
  return []
}

/**
 * 解析课程成绩构成（权重页）。
 * 字段命名在平台不同页面间并不统一（weight/proportion、name/title、
 * score/myScore、totalScore），这里只做保守映射；读不到就返回 null。
 */
export function parseScoreWeightsJson(raw: unknown): CourseScoreWeightsPayload | null {
  const root = asRecord(raw)
  if (!root) return null
  const inner = asRecord(root.data)
  const weights = parseWeightItems(raw)
  const overallScore =
    readScore(readFirstNumber(root, OVERALL_SCORE_KEYS)) ??
    readScore(inner ? readFirstNumber(inner, OVERALL_SCORE_KEYS) : null)
  const maxScore =
    readScore(readFirstNumber(root, MAX_SCORE_KEYS)) ??
    readScore(inner ? readFirstNumber(inner, MAX_SCORE_KEYS) : null)
  if (weights.length === 0 && overallScore === null && maxScore === null) return null
  return { weights, overallScore, maxScore }
}

function readRecords(raw: unknown): UnknownRecord[] {
  const records: UnknownRecord[] = []
  const root = asRecord(raw)
  if (!root) return records
  records.push(root)
  const queue: unknown[] = [root.data, root.result, root.score]
  const seen = new Set<unknown>()
  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined || next === null || seen.has(next)) continue
    seen.add(next)
    const record = asRecord(next)
    if (record) {
      records.push(record)
      queue.push(record.data, record.result, record.score, record.detail)
    }
  }
  return records
}

function readProgressPercent(value: unknown): number | null {
  const parsed = readNumberValue(value)
  if (parsed === null) return null
  const percent = parsed >= 0 && parsed <= 1 ? parsed * 100 : parsed
  if (!Number.isFinite(percent)) return null
  return Math.round(Math.min(100, Math.max(0, percent)) * 100) / 100
}

/**
 * 解析课程详情页（coursedetails-std-client）的总分/进度。
 * 只返回平台明确给出的数值；三项都没有时返回 null。
 */
export function parseCourseDetailStdJson(raw: unknown): CourseScoreDetail | null {
  const records = readRecords(raw)
  if (records.length === 0) return null
  let overallScore: number | null = null
  let maxScore: number | null = null
  let progressPercent: number | null = null
  for (const record of records) {
    if (overallScore === null) {
      overallScore = readScore(readFirstNumber(record, OVERALL_SCORE_KEYS))
    }
    if (maxScore === null) {
      maxScore = readScore(readFirstNumber(record, MAX_SCORE_KEYS))
    }
    if (progressPercent === null) {
      const rawProgress = record.progress ?? record.progressPercent ?? record.progresspercent
      progressPercent = readProgressPercent(
        rawProgress ?? readFirstNumber(record, ['schedule', 'completeRate', 'finishRate', 'rate'])
      )
    }
  }
  if (overallScore === null && maxScore === null && progressPercent === null) return null
  return { overallScore, maxScore, progressPercent }
}

/**
 * 解析学生成绩明细（selfscoredetail）。结构近似权重页，额外可能返回总分。
 */
export function parseSelfScoreDetailJson(raw: unknown): CourseScoreWeightsPayload | null {
  return parseScoreWeightsJson(raw)
}

/**
 * 合并权重、课程详情与成绩明细，生成 UI 可用的诚实总览。
 * 任何缺失项都写入 warnings，不根据权重反推分数。
 */
export function mergeCourseScoreOverview(input: CourseScoreOverviewInput): CourseScoreOverview {
  const weightsPayload = input.weights ?? null
  const selfPayload = input.selfDetail ?? null
  const detail = input.detail ?? null
  const studySummary = input.studySummary ?? null

  const primaryWeights = weightsPayload?.weights.length
    ? weightsPayload.weights
    : (selfPayload?.weights ?? [])
  const weights: CourseScoreWeight[] = []
  const seen = new Set<string>()
  for (const weight of primaryWeights) {
    if (seen.has(weight.key)) continue
    seen.add(weight.key)
    weights.push(weight)
  }

  const overallScore =
    weightsPayload?.overallScore ?? selfPayload?.overallScore ?? detail?.overallScore ?? null
  const maxScore = weightsPayload?.maxScore ?? selfPayload?.maxScore ?? detail?.maxScore ?? null
  const progressPercent = detail?.progressPercent ?? null

  const warnings: string[] = []
  const pushWarning = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }
  for (const warning of input.warnings ?? []) {
    const trimmed = warning.trim()
    if (trimmed) pushWarning(trimmed)
  }
  if (weights.length === 0) {
    pushWarning('未读取到成绩构成权重，部分课程可能未对学生开放该配置')
  } else if (weights.some((weight) => weight.weightPercent === 0)) {
    pushWarning('部分成绩构成项未返回权重比例')
  }
  if (overallScore === null) pushWarning('课程总评成绩暂未获取')
  if (progressPercent === null) pushWarning('课程学习进度暂未获取')

  let availability: CourseScoreOverview['availability']
  if (
    weights.length === 0 &&
    overallScore === null &&
    maxScore === null &&
    progressPercent === null &&
    !hasStudySummaryMetrics(studySummary)
  ) {
    availability = 'unavailable'
  } else if (warnings.length > 0 || overallScore === null || progressPercent === null) {
    availability = 'partial'
  } else {
    availability = 'ok'
  }

  return {
    courseKey: input.courseKey,
    availability,
    checkedAt: input.checkedAt,
    overallScore,
    maxScore,
    progressPercent,
    weights,
    warnings,
    studySummary
  }
}
