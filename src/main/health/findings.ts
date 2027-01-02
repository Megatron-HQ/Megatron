import { createHash } from 'crypto'
import {
  MAX_HEALTH_DETAILS,
  type HealthFinding,
  type HealthGaps,
  type HealthSeverity,
  type HealthSource,
  type HealthSourceName,
  type HealthSourceState,
  type HealthTarget
} from '../../shared/health'
import {
  describeHookProblem,
  HOOK_PROBLEM_SEVERITY,
  SWITCHED_OFF,
  type HookProblemCode,
  type HookSource
} from '../../shared/hook-inspector'
import type {
  AgentProblem,
  AgentRow,
  InventorySkillRow,
  LintFindingRow,
  PluginInstall,
  PluginRow,
  ScanIssue
} from '../../shared/ipc'
import { isWithinProjectPath, normalizeProjectPath } from '../../shared/project-path'
import {
  agentProjectFolder,
  agentRef,
  agentScope,
  isInPluginInUse,
  mcpServerRef,
  pluginKey,
  pluginRef,
  skillRef,
  skillScope,
  type ResourceRef,
  type ResourceScope
} from '../../shared/resource'
import { MAX_UNREAD_FOLDERS, SCAN_SOURCE_LABELS } from '../../shared/scan-sources'
import { isUpdateAvailable } from '../../shared/version'
import type { McpServerFindings } from '../db/mcp-queries'
import type { ScanSourceRecord } from '../scan-record'
import type { HooksForHealth } from './hook-read'

export interface HealthInput {
  skills: InventorySkillRow[]
  agents: AgentRow[]
  lint: LintFindingRow[]
  // Whether there was enough history to say which skills are unused.
  staleJudged: boolean
  mcp: McpServerFindings[]
  plugins: PluginRow[]
  // By marketplace name: when Claude Code last refreshed its copy of that catalog.
  catalogUpdatedAt: ReadonlyMap<string, string>
  scan: ScanSourceRecord[]
  // The Claude Code folder, while Megatron can't read it.
  unavailableFolder: string | null
  // Its sources replace their rows one at a time, so until it ends one may be missing.
  scanRunning: boolean
  context: { measuredAt: string; strippedSkillIds: number[] } | null
  // Null while the Claude Code folder can't be read.
  hooks: HooksForHealth | null
}

// `facts` is what a dismissal remembers (dismissals.ts); it never leaves main.
export type ObservedFinding = Omit<HealthFinding, 'dismissal'> & { facts: string[] }

const MAX_FINDINGS = 1000
const SEVERITY_ORDER: HealthSeverity[] = ['error', 'warning', 'info']

