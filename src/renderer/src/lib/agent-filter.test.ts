import { describe, expect, it } from 'vitest'
import type { AgentActivityList, AgentRow, PluginInstall, PluginRow } from '../../../shared/ipc'
import {
  agentFilterCounts,
  agentListRows,
  agentSourceLabel,
  agentState,
  matchesAgentFilter,
  otherRunText,
  type AgentListRow
} from './agent-filter'

const agent = (name: string, over: Partial<AgentRow> = {}): AgentRow => ({
  scope: 'user',
  project_path: null,
  plugin: null,
  name,
  description: null,
  source_path: `/home/a/.claude/agents/${name}.md`,
  status: 'loaded',
  problem: null,
  model: null,
  tools: null,
  disallowed_tools: null,
  skills: null,
  permission_mode: null,
  memory: null,
  fields: [],
  ...over
})
const inProject = (name: string, folder: string): AgentRow =>
  agent(name, {
    scope: 'project',
    project_path: folder,
    source_path: `${folder}/.claude/agents/${name}.md`
  })
const fromPlugin = (name: string, version = '1'): AgentRow =>
  agent(name, {
    scope: 'plugin',
    plugin: 'kit@market',
    source_path: `/cache/kit/${version}/agents/${name}.md`
  })
const install = (version: string, over: Partial<PluginInstall> = {}): PluginInstall => ({
  scope: 'user',
  install_path: `/cache/kit/${version}`,
  installed_at: null,
  last_updated: null,
  git_commit_sha: null,
  project_path: null,
  installed_version: version,
  disabled_reason: null,
  available_version: null,
  enablement_known: true,
  project_missing: false,
  ...over
})
const kit = (installs: PluginInstall[]): PluginRow => ({
  name: 'kit',
  marketplace: 'market',
  marketplace_repo: null,
  installed_version: '2',
  available_version: null,
  disabled_reason: installs.every((entry) => entry.disabled_reason !== null) ? 'plugin' : null,
  skill_count: 0,
  installs
})
const off = { disabled_reason: 'plugin' }
const activity = (over: Partial<AgentActivityList> = {}): AgentActivityList => ({
  runsSince: null,
  agents: [],
  others: [],
  ...over
})

describe('the agents list', () => {
  it('puts each agent’s runs beside it', () => {
    const rows = agentListRows(
      [agent('busy'), agent('idle')],
      activity({
        agents: [
          {
            key: 'user:/home/a/.claude/agents/busy.md',
            runs: 4,
            sessions: 2,
            lastRunAt: '2026-12-03T09:00:00.000Z'
          }
        ]
      })
    )
    expect(rows.map(({ agent: { name }, runs, lastRunAt }) => [name, runs, lastRunAt])).toEqual([
      ['busy', 4, '2026-12-03T09:00:00.000Z'],
      ['idle', 0, null]
    ])
  })

  it('has no run counts to show before the activity arrives', () => {
    expect(agentListRows([agent('busy')], undefined)[0].runs).toBeNull()
  })

  it('shows an agent of a plugin installed twice once, with both files', () => {
    const rows = agentListRows([fromPlugin('helper', '1'), fromPlugin('helper', '2')], activity())
    expect(rows).toHaveLength(1)
    expect(rows[0].files).toEqual([
      '/cache/kit/1/agents/helper.md',
      '/cache/kit/2/agents/helper.md'
    ])
  })

  it('stands for a plugin’s agent with a file Claude Code loads', () => {
    const torn = { ...fromPlugin('helper', '1'), status: 'unknown' as const }
    expect(agentListRows([torn, fromPlugin('helper', '2')], activity())[0].agent.status).toBe(
      'loaded'
    )
  })
})

