import type { JSX } from 'react'
import { Eye, Pencil } from 'lucide-react'
import type { StudyNote } from '@shared/types'
import { MarkdownView } from '../MarkdownView'
import { NotesImportPicker } from './NotesImportSection'
import { MAX_HOMEWORK_CONTENT_LENGTH } from './reconcile'

export interface EditorSectionProps {
  contentMarkdown: string
  editorView: 'edit' | 'preview'
  linkedNotes: StudyNote[]
  noteMenuOpen: boolean
  readOnly: boolean
  busy: boolean
  hydrated: boolean
  onEditorViewChange: (view: 'edit' | 'preview') => void
  onNoteMenuOpenChange: (open: boolean) => void
  onApplyNote: (note: StudyNote, mode: 'replace' | 'append') => void
  onContentChange: (value: string) => void
  onExternalLinkError?: ((message: string) => void) | undefined
}

export function EditorSection({
  contentMarkdown,
  editorView,
  linkedNotes,
  noteMenuOpen,
  readOnly,
  busy,
  hydrated,
  onEditorViewChange,
  onNoteMenuOpenChange,
  onApplyNote,
  onContentChange,
  onExternalLinkError
}: EditorSectionProps): JSX.Element {
  return (
    <section className="hw-editor-card" aria-label="本地作答编辑区">
      <div className="hw-editor-bar">
        <div className="hw-editor-bar-left">
          <span className="hw-card-title">作答正文（支持 Markdown，上传时自动转为干净排版）</span>
          <span className="hw-char-count">
            {contentMarkdown.length} / {MAX_HOMEWORK_CONTENT_LENGTH} 字
          </span>
        </div>

        <div className="hw-editor-bar-right">
          <NotesImportPicker
            linkedNotes={linkedNotes}
            editorHasText={contentMarkdown.trim().length > 0}
            disabled={readOnly || busy || !hydrated}
            open={noteMenuOpen}
            onOpenChange={onNoteMenuOpenChange}
            onApplyNote={onApplyNote}
          />

          <div className="hw-mode-switch" role="tablist" aria-label="编辑与预览切换">
            <button
              type="button"
              role="tab"
              aria-selected={editorView === 'edit'}
              className={editorView === 'edit' ? 'active' : ''}
              onClick={() => onEditorViewChange('edit')}
            >
              <Pencil size={11} aria-hidden="true" /> 编辑
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={editorView === 'preview'}
              className={editorView === 'preview' ? 'active' : ''}
              onClick={() => onEditorViewChange('preview')}
            >
              <Eye size={11} aria-hidden="true" /> 预览
            </button>
          </div>
        </div>
      </div>

      {editorView === 'edit' ? (
        <textarea
          className="hw-textarea"
          value={contentMarkdown}
          readOnly={readOnly}
          disabled={busy || !hydrated}
          maxLength={MAX_HOMEWORK_CONTENT_LENGTH}
          placeholder={
            hydrated
              ? '在此输入作答正文，支持标题、加粗、列表、引用、代码块与表格；草稿会自动保存在本地…'
              : '正在恢复本地草稿，请稍候…'
          }
          onChange={(event) => onContentChange(event.target.value)}
        />
      ) : (
        <div className="hw-preview-box">
          <MarkdownView
            content={contentMarkdown}
            readOnly
            emptyPlaceholder="暂无作答正文，切换到「编辑」即可开始填写。"
            onExternalLinkError={onExternalLinkError}
          />
        </div>
      )}
    </section>
  )
}
