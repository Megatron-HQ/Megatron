import { CircleHelp, CircleX, Power, TriangleAlert } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { agentState, type AgentListRow, type AgentState } from '@/lib/agent-filter'
import { cn } from '@/lib/utils'

// Overview and the detail page say what to do about it.
const STATUS: Record<
  AgentState,
  { Icon: typeof CircleX; iconClass: string; label: string; meaning: string }
> = {
  disabled: {
    Icon: Power,
    iconClass: 'text-dormant',
    label: 'Disabled',
    meaning: 'Claude Code doesn’t load this agent, because no plugin that is on has it.'
  },
  skipped: {
    Icon: CircleX,
    iconClass: 'text-destructive',
    label: 'Skipped',
    meaning: 'Claude Code doesn’t load this agent.'
  },
  'not-checked': {
    Icon: CircleHelp,
    iconClass: 'text-muted-foreground',
    label: 'Not checked',
    meaning: 'Its settings are too large for Megatron to read.'
  },
  'settings-ignored': {
    Icon: TriangleAlert,
    iconClass: 'text-warning',
    label: 'Settings not read',
    meaning: 'This agent loads without the settings at the top of its file.'
  }
}

export function AgentStatusBadge({ row }: { row: AgentListRow }): React.JSX.Element | null {
  const state = agentState(row)
  if (state === null) return null
  const { Icon, iconClass, label, meaning } = STATUS[state]
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0 cursor-default items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground select-none">
          <Icon aria-hidden="true" className={cn('size-3 shrink-0', iconClass)} />
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{meaning}</TooltipContent>
    </Tooltip>
  )
}
