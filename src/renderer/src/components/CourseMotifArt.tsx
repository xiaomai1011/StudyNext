import type { JSX } from 'react'
import type { CourseMotifKind } from '@shared/course-motif'

export interface CourseMotifArtProps {
  kind: CourseMotifKind
  variant?: 'cover' | 'tile'
  className?: string
}

/**
 * 课程封面 / 课表磁贴共用的几何学术母题插画（纯装饰，`aria-hidden`）。
 *
 * 8 种母题与 `CourseMotifKind` 一一对应，因此同一门课在「我的课程」封面与
 * 周课表磁贴里永远显示同一种图形：
 * constellation 节点图谱 / globe 经纬互联球 / gaussian 分布曲线 /
 * glass_layers 叠放玻璃色块 / lattice 分子晶格 / scroll 典籍书页折影 /
 * waveform 声波弧线 / grid_pulse 节律点阵。
 *
 * 零 `<defs>`、零 SVG `id`：多个封面与磁贴同屏时不可能发生 ID 冲突。
 */
export function CourseMotifArt({
  kind,
  variant = 'cover',
  className
}: CourseMotifArtProps): JSX.Element {
  if (variant === 'tile') {
    return (
      <svg
        className={className}
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
        focusable="false"
      >
        {tileMotif(kind)}
      </svg>
    )
  }

  return (
    <svg
      className={className}
      viewBox="0 0 112 112"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {coverMotif(kind)}
    </svg>
  )
}

/** 112×112 封面版：使用 `morning-opal.css` 里的 `.cc-*` 调色类。 */
function coverMotif(kind: CourseMotifKind): JSX.Element {
  switch (kind) {
    case 'constellation':
      return (
        <>
          <path
            className="cc-line"
            d="M26 70 L 58 34 L 94 56 M 58 34 L 84 18"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle className="cc-node-a" cx="58" cy="34" r="14" strokeWidth="1.4" />
          <circle className="cc-node-b" cx="94" cy="56" r="10" strokeWidth="1.2" />
          <circle className="cc-node-c" cx="26" cy="70" r="8" strokeWidth="1.5" />
        </>
      )
    case 'globe':
      return (
        <>
          <circle className="cc-node-a" cx="72" cy="40" r="28" strokeWidth="1.4" />
          <ellipse className="cc-line" cx="72" cy="40" rx="28" ry="11" strokeWidth="1.3" />
          <ellipse className="cc-line" cx="72" cy="40" rx="12" ry="28" strokeWidth="1.3" />
          <circle className="cc-node-solid" cx="90" cy="32" r="4" />
        </>
      )
    case 'gaussian':
      return (
        <>
          <path
            className="cc-area"
            d="M12 72 C 38 72, 48 20, 68 20 C 88 20, 96 72, 112 72 L 112 88 L 12 88 Z"
          />
          <path
            className="cc-line"
            d="M12 72 C 38 72, 48 20, 68 20 C 88 20, 96 72, 112 72"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle className="cc-node-c" cx="68" cy="20" r="4.5" strokeWidth="1.8" />
        </>
      )
    case 'glass_layers':
      return (
        <>
          <rect
            className="cc-node-a"
            x="42"
            y="16"
            width="44"
            height="44"
            rx="13"
            transform="rotate(-14 42 16)"
            strokeWidth="1.4"
          />
          <rect
            className="cc-node-b"
            x="54"
            y="28"
            width="42"
            height="42"
            rx="13"
            transform="rotate(10 54 28)"
            strokeWidth="1.3"
          />
        </>
      )
    case 'lattice':
      return (
        <>
          <path
            className="cc-line"
            d="M84 54 L 70 78 L 42 78 L 28 54 L 42 30 L 70 30 Z"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <path className="cc-area" d="M68 54 L 62 64 L 50 64 L 44 54 L 50 44 L 62 44 Z" />
          <path
            className="cc-line"
            d="M84 54 L 97 47 M 42 30 L 34 17 M 42 78 L 34 91"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle className="cc-node-a" cx="97" cy="47" r="6" strokeWidth="1.4" />
          <circle className="cc-node-b" cx="34" cy="17" r="5" strokeWidth="1.3" />
          <circle className="cc-node-c" cx="34" cy="91" r="4.5" strokeWidth="1.5" />
        </>
      )
    case 'scroll':
      return (
        <>
          <path
            className="cc-node-a"
            d="M56 36 C 46 28, 32 25, 18 27 L 18 84 C 32 82, 46 85, 56 93 Z"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          <path
            className="cc-node-b"
            d="M56 36 C 66 28, 80 25, 94 27 L 94 84 C 80 82, 66 85, 56 93 Z"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            className="cc-line"
            d="M26 42 C 34 41, 42 42, 50 46 M 26 54 C 34 53, 42 54, 50 58 M 26 66 C 34 65, 42 66, 50 70"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            className="cc-line"
            d="M62 46 C 70 42, 78 41, 86 42 M 62 58 C 70 54, 78 53, 86 54 M 62 70 C 70 66, 78 65, 86 66"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </>
      )
    case 'waveform':
      return (
        <>
          <circle className="cc-node-a" cx="30" cy="28" r="13" strokeWidth="1.4" />
          <path
            className="cc-line"
            d="M12 40 C 22 22, 34 22, 44 40 S 66 58, 76 40 S 98 22, 102 32"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            className="cc-line"
            d="M12 62 C 22 44, 34 44, 44 62 S 66 80, 76 62 S 98 44, 102 54"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            className="cc-line"
            d="M12 84 C 22 66, 34 66, 44 84 S 66 102, 76 84 S 98 66, 102 76"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <circle className="cc-node-solid" cx="94" cy="20" r="4" />
        </>
      )
    case 'grid_pulse':
      return (
        <>
          <circle className="cc-line" cx="80" cy="32" r="14" strokeWidth="1.4" />
          <circle className="cc-node-b" cx="80" cy="32" r="6" strokeWidth="1.4" />
          <circle className="cc-node-a" cx="32" cy="32" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="56" cy="32" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="32" cy="56" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="56" cy="56" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="80" cy="56" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="32" cy="80" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="56" cy="80" r="4.5" strokeWidth="1.2" />
          <circle className="cc-node-a" cx="80" cy="80" r="4.5" strokeWidth="1.2" />
        </>
      )
  }
}

