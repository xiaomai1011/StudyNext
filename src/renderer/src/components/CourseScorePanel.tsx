import { useId, type JSX } from 'react'
import { AlertTriangle, BarChart3, ExternalLink, Megaphone, RefreshCw } from 'lucide-react'
import type { PlatformId } from '@shared/types'

/** 与主进程 `CourseScoreWeight` 结构一致（避免渲染进程依赖主进程模块）。 */
export interface ScorePanelWeight {
  key: string
  label: string
  weightPercent: number | null
  earnedScore: number | null
  fullScore: number | null
  detail: string | null
}

/** 与主进程 `CourseStudySummary` 结构一致。 */
export interface ScorePanelStudySummary {
  attendanceCount: number | null
  absenceCount: number | null
  totalSignCount: number | null
  attendanceRate: number | null
  homeworkDone: number | null
  homeworkTotal: number | null
  homeworkAvgScore: number | null
  jobDone: number | null
  jobTotal: number | null
  jobRank: number | null
  studentCount: number | null
}

const STUDY_SUMMARY_KEYS = [
  'attendanceCount',
  'absenceCount',
  'totalSignCount',
  'attendanceRate',
  'homeworkDone',
  'homeworkTotal',
  'homeworkAvgScore',
  'jobDone',
  'jobTotal',
  'jobRank',
  'studentCount'
] as const

/** 与主进程 `CourseScoreOverview` 结构一致。 */
export interface ScorePanelOverview {
  courseKey: string
  availability: 'ok' | 'partial' | 'unavailable'
  checkedAt: string
  overallScore: number | null
  maxScore: number | null
  progressPercent: number | null
  weights: ScorePanelWeight[]
  warnings: string[]
  /** PC 学习数据统计；未获取时为 null/缺省，绝不用 0 冒充。 */
  studySummary?: ScorePanelStudySummary | null
}

/** 与主进程 `ChaoxingNoticeRecord` 的必要子集结构一致。 */
export interface ScorePanelNotice {
  externalId: string
  title: string
  body: string
  sender: string | null
  publishedAt: string
  url: string | null
}

export interface CourseScorePanelProps {
  courseName: string
  overview: ScorePanelOverview | null
  notices?: readonly ScorePanelNotice[]
  loading?: boolean
  onRefresh?: () => void
  onOpenOfficial?: () => void
  className?: string
  platform?: PlatformId
}

const STAMP_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
})

function formatNumber(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function formatPercent(value: number): string {
  return `${formatNumber(Math.round(value * 10) / 10)}%`
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}

function formatStamp(value: string): string {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ''
  return STAMP_FORMAT.format(date)
}

function formatNoticeTime(value: string): string {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return '时间未知'
  const diff = Date.now() - date.getTime()
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff >= 0 && diff < hour) return `${Math.max(1, Math.round(diff / minute))} 分钟前`
  if (diff >= 0 && diff < day) return `${Math.round(diff / hour)} 小时前`
  if (diff >= 0 && diff < 7 * day) return `${Math.round(diff / day)} 天前`
  return STAMP_FORMAT.format(date)
}

