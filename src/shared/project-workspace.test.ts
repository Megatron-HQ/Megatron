import { describe, expect, it } from 'vitest'
import type { ConfigInspection, ConfigSetting, SettingsSource } from './config-inspector'
import type { HealthFinding, HealthGaps } from './health'
import type { PluginInstall, ProjectFolder, UsageOverview } from './ipc'
import {
  listWorkspaceProjects,
  projectFindings,
  projectPluginState,
  projectResources,
  projectUsage,
  type ProjectInventory,
  type ProjectResources,
  type WorkspaceProject
} from './project-workspace'
import type { UsageProjectCatalog, UsageProjectLocation } from './usage-projects'

const location = (
  id: string,
  path: string,
  overrides: Partial<UsageProjectLocation> = {}
): UsageProjectLocation => ({ id, path, kind: 'repository', status: 'available', ...overrides })

// Labels as the catalog gives them: the folder name, longer where two are the same.
function catalogOf(
  locations: UsageProjectLocation[],
  labels: Record<string, string> = {}
): UsageProjectCatalog {
  return {
    locations,
    claudeCodeFolders: [],
    projects: locations
      .filter(({ linkedTo }) => linkedTo === undefined)
      .map(({ id, path }) => ({
        id,
        path,
        label: labels[id] ?? path.split(/[\\/]/).at(-1)!,
        locations: [],
        possibleMatches: []
      }))
  }
}

function projectIn(
  catalog: UsageProjectCatalog,
  id: string,
  hidden: string[] = []
): WorkspaceProject {
  const project = listWorkspaceProjects(catalog, hidden).find((entry) => entry.id === id)
  if (!project) throw new Error(`No project ${id}`)
  return project
}

describe('the project list', () => {
  it('keeps two projects of one name apart, with the labels that tell them apart', () => {
    const catalog = catalogOf([location('a', '/work/a/app'), location('b', '/work/b/app')], {
      a: 'a/app',
      b: 'b/app'
    })
    expect(listWorkspaceProjects(catalog, []).map(({ id, label }) => [id, label])).toEqual([
      ['a', 'a/app'],
      ['b', 'b/app']
    ])
  })

  it('counts a worktree, even of a worktree, as part of its repository', () => {
    const catalog = catalogOf([
      location('repo', '/work/app'),
      location('tree', '/trees/fix', { linkedTo: 'repo', worktree: true }),
      location('nested', '/trees/older', { linkedTo: 'tree', worktree: true }),
      location('clone', '/work/app-copy')
    ])
    expect(
      listWorkspaceProjects(catalog, []).map(({ id, worktrees }) => [
        id,
        worktrees.map(({ path }) => path)
      ])
    ).toEqual([
      ['repo', ['/trees/fix', '/trees/older']],
      ['clone', []]
    ])
  })

  it('leaves out a folder inside a repository, and chats of the Claude app', () => {
    const catalog = catalogOf([
      location('repo', '/work/app'),
      location('inside', '/work/app/src', {
        kind: 'folder',
        linkedTo: 'repo',
        inferredOwner: true
      }),
      location('chat', '/data/Claude/scratch-workspaces/a/b/scratch-2026-11-06-0f5802', {
        kind: 'folder'
      })
    ])
    expect(listWorkspaceProjects(catalog, []).map(({ id }) => id)).toEqual(['repo'])
  })

  it('still lists a project the user linked to another, and says where its usage is counted', () => {
    const catalog = catalogOf([
      location('main', '/work/app'),
      location('old', '/old/app', { linkedTo: 'main' })
    ])
    expect(
      listWorkspaceProjects(catalog, []).map(({ id, label, usageProjectId }) => [
        id,
        label,
        usageProjectId
      ])
    ).toEqual([
      ['main', 'app', 'main'],
      ['old', 'app', 'main']
    ])
  })

  it.each<[ProjectFolder['status'], WorkspaceProject['state']]>([
    ['available', 'ready'],
    ['needs_access', 'needs-access'],
    ['missing', 'missing'],
    ['unavailable', 'unavailable']
  ])('says a folder that is %s is %s', (status, state) => {
    expect(projectIn(catalogOf([location('a', '/work/app', { status })]), 'a').state).toBe(state)
  })

  it('says a folder is hidden, whatever else is true of it, and however Windows spells it', () => {
    const catalog = catalogOf([
      location('a', 'C:\\Work\\App', { status: 'missing' }),
      location('b', 'C:\\Work\\Apple')
    ])
    expect(projectIn(catalog, 'a', ['c:/work/app']).state).toBe('hidden')
    expect(projectIn(catalog, 'b', ['c:/work/app']).state).toBe('ready')
  })

  it('tells a repository from a plain folder', () => {
    const catalog = catalogOf([
      location('repo', '/work/app'),
      location('folder', '/notes', { kind: 'folder' })
    ])
    expect(listWorkspaceProjects(catalog, []).map(({ isRepository }) => isRepository)).toEqual([
      true,
      false
    ])
  })
})

