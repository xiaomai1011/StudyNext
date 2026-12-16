import { useId, type JSX } from 'react'

export interface BrandMarkProps {
  size?: number | undefined
  className?: string | undefined
}

interface Dot {
  x: number
  y: number
  r: number
  halo: number
  fill: string
  opacity: number
}

interface DotLayer {
  haloOpacity: number
  dots: Dot[]
}

const BASE_PATH =
  'M72 8 H184 C228 8 248 28 248 72 V184 C248 228 228 248 184 248 H72 C28 248 8 228 8 184 V72 C8 28 28 8 72 8 Z'
const BEVEL_PATH =
  'M72 10 H184 C226.5 10 246 29.5 246 72 V184 C246 226.5 226.5 246 184 246 H72 C29.5 246 10 226.5 10 184 V72 C10 29.5 29.5 10 72 10 Z'

const round = (value: number): number => Math.round(value * 100) / 100

const mix = (from: string, to: string, t: number): string => {
  const a = parseInt(from.slice(1), 16)
  const b = parseInt(to.slice(1), 16)
  const channel = (shift: number): string =>
    Math.round(((a >> shift) & 255) + (((b >> shift) & 255) - ((a >> shift) & 255)) * t)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(16)}${channel(8)}${channel(0)}`
}

function distSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax
  const dy = by - ay
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/** 9B 光学分类：左竖 / 右竖 / 蓝宝石棱镜 / 背景微孔，只在模块初始化时跑一次。 */
function buildLayer(
  count: number,
  margin: number,
  step: number,
  pad: number,
  dense: boolean
): DotLayer {
  const reach = 128 - pad
  const dots: Dot[] = []

  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      const cx = margin + col * step
      const cy = margin + row * step
      if ((Math.abs(cx - 128) / reach) ** 4.4 + (Math.abs(cy - 128) / reach) ** 4.4 > 1) continue

      const dLp = distSegment(cx, cy, 78, 76, 78, 182) - 17.5
      const dRp = distSegment(cx, cy, 178, 74, 178, 180) - 17.5
      const dDiag = distSegment(cx, cy, 78, 76, 178, 180) - 17.8
      const dPrism = distSegment(cx, cy, 114, 114, 142, 143) - 13.5
      const inCenter = cx >= 108 && cx <= 148 && cy >= 104 && cy <= 152
      const prism = dPrism <= 0 && inCenter
      const left = (dLp <= 0 || (dDiag <= 0 && cx <= 136)) && !(dRp <= 0)
      const right = dRp <= 0 || (dDiag <= 0 && cx >= 120)
      const ty = Math.min(1, Math.max(0, (cy - 50) / 156))
      const rad = Math.hypot(cx - 128, cy - 128) / 115
      const dot: Dot = { x: round(cx), y: round(cy), r: 0, halo: 0, fill: '#CBD5E1', opacity: 1 }

      if (prism) {
        const depth = Math.max(0, -dPrism / 13.5)
        const tx = Math.min(1, Math.max(0, (cx - 106) / 44))
        dot.r = round(dense ? 3.5 + depth * 1.4 : 6.3 + depth * 0.6)
        dot.halo = round(dot.r + (dense ? 1.8 : 2.2))
        dot.fill = mix('#E0F2FE', '#38BDF8', tx)
      } else if (left) {
        const depth = Math.min(1, Math.max(0, -Math.min(dLp, cx <= 136 ? dDiag : 999) / 17.5))
        dot.r = round(dense ? 3.25 + depth * 1.45 + (1 - ty) * 0.45 : 6.1 + depth * 0.9)
        dot.fill = mix('#FFFFFF', dense ? '#D4DFEE' : '#E2EBF8', ty)
      } else if (right) {
        const depth = Math.min(1, Math.max(0, -Math.min(dRp, cx >= 120 ? dDiag : 999) / 17.5))
        dot.r = round(dense ? 2.95 + depth * 1.35 + (1 - ty) * 0.35 : 5.8 + depth * 0.8)
        dot.fill = mix(dense ? '#DCE6F5' : '#E2EBF8', dense ? '#869BB8' : '#9CB1CE', ty)
      } else {
        dot.r = round(dense ? Math.max(0.9, 1.85 - rad * 0.8) : 2.6)
        dot.opacity = dense ? 0.09 : 0.06
      }
      dots.push(dot)
    }
  }
  return { haloOpacity: dense ? 0.28 : 0.34, dots }
}

/** 小尺寸（≤28px）：11×11 光学抽稀，保证通透锐利。 */
const SPARSE_DOTS = buildLayer(11, 34, 18.8, 22, false)
/** 大尺寸展示：19×19 变径光学半调。 */
const DENSE_DOTS = buildLayer(19, 26, 204 / 18, 18, true)

const dotNode = (dot: Dot): JSX.Element => (
  <circle
    key={`${dot.x}:${dot.y}`}
    cx={dot.x}
    cy={dot.y}
    r={dot.r}
    fill={dot.fill}
    fillOpacity={dot.opacity}
  />
)

const haloNode = (dot: Dot): JSX.Element => (
  <circle key={`halo-${dot.x}:${dot.y}`} cx={dot.x} cy={dot.y} r={dot.halo} />
)

/** StudyNext · 9B 工业微孔渐变半调 (Obsidian Titanium Halftone N). */
export function BrandMark({ size = 22, className }: BrandMarkProps): JSX.Element {
  const id = `brand-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const url = (part: string): string => `url(#${id}-${part})`
  const layer = size <= 28 ? SPARSE_DOTS : DENSE_DOTS

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 256 256"
      aria-hidden="true"
      focusable="false"
      shapeRendering="geometricPrecision"
    >
      <defs>
        <clipPath id={`${id}-base-shape`}>
          <path d={BASE_PATH} />
        </clipPath>
        <linearGradient
          id={`${id}-base`}
          gradientUnits="userSpaceOnUse"
          x1="128"
          y1="8"
          x2="128"
          y2="248"
        >
          <stop offset="0" stopColor="#272A32" />
          <stop offset="0.46" stopColor="#14161C" />
          <stop offset="1" stopColor="#090A0E" />
        </linearGradient>
        <linearGradient
          id={`${id}-bevel`}
          gradientUnits="userSpaceOnUse"
          x1="128"
          y1="10"
          x2="128"
          y2="246"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.52" />
          <stop offset="0.35" stopColor="#FFFFFF" stopOpacity="0.16" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0.06" />
        </linearGradient>
        <radialGradient
          id={`${id}-skylight`}
          gradientUnits="userSpaceOnUse"
          cx="128"
          cy="18"
          r="192"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.17" />
          <stop offset="0.55" stopColor="#94A3B8" stopOpacity="0.04" />
          <stop offset="1" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-glow`} gradientUnits="userSpaceOnUse" cx="128" cy="128" r="76">
          <stop offset="0" stopColor="#38BDF8" stopOpacity="0.18" />
          <stop offset="1" stopColor="#090A0E" stopOpacity="0" />
        </radialGradient>
      </defs>

      <g clipPath={url('base-shape')}>
        <path d={BASE_PATH} fill={url('base')} />
        <rect width="256" height="256" fill={url('skylight')} />
        <rect width="256" height="256" fill={url('glow')} />
        <path d={BEVEL_PATH} fill="none" stroke={url('bevel')} strokeWidth="2.5" />
      </g>

      <g fill="#38BDF8" fillOpacity={layer.haloOpacity}>
        {layer.dots.filter((dot) => dot.halo > 0).map(haloNode)}
      </g>
      <g>{layer.dots.map(dotNode)}</g>
    </svg>
  )
}
