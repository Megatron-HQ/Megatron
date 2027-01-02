import { Check, FolderGit2, Globe, ListChecks, ScrollText, Settings2, Webhook } from 'lucide-react'
import { motion } from 'motion/react'
import { ProjectName } from '@/components/ProjectName'
import { offeredProject, type ConfigPanel } from '@/lib/config-view'
import { useElementGlideHighlight } from '@/lib/use-glide-highlight'
import { useProjectLabel } from '@/lib/use-project-label'
import { cn } from '@/lib/utils'
import type { ProjectFolder } from '../../../shared/ipc'

const NAV_ROW =
  'relative z-10 flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring'
const NAV_SELECTED = 'bg-accent-lime text-accent-lime-foreground'
const NAV_IDLE = 'text-muted-foreground hover:text-accent-foreground'

const PANELS: readonly { panel: ConfigPanel; label: string; Icon: typeof Check }[] = [
  { panel: 'settings', label: 'Settings', Icon: Settings2 },
  { panel: 'permissions', label: 'Permissions', Icon: ListChecks },
  { panel: 'hooks', label: 'Hooks', Icon: Webhook },
  { panel: 'instructions', label: 'Instructions', Icon: ScrollText }
]

export function ConfigurationSidebar({
  panel,
  onPanelChange,
  projects,
  project,
  onProjectChange
}: {
  panel: ConfigPanel
  onPanelChange: (panel: ConfigPanel) => void
  projects: readonly ProjectFolder[]
  // Null for the user's own settings.
  project: string | null
  onProjectChange: (project: string | null) => void
}): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const { containerRef, highlightRect, onItemHover, onMouseLeave, transition } =
    useElementGlideHighlight<HTMLDivElement>()
  const chosen = offeredProject(project, projects)
  const choices = projects
    .map(({ path }) => ({ path, label: resolveProjectLabel(path) }))
    .sort((a, b) => a.label.localeCompare(b.label))

  function projectRow(
    path: string | null,
    Icon: typeof Check,
    label: React.ReactNode
  ): React.JSX.Element {
    const selected = chosen === path
    return (
      <button
        key={path ?? 'own'}
        type="button"
        aria-pressed={selected}
        title={path ?? undefined}
        onClick={() => onProjectChange(path)}
        onMouseEnter={(event) => onItemHover(event.currentTarget)}
        className={cn(NAV_ROW, selected ? 'text-foreground' : NAV_IDLE)}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        <span className="flex min-w-0">{label}</span>
        {selected && <Check aria-hidden="true" className="ml-auto size-4 shrink-0" />}
      </button>
    )
  }

  return (
    <div className="flex w-[220px] shrink-0 flex-col">
      <div className="flex-1 overflow-y-auto px-2 pb-2">
        <div
          ref={containerRef}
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
          <nav aria-label="Configuration panels" className="flex flex-col gap-0.5">
            {PANELS.map(({ panel: item, label, Icon }) => (
              <button
                key={item}
                type="button"
                aria-current={panel === item ? 'page' : undefined}
                onClick={() => onPanelChange(item)}
                onMouseEnter={(event) => onItemHover(event.currentTarget)}
                className={cn(NAV_ROW, panel === item ? NAV_SELECTED : NAV_IDLE)}
              >
                <Icon aria-hidden="true" className="size-4 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
          <div
            role="group"
            aria-labelledby="configuration-projects"
            className="mt-4 flex flex-col gap-0.5"
          >
            <h3
              id="configuration-projects"
              className="px-2 pb-1 text-[11px] font-medium text-muted-foreground"
            >
              Show settings for
            </h3>
            {projectRow(null, Globe, 'Every project')}
            {choices.map(({ path, label }) =>
              projectRow(path, FolderGit2, <ProjectName label={label} />)
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
