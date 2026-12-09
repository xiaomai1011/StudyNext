import type { DataSource } from '@shared/types'

/** 行内来源筛选：默认始终展示全部数据。 */
export type SourceFilter = 'all' | 'chaoxing' | 'unipus'

/** 行内筛选的默认值。 */
export const DEFAULT_SOURCE_FILTER: SourceFilter = 'all'

export const SOURCE_FILTER_OPTIONS: ReadonlyArray<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'chaoxing', label: '学习通' },
  { value: 'unipus', label: 'U校园' }
]

export interface SourceLike {
  readonly source?: DataSource | null | undefined
}

/** 数据是否来自 U校园 AI 版。 */
export function isUnipusSource(source: DataSource | null | undefined): boolean {
  return source === 'unipus'
}

/** 列表中是否存在 U校园 数据。 */
export function hasUnipusItems(items: readonly SourceLike[]): boolean {
  return items.some((item) => isUnipusSource(item.source))
}

/** 列表中是否存在非 U校园 数据（学习通 / 本地 / 导入 / 演示）。 */
export function hasNonUnipusItems(items: readonly SourceLike[]): boolean {
  return items.some((item) => !isUnipusSource(item.source))
}

/**
 * 只有当前列表同时包含 U校园 与非 U校园 数据时才展示行内来源筛选；
 * 未接入 U校园 时绝不渲染任何筛选控件。
 */
export function shouldShowSourceFilter(items: readonly SourceLike[]): boolean {
  return hasUnipusItems(items) && hasNonUnipusItems(items)
}

/**
 * 单条数据是否命中当前来源筛选。
 * - `all`：全部保留。
 * - `unipus`：仅 U校园。
 * - `chaoxing`：除 U校园 外的全部来源（学习通 / 本地 / 导入 / 演示）。
 */
export function matchesSourceFilter(
  source: DataSource | null | undefined,
  filter: SourceFilter
): boolean {
  if (filter === 'all') return true
  if (filter === 'unipus') return isUnipusSource(source)
  return !isUnipusSource(source)
}

/** 按来源筛选列表；`all` 时原样返回同一个数组引用，避免无谓重渲染。 */
export function filterBySource<T extends SourceLike>(
  items: readonly T[],
  filter: SourceFilter
): T[] {
  if (filter === 'all') return items as T[]
  return items.filter((item) => matchesSourceFilter(item.source, filter))
}