// Listed in the order findings of one severity are shown.
const RULES = {
  'claude-folder-unavailable': {
    title: 'The Claude Code folder can’t be read',
    recommendation: 'Reconnect or restore the folder, or choose another one in Settings.'
  },
  'yaml-frontmatter': {
    title: 'Claude Code can’t read this skill’s settings',
    recommendation: 'Fix the block between the --- lines at the top of SKILL.md.'
  },
  'missing-description': {
    title: 'No description',
    recommendation: 'Describe when to use the skill, so Claude Code knows when to run it.'
  },
  'agent-skipped': {
    title: 'Claude Code skips this agent',
    recommendation: 'Correct the settings at the top of the agent’s file.'
  },
  'mcp-server-skipped': {
    title: 'Claude Code skips this server',
    recommendation: 'Correct the server’s configuration.'
  },
  'mcp-inlined-credential': {
    title: 'A credential is written in the configuration',
    recommendation: 'Move it to an environment variable and refer to it with ${VAR}.'
  },
  'hook-invalid': {
    title: 'A hook is written incorrectly',
    recommendation: 'Correct the hook in its file.'
  },
  'hook-never-runs': {
    title: 'A hook never runs',
    recommendation: 'Remove its “if” field, or move it to a tool event such as PreToolUse.'
  },
  'hook-script-missing': {
    title: 'A hook’s script wasn’t found',
    recommendation: 'Restore the script, or correct its path.'
  },
  'hook-file-unreadable': {
    title: 'A plugin’s hooks can’t be read',
    recommendation: 'Update or reinstall the plugin.'
  },
  'agent-file-unreadable': {
    title: 'A plugin’s agent loads without its settings',
    recommendation: 'Its settings block can’t be read. Update or reinstall the plugin.'
  },
  'mcp-prefix-collision': {
    title: 'Servers share a tool name prefix',
    recommendation: 'Rename one of them, so their calls can be told apart.'
  },
  'name-collision': {
    title: 'A global skill with the same name runs instead',
    recommendation: 'Rename one of the two skills, or remove the one you don’t use.'
  },
  'agent-name-shared': {
    title: 'Agents in one folder share a name',
    recommendation: 'Rename one of them. Claude Code uses only one, and doesn’t say which.'
  },
  'broken-file-paths': {
    title: 'Refers to files that don’t exist',
    recommendation: 'Correct the paths in SKILL.md, or restore the files.'
  },
  'missing-mcp-server': {
    title: 'Uses an MCP server that isn’t set up',
    recommendation: 'Add the server, or remove the reference if the skill no longer needs it.'
  },
  'scan-incomplete': {
    title: 'Some sources couldn’t be read completely',
    recommendation: 'Rescan. What Megatron already knew is kept meanwhile.'
  },
  'scan-unreadable': {
    title: 'Some files couldn’t be read',
    recommendation: 'Check that the files can be opened and hold valid settings, then rescan.'
  },
  'agent-skill-not-found': {
    title: 'Lists a skill Megatron didn’t find',
    recommendation:
      'Check the name. Nothing is wrong if the skill comes with Claude Code or is a file in a commands folder, which Megatron doesn’t look for.'
  },
  'agent-value-unknown': {
    title: 'Megatron doesn’t know a setting’s value',
    recommendation:
      'Check the spelling. Claude Code ignores a value it doesn’t know, but this one may be newer than this version of Megatron.'
  },
  'agent-settings-ignored': {
    title: 'Claude Code ignores some of this agent’s settings',
    recommendation:
      'It doesn’t use these in a plugin’s agent. If you need them, copy the agent to your own agents folder.'
  },
  'mcp-command-not-found': {
    title: 'The server’s command wasn’t found',
    recommendation: 'Install the program, or give its full path.'
  },
  'mcp-pending-approval': {
    title: 'Waiting for your approval',
    recommendation: 'Open Claude Code in the project to approve or reject the server.'
  },
  'mcp-shadowed': {
    title: 'Another configuration of this server is used instead',
    recommendation: 'Remove the one you don’t need.'
  },
  'plugin-update': {
    title: 'Update available',
    recommendation: 'Open the plugin to update it.'
  },
  'skill-descriptions-cut': {
    title: 'Claude Code left out some skill descriptions',
    recommendation: 'Turn off skills you don’t need, or shorten their descriptions.'
  },
  'unused-skills': {
    title: 'Skills not used in the last 30 days',
    recommendation: 'Unused isn’t broken. Turn off or remove the ones you no longer want.'
  },
  'scan-needs-access': {
    title: 'Folders Megatron has no access to',
    recommendation: 'Grant access in Settings to include them.'
  },
  'scan-project-missing': {
    title: 'Project folders that no longer exist',
    recommendation: 'Restore the folder, or remove its installs in Claude Code.'
  }
} as const satisfies Record<string, { title: string; recommendation: string }>
type RuleId = keyof typeof RULES
const RULE_ORDER = Object.keys(RULES)

const ISSUE_RULES: Record<ScanIssue['code'], { rule: RuleId; severity: HealthSeverity }> = {
  permission_required: { rule: 'scan-needs-access', severity: 'info' },
  link_unapproved: { rule: 'scan-needs-access', severity: 'info' },
  project_missing: { rule: 'scan-project-missing', severity: 'info' },
  settings_invalid: { rule: 'scan-unreadable', severity: 'warning' },
  source_unavailable: { rule: 'scan-unreadable', severity: 'warning' },
  source_invalid: { rule: 'scan-unreadable', severity: 'warning' },
  scan_limit: { rule: 'scan-unreadable', severity: 'warning' }
}

type ScannedSource = Exclude<HealthSourceName, 'unused-skills' | 'hooks'>
const SOURCE_SCANS: Record<ScannedSource, string[]> = {
  skills: ['scanSkills', 'runLinter'],
  // A plugin's agents are read with the plugin.
  agents: ['scanAgents', 'scanPluginRegistry'],
  plugins: ['scanPluginRegistry'],
  mcp: ['scanMcpDeclarations']
}
const WORKER = 'scanWorker'
const HISTORY_SCAN = 'archivePrompts'
const EVERYWHERE: ResourceScope = { level: 'user', projectPath: null, plugin: null }

