import type { ChaoxingChapterList, ChaoxingExamRecord, ChaoxingNoticeRecord } from './parsers'
import { buildAnanasStatusUrl, parseAnanasPdfStatus } from './cookie-api/ananas-pdf'
import {
  buildChapterGearUrl,
  buildKnowledgeNodeUrl,
  buildNodeJobStatusForm,
  buildNodeJobStatusUrl,
  mergeNodeJobStatusIntoChapters,
  parseChapterGearJson,
  parseNodeJobStatusJson
} from './cookie-api/chapters'
import {
  ANANAS_PDF_REFERER,
  ChaoxingCookieHttpRequester,
  emptyResult,
  mergeWarnings
} from './cookie-api/http'
import {
  buildMobileExamListUrl,
  buildMobileWorkListUrl,
  parseMobileExamListHtml,
  parseMobileWorkListHtml
} from './cookie-api/mobile-lists'
import {
  buildCourseMessagesUrl,
  buildSemesterListUrl,
  buildTaskStatusUrl,
  buildWorkExamRedpointUrl,
  parseCourseMessagesJson,
  parseSemesterListJson,
  parseTaskStatusJson,
  parseWorkExamRedpointJson
} from './cookie-api/notices-probes'
import {
  buildCourseDetailStdUrl,
  buildScoreWeightsUrl,
  buildSelfScoreDetailUrl,
  buildStudyInfoUrl,
  hasStudySummaryMetrics,
  mergeCourseScoreOverview,
  parseCourseDetailStdJson,
  parseScoreWeightsJson,
  parseSelfScoreDetailJson
} from './cookie-api/score-weights'
import {
  buildStat2JobUrl,
  buildStat2ScoreUrl,
  buildStat2SignUrl,
  buildStat2StudyDataIndexUrl,
  buildStat2WorkUrl,
  extractStat2PEnc,
  fetchStat2PcStudyDataOverview,
  parseStat2ScoreJson,
  parseStat2StudySummary
} from './cookie-api/stat2-score'
import type {
  AnanasPdfStatus,
  AnanasPdfStatusKind,
  ChaoxingCookieApiClientOptions,
  ChaoxingCookieCallOptions,
  ChaoxingCookieHttpResponse,
  ChaoxingCookieRequestOptions,
  ChaoxingCookieResult,
  ChaoxingCookieTransport,
  ChaoxingCourseMessageOptions,
  ChaoxingCourseScope,
  ChaoxingMobileWorkRecord,
  ChaoxingNodeJobStatus,
  ChaoxingSemesterRecord,
  ChaoxingTaskStatus,
  CourseScoreDetail,
  CourseScoreOverview,
  CourseScoreOverviewInput,
  CourseScoreWeight,
  CourseScoreWeightsPayload,
  CourseStudySummary,
  NodeJobStatusQuery
} from './cookie-api/types'

/**
 * 学习通「Cookie 只读」协议层。
 *
 * 边界（必须保持）：
 * - 只使用用户本人 Portal 会话里的 Cookie，通过已有会话传输发送只读 GET/表单 POST。
 * - 不实现任何签名算法（inf_enc / cxsign / RSA / MD5 盐），不提交签到，不绕过验证码，
 *   不伪造设备指纹，不上报视频/文档学习进度。
 * - 所有解析器都是纯函数：结构不认识时返回 null / 空数组 / 空 Map，让上层回退到
 *   官方页面解析或显示“未同步”，绝不编造成绩、权重或章节完成度。
 * - 只允许 HTTPS 的 chaoxing.com / xuexitong.com（及其子域）地址。
 *
 * 该文件只依赖 @shared 纯函数与 parsers.ts 的类型，不依赖 electron，
 * 因此可以在 node 环境下用假传输做单元测试。
 */

