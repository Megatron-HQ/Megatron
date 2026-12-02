import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WhatsNewDot } from '@/components/whats-new/WhatsNewDot'
import { anchorProps } from '@/lib/whats-new'
import { SIDEBAR_SHORTCUT_ARIA, SIDEBAR_SHORTCUT_LABEL } from '@/lib/sidebar-shortcut'

interface AppBrandProps {
  // Collapsed and slid out over the sheet: the toggle pins it back instead of hiding it.
  floating: boolean
  onToggleSidebar: () => void
  toggleRef: React.RefObject<HTMLButtonElement | null>
}

// The sidebar's top row, level with the rail's logo slot (both h-14).
export function AppBrand({
  floating,
  onToggleSidebar,
  toggleRef
}: AppBrandProps): React.JSX.Element {
  const label = floating ? 'Pin sidebar' : 'Collapse sidebar'
  const Icon = floating ? PanelLeftOpen : PanelLeftClose

  return (
    <div className="flex h-14 shrink-0 items-center justify-between gap-2 pr-2 pl-4">
      <span className="text-sm font-semibold">Megatron</span>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={toggleRef}
            type="button"
            aria-label={label}
            aria-keyshortcuts={SIDEBAR_SHORTCUT_ARIA}
            onClick={onToggleSidebar}
            {...anchorProps('sidebar-toggle')}
            className="relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors duration-150 outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Icon aria-hidden="true" className="size-4" />
            <WhatsNewDot
              anchor="sidebar-toggle"
              className="pointer-events-none absolute top-1 right-1 ml-0"
            />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          {label} · {SIDEBAR_SHORTCUT_LABEL}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
