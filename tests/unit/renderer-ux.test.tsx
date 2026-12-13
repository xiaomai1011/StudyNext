import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, UNKNOWN_DUE_AT } from '@shared/constants'
import type { Course, Task } from '@shared/types'
import type { ScheduleAdjustment } from '@shared/schedule-rules'
import { TaskDetail } from '../../src/renderer/src/components/TaskDetail'
import { TaskEditor } from '../../src/renderer/src/components/TaskEditor'
import { CourseRail } from '../../src/renderer/src/pages/course-workspace/CourseRail'
import { Dashboard } from '../../src/renderer/src/pages/Dashboard'
import { Tasks } from '../../src/renderer/src/pages/Tasks'
import { BehaviorSection } from '../../src/renderer/src/pages/settings/BehaviorSection'
import { persistScheduleAdjustments } from '../../src/renderer/src/pages/settings/helpers'

vi.mock('../../src/renderer/src/components/Modal', () => ({
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <div>
      {children}
      {footer}
    </div>
  )
}))

const noop = (): void => undefined
const asyncNoop = async (): Promise<void> => undefined
const createdAt = '2025-01-01T00:00:00.000Z'
const course: Course = {
  id: 'course-a',
  name: '学习通课程',
  externalId: null,
  code: '',
  teacher: '',
  semester: '',
  category: '',
  color: '#111111',
  favorite: false,
  schedule: [],
  source: 'chaoxing',
  sourceUrl: null,
  createdAt,
  updatedAt: createdAt
}
const unipusCourse: Course = { ...course, id: 'course-b', name: 'U校园课程', source: 'unipus' }

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-a',
    title: '逾期待交作业',
    description: '',
    courseId: course.id,
    priority: 'high',
    kind: 'homework',
    status: 'todo',
    dueAt: '2025-01-02T20:30:24.000Z',
    completedAt: null,
    completionSource: null,
    source: 'chaoxing',
    externalId: null,
    sourceUpdatedAt: null,
    sourceUrl: null,
    platformStatus: null,
    platformStatusKind: 'not_submitted',
    submittedAt: null,
    score: null,
    fullScore: null,
    teacherFeedback: null,
    attachments: [],
    manualFields: [],
    fieldSources: {},
    createdAt,
    updatedAt: createdAt,
    reminders: [],
    ...overrides
  }
}

const railProps: ComponentProps<typeof CourseRail> = {
  courses: [course, unipusCourse],
  chapters: [],
  points: [],
  tasks: [],
  materials: [],
  downloads: [],
  query: '',
  onQueryChange: noop,
  semester: '全部学期',
  onSemesterChange: noop,
  favoritesOnly: false,
  onToggleFavoritesOnly: noop,
  attentionOnly: false,
  onToggleAttentionOnly: noop,
  filteredCourses: [course, unipusCourse],
  activeCourseId: course.id,
  resumeMap: {},
  onResumeLastStudied: noop,
  onSelectCourse: noop,
  showDownloads: false,
  onToggleDownloads: noop,
  activeDownloads: 0,
  failedDownloads: 0
}

