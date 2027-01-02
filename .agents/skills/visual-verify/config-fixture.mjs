// Every state of the Configuration page, with invented settings: the harness runs on a real
// ~/.claude, whose settings don't belong in a screenshot.

const WINDOWS = process.platform === 'win32'
const HOME = WINDOWS ? 'C:\\Fixture' : '/Users/fixture'
const at = (...parts) => [HOME, ...parts].join(WINDOWS ? '\\' : '/')
export const CONFIG_PROJECT = at('team-app')
const PROJECTS = [
  CONFIG_PROJECT,
  at('a-project-with-a-rather-long-folder-name'),
  at('notes'),
  at('work', 'api')
]
const USER = at('.claude', 'settings.json')
const SHARED = at('team-app', '.claude', 'settings.json')
const LOCAL = at('team-app', '.claude', 'settings.local.json')
const SCOPES = { [USER]: 'user', [SHARED]: 'project', [LOCAL]: 'local' }

const value = (text, redacted = false) => ({ kind: 'value', text: String(text), redacted })
const list = (...items) => ({ kind: 'list', items, redacted: false })
const names = (...entries) => ({ kind: 'names', names: entries })
const HIDDEN = { kind: 'withheld' }
const set = (path, display, ...notes) => ({ path, scope: SCOPES[path], display, notes })
const inEffect = (...from) => ({ state: 'in-effect', from })
const unknown = (reason) => ({ state: 'unknown', reason })
const setting = (key, result, ...definitions) => ({ key, result, definitions })

const OWN_SETTINGS = [
  setting('apiKeyHelper', inEffect(USER), set(USER, HIDDEN)),
  setting('enabledPlugins.formatter@team', inEffect(USER), set(USER, value(true))),
  setting('env.EDITOR', inEffect(USER), set(USER, HIDDEN)),
  setting('hooks', inEffect(USER), set(USER, names('Stop'))),
  setting('model', inEffect(USER), set(USER, value('sonnet'))),
  setting('outputStyle', inEffect(USER), set(USER, value('Concise'))),
  setting('theme', inEffect(USER), set(USER, value('dark')))
]
const PROJECT_SETTINGS = [
  setting('apiKeyHelper', inEffect(USER), set(USER, HIDDEN)),
  setting('brandNewSetting', unknown('unlisted-key'), set(SHARED, HIDDEN)),
  setting(
    'claudeMdExcludes',
    inEffect(LOCAL, SHARED),
    set(LOCAL, list('drafts/**')),
    set(SHARED, list('vendor/**', 'packages/generated/**/a-very-long-file-name-pattern-*.md'))
  ),
  setting(
    'enabledPlugins.formatter@team',
    inEffect(SHARED),
    set(SHARED, value(false)),
    set(USER, value(true))
  ),
  setting('env.API_TOKEN', inEffect(SHARED), set(SHARED, HIDDEN, 'waits-for-trust')),
  setting('env.EDITOR', inEffect(SHARED), set(SHARED, HIDDEN), set(USER, HIDDEN)),
  setting(
    'hooks',
    inEffect(SHARED, USER),
    set(SHARED, names('PreToolUse')),
    set(USER, names('Stop'))
  ),
  setting(
    'model',
    inEffect(LOCAL),
    set(LOCAL, value('opus')),
    set(SHARED, value('haiku')),
    set(USER, value('sonnet'))
  ),
  setting(
    'outputStyle',
    inEffect(SHARED),
    set(SHARED, value('Concise')),
    set(USER, value('Concise'))
  ),
  setting(
    'permissions.defaultMode',
    { state: 'ignored' },
    set(SHARED, value('bypassPermissions'), 'ignored-value')
  ),
  setting('theme', inEffect(USER), set(USER, value('dark')))
]

