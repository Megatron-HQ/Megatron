import type {
  AgentActivityList,
  AgentRow,
  OtherAgentActivity,
  PluginRow
} from '../../../shared/ipc'
import { isWithinProjectPath, normalizeProjectPath } from '../../../shared/project-path'
import { agentRef, isInPluginInUse, pluginKey } from '../../../shared/resource'

// One line of the Agents list. A plugin installed twice brings the same agent in two files, and
// Claude Code records only its name, so both are one line.
export interface AgentListRow {
  key: string // agentRef
  agent: AgentRow // of a plugin's copies, the one in use
  files: string[] // that one's first
  pluginDisabled: boolean // everywhere
  runs: number | null // null until the activity is read
  lastRunAt: string | null
}

export type AgentFilter =
  | { kind: 'all' }
  | { kind: 'user' }
  | { kind: 'projects'; projectPath?: string; exact?: boolean }
  | { kind: 'plugins' }

export type AgentFilterKind = AgentFilter['kind']

// The copy Claude Code uses, else one it could load, else the first.
function shownCopy(copies: AgentRow[], plugins: PluginRow[]): AgentRow {
  const loaded = copies.filter(({ status }) => status === 'loaded')
  const inUse = (agent: AgentRow): boolean => isInPluginInUse(agent.source_path, plugins)
  return loaded.find(inUse) ?? copies.find(inUse) ?? loaded[0] ?? copies[0]
}

export function agentListRows(
  agents: AgentRow[],
  activity: AgentActivityList | undefined,
  plugins: PluginRow[] = []
): AgentListRow[] {
  const runsOf = new Map(activity?.agents.map((entry) => [entry.key, entry]))
  const disabledPlugins = new Set(
    plugins
      .filter(({ disabled_reason: reason }) => reason !== null)
      .map(({ name, marketplace }) => pluginKey(name, marketplace))
  )
  const copiesOf = new Map<string, AgentRow[]>()
  for (const agent of agents) {
    const { key } = agentRef(agent)
    copiesOf.set(key, [...(copiesOf.get(key) ?? []), agent])
  }
  return [...copiesOf].map(([key, copies]) => {
    const agent = copies.length === 1 ? copies[0] : shownCopy(copies, plugins)
    const ran = runsOf.get(key)
    return {
      key,
      agent,
      files: [agent, ...copies.filter((copy) => copy !== agent)].map((copy) => copy.source_path),
      pluginDisabled: agent.plugin !== null && disabledPlugins.has(agent.plugin),
      runs: activity === undefined ? null : (ran?.runs ?? 0),
      lastRunAt: ran?.lastRunAt ?? null
    }
  })
}

export type AgentState = 'disabled' | 'skipped' | 'not-checked' | 'settings-ignored'

// Null for an agent that loads as written.
export function agentState({ agent, pluginDisabled }: AgentListRow): AgentState | null {
  if (pluginDisabled) return 'disabled'
  if (agent.status === 'skipped') return 'skipped'
  // Megatron's own limit, which says nothing about what Claude Code does with the file.
  if (agent.status === 'unknown' || agent.problem === 'over-limit') return 'not-checked'
  return agent.problem === null ? null : 'settings-ignored'
}

// Its mark goes neutral, as a disabled skill's does.
export function isAgentOff(row: AgentListRow): boolean {
  const state = agentState(row)
  return state === 'disabled' || state === 'skipped'
}

function inProject({ project_path: own }: AgentRow, projectPath: string, exact: boolean): boolean {
  if (own === null) return false
  return exact
    ? normalizeProjectPath(own) === normalizeProjectPath(projectPath)
    : isWithinProjectPath(own, projectPath)
}

export function matchesAgentFilter({ agent }: AgentListRow, filter: AgentFilter): boolean {
  switch (filter.kind) {
    case 'all':
      return true
    case 'user':
      return agent.scope === 'user'
    case 'projects':
      return (
        agent.scope === 'project' &&
        (!filter.projectPath || inProject(agent, filter.projectPath, !!filter.exact))
      )
    case 'plugins':
      return agent.scope === 'plugin'
  }
}

export function agentFilterCounts(rows: AgentListRow[]): Record<AgentFilterKind, number> {
  const count = (filter: AgentFilter): number =>
    rows.filter((row) => matchesAgentFilter(row, filter)).length
  return {
    all: rows.length,
    user: count({ kind: 'user' }),
    projects: count({ kind: 'projects' }),
    plugins: count({ kind: 'plugins' })
  }
}

const FILTER_TITLE: Record<AgentFilterKind, string> = {
  all: 'All agents',
  user: 'User agents',
  projects: 'Project agents',
  plugins: 'Plugin agents'
}

export function agentFilterTitle(filter: AgentFilter): string {
  return FILTER_TITLE[filter.kind]
}

// A plugin by its name, a project by its label.
export function agentSourceLabel(
  { scope, plugin, project_path: projectPath }: AgentRow,
  projectLabel: (path: string) => string
): string {
  if (scope === 'plugin') return plugin?.slice(0, plugin.lastIndexOf('@')) ?? 'Plugin'
  if (scope === 'user') return 'User'
  return projectPath === null ? 'Project' : projectLabel(projectPath)
}

// Why a name's runs aren't counted on an agent's line.
export function otherRunText({ kind, candidates }: OtherAgentActivity): {
  label: string
  detail: string
} {
  switch (kind) {
    case 'built-in':
      return { label: 'Built into Claude Code', detail: 'Claude Code brings this agent itself.' }
    case 'no-file':
      return {
        label: 'File not found',
        detail:
          'Its file was renamed or deleted, or is somewhere Megatron doesn’t look, such as a folder without access.'
      }
    case 'unknown':
      return {
        label: 'Not known',
        detail: 'No file fits, and Claude Code didn’t record whether it was a built-in agent.'
      }
    case 'ambiguous':
      return {
        label: `One of ${candidates.length} agents`,
        detail:
          'More than one agent has this name, and Claude Code didn’t record which of them ran.'
      }
  }
}
