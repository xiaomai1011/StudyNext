import { useCallback } from 'react'
import type {
  AppNotice,
  BootstrapData,
  Chapter,
  Course,
  Exam,
  Material,
  StudyNote,
  StudyNoteUpsertInput,
  StudyPoint,
  Task
} from '@shared/types'
import {
  buildChapterNoteTemplate,
  buildExamReviewTemplate,
  buildMaterialNoteTemplate,
  buildNoticeNoteTemplate,
  buildNoticeTaskDraft,
  buildTaskNoteTemplate,
  type NoticeTaskDraft
} from '@shared/notes'
import type { ToastKind } from '../components/ToastStack'
import { errorMessage } from '../lib/format'

export interface UseStudyNotesWorkflowOptions {
  api: Window['studynext']
  dataRef: React.MutableRefObject<BootstrapData | null>
  setData: React.Dispatch<React.SetStateAction<BootstrapData | null>>
  studyCourseId: string | null
  notify: (kind: ToastKind, message: string) => void
  onFocusNote: (courseId: string | null, noteId: string) => void
  onOpenNoticeTaskEditor: (draft: NoticeTaskDraft) => void
}

export interface UseStudyNotesWorkflowResult {
  handleCreateNote: (input: StudyNoteUpsertInput) => Promise<StudyNote>
  handleUpdateNote: (id: string, input: StudyNoteUpsertInput) => Promise<StudyNote>
  handleDeleteNote: (id: string) => Promise<void>
  handleExportNoteMarkdown: (suggestedName: string, content: string) => Promise<void>
  focusNoteInWorkspace: (note: StudyNote) => void
  handleOpenChapterNote: (course: Course, chapter: Chapter, chapterPoints: StudyPoint[]) => void
  handleOpenMaterialNote: (course: Course, material: Material) => void
  handleCreateTaskNote: (task: Task) => void
  handleOpenExamReviewNote: (exam: Exam, course: Course | null) => void
  handleCreateTaskFromNotice: (notice: AppNotice, course: Course | null) => void
  handleSaveNoticeAsNote: (notice: AppNotice, course: Course | null) => void
  handlePaletteCreateNote: () => void
}

