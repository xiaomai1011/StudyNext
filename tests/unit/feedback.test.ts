import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_QUICK_CHECKS,
  GITHUB_NEW_ISSUE_URL,
  GITHUB_REPO_ISSUES_URL,
  buildFeedbackIssueDraft,
  getFeedbackCategoryMeta,
  type FeedbackCategory,
  type FeedbackEnvironmentContext
} from '../../src/shared/feedback'
import { searchCommandPalette } from '../../src/shared/command-search'

const ENV: FeedbackEnvironmentContext = {
  appVersion: 'v0.7.1',
  platform: 'win32',
  theme: 'dark',
  uiZoom: 1.1,
  workspaceMode: 'account',
  chaoxingConnected: true,
  unipusConnected: false,
  jwxtAdapterKind: 'zfsoft'
}

describe('feedback shared contract', () => {
  it('exposes official issue endpoints, category metadata and four quick checks', () => {
    expect(GITHUB_REPO_ISSUES_URL).toBe('https://github.com/xiaomai1011/StudyNext/issues')
    expect(GITHUB_NEW_ISSUE_URL).toBe('https://github.com/xiaomai1011/StudyNext/issues/new')
    expect(FEEDBACK_CATEGORIES.map((item) => item.id)).toEqual([
      'bug',
      'jwxt_adapter',
      'platform_request',
      'question'
    ])
    for (const meta of FEEDBACK_CATEGORIES) {
      expect(meta.label.length).toBeGreaterThan(0)
      expect(meta.summary.length).toBeGreaterThan(0)
      expect(meta.labels.length).toBeGreaterThan(0)
      expect(meta.titlePrefix.length).toBeGreaterThan(0)
      expect(meta.titlePlaceholder.length).toBeGreaterThan(0)
      expect(meta.detailPlaceholder.length).toBeGreaterThan(0)
      expect(getFeedbackCategoryMeta(meta.id)).toBe(meta)
    }
    expect(FEEDBACK_QUICK_CHECKS).toHaveLength(4)
    const quickCheckText = FEEDBACK_QUICK_CHECKS.map((item) => `${item.title}${item.detail}`).join(
      '\n'
    )
    for (const keyword of ['WebVPN', '骨架', '任务计划程序', 'SmartScreen']) {
      expect(quickCheckText).toContain(keyword)
    }
  })

  it('builds a sanitized markdown draft and prefilled GitHub URL for every category', () => {
    const categories: FeedbackCategory[] = ['bug', 'jwxt_adapter', 'platform_request', 'question']
    for (const category of categories) {
      const meta = getFeedbackCategoryMeta(category)
      const draft = buildFeedbackIssueDraft({
        category,
        title: '同步作业时提示解析失败\n附截图',
        detail: '点击顶栏同步后提示解析失败，课程列表为空。',
        steps: '1. 打开 StudyNext\n2. 点击同步',
        env: ENV,
        hasDiagnosticsExported: category === 'bug',
        hasSkeletonExported: category === 'jwxt_adapter'
      })
      expect(draft.title.startsWith(meta.titlePrefix)).toBe(true)
      expect(draft.title).not.toContain('\n')
      expect(draft.labels).toEqual([...meta.labels])
      expect(draft.markdown).toContain('### 反馈类型')
      expect(draft.markdown).toContain('### 脱敏环境信息')
      expect(draft.markdown).toContain('| 字段 | 值 |')
      expect(draft.markdown).toContain('请勿粘贴真实学号、密码、Cookie 或内网完整链接')
      expect(draft.markdown).toContain('| StudyNext 版本 | v0.7.1 |')
      expect(draft.markdown).toContain('| 操作系统 | Windows |')
      expect(draft.markdown).toContain('| 主题 | 深色 |')
      expect(draft.markdown).toContain('| 界面缩放 | 110% |')
      expect(draft.markdown).toContain('| 工作区模式 | 账号工作区 |')
      expect(draft.markdown).toContain('| 学习通连接 | 已连接 |')
      expect(draft.markdown).toContain('| U校园连接 | 未连接 |')
      expect(draft.markdown).toContain('| 教务适配器 | 正方教务（zfsoft） |')
      if (category === 'jwxt_adapter') {
        expect(draft.markdown).toContain('脱敏 DOM 骨架 JSON')
        expect(draft.markdown).toContain('已导出，将作为附件上传')
      }
      expect(draft.githubUrl.length).toBeLessThanOrEqual(1900)
      expect(draft.githubUrl.startsWith(`${GITHUB_NEW_ISSUE_URL}?title=`)).toBe(true)
      const url = new URL(draft.githubUrl)
      expect(`${url.origin}${url.pathname}`).toBe(GITHUB_NEW_ISSUE_URL)
      expect(url.searchParams.get('title')).toBe(draft.title)
      expect(url.searchParams.get('labels')).toBe(meta.labels.join(','))
      const urlBody = url.searchParams.get('body') ?? ''
      expect(urlBody.length).toBeGreaterThan(0)
      // URL 中的正文是 markdown 的完整前缀（超长时附带截断提示），绝不出现其他内容
      expect(draft.markdown.startsWith(urlBody.replace(/\n\n…[\s\S]*$/, ''))).toBe(true)
    }
  })

  it('emits only whitelisted non-private environment fields', () => {
    const unsafeEnv = {
      ...ENV,
      appVersion: 'v0.7.1 <script>alert(1)</script>',
      platform: 'https://jwxt.secret-school.edu.cn/student?id=20210001',
      theme: 'midnight-secret',
      uiZoom: Number.NaN,
      workspaceMode: 'cookie-token',
      jwxtAdapterKind: 'https://jwxt.secret-school.edu.cn',
      schoolDomain: 'jwxt.secret-school.edu.cn',
      studentId: '20210001',
      studentName: '张三',
      courseName: '高等数学',
      cookie: 'JSESSIONID=secret'
    } as unknown as FeedbackEnvironmentContext
    const draft = buildFeedbackIssueDraft({
      category: 'jwxt_adapter',
      title: '教务无法识别',
      detail: '课表页解析为空',
      env: unsafeEnv
    })
    for (const leaked of [
      'secret-school',
      '20210001',
      '张三',
      '高等数学',
      'JSESSIONID',
      '<script>',
      'https://'
    ]) {
      expect(draft.markdown).not.toContain(leaked)
    }
    expect(draft.markdown).toContain('| StudyNext 版本 | 未知 |')
    expect(draft.markdown).toContain('| 操作系统 | 未知 |')
    expect(draft.markdown).toContain('| 主题 | 跟随系统 |')
    expect(draft.markdown).toContain('| 界面缩放 | 100% |')
    expect(draft.markdown).toContain('| 工作区模式 | 未知 |')
    expect(draft.markdown).toContain('| 教务适配器 | 未连接教务 |')
    const envRows = draft.markdown.split('\n').filter((line) => {
      return line.startsWith('| ') && !line.startsWith('| 字段') && !line.startsWith('| ---')
    })
    expect(envRows).toHaveLength(8)
  })

  it('truncates only the URL body once the full GitHub URL exceeds 1900 characters', () => {
    const longDetail = `同步失败现象描述：${'课程列表为空且作业无法加载，'.repeat(200)}结尾标记`
    const draft = buildFeedbackIssueDraft({
      category: 'bug',
      title: '长正文反馈测试',
      detail: longDetail,
      env: ENV
    })
    expect(draft.urlBodyTruncated).toBe(true)
    expect(draft.githubUrl.length).toBeLessThanOrEqual(1950)
    expect(draft.githubUrl.length).toBeLessThanOrEqual(1900)
    expect(draft.githubUrl.startsWith(`${GITHUB_NEW_ISSUE_URL}?title=`)).toBe(true)
    // Markdown 始终保留完整正文供一键复制
    expect(draft.markdown).toContain('结尾标记')
    expect(draft.markdown.length).toBeGreaterThan(1900)
    const url = new URL(draft.githubUrl)
    const urlBody = url.searchParams.get('body') ?? ''
    expect(urlBody.length).toBeGreaterThan(200)
    expect(urlBody.length).toBeLessThan(draft.markdown.length)
    expect(urlBody).toContain('### 反馈类型')
  })

  it('exposes the open-feedback action in the command palette contract', () => {
    const result = searchCommandPalette({
      query: '>反馈',
      scope: 'all',
      courses: [],
      tasks: [],
      exams: [],
      materials: [],
      notices: [],
      chapters: [],
      availableActions: { 'open-feedback': true }
    })
    const item = result.items.find((entry) => entry.id === 'action-open-feedback')
    expect(item?.title).toBe('反馈问题 / 提 GitHub Issue')
    expect(item?.target).toEqual({ kind: 'action', actionId: 'open-feedback' })
    expect(item?.scope).toBe('command')
  })
})
