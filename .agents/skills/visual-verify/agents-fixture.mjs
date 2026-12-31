// Invented agents for the Agents pages: this machine's own would put real names in screenshots, and
// rarely show more than one state.

const WINDOWS = process.platform === 'win32'
const SEPARATOR = WINDOWS ? '\\' : '/'
const HOME = WINDOWS ? 'C:\\Fixture' : '/Users/fixture'
const at = (...parts) => [HOME, ...parts].join(SEPARATOR)
const PROJECT = at('team-app')
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString()

const agent = (name, overrides = {}) => ({
  scope: 'user',
  project_path: null,
  plugin: null,
  name,
  description: null,
  source_path: at('.claude', 'agents', `${name}.md`),
  status: 'loaded',
  problem: null,
  model: null,
  tools: null,
  disallowed_tools: null,
  skills: null,
  permission_mode: null,
  memory: null,
  fields: ['name', 'description'],
  ...overrides
})
const inProject = (name, overrides) =>
  agent(name, {
    scope: 'project',
    project_path: PROJECT,
    source_path: [PROJECT, '.claude', 'agents', `${name}.md`].join(SEPARATOR),
    ...overrides
  })
const fromPlugin = (name, overrides) =>
  agent(name, {
    scope: 'plugin',
    plugin: 'code-tools@fixture-market',
    source_path: at('.claude', 'plugins', 'cache', 'code-tools', '1.4.0', 'agents', `${name}.md`),
    ...overrides
  })

const REVIEWER = agent('reviewer', {
  description:
    'Reviews a change for mistakes before it is merged. Use it after finishing a feature, or when someone asks for a second look.',
  model: 'sonnet',
  tools: ['Read', 'Grep', 'Glob', 'Bash(git diff:*)', 'Bash(git log:*)'],
  disallowed_tools: ['Write'],
  skills: ['release-notse'],
  memory: 'project',
  fields: ['name', 'description', 'model', 'tools', 'disallowedTools', 'skills', 'memory', 'hooks']
})
const AGENTS = [
  REVIEWER,
  agent('note-keeper', { description: 'Turns a long conversation into short meeting notes.' }),
  inProject('release-checker', { status: 'skipped', problem: 'missing-description' }),
  inProject('test-writer', {
    description: 'Writes the missing tests for one file, then runs them.',
    model: 'haiku'
  }),
  fromPlugin('docs:api-writer', { description: 'Documents every public function of a package.' }),
  fromPlugin('formatter', { problem: 'settings-unreadable', fields: [] }),
  agent('changelog', {
    scope: 'plugin',
    plugin: 'old-kit@fixture-market',
    source_path: at('.claude', 'plugins', 'cache', 'old-kit', '0.9.0', 'agents', 'changelog.md'),
    description: 'Writes the changelog of a release.'
  })
]

const plugin = (name, version, disabledReason) => ({
  name,
  marketplace: 'fixture-market',
  marketplace_repo: null,
  installed_version: version,
  available_version: null,
  disabled_reason: disabledReason,
  skill_count: 0,
  installs: [
    {
      scope: 'user',
      install_path: at('.claude', 'plugins', 'cache', name, version),
      installed_at: hoursAgo(24 * 90),
      last_updated: hoursAgo(24 * 30),
      git_commit_sha: null,
      project_path: null,
      installed_version: version,
      disabled_reason: disabledReason,
      available_version: null,
      enablement_known: true,
      project_missing: false
    }
  ]
})
const PLUGINS = [plugin('code-tools', '1.4.0', null), plugin('old-kit', '0.9.0', 'plugin')]

// agentRef in src/shared/resource.ts, for the paths above.
const keyOf = ({ scope, plugin, name, source_path: path }) =>
  scope === 'plugin'
    ? `plugin:${plugin}:${name}`
    : `${scope}:${WINDOWS ? path.replaceAll('\\', '/').toLowerCase() : path}`

const ran = (runs, sessions, hours) => ({ runs, sessions, lastRunAt: hoursAgo(hours) })
const ACTIVITY = {
  runsSince: hoursAgo(24 * 40),
  agents: [
    { key: keyOf(AGENTS[0]), ...ran(148, 61, 2) },
    { key: keyOf(AGENTS[3]), ...ran(23, 9, 30) },
    { key: keyOf(AGENTS[4]), ...ran(5, 4, 24 * 9) }
  ],
  others: [
    { kind: 'built-in', name: 'Explore', candidates: [], ...ran(212, 88, 1) },
    { kind: 'built-in', name: 'general-purpose', candidates: [], ...ran(96, 40, 5) },
    { kind: 'no-file', name: 'old-reviewer', candidates: [], ...ran(12, 7, 24 * 30) },
    { kind: 'ambiguous', name: 'helper', candidates: ['a', 'b'], ...ran(1, 1, 24 * 12) }
  ]
}

const NEVER_RAN = {
  runsSince: ACTIVITY.runsSince,
  runs: 0,
  sessions: 0,
  lastRunAt: null,
  unclearRuns: 0,
  projects: [],
  tokens: null,
  recent: []
}

function runDetail(key) {
  const activity = ACTIVITY.agents.find((entry) => entry.key === key)
  if (activity === undefined) return NEVER_RAN
  const { runs, sessions, lastRunAt } = activity
  const elsewhere = at('billing-service')
  return {
    runsSince: ACTIVITY.runsSince,
    runs,
    sessions,
    lastRunAt,
    unclearRuns: 3,
    projects: [
      { project: PROJECT, count: runs - 2 },
      { project: elsewhere, count: 2 }
    ],
    tokens: {
      runs: runs - 1,
      input: 184_220,
      output: 402_118,
      cacheRead: 12_840_552,
      cacheCreation: 1_920_004
    },
    recent: Array.from({ length: Math.min(runs, 10) }, (_, index) => ({
      id: `agent-${index}`,
      startedAt: hoursAgo(2 + index * 7),
      project: index % 5 === 4 ? elsewhere : PROJECT,
      outputTokens: index === 0 ? null : 1_800 + index * 431
    }))
  }
}

const INSTRUCTIONS = `You review one change at a time.

## What to look for

1. Mistakes that would reach a user.
2. Missing tests for new behavior.
3. Names that hide what the code does.

Run \`git diff\` first, then read the files around it.

---

Say what is wrong, where, and why. Leave out anything you are not sure about.
`

export function agentsFixture(channel, args, mode) {
  if (channel === 'plugins:list') return PLUGINS
  if (mode === 'agents-none') return channel === 'agents:list' ? [] : { ...ACTIVITY, agents: [] }
  switch (channel) {
    case 'agents:list':
      return AGENTS
    case 'agents:activity':
      return ACTIVITY
    case 'agents:run-detail':
      return runDetail(args[0])
    case 'agents:instructions':
      return { status: 'read', text: INSTRUCTIONS }
    default:
      throw new Error(`No agents fixture for ${channel}`)
  }
}
