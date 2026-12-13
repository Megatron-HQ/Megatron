import { describe, expect, it } from 'vitest'
import type { SkillRow } from '../../../shared/ipc'
import {
  getFilterHeaderTitle,
  isFilterEqual,
  matchesFilter,
  shouldShowSourceColumn,
  type SourceFilter
} from './source-filter'

describe('parent project filters', () => {
  it('can still select legacy skills whose project root is absent from the cache', () => {
    const skill = makeSkill({
      source_type: 'project',
      project_root: null,
      source_path: '/HQ/repo/.claude/skills/demo'
    })
    expect(matchesFilter(skill, { kind: 'project', projectRoot: '/HQ/repo', exact: true })).toBe(
      true
    )
  })
  it('keeps the parent aggregate separate from its direct skills', () => {
    const skill = makeSkill({
      source_type: 'project',
      project_root: '/HQ/repo',
      source_path: '/HQ/repo/.claude/skills/demo'
    })
    expect(matchesFilter(skill, { kind: 'project', projectRoot: '/HQ' })).toBe(true)
    expect(matchesFilter(skill, { kind: 'project', projectRoot: '/HQ', exact: true })).toBe(false)
    expect(
      isFilterEqual(
        { kind: 'project', projectRoot: '/HQ' },
        { kind: 'project', projectRoot: '/HQ', exact: true }
      )
    ).toBe(false)
  })
})

function makeSkill(overrides: Partial<SkillRow> = {}): SkillRow {
  return {
    id: 1,
    name: 'test-skill',
    source_type: 'global',
    source_path: '/home/.claude/skills/test-skill',
    plugin_name: null,
    description: 'A test skill',
    last_scanned_at: new Date().toISOString(),
    est_listing_tokens: 100,
    est_body_tokens: 200,
    project_root: null,
    metadata_json: null,
    modified_at: null,
    is_synced: 0,
    hook_events: null,
    disabled_reason: null,
    model_invocable: 1,
    total_invocations: 0,
    last_invoked_at: null,
    claude_usage_count: null,
    claude_last_used_at: null,
    shadowed_by_skill_id: null,
    lint_status: 'clean',
    error_count: 0,
    warning_count: 0,
    ...overrides
  }
}

