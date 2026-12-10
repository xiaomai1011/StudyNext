import { isDueAtUnknown } from '@shared/domain'
import type { PlatformStatusKind, SyncDataUpdatedEvent } from '@shared/types'
import type { StudyNextStore } from '../../../storage/store'
import type { ChaoxingPullChunk } from '../adapter'
import {
  persistChaptersList,
  persistCoursesList,
  persistExamsList,
  persistMaterialsList,
  persistNoticesList,
  persistTaskList,
  type StreamedPersistState
} from './persistence'

/** 增量落库后的界面刷新节流窗口：同一窗口内的多个切片合并成一次 IPC 通知。 */
const DATA_UPDATED_THROTTLE_MS = 200

/** 一个切片成功写库后需要补记的簿记信息。 */
type ChunkPersistMark =
  | { kind: 'courses' }
  | { kind: 'schedule' }
  | { kind: 'exams'; count: number }
  | { kind: 'notices'; count: number }
  | { kind: 'tasks'; courseExternalId: string; count: number; observedTaskExternalIds: string[] }
  | { kind: 'chapters'; courseExternalId: string; count: number }
  | { kind: 'materials'; courseExternalId: string; count: number }

/** 增量落库的入口与清理句柄；定时器必须在同步结束时统一释放。 */
interface StreamingPersister {
  streamed: StreamedPersistState
  onChunk: (chunk: ChaoxingPullChunk) => void
  dispose: () => void
}

/** 主进程操作所有权句柄：首次 await 前建立，取消/代次在异步边界统一校验。 */

/**
 * 已结算作业（已批阅/已完成、截止时间已知、且已读到分数）重复读取详情
 * 不会再产生新信息。快照在 pull 之前取，状态或证据不满足时仍完整重读。
 */
export function buildTerminalTaskDetailSkip(
  store: StudyNextStore
): ((externalId: string, platformStatusKind: PlatformStatusKind) => boolean) | undefined {
  const settled = new Map<
    string,
    {
      platformStatusKind: PlatformStatusKind
      dueAt: string
      score: string | null
      fullScore: string | null
    }
  >()
  for (const task of store.listTasks()) {
    if (task.source !== 'chaoxing' || !task.externalId) continue
    settled.set(task.externalId, {
      platformStatusKind: task.platformStatusKind,
      dueAt: task.dueAt,
      score: task.score,
      fullScore: task.fullScore
    })
  }
  if (settled.size === 0) return undefined
  return (externalId, platformStatusKind) => {
    if (platformStatusKind !== 'reviewed' && platformStatusKind !== 'done') return false
    const existing = settled.get(externalId)
    if (!existing) return false
    if (existing.platformStatusKind !== platformStatusKind) return false
    if (isDueAtUnknown(existing.dueAt)) return false
    return existing.score !== null || existing.fullScore !== null
  }
}

/**
 * 增量落库：adapter 每读到一个数据切片就立刻写入 SQLite（片内独立小事务），
 * 并通过 `onDataUpdated` 通知渲染进程静默刷新。簿记（计数、已流式课程集合）
 * 只在事务提交成功后才更新；写入失败时不标记切片，最终原子事务会重试并
 * 把真实数据库错误暴露给调用方（保持 D-006 错误可见性）。
 */
