import { useEffect, useState, type CSSProperties, type JSX } from 'react'
import { BookOpen, Database, Languages, Lock, School } from 'lucide-react'

export interface ConnectConstellationSceneProps {
  phase: number
  authenticated: boolean
  onInteract: () => void
}

interface SourceRow {
  id: string
  title: string
  sub: string
  icon: typeof BookOpen
  /** 多平台矩阵卡的微型平台标签条：点亮时随之流动。 */
  tags?: readonly string[]
}

const SOURCES: readonly SourceRow[] = [
  { id: 'chaoxing', title: '学习通', sub: '课程 · 作业 · 通知 · 课表', icon: BookOpen },
  {
    id: 'jwxt',
    title: '学校教务系统',
    sub: '正方 / 强智 / 青果 / 树维 · 6 模块只读',
    icon: School
  },
  {
    id: 'unipus',
    title: '第三方学习平台',
    sub: '支持多平台同时接入',
    icon: Languages,
    tags: ['U校园', '雨课堂', 'Canvas', 'MOOC', '智慧树', '.ics']
  }
]

/** 三条 1.5px 蓝宝石光导弧线：左端锚在源卡，右端汇入本机工作区（viewBox 0 0 96 220）。 */
const ARCS: readonly string[] = [
  'M2 30 C 58 30, 40 110, 94 110',
  'M2 110 H 94',
  'M2 190 C 58 190, 40 110, 94 110'
]

interface Chip {
  label: string
  from: number
  counted: boolean
}

const CHIPS: readonly Chip[] = [
  { label: '门课程', from: 0, counted: true },
  { label: '官方课表 · GPA', from: 1, counted: false },
  { label: '多平台作业 · 课件 · 日历', from: 2, counted: false },
  { label: '零密码留存 · 独立隔离', from: 0, counted: false }
]

const FOCUS: readonly string[] = ['src', 'flow', 'src', 'ws']

/** 芯片点亮时的实时跳动计数（0 → target，620ms）。 */
function useCountUp(target: number, active: boolean): number {
  const [value, setValue] = useState(active ? target : 0)

  useEffect(() => {
    if (!active) {
      setValue(0)
      return
    }
    const start = performance.now()
    let frame = 0
    const tick = (now: number): void => {
      const ratio = Math.min(1, (now - start) / 620)
      setValue(Math.round(target * ratio))
      if (ratio < 1) frame = window.requestAnimationFrame(tick)
    }
    frame = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(frame)
  }, [target, active])

  return value
}

/**
 * 场景 1 · 多平台只读汇聚
 * 左：三张宽敞的瓷白玻璃源卡（点开关可实时启停，未开启时半透明「未连 · 零痕迹」）；
 * 中：三条贝塞尔光导弧线，激活弧线上有 2 颗错峰流动的微光脉冲粒子汇入右侧；
 * 右：本机加密工作区，模块芯片随开关与节拍逐个弹入点亮（课程数实时跳动计数）。
 */
export function ConnectConstellationScene({
  phase,
  authenticated,
  onInteract
}: ConnectConstellationSceneProps): JSX.Element {
  const [manual, setManual] = useState<boolean[] | null>(null)

  useEffect(() => {
    setManual(null)
  }, [phase])

  const auto: boolean[] = [true, phase >= 2, phase >= 2]
  const flags = manual ?? auto
  const focus = FOCUS[phase] ?? 'src'
  const blk = (name: string): string => (name === focus ? 'qs-blk is-focus' : 'qs-blk is-dim')
  const courseCount = useCountUp(14, Boolean(flags[0]) && phase >= 1)
  const flowLive = flags.some(Boolean)

  const toggle = (index: number): void => {
    onInteract()
    setManual(flags.map((on, position) => (position === index ? !on : on)))
  }

  return (
    <div className="qs-mini qs-scene-connect" data-phase={phase}>
      <div className="qs-connect">
        <div className={`${blk('src')} qs-col qs-connect-srcs`}>
          <span className="qs-muted">数据源 · 只读</span>
          {SOURCES.map((source, index) => {
            const on = Boolean(flags[index])
            const Icon = source.icon
            const demoIndex = phase === 0 ? 0 : phase === 2 ? 1 : -1
            return (
              <button
                key={source.id}
                type="button"
                aria-pressed={on}
                data-qs-demo={index === demoIndex ? 'current' : undefined}
                className={on ? 'qs-card qs-src is-on' : 'qs-card qs-src'}
                onClick={() => toggle(index)}
              >
                <span className="qs-src-icon" aria-hidden="true">
                  <Icon size={16} />
                </span>
                <span className="qs-col qs-src-copy">
                  <strong>{source.title}</strong>
                  <em>{source.sub}</em>
                  {source.tags ? (
                    <span className="qs-src-tags">
                      {source.tags.map((tag, tagIndex) => (
                        <span key={tag} style={{ '--qs-i': tagIndex } as CSSProperties}>
                          {tag}
                        </span>
                      ))}
                    </span>
                  ) : null}
                </span>
                <span className="qs-src-state">
                  {on ? (index === 0 && authenticated ? '已连接' : '只读已开') : '未连 · 零痕迹'}
                </span>
                <span className={on ? 'qs-switch is-on' : 'qs-switch'} aria-hidden="true">
                  <i />
                </span>
              </button>
            )
          })}
        </div>

        <div
          className={`${blk('flow')} qs-connect-flow`}
          data-qs-demo={phase === 1 ? 'current' : undefined}
        >
          <svg viewBox="0 0 96 220" preserveAspectRatio="none" fill="none" aria-hidden="true">
            {ARCS.map((d, index) => (
              <path key={d} className={flags[index] ? 'qs-arc is-live' : 'qs-arc'} d={d} />
            ))}
            {ARCS.map((d, index) =>
              flags[index] ? (
                <g key={`p-${d}`} fill="currentColor">
                  <circle r="2.6">
                    <animateMotion dur="2.8s" repeatCount="indefinite" path={d} />
                  </circle>
                  <circle r="2.6">
                    <animateMotion dur="2.8s" begin="-1.4s" repeatCount="indefinite" path={d} />
                  </circle>
                </g>
              ) : null
            )}
          </svg>
          <span className="qs-muted">{flowLive ? '只读同步中' : '等待官方会话'}</span>
        </div>

        <div
          className={`${blk('ws')} qs-card qs-col qs-ws`}
          data-qs-demo={phase === 3 ? 'current' : undefined}
        >
          <div className="qs-row qs-ws-head">
            <span className="qs-src-icon" aria-hidden="true">
              <Database size={15} />
            </span>
            <strong>本机加密工作区</strong>
            <em className="qs-auto">按账号隔离</em>
          </div>
          <div className="qs-row qs-ws-chips">
            {CHIPS.map((chip) => {
              const on = Boolean(flags[chip.from]) && (chip.counted || phase >= 1)
              return (
                <span key={chip.label} className={on ? 'qs-chip is-on' : 'qs-chip'}>
                  {chip.counted ? (
                    <>
                      <b>{courseCount}</b> {chip.label}
                    </>
                  ) : (
                    chip.label
                  )}
                </span>
              )
            })}
            <span className="qs-chip is-on">
              <Lock size={11} aria-hidden="true" />
              密钥不出本机
            </span>
          </div>
          <span className="qs-muted">只读取官方页面数据 · 密码零留存</span>
        </div>
      </div>
    </div>
  )
}
