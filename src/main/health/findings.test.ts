import { describe, expect, it } from 'vitest'
import { HEALTH_FINDING_ID } from '../../shared/health'
import type { HookRow, HookSource, HookState } from '../../shared/hook-inspector'
import type {
  AgentRow,
  InventorySkillRow,
  LintFindingRow,
  McpLintFinding,
  PluginInstall,
  PluginRow,
  ScanSourceSummary
} from '../../shared/ipc'
import { buildHealth, type HealthInput, type ObservedFinding } from './findings'

const SCANNED_AT = '2026-12-30T10:00:00.000Z'
const SOURCES = [
  'scanSkills',
  'runLinter',
  'scanPluginRegistry',
  'scanMcpDeclarations',
  'scanAgents',
  'archivePrompts'
]

function skill(id: number, name: string, over: Partial<InventorySkillRow> = {}): InventorySkillRow {
  return {
    id,
    name,
    source_type: 'global',
    source_path: `C:\\Users\\a\\.claude\\skills\\${name}`,
    plugin_name: null,
    project_root: null,
    disabled_reason: null,
    shadowed_by_skill_id: null,
    stale: false,
    ...over
  } as InventorySkillRow
}
function lint(skillId: number, ruleId: string, over: Partial<LintFindingRow> = {}): LintFindingRow {
  return {
    id: skillId * 100,
    skill_id: skillId,
    rule_id: ruleId,
    severity: 'warning',
    message: `${ruleId} on ${skillId}`,
    detail: null,
    file_path: 'SKILL.md',
    line_number: 1,
    detected_at: SCANNED_AT,
    ...over
  }
}
function agent(name: string, over: Partial<AgentRow> = {}): AgentRow {
  return {
    scope: 'user',
    project_path: null,
    plugin: null,
    name,
    description: 'Helps',
    source_path: `/home/a/.claude/agents/${name}.md`,
    status: 'loaded',
    problem: null,
    model: null,
    tools: null,
    disallowed_tools: null,
    skills: null,
    permission_mode: null,
    memory: null,
    fields: ['name', 'description'],
    ...over
  }
}
function install(over: Partial<PluginInstall> = {}): PluginInstall {
  return {
    scope: 'user',
    install_path: '/plugins/demo/1.0.0',
    project_path: null,
    installed_version: '1.0.0',
    available_version: '1.2.0',
    git_commit_sha: null,
    disabled_reason: null,
    project_missing: false,
    enablement_known: true,
    ...over
  } as PluginInstall
}
const plugin = (name: string, installs: PluginInstall[]): PluginRow =>
  ({ name, marketplace: 'market', available_version: '1.2.0', installs }) as PluginRow
const mcpFinding = (over: Partial<McpLintFinding> = {}): McpLintFinding => ({
  ruleId: 'mcp-command-not-found',
  severity: 'info',
  message: 'The user config runs uvx',
  scope: 'user',
  projectPath: null,
  ...over
})
const server = (
  name: string,
  findings: McpLintFinding[],
  prefix = name,
  projectPaths: string[] = []
): HealthInput['mcp'][0] => ({
  id: `configured:${name}`,
  name,
  prefix,
  projectPaths,
  findings
})
const record = (over: Partial<ScanSourceSummary> & { name: string }): HealthInput['scan'][0] => ({
  source: { status: 'complete', ...over },
  finishedAt: SCANNED_AT
})
const scanWith = (...changed: ReturnType<typeof record>[]): HealthInput['scan'] => [
  ...SOURCES.filter((name) => !changed.some(({ source }) => source.name === name)).map((name) =>
    record({ name })
  ),
  ...changed
]
const USER_SETTINGS: HookSource = { kind: 'settings', scope: 'user', path: '/home/a/settings.json' }
const hook = (over: Partial<HookRow> = {}): HookRow => ({
  event: 'Stop',
  matcher: null,
  condition: null,
  target: { type: 'command', program: 'check', script: null, hidesMore: false },
  timeoutSeconds: null,
  runsInBackground: false,
  source: USER_SETTINGS,
  state: 'active',
  script: null,
  problems: [{ code: 'missing-field', field: 'command' }],
  ...over
})
const hooksWith = (
  over: Partial<NonNullable<HealthInput['hooks']>> = {}
): Partial<HealthInput> => ({
  hooks: { readAt: SCANNED_AT, hooks: [], unread: [], complete: true, incompleteIn: [], ...over }
})
function input(over: Partial<HealthInput> = {}): HealthInput {
  return {
    skills: [],
    agents: [],
    lint: [],
    staleJudged: true,
    mcp: [],
    plugins: [],
    catalogUpdatedAt: new Map(),
    scan: scanWith(),
    unavailableFolder: null,
    scanRunning: false,
    context: null,
    hooks: { readAt: SCANNED_AT, hooks: [], unread: [], complete: true, incompleteIn: [] },
    ...over
  }
}
const found = (over: Partial<HealthInput>): ObservedFinding[] => buildHealth(input(over)).findings
const rules = (over: Partial<HealthInput>): string[] => found(over).map(({ ruleId }) => ruleId)
const stateOf = (over: Partial<HealthInput>, name: string): string | undefined =>
  buildHealth(input(over)).sources.find((source) => source.name === name)?.state

