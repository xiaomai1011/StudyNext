import { useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import { CalendarClock, Check, Clock3, MapPin, Plus } from 'lucide-react'
import { OpalHeroArtwork } from '../../pages/dashboard/OpalHeroArtwork'

export interface LivingTodaySceneProps {
  phase: number
  onInteract: () => void
}

type DayKey = 'tue' | 'fri'
type NoticeKey = 'exam' | 'homework'

interface Slot {
  time: string
  name: string
  room: string
  tone: string
}

const SCHEDULE: Record<DayKey, readonly Slot[]> = {
  tue: [
    { time: '08:20', name: '高等数学Ⅰ', room: '理学楼 205', tone: '#4278f2' },
    { time: '10:10', name: '数据结构与算法', room: '信息楼 312', tone: '#7d7cf0' },
    { time: '14:00', name: '程序设计基础', room: '机房 A203', tone: '#e9a15c' }
  ],
  fri: [
    { time: '10:10', name: '专业导论', room: '人文楼 108', tone: '#e9a15c' },
    { time: '16:00', name: '大学英语（U校园）', room: '外语楼 401', tone: '#7d7cf0' }
  ]
}

const FACTS: Record<NoticeKey, readonly { label: string; value: string }[]> = {
  exam: [
    { label: '课程', value: '数据结构与算法' },
    { label: '时间', value: '12月21日 09:00' },
    { label: '考场', value: '理学楼 B204' },
    { label: '座位', value: '37 号' }
  ],
  homework: [
    { label: '课程', value: '思想品德与法治' },
    { label: '标题', value: '德法作业4' },
    { label: '截止', value: '12月17日 23:59' },
    { label: '提交', value: '官方页人工确认' }
  ]
}

const NOTICES: readonly { key: NoticeKey; title: string; sub: string }[] = [
  { key: 'exam', title: '考试通知', sub: '教务 · 考场座位' },
  { key: 'homework', title: '作业通知', sub: '学习通 · 截止提醒' }
]

const DAYS: readonly { key: DayKey; label: string }[] = [
  { key: 'tue', label: '二 15' },
  { key: 'fri', label: '五 18' }
]

const FOCUS: readonly string[] = ['hero', 'sched', 'notice', 'notice']

const NO_CONVERSION: Record<NoticeKey, boolean> = { exam: false, homework: false }

/**
 * 场景 2 · 微缩「今天」
 * 顶部：宽幅 Morning Opal 焦点 Hero（折翼微幅呼吸飘动）；左下：纯净排课时间轴
 * （切日期触发错峰弹簧入场）+ 独立暖色「00:00 午夜提醒」卡（数量变更弹性脉冲）；
 * 右下：双栏精读通知中心，phase 3 自动演示「转为任务 → 已转入」，伴随一颗蓝宝石
 * 微光胶囊从按钮飞向左侧「待交」计数并同步 +1。
 */
export function LivingTodayScene({ phase, onInteract }: LivingTodaySceneProps): JSX.Element {
  const [seenPhase, setSeenPhase] = useState(phase)
  const [dayManual, setDayManual] = useState<DayKey | null>(null)
  const [noticeManual, setNoticeManual] = useState<NoticeKey | null>(null)
  const [touched, setTouched] = useState(false)
  const [converted, setConverted] = useState<Record<NoticeKey, boolean>>(NO_CONVERSION)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const flyRef = useRef<HTMLSpanElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const dueRef = useRef<HTMLSpanElement | null>(null)

  // 节拍推进时把控制权交还自动导览（渲染期同步调整，避免一帧滞后）。
  if (seenPhase !== phase) {
    setSeenPhase(phase)
    setDayManual(null)
    setNoticeManual(null)
    setTouched(false)
    setConverted(NO_CONVERSION)
  }

  // phase 3：稍等一拍再自动点「转为任务」，让点击动作本身被看见。
  useEffect(() => {
    if (phase !== 3 || touched) return
    const timer = window.setTimeout(() => setConverted({ exam: false, homework: true }), 820)
    return () => window.clearTimeout(timer)
  }, [phase, touched])

  const day: DayKey = dayManual ?? (phase === 0 ? 'fri' : 'tue')
  const notice: NoticeKey = noticeManual ?? (phase >= 3 ? 'homework' : 'exam')
  const focus = FOCUS[phase] ?? 'hero'
  const blk = (name: string): string => (name === focus ? 'qs-blk is-focus' : 'qs-blk is-dim')
  const pending = (day === 'fri' ? 2 : 0) + Number(converted.exam) + Number(converted.homework)
  const current = NOTICES.find((item) => item.key === notice)
  const convertedNow = converted[notice]

  // 飞跃反馈：把按钮中心与「待交」计数中心的位移写进 CSS 变量（零重渲染）。
  useEffect(() => {
    const root = rootRef.current
    const fly = flyRef.current
    const from = btnRef.current
    const to = dueRef.current
    if (!root || !fly || !from || !to) return
    const base = root.getBoundingClientRect()
    const a = from.getBoundingClientRect()
    const b = to.getBoundingClientRect()
    const ax = a.left + a.width / 2 - base.left
    const ay = a.top + a.height / 2 - base.top
    fly.style.left = `${Math.round(ax)}px`
    fly.style.top = `${Math.round(ay)}px`
    fly.style.setProperty('--qs-fly-x', `${Math.round(b.left + b.width / 2 - base.left - ax)}px`)
    fly.style.setProperty('--qs-fly-y', `${Math.round(b.top + b.height / 2 - base.top - ay)}px`)
  }, [convertedNow, notice, day])

  const touch = (): void => {
    setTouched(true)
    onInteract()
  }

  const toggleConvert = (): void => {
    touch()
    setConverted((state) => ({ ...state, [notice]: !state[notice] }))
  }

  return (
    <div ref={rootRef} className="qs-mini qs-scene-today" data-phase={phase}>
      {convertedNow ? (
        <span key={`fly-${notice}`} className="qs-fly" ref={flyRef} aria-hidden />
      ) : null}

      <section
        className={`${blk('hero')} qs-card qs-today-hero`}
        data-qs-demo={phase === 0 ? 'current' : undefined}
      >
        <div className="qs-col qs-hero-copy">
          <span className="qs-chip is-on">
            <Clock3 size={11} aria-hidden="true" />
            下一节课
          </span>
          <h4 className="qs-headline">高等数学Ⅰ</h4>
          <div className="qs-row qs-hero-meta">
            <span className="qs-inline">
              <CalendarClock size={11} aria-hidden="true" />
              08:20–10:00
            </span>
            <span className="qs-inline">
              <MapPin size={11} aria-hidden="true" />
              理学楼 205
            </span>
          </div>
        </div>
        <OpalHeroArtwork />
      </section>

      <div className="qs-today-grid">
        <section className={`${blk('sched')} qs-card qs-col qs-pane`}>
          <div className="qs-row">
            <div className="qs-seg">
              {DAYS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={day === item.key}
                  data-qs-demo={phase === 1 && item.key === 'fri' ? 'current' : undefined}
                  className={day === item.key ? 'is-on' : undefined}
                  onClick={() => {
                    touch()
                    setDayManual(item.key)
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="qs-muted qs-auto">纯净排课</span>
          </div>

          <div className="qs-col qs-timeline" key={day}>
            {SCHEDULE[day].map((slot, index) => (
              <div
                key={slot.name}
                className="qs-class"
                style={{ '--tone': slot.tone, '--qs-i': index } as CSSProperties}
              >
                <time>{slot.time}</time>
                <i className="qs-dot" aria-hidden="true" />
                <span className="qs-card qs-slot-card">
                  <strong>{slot.name}</strong>
                  <em>{slot.room}</em>
                </span>
              </div>
            ))}
          </div>

          <div className="qs-due">
            <span className="qs-due-title qs-inline">
              <Clock3 size={12} aria-hidden="true" />
              00:00 午夜提醒 · 12月17日晚截止
            </span>
            <span className="qs-due-count qs-auto" key={pending} ref={dueRef}>
              待交 {pending}
            </span>
          </div>
        </section>

        <section className={`${blk('notice')} qs-card qs-col qs-pane`}>
          <div className="qs-row">
            <strong>通知中心</strong>
            <span className="qs-muted qs-auto">左列表 · 右精读</span>
          </div>

          <div className="qs-notice">
            <div className="qs-col qs-notice-list">
              {NOTICES.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={notice === item.key}
                  data-qs-demo={phase === 2 && item.key === 'homework' ? 'current' : undefined}
                  className={notice === item.key ? 'qs-note is-on' : 'qs-note'}
                  onClick={() => {
                    touch()
                    setNoticeManual(item.key)
                  }}
                >
                  <i className="qs-dot" aria-hidden="true" />
                  <span className="qs-col">
                    <strong>{item.title}</strong>
                    <em>{item.sub}</em>
                  </span>
                </button>
              ))}
            </div>

            <div className="qs-col qs-reader" key={notice}>
              <div className="qs-row">
                <strong>{current?.title}</strong>
                <button
                  ref={btnRef}
                  type="button"
                  data-qs-demo={phase === 3 ? 'current' : undefined}
                  className={convertedNow ? 'qs-btn qs-auto is-ok' : 'qs-btn qs-auto'}
                  onClick={toggleConvert}
                >
                  {convertedNow ? (
                    <>
                      <Check size={11} aria-hidden="true" />
                      已转入
                    </>
                  ) : (
                    <>
                      <Plus size={11} aria-hidden="true" />
                      转为任务
                    </>
                  )}
                </button>
              </div>
              <div className="qs-facts">
                {FACTS[notice].map((fact) => (
                  <div key={fact.label} className="qs-col">
                    <span className="qs-muted">{fact.label}</span>
                    <b>{fact.value}</b>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
