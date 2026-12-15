import { useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from 'react'
import { ExternalLink, FileText, LogIn, NotebookPen, Timer } from 'lucide-react'
import type { Course, Exam } from '@shared/types'
import { findUniqueCourseByName } from '@shared/course-context'
import {
  classifyExamBucket,
  normalizeExamScore,
  type ExamScheduleBucket
} from '@shared/today-schedule'
import { useMinuteClock } from '../hooks/useMinuteClock'
import { formatDateTime, formatOptionalDateTime, formatTime, type DdlBurnDown } from '../lib/format'
import { Button, DdlBurnLine } from '../ui/primitives'
import { SourcePill } from '../components/SourceBadges'

interface ExamsProps {
  exams: Exam[]
  courses: Course[]
  embedded?: boolean
  authenticated?: boolean
  noteCountByExamId?: ReadonlyMap<string, number> | undefined
  focusedExamId?: string | null | undefined
  onConsumeFocusedExam?: (() => void) | undefined
  onConnectChaoxing?: () => void
  onOpenCourse: (course: Course) => void
  onOpenExamReviewNote?: ((exam: Exam, course: Course | null) => void) | undefined
}

type ExamBucket = ExamScheduleBucket

const BUCKET_LABEL: Record<ExamBucket, string> = {
  upcoming: '即将开始',
  ongoing: '进行中',
  past: '已结束',
  unknown: '时间待确认'
}

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const MINUTE_MS = 60 * 1000
const EXAM_SCORE_RE = /^(\d+(?:\.\d+)?)(?:\s*\/\s*(\d+(?:\.\d+)?))?$/

type ExamBadgeTone = 'live' | 'soon' | 'calm'

interface ExamCountdown {
  text: string
  burn: DdlBurnDown | null
  tone: ExamBadgeTone
}

type ExamScoreTier = 'emerald' | 'cobalt' | 'amber' | 'neutral'

function startOfLocalDay(value: number): number {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

/** 准考证式倒计时：进行中 / 今天 / 明天 / N 天后，24 小时内带燃尽环。 */
export function examCountdown(exam: Exam, bucket: ExamBucket, now: number): ExamCountdown | null {
  const start = exam.startAt ? Date.parse(exam.startAt) : Number.NaN
  if (!Number.isFinite(start)) return null
  if (bucket === 'ongoing') return { text: '进行中', burn: null, tone: 'live' }
  if (bucket !== 'upcoming') return null
  const diff = start - now
  if (diff <= 0) return null

  const ratio = diff / DAY_MS
  const burn: DdlBurnDown | null =
    diff <= DAY_MS
      ? {
          ratio: Math.min(1, Math.max(0.04, ratio)),
          tone: ratio > 0.5 ? 'cool' : ratio >= 0.125 ? 'warm' : 'hot'
        }
      : null
  const dayDiff = Math.round((startOfLocalDay(start) - startOfLocalDay(now)) / DAY_MS)
  if (dayDiff === 0) {
    const minutes = Math.max(1, Math.ceil(diff / MINUTE_MS))
    return {
      text: diff < HOUR_MS ? `还有 ${minutes} 分钟` : `今天 ${formatTime(exam.startAt!)}`,
      burn,
      tone: 'soon'
    }
  }
  if (diff <= DAY_MS) {
    const text =
      diff < HOUR_MS
        ? `${Math.max(1, Math.round(diff / MINUTE_MS))} 分钟后`
        : `${Math.max(1, Math.round(diff / HOUR_MS))} 小时后`
    return { text, burn, tone: 'soon' }
  }
  if (dayDiff === 1) return { text: '明天', burn: null, tone: 'calm' }
  return { text: `${dayDiff} 天后`, burn: null, tone: 'calm' }
}

/** 只接受可解析的数值成绩；「优秀」「—」等占位不渲染成绩印章。 */
function examScorePercent(raw: string | null | undefined): number | null {
  const normalized = normalizeExamScore(raw)
  if (!normalized) return null
  const match = EXAM_SCORE_RE.exec(normalized)
  if (!match) return null
  const value = Number(match[1])
  const full = match[2] === undefined ? 100 : Number(match[2])
  if (!Number.isFinite(value) || !Number.isFinite(full) || full <= 0 || value < 0) return null
  const percent = (value / full) * 100
  return percent <= 100 ? percent : null
}

function examScoreTier(percent: number): ExamScoreTier {
  if (percent >= 85) return 'emerald'
  if (percent >= 70) return 'cobalt'
  if (percent >= 60) return 'amber'
  return 'neutral'
}

function examBucket(exam: Exam, now: number): ExamBucket {
  return classifyExamBucket(exam, now)
}

function statusTone(exam: Exam, bucket: ExamBucket): string {
  if (bucket === 'ongoing') return 'exam-tone-live'
  if (bucket === 'upcoming') return 'exam-tone-soon'
  if (bucket === 'past') return 'exam-tone-past'
  if (/已完成|已批阅|已通过/.test(exam.answerStatus)) return 'exam-tone-done'
  return 'exam-tone-unknown'
}

function examMatchesKeyword(exam: Exam, keyword: string): boolean {
  if (!keyword) return true
  const normalizedCourse = exam.courseName?.trim() ?? ''
  const venue = [exam.campus, exam.location, exam.seatNumber]
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .toLowerCase()
  return (
    exam.title.toLowerCase().includes(keyword) ||
    normalizedCourse.toLowerCase().includes(keyword) ||
    exam.examStatus.toLowerCase().includes(keyword) ||
    exam.answerStatus.toLowerCase().includes(keyword) ||
    venue.includes(keyword)
  )
}

const FOCUS_HIGHLIGHT_MS = 2400

export function Exams({
  exams,
  courses,
  embedded = false,
  authenticated = false,
  noteCountByExamId,
  focusedExamId,
  onConsumeFocusedExam,
  onConnectChaoxing,
  onOpenCourse,
  onOpenExamReviewNote
}: ExamsProps): JSX.Element {
  const [query, setQuery] = useState('')
  const [courseFilter, setCourseFilter] = useState('all')
  const [highlightedExamId, setHighlightedExamId] = useState<string | null>(null)
  const highlightTimerRef = useRef<number | null>(null)
  const lastFocusedExamRef = useRef<string | null>(null)
  const now = useMinuteClock().getTime()
  const courseFilterNames = useMemo(() => {
    const names = new Set<string>()
    for (const course of courses) {
      if (course.name.trim()) names.add(course.name.trim())
    }
    for (const exam of exams) {
      if (exam.courseName?.trim()) names.add(exam.courseName.trim())
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  }, [courses, exams])
  const hasUnassigned = useMemo(
    () => exams.some((exam) => !exam.courseName || !exam.courseName.trim()),
    [exams]
  )

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return exams.filter((exam) => {
      const normalizedCourse = exam.courseName?.trim() ?? ''
      if (courseFilter === '__unassigned__') {
        if (normalizedCourse) return false
      } else if (courseFilter !== 'all' && normalizedCourse !== courseFilter) {
        return false
      }
      return examMatchesKeyword(exam, keyword)
    })
  }, [courseFilter, exams, query])

  // One-shot deep-link focus (4A-01): consume the request, reveal the card behind any
  // active filter/search, then clear the highlight after a short pulse.
  useEffect(() => {
    if (!focusedExamId) {
      lastFocusedExamRef.current = null
      return
    }
    if (lastFocusedExamRef.current === focusedExamId) return
    lastFocusedExamRef.current = focusedExamId
    onConsumeFocusedExam?.()

    const target = exams.find((exam) => exam.id === focusedExamId)
    if (!target) return

    const normalizedCourse = target.courseName?.trim() ?? ''
    const hiddenByCourseFilter =
      courseFilter !== 'all' &&
      (courseFilter === '__unassigned__'
        ? normalizedCourse !== ''
        : normalizedCourse !== courseFilter)
    if (hiddenByCourseFilter) setCourseFilter('all')
    if (!examMatchesKeyword(target, query.trim().toLowerCase())) setQuery('')

    setHighlightedExamId(focusedExamId)
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current)
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedExamId(null)
      highlightTimerRef.current = null
    }, FOCUS_HIGHLIGHT_MS)

    window.requestAnimationFrame(() => {
      const card = document.querySelector<HTMLElement>(
        `.exam-card[data-exam-id="${CSS.escape(focusedExamId)}"]`
      )
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [courseFilter, exams, focusedExamId, onConsumeFocusedExam, query])

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }
  }, [])

  const counts = useMemo(() => {
    const next = { upcoming: 0, ongoing: 0, past: 0, unknown: 0 }
    for (const exam of exams) next[examBucket(exam, now)] += 1
    return next
  }, [exams, now])

  return (
    <div className={embedded ? 'studio-exams-embedded' : 'page'}>
      {embedded ? (
        <div className="studio-exams-summary-bar">
          <span>
            共 <strong>{exams.length}</strong> 场考试
            {counts.ongoing > 0 ? ` · 进行中 ${counts.ongoing}` : ''}
            {counts.upcoming > 0 ? ` · 即将开始 ${counts.upcoming}` : ''}
            {counts.past > 0 ? ` · 已结束 ${counts.past}` : ''}
          </span>
          <span className="studio-exams-note">考试与作业分开只读展示，不直接进入考场作答页</span>
        </div>
      ) : (
        <header className="page-header">
          <div className="page-header-copy">
            <div className="eyebrow">
              <FileText size={12} /> 考试中心
            </div>
            <h1 className="page-title">考试安排</h1>
            <p className="page-subtitle">
              共 {exams.length} 场考试 · 即将开始 {counts.upcoming} · 已结束 {counts.past}
              。考试与作业任务分开管理，这里只读展示，不进入作答页面。
            </p>
          </div>
        </header>
      )}

      {exams.length > 0 ? (
        <div className="card toolbar studio-exams-toolbar">
          <div className="search-box">
            <FileText />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索考试名称、课程或状态"
              aria-label="搜索考试"
            />
          </div>
          <select
            className="select"
            value={courseFilter}
            onChange={(event) => setCourseFilter(event.target.value)}
            aria-label="按课程筛选考试"
          >
            <option value="all">全部课程</option>
            {courseFilterNames.map((name) => (
              <option value={name} key={name}>
                {name}
              </option>
            ))}
            {hasUnassigned ? <option value="__unassigned__">未标注课程</option> : null}
          </select>
          <div className="exam-legend">
            <span className="exam-legend-item">
              <span className="exam-dot exam-dot-soon" /> 即将开始
            </span>
            <span className="exam-legend-item">
              <span className="exam-dot exam-dot-live" /> 进行中
            </span>
            <span className="exam-legend-item">
              <span className="exam-dot exam-dot-past" /> 已结束
            </span>
          </div>
        </div>
      ) : null}

      {visible.length === 0 ? (
        <div className="card exam-empty">
          <svg
            className="exam-empty-illustration"
            viewBox="0 0 72 72"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="10"
              y="16"
              width="40"
              height="42"
              rx="8"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path d="M10 29h40" stroke="currentColor" strokeWidth="2" />
            <path
              d="M20 11v10M40 11v10"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <path
              d="M20 41.5l5.5 5.5L35 36"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M43 31h18v28l-9-6.5-9 6.5V31z"
              fill="currentColor"
              fillOpacity="0.12"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinejoin="round"
            />
          </svg>
          <h2>{exams.length === 0 ? '眼下没有考试安排' : '没有匹配的考试'}</h2>
          <p>
            {exams.length === 0
              ? authenticated
                ? '本学期还没有同步到考试记录。平台发布考试后，会自动出现在这里；这段时间可以安心推进复习与作业。'
                : '登录学习通并同步课程后，各科考试时间、考场方式与状态会集中展示在这里。'
              : '换一个关键词，或清空搜索条件。'}
          </p>
          {exams.length === 0 && !authenticated && onConnectChaoxing ? (
            <Button variant="primary" size="sm" onClick={onConnectChaoxing}>
              <LogIn size={13} /> 登录学习通
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="exam-grid">
          {visible.map((exam) => {
            const bucket = examBucket(exam, now)
            const isHighlighted = highlightedExamId === exam.id
            const course = findUniqueCourseByName(courses, exam.courseName)
            const countdown = examCountdown(exam, bucket, now)
            const scorePercent = bucket === 'past' ? examScorePercent(exam.score) : null
            const noteCount = noteCountByExamId?.get(exam.id) ?? 0
            return (
              <article
                className={isHighlighted ? 'card exam-card is-focused' : 'card exam-card'}
                key={exam.id}
                data-exam-id={exam.id}
                data-focused={isHighlighted ? 'true' : 'false'}
                style={{ '--exam-accent': course?.color ?? 'var(--ds-accent)' } as CSSProperties}
              >
                <div className="exam-card-head">
                  <span className={`exam-status ${statusTone(exam, bucket)}`}>
                    {BUCKET_LABEL[bucket]}
                  </span>
                  <SourcePill source={exam.source} />
                  {exam.examStatus ? <span className="exam-chip">{exam.examStatus}</span> : null}
                  {exam.answerStatus ? (
                    <span className="exam-chip">{exam.answerStatus}</span>
                  ) : null}
                  {countdown ? (
                    <span className={`exam-ticket-badge is-${countdown.tone}`}>
                      <DdlBurnLine burn={countdown.burn} />
                      {countdown.text}
                    </span>
                  ) : null}
                  {scorePercent !== null ? (
                    <span
                      className={`exam-score-stamp is-${examScoreTier(scorePercent)}`}
                      title={`成绩 ${normalizeExamScore(exam.score) ?? ''}`}
                    >
                      <strong>{Math.round(scorePercent)}</strong>
                      <span>分</span>
                    </span>
                  ) : null}
                </div>
                <h2 className="exam-title">{exam.title}</h2>
                <p className="exam-course">
                  {course ? (
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onOpenCourse(course)}
                    >
                      {exam.courseName}
                    </button>
                  ) : (
                    (exam.courseName ?? '课程未标注')
                  )}
                </p>
                <dl className="exam-meta">
                  <div>
                    <dt>考试时间</dt>
                    <dd>
                      {formatOptionalDateTime(exam.startAt)} — {formatOptionalDateTime(exam.endAt)}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      <Timer size={13} /> 时长
                    </dt>
                    <dd>{exam.durationMinutes ? `${exam.durationMinutes} 分钟` : '—'}</dd>
                  </div>
                  <div>
                    <dt>分数</dt>
                    <dd>{normalizeExamScore(exam.score) ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>方式</dt>
                    <dd>{exam.mode ?? '—'}</dd>
                  </div>
                  {exam.campus || exam.location ? (
                    <div>
                      <dt>考场地点</dt>
                      <dd>{[exam.campus, exam.location].filter(Boolean).join(' · ')}</dd>
                    </div>
                  ) : null}
                  {exam.seatNumber ? (
                    <div>
                      <dt>座位号</dt>
                      <dd>
                        <span className="exam-seat-badge">{exam.seatNumber} 号</span>
                      </dd>
                    </div>
                  ) : null}
                </dl>
                <div className="exam-card-foot">
                  <span className="exam-updated">更新于 {formatDateTime(exam.updatedAt)}</span>
                  <>
                    {onOpenExamReviewNote ? (
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => onOpenExamReviewNote(exam, course)}
                      >
                        <NotebookPen size={13} />
                        {noteCount > 0 ? `复习笔记 (${noteCount})` : '备考复习清单'}
                      </button>
                    ) : null}
                    {course ? (
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => onOpenCourse(course)}
                      >
                        进入课程
                      </button>
                    ) : null}
                  </>
                  {exam.sourceUrl ? (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() =>
                        void window.studynext.app.openExternal(exam.sourceUrl as string)
                      }
                    >
                      <ExternalLink size={14} /> 打开官方页面
                    </button>
                  ) : null}
                </div>
              </article>
            )
          })}
        </div>
      )}
    </div>
  )
}