describe('任务与课程的渲染契约', () => {
  it.each(['chaoxing', 'unipus'] as const)('平台任务不可在本地完成或删除：%s', (source) => {
    const task = makeTask({ source, dueAt: UNKNOWN_DUE_AT })
    const detail = renderToStaticMarkup(
      <TaskDetail
        task={task}
        course={course}
        onClose={noop}
        onEdit={noop}
        onOpenInPortal={noop}
        onDelete={noop}
        onToggle={asyncNoop}
      />
    )
    expect(detail).toContain('编辑提醒与备注')
    expect(detail).not.toContain('aria-label="删除任务"')
    expect(detail).not.toContain('标记为完成')
    expect(detail).toContain('高优先级')
    expect(detail).not.toContain('高优先级优先级')

    const editor = renderToStaticMarkup(
      <TaskEditor
        task={task}
        courses={[course]}
        defaultReminderOffsets={[]}
        onClose={noop}
        onSubmit={asyncNoop}
      />
    )
    expect(editor).toContain('截止时间待确认')
    expect(editor).toContain('设置具体时间')
    expect(editor).not.toContain('type="datetime-local"')
    expect(editor).not.toMatch(/<option value="done"/)
    expect(editor).toContain(source === 'unipus' ? 'U校园' : '学习通')
  })

  it('零搜索结果时平台筛选仍可见，并提供清除全部筛选', () => {
    const html = renderToStaticMarkup(
      <CourseRail {...railProps} query="无匹配" filteredCourses={[]} />
    )
    expect(html).toContain('aria-label="按来源筛选"')
    expect(html).toContain('清除全部筛选')
  })

  it('待交徽章排除关交和归档作业', () => {
    const html = renderToStaticMarkup(
      <CourseRail
        {...railProps}
        tasks={[
          makeTask(),
          makeTask({ id: 'closed', submissionClosed: true }),
          makeTask({ id: 'archived', archivedAt: createdAt })
        ]}
      />
    )
    expect(html).toContain('title="1 项待交作业"')
    expect(html).not.toContain('title="3 项待交作业"')
  })

  it('今天页将逾期数量显示为可操作的按钮，不计入已关闭作业', () => {
    const html = renderToStaticMarkup(
      <Dashboard
        courses={[course]}
        tasks={[makeTask(), makeTask({ id: 'closed', submissionClosed: true })]}
        notices={[]}
        syncStatus={{
          state: 'not_configured',
          message: '',
          source: null,
          lastAttemptAt: null,
          lastSuccessAt: null,
          detail: null,
          snapshot: null
        }}
        chaoxing={{
          authState: 'logged_out',
          connection: 'web_session',
          message: '',
          displayName: null,
          school: null,
          checkedAt: null,
          lastSyncAt: null,
          lastAttemptAt: null,
          syncedCourses: 0,
          syncedTasks: 0,
          syncedChapters: 0,
          syncedExams: 0,
          syncedNotices: 0,
          syncedMaterials: 0,
          transport: 'none',
          httpStatus: null,
          cookieDomainCount: 0,
          detail: null
        }}
        autoSyncError={null}
        weekStartsOn={1}
        onOpenTask={noop}
        onOpenTaskInPortal={noop}
        onOpenCourse={noop}
        onToggleTask={noop}
        onCreateTask={noop}
        onQuickSync={noop}
        onOpenOverdueTasks={noop}
        onOpenChaoxingHome={noop}
        onNavigate={noop}
      />
    )
    expect(html).toMatch(
      /<button type="button" class="studio-count-pill overdue studio-count-pill-btn"[^>]*>逾期 1<\/button>/
    )
  })

  it('从今天页进入作业时只显示仍待交的逾期任务，并保留既有提示选择器', () => {
    const html = renderToStaticMarkup(
      <Tasks
        workspaceId="overdue-jump"
        openOverdue
        authenticated
        tasks={[
          makeTask(),
          makeTask({ id: 'closed', title: '已关闭的测试作业', submissionClosed: true }),
          makeTask({ id: 'future', title: '未来的测试作业', dueAt: '2090-01-01T00:00:00.000Z' })
        ]}
        courses={[course]}
        onCreate={noop}
        onOpen={noop}
        onEdit={noop}
        onToggle={noop}
        onDelete={noop}
        downloads={[]}
        materialLocalFiles={[]}
        materials={[]}
        downloadDirectory={null}
        onLocateMaterial={noop}
        onRetryAllFailedDownloads={noop}
        onOpenDownload={noop}
        onRevealDownload={noop}
        onCancelDownload={noop}
        onRetryDownload={noop}
        onDeleteDownload={noop}
        onClearDownloads={noop}
        onOpenDownloadDirectory={noop}
      />
    )
    expect(html).toContain('studio-overdue-hint')
    expect(html).toMatch(
      /role="group" aria-label="按截止时间筛选"><button[^>]+aria-pressed="true"><span>已逾期<\/span>/
    )
    expect(html).toContain('逾期待交作业')
    expect(html).not.toContain('已关闭的测试作业')
    expect(html).not.toContain('未来的测试作业')
  })
})

describe('课表调休表单', () => {
  const rule: ScheduleAdjustment = {
    id: 'adjustment',
    date: '2026-10-01',
    kind: 'holiday',
    label: '国庆放假'
  }

  it('保存失败不清空表单，成功重试才清空', async () => {
    const update = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const clearForm = vi.fn()
    await persistScheduleAdjustments(update, [rule], '已保存课表调休规则', clearForm)
    expect(clearForm).not.toHaveBeenCalled()
    await persistScheduleAdjustments(update, [rule], '已保存课表调休规则', clearForm)
    expect(update).toHaveBeenLastCalledWith({ scheduleAdjustments: [rule] }, '已保存课表调休规则')
    expect(clearForm).toHaveBeenCalledOnce()
  })

  it('只读工作区禁用新增与删除规则', () => {
    const html = renderToStaticMarkup(
      <BehaviorSection
        settings={{ ...DEFAULT_SETTINGS, scheduleAdjustments: [rule] }}
        readOnly
        update={async () => false}
        notify={noop}
      />
    )
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*aria-label="删除规则 国庆放假"/)
    expect(html).toMatch(/<button type="submit"[^>]+disabled=""/)
  })
})
