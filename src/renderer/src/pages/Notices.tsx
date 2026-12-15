import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  BellRing,
  Check,
  CheckCheck,
  ExternalLink,
  LogIn,
  NotebookPen,
  Plus,
  RefreshCw,
  Search
} from 'lucide-react'
import type { AppNotice, Course } from '@shared/types'
import { findUniqueCourseByName } from '@shared/course-context'
import { Button, EmptyState } from '../ui/primitives'
import { SourceFilterPills, SourcePill } from '../components/SourceBadges'
import {
  DEFAULT_SOURCE_FILTER,
  filterBySource,
  shouldShowSourceFilter,
  matchesSourceFilter,
  sourceGroupLabel,
  type SourceFilter
} from '../lib/platform-filter'

interface NoticesProps {
  notices: AppNotice[]
  courses: Course[]
  authenticated?: boolean | undefined
  onConnectChaoxing?: (() => void) | undefined
  onQuickSync?: (() => void) | undefined
  focusCourseName?: string | null
  onFocusHandled?: () => void
  focusedNoticeId?: string | null | undefined
  onConsumeFocusedNotice?: (() => void) | undefined
  onOpenCourse: (course: Course) => void
  onCreateTaskFromNotice?: ((notice: AppNotice, course: Course | null) => void) | undefined
  onSaveNoticeAsNote?: ((notice: AppNotice, course: Course | null) => void) | undefined
  /** 只读历史工作区：不可修改已读状态。 */
  readOnly?: boolean | undefined
  onMarkNoticeRead?: ((id: string) => Promise<void>) | undefined
  onMarkAllNoticesRead?: ((ids?: string[]) => Promise<void>) | undefined
}

const FOCUS_HIGHLIGHT_MS = 2400

function noticeMatchesKeyword(notice: AppNotice, needle: string): boolean {
  if (!needle) return true
  return `${notice.title} ${notice.body} ${notice.courseName ?? ''} ${notice.sender ?? ''}`
    .toLowerCase()
    .includes(needle)
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date)
}

