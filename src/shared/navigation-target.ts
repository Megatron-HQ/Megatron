import type { AgentRow, AppSection, McpServerRow, PluginRow, SettingsPane, SkillRow } from './ipc'
import { agentRef, mcpServerRef, pluginRef, skillRef, type ResourceRef } from './resource'

// One "open this" request, for App's openTarget. It names a skill by this session's row id, so a
// caller holding a row opens exactly that row; store a ResourceRef instead.
export type NavigationTarget =
  | { kind: 'skill'; skillId: number }
  | { kind: 'agent'; key: string } // agentRef
  | { kind: 'plugin'; name: string; marketplace: string }
  | { kind: 'mcp'; serverId: string }
  | { kind: 'section'; section: AppSection }
  | { kind: 'settings'; pane?: SettingsPane }
  | { kind: 'hooks'; project: string | null }
  | { kind: 'project'; id: string }

export interface NavigationInventory {
  skills: Pick<SkillRow, 'id' | 'name' | 'source_type' | 'source_path' | 'plugin_name'>[]
  agents: Pick<AgentRow, 'name' | 'scope' | 'source_path' | 'plugin'>[]
  plugins: Pick<PluginRow, 'name' | 'marketplace'>[]
  mcpServers: Pick<McpServerRow, 'id'>[]
}

// Null when the resource is gone, so the caller can stay where it is and say so.
export function navigationTargetFor(
  { kind, key }: ResourceRef,
  { skills, agents, plugins, mcpServers }: NavigationInventory
): NavigationTarget | null {
  switch (kind) {
    case 'skill': {
      const skill = skills.find((row) => skillRef(row).key === key)
      return skill ? { kind, skillId: skill.id } : null
    }
    case 'plugin': {
      const plugin = plugins.find((row) => pluginRef(row).key === key)
      return plugin ? { kind, name: plugin.name, marketplace: plugin.marketplace } : null
    }
    case 'mcp': {
      const server = mcpServers.find((row) => mcpServerRef(row).key === key)
      return server ? { kind, serverId: server.id } : null
    }
    case 'agent':
      return agents.some((row) => agentRef(row).key === key) ? { kind, key } : null
  }
}