describe('the projects a finding is about', () => {
  const projectsOf = (over: Partial<HealthInput>): string[][] =>
    found(over).map(({ projectPaths }) => projectPaths)
  const installedIn = (project: string, over: Partial<PluginInstall> = {}): PluginInstall =>
    install({ scope: 'project', project_path: project, available_version: '1.0.0', ...over })

  it('are all those that share the plugin whose hook is broken', () => {
    const source: HookSource = {
      kind: 'plugin',
      plugin: 'kit@market',
      path: '/plugins/kit/1.0.0/hooks/hooks.json'
    } as HookSource
    expect(
      projectsOf(
        hooksWith({
          hooks: [
            { project: '/work/a', hook: hook({ source }) },
            { project: '/work/b', hook: hook({ source }) }
          ]
        })
      )
    ).toEqual([['/work/a', '/work/b']])
  })

  it('are only those whose own copy of a plugin is out of date', () => {
    expect(
      projectsOf({
        plugins: [
          plugin('kit', [
            installedIn('/work/a', { installed_version: '2.0.0', available_version: '2.0.0' }),
            installedIn('/work/b', { installed_version: '1.0.0', available_version: '2.0.0' }),
            install({ installed_version: '1.0.0', available_version: '2.0.0' })
          ])
        ]
      })
    ).toEqual([['/work/b']])
  })

  it('are those of every server in a name collision, whichever comes first', () => {
    const collision = mcpFinding({ ruleId: 'mcp-prefix-collision', scope: null })
    expect(
      projectsOf({
        mcp: [
          server('my.server', [collision], 'my_server'),
          server('my_server', [collision], 'my_server', ['/work/app'])
        ]
      })
    ).toEqual([['/work/app']])
  })

  it('leave out a project that declares a server when only the user’s copy has the problem', () => {
    expect(projectsOf({ mcp: [server('docs', [mcpFinding()], 'docs', ['/work/app'])] })).toEqual([
      []
    ])
  })

  it('leave out a project whose own copy of a plugin’s server is fine', () => {
    const problems = [
      mcpFinding({ scope: 'plugin', ruleId: 'mcp-server-skipped' }),
      mcpFinding({ scope: 'plugin', ruleId: 'mcp-server-skipped', projectPath: '/work/b' })
    ]
    const fromPlugin = server('db', problems, 'plugin_kit_db', ['/work/a', '/work/b'])
    const plugins = [
      plugin('kit', [
        install({ available_version: '1.0.0' }),
        installedIn('/work/a'),
        installedIn('/work/b')
      ])
    ]
    expect(projectsOf({ plugins, mcp: [{ ...fromPlugin, id: 'plugin:kit:db' }] }).sort()).toEqual([
      [],
      ['/work/b']
    ])
  })

  it('leave out a project that turned off the plugin a server comes from', () => {
    const projects = ['/work/a', '/work/off', '/work/gone']
    const fromPlugin = {
      ...server(
        'db',
        [
          mcpFinding({ scope: null, ruleId: 'mcp-prefix-collision' }),
          ...projects.map((projectPath) =>
            mcpFinding({ scope: 'plugin', ruleId: 'mcp-server-skipped', projectPath })
          )
        ],
        'plugin_kit_db',
        projects
      ),
      id: 'plugin:kit:db'
    }
    const plugins = [
      plugin('kit', [
        installedIn('/work/a'),
        installedIn('/work/off', { disabled_reason: 'plugin' }),
        installedIn('/work/gone', { project_missing: true })
      ])
    ]
    expect(projectsOf({ plugins, mcp: [fromPlugin] }).sort()).toEqual([
      [],
      [],
      ['/work/a'],
      ['/work/a']
    ])
  })

  it('leave out a project that turned the plugin off or was deleted', () => {
    expect(
      projectsOf({
        plugins: [
          plugin('kit', [
            installedIn('/work/a'),
            installedIn('/work/off', { disabled_reason: 'plugin' }),
            installedIn('/work/gone', { project_missing: true })
          ])
        ],
        agents: [
          agent('helper', {
            scope: 'plugin',
            plugin: 'kit@market',
            source_path: '/plugins/demo/1.0.0/agents/helper.md',
            problem: 'settings-unreadable'
          })
        ]
      })
    ).toEqual([['/work/a']])
  })

  it('are those that have the very version of a plugin the skill or agent is in', () => {
    const plugins = [
      plugin('kit', [
        installedIn('/work/a', { install_path: '/plugins/kit/1' }),
        installedIn('/work/b', { install_path: '/plugins/kit/10' })
      ])
    ]
    expect(
      projectsOf({
        plugins,
        skills: [
          skill(1, 's', {
            source_type: 'plugin',
            plugin_name: 'kit@market',
            source_path: '/plugins/kit/1/skills/s'
          })
        ],
        lint: [lint(1, 'missing-description')],
        agents: [
          agent('helper', {
            scope: 'plugin',
            plugin: 'kit@market',
            source_path: '/plugins/kit/10/agents/helper.md',
            problem: 'settings-unreadable'
          })
        ]
      })
    ).toEqual([['/work/a'], ['/work/b']])
  })

  it('are the one a project’s skill is in, and none for the user’s', () => {
    expect(
      projectsOf({
        skills: [
          skill(1, 'a', { source_type: 'project', project_root: '/work/app' }),
          skill(2, 'b')
        ],
        lint: [lint(1, 'missing-description'), lint(2, 'missing-description')]
      })
    ).toEqual([['/work/app'], []])
  })
})

