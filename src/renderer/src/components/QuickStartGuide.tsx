import { useEffect, useMemo, useState, type JSX, type KeyboardEvent } from 'react'
import {
  Atom,
  BarChart3,
  BellRing,
  BookOpen,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  LayoutDashboard,
  Lock,
  LogIn,
  MapPin,
  Moon,
  NotebookPen,
  Paperclip,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  Sun,
  UploadCloud,
  ZoomIn
} from 'lucide-react'
import type { NavigateTarget, ThemeMode } from '@shared/types'
import {
  QUICK_START_STEPS,
  getNextQuickStartStepId,
  getPrevQuickStartStepId,
  getQuickStartStep,
  resolveQuickStartProgress,
  type QuickStartContextState,
  type QuickStartStepId
} from '@shared/quick-start'
import { Button } from '../ui/primitives'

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

const BEAT_DURATION_MS = 2150

const SCENE_BEATS: Record<QuickStartStepId, readonly [string, string, string, string]> = {
  connect: ['官方登录', '流式同步', '分批落库', '本机加密'],
  today: ['紧迫 DDL', '课表与导出', '课堂活动监测', '一屏总览'],
  courses: ['切课定位', 'PDF 在线预览', '勾选学习笔记', 'PC 学情统计'],
  homework: ['起草与附件', '一键暂存官方页', '离屏系统提醒', '人工核对提交'],
  shortcuts: ['Ctrl+K 检索', '125% 自由缩放', '深色模式切换', '高效直达']
}

function DemoCursor({
  x,
  y,
  clicking = false,
  hidden = false
}: {
  x: string
  y: string
  clicking?: boolean
  hidden?: boolean
}): JSX.Element {
  return (
    <div
      className={hidden ? 'qs-cursor is-hidden' : clicking ? 'qs-cursor is-clicking' : 'qs-cursor'}
      style={{ left: x, top: y }}
      aria-hidden="true"
    >
      <span className="qs-cursor-ripple" />
      <svg width="18" height="22" viewBox="0 0 18 22" fill="none">
        <path
          d="M2.2 1.8L15.4 12.1L9.4 13.1L12.1 19.2L9.3 20.4L6.6 14.3L2.2 17.8V1.8Z"
          fill="#0f172a"
          stroke="#ffffff"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  )
}