const rule = (order, text, path, extra = {}) => ({
  list: order,
  rule: text,
  redacted: false,
  path,
  scope: SCOPES[path],
  notes: [],
  overlaps: [],
  ...extra
})
const RULES = [
  rule('deny', 'Bash(git push *)', USER),
  rule('deny', 'Read(./.env)', SHARED),
  rule('ask', 'Bash(npm publish *)', SHARED),
  rule('allow', 'Bash(git push origin main)', LOCAL, {
    overlaps: [{ list: 'deny', path: USER, rule: 'Bash(git push *)', extent: 'overruled' }]
  }),
  rule('allow', 'Bash(npm *)', LOCAL, {
    overlaps: [{ list: 'ask', path: SHARED, rule: 'Bash(npm publish *)', extent: 'possible' }]
  }),
  rule('allow', 'Bash(deploy --token …)', LOCAL, { redacted: true }),
  rule('allow', 'Edit', SHARED, { notes: ['waits-for-trust'] }),
  rule('allow', 'PowerShell', USER, { notes: ['allows-every-command'] }),
  rule('allow', 'Bash(ls) x', USER, { notes: ['unrecognized'] }),
  rule('allow', 'Bash(make *)', USER, { notes: ['not-compared'] }),
  rule(
    'allow',
    'Bash(node scripts/a-very-long-command-name.mjs --with many --different arguments --that never --seem to --end *)',
    USER
  )
]

const source = (path, status = 'read') => ({ scope: SCOPES[path], path, status })
const report = (overrides) => ({
  ok: true,
  report: {
    projectPath: CONFIG_PROJECT,
    sources: [source(LOCAL), source(SHARED), source(USER)],
    ungrantedRoot: null,
    complete: true,
    settings: PROJECT_SETTINGS,
    permissions: RULES,
    ...overrides
  }
})

const inFile = (path) => ({ kind: 'settings', scope: SCOPES[path], path })
const FORMATTER = {
  kind: 'plugin',
  plugin: 'formatter@team',
  path: at('.claude', 'plugins', 'cache', 'team', 'formatter', '1.4.0', 'hooks', 'hooks.json')
}
const RELEASE_SKILL = {
  kind: 'skill',
  skill: 'release-notes-for-customers',
  plugin: null,
  path: at('.claude', 'skills', 'release-notes-for-customers', 'SKILL.md')
}
const REVIEW_AGENT = {
  kind: 'agent',
  agent: 'release-checker',
  path: at('.claude', 'agents', 'release-checker.md')
}
const command = (program, script = null, hidesMore = false) => ({
  type: 'command',
  program,
  script,
  hidesMore
})
const hook = (event, matcher, target, from, extra = {}) => ({
  event,
  matcher,
  condition: null,
  target,
  timeoutSeconds: null,
  runsInBackground: false,
  source: from,
  state: 'active',
  script: null,
  problems: [],
  ...extra
})
const problem = (code, field = null) => ({ code, field })
const HOOKS = [
  hook('SessionStart', null, command('node', 'load-context.mjs'), inFile(USER), {
    script: 'not-checked'
  }),
  hook('PreToolUse', 'Bash', command('python3', 'guard.py', true), inFile(SHARED), {
    condition: 'Bash(git *)',
    timeoutSeconds: 30,
    script: 'found'
  }),
  hook(
    'PreToolUse',
    'mcp__a_server_with_a_rather_long_name__.*',
    { type: 'http', origin: 'https://hooks.example.com', headers: ['Authorization', 'X-Team'] },
    inFile(SHARED)
  ),
  hook('PostToolUse', 'Edit|Write', command('format.sh', 'format.sh'), FORMATTER, {
    state: 'plugin-off',
    script: 'found'
  }),
  hook('PostToolUse', 'Edit|Write', command('bash', 'lint-changed-files.sh'), inFile(SHARED), {
    script: 'missing',
    problems: [problem('script-missing')]
  }),
  hook('Stop', null, command('…', null, true), inFile(LOCAL), {
    problems: [problem('missing-field', 'command')]
  }),
  hook('Stop', null, command('npx', null, true), inFile(USER), {
    condition: 'Bash(git *)',
    problems: [problem('if-never-runs')]
  }),
  hook('Stop', null, { type: 'prompt', model: 'haiku' }, RELEASE_SKILL, { state: 'after-skill' }),
  hook('Stop', null, command('node', 'report.mjs', true), REVIEW_AGENT, {
    state: 'with-agent',
    script: 'found'
  }),
  hook('BrandNewEvent', null, { type: 'mcp_tool', server: 'audit', tool: 'record' }, inFile(USER), {
    runsInBackground: false,
    problems: [problem('unknown-event')]
  })
]
const hooksReport = (overrides) => ({
  ok: true,
  report: {
    projectPath: CONFIG_PROJECT,
    hooks: HOOKS,
    unread: [],
    turnedOffBy: null,
    complete: true,
    ...overrides
  }
})