describe('a plugin’s agent', () => {
  const copies = [fromPlugin('helper', '1'), fromPlugin('helper', '2')]
  const shownFile = (installs: PluginInstall[]): string =>
    agentListRows(copies, activity(), [kit(installs)])[0].agent.source_path

  it('stands for the copy in use, not an older one that is off or whose project is gone', () => {
    const inUse = '/cache/kit/2/agents/helper.md'
    expect(shownFile([install('1', off), install('2')])).toBe(inUse)
    expect(shownFile([install('1', { project_missing: true }), install('2')])).toBe(inUse)
    expect(shownFile([install('1'), install('2', off)])).toBe('/cache/kit/1/agents/helper.md')
  })

  it('is off when no copy of it is in use', () => {
    const stateWith = (installs: PluginInstall[], agents = copies): string | null =>
      agentState(agentListRows(agents, activity(), [kit(installs)])[0])
    expect(stateWith([install('1', off), install('2', off)])).toBe('disabled')
    expect(stateWith([install('1', off), install('2')])).toBeNull()
    expect(stateWith([install('1', off), install('2', { project_missing: true })])).toBe('disabled')
    // The version that is on no longer brings it.
    expect(stateWith([install('1', off), install('2')], [copies[0]])).toBe('disabled')
  })

  it('is not called off before the plugins are read', () => {
    expect(agentState(agentListRows(copies, activity(), undefined)[0])).toBeNull()
  })
})

describe('an agent’s state', () => {
  const stateOf = (over: Partial<AgentRow>): string | null =>
    agentState(agentListRows([agent('one', over)], activity())[0])

  it('says only what Megatron knows', () => {
    expect(stateOf({})).toBeNull()
    expect(stateOf({ status: 'skipped', problem: 'missing-description' })).toBe('skipped')
    expect(stateOf({ problem: 'settings-unreadable' })).toBe('settings-ignored')
    expect(stateOf({ status: 'unknown', problem: 'over-limit' })).toBe('not-checked')
    // Claude Code loads a plugin's agent whatever its settings, but the limit is Megatron's own.
    expect(stateOf({ scope: 'plugin', problem: 'over-limit' })).toBe('not-checked')
  })
})

describe('agent filters', () => {
  const rows: AgentListRow[] = agentListRows(
    [
      agent('mine'),
      inProject('api', '/work/app/api'),
      inProject('app', '/work/app'),
      inProject('near', '/work/app-two'),
      fromPlugin('helper')
    ],
    activity()
  )
  const shown = (filter: Parameters<typeof matchesAgentFilter>[1]): string[] =>
    rows.filter((row) => matchesAgentFilter(row, filter)).map(({ agent: { name } }) => name)

  it('narrow to where an agent comes from', () => {
    expect(shown({ kind: 'user' })).toEqual(['mine'])
    expect(shown({ kind: 'plugins' })).toEqual(['helper'])
    expect(shown({ kind: 'projects' })).toEqual(['api', 'app', 'near'])
    expect(agentFilterCounts(rows)).toEqual({ all: 5, user: 1, projects: 3, plugins: 1 })
  })

  it('take in the folders inside a project unless it is picked alone', () => {
    expect(shown({ kind: 'projects', projectPath: '/work/app' })).toEqual(['api', 'app'])
    expect(shown({ kind: 'projects', projectPath: '/work/app', exact: true })).toEqual(['app'])
  })

  it('name the source, a project by its label', () => {
    const label = (path: string): string => path.toUpperCase()
    expect(rows.map(({ agent: row }) => agentSourceLabel(row, label))).toEqual([
      'User',
      '/WORK/APP/API',
      '/WORK/APP',
      '/WORK/APP-TWO',
      'kit'
    ])
  })
})

describe('runs without one agent file', () => {
  it('say why, and never claim more than is known', () => {
    const other = (
      kind: 'built-in' | 'no-file' | 'unknown' | 'ambiguous',
      candidates: string[] = []
    ): string =>
      otherRunText({ kind, name: 'x', candidates, runs: 1, sessions: 1, lastRunAt: '' }).label
    expect(other('built-in')).toBe('Built into Claude Code')
    expect(other('no-file')).toBe('File not found')
    expect(other('unknown')).toBe('Not known')
    expect(other('ambiguous', ['a', 'b'])).toBe('One of 2 agents')
  })
})