describe('source-filter helpers', () => {
  describe('isFilterEqual', () => {
    it('compares identical filters correctly', () => {
      expect(isFilterEqual({ kind: 'all' }, { kind: 'all' })).toBe(true)
      expect(isFilterEqual({ kind: 'global' }, { kind: 'global' })).toBe(true)
      expect(isFilterEqual({ kind: 'all' }, { kind: 'global' })).toBe(false)
      expect(
        isFilterEqual(
          { kind: 'project', projectRoot: '/repo-a' },
          { kind: 'project', projectRoot: '/repo-a' }
        )
      ).toBe(true)
      expect(
        isFilterEqual(
          { kind: 'project', projectRoot: '/repo-a' },
          { kind: 'project', projectRoot: '/repo-b' }
        )
      ).toBe(false)
      expect(
        isFilterEqual(
          { kind: 'plugin', pluginName: 'alpha@market' },
          { kind: 'plugin', pluginName: 'alpha@market' }
        )
      ).toBe(true)
      expect(
        isFilterEqual(
          { kind: 'plugin', pluginName: 'alpha@market' },
          { kind: 'plugin', pluginName: 'beta@market' }
        )
      ).toBe(false)
      expect(isFilterEqual({ kind: 'disabled' }, { kind: 'disabled' })).toBe(true)
      expect(isFilterEqual({ kind: 'disabled' }, { kind: 'all' })).toBe(false)
      expect(isFilterEqual({ kind: 'user-invocable-only' }, { kind: 'user-invocable-only' })).toBe(
        true
      )
      expect(isFilterEqual({ kind: 'user-invocable-only' }, { kind: 'disabled' })).toBe(false)
    })
  })

  describe('matchesFilter', () => {
    it('preserves case-sensitive POSIX project identities', () => {
      expect(
        matchesFilter(
          makeSkill({
            source_type: 'project',
            project_root: '/repo/Alpha',
            source_path: '/repo/Alpha/.claude/skills/a'
          }),
          { kind: 'project', projectRoot: '/repo/alpha' }
        )
      ).toBe(false)
    })
    it('keeps sibling path prefixes and marketplaces separate', () => {
      expect(
        matchesFilter(
          makeSkill({
            source_type: 'project',
            project_root: null,
            source_path: '/repo-other/.claude/skills/a'
          }),
          { kind: 'project', projectRoot: '/repo' }
        )
      ).toBe(false)
      expect(
        matchesFilter(makeSkill({ source_type: 'plugin', plugin_name: 'demo@market-b' }), {
          kind: 'plugin',
          pluginName: 'demo@market-a'
        })
      ).toBe(false)
    })
    const globalSkill = makeSkill({ id: 1, source_type: 'global' })
    const projectSkillA = makeSkill({
      id: 2,
      source_type: 'project',
      project_root: '/repos/alpha',
      source_path: '/repos/alpha/.claude/skills/skill-a'
    })
    const projectSkillB = makeSkill({
      id: 3,
      source_type: 'project',
      project_root: 'C:\\repos\\beta',
      source_path: 'C:\\repos\\beta\\.claude\\skills\\skill-b'
    })
    const pluginSkill = makeSkill({
      id: 4,
      source_type: 'plugin',
      plugin_name: 'designer@official',
      source_path: '/home/.claude/plugins/cache/designer/skills/designer'
    })

    it('matches all skills when filter kind is all', () => {
      const filter: SourceFilter = { kind: 'all' }
      expect(matchesFilter(globalSkill, filter)).toBe(true)
      expect(matchesFilter(projectSkillA, filter)).toBe(true)
      expect(matchesFilter(projectSkillB, filter)).toBe(true)
      expect(matchesFilter(pluginSkill, filter)).toBe(true)
    })

    it('matches global skills when filter kind is global', () => {
      const filter: SourceFilter = { kind: 'global' }
      expect(matchesFilter(globalSkill, filter)).toBe(true)
      expect(matchesFilter(projectSkillA, filter)).toBe(false)
      expect(matchesFilter(pluginSkill, filter)).toBe(false)
    })

    it('matches all project skills when no projectRoot is specified', () => {
      const filter: SourceFilter = { kind: 'project' }
      expect(matchesFilter(globalSkill, filter)).toBe(false)
      expect(matchesFilter(projectSkillA, filter)).toBe(true)
      expect(matchesFilter(projectSkillB, filter)).toBe(true)
      expect(matchesFilter(pluginSkill, filter)).toBe(false)
    })

    it('matches specific project skills by projectRoot with path normalization', () => {
      const filterA: SourceFilter = { kind: 'project', projectRoot: '/repos/alpha' }
      expect(matchesFilter(projectSkillA, filterA)).toBe(true)
      expect(matchesFilter(projectSkillB, filterA)).toBe(false)

      const filterB: SourceFilter = { kind: 'project', projectRoot: 'c:/repos/beta/' }
      expect(matchesFilter(projectSkillB, filterB)).toBe(true)
      expect(matchesFilter(projectSkillA, filterB)).toBe(false)
    })

    it('matches all plugin skills when no pluginName is specified', () => {
      const filter: SourceFilter = { kind: 'plugin' }
      expect(matchesFilter(globalSkill, filter)).toBe(false)
      expect(matchesFilter(pluginSkill, filter)).toBe(true)
    })

    it('matches specific plugin skills by bare or full pluginName', () => {
      const filterExact: SourceFilter = { kind: 'plugin', pluginName: 'designer@official' }
      expect(matchesFilter(pluginSkill, filterExact)).toBe(true)

      const filterBare: SourceFilter = { kind: 'plugin', pluginName: 'designer' }
      expect(matchesFilter(pluginSkill, filterBare)).toBe(true)

      const filterOther: SourceFilter = { kind: 'plugin', pluginName: 'other-plugin' }
      expect(matchesFilter(pluginSkill, filterOther)).toBe(false)
    })

    it('matches disabled global and plugin skills, excluding enabled and project ones', () => {
      const filter: SourceFilter = { kind: 'disabled' }
      const disabledGlobal = makeSkill({
        id: 5,
        source_type: 'global',
        disabled_reason: 'override'
      })
      const disabledPlugin = makeSkill({
        id: 6,
        source_type: 'plugin',
        plugin_name: 'designer@official',
        disabled_reason: 'plugin'
      })
      const disabledProject = makeSkill({
        id: 7,
        source_type: 'project',
        project_root: '/repos/alpha',
        disabled_reason: 'override'
      })

      expect(matchesFilter(disabledGlobal, filter)).toBe(true)
      expect(matchesFilter(disabledPlugin, filter)).toBe(true)
      expect(matchesFilter(globalSkill, filter)).toBe(false)
      expect(matchesFilter(pluginSkill, filter)).toBe(false)
      // Never shown here even though disabled_reason is set — getContextBudget's excludedCount
      // only counts global/plugin skills, so a project skill can't inflate this filter's results
      // past the number the user saw in the dialog.
      expect(matchesFilter(disabledProject, filter)).toBe(false)
    })

    it('matches user-invocable-only global and plugin skills, excluding disabled and project ones', () => {
      const filter: SourceFilter = { kind: 'user-invocable-only' }
      const uioGlobal = makeSkill({ id: 8, source_type: 'global', model_invocable: 0 })
      const uioPlugin = makeSkill({
        id: 9,
        source_type: 'plugin',
        plugin_name: 'designer@official',
        model_invocable: 0
      })
      const uioProject = makeSkill({
        id: 10,
        source_type: 'project',
        project_root: '/repos/alpha',
        model_invocable: 0
      })
      // Disabled AND model_invocable = 0 — the budget query counts this only as disabled, so
      // this filter must not claim it, or its row count drifts past the dialog's number.
      const disabledAndUio = makeSkill({
        id: 11,
        source_type: 'global',
        model_invocable: 0,
        disabled_reason: 'override'
      })

      expect(matchesFilter(uioGlobal, filter)).toBe(true)
      expect(matchesFilter(uioPlugin, filter)).toBe(true)
      expect(matchesFilter(uioProject, filter)).toBe(false)
      expect(matchesFilter(disabledAndUio, filter)).toBe(false)
      expect(matchesFilter(globalSkill, filter)).toBe(false)
    })
  })

  describe('getFilterHeaderTitle', () => {
    it('returns appropriate titles for all filters', () => {
      expect(getFilterHeaderTitle({ kind: 'all' })).toBe('All Skills')
      expect(getFilterHeaderTitle({ kind: 'global' })).toBe('Global Skills')
      expect(getFilterHeaderTitle({ kind: 'project' })).toBe('Project Skills')
      expect(getFilterHeaderTitle({ kind: 'project', projectRoot: '/Users/dev/Megatron' })).toBe(
        'Project / Megatron Skills'
      )
      expect(getFilterHeaderTitle({ kind: 'plugin' })).toBe('Plugin Skills')
      expect(getFilterHeaderTitle({ kind: 'plugin', pluginName: 'frontend-design@npm' })).toBe(
        'Plugin / frontend-design Skills'
      )
      expect(getFilterHeaderTitle({ kind: 'disabled' })).toBe('Disabled Skills')
      expect(getFilterHeaderTitle({ kind: 'user-invocable-only' })).toBe(
        'User-Invocable Only Skills'
      )
    })
  })

  describe('shouldShowSourceColumn', () => {
    it('shows the Source column only where rows can span multiple source values', () => {
      expect(shouldShowSourceColumn({ kind: 'all' })).toBe(true)
      expect(shouldShowSourceColumn({ kind: 'global' })).toBe(false)
      expect(shouldShowSourceColumn({ kind: 'project' })).toBe(true)
      expect(shouldShowSourceColumn({ kind: 'project', projectRoot: '/Users/dev/Megatron' })).toBe(
        false
      )
      expect(shouldShowSourceColumn({ kind: 'plugin' })).toBe(true)
      expect(shouldShowSourceColumn({ kind: 'plugin', pluginName: 'frontend-design@npm' })).toBe(
        false
      )
      expect(shouldShowSourceColumn({ kind: 'disabled' })).toBe(true)
      expect(shouldShowSourceColumn({ kind: 'user-invocable-only' })).toBe(true)
    })
  })
})
