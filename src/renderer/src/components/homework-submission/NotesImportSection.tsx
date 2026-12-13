import { useEffect, useLayoutEffect, useRef, type JSX } from 'react'
import { registerModalEscapeRegion } from '../modal-focus'
import { ChevronDown, NotebookPen, X } from 'lucide-react'
import { STUDY_NOTE_KIND_LABEL } from '@shared/notes'
import type { StudyNote } from '@shared/types'
import { relativeTime } from '../../lib/format'
import { Button } from '../../ui/primitives'

export interface PendingImportNoteBannerProps {
  pendingImportNote: StudyNote | null
  disabled: boolean
  onApply: (mode: 'replace' | 'append') => void
  onDismiss: () => void
}

export function PendingImportNoteBanner({
  pendingImportNote,
  disabled,
  onApply,
  onDismiss
}: PendingImportNoteBannerProps): JSX.Element | null {
  if (!pendingImportNote) return null

  return (
    <div className="hw-import-banner" role="region" aria-label="关联笔记导入提示">
      <div className="hw-import-banner-copy">
        <NotebookPen size={14} aria-hidden="true" />
        <span>
          已带入关联笔记《<strong>{pendingImportNote.title || '未命名笔记'}</strong>
          》，当前草稿已有内容，点击覆盖或追加：
        </span>
      </div>
      <div className="hw-import-banner-actions">
        <Button variant="secondary" size="sm" disabled={disabled} onClick={() => onApply('append')}>
          追加到末尾
        </Button>
        <Button variant="primary" size="sm" disabled={disabled} onClick={() => onApply('replace')}>
          覆盖当前内容
        </Button>
        <button
          type="button"
          className="hw-icon-dismiss"
          aria-label="忽略导入提示"
          onClick={onDismiss}
        >
          <X size={14} />
        </button>
      </div>
    </div>
  )
}

export interface NotesImportPickerProps {
  linkedNotes: StudyNote[]
  editorHasText: boolean
  disabled: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onApplyNote: (note: StudyNote, mode: 'replace' | 'append') => void
}

export function NotesImportPicker({
  linkedNotes,
  editorHasText,
  disabled,
  open,
  onOpenChange,
  onApplyNote
}: NotesImportPickerProps): JSX.Element | null {
  const noteMenuRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect(() => {
    const picker = noteMenuRef.current
    if (!open || !picker) return
    return registerModalEscapeRegion(picker, () => {
      onOpenChange(false)
      picker.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus()
    })
  }, [linkedNotes.length, open, onOpenChange])

  // Pointer dismissal does not steal focus from the clicked control.
  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target
      if (target instanceof Node && noteMenuRef.current?.contains(target)) return
      onOpenChange(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
    }
  }, [open, onOpenChange])

  if (linkedNotes.length === 0) return null

  return (
    <div className="hw-note-picker" ref={noteMenuRef}>
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <NotebookPen size={12} aria-hidden="true" />
        从关联笔记导入
        <ChevronDown size={12} aria-hidden="true" />
      </Button>

      {open ? (
        <div className="hw-note-popover" role="menu" aria-label="选择要导入的关联笔记">
          <div className="hw-note-popover-head">
            选择笔记导入到当前作答（共 {linkedNotes.length} 篇）
          </div>
          <div className="hw-note-popover-list">
            {linkedNotes.map((note) => (
              <div key={note.id} className="hw-note-popover-item">
                <div className="hw-note-popover-info">
                  <span className="hw-note-popover-title">{note.title || '未命名笔记'}</span>
                  <span className="hw-note-popover-meta">
                    {STUDY_NOTE_KIND_LABEL[note.kind]} · {relativeTime(note.updatedAt)}
                  </span>
                </div>
                <div className="hw-note-popover-ops">
                  {editorHasText ? (
                    <>
                      <button
                        type="button"
                        className="hw-note-op-btn"
                        onClick={() => onApplyNote(note, 'append')}
                      >
                        追加
                      </button>
                      <button
                        type="button"
                        className="hw-note-op-btn is-primary"
                        onClick={() => onApplyNote(note, 'replace')}
                      >
                        覆盖
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="hw-note-op-btn is-primary"
                      onClick={() => onApplyNote(note, 'replace')}
                    >
                      导入
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
