const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  ndash: '–',
  mdash: '—',
  middot: '·',
  times: '×'
}

export function decodeHtml(text: string): string {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole: string, entity: string) => {
    if (!entity.startsWith('#')) return ENTITIES[entity.toLowerCase()] ?? whole
    const hex = entity[1]?.toLowerCase() === 'x'
    const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
      ? String.fromCodePoint(code)
      : ''
  })
}

export function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
}

export function htmlText(html: string): string {
  return decodeHtml(stripNonContent(html).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/gu, ' ')
    .trim()
}

export function attr(tag: string, name: string): string {
  const attributes = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g
  for (const match of tag.matchAll(attributes)) {
    if (match[1]?.toLowerCase() === name.toLowerCase())
      return decodeHtml(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return ''
}

export interface HtmlCell {
  text: string
  lines: string[]
}

export function htmlTables(html: string): HtmlCell[][][] {
  return Array.from(
    stripNonContent(html).matchAll(/<table\b[^>]*>(.*?)<\/table\s*>/gis),
    ([, table]) => {
      const rows: HtmlCell[][] = []
      const carry = new Map<number, { cell: HtmlCell; left: number }>()
      for (const [, body] of (table ?? '').matchAll(/<tr\b[^>]*>(.*?)<\/tr\s*>/gis)) {
        const row: HtmlCell[] = []
        for (const [column, item] of carry) {
          row[column] = item.cell
          if (--item.left <= 0) carry.delete(column)
        }
        let column = 0
        for (const [opening, raw] of Array.from(
          (body ?? '').matchAll(/(<t[dh]\b[^>]*>)(.*?)<\/t[dh]\s*>/gis),
          (m) => [m[1], m[2]]
        )) {
          const text = htmlText(raw ?? '')
          const lines = (raw ?? '')
            .split(/<br\b[^>]*>|<\/(?:div|p|li)\s*>/gi)
            .map(htmlText)
            .filter(Boolean)
          const cell = { text, lines }
          const span = Math.min(30, Number(attr(opening ?? '', 'colspan')) || 1)
          const rowSpan = Math.min(30, Number(attr(opening ?? '', 'rowspan')) || 1)
          for (let n = 0; n < span && column < 100; n++) {
            while (row[column] && column < 100) column++
            if (column >= 100) break
            row[column] = cell
            if (rowSpan > 1) carry.set(column, { cell, left: rowSpan - 1 })
            column++
          }
        }
        if (row.length) rows.push(row)
      }
      return rows
    }
  )
}
