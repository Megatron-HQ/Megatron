import { Blocks, FolderGit2, LayoutDashboard, Power, SlidersHorizontal } from 'lucide-react'
import { EntityGlyph } from '@/components/EntityGlyph'
import { SOURCE_ICON, SYNCED_ICON } from '@/lib/source-icon'
import { getSkillDisplayName, getSourceDisplayName } from '@/lib/source-name'
import { projectRootForSkill } from '@/lib/source-filter'
import { useProjectLabel } from '@/lib/use-project-label'
import { ProjectName } from '@/components/ProjectName'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { mcpSourceLabel } from '@/lib/mcp-filter'
import { agentSourceLabel, agentState, isAgentOff, type AgentListRow } from '@/lib/agent-filter'
import type { McpServerRow, PluginRow, SkillRow } from '../../../shared/ipc'
import type { NavigationTarget } from '../../../shared/navigation-target'
import { pluginKey } from '../../../shared/resource'
import { shownProjects } from '@/lib/project-view'
import { useWorkspaceProjects } from '@/lib/use-workspace-projects'

interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  skills: SkillRow[]
  agents: AgentListRow[]
  plugins: PluginRow[]
  mcpServers: McpServerRow[]
  onOpenTarget: (target: NavigationTarget) => void
}

function DisabledNote(): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center text-[11px] text-muted-foreground">
      ·&nbsp;
      <Power className="mr-1 size-3! text-dormant" />
      Disabled
    </span>
  )
}

// Its own component, so the projects are read only while the palette is open.
function ProjectItems({
  onOpen
}: {
  onOpen: (target: NavigationTarget) => void
}): React.JSX.Element | null {
  const { list } = useWorkspaceProjects()
  const projects = shownProjects(list?.projects ?? [], 'all')
  if (projects.length === 0) return null
  return (
    <CommandGroup heading="Projects">
      {projects.map(({ id, label, path }) => (
        <CommandItem
          key={id}
          value={`${label} project ${path}`}
          onSelect={() => onOpen({ kind: 'project', id })}
        >
          <span className="flex w-7 shrink-0 justify-center">
            <FolderGit2 className="size-4!" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col">
            <ProjectName label={label} />
            <span className="truncate text-xs text-muted-foreground">{path}</span>
          </div>
        </CommandItem>
      ))}
    </CommandGroup>
  )
}