describe('what the scans couldn’t read', () => {
  const gapsOf = (over: Partial<HealthInput>): ReturnType<typeof buildHealth>['gaps'] =>
    buildHealth(input(over)).gaps

  it('is nothing after complete scans, whatever the history scans did', () => {
    expect(
      gapsOf({ scan: scanWith(record({ name: 'archivePrompts', status: 'failed' })) })
    ).toEqual({ everywhere: false, files: [], folders: [] })
  })

  it('names files and folders, and leaves out projects without access or deleted', () => {
    expect(
      gapsOf({
        scan: scanWith(
          record({
            name: 'scanSkills',
            status: 'partial',
            unreadFolders: ['/work/a/.claude'],
            issues: [
              { code: 'permission_required', path: '/work/b' },
              { code: 'project_missing', path: '/work/c' }
            ]
          }),
          record({
            name: 'scanMcpDeclarations',
            status: 'partial',
            issues: [{ code: 'source_invalid', path: '/work/d/.mcp.json' }]
          })
        )
      })
    ).toEqual({ everywhere: false, files: ['/work/d/.mcp.json'], folders: ['/work/a/.claude'] })
  })

  it('is nothing when a scan says it only skipped links', () => {
    expect(
      gapsOf({
        scan: scanWith(record({ name: 'scanSkills', status: 'partial', unreadFolders: [] }))
      })
    ).toEqual({ everywhere: false, files: [], folders: [] })
  })

  it.each<[string, Partial<HealthInput>]>([
    ['a scan failed', { scan: scanWith(record({ name: 'scanAgents', status: 'failed' })) }],
    [
      'a scan hasn’t run',
      { scan: scanWith().filter(({ source }) => source.name !== 'scanSkills') }
    ],
    [
      'a scan doesn’t say what it missed',
      { scan: scanWith(record({ name: 'scanPluginRegistry', status: 'partial' })) }
    ],
    ['the scan stopped', { scan: scanWith(record({ name: 'scanWorker', status: 'failed' })) }],
    ['a scan is still replacing what is listed', { scanRunning: true }],
    ['the Claude Code folder can’t be read', { unavailableFolder: '/home/a/.claude' }],
    [
      'there are too many to name',
      {
        scan: scanWith(
          record({
            name: 'scanSkills',
            status: 'partial',
            unreadFolders: Array.from({ length: 101 }, (_, n) => `/work/${n}`)
          })
        )
      }
    ]
  ])('could be anything when %s', (_reason, over) => {
    expect(gapsOf(over).everywhere).toBe(true)
  })
})

describe('where a problem can be missing', () => {
  const NONE = { everywhere: false, files: [], folders: [] }
  const hooks = (over: object = {}): HealthInput['hooks'] => ({
    readAt: SCANNED_AT,
    hooks: [],
    unread: [],
    complete: true,
    incompleteIn: [],
    ...over
  })
  const problemGapsOf = (
    over: Partial<HealthInput>
  ): ReturnType<typeof buildHealth>['problemGaps'] => buildHealth(input(over)).problemGaps

  it('is nowhere after every check ran', () => {
    expect(problemGapsOf({ hooks: hooks() })).toEqual(NONE)
  })

  it.each(['failed', 'partial'] as const)(
    'is anywhere when the lint is %s, though the lists are complete',
    (status) => {
      const over = { hooks: hooks(), scan: scanWith(record({ name: 'runLinter', status })) }
      expect(problemGapsOf(over).everywhere).toBe(true)
      expect(buildHealth(input(over)).gaps).toEqual(NONE)
    }
  )

  it('is anywhere when the hooks weren’t read, or the shared ones not fully', () => {
    expect(problemGapsOf({ hooks: null }).everywhere).toBe(true)
    const shared = hooks({ complete: false, incompleteIn: ['/work/a', null] })
    expect(problemGapsOf({ hooks: shared }).everywhere).toBe(true)
  })

  it('is in the project whose hooks were not read fully, and only there', () => {
    const one = hooks({ complete: false, incompleteIn: ['/work/a'] })
    expect(problemGapsOf({ hooks: one })).toEqual({ ...NONE, folders: ['/work/a'] })
  })

  it('is nowhere for a file that doesn’t matter, such as one of a plugin that is off', () => {
    const unread = [
      {
        project: null,
        source: { kind: 'plugin', plugin: 'off@m', path: '/plugins/off/hooks.json' } as HookSource,
        status: 'invalid' as const,
        state: 'plugin-off' as HookState
      }
    ]
    expect(problemGapsOf({ hooks: hooks({ unread }) })).toEqual(NONE)
  })

  it('is wherever the scans missed something too', () => {
    expect(problemGapsOf({ hooks: hooks(), scanRunning: true }).everywhere).toBe(true)
  })
})

