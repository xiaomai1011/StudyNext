import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudyNextStore } from '../../src/main/storage/store'
import type { DataSource, JwxtNotice } from '../../src/shared/types'

let store: StudyNextStore
const stores: StudyNextStore[] = []
const directories: string[] = []

beforeEach(() => {
  store = trackStore(new StudyNextStore(':memory:'))
})

afterEach(() => {
  for (const instance of stores.splice(0)) {
    if (instance.db.isOpen) instance.close()
  }
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function trackStore(instance: StudyNextStore): StudyNextStore {
  stores.push(instance)
  return instance
}

const publishedAt = '2026-09-01T08:00:00.000Z'

function upsertNotice(
  externalId: string,
  source: DataSource,
  read: boolean | null | undefined
): void {
  store.upsertProviderNotice(
    {
      externalId,
      title: `通知 ${externalId}`,
      body: `正文 ${externalId}`,
      publishedAt,
      ...(read === undefined ? {} : { read })
    },
    source
  )
}

function readStateOf(externalId: string): boolean | null | undefined {
  const row = store.db
    .prepare('SELECT is_read FROM app_notices WHERE external_id = ?')
    .get(externalId) as { is_read: number | null } | undefined
  if (!row) throw new Error(`notice ${externalId} not found`)
  return row.is_read === null ? null : row.is_read === 1
}

function noticeIdOf(externalId: string): string {
  const row = store.db
    .prepare('SELECT id FROM app_notices WHERE external_id = ?')
    .get(externalId) as { id: string } | undefined
  if (!row) throw new Error(`notice ${externalId} not found`)
  return row.id
}

describe('通知已读状态持久化', () => {
  it('markNoticeRead 可将学习通 / U校园 / 教务系统未读通知标记为已读', () => {
    for (const source of ['chaoxing', 'unipus', 'jwxt'] as const) {
      upsertNotice(`unread-${source}`, source, false)
      const id = noticeIdOf(`unread-${source}`)
      const notices = store.markNoticeRead(id)
      const notice = notices.find((row) => row.id === id)
      expect(notice?.read).toBe(true)
      expect(readStateOf(`unread-${source}`)).toBe(true)
    }
  })

  it('重复同步上游 read=false / read=null 时保留本地已读状态', () => {
    upsertNotice('monotonic', 'chaoxing', false)
    const id = noticeIdOf('monotonic')
    store.markNoticeRead(id)
    expect(readStateOf('monotonic')).toBe(true)

    upsertNotice('monotonic', 'chaoxing', false)
    expect(readStateOf('monotonic')).toBe(true)

    upsertNotice('monotonic', 'chaoxing', null)
    expect(readStateOf('monotonic')).toBe(true)

    upsertNotice('monotonic', 'chaoxing', undefined)
    expect(readStateOf('monotonic')).toBe(true)
  })

  it('未读通知仍可被上游 read=true 推进为已读，且 read=false 保持未读', () => {
    upsertNotice('upstream-read', 'unipus', false)
    expect(readStateOf('upstream-read')).toBe(false)
    upsertNotice('upstream-read', 'unipus', true)
    expect(readStateOf('upstream-read')).toBe(true)

    upsertNotice('upstream-unread', 'unipus', null)
    expect(readStateOf('upstream-unread')).toBeNull()
    upsertNotice('upstream-unread', 'unipus', false)
    expect(readStateOf('upstream-unread')).toBe(false)
  })

  it('教务系统重复合并同步保留本地已读状态', () => {
    const notice: JwxtNotice = {
      id: 'jwxt-notice-1',
      title: '教务通知',
      body: '选课安排',
      publishedAt,
      url: null,
      updatedAt: publishedAt
    }
    store.persistJwxtSyncAndMerge({ notices: { state: 'valid', data: [notice] } })
    const id = noticeIdOf('jwxt:jwxt-notice-1')
    expect(readStateOf('jwxt:jwxt-notice-1')).toBe(false)
    store.markNoticeRead(id)
    expect(readStateOf('jwxt:jwxt-notice-1')).toBe(true)

    store.persistJwxtSyncAndMerge({ notices: { state: 'valid', data: [notice] } })
    expect(readStateOf('jwxt:jwxt-notice-1')).toBe(true)
  })

  it('markAllNoticesRead 标记所有未读通知但不改动 read=null 的通知', () => {
    upsertNotice('all-chaoxing', 'chaoxing', false)
    upsertNotice('all-unipus', 'unipus', false)
    upsertNotice('all-jwxt', 'jwxt', false)
    upsertNotice('all-null', 'chaoxing', null)
    upsertNotice('all-already', 'unipus', true)

    const notices = store.markAllNoticesRead()
    const byExternalId = new Map(
      store.db
        .prepare('SELECT external_id, is_read FROM app_notices')
        .all()
        .map((row) => {
          const typed = row as unknown as { external_id: string; is_read: number | null }
          return [typed.external_id, typed.is_read === null ? null : typed.is_read === 1] as const
        })
    )
    expect(byExternalId.get('all-chaoxing')).toBe(true)
    expect(byExternalId.get('all-unipus')).toBe(true)
    expect(byExternalId.get('all-jwxt')).toBe(true)
    expect(byExternalId.get('all-already')).toBe(true)
    expect(byExternalId.get('all-null')).toBeNull()
    expect(notices.find((row) => row.id === noticeIdOf('all-chaoxing'))?.read).toBe(true)
  })

  it('markAllNoticesRead(ids) 只标记指定未读通知', () => {
    upsertNotice('scoped-a', 'chaoxing', false)
    upsertNotice('scoped-b', 'chaoxing', false)
    const idA = noticeIdOf('scoped-a')

    store.markAllNoticesRead([idA, idA, `  ${idA}  `])
    expect(readStateOf('scoped-a')).toBe(true)
    expect(readStateOf('scoped-b')).toBe(false)

    const beforeEmpty = store.listNotices()
    const afterEmpty = store.markAllNoticesRead([])
    expect(afterEmpty).toEqual(beforeEmpty)
    expect(readStateOf('scoped-b')).toBe(false)
  })

  it('只读工作区拒绝修改通知状态', () => {
    const dir = mkdtempSync(join(tmpdir(), 'studynext-notices-readonly-'))
    directories.push(dir)
    const file = join(dir, 'workspace.sqlite')
    const writable = trackStore(new StudyNextStore(file))
    writable.upsertProviderNotice({
      externalId: 'readonly-notice',
      title: '只读通知',
      body: '正文',
      publishedAt,
      read: false
    })
    const id = (
      writable.db
        .prepare('SELECT id FROM app_notices WHERE external_id = ?')
        .get('readonly-notice') as {
        id: string
      }
    ).id
    writable.close()

    const readOnly = trackStore(new StudyNextStore(file, { readOnly: true }))
    expect(() => readOnly.markNoticeRead(id)).toThrow('只读历史工作区不能修改通知状态')
    expect(() => readOnly.markAllNoticesRead()).toThrow('只读历史工作区不能修改通知状态')
    expect(() => readOnly.markAllNoticesRead([id])).toThrow('只读历史工作区不能修改通知状态')
  })
})
