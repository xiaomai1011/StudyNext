import { useId, type JSX } from 'react'
import type { Task } from '@shared/types'
import type { DashboardDataCondition } from '@shared/dashboard-empty'
import type { BadgeTone } from '../../ui/primitives'

export type HeroMetaItem = { key: string; icon: 'time' | 'place' | 'teacher'; text: string }

export function buildHeroMetaItems(
  timeText: string,
  location: string,
  teacher: string | undefined
): HeroMetaItem[] {
  const items: HeroMetaItem[] = [
    { key: 'time', icon: 'time', text: timeText },
    { key: 'place', icon: 'place', text: location }
  ]
  const trimmed = teacher?.trim()
  if (trimmed) items.push({ key: 'teacher', icon: 'teacher', text: trimmed })
  return items
}

export function formatClockLabel(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/**
 * Morning Opal 焦点卡的定制插画：右侧扇形展开的四层半透明彩色玻璃书页 + 暖色光晕 +
 * 前页上的知识图谱星座点缀。纯装饰：`aria-hidden` + `pointer-events: none`。
 * 所有颜色都走 CSS 自定义属性，深色主题下自动换成月光紫 / 蓝宝石 / 青色琉璃。
 * 渐变 id 来自 `useId()` 并过滤成安全字符，多个实例之间零冲突。
 */
export function OpalHeroArtwork(): JSX.Element {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  return (
    <svg
      className="opal-hero-art"
      viewBox="0 0 660 192"
      fill="none"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMaxYMid slice"
    >
      <defs>
        <radialGradient id={`${uid}-halo`} cx="0.68" cy="0.32" r="0.52">
          <stop offset="0%" style={{ stopColor: 'var(--opal-hero-halo-a)', stopOpacity: 0.96 }} />
          <stop offset="55%" style={{ stopColor: 'var(--opal-hero-halo-b)', stopOpacity: 0.46 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-hero-halo-b)', stopOpacity: 0 }} />
        </radialGradient>
        <filter id={`${uid}-soft`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
        <linearGradient
          id={`${uid}-violet`}
          x1="160"
          y1="15"
          x2="470"
          y2="175"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" style={{ stopColor: 'var(--opal-page-1-a)', stopOpacity: 0.62 }} />
          <stop offset="55%" style={{ stopColor: 'var(--opal-page-1-b)', stopOpacity: 0.36 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-page-1-c)', stopOpacity: 0.18 }} />
        </linearGradient>
        <linearGradient
          id={`${uid}-blue`}
          x1="230"
          y1="12"
          x2="530"
          y2="180"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" style={{ stopColor: 'var(--opal-page-2-a)', stopOpacity: 0.68 }} />
          <stop offset="50%" style={{ stopColor: 'var(--opal-page-2-b)', stopOpacity: 0.42 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-page-2-c)', stopOpacity: 0.22 }} />
        </linearGradient>
        <linearGradient
          id={`${uid}-cyan`}
          x1="300"
          y1="8"
          x2="590"
          y2="178"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" style={{ stopColor: 'var(--opal-page-3-a)', stopOpacity: 0.78 }} />
          <stop offset="35%" style={{ stopColor: 'var(--opal-page-3-b)', stopOpacity: 0.64 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-page-3-c)', stopOpacity: 0.28 }} />
        </linearGradient>
        <linearGradient
          id={`${uid}-front`}
          x1="340"
          y1="15"
          x2="620"
          y2="185"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" style={{ stopColor: 'var(--opal-page-4-a)', stopOpacity: 0.88 }} />
          <stop offset="42%" style={{ stopColor: 'var(--opal-page-4-b)', stopOpacity: 0.56 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-page-4-c)', stopOpacity: 0.24 }} />
        </linearGradient>
        <linearGradient id={`${uid}-gold`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--opal-hero-edge-a)', stopOpacity: 0.98 }} />
          <stop offset="55%" style={{ stopColor: 'var(--opal-hero-edge-b)', stopOpacity: 0.72 }} />
          <stop offset="100%" style={{ stopColor: 'var(--opal-hero-edge-c)', stopOpacity: 0.35 }} />
        </linearGradient>
      </defs>

      <circle cx="465" cy="82" r="136" fill={`url(#${uid}-halo)`} />
      <ellipse
        cx="422"
        cy="172"
        rx="196"
        ry="18"
        style={{ fill: 'var(--opal-hero-shadow)' }}
        fillOpacity="0.16"
        filter={`url(#${uid}-soft)`}
      />

      <path
        d="M210 152 C 228 74, 304 30, 408 38 L 372 158 C 306 152, 250 160, 210 152 Z"
        fill={`url(#${uid}-violet)`}
        style={{ stroke: 'var(--opal-hero-rim)' }}
        strokeOpacity="0.74"
        strokeWidth="1.2"
      />
      <path
        d="M268 158 C 288 64, 382 16, 492 26 L 444 162 C 370 150, 310 164, 268 158 Z"
        fill={`url(#${uid}-blue)`}
        style={{ stroke: 'var(--opal-hero-rim)' }}
        strokeOpacity="0.84"
        strokeWidth="1.35"
      />
      <path
        d="M338 162 C 364 60, 466 12, 584 20 L 524 166 C 450 154, 386 168, 338 162 Z"
        fill={`url(#${uid}-cyan)`}
        stroke={`url(#${uid}-gold)`}
        strokeWidth="1.6"
      />
      <path
        d="M350 164 C 406 162, 462 156, 524 168"
        style={{ stroke: 'var(--opal-hero-edge-c)' }}
        strokeOpacity="0.32"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M416 165 C 452 70, 556 26, 676 34 L 626 174 C 542 162, 470 172, 416 165 Z"
        fill={`url(#${uid}-front)`}
        stroke={`url(#${uid}-gold)`}
        strokeWidth="1.6"
      />

      <g opacity="0.68">
        <path
          d="M472 104 L 528 78 L 578 108 M 528 78 L 556 52"
          style={{ stroke: 'var(--opal-hero-node-a)' }}
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeDasharray="3 4"
        />
        <circle
          cx="472"
          cy="104"
          r="4.8"
          style={{ fill: 'var(--opal-hero-node-fill)', stroke: 'var(--opal-hero-node-a)' }}
          strokeWidth="1.8"
        />
        <circle
          cx="528"
          cy="78"
          r="6.2"
          style={{ fill: 'var(--opal-hero-node-fill)', stroke: 'var(--opal-hero-node-a)' }}
          strokeWidth="2"
        />
        <circle
          cx="578"
          cy="108"
          r="4.5"
          style={{ fill: 'var(--opal-hero-node-fill)', stroke: 'var(--opal-hero-node-b)' }}
          strokeWidth="1.6"
        />
        <circle
          cx="556"
          cy="52"
          r="3.8"
          style={{ fill: 'var(--opal-hero-node-gold)', stroke: 'var(--opal-hero-node-a)' }}
          strokeWidth="1.5"
        />
      </g>

      <path
        d="M352 128 C 392 74, 454 42, 536 34"
        style={{ stroke: 'var(--opal-hero-rim)' }}
        strokeOpacity="0.72"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        d="M454 142 C 490 96, 548 66, 622 54"
        style={{ stroke: 'var(--opal-hero-rim)' }}
        strokeOpacity="0.86"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function platformTone(kind: Task['platformStatusKind']): BadgeTone {
  switch (kind) {
    case 'pending_review':
      return 'warning'
    case 'submitted':
      return 'info'
    case 'reviewed':
    case 'done':
      return 'success'
    default:
      return 'neutral'
  }
}

export function syncBannerTone(
  condition: DashboardDataCondition
): 'danger' | 'warning' | 'neutral' | 'info' {
  switch (condition) {
    case 'failure':
      return 'danger'
    case 'partial':
    case 'expired':
      return 'warning'
    case 'syncing':
      return 'info'
    default:
      return 'neutral'
  }
}
