import {
  Blocks,
  BrainCircuit,
  EyeOff,
  FolderGit2,
  FolderSearch,
  List,
  Plug,
  Webhook,
  Workflow
} from 'lucide-react'
import { motion } from 'motion/react'
import { ProjectName } from '@/components/ProjectName'
import {
  healthFilterCounts,
  offeredFilter,
  type HealthFilter,
  type HealthType
} from '@/lib/health-view'
import { useElementGlideHighlight } from '@/lib/use-glide-highlight'
import { useHealth } from '@/lib/use-health'
import { useProjectLabel } from '@/lib/use-project-label'
import { cn } from '@/lib/utils'

const NAV_ROW =
  'relative z-10 flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors'
const NAV_SELECTED = 'bg-accent-lime text-accent-lime-foreground'
const NAV_IDLE = 'text-muted-foreground hover:text-accent-foreground'

const TYPES: Record<HealthType, { label: string; Icon: typeof List }> = {
  skill: { label: 'Skills', Icon: BrainCircuit },
  agent: { label: 'Agents', Icon: Workflow },
  plugin: { label: 'Plugins', Icon: Blocks },
  mcp: { label: 'MCP servers', Icon: Plug },
  hook: { label: 'Hooks', Icon: Webhook },
  source: { label: 'Folders and scans', Icon: FolderSearch }
}

export function OverviewSidebar({
  filter,
  onFilterChange
}: {
  filter: HealthFilter
  onFilterChange: (filter: HealthFilter) => void
}): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const { data } = useHealth()
  const { containerRef, highlightRect, onItemHover, onMouseLeave, transition } =
    useElementGlideHighlight<HTMLElement>()
  const counts = healthFilterCounts(data?.findings ?? [])
  const active = offeredFilter(filter, counts)

  function row(
    key: string,
    target: HealthFilter,
    Icon: typeof List,
    label: React.ReactNode,
    count: number | null,
    selected: boolean
  ): React.JSX.Element {
    return (
      <button
        key={key}
        type="button"
        aria-current={selected ? 'page' : undefined}
        title={target.kind === 'project' ? target.path : undefined}
        onClick={() => onFilterChange(target)}
        onMouseEnter={(event) => onItemHover(event.currentTarget)}
        className={cn(NAV_ROW, selected ? NAV_SELECTED : NAV_IDLE)}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="flex min-w-0">{label}</span>
        {count !== null && (
          <span
            className={cn(
              'ml-auto shrink-0 rounded px-1.5 py-0.2 font-mono text-[12px] tabular-nums',
              selected
                ? 'bg-accent-lime-foreground/15 text-accent-lime-foreground'
                : 'bg-muted text-muted-foreground'
            )}
          >
            {count}
          </span>
        )}
      </button>
    )
  }

  return (
    <div className="flex w-[220px] shrink-0 flex-col">
      <div className="flex-1 overflow-y-auto px-2">
        <nav
          ref={containerRef}
          aria-label="Overview filters"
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
          {row(
            'all',
            { kind: 'all' },
            List,
            'Needs attention',
            // Until the report arrives, a 0 would claim that nothing does.
            data ? counts.all : null,
            active.kind === 'all'
          )}
          {counts.types.map(({ type, count }) =>
            row(
              type,
              { kind: 'type', type },
              TYPES[type].Icon,
              TYPES[type].label,
              count,
              active.kind === 'type' && active.type === type
            )
          )}
          {counts.projects.map(({ path, count }) => {
            const selected = active.kind === 'project' && active.path === path
            return row(
              path,
              { kind: 'project', path },
              FolderGit2,
              <ProjectName
                label={resolveProjectLabel(path)}
                prefixClassName={selected ? 'text-accent-lime-foreground' : undefined}
              />,
              count,
              selected
            )
          })}
          {counts.hidden > 0 &&
            row(
              'hidden',
              { kind: 'hidden' },
              EyeOff,
              'Hidden',
              counts.hidden,
              active.kind === 'hidden'
            )}
        </nav>
      </div>
    </div>
  )
}
