import { useMemo, useState, type JSX } from 'react'
import { ChevronDown, ChevronUp, Sparkles } from 'lucide-react'
import type { JwxtAcademicProgressItem } from '@shared/types'

export interface JwxtAcademicProgressStripProps {
  items: readonly JwxtAcademicProgressItem[]
}

function round1(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1)
}

/**
 * 培养方案学分进度（只读 · 离线缓存）。
 *
 * 零噪契约：`items.length === 0` 时返回 `null`，未接入教务系统的课程页不会多出任何元素。
 */
export function JwxtAcademicProgressStrip({
  items
}: JwxtAcademicProgressStripProps): JSX.Element | null {
  const [expanded, setExpanded] = useState(false)

  const totals = useMemo(() => {
    let required = 0
    let earned = 0
    let inProgress = 0
    let remaining = 0
    for (const item of items) {
      required += item.requiredCredits
      earned += item.earnedCredits
      inProgress += item.inProgressCredits
      remaining += item.remainingCredits
    }
    return { required, earned, inProgress, remaining }
  }, [items])

  if (items.length === 0) return null

  const earnedRatio = totals.required > 0 ? Math.min(1, totals.earned / totals.required) : 0
  const inProgressRatio =
    totals.required > 0 ? Math.min(1 - earnedRatio, totals.inProgress / totals.required) : 0
  const categories = [...items].sort((a, b) => a.sortOrder - b.sortOrder)

  return (
    <section
      className="jwxt-progress-strip"
      data-testid="jwxt-academic-progress"
      aria-label="培养方案学分进度"
    >
      <div className="jwxt-progress-head">
        <div className="jwxt-progress-head-main">
          <span className="jwxt-progress-icon" aria-hidden="true">
            <Sparkles size={14} />
          </span>
          <div>
            <h2 className="jwxt-progress-title">培养方案学分进度</h2>
            <p className="jwxt-progress-headline">
              <strong>
                {round1(totals.earned)} / {round1(totals.required)}
              </strong>{' '}
              学分
              {totals.inProgress > 0 ? (
                <span className="jwxt-progress-inprogress-text">
                  {' '}
                  · 在修 {round1(totals.inProgress)}
                </span>
              ) : null}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="jwxt-progress-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          <span>{expanded ? '收起分类' : `展开分类（${categories.length}）`}</span>
          {expanded ? (
            <ChevronUp size={13} aria-hidden="true" />
          ) : (
            <ChevronDown size={13} aria-hidden="true" />
          )}
        </button>
      </div>

      <div
        className="jwxt-progress-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={totals.required > 0 ? Math.round(totals.required) : 100}
        aria-valuenow={Math.round(totals.earned)}
        aria-label="已获学分占比"
      >
        <span className="jwxt-progress-earned" style={{ width: `${earnedRatio * 100}%` }} />
        <span
          className="jwxt-progress-inprogress"
          style={{ left: `${earnedRatio * 100}%`, width: `${inProgressRatio * 100}%` }}
        />
      </div>

      {expanded ? (
        <div className="jwxt-progress-cats">
          {categories.map((item) => (
            <span className="jwxt-progress-cat" key={item.id}>
              <span className="jwxt-progress-cat-name">{item.category}</span>
              <span className="jwxt-progress-cat-value">
                {round1(item.earnedCredits)}/{round1(item.requiredCredits)}
              </span>
            </span>
          ))}
        </div>
      ) : null}
    </section>
  )
}
