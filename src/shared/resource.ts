import type {
  AgentRow,
  LintFindingRow,
  LintSeverity,
  McpDeclarationDetail,
  McpDeclarationScope,
  McpLintSeverity,
  McpServerRow,
  PluginRow,
  SkillRow
} from './ipc'
import { isWithinProjectPath, normalizeProjectPath } from './project-path'

// What skills, plugins and MCP servers have in common, and how to add another type:
// docs/data-model.md, Resource contract.

export type ResourceKind = 'skill' | 'plugin' | 'mcp' | 'agent'

export interface ResourceRef {
  kind: ResourceKind
  // Safe to store: never an index row id, which a rebuild reassigns.
  key: string
}

export interface ResourceScope {
  level: McpDeclarationScope
  projectPath: string | null
  plugin: string | null // pluginKey
}

export type ReadStatus =
  'read' | 'missing' | 'needs-access' | 'unreadable' | 'invalid' | 'over-limit'

// McpLintFinding already has this shape; skillFinding adapts a stored one.
export interface ResourceFinding {
  ruleId: string
  severity: LintSeverity | McpLintSeverity
  message: string
}

// The marketplace Megatron gives a plugin that claude.ai syncs. It has no row in the plugin list.
export const SYNCED_PLUGIN_MARKETPLACE = 'synced'

export function pluginKey(name: string, marketplace: string): string {
  return `${name}@${marketplace}`
}

export function pluginRef(plugin: Pick<PluginRow, 'name' | 'marketplace'>): ResourceRef {
  return { kind: 'plugin', key: pluginKey(plugin.name, plugin.marketplace) }
}

export function mcpServerRef(server: Pick<McpServerRow, 'id'>): ResourceRef {
  return { kind: 'mcp', key: server.id }
}

// normalizeProjectPath reads `\` as a separator, but a POSIX folder name can hold one. No Windows
// path starts with a single slash.
function folderKey(path: string): string {
  return /^\/(?!\/)/.test(path) ? path : normalizeProjectPath(path)
}

// A plugin skill's folder holds the plugin's version, so an update would change a key made from it.
export function skillRef(
  skill: Pick<SkillRow, 'name' | 'source_type' | 'source_path' | 'plugin_name'>
): ResourceRef {
  const identity =
    skill.source_type === 'plugin' && skill.plugin_name !== null
      ? `${skill.plugin_name}:${skill.name}`
      : folderKey(skill.source_path)
  return { kind: 'skill', key: `${skill.source_type}:${identity}` }
}

export function skillScope(
  skill: Pick<SkillRow, 'source_type' | 'project_root' | 'plugin_name'>
): ResourceScope {
  return {
    level: skill.source_type === 'global' ? 'user' : skill.source_type,
    projectPath: skill.project_root,
    plugin: skill.plugin_name
  }
}

// Like a skill's: a plugin's file moves with every update, so its key is the plugin and the name.
export function agentRef(
  agent: Pick<AgentRow, 'name' | 'scope' | 'source_path' | 'plugin'>
): ResourceRef {
  const identity =
    agent.scope === 'plugin' && agent.plugin !== null
      ? `${agent.plugin}:${agent.name}`
      : folderKey(agent.source_path)
  return { kind: 'agent', key: `${agent.scope}:${identity}` }
}

// The folder whose `.claude/agents/` holds a project agent, whichever subfolder of it the file is in.
// Each version of a plugin has its own folder, and only some may be on.
export function isInPluginInUse(path: string, plugins: PluginRow[]): boolean {
  return plugins.some(({ installs }) =>
    installs.some(
      (install) =>
        install.disabled_reason === null &&
        !install.project_missing &&
        isWithinProjectPath(path, install.install_path)
    )
  )
}

export function agentProjectFolder({ source_path: path }: Pick<AgentRow, 'source_path'>): string {
  const normalized = normalizeProjectPath(path)
  return normalized.slice(0, normalized.lastIndexOf('/.claude/agents/'))
}

export function agentScope({
  scope,
  project_path: projectPath,
  plugin
}: Pick<AgentRow, 'scope' | 'project_path' | 'plugin'>): ResourceScope {
  return { level: scope, projectPath, plugin }
}

export function mcpDeclarationScope({
  scope,
  projectPath,
  plugin
}: Pick<McpDeclarationDetail, 'scope' | 'projectPath' | 'plugin'>): ResourceScope {
  return {
    level: scope,
    projectPath,
    plugin: plugin && pluginKey(plugin.name, plugin.marketplace)
  }
}

export function skillFinding(finding: LintFindingRow): ResourceFinding {
  return { ruleId: finding.rule_id, severity: finding.severity, message: finding.message }
}
