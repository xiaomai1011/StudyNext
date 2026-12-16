export type QuickStartStepId = 'connect' | 'today' | 'courses' | 'homework' | 'shortcuts'

export interface QuickStartHighlight {
  title: string
  detail: string
}

export interface QuickStartStep {
  id: QuickStartStepId
  order: number
  title: string
  railSummary: string
  headline: string
  description: string
  highlights: readonly QuickStartHighlight[]
  tip: string
}

export interface QuickStartContextState {
  authenticated: boolean
  courseCount: number
  taskCount: number
  noteCount: number
}

export interface QuickStartStepStatus {
  id: QuickStartStepId
  completed: boolean
  statusLabel: string
}

export interface QuickStartProgressSummary {
  steps: readonly QuickStartStepStatus[]
  completedCount: number
  totalCount: number
}

export const QUICK_START_STEPS: readonly [QuickStartStep, ...QuickStartStep[]] = [
  {
    id: 'connect',
    order: 1,
    title: '连接账号',
    railSummary: '多平台只读同步',
    headline: '通过官方页面安全登录，多平台只读汇聚',
    description: '学习通、教务与第三方平台可同时接入',
    highlights: [
      { title: '学习通与教务底座', detail: '支持正方 / 强智 / 青果 / 树维 6 模块' },
      { title: '第三方多平台同时接入', detail: 'U校园 / 雨课堂 / Canvas / MOOC / 智慧树 / .ics' },
      { title: '本机隔离与离线可用', detail: '密码不留存，不登录也能建任务与导入' }
    ],
    tip: '任意平台接入后自动同步，顶栏可统一刷新'
  },
  {
    id: 'today',
    order: 2,
    title: '今天',
    railSummary: '纯净课表与通知中心',
    headline: '打开应用先看「今天」，课表待交一屏收',
    description: '午夜 00:00 前夜提示，课表不混排',
    highlights: [
      { title: '纯净排课与午夜提醒', detail: '课表只留课程，午夜提醒次日待交' },
      { title: '多视图课表与 .ics', detail: '兼容单双周与调休，一键导出' },
      { title: '双栏通知中心', detail: '同名教学班消歧，一键转任务' }
    ],
    tip: '点课程块、待交行或通知条目，直达详情'
  },
  {
    id: 'courses',
    order: 3,
    title: '课程空间',
    railSummary: '画廊、课件与双栏笔记',
    headline: '全宽课程画廊，可折叠侧栏更清爽',
    description: '嵌套课件可下载预览，学情学分一目了然',
    highlights: [
      { title: '侧栏分组与消歧', detail: '待处理 / 学习通 / U校园 分组' },
      { title: '课件嵌套与 PDF 预览', detail: '批量限流下载，本机一键定位' },
      { title: '双栏 Markdown 学习笔记', detail: '待办与章节关联，真实学情学分' }
    ],
    tip: '重要通知或考试，一键转任务或复习清单'
  },
  {
    id: 'homework',
    order: 4,
    title: '作业与成绩',
    railSummary: '精简作业、成绩与提醒',
    headline: '焦点作业优先，成绩一键遮罩',
    description: '草稿本地起草，提交仍由你确认',
    highlights: [
      { title: '焦点优先卡', detail: '草稿与附件一键暂存官方页' },
      { title: '成绩单与考场', detail: 'GPA 加权进度条、模糊遮罩与座位号' },
      { title: 'Windows 系统级离屏 DDL 提醒', detail: '桌面调度与 Go 伴侣接力' }
    ],
    tip: '默认提前量可在「设置 → DDL 提醒」调整'
  },
  {
    id: 'shortcuts',
    order: 5,
    title: '快捷与隐私',
    railSummary: '搜索、缩放与隐私',
    headline: 'Ctrl+K 一按即达，隐私留在本地',
    description: '80%–150% 缩放，浅深双主题可选',
    highlights: [
      { title: '全局搜索与命令', detail: '搜课程、作业、笔记，> 触发命令' },
      { title: '缩放与主题快捷键', detail: 'Ctrl + / - / 0 随时调节' },
      { title: '本地备份与只读 MCP', detail: 'SQLite 一键备份，脱敏诊断' }
    ],
    tip: 'MCP 默认拒绝读取教务成绩，需手动授权'
  }
] as const

export function getQuickStartStep(stepId: QuickStartStepId): QuickStartStep {
  return QUICK_START_STEPS.find((step) => step.id === stepId) ?? QUICK_START_STEPS[0]
}

export function getNextQuickStartStepId(stepId: QuickStartStepId): QuickStartStepId | null {
  const index = QUICK_START_STEPS.findIndex((step) => step.id === stepId)
  if (index < 0 || index >= QUICK_START_STEPS.length - 1) return null
  return QUICK_START_STEPS[index + 1]?.id ?? null
}

export function getPrevQuickStartStepId(stepId: QuickStartStepId): QuickStartStepId | null {
  const index = QUICK_START_STEPS.findIndex((step) => step.id === stepId)
  if (index <= 0) return null
  return QUICK_START_STEPS[index - 1]?.id ?? null
}

export function resolveQuickStartProgress(
  context: QuickStartContextState
): QuickStartProgressSummary {
  const hasWorkspaceData = context.courseCount > 0 || context.taskCount > 0
  const steps: QuickStartStepStatus[] = [
    {
      id: 'connect',
      completed: context.authenticated,
      statusLabel: context.authenticated ? '已连接' : '待连接'
    },
    {
      id: 'today',
      completed: hasWorkspaceData,
      statusLabel: hasWorkspaceData ? '已就绪' : '核心工作台'
    },
    {
      id: 'courses',
      completed: context.courseCount > 0 || context.noteCount > 0,
      statusLabel: context.courseCount > 0 ? `${context.courseCount} 门课` : '一站式空间'
    },
    {
      id: 'homework',
      completed: context.taskCount > 0,
      statusLabel: context.taskCount > 0 ? `${context.taskCount} 项任务` : '提交与提醒'
    },
    {
      id: 'shortcuts',
      completed: false,
      statusLabel: '常用技巧'
    }
  ]

  return {
    steps,
    completedCount: steps.filter((step) => step.completed).length,
    totalCount: steps.length
  }
}
