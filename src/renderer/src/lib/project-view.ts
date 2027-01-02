import type { HealthFinding, HealthReport, HealthTarget } from '../../../shared/health'
import type {
  AgentRow,
  McpServerRow,
  PluginRow,
  ProjectActivityList,
  SkillRow
} from '../../../shared/ipc'
import type { NavigationTarget } from '../../../shared/navigation-target'
import { normalizeProjectPath } from '../../../shared/project-path'
import {
  isReadFully,
  projectFindings,
  type ProjectPluginState,
  type ProjectState,
  type ResourceSplit,
  type WorkspaceProject
} from '../../../shared/project-workspace'
import { agentRef, pluginKey } from '../../../shared/resource'
import type { UsageProjectCatalog } from '../../../shared/usage-projects'
import { agentSourceLabel, agentState, type AgentListRow } from './agent-filter'
import { mcpSourceLabel } from './mcp-filter'
import { projectDisplayLabels } from './project-tree'
import { getSkillDisplayName, getSourceDisplayName } from './source-name'

export type ProjectFilter = 'all' | ProjectState

const PROJECT_STATES: ProjectState[] = ['ready', 'needs-access', 'missing', 'unavailable', 'hidden']

export const PROJECT_STATE_LABELS: Record<ProjectState, string> = {
  ready: 'Ready',
  'needs-access': 'Needs access',
  missing: 'Not found',
  unavailable: 'Can’t be read',
  hidden: 'Hidden'
}

export function labelProjects(projects: WorkspaceProject[]): WorkspaceProject[] {
  const namesakes = new Map<string, number>()
  for (const { label } of projects)
    namesakes.set(label.toLowerCase(), (namesakes.get(label.toLowerCase()) ?? 0) + 1)
  const isShared = ({ label }: WorkspaceProject): boolean => namesakes.get(label.toLowerCase())! > 1
  const unique = projectDisplayLabels(projects.filter(isShared).map(({ path }) => path))
  return projects.map((project) => ({
    ...project,
    label: unique.get(normalizeProjectPath(project.path)) ?? project.label
  }))
}

// Hidden projects show only where the user asks for them.
export function shownProjects(
  projects: WorkspaceProject[],
  filter: ProjectFilter
): WorkspaceProject[] {
  return projects.filter(({ state }) => (filter === 'all' ? state !== 'hidden' : state === filter))
}

export type ProjectFilterCounts = Record<ProjectFilter, number>

export function projectFilterCounts(projects: WorkspaceProject[]): ProjectFilterCounts {
  const filters: ProjectFilter[] = ['all', ...PROJECT_STATES]
  return Object.fromEntries(
    filters.map((filter) => [filter, shownProjects(projects, filter).length])
  ) as ProjectFilterCounts
}

export function offeredProjectFilter(
  filter: ProjectFilter,
  counts: ProjectFilterCounts
): ProjectFilter {
  return counts[filter] > 0 ? filter : 'all'
}

export const isOpenFinding = ({ dismissal }: HealthFinding): boolean => dismissal === null

export interface ProjectListRow {
  project: WorkspaceProject
  // Null when nobody can say: the report isn't here yet, or it may have missed something.
  problems: number | null
  lastActiveAt: string | null
  // The project that counts its usage, when the user combined them: the time above is both's.
  countedWith: string | null
}

// Whether a problem that isn't listed would have been.
export function isCheckedForProblems(
  project: WorkspaceProject,
  catalog: UsageProjectCatalog,
  { omittedFindings, problemGaps }: HealthReport
): boolean {
  return omittedFindings === 0 && isReadFully(project, catalog, problemGaps)
}

export function projectListRows(
  projects: WorkspaceProject[],
  catalog: UsageProjectCatalog,
  health: HealthReport | undefined,
  activity: ProjectActivityList | undefined
): ProjectListRow[] {
  const problems = health?.findings.filter(
    (finding) => isOpenFinding(finding) && finding.severity !== 'info'
  )
  const lastActive = new Map(activity?.projects.map(({ id, lastActiveAt }) => [id, lastActiveAt]))
  const time = ({ lastActiveAt }: ProjectListRow): number =>
    lastActiveAt === null ? -Infinity : Date.parse(lastActiveAt)
  const countProblems = (project: WorkspaceProject): number | null => {
    if (!health || !problems) return null
    const count = projectFindings(project, catalog, problems).length
    return count > 0 || isCheckedForProblems(project, catalog, health) ? count : null
  }
  const labels = new Map(catalog.projects.map(({ id, label }) => [id, label]))
  return projects
    .map((project) => ({
      project,
      problems: countProblems(project),
      lastActiveAt: lastActive.get(project.usageProjectId) ?? null,
      countedWith:
        project.usageProjectId === project.id ? null : (labels.get(project.usageProjectId) ?? null)
    }))
    .sort((a, b) =>
      time(a) === time(b) ? a.project.label.localeCompare(b.project.label) : time(b) - time(a)
    )
}

