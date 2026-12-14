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
    title: '连接学习通账号',
    railSummary: '登录一次，自动拉取本学期数据',
    headline: '通过官方页面安全登录，自动同步课程、作业与课表',
    description:
      'StudyNext 在隔离的内置学习通视图中由你本人完成登录，通过只读方式快速同步，数秒内把本学期课程、DDL、通知、课件与周课表整理到本机。',
    highlights: [
      {
        title: '独立账号工作区',
        detail:
          '课程、任务和设置按学习通账号独立隔离，切换账号互不串数据。点击「退出登录 / 切换账号」后可重新登录。'
      },
      {
        title: '官方网页或扫码登录',
        detail: '账号密码只在学习通官方页面输入。StudyNext 在隔离分区保留登录会话，不保存密码。'
      },
      {
        title: '暂不登录也能离线使用',
        detail: '可直接创建个人本地任务，或在「设置 → 导入导出」导入标准 ICS / CSV 课表与本地快照。'
      }
    ],
    tip: '登录成功后会自动触发首次同步；之后点击顶栏刷新按钮可随时手动同步。'
  },
  {
    id: 'today',
    order: 2,
    title: '「今天」工作台与课表',
    railSummary: '今日排课、紧急 DDL 与课堂活动',
    headline: '打开应用先看「今天」，一屏掌控课表、待交作业与动态',
    description:
      '「今天」把最需要立刻行动的信息收拢在一起：上方展示今日排课、待交作业和等待批阅状态，右侧汇总最新通知与近期考试，下方平铺完整周课表与只读课堂活动监测。',
    highlights: [
      {
        title: '待交作业与批阅分层',
        detail: '紧急待交置顶展示，已提交待批阅单独归组，不再把已交作业和未交作业混为一谈。'
      },
      {
        title: '多视图课表与单双周 / 调休',
        detail: '支持周课表、日视图与月视图，兼容单双周排课、放假调休规则与标准 .ics 日历导出。'
      },
      {
        title: '只读课堂活动监测',
        detail: '课表下方实时汇总各科签到与课堂互动状态，支持一键直达官方页，绝不代签。'
      }
    ],
    tip: '点击课表中的任意课程块或待交作业行，可直接跳进对应课程空间或任务详情。'
  },
  {
    id: 'courses',
    order: 3,
    title: '「课程」一站式空间',
    railSummary: '章节、课件下载、笔记与学情',
    headline: '按课程集中管理章节进度、课件目录、学习笔记与平时分',
    description:
      '左侧按学期与收藏筛选课程，右侧 6 个标签把一门课的全部学习资料聚合在一起，免去在学习通多层网页间反复跳转。',
    highlights: [
      {
        title: '课件多级目录、批量下载与在线预览',
        detail: '完整同步嵌套文件夹结构，支持批量限流下载、本机文件定位与 PDF 在线预览。'
      },
      {
        title: '双栏 Markdown 学习笔记与复习闭环',
        detail: '支持交互式待办清单、关联章节/作业/考试/课件、教师批语一键复盘与 .md 导出。'
      },
      {
        title: '真实任务点进度与 PC 学情面板',
        detail: '读取官方平时分权重、总评、签到出勤率与任务点排名，无任务点课程绝不虚造 100%。'
      }
    ],
    tip: '收到考试或重要通知时，可在课程空间里一键转为待办任务或章节复习清单。'
  },
  {
    id: 'homework',
    order: 4,
    title: '作业暂存与离屏 DDL 提醒',
    railSummary: '本地起草暂存，离屏准时提醒',
    headline: '本地写好草稿并一键暂存至学习通，由你人工确认提交',
    description:
      '「作业」视图提供跨课程列表、作业记录（含真实成绩与教师批语）与考试安排。点开任意学习通作业即可在本地完成起草与附件准备，再安全暂存回官方作答页。',
    highlights: [
      {
        title: '作业草稿与附件一键暂存工作台',
        detail:
          '自动探测官方作答页题型，支持导入学习笔记与本地附件一键填入暂存，最终提交按钮始终由你本人点击。'
      },
      {
        title: '四轴诚实状态与 0 分保留',
        detail: '区分平台状态、本地完成、逾期与真实评分，0 分如实显示，未提交作业不会出现误判分数。'
      },
      {
        title: 'Windows 系统级离屏 DDL 提醒',
        detail:
          '软件运行时实时调度提醒，完全退出后由 Windows 任务计划程序继续检查到期任务，点击通知直达作业。'
      }
    ],
    tip: '可在「设置 → 提醒与通知」自定义默认提前量（如提前 3 天、1 天、3 小时、1 小时）。'
  },
  {
    id: 'shortcuts',
    order: 5,
    title: '效率快捷键、缩放与数据安全',
    railSummary: 'Ctrl+K 搜索、自由缩放与备份',
    headline: '掌握几个高频快捷键，日常查课件、切视图一步直达',
    description:
      '全应用支持键盘直达、80%–150% 自由缩放、浅/深色主题切换与完整本地数据管控。本快速开始指南随时可从右上角账号菜单、设置页或 Ctrl+K 重新打开。',
    highlights: [
      {
        title: 'Ctrl+K 全局搜索与快捷命令',
        detail:
          '一次搜遍课程、作业、嵌套课件、学习笔记、通知、考试与课堂活动，输入 > 还可直达命令。'
      },
      {
        title: '自由界面缩放与浅/深色主题',
        detail: '顶栏缩放胶囊或 Ctrl + / - / 0 实时调节显示比例，适配笔记本高分屏与外接大屏。'
      },
      {
        title: '备份恢复、导入导出与脱敏诊断',
        detail: '支持 SQLite 一键备份恢复、ICS/CSV 导入导出，以及不含任何隐私字段的诊断包导出。'
      }
    ],
    tip: '现在可以按 Ctrl+K 试试全局搜索，或回到第 1 步连接你的学习通账号。'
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
