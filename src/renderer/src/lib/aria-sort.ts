import type { SortDirection } from '@tanstack/react-table'

const ARIA_SORT = { asc: 'ascending', desc: 'descending' } as const

export function ariaSort(sorted: false | SortDirection): 'ascending' | 'descending' | 'none' {
  return sorted === false ? 'none' : ARIA_SORT[sorted]
}
