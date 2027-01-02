// Invented projects for the Projects pages, built on the same made-up machine as agents-fixture.mjs
// and health-fixture.mjs, so their agents and findings land in these projects.
import { agentsFixture } from './agents-fixture.mjs'
import { healthFixture } from './health-fixture.mjs'

const WINDOWS = process.platform === 'win32'
const SEPARATOR = WINDOWS ? '\\' : '/'
const HOME = WINDOWS ? 'C:\\Fixture' : '/Users/fixture'
const at = (...parts) => [HOME, ...parts].join(SEPARATOR)
const hoursAgo = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString()

const PROJECT = at('team-app')
const LINKED = at('team-app-old')
const HIDDEN = at('archive', 'prototype')
const PROJECTS = [
  { id: 'team', path: PROJECT, status: 'available', hours: 0.5, sessions: 38 },
  {
    id: 'long',
    path: at('a-project-with-a-rather-long-folder-name'),
    status: 'available',
    hours: 5
  },
  { id: 'work', path: at('work', 'website'), status: 'available', hours: 26 },
  { id: 'clients', path: at('clients', 'website'), status: 'needs_access', hours: 70 },
  { id: 'notes', path: at('notes'), status: 'available', kind: 'folder', hours: 24 * 6 },
  { id: 'gone', path: at('usb-drive', 'experiments'), status: 'missing', hours: 24 * 19 },
  { id: 'linked', path: LINKED, status: 'available', linkedTo: 'team' },
  { id: 'idle', path: at('fresh-clone'), status: 'available' },
  { id: 'hidden', path: HIDDEN, status: 'available', hours: 24 * 80 }
]
const location = ({ id, path, status, kind = 'repository', linkedTo }) => ({
  id,
  path,
  kind,
  status,
  ...(linkedTo ? { linkedTo } : {})
})
const WORKTREES = [
  { id: 'tree-1', path: at('worktrees', 'faster-search'), status: 'available' },
  { id: 'tree-2', path: at('worktrees', 'old-experiment'), status: 'missing' }
].map((tree) => ({ ...location(tree), linkedTo: 'team', worktree: true }))

function catalog() {
  const locations = [...PROJECTS.map(location), ...WORKTREES]
  const labels = { work: 'work/website', clients: 'clients/website' }
  return {
    claudeCodeFolders: [at('.claude')],
    locations,
    projects: locations
      .filter(({ linkedTo }) => linkedTo === undefined)
      .map((entry) => ({
        id: entry.id,
        path: entry.path,
        label: labels[entry.id] ?? entry.path.split(SEPARATOR).at(-1),
        locations: [entry],
        possibleMatches: []
      }))
  }
}

const PERIODS = { last24h: 24, last7d: 24 * 7, last30d: 24 * 30 }
const ACTIVE = PROJECTS.filter(({ hours }) => hours !== undefined)
const sessionsIn = ({ hours, sessions = 4 }, key) =>
  hours < PERIODS[key] ? Math.ceil((sessions * PERIODS[key]) / PERIODS.last30d) : 0

const activity = () => ({
  since: hoursAgo(24 * 120),
  projects: ACTIVE.map((project) => ({
    id: project.id,
    sessions: {
      ...Object.fromEntries(Object.keys(PERIODS).map((key) => [key, sessionsIn(project, key)])),
      all: (project.sessions ?? 4) * 3
    },
    lastActiveAt: hoursAgo(project.hours)
  }))
})

const skill = (id, name, overrides) => ({
  id,
  name,
  source_type: 'global',
  source_path: at('.claude', 'skills', name),
  project_root: null,
  description: 'An invented skill.',
  plugin_name: null,
  last_scanned_at: hoursAgo(1),
  est_listing_tokens: 20,
  est_body_tokens: 80,
  metadata_json: null,
  modified_at: null,
  is_synced: 0,
  hook_events: null,
  disabled_reason: null,
  model_invocable: 1,
  total_invocations: 0,
  last_invoked_at: null,
  shadowed_by_skill_id: null,
  lint_status: 'clean',
  error_count: 0,
  warning_count: 0,
  ...overrides
})
const ownSkill = (id, name) =>
  skill(id, name, {
    source_type: 'project',
    source_path: [PROJECT, '.claude', 'skills', name].join(SEPARATOR),
    project_root: PROJECT
  })
const SKILLS = [
  ownSkill(1, 'release-notes'),
  ownSkill(2, 'deploy-preview'),
  ownSkill(3, 'a-skill-with-a-name-long-enough-to-be-cut-off-in-a-small-window'),
  ...Array.from({ length: 11 }, (_, index) => skill(10 + index, `everyday-skill-${index + 1}`)),
  skill(30, 'code-tools:explain', {
    source_type: 'plugin',
    plugin_name: 'code-tools@fixture-market',
    source_path: at('.claude', 'plugins', 'cache', 'code-tools', '1.4.0', 'skills', 'explain')
  })
]

