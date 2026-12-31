import type Database from 'better-sqlite3'
import type {
  AgentActivity,
  AgentActivityList,
  AgentRow,
  AgentRunDetail,
  AgentTally,
  OtherAgentActivity
} from '../../shared/ipc'
import type { ProjectIdentity } from '../../shared/project-identity'
import { isWithinProjectPath } from '../../shared/project-path'
import { agentProjectFolder, agentRef } from '../../shared/resource'
import { groupProjectCounts } from '../../shared/usage-projects'
import { listAgents } from './agents'
import { agentRunsSince, knownAgentResponsesSql, knownSubagentRunsSql } from './known-calls'

// Which definition each agent run belongs to (docs/agents.md, Activity). Worked out when read, from
// the name Claude Code recorded: a file can be renamed, moved or deleted after it ran.

interface AgentRun {
  agent_id: string
  session_id: string
  project: string
  cwd: string | null
  agent_name: string
  is_built_in: 0 | 1 | null
  started_at: string
}

type RunOwner =
  | { kind: 'agent'; key: string }
  // 'unknown': no file fits, and whether it was built in wasn't recorded.
  | { kind: 'built-in' | 'no-file' | 'unknown' }
  // More than one agent fits, and nothing recorded says which ran.
  | { kind: 'ambiguous'; candidates: string[] }

const MAX_RECENT_RUNS = 10

// Only for a run whose transcript doesn't say. A name missing here reads as unknown.
const BUILT_IN_AGENTS = new Set(['general-purpose', 'Explore', 'Plan', 'web-fetch'])

const keysOf = (agents: AgentRow[]): string[] => [
  ...new Set(agents.map((agent) => agentRef(agent).key))
]

// A plugin agent runs as `<plugin>:<name>`, without the marketplace.
function calledName(agent: AgentRow): string {
  if (agent.scope !== 'plugin' || agent.plugin === null) return agent.name
  return `${agent.plugin.slice(0, agent.plugin.lastIndexOf('@'))}:${agent.name}`
}

function closestProjectAgents(agents: AgentRow[], path: string): AgentRow[] {
  const enclosing = agents
    .map((agent) => ({ agent, folder: agentProjectFolder(agent) }))
    .filter(({ folder }) => isWithinProjectPath(path, folder))
  const deepest = Math.max(...enclosing.map(({ folder }) => folder.length))
  return enclosing.filter(({ folder }) => folder.length === deepest).map(({ agent }) => agent)
}

// Claude Code's precedence: the closest project folder, then the user's. No plugin agent shares a
// name with either, since only a plugin's holds a `:`.
function winningAgents(named: AgentRow[], project: string, identity: ProjectIdentity): AgentRow[] {
  const inScope = (scope: AgentRow['scope']): AgentRow[] =>
    named.filter((agent) => agent.scope === scope)
  const checkout = identity.checkoutOf(project)?.path
  for (const path of checkout === undefined ? [project] : [project, checkout]) {
    const closest = closestProjectAgents(inScope('project'), path)
    if (closest.length > 0) return closest
  }
  const own = inScope('user')
  return own.length > 0 ? own : inScope('plugin')
}

function ownerOf(run: AgentRun, named: AgentRow[], identity: ProjectIdentity): RunOwner {
  if (run.is_built_in === 1) return { kind: 'built-in' }
  // A file Claude Code skips today may have worked when it ran, but one it loads comes first.
  for (const agents of [
    named.filter(({ status }) => status !== 'skipped'),
    named.filter(({ status }) => status === 'skipped')
  ]) {
    // A session can move to another folder, and which of the two its agents came from isn't recorded.
    const folders = [...new Set([run.project, run.cwd ?? run.project])]
    const [key, ...rest] = keysOf(
      folders.flatMap((folder) => winningAgents(agents, folder, identity))
    )
    if (key === undefined) continue
    return rest.length === 0
      ? { kind: 'agent', key }
      : { kind: 'ambiguous', candidates: [key, ...rest] }
  }
  if (run.is_built_in === 0) return { kind: 'no-file' }
  return { kind: BUILT_IN_AGENTS.has(run.agent_name) ? 'built-in' : 'unknown' }
}

function tally(runs: AgentRun[]): AgentTally {
  return {
    runs: runs.length,
    sessions: new Set(runs.map((run) => run.session_id)).size,
    lastRunAt: runs.reduce((last, run) => (run.started_at > last ? run.started_at : last), '')
  }
}

