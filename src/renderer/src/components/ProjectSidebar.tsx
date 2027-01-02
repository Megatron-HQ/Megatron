import { CircleAlert, CircleCheck, EyeOff, FolderLock, FolderX, List } from 'lucide-react'
import { motion } from 'motion/react'
import {
  offeredProjectFilter,
  PROJECT_STATE_LABELS,
  projectFilterCounts,
  type ProjectFilter
} from '@/lib/project-view'
import { useElementGlideHighlight } from '@/lib/use-glide-highlight'
import { useWorkspaceProjects } from '@/lib/use-workspace-projects'
import { cn } from '@/lib/utils'

const NAV_ROW =
  'relative z-10 flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors'
const NAV_SELECTED = 'bg-accent-lime text-accent-lime-foreground'
const NAV_IDLE = 'text-muted-foreground hover:text-accent-foreground'

const FILTERS: { filter: ProjectFilter; label: string; Icon: typeof List }[] = [
  { filter: 'all', label: 'All projects', Icon: List },
  { filter: 'ready', label: PROJECT_STATE_LABELS.ready, Icon: CircleCheck },
  { filter: 'needs-access', label: PROJECT_STATE_LABELS['needs-access'], Icon: FolderLock },
  { filter: 'missing', label: PROJECT_STATE_LABELS.missing, Icon: FolderX },
  { filter: 'unavailable', label: PROJECT_STATE_LABELS.unavailable, Icon: CircleAlert },
  { filter: 'hidden', label: PROJECT_STATE_LABELS.hidden, Icon: EyeOff }
]

export function ProjectSidebar({
  filter,
  onFilterChange
}: {
  filter: ProjectFilter
  onFilterChange: (filter: ProjectFilter) => void
}): React.JSX.Element {
  const { list } = useWorkspaceProjects()
  const { containerRef, highlightRect, onItemHover, onMouseLeave, transition } =
    useElementGlideHighlight<HTMLElement>()
  const counts = projectFilterCounts(list?.projects ?? [])
  const active = offeredProjectFilter(filter, counts)

  return (
    <div className="flex w-[220px] shrink-0 flex-col">
      <div className="flex-1 overflow-y-auto px-2">
        <nav
          ref={containerRef}
          aria-label="Project filters"
          className="relative flex flex-col gap-0.5"
          onMouseLeave={onMouseLeave}
        >
          {highlightRect && (
            <motion.div
              className="pointer-events-none absolute z-0 rounded-md bg-accent"
              initial={false}
              animate={{ ...highlightRect }}
              transition={transition}
            />
          )}
          {FILTERS.filter((entry) => entry.filter === 'all' || counts[entry.filter] > 0).map(
            ({ filter: target, label, Icon }) => {
              const selected = active === target
              return (
                <button
                  key={target}
                  type="button"
                  aria-current={selected ? 'true' : undefined}
                  onClick={() => onFilterChange(target)}
                  onMouseEnter={(event) => onItemHover(event.currentTarget)}
                  className={cn(NAV_ROW, selected ? NAV_SELECTED : NAV_IDLE)}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  <span className="truncate">{label}</span>
                  {/* Until the list arrives, a 0 would claim there are none. */}
                  {list && (
                    <span
                      className={cn(
                        'ml-auto shrink-0 rounded px-1.5 py-0.2 font-mono text-[12px] tabular-nums',
                        selected
                          ? 'bg-accent-lime-foreground/15 text-accent-lime-foreground'
                          : 'bg-muted text-muted-foreground'
                      )}
                    >
                      {counts[target]}
                    </span>
                  )}
                </button>
              )
            }
          )}
        </nav>
      </div>
    </div>
  )
}
