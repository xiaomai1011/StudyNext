/**
 * 学习通页面解析器（纯函数）。
 *
 * 设计原则：
 * - 只解析页面结构，不发请求，便于用固定 HTML 夹具做单元测试。
 * - 任何单字段解析失败都返回 null，不抛错；只有“整页不可用”才抛
 *   ChaoxingParseError，让上层区分“没有数据”和“请求失败”。
 * - 不记录、不返回任何 Cookie、Token 或完整敏感 URL。
 */

export { ChaoxingParseError, stripTags } from './parsers/common'
export {
  detectLoginState,
  detectSecurityChallenge,
  parseCourseFrameUrl,
  parseProfile
} from './parsers/auth'
export type {
  LoginProbe,
  SecurityChallengeKind,
  SecurityChallengeProbe,
  ChaoxingProfile
} from './parsers/auth'
export { parseCourseList, readHiddenValue } from './parsers/courses'
export type { ChaoxingCourseRecord } from './parsers/courses'
export {
  parseHomeworkList,
  parseHomeworkDetail,
  parseTaskAttachments,
  resolveDeadline,
  classifyHomeworkStatus,
  detectHomeworkSubmissionClosed
} from './parsers/homework'
export type {
  ChaoxingHomeworkItem,
  ChaoxingHomeworkList,
  ChaoxingHomeworkDetail
} from './parsers/homework'
export { parseMaterialList } from './parsers/materials'
export type { ChaoxingMaterialRecord } from './parsers/materials'
export { parseChapterList, parseKnowledgeCardResources } from './parsers/chapters'
export type {
  ChaoxingChapterResource,
  ChaoxingChapterSection,
  ChaoxingChapter,
  ChaoxingChapterList
} from './parsers/chapters'
export { parseNoticeList, parseExamList } from './parsers/notices-exams'
export type { ChaoxingNoticeRecord, ChaoxingExamRecord } from './parsers/notices-exams'