function shortHash(...parts: (string | null)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16)
}

interface Observation {
  ruleId: string
  severity: HealthSeverity
  // What makes two observations the same finding, beside the rule.
  subject: (string | null)[]
  detail: string
  resource: ResourceRef | null
  resourceName: string | null
  scope: ResourceScope
  // Only when `scope` can't name them: it holds one project, or none for what a plugin brings.
  projectPaths?: string[]
  observedAt: string | null
  coverage: HealthSourceState
  target: HealthTarget
}

const projectsOf = ({ projectPaths, scope }: Observation): string[] =>
  projectPaths ?? (scope.projectPath === null ? [] : [scope.projectPath])

const isInUse = (install: PluginInstall): boolean =>
  install.disabled_reason === null && !install.project_missing

// The projects that use the very copy of a plugin this file is in: each version has its own folder.
function projectsWithPluginFile(path: string, plugins: PluginRow[]): string[] {
  return plugins.flatMap(({ installs }) =>
    installs
      .filter((install) => isInUse(install) && isWithinProjectPath(path, install.install_path))
      .flatMap(({ project_path: project }) => project ?? [])
  )
}

function toFindings(observations: Observation[]): ObservedFinding[] {
  const groups = new Map<string, Observation[]>()
  for (const observation of observations) {
    const id = `${observation.ruleId}:${shortHash(...observation.subject)}`
    const group = groups.get(id)
    if (group) group.push(observation)
    else groups.set(id, [observation])
  }
  return [...groups].map(([id, group]) => {
    const [first] = group
    const known = (RULES as Record<string, { title: string; recommendation: string } | undefined>)[
      first.ruleId
    ]
    const details = [...new Set(group.map(({ detail }) => detail))]
    return {
      id,
      ruleId: first.ruleId,
      severity: SEVERITY_ORDER.find((level) => group.some(({ severity }) => severity === level))!,
      resource: first.resource,
      resourceName: first.resourceName,
      scope: first.scope,
      projectPaths: [...new Set(group.flatMap(projectsOf))],
      title: known?.title ?? first.detail,
      details: details.slice(0, MAX_HEALTH_DETAILS),
      moreDetails: Math.max(0, details.length - MAX_HEALTH_DETAILS),
      recommendation: known?.recommendation ?? 'Open it for details.',
      observedAt: first.observedAt,
      coverage: first.coverage,
      target: first.target,
      facts: [...new Set(group.map(({ severity, detail }) => shortHash(severity, detail)))]
    }
  })
}

const onResource = (ref: ResourceRef): Pick<Observation, 'resource' | 'target'> => ({
  resource: ref,
  target: { kind: 'resource', ref }
})

interface Checked {
  stateOf: (name: HealthSourceName) => HealthSourceState
  checkedAt: (name: HealthSourceName) => string | null
}

function skillObservations(
  { skills, lint, plugins }: HealthInput,
  checked: Checked
): Observation[] {
  const byId = new Map(skills.map((skill) => [skill.id, skill]))
  return lint.flatMap((row) => {
    const skill = byId.get(row.skill_id)
    if (skill === undefined) return []
    const ref = skillRef(skill)
    return [
      {
        ruleId: row.rule_id,
        severity: row.severity,
        subject: [ref.kind, ref.key],
        detail: row.message,
        ...onResource(ref),
        resourceName: skill.name,
        scope: skillScope(skill),
        ...(skill.source_type === 'plugin'
          ? { projectPaths: projectsWithPluginFile(skill.source_path, plugins) }
          : {}),
        observedAt: row.detected_at,
        coverage: checked.stateOf('skills')
      }
    ]
  })
}

function unusedSkillObservations(input: HealthInput, checked: Checked): Observation[] {
  if (!input.staleJudged) return []
  return input.skills
    .filter(({ stale }) => stale)
    .map((skill) => ({
      ruleId: 'unused-skills',
      severity: 'info',
      subject: [],
      detail: skill.name,
      resource: null,
      resourceName: null,
      scope: EVERYWHERE,
      observedAt: checked.checkedAt('unused-skills'),
      coverage: checked.stateOf('unused-skills'),
      target: { kind: 'section', section: 'skills' }
    }))
}