const install = (overrides: Partial<PluginInstall>): PluginInstall => ({
  scope: 'user',
  install_path: '/cache/kit',
  installed_at: null,
  last_updated: null,
  git_commit_sha: null,
  project_path: null,
  installed_version: '1.0.0',
  disabled_reason: null,
  available_version: null,
  enablement_known: true,
  project_missing: false,
  ...overrides
})

const skill = (
  name: string,
  overrides: Partial<ProjectInventory['skills'][number]>
): ProjectInventory['skills'][number] & { name: string } => ({
  name,
  source_path: `/cache/kit/skills/${name}`,
  source_type: 'project',
  project_root: null,
  plugin_name: null,
  ...overrides
})
const agent = (
  name: string,
  overrides: Partial<ProjectInventory['agents'][number]>
): ProjectInventory['agents'][number] & { name: string } => ({
  name,
  source_path: `/cache/kit/agents/${name}.md`,
  scope: 'project',
  project_path: null,
  plugin: null,
  ...overrides
})
const plugin = (
  name: string,
  ...installs: PluginInstall[]
): ProjectInventory['plugins'][number] => ({ name, marketplace: 'team', installs })
const server = (
  id: string,
  overrides: Partial<ProjectInventory['mcpServers'][number]>
): ProjectInventory['mcpServers'][number] & { id: string } => ({
  id,
  kind: 'configured',
  scopes: [],
  projectPaths: [],
  installPaths: [],
  ...overrides
})

const NOTHING = { skills: [], agents: [], plugins: [], mcpServers: [] }
const NO_GAPS: HealthGaps = { everywhere: false, files: [], folders: [] }
const resourcesOf = <Inventory extends ProjectInventory>(
  project: WorkspaceProject,
  catalog: UsageProjectCatalog,
  inventory: Inventory,
  gaps = NO_GAPS
): ProjectResources<Inventory> => projectResources(project, catalog, inventory, gaps)

function namesOf(resources: ProjectResources<ProjectInventory>): Record<string, string[][]> {
  const nameOf = (row: object): string =>
    'name' in row ? String(row.name) : 'id' in row ? String(row.id) : ''
  return Object.fromEntries(
    (['skills', 'agents', 'plugins', 'mcpServers'] as const).map((kind) => [
      kind,
      [resources[kind].own.map(nameOf), resources[kind].inherited.map(nameOf)]
    ])
  )
}