export function CommandPalette({
  open,
  onOpenChange,
  skills,
  agents,
  plugins,
  mcpServers,
  onOpenTarget
}: CommandPaletteProps): React.JSX.Element {
  const resolveProjectLabel = useProjectLabel()
  const openAndClose = (target: NavigationTarget): void => {
    onOpenTarget(target)
    onOpenChange(false)
  }
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Jump to skill, agent, plugin, or MCP server"
      description="Search projects, skills, agents, plugins, and MCP servers by name or description"
    >
      <CommandInput placeholder="Search skills, agents, plugins, MCP servers, projects..." />
      <CommandList>
        <CommandEmpty>
          <span role="status">Nothing found.</span>
        </CommandEmpty>
        <ProjectItems onOpen={openAndClose} />
        <CommandGroup heading="Plugins">
          {plugins.map((plugin) => (
            <CommandItem
              key={pluginKey(plugin.name, plugin.marketplace)}
              value={`${plugin.name} ${plugin.marketplace}`}
              onSelect={() =>
                openAndClose({
                  kind: 'plugin',
                  name: plugin.name,
                  marketplace: plugin.marketplace
                })
              }
            >
              {/* Same width as the skill rows' entity tile so both groups' text lines up;
                  plugins aren't an entity, so no tile. */}
              <span className="flex w-7 shrink-0 justify-center">
                <Blocks className="size-4!" />
              </span>
              <div className="flex flex-1 flex-col overflow-hidden">
                <div className="flex items-center gap-2">
                  <span className="truncate">{plugin.name}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    · {plugin.marketplace}
                  </span>
                </div>
              </div>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="MCP servers">
          {mcpServers.map((server) => (
            <CommandItem
              key={server.id}
              value={`${server.name} ${server.prefix} mcp ${mcpSourceLabel(server)}`}
              onSelect={() => openAndClose({ kind: 'mcp', serverId: server.id })}
            >
              <EntityGlyph entity="mcp" disabled={server.pluginDisabled} />
              <div className="flex flex-1 items-center gap-2 overflow-hidden">
                <span className="truncate">{server.name}</span>
                <span className="truncate text-[11px] text-muted-foreground">
                  · {mcpSourceLabel(server)}
                </span>
              </div>
            </CommandItem>
          ))}
        </CommandGroup>
        <CommandGroup heading="Agents">
          {agents.map((row) => {
            const { key, agent } = row
            const state = agentState(row)
            const sourceName = agentSourceLabel(agent, resolveProjectLabel)
            return (
              <CommandItem
                key={key}
                value={`${agent.name} ${agent.description ?? ''} agent ${sourceName} ${key}`}
                onSelect={() => openAndClose({ kind: 'agent', key })}
              >
                <EntityGlyph entity="agents" disabled={isAgentOff(row)} />
                <div className="flex flex-1 flex-col overflow-hidden">
                  <div className="flex items-center gap-2">
                    <span className="truncate">{agent.name}</span>
                    <span className="flex min-w-0 items-center text-[11px] text-muted-foreground">
                      ·&nbsp;
                      {agent.scope === 'project' ? (
                        <ProjectName label={sourceName} />
                      ) : (
                        <span className="truncate">{sourceName}</span>
                      )}
                    </span>
                    {/* Labels the neutral tile, so its state is never carried by color alone. */}
                    {state === 'skipped' && (
                      <span className="shrink-0 text-[11px] text-muted-foreground">· Skipped</span>
                    )}
                    {state === 'disabled' && <DisabledNote />}
                  </div>
                  {agent.description && (
                    <span className="truncate text-xs text-muted-foreground">
                      {agent.description}
                    </span>
                  )}
                </div>
              </CommandItem>
            )
          })}
        </CommandGroup>
        <CommandGroup heading="Skills">
          {skills.map((skill) => {
            const isSynced = skill.is_synced === 1
            const isDisabled = skill.disabled_reason !== null
            const Icon = isSynced ? SYNCED_ICON : SOURCE_ICON[skill.source_type]
            const sourceName =
              skill.source_type === 'project'
                ? resolveProjectLabel(projectRootForSkill(skill))
                : getSourceDisplayName(
                    skill.source_type,
                    skill.source_path,
                    skill.plugin_name,
                    isSynced
                  )
            return (
              <CommandItem
                key={skill.id}
                value={`${skill.name} ${skill.description ?? ''} ${sourceName} ${skill.plugin_name ?? ''}`}
                onSelect={() => openAndClose({ kind: 'skill', skillId: skill.id })}
              >
                <EntityGlyph entity="skills" disabled={isDisabled} />
                <div className="flex flex-1 flex-col overflow-hidden">
                  <div className="flex items-center gap-2">
                    <span className="truncate">
                      {getSkillDisplayName(skill.name, skill.source_type, skill.plugin_name)}
                    </span>
                    <span className="flex min-w-0 items-center text-[11px] text-muted-foreground">
                      ·&nbsp;
                      <Icon className="mr-1 size-3!" />
                      {skill.source_type === 'project' ? (
                        <ProjectName label={sourceName} />
                      ) : (
                        <span className="truncate">{sourceName}</span>
                      )}
                    </span>
                    {/* Labels the neutral tile, so "disabled" is never carried by color alone. */}
                    {isDisabled && <DisabledNote />}
                  </div>
                  {skill.description && (
                    <span className="truncate text-xs text-muted-foreground">
                      {skill.description}
                    </span>
                  )}
                </div>
              </CommandItem>
            )
          })}
        </CommandGroup>
        <CommandGroup heading="Go to">
          <CommandItem
            value="Overview needs attention health"
            onSelect={() => openAndClose({ kind: 'section', section: 'overview' })}
          >
            <span className="flex w-7 shrink-0 justify-center">
              <LayoutDashboard className="size-4!" />
            </span>
            <span>Overview</span>
          </CommandItem>
          <CommandItem
            value="Configuration settings permissions rules hooks"
            onSelect={() => openAndClose({ kind: 'section', section: 'configuration' })}
          >
            <span className="flex w-7 shrink-0 justify-center">
              <SlidersHorizontal className="size-4!" />
            </span>
            <span>Configuration</span>
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  )
}
