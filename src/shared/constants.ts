import type { AppSettings, StudyPointKind, TaskKind, TaskPriority } from './types'

export const APP_NAME = 'StudyNext'
export const APP_ID = 'com.studynext.desktop'

export const REMINDER_PRESETS = [
  { minutes: 4320, label: '提前 3 天' },
  { minutes: 1440, label: '提前 1 天' },
  { minutes: 180, label: '提前 3 小时' },
  { minutes: 60, label: '提前 1 小时' }
] as const

export const REMINDER_MIN_MINUTES = 5
export const REMINDER_MAX_MINUTES = 60 * 24 * 30

/**
 * 平台未给出可解析截止时间时使用的哨兵值。
 * 必须与真实日期明显区分，UI 与提醒调度均需识别并显示“截止时间待确认”。
 */
export const UNKNOWN_DUE_AT = '2099-12-31T15:59:59.000Z'

export const UI_ZOOM_MIN = 0.75
export const UI_ZOOM_MAX = 1.35
export const UI_ZOOM_STEP = 0.05
export const UI_ZOOM_PRESETS = [0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.1, 1.25] as const

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  closeToTray: true,
  launchAtLogin: false,
  autoCheckUpdates: true,
  notificationsEnabled: true,
  defaultReminderOffsets: [4320, 1440, 180, 60],
  calendarWeekStartsOn: 1,
  catchUpMissedReminders: true,
  trustedSsoDomains: [],
  downloadDirectory: '',
  autoRefreshMinutes: 5,
  unipusAutoSyncEnabled: false,
  jwxtBaseUrl: '',
  jwxtLoginEntryUrl: '',
  jwxtTrustedDomains: [],
  jwxtAllowAgentAcademicRead: false,
  jwxtHideGrades: false,
  jwxtAdapterOverride: null,
  agentNoteWriteEnabled: false,
  uiZoom: 1,
  scheduleAdjustments: []
}

export const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  high: '高优先级',
  medium: '普通',
  low: '低优先级'
}

export const STUDY_POINT_LABEL: Record<StudyPointKind, string> = {
  video: '视频',
  reading: '阅读',
  quiz: '测验',
  discussion: '讨论',
  assignment: '作业',
  other: '学习任务'
}

export const TASK_KIND_LABEL: Record<TaskKind, string> = {
  homework: '作业',
  exam: '考试',
  reading: '阅读',
  activity: '活动',
  other: '其他'
}

export const COURSE_COLORS = [
  '#5B6CFF',
  '#2BB8A3',
  '#F59E5B',
  '#EC6E9E',
  '#8B6CF6',
  '#45A3E5',
  '#E05D5D'
] as const

export const BUILTIN_ENTRIES = [
  {
    id: 'entry-home',
    label: '学习通首页',
    description: '进入个人空间与课程总览',
    url: 'https://i.chaoxing.com/base',
    kind: 'home' as const,
    enabled: true,
    sortOrder: 10,
    isBuiltin: true
  },
  {
    id: 'entry-courses',
    label: '我的课程',
    description: '官方课程列表与班级空间',
    url: 'https://mooc1.chaoxing.com/visit/interaction',
    kind: 'course' as const,
    enabled: true,
    sortOrder: 20,
    isBuiltin: true
  },
  {
    id: 'entry-homework',
    label: '我的作业',
    description: '查看全部课程作业与提交状态',
    url: 'https://mooc1-api.chaoxing.com/mooc-ans/mooc2/work/all-task',
    kind: 'task' as const,
    enabled: true,
    sortOrder: 30,
    isBuiltin: true
  },
  {
    id: 'entry-exams',
    label: '考试列表',
    description: '查看考试安排与作答入口',
    url: 'https://mooc1-2.chaoxing.com/exam-ans/exam/test/examcode/examlist',
    kind: 'exam' as const,
    enabled: true,
    sortOrder: 40,
    isBuiltin: true
  },
  {
    id: 'entry-notices',
    label: '收件箱',
    description: '课程通知与系统消息',
    url: 'https://notice.chaoxing.com/pc/notice/myNotice',
    kind: 'notice' as const,
    enabled: true,
    sortOrder: 50,
    isBuiltin: true
  },
  {
    id: 'entry-calendar',
    label: '课表',
    description: '官方课表页面',
    url: 'https://kb.chaoxing.com/res/pc/curriculum/schedule.html',
    kind: 'calendar' as const,
    enabled: true,
    sortOrder: 60,
    isBuiltin: true
  },
  {
    id: 'entry-pan',
    label: '个人云盘',
    description: '查看学习通个人云盘与课件备份',
    url: 'https://pan-yz.chaoxing.com/',
    kind: 'custom' as const,
    enabled: true,
    sortOrder: 70,
    isBuiltin: true
  }
]

