import type { CourseLearningProgress, CourseScoreOverviewDto, TaskUpsertInput } from '@shared/types'
import type { ProviderCourseInput, UnipusChapterInput } from '../../storage/domain/courses'
import type { ProviderMaterialInput } from '../../storage/domain/materials-downloads'
import type {
  ProviderExamInput,
  ProviderNoticeInput
} from '../../storage/domain/notes-notices-exams'
import type { UpsertImportedTaskOptions } from '../../storage/domain/tasks'

/** Issued by the official portal. This object lives only in the main process. */
export interface UnipusAuthContext {
  authorization: string
  openId: string
  schoolId: string
  displayName: string | null
  schoolName: string | null
  /** Unix milliseconds, when the portal or JWT supplies an expiry. */
  jwtExpire: number | null
  /** Opaque official refresh token, never returned via IPC or stored by StudyNext. */
  refreshToken?: string | null
  /** Unix milliseconds, when supplied by the official portal. */
  refreshTokenExpire?: number | null
}

export interface UnipusCourseResource {
  courseResourceId: string
  resourceId: string | null
  courseInstanceId: string | null
  strategyId: string | null
  finishedPoints: number | null
  totalPoints: number | null
}

export interface UnipusCourse extends ProviderCourseInput {
  source: 'unipus'
  instanceId: string | null
  schoolCourseId: string | null
  learningProgress: CourseLearningProgress
  resources: UnipusCourseResource[]
}

export interface UnipusCourseDetailRequest {
  courseResourceId: string
  courseId: string
  resourceId: string
  courseInstanceId: string
  strategyId: string
}

export type UnipusHomeworkStatus = 0 | 1 | 2

export interface UnipusHomeworkPage {
  status: UnipusHomeworkStatus
  items: readonly unknown[]
}

export interface UnipusTask {
  courseExternalId: string | null
  teacherName: string | null
  input: Omit<TaskUpsertInput, 'courseId' | 'reminderOffsets'>
  platform: UpsertImportedTaskOptions & { source: 'unipus' }
  scoreText: string | null
}

export interface UnipusChapter extends Omit<UnipusChapterInput, 'courseId'> {
  source: 'unipus'
}

export type UnipusCourseContentRequest = { courseInstanceId: string } & (
  | { kind: 'outline'; openId?: never; unitId?: never }
  | { kind: 'course_progress'; openId: string; unitId?: never }
  | { kind: 'unit_progress'; openId: string; unitId: string }
)

export type UnipusCourseContentObservation = UnipusCourseContentRequest & {
  courseResourceId?: string | null
  coursewareBaseUrl?: string | null
  classId?: string
  payload: unknown
}

export interface UnipusCourseData {
  course: UnipusCourse
  chapters: UnipusChapter[]
  materials: ProviderMaterialInput[]
  score: CourseScoreOverviewDto | null
}

export interface UnipusSyncData {
  courses: UnipusCourseData[]
  tasks: UnipusTask[]
  exams: ProviderExamInput[]
  notices: ProviderNoticeInput[]
}
