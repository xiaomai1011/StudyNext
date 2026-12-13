import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { DdlBurnDown } from '../lib/format'

function classes(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ')
}

export type ButtonVariant = 'primary' | 'secondary' | 'ghost'
export type ButtonSize = 'sm' | 'md'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={classes(
        'btn',
        'ds-button',
        `ds-button--${variant}`,
        `ds-button--${size}`,
        className
      )}
    />
  )
}

export type BadgeTone = 'neutral' | 'info' | 'accent' | 'success' | 'warning' | 'danger'

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone
}

export function Badge({ tone = 'neutral', className, ...props }: BadgeProps) {
  return <span {...props} className={classes('ds-badge', `ds-badge--${tone}`, className)} />
}

interface PageHeaderProps {
  eyebrow?: string
  title: string
  subtitle?: string
  icon?: ReactNode
  actions?: ReactNode
  className?: string
}

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  icon,
  actions,
  className
}: PageHeaderProps) {
  return (
    <header className={classes('page-header', 'ds-page-header', className)}>
      <div className="page-header-copy ds-page-header-copy">
        {eyebrow ? (
          <div className="eyebrow ds-eyebrow">
            {icon}
            {eyebrow}
          </div>
        ) : null}
        <h1 className="page-title ds-page-title">{title}</h1>
        {subtitle ? <p className="page-subtitle ds-page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="header-actions ds-page-header-actions">{actions}</div> : null}
    </header>
  )
}

interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  compact?: boolean
  className?: string
}

export function TaskCheckMark() {
  return (
    <svg className="task-check-mark" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.4 8.4 6.5 11.4 12.7 4.8" pathLength={1} />
    </svg>
  )
}

/**
 * 13px DDL 燃尽环只在「紧急」时渲染。
 *
 * 调用方（`ddlBurnDown` / `examCountdown`）传入的 `burn` 已限定在 24 小时以内，
 * 这里进一步只保留真正紧急的 warm / hot 档（剩余 ≤ 12 小时），避免 12–24 小时
 * 区间的远期截止在列表里堆叠一串装饰性圆环；紧急项仍保留高对比度环。
 */
export function DdlBurnLine({ burn }: { burn: DdlBurnDown | null }) {
  if (!burn || burn.tone === 'cool') return null
  const clamped = Math.max(0.06, Math.min(1, burn.ratio))
  return (
    <svg className={`ddl-ring is-${burn.tone}`} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle className="ddl-ring-track" cx="8" cy="8" r="5.5" />
      <circle
        className="ddl-ring-arc"
        cx="8"
        cy="8"
        r="5.5"
        pathLength={100}
        style={{ '--ring-fill': `${Math.round(clamped * 100)}` } as CSSProperties}
      />
    </svg>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  compact = false,
  className
}: EmptyStateProps) {
  return (
    <div className={classes('empty-state', 'ds-empty-state', compact && 'compact', className)}>
      {icon ? <div className="ds-empty-icon">{icon}</div> : null}
      <div className="empty-title ds-empty-title">{title}</div>
      {description ? <p className="empty-text ds-empty-text">{description}</p> : null}
      {action ? <div className="ds-empty-action">{action}</div> : null}
    </div>
  )
}
