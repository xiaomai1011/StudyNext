import type { TaskPriority } from '@shared/types'
import type { TaskDeadlineFilter, TaskSortMode, TaskStatusFilter } from '@shared/task-workflow'
import { DEFAULT_SOURCE_FILTER, type SourceFilter } from './platform-filter'

interface TaskFilterSession {
  status: TaskStatusFilter
  deadline: TaskDeadlineFilter
  courseId: string
  priority: TaskPriority | 'all'
  sortMode: TaskSortMode
  source: SourceFilter
}

const defaults: TaskFilterSession = {
  status: 'all',
  deadline: 'all',
  courseId: 'all',
  priority: 'all',
  sortMode: 'due',
  source: DEFAULT_SOURCE_FILTER
}
const savedByWorkspace = new Map<string, TaskFilterSession>()

export function readTaskFilterSession(workspaceId: string): TaskFilterSession {
  return savedByWorkspace.get(workspaceId) ?? defaults
}

export function saveTaskFilterSession(workspaceId: string, filters: TaskFilterSession): void {
  savedByWorkspace.set(workspaceId, filters)
}

export function overdueTaskFilterSession(): TaskFilterSession {
  // The dashboard count covers all courses and platforms, not the last task search.
  return { ...defaults, status: 'todo', deadline: 'overdue' }
}
