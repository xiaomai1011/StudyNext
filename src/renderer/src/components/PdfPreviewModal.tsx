import { useEffect, useState, type JSX } from 'react'
import { AlertTriangle, Download, ExternalLink, FileText, Loader2, X } from 'lucide-react'
import { errorMessage } from '../lib/format'
import { Button } from '../ui/primitives'

export interface PdfPreviewTarget {
  title: string
  pdfUrl?: string | null | undefined
  localMaterialId?: string | null | undefined
  pageCount?: number | null | undefined
  canDownload?: boolean | undefined
  onDownload?: (() => void) | undefined
}

interface PdfPreviewModalProps {
  target: PdfPreviewTarget
  onClose: () => void
}

function formatBytesCompact(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return ''
  if (sizeBytes < 1024) return `${sizeBytes} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
}

export function PdfPreviewModal({ target, onClose }: PdfPreviewModalProps): JSX.Element {
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [blobUrl, setBlobUrl] = useState<string | null>(null)
  const [sizeBytes, setSizeBytes] = useState<number>(0)
  const [errorText, setErrorText] = useState<string | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    let alive = true
    let createdUrl: string | null = null
    setState('loading')
    setErrorText(null)
    setSizeBytes(0)
    setBlobUrl(null)

    const load = async (): Promise<void> => {
      try {
        const result = target.localMaterialId
          ? await window.studynext.materials.readLocalPdf(target.localMaterialId)
          : target.pdfUrl
            ? await window.studynext.materials.fetchPdfPreview(target.pdfUrl)
            : null
        if (!alive) return
        if (!result || !result.bytes || result.bytes.byteLength === 0) {
          throw new Error('未能加载 PDF 文档内容')
        }
        const safeCopy = new Uint8Array(result.bytes.byteLength)
        safeCopy.set(result.bytes)
        const blob = new Blob([safeCopy], { type: 'application/pdf' })
        createdUrl = URL.createObjectURL(blob)
        setBlobUrl(createdUrl)
        setSizeBytes(result.sizeBytes)
        setState('ready')
      } catch (error) {
        if (!alive) return
        setErrorText(errorMessage(error))
        setState('error')
      }
    }

    void load()
    return () => {
      alive = false
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [target.localMaterialId, target.pdfUrl])

  const openExternal = (): void => {
    if (target.pdfUrl) {
      void window.studynext.app.openExternal(target.pdfUrl)
    }
  }

  return (
    <div
      className="modal-backdrop pdf-preview-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="pdf-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`PDF 预览：${target.title}`}
      >
        <header className="pdf-preview-header">
          <div className="pdf-preview-title-wrap">
            <span className="pdf-preview-icon" aria-hidden="true">
              <FileText size={16} />
            </span>
            <div className="pdf-preview-title-copy">
              <strong title={target.title}>{target.title}</strong>
              <span className="pdf-preview-meta">
                应用内只读 PDF 预览
                {target.pageCount ? ` · 共 ${target.pageCount} 页` : ''}
                {sizeBytes > 0 ? ` · ${formatBytesCompact(sizeBytes)}` : ''}
              </span>
            </div>
          </div>
          <div className="pdf-preview-actions">
            {target.canDownload && target.onDownload ? (
              <Button variant="secondary" size="sm" onClick={target.onDownload}>
                <Download size={13} /> 下载到本地
              </Button>
            ) : null}
            {target.pdfUrl ? (
              <Button variant="ghost" size="sm" onClick={openExternal}>
                <ExternalLink size={13} /> 系统浏览器打开
              </Button>
            ) : null}
            <button type="button" className="modal-close" aria-label="关闭预览" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </header>

        <div className="pdf-preview-body">
          {state === 'loading' ? (
            <div className="pdf-preview-state" role="status" aria-live="polite">
              <Loader2 size={22} className="spin" aria-hidden="true" />
              <strong>正在安全加载 PDF 文档…</strong>
              <span>文件将在应用内只读渲染，不跳出外部浏览器。</span>
            </div>
          ) : state === 'error' || !blobUrl ? (
            <div className="pdf-preview-state is-error" role="alert">
              <AlertTriangle size={22} aria-hidden="true" />
              <strong>应用内预览未能加载</strong>
              <span>{errorText ?? 'PDF 预览失败，请下载到本地或用系统浏览器打开。'}</span>
              <div className="pdf-preview-error-actions">
                {target.canDownload && target.onDownload ? (
                  <Button variant="primary" size="sm" onClick={target.onDownload}>
                    <Download size={13} /> 下载到本地
                  </Button>
                ) : null}
                {target.pdfUrl ? (
                  <Button variant="secondary" size="sm" onClick={openExternal}>
                    <ExternalLink size={13} /> 系统浏览器打开
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <iframe
              className="pdf-preview-frame"
              src={blobUrl}
              title={`PDF 预览：${target.title}`}
            />
          )}
        </div>
      </div>
    </div>
  )
}