describe('findings', () => {
  it('gives one finding for each of the four problems of issue #118', () => {
    const findings = found({
      skills: [
        skill(1, 'broken'),
        skill(2, 'shadowed', { source_type: 'project', project_root: 'C:\\repo' })
      ],
      lint: [lint(1, 'yaml-frontmatter', { severity: 'error' }), lint(2, 'name-collision')],
      mcp: [server('docs', [mcpFinding()])],
      plugins: [plugin('tool', [install()])],
      catalogUpdatedAt: new Map([['market', '2026-12-29T08:00:00.000Z']])
    })
    expect(findings.map(({ ruleId, severity }) => [ruleId, severity])).toEqual([
      ['yaml-frontmatter', 'error'],
      ['name-collision', 'warning'],
      ['mcp-command-not-found', 'info'],
      ['plugin-update', 'info']
    ])
    expect(findings[0].target).toEqual({
      kind: 'resource',
      ref: { kind: 'skill', key: 'global:c:/users/a/.claude/skills/broken' }
    })
    expect(findings[1].scope).toEqual({ level: 'project', projectPath: 'C:\\repo', plugin: null })
    expect(findings[2].resource).toEqual({ kind: 'mcp', key: 'configured:docs' })
    // The catalog's age, not the scan's: Megatron never asks the network for versions.
    expect(findings[3]).toMatchObject({
      resource: { kind: 'plugin', key: 'tool@market' },
      observedAt: '2026-12-29T08:00:00.000Z'
    })
  })

  it('keeps ids when a rebuild gives the same rows new ids in another order', () => {
    const ids = (first: number, second: number): string[] =>
      found({
        skills: [skill(first, 'a'), skill(second, 'b')].sort((x, y) => x.id - y.id),
        lint: [lint(first, 'broken-file-paths'), lint(second, 'broken-file-paths')]
      }).map(({ id }) => id)
    expect(ids(1, 2)).toEqual(ids(9, 4))
    expect(new Set(ids(1, 2)).size).toBe(2)
    for (const id of ids(1, 2)) expect(id).toMatch(HEALTH_FINDING_ID)
  })

  it('groups one rule on one skill, listing each fact once', () => {
    const [finding, ...others] = found({
      skills: [skill(1, 'a')],
      lint: [
        lint(1, 'broken-file-paths', { message: 'x.md is missing' }),
        lint(1, 'broken-file-paths', { message: 'y.md is missing', line_number: 9 }),
        lint(1, 'broken-file-paths', { message: 'x.md is missing', line_number: 12 })
      ]
    })
    expect(others).toEqual([])
    expect(finding.details).toEqual(['x.md is missing', 'y.md is missing'])
    expect(finding.facts).toHaveLength(2)
  })

  it('has the same facts after a line moves, and another fact after a new problem', () => {
    const facts = (...rows: Partial<LintFindingRow>[]): string[] =>
      found({
        skills: [skill(1, 'a')],
        lint: rows.map((row) => lint(1, 'broken-file-paths', row))
      })[0].facts
    const before = facts({ message: 'x', line_number: 1 })
    expect(facts({ message: 'x', line_number: 40 })).toEqual(before)
    expect(facts({ message: 'x' }, { message: 'y' })).toEqual([...before, expect.any(String)])
    expect(facts({ message: 'x', severity: 'error' })).not.toEqual(before)
  })

  it('shows at most 20 details and counts the rest, but remembers every fact', () => {
    const [finding] = found({
      skills: [skill(1, 'a')],
      lint: Array.from({ length: 25 }, (_, n) =>
        lint(1, 'broken-file-paths', { message: `file ${n}` })
      )
    })
    expect(finding.details).toHaveLength(20)
    expect(finding.moreDetails).toBe(5)
    expect(finding.facts).toHaveLength(25)
  })

  it('keeps one MCP rule apart per place it is declared', () => {
    const findings = found({
      mcp: [
        server('docs', [
          mcpFinding(),
          mcpFinding({ scope: 'local', projectPath: 'C:\\repo', message: 'The local config' })
        ])
      ]
    })
    expect(new Set(findings.map(({ id }) => id)).size).toBe(2)
    expect(findings.map(({ scope }) => scope.projectPath).sort()).toEqual(['C:\\repo', null])
  })

  it('reports two servers sharing a prefix once', () => {
    const collision = (message: string): McpLintFinding =>
      mcpFinding({
        ruleId: 'mcp-prefix-collision',
        severity: 'warning',
        message,
        scope: null
      })
    const findings = found({
      mcp: [
        server('my server', [collision('shares with my_server')], 'my_server'),
        server('my_server', [collision('shares with my server')], 'my_server')
      ]
    })
    expect(findings).toHaveLength(1)
    expect(findings[0].details).toHaveLength(2)
  })

  it('reports unused skills together, only when there was enough history to judge', () => {
    const skills = [skill(1, 'a', { stale: true }), skill(2, 'b', { stale: true }), skill(3, 'c')]
    const findings = found({ skills })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      ruleId: 'unused-skills',
      severity: 'info',
      resource: null,
      details: ['a', 'b'],
      target: { kind: 'section', section: 'skills' }
    })
    expect(found({ skills, staleJudged: false })).toEqual([])
    expect(found({ skills: [skill(3, 'c')] })).toEqual([])
  })

  it('offers an update only for an install that is on, still there, and older', () => {
    const updates = (...installs: PluginInstall[]): string[] =>
      rules({ plugins: [plugin('tool', installs)] })
    expect(updates(install({ installed_version: '1.2.0' }))).toEqual([])
    expect(updates(install({ disabled_reason: 'plugin' }))).toEqual([])
    expect(updates(install({ project_missing: true }))).toEqual([])
    expect(updates(install({ installed_version: '1.2.0' }), install())).toEqual(['plugin-update'])
  })

  it('mentions descriptions Claude Code left out, and stays silent when nothing was measured', () => {
    const skills = [skill(1, 'a'), skill(2, 'b')]
    expect(found({ skills, context: null })).toEqual([])
    expect(found({ skills, context: { measuredAt: SCANNED_AT, strippedSkillIds: [] } })).toEqual([])
    expect(
      found({ skills, context: { measuredAt: SCANNED_AT, strippedSkillIds: [2] } })
    ).toMatchObject([{ ruleId: 'skill-descriptions-cut', severity: 'info', details: ['b'] }])
  })

  it('puts errors first, then warnings, then the rest', () => {
    expect(
      found({
        skills: [skill(1, 'a', { stale: true }), skill(2, 'b')],
        lint: [lint(1, 'missing-mcp-server'), lint(2, 'missing-description', { severity: 'error' })]
      }).map(({ severity }) => severity)
    ).toEqual(['error', 'warning', 'info'])
  })

  it('returns at most 1000 findings, keeping the most severe', () => {
    const count = 1002
    const result = buildHealth(
      input({
        skills: Array.from({ length: count }, (_, n) => skill(n + 1, `skill-${n}`)),
        lint: Array.from({ length: count }, (_, n) =>
          lint(n + 1, 'missing-description', { severity: n === count - 1 ? 'error' : 'warning' })
        )
      })
    )
    expect(result.findings).toHaveLength(1000)
    expect(result.omittedFindings).toBe(2)
    expect(result.findings[0].severity).toBe('error')
  })

  it('ignores a lint row whose skill is gone', () => {
    expect(found({ lint: [lint(7, 'broken-file-paths')] })).toEqual([])
  })
})

