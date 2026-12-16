import { useState, type CSSProperties, type JSX } from 'react'
import { BarChart3, BookOpen, Download, Lock, Moon, Search, Sun, Unlock } from 'lucide-react'

export interface AtmosphereLabSceneProps {
  phase: number
  onInteract: () => void
}

type ChipKey = 'course' | 'command' | 'grade'

interface Hit {
  key: ChipKey
  chip: string
  title: string
  meta: string
  icon: typeof BookOpen
}

const HITS: readonly Hit[] = [
  {
    key: 'course',
    chip: '高数',
    title: '高等数学Ⅰ · 第 3 章讲义',
    meta: '课程 · Enter 直达',
    icon: BookOpen
  },
  {
    key: 'command',
    chip: '> 导出课表',
    title: '导出 .ics 课表',
    meta: '命令 · 含单双周',
    icon: Download
  },
  {
    key: 'grade',
    chip: '成绩',
    title: '教务成绩单 · GPA 已遮罩',
    meta: '只读 · 需授权',
    icon: BarChart3
  }
]

const ZOOMS: readonly number[] = [80, 100, 125]

const FOCUS: readonly string[] = ['palette', 'zoom', 'theme', 'mcp']

/**
 * 场景 5 · 微缩快捷与隐私
 * `.qs-live-preview` 在 phase === 2 或点月牙时带 `.is-dark`，整台微缩窗口（顶栏、画布、
 * 卡片、投影与背景光晕）随之在 Morning Opal 晨光瓷白与 Midnight Opal 深蓝宝石之间变身；
 * 顶部提供真实的 Morning / Midnight 切换与 80% / 100% / 125% scale 缩放控制；中央是毛玻璃
 * Ctrl+K 命令面板（选中高亮带在三条命中项之间丝滑移动）；底部是带真实滑动开关的
 * 「本机只读 MCP · 教务成绩默认锁定 / 已授权」隐私闸门。
 */
export function AtmosphereLabScene({ phase, onInteract }: AtmosphereLabSceneProps): JSX.Element {
  const [seenPhase, setSeenPhase] = useState(phase)
  const [darkManual, setDarkManual] = useState<boolean | null>(null)
  const [zoomManual, setZoomManual] = useState<number | null>(null)
  const [chipManual, setChipManual] = useState<ChipKey | null>(null)
  const [gateManual, setGateManual] = useState<boolean | null>(null)

  // 节拍推进时把控制权交还自动导览（渲染期同步调整，避免一帧滞后）。
  if (seenPhase !== phase) {
    setSeenPhase(phase)
    setDarkManual(null)
    setZoomManual(null)
    setChipManual(null)
    setGateManual(null)
  }

  const isDark = darkManual ?? phase === 2
  const zoom = zoomManual ?? (phase === 1 ? 125 : 100)
  const chip: ChipKey = chipManual ?? (phase === 3 ? 'grade' : 'course')
  const gateOpen = gateManual ?? phase === 3
  const focus = FOCUS[phase] ?? 'palette'
  const blk = (name: string): string => (name === focus ? 'qs-blk is-focus' : 'qs-blk is-dim')
  const query = HITS.find((hit) => hit.key === chip)?.chip ?? ''
  const hitIndex = Math.max(
    0,
    HITS.findIndex((hit) => hit.key === chip)
  )

  return (
    <div className="qs-mini qs-scene-shortcuts" data-phase={phase}>
      <div className={isDark ? 'qs-live-preview qs-col is-dark' : 'qs-live-preview qs-col'}>
        <div className="qs-row qs-lab-top">
          <button
            type="button"
            aria-pressed={isDark}
            data-qs-demo={phase === 2 ? 'current' : undefined}
            className={`${blk('theme')} qs-win-search`}
            onClick={() => {
              onInteract()
              setDarkManual(!isDark)
            }}
          >
            {isDark ? <Sun size={12} aria-hidden="true" /> : <Moon size={12} aria-hidden="true" />}
            {isDark ? 'Midnight Opal' : 'Morning Opal'}
          </button>
          <div className={`${blk('zoom')} qs-seg`}>
            {ZOOMS.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={zoom === value}
                data-qs-demo={phase === 1 && value === 125 ? 'current' : undefined}
                className={zoom === value ? 'is-on' : undefined}
                onClick={() => {
                  onInteract()
                  setZoomManual(value)
                }}
              >
                {value}%
              </button>
            ))}
          </div>
        </div>

        <div className="qs-lab-stage">
          <div
            className={`${blk('palette')} qs-card qs-col qs-palette`}
            style={{ transform: `scale(${zoom / 100})` }}
          >
            <div className="qs-row qs-pal-in" data-qs-demo={phase === 0 ? 'current' : undefined}>
              <Search size={12} aria-hidden="true" />
              <span>{query}</span>
              <kbd>Ctrl K</kbd>
            </div>
            <div className="qs-row qs-pal-chips">
              {HITS.map((hit) => (
                <button
                  key={hit.key}
                  type="button"
                  aria-pressed={chip === hit.key}
                  className={chip === hit.key ? 'qs-chip is-on' : 'qs-chip'}
                  onClick={() => {
                    onInteract()
                    setChipManual(hit.key)
                  }}
                >
                  {hit.chip}
                </button>
              ))}
            </div>
            <div className="qs-col qs-pal-hits" style={{ '--qs-hit': hitIndex } as CSSProperties}>
              <i className="qs-pal-band" aria-hidden="true" />
              {HITS.map((hit) => {
                const Icon = hit.icon
                return (
                  <span key={hit.key} className={chip === hit.key ? 'qs-hit is-on' : 'qs-hit'}>
                    <Icon size={12} aria-hidden="true" />
                    <strong>{hit.title}</strong>
                    <em className="qs-auto">{hit.meta}</em>
                  </span>
                )
              })}
            </div>
          </div>
        </div>

        <button
          type="button"
          aria-pressed={gateOpen}
          data-qs-demo={phase === 3 ? 'current' : undefined}
          className={`${blk('mcp')} qs-mcp`}
          onClick={() => {
            onInteract()
            setGateManual(!gateOpen)
          }}
        >
          <span className={gateOpen ? 'qs-switch is-on' : 'qs-switch'} aria-hidden="true">
            <i />
          </span>
          {gateOpen ? (
            <Unlock size={12} aria-hidden="true" />
          ) : (
            <Lock size={12} aria-hidden="true" />
          )}
          本机只读 MCP · 教务成绩{gateOpen ? '已授权' : '默认锁定'}
        </button>
      </div>
    </div>
  )
}
