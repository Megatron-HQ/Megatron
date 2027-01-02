import { describe, expect, it } from 'vitest'
import type { HealthFinding, HealthReport } from '../../../shared/health'
import type { AgentRow, PluginInstall, PluginRow } from '../../../shared/ipc'
import type { WorkspaceProject } from '../../../shared/project-workspace'
import type { AgentListRow } from './agent-filter'
import {
  findingTargetIn,
  labelProjects,
  offeredProjectFilter,
  pluginNotes,
  projectAgentRows,
  projectFilterCounts,
  projectListRows,
  projectNote,
  resourceGroups,
  shownProjects
} from './project-view'

const project = (id: string, overrides: Partial<WorkspaceProject> = {}): WorkspaceProject => ({
  id,
  path: `/work/${id}`,
  label: id,
  state: 'ready',
  isRepository: true,
  worktrees: [],
  usageProjectId: id,
  ...overrides
})

const finding = (overrides: Partial<HealthFinding> = {}): HealthFinding =>
  ({
    id: 'f',
    severity: 'warning',
    projectPaths: ['/work/app'],
    target: { kind: 'hooks', project: '/work/app' },
    dismissal: null,
    ...overrides
  }) as HealthFinding

const reportOf = (
  findings: HealthFinding[],
  overrides: Partial<HealthReport> = {}
): HealthReport => ({
  findings,
  omittedFindings: 0,
  sources: [],
  gaps: { everywhere: false, files: [], folders: [] },
  problemGaps: { everywhere: false, files: [], folders: [] },
  contextMeasuredAt: null,
  ...overrides
})

const catalogOf = (projects: WorkspaceProject[]): Parameters<typeof projectListRows>[1] => ({
  claudeCodeFolders: [],
  projects: [],
  locations: projects.map(({ id, path }) => ({
    id,
    path,
    kind: 'repository' as const,
    status: 'available' as const
  }))
})

describe('labelProjects', () => {
  it('keeps the names Usage gives', () => {
    const projects = [project('a', { label: 'work/app' }), project('b', { label: 'site' })]
    expect(labelProjects(projects).map(({ label }) => label)).toEqual(['work/app', 'site'])
  })

  it('tells apart a linked project, which Usage has no name for, from its namesake', () => {
    const projects = [
      project('a', { path: '/work/App', label: 'App' }),
      project('b', { path: '/old/app', label: 'app', usageProjectId: 'a' })
    ]
    expect(labelProjects(projects).map(({ label }) => label)).toEqual(['work/App', 'old/app'])
  })
})

describe('project filters', () => {
  const projects = [
    project('a'),
    project('b', { state: 'needs-access' }),
    project('c', { state: 'hidden' })
  ]

  it('count hidden projects only under Hidden', () => {
    expect(projectFilterCounts(projects)).toEqual({
      all: 2,
      ready: 1,
      'needs-access': 1,
      missing: 0,
      unavailable: 0,
      hidden: 1
    })
    expect(shownProjects(projects, 'all').map(({ id }) => id)).toEqual(['a', 'b'])
    expect(shownProjects(projects, 'hidden').map(({ id }) => id)).toEqual(['c'])
  })

  it('go back to every project when the last one of a state is gone', () => {
    const counts = projectFilterCounts(projects)
    expect(offeredProjectFilter('hidden', counts)).toBe('hidden')
    expect(offeredProjectFilter('missing', counts)).toBe('all')
    expect(offeredProjectFilter('ready', { ...counts, ready: 0 })).toBe('all')
  })
})

