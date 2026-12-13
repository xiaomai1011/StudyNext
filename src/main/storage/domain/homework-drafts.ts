import { existsSync, statSync } from 'node:fs'
import { resolve as resolveAbsolutePath } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type {
  HomeworkDraftLocalFile,
  HomeworkDraftQuestionAnswer,
  HomeworkDraftSummary,
  HomeworkSubmissionDraft,
  HomeworkSubmissionDraftUpsertInput
} from '@shared/types'
import { hasTable } from './common'

/**
 * 本地附件授权登记表。
 *
 * 渲染进程永远不能直接把任意磁盘路径交给主进程去 stat 或上传：只有用户真实
 * 通过文件选择器/拖拽选中的文件，或已持久化在工作区数据库中的草稿附件，才会
 * 登记在这里。登记后以不透明 `fileId` 作为对外标识，路径以绝对规范路径保存。
 */
export interface HomeworkFileAuthorizationRegistry {
  authorize: (fileId: string, filePath: string) => string
  resolvePath: (fileId: string) => string | null
  resolveAuthorizedPath: (filePath: string) => string | null
  hasPath: (filePath: string) => boolean
  rememberDraft: (draft: HomeworkSubmissionDraft | null) => void
}

const MAX_AUTHORIZED_ENTRIES = 2_000

function canonicalizeHomeworkPath(filePath: string): string {
  return resolveAbsolutePath(filePath)
}

function pathKey(filePath: string): string {
  const canonical = canonicalizeHomeworkPath(filePath)
  return process.platform === 'win32' ? canonical.toLocaleLowerCase() : canonical
}

export function createHomeworkFileAuthorizationRegistry(): HomeworkFileAuthorizationRegistry {
  const byId = new Map<string, string>()
  const byPath = new Map<string, string>()

  const remember = (fileId: string, filePath: string): string => {
    const canonical = canonicalizeHomeworkPath(filePath)
    byId.set(fileId, canonical)
    byPath.set(pathKey(canonical), canonical)
    while (byId.size > MAX_AUTHORIZED_ENTRIES) {
      const oldest = byId.keys().next()
      if (oldest.done) break
      const evictedId = oldest.value
      const evictedPath = byId.get(evictedId)
      byId.delete(evictedId)
      if (!evictedPath) continue
      // 路径索引必须随 id 一起回收：否则长期运行后 byPath 会保留已淘汰的
      // 孤儿路径，让早已不再受信任的文件继续通过 resolveAuthorizedPath()。
      const evictedKey = pathKey(evictedPath)
      let stillReferenced = false
      for (const remainingPath of byId.values()) {
        if (pathKey(remainingPath) === evictedKey) {
          stillReferenced = true
          break
        }
      }
      if (!stillReferenced) byPath.delete(evictedKey)
    }
    return canonical
  }

  return {
    authorize: (fileId, filePath) => remember(fileId, filePath),
    resolvePath: (fileId) => byId.get(fileId) ?? null,
    resolveAuthorizedPath: (filePath) => byPath.get(pathKey(filePath)) ?? null,
    hasPath: (filePath) => byPath.has(pathKey(filePath)),
    rememberDraft: (draft) => {
      if (!draft) return
      for (const answer of draft.answers) {
        for (const file of answer.files) {
          if (file.id && file.filePath) remember(file.id, file.filePath)
        }
      }
    }
  }
}

interface HomeworkSubmissionDraftRow {
  task_id: string
  answers_json: string
  auto_save_cloud_draft: number
  source_note_id: string | null
  last_probed_at: string | null
  last_staged_at: string | null
  updated_at: string
}

function hydrateLocalFile(file: HomeworkDraftLocalFile): HomeworkDraftLocalFile {
  let exists = false
  let sizeBytes = file.sizeBytes
  try {
    if (existsSync(file.filePath)) {
      const stat = statSync(file.filePath)
      if (stat.isFile()) {
        exists = true
        sizeBytes = stat.size
      }
    }
  } catch {
    exists = false
  }
  return {
    id: file.id,
    filePath: file.filePath,
    name: file.name,
    sizeBytes,
    exists
  }
}

function parseAnswersJson(raw: string): HomeworkDraftQuestionAnswer[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: HomeworkDraftQuestionAnswer[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const questionKey = typeof record.questionKey === 'string' ? record.questionKey : ''
      if (!questionKey) continue
      const questionIndex =
        typeof record.questionIndex === 'number' && Number.isFinite(record.questionIndex)
          ? Math.max(1, Math.floor(record.questionIndex))
          : out.length + 1
      const contentMarkdown =
        typeof record.contentMarkdown === 'string' ? record.contentMarkdown : ''
      const writeMode = record.writeMode === 'append' ? 'append' : 'replace'
      const rawFiles = Array.isArray(record.files) ? record.files : []
      const files: HomeworkDraftLocalFile[] = []
      for (const rawFile of rawFiles) {
        if (!rawFile || typeof rawFile !== 'object') continue
        const fileRecord = rawFile as Record<string, unknown>
        if (
          typeof fileRecord.id === 'string' &&
          typeof fileRecord.filePath === 'string' &&
          typeof fileRecord.name === 'string'
        ) {
          files.push(
            hydrateLocalFile({
              id: fileRecord.id,
              filePath: fileRecord.filePath,
              name: fileRecord.name,
              sizeBytes:
                typeof fileRecord.sizeBytes === 'number' && Number.isFinite(fileRecord.sizeBytes)
                  ? Math.max(0, Math.floor(fileRecord.sizeBytes))
                  : 0
            })
          )
        }
      }
      out.push({ questionKey, questionIndex, contentMarkdown, writeMode, files })
    }
    return out
  } catch {
    return []
  }
}

