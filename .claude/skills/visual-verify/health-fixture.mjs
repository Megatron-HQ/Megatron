// Every state of the Overview page. Real data rarely shows more than one of them, and hiding a real
// finding would write to the profile.

const WINDOWS = process.platform === 'win32'
const PROJECT = WINDOWS ? 'C:\\Fixture\\team-app' : '/Users/fixture/team-app'
const LONG_PROJECT = WINDOWS
  ? 'C:\\Fixture\\a-project-with-a-rather-long-folder-name'
  : '/Users/fixture/a-project-with-a-rather-long-folder-name'
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString()

function finding(number, overrides) {
  const { projectPath } = overrides.scope ?? { projectPath: null }
  return {
    id: `fixture:${String(number).padStart(16, '0')}`,
    ruleId: 'fixture',
    severity: 'warning',
    resource: null,
    resourceName: null,
    scope: { level: 'user', projectPath: null, plugin: null },
    projectPaths: projectPath === null ? [] : [projectPath],
    title: '',
    details: [],
    moreDetails: 0,
    recommendation: '',
    observedAt: minutesAgo(2),
    coverage: 'checked',
    target: { kind: 'section', section: 'skills' },
    dismissal: null,
    ...overrides
  }
}
const about = (kind, name, projectPath = null) => ({
  resource: { kind, key: `fixture-${name}` },
  resourceName: name,
  scope: { level: projectPath ? 'project' : 'user', projectPath, plugin: null },
  target: { kind: 'resource', ref: { kind, key: `fixture-${name}` } }
})

// Keyed like the agents in agents-fixture.mjs, so their pages show these findings too.
const agentKey = (name, projectPath) => {
  const home = WINDOWS ? 'C:\\Fixture' : '/Users/fixture'
  const path = [projectPath ?? home, '.claude', 'agents', `${name}.md`].join(WINDOWS ? '\\' : '/')
  return `${projectPath ? 'project' : 'user'}:${WINDOWS ? path.replaceAll('\\', '/').toLowerCase() : path}`
}
const aboutAgent = (name, projectPath = null) => {
  const ref = { kind: 'agent', key: agentKey(name, projectPath) }
  return { ...about('agent', name, projectPath), resource: ref, target: { kind: 'resource', ref } }
}

const FINDINGS = [
  finding(1, {
    severity: 'error',
    ...about('skill', 'release-notes', PROJECT),
    title: 'Claude Code can’t read this skill’s settings',
    details: ['Missing or invalid YAML frontmatter'],
    recommendation: 'Fix the block between the --- lines at the top of SKILL.md.'
  }),
  finding(8, {
    severity: 'error',
    ...aboutAgent('release-checker', PROJECT),
    title: 'Claude Code skips this agent',
    details: [
      `It has no description. (${[PROJECT, '.claude', 'agents', 'release-checker.md'].join(WINDOWS ? '\\' : '/')})`
    ],
    recommendation: 'Correct the settings at the top of the agent’s file.'
  }),
  finding(2, {
    ...about(
      'skill',
      'a-skill-with-a-name-long-enough-to-be-cut-off-in-a-small-window',
      LONG_PROJECT
    ),
    title: 'Refers to files that don’t exist',
    details: [
      'Referenced file path "references/a/deeply/nested/folder/with-a-long-name/checklist-for-releases.md" does not exist',
      'Referenced file path "scripts/build.sh" does not exist'
    ],
    recommendation: 'Correct the paths in SKILL.md, or restore the files.',
    coverage: 'partial'
  }),
  finding(3, {
    ...about('mcp', 'issue-tracker', PROJECT),
    title: 'A credential is written in the configuration',
    details: ['A header holds a literal value.'],
    recommendation: 'Move it to an environment variable and refer to it with ${VAR}.'
  }),
  finding(7, {
    title: 'A hook’s script wasn’t found',
    scope: { level: 'project', projectPath: PROJECT, plugin: null },
    target: { kind: 'hooks', project: PROJECT },
    details: ['PostToolUse: The script isn’t where the command points. (settings.json)'],
    recommendation: 'Restore the script, or correct its path.'
  }),
  finding(4, {
    severity: 'info',
    ruleId: 'plugin-update',
    ...about('plugin', 'code-tools'),
    title: 'Update available',
    details: ['1.4.0 → 2.0.0'],
    recommendation: 'Open the plugin to update it.',
    observedAt: minutesAgo(3 * 24 * 60)
  }),
  finding(9, {
    severity: 'info',
    ...aboutAgent('reviewer'),
    title: 'Lists a skill Megatron didn’t find',
    details: ['release-notse'],
    recommendation:
      'Check the name. Nothing is wrong if the skill comes with Claude Code or is a file in a commands folder, which Megatron doesn’t look for.'
  }),
  finding(5, {
    severity: 'info',
    title: 'Skills not used in the last 30 days',
    details: Array.from({ length: 20 }, (_, index) => `fixture-skill-${index + 1}`),
    moreDetails: 14,
    recommendation: 'Unused isn’t broken. Turn off or remove the ones you no longer want.'
  }),
  finding(6, {
    severity: 'info',
    title: 'Folders Megatron has no access to',
    details: [LONG_PROJECT],
    recommendation: 'Grant access in Settings to include them.',
    target: { kind: 'settings', pane: 'claude-code' },
    dismissal: { until: null }
  })
]

const sources = (states = {}) =>
  ['skills', 'agents', 'plugins', 'mcp', 'hooks', 'unused-skills'].map((name) => ({
    name,
    state: states[name] ?? 'checked',
    checkedAt: minutesAgo(2)
  }))

export function healthFixture(mode) {
  const report = {
    findings: [],
    omittedFindings: 0,
    sources: sources(),
    gaps: { everywhere: false, files: [], folders: [] },
    problemGaps: { everywhere: false, files: [], folders: [] },
    contextMeasuredAt: null
  }
  switch (mode) {
    case 'health-findings':
      return { ...report, findings: FINDINGS }
    case 'health-clear':
      return report
    case 'health-incomplete':
      return { ...report, sources: sources({ mcp: 'partial', 'unused-skills': 'not-checked' }) }
    default:
      throw new Error(`Unknown health fixture: ${mode}`)
  }
}
