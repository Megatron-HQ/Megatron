import { BarChart3, Blocks, BrainCircuit, List, PanelLeftOpen, Plug, User } from 'lucide-react'
import appIcon from '../../../../../../build/icon-source/icon.svg'

const ACTIVE_INDEX = 0
const HOVERED_INDEX = 1
const RAIL_ICONS = [BrainCircuit, Blocks, Plug, BarChart3]
const SIDEBAR_ROWS = [
  { label: 'All Plugins', Icon: List },
  { label: 'User', Icon: User }
]

function railIconClass(index: number): string {
  const base = 'flex size-6 items-center justify-center rounded-sm'
  if (index === ACTIVE_INDEX) return `${base} bg-muted text-foreground`
  if (index === HOVERED_INDEX) return `${base} bg-accent text-foreground`
  return `${base} text-muted-foreground`
}

// A miniature of the collapsed shell with Plugins hovered on the rail: its sidebar is out, pushing
// the sheet aside, and the toggle beside the wordmark pins it. Layout only, so it needs none of
// the user's data.
export function SidebarCollapsePreview(): React.JSX.Element {
  return (
    <div className="frame-surface flex h-full overflow-hidden rounded-sm bg-frame">
      <div className="flex w-9 shrink-0 flex-col items-center gap-1 border-r border-border">
        <div className="flex h-8 items-center">
          <img src={appIcon} alt="" className="size-4" draggable={false} />
        </div>
        {RAIL_ICONS.map((Icon, index) => (
          <span key={index} className={railIconClass(index)}>
            <Icon className="size-3.5" />
          </span>
        ))}
      </div>
      <div className="flex w-28 shrink-0 flex-col">
        <div className="flex h-8 items-center justify-between pr-1 pl-2">
          <span className="text-[11px] font-semibold">Megatron</span>
          <span className="flex size-5 items-center justify-center rounded-sm text-muted-foreground">
            <PanelLeftOpen className="size-3" />
          </span>
        </div>
        <div className="flex flex-col gap-0.5 px-1">
          {SIDEBAR_ROWS.map(({ label, Icon }, index) => (
            <span
              key={label}
              className={
                index === 0
                  ? 'flex h-5 items-center gap-1.5 rounded-sm bg-accent-lime px-1.5 text-[10px] text-accent-lime-foreground'
                  : 'flex h-5 items-center gap-1.5 px-1.5 text-[10px] text-muted-foreground'
              }
            >
              <Icon className="size-3" />
              {label}
            </span>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 py-1.5 pr-1.5">
        <div className="flex h-full flex-col gap-1.5 rounded-md border border-border bg-background p-2">
          {[0.9, 0.7, 0.8, 0.5].map((width) => (
            <div
              key={width}
              className="h-2 rounded-sm bg-muted"
              style={{ width: `${width * 100}%` }}
            />
          ))}
        </div>
      </div>
    </div>
  )
}
