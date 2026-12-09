import type { JSX } from 'react'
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
import { Button } from '../../ui/primitives'
import type { CourseResumeBannerProps, CourseTabsProps, CourseWorkspaceTab } from './types'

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
      label: '考试与通知',
      icon: <BellRing size={13} />,
      count: counts.updates
    }
  ]

  return (
    <div className="course-tabs" role="tablist" aria-label="课程内容视图">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.id}
          className={activeTab === tab.id ? 'course-tab active' : 'course-tab'}
          onClick={() => onSelect(tab.id)}
        >
          {tab.icon}
          {tab.label}
          <span className="course-tab-count">{tab.count}</span>
        </button>
      ))}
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