describe('scan problems', () => {
  it('reports folders that need access once, whichever sources met them', () => {
    const issues = (...paths: string[]): ScanSourceSummary['issues'] =>
      paths.map((path) => ({ code: 'permission_required', path }))
    const findings = found({
      scan: scanWith(
        record({ name: 'scanSkills', status: 'partial', issues: issues('C:\\one', 'C:\\two') }),
        record({ name: 'scanMcpDeclarations', status: 'partial', issues: issues('C:\\one') })
      )
    })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({
      ruleId: 'scan-needs-access',
      details: ['C:\\one', 'C:\\two'],
      target: { kind: 'settings', pane: 'claude-code' }
    })
  })

  it('names where an unapproved link leads', () => {
    expect(
      found({
        scan: scanWith(
          record({
            name: 'scanSkills',
            status: 'partial',
            issues: [{ code: 'link_unapproved', path: 'C:\\s\\a', target: 'D:\\shared' }]
          })
        )
      })[0].details
    ).toEqual(['C:\\s\\a → D:\\shared'])
  })

  it('names a source that failed, but not the history kept because of it', () => {
    const findings = found({
      scan: scanWith(
        record({ name: 'scanTranscripts', status: 'failed', failureReason: 'timeout' }),
        record({ name: 'archiveTokens', status: 'partial' })
      )
    })
    expect(findings).toMatchObject([
      { ruleId: 'scan-incomplete', severity: 'warning', details: ['Transcripts'] }
    ])
  })

  it('leads with the Claude Code folder itself while it cannot be read', () => {
    const over = { unavailableFolder: 'E:\\claude', skills: [skill(1, 'a')] }
    expect(found(over)[0]).toMatchObject({
      ruleId: 'claude-folder-unavailable',
      severity: 'error',
      details: ['E:\\claude']
    })
    for (const name of ['skills', 'plugins', 'mcp', 'hooks', 'unused-skills'])
      expect(stateOf(over, name)).toBe('not-checked')
  })
})

