import { CircleHelp, CircleX, TriangleAlert } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { AgentRow } from '../../../shared/ipc'

// Null for an agent that loads as written. Overview and the detail page say what to do about it.
function statusOf({ status, problem }: AgentRow): {
  Icon: typeof CircleX
  iconClass: string
  label: string
  meaning: string
} | null {
  if (status === 'skipped')
    return {
      Icon: CircleX,
      iconClass: 'text-destructive',
      label: 'Skipped',
      meaning: 'Claude Code doesn’t load this agent.'
    }
  if (status === 'unknown')
    return {
      Icon: CircleHelp,
      iconClass: 'text-muted-foreground',
      label: 'Not checked',
      meaning: 'Its settings are too large for Megatron to read.'
    }
  if (problem === null) return null
  return {
    Icon: TriangleAlert,
    iconClass: 'text-warning',
    label: 'Settings not read',
    meaning: 'This agent loads without the settings at the top of its file.'
  }
}

export function AgentStatusBadge({ agent }: { agent: AgentRow }): React.JSX.Element | null {
  const status = statusOf(agent)
  if (status === null) return null
  const { Icon, iconClass, label, meaning } = status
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
