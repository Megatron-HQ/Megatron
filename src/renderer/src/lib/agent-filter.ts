import type { AgentActivityList, AgentRow, OtherAgentActivity } from '../../../shared/ipc'
import { isWithinProjectPath, normalizeProjectPath } from '../../../shared/project-path'
import { agentRef } from '../../../shared/resource'

// One line of the Agents list. A plugin installed twice brings the same agent in two files, and
// Claude Code records only its name, so both are one line.
export interface AgentListRow {
  key: string // agentRef
  agent: AgentRow
  files: string[]
  runs: number | null // null until the activity is read
  lastRunAt: string | null
}

export type AgentFilter =
  | { kind: 'all' }
  | { kind: 'user' }
  | { kind: 'projects'; projectPath?: string; exact?: boolean }
  | { kind: 'plugins' }

export type AgentFilterKind = AgentFilter['kind']

export function agentListRows(
  agents: AgentRow[],
  activity: AgentActivityList | undefined
): AgentListRow[] {
  const runsOf = new Map(activity?.agents.map((entry) => [entry.key, entry]))
  const rows = new Map<string, AgentListRow>()
  for (const agent of agents) {
    const { key } = agentRef(agent)
    const row = rows.get(key)
    if (row === undefined) {
      const ran = runsOf.get(key)
      rows.set(key, {
        key,
        agent,
        files: [agent.source_path],
        runs: activity === undefined ? null : (ran?.runs ?? 0),
        lastRunAt: ran?.lastRunAt ?? null
      })
    } else {
      row.files.push(agent.source_path)
      if (row.agent.status !== 'loaded' && agent.status === 'loaded') row.agent = agent
    }
  }
  return [...rows.values()]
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