function hooksFixture(projectPath, mode) {
  if (projectPath === null)
    return hooksReport({
      projectPath,
      hooks: HOOKS.filter(({ source: from }) => from.path === USER)
    })
  switch (mode) {
    case 'config-populated':
      return hooksReport({})
    case 'config-empty':
      return hooksReport({ hooks: [] })
    case 'config-broken':
      return hooksReport({
        hooks: HOOKS.filter(({ source: from }) => from.path !== SHARED).map((row) => ({
          ...row,
          state: 'hooks-off'
        })),
        turnedOffBy: LOCAL,
        unread: [
          { source: inFile(SHARED), status: 'invalid', state: 'hooks-off' },
          { source: { ...RELEASE_SKILL, skill: 'old' }, status: 'invalid', state: 'hooks-off' },
          { source: { ...FORMATTER, plugin: 'other@team' }, status: 'missing', state: 'hooks-off' }
        ],
        complete: false
      })
    case 'config-needs-access':
      return { ok: false, reason: 'needs-access' }
    default:
      throw new Error(`Unknown hooks fixture: ${mode}`)
  }
}

const OWN_INSTRUCTIONS = at('.claude', 'CLAUDE.md')
const PROJECT_INSTRUCTIONS = at('team-app', 'CLAUDE.md')
const instruction = (path, load, characters, rest = {}) => ({
  path,
  scope: 'project',
  kind: 'claude-md',
  importedBy: [],
  status: 'read',
  load,
  characters,
  estimatedTokens: characters === null ? null : Math.ceil(characters / 4),
  problems: [],
  ...rest
})
const START = { when: 'start' }
const INSTRUCTIONS = [
  instruction(OWN_INSTRUCTIONS, START, 1840, { scope: 'user' }),
  instruction(PROJECT_INSTRUCTIONS, START, 41_250, {
    problems: [{ code: 'import-missing', path: 'docs/style.md' }, { code: 'very-long' }]
  }),
  instruction(at('team-app', 'docs', 'commands.md'), START, 920, {
    kind: 'import',
    importedBy: [PROJECT_INSTRUCTIONS]
  }),
  instruction(at('team-app', 'CLAUDE.local.md'), START, 310, { scope: 'local' }),
  instruction(
    at('team-app', '.claude', 'rules', 'api.md'),
    { when: 'matching-file', paths: ['src/api/**/*.ts', 'src/server/**'] },
    640,
    { kind: 'rule' }
  ),
  instruction(
    at('team-app', 'packages', 'a-package-with-a-rather-long-name', 'CLAUDE.md'),
    {
      when: 'folder-opened',
      folders: [at('team-app', 'packages', 'a-package-with-a-rather-long-name')]
    },
    1200,
    { problems: [{ code: 'same-text', path: OWN_INSTRUCTIONS }] }
  ),
  instruction(at('shared', 'house-style.md'), { when: 'unknown' }, null, {
    kind: 'import',
    status: 'needs-access',
    importedBy: [PROJECT_INSTRUCTIONS]
  }),
  instruction(at('team-app', 'AGENTS.md'), { when: 'never', reason: 'claude-md-first' }, 2100, {
    kind: 'agents-md'
  }),
  instruction(
    at('team-app', '.claude', 'rules', 'old.md'),
    { when: 'never', reason: 'excluded' },
    480,
    { kind: 'rule' }
  )
]
const MEMORY = at('.claude', 'projects', 'C--Fixture-team-app', 'memory')
const note = (name, bytes) => ({ path: [MEMORY, name].join(WINDOWS ? '\\' : '/'), bytes })
const autoMemory = (overrides) => ({
  status: 'shown',
  folder: MEMORY,
  folderDoubt: null,
  use: 'on',
  access: 'read',
  index: { ...note('MEMORY.md', 31_200), estimatedTokens: 8333, isCut: true },
  notes: [note('feedback_testing.md', 812), note('user_role.md', 240)],
  isComplete: true,
  ...overrides
})
const instructionsReport = (overrides) => ({
  ok: true,
  report: {
    projectPath: CONFIG_PROJECT,
    files: INSTRUCTIONS,
    unreadAbove: null,
    isComplete: true,
    autoMemory: { status: 'not-shown' },
    ...overrides
  }
})

