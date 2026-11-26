import { Fragment, useMemo, type JSX } from 'react'
import { CheckSquare, ExternalLink, Square } from 'lucide-react'
import { parseInlineMarkdown, parseMarkdown, type MarkdownInlineToken } from '@shared/markdown'

interface MarkdownViewProps {
  content: string
  onToggleCheckbox?: ((lineIndex: number) => void) | undefined
  readOnly?: boolean | undefined
  emptyPlaceholder?: string | undefined
}

function renderInline(tokens: readonly MarkdownInlineToken[], keyPrefix: string): JSX.Element[] {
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
        return <strong key={key}>{renderInline(token.children, key)}</strong>
      case 'em':
        return <em key={key}>{renderInline(token.children, key)}</em>
      case 'del':
        return <del key={key}>{renderInline(token.children, key)}</del>
      case 'link':
        return (
          <button
            key={key}
            type="button"
            className="md-link"
            title={token.href}
            onClick={() => void window.studynext?.app?.openExternal?.(token.href)}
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
  readOnly = false,
  emptyPlaceholder = '暂无正文内容，切换到「编辑」或「分栏」开始记录。'
}: MarkdownViewProps): JSX.Element {
  const blocks = useMemo(() => parseMarkdown(content), [content])

  if (blocks.length === 0) {
    return <p className="md-empty">{emptyPlaceholder}</p>
  }

  return (
    <div className="md-view">
      {blocks.map((block, index) => {
        const key = `b-${index}`
        switch (block.type) {
          case 'heading': {
            const inline = renderInline(parseInlineMarkdown(block.text), key)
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
                    {renderInline(parseInlineMarkdown(line), `${key}-l-${lineIdx}`)}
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
                    {renderInline(parseInlineMarkdown(line), `${key}-q-${lineIdx}`)}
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
                          {renderInline(parseInlineMarkdown(item.text), itemKey)}
                        </span>
                      </li>
                    )
                  }
                  return (
                    <li key={itemKey}>{renderInline(parseInlineMarkdown(item.text), itemKey)}</li>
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
                          {renderInline(parseInlineMarkdown(header), `${key}-h-${cellIdx}`)}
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
                              `${key}-r-${rowIdx}-c-${cellIdx}`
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