export function Notices({
  notices: allNotices,
  courses,
  authenticated = false,
  onConnectChaoxing,
  onQuickSync,
  focusCourseName,
  onFocusHandled,
  focusedNoticeId,
  onConsumeFocusedNotice,
  onOpenCourse,
  onCreateTaskFromNotice,
  onSaveNoticeAsNote,
  readOnly = false,
  onMarkNoticeRead,
  onMarkAllNoticesRead
}: NoticesProps) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(DEFAULT_SOURCE_FILTER)
  const [highlightedNoticeId, setHighlightedNoticeId] = useState<string | null>(null)
  // 标记已读进行中：防止重复点击与并发批量操作。
  const [markingId, setMarkingId] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const highlightTimerRef = useRef<number | null>(null)
  const lastFocusedNoticeRef = useRef<string | null>(null)
  const filterSwitchRef = useRef<HTMLDivElement | null>(null)
  const [filterSlider, setFilterSlider] = useState<{
    left: number
    width: number
    ready: boolean
  }>({ left: 0, width: 0, ready: false })

  useEffect(() => {
    if (!focusCourseName) return
    setQuery(focusCourseName)
    setFilter('all')
    onFocusHandled?.()
  }, [focusCourseName, onFocusHandled])

  const showSourceFilter = useMemo(
    () => shouldShowSourceFilter(allNotices, sourceFilter),
    [allNotices, sourceFilter]
  )

  const notices = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return filterBySource(allNotices, sourceFilter).filter((notice) => {
      if (filter === 'unread' && notice.read !== false) return false
      return noticeMatchesKeyword(notice, needle)
    })
  }, [allNotices, filter, query, sourceFilter])

  // One-shot deep-link focus (4A-01): consume the request, reveal the row behind any
  // active filter/search, then clear the highlight after a short pulse.
  useEffect(() => {
    if (!focusedNoticeId) {
      lastFocusedNoticeRef.current = null
      return
    }
    if (lastFocusedNoticeRef.current === focusedNoticeId) return
    lastFocusedNoticeRef.current = focusedNoticeId
    onConsumeFocusedNotice?.()

    const target = allNotices.find((notice) => notice.id === focusedNoticeId)
    if (!target) return

    if (filter === 'unread' && target.read !== false) setFilter('all')
    if (!matchesSourceFilter(target.source, sourceFilter)) setSourceFilter('all')
    const pendingQuery = focusCourseName ?? query
    if (!noticeMatchesKeyword(target, pendingQuery.trim().toLowerCase())) setQuery('')

    setHighlightedNoticeId(focusedNoticeId)
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedNoticeId(null)
      highlightTimerRef.current = null
    }, FOCUS_HIGHLIGHT_MS)

    window.requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(
        `.notice-row[data-notice-id="${CSS.escape(focusedNoticeId)}"]`
      )
      row?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [
    allNotices,
    filter,
    focusCourseName,
    focusedNoticeId,
    onConsumeFocusedNotice,
    query,
    sourceFilter
  ])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }
  }, [])

  const unread = allNotices.filter((notice) => notice.read === false).length
  // 当前筛选 / 搜索下可见的未读通知：批量按钮只作用于它们，避免误伤被过滤掉的未读。
  const visibleUnreadIds = useMemo(
    () => notices.filter((notice) => notice.read === false).map((notice) => notice.id),
    [notices]
  )
  const hasFilter = filter !== 'all' || sourceFilter !== 'all' || query.trim() !== ''
  const scopedMarkAll = hasFilter && visibleUnreadIds.length > 0 && visibleUnreadIds.length < unread

  const runMarkRead = async (id: string): Promise<void> => {
    if (!onMarkNoticeRead || readOnly || markingAll || markingId === id) return
    setMarkingId(id)
    try {
      await onMarkNoticeRead(id)
    } catch {
      // 上层已用 toast 反馈失败；这里只负责复位进行中状态。
    } finally {
      setMarkingId((current) => (current === id ? null : current))
    }
  }

  const runMarkAllRead = async (ids?: string[]): Promise<void> => {
    if (!onMarkAllNoticesRead || readOnly || markingAll) return
    setMarkingAll(true)
    try {
      await onMarkAllNoticesRead(ids)
    } catch {
      // 同上：失败反馈由上层 toast 负责。
    } finally {
      setMarkingAll(false)
    }
  }

  // 「全部 / 未读」分段器的平滑滑动底板：纯装饰，不参与命中测试。
  useLayoutEffect(() => {
    const root = filterSwitchRef.current
    if (!root) return
    const measure = (): void => {
      const active = root.querySelector<HTMLElement>('button.active')
      if (!active) {
        setFilterSlider((prev) => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const left = active.offsetLeft
      const width = active.offsetWidth
      setFilterSlider((prev) =>
        prev.ready && prev.left === left && prev.width === width
          ? prev
          : { left, width, ready: true }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    root.querySelectorAll('button').forEach((button) => observer.observe(button))
    return () => observer.disconnect()
  }, [filter, allNotices.length, unread])

  return (
    <section className="page notices-page">
      <header className="page-header ds-page-header">
        <div className="page-header-copy ds-page-header-copy">
          <div className="eyebrow ds-eyebrow">
            <BellRing size={12} /> 平台消息
          </div>
          <h1 className="page-title ds-page-title">通知中心</h1>
          <p className="page-subtitle ds-page-subtitle">
            按时间和课程查看通知，打开原始消息继续处理。
          </p>
        </div>
        <div className="notices-summary">
          <span>
            共 <strong>{allNotices.length}</strong> 条
          </span>
          <span>
            未读 <strong>{unread}</strong>
          </span>
          {unread > 0 && onMarkAllNoticesRead ? (
            <button
              type="button"
              className="btn small notice-mark-all-btn"
              data-testid="notices-mark-all-read"
              disabled={readOnly || markingAll}
              title={readOnly ? '只读工作区无法修改已读状态' : '标为已读后，后续同步仍保持已读'}
              onClick={() => {
                void (scopedMarkAll ? runMarkAllRead(visibleUnreadIds) : runMarkAllRead())
              }}
            >
              <CheckCheck size={13} aria-hidden="true" />
              {scopedMarkAll ? `本页已读 (${visibleUnreadIds.length})` : '全部标为已读'}
            </button>
          ) : null}
        </div>
      </header>

      <div className="notices-toolbar">
        <label className="search-box">
          <Search size={15} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题、课程或发送人"
            aria-label="搜索通知"
          />
        </label>
        <div
          className={
            filterSlider.ready
              ? 'segmented notice-filter-switch has-slider'
              : 'segmented notice-filter-switch'
          }
          ref={filterSwitchRef}
        >
          <span
            className={
              filterSlider.ready ? 'notice-filter-slider is-ready' : 'notice-filter-slider'
            }
            style={{
              transform: `translateX(${filterSlider.left}px)`,
              width: `${filterSlider.width}px`
            }}
            aria-hidden="true"
          />
          <button
            type="button"
            className={filter === 'all' ? 'active' : ''}
            onClick={() => setFilter('all')}
          >
            全部 {allNotices.length}
          </button>
          <button
            type="button"
            className={filter === 'unread' ? 'active' : ''}
            onClick={() => setFilter('unread')}
          >
            未读 {unread}
          </button>
        </div>
        {showSourceFilter ? (
          <SourceFilterPills items={allNotices} value={sourceFilter} onChange={setSourceFilter} />
        ) : null}
        {sourceFilter !== 'all' ? (
          <button
            type="button"
            className="notices-reset-filters"
            onClick={() => {
              setSourceFilter('all')
              setFilter('all')
              setQuery('')
            }}
          >
            清除全部筛选
          </button>
        ) : null}
      </div>

      <div className="notices-list panel">
        {notices.length === 0 ? (
          <EmptyState
            icon={<BellRing size={22} />}
            title={
              allNotices.length === 0
                ? authenticated
                  ? '暂无学习通通知'
                  : '登录学习通后查看课程通知'
                : '没有符合条件的通知'
            }
            description={
              allNotices.length === 0
                ? authenticated
                  ? '当前还没有同步到课程通知或系统消息，点击下方按钮可立即刷新。'
                  : '登录学习通账号后，课程公告、作业提醒与教师消息会自动同步到这里。'
                : '尝试清除搜索关键词或切换“全部 / 未读”筛选。'
            }
            {...(allNotices.length === 0 && !authenticated && onConnectChaoxing
              ? {
                  action: (
                    <Button variant="primary" size="sm" onClick={onConnectChaoxing}>
                      <LogIn size={13} /> 登录学习通
                    </Button>
                  )
                }
              : allNotices.length === 0 && authenticated && onQuickSync
                ? {
                    action: (
                      <Button variant="primary" size="sm" onClick={onQuickSync}>
                        <RefreshCw size={13} /> 立即同步通知
                      </Button>
                    )
                  }
                : {})}
          />
        ) : (
          notices.map((notice) => {
            const course = findUniqueCourseByName(courses, notice.courseName)
            const isHighlighted = highlightedNoticeId === notice.id
            return (
              <article
                className={[
                  'notice-row',
                  notice.read === false ? 'unread' : 'is-read',
                  isHighlighted ? 'is-focused' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
                key={notice.id}
                data-notice-id={notice.id}
                data-focused={isHighlighted ? 'true' : 'false'}
                style={
                  {
                    '--notice-accent': course?.color ?? 'var(--ds-accent)'
                  } as CSSProperties
                }
              >
                <span className="notice-marker" aria-hidden="true" />
                <div className="notice-main">
                  <div className="notice-title">
                    <strong>{notice.title}</strong>
                    <SourcePill source={notice.source} />
                    {notice.read === false ? <span className="badge info">未读</span> : null}
                  </div>
                  <p className="notice-body">{notice.body}</p>
                  <div className="notice-meta">
                    <span>{notice.courseName || '课程通知'}</span>
                    <span>{notice.sender?.trim() || sourceGroupLabel(notice.source)}</span>
                    <span>{formatTime(notice.publishedAt)}</span>
                  </div>
                </div>
                <div className="notice-actions">
                  {onMarkNoticeRead && notice.read === false ? (
                    <button
                      type="button"
                      className="btn ghost small notice-mark-read-btn"
                      data-testid="notice-mark-read"
                      title="标记为已读（同步后仍保持已读）"
                      disabled={readOnly || markingAll || markingId === notice.id}
                      onClick={() => void runMarkRead(notice.id)}
                    >
                      <Check size={13} aria-hidden="true" /> 已读
                    </button>
                  ) : null}
                  {onCreateTaskFromNotice ? (
                    <button
                      type="button"
                      className="btn ghost small"
                      title="以本通知内容新建本地任务与提醒"
                      onClick={() => onCreateTaskFromNotice(notice, course)}
                    >
                      <Plus size={13} /> 转为任务
                    </button>
                  ) : null}
                  {onSaveNoticeAsNote ? (
                    <button
                      type="button"
                      className="btn ghost small"
                      title="将本通知保存为学习笔记"
                      onClick={() => onSaveNoticeAsNote(notice, course)}
                    >
                      <NotebookPen size={13} /> 存为笔记
                    </button>
                  ) : null}
                  {course ? (
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => onOpenCourse(course)}
                    >
                      进入课程
                    </button>
                  ) : null}
                  {notice.url ? (
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => void window.studynext.app.openExternal(notice.url!)}
                    >
                      打开 <ExternalLink size={13} />
                    </button>
                  ) : null}
                </div>
              </article>
            )
          })
        )}
      </div>
    </section>
  )
}