function cutDescriptionObservations({ skills, context }: HealthInput): Observation[] {
  if (context === null) return []
  const cut = new Set(context.strippedSkillIds)
  return skills
    .filter(({ id }) => cut.has(id))
    .map((skill) => ({
      ruleId: 'skill-descriptions-cut',
      severity: 'info',
      subject: [],
      detail: skill.name,
      resource: null,
      resourceName: null,
      scope: EVERYWHERE,
      observedAt: context.measuredAt,
      coverage: 'checked',
      target: { kind: 'section', section: 'skills' }
    }))
}

function mcpObservations({ mcp, plugins }: HealthInput, checked: Checked): Observation[] {
  // A plugin server's id names its plugin without the marketplace.
  const usesServer = ({ id }: McpServerFindings, project: string): boolean => {
    const [kind, name] = id.split(':')
    return (
      kind !== 'plugin' ||
      plugins.some(
        (plugin) =>
          plugin.name === name &&
          plugin.installs.some(
            (install) =>
              isInUse(install) &&
              install.project_path !== null &&
              normalizeProjectPath(install.project_path) === normalizeProjectPath(project)
          )
      )
    )
  }
  return mcp.flatMap((server) =>
    server.findings.map((finding): Observation => {
      const ref = mcpServerRef(server)
      // Any other finding names its project, or is about the user's own copy of the server.
      const isAboutWholeServer = finding.ruleId === 'mcp-prefix-collision'
      return {
        ruleId: finding.ruleId,
        severity: finding.severity,
        // Every server in a collision reports it, and it is one problem.
        subject:
          finding.ruleId === 'mcp-prefix-collision'
            ? [server.prefix]
            : [ref.kind, ref.key, finding.scope, finding.projectPath],
        detail: finding.message,
        ...onResource(ref),
        resourceName: server.name,
        scope: { ...EVERYWHERE, level: finding.scope ?? 'user', projectPath: finding.projectPath },
        projectPaths: (isAboutWholeServer
          ? server.projectPaths
          : finding.projectPath === null
            ? []
            : [finding.projectPath]
        ).filter((project) => usesServer(server, project)),
        observedAt: checked.checkedAt('mcp'),
        coverage: checked.stateOf('mcp')
      }
    })
  )
}

function pluginObservations(
  { plugins, catalogUpdatedAt }: HealthInput,
  checked: Checked
): Observation[] {
  return plugins.flatMap((plugin) =>
    plugin.installs.flatMap((install): Observation[] => {
      const available = install.available_version ?? plugin.available_version
      if (
        install.disabled_reason !== null ||
        install.project_missing ||
        !isUpdateAvailable(install.installed_version, available, install.git_commit_sha)
      )
        return []
      const ref = pluginRef(plugin)
      const place = install.project_path === null ? '' : ` in ${install.project_path}`
      return [
        {
          ruleId: 'plugin-update',
          severity: 'info',
          subject: [ref.kind, ref.key],
          detail: `${install.installed_version} → ${available}${place}`,
          ...onResource(ref),
          resourceName: plugin.name,
          scope: { ...EVERYWHERE, plugin: pluginKey(plugin.name, plugin.marketplace) },
          projectPaths: install.project_path === null ? [] : [install.project_path],
          observedAt: catalogUpdatedAt.get(plugin.marketplace) ?? null,
          coverage: checked.stateOf('plugins')
        }
      ]
    })
  )
}

const AGENT_PROBLEMS: Record<AgentProblem, string> = {
  'missing-description': 'It has no description.',
  'invalid-name': 'Its name contains a colon, starts with a hyphen or is too long.',
  'settings-unreadable': 'Its settings block can’t be read.',
  'over-limit': 'Its settings block is too large for Megatron to read.'
}
// Claude Code leaves these out of a plugin's agent, for safety.
const IGNORED_IN_PLUGINS = ['hooks', 'mcpServers', 'permissionMode', 'initialPrompt']
// From the subagents page of Claude Code's docs, 2026-12-31.
const PERMISSION_MODES = [
  'default',
  'manual',
  'acceptEdits',
  'auto',
  'dontAsk',
  'bypassPermissions',
  'plan'
]
const MEMORY_SCOPES = ['user', 'project', 'local']

