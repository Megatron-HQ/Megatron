import { describe, expect, it } from 'vitest'
import { describeSkillUses } from './skill-uses'

const SINCE = '2026-10-27T01:52:41.694Z'

function skill(
  total: number,
  lastInvokedAt: string | null,
  claudeCount: number | null = null,
  claudeLastUsedAt: string | null = null
): Parameters<typeof describeSkillUses>[0] {
  return {
    total_invocations: total,
    last_invoked_at: lastInvokedAt,
    claude_usage_count: claudeCount,
    claude_last_used_at: claudeLastUsedAt
  }
}

describe('describeSkillUses', () => {
  it("shows Megatron's own count and last use when it has any", () => {
    expect(
      describeSkillUses(skill(3, '2026-12-01T00:00:00.000Z', 9, '2026-12-02T00:00:00.000Z'), SINCE)
    ).toMatchObject({
      count: 3,
      label: '3',
      lastUsedAt: '2026-12-01T00:00:00.000Z',
      source: 'megatron'
    })
  })

  it("falls back to Claude Code's counter when Megatron has no use of its own", () => {
    const uses = describeSkillUses(skill(0, null, 10, '2026-10-15T03:44:35.539Z'), SINCE)

    expect(uses).toMatchObject({
      count: 10,
      label: '10',
      lastUsedAt: '2026-10-15T03:44:35.539Z',
      source: 'claude-code'
    })
    expect(uses.title).toMatch(/Claude Code/)
  })

  it('says None, not Never, when Megatron only covers part of history', () => {
    const uses = describeSkillUses(skill(0, null), SINCE)

    expect(uses).toMatchObject({ count: 0, label: 'None', lastUsedAt: null, source: 'none' })
    expect(uses.title).toMatch(/^No uses since /)
  })

  it('says Never when there is no coverage date to qualify it', () => {
    expect(describeSkillUses(skill(0, null), null)).toMatchObject({
      label: 'Never',
      title: undefined
    })
  })

  it('ignores a zero counter from Claude Code', () => {
    expect(describeSkillUses(skill(0, null, 0, null), SINCE)).toMatchObject({ source: 'none' })
  })
})