// A finding shared by several projects names the first one's hooks.
export function findingTargetIn(
  { target, projectPaths }: HealthFinding,
  { path, worktrees }: WorkspaceProject
): HealthTarget {
  if (target.kind !== 'hooks' || target.project === null) return target
  const seenIn = new Set(projectPaths.map(normalizeProjectPath))
  const checkout = [path, ...worktrees.map((tree) => tree.path)].find((folder) =>
    seenIn.has(normalizeProjectPath(folder))
  )
  return checkout === undefined ? target : { kind: 'hooks', project: checkout }
}

export type ResourceNote = 'off-here' | 'disabled' | 'skipped' | 'unknown'

const rowKey = ({ name, marketplace }: PluginRow): string => pluginKey(name, marketplace)

// By plugin key, only for plugins with something to say.
export function pluginNotes(
  plugins: PluginRow[],
  stateOf: (plugin: string) => ProjectPluginState
): Map<string, ResourceNote> {
  const noteOf = (plugin: PluginRow): ResourceNote | null => {
    const ownCopy = plugin.installs.find(({ scope }) => scope === 'user')
    const isOffForUser = ownCopy !== undefined && ownCopy.disabled_reason !== null
    switch (stateOf(rowKey(plugin))) {
      case 'on':
        return null
      case 'unknown':
        return 'unknown'
      case 'off':
        return isOffForUser ? 'disabled' : 'off-here'
      case 'not-set':
        return isOffForUser ? 'disabled' : null
    }
  }
  return new Map(
    plugins.flatMap((plugin) => {
      const note = noteOf(plugin)
      return note === null ? [] : [[rowKey(plugin), note] as const]
    })
  )
}

export interface ResourceItem {
  key: string
  name: string
  source: string
  note: ResourceNote | null
  target: NavigationTarget
}

export interface ResourceGroup {
  kind: 'skills' | 'agents' | 'plugins' | 'mcp'
  items: ResourceItem[]
}

// A plugin installed twice brings an agent in two files. The row holds the copy the user's own setup
// runs; this project may run the other one.
export function projectAgentRows(
  rows: AgentListRow[],
  { own, inherited }: ResourceSplit<AgentRow>
): ResourceSplit<AgentListRow> {
  const copiesByKey = (agents: AgentRow[]): Map<string, AgentRow> => {
    const copies = new Map<string, AgentRow>()
    for (const agent of agents) {
      const { key } = agentRef(agent)
      if (!copies.has(key) || (copies.get(key)!.status !== 'loaded' && agent.status === 'loaded'))
        copies.set(key, agent)
    }
    return copies
  }
  const ownCopies = copiesByKey(own)
  const inheritedCopies = copiesByKey(inherited)
  const rowsWith = (copies: Map<string, AgentRow>): AgentListRow[] =>
    rows.flatMap((row) => {
      const agent = copies.get(row.key)
      return agent ? [{ ...row, agent }] : []
    })
  return {
    own: rowsWith(ownCopies),
    inherited: rowsWith(inheritedCopies).filter(({ key }) => !ownCopies.has(key))
  }
}

export interface ListedResources {
  skills: SkillRow[]
  agents: AgentListRow[]
  plugins: PluginRow[]
  mcpServers: McpServerRow[]
}

