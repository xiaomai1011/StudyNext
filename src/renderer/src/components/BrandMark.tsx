import { useId, type JSX } from 'react'

/**
 * StudyNext 品牌标记：深灰圆形原子徽章。
 *
 * 几何与配色与 `scripts/generate-icons.py` 完全一致（1024 设计空间）：
 * - 95% 直径的圆形徽章（无圆角方形、无蓝色底），核心 `#2c2e3a` 过渡到边缘 `#282a36`；
 * - 三条 30° / 90° / 150° 断开的椭圆轨道（`ORBIT_SWEEP = 236°`，圆头端点），
 *   轨道色由 `#b3d3dc` 过渡到 `#afced7`；
 * - 中心原子核 `#c8eff6`；
 * - 三个外侧端点电子 `#e9ffff` 过渡到 `#e5fdff`；
 * - 徽记中心略低于徽章中心（512, 534）。
 *
 * 纯矢量渲染：任何尺寸与 DPI 下都保持锐利，不会出现位图缩放造成的模糊。
 */
export interface BrandMarkProps {
  size?: number | undefined
  className?: string | undefined
}

const ORBIT_PATHS = [
  // 轨道角度 270°：电子在上方端点
  'M 512 226 A 308 152 270 1 1 385.986 706.231',
  // 轨道角度 30°：电子在右下端点
  'M 778.736 688 A 308 152 30 1 1 425.85 338.753',
  // 轨道角度 150°：电子在左下端点
  'M 245.264 688 A 308 152 150 1 1 724.164 557.015'
] as const

const ELECTRON_CENTERS = [
  { x: 512, y: 226 },
  { x: 778.736, y: 688 },
  { x: 245.264, y: 688 }
] as const

export function BrandMark({ size = 22, className }: BrandMarkProps): JSX.Element {
  // 同一文档内可能渲染多个 BrandMark，渐变 id 必须互不相同。
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const medallionGradientId = `brand-mark-medallion-${uid}`
  const orbitGradientId = `brand-mark-orbit-${uid}`
  const electronGradientId = `brand-mark-electron-${uid}`

  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      focusable="false"
      shapeRendering="geometricPrecision"
    >
      <defs>
        <radialGradient
          id={medallionGradientId}
          gradientUnits="userSpaceOnUse"
          cx="512"
          cy="512"
          r="486.4"
        >
          <stop offset="0.86" stopColor="#2c2e3a" />
          <stop offset="0.895" stopColor="#2c2e3a" />
          <stop offset="0.93" stopColor="#2b2d39" />
          <stop offset="0.965" stopColor="#2a2c38" />
          <stop offset="1" stopColor="#282a36" />
        </radialGradient>
        <radialGradient
          id={orbitGradientId}
          gradientUnits="userSpaceOnUse"
          cx="512"
          cy="534"
          r="308"
        >
          <stop offset="0" stopColor="#b3d3dc" />
          <stop offset="1" stopColor="#afced7" />
        </radialGradient>
        <radialGradient id={electronGradientId}>
          <stop offset="0.45" stopColor="#e9ffff" />
          <stop offset="1" stopColor="#e5fdff" />
        </radialGradient>
      </defs>

      <circle cx="512" cy="512" r="486.4" fill={`url(#${medallionGradientId})`} />

      <g fill="none" stroke={`url(#${orbitGradientId})`} strokeWidth="40" strokeLinecap="round">
        {ORBIT_PATHS.map((path) => (
          <path key={path} d={path} />
        ))}
      </g>

      <circle cx="512" cy="512" r="28" fill="#c8eff6" />

      <g fill={`url(#${electronGradientId})`}>
        {ELECTRON_CENTERS.map((center) => (
          <circle key={`${center.x}-${center.y}`} cx={center.x} cy={center.y} r="48" />
        ))}
      </g>
    </svg>
  )
}