describe('what a project uses', () => {
  const catalog = catalogOf([
    location('app', 'C:\\Work\\App'),
    location('tree', 'D:\\trees\\fix', { linkedTo: 'app', worktree: true }),
    location('sub', 'C:\\Work\\App\\vendor\\lib'),
    location('other', 'C:\\Else\\App')
  ])
  const app = projectIn(catalog, 'app')

  it('keeps its own resources apart from the user’s, and leaves out other projects’', () => {
    const resources = resourcesOf(app, catalog, {
      skills: [
        skill('mine', { project_root: 'c:/work/app' }),
        skill('package', { project_root: 'C:\\Work\\App\\packages\\web' }),
        skill('submodule', { project_root: 'C:\\Work\\App\\vendor\\lib' }),
        skill('same-name', { project_root: 'C:\\Else\\App' }),
        skill('everywhere', { source_type: 'global' })
      ],
      agents: [
        agent('mine', { project_path: 'C:\\Work\\App' }),
        agent('theirs', { project_path: 'C:\\Else\\App' }),
        agent('everywhere', { scope: 'user' })
      ],
      plugins: [
        plugin('mine', install({ scope: 'local', project_path: 'C:\\Work\\App' })),
        plugin('from-worktree', install({ scope: 'project', project_path: 'D:\\trees\\fix' })),
        plugin('theirs', install({ scope: 'project', project_path: 'C:\\Else\\App' })),
        plugin('everywhere', install({})),
        plugin('unplaced', install({ scope: 'project', project_path: null }))
      ],
      mcpServers: [
        server('configured:mine', { scopes: ['project'], projectPaths: ['C:\\Work\\App'] }),
        server('configured:theirs', { scopes: ['local'], projectPaths: ['C:\\Else\\App'] }),
        server('configured:everywhere', { scopes: ['user'] }),
        server('connector:mail', { kind: 'connector' }),
        server('observed:gone', { kind: 'observed' })
      ]
    })
    expect(namesOf(resources)).toEqual({
      skills: [['mine', 'package'], ['everywhere']],
      agents: [['mine'], ['everywhere']],
      plugins: [['mine', 'from-worktree'], ['everywhere']],
      mcpServers: [['configured:mine'], ['configured:everywhere', 'connector:mail']]
    })
    expect(resources.isComplete).toBe(true)
  })

  it('places what a plugin brings where the plugin is installed', () => {
    const resources = resourcesOf(app, catalog, {
      skills: ['mine', 'theirs', 'everywhere'].map((name) =>
        skill(name, {
          source_type: 'plugin',
          plugin_name: `${name}@team`,
          source_path: `/cache/${name}/skills/s`
        })
      ),
      agents: ['mine', 'theirs', 'everywhere'].map((name) =>
        agent(name, {
          scope: 'plugin',
          plugin: `${name}@team`,
          source_path: `/cache/${name}/agents/a.md`
        })
      ),
      plugins: [
        plugin(
          'mine',
          install({ scope: 'project', project_path: 'C:\\Work\\App', install_path: '/cache/mine' })
        ),
        plugin(
          'theirs',
          install({
            scope: 'project',
            project_path: 'C:\\Else\\App',
            install_path: '/cache/theirs'
          })
        ),
        plugin('everywhere', install({ install_path: '/cache/everywhere' }))
      ],
      mcpServers: [
        server('plugin:mine:db', { kind: 'plugin', installPaths: ['/cache/mine'] }),
        server('plugin:theirs:db', { kind: 'plugin', installPaths: ['/cache/theirs'] }),
        server('plugin:everywhere:db', { kind: 'plugin', installPaths: ['/cache/everywhere'] })
      ]
    })
    expect(namesOf(resources)).toEqual({
      skills: [['mine'], ['everywhere']],
      agents: [['mine'], ['everywhere']],
      plugins: [['mine'], ['everywhere']],
      mcpServers: [['plugin:mine:db'], ['plugin:everywhere:db']]
    })
  })

  it('lists a resource the project and the user both have once, as the project’s', () => {
    const resources = resourcesOf(app, catalog, {
      ...NOTHING,
      plugins: [plugin('both', install({}), install({ scope: 'local', project_path: app.path }))],
      mcpServers: [
        server('configured:both', { scopes: ['user', 'local'], projectPaths: [app.path] })
      ]
    })
    expect(namesOf(resources)).toMatchObject({
      plugins: [['both'], []],
      mcpServers: [['configured:both'], []]
    })
  })

  it('takes a plugin’s skills and agents from the version the project has', () => {
    const at = (version: string, project: string | null): PluginInstall =>
      install({
        scope: project === null ? 'user' : 'project',
        project_path: project,
        install_path: `C:\\cache\\kit\\${version}`
      })
    const inventory = {
      ...NOTHING,
      skills: ['1', '2', '10'].map((version) =>
        skill(version, {
          source_type: 'plugin',
          plugin_name: 'kit@team',
          source_path: `C:\\cache\\kit\\${version}\\skills\\s`
        })
      ),
      agents: ['1', '2', '10'].map((version) =>
        agent(version, {
          scope: 'plugin',
          plugin: 'kit@team',
          source_path: `c:/cache/kit/${version}/agents/a.md`
        })
      ),
      plugins: [plugin('kit', at('1', app.path), at('2', 'C:\\Else\\App'), at('10', null))]
    }
    expect(namesOf(resourcesOf(app, catalog, inventory))).toMatchObject({
      skills: [['1'], []],
      agents: [['1'], []]
    })
    expect(namesOf(resourcesOf(projectIn(catalog, 'sub'), catalog, inventory))).toMatchObject({
      skills: [[], ['10']],
      agents: [[], ['10']]
    })
  })

  const kitAt = (version: string, overrides: Partial<PluginInstall> = {}): PluginInstall =>
    install({ install_path: `C:\\cache\\kit\\${version}`, ...overrides })
  const kitSkills = ['1', '2'].map((version) =>
    skill(version, {
      source_type: 'plugin',
      plugin_name: 'kit@team',
      source_path: `C:\\cache\\kit\\${version}\\skills\\s`
    })
  )

  it('takes a plugin’s servers from the version the project has too', () => {
    const at = (id: string, ...versions: string[]): ReturnType<typeof server> =>
      server(`plugin:kit:${id}`, {
        kind: 'plugin',
        scopes: ['plugin'],
        installPaths: versions.map((version) => `C:\\cache\\kit\\${version}`)
      })
    const mcpServers = [at('dropped', '1'), at('kept', '1', '2'), at('added', '2')]
    const inProject = { scope: 'project', project_path: app.path } as const
    const serversWith = (...installs: PluginInstall[]): string[][] =>
      namesOf(
        resourcesOf(app, catalog, { ...NOTHING, mcpServers, plugins: [plugin('kit', ...installs)] })
      ).mcpServers
    expect(serversWith(kitAt('2'))).toEqual([[], ['plugin:kit:kept', 'plugin:kit:added']])
    expect(serversWith(kitAt('2'), kitAt('1', inProject))).toEqual([
      ['plugin:kit:dropped', 'plugin:kit:kept'],
      []
    ])
    // Another marketplace's plugin of the same name.
    expect(serversWith(kitAt('3'))).toEqual([[], []])
  })

  it('keeps the user’s version when only a worktree has its own', () => {
    const inWorktree = { scope: 'project', project_path: 'D:\\trees\\fix' } as const
    const inventory = {
      ...NOTHING,
      skills: kitSkills,
      plugins: [plugin('kit', kitAt('2'), kitAt('1', inWorktree))]
    }
    expect(namesOf(resourcesOf(app, catalog, inventory))).toMatchObject({
      skills: [['1'], ['2']],
      plugins: [['kit'], []]
    })
  })

  it('leaves out what was installed for a worktree that was deleted without access to it', () => {
    const withTree = catalogOf([
      location('repo', '/work/app'),
      location('tree', '/trees/fix', { linkedTo: 'repo', worktree: true, status: 'missing' })
    ])
    const inventory = {
      ...NOTHING,
      skills: kitSkills,
      plugins: [
        plugin('kit', kitAt('2'), kitAt('1', { scope: 'project', project_path: '/trees/fix' }))
      ]
    }
    expect(namesOf(resourcesOf(projectIn(withTree, 'repo'), withTree, inventory))).toMatchObject({
      skills: [[], ['2']],
      plugins: [[], ['kit']]
    })
  })

  it('isn’t misled by an install whose folder was deleted', () => {
    const gone = {
      scope: 'project',
      project_path: 'C:\\Work\\App\\old',
      project_missing: true
    } as const
    const inventory = {
      ...NOTHING,
      skills: kitSkills,
      plugins: [plugin('kit', kitAt('2'), kitAt('1', gone))]
    }
    expect(namesOf(resourcesOf(app, catalog, inventory))).toMatchObject({
      skills: [[], ['2']],
      plugins: [[], ['kit']]
    })
  })

  it('counts skills of a plugin synced from claude.ai as the user’s', () => {
    const inventory = {
      ...NOTHING,
      skills: [skill('notes', { source_type: 'plugin', plugin_name: 'notes@synced' })]
    }
    expect(namesOf(resourcesOf(app, catalog, inventory)).skills).toEqual([[], ['notes']])
  })

  it('never follows a link the user made, even from a folder inside the linked project', () => {
    const linked = catalogOf([
      location('main', '/work/app'),
      location('old', '/old/app', { linkedTo: 'main' }),
      // Usage flattens this straight to the project that counts it.
      location('inside', '/old/app/web', {
        kind: 'folder',
        linkedTo: 'main',
        inferredOwner: true
      })
    ])
    const inventory = {
      ...NOTHING,
      skills: [
        skill('old', { project_root: '/old/app' }),
        skill('inside', { project_root: '/old/app/web' })
      ]
    }
    expect(
      ['main', 'old'].map(
        (id) => namesOf(resourcesOf(projectIn(linked, id), linked, inventory)).skills.flat().length
      )
    ).toEqual([0, 2])
  })

  it('doesn’t give a plain folder what belongs to a project inside it', () => {
    const nested = catalogOf([
      location('folder', '/work', { kind: 'folder' }),
      location('repo', '/work/app')
    ])
    const inventory = {
      ...NOTHING,
      skills: [
        skill('shared', { project_root: '/work' }),
        skill('repo', { project_root: '/work/app' })
      ]
    }
    expect(namesOf(resourcesOf(projectIn(nested, 'folder'), nested, inventory)).skills[0]).toEqual([
      'shared'
    ])
  })

  it.each(['needs_access', 'missing', 'unavailable'] as const)(
    'says the list may be short for a folder that is %s, and keeps what is known of it',
    (status) => {
      const unread = catalogOf([location('a', '/work/app', { status })])
      const resources = resourcesOf(projectIn(unread, 'a'), unread, {
        ...NOTHING,
        plugins: [plugin('known', install({ scope: 'local', project_path: '/work/app' }))]
      })
      expect(resources.isComplete).toBe(false)
      expect(namesOf(resources).plugins).toEqual([['known'], []])
    }
  )

  it.each<[string, Partial<HealthGaps>]>([
    ['its own settings folder', { folders: ['C:\\Work\\App\\.claude'] }],
    ['a folder in it', { folders: ['c:/work/app/packages'] }],
    ['the folder it is in', { folders: ['C:\\Work'] }],
    ['a worktree of it', { files: ['D:\\trees\\fix\\.mcp.json'] }],
    ['a file in it', { files: ['C:\\Work\\App\\.claude\\agents\\a.md'] }],
    ['the Claude Code folder', { folders: ['C:\\Home\\.claude\\skills'] }],
    ['a file that isn’t any project’s', { files: ['C:\\Home\\.claude.json'] }],
    ['something unknown', { everywhere: true }]
  ])('says the list may be short when the scan couldn’t read %s', (_place, gaps) => {
    const withHome = { ...catalog, claudeCodeFolders: ['C:\\Home\\.claude'] }
    expect(resourcesOf(app, withHome, NOTHING, { ...NO_GAPS, ...gaps }).isComplete).toBe(false)
  })

  it('counts the user’s .claude.json for every project, even where the home folder is one', () => {
    const atHome = {
      ...catalogOf([location('home', '/home/a'), location('app', '/home/a/work/app')]),
      claudeCodeFolders: ['/home/a/.claude']
    }
    const gaps = { ...NO_GAPS, files: ['/home/a/.claude.json'] }
    expect(resourcesOf(projectIn(atHome, 'app'), atHome, NOTHING, gaps).isComplete).toBe(false)
  })

  it.each<[string, Partial<UsageProjectLocation>, string[], HealthGaps, boolean]>([
    ['needs access', { status: 'needs_access' }, [], NO_GAPS, false],
    ['can’t be reached', { status: 'unavailable' }, [], NO_GAPS, false],
    ['is hidden', {}, ['/trees/fix'], NO_GAPS, false],
    ['is in an unread folder', {}, [], { ...NO_GAPS, folders: ['/trees'] }, false],
    [
      'is on an unplugged drive',
      { status: 'missing' },
      [],
      { ...NO_GAPS, folders: ['/trees'] },
      false
    ],
    ['was deleted', { status: 'missing' }, [], NO_GAPS, true]
  ])('with a worktree that %s', (_state, overrides, hidden, gaps, isComplete) => {
    const withTree = catalogOf([
      location('repo', '/work/app'),
      location('tree', '/trees/fix', { linkedTo: 'repo', worktree: true, ...overrides })
    ])
    expect(
      resourcesOf(projectIn(withTree, 'repo', hidden), withTree, NOTHING, gaps).isComplete
    ).toBe(isComplete)
  })

  it('doesn’t call it short for what another project, or a folder of no project, hides', () => {
    const gaps = {
      everywhere: false,
      files: ['C:\\Else\\App\\.mcp.json', 'C:\\Work\\App\\vendor\\lib\\.mcp.json'],
      folders: ['C:\\Else\\App\\.claude', 'C:\\Private']
    }
    expect(resourcesOf(app, catalog, NOTHING, gaps).isComplete).toBe(true)
  })

  it('knows the settings of a plain folder are its own', () => {
    const plain = catalogOf([
      location('folder', '/notes', { kind: 'folder' }),
      location('other', '/other')
    ])
    const gaps = { ...NO_GAPS, files: ['/notes/.claude/skills/x/SKILL.md'] }
    expect(
      ['folder', 'other'].map(
        (id) => resourcesOf(projectIn(plain, id), plain, NOTHING, gaps).isComplete
      )
    ).toEqual([false, true])
  })

  it('says the list may be short for a hidden project', () => {
    expect(
      resourcesOf(projectIn(catalog, 'app', ['C:\\Work\\App']), catalog, NOTHING).isComplete
    ).toBe(false)
  })
})