// Every name an agent could call one of these skills by.
function skillNames({ name, plugin_name: plugin, source_path: path }: InventorySkillRow): string[] {
  const folder = path.split(/[\\/]/).at(-1) ?? name
  const prefix = plugin?.split('@')[0]
  return [name, folder].flatMap((known) => [
    known,
    known.slice(known.lastIndexOf(':') + 1),
    ...(prefix === undefined ? [] : [`${prefix}:${known}`])
  ])
}

function agentFacts(
  agent: AgentRow,
  skills: InventorySkillRow[] | null
): { ruleId: RuleId; severity: HealthSeverity; detail: string }[] {
  const { scope, problem, status, permission_mode: mode, memory } = agent
  if (status === 'unknown') return []
  if (status === 'skipped')
    return [
      {
        ruleId: 'agent-skipped',
        severity: 'error',
        detail: `${problem === null ? 'Claude Code can’t use it.' : AGENT_PROBLEMS[problem]} (${agent.source_path})`
      }
    ]
  const note = (ruleId: RuleId, detail: string): ReturnType<typeof agentFacts>[number] => ({
    ruleId,
    severity: 'info',
    detail
  })
  const isPlugin = scope === 'plugin'
  if (isPlugin && problem === 'settings-unreadable')
    return [{ ruleId: 'agent-file-unreadable', severity: 'warning', detail: agent.source_path }]
  const ignored = isPlugin ? agent.fields.filter((field) => IGNORED_IN_PLUGINS.includes(field)) : []
  const unknown = [
    ...(isPlugin || mode === null || PERMISSION_MODES.includes(mode)
      ? []
      : [`permissionMode: ${mode}`]),
    ...(memory === null || MEMORY_SCOPES.includes(memory) ? [] : [`memory: ${memory}`])
  ]
  return [
    ...missingSkills(agent, skills).map((name) => note('agent-skill-not-found', name)),
    ...unknown.map((value) => note('agent-value-unknown', value)),
    ...ignored.map((field) => note('agent-settings-ignored', field))
  ]
}

// A user's or plugin's agent runs in every project, so a skill found in any of them counts.
function missingSkills(
  { skills: listed, project_path: project }: AgentRow,
  skills: InventorySkillRow[] | null
): string[] {
  if (listed === null || listed.length === 0 || skills === null) return []
  const isInReach = ({ project_root: root }: InventorySkillRow): boolean =>
    root === null ||
    project === null ||
    normalizeProjectPath(root) === normalizeProjectPath(project)
  const known = new Set(skills.filter(isInReach).flatMap(skillNames))
  return listed.filter((name) => !known.has(name))
}

function agentObservations(input: HealthInput, checked: Checked): Observation[] {
  const agents = input.agents.filter(
    ({ scope, source_path: path }) => scope !== 'plugin' || isInPluginInUse(path, input.plugins)
  )
  const skills = checked.stateOf('skills') === 'checked' ? input.skills : null
  const observe = (
    agent: AgentRow,
    subject: Observation['subject'],
    fact: Pick<Observation, 'ruleId' | 'severity' | 'detail'>
  ): Observation => ({
    ...fact,
    subject,
    ...onResource(agentRef(agent)),
    resourceName: agent.name,
    scope: agentScope(agent),
    ...(agent.scope === 'plugin'
      ? { projectPaths: projectsWithPluginFile(agent.source_path, input.plugins) }
      : {}),
    observedAt: checked.checkedAt('agents'),
    coverage: checked.stateOf('agents')
  })
  const sameName = new Map<string, AgentRow[]>()
  for (const agent of agents) {
    if (agent.scope === 'plugin' || agent.status !== 'loaded') continue
    const key = JSON.stringify([
      agent.scope === 'user' ? '' : agentProjectFolder(agent),
      agent.name
    ])
    sameName.set(key, [...(sameName.get(key) ?? []), agent])
  }
  const shared = [...sameName].flatMap(([key, group]) =>
    group.length < 2
      ? []
      : group
          .toSorted((first, second) => (first.source_path < second.source_path ? -1 : 1))
          .map((agent) =>
            observe(agent, [key], {
              ruleId: 'agent-name-shared',
              severity: 'warning',
              detail: agent.source_path
            })
          )
  )
  return [
    ...shared,
    ...agents.flatMap((agent) =>
      agentFacts(agent, skills).map((fact) => observe(agent, [agentRef(agent).key], fact))
    )
  ]
}