const server = (id, name, overrides) => ({
  id,
  name,
  kind: 'configured',
  prefix: name,
  transports: ['http'],
  location: 'mcp.example.com',
  scopes: ['user'],
  projectCount: 0,
  projectPaths: [],
  installPaths: [],
  calls: 0,
  errors: 0,
  denied: 0,
  ambiguousCalls: 0,
  lastUsedAt: null,
  hasProblem: false,
  hasLiteralCredential: false,
  hasPendingApproval: false,
  prefixCollision: false,
  pluginDisabled: false,
  warnings: 0,
  notices: 0,
  liveStatus: null,
  ...overrides
})
const SERVERS = [
  server('configured:issue-tracker', 'issue-tracker', {
    scopes: ['project'],
    projectPaths: [PROJECT],
    projectCount: 1
  }),
  server('configured:docs', 'docs'),
  server('connector:claude_ai_Calendar', 'claude.ai Calendar', { kind: 'connector', scopes: [] })
]

// code-tools is on for the user and off in this project; old-kit is off for the user.
const inspection = (projectPath) => {
  const isOff = projectPath === PROJECT
  const path = [projectPath, '.claude', 'settings.json'].join(SEPARATOR)
  const setting = {
    key: 'enabledPlugins.code-tools@fixture-market',
    definitions: [
      {
        path,
        scope: 'project',
        notes: [],
        display: { kind: 'value', text: 'false', redacted: false }
      }
    ],
    result: { state: 'in-effect', from: [path] }
  }
  return {
    ok: true,
    report: {
      projectPath,
      sources: [],
      complete: true,
      settings: isOff ? [setting] : [],
      permissions: []
    }
  }
}

const PROMPTS_PER_SESSION = 14
const COST_PER_SESSION = 3.38

function overview(original) {
  // One value per project that was active in the period.
  const perProject = (key, valueOf) =>
    ACTIVE.map((project) => ({ project, sessions: sessionsIn(project, key) }))
      .filter(({ sessions }) => sessions > 0)
      .map(({ project, sessions }) => valueOf(project.path, sessions))
  const each = (source, change) => ({
    ...source,
    ...Object.fromEntries(
      Object.keys(PERIODS).map((key) => [key, { ...source?.[key], ...change(key) }])
    )
  })
  return {
    ...original,
    scanComplete: true,
    activity: each(original.activity, (key) => ({
      coverage: 'available',
      byProject: perProject(key, (project, sessions) => ({
        project,
        count: sessions * PROMPTS_PER_SESSION
      }))
    })),
    tokens: each(original.tokens, (key) => ({
      byProject: perProject(key, (path, sessions) => {
        const tokens = {
          input: 4_848 * sessions,
          output: 10_582 * sessions,
          cacheRead: 258_961 * sessions,
          cacheWrite: 24_210 * sessions
        }
        const total = Object.values(tokens).reduce((sum, count) => sum + count, 0)
        return { key: path, tokens: { ...tokens, total } }
      })
    })),
    cost: each(original.cost, (key) => ({
      hasPartialCost: false,
      hasEstimatedCost: false,
      byProject: perProject(key, (project, sessions) => ({
        project,
        costUsd: sessions * COST_PER_SESSION
      }))
    }))
  }
}

export const PROJECTS_CHANNELS = [
  'usage:projects',
  'usage:overview',
  'projects:list',
  'projects:activity',
  'folders:listHidden',
  'skills:list',
  'agents:list',
  'agents:activity',
  'plugins:list',
  'mcp:list',
  'health:get',
  'config:inspect'
]

export function projectsFixture(channel, args, original, mode) {
  const isEmpty = mode === 'projects-none'
  switch (channel) {
    case 'usage:projects':
      return isEmpty ? { claudeCodeFolders: [], locations: [], projects: [] } : catalog()
    case 'usage:overview':
      return overview(original)
    case 'projects:list':
      return PROJECTS.map(({ path, status, kind = 'repository' }) => ({ path, kind, status }))
    case 'projects:activity':
      return activity()
    case 'folders:listHidden':
      return [HIDDEN]
    case 'skills:list':
      return { ...original, skills: SKILLS, scanComplete: true, scanActivity: null }
    case 'mcp:list':
      return { ...original, servers: SERVERS }
    case 'health:get':
      return healthFixture('health-findings')
    case 'config:inspect':
      return inspection(args[0])
    default:
      return agentsFixture(channel, args, 'agents-sample')
  }
}