describe('a project’s problems', () => {
  const catalog = catalogOf([
    location('app', '/work/app'),
    location('tree', '/trees/fix', { linkedTo: 'app', worktree: true }),
    location('other', '/else/app')
  ])
  const finding = (id: string, projectPaths: string[]): HealthFinding => ({
    id,
    ruleId: 'rule',
    severity: 'warning',
    resource: null,
    resourceName: null,
    scope: { level: 'user', projectPath: null, plugin: null },
    projectPaths,
    title: id,
    details: [],
    moreDetails: 0,
    recommendation: '',
    observedAt: null,
    coverage: 'checked',
    target: { kind: 'section', section: 'skills' },
    dismissal: null
  })

  it('are those seen in its folders or worktrees, even if seen elsewhere first', () => {
    const findings = [
      finding('inside', ['/work/app/web']),
      finding('worktree', ['/trees/fix']),
      finding('shared', ['/else/app', '/work/app']),
      finding('elsewhere', ['/else/app']),
      finding('user', [])
    ]
    const problemsOf = (id: string): string[] =>
      projectFindings(projectIn(catalog, id), catalog, findings).map((entry) => entry.id)
    expect(problemsOf('app')).toEqual(['inside', 'worktree', 'shared'])
    expect(problemsOf('other')).toEqual(['shared', 'elsewhere'])
  })

  it('leave out a worktree that was deleted', () => {
    const gone = catalogOf([
      location('app', '/work/app'),
      location('tree', '/trees/fix', { linkedTo: 'app', worktree: true, status: 'missing' })
    ])
    expect(projectFindings(projectIn(gone, 'app'), gone, [finding('old', ['/trees/fix'])])).toEqual(
      []
    )
  })
})

