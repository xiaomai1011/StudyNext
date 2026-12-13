import { Fragment, useCallback, useMemo, useState, type JSX } from 'react'
import { AlertTriangle, CheckSquare, ExternalLink, Square, X } from 'lucide-react'
import { openExternalLink } from '@shared/external-link'
import { parseInlineMarkdown, parseMarkdown, type MarkdownInlineToken } from '@shared/markdown'

interface MarkdownViewProps {
  content: string
  onToggleCheckbox?: ((lineIndex: number) => void) | undefined
  onExternalLinkError?: ((message: string) => void) | undefined
  readOnly?: boolean | undefined
  emptyPlaceholder?: string | undefined
}

function renderInline(
  tokens: readonly MarkdownInlineToken[],
  keyPrefix: string,
  onOpenLink: (href: string) => void
): JSX.Element[] {
  return tokens.map((token, index) => {
    const key = `${keyPrefix}-${index}`
    switch (token.type) {
      case 'text':
        return <Fragment key={key}>{token.text}</Fragment>
      case 'code':
        return (
          <code key={key} className="md-inline-code">
            {token.text}
          </code>
        )
      case 'strong':
        return <strong key={key}>{renderInline(token.children, key, onOpenLink)}</strong>
      case 'em':
        return <em key={key}>{renderInline(token.children, key, onOpenLink)}</em>
      case 'del':
        return <del key={key}>{renderInline(token.children, key, onOpenLink)}</del>
      case 'link':
        return (
          <button
            key={key}
            type="button"
            className="md-link"
            title={token.href}
            onClick={() => onOpenLink(token.href)}
          >
            <span>{token.label}</span>
            <ExternalLink size={11} aria-hidden="true" />
          </button>
        )
    }
  })
}

export function MarkdownView({
  content,
  onToggleCheckbox,
  onExternalLinkError,
  readOnly = false,
  emptyPlaceholder = '暂无正文内容，切换到「编辑」或「分栏」开始记录。'
}: MarkdownViewProps): JSX.Element {
  const blocks = useMemo(() => parseMarkdown(content), [content])
  const [externalLinkError, setExternalLinkError] = useState<string | null>(null)

  // 外部链接唤起失败不能静默：优先交给调用方 Toast，否则在正文顶部内联提示。
  const handleOpenLink = useCallback(
    (href: string): void => {
      void openExternalLink(window.studynext?.app?.openExternal, href).then((result) => {
        if (result.ok) return
        const message = result.message ?? '系统浏览器打开失败，请稍后重试或复制链接后手动打开。'
        if (onExternalLinkError) {
          onExternalLinkError(message)
          return
        }
        setExternalLinkError(message)
      })
    },
    [onExternalLinkError]
  )

  if (blocks.length === 0) {
    return <p className="md-empty">{emptyPlaceholder}</p>
  }

  return (
    <div className="md-view">
      {externalLinkError ? (
        <div className="md-external-alert" role="alert">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{externalLinkError}</span>
          <button
            type="button"
            className="md-external-alert-close"
            aria-label="关闭提示"
            onClick={() => setExternalLinkError(null)}
          >
            <X size={12} />
          </button>
        </div>
      ) : null}
      {blocks.map((block, index) => {
        const key = `b-${index}`
        switch (block.type) {
          case 'heading': {
            const inline = renderInline(parseInlineMarkdown(block.text), key, handleOpenLink)
            if (block.level === 1) return <h1 key={key}>{inline}</h1>
            if (block.level === 2) return <h2 key={key}>{inline}</h2>
            if (block.level === 3) return <h3 key={key}>{inline}</h3>
            return <h4 key={key}>{inline}</h4>
          }
          case 'paragraph': {
            const lines = block.text.split('\n')
            return (
              <p key={key}>
                {lines.map((line, lineIdx) => (
                  <Fragment key={`${key}-l-${lineIdx}`}>
                    {lineIdx > 0 ? <br /> : null}
                    {renderInline(parseInlineMarkdown(line), `${key}-l-${lineIdx}`, handleOpenLink)}
                  </Fragment>
                ))}
              </p>
            )
          }
          case 'code':
            return (
              <pre key={key} className="md-code-block" data-lang={block.lang || undefined}>
                <code>{block.code}</code>
              </pre>
            )
          case 'blockquote':
            return (
              <blockquote key={key} className="md-blockquote">
                {block.lines.map((line, lineIdx) => (
                  <p key={`${key}-q-${lineIdx}`}>
                    {renderInline(parseInlineMarkdown(line), `${key}-q-${lineIdx}`, handleOpenLink)}
                  </p>
                ))}
              </blockquote>
            )
          case 'hr':
            return <hr key={key} className="md-hr" />
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul'
            const hasTasks = block.items.some((item) => item.checked !== undefined)
            return (
              <ListTag key={key} className={hasTasks ? 'md-list md-task-list' : 'md-list'}>
                {block.items.map((item, itemIdx) => {
                  const itemKey = `${key}-i-${itemIdx}`
                  if (item.checked !== undefined) {
                    const interactive = Boolean(onToggleCheckbox) && !readOnly
                    return (
                      <li
                        key={itemKey}
                        className={item.checked ? 'md-task-item checked' : 'md-task-item'}
                      >
                        <button
                          type="button"
                          className="md-task-toggle"
                          disabled={!interactive}
                          aria-pressed={item.checked}
                          aria-label={item.checked ? '取消勾选此清单项' : '勾选此清单项'}
                          onClick={() => onToggleCheckbox?.(item.lineIndex)}
                        >
                          {item.checked ? (
                            <CheckSquare size={14} aria-hidden="true" />
                          ) : (
                            <Square size={14} aria-hidden="true" />
                          )}
                        </button>
                        <span className="md-task-label">
                          {renderInline(parseInlineMarkdown(item.text), itemKey, handleOpenLink)}
                        </span>
                      </li>
                    )
                  }
                  return (
                    <li key={itemKey}>
                      {renderInline(parseInlineMarkdown(item.text), itemKey, handleOpenLink)}
                    </li>
                  )
                })}
              </ListTag>
            )
          }
          case 'table':
            return (
              <div key={key} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>
                      {block.headers.map((header, cellIdx) => (
                        <th key={`${key}-h-${cellIdx}`}>
                          {renderInline(
                            parseInlineMarkdown(header),
                            `${key}-h-${cellIdx}`,
                            handleOpenLink
                          )}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rowIdx) => (
                      <tr key={`${key}-r-${rowIdx}`}>
                        {block.headers.map((_header, cellIdx) => (
                          <td key={`${key}-r-${rowIdx}-c-${cellIdx}`}>
                            {renderInline(
                              parseInlineMarkdown(row[cellIdx] ?? ''),
                              `${key}-r-${rowIdx}-c-${cellIdx}`,
                              handleOpenLink
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        }
      })}
    </div>
  )
}
