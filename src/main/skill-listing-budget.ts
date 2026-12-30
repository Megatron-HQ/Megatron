import type {
  ContextBudget,
  ContextBudgetEstimate,
  ContextUsage,
  MeasuredSkillListing,
  SkillRow
} from '../shared/ipc'
import { readSkillListing, type SkillListingRow } from './context-usage'

export type BudgetSkill = Pick<
  SkillRow,
  | 'id'
  | 'name'
  | 'source_type'
  | 'plugin_name'
  | 'is_synced'
  | 'est_listing_tokens'
  | 'disabled_reason'
  | 'model_invocable'
>

// A skill Megatron estimates at this many tokens or more can't honestly show as a "< 20" bound in
// /context: the estimate runs within a few percent of Claude Code's own count
// (docs/skill-scanner.md, Token estimation). When it does, Claude Code listed its name only.
const STRIPPED_ESTIMATE_FLOOR = 40

// A claude.ai-synced plugin installs under this marketplace name.
const SYNCED_PLUGIN_SUFFIX = '@synced'

type SkillOrigin = 'user' | 'synced' | 'plugin'

function skillOrigin(skill: BudgetSkill): SkillOrigin {
  if (skill.is_synced === 1 || skill.plugin_name?.endsWith(SYNCED_PLUGIN_SUFFIX) === true) {
    return 'synced'
  }
  return skill.source_type === 'plugin' ? 'plugin' : 'user'
}

// /context's Source labels as of Claude Code 2.1.348. An unknown label matches by name alone.
function rowOrigin(source: string): SkillOrigin | null {
  const label = source.trim().toLowerCase()
  if (label.includes('sync')) return 'synced'
  if (label === 'user') return 'user'
  if (label.startsWith('plugin')) return 'plugin'
  return null
}

// Synced skills are indexed as marketplace:skill but listed under the bare skill name.
function bareName(name: string): string {
  return name.slice(name.lastIndexOf(':') + 1)
}

function isListed(skill: BudgetSkill): boolean {
  return (
    (skill.source_type === 'global' || skill.source_type === 'plugin') &&
    skill.disabled_reason === null &&
    skill.model_invocable === 1
  )
}

// The one scanned skill a /context row stands for, or null when no skill, or more than one that
// nothing tells apart, fits it: a wrong match would blame the wrong skill.
function matchRow(row: SkillListingRow, candidates: BudgetSkill[]): BudgetSkill | null {
  const named = candidates.filter(
    (skill) => skill.name === row.name || bareName(skill.name) === row.name
  )
  const origin = rowOrigin(row.source)
  const pool = origin === null ? named : named.filter((skill) => skillOrigin(skill) === origin)
  if (pool.length === 1) return pool[0]
  const exact = pool.filter((skill) => skill.name === row.name)
  return exact.length === 1 ? exact[0] : null
}

function strippedSkillIds(rows: SkillListingRow[], skills: BudgetSkill[]): number[] {
  const candidates = skills.filter(isListed)
  return rows.flatMap((row) => {
    if (row.builtIn || !row.bounded) return []
    const skill = matchRow(row, candidates)
    return skill !== null && skill.est_listing_tokens >= STRIPPED_ESTIMATE_FLOOR ? [skill.id] : []
  })
}

export function measuredSkillListing(
  baseline: { usage: ContextUsage; measuredAt: string } | null,
  skills: BudgetSkill[]
): MeasuredSkillListing | null {
  const listing = baseline === null ? null : readSkillListing(baseline.usage)
  if (baseline === null || listing === null) return null
  return {
    totalTokens: listing.totalTokens,
    builtInTokens: listing.rows
      .filter((row) => row.builtIn)
      .reduce((sum, row) => sum + row.tokens, 0),
    strippedSkillIds: strippedSkillIds(listing.rows, skills),
    measuredAt: baseline.measuredAt
  }
}

export function composeContextBudget(
  estimate: ContextBudgetEstimate,
  baseline: { usage: ContextUsage; measuredAt: string } | null,
  skills: BudgetSkill[]
): ContextBudget {
  return { ...estimate, measured: measuredSkillListing(baseline, skills) }
}