function instructionsFixture(projectPath, mode) {
  const own = INSTRUCTIONS.filter(({ scope }) => scope === 'user')
  if (projectPath === null) return instructionsReport({ projectPath, files: own, autoMemory: null })
  switch (mode) {
    case 'config-populated':
      return instructionsReport({})
    case 'config-empty':
      return instructionsReport({
        files: [],
        autoMemory: autoMemory({ access: 'missing', index: null, notes: [] })
      })
    case 'config-memory':
      return instructionsReport({ files: INSTRUCTIONS.slice(0, 2), autoMemory: autoMemory({}) })
    case 'config-broken':
      return instructionsReport({
        files: [
          ...own,
          instruction(PROJECT_INSTRUCTIONS, { when: 'unknown' }, null, { status: 'unreadable' })
        ],
        unreadAbove: HOME,
        isComplete: false,
        autoMemory: autoMemory({
          folderDoubt: 'repository-above',
          use: 'off',
          access: 'needs-access',
          index: null,
          notes: [],
          isComplete: false
        })
      })
    case 'config-needs-access':
      return { ok: false, reason: 'needs-access' }
    default:
      throw new Error(`Unknown instructions fixture: ${mode}`)
  }
}

const INSTRUCTION_TEXT = `# Team app

Run \`npm test\` before every commit.

- Keep functions small.
- See @docs/commands.md and @docs/style.md.
`

export function configFixture(channel, args, mode) {
  if (channel === 'projects:list')
    return PROJECTS.map((path) => ({ path, kind: 'repository', status: 'available' }))
  // The whole Claude Code folder is gone, so no project has an answer either.
  if (mode === 'config-unavailable') return { ok: false, reason: 'unavailable' }
  const [projectPath] = args
  if (channel === 'config:hooks') return hooksFixture(projectPath, mode)
  if (channel === 'config:instructions') return instructionsFixture(projectPath, mode)
  if (channel === 'config:read-instruction') return { status: 'read', text: INSTRUCTION_TEXT }
  if (projectPath === null)
    return report({
      projectPath: null,
      sources: [source(USER)],
      settings: OWN_SETTINGS,
      permissions: RULES.filter(({ path }) => path === USER)
    })
  switch (mode) {
    case 'config-memory':
    case 'config-populated':
      return report({})
    case 'config-empty':
      return report({
        sources: [source(LOCAL, 'missing'), source(SHARED, 'missing'), source(USER, 'missing')],
        settings: [],
        permissions: []
      })
    case 'config-broken':
      return report({
        sources: [source(LOCAL, 'needs-access'), source(SHARED, 'invalid'), source(USER)],
        complete: false,
        settings: [
          setting('model', unknown('unread-source'), set(USER, value('sonnet'))),
          setting('theme', unknown('unread-source'), set(USER, value('dark')))
        ],
        permissions: RULES.filter(({ path }) => path === USER)
      })
    case 'config-needs-access':
      return { ok: false, reason: 'needs-access' }
    default:
      throw new Error(`Unknown configuration fixture: ${mode}`)
  }
}
