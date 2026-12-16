import type { DiagnosticWorkspaceMode } from './diagnostics'
import type { JwxtAdapterKind, ThemeMode } from './types'

export const GITHUB_REPO_ISSUES_URL = 'https://github.com/xiaomai1011/StudyNext/issues'
export const GITHUB_NEW_ISSUE_URL = 'https://github.com/xiaomai1011/StudyNext/issues/new'

export type FeedbackCategory = 'bug' | 'jwxt_adapter' | 'platform_request' | 'question'

export interface FeedbackCategoryMeta {
  id: FeedbackCategory
  label: string
  summary: string
  labels: readonly string[]
  titlePrefix: string
  titlePlaceholder: string
  detailPlaceholder: string
}

export const FEEDBACK_CATEGORIES: readonly [FeedbackCategoryMeta, ...FeedbackCategoryMeta[]] = [
  {
    id: 'bug',
    label: '功能异常 / Bug 反馈',
    summary: '同步、下载、界面、提醒或更新出现报错、崩溃与数据异常',
    labels: ['bug'],
    titlePrefix: '[Bug] ',
    titlePlaceholder: '一句话概括问题，例如：同步作业时提示解析失败',
    detailPlaceholder: '发生了什么？期望的结果是什么？是否稳定复现？'
  },
  {
    id: 'jwxt_adapter',
    label: '教务系统适配',
    summary: '本校教务未适配或页面改版，附脱敏 DOM 骨架协助社区适配',
    labels: ['jwxt', 'adapter'],
    titlePrefix: '[教务适配] ',
    titlePlaceholder: '教务类型与现象，例如：强智教务课表页无法识别',
    detailPlaceholder: '使用的是哪套教务系统？是否经过 WebVPN 或统一认证？'
  },
  {
    id: 'platform_request',
    label: '学习平台接入建议',
    summary: '希望 StudyNext 接入的新学习平台与最需要的功能',
    labels: ['platform', 'enhancement'],
    titlePrefix: '[平台建议] ',
    titlePlaceholder: '希望接入的平台与核心诉求，例如：希望接入雨课堂 DDL 提醒',
    detailPlaceholder: '最需要课程、课表、DDL、课件还是通知？为什么需要它？'
  },
  {
    id: 'question',
    label: '使用疑问 / 求助',
    summary: '安装、登录、连接或功能使用方式不清楚',
    labels: ['question'],
    titlePrefix: '[求助] ',
    titlePlaceholder: '简要描述你的疑问，例如：WebVPN 登录后同步为空',
    detailPlaceholder: '描述你已尝试过的步骤与看到的现象。'
  }
]

export const getFeedbackCategoryMeta = (category: FeedbackCategory): FeedbackCategoryMeta =>
  FEEDBACK_CATEGORIES.find((item) => item.id === category) ?? FEEDBACK_CATEGORIES[0]

export const FEEDBACK_QUICK_CHECKS: ReadonlyArray<{
  id: string
  title: string
  detail: string
}> = [
  {
    id: 'login-redirect',
    title: '登录反复跳转或提示未登录',
    detail: '确认在隔离窗口完成统一认证或 WebVPN 登录，并检查可信 SSO 域名后重试。'
  },
  {
    id: 'jwxt-skeleton',
    title: '教务页面无法识别或解析为空',
    detail: '先在教务连接器点「抓取当前页」重试；仍不兼容可导出脱敏骨架 JSON 提交。'
  },
  {
    id: 'reminder-task',
    title: '离屏 DDL 提醒没有弹出',
    detail: '确认通知权限与系统提醒已注册，并检查任务计划程序中的 StudyNext 任务。'
  },
  {
    id: 'smartscreen',
    title: 'Windows SmartScreen 或杀软提示风险',
    detail: '安装包未购买商业签名证书，可能触发误报；请先用 Release 页 SHA-256 校验哈希。'
  }
]

/** 仅包含零隐私的运行环境枚举：绝不含域名、学号、姓名、课程名或 Cookie。 */
export interface FeedbackEnvironmentContext {
  appVersion: string
  platform: string
  theme: ThemeMode
  uiZoom: number
  workspaceMode: DiagnosticWorkspaceMode
  chaoxingConnected: boolean
  unipusConnected: boolean
  jwxtAdapterKind: JwxtAdapterKind | 'none'
}

export interface FeedbackIssueDraftInput {
  category: FeedbackCategory
  title: string
  detail: string
  steps?: string
  env: FeedbackEnvironmentContext
  hasDiagnosticsExported?: boolean
  hasSkeletonExported?: boolean
}

export interface FeedbackIssueDraft {
  title: string
  labels: string[]
  markdown: string
  githubUrl: string
  urlBodyTruncated: boolean
}

const MAX_URL_LENGTH = 1900
const SAFE_VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,24})?$/
const URL_TRUNCATION_NOTE = '\n\n…（正文过长，链接中正文已截断，请复制完整模板粘贴）'

const PLATFORM_LABELS = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const THEME_LABELS = { system: '跟随系统', light: '浅色', dark: '深色' }
const WORKSPACE_LABELS = { account: '账号工作区', local: '本机工作区', readonly: '只读工作区' }
const JWXT_KIND_LABELS = {
  zfsoft: '正方教务（zfsoft）',
  qzdata: '强智教务（qzdata）',
  kingosoft: '青果教务（kingosoft）',
  eams: '树维教务（eams）',
  generic: '通用抓页（generic）',
  none: '未连接教务'
}