interface RunGroup {
  owner: RunOwner
  name: string
  runs: AgentRun[]
}

// The known runs, one group for each agent, and one for each other name.
function groupRuns(db: Database.Database, identity: ProjectIdentity): RunGroup[] {
  const agentsByName = new Map<string, AgentRow[]>()
  for (const agent of listAgents(db)) {
    const name = calledName(agent)
    agentsByName.set(name, [...(agentsByName.get(name) ?? []), agent])
  }
  const groups = new Map<string, RunGroup>()
  const runs = db
    .prepare(
      `SELECT agent_id, session_id, project, cwd, agent_name, is_built_in, started_at
       FROM ${knownSubagentRunsSql(db)} r ORDER BY agent_name, started_at`
    )
    .iterate() as Iterable<AgentRun>
  for (const run of runs) {
    const owner = ownerOf(run, agentsByName.get(run.agent_name) ?? [], identity)
    const groupKey = JSON.stringify(owner.kind === 'agent' ? owner : [owner, run.agent_name])
    const group = groups.get(groupKey) ?? { owner, name: run.agent_name, runs: [] }
    group.runs.push(run)
    groups.set(groupKey, group)
  }
  return [...groups.values()]
}

export function listAgentActivity(
  db: Database.Database,
  identity: ProjectIdentity
): AgentActivityList {
  const agents: AgentActivity[] = []
  const others: OtherAgentActivity[] = []
  for (const { owner, name, runs } of groupRuns(db, identity)) {
    if (owner.kind === 'agent') agents.push({ key: owner.key, ...tally(runs) })
    else
      others.push({
        kind: owner.kind,
        name,
        candidates: owner.kind === 'ambiguous' ? owner.candidates : [],
        ...tally(runs)
      })
  }
  return { runsSince: agentRunsSince(db), agents, others }
}

type RunTokens = Omit<NonNullable<AgentRunDetail['tokens']>, 'runs'>

function tokensByRun(db: Database.Database, runs: AgentRun[]): Map<string, RunTokens> {
  const sessions = [...new Set(runs.map((run) => run.session_id))]
  const wanted = new Set(runs.map((run) => run.agent_id))
  const rows = db
    .prepare(
      `SELECT agent_id AS id, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
              SUM(cache_read_tokens) AS cacheRead, SUM(cache_creation_tokens) AS cacheCreation
       FROM ${knownAgentResponsesSql(db)} r
       WHERE session_id IN (SELECT value FROM json_each(?)) GROUP BY agent_id`
    )
    .all(JSON.stringify(sessions)) as ({ id: string } & RunTokens)[]
  return new Map(rows.filter(({ id }) => wanted.has(id)).map(({ id, ...tokens }) => [id, tokens]))
}

function totalTokens(tokens: RunTokens[]): AgentRunDetail['tokens'] {
  if (tokens.length === 0) return null
  const sum = (kind: keyof RunTokens): number => tokens.reduce((total, run) => total + run[kind], 0)
  return {
    runs: tokens.length,
    input: sum('input'),
    output: sum('output'),
    cacheRead: sum('cacheRead'),
    cacheCreation: sum('cacheCreation')
  }
}

export function getAgentRunDetail(
  db: Database.Database,
  identity: ProjectIdentity,
  key: string
): AgentRunDetail {
  const groups = groupRuns(db, identity)
  const runs = groups.find(({ owner }) => owner.kind === 'agent' && owner.key === key)?.runs ?? []
  const tokens = tokensByRun(db, runs)
  const { lastRunAt, ...counts } = tally(runs)
  return {
    runsSince: agentRunsSince(db),
    ...counts,
    lastRunAt: lastRunAt === '' ? null : lastRunAt,
    unclearRuns: groups
      .filter(({ owner }) => owner.kind === 'ambiguous' && owner.candidates.includes(key))
      .reduce((total, group) => total + group.runs.length, 0),
    projects: groupProjectCounts(
      runs.map(({ project }) => ({ project, count: 1 })),
      identity
    ),
    tokens: totalTokens([...tokens.values()]),
    recent: runs
      .toSorted((first, second) => (first.started_at < second.started_at ? 1 : -1))
      .slice(0, MAX_RECENT_RUNS)
      .map(({ agent_id: id, started_at: startedAt, project }) => ({
        id,
        startedAt,
        project: identity.usageProjectOf(project)?.path ?? project,
        outputTokens: tokens.get(id)?.output ?? null
      }))
  }
}