describe('projectListRows', () => {
  const projects = [project('app'), project('idle'), project('busy'), project('bare')]
  const active = (id: string, lastActiveAt: string): never =>
    ({ id, lastActiveAt, sessions: {} }) as never

  it('put the latest active project first, and those without activity last by name', () => {
    const activity = [active('app', '2026-12-01T00:00:00Z'), active('busy', '2026-12-30T00:00:00Z')]
    const rows = projectListRows(projects, catalogOf(projects), reportOf([]), {
      since: null,
      projects: activity
    })
    expect(rows.map(({ project }) => project.id)).toEqual(['busy', 'app', 'bare', 'idle'])
    expect(rows[0].lastActiveAt).toBe('2026-12-30T00:00:00Z')
  })

  it('place a project combined with another in Usage by their shared activity', () => {
    const combined = project('old', { usageProjectId: 'app' })
    const both = [project('idle'), combined]
    const catalog = {
      ...catalogOf([project('app'), ...both]),
      projects: [{ id: 'app', label: 'app' }]
    } as never
    const rows = projectListRows(both, catalog, undefined, {
      since: null,
      projects: [active('app', '2026-12-30T00:00:00Z')]
    })
    expect(rows.map((row) => [row.project.id, row.lastActiveAt, row.countedWith])).toEqual([
      ['old', '2026-12-30T00:00:00Z', 'app'],
      ['idle', null, null]
    ])
  })

  it('count problems, not suggestions or what the user hid', () => {
    const findings = [
      finding(),
      finding({ severity: 'error' }),
      finding({ severity: 'info' }),
      finding({ dismissal: { until: null } as never }),
      finding({ projectPaths: ['/work/idle', '/work/app'] })
    ]
    const rows = projectListRows(projects, catalogOf(projects), reportOf(findings), undefined)
    const countOf = (id: string): number | null | undefined =>
      rows.find(({ project }) => project.id === id)?.problems
    expect([countOf('app'), countOf('idle'), countOf('busy')]).toEqual([3, 1, 0])
  })

  it('claim nothing before the findings are read, or about a folder nobody read', () => {
    const unread = [project('app'), project('locked', { state: 'needs-access' })]
    const catalog = catalogOf(unread)
    expect(
      projectListRows(unread, catalog, undefined, undefined).map(({ problems }) => problems)
    ).toEqual([null, null])
    expect(
      projectListRows(unread, catalog, reportOf([]), undefined).map(({ problems }) => problems)
    ).toEqual([0, null])
    const found = [finding({ projectPaths: ['/work/locked'] })]
    expect(projectListRows(unread, catalog, reportOf(found), undefined)[1].problems).toBe(1)
  })

  it('don’t say none when something in the project, or the report itself, was left out', () => {
    const both = [project('app'), project('other')]
    const countsIn = (report: HealthReport): (number | null)[] =>
      projectListRows(both, catalogOf(both), report, undefined).map(({ problems }) => problems)
    const unreadFile = {
      everywhere: false,
      files: ['/work/app/.claude/settings.json'],
      folders: []
    }
    expect(countsIn(reportOf([], { problemGaps: unreadFile }))).toEqual([null, 0])
    expect(countsIn(reportOf([finding()], { problemGaps: unreadFile }))).toEqual([1, 0])
    expect(countsIn(reportOf([], { omittedFindings: 3 }))).toEqual([null, null])
  })
})

describe('findingTargetIn', () => {
  const app = project('app', { worktrees: [{ path: '/trees/fix', state: 'ready' }] })

  it('opens the hooks of this project, not of the first one it was seen in', () => {
    const shared = finding({
      projectPaths: ['/work/other', '/work/app'],
      target: { kind: 'hooks', project: '/work/other' }
    })
    expect(findingTargetIn(shared, app)).toEqual({ kind: 'hooks', project: '/work/app' })
  })

  it('opens the worktree the finding was seen in', () => {
    const inTree = finding({
      projectPaths: ['/work/other', '/trees/fix'],
      target: { kind: 'hooks', project: '/work/other' }
    })
    expect(findingTargetIn(inTree, app)).toEqual({ kind: 'hooks', project: '/trees/fix' })
  })

  it('leaves every other target, and the user’s own hooks, as they are', () => {
    const own = finding({ target: { kind: 'hooks', project: null } })
    expect(findingTargetIn(own, app)).toEqual({ kind: 'hooks', project: null })
    const settings = finding({ target: { kind: 'settings', pane: 'claude-code' } })
    expect(findingTargetIn(settings, app)).toEqual({ kind: 'settings', pane: 'claude-code' })
  })
})

const install = (overrides: Partial<PluginInstall> = {}): PluginInstall =>
  ({
    scope: 'user',
    project_path: null,
    install_path: '/cache/kit/1',
    disabled_reason: null,
    project_missing: false,
    ...overrides
  }) as PluginInstall
const plugin = (name: string, installs: PluginInstall[] = [install()]): PluginRow =>
  ({ name, marketplace: 'team', installs, disabled_reason: null }) as PluginRow