// The other problem codes are notes: the hook still does what it says.
const HOOK_RULES: Partial<Record<HookProblemCode, RuleId>> = {
  malformed: 'hook-invalid',
  'missing-field': 'hook-invalid',
  'invalid-matcher': 'hook-invalid',
  'if-never-runs': 'hook-never-runs',
  'script-missing': 'hook-script-missing'
}

function hookOwner(
  source: HookSource,
  project: string | null
): Pick<Observation, 'resourceName' | 'scope'> {
  switch (source.kind) {
    case 'settings':
      return {
        resourceName: null,
        scope: { ...EVERYWHERE, level: source.scope, projectPath: project }
      }
    case 'plugin':
      return {
        resourceName: source.plugin.slice(0, source.plugin.lastIndexOf('@')),
        scope: { ...EVERYWHERE, projectPath: project, plugin: source.plugin }
      }
    case 'skill':
      return {
        resourceName: source.skill,
        scope: { ...EVERYWHERE, projectPath: project, plugin: source.plugin }
      }
    case 'agent':
      return {
        resourceName: source.agent,
        scope: { ...EVERYWHERE, level: project === null ? 'user' : 'project', projectPath: project }
      }
  }
}

function hookObservations({ hooks: read, agents }: HealthInput, checked: Checked): Observation[] {
  if (read === null) return []
  const loadedAgents = new Set(
    agents.filter(({ status }) => status === 'loaded').map(({ source_path: path }) => path)
  )
  const observe = (
    ruleId: RuleId,
    severity: HealthSeverity,
    project: string | null,
    source: HookSource,
    detail: string
  ): Observation => ({
    ruleId,
    severity,
    // One marketplace file can declare the hooks of several plugins.
    subject: source.kind === 'plugin' ? [source.path, source.plugin] : [source.path],
    detail,
    resource: null,
    ...hookOwner(source, project),
    observedAt: read.readAt,
    coverage: checked.stateOf('hooks'),
    target: { kind: 'hooks', project }
  })
  const mistakes = read.hooks.flatMap(({ project, hook }) => {
    if (SWITCHED_OFF.includes(hook.state)) return []
    return hook.problems.flatMap((problem) => {
      const rule = HOOK_RULES[problem.code]
      if (rule === undefined) return []
      const detail = `${hook.event}: ${describeHookProblem(problem)} (${hook.source.path})`
      return [observe(rule, HOOK_PROBLEM_SEVERITY[problem.code], project, hook.source, detail)]
    })
  })
  const unreadable = read.unread.flatMap(({ project, source, status, state }): Observation[] => {
    if (SWITCHED_OFF.includes(state)) return []
    if (source.kind === 'plugin' && status === 'needs-access')
      return [scanObservation('scan-needs-access', 'info', source.path, read.readAt, 'partial')]
    // Reinstalling helps a file that is broken or gone, not one the computer won't open.
    if (source.kind === 'plugin' && status !== 'unreadable')
      return [observe('hook-file-unreadable', 'warning', project, source, source.path)]
    if (source.kind === 'agent' && status === 'invalid' && loadedAgents.has(source.path)) {
      const detail = `The “hooks” setting isn’t written the way Claude Code expects. (${source.path})`
      return [observe('hook-invalid', 'error', project, source, detail)]
    }
    // Project folders without access are the scan's finding, and broken frontmatter is the skill's
    // or the agent's own.
    if (source.kind === 'skill' || source.kind === 'agent' || status === 'needs-access') return []
    return [scanObservation('scan-unreadable', 'warning', source.path, read.readAt, 'partial')]
  })
  return [...mistakes, ...unreadable]
}

const scanObservation = (
  ruleId: RuleId,
  severity: HealthSeverity,
  detail: string,
  observedAt: string | null,
  coverage: HealthSourceState
): Observation => ({
  ruleId,
  severity,
  subject: [],
  detail,
  resource: null,
  resourceName: null,
  scope: EVERYWHERE,
  observedAt,
  coverage,
  target: { kind: 'settings', pane: 'claude-code' }
})

