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

export function configFixture(channel, args, mode) {
  if (channel === 'projects:list')
    return PROJECTS.map((path) => ({ path, kind: 'repository', status: 'available' }))
  const [projectPath] = args
  if (projectPath === null)
    return report({
      projectPath: null,
      sources: [source(USER)],
      settings: OWN_SETTINGS,
      permissions: RULES.filter(({ path }) => path === USER)
    })
  switch (mode) {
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
