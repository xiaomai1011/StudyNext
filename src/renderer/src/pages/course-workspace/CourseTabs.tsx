import { useEffect, useLayoutEffect, useRef, useState, type JSX, type KeyboardEvent } from 'react'
import {
  BellRing,
  BookMarked,
  Clock3,
  Compass,
  FileText,
  Folder,
  NotebookPen,
  Play,
  Radio
} from 'lucide-react'
import { formatRemainingCompact } from '@shared/domain'
import { formatMinutes, relativeTime } from '../../lib/format'
import type { CourseHeroDial as CourseHeroDialModel } from '../../lib/course-schedule-display'
import { Button } from '../../ui/primitives'
import type { CourseResumeBannerProps, CourseTabsProps, CourseWorkspaceTab } from './types'

/** SSR（单元测试的 renderToStaticMarkup）下 useLayoutEffect 只会告警，退回 useEffect。 */
const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

interface CourseTabSliderState {
  left: number
  top: number
  width: number
  height: number
  ready: boolean
  animated: boolean
}

const IDLE_SLIDER: CourseTabSliderState = {
  left: 0,
  top: 0,
  width: 0,
  height: 0,
  ready: false,
  animated: false
}

interface CourseTabDefinition {
  id: CourseWorkspaceTab
  label: string
  icon: JSX.Element
  count: number
}

export function CourseTabs({
  activeTab,
  counts,
  onSelect,
  showActivities = true
}: CourseTabsProps): JSX.Element {
  const tabs: CourseTabDefinition[] = [
    { id: 'chapters', label: '章节学习', icon: <BookMarked size={13} />, count: counts.chapters },
    { id: 'tasks', label: '课程作业', icon: <FileText size={13} />, count: counts.tasks },
    ...(showActivities
      ? ([
          {
            id: 'activities',
            label: '课堂活动',
            icon: <Radio size={13} />,
            count: counts.activities
          }
        ] as CourseTabDefinition[])
      : []),
    { id: 'materials', label: '课件资料', icon: <Folder size={13} />, count: counts.materials },
    { id: 'notes', label: '学习笔记', icon: <NotebookPen size={13} />, count: counts.notes },
    {
      id: 'updates',
      label: '成绩与动态',
      icon: <BellRing size={13} />,
      count: counts.updates
    }
  ]

  const tablistRef = useRef<HTMLDivElement>(null)
  const [slider, setSlider] = useState<CourseTabSliderState>(IDLE_SLIDER)

  /**
   * 共享横向滑块：测量当前激活页签的 offsetLeft / offsetTop / offsetWidth / offsetHeight，
   * 驱动一个 aria-hidden 的装饰层滑行；首次落位不做过渡，避免从左上角飞入。
   */
  useIsomorphicLayoutEffect(() => {
    const list = tablistRef.current
    if (!list) return
    const measure = (): void => {
      const active = list.querySelector<HTMLElement>('.course-tab.active')
      if (!active) {
        setSlider((prev) => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const left = active.offsetLeft
      const top = active.offsetTop
      const width = active.offsetWidth
      const height = active.offsetHeight
      setSlider((prev) => {
        if (!prev.ready) return { left, top, width, height, ready: true, animated: false }
        if (
          prev.left === left &&
          prev.top === top &&
          prev.width === width &&
          prev.height === height
        ) {
          return prev
        }
        return { left, top, width, height, ready: true, animated: true }
      })
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    list.querySelectorAll<HTMLElement>('.course-tab').forEach((item) => observer.observe(item))
    return () => observer.disconnect()
  }, [activeTab, tabs.length])

  /**
   * WAI-ARIA Tabs 键盘模型：左右方向键循环切换，Home/End 跳首尾。
   * 激活与焦点同步跟随（roving tabindex），不改变任何点击行为与选择器。
   */
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % tabs.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + tabs.length) % tabs.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1
    }
    if (nextIndex === null) return
    event.preventDefault()
    const target = tabs[nextIndex]
    if (!target) return
    onSelect(target.id)
    const buttons = tablistRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[nextIndex]?.focus()
  }

  return (
    <div
      className={slider.ready ? 'course-tabs has-slider' : 'course-tabs'}
      role="tablist"
      aria-label="课程内容视图"
      ref={tablistRef}
    >
      <span
        className={[
          'course-tabs-slider',
          slider.ready ? 'is-ready' : '',
          slider.animated ? 'is-animated' : ''
        ]
          .filter(Boolean)
          .join(' ')}
        style={{
          transform: `translate(${slider.left}px, ${slider.top}px)`,
          width: `${slider.width}px`,
          height: `${slider.height}px`
        }}
        aria-hidden="true"
      />
      {tabs.map((tab, index) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`course-tab-${tab.id}`}
          aria-selected={activeTab === tab.id}
          aria-controls="course-tab-panel"
          tabIndex={activeTab === tab.id ? 0 : -1}
          className={activeTab === tab.id ? 'course-tab active' : 'course-tab'}
          onClick={() => onSelect(tab.id)}
          onKeyDown={(event) => handleTabKeyDown(event, index)}
        >
          {tab.icon}
          {tab.label}
          <span className="course-tab-count">{tab.count}</span>
        </button>
      ))}
    </div>
  )
}