/** 48×48 磁贴版：纯 `currentColor`，低填充不透明度，明暗主题都保持克制。 */
function tileMotif(kind: CourseMotifKind): JSX.Element {
  switch (kind) {
    case 'constellation':
      return (
        <>
          <path
            d="M10 36 L 22 15 L 38 26 M 22 15 L 35 8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="22" cy="15" r="5.5" fill="currentColor" fillOpacity="0.16" />
          <circle cx="38" cy="26" r="4.5" fill="currentColor" fillOpacity="0.12" />
          <circle cx="10" cy="36" r="3.5" fill="currentColor" fillOpacity="0.2" />
        </>
      )
    case 'globe':
      return (
        <>
          <circle cx="24" cy="24" r="15" />
          <ellipse cx="24" cy="24" rx="15" ry="6" />
          <ellipse cx="24" cy="24" rx="6.5" ry="15" />
          <circle cx="33" cy="18" r="2.2" fill="currentColor" fillOpacity="0.9" stroke="none" />
        </>
      )
    case 'gaussian':
      return (
        <>
          <path
            d="M5 32 C 15 32, 19 10, 24 10 C 29 10, 33 32, 43 32 L 43 38 L 5 38 Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="none"
          />
          <path d="M5 32 C 15 32, 19 10, 24 10 C 29 10, 33 32, 43 32" strokeLinecap="round" />
          <circle cx="24" cy="10" r="2.4" fill="currentColor" fillOpacity="0.9" stroke="none" />
        </>
      )
    case 'glass_layers':
      return (
        <>
          <rect
            x="12"
            y="7"
            width="24"
            height="24"
            rx="7"
            transform="rotate(-14 12 7)"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <rect
            x="19"
            y="13"
            width="24"
            height="24"
            rx="7"
            transform="rotate(10 19 13)"
            fill="currentColor"
            fillOpacity="0.16"
          />
        </>
      )
    case 'lattice':
      return (
        <>
          <path
            d="M36 24 L 30 34.4 L 18 34.4 L 12 24 L 18 13.6 L 30 13.6 Z"
            strokeLinejoin="round"
          />
          <path
            d="M30 24 L 27 29.2 L 21 29.2 L 18 24 L 21 18.8 L 27 18.8 Z"
            fill="currentColor"
            fillOpacity="0.14"
            stroke="none"
          />
          <circle cx="36" cy="24" r="2" fill="currentColor" fillOpacity="0.9" stroke="none" />
          <circle cx="18" cy="13.6" r="2" fill="currentColor" fillOpacity="0.9" stroke="none" />
          <circle cx="18" cy="34.4" r="2" fill="currentColor" fillOpacity="0.9" stroke="none" />
        </>
      )
    case 'scroll':
      return (
        <>
          <path
            d="M24 16 C 20 12.5, 13 11, 7 12 L 7 34 C 13 33, 20 34.5, 24 38 Z"
            fill="currentColor"
            fillOpacity="0.1"
            strokeLinejoin="round"
          />
          <path
            d="M24 16 C 28 12.5, 35 11, 41 12 L 41 34 C 35 33, 28 34.5, 24 38 Z"
            fill="currentColor"
            fillOpacity="0.16"
            strokeLinejoin="round"
          />
          <path
            d="M11 19.5 C 14 18.9, 17 19.3, 20 21 M 11 25.5 C 14 24.9, 17 25.3, 20 27"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <path
            d="M28 21 C 31 19.3, 34 18.9, 37 19.5 M 28 27 C 31 25.3, 34 24.9, 37 25.5"
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </>
      )
    case 'waveform':
      return (
        <>
          <path
            d="M5 20 C 9 13, 13 13, 17 20 S 25 27, 29 20 S 37 13, 41 20"
            strokeLinecap="round"
          />
          <path
            d="M5 29 C 9 22, 13 22, 17 29 S 25 36, 29 29 S 37 22, 41 29"
            strokeLinecap="round"
          />
          <path
            d="M5 38 C 9 31, 13 31, 17 38 S 25 45, 29 38 S 37 31, 41 38"
            strokeLinecap="round"
          />
          <circle cx="37" cy="8" r="2.2" fill="currentColor" fillOpacity="0.9" stroke="none" />
        </>
      )
    case 'grid_pulse':
      return (
        <>
          <circle cx="34" cy="14" r="6.5" />
          <circle cx="34" cy="14" r="2.6" fill="currentColor" fillOpacity="0.9" stroke="none" />
          <circle cx="14" cy="14" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="24" cy="14" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="14" cy="24" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="24" cy="24" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="34" cy="24" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="14" cy="34" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="24" cy="34" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
          <circle cx="34" cy="34" r="1.9" fill="currentColor" fillOpacity="0.5" stroke="none" />
        </>
      )
  }
}
