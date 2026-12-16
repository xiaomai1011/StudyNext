import type { JSX } from 'react'
import { AlertTriangle, LogIn, X } from 'lucide-react'
import { isExternalConnectorId, type ExternalConnectorId } from '@shared/platform-connector'
import type { DataSource } from '@shared/types'
import {
  sourceFilterOptions,
  isUnipusSource,
  type SourceFilter,
  type SourceLike
} from '../lib/platform-filter'

/** 扩展平台来源胶囊：文案与标题均不复用「学习通」。 */
const EXTERNAL_SOURCE_PILL: Readonly<
  Record<ExternalConnectorId, { label: string; title: string }>
> = {
  yuketang: { label: '雨课堂', title: '雨课堂' },
  canvas: { label: 'Canvas', title: 'Canvas LMS' },
  mooc: { label: 'MOOC', title: '中国大学MOOC' },
  zhihuishu: { label: '智慧树', title: '智慧树' },
  ics_subscription: { label: '日历订阅', title: '在线 .ics 日历订阅' }
}

/** 第三方平台来源标签：仅在 U校园 / 教务 / 扩展平台数据上渲染，样式走 `--ds-*` token（明暗一致）。 */
export function SourcePill({
  source,
  className
}: {
  source: DataSource | null | undefined
  className?: string | undefined
}): JSX.Element | null {
  if (source === 'jwxt') {
    return (
      <span
        className={className ? `source-pill jwxt ${className}` : 'source-pill jwxt'}
        title="来自学校教务系统（只读）"
      >
        教务
      </span>
    )
  }
  if (!isUnipusSource(source)) {
    if (!isExternalConnectorId(source)) return null
    const pill = EXTERNAL_SOURCE_PILL[source]
    return (
      <span
        className={className ? `source-pill ${source} ${className}` : `source-pill ${source}`}
        title={`来自 ${pill.title}（只读同步）`}
      >
        {pill.label}
      </span>
    )
  }
  return (
    <span
      className={className ? `source-pill unipus ${className}` : 'source-pill unipus'}
      title="来自 U校园 AI 版"
    >
      U校园
    </span>
  )
}

export interface SourceFilterPillsProps {
  value: SourceFilter
  items: readonly SourceLike[]
  onChange: (next: SourceFilter) => void
  className?: string | undefined
}

/** 展示有数据的来源，并保留当前条件，直到用户清除。 */
export function SourceFilterPills({
  value,
  items,
  onChange,
  className
}: SourceFilterPillsProps): JSX.Element {
  return (
    <div
      className={className ? `source-filter ${className}` : 'source-filter'}
      role="group"
      aria-label="按来源筛选"
    >
      {sourceFilterOptions(items, value).map((option) => (
        <button
          key={option.value}
          type="button"
          className={value === option.value ? 'source-filter-item active' : 'source-filter-item'}
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

export interface UnipusExpiredBannerProps {
  readOnly?: boolean | undefined
  onRelogin: () => void
  /** 传入后渲染一个低调的「×」：本次会话内不再重复提醒。 */
  onDismiss?: (() => void) | undefined
}

/** U校园 会话过期提示：非阻塞琥珀色条，缓存数据仍可浏览。 */
export function UnipusExpiredBanner({
  readOnly = false,
  onRelogin,
  onDismiss
}: UnipusExpiredBannerProps): JSX.Element {
  return (
    <div className="unipus-expired-banner" role="status" aria-live="polite">
      <div className="unipus-expired-banner-main">
        <AlertTriangle size={14} aria-hidden="true" />
        <strong>U校园 登录已过期</strong>
        <span>缓存数据仍可查看</span>
      </div>
      <div className="unipus-expired-banner-actions">
        <button
          type="button"
          className="studio-strip-cta"
          onClick={onRelogin}
          disabled={readOnly}
          title={readOnly ? '只读历史工作区无法重新登录' : undefined}
        >
          <LogIn size={12} /> 重新登录 U校园
        </button>
        {onDismiss ? (
          <button
            type="button"
            className="unipus-expired-banner-dismiss"
            onClick={onDismiss}
            aria-label="暂时忽略"
            title="暂时忽略（本次会话不再提醒）"
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