export type {
  AnanasPdfStatus,
  AnanasPdfStatusKind,
  ChaoxingCookieApiClientOptions,
  ChaoxingCookieCallOptions,
  ChaoxingCookieHttpResponse,
  ChaoxingCookieRequestOptions,
  ChaoxingCookieResult,
  ChaoxingCookieTransport,
  ChaoxingCourseMessageOptions,
  ChaoxingCourseScope,
  ChaoxingMobileWorkRecord,
  ChaoxingNodeJobStatus,
  ChaoxingSemesterRecord,
  ChaoxingTaskStatus,
  CourseScoreDetail,
  CourseScoreOverview,
  CourseScoreOverviewInput,
  CourseScoreWeight,
  CourseScoreWeightsPayload,
  CourseStudySummary,
  NodeJobStatusQuery
}

export {
  buildAnanasStatusUrl,
  buildChapterGearUrl,
  buildCourseDetailStdUrl,
  buildCourseMessagesUrl,
  buildKnowledgeNodeUrl,
  buildMobileExamListUrl,
  buildMobileWorkListUrl,
  buildNodeJobStatusForm,
  buildNodeJobStatusUrl,
  buildScoreWeightsUrl,
  buildSelfScoreDetailUrl,
  buildSemesterListUrl,
  buildStat2JobUrl,
  buildStat2ScoreUrl,
  buildStat2SignUrl,
  buildStat2StudyDataIndexUrl,
  buildStat2WorkUrl,
  buildStudyInfoUrl,
  buildTaskStatusUrl,
  buildWorkExamRedpointUrl,
  extractStat2PEnc,
  hasStudySummaryMetrics,
  mergeCourseScoreOverview,
  mergeNodeJobStatusIntoChapters,
  parseAnanasPdfStatus,
  parseChapterGearJson,
  parseCourseDetailStdJson,
  parseCourseMessagesJson,
  parseMobileExamListHtml,
  parseMobileWorkListHtml,
  parseNodeJobStatusJson,
  parseScoreWeightsJson,
  parseSelfScoreDetailJson,
  parseSemesterListJson,
  parseStat2ScoreJson,
  parseStat2StudySummary,
  parseTaskStatusJson,
  parseWorkExamRedpointJson
}

/**
 * 只读 Cookie 客户端。所有方法都不抛异常：失败以 `ok:false` + warnings 返回，
 * 让 UI 能显示诚实的“未同步/不可用”状态。
 */
export class ChaoxingCookieApiClient {
  private readonly requester: ChaoxingCookieHttpRequester

  constructor(transport: ChaoxingCookieTransport, options: ChaoxingCookieApiClientOptions = {}) {
    this.requester = new ChaoxingCookieHttpRequester(transport, options)
  }

  async fetchChapterGear(
    clazzId: string,
    cpi?: string | null,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingChapterList>> {
    const url = buildChapterGearUrl(clazzId, cpi)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseChapterGearJson, '章节结构', options)
  }