describe('agents', () => {
  const pluginAgent = (over: Partial<AgentRow> = {}): AgentRow =>
    agent('helper', {
      scope: 'plugin',
      plugin: 'demo@market',
      source_path: '/plugins/demo/1.0.0/agents/helper.md',
      ...over
    })

  it('calls an agent Claude Code skips an error, and says why', () => {
    const findings = found({
      agents: [
        agent('silent', { status: 'skipped', problem: 'missing-description', description: null }),
        agent('a:b', { status: 'skipped', problem: 'invalid-name' }),
        agent('torn', { status: 'skipped', problem: 'settings-unreadable' }),
        agent('huge', { status: 'unknown', problem: 'over-limit' }),
        agent('fine')
      ]
    })
    expect(
      findings.map((finding) => [finding.resourceName, finding.ruleId, finding.severity])
    ).toEqual([
      ['a:b', 'agent-skipped', 'error'],
      ['silent', 'agent-skipped', 'error'],
      ['torn', 'agent-skipped', 'error']
    ])
    expect(findings[1]).toMatchObject({
      details: ['It has no description. (/home/a/.claude/agents/silent.md)'],
      resource: { kind: 'agent' },
      target: {
        kind: 'resource',
        ref: { kind: 'agent', key: 'user:/home/a/.claude/agents/silent.md' }
      },
      coverage: 'checked'
    })
  })

  it('warns once when one folder gives two agents the same name', () => {
    const nested = agent('review', { source_path: '/home/a/.claude/agents/deep/other.md' })
    const inProject = agent('review', {
      scope: 'project',
      project_path: '/repo',
      source_path: '/repo/.claude/agents/review.md'
    })
    const inPackage = { ...inProject, source_path: '/repo/web/.claude/agents/review.md' }
    expect(rules({ agents: [agent('review'), inProject, inPackage] })).toEqual([])
    const [finding, ...rest] = found({ agents: [agent('review'), nested, inProject] })
    expect(rest).toEqual([])
    expect(finding).toMatchObject({ ruleId: 'agent-name-shared', severity: 'warning' })
    expect(finding.details).toEqual([
      '/home/a/.claude/agents/deep/other.md',
      '/home/a/.claude/agents/review.md'
    ])
  })

  it('mentions a listed skill it did not find, only after reading every skill', () => {
    const agents = [
      agent('review', { skills: ['deploy', 'tidy', 'format:lint', 'web:nested', 'gone'] })
    ]
    const skills = [
      skill(1, 'deploy'),
      skill(2, 'tidy', { source_type: 'plugin', plugin_name: 'format@market' }),
      skill(3, 'lint', { source_type: 'plugin', plugin_name: 'format@market' }),
      skill(4, 'web:nested')
    ]
    expect(found({ agents, skills })).toMatchObject([
      { ruleId: 'agent-skill-not-found', severity: 'info', details: ['gone'] }
    ])
    const scan = scanWith(record({ name: 'scanSkills', status: 'partial' }))
    expect(rules({ agents, skills, scan })).not.toContain('agent-skill-not-found')
  })

  it('looks for a project’s skills only in that project', () => {
    const elsewhere = skill(1, 'deploy', { source_type: 'project', project_root: '/other' })
    const inRepo = (path: string): AgentRow =>
      agent('review', { scope: 'project', project_path: path, skills: ['deploy'] })
    expect(rules({ agents: [inRepo('/repo')], skills: [elsewhere] })).toEqual([
      'agent-skill-not-found'
    ])
    expect(rules({ agents: [inRepo('/other')], skills: [elsewhere] })).toEqual([])
    // A user's agent runs in any project, so a skill in one of them is enough.
    expect(
      rules({ agents: [agent('review', { skills: ['deploy'] })], skills: [elsewhere] })
    ).toEqual([])
  })

  it('names the settings a plugin’s agent can’t use, while its plugin is on', () => {
    const agents = [pluginAgent({ fields: ['hooks', 'model', 'permissionMode', 'custom'] })]
    const on = [plugin('demo', [install({ available_version: null })])]
    expect(
      found({ agents, plugins: on }).filter(({ ruleId }) => ruleId !== 'plugin-update')
    ).toMatchObject([
      {
        ruleId: 'agent-settings-ignored',
        severity: 'info',
        resourceName: 'helper',
        details: ['hooks', 'permissionMode']
      }
    ])
    for (const over of [{ disabled_reason: 'user' }, { project_missing: true }])
      expect(rules({ agents, plugins: [plugin('demo', [install(over)])] })).toEqual([])
    const own = [agent('mine', { fields: ['hooks', 'permissionMode'] })]
    expect(rules({ agents: own })).toEqual([])
  })

  it('says when a plugin’s agent loads without its unreadable settings', () => {
    const agents = [pluginAgent({ problem: 'settings-unreadable', fields: [] })]
    const plugins = [plugin('demo', [install({ installed_version: '1.2.0' })])]
    expect(found({ agents, plugins })).toMatchObject([
      { ruleId: 'agent-file-unreadable', severity: 'warning', details: [agents[0].source_path] }
    ])
  })

  it('judges only the copy of a plugin’s agent that is in use', () => {
    const newer = '/plugins/demo/2.0.0/agents/helper.md'
    const agents = [
      pluginAgent({ memory: 'old' }),
      pluginAgent({ memory: 'new', source_path: newer })
    ]
    const installs = [
      install({ disabled_reason: 'user' }),
      install({ install_path: '/plugins/demo/2.0.0', installed_version: '1.2.0' })
    ]
    expect(found({ agents, plugins: [plugin('demo', installs)] })).toMatchObject([
      { details: ['memory: new'], target: { ref: { key: 'plugin:demo@market:helper' } } }
    ])
  })

  it('reports hooks an agent writes incorrectly, once the agent itself can be read', () => {
    const [good, torn] = [
      agent('good'),
      agent('torn', { status: 'skipped', problem: 'settings-unreadable' })
    ]
    const unread = [good, torn].map(({ name, source_path: path }) => ({
      project: null,
      source: { kind: 'agent' as const, agent: name, path },
      status: 'invalid' as const,
      state: 'with-agent' as const
    }))
    expect(
      found({ agents: [good, torn], ...hooksWith({ unread, complete: false }) }).map((finding) => [
        finding.ruleId,
        finding.resourceName
      ])
    ).toEqual([
      ['agent-skipped', 'torn'],
      ['hook-invalid', 'good']
    ])
  })

  it('notes a permission mode or memory value the docs don’t list', () => {
    const agents = [
      agent('odd', { permission_mode: 'yolo', memory: 'global' }),
      agent('fine', { permission_mode: 'manual', memory: 'local' })
    ]
    expect(found({ agents })).toMatchObject([
      {
        ruleId: 'agent-value-unknown',
        severity: 'info',
        details: ['permissionMode: yolo', 'memory: global']
      }
    ])
  })

  it('has its own coverage, which decides when a finding is gone', () => {
    expect(stateOf({}, 'agents')).toBe('checked')
    const scan = scanWith(record({ name: 'scanAgents', status: 'partial' }))
    expect(stateOf({ scan }, 'agents')).toBe('partial')
    expect(buildHealth(input({ scan })).isSettled('agent-skipped')).toBe(false)
    expect(buildHealth(input()).isSettled('agent-skipped')).toBe(true)
    const noSkills = scanWith(record({ name: 'scanSkills', status: 'partial' }))
    expect(buildHealth(input({ scan: noSkills })).isSettled('agent-skill-not-found')).toBe(false)
  })
})

