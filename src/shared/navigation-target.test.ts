import { describe, expect, it } from 'vitest'
import { navigationTargetFor, type NavigationInventory } from './navigation-target'
import { agentRef, mcpServerRef, pluginRef, skillRef } from './resource'

const globalSkill = {
  id: 1,
  name: 'deploy',
  source_type: 'global',
  source_path: 'C:\\Users\\a\\.claude\\skills\\deploy',
  plugin_name: null
} as const
const projectSkill = {
  id: 2,
  name: 'deploy',
  source_type: 'project',
  source_path: 'C:\\Work\\app\\.claude\\skills\\deploy',
  plugin_name: null
} as const

const agent = {
  name: 'review',
  scope: 'user',
  source_path: 'C:\\Users\\a\\.claude\\agents\\review.md',
  plugin: null
} as const

const inventory: NavigationInventory = {
  agents: [agent],
  skills: [globalSkill, projectSkill],
  plugins: [
    { name: 'kit', marketplace: 'other' },
    { name: 'kit', marketplace: 'tools' }
  ],
  mcpServers: [{ id: 'configured:docs' }]
}

describe('navigationTargetFor', () => {
  it('opens the skill in the scope the ref names, not its namesake', () => {
    expect(navigationTargetFor(skillRef(projectSkill), inventory)).toEqual({
      kind: 'skill',
      skillId: 2
    })
  })

  it('finds a skill again after a rebuild gave it another id', () => {
    const saved = skillRef(projectSkill)
    const rebuilt = {
      ...inventory,
      skills: [
        { ...projectSkill, id: 90, source_path: 'c:\\work\\app\\.claude\\skills\\deploy' },
        { ...globalSkill, id: 91 }
      ]
    }
    expect(navigationTargetFor(saved, rebuilt)).toEqual({ kind: 'skill', skillId: 90 })
  })

  it('opens the plugin from the marketplace the ref names', () => {
    expect(navigationTargetFor(pluginRef(inventory.plugins[1]), inventory)).toEqual({
      kind: 'plugin',
      name: 'kit',
      marketplace: 'tools'
    })
  })

  it('opens an MCP server by its id', () => {
    expect(navigationTargetFor(mcpServerRef({ id: 'configured:docs' }), inventory)).toEqual({
      kind: 'mcp',
      serverId: 'configured:docs'
    })
  })

  it('opens an agent by its key, which outlives a rebuild', () => {
    const { key } = agentRef(agent)
    expect(navigationTargetFor(agentRef(agent), inventory)).toEqual({ kind: 'agent', key })
  })

  it('returns null for anything no longer in the inventory', () => {
    const empty: NavigationInventory = { skills: [], agents: [], plugins: [], mcpServers: [] }
    expect(navigationTargetFor(skillRef(globalSkill), empty)).toBeNull()
    expect(navigationTargetFor(agentRef(agent), empty)).toBeNull()
    expect(navigationTargetFor(pluginRef(inventory.plugins[0]), empty)).toBeNull()
    expect(navigationTargetFor(mcpServerRef({ id: 'configured:docs' }), empty)).toBeNull()
  })
})