function scanObservations({ scan, unavailableFolder }: HealthInput): Observation[] {
  // Every other scan problem would follow from this one.
  if (unavailableFolder !== null)
    return [
      scanObservation('claude-folder-unavailable', 'error', unavailableFolder, null, 'not-checked')
    ]
  return scan.flatMap(({ source, finishedAt }) => {
    const issues = source.issues ?? []
    const reported = issues.map(({ code, path, target }) =>
      scanObservation(
        ISSUE_RULES[code].rule,
        ISSUE_RULES[code].severity,
        target === undefined ? path : `${path} → ${target}`,
        finishedAt,
        'partial'
      )
    )
    // An archive step is partial because the source it copies was, which is reported itself.
    const isConsequence = source.name.startsWith('archive') && source.status === 'partial'
    if (source.status === 'complete' || issues.length > 0 || isConsequence) return reported
    return [
      scanObservation(
        'scan-incomplete',
        'warning',
        SCAN_SOURCE_LABELS[source.name] ?? source.name,
        finishedAt,
        'partial'
      )
    ]
  })
}

// A project folder that was deleted is known to be gone, so nothing in it was missed.
const wasReadFully = ({ source }: ScanSourceRecord): boolean =>
  source.status === 'complete' ||
  (source.status === 'partial' &&
    source.issues !== undefined &&
    source.issues.length > 0 &&
    source.issues.every(({ code }) => code === 'project_missing'))

function whatWasChecked(input: HealthInput): Checked & { sources: HealthSource[] } {
  const records = new Map(input.scan.map((record) => [record.source.name, record]))
  const scansOf = (name: ScannedSource | 'unused-skills'): ScanSourceRecord[] =>
    (name === 'unused-skills' ? [HISTORY_SCAN] : SOURCE_SCANS[name]).flatMap(
      (scan) => records.get(scan) ?? []
    )
  const stateOf = (name: HealthSourceName): HealthSourceState => {
    if (input.unavailableFolder !== null) return 'not-checked'
    if (name === 'hooks')
      return input.hooks === null ? 'not-checked' : input.hooks.complete ? 'checked' : 'partial'
    const workerStopped = records.has(WORKER)
    if (name === 'unused-skills') {
      if (!input.staleJudged) return 'not-checked'
      return workerStopped ? 'partial' : 'checked'
    }
    const scans = scansOf(name)
    if (
      scans.length < SOURCE_SCANS[name].length ||
      scans.every(({ source }) => source.status === 'failed')
    )
      return 'not-checked'
    return scans.every(wasReadFully) && !workerStopped ? 'checked' : 'partial'
  }
  // The oldest of its scans: a source is only as fresh as that one.
  const checkedAt = (name: HealthSourceName): string | null =>
    name === 'hooks'
      ? (input.hooks?.readAt ?? null)
      : (scansOf(name)
          .map(({ finishedAt }) => finishedAt)
          .sort()[0] ?? null)
  const names: HealthSourceName[] = ['skills', 'agents', 'plugins', 'mcp', 'hooks', 'unused-skills']
  return {
    stateOf,
    checkedAt,
    sources: names.map((name) => ({
      name,
      state: stateOf(name),
      checkedAt: checkedAt(name)
    }))
  }
}

// Every scan a project's lists come from.
const INVENTORY_SCANS = ['scanSkills', 'scanAgents', 'scanPluginRegistry', 'scanMcpDeclarations']

function whatWasMissed({ scan, unavailableFolder, scanRunning }: HealthInput): HealthGaps {
  const latest = new Map(scan.map(({ source }) => [source.name, source]))
  const sources = INVENTORY_SCANS.map((name) => latest.get(name))
  const files = new Set(
    sources.flatMap((source) =>
      (source?.issues ?? [])
        .filter(({ code }) => code !== 'permission_required' && code !== 'project_missing')
        .map(({ path }) => path)
    )
  )
  const folders = new Set(sources.flatMap((source) => source?.unreadFolders ?? []))
  const isUnnamed = (source: (typeof sources)[number]): boolean =>
    source === undefined ||
    source.status === 'failed' ||
    (source.status === 'partial' && !source.issues?.length && source.unreadFolders === undefined)
  const everywhere =
    scanRunning ||
    unavailableFolder !== null ||
    latest.has(WORKER) ||
    sources.some(isUnnamed) ||
    files.size > MAX_UNREAD_FOLDERS ||
    folders.size > MAX_UNREAD_FOLDERS
  // Nothing more to say by naming some of them.
  return everywhere
    ? { everywhere, files: [], folders: [] }
    : { everywhere, files: [...files], folders: [...folders] }
}

