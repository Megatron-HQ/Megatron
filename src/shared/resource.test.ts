import { describe, expect, it } from 'vitest'
import {
  agentRef,
  agentScope,
  mcpDeclarationScope,
  mcpServerRef,
  pluginKey,
  pluginRef,
  skillFinding,
  skillRef,
  skillScope
} from './resource'

type AgentIdentity = Parameters<typeof agentRef>[0]

function agent(overrides: Partial<AgentIdentity>): AgentIdentity {
  return {
    name: 'reviewer',
    scope: 'user',
    source_path: '/home/a/.claude/agents/reviewer.md',
    plugin: null,
    ...overrides
  }
}

describe('agentRef', () => {
  const keyOf = (overrides: Partial<AgentIdentity>): string => agentRef(agent(overrides)).key

  it('tells one name in two scopes, two files and two same-named repositories apart', () => {
    const keys = [
      keyOf({}),
      keyOf({ source_path: '/home/a/.claude/agents/other.md' }),
      keyOf({ scope: 'project', source_path: '/work/a/app/.claude/agents/reviewer.md' }),
      keyOf({ scope: 'project', source_path: '/work/b/app/.claude/agents/reviewer.md' })
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('gives one Windows file one key, however it is spelled', () => {
    expect(keyOf({ source_path: 'C:\\Home\\.claude\\agents\\Reviewer.md' })).toBe(
      keyOf({ source_path: 'c:/home/.claude/agents/reviewer.md' })
    )
  })

  it('keeps a plugin agent’s key across an update, which moves its file', () => {
    const installed = (version: string): string =>
      keyOf({
        scope: 'plugin',
        plugin: 'tools@market',
        source_path: `/home/a/.claude/plugins/cache/market/tools/${version}/agents/reviewer.md`
      })
    expect(installed('2.0.0')).toBe(installed('1.0.0'))
    expect(installed('1.0.0')).toContain('tools@market')
  })

  it('places an agent in the shared scope model', () => {
    expect(agentScope({ scope: 'project', project_path: '/work/app', plugin: null })).toEqual({
      level: 'project',
      projectPath: '/work/app',
      plugin: null
    })
  })
})

type SkillIdentity = Parameters<typeof skillRef>[0]

function skill(overrides: Partial<SkillIdentity>): SkillIdentity {
  return {
    name: 'deploy',
    source_type: 'global',
    source_path: '/home/a/.claude/skills/deploy',
    plugin_name: null,
    ...overrides
  }
}

function keyOf(overrides: Partial<SkillIdentity>): string {
  return skillRef(skill(overrides)).key
}

describe('skillRef', () => {
  it('ignores the index row id, which a rebuild reassigns', () => {
    const before = { id: 7, ...skill({}) }
    const after = { id: 42, ...skill({}) }
    expect(skillRef(after)).toEqual(skillRef(before))
  })

  it('tells one name in two scopes apart', () => {
    expect(
      keyOf({ source_type: 'project', source_path: '/work/app/.claude/skills/deploy' })
    ).not.toBe(keyOf({}))
  })

  it('tells two repositories with the same folder name apart', () => {
    const first = keyOf({
      source_type: 'project',
      source_path: '/work/client-a/app/.claude/skills/deploy'
    })
    const second = keyOf({
      source_type: 'project',
      source_path: '/work/client-b/app/.claude/skills/deploy'
    })
    expect(first).not.toBe(second)
  })

  it('gives one Windows folder one key, however its case and separators are spelled', () => {
    const recorded = keyOf({
      source_type: 'project',
      source_path: 'C:\\Work\\App\\.claude\\skills\\deploy'
    })
    const respelled = keyOf({
      source_type: 'project',
      source_path: 'c:/work/app/.claude/skills/Deploy/'
    })
    expect(respelled).toBe(recorded)
  })

  it('keeps case significant in a POSIX path', () => {
    expect(keyOf({ source_path: '/home/a/.claude/skills/Deploy' })).not.toBe(keyOf({}))
  })

  it('reads a backslash in a POSIX path as part of the name, not a separator', () => {
    expect(
      keyOf({ source_type: 'project', source_path: '/work/a\\b/.claude/skills/deploy' })
    ).not.toBe(keyOf({ source_type: 'project', source_path: '/work/a/b/.claude/skills/deploy' }))
  })

  it('keeps a plugin skill key when an update moves it to a new version folder', () => {
    const plugin = { source_type: 'plugin', name: 'kit:deploy', plugin_name: 'kit@tools' } as const
    const before = keyOf({ ...plugin, source_path: '/p/cache/tools/kit/1.0.0/skills/deploy' })
    const after = keyOf({ ...plugin, source_path: '/p/cache/tools/kit/1.1.0/skills/deploy' })
    expect(after).toBe(before)
  })

  it('tells same-named plugins from two marketplaces apart', () => {
    const plugin = { source_type: 'plugin', name: 'kit:deploy' } as const
    expect(keyOf({ ...plugin, plugin_name: 'kit@tools' })).not.toBe(
      keyOf({ ...plugin, plugin_name: 'kit@other' })
    )
  })
})

describe('pluginRef and mcpServerRef', () => {
  it('uses the identities those types already have', () => {
    expect(pluginKey('kit', 'tools')).toBe('kit@tools')
    expect(pluginRef({ name: 'kit', marketplace: 'tools' })).toEqual({
      kind: 'plugin',
      key: 'kit@tools'
    })
    expect(mcpServerRef({ id: 'configured:docs' })).toEqual({ kind: 'mcp', key: 'configured:docs' })
  })
})

describe('scopes', () => {
  it("names a global skill's scope as Claude Code does", () => {
    expect(skillScope({ source_type: 'global', project_root: null, plugin_name: null })).toEqual({
      level: 'user',
      projectPath: null,
      plugin: null
    })
  })

  it('carries the owning project or plugin of a skill', () => {
    expect(
      skillScope({ source_type: 'project', project_root: '/work/app', plugin_name: null })
    ).toEqual({ level: 'project', projectPath: '/work/app', plugin: null })
    expect(
      skillScope({ source_type: 'plugin', project_root: null, plugin_name: 'kit@tools' })
    ).toEqual({ level: 'plugin', projectPath: null, plugin: 'kit@tools' })
  })

  it('describes MCP declarations in the same terms', () => {
    expect(mcpDeclarationScope({ scope: 'local', projectPath: '/work/app', plugin: null })).toEqual(
      { level: 'local', projectPath: '/work/app', plugin: null }
    )
    expect(
      mcpDeclarationScope({
        scope: 'plugin',
        projectPath: null,
        plugin: { name: 'kit', marketplace: 'tools' }
      })
    ).toEqual({ level: 'plugin', projectPath: null, plugin: 'kit@tools' })
  })
})

describe('skillFinding', () => {
  it('keeps the rule, severity and message and drops the row ids', () => {
    expect(
      skillFinding({
        id: 3,
        skill_id: 7,
        rule_id: 'missing-description',
        severity: 'warning',
        message: 'No description',
        detail: null,
        file_path: null,
        line_number: null,
        detected_at: '2026-12-27T00:00:00.000Z'
      })
    ).toEqual({ ruleId: 'missing-description', severity: 'warning', message: 'No description' })
  })
})