describe('hooks', () => {
  it('gives one finding per rule and file, and opens the panel that lists them', () => {
    const findings = found(
      hooksWith({
        hooks: [
          { project: null, hook: hook() },
          { project: null, hook: hook({ event: 'PreToolUse' }) },
          {
            project: 'C:\\repo',
            hook: hook({
              source: { kind: 'settings', scope: 'local', path: 'C:\\repo\\settings.local.json' },
              problems: [{ code: 'if-never-runs', field: null }]
            })
          },
          {
            project: null,
            hook: hook({
              source: { kind: 'plugin', plugin: 'demo@market', path: '/p/hooks.json' },
              problems: [{ code: 'script-missing', field: null }]
            })
          }
        ]
      })
    )
    expect(
      findings.map(({ ruleId, severity, details }) => [ruleId, severity, details.length])
    ).toEqual([
      ['hook-invalid', 'error', 2],
      ['hook-never-runs', 'warning', 1],
      ['hook-script-missing', 'warning', 1]
    ])
    expect(findings[0].details[0]).toBe(
      'Stop: The “command” field is missing. (/home/a/settings.json)'
    )
    expect(findings[0].target).toEqual({ kind: 'hooks', project: null })
    expect(findings[1]).toMatchObject({
      scope: { level: 'local', projectPath: 'C:\\repo', plugin: null },
      target: { kind: 'hooks', project: 'C:\\repo' }
    })
    expect(findings[2]).toMatchObject({ resourceName: 'demo', scope: { plugin: 'demo@market' } })
  })

  it('leaves out notes, and mistakes in hooks that are switched off', () => {
    const notes = (
      ['unknown-event', 'unknown-type', 'matcher-ignored', 'once-ignored'] as const
    ).map((code) => ({ project: null, hook: hook({ problems: [{ code, field: null }] }) }))
    const off = (['hooks-off', 'plugin-off', 'skill-off'] as const).map((state) => ({
      project: null,
      hook: hook({ state })
    }))
    expect(rules(hooksWith({ hooks: [...notes, ...off] }))).toEqual([])
  })

  it('keeps the mistakes of two plugins apart when one marketplace file declares both', () => {
    const declaredBy = (plugin: string): { project: null; hook: HookRow } => ({
      project: null,
      hook: hook({ source: { kind: 'plugin', plugin, path: '/m/marketplace.json' } })
    })
    const findings = found(hooksWith({ hooks: [declaredBy('a@m'), declaredBy('b@m')] }))
    expect(findings.map(({ resourceName }) => resourceName)).toEqual(['a', 'b'])
    expect(new Set(findings.map(({ id }) => id)).size).toBe(2)
  })

  it('blames a plugin only for a file that is broken, and in use', () => {
    const unread = (
      status: 'invalid' | 'needs-access' | 'unreadable',
      state: HookState = 'active'
    ): object[] =>
      found(
        hooksWith({
          unread: [
            {
              project: null,
              source: { kind: 'plugin', plugin: 'demo@market', path: '/p/hooks.json' },
              status,
              state
            }
          ]
        })
      )
    expect(unread('invalid')).toMatchObject([{ ruleId: 'hook-file-unreadable' }])
    expect(unread('invalid', 'plugin-off')).toEqual([])
    expect(unread('needs-access')).toMatchObject([
      { ruleId: 'scan-needs-access', details: ['/p/hooks.json'] }
    ])
    expect(unread('unreadable')).toMatchObject([
      { ruleId: 'scan-unreadable', details: ['/p/hooks.json'] }
    ])
  })

  it('reports a settings file it could not read beside the scan’s own, once', () => {
    const unread = [
      {
        project: null,
        source: USER_SETTINGS,
        status: 'invalid' as const,
        state: 'active' as const
      },
      {
        project: null,
        source: { kind: 'plugin' as const, plugin: 'demo@market', path: '/p/hooks.json' },
        status: 'invalid' as const,
        state: 'active' as const
      }
    ]
    const over = {
      ...hooksWith({ unread, complete: false }),
      scan: scanWith(
        record({
          name: 'scanPluginRegistry',
          status: 'partial',
          issues: [{ code: 'settings_invalid', path: USER_SETTINGS.path }]
        })
      )
    }
    expect(found(over)).toMatchObject([
      { ruleId: 'hook-file-unreadable', resourceName: 'demo', details: ['/p/hooks.json'] },
      { ruleId: 'scan-unreadable', details: [USER_SETTINGS.path] }
    ])
    expect(stateOf(over, 'hooks')).toBe('partial')
    expect(stateOf({ hooks: null }, 'hooks')).toBe('not-checked')
    expect(buildHealth(input(over)).isSettled('hook-invalid')).toBe(false)
    expect(buildHealth(input()).isSettled('hook-invalid')).toBe(true)
  })
})

