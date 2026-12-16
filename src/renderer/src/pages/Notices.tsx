import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  BellRing,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  ExternalLink,
  LogIn,
  NotebookPen,
  Plus,
  RefreshCw,
  Search
} from 'lucide-react'
import type { AppNotice, Course } from '@shared/types'
import {
  findMatchingCoursesByName,
  groupNoticesByDate,
  parseNoticeContent,
  resolveScopedMarkReadPlan,
  type NoticeStructuredField,
  type NoticeVisualKind,
  type ParsedNoticeContent
} from '@shared/notice-format'
import { getCourseClassLabel } from '@shared/course-identity'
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
const COPY_FEEDBACK_MS = 1500

type NoticeKindFilter = 'all' | NoticeVisualKind

const KIND_FILTER_OPTIONS: ReadonlyArray<{ value: NoticeKindFilter; label: string }> = [
  { value: 'all', label: '全部类型' },
  { value: 'exam', label: '考试' },
  { value: 'homework', label: '作业' },
  { value: 'announcement', label: '公告' }
]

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

/** 结构化事实网格：两列「标签 / 值」，供右侧精读面板与窄屏行内展开共用。 */
function NoticeFieldGrid({ fields }: { fields: readonly NoticeStructuredField[] }) {
  return (
    <dl className="notice-fields">
      {fields.map((field, index) => (
        <div className="notice-field" key={`${field.label}-${index}`}>
          <dt>{field.label}</dt>
          <dd>{field.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** 同名多教学班消歧：候选教学班选择区，右侧精读面板与窄屏行内展开共用同一份结构。 */
function NoticeCoursePicker({
  matches,
  pickedCourseId,
  onPick,
  onOpenCourse
}: {
  matches: readonly Course[]
  pickedCourseId: string | null
  onPick: (courseId: string) => void
  onOpenCourse: (course: Course) => void
}) {
  return (
    <div className="notice-course-picker">
      <p className="notice-course-picker-label">
        同名课程 {matches.length} 个教学班，请选择要操作的教学班
      </p>
      <ul className="notice-course-picker-list">
        {matches.map((course) => {
          const isPicked = pickedCourseId === course.id
          return (
            <li key={course.id}>
              <button
                type="button"
                className={isPicked ? 'notice-course-option is-picked' : 'notice-course-option'}
                aria-pressed={isPicked}
                onClick={() => onPick(course.id)}
              >
                <span
                  className="notice-course-dot"
                  style={{ background: course.color }}
                  aria-hidden="true"
                />
                <span className="notice-course-option-main">
                  <span className="notice-course-option-name">
                    {course.className?.trim() || getCourseClassLabel(course)}
                  </span>
                  <span className="notice-course-option-sub">
                    {course.teacher?.trim() || '教师待确认'} · {sourceGroupLabel(course.source)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="notice-course-option-go"
                onClick={() => onOpenCourse(course)}
              >
                进入
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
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
  const [kindFilter, setKindFilter] = useState<NoticeKindFilter>('all')
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>(DEFAULT_SOURCE_FILTER)
  const [highlightedNoticeId, setHighlightedNoticeId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set<string>())
  const [picked, setPicked] = useState<{ noticeId: string; courseId: string } | null>(null)
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null)
  // 标记已读进行中：防止重复点击与并发批量操作。
  const [markingId, setMarkingId] = useState<string | null>(null)
  const [markingAll, setMarkingAll] = useState(false)
  const highlightTimerRef = useRef<number | null>(null)
  const copyTimerRef = useRef<number | null>(null)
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

  const parsedById = useMemo(() => {
    const map = new Map<string, ParsedNoticeContent>()
    for (const notice of allNotices) map.set(notice.id, parseNoticeContent(notice))
    return map
  }, [allNotices])

  const courseMatchesById = useMemo(() => {
    const map = new Map<string, Course[]>()
    for (const notice of allNotices) {
      map.set(notice.id, findMatchingCoursesByName(courses, notice.courseName))
    }
    return map
  }, [allNotices, courses])

  const availableKinds = useMemo(() => {
    const kinds = new Set<NoticeVisualKind>()
    for (const notice of allNotices) {
      const parsed = parsedById.get(notice.id)
      if (parsed) kinds.add(parsed.kind)
    }
    return kinds
  }, [allNotices, parsedById])

  const showSourceFilter = useMemo(
    () => shouldShowSourceFilter(allNotices, sourceFilter),
    [allNotices, sourceFilter]
  )

  const notices = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return filterBySource(allNotices, sourceFilter).filter((notice) => {
      if (filter === 'unread' && notice.read !== false) return false
      if (kindFilter !== 'all' && parsedById.get(notice.id)?.kind !== kindFilter) return false
      return noticeMatchesKeyword(notice, needle)
    })
  }, [allNotices, filter, kindFilter, parsedById, query, sourceFilter])

  const groups = useMemo(() => groupNoticesByDate(notices), [notices])

  const selectedNotice = useMemo(
    () => notices.find((notice) => notice.id === selectedId) ?? notices[0] ?? null,
    [notices, selectedId]
  )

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
    if (kindFilter !== 'all' && parsedById.get(target.id)?.kind !== kindFilter) setKindFilter('all')
    const pendingQuery = focusCourseName ?? query
    if (!noticeMatchesKeyword(target, pendingQuery.trim().toLowerCase())) setQuery('')

    setSelectedId(focusedNoticeId)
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
    kindFilter,
    onConsumeFocusedNotice,
    parsedById,
    query,
    sourceFilter
  ])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
        copyTimerRef.current = null
      }
    }
  }, [])

  const unread = allNotices.filter((notice) => notice.read === false).length
  const hasFilter =
    filter !== 'all' || sourceFilter !== 'all' || kindFilter !== 'all' || query.trim() !== ''
  // 批量已读的作用域由 Wave 1 契约决定：筛选激活且可见未读为 0 时，plan.visible=false，
  // 页面既不渲染按钮也绝不会退化成「清空全局未读」。
  const markAllPlan = useMemo(
    () => resolveScopedMarkReadPlan(allNotices, notices, hasFilter, readOnly),
    [allNotices, notices, hasFilter, readOnly]
  )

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

  const resetFilters = (): void => {
    setQuery('')
    setFilter('all')
    setKindFilter('all')
    setSourceFilter('all')
  }

  const toggleExpanded = (id: string): void => {
    setExpandedIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const handleRowActivate = (id: string): void => {
    setSelectedId(id)
    toggleExpanded(id)
  }

  /** 窄屏「选择教学班」：立即展开行内候选选择区，而不是只切换右侧面板选中项。 */
  const ensureExpanded = (id: string): void => {
    setExpandedIds((current) => {
      if (current.has(id)) return current
      const next = new Set(current)
      next.add(id)
      return next
    })
  }

  const copyNoticeText = async (notice: AppNotice): Promise<void> => {
    const parsed = parsedById.get(notice.id)
    const lines: string[] = [notice.title]
    if (parsed?.hasStructuredFields) {
      // 结构化通知：事实网格即完整内容，只追加解析出的自由正文，绝不回退原始 body。
      for (const field of parsed.fields) lines.push(`${field.label}：${field.value}`)
      const detail = parsed.detailBody.trim()
      if (detail) lines.push(detail)
    } else {
      const detail = parsed?.detailBody.trim() || notice.body.trim()
      if (detail) lines.push(detail)
    }
    let ok = false
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      ok = true
    } catch {
      ok = false
    }
    setCopyState({ id: notice.id, ok })
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState(null)
      copyTimerRef.current = null
    }, COPY_FEEDBACK_MS)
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

  const selectedParsed = selectedNotice ? (parsedById.get(selectedNotice.id) ?? null) : null
  const selectedMatches = selectedNotice ? (courseMatchesById.get(selectedNotice.id) ?? []) : []
  const pickedCourseId =
    picked && selectedNotice && picked.noticeId === selectedNotice.id ? picked.courseId : null
  const selectedCourse =
    selectedMatches.length === 1
      ? (selectedMatches[0] ?? null)
      : (selectedMatches.find((course) => course.id === pickedCourseId) ?? null)
  const selectedDetail = selectedParsed
    ? selectedParsed.hasStructuredFields
      ? // 纯结构化通知：事实网格下方只允许出现解析出的自由正文，禁止回退原始 body。
        selectedParsed.detailBody.trim()
      : selectedParsed.detailBody.trim() || (selectedNotice?.body ?? '').trim()
    : (selectedNotice?.body ?? '').trim()
  const selectedUrl = selectedNotice?.url ?? null

  return (
    <section className="page notices-page">
      <header className="page-header ds-page-header">
        <div className="page-header-copy ds-page-header-copy">
          <div className="notices-heading-row">
            <h1 className="page-title ds-page-title">通知中心</h1>
            <span className="notices-heading-counts">
              <span className="notices-heading-count">{allNotices.length} 条</span>
              {unread > 0 ? (
                <span className="notices-heading-count is-unread">未读 {unread}</span>
              ) : (
                <span className="notices-heading-count is-clear">全部已读</span>
              )}
            </span>
          </div>
        </div>
        <div className="notices-summary">
          {markAllPlan.visible && onMarkAllNoticesRead ? (
            <button
              type="button"
              className="btn small notice-mark-all-btn"
              data-testid="notices-mark-all-read"
              disabled={markAllPlan.disabled || markingAll}
              title={readOnly ? '只读工作区无法修改已读状态' : '标为已读后，后续同步仍保持已读'}
              onClick={() => {
                void runMarkAllRead(markAllPlan.ids)
              }}
            >
              <CheckCheck size={13} aria-hidden="true" />
              {markAllPlan.label}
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
        {availableKinds.size > 1 ? (
          <div className="notices-kind-pills" role="group" aria-label="按通知类型筛选">
            {KIND_FILTER_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={
                  kindFilter === option.value ? 'notices-kind-pill active' : 'notices-kind-pill'
                }
                aria-pressed={kindFilter === option.value}
                onClick={() => setKindFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        ) : null}
        {showSourceFilter ? (
          <SourceFilterPills items={allNotices} value={sourceFilter} onChange={setSourceFilter} />
        ) : null}
        {hasFilter ? (
          <button type="button" className="notices-reset-filters" onClick={resetFilters}>
            清除筛选
          </button>
        ) : null}
      </div>

      <div className={selectedNotice ? 'notices-workbench has-reader' : 'notices-workbench'}>
        <div className="notices-list">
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
                  : '尝试清除搜索关键词或切换“全部 / 未读”与类型筛选。'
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
            groups.map((group) => (
              <div className="notices-group" key={group.bucket}>
                <div className="notices-group-head">
                  <span className="notices-group-label">{group.label}</span>
                  <span className="notices-group-count">{group.items.length}</span>
                </div>
                {group.items.map((notice) => {
                  const parsed = parsedById.get(notice.id)
                  const matches = courseMatchesById.get(notice.id) ?? []
                  const uniqueCourse = matches.length === 1 ? (matches[0] ?? null) : null
                  const rowCourse =
                    uniqueCourse ??
                    (picked && picked.noticeId === notice.id
                      ? (matches.find((course) => course.id === picked.courseId) ?? null)
                      : null)
                  const isUnread = notice.read === false
                  const isHighlighted = highlightedNoticeId === notice.id
                  const isSelected = selectedNotice?.id === notice.id
                  const isExpanded = expandedIds.has(notice.id)
                  const courseName = notice.courseName?.trim() ?? ''
                  const sender = notice.sender?.trim() ?? ''
                  const summaryText = parsed?.summaryLine.trim() ?? ''
                  const summary =
                    summaryText && summaryText !== parsed?.cleanTitle.trim() ? summaryText : ''
                  const url = notice.url
                  return (
                    <article
                      className={[
                        'notice-row',
                        isUnread ? 'unread' : 'is-read',
                        isSelected ? 'is-selected' : '',
                        isHighlighted ? 'is-focused' : '',
                        isExpanded ? 'is-expanded' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      key={notice.id}
                      data-notice-id={notice.id}
                      data-focused={isHighlighted ? 'true' : 'false'}
                      data-selected={isSelected ? 'true' : 'false'}
                      data-expanded={isExpanded ? 'true' : 'false'}
                      tabIndex={0}
                      style={
                        {
                          '--notice-accent': uniqueCourse?.color ?? 'var(--ds-accent)'
                        } as CSSProperties
                      }
                      onClick={() => handleRowActivate(notice.id)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return
                        if (event.key !== 'Enter' && event.key !== ' ') return
                        event.preventDefault()
                        handleRowActivate(notice.id)
                      }}
                    >
                      <div className="notice-row-top">
                        <span
                          className={isUnread ? 'notice-unread-dot' : 'notice-unread-dot is-read'}
                          aria-hidden="true"
                        />
                        {parsed ? (
                          <span className={`notice-kind-tag is-${parsed.kind}`}>
                            {parsed.kindLabel}
                          </span>
                        ) : null}
                        <strong className="notice-row-title" title={notice.title}>
                          {parsed ? parsed.cleanTitle : notice.title}
                        </strong>
                        <SourcePill source={notice.source} />
                        <span className="notice-row-time">{formatTime(notice.publishedAt)}</span>
                      </div>
                      {summary ? <p className="notice-row-summary">{summary}</p> : null}
                      <div className="notice-row-foot">
                        <span className="notice-course-dot" aria-hidden="true" />
                        <span className="notice-course-name">{courseName || '课程通知'}</span>
                        {sender && sender !== courseName ? (
                          <span className="notice-sender">{sender}</span>
                        ) : !sender ? (
                          <span className="notice-sender">{sourceGroupLabel(notice.source)}</span>
                        ) : null}
                        <span className="notice-row-expand" aria-hidden="true">
                          <ChevronDown size={13} />
                        </span>
                        <div
                          className="notice-actions"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {onMarkNoticeRead && isUnread ? (
                            <button
                              type="button"
                              className="btn ghost small notice-mark-read-btn"
                              data-testid="notice-mark-read"
                              title="标记为已读（同步后仍保持已读）"
                              disabled={readOnly || markingAll || markingId === notice.id}
                              onClick={() => void runMarkRead(notice.id)}
                            >
                              <Check size={13} aria-hidden="true" /> 标为已读
                            </button>
                          ) : null}
                          {onCreateTaskFromNotice ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              title="以本通知内容新建本地任务与提醒"
                              onClick={() => onCreateTaskFromNotice(notice, rowCourse)}
                            >
                              <Plus size={13} /> 转为任务
                            </button>
                          ) : null}
                          {onSaveNoticeAsNote ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              title="将本通知保存为学习笔记"
                              onClick={() => onSaveNoticeAsNote(notice, rowCourse)}
                            >
                              <NotebookPen size={13} /> 存为笔记
                            </button>
                          ) : null}
                          {uniqueCourse ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => onOpenCourse(uniqueCourse)}
                            >
                              进入课程
                            </button>
                          ) : matches.length > 1 ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => {
                                setSelectedId(notice.id)
                                ensureExpanded(notice.id)
                              }}
                            >
                              选择教学班
                            </button>
                          ) : null}
                          {url ? (
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => void window.studynext.app.openExternal(url)}
                            >
                              打开 <ExternalLink size={13} />
                            </button>
                          ) : null}
                        </div>
                      </div>
                      {isExpanded && parsed ? (
                        <div
                          className="notice-row-detail"
                          onClick={(event) => event.stopPropagation()}
                        >
                          {parsed.hasStructuredFields ? (
                            <NoticeFieldGrid fields={parsed.fields} />
                          ) : null}
                          {parsed.detailBody.trim() ? (
                            <p className="notice-detail-body">{parsed.detailBody}</p>
                          ) : !parsed.hasStructuredFields && notice.body.trim() ? (
                            <p className="notice-detail-body">{notice.body}</p>
                          ) : null}
                          {matches.length > 1 ? (
                            <NoticeCoursePicker
                              matches={matches}
                              pickedCourseId={
                                picked && picked.noticeId === notice.id ? picked.courseId : null
                              }
                              onPick={(courseId) => setPicked({ noticeId: notice.id, courseId })}
                              onOpenCourse={onOpenCourse}
                            />
                          ) : null}
                          <div className="notice-row-detail-actions">
                            <button
                              type="button"
                              className="btn ghost small"
                              onClick={() => void copyNoticeText(notice)}
                            >
                              <Copy size={13} aria-hidden="true" />{' '}
                              {copyState?.id === notice.id
                                ? copyState.ok
                                  ? '已复制'
                                  : '复制失败'
                                : '复制全文'}
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </article>
                  )
                })}
              </div>
            ))
          )}
        </div>

        {selectedNotice && selectedParsed ? (
          <aside className="notice-reader" aria-label="通知详情">
            <header className="notice-reader-head">
              <div className="notice-reader-meta">
                <span className="notice-reader-time">{formatTime(selectedNotice.publishedAt)}</span>
                <span className="notice-reader-course">
                  {selectedNotice.courseName?.trim() || '课程通知'}
                </span>
                {selectedNotice.sender?.trim() ? (
                  <span className="notice-reader-sender">{selectedNotice.sender.trim()}</span>
                ) : null}
                <SourcePill source={selectedNotice.source} />
              </div>
              <h2 className="notice-reader-title">
                <span className={`notice-kind-tag is-${selectedParsed.kind}`}>
                  {selectedParsed.kindLabel}
                </span>
                {selectedParsed.cleanTitle}
              </h2>
              {selectedParsed.cleanTitle !== selectedNotice.title ? (
                <p className="notice-reader-raw">
                  <span className="notice-reader-raw-label">原文标题</span>
                  {selectedNotice.title}
                </p>
              ) : null}
            </header>

            <div className="notice-reader-body">
              {selectedParsed.hasStructuredFields ? (
                <NoticeFieldGrid fields={selectedParsed.fields} />
              ) : null}
              {selectedDetail ? (
                <p className="notice-detail-body">{selectedDetail}</p>
              ) : selectedParsed.hasStructuredFields ? null : (
                <p className="notice-detail-body is-empty">这条通知没有更多正文内容。</p>
              )}
            </div>

            {selectedMatches.length > 1 ? (
              <NoticeCoursePicker
                matches={selectedMatches}
                pickedCourseId={selectedCourse?.id ?? null}
                onPick={(courseId) => setPicked({ noticeId: selectedNotice.id, courseId })}
                onOpenCourse={onOpenCourse}
              />
            ) : null}

            <footer className="notice-reader-actions">
              {onMarkNoticeRead && selectedNotice.read === false ? (
                <button
                  type="button"
                  className="btn small notice-mark-read-btn"
                  disabled={readOnly || markingAll || markingId === selectedNotice.id}
                  onClick={() => void runMarkRead(selectedNotice.id)}
                >
                  <Check size={13} aria-hidden="true" /> 标为已读
                </button>
              ) : null}
              {onCreateTaskFromNotice ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => onCreateTaskFromNotice(selectedNotice, selectedCourse)}
                >
                  <Plus size={13} aria-hidden="true" /> 转为任务
                </button>
              ) : null}
              {onSaveNoticeAsNote ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => onSaveNoticeAsNote(selectedNotice, selectedCourse)}
                >
                  <NotebookPen size={13} aria-hidden="true" /> 存为笔记
                </button>
              ) : null}
              {selectedCourse ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => onOpenCourse(selectedCourse)}
                >
                  进入课程
                </button>
              ) : null}
              {selectedUrl ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => void window.studynext.app.openExternal(selectedUrl)}
                >
                  打开原文 <ExternalLink size={13} aria-hidden="true" />
                </button>
              ) : null}
              <button
                type="button"
                className="btn ghost small"
                onClick={() => void copyNoticeText(selectedNotice)}
              >
                <Copy size={13} aria-hidden="true" />{' '}
                {copyState?.id === selectedNotice.id
                  ? copyState.ok
                    ? '已复制'
                    : '复制失败'
                  : '复制全文'}
              </button>
            </footer>
          </aside>
        ) : null}
      </div>
    </section>
  )
}
