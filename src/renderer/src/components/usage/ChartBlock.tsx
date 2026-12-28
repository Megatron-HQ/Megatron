import { useId, type ReactNode } from 'react'

// A section's chart block: the 11px uppercase label (DESIGN.md `label-column`) over its content,
// with a quiet centered fallback when the window has nothing to show.
export function ChartBlock({
  label,
  labelAdornment,
  empty,
  emptyMessage,
  children
}: {
  label: string
  // Inline after the label, e.g. a What's new dot; absent, the label renders exactly as before.
  labelAdornment?: ReactNode
  empty?: boolean
  emptyMessage?: string
  children: ReactNode
}): React.JSX.Element {
  const labelId = useId()
  return (
    // Relative, so a chart's screen-reader summary stays inside the panel's scroll area.
    <div role="group" aria-labelledby={labelId} className="relative flex flex-col gap-2">
      <h3
        id={labelId}
        className="text-[11px] font-medium uppercase tracking-[0.04em] text-muted-foreground"
      >
        {label}
        {labelAdornment}
      </h3>
      {empty ? (
        <div className="flex h-[72px] items-center justify-center text-[13px] text-muted-foreground">
          {emptyMessage}
        </div>
      ) : (
        children
      )}
    </div>
  )
}
