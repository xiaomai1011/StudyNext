import type { NavigateTarget } from '../types'
import type { PaletteActionId, PaletteGroupId } from './types'

export const GROUP_LABELS: Record<PaletteGroupId, string> = {
  recent: '最近访问',
  urgent: '近期关注',
  course: '课程',
  task: '作业',
  exam: '考试',
  chapter: '章节',
  material: '资料',
  note: '学习笔记',
  notice: '通知',
  activity: '课堂活动',
  page: '页面导航',
  action: '快捷命令'
}

export const CONTENT_GROUP_ORDER: Record<Exclude<PaletteGroupId, 'urgent' | 'recent'>, number> = {
  course: 0,
  task: 1,
  exam: 2,
  chapter: 3,
  material: 4,
  note: 5,
  notice: 6,
  activity: 7,
  page: 8,
  action: 9
}

export const COMMAND_GROUP_ORDER: Partial<Record<PaletteGroupId, number>> = {
  action: 0,
  page: 1
}

interface PageDefinition {
  target: NavigateTarget
  title: string
  subtitle: string
  keywords: string
  shortcut?: string
}

interface ActionDefinition {
  actionId: PaletteActionId
  title: string
  subtitle: string
  keywords: string
  shortcut?: string
  commandOnlyInEmpty?: boolean
}

export const PAGE_DEFINITIONS: readonly PageDefinition[] = [
  {
    target: 'dashboard',
    title: '今天与课表',
    subtitle: '今日课表、截止预览与同步概览',
    keywords: '今天 首页 课表 周课表 日视图 日历 月视图 today dashboard',
    shortcut: 'Ctrl 1'
  },
  {
    target: 'courses',
    title: '课程空间',
    subtitle: '按课程查看章节、作业、课件资料与通知',
    keywords: '课程 空间 章节 课件 资料 courses study materials',
    shortcut: 'Ctrl 2'
  },
  {
    target: 'tasks',
    title: '作业与成绩',
    subtitle: '跨课程作业筛选、成绩与教师批语',
    keywords: '作业 任务 待办 成绩 批语 tasks homework',
    shortcut: 'Ctrl 3'
  },
  {
    target: 'exams',
    title: '考试安排',
    subtitle: '跨课程考试时间、状态与成绩',
    keywords: '考试 考场 安排 测验 成绩 exams'
  },
  {
    target: 'notices',
    title: '通知收件箱',
    subtitle: '全部课程通知与未读消息',
    keywords: '通知 公告 消息 收件箱 notices'
  },
  {
    target: 'settings',
    title: '设置',
    subtitle: '账号连接、同步频率、提醒规则与界面缩放',
    keywords: '设置 偏好 账号 同步 提醒 备份 主题 缩放 settings'
  }
]

export const ACTION_DEFINITIONS: readonly ActionDefinition[] = [
  {
    actionId: 'create-task',
    title: '新建本地任务',
    subtitle: '创建自定义作业或提醒事项',
    keywords: '新建 创建 添加 作业 任务 create new task',
    shortcut: 'Ctrl N'
  },
  {
    actionId: 'create-note',
    title: '新建课程学习笔记',
    subtitle: '在当前课程空间创建 Markdown 笔记或复习清单',
    keywords: '新建 创建 笔记 学习笔记 复习 提纲 草稿 markdown note'
  },
  {
    actionId: 'refresh',
    title: '立即同步学习通',
    subtitle: '手动拉取最新课程、作业、章节与资料',
    keywords: '同步 刷新 更新 拉取 学习通 sync refresh chaoxing'
  },
  {
    actionId: 'downloads',
    title: '打开下载管理器',
    subtitle: '查看课件与附件下载进度和本地文件',
    keywords: '下载 课件 文件 队列 download manager'
  },
  {
    actionId: 'toggle-theme',
    title: '切换主题（浅色 / 深色 / 系统）',
    subtitle: '在浅色、深色与跟随系统外观间循环切换',
    keywords: '主题 浅色 深色 暗黑 夜间 外观 theme dark light system'
  },
  {
    actionId: 'zoom-in',
    title: '放大界面比例',
    subtitle: '调大全局界面缩放比例',
    keywords: '缩放 放大 界面 字体 zoom scale in',
    shortcut: 'Ctrl +',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'zoom-out',
    title: '缩小界面比例',
    subtitle: '调小全局界面缩放比例',
    keywords: '缩放 缩小 界面 字体 zoom scale out',
    shortcut: 'Ctrl -',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'zoom-reset',
    title: '重置界面缩放为 100%',
    subtitle: '恢复默认 100% 界面显示比例',
    keywords: '缩放 重置 默认 100% zoom scale reset',
    shortcut: 'Ctrl 0',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'export-ics',
    title: '导出课表（.ics）',
    subtitle: '将当前课表导出为标准日历文件',
    keywords: '导出 课表 日历 ics calendar export schedule',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'refresh-activities',
    title: '刷新课堂活动',
    subtitle: '只读拉取各课程最新签到与课堂互动状态',
    keywords: '刷新 课堂活动 签到 互动 监测 activity refresh',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'open-quick-start',
    title: '打开快速开始指南',
    subtitle: '查看首次上手教程与 StudyNext 主要功能导览',
    keywords: '快速开始 教程 指南 新手 引导 帮助 使用说明 功能介绍 help tutorial quick start guide',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'open-feedback',
    title: '反馈问题 / 提 GitHub Issue',
    subtitle: '一键带脱敏环境信息反馈 Bug、教务适配或新平台建议',
    keywords: '反馈 问题 报错 异常 bug issue 提单 建议 教务适配 帮助 吐槽 feedback support',
    commandOnlyInEmpty: true
  },
  {
    actionId: 'open-shortcuts',
    title: '查看全部快捷键',
    subtitle: '浏览全局导航、任务编辑、笔记与缩放快捷键清单',
    shortcut: '?',
    keywords: '快捷键 热键 键盘 帮助 shortcuts keybindings hotkey help ?',
    commandOnlyInEmpty: false
  }
]