const DIAL_SIZE = 88
const DIAL_STROKE = 5
const DIAL_RADIUS = (DIAL_SIZE - DIAL_STROKE) / 2
const DIAL_CIRCUMFERENCE = 2 * Math.PI * DIAL_RADIUS

/**
 * 课程封面右侧 88px 表盘：只渲染 buildCourseHeroDial 给出的真实读数，
 * ringRatio 为 null 时不画弧线（中性轨道），绝不伪造进度。
 */
export function CourseHeroDial({ dial }: { dial: CourseHeroDialModel }): JSX.Element {
  const ratio = dial.ringRatio
  const offset = ratio === null ? DIAL_CIRCUMFERENCE : DIAL_CIRCUMFERENCE * (1 - ratio)
  const center = DIAL_SIZE / 2
  return (
    <div className={`course-hero-dial tone-${dial.tone}`}>
      <div className="course-hero-dial-ring">
        <svg
          width={DIAL_SIZE}
          height={DIAL_SIZE}
          viewBox={`0 0 ${DIAL_SIZE} ${DIAL_SIZE}`}
          aria-hidden="true"
        >
          <circle
            className="course-hero-dial-track"
            cx={center}
            cy={center}
            r={DIAL_RADIUS}
            strokeWidth={DIAL_STROKE}
            fill="none"
          />
          {ratio === null ? null : (
            <circle
              className="course-hero-dial-arc"
              cx={center}
              cy={center}
              r={DIAL_RADIUS}
              strokeWidth={DIAL_STROKE}
              fill="none"
              strokeLinecap="round"
              strokeDasharray={DIAL_CIRCUMFERENCE}
              strokeDashoffset={offset}
              transform={`rotate(-90 ${center} ${center})`}
            />
          )}
        </svg>
        <span className="course-hero-dial-value">{dial.display}</span>
      </div>
      <div className="course-hero-dial-copy">
        <span className="course-hero-dial-label">{dial.label}</span>
        {dial.sub ? <span className="course-hero-dial-sub">{dial.sub}</span> : null}
      </div>
    </div>
  )
}

const CHAPTER_PREFIX_PATTERN =
  /^(?:第\s*[0-9一二三四五六七八九十百两]+\s*[章讲节单元篇课]|Chapter\s*\d+|Unit\s*\d+|\d+[.、\s])/i

export function formatChapterDisplayTitle(title: string, index: number): string {
  const trimmed = title.trim()
  if (CHAPTER_PREFIX_PATTERN.test(trimmed)) {
    return trimmed
  }
  const prefix = `第 ${String(index).padStart(2, '0')} 章`
  return trimmed ? `${prefix} ${trimmed}` : prefix
}

