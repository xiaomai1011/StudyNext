import { useId, type JSX } from 'react'

export interface BrandMarkProps {
  size?: number | undefined
  className?: string | undefined
}

// A 19.2-unit capsule from (77, 73) to (179, 183), matching generate-icons.py.
const RIBBON_PATH =
  'M91.078749 59.945160 L193.078749 169.945160 A19.2 19.2 0 0 1 164.921251 196.054840 L62.921251 86.054840 A19.2 19.2 0 0 1 91.078749 59.945160 Z'

/** StudyNext · A3-2 浅雾珍珠琉璃 (Pearl Mist Glass N). */
export function BrandMark({ size = 22, className }: BrandMarkProps): JSX.Element {
  const id = `brand-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const fragment = (part: string): string => `#${id}-${part}`
  const url = (part: string): string => `url(${fragment(part)})`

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
          <rect x="8" y="8" width="240" height="240" rx="58" />
        </clipPath>
        <linearGradient
          id={`${id}-base`}
          gradientUnits="userSpaceOnUse"
          x1="16"
          y1="8"
          x2="240"
          y2="248"
        >
          <stop offset="0" stopColor="#EEF4FF" />
          <stop offset="0.52" stopColor="#D4E2FA" />
          <stop offset="1" stopColor="#B5CCF5" />
        </linearGradient>
        <radialGradient
          id={`${id}-skylight`}
          gradientUnits="userSpaceOnUse"
          cx="61.44"
          cy="35.84"
          r="174.08"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.92" />
          <stop offset="0.25" stopColor="#F4F8FE" stopOpacity="0.77625" />
          <stop offset="0.50" stopColor="#EAF1FD" stopOpacity="0.46" />
          <stop offset="0.75" stopColor="#DFE9FB" stopOpacity="0.14375" />
          <stop offset="1" stopColor="#D4E2FA" stopOpacity="0" />
        </radialGradient>
        <linearGradient
          id={`${id}-bevel`}
          gradientUnits="userSpaceOnUse"
          x1="16"
          y1="12"
          x2="240"
          y2="244"
        >
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="0.5" stopColor="#C2D5F4" stopOpacity="0.65" />
          <stop offset="1" stopColor="#96B2E4" stopOpacity="0.80" />
        </linearGradient>

        <rect id={`${id}-post`} x="58" y="54" width="38" height="148" rx="19" />
        <path id={`${id}-fold`} d={RIBBON_PATH} />
        <clipPath id={`${id}-posts-shape`}>
          <use href={fragment('post')} />
          <use href={fragment('post')} transform="translate(102 0)" />
        </clipPath>
        <clipPath id={`${id}-fold-shape`}>
          <use href={fragment('fold')} />
        </clipPath>
        <filter
          id={`${id}-cast`}
          filterUnits="userSpaceOnUse"
          x="32"
          y="28"
          width="192"
          height="208"
        >
          <feGaussianBlur stdDeviation="6" />
        </filter>
        <filter
          id={`${id}-contact`}
          filterUnits="userSpaceOnUse"
          x="44"
          y="42"
          width="168"
          height="176"
        >
          <feGaussianBlur stdDeviation="3" />
        </filter>
        <filter
          id={`${id}-shine`}
          filterUnits="userSpaceOnUse"
          x="68"
          y="62"
          width="118"
          height="126"
        >
          <feGaussianBlur stdDeviation="1.35" />
        </filter>
        <linearGradient
          id={`${id}-posts`}
          gradientUnits="userSpaceOnUse"
          x1="58"
          y1="54"
          x2="96"
          y2="202"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0.93" />
          <stop offset="1" stopColor="#E6EFFF" stopOpacity="0.70" />
        </linearGradient>
        <linearGradient
          id={`${id}-crystal`}
          gradientUnits="userSpaceOnUse"
          x1="64"
          y1="58"
          x2="196"
          y2="198"
        >
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="0.55" stopColor="#F6F9FF" stopOpacity="0.96" />
          <stop offset="1" stopColor="#DCE9FF" stopOpacity="0.90" />
        </linearGradient>
        <linearGradient
          id={`${id}-sheen`}
          gradientUnits="userSpaceOnUse"
          x1="78"
          y1="72"
          x2="176"
          y2="178"
        >
          <stop offset="0" stopColor="#FFFFFF" stopOpacity="0" />
          <stop offset="0.30" stopColor="#FFFFFF" stopOpacity="0.72" />
          <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
        </linearGradient>
      </defs>

      <g clipPath={url('base-shape')}>
        <rect width="256" height="256" fill={url('base')} />
        <rect width="256" height="256" fill={url('skylight')} />
        <rect
          x="9.5"
          y="9.5"
          width="237"
          height="237"
          rx="56.5"
          fill="none"
          stroke={url('bevel')}
          strokeWidth="3"
        />
        <rect
          x="8.6"
          y="8.6"
          width="238.8"
          height="238.8"
          rx="57.4"
          fill="none"
          stroke="#5E7DB8"
          strokeOpacity="0.24"
          strokeWidth="1.2"
        />
      </g>

      <g transform="translate(0 7)" filter={url('cast')} fill="#2A468A" opacity="0.24">
        <use href={fragment('post')} />
        <use href={fragment('post')} transform="translate(102 0)" />
        <use href={fragment('fold')} />
      </g>
      <g fill={url('posts')} stroke="#6F94DC" strokeOpacity="0.30" strokeWidth="2">
        <use href={fragment('post')} />
        <use href={fragment('post')} transform="translate(102 0)" />
      </g>

      <g clipPath={url('posts-shape')}>
        <use
          href={fragment('fold')}
          transform="translate(0 2)"
          filter={url('contact')}
          fill="#2A468A"
          opacity="0.14"
        />
      </g>
      <use href={fragment('fold')} fill={url('crystal')} />
      <use
        href={fragment('fold')}
        clipPath={url('fold-shape')}
        fill="none"
        stroke="#FFFFFF"
        strokeOpacity="0.95"
        strokeWidth="5.2"
      />
      <use
        href={fragment('fold')}
        fill="none"
        stroke="#3662C8"
        strokeOpacity="0.24"
        strokeWidth="1.5"
      />
      <line
        x1="78"
        y1="72"
        x2="176"
        y2="178"
        stroke={url('sheen')}
        strokeWidth="3.5"
        strokeLinecap="round"
        filter={url('shine')}
      />
    </svg>
  )
}