describe('a project’s usage', () => {
  const catalog = catalogOf([
    location('app', 'C:\\Work\\App'),
    location('old', 'C:\\Old\\App', { linkedTo: 'app' }),
    location('idle', 'C:\\Idle')
  ])
  const tokens = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 }
  const overview = {
    activity: {
      last7d: { coverage: 'partial', byProject: [{ project: 'C:\\Work\\App', count: 5 }] },
      last30d: { coverage: 'available', byProject: [{ project: 'C:\\Work\\App', count: 12 }] }
    },
    tokens: {
      last7d: { byProject: [] },
      last30d: { byProject: [{ key: 'C:\\Work\\App', tokens }] }
    },
    cost: {
      last7d: { byProject: [] },
      last30d: { byProject: [{ project: 'C:\\Work\\App', costUsd: 1.5 }] }
    }
  } as unknown as UsageOverview

  it('is its own row of the Usage page, in the period asked for', () => {
    expect(projectUsage(projectIn(catalog, 'app'), overview, 'last30d')).toEqual({
      coverage: 'available',
      prompts: 12,
      tokens,
      costUsd: 1.5
    })
  })

  it('has no tokens or cost where none were recorded, rather than zero', () => {
    expect(projectUsage(projectIn(catalog, 'app'), overview, 'last7d')).toEqual({
      coverage: 'partial',
      prompts: 5,
      tokens: null,
      costUsd: null
    })
    expect(
      projectUsage(projectIn(catalog, 'app'), { ...overview, cost: null }, 'last30d')
    ).toMatchObject({ costUsd: null })
    expect(projectUsage(projectIn(catalog, 'idle'), overview, 'last30d')).toMatchObject({
      prompts: 0,
      tokens: null
    })
  })

  it('isn’t given where another project counts it', () => {
    expect(projectUsage(projectIn(catalog, 'old'), overview, 'last30d')).toBeNull()
  })
})