export function CourseResumeBanner({
  course,
  resumeTarget,
  nextUrgentTask,
  onRecordStudyActivity,
  onFocusChapter,
  onOpenTask,
  onOpenOfficialResume,
  onShowTasks
}: CourseResumeBannerProps): JSX.Element | null {
  if (resumeTarget.chapter === null && nextUrgentTask === null) return null

  const taskOnlyBanner = resumeTarget.chapter === null && nextUrgentTask !== null
  const platformName = course.source === 'unipus' ? 'U校园' : '学习通'

  return (
    <div className="course-resume-banner" role="region" aria-label="继续学习与下一步">
      <div className="course-resume-main">
        <div className="course-resume-line">
          <span
            className={
              taskOnlyBanner
                ? 'course-resume-tag'
                : resumeTarget.kind === 'all_done'
                  ? 'course-resume-tag done'
                  : resumeTarget.kind === 'browse_only' ||
                      resumeTarget.kind === 'locked_only' ||
                      resumeTarget.kind === 'empty'
                    ? 'course-resume-tag neutral'
                    : 'course-resume-tag'
            }
          >
            {taskOnlyBanner
              ? '待交作业'
              : resumeTarget.kind === 'resume_recent'
                ? '继续上次学习'
                : resumeTarget.kind === 'resume_platform'
                  ? '继续学习'
                  : resumeTarget.kind === 'next_unfinished'
                    ? '下一未完成'
                    : resumeTarget.kind === 'locked_only'
                      ? '章节未解锁'
                      : resumeTarget.kind === 'all_done'
                        ? '已同步章节完成'
                        : '章节目录'}
          </span>
          {resumeTarget.chapter ? (
            <span className="course-resume-title">
              {formatChapterDisplayTitle(
                resumeTarget.chapter.title,
                resumeTarget.chapterIndex ?? 1
              )}
              {resumeTarget.destination.kind === 'section' && resumeTarget.destination.section
                ? ` · ${resumeTarget.destination.section.number ? `${resumeTarget.destination.section.number} ` : ''}${resumeTarget.destination.section.title}`
                : ''}
            </span>
          ) : nextUrgentTask ? (
            <span className="course-resume-title">{nextUrgentTask.title}</span>
          ) : null}
        </div>
        <div className="course-resume-sub">
          {resumeTarget.lastActivityAt &&
          (resumeTarget.kind === 'resume_recent' || resumeTarget.kind === 'resume_platform') ? (
            <span>上次学习 {relativeTime(resumeTarget.lastActivityAt)}</span>
          ) : null}
          {resumeTarget.remainingPoints > 0 ? (
            <span>
              剩余 {resumeTarget.remainingPoints} 个任务点
              {resumeTarget.remainingMinutes > 0
                ? `（约 ${formatMinutes(resumeTarget.remainingMinutes)}）`
                : ''}
            </span>
          ) : resumeTarget.sectionPendingCount > 0 ? (
            <span>小节待完成 {resumeTarget.sectionPendingCount} 项</span>
          ) : resumeTarget.kind === 'locked_only' ? (
            <span>
              仍有 {resumeTarget.lockedChapterCount} 章未解锁
              {resumeTarget.lockedPendingCount > 0
                ? `（含 ${resumeTarget.lockedPendingCount} 项待开放任务）`
                : ''}
            </span>
          ) : resumeTarget.kind === 'browse_only' ? (
            <span>暂无已识别的未完成任务点，可查看章节目录或进入官方课堂</span>
          ) : resumeTarget.kind === 'all_done' ? (
            <span>已同步的章节学习任务均已完成，可随时回顾</span>
          ) : null}
          {resumeTarget.unfinishedChapterCount > 1 ? (
            <span>共 {resumeTarget.unfinishedChapterCount} 章未完成</span>
          ) : null}
          {resumeTarget.kind !== 'locked_only' && resumeTarget.lockedChapterCount > 0 ? (
            <span>另有 {resumeTarget.lockedChapterCount} 章未解锁</span>
          ) : null}
          {resumeTarget.destination.kind === 'course' && resumeTarget.chapter ? (
            <span>当前章节暂无直达链接，将打开所属课程页</span>
          ) : null}
          {nextUrgentTask ? (
            <button
              type="button"
              className="course-resume-task-link"
              onClick={() => onOpenTask(nextUrgentTask)}
            >
              <Clock3 size={11} aria-hidden="true" />
              {taskOnlyBanner
                ? formatRemainingCompact(nextUrgentTask.dueAt)
                : `待交：${nextUrgentTask.title}（${formatRemainingCompact(nextUrgentTask.dueAt)}）`}
            </button>
          ) : null}
        </div>
      </div>
      <div className="course-resume-actions">
        {resumeTarget.chapter ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              onRecordStudyActivity(
                course.id,
                resumeTarget.chapter!.id,
                resumeTarget.destination.kind === 'section'
                  ? resumeTarget.destination.section
                  : null
              )
              onFocusChapter(resumeTarget.chapter!.id)
            }}
          >
            <Compass size={12} /> 定位章节
          </Button>
        ) : null}
        {resumeTarget.chapter ? (
          <Button
            variant={resumeTarget.officialUrl ? 'primary' : 'secondary'}
            size="sm"
            disabled={!resumeTarget.officialUrl}
            title={
              resumeTarget.destination.kind === 'section'
                ? `在${platformName}官方页面继续该小节`
                : resumeTarget.destination.kind === 'chapter'
                  ? `在${platformName}官方页面打开该章节`
                  : resumeTarget.destination.kind === 'course'
                    ? `当前章节缺少直达地址，将在${platformName}打开所属课程页`
                    : `该章节及所属课程均缺少可用的${platformName}官方入口`
            }
            onClick={onOpenOfficialResume}
          >
            <Play size={12} />{' '}
            {resumeTarget.kind === 'locked_only'
              ? resumeTarget.destination.kind === 'course'
                ? '进入课程页查看'
                : `去${platformName}查看`
              : resumeTarget.destination.kind === 'course'
                ? '打开课程页继续'
                : `去${platformName}继续`}
          </Button>
        ) : nextUrgentTask ? (
          <>
            <Button variant="primary" size="sm" onClick={() => onOpenTask(nextUrgentTask)}>
              打开作业
            </Button>
            <Button variant="secondary" size="sm" onClick={onShowTasks}>
              查看课程作业
            </Button>
          </>
        ) : null}
      </div>
    </div>
  )
}