function AnimatedConnectFilm({
  phase,
  authenticated
}: {
  phase: number
  authenticated: boolean
}): JSX.Element {
  const loggedIn = authenticated || phase >= 1
  const streaming = phase >= 1
  const populated = phase >= 2
  const secured = phase >= 3

  const cursorPos =
    phase === 0
      ? { x: '22%', y: '72%', clicking: true }
      : phase === 1
        ? { x: '50%', y: '48%', clicking: false }
        : phase === 2
          ? { x: '84%', y: '51%', clicking: false }
          : { x: '87%', y: '25%', clicking: false }

  return (
    <div className="qs-scene qs-scene-connect" data-phase={phase} aria-hidden="true">
      <div className="qs-connect-grid">
        <div
          className={
            loggedIn ? 'qs-artifact qs-portal-card is-verified' : 'qs-artifact qs-portal-card'
          }
        >
          <div className="qs-win-bar">
            <span className="qs-win-dots">
              <i />
              <i />
              <i />
            </span>
            <span className="qs-url-pill">
              <Lock size={10} /> i.chaoxing.com
            </span>
          </div>
          <div className="qs-portal-body">
            <div className={loggedIn ? 'qs-portal-avatar is-done' : 'qs-portal-avatar'}>
              {loggedIn ? <Check size={16} /> : <LogIn size={16} />}
            </div>
            <div className="qs-portal-copy">
              <strong>{loggedIn ? '官方会话已验证' : '官方学习通本人登录'}</strong>
              <span>{loggedIn ? '仅本机隔离会话 · 只读授权' : '支持扫码 / 账密 · 不经第三方'}</span>
            </div>
          </div>
          <div
            className={phase === 0 ? 'qs-portal-action is-pressing' : 'qs-portal-action is-done'}
          >
            {loggedIn ? (
              <>
                <CheckCircle2 size={12} /> 会话就绪
              </>
            ) : (
              <>
                <LogIn size={12} /> 确认登录学习通
              </>
            )}
          </div>
        </div>

        <div className={streaming ? 'qs-sync-conduit is-active' : 'qs-sync-conduit'}>
          <svg className="qs-conduit-svg" viewBox="0 0 116 44" fill="none">
            <path d="M4 22 H112" className="qs-conduit-base" />
            <path d="M4 22 H112" className="qs-conduit-flow" />
          </svg>
          <div
            className={
              secured
                ? 'qs-bridge-pill is-ready'
                : streaming
                  ? 'qs-bridge-pill is-flowing'
                  : 'qs-bridge-pill'
            }
          >
            <RefreshCw size={11} className={streaming && !secured ? 'qs-spin-slow' : undefined} />
            <span>
              {secured ? '同步完成 · 9s' : streaming ? '流式同步 · 并发 4' : '等待会话建立'}
            </span>
          </div>
        </div>

        <div
          className={
            secured ? 'qs-artifact qs-workspace-card is-secured' : 'qs-artifact qs-workspace-card'
          }
        >
          <div className="qs-ws-head">
            <span className="qs-ws-mark">
              <Atom size={12} />
            </span>
            <strong>本机独立工作区</strong>
            <span className={secured ? 'qs-ws-shield is-shimmer' : 'qs-ws-shield'}>
              <ShieldCheck size={12} /> UID 隔离
            </span>
          </div>
          <div className="qs-ws-metrics">
            {[
              { icon: BookOpen, label: '课程章节', value: '14 门', delay: 0 },
              { icon: Calendar, label: '全周课表', value: '22 周', delay: 1 },
              { icon: FolderOpen, label: '多级课件', value: '230 份', delay: 2 },
              { icon: BellRing, label: '作业 DDL', value: '20 项', delay: 3 }
            ].map((item) => {
              const Icon = item.icon
              return (
                <div
                  key={item.label}
                  className={populated ? 'qs-ws-chip is-loaded' : 'qs-ws-chip'}
                  style={{ transitionDelay: populated ? `${item.delay * 85}ms` : '0ms' }}
                >
                  <Icon size={12} />
                  <span>{item.label}</span>
                  <em>{populated ? item.value : '…'}</em>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <DemoCursor x={cursorPos.x} y={cursorPos.y} clicking={cursorPos.clicking} />
    </div>
  )
}

function AnimatedTodayFilm({ phase }: { phase: number }): JSX.Element {
  const showClassTip = phase === 1
  const showIcsToast = phase === 1
  const showLiveActivity = phase >= 2
  const urgentPulse = phase === 0

  const cursorPos =
    phase === 0
      ? { x: '44%', y: '41%', clicking: false }
      : phase === 1
        ? { x: '17%', y: '76%', clicking: true }
        : phase === 2
          ? { x: '84%', y: '72%', clicking: true }
          : { x: '62%', y: '22%', clicking: false }

  return (
    <div className="qs-scene qs-scene-today" data-phase={phase} aria-hidden="true">
      <div className="qs-artifact qs-mini-window">
        <div className="qs-mini-chrome">
          <div className="qs-mini-brand">
            <span className="qs-ws-mark is-sm">
              <Atom size={10} />
            </span>
            <span>StudyNext</span>
          </div>
          <div className="qs-mini-nav">
            <span className="is-active">今天</span>
            <span>课程</span>
            <span>作业</span>
          </div>
          <span className="qs-mini-kbd">
            <Search size={10} /> Ctrl K
          </span>
        </div>

        <div className="qs-mini-today-body">
          <div className="qs-mini-today-left">
            <div className={urgentPulse ? 'qs-mini-urgent is-spotlight' : 'qs-mini-urgent'}>
              <div className="qs-mini-row-head">
                <strong>待交作业</strong>
                <span className="qs-pill-danger">剩余 6 小时</span>
              </div>
              <div className="qs-mini-task-item">
                <i className="qs-ring-dot" />
                <span>数据结构 · 实验三最短路径</span>
                <span className="qs-mini-cta">去作答</span>
              </div>
            </div>

            <div className="qs-mini-timetable">
              <div className="qs-mini-row-head">
                <strong>本周课表</strong>
                <span className={showIcsToast ? 'qs-ics-chip is-active' : 'qs-ics-chip'}>
                  <Download size={9} /> {showIcsToast ? '已导出 .ics' : '.ics 导出'}
                </span>
              </div>
              <div className="qs-mini-slots">
                <div className={showClassTip ? 'qs-slot is-blue is-lifted' : 'qs-slot is-blue'}>
                  <strong>高等数学</strong>
                  <span>周一 08:20</span>
                  {showClassTip ? (
                    <div className="qs-slot-popover">
                      <MapPin size={9} /> 理学楼 205 · 剩 15 分
                    </div>
                  ) : null}
                </div>
                <div className="qs-slot is-teal">
                  <strong>程序设计基础</strong>
                  <span>周三 14:00</span>
                </div>
                <div className="qs-slot is-amber">
                  <strong>专业导论</strong>
                  <span>周五 16:00</span>
                </div>
              </div>
            </div>
          </div>

          <div className="qs-mini-today-right">
            <div className="qs-mini-notices">
              <div className="qs-mini-row-head">
                <strong>最近通知</strong>
                <span className="qs-mini-sub">5 条</span>
              </div>
              <div className="qs-mini-notice-item">
                <i className="qs-blue-dot" />
                <span>实验三提交规范更新</span>
              </div>
              <div className="qs-mini-notice-item">
                <i className="qs-muted-dot" />
                <span>期中考试考场安排</span>
              </div>
            </div>

            <div
              className={
                showLiveActivity ? 'qs-mini-activity-float is-alerting' : 'qs-mini-activity-float'
              }
            >
              <span className="qs-radar-wrap">
                <span className="qs-radar-ping" />
                <span className="qs-live-dot" />
              </span>
              <div>
                <strong>
                  {showLiveActivity ? '程序设计 · 签到进行中' : '课堂活动 · 只读监测'}
                </strong>
                <span>{showLiveActivity ? '仅监测提醒 · 绝不代签' : '实时监测各科签到动态'}</span>
              </div>
              <Radio size={13} className="qs-activity-glyph" />
            </div>
          </div>
        </div>
      </div>

      <DemoCursor x={cursorPos.x} y={cursorPos.y} clicking={cursorPos.clicking} />
    </div>
  )
}

function AnimatedCoursesFilm({ phase }: { phase: number }): JSX.Element {
  const activeCourseIndex = phase === 0 ? 1 : 0
  const showPdfSheet = phase === 1
  const todoChecked = phase >= 2
  const scoreSwept = phase >= 3

  const cursorPos =
    phase === 0
      ? { x: '12%', y: '25%', clicking: true }
      : phase === 1
        ? { x: '51%', y: '53%', clicking: true }
        : phase === 2
          ? { x: '70%', y: '56%', clicking: true }
          : { x: '75%', y: '81%', clicking: false }

  return (
    <div className="qs-scene qs-scene-courses" data-phase={phase} aria-hidden="true">
      <div className="qs-artifact qs-mini-window qs-mini-course-win">
        <div className="qs-mini-course-rail">
          <div
            className="qs-rail-active-slider"
            style={{ transform: `translateY(${activeCourseIndex * 34}px)` }}
          />
          {['高等数学', '数据结构', '计算机网络'].map((name, idx) => (
            <div
              key={name}
              className={
                activeCourseIndex === idx ? 'qs-mini-course-item is-active' : 'qs-mini-course-item'
              }
            >
              <i
                style={{
                  background: idx === 0 ? 'var(--ds-accent)' : idx === 1 ? '#0f766e' : '#b45309'
                }}
              />
              <span>{name}</span>
            </div>
          ))}
        </div>

        <div className="qs-mini-course-stage">
          <div className="qs-mini-tab-strip">
            <span>章节</span>
            <span>作业</span>
            <span className={phase <= 1 ? 'is-active' : ''}>课件资料</span>
            <span className={phase === 2 ? 'is-active' : 'is-active-soft'}>学习笔记</span>
            <span>考试</span>
            <span>活动</span>
          </div>

          <div className="qs-mini-split">
            <div className="qs-mini-files">
              <div className="qs-mini-file-row">
                <FolderOpen size={12} />
                <span>第 3 章 课件与习题</span>
              </div>
              <div
                className={
                  showPdfSheet ? 'qs-mini-file-row is-hl is-pressed' : 'qs-mini-file-row is-hl'
                }
              >
                <FileText size={12} />
                <span>讲义重点.pdf</span>
                <em>在线预览</em>
              </div>
            </div>

            <div className="qs-mini-note">
              <div className="qs-mini-note-title">
                <NotebookPen size={11} /> 考前复习清单.md
                {todoChecked ? <span className="qs-saved-pill">已自动保存</span> : null}
              </div>
              <div className="qs-mini-todo is-done">
                <Check size={10} /> 整理泰勒公式推导
              </div>
              <div
                className={todoChecked ? 'qs-mini-todo is-done is-just-checked' : 'qs-mini-todo'}
              >
                {todoChecked ? (
                  <svg className="qs-draw-check" width="11" height="11" viewBox="0 0 12 12">
                    <path d="M2 6.5 L4.8 9.2 L10 3" />
                  </svg>
                ) : (
                  <i />
                )}
                <span>复盘教师批语错题</span>
              </div>
            </div>
          </div>

          <div className={showPdfSheet ? 'qs-pdf-drawer is-open' : 'qs-pdf-drawer'}>
            <div className="qs-pdf-head">
              <FileText size={11} />
              <strong>讲义重点.pdf · 应用内 PDF 预览</strong>
              <span>2 / 24 页</span>
            </div>
            <div className="qs-pdf-lines">
              <span className="w-70" />
              <span className="w-95" />
              <span className="w-55" />
            </div>
          </div>

          <div
            className={scoreSwept ? 'qs-mini-score-strip is-illuminated' : 'qs-mini-score-strip'}
          >
            <span className="qs-score-head">
              <BarChart3 size={12} /> PC 学情
            </span>
            <div className="qs-gauge-item">
              <span>
                平时分 <strong>94.2</strong>
              </span>
              <span className="qs-gauge-track">
                <i style={{ transform: `scaleX(${scoreSwept ? 0.94 : 0.25})` }} />
              </span>
            </div>
            <div className="qs-gauge-item">
              <span>
                出勤 <strong>96%</strong>
              </span>
              <span className="qs-gauge-track">
                <i
                  className="is-emerald"
                  style={{ transform: `scaleX(${scoreSwept ? 0.96 : 0.3})` }}
                />
              </span>
            </div>
            <span>
              排名 <strong>12 / 98</strong>
            </span>
          </div>
        </div>
      </div>

      <DemoCursor x={cursorPos.x} y={cursorPos.y} clicking={cursorPos.clicking} />
    </div>
  )
}

function AnimatedHomeworkFilm({ phase }: { phase: number }): JSX.Element {
  const drafted = phase >= 0
  const stagingDone = phase >= 1
  const toastVisible = phase >= 2
  const toastClicked = phase === 3

  const cursorPos =
    phase === 0
      ? { x: '28%', y: '50%', clicking: false }
      : phase === 1
        ? { x: '45%', y: '68%', clicking: true }
        : phase === 2
          ? { x: '78%', y: '44%', clicking: false }
          : { x: '80%', y: '52%', clicking: true }

  return (
    <div className="qs-scene qs-scene-homework" data-phase={phase} aria-hidden="true">
      <div className="qs-hw-stage-wrap">
        <div
          className={
            stagingDone
              ? 'qs-artifact qs-hw-workbench-card is-staged'
              : 'qs-artifact qs-hw-workbench-card'
          }
        >
          <div className="qs-hw-card-top">
            <span className="qs-hw-card-title">
              <UploadCloud size={14} /> 作业草稿暂存工作台
            </span>
            <span className={stagingDone ? 'qs-hw-safe-pill is-highlighted' : 'qs-hw-safe-pill'}>
              <ShieldCheck size={11} /> 人工确认提交
            </span>
          </div>

          <div className="qs-hw-draft-box">
            <div className={drafted ? 'qs-type-line is-typed' : 'qs-type-line'}>
              <span>实验思路：采用 Dijkstra + 最小堆优化…</span>
            </div>
            <div className={drafted ? 'qs-type-line is-typed-2' : 'qs-type-line'}>
              <span>时间复杂度 O((V + E) log V)，已附测试截图</span>
            </div>
          </div>

          <div className="qs-hw-attach-row">
            <span className={drafted ? 'qs-attach-chip is-dropped' : 'qs-attach-chip'}>
              <Paperclip size={11} /> 实验报告.pdf
            </span>
            <span
              className={drafted ? 'qs-attach-chip is-dropped' : 'qs-attach-chip'}
              style={{ transitionDelay: '120ms' }}
            >
              <Paperclip size={11} /> src.zip
            </span>
            <span className={stagingDone ? 'qs-hw-stage-btn is-done' : 'qs-hw-stage-btn'}>
              {stagingDone ? (
                <>
                  <Check size={11} /> 已暂存官方页
                </>
              ) : (
                '一键暂存'
              )}
            </span>
          </div>
        </div>

        <div
          className={
            toastClicked
              ? 'qs-artifact qs-win-toast is-in is-activated'
              : toastVisible
                ? 'qs-artifact qs-win-toast is-in'
                : 'qs-artifact qs-win-toast'
          }
        >
          <div className="qs-win-toast-head">
            <span className={toastVisible ? 'qs-ws-mark is-sm is-ringing' : 'qs-ws-mark is-sm'}>
              <BellRing size={10} />
            </span>
            <strong>StudyNext · 离屏 DDL 提醒</strong>
            <span>{toastClicked ? '直达作业' : '刚刚'}</span>
          </div>
          <p>《数据结构实验三》将于 3 小时后截止 — 完全退出软件后仍由任务计划程序准时推送</p>
          <div className="qs-win-toast-chips">
            <span>提前 3 天</span>
            <span>1 天</span>
            <span>3 小时</span>
            <span>1 小时</span>
          </div>
        </div>
      </div>

      <DemoCursor x={cursorPos.x} y={cursorPos.y} clicking={cursorPos.clicking} />
    </div>
  )
}

function AnimatedShortcutsFilm({
  phase,
  onSelectPhase
}: {
  phase: number
  onSelectPhase: (nextPhase: number) => void
}): JSX.Element {
  const showPalette = phase === 0
  const zoomed = phase >= 1
  const darkPreview = phase >= 2

  return (
    <div className="qs-scene qs-scene-shortcuts" data-phase={phase}>
      <div className="qs-shortcuts-stage">
        <div className="qs-key-stack">
          <button
            type="button"
            className={phase === 0 ? 'qs-key-card is-pressed' : 'qs-key-card'}
            onClick={() => onSelectPhase(0)}
          >
            <div className="qs-3d-keys">
              <kbd>Ctrl</kbd>
              <span>+</span>
              <kbd>K</kbd>
            </div>
            <div className="qs-key-meta">
              <strong>全局搜索与命令</strong>
              <span>课程 · 嵌套课件 · 笔记 · 活动</span>
            </div>
          </button>

          <button
            type="button"
            className={phase === 1 ? 'qs-key-card is-pressed' : 'qs-key-card'}
            onClick={() => onSelectPhase(1)}
          >
            <div className="qs-3d-keys">
              <kbd>Ctrl</kbd>
              <span>+</span>
              <kbd>+</kbd>
              <kbd>-</kbd>
            </div>
            <div className="qs-key-meta">
              <strong>自由缩放比例</strong>
              <span>80% – 150% 实时调比例</span>
            </div>
          </button>

          <button
            type="button"
            className={phase === 2 ? 'qs-key-card is-pressed' : 'qs-key-card'}
            onClick={() => onSelectPhase(2)}
          >
            <div className="qs-3d-keys">
              <kbd>{darkPreview ? <Moon size={11} /> : <Sun size={11} />}</kbd>
            </div>
            <div className="qs-key-meta">
              <strong>浅色 / 深色主题</strong>
              <span>Obsidian 夜间护眼一键切换</span>
            </div>
          </button>
        </div>

        <div
          aria-hidden="true"
          className={
            darkPreview ? 'qs-artifact qs-live-preview is-dark' : 'qs-artifact qs-live-preview'
          }
        >
          <div className="qs-theme-wave" />
          <div className="qs-lp-chrome">
            <span className="qs-ws-mark is-sm">
              <Atom size={10} />
            </span>
            <span className="qs-lp-title">StudyNext Studio</span>
            <span className={phase === 1 ? 'qs-lp-zoom is-popping' : 'qs-lp-zoom'}>
              <ZoomIn size={10} /> {zoomed ? '125%' : '100%'}
            </span>
            <span className="qs-lp-theme-icon">
              {darkPreview ? <Moon size={10} /> : <Sun size={10} />}
            </span>
          </div>

          <div className={zoomed ? 'qs-lp-content is-zoomed' : 'qs-lp-content'}>
            <div className="qs-lp-row">
              <BookOpen size={11} />
              <span>高等数学Ⅰ · 第 3 章讲义</span>
              <em>今天</em>
            </div>
            <div className="qs-lp-row">
              <CalendarClock size={11} />
              <span>数据结构 · 实验三最短路径</span>
              <em>待交</em>
            </div>
            <div className="qs-lp-row">
              <NotebookPen size={11} />
              <span>考前复习清单.md</span>
              <em>已保存</em>
            </div>
          </div>

          <div className={showPalette ? 'qs-lp-palette is-open' : 'qs-lp-palette'}>
            <div className="qs-lp-palette-input">
              <Search size={11} />
              <span className="qs-lp-query">高数 讲义</span>
              <i className="qs-caret" />
            </div>
            <div className="qs-lp-palette-hit">
              <FileText size={11} />
              <strong>讲义重点.pdf</strong>
              <span>第 3 章 · Enter 直达</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function StepAnimatedFilm({
  stepId,
  phase,
  authenticated,
  onSelectPhase
}: {
  stepId: QuickStartStepId
  phase: number
  authenticated: boolean
  onSelectPhase: (nextPhase: number) => void
}): JSX.Element {
  if (stepId === 'connect') {
    return <AnimatedConnectFilm phase={phase} authenticated={authenticated} />
  }
  if (stepId === 'today') {
    return <AnimatedTodayFilm phase={phase} />
  }
  if (stepId === 'courses') {
    return <AnimatedCoursesFilm phase={phase} />
  }
  if (stepId === 'homework') {
    return <AnimatedHomeworkFilm phase={phase} />
  }
  return <AnimatedShortcutsFilm phase={phase} onSelectPhase={onSelectPhase} />
}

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
  const [paused, setPaused] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )

  useEffect(() => {
    setPhase(0)
  }, [activeStepId])

  useEffect(() => {
    if (paused) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setPhase((current) => (current + 1) % 4)
    }, BEAT_DURATION_MS)
    return () => window.clearInterval(timer)
  }, [paused, activeStepId])

  const progress = useMemo(() => resolveQuickStartProgress(context), [context])
  const activeStep = useMemo(() => getQuickStartStep(activeStepId), [activeStepId])
  const activeStepIndex = activeStep.order - 1
  const prevStepId = getPrevQuickStartStepId(activeStepId)
  const nextStepId = getNextQuickStartStepId(activeStepId)
  const statusById = useMemo(
    () => new Map(progress.steps.map((item) => [item.id, item])),
    [progress.steps]
  )
  const beats = SCENE_BEATS[activeStep.id]

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (index + 1) % QUICK_START_STEPS.length
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + QUICK_START_STEPS.length) % QUICK_START_STEPS.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = QUICK_START_STEPS.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const targetStep = QUICK_START_STEPS[nextIndex]
    if (!targetStep) return
    setActiveStepId(targetStep.id)
    const targetButton = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(
      `[data-qs-step="${targetStep.id}"]`
    )
    targetButton?.focus()
  }

  const navigateAndMaybeClose = (target: NavigateTarget): void => {
    onNavigate?.(target)
    if (mode === 'modal') onClose?.()
  }

  const renderStepAction = (): JSX.Element | null => {
    if (activeStep.id === 'connect') {
      if (mode === 'embedded') {
        return onNavigate ? (
          <div className="qs-stage-cta-group">
            <Button variant="ghost" size="sm" onClick={() => navigateAndMaybeClose('settings')}>
              <SettingsIcon size={13} /> 账号与同步设置
            </Button>
          </div>
        ) : null
      }
      return onConnectChaoxing ? (
        <div className="qs-stage-cta-group">
          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              onClose?.()
              onConnectChaoxing()
            }}
          >
            <LogIn size={13} />
            {context.authenticated ? '管理学习通账号' : '立即登录学习通'}
          </Button>
        </div>
      ) : null
    }

    if (activeStep.id === 'today') {
      return (
        <div className="qs-stage-cta-group">
          {mode === 'modal' && onNavigate ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigateAndMaybeClose('dashboard')}
            >
              <LayoutDashboard size={13} /> 打开「今天」工作台
            </Button>
          ) : onCreateTask ? (
            <Button variant="secondary" size="sm" onClick={onCreateTask}>
              <Plus size={13} /> 新建一条本地任务
            </Button>
          ) : null}
        </div>
      )
    }

    if (activeStep.id === 'courses') {
      return onNavigate ? (
        <div className="qs-stage-cta-group">
          <Button variant="secondary" size="sm" onClick={() => navigateAndMaybeClose('courses')}>
            <BookOpen size={13} /> 打开课程空间
          </Button>
        </div>
      ) : null
    }

    if (activeStep.id === 'homework') {
      return onNavigate ? (
        <div className="qs-stage-cta-group">
          <Button variant="secondary" size="sm" onClick={() => navigateAndMaybeClose('tasks')}>
            <CalendarClock size={13} /> 前往作业与成绩
          </Button>
          <Button variant="ghost" size="sm" onClick={() => navigateAndMaybeClose('settings')}>
            <SettingsIcon size={13} /> 提醒设置
          </Button>
        </div>
      ) : null
    }

    return (
      <div className="qs-stage-cta-group">
        {onOpenCommandPalette ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              if (mode === 'modal') onClose?.()
              onOpenCommandPalette()
            }}
          >
            <Search size={13} /> 试试 Ctrl+K 搜索
          </Button>
        ) : null}
        {onToggleTheme ? (
          <Button variant="ghost" size="sm" onClick={onToggleTheme}>
            {theme === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
            切换浅/深色主题
          </Button>
        ) : null}
      </div>
    )
  }

  return (
    <section
      className={
        mode === 'embedded'
          ? 'today-onboarding-card qs-shell qs-embedded'
          : 'qs-shell qs-modal-body'
      }
      aria-label={mode === 'embedded' ? '快速开始与登录学习通引导' : 'StudyNext 快速开始指南'}
    >
      {mode === 'embedded' ? (
        <header className="qs-hero">
          <div className="qs-hero-copy">
            <div className="qs-hero-title-row">
              <h1 className="page-title qs-display-title">快速开始 · StudyNext</h1>
              <span className="qs-status-pill">
                <LogIn size={12} aria-hidden="true" />
                需要登录学习通
              </span>
            </div>
            <p className="qs-subtitle">
              你的学习通桌面工作台：无需写入示例数据，直接通过 5 组实景动效预览核心工作流。
            </p>
          </div>
          <div className="qs-hero-actions">
            {onConnectChaoxing ? (
              <Button variant="primary" size="md" onClick={onConnectChaoxing}>
                <LogIn size={14} /> 登录学习通
              </Button>
            ) : null}
            {onCreateTask ? (
              <Button variant="secondary" size="md" onClick={onCreateTask}>
                <Plus size={14} /> 先建本地任务
              </Button>
            ) : null}
          </div>
        </header>
      ) : null}

      <div className="qs-frame">
        <aside className="qs-rail">
          <div className="qs-rail-head">
            <div className="qs-rail-meta">
              <span>功能动画导览</span>
              <span className="qs-rail-counter">
                {activeStep.order} / {QUICK_START_STEPS.length}
              </span>
            </div>
            <div className="qs-progress-track" aria-hidden="true">
              <div
                className="qs-progress-fill"
                style={{ width: `${(activeStep.order / QUICK_START_STEPS.length) * 100}%` }}
              />
            </div>
          </div>

          <div className="qs-step-list" role="tablist" aria-label="快速开始步骤">
            {QUICK_START_STEPS.map((step, index) => {
              const isActive = step.id === activeStep.id
              const completed = Boolean(statusById.get(step.id)?.completed)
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
                  className={
                    isActive
                      ? 'qs-step-btn is-active'
                      : completed
                        ? 'qs-step-btn is-completed'
                        : 'qs-step-btn'
                  }
                  onClick={() => setActiveStepId(step.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                >
                  <span className="qs-step-index" aria-hidden="true">
                    {completed ? <CheckCircle2 size={14} /> : step.order}
                  </span>
                  <div className="qs-step-copy">
                    <strong>{step.title}</strong>
                    <span>{step.railSummary}</span>
                  </div>
                </button>
              )
            })}
          </div>

          <div className="qs-rail-foot">
            <ShieldCheck size={13} aria-hidden="true" />
            <span>
              {context.authenticated
                ? '已连接学习通 · 随时可从账号菜单、设置或 Ctrl+K 重开'
                : '数据仅存本机 · 不预置假数据，暂不登录也可离线建任务'}
            </span>
          </div>
        </aside>

        <div
          id={`qs-panel-${mode}-${activeStep.id}`}
          role="tabpanel"
          aria-labelledby={`qs-tab-${mode}-${activeStep.id}`}
          className="qs-stage"
        >
          <div key={activeStep.id} className="qs-stage-animated">
            <div className={paused ? 'qs-canvas-stage is-paused' : 'qs-canvas-stage'}>
              <StepAnimatedFilm
                stepId={activeStep.id}
                phase={phase}
                authenticated={context.authenticated}
                onSelectPhase={setPhase}
              />

              <div className="qs-reel-bar" aria-label="动画演示进度控制">
                <div className="qs-reel-beats">
                  {beats.map((label, idx) => {
                    const isCurrent = idx === phase
                    const isPast = idx < phase
                    return (
                      <button
                        key={label}
                        type="button"
                        className={
                          isCurrent
                            ? 'qs-beat-pill is-current'
                            : isPast
                              ? 'qs-beat-pill is-past'
                              : 'qs-beat-pill'
                        }
                        onClick={() => setPhase(idx)}
                      >
                        <span className="qs-beat-label">{label}</span>
                        <span className="qs-beat-bar" aria-hidden="true">
                          <i
                            key={`${activeStep.id}-${idx}-${isCurrent ? 'on' : 'off'}`}
                            style={{ animationDuration: `${BEAT_DURATION_MS}ms` }}
                          />
                        </span>
                      </button>
                    )
                  })}
                </div>
                <button
                  type="button"
                  className="qs-reel-toggle"
                  onClick={() => setPaused((value) => !value)}
                  aria-label={paused ? '播放动画演示' : '暂停动画演示'}
                  title={paused ? '继续播放动画' : '暂停动画'}
                >
                  {paused ? <Play size={11} /> : <Pause size={11} />}
                </button>
              </div>
            </div>

            <div className="qs-editorial">
              <div className="qs-editorial-head">
                <h3 className="qs-stage-title">{activeStep.headline}</h3>
                <p className="qs-stage-desc">{activeStep.description}</p>
              </div>

              <div className="qs-feature-columns">
                {activeStep.highlights.map((item) => (
                  <div key={item.title} className="qs-feature-col">
                    <strong>{item.title}</strong>
                    <span>{item.detail}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <footer className="qs-stage-footer">
            {renderStepAction()}
            <div className="qs-pager">
              <button
                type="button"
                className="qs-pager-btn"
                disabled={!prevStepId}
                onClick={() => {
                  if (prevStepId) setActiveStepId(prevStepId)
                }}
              >
                <ChevronLeft size={14} /> 上一步
              </button>
              <span className="qs-pager-count">
                {activeStepIndex + 1} / {QUICK_START_STEPS.length}
              </span>
              {nextStepId ? (
                <button
                  type="button"
                  className="qs-pager-btn is-next"
                  onClick={() => setActiveStepId(nextStepId)}
                >
                  下一步 <ChevronRight size={14} />
                </button>
              ) : mode === 'modal' && onClose ? (
                <button type="button" className="qs-pager-btn is-next" onClick={onClose}>
                  开始使用
                </button>
              ) : onConnectChaoxing ? (
                <button type="button" className="qs-pager-btn is-next" onClick={onConnectChaoxing}>
                  去登录学习通 <ChevronRight size={14} />
                </button>
              ) : null}
            </div>
          </footer>
        </div>
      </div>
    </section>
  )
}