  async fetchKnowledgeNode(
    knowledgeId: string,
    courseId: string,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingChapterList>> {
    const url = buildKnowledgeNodeUrl(knowledgeId, courseId)
    if (!url) return emptyResult(['知识点 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseChapterGearJson, '知识点结构', options)
  }

  async fetchNodeJobStatusForCourse(
    scope: ChaoxingCourseScope & { userId: string },
    nodeIds: readonly string[],
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<Map<string, ChaoxingNodeJobStatus>>> {
    const form = buildNodeJobStatusForm({
      nodes: nodeIds,
      cpi: scope.cpi ?? '',
      userId: scope.userId,
      clazzId: scope.clazzId,
      courseId: scope.courseId
    })
    if (!form) return emptyResult(['节点任务点请求参数无效，已拒绝请求'])
    return this.requester.postFormJson(
      buildNodeJobStatusUrl(),
      form,
      parseNodeJobStatusJson,
      '任务点状态',
      options
    )
  }

  async fetchAnanasPdfStatus(
    objectId: string,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<AnanasPdfStatus>> {
    const url = buildAnanasStatusUrl(objectId)
    if (!url) return emptyResult(['文档 objectId 无效，已拒绝请求'])
    return this.requester.getJson(url, (raw) => parseAnanasPdfStatus(raw, objectId), '文档状态', {
      ...options,
      referer: options.referer ?? ANANAS_PDF_REFERER
    })
  }

  async fetchScoreWeights(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions & { host?: string } = {}
  ): Promise<ChaoxingCookieResult<CourseScoreWeightsPayload>> {
    const url = buildScoreWeightsUrl(scope.courseId, scope.clazzId, options.host)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseScoreWeightsJson, '成绩权重', options)
  }

  async fetchCourseDetailStd(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreDetail>> {
    const url = buildCourseDetailStdUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseCourseDetailStdJson, '课程总分', options)
  }

  async fetchSelfScoreDetail(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreWeightsPayload>> {
    const url = buildSelfScoreDetailUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseSelfScoreDetailJson, '成绩明细', options)
  }

  async fetchStudyInfo(
    scope: ChaoxingCourseScope & { userId: string },
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<CourseScoreDetail>> {
    const url = buildStudyInfoUrl(scope.courseId, scope.clazzId, scope.userId, scope.cpi)
    if (!url) return emptyResult(['课程或用户 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseCourseDetailStdJson, '学习进度', options)
  }

  /**
   * 通过 PC 学习数据页（`stat2-ans.chaoxing.com`）读取成绩构成与学习统计。
   * 入口页或 `pEnc` 缺失时返回 null；其余情况返回诚实的 overview。
   */
  async fetchPcStudyDataOverview(
    scope: ChaoxingCourseScope & { t?: string | null; stuenc?: string | null },
    options: ChaoxingCookieCallOptions = {}
  ): Promise<CourseScoreOverview | null> {
    return fetchStat2PcStudyDataOverview(this.requester, scope, options)
  }

  async fetchCourseMessages(
    scope: ChaoxingCourseScope,
    options: ChaoxingCourseMessageOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingNoticeRecord[]>> {
    const url = buildCourseMessagesUrl(scope.clazzId, options.limit, options.offset)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    const result = await this.requester.getJson(
      url,
      (raw) => {
        const notices = parseCourseMessagesJson(raw, scope.courseName)
        return notices.length > 0 ? notices : null
      },
      '课程公告',
      options
    )
    if (result.value !== null) return result
    return {
      ...result,
      value: null,
      warnings: mergeWarnings(result.warnings, ['未解析到课程公告'])
    }
  }

  async fetchSemesterList(
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingSemesterRecord[]>> {
    return this.requester.getJson(
      buildSemesterListUrl(),
      (raw) => {
        const semesters = parseSemesterListJson(raw)
        return semesters.length > 0 ? semesters : null
      },
      '学期列表',
      options
    )
  }

  async fetchWorkExamRedpoint(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<number>> {
    const url = buildWorkExamRedpointUrl(scope.courseId, scope.clazzId, scope.cpi)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseWorkExamRedpointJson, '作业考试红点', options)
  }

  async fetchTaskStatus(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingTaskStatus>> {
    const url = buildTaskStatusUrl(scope.clazzId)
    if (!url) return emptyResult(['班级 ID 无效，已拒绝请求'])
    return this.requester.getJson(url, parseTaskStatusJson, '任务状态', options)
  }

  async fetchMobileWorkList(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingMobileWorkRecord[]>> {
    const url = buildMobileWorkListUrl(scope.courseId, scope.clazzId)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getText(
      url,
      (html) => {
        const records = parseMobileWorkListHtml(html, url)
        return records.length > 0 ? records : null
      },
      '移动端作业列表',
      options
    )
  }

  async fetchMobileExamList(
    scope: ChaoxingCourseScope,
    options: ChaoxingCookieCallOptions = {}
  ): Promise<ChaoxingCookieResult<ChaoxingExamRecord[]>> {
    const url = buildMobileExamListUrl(scope.courseId, scope.clazzId)
    if (!url) return emptyResult(['课程 ID 无效，已拒绝请求'])
    return this.requester.getText(
      url,
      (html) => {
        const records = parseMobileExamListHtml(html, url)
        return records.length > 0 ? records : null
      },
      '移动端考试列表',
      options
    )
  }
}