describe('pluginNotes', () => {
  const noteOf = (row: PluginRow, state: 'on' | 'off' | 'not-set' | 'unknown'): unknown =>
    pluginNotes([row], () => state).get(`${row.name}@team`)

  it('say when a plugin the user has on is off in this project', () => {
    expect(noteOf(plugin('kit'), 'off')).toBe('off-here')
  })

  it('say disabled when it is off for the user too', () => {
    expect(noteOf(plugin('kit', [install({ disabled_reason: 'plugin' })]), 'off')).toBe('disabled')
    expect(noteOf(plugin('kit', [install({ disabled_reason: 'plugin' })]), 'not-set')).toBe(
      'disabled'
    )
  })

  it('don’t let another project’s copy decide', () => {
    const elsewhere = install({ scope: 'project', project_path: '/work/other' })
    const offForUser = plugin('kit', [install({ disabled_reason: 'plugin' }), elsewhere])
    expect(noteOf(offForUser, 'off')).toBe('disabled')
    const own = install({ scope: 'project', disabled_reason: 'plugin' })
    expect(noteOf(plugin('kit', [own]), 'off')).toBe('off-here')
  })

  it('believe the project’s settings over the user’s', () => {
    expect(noteOf(plugin('kit', [install({ disabled_reason: 'plugin' })]), 'on')).toBeUndefined()
  })

  it('say unknown rather than guess', () => {
    expect(noteOf(plugin('kit'), 'unknown')).toBe('unknown')
    expect(noteOf(plugin('kit'), 'not-set')).toBeUndefined()
  })
})

describe('resourceGroups', () => {
  const skill = (id: number, overrides: object = {}): never =>
    ({
      id,
      name: `skill-${id}`,
      source_type: 'project',
      source_path: `/work/app/.claude/skills/skill-${id}`,
      plugin_name: null,
      is_synced: 0,
      disabled_reason: null,
      ...overrides
    }) as never
  const agentRow = (key: string, plugin: string | null = null): AgentListRow =>
    ({
      key,
      agent: {
        name: key,
        scope: plugin ? 'plugin' : 'project',
        source_path: `/a/${key}.md`,
        plugin,
        status: 'loaded',
        problem: null
      },
      files: [],
      pluginOff: false,
      runs: null,
      lastRunAt: null
    }) as unknown as AgentListRow
  const server = (id: string, overrides: object = {}): never =>
    ({
      id,
      name: id,
      kind: 'configured',
      scopes: ['project'],
      installPaths: [],
      pluginDisabled: false,
      ...overrides
    }) as never
  const NONE = { skills: [], agents: [], plugins: [], mcpServers: [] }

  it('list each kind that has something, by name, with the page it opens', () => {
    const groups = resourceGroups(
      {
        ...NONE,
        skills: [skill(2), skill(1)],
        agents: [agentRow('review')],
        plugins: [plugin('kit')],
        mcpServers: [server('configured:db')]
      },
      new Map()
    )
    expect(groups.map(({ kind, items }) => [kind, items.map(({ name }) => name)])).toEqual([
      ['skills', ['skill-1', 'skill-2']],
      ['agents', ['review']],
      ['plugins', ['kit']],
      ['mcp', ['configured:db']]
    ])
    expect(groups.flatMap(({ items }) => items.map(({ target }) => target))).toEqual([
      { kind: 'skill', skillId: 1 },
      { kind: 'skill', skillId: 2 },
      { kind: 'agent', key: 'review' },
      { kind: 'plugin', name: 'kit', marketplace: 'team' },
      { kind: 'mcp', serverId: 'configured:db' }
    ])
    expect(resourceGroups(NONE, new Map())).toEqual([])
  })

  it('name the user’s skills as their agents and servers are, and count 2 before 10', () => {
    const own = { source_type: 'global', source_path: '/home/.claude/skills/x' }
    const [{ items }] = resourceGroups(
      { ...NONE, skills: [skill(10, own), skill(2, own), skill(3, { ...own, is_synced: 1 })] },
      new Map()
    )
    expect(items.map(({ name, source }) => [name, source])).toEqual([
      ['skill-2', 'User'],
      ['skill-3', 'synced'],
      ['skill-10', 'User']
    ])
  })

  it('mark everything a plugin brings when it is off here', () => {
    const groups = resourceGroups(
      {
        skills: [
          skill(1, { source_type: 'plugin', plugin_name: 'kit@team', name: 'kit:deploy' }),
          skill(2)
        ],
        agents: [agentRow('kit:review', 'kit@team')],
        plugins: [plugin('kit')],
        mcpServers: [
          server('plugin:kit:db', { kind: 'plugin', installPaths: ['/cache/kit/1'] }),
          server('plugin:other:db', { kind: 'plugin', installPaths: ['/cache/other/1'] })
        ]
      },
      new Map([['kit@team', 'off-here']])
    )
    expect(groups.flatMap(({ items }) => items.map(({ name, note }) => [name, note]))).toEqual([
      ['deploy', 'off-here'],
      ['skill-2', null],
      ['kit:review', 'off-here'],
      ['kit', 'off-here'],
      ['plugin:kit:db', 'off-here'],
      ['plugin:other:db', null]
    ])
  })

  it('know a plugin that is listed on the other half of the page', () => {
    const own = {
      ...NONE,
      mcpServers: [server('plugin:kit:db', { kind: 'plugin', installPaths: ['/cache/kit/1'] })]
    }
    const notes = new Map([['kit@team', 'off-here' as const]])
    expect(resourceGroups(own, notes, [plugin('kit')])[0].items[0].note).toBe('off-here')
  })

  it('mark what the user turned off everywhere', () => {
    const groups = resourceGroups(
      {
        ...NONE,
        skills: [skill(1, { disabled_reason: 'skill' })],
        mcpServers: [server('plugin:old:db', { kind: 'plugin', pluginDisabled: true })]
      },
      new Map()
    )
    expect(groups.map(({ items }) => items[0].note)).toEqual(['disabled', 'disabled'])
  })
})

