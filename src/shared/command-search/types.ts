import type {
  AppNotice,
  Chapter,
  Course,
  CourseActivityDto,
  Exam,
  Material,
  NavigateTarget,
  StudyNote,
  Task
} from '../types'

export type PaletteScope =
  | 'all'
  | 'course'
  | 'task'
  | 'chapter'
  | 'material'
  | 'note'
  | 'exam'
  | 'notice'
  | 'activity'
  | 'command'

export type PaletteGroupId =
  | 'recent'
  | 'urgent'
  | 'course'
  | 'task'
  | 'exam'
  | 'chapter'
  | 'material'
  | 'note'
  | 'notice'
  | 'activity'
  | 'page'
  | 'action'

export type PaletteActionId =
  | 'create-task'
  | 'create-note'
  | 'refresh'
  | 'downloads'
  | 'toggle-theme'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'export-ics'
  | 'refresh-activities'
  | 'open-quick-start'
  | 'open-feedback'
  | 'open-shortcuts'

export type PaletteBadgeTone = 'default' | 'accent' | 'info' | 'success' | 'warning' | 'danger'

export type PaletteTarget =
  | { kind: 'page'; target: NavigateTarget }
  | { kind: 'action'; actionId: PaletteActionId }
  | { kind: 'course'; course: Course }
  | { kind: 'task'; task: Task }
  | { kind: 'chapter'; courseId: string; chapterId: string; chapter: Chapter }
  | { kind: 'material'; material: Material }
  | { kind: 'note'; note: StudyNote }
  | { kind: 'exam'; exam: Exam }
  | { kind: 'notice'; notice: AppNotice }
  | { kind: 'activity'; activity: CourseActivityDto }
  | { kind: 'expand_scope'; scope: Exclude<PaletteScope, 'all'> }
  | { kind: 'load_more'; scope: Exclude<PaletteScope, 'all'>; nextLimit: number }

export type PaletteMatchTier = 0 | 1 | 2 | 3

export interface PaletteResultItem {
  id: string
  group: PaletteGroupId
  groupLabel: string
  scope: Exclude<PaletteScope, 'all'>
  title: string
  subtitle: string
  badge?: { text: string; tone: PaletteBadgeTone } | undefined
  secondaryBadge?: { text: string; tone: PaletteBadgeTone } | undefined
  actionHint: string
  shortcut?: string | undefined
  accentColor?: string | undefined
  target: PaletteTarget
  score: number
  matchTier?: PaletteMatchTier | undefined
}

export interface PaletteSearchInput {
  query: string
  scope: PaletteScope
  courses: readonly Course[]
  tasks: readonly Task[]
  exams: readonly Exam[]
  materials: readonly Material[]
  notes?: readonly StudyNote[] | undefined
  notices: readonly AppNotice[]
  activities?: readonly CourseActivityDto[] | undefined
  chapters: readonly Chapter[]
  availableActions?: Partial<Record<PaletteActionId, boolean>>
  now?: Date
  groupPreviewLimit?: number
  scopeLimit?: number
}

export interface PaletteSearchOutput {
  commandMode: boolean
  effectiveScope: PaletteScope
  cleanQuery: string
  tokens: string[]
  items: PaletteResultItem[]
  totalMatches: number
  countsByScope: Record<PaletteScope, number>
  otherScopeMatchCount: number
}

export interface HighlightSegment {
  text: string
  matched: boolean
}

export const PALETTE_SCOPES: ReadonlyArray<{ id: PaletteScope; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'course', label: '课程' },
  { id: 'task', label: '作业' },
  { id: 'chapter', label: '章节' },
  { id: 'material', label: '资料' },
  { id: 'note', label: '笔记' },
  { id: 'exam', label: '考试' },
  { id: 'notice', label: '通知' },
  { id: 'activity', label: '活动' },
  { id: 'command', label: '命令' }
]
