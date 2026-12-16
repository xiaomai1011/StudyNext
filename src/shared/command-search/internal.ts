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
import type {
  PaletteActionId,
  PaletteGroupId,
  PaletteMatchTier,
  PaletteResultItem,
  PaletteSearchInput,
  PaletteScope
} from './types'

export interface PageDefinition {
  target: NavigateTarget
  title: string
  subtitle: string
  keywords: string
  shortcut?: string
}

export interface ActionDefinition {
  actionId: PaletteActionId
  title: string
  subtitle: string
  keywords: string
  shortcut?: string
  commandOnlyInEmpty?: boolean
}

/** Return shape of `parsePaletteQuery` (the public signature keeps it inline). */
export interface ParsedPaletteQuery {
  commandMode: boolean
  effectiveScope: PaletteScope
  cleanQuery: string
  tokens: string[]
}

/** Groups that can hold scored matches (the synthetic landing groups cannot). */
export type MatchedGroupId = Exclude<PaletteGroupId, 'urgent' | 'recent'>

export type MatchedByGroup = Record<MatchedGroupId, PaletteResultItem[]>

/** Everything the per-domain item builders need to describe a candidate row. */
export interface PaletteBuildContext {
  now: Date
  courseById: ReadonlyMap<string, Course>
  chapterById: ReadonlyMap<string, Chapter>
  duplicateCourseNames: ReadonlySet<string>
  courseTags: ReadonlyMap<string, string>
  taskLabelSignatureCounts: ReadonlyMap<string, number>
  taskExtIdSignatureCounts: ReadonlyMap<string, number>
  materialSameCourseNameCounts: ReadonlyMap<string, number>
  materialDisplaySignatureCounts: ReadonlyMap<string, number>
  getTaskDueLabel: (task: Task) => string
}

/** Item builders produced by `createPaletteBuilders`. */
export interface PaletteItemBuilders {
  buildPageItem: (
    def: PageDefinition,
    score: number,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildActionItem: (
    def: ActionDefinition,
    score: number,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildCourseItem: (
    course: Course,
    score: number,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildTaskItem: (
    task: Task,
    score: number,
    groupOverride?: 'urgent',
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildChapterItem: (
    chapter: Chapter,
    score: number,
    matchedSectionLabel: string | null,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildMaterialItem: (
    material: Material,
    score: number,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildExamItem: (exam: Exam, score: number, matchTier?: PaletteMatchTier) => PaletteResultItem
  buildNoticeItem: (
    notice: AppNotice,
    score: number,
    snippet: string | null,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildNoteItem: (
    note: StudyNote,
    score: number,
    snippet: string | null,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildActivityItem: (
    activity: CourseActivityDto,
    score: number,
    matchTier?: PaletteMatchTier
  ) => PaletteResultItem
  buildLoadMoreItem: (
    group: Exclude<PaletteGroupId, 'urgent'>,
    targetScope: Exclude<PaletteScope, 'all'>,
    shownCount: number,
    totalCount: number
  ) => PaletteResultItem
}

/** Shared runtime state handed to the browse (empty query) and match (scored) passes. */
export interface PaletteSearchContext {
  input: PaletteSearchInput
  parsed: ParsedPaletteQuery
  fullQuery: string
  now: Date
  nowMs: number
  groupPreviewLimit: number
  scopeLimit: number
  courseById: ReadonlyMap<string, Course>
  chapterById: ReadonlyMap<string, Chapter>
  duplicateCourseNames: ReadonlySet<string>
  courseTags: ReadonlyMap<string, string>
  dedupedMaterials: Material[]
  allNotes: readonly StudyNote[]
  allActivities: readonly CourseActivityDto[]
  activeActions: ActionDefinition[]
  getTaskDueLabel: (task: Task) => string
  materialSameCourseNameCounts: ReadonlyMap<string, number>
  materialDisplaySignatureCounts: ReadonlyMap<string, number>
  taskLabelSignatureCounts: ReadonlyMap<string, number>
  taskExtIdSignatureCounts: ReadonlyMap<string, number>
  builders: PaletteItemBuilders
}
