import type { SkillRow } from '../../../shared/ipc'
import { formatUsageSince } from './usage-since'

export interface SkillUses {
  // The number to sort and compare by: Megatron's own count, else Claude Code's counter.
  count: number
  label: string
  title: string | undefined
  lastUsedAt: string | null
  source: 'megatron' | 'claude-code' | 'none'
}

// Megatron's own record starts where its transcript coverage does; Claude Code's lifetime counter
// (.claude.json skillUsage, #85) outlives pruning, so it stands in only where that record is empty.
// It is never added to Megatron's count: Claude Code dedupes uses inside a 60-second window.
export function describeSkillUses(
  skill: Pick<
    SkillRow,
    'total_invocations' | 'last_invoked_at' | 'claude_usage_count' | 'claude_last_used_at'
  >,
  usesSince: string | null
): SkillUses {
  const since = formatUsageSince(usesSince)
  if (skill.total_invocations > 0)
    return {
      count: skill.total_invocations,
      label: skill.total_invocations.toLocaleString(),
      title:
        since === null
          ? undefined
          : `Every use since ${since}, including ones whose transcripts Claude Code has since deleted.`,
      lastUsedAt: skill.last_invoked_at,
      source: 'megatron'
    }
  const claudeCount = skill.claude_usage_count ?? 0
  if (claudeCount > 0) {
    const lastUsed =
      skill.claude_last_used_at === null
        ? ''
        : `, last on ${new Date(skill.claude_last_used_at).toLocaleDateString()}`
    return {
      count: claudeCount,
      label: claudeCount.toLocaleString(),
      title: `From Claude Code's own counter${lastUsed}. ${
        since === null ? 'Megatron has' : `Since ${since}, Megatron has`
      } no record of a use, so these predate its history or ran where it can't read.`,
      lastUsedAt: skill.claude_last_used_at,
      source: 'claude-code'
    }
  }
  return {
    count: 0,
    label: since === null ? 'Never' : 'None',
    title:
      since === null
        ? undefined
        : `No uses since ${since}, and Claude Code's own counter has none either.`,
    lastUsedAt: null,
    source: 'none'
  }
}