describe('projectAgentRows', () => {
  const copy = (folder: string, status: AgentRow['status']): AgentRow =>
    ({
      name: 'review',
      scope: 'plugin',
      plugin: 'kit@team',
      source_path: `${folder}/review.md`,
      status,
      problem: null
    }) as AgentRow
  const inProject = copy('/cache/kit/1', 'skipped')
  const ofUser = copy('/cache/kit/2', 'loaded')
  const row: AgentListRow = {
    key: 'plugin:kit@team:review',
    agent: ofUser,
    files: [],
    pluginOff: false,
    runs: null,
    lastRunAt: null
  }

  it('judge an agent by the copy this project uses', () => {
    const { own, inherited } = projectAgentRows([row], { own: [inProject], inherited: [ofUser] })
    expect(own.map(({ agent }) => agent)).toEqual([inProject])
    expect(inherited).toEqual([])
  })

  it('prefer a copy that loads, and leave out agents the project doesn’t have', () => {
    const loaded = copy('/trees/fix', 'loaded')
    expect(projectAgentRows([row], { own: [inProject, loaded], inherited: [] }).own[0].agent).toBe(
      loaded
    )
    expect(projectAgentRows([row], { own: [], inherited: [ofUser] }).inherited).toEqual([row])
    expect(projectAgentRows([row], { own: [], inherited: [] })).toEqual({ own: [], inherited: [] })
  })
})

describe('projectNote', () => {
  const NOTHING_READ = { isComplete: false, scanning: false, ownCount: 0 }

  it('calls a list empty only when everything was read', () => {
    expect(projectNote(project('a'), { isComplete: true, scanning: false, ownCount: 0 })).toBe(
      'This project has no skills, agents, plugins or MCP servers of its own.'
    )
    expect(projectNote(project('a'), NOTHING_READ)).toBe(
      'Megatron couldn’t read everything here, so something may be missing from these lists.'
    )
    expect(projectNote(project('a'), { ...NOTHING_READ, ownCount: 2 })).toBe(
      'Megatron couldn’t read everything here, so something may be missing from these lists.'
    )
  })

  it('doesn’t warn about a list a scan is still filling', () => {
    expect(projectNote(project('a'), { ...NOTHING_READ, scanning: true, ownCount: 2 })).toBeNull()
    expect(projectNote(project('a'), { ...NOTHING_READ, scanning: true })).toBe('Checking…')
  })

  it('never calls a folder it can’t read empty', () => {
    const noteFor = (state: WorkspaceProject['state'], ownCount = 0): string | null =>
      projectNote(project('a', { state }), { ...NOTHING_READ, ownCount })
    expect(noteFor('needs-access')).toBe(
      'Megatron can’t read this folder, so it can’t say what the project has.'
    )
    expect(noteFor('needs-access', 1)).toBe(
      'Megatron can’t read this folder, so the project may have more.'
    )
    expect(noteFor('missing')).toBe('Megatron has nothing saved about what this project had.')
    expect(noteFor('missing', 1)).toBe('This is what Megatron last knew about it.')
    expect(noteFor('unavailable', 1)).toBe('This is what Megatron last knew about it.')
  })

  it('has nothing to add to a complete list', () => {
    expect(projectNote(project('a'), { isComplete: true, scanning: false, ownCount: 1 })).toBeNull()
  })
})
