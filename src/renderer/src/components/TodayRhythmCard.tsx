import { useId, useMemo, useState, type JSX } from 'react'
import type { WeeklyRhythmSummary } from '@shared/today-delight'

interface TodayRhythmCardProps {
  rhythm: WeeklyRhythmSummary
}

interface ChartPoint {
  x: number
  y: number
}

const SVG_W = 248
const SVG_H = 66
const PAD_X = 14
const PAD_TOP = 12
const PAD_BOTTOM = 10

function buildSmoothSplinePath(points: readonly ChartPoint[]): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${points[0]!.x} ${points[0]!.y}`
  let path = `M ${points[0]!.x.toFixed(1)} ${points[0]!.y.toFixed(1)}`
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)]!
    const p1 = points[i]!
    const p2 = points[i + 1]!
    const p3 = points[Math.min(points.length - 1, i + 2)]!
    const cp1x = p1.x + (p2.x - p0.x) / 6
    const cp1y = Math.max(PAD_TOP - 4, Math.min(SVG_H - PAD_BOTTOM, p1.y + (p2.y - p0.y) / 6))
    const cp2x = p2.x - (p3.x - p1.x) / 6
    const cp2y = Math.max(PAD_TOP - 4, Math.min(SVG_H - PAD_BOTTOM, p2.y - (p3.y - p1.y) / 6))
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`
  }
  return path
}

export function TodayRhythmCard({ rhythm }: TodayRhythmCardProps): JSX.Element {
  const gradId = useId()
  const defaultIndex = rhythm.days.findIndex((day) => day.isToday)
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const activeIndex = hoveredIndex ?? selectedIndex ?? defaultIndex
  const activeDay = rhythm.days[activeIndex] ?? rhythm.days[rhythm.days.length - 1]

  const points: ChartPoint[] = useMemo(() => {
    const usableW = SVG_W - PAD_X * 2
    const usableH = SVG_H - PAD_TOP - PAD_BOTTOM
    const count = Math.max(1, rhythm.days.length - 1)
    return rhythm.days.map((day, idx) => ({
      x: PAD_X + (usableW * idx) / count,
      y: PAD_TOP + usableH * (1 - day.activity)
    }))
  }, [rhythm.days])

  const linePath = useMemo(() => buildSmoothSplinePath(points), [points])
  const areaPath = useMemo(() => {
    if (!linePath || points.length === 0) return ''
    const first = points[0]!
    const last = points[points.length - 1]!
    const baseY = SVG_H - PAD_BOTTOM + 4
    return `${linePath} L ${last.x.toFixed(1)} ${baseY} L ${first.x.toFixed(1)} ${baseY} Z`
  }, [linePath, points])

  const leadBadge =
    rhythm.timedCompletions > 0
      ? `按时完成 ${rhythm.onTimeCompleted}/${rhythm.timedCompletions}`
      : null

  const deltaLabel =
    rhythm.delta > 0
      ? `较前 7 天 +${rhythm.delta}`
      : rhythm.delta < 0
        ? `较前 7 天 ${rhythm.delta}`
        : rhythm.totalCompleted > 0
          ? '与前 7 天持平'
          : null

  const dayCaption = useMemo(() => {
    if (!activeDay) return rhythm.summaryLine
    const parts = [`已完成任务 ${activeDay.taskCount} 项`, `更新笔记 ${activeDay.noteCount} 篇`]
    const leadPart =
      activeDay.avgLeadHours !== null && activeDay.avgLeadHours >= 1
        ? ` · 提前项平均提前 ${activeDay.avgLeadHours} 小时`
        : ''
    const titlePreview =
      activeDay.taskTitles.length > 0 ? ` · ${activeDay.taskTitles.slice(0, 2).join('、')}` : ''
    return `${activeDay.isToday ? '今天' : `周${activeDay.weekdayLabel}`} · ${parts.join(' · ')}${leadPart}${titlePreview}`
  }, [activeDay, rhythm.summaryLine])

  const activePoint = points[activeIndex]

  return (
    <section className="today-rhythm-card" aria-label="近 7 天学习节拍">
      <div className="today-rhythm-head">
        <span className="today-rhythm-kicker">近 7 天节拍</span>
        {leadBadge ? <span className="today-rhythm-badge">{leadBadge}</span> : null}
      </div>

      <div className="today-rhythm-hero">
        <div className="today-rhythm-metric">
          <span className="today-rhythm-unit">已完成任务</span>
          <strong className="today-rhythm-number">{rhythm.totalCompleted}</strong>
          <span className="today-rhythm-unit">项 · 更新笔记 {rhythm.totalNotesUpdated} 篇</span>
        </div>
        {deltaLabel ? <span className="today-rhythm-delta">{deltaLabel}</span> : null}
      </div>

      <div
        className="today-rhythm-chart"
        onMouseLeave={() => setHoveredIndex(null)}
        role="group"
        aria-label="最近七日任务完成与笔记更新合计趋势"
      >
        <div className="today-rhythm-plot" aria-hidden="true">
          <svg
            className="today-rhythm-svg"
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--ds-accent)" stopOpacity="0.22" />
                <stop offset="100%" stopColor="var(--ds-accent)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {areaPath ? (
              <path className="today-rhythm-area" d={areaPath} fill={`url(#${gradId})`} />
            ) : null}
            {linePath ? (
              <path d={linePath} fill="none" className="today-rhythm-line" strokeLinecap="round" />
            ) : null}
          </svg>
          {activePoint ? (
            <span
              className="today-rhythm-halo"
              style={{
                left: `${(activePoint.x / SVG_W) * 100}%`,
                top: `${(activePoint.y / SVG_H) * 100}%`
              }}
            />
          ) : null}
          {points.map((pt, idx) => {
            const isSelected = idx === activeIndex
            const hasActivity = rhythm.days[idx]!.activity > 0
            return (
              <span
                key={rhythm.days[idx]!.dateKey}
                className={`today-rhythm-dot${isSelected ? ' is-active' : ''}${hasActivity ? ' has-activity' : ''}`}
                style={{
                  left: `${(pt.x / SVG_W) * 100}%`,
                  top: `${(pt.y / SVG_H) * 100}%`
                }}
              />
            )
          })}
        </div>

        <div className="today-rhythm-days">
          {rhythm.days.map((day, idx) => (
            <button
              key={day.dateKey}
              type="button"
              className={`today-rhythm-day-btn${idx === activeIndex ? ' is-active' : ''}${day.isToday ? ' is-today' : ''}`}
              onMouseEnter={() => setHoveredIndex(idx)}
              onClick={() => {
                setHoveredIndex(null)
                setSelectedIndex(idx)
              }}
              aria-pressed={idx === (selectedIndex ?? defaultIndex)}
              aria-label={`${day.shortDate} 周${day.weekdayLabel}：完成 ${day.taskCount} 项任务，更新 ${day.noteCount} 篇笔记`}
            >
              <span className="today-rhythm-day-label">{day.weekdayLabel}</span>
            </button>
          ))}
        </div>
      </div>

      <p className="today-rhythm-caption" title={dayCaption}>
        {dayCaption}
      </p>
    </section>
  )
}