export function useStudyNotesWorkflow({
  api,
  dataRef,
  setData,
  studyCourseId,
  notify,
  onFocusNote,
  onOpenNoticeTaskEditor
}: UseStudyNotesWorkflowOptions): UseStudyNotesWorkflowResult {
  const createNoteRecord = useCallback(
    async (
      input: StudyNoteUpsertInput,
      formatSuccess?: ((created: StudyNote) => string) | undefined
    ): Promise<StudyNote> => {
      const created = await api.notes.create(input)
      setData((current) =>
        current ? { ...current, studyNotes: [created, ...current.studyNotes] } : current
      )
      notify('success', formatSuccess ? formatSuccess(created) : `已创建笔记「${created.title}」`)
      return created
    },
    [api.notes, notify, setData]
  )

  const handleCreateNote = useCallback(
    (input: StudyNoteUpsertInput): Promise<StudyNote> => createNoteRecord(input),
    [createNoteRecord]
  )

  const handleUpdateNote = useCallback(
    async (id: string, input: StudyNoteUpsertInput): Promise<StudyNote> => {
      const updated = await api.notes.update(id, input)
      setData((current) =>
        current
          ? {
              ...current,
              studyNotes: current.studyNotes.map((note) =>
                note.id === updated.id ? updated : note
              )
            }
          : current
      )
      return updated
    },
    [api.notes, setData]
  )

  const handleDeleteNote = useCallback(
    async (id: string): Promise<void> => {
      await api.notes.remove(id)
      setData((current) =>
        current
          ? { ...current, studyNotes: current.studyNotes.filter((note) => note.id !== id) }
          : current
      )
      notify('success', '学习笔记已删除')
    },
    [api.notes, notify, setData]
  )

  const handleExportNoteMarkdown = useCallback(
    async (suggestedName: string, content: string): Promise<void> => {
      try {
        const result = await api.notes.exportMarkdown({ suggestedName, content })
        if (result.saved && result.filePath) {
          notify('success', `已导出 Markdown：${result.filePath}`)
        }
      } catch (error) {
        notify('error', errorMessage(error))
      }
    },
    [api.notes, notify]
  )

  const focusNoteInWorkspace = useCallback(
    (note: StudyNote): void => {
      const targetCourseId = note.courseId ?? dataRef.current?.courses[0]?.id ?? null
      onFocusNote(targetCourseId, note.id)
    },
    [dataRef, onFocusNote]
  )

  const handleOpenChapterNote = useCallback(
    (course: Course, chapter: Chapter, chapterPoints: StudyPoint[]): void => {
      const existing = dataRef.current?.studyNotes.find(
        (note) => note.courseId === course.id && note.chapterId === chapter.id
      )
      if (existing) {
        focusNoteInWorkspace(existing)
        return
      }
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法新建学习笔记。')
        return
      }
      const template = buildChapterNoteTemplate(course, chapter, chapterPoints)
      void handleCreateNote(template)
        .then((created) => focusNoteInWorkspace(created))
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [dataRef, focusNoteInWorkspace, handleCreateNote, notify]
  )

  const handleOpenMaterialNote = useCallback(
    (course: Course, material: Material): void => {
      const existing = dataRef.current?.studyNotes.find(
        (note) => note.courseId === course.id && note.materialId === material.id
      )
      if (existing) {
        focusNoteInWorkspace(existing)
        return
      }
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法新建学习笔记。')
        return
      }
      const template = buildMaterialNoteTemplate(material, course)
      void handleCreateNote(template)
        .then((created) => focusNoteInWorkspace(created))
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [dataRef, focusNoteInWorkspace, handleCreateNote, notify]
  )

  const handleCreateTaskNote = useCallback(
    (task: Task): void => {
      const current = dataRef.current
      if (current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法新建学习笔记。')
        return
      }
      const courses = current?.courses ?? []
      const linkedCourse = task.courseId
        ? (courses.find((course) => course.id === task.courseId) ?? null)
        : null
      const fallbackCourse = linkedCourse ? null : (courses[0] ?? null)
      if (!linkedCourse && !fallbackCourse) {
        notify('info', '当前暂无课程，请先登录同步或导入课程后再新建课程笔记。')
        return
      }
      const targetCourse = linkedCourse ?? fallbackCourse!
      const template = buildTaskNoteTemplate(task, linkedCourse)
      const normalizedTemplate: StudyNoteUpsertInput = {
        ...template,
        courseId: targetCourse.id
      }
      void createNoteRecord(
        normalizedTemplate,
        fallbackCourse
          ? (created) => `已创建笔记「${created.title}」（已归入「${fallbackCourse.name}」）`
          : undefined
      )
        .then((created) => focusNoteInWorkspace(created))
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [createNoteRecord, dataRef, focusNoteInWorkspace, notify]
  )

  const handleOpenExamReviewNote = useCallback(
    (exam: Exam, course: Course | null): void => {
      const existing = dataRef.current?.studyNotes.find((note) => note.examId === exam.id)
      if (existing) {
        focusNoteInWorkspace(existing)
        return
      }
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法新建备考笔记。')
        return
      }
      const targetCourse = course ?? dataRef.current?.courses[0] ?? null
      const template = buildExamReviewTemplate(exam, targetCourse, dataRef.current?.chapters ?? [])
      void handleCreateNote(template)
        .then((created) => focusNoteInWorkspace(created))
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [dataRef, focusNoteInWorkspace, handleCreateNote, notify]
  )

  const handleCreateTaskFromNotice = useCallback(
    (notice: AppNotice, course: Course | null): void => {
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法创建任务。')
        return
      }
      onOpenNoticeTaskEditor(buildNoticeTaskDraft(notice, course))
    },
    [dataRef, notify, onOpenNoticeTaskEditor]
  )

  const handleSaveNoticeAsNote = useCallback(
    (notice: AppNotice, course: Course | null): void => {
      if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
        notify('info', '当前为只读历史工作区，无法保存学习笔记。')
        return
      }
      const targetCourse = course ?? dataRef.current?.courses[0] ?? null
      const template = buildNoticeNoteTemplate(notice, targetCourse)
      void handleCreateNote(template)
        .then((created) => focusNoteInWorkspace(created))
        .catch((error: unknown) => notify('error', errorMessage(error)))
    },
    [dataRef, focusNoteInWorkspace, handleCreateNote, notify]
  )

  const handlePaletteCreateNote = useCallback((): void => {
    const targetCourse =
      (studyCourseId
        ? dataRef.current?.courses.find((course) => course.id === studyCourseId)
        : null) ??
      dataRef.current?.courses[0] ??
      null
    if (!targetCourse) {
      notify('info', '请先同步或导入课程后再新建课程笔记')
      return
    }
    if (dataRef.current?.appInfo.workspace.mode === 'readonly') {
      notify('info', '当前为只读历史工作区，无法新建学习笔记。')
      return
    }
    const nowLabel = new Intl.DateTimeFormat('zh-CN', {
      month: 'numeric',
      day: 'numeric'
    }).format(new Date())
    void handleCreateNote({
      courseId: targetCourse.id,
      title: `${nowLabel} 课堂笔记`,
      content: `# ${targetCourse.name} · ${nowLabel} 课堂笔记\n\n## 核心要点\n\n- \n\n## 待复习问题\n\n- [ ] `,
      kind: 'lecture',
      tags: ['课堂笔记'],
      pinned: false,
      reviewState: 'none'
    })
      .then((created) => focusNoteInWorkspace(created))
      .catch((error: unknown) => notify('error', errorMessage(error)))
  }, [dataRef, focusNoteInWorkspace, handleCreateNote, notify, studyCourseId])

  return {
    handleCreateNote,
    handleUpdateNote,
    handleDeleteNote,
    handleExportNoteMarkdown,
    focusNoteInWorkspace,
    handleOpenChapterNote,
    handleOpenMaterialNote,
    handleCreateTaskNote,
    handleOpenExamReviewNote,
    handleCreateTaskFromNotice,
    handleSaveNoticeAsNote,
    handlePaletteCreateNote
  }
}
