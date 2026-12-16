import { describe, expect, it } from 'vitest'
import { parseContextMarkdown } from './context-usage'
import { composeContextBudget, type BudgetSkill } from './skill-listing-budget'

const MEASURED_AT = '2026-12-15T21:00:00.000Z'

const ESTIMATE = {
  used: 5_728,
  excludedTokens: 721,
  excludedCount: 7,
  userInvocableOnlyTokens: 310,
  userInvocableOnlyCount: 4
}

// /context output with the given Skills rows, each `name | source | tokens cell`.
function baseline(
  rows: string[],
  skillsTotal = '8.4k'
): {
  usage: NonNullable<ReturnType<typeof parseContextMarkdown>>
  measuredAt: string
} {
  const markdown = [
    '**Model:** claude-opus-5-5  ',
    '**Tokens:** 51.3k / 1m (5%)',
    '',
    '### Estimated usage by category',
    '',
    '| Category | Tokens | Percentage |',
    '|----------|--------|------------|',
    `| Skills | ${skillsTotal} | 0.8% |`,
    '',
    '### Skills',
    '',
    '| Skill | Source | Tokens |',
    '|-------|--------|--------|',
    ...rows.map((row) => `| ${row} |`),
    ''
  ].join('\n')
  return { usage: parseContextMarkdown(markdown)!, measuredAt: MEASURED_AT }
}

function skill(id: number, name: string, overrides: Partial<BudgetSkill> = {}): BudgetSkill {
  return {
    id,
    name,
    source_type: 'global',
    plugin_name: null,
    is_synced: 0,
    est_listing_tokens: 300,
    disabled_reason: null,
    model_invocable: 1,
    ...overrides
  }
}

function strippedIds(rows: string[], skills: BudgetSkill[]): number[] | undefined {
  return composeContextBudget(ESTIMATE, baseline(rows), skills).measured?.strippedSkillIds
}

describe('composeContextBudget', () => {
  it('keeps only the estimate when /context has not run this launch', () => {
    expect(composeContextBudget(ESTIMATE, null, [skill(1, 'orchestration')])).toEqual({
      ...ESTIMATE,
      measured: null
    })
  })

  it('keeps only the estimate when the /context output has no readable skill listing', () => {
    const unreadable = baseline([])
    unreadable.usage.sections = []
    expect(composeContextBudget(ESTIMATE, unreadable, [skill(1, 'orchestration')]).measured).toBe(
      null
    )
  })

  it("reports Claude Code's total and its built-in share, with nothing stripped", () => {
    const budget = composeContextBudget(
      ESTIMATE,
      baseline([
        'orchestration | User | ~340',
        'dataviz | Built-in | ~480',
        'init | Built-in | < 20'
      ]),
      [skill(1, 'orchestration', { est_listing_tokens: 335 })]
    )
    expect(budget).toEqual({
      ...ESTIMATE,
      measured: {
        totalTokens: 8_400,
        builtInTokens: 500,
        strippedSkillIds: [],
        measuredAt: MEASURED_AT
      }
    })
  })

  it('marks a skill stripped when Claude Code lists it under a bound far below its estimate', () => {
    expect(
      strippedIds(
        ['orchestration | User | < 20', 'humanizer | User | ~150'],
        [skill(1, 'orchestration', { est_listing_tokens: 335 }), skill(2, 'humanizer')]
      )
    ).toEqual([1])
  })

  it('does not mark a naturally tiny skill stripped', () => {
    expect(
      strippedIds(['tiny | User | < 20'], [skill(1, 'tiny', { est_listing_tokens: 15 })])
    ).toEqual([])
  })

  it('matches a synced skill listed under its bare name', () => {
    expect(
      strippedIds(
        ['docs | claude.ai sync | < 20'],
        [skill(1, 'anthropic-skills:docs', { is_synced: 1 })]
      )
    ).toEqual([1])
  })

  it('matches a plugin skill listed as plugin:skill', () => {
    expect(
      strippedIds(
        ['ponytail:ponytail-review | Plugin (ponytail) | < 20'],
        [
          skill(1, 'ponytail:ponytail-review', {
            source_type: 'plugin',
            plugin_name: 'ponytail@ponytail'
          })
        ]
      )
    ).toEqual([1])
  })

  it('never matches a built-in row to a scanned skill of the same name', () => {
    expect(strippedIds(['review | Built-in | < 20'], [skill(1, 'review')])).toEqual([])
  })

  it('tells a user skill from a synced one with the same bare name by its source', () => {
    expect(
      strippedIds(
        ['docs | claude.ai sync | < 20', 'docs | User | ~300'],
        [skill(1, 'docs'), skill(2, 'anthropic-skills:docs', { is_synced: 1 })]
      )
    ).toEqual([2])
  })

  it('prefers the exact name when an unknown source label leaves two candidates', () => {
    expect(
      strippedIds(
        ['docs | Managed | < 20'],
        [skill(1, 'anthropic-skills:docs', { is_synced: 1 }), skill(2, 'docs')]
      )
    ).toEqual([2])
  })

  it('counts a synced plugin as synced', () => {
    expect(
      strippedIds(
        ['cowork:customizer | claude.ai sync | < 20'],
        [
          skill(1, 'cowork:customizer', {
            source_type: 'plugin',
            plugin_name: 'cowork@synced'
          })
        ]
      )
    ).toEqual([1])
  })

  it('marks nothing when a bare name matches two skills it cannot tell apart', () => {
    expect(
      strippedIds(
        ['docs | claude.ai sync | < 20'],
        [
          skill(1, 'anthropic-skills:docs', { is_synced: 1 }),
          skill(2, 'other-marketplace:docs', { is_synced: 1 })
        ]
      )
    ).toEqual([])
  })

  it('falls back to the name alone when the source label is one it does not know', () => {
    expect(strippedIds(['orchestration | Managed | < 20'], [skill(1, 'orchestration')])).toEqual([
      1
    ])
  })

  it('ignores skills Claude Code does not list: project, disabled and user-invocable-only', () => {
    expect(
      strippedIds(
        ['a | User | < 20', 'b | User | < 20', 'c | User | < 20'],
        [
          skill(1, 'a', { source_type: 'project' }),
          skill(2, 'b', { disabled_reason: 'override' }),
          skill(3, 'c', { model_invocable: 0 })
        ]
      )
    ).toEqual([])
  })
})