export const UNIPUS_PORTAL_URL = 'https://ucloud.unipus.cn/portal'
export const UNIPUS_LOGIN_URL = 'https://ucloud.unipus.cn/portal/sso/login'
export const UNIPUS_CONTENT_ORIGIN = 'https://ucontent.unipus.cn'
export const UNIPUS_IPUBLISH_COURSEWARE_PATH = '/_ipublishpc_default/pc.html'
export const UNIPUS_LEGACY_COURSEWARE_PATH = '/_explorationpc_default/pc.html'
export const UNIPUS_EXAM_LIST_URL = 'https://itestcloud.unipus.cn/utest/itest/s/exam'

export const UNIPUS_BUILTIN_ENTRIES = [
  {
    id: 'entry-unipus-home',
    label: 'U校园首页',
    description: '进入 U校园 AI 版门户',
    url: UNIPUS_PORTAL_URL,
    kind: 'home' as const,
    enabled: true,
    sortOrder: 80,
    isBuiltin: true
  },
  {
    id: 'entry-unipus-courses',
    label: 'U校园课程',
    description: '查看课程和数字教材（包括 U校园 5.0）',
    url: 'https://uai.unipus.cn/app/cmgt/course-management',
    kind: 'course' as const,
    enabled: true,
    sortOrder: 81,
    isBuiltin: true
  },
  {
    id: 'entry-unipus-homework',
    label: 'U校园作业',
    description: '查看作业和批阅结果',
    url: 'https://uai.unipus.cn/app/homework/my-homework',
    kind: 'task' as const,
    enabled: true,
    sortOrder: 82,
    isBuiltin: true
  },
  {
    id: 'entry-unipus-notices',
    label: 'U校园消息',
    description: '查看官方消息与通知',
    url: 'https://uai.unipus.cn/app/notification/myMessage',
    kind: 'notice' as const,
    enabled: true,
    sortOrder: 83,
    isBuiltin: true
  },
  {
    id: 'entry-unipus-exams',
    label: 'U校园考试中心',
    description: '在 iTest 查看考试安排',
    url: UNIPUS_EXAM_LIST_URL,
    kind: 'exam' as const,
    enabled: true,
    sortOrder: 84,
    isBuiltin: true
  }
]

export const UNIPUS_ALLOWED_PORTAL_HOSTS = ['unipus.cn'] as const
export const UNIPUS_PORTAL_PARTITION = 'persist:studynext-unipus'
export const JWXT_PORTAL_PARTITION = 'persist:studynext-jwxt'
export const MAX_JWXT_TRUSTED_DOMAINS = 20

export const ALLOWED_PORTAL_HOSTS = ['chaoxing.com', 'xuexitong.com'] as const

export const PORTAL_PARTITION = 'persist:studynext-portal'
export const CHAOXING_LOGIN_URL =
  'https://passport2.chaoxing.com/login?fid=&newversion=true&refer=https%3A%2F%2Fi.chaoxing.com%2Fbase'