export function resourceGroups(
  { skills, agents, plugins, mcpServers }: ListedResources,
  notes: ReadonlyMap<string, ResourceNote>,
  // Every plugin the project uses: one listed as its own can share a server with the user’s.
  knownPlugins: PluginRow[] = plugins
): ResourceGroup[] {
  const pluginKeys = new Set(knownPlugins.map(rowKey))
  const pluginAt = new Map(
    knownPlugins.flatMap((plugin) =>
      plugin.installs.map(
        ({ install_path: folder }) => [normalizeProjectPath(folder), rowKey(plugin)] as const
      )
    )
  )
  // A plugin's own row says that its state isn't known; repeating it on all it brings is noise.
  const noteFrom = (plugin: string): ResourceNote | null => {
    const note = notes.get(plugin) ?? null
    return note === 'unknown' ? null : note
  }
  // The plugin's state here decides, and only without one does the user's own setting.
  const ofPlugin = (plugin: string | null | undefined, isOff: boolean): ResourceNote | null =>
    plugin && pluginKeys.has(plugin) ? noteFrom(plugin) : isOff ? 'disabled' : null

  const skillItems = skills.map((skill): ResourceItem => {
    const { id, name, source_type: type, source_path: path, plugin_name: plugin } = skill
    return {
      key: `skill:${id}`,
      name: getSkillDisplayName(name, type, plugin),
      source:
        type === 'project'
          ? 'Project'
          : type === 'global' && skill.is_synced !== 1
            ? 'User'
            : getSourceDisplayName(type, path, plugin, skill.is_synced === 1),
      note: ofPlugin(type === 'plugin' ? plugin : null, skill.disabled_reason !== null),
      target: { kind: 'skill', skillId: id }
    }
  })
  const agentItems = agents.map((row): ResourceItem => {
    const isSkipped = agentState({ ...row, pluginOff: false }) === 'skipped'
    return {
      key: `agent:${row.key}`,
      name: row.agent.name,
      source: agentSourceLabel(row.agent, () => 'Project'),
      note: ofPlugin(row.agent.plugin, row.pluginOff) ?? (isSkipped ? 'skipped' : null),
      target: { kind: 'agent', key: row.key }
    }
  })
  const pluginItems = plugins.map((plugin): ResourceItem => {
    const { name, marketplace } = plugin
    return {
      key: `plugin:${rowKey(plugin)}`,
      name,
      source: marketplace,
      note: notes.get(rowKey(plugin)) ?? null,
      target: { kind: 'plugin', name, marketplace }
    }
  })
  const serverItems = mcpServers.map((server): ResourceItem => {
    const plugin = server.installPaths
      .map((folder) => pluginAt.get(normalizeProjectPath(folder)))
      .find((key) => key !== undefined)
    return {
      key: `mcp:${server.id}`,
      name: server.name,
      source: mcpSourceLabel(server),
      note: ofPlugin(plugin, server.pluginDisabled),
      target: { kind: 'mcp', serverId: server.id }
    }
  })

  const groups: ResourceGroup[] = [
    { kind: 'skills', items: skillItems },
    { kind: 'agents', items: agentItems },
    { kind: 'plugins', items: pluginItems },
    { kind: 'mcp', items: serverItems }
  ]
  return groups
    .filter(({ items }) => items.length > 0)
    .map(({ kind, items }) => ({
      kind,
      items: items.sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { numeric: true }) ||
          a.source.localeCompare(b.source)
      )
    }))
}

// What to say beside the project's own lists, so that an empty one is never read as "has nothing"
// unless everything was read. Null when they speak for themselves.
export function projectNote(
  { state }: WorkspaceProject,
  { isComplete, scanning, ownCount }: { isComplete: boolean; scanning: boolean; ownCount: number }
): string | null {
  const isEmpty = ownCount === 0
  switch (state) {
    case 'needs-access':
      return isEmpty
        ? 'Megatron can’t read this folder, so it can’t say what the project has.'
        : 'Megatron can’t read this folder, so the project may have more.'
    case 'missing':
    case 'unavailable':
      return isEmpty
        ? state === 'missing'
          ? 'Megatron has nothing saved about what this project had.'
          : 'Megatron can’t read this folder right now, so it can’t say what the project has.'
        : 'This is what Megatron last knew about it.'
    case 'hidden':
      return 'Megatron doesn’t look into hidden projects.'
    case 'ready':
      if (isComplete)
        return isEmpty
          ? 'This project has no skills, agents, plugins or MCP servers of its own.'
          : null
      if (scanning) return isEmpty ? 'Checking…' : null
      return 'Megatron couldn’t read everything here, so something may be missing from these lists.'
  }
}
