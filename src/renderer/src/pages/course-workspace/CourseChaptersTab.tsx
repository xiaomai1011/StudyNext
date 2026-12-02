import { useMemo, type JSX } from 'react'
import {
  BookMarked,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  ExternalLink,
  Lock,
  NotebookPen,
  Paperclip,
  Search,
  X
} from 'lucide-react'
import { STUDY_POINT_LABEL } from '@shared/constants'
import {
  getChapterWorkflowSummary,
  resolveChapterOfficialDestination,
  type ChapterWorkflowSummary
} from '@shared/course-workflow'
import { normalizePortalTargetUrl } from '@shared/portal-url'
import { formatMinutes } from '../../lib/format'
import { Button, EmptyState } from '../../ui/primitives'
import type { CourseChaptersTabProps } from './types'

export function CourseChaptersTab({
  course,
  chapters,
  pointsByChapter,
  progress,
  resumeTarget,
  notes,
  chapterQuery,
  onChapterQueryChange,
  chapterFilter,
  onChapterFilterChange,
  expandedChapterIds,
  onToggleChapter,
  onToggleAllChapters,
  focusedChapterId,
  pendingPointId,
  onTogglePoint,
  onOpenChapterNote,
  onOpenDestination,
  onOpenResource,
  onRecordStudyActivity
}: CourseChaptersTabProps): JSX.Element {
  const chapterSummaryMap = useMemo(() => {
    const map = new Map<string, ChapterWorkflowSummary>()
    for (const chapter of chapters) {
      map.set(chapter.id, getChapterWorkflowSummary(chapter, pointsByChapter.get(chapter.id) ?? []))
    }
    return map
  }, [chapters, pointsByChapter])

  const unfinishedChapterCount = useMemo(
    () =>
      chapters.filter((chapter) => chapterSummaryMap.get(chapter.id)?.status === 'incomplete')
        .length,
    [chapterSummaryMap, chapters]
  )

  const filteredChapters = useMemo(() => {
    const q = chapterQuery.trim().toLowerCase()
    return chapters.filter((chapter) => {
      if (
        chapterFilter === 'incomplete' &&
        chapterSummaryMap.get(chapter.id)?.status !== 'incomplete'
      ) {
        return false
      }
      if (!q) return true
      if (chapter.title.toLowerCase().includes(q)) return true
      if (
        chapter.sections.some(
          (sec) =>
            sec.title.toLowerCase().includes(q) ||
            sec.resources.some((res) => res.name.toLowerCase().includes(q))
        )
      ) {
        return true
      }
      const chPoints = pointsByChapter.get(chapter.id) ?? []
      return chPoints.some((pt) => pt.title.toLowerCase().includes(q))
    })
  }, [chapterFilter, chapterQuery, chapterSummaryMap, chapters, pointsByChapter])

  const chapterIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    chapters.forEach((chapter, index) => map.set(chapter.id, index + 1))
    return map
  }, [chapters])

  const noteCountByChapterId = useMemo(() => {
    const map = new Map<string, number>()
    for (const note of notes) {
      if (!note.chapterId) continue
      map.set(note.chapterId, (map.get(note.chapterId) ?? 0) + 1)
    }
    return map
  }, [notes])

  const allExpanded = chapters.every((chapter) => expandedChapterIds.has(chapter.id))

  return (
    <div className="course-chapters-pane">
      {chapters.length > 0 ? (
        <div className="course-pane-bar">
          <div className="course-progress-summary">
            <span className="course-progress-pct">
              {progress?.percent !== null && progress?.percent !== undefined
                ? `${progress.percent}%`
                : progress?.state === 'no_tasks'
                  ? '暂无任务点'
                  : '—'}
            </span>
            <div className="course-progress-bar">
              <div
                className="course-progress-fill"
                style={{
                  width: `${progress?.percent ?? 0}%`,
                  background: course.color
                }}
              />
            </div>
            <span className="course-progress-caption">
              {progress && progress.total > 0
                ? `已完成 ${progress.done} / ${progress.total} 个任务点${
                    unfinishedChapterCount > 0
                      ? ` · 剩余 ${unfinishedChapterCount} 章未完成`
                      : resumeTarget && resumeTarget.lockedChapterCount > 0
                        ? ` · 另有 ${resumeTarget.lockedChapterCount} 章未解锁`
                        : ''
                  }${
                    resumeTarget && resumeTarget.remainingMinutes > 0
                      ? ` · 约 ${formatMinutes(resumeTarget.remainingMinutes)}`
                      : ''
                  }`
                : `共 ${chapters.length} 章 · 暂无任务点${
                    resumeTarget && resumeTarget.sectionPendingCount > 0
                      ? ` · 小节待完成 ${resumeTarget.sectionPendingCount} 项`
                      : ''
                  }${
                    resumeTarget && resumeTarget.lockedChapterCount > 0
                      ? ` · ${resumeTarget.lockedChapterCount} 章未解锁`
                      : ''
                  }`}
            </span>
          </div>
          <div className="course-pane-tools">
            <div className="course-filter-pills" role="group" aria-label="筛选章节状态">
              <button
                type="button"
                className={chapterFilter === 'all' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={chapterFilter === 'all'}
                onClick={() => onChapterFilterChange('all')}
              >
                全部
              </button>
              <button
                type="button"
                className={chapterFilter === 'incomplete' ? 'rail-pill active' : 'rail-pill'}
                aria-pressed={chapterFilter === 'incomplete'}
                onClick={() => onChapterFilterChange('incomplete')}
              >
                未完成 {unfinishedChapterCount}
              </button>
            </div>
            <label className="mini-search">
              <Search size={12} />
              <input
                value={chapterQuery}
                onChange={(event) => onChapterQueryChange(event.target.value)}
                placeholder="搜索章节、小节或附件…"
                aria-label="搜索章节"
              />
              {chapterQuery ? (
                <button
                  type="button"
                  className="course-rail-clear"
                  aria-label="清除章节搜索"
                  onClick={() => onChapterQueryChange('')}
                >
                  <X size={11} />
                </button>
              ) : null}
            </label>
            <button type="button" className="text-link" onClick={onToggleAllChapters}>
              {allExpanded ? '全部折叠' : '全部展开'}
            </button>
          </div>
        </div>
      ) : null}

      {filteredChapters.length === 0 ? (
        <EmptyState
          compact
          icon={<BookMarked size={18} />}
          title={
            chapters.length === 0
              ? '该课程暂无同步章节'
              : chapterFilter === 'incomplete' && !chapterQuery.trim()
                ? resumeTarget?.kind === 'all_done'
                  ? '当前没有未完成章节'
                  : resumeTarget?.kind === 'locked_only'
                    ? '当前没有可继续的未完成章节'
                    : '当前没有已识别的未完成章节'
                : '没有匹配的章节内容'
          }
          description={
            chapters.length === 0
              ? '可以直接点击右上角「进入学习通课堂」查看官方章节，或刷新本课同步。'
              : chapterFilter === 'incomplete' && !chapterQuery.trim()
                ? resumeTarget?.kind === 'all_done'
                  ? '已同步的章节学习任务都已完成，切换到「全部」可随时回顾。'
                  : resumeTarget?.kind === 'locked_only'
                    ? '当前仍有未解锁章节，尚未全部完成；切换到「全部」可查看锁定状态。'
                    : '已同步章节暂无未完成任务点或小节任务统计，切换到「全部」可查看完整目录。'
                : '换一个关键词或切换章节筛选试试。'
          }
          action={
            chapterQuery.trim() || chapterFilter !== 'all' ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  onChapterQueryChange('')
                  onChapterFilterChange('all')
                }}
              >
                {chapterFilter === 'incomplete' && !chapterQuery.trim()
                  ? '查看全部章节'
                  : '重置筛选'}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="studio-chapter-list">
          {filteredChapters.map((chapter, idx) => {
            const expanded = chapterQuery.trim().length > 0 || expandedChapterIds.has(chapter.id)
            const chPoints = pointsByChapter.get(chapter.id) ?? []
            const donePoints = chPoints.filter((pt) => pt.status === 'done').length
            const chPercent =
              chPoints.length > 0 ? Math.round((donePoints / chPoints.length) * 100) : null
            const chSummary = chapterSummaryMap.get(chapter.id)
            const hasChildren = chapter.sections.length > 0 || chPoints.length > 0
            const chapterNumber = chapterIndexMap.get(chapter.id) ?? idx + 1
            const chapterDestination = resolveChapterOfficialDestination(course, chapter, {
              chapterPoints: chPoints,
              mode:
                chSummary?.status === 'incomplete'
                  ? 'resume'
                  : chSummary?.status === 'locked'
                    ? 'chapter_only'
                    : 'review'
            })
            const chapterUrl = chapterDestination.url
            return (
              <div
                key={chapter.id}
                data-chapter-id={chapter.id}
                className={[
                  'chapter-card',
                  'studio-chapter',
                  expanded ? 'expanded' : '',
                  focusedChapterId === chapter.id ? 'focused' : ''
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                <div className="studio-chapter-head">
                  <button
                    type="button"
                    className="chapter-toggle studio-chapter-toggle"
                    onClick={() => onToggleChapter(chapter.id)}
                    aria-expanded={expanded}
                  >
                    <span className="studio-chapter-chev">
                      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                    <span className="studio-chapter-idx">
                      {String(chapterNumber).padStart(2, '0')}
                    </span>
                    <span className="studio-chapter-title">{chapter.title}</span>
                  </button>
                  <div className="studio-chapter-right">
                    {chPoints.length > 0 ? (
                      <span className="studio-chapter-meta-chip">
                        {donePoints}/{chPoints.length}
                      </span>
                    ) : chSummary && chSummary.sectionTotal > 0 ? (
                      <span className="studio-chapter-meta-chip">
                        {chSummary.sectionDone}/{chSummary.sectionTotal} 节
                      </span>
                    ) : null}
                    <div className="progress-track studio-chapter-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${chPercent ?? 0}%`,
                          background: course.color
                        }}
                      />
                    </div>
                    <span className="studio-chapter-pct">
                      {chPercent !== null ? `${chPercent}%` : '无任务点'}
                    </span>
                    {onOpenChapterNote ? (
                      <button
                        type="button"
                        className="studio-action-pill"
                        title={
                          (noteCountByChapterId.get(chapter.id) ?? 0) > 0
                            ? `打开本章节关联笔记（${noteCountByChapterId.get(chapter.id)} 篇）`
                            : `为「${chapter.title}」新建章节笔记`
                        }
                        onClick={() => onOpenChapterNote(course, chapter, chPoints)}
                      >
                        <NotebookPen size={11} />
                        {(noteCountByChapterId.get(chapter.id) ?? 0) > 0
                          ? `笔记 ${noteCountByChapterId.get(chapter.id)}`
                          : '笔记'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={
                        chapterUrl
                          ? 'chapter-open studio-action-pill'
                          : 'chapter-open studio-action-pill is-disabled'
                      }
                      disabled={!chapterUrl}
                      aria-disabled={!chapterUrl}
                      title={
                        chapterDestination.kind === 'section' && chapterDestination.section
                          ? `在学习通官方页面打开小节「${chapterDestination.section.number ? `${chapterDestination.section.number} ` : ''}${chapterDestination.section.title}」`
                          : chapterDestination.kind === 'chapter'
                            ? '在学习通官方页面打开该章节'
                            : chapterDestination.kind === 'course'
                              ? '当前章节缺少直达地址，将在学习通打开所属课程页'
                              : '该章节及所属课程均缺少可用的学习通官方入口'
                      }
                      onClick={() => void onOpenDestination(course, chapter, chapterDestination)}
                    >
                      去学习 <ExternalLink size={11} />
                    </button>
                  </div>
                </div>

                {expanded && hasChildren ? (
                  <div className="chapter-body studio-chapter-body">
                    {chapter.sections.map((section, sIdx) => {
                      const sectionUrl = !section.locked
                        ? normalizePortalTargetUrl(section.sourceUrl)
                        : null
                      return (
                        <div
                          key={`${chapter.id}-sec-${section.number || sIdx}`}
                          className="studio-section-row"
                        >
                          <div className="studio-section-main">
                            <span
                              className={
                                section.completed
                                  ? 'studio-sec-icon done'
                                  : section.locked
                                    ? 'studio-sec-icon locked'
                                    : 'studio-sec-icon'
                              }
                            >
                              {section.completed ? (
                                <CheckCircle2 size={14} />
                              ) : section.locked ? (
                                <Lock size={13} />
                              ) : (
                                <Circle size={14} />
                              )}
                            </span>
                            {section.number ? (
                              <span className="studio-sec-num">{section.number}</span>
                            ) : null}
                            <span className="studio-sec-title">{section.title}</span>
                            {section.pendingCount > 0 ? (
                              <span className="studio-sec-pending">
                                待完成 {section.pendingCount}
                              </span>
                            ) : null}
                            {sectionUrl ? (
                              <button
                                type="button"
                                className="studio-section-open"
                                title="在学习通官方页面打开该小节"
                                onClick={() =>
                                  void onOpenDestination(course, chapter, {
                                    kind: 'section',
                                    url: sectionUrl,
                                    section
                                  })
                                }
                              >
                                去学习 <ExternalLink size={10} />
                              </button>
                            ) : null}
                          </div>
                          {section.resources.length > 0 ? (
                            <div className="studio-sec-resources">
                              {section.resources.map((res, rIdx) => (
                                <button
                                  key={`${res.objectId ?? res.name}-${rIdx}`}
                                  type="button"
                                  className="studio-resource-chip"
                                  onClick={() => {
                                    onRecordStudyActivity(course.id, chapter.id, section)
                                    void onOpenResource(res)
                                  }}
                                >
                                  <Paperclip size={11} />
                                  <span>{res.name}</span>
                                  {res.size ? <small>{res.size}</small> : null}
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}

                    {chPoints.map((point) => (
                      <button
                        key={point.id}
                        type="button"
                        className={
                          point.status === 'done'
                            ? 'study-point studio-point-row done'
                            : 'study-point studio-point-row'
                        }
                        disabled={pendingPointId === point.id}
                        onClick={() => void onTogglePoint(point)}
                      >
                        <span className="studio-sec-icon">
                          {point.status === 'done' ? (
                            <CheckCircle2 size={14} />
                          ) : (
                            <Circle size={14} />
                          )}
                        </span>
                        <span className="studio-sec-title">{point.title}</span>
                        <span className="studio-point-meta">
                          {STUDY_POINT_LABEL[point.kind]}
                          {point.durationMinutes
                            ? ` · ${formatMinutes(point.durationMinutes)}`
                            : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
