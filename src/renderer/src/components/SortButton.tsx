import type { SortDirection } from '@tanstack/react-table'

const SORT_ARROW: Record<SortDirection, string> = { asc: '↑', desc: '↓' }

// A table header's sort control. The arrow is for sight only: the header cell's aria-sort says it.
export function SortButton({
  sorted,
  onClick,
  children
}: {
  sorted: false | SortDirection
  onClick: ((event: unknown) => void) | undefined
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="flex items-center gap-1 rounded-[2px] outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onClick}
    >
      {children}
      {sorted && <span aria-hidden="true">{SORT_ARROW[sorted]}</span>}
    </button>
  )
}
