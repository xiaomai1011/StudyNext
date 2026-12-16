import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type PointerEvent
} from 'react'
import {
  BookOpen,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  LayoutDashboard,
  LogIn,
  Moon,
  Pause,
  Play,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun
} from 'lucide-react'
import type { NavigateTarget, ThemeMode } from '@shared/types'
import {
  QUICK_START_STEPS,
  getNextQuickStartStepId,
  getPrevQuickStartStepId,
  getQuickStartStep,
  type QuickStartContextState,
  type QuickStartStepId
} from '@shared/quick-start'
import { Badge, Button, type ButtonVariant } from '../ui/primitives'
import { requestSettingsSectionFocus } from '../pages/settings/helpers'
import { BrandMark } from './BrandMark'
import { AtmosphereLabScene } from './quick-start/AtmosphereLabScene'
import { ConnectConstellationScene } from './quick-start/ConnectConstellationScene'
import { CourseStudioScene } from './quick-start/CourseStudioScene'
import { HomeworkShieldScene } from './quick-start/HomeworkShieldScene'
import { LivingTodayScene } from './quick-start/LivingTodayScene'

export interface QuickStartGuideProps {
  mode: 'embedded' | 'modal'
  context: QuickStartContextState
  theme?: ThemeMode
  initialStepId?: QuickStartStepId
  onConnectChaoxing?: () => void
  onCreateTask?: () => void
  onNavigate?: (target: NavigateTarget) => void
  onOpenCommandPalette?: () => void
  onToggleTheme?: () => void
  onClose?: () => void
}

const BEAT_DURATION_MS = 2600

const TAB_KEYS: Record<string, number> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1
}

const SCENE_BEATS: Record<QuickStartStepId, readonly [string, string, string, string]> = {
  connect: ['官方登录', '只读同步', '多平台汇入', '本机隔离'],
  today: ['下一节课', '课表与截止', '双栏通知', '转任务'],
  courses: ['全宽画廊', '折叠侧栏', '双栏笔记', '学情学分'],
  homework: ['焦点作业', '成绩遮罩', '离屏提醒', '人工确认'],
  shortcuts: ['Ctrl+K', '自由缩放', '午夜主题', '只读 MCP']
}

/** 顶部胶囊只留 2 字步进名；完整标题与摘要收进 title。 */
const NAV_LABEL: Record<QuickStartStepId, string> = {
  connect: '连接',
  today: '今天',
  courses: '课程',
  homework: '作业',
  shortcuts: '快捷'
}

/** 微缩窗口顶栏的真实主导航：点击即跳到对应导览步骤。 */
const WINDOW_NAV: readonly { id: string; label: string; step: QuickStartStepId }[] = [
  { id: 'dashboard', label: '今天', step: 'today' },
  { id: 'courses', label: '课程', step: 'courses' },
  { id: 'tasks', label: '作业', step: 'homework' }
]

const HOST_NAV: Record<QuickStartStepId, string> = {
  connect: 'dashboard',
  today: 'dashboard',
  courses: 'courses',
  homework: 'tasks',
  shortcuts: 'dashboard'
}

/** 冷启动多平台直达条：两个胶囊按钮一键跳到设置页对应区块。 */
type SettingsSectionFocus = 'settings-portal' | 'settings-jwxt' | 'settings-unipus'
const EMBED_PLATFORMS: readonly { label: string; sub: string; section: SettingsSectionFocus }[] = [
  { label: '学校教务系统', sub: '正方 · 强智 · 青果 · 树维', section: 'settings-jwxt' },
  {
    label: '第三方平台统一接入',
    sub: 'U校园 · 雨课堂 · Canvas · MOOC · 智慧树 · .ics',
    section: 'settings-unipus'
  }
]

/**
 * Package Q5 · 无框悬浮交互产品剧场（Frameless Floating Interactive Product Cinema）
 *
 * 三层悬浮构图：顶部极轻玻璃导航胶囊（role="tablist"）→ 中央超大微缩 StudyNext 实景剧场
 * （`.qs-win`）→ 底部一行毛玻璃控制坞。没有任何白框与说明文字：文案语义全部收进
 * `.qs-sr-only`（屏幕阅读器可读、E2E 文本锚点 100% 命中，屏幕上零冗字）。
 * 自动播放时一枚半透明演示光标（`.qs-demo-cursor`）沿 `[data-qs-demo="current"]`
 * 丝滑移动并触发点击涟漪；用户一旦亲手点击或开启「减少动态效果」即优雅淡出。
 * 样式全部落在 `@layer redesigned` 的 `quick-start-v2.css`。
 */