function lookupLabel(map: Record<string, string>, key: string, fallback: string): string {
  return Object.hasOwn(map, key) ? (map[key] ?? fallback) : fallback
}

const normalizeInlineText = (value: string): string =>
  value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

function normalizeBlockText(value: string, maxLength: number): string {
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}…` : normalized
}

function describeEnvironment(env: FeedbackEnvironmentContext): Array<[string, string]> {
  const version = normalizeInlineText(env.appVersion ?? '').replace(/^v/i, '')
  const zoom = Number.isFinite(env.uiZoom) ? Math.min(2, Math.max(0.5, env.uiZoom)) : 1
  const connection = (flag: boolean): string => (flag === true ? '已连接' : '未连接')
  return [
    ['StudyNext 版本', SAFE_VERSION.test(version) ? `v${version}` : '未知'],
    ['操作系统', lookupLabel(PLATFORM_LABELS, String(env.platform ?? ''), '未知')],
    ['主题', lookupLabel(THEME_LABELS, String(env.theme ?? ''), '跟随系统')],
    ['界面缩放', `${Math.round(zoom * 100)}%`],
    ['工作区模式', lookupLabel(WORKSPACE_LABELS, String(env.workspaceMode ?? ''), '未知')],
    ['学习通连接', connection(env.chaoxingConnected)],
    ['U校园连接', connection(env.unipusConnected)],
    ['教务适配器', lookupLabel(JWXT_KIND_LABELS, String(env.jwxtAdapterKind ?? ''), '未连接教务')]
  ]
}

function buildIssueTitle(meta: FeedbackCategoryMeta, rawTitle: string): string {
  const cleaned = normalizeInlineText(rawTitle ?? '')
    .slice(0, 100)
    .trim()
  const prefix = meta.titlePrefix.trim()
  const core = cleaned.startsWith(prefix) ? cleaned.slice(prefix.length).trim() : cleaned
  return `${meta.titlePrefix}${core || meta.label}`
}

const attachmentLabel = (flag: boolean | undefined, hint: string): string =>
  flag === true ? '已导出，将作为附件上传' : hint

function buildIssueMarkdown(input: FeedbackIssueDraftInput, meta: FeedbackCategoryMeta): string {
  const detail = normalizeBlockText(String(input.detail ?? ''), 10000)
  const steps = normalizeBlockText(String(input.steps ?? ''), 4000)
  const rows = describeEnvironment(input.env)
    .map(([label, value]) => `| ${label} | ${value} |`)
    .join('\n')
  const diagnostics = attachmentLabel(input.hasDiagnosticsExported, '未导出（可在设置中导出）')
  const skeletonState = attachmentLabel(input.hasSkeletonExported, '未导出（可在教务连接器导出）')
  const skeleton =
    input.category === 'jwxt_adapter'
      ? '\n\n### 脱敏 DOM 骨架 JSON\n\n请粘贴由 StudyNext 导出的脱敏 DOM 骨架（已剥离学号、姓名、成绩与完整域名）：\n\n```json\n（在此粘贴脱敏骨架 JSON）\n```'
      : ''
  return (
    [
      `### 反馈类型\n\n${meta.label}：${meta.summary}`,
      `### 问题描述\n\n${detail || `（请补充：${meta.detailPlaceholder}）`}`,
      `### 复现步骤\n\n${steps || '1. 打开 StudyNext 并登录\n2. 进入相关页面\n3. 描述观察到的现象与预期差异'}`,
      `### 脱敏环境信息\n\n| 字段 | 值 |\n| --- | --- |\n${rows}`,
      `### 脱敏附件\n\n- 脱敏诊断包（JSON）：${diagnostics}\n- 脱敏 DOM 骨架（JSON）：${skeletonState}${skeleton}`,
      `> 隐私自检：请勿粘贴真实学号、密码、Cookie 或内网完整链接。`
    ].join('\n\n') + '\n'
  )
}

const buildGithubIssueUrl = (
  title: string,
  labels: readonly string[],
  body: string
): { githubUrl: string; urlBodyTruncated: boolean } => {
  const base = `${GITHUB_NEW_ISSUE_URL}?title=${encodeURIComponent(title)}&labels=${encodeURIComponent(labels.join(','))}&body=`
  if (base.length + encodeURIComponent(body).length <= MAX_URL_LENGTH) {
    return { githubUrl: `${base}${encodeURIComponent(body)}`, urlBodyTruncated: false }
  }
  const chars = Array.from(body)
  const noteFits = base.length + encodeURIComponent(URL_TRUNCATION_NOTE).length <= MAX_URL_LENGTH
  const note = noteFits ? URL_TRUNCATION_NOTE : ''
  const build = (count: number): string =>
    `${base}${encodeURIComponent(chars.slice(0, count).join('') + note)}`
  let low = 0
  let high = chars.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (build(mid).length <= MAX_URL_LENGTH) low = mid
    else high = mid - 1
  }
  return { githubUrl: build(low), urlBodyTruncated: true }
}

export function buildFeedbackIssueDraft(input: FeedbackIssueDraftInput): FeedbackIssueDraft {
  const meta = getFeedbackCategoryMeta(input.category)
  const title = buildIssueTitle(meta, String(input.title ?? ''))
  const labels = [...meta.labels]
  const markdown = buildIssueMarkdown(input, meta)
  const { githubUrl, urlBodyTruncated } = buildGithubIssueUrl(title, labels, markdown)
  return { title, labels, markdown, githubUrl, urlBodyTruncated }
}
