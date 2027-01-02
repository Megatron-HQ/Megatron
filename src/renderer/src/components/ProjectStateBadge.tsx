import { CircleAlert, CircleCheck, EyeOff, FolderLock, FolderX } from 'lucide-react'
import { PROJECT_STATE_LABELS } from '@/lib/project-view'
import { cn } from '@/lib/utils'
import type { ProjectState } from '../../../shared/project-workspace'

const STATE: Record<ProjectState, { Icon: typeof EyeOff; iconClass: string }> = {
  ready: { Icon: CircleCheck, iconClass: 'text-success' },
  'needs-access': { Icon: FolderLock, iconClass: 'text-warning' },
  missing: { Icon: FolderX, iconClass: 'text-warning' },
  unavailable: { Icon: CircleAlert, iconClass: 'text-warning' },
  hidden: { Icon: EyeOff, iconClass: 'text-muted-foreground' }
}

export function ProjectStateBadge({ state }: { state: ProjectState }): React.JSX.Element {
  const { Icon, iconClass } = STATE[state]
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-foreground select-none">
      <Icon aria-hidden="true" className={cn('size-3 shrink-0', iconClass)} />
      {PROJECT_STATE_LABELS[state]}
    </span>
  )
}
