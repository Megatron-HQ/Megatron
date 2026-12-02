import { BarChart3, Blocks, BrainCircuit, Globe, List, PanelLeftOpen, Plug } from 'lucide-react'
import appIcon from '../../../../../../build/icon-source/icon.svg'

const RAIL_ICONS = [BrainCircuit, Blocks, Plug, BarChart3]
const SIDEBAR_ROWS = [
  { label: 'All skills', Icon: List },
  { label: 'Global', Icon: Globe }
]

// A miniature of the collapsed shell: the rail, the sidebar slid out over the sheet, and the
// toggle beside the wordmark that pins it back. Layout only, so it needs none of the user's data.
export function SidebarCollapsePreview(): React.JSX.Element {
  return (
    <div className="frame-surface relative flex h-full overflow-hidden rounded-sm bg-frame">
      <div className="z-10 flex w-9 shrink-0 flex-col items-center gap-1 border-r border-border bg-frame">
        <div className="flex h-8 items-center">
          <img src={appIcon} alt="" className="size-4" draggable={false} />
        </div>
        {RAIL_ICONS.map((Icon, index) => (
          <span
            key={index}
            className={
              index === 0
                ? 'flex size-6 items-center justify-center rounded-sm bg-muted text-foreground'
                : 'flex size-6 items-center justify-center text-muted-foreground'
            }
          >
            <Icon className="size-3.5" />
          </span>
        ))}
      </div>
      <div className="flex-1 p-1.5">
        <div className="flex h-full flex-col gap-1.5 rounded-md border border-border bg-background p-2 pl-[8.5rem]">
          {[0.9, 0.7, 0.8, 0.5].map((width) => (
            <div
              key={width}
              className="h-2 rounded-sm bg-muted"
              style={{ width: `${width * 100}%` }}
            />
          ))}
        </div>
      </div>
      <div className="absolute inset-y-0 left-9 z-20 flex w-32 flex-col border-r border-border bg-frame shadow-lg">
        <div className="flex h-8 items-center justify-between pr-1 pl-2">
          <span className="text-[11px] font-semibold">Megatron</span>
          <span className="flex size-5 items-center justify-center rounded-sm bg-muted text-foreground">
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
    </div>
  )
}