// A failed lint or a hook that wasn't read hides problems of a project whose lists are complete.
function whereProblemsCanHide({ scan, hooks }: HealthInput, gaps: HealthGaps): HealthGaps {
  const lint = scan.find(({ source }) => source.name === 'runLinter')
  const unreadProjects = (hooks?.incompleteIn ?? []).filter((project) => project !== null)
  const folders = [...new Set([...gaps.folders, ...unreadProjects])]
  const everywhere =
    gaps.everywhere ||
    lint === undefined ||
    !wasReadFully(lint) ||
    hooks === null ||
    hooks.incompleteIn.includes(null) ||
    folders.length > MAX_UNREAD_FOLDERS
  return everywhere ? { everywhere, files: [], folders: [] } : { ...gaps, folders }
}

function inOrder(first: ObservedFinding, second: ObservedFinding): number {
  const ruleRank = ({ ruleId }: ObservedFinding): number => {
    const rank = RULE_ORDER.indexOf(ruleId)
    return rank === -1 ? RULE_ORDER.length : rank
  }
  return (
    SEVERITY_ORDER.indexOf(first.severity) - SEVERITY_ORDER.indexOf(second.severity) ||
    ruleRank(first) - ruleRank(second) ||
    (first.resourceName ?? '').localeCompare(second.resourceName ?? '') ||
    (first.id < second.id ? -1 : 1)
  )
}

function isRuleSettled(ruleId: string, input: HealthInput, { stateOf }: Checked): boolean {
  if (ruleId === 'skill-descriptions-cut') return input.context !== null
  if (ruleId === 'unused-skills') return stateOf('unused-skills') === 'checked'
  if (ruleId === 'plugin-update') return stateOf('plugins') === 'checked'
  if (ruleId.startsWith('mcp-')) return stateOf('mcp') === 'checked'
  if (ruleId === 'agent-skill-not-found')
    return stateOf('agents') === 'checked' && stateOf('skills') === 'checked'
  if (ruleId.startsWith('agent-')) return stateOf('agents') === 'checked'
  if (ruleId.startsWith('hook-')) return stateOf('hooks') === 'checked'
  if (ruleId.startsWith('scan-') || ruleId === 'claude-folder-unavailable') {
    // The records hold each scan's latest result, so one that is missing hasn't run yet.
    const reported = new Set(input.scan.map(({ source }) => source.name))
    return (
      input.unavailableFolder === null &&
      [...Object.values(SOURCE_SCANS).flat(), HISTORY_SCAN].every((name) => reported.has(name))
    )
  }
  return stateOf('skills') === 'checked'
}

// Pure: everything here was already read or worked out elsewhere (docs/health.md).
export function buildHealth(input: HealthInput): {
  findings: ObservedFinding[]
  omittedFindings: number
  sources: HealthSource[]
  gaps: HealthGaps
  problemGaps: HealthGaps
  // Whether a finding of this rule that isn't listed is really gone, or was only not looked for.
  isSettled: (ruleId: string) => boolean
} {
  const checked = whatWasChecked(input)
  const gaps = whatWasMissed(input)
  const findings = toFindings([
    ...scanObservations(input),
    ...skillObservations(input, checked),
    ...agentObservations(input, checked),
    ...mcpObservations(input, checked),
    ...pluginObservations(input, checked),
    ...hookObservations(input, checked),
    ...cutDescriptionObservations(input),
    ...unusedSkillObservations(input, checked)
  ]).sort(inOrder)
  return {
    findings: findings.slice(0, MAX_FINDINGS),
    omittedFindings: Math.max(0, findings.length - MAX_FINDINGS),
    sources: checked.sources,
    gaps,
    problemGaps: whereProblemsCanHide(input, gaps),
    isSettled: (ruleId) =>
      !input.scanRunning && findings.length <= MAX_FINDINGS && isRuleSettled(ruleId, input, checked)
  }
}
