import { isExternalConnectorId } from '@shared/platform-connector'
import type { DataSource } from '@shared/types'

/** 行内来源筛选：默认始终展示全部数据。 */
export type SourceFilter =
  | 'all'
  | 'chaoxing'
  | 'unipus'
  | 'jwxt'
  | 'yuketang'
  | 'canvas'
  | 'mooc'
  | 'zhihuishu'
  | 'ics_subscription'
  | 'local'

/** 行内筛选的默认值。 */
export const DEFAULT_SOURCE_FILTER: SourceFilter = 'all'

export const SOURCE_FILTER_OPTIONS: ReadonlyArray<{ value: SourceFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'chaoxing', label: '学习通' },
  { value: 'unipus', label: 'U校园' },
  { value: 'jwxt', label: '教务' },
  { value: 'yuketang', label: '雨课堂' },
  { value: 'canvas', label: 'Canvas' },
  { value: 'mooc', label: '中国大学MOOC' },
  { value: 'zhihuishu', label: '智慧树' },
  { value: 'ics_subscription', label: '日历订阅' },
  { value: 'local', label: '本地与导入' }
]

export interface SourceLike {
  readonly source?: DataSource | null | undefined
}

/** 数据是否来自 U校园 AI 版。 */
export function isUnipusSource(source: DataSource | null | undefined): boolean {
  return source === 'unipus'
}

/** 数据是否来自学校教务系统。 */
export function isJwxtSource(source: DataSource | null | undefined): boolean {
  return source === 'jwxt'
}

/** 列表中是否存在 U校园 数据。 */
export function hasUnipusItems(items: readonly SourceLike[]): boolean {
  return items.some((item) => isUnipusSource(item.source))
}

/** 列表中是否存在非 U校园 数据（学习通 / 教务 / 本地 / 导入 / 演示）。 */
export function hasNonUnipusItems(items: readonly SourceLike[]): boolean {
  return items.some((item) => !isUnipusSource(item.source))
}

export function sourceGroup(source: SourceLike['source']): Exclude<SourceFilter, 'all'> {
  if (
    source === 'chaoxing' ||
    source === 'unipus' ||
    source === 'jwxt' ||
    isExternalConnectorId(source)
  ) {
    return source
  }
  return 'local'
}

export function sourceGroupLabel(source: SourceLike['source']): string {
  return (
    SOURCE_FILTER_OPTIONS.find((option) => option.value === sourceGroup(source))?.label ??
    '本地与导入'
  )
}

export function sourceFilterOptions(items: readonly SourceLike[], active: SourceFilter) {
  const available = new Set(items.map((item) => sourceGroup(item.source)))
  return SOURCE_FILTER_OPTIONS.filter(
    ({ value }) =>
      value === 'all' ||
      available.has(value) ||
      (value === active && value !== 'jwxt' && !isExternalConnectorId(value))
  )
}

export function shouldShowSourceFilter(
  items: readonly SourceLike[],
  active: SourceFilter = 'all'
): boolean {
  return active !== 'all' || sourceFilterOptions(items, active).length > 2
}

export function matchesSourceFilter(
  source: DataSource | null | undefined,
  filter: SourceFilter
): boolean {
  return filter === 'all' || sourceGroup(source) === filter
}

/** 按来源筛选列表；`all` 时原样返回同一个数组引用，避免无谓重渲染。 */
export function filterBySource<T extends SourceLike>(
  items: readonly T[],
  filter: SourceFilter
): T[] {
  if (filter === 'all') return items as T[]
  return items.filter((item) => matchesSourceFilter(item.source, filter))
}