function classNames(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

function hasStudySummaryMetrics(
  summary: ScorePanelStudySummary | null | undefined
): summary is ScorePanelStudySummary {
  if (!summary) return false
  return STUDY_SUMMARY_KEYS.some((key) => summary[key] !== null)
}

interface StudyCell {
  key: string
  label: string
  value: string
  note: string | null
}

/** 把学习数据翻译成紧凑的指标格；缺失的字段不展示，也不补 0。 */
function buildStudyCells(summary: ScorePanelStudySummary): StudyCell[] {
  const cells: StudyCell[] = []

  const signParts: string[] = []
  if (summary.attendanceCount !== null && summary.totalSignCount !== null) {
    signParts.push(
      `${formatNumber(summary.attendanceCount)} / ${formatNumber(summary.totalSignCount)} 次`
    )
  } else if (summary.totalSignCount !== null) {
    signParts.push(`共 ${formatNumber(summary.totalSignCount)} 次`)
  } else if (summary.attendanceCount !== null) {
    signParts.push(`已签 ${formatNumber(summary.attendanceCount)} 次`)
  }
  if (summary.attendanceRate !== null) signParts.push(formatPercent(summary.attendanceRate))
  if (signParts.length > 0) {
    cells.push({
      key: 'sign',
      label: '签到出勤',
      value: signParts.join(' · '),
      note:
        summary.absenceCount !== null && summary.absenceCount > 0
          ? `缺勤 ${formatNumber(summary.absenceCount)} 次`
          : null
    })
  }

  const workParts: string[] = []
  if (summary.homeworkDone !== null && summary.homeworkTotal !== null) {
    workParts.push(`${formatNumber(summary.homeworkDone)} / ${formatNumber(summary.homeworkTotal)}`)
  } else if (summary.homeworkTotal !== null) {
    workParts.push(`共 ${formatNumber(summary.homeworkTotal)} 次`)
  } else if (summary.homeworkDone !== null) {
    workParts.push(`已交 ${formatNumber(summary.homeworkDone)} 次`)
  }
  if (workParts.length > 0 || summary.homeworkAvgScore !== null) {
    cells.push({
      key: 'work',
      label: '课程作业',
      value: workParts.length > 0 ? workParts.join(' · ') : '—',
      note:
        summary.homeworkAvgScore === null ? null : `均分 ${formatNumber(summary.homeworkAvgScore)}`
    })
  }

  const noJobs = summary.jobTotal === 0
  if (summary.jobRank !== null && summary.studentCount !== null) {
    cells.push({
      key: 'rank',
      label: '任务点排名',
      value: `第 ${formatNumber(summary.jobRank)} / ${formatNumber(summary.studentCount)} 名`,
      note: noJobs
        ? '无任务点'
        : summary.jobDone !== null && summary.jobTotal !== null
          ? `任务点 ${formatNumber(summary.jobDone)} / ${formatNumber(summary.jobTotal)}`
          : null
    })
  } else if (summary.jobDone !== null || summary.jobTotal !== null) {
    const done = summary.jobDone
    const total = summary.jobTotal
    cells.push({
      key: 'jobs',
      label: '任务点完成',
      value:
        done !== null && total !== null
          ? `${formatNumber(done)} / ${formatNumber(total)}`
          : total !== null
            ? `共 ${formatNumber(total)} 个`
            : `已完成 ${formatNumber(done ?? 0)} 个`,
      note: noJobs ? '无任务点' : null
    })
  }

  return cells
}

export function CourseScorePanel({
  courseName,
  overview,
  notices,
  loading = false,
  onRefresh,
  onOpenOfficial,
  className,
  platform = 'chaoxing'
}: CourseScorePanelProps): JSX.Element {
  const headingId = useId()
  const platformName = platform === 'unipus' ? 'U校园' : '学习通'
  const sourceNote =
    platform === 'unipus' ? '来自 U校园 综合成绩（只读接口）' : '来自学习通课程分析（Cookie 只读）'
  const emptyNote =
    platform === 'unipus'
      ? '成绩与权重来自 U校园 综合成绩接口，需登录 U校园 后按课拉取，部分课程可能未对学生开放权重配置。'
      : '成绩与平时分权重来自学习通课程分析页，需登录学习通后按课拉取，部分课程可能未对学生开放权重配置。'
  const warnings = overview?.warnings ?? []
  const weights = overview?.weights ?? []
  const noticeItems = notices ?? []
  const availability = overview?.availability ?? 'unavailable'
  const stamp = overview ? formatStamp(overview.checkedAt) : ''
  const progress = overview?.progressPercent ?? null
  const studySummary = overview?.studySummary ?? null
  const hasStudy = hasStudySummaryMetrics(studySummary)
  const studyCells = hasStudy && studySummary ? buildStudyCells(studySummary) : []
  // 教师隐藏总评分数（showScore === false）时，只要有学习数据也要展示面板。
  const hasOverview = overview !== null && (availability !== 'unavailable' || hasStudy)
  const showSkeleton = loading && !hasOverview
  const showEmpty = !loading && !hasOverview

  const refreshButton = (
    <button
      type="button"
      className="score-action score-action--primary"
      onClick={onRefresh}
      disabled={loading || !onRefresh}
    >
      <RefreshCw size={12} aria-hidden />
      {loading ? '读取中…' : '刷新成绩构成'}
    </button>
  )

  return (
    <section
      className={classNames('score-panel', className)}
      aria-labelledby={headingId}
      data-availability={availability}
    >
      <header className="score-panel-head">
        <div className="score-panel-heading">
          <h3 className="score-panel-title" id={headingId}>
            成绩与平时分
          </h3>
          <p className="score-panel-sub">
            {courseName || '当前课程'} · {sourceNote}
          </p>
        </div>
        <div className="score-panel-actions">
          {stamp ? <span className="score-sync-stamp">同步于 {stamp}</span> : null}
          {onRefresh && hasOverview ? refreshButton : null}
          {onOpenOfficial ? (
            <button type="button" className="score-action" onClick={onOpenOfficial}>
              <ExternalLink size={12} aria-hidden />
              打开官方统计页
            </button>
          ) : null}
        </div>
      </header>

      {overview && warnings.length > 0 ? (
        <div className="score-warning" role="status">
          <AlertTriangle size={14} aria-hidden />
          <div>
            <span>成绩数据不完整，以下内容以平台实际返回为准：</span>
            <ul>
              {warnings.slice(0, 3).map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
              {warnings.length > 3 ? <li>另有 {warnings.length - 3} 条提示</li> : null}
            </ul>
          </div>
        </div>
      ) : null}

      {showSkeleton ? (
        <div className="score-skeleton" aria-busy="true" aria-label="正在读取成绩">
          <span />
          <span />
          <span />
          <span />
        </div>
      ) : null}

      {showEmpty ? (
        <div className="score-empty">
          <BarChart3 size={22} aria-hidden />
          <p className="score-empty-title">
            {overview ? '本次未读取到成绩与权重' : '尚未同步成绩构成'}
          </p>
          <p className="score-empty-body">{emptyNote}</p>
          {onRefresh ? <div className="score-empty-actions">{refreshButton}</div> : null}
        </div>
      ) : null}

      {overview && hasOverview ? (
        <>
          <div className="score-overview">
            <div className="score-total">
              <span className="score-total-label">课程总评</span>
              <span className="score-total-value score-num">
                {overview.overallScore === null ? '—' : formatNumber(overview.overallScore)}
                {overview.maxScore !== null ? (
                  <span className="score-total-max score-num">
                    {' '}
                    / {formatNumber(overview.maxScore)}
                  </span>
                ) : null}
              </span>
            </div>

            <div className="score-progress">
              <div className="score-progress-head">
                <span className="score-progress-label">学习进度</span>
                <span className="score-num score-progress-value">
                  {progress === null ? '未知' : formatPercent(progress)}
                </span>
              </div>
              {progress === null ? (
                <div className="score-progress-track is-unknown" aria-hidden />
              ) : (
                <div
                  className="score-progress-track"
                  role="progressbar"
                  aria-label="课程学习进度"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(clampPercent(progress))}
                >
                  <span style={{ width: `${clampPercent(progress)}%` }} />
                </div>
              )}
            </div>
          </div>

          {studyCells.length > 0 ? (
            <div className="score-study-block">
              <div className="score-section-head">
                <h4>学习数据统计</h4>
                <span className="score-muted">来自{platformName} PC 学习数据（只读）</span>
              </div>
              <div className="score-study-grid">
                {studyCells.map((cell) => (
                  <div className="score-study-cell" key={cell.key}>
                    <span className="score-study-label">{cell.label}</span>
                    <span className="score-study-value score-num">{cell.value}</span>
                    {cell.note ? <span className="score-study-note">{cell.note}</span> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="score-weights-block">
            <div className="score-section-head">
              <h4>成绩构成</h4>
              <span className="score-muted">
                {weights.length > 0 ? `${weights.length} 项权重` : '无权重配置'}
              </span>
            </div>
            {weights.length > 0 ? (
              <ul className="score-weights">
                {weights.map((weight) => (
                  <li className="score-weight" key={weight.key}>
                    <div className="score-weight-row">
                      <span className="score-weight-label">{weight.label}</span>
                      <span className="score-weight-pct score-num">
                        {weight.weightPercent === null
                          ? '权重未公开'
                          : formatPercent(weight.weightPercent)}
                      </span>
                    </div>
                    {weight.weightPercent !== null ? (
                      <div className="score-weight-track" aria-hidden>
                        <span style={{ width: `${clampPercent(weight.weightPercent)}%` }} />
                      </div>
                    ) : null}
                    <div className="score-weight-foot">
                      <span className="score-num">
                        得分 {weight.earnedScore === null ? '—' : formatNumber(weight.earnedScore)}{' '}
                        / {weight.fullScore === null ? '—' : formatNumber(weight.fullScore)}
                      </span>
                      {weight.detail ? (
                        <span className="score-weight-detail">{weight.detail}</span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="score-muted score-weights-empty">
                本课程未返回可展示的权重配置，成绩以官方统计页为准。
              </p>
            )}
          </div>

          {noticeItems.length > 0 ? (
            <div className="score-notices">
              <div className="score-section-head">
                <h4>
                  <Megaphone size={13} aria-hidden /> 课程公告
                </h4>
                <span className="score-muted">最近 {noticeItems.length} 条</span>
              </div>
              <ul className="score-notice-list">
                {noticeItems.map((notice) => (
                  <li className="score-notice" key={notice.externalId}>
                    {notice.url ? (
                      <a
                        className="score-notice-title"
                        href={notice.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {notice.title}
                      </a>
                    ) : (
                      <span className="score-notice-title">{notice.title}</span>
                    )}
                    <div className="score-notice-meta">
                      {notice.sender ? `${notice.sender} · ` : ''}
                      {formatNoticeTime(notice.publishedAt)}
                    </div>
                    {notice.body ? <p className="score-notice-body">{notice.body}</p> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