describe('a plugin in one project', () => {
  const PROJECT = '/work/app/.claude/settings.json'
  const USER = '/home/a/.claude/settings.json'
  const source = (path: string, status: SettingsSource['status'] = 'read'): SettingsSource => ({
    scope: path === USER ? 'user' : 'project',
    path,
    status
  })
  const setting = (
    key: string,
    values: [path: string, text: string][],
    result: ConfigSetting['result'] = { state: 'in-effect', from: [values[0][0]] }
  ): ConfigSetting => ({
    key,
    result,
    definitions: values.map(([path, text]) => ({
      path,
      scope: path === USER ? 'user' : 'project',
      display: { kind: 'value', text, redacted: false },
      notes: []
    }))
  })
  const inspection = (settings: ConfigSetting[], complete = true): ConfigInspection => ({
    ok: true,
    report: {
      projectPath: '/work/app',
      sources: [source(PROJECT), source(USER)],
      ungrantedRoot: null,
      complete,
      settings,
      permissions: []
    }
  })

  it('is off when the project turns off what the user has on, and the other way round', () => {
    const report = inspection([
      setting('enabledPlugins.a@team', [
        [PROJECT, 'false'],
        [USER, 'true']
      ]),
      setting('enabledPlugins.b@team', [
        [PROJECT, 'true'],
        [USER, 'false']
      ])
    ])
    expect(projectPluginState(report, 'a@team')).toBe('off')
    expect(projectPluginState(report, 'b@team')).toBe('on')
  })

  it('isn’t set when every file was read and none names it', () => {
    expect(projectPluginState(inspection([]), 'a@team')).toBe('not-set')
  })

  it.each<[string, ConfigInspection]>([
    ['the folder can’t be read', { ok: false, reason: 'needs-access' }],
    ['a file couldn’t be read', inspection([], false)],
    [
      'a file above it couldn’t be read',
      inspection([
        setting('enabledPlugins.a@team', [[USER, 'true']], {
          state: 'unknown',
          reason: 'unread-source'
        })
      ])
    ],
    [
      'the whole list of plugins is written wrong',
      inspection([
        setting('enabledPlugins', [[PROJECT, '["a@team"]']], {
          state: 'unknown',
          reason: 'unexpected-value'
        })
      ])
    ],
    [
      'its value isn’t true or false',
      inspection([setting('enabledPlugins.a@team', [[PROJECT, '"yes"']])])
    ],
    // Names that look like a credential are hidden, and one of those could be this plugin.
    [
      'the name of a listed plugin is hidden',
      inspection([setting('enabledPlugins.…', [[PROJECT, 'false']])])
    ]
  ])('is unknown when %s', (_reason, report) => {
    expect(projectPluginState(report, 'a@team')).toBe('unknown')
  })
})