export function QuickStartGuide({
  mode,
  context,
  theme = 'light',
  initialStepId = 'connect',
  onConnectChaoxing,
  onCreateTask,
  onNavigate,
  onOpenCommandPalette,
  onToggleTheme,
  onClose
}: QuickStartGuideProps): JSX.Element {
  const [activeStepId, setActiveStepId] = useState<QuickStartStepId>(initialStepId)
  const [phase, setPhase] = useState(0)
  const [beatEpoch, setBeatEpoch] = useState(0)
  const [paused, setPaused] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
  const stageRef = useRef<HTMLDivElement | null>(null)
  const cursorRef = useRef<HTMLDivElement | null>(null)

  // 自动节拍器：点击节拍胶囊会重置计时（beatEpoch），保证手动选中的拍稳定停留一拍。
  useEffect(() => {
    if (paused) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setPhase((current) => (current + 1) % 4)
    }, BEAT_DURATION_MS)
    return () => window.clearInterval(timer)
  }, [paused, activeStepId, beatEpoch])

  const handleInteract = (): void => {
    setPaused(true)
  }

  const activeStep = useMemo(() => getQuickStartStep(activeStepId), [activeStepId])
  const activeIndex = QUICK_START_STEPS.findIndex((step) => step.id === activeStep.id)
  const prevStepId = getPrevQuickStartStepId(activeStepId)
  const nextStepId = getNextQuickStartStepId(activeStepId)
  const host = HOST_NAV[activeStep.id]

  const selectStep = (stepId: QuickStartStepId): void => {
    setActiveStepId(stepId)
    setPhase(0)
    setBeatEpoch((value) => value + 1)
  }

  // 演示光标：只写内联 transform（零 React 重渲染），跟随当前拍正在演示的控件。
  const placeCursor = useCallback((): void => {
    const stage = stageRef.current
    const cursor = cursorRef.current
    if (!stage || !cursor) return
    const body = stage.querySelector<HTMLElement>('.qs-win-body')
    const target = body?.querySelector<HTMLElement>('[data-qs-demo="current"]')
    if (!body || !target) {
      cursor.classList.remove('is-live')
      return
    }
    const box = body.getBoundingClientRect()
    const rect = target.getBoundingClientRect()
    const x = Math.round(rect.left - box.left + rect.width / 2)
    const y = Math.round(rect.top - box.top + rect.height / 2)
    cursor.style.transform = `translate3d(${x}px, ${y}px, 0)`
    cursor.classList.add('is-live')
  }, [])

  useEffect(() => {
    const cursor = cursorRef.current
    if (paused) {
      cursor?.classList.remove('is-live')
      return
    }
    const frame = window.requestAnimationFrame(placeCursor)
    window.addEventListener('resize', placeCursor)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', placeCursor)
    }
  }, [activeStepId, phase, paused, placeCursor])

  // 极轻的指针折光：只写内联 CSS 变量，不触发 React 重渲染。
  const trackPointer = (event: PointerEvent<HTMLDivElement>): void => {
    const node = event.currentTarget
    const rect = node.getBoundingClientRect()
    const x = Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100))
    const y = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100))
    node.style.setProperty('--qs-mx', `${x.toFixed(1)}%`)
    node.style.setProperty('--qs-my', `${y.toFixed(1)}%`)
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    const total = QUICK_START_STEPS.length
    const delta = TAB_KEYS[event.key]
    if (delta === undefined && event.key !== 'Home' && event.key !== 'End') return
    const nextIndex =
      delta === undefined ? (event.key === 'Home' ? 0 : total - 1) : (index + delta + total) % total
    const targetStep = QUICK_START_STEPS[nextIndex]
    if (!targetStep) return
    event.preventDefault()
    selectStep(targetStep.id)
    event.currentTarget.parentElement
      ?.querySelector<HTMLButtonElement>(`[data-qs-step="${targetStep.id}"]`)
      ?.focus()
  }

  const cta = (
    label: string,
    icon: JSX.Element,
    onClick: () => void,
    variant: ButtonVariant = 'secondary'
  ): JSX.Element => (
    <Button variant={variant} size="sm" onClick={onClick}>
      {icon}
      {label}
    </Button>
  )

  const go = (target: NavigateTarget): void => {
    onNavigate?.(target)
    if (mode === 'modal') onClose?.()
  }

  /** 预约设置页区块聚焦后跳转，一次点击直达对应平台配置。 */
  const openSettingsSection = (sectionId: SettingsSectionFocus): void => {
    requestSettingsSectionFocus(sectionId)
    go('settings')
  }

  const openPortalSettings = (): void => openSettingsSection('settings-portal')
  const renderStepAction = (): JSX.Element | null => {
    const isModal = mode === 'modal'
    if (activeStep.id === 'connect') {
      if (isModal && onConnectChaoxing) {
        return (
          <>
            {cta(
              context.authenticated ? '管理学习通账号' : '立即登录学习通',
              <LogIn size={13} />,
              () => {
                onClose?.()
                onConnectChaoxing()
              },
              'primary'
            )}
            {onNavigate ? cta('多平台设置', <SettingsIcon size={13} />, openPortalSettings) : null}
          </>
        )
      }
      return onNavigate
        ? cta('账号与同步设置', <SettingsIcon size={13} />, openPortalSettings, 'ghost')
        : null
    }
    if (activeStep.id === 'today') {
      if (isModal && onNavigate) {
        return cta('打开「今天」工作台', <LayoutDashboard size={13} />, () => go('dashboard'))
      }
      return onCreateTask ? cta('新建一条本地任务', <Plus size={13} />, onCreateTask) : null
    }
    if (activeStep.id === 'courses') {
      return onNavigate ? cta('打开课程空间', <BookOpen size={13} />, () => go('courses')) : null
    }
    if (activeStep.id === 'homework') {
      return onNavigate
        ? cta('前往作业与成绩', <CalendarClock size={13} />, () => go('tasks'))
        : null
    }
    return onOpenCommandPalette
      ? cta('试试 Ctrl+K 搜索', <Search size={13} />, () => {
          if (isModal) onClose?.()
          onOpenCommandPalette()
        })
      : null
  }

  const renderScene = (): JSX.Element => {
    switch (activeStep.id) {
      case 'connect':
        return (
          <ConnectConstellationScene
            phase={phase}
            authenticated={context.authenticated}
            onInteract={handleInteract}
          />
        )
      case 'today':
        return <LivingTodayScene phase={phase} onInteract={handleInteract} />
      case 'courses':
        return <CourseStudioScene phase={phase} onInteract={handleInteract} />
      case 'homework':
        return <HomeworkShieldScene phase={phase} onInteract={handleInteract} />
      default:
        return <AtmosphereLabScene phase={phase} onInteract={handleInteract} />
    }
  }

  return (
    <section
      className={
        mode === 'embedded'
          ? 'today-onboarding-card qs-root qs-root--embedded'
          : 'qs-root qs-root--modal qs-modal-body'
      }
      aria-label={mode === 'embedded' ? '快速开始与登录学习通引导' : 'StudyNext 快速开始指南'}
    >
      {mode === 'embedded' ? (
        <header className="qs-embed-bar">
          <div className="qs-row">
            <BrandMark size={16} />
            <h1 className="qs-embed-title">快速开始 · StudyNext</h1>
            <Badge tone="warning">需要登录学习通</Badge>
          </div>
          <div className="qs-row">
            {onConnectChaoxing ? (
              <Button variant="primary" size="sm" onClick={onConnectChaoxing}>
                <LogIn size={13} /> 登录学习通
              </Button>
            ) : null}
            {onCreateTask ? (
              <Button variant="secondary" size="sm" onClick={onCreateTask}>
                <Plus size={13} /> 先建本地任务
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}

      {mode === 'embedded' && onNavigate ? (
        <div className="qs-embed-platforms" aria-label="快捷接入其他学习平台">
          <span className="qs-muted">还支持多平台同时接入</span>
          <span className="qs-row">
            {EMBED_PLATFORMS.map((item) => (
              <button
                key={item.section}
                type="button"
                className="qs-embed-plat-btn"
                onClick={() => openSettingsSection(item.section)}
              >
                {item.label}
                <em className="qs-muted">{item.sub}</em>
              </button>
            ))}
          </span>
        </div>
      ) : null}

      <nav
        className="qs-tabs"
        role="tablist"
        aria-label="快速开始步骤"
        style={{ '--qs-tab': activeIndex } as CSSProperties}
      >
        <i className="qs-tabs-glider" aria-hidden="true" />
        {QUICK_START_STEPS.map((step, index) => {
          const isActive = step.id === activeStep.id
          return (
            <button
              key={step.id}
              id={`qs-tab-${mode}-${step.id}`}
              type="button"
              role="tab"
              data-qs-step={step.id}
              aria-selected={isActive}
              aria-controls={`qs-panel-${mode}-${step.id}`}
              tabIndex={isActive ? 0 : -1}
              title={`${step.order}. ${step.title} · ${step.railSummary}`}
              className={isActive ? 'qs-tab is-active' : 'qs-tab'}
              onClick={() => selectStep(step.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
            >
              <span className="qs-tab-n" aria-hidden="true">
                {step.order}
              </span>
              <span>{NAV_LABEL[step.id]}</span>
            </button>
          )
        })}
      </nav>

      <div
        id={`qs-panel-${mode}-${activeStep.id}`}
        role="tabpanel"
        aria-labelledby={`qs-tab-${mode}-${activeStep.id}`}
        className="qs-panel"
      >
        {/* 视觉上零冗字：文案语义只留给屏幕阅读器与 E2E 文本锚点。 */}
        <div className="qs-sr-only">
          <h3>{activeStep.headline}</h3>
          <ul>
            {activeStep.highlights.map((item) => (
              <li key={item.title}>{item.title}</li>
            ))}
          </ul>
        </div>

        <div
          ref={stageRef}
          className={paused ? 'qs-stage is-paused' : 'qs-stage'}
          onPointerMove={trackPointer}
          onPointerLeave={trackPointer}
        >
          <i className="qs-halo" aria-hidden="true" />

          <div className="qs-win">
            <div className="qs-win-bar">
              <span className="qs-row qs-win-brand">
                <BrandMark size={15} />
                StudyNext
              </span>
              <div className="qs-seg">
                {WINDOW_NAV.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={host === item.id ? 'is-on' : undefined}
                    aria-current={host === item.id ? 'page' : undefined}
                    onClick={() => selectStep(item.step)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <div className="qs-row qs-win-tools qs-auto">
                <button
                  type="button"
                  className="qs-win-search"
                  onClick={onOpenCommandPalette}
                  disabled={!onOpenCommandPalette}
                >
                  <Search size={11} aria-hidden="true" />
                  搜索
                  <kbd>Ctrl K</kbd>
                </button>
                <button
                  type="button"
                  className="qs-win-search"
                  aria-label="切换浅深色主题"
                  onClick={onToggleTheme}
                  disabled={!onToggleTheme}
                >
                  {theme === 'dark' ? <Sun size={12} /> : <Moon size={12} />}
                </button>
              </div>
            </div>

            <div className="qs-win-body" key={activeStep.id}>
              {renderScene()}
              <div className="qs-demo-cursor" ref={cursorRef} aria-hidden="true">
                <i className="qs-demo-ring" />
                <i className="qs-demo-pin" />
              </div>
            </div>
          </div>

          <footer className="qs-dock">
            <div className="qs-dock-side">{renderStepAction()}</div>

            <div className="qs-dock-beats" aria-label="动画演示进度控制">
              {SCENE_BEATS[activeStep.id].map((label, idx) => {
                const isCurrent = idx === phase
                return (
                  <button
                    key={label}
                    type="button"
                    className={isCurrent ? 'qs-beat-pill is-current' : 'qs-beat-pill'}
                    onClick={() => {
                      setPhase(idx)
                      setBeatEpoch((value) => value + 1)
                    }}
                  >
                    <span>{label}</span>
                    <span className="qs-beat-bar" aria-hidden="true">
                      <i
                        key={`${activeStep.id}-${idx}-${isCurrent ? 'on' : 'off'}`}
                        style={{ animationDuration: `${BEAT_DURATION_MS}ms` }}
                      />
                    </span>
                  </button>
                )
              })}
              <button
                type="button"
                className="qs-reel-toggle"
                onClick={() => setPaused((value) => !value)}
                aria-label={paused ? '播放动画演示' : '暂停动画演示'}
              >
                {paused ? <Play size={12} /> : <Pause size={12} />}
              </button>
            </div>

            <div className="qs-dock-side qs-dock-nav">
              <Button
                variant="ghost"
                size="sm"
                disabled={!prevStepId}
                onClick={() => {
                  if (prevStepId) selectStep(prevStepId)
                }}
              >
                <ChevronLeft size={14} /> 上一步
              </Button>
              <span className="qs-muted">
                {activeStep.order} / {QUICK_START_STEPS.length}
              </span>
              {nextStepId ? (
                <Button variant="primary" size="sm" onClick={() => selectStep(nextStepId)}>
                  下一步 <ChevronRight size={14} />
                </Button>
              ) : mode === 'modal' && onClose ? (
                <Button variant="primary" size="sm" onClick={onClose}>
                  开始使用
                </Button>
              ) : onConnectChaoxing ? (
                <Button variant="primary" size="sm" onClick={onConnectChaoxing}>
                  去登录学习通 <ChevronRight size={14} />
                </Button>
              ) : null}
            </div>
          </footer>
        </div>
      </div>
    </section>
  )
}