describe('what was checked', () => {
  it('says so only for a source this launch read completely', () => {
    expect(buildHealth(input()).sources).toEqual([
      { name: 'skills', state: 'checked', checkedAt: SCANNED_AT },
      { name: 'agents', state: 'checked', checkedAt: SCANNED_AT },
      { name: 'plugins', state: 'checked', checkedAt: SCANNED_AT },
      { name: 'mcp', state: 'checked', checkedAt: SCANNED_AT },
      { name: 'hooks', state: 'checked', checkedAt: SCANNED_AT },
      { name: 'unused-skills', state: 'checked', checkedAt: SCANNED_AT }
    ])
    expect(stateOf({ scan: [] }, 'skills')).toBe('not-checked')
    expect(stateOf({ staleJudged: false }, 'unused-skills')).toBe('not-checked')
  })

  it('needs both the skill files and their checks', () => {
    const linter = (status: ScanSourceSummary['status']): Partial<HealthInput> => ({
      scan: scanWith(record({ name: 'runLinter', status }))
    })
    expect(stateOf(linter('partial'), 'skills')).toBe('partial')
    expect(stateOf(linter('failed'), 'skills')).toBe('partial')
    expect(
      stateOf(
        {
          scan: scanWith(
            record({ name: 'runLinter', status: 'failed' }),
            record({ name: 'scanSkills', status: 'failed' })
          )
        },
        'skills'
      )
    ).toBe('not-checked')
  })

  it('counts a deleted project folder as an answer, not a gap', () => {
    const over = {
      scan: scanWith(
        record({
          name: 'scanPluginRegistry',
          status: 'partial',
          issues: [{ code: 'project_missing', path: 'C:\\gone' }]
        })
      )
    }
    expect(stateOf(over, 'plugins')).toBe('checked')
    expect(found(over)).toMatchObject([{ ruleId: 'scan-project-missing', severity: 'info' }])
  })

  it('trusts no source after the scan worker stopped partway', () => {
    const over = {
      scan: scanWith(
        record({ name: 'scanWorker', status: 'failed', failureReason: 'worker_crash' })
      )
    }
    expect(stateOf(over, 'skills')).toBe('partial')
    expect(rules(over)).toEqual(['scan-incomplete'])
  })

  it('marks a finding with how well its source was read', () => {
    const [finding] = found({
      skills: [skill(1, 'a')],
      lint: [lint(1, 'broken-file-paths')],
      scan: scanWith(record({ name: 'scanSkills', status: 'partial' }))
    }).filter(({ ruleId }) => ruleId === 'broken-file-paths')
    expect(finding).toMatchObject({ coverage: 'partial', observedAt: SCANNED_AT })
  })
})

describe('whether a missing finding is really gone', () => {
  const settled = (over: Partial<HealthInput>, ruleId: string): boolean =>
    buildHealth(input(over)).isSettled(ruleId)
  const partialSkills = {
    scan: scanWith(
      record({
        name: 'scanSkills',
        status: 'partial',
        issues: [{ code: 'scan_limit', path: '/x' }]
      })
    )
  }

  it('is decided by the source that would have found it', () => {
    for (const rule of ['broken-file-paths', 'mcp-shadowed', 'plugin-update', 'unused-skills'])
      expect(settled({}, rule)).toBe(true)
    expect(settled(partialSkills, 'broken-file-paths')).toBe(false)
    expect(settled(partialSkills, 'mcp-shadowed')).toBe(true)
    expect(settled({ staleJudged: false }, 'unused-skills')).toBe(false)
    expect(settled({ staleJudged: false }, 'broken-file-paths')).toBe(true)
  })

  it('is unknown for /context until it is measured', () => {
    expect(settled({}, 'skill-descriptions-cut')).toBe(false)
    const context = { measuredAt: SCANNED_AT, strippedSkillIds: [] }
    expect(settled({ context }, 'skill-descriptions-cut')).toBe(true)
  })

  it('is unknown for a scan problem until every scan of this launch has reported', () => {
    expect(settled({}, 'scan-incomplete')).toBe(true)
    expect(settled({ scan: [record({ name: 'scanSkills' })] }, 'scan-incomplete')).toBe(false)
    expect(settled({ unavailableFolder: '/x' }, 'scan-incomplete')).toBe(false)
  })

  it('is unknown while a scan is replacing the rows', () => {
    expect(settled({ scanRunning: true }, 'broken-file-paths')).toBe(false)
  })

  it('is unknown while findings are left out', () => {
    const many = Array.from({ length: 1001 }, (_, n) => n + 1)
    const over = {
      skills: many.map((n) => skill(n, `s${n}`)),
      lint: many.map((n) => lint(n, 'broken-file-paths'))
    }
    expect(settled(over, 'missing-description')).toBe(false)
  })
})