function mapRow(row: HomeworkSubmissionDraftRow): HomeworkSubmissionDraft {
  return {
    taskId: row.task_id,
    answers: parseAnswersJson(row.answers_json),
    autoSaveCloudDraft: row.auto_save_cloud_draft !== 0,
    sourceNoteId: row.source_note_id,
    lastProbedAt: row.last_probed_at,
    lastStagedAt: row.last_staged_at,
    updatedAt: row.updated_at
  }
}

export function getHomeworkSubmissionDraft(
  db: DatabaseSync,
  readOnly: boolean,
  taskId: string
): HomeworkSubmissionDraft | null {
  if (readOnly && !hasTable(db, 'homework_submission_drafts')) return null
  const row = db
    .prepare('SELECT * FROM homework_submission_drafts WHERE task_id = ?')
    .get(taskId) as HomeworkSubmissionDraftRow | undefined
  return row ? mapRow(row) : null
}

export function saveHomeworkSubmissionDraft(
  db: DatabaseSync,
  taskId: string,
  input: HomeworkSubmissionDraftUpsertInput
): HomeworkSubmissionDraft {
  const now = new Date().toISOString()
  const existing = db
    .prepare(
      'SELECT last_probed_at, last_staged_at FROM homework_submission_drafts WHERE task_id = ?'
    )
    .get(taskId) as { last_probed_at: string | null; last_staged_at: string | null } | undefined
  const sanitizedAnswers = input.answers.map((answer) => ({
    questionKey: answer.questionKey,
    questionIndex: answer.questionIndex,
    contentMarkdown: answer.contentMarkdown,
    writeMode: answer.writeMode,
    files: answer.files.map((file) => ({
      id: file.id,
      filePath: file.filePath,
      name: file.name,
      sizeBytes: file.sizeBytes
    }))
  }))
  db.prepare(
    `INSERT INTO homework_submission_drafts
      (task_id, answers_json, auto_save_cloud_draft, source_note_id, last_probed_at, last_staged_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(task_id) DO UPDATE SET
      answers_json = excluded.answers_json,
      auto_save_cloud_draft = excluded.auto_save_cloud_draft,
      source_note_id = excluded.source_note_id,
      updated_at = excluded.updated_at`
  ).run(
    taskId,
    JSON.stringify(sanitizedAnswers),
    input.autoSaveCloudDraft ? 1 : 0,
    input.sourceNoteId ?? null,
    existing?.last_probed_at ?? null,
    existing?.last_staged_at ?? null,
    now
  )
  return getHomeworkSubmissionDraft(db, false, taskId)!
}

export function markHomeworkDraftTimestamps(
  db: DatabaseSync,
  readOnly: boolean,
  taskId: string,
  patch: { lastProbedAt?: string; lastStagedAt?: string }
): void {
  if (readOnly || !hasTable(db, 'homework_submission_drafts')) return
  const existing = db
    .prepare('SELECT task_id FROM homework_submission_drafts WHERE task_id = ?')
    .get(taskId) as { task_id: string } | undefined
  const now = new Date().toISOString()
  if (!existing) {
    db.prepare(
      `INSERT INTO homework_submission_drafts
        (task_id, answers_json, auto_save_cloud_draft, source_note_id, last_probed_at, last_staged_at, updated_at)
       VALUES (?, '[]', 1, NULL, ?, ?, ?)`
    ).run(taskId, patch.lastProbedAt ?? null, patch.lastStagedAt ?? null, now)
    return
  }
  if (patch.lastProbedAt !== undefined) {
    db.prepare('UPDATE homework_submission_drafts SET last_probed_at = ? WHERE task_id = ?').run(
      patch.lastProbedAt,
      taskId
    )
  }
  if (patch.lastStagedAt !== undefined) {
    db.prepare('UPDATE homework_submission_drafts SET last_staged_at = ? WHERE task_id = ?').run(
      patch.lastStagedAt,
      taskId
    )
  }
}

export function clearHomeworkSubmissionDraft(db: DatabaseSync, taskId: string): void {
  db.prepare('DELETE FROM homework_submission_drafts WHERE task_id = ?').run(taskId)
}

/**
 * Fast SQLite-only summary of all non-empty homework drafts for list badges.
 * Avoids touching the filesystem (`statSync`) so bootstrap stays sub-millisecond.
 */
export function listHomeworkDraftSummaries(
  db: DatabaseSync,
  readOnly: boolean
): Record<string, HomeworkDraftSummary> {
  if (readOnly && !hasTable(db, 'homework_submission_drafts')) return {}
  if (!hasTable(db, 'homework_submission_drafts')) return {}
  const rows = db
    .prepare(
      'SELECT task_id, answers_json, last_staged_at, updated_at FROM homework_submission_drafts'
    )
    .all() as Array<
    Pick<HomeworkSubmissionDraftRow, 'task_id' | 'answers_json' | 'last_staged_at' | 'updated_at'>
  >
  const result: Record<string, HomeworkDraftSummary> = {}
  for (const row of rows) {
    let textLength = 0
    let fileCount = 0
    try {
      const parsed = JSON.parse(row.answers_json) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          if (typeof rec.contentMarkdown === 'string') {
            textLength += rec.contentMarkdown.trim().length
          }
          if (Array.isArray(rec.files)) {
            fileCount += rec.files.length
          }
        }
      }
    } catch {
      // Malformed JSON ignored safely; lastStagedAt still preserved if set.
    }
    const hasText = textLength > 0
    if (!hasText && fileCount === 0 && !row.last_staged_at) continue
    result[row.task_id] = {
      taskId: row.task_id,
      hasText,
      textLength,
      fileCount,
      updatedAt: row.updated_at,
      lastStagedAt: row.last_staged_at
    }
  }
  return result
}