export function createStreamingPersister(
  store: StudyNextStore,
  op: { id: string; controller: AbortController },
  callbacks: {
    isCurrentWorkspace: () => boolean
    isSessionResetting: () => boolean
    onDataUpdated: (event: SyncDataUpdatedEvent) => void
  }
): StreamingPersister {
  const streamed: StreamedPersistState = {
    courseIdMap: new Map(),
    courses: false,
    schedule: false,
    exams: false,
    notices: false,
    taskCourses: new Set(),
    chapterCourses: new Set(),
    materialCourses: new Set(),
    chunksPersisted: 0,
    taskCount: 0,
    examCount: 0,
    chapterCount: 0,
    noticeCount: 0,
    materialCount: 0,
    observedTaskExternalIds: [],
    warnings: []
  }
  let lastNotifyAt = 0
  let pendingNotifyTimer: ReturnType<typeof setTimeout> | null = null
  let pendingNotifyPhase: SyncDataUpdatedEvent['phase'] | null = null
  let disposed = false

  const isBlocked = (): boolean =>
    disposed ||
    !callbacks.isCurrentWorkspace() ||
    op.controller.signal.aborted ||
    callbacks.isSessionResetting()

  const publish = (phase: SyncDataUpdatedEvent['phase']): void => {
    if (!callbacks.isCurrentWorkspace() || op.controller.signal.aborted) return
    lastNotifyAt = Date.now()
    try {
      callbacks.onDataUpdated({ opId: op.id, phase })
    } catch {
      // 界面刷新回调失败绝不能影响数据同步本身。
    }
  }

  const notifyDataUpdated = (phase: SyncDataUpdatedEvent['phase']): void => {
    if (!callbacks.isCurrentWorkspace() || op.controller.signal.aborted) return
    const elapsed = Date.now() - lastNotifyAt
    if (elapsed >= DATA_UPDATED_THROTTLE_MS) {
      if (pendingNotifyTimer !== null) {
        clearTimeout(pendingNotifyTimer)
        pendingNotifyTimer = null
        pendingNotifyPhase = null
      }
      publish(phase)
      return
    }
    // 节流窗口内只保留一个尾随定时器，最新阶段胜出：逐课程切片自然合并，
    // 不会因为课程数量多而洪水式刷新界面。
    pendingNotifyPhase = phase
    if (pendingNotifyTimer !== null) return
    pendingNotifyTimer = setTimeout(() => {
      pendingNotifyTimer = null
      const trailing = pendingNotifyPhase
      pendingNotifyPhase = null
      if (trailing) publish(trailing)
    }, DATA_UPDATED_THROTTLE_MS - elapsed)
  }

  const handlePullChunk = (chunk: ChaoxingPullChunk): void => {
    // 代次变化（账号切换）/取消/会话清理之后的迟到切片绝不落库。
    if (isBlocked()) return
    let mark: ChunkPersistMark | null = null
    let nextCourseIdMap: Map<string, string> | null = null
    try {
      const txCourseIdMap = new Map(streamed.courseIdMap)
      mark = store.runInTransaction((): ChunkPersistMark | null => {
        switch (chunk.kind) {
          case 'courses':
            if (chunk.courses.length === 0) return null
            // 课表可能稍后单独到达：课程切片只写课程本体，不覆盖已有课表。
            persistCoursesList(store, chunk.courses, null, txCourseIdMap)
            nextCourseIdMap = txCourseIdMap
            return { kind: 'courses' }
          case 'schedule':
            persistCoursesList(store, chunk.courses, chunk.schedule, txCourseIdMap)
            nextCourseIdMap = txCourseIdMap
            return chunk.courses.length > 0 ? { kind: 'schedule' } : null
          case 'exams':
            return { kind: 'exams', count: persistExamsList(store, chunk.exams) }
          case 'notices':
            return { kind: 'notices', count: persistNoticesList(store, chunk.notices, []) }
          case 'course_tasks': {
            // 课程尚未落库（如课程切片回滚）时延后整个作业切片，避免以 courseId=null 写库并被最终事务跳过。
            if (!resolveStreamedCourseId(store, chunk.courseExternalId, txCourseIdMap)) {
              return null
            }
            nextCourseIdMap = txCourseIdMap
            const persisted = persistTaskList(
              store,
              chunk.tasks,
              chunk.checkedAt,
              txCourseIdMap,
              streamed.warnings
            )
            return {
              kind: 'tasks',
              courseExternalId: chunk.courseExternalId,
              count: persisted.count,
              observedTaskExternalIds: persisted.observedTaskExternalIds
            }
          }
          case 'course_chapters': {
            if (!resolveStreamedCourseId(store, chunk.courseExternalId, txCourseIdMap)) {
              return null
            }
            nextCourseIdMap = txCourseIdMap
            return {
              kind: 'chapters',
              courseExternalId: chunk.courseExternalId,
              count: persistChaptersList(store, [chunk.chapters], txCourseIdMap)
            }
          }
          case 'course_materials': {
            if (!resolveStreamedCourseId(store, chunk.courseExternalId, txCourseIdMap)) {
              return null
            }
            nextCourseIdMap = txCourseIdMap
            return {
              kind: 'materials',
              courseExternalId: chunk.courseExternalId,
              count: persistMaterialsList(store, [chunk.materials], txCourseIdMap)
            }
          }
        }
      })
    } catch {
      // 增量写入失败不静默吞掉永久性数据库错误：不标记该切片，也不污染主键映射，
      // 最终原子事务会重新写入并把真实错误暴露给调用方（D-006）。
      return
    }
    if (nextCourseIdMap) {
      for (const [extId, id] of (nextCourseIdMap as Map<string, string>).entries()) {
        streamed.courseIdMap.set(extId, id)
      }
    }
    if (!mark) return
    streamed.chunksPersisted += 1
    switch (mark.kind) {
      case 'courses':
        streamed.courses = true
        break
      case 'schedule':
        streamed.schedule = true
        break
      case 'exams':
        streamed.exams = true
        streamed.examCount += mark.count
        break
      case 'notices':
        streamed.notices = true
        streamed.noticeCount += mark.count
        break
      case 'tasks':
        streamed.taskCourses.add(mark.courseExternalId)
        streamed.taskCount += mark.count
        streamed.observedTaskExternalIds.push(...mark.observedTaskExternalIds)
        break
      case 'chapters':
        streamed.chapterCourses.add(mark.courseExternalId)
        streamed.chapterCount += mark.count
        break
      case 'materials':
        streamed.materialCourses.add(mark.courseExternalId)
        streamed.materialCount += mark.count
        break
    }
    notifyDataUpdated(mark.kind)
  }

  return {
    streamed,
    onChunk: handlePullChunk,
    dispose: (): void => {
      disposed = true
      if (pendingNotifyTimer !== null) clearTimeout(pendingNotifyTimer)
      pendingNotifyTimer = null
      pendingNotifyPhase = null
    }
  }
}

/** 切片到达时解析课程主键；本地已有该课程时补进本轮映射。 */
function resolveStreamedCourseId(
  store: StudyNextStore,
  courseExternalId: string,
  courseIdMap: Map<string, string>
): string | null {
  const known = courseIdMap.get(courseExternalId)
  if (known) return known
  const existing = store.findCourseByExternalId('chaoxing', courseExternalId)
  if (!existing) return null
  courseIdMap.set(courseExternalId, existing.id)
  return existing.id
}
