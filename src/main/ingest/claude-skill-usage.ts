import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import type { ScanIssue, ScanTaskResult } from '../../shared/ipc'
import { claudeConfig } from '../permissions'
import { isRecord, readJson } from './claude-settings'

interface SkillCounter {
  skill_name: string
  usage_count: number
  last_used_at: string | null
}

function counterFrom(name: string, entry: unknown): SkillCounter | null {
  if (!isRecord(entry)) return null
  const { usageCount, lastUsedAt } = entry
  if (typeof usageCount !== 'number' || !Number.isSafeInteger(usageCount) || usageCount < 0)
    return null
  const usedAt =
    typeof lastUsedAt === 'number' && Number.isFinite(lastUsedAt) && lastUsedAt > 0
      ? new Date(lastUsedAt).toISOString()
      : null
  return { skill_name: name, usage_count: usageCount, last_used_at: usedAt }
}

// Mirrors Claude Code's own lifetime per-skill counter (`skillUsage` in .claude.json) into the
// index (#85). An unreadable or unparseable file keeps the last mirror; an absent one, or one
// without the field, means Claude Code holds no counter.
export function scanClaudeSkillUsage(
  db: Database.Database,
  claudeJsonPath: string = claudeConfig().claudeJson
): ScanTaskResult {
  assertConfigRootAvailable()
  const read = readJson(claudeJsonPath)
  if (read.status === 'unavailable' || read.status === 'invalid') {
    const code: ScanIssue['code'] =
      read.reason === 'scan_limit'
        ? 'scan_limit'
        : read.status === 'invalid'
          ? 'settings_invalid'
          : 'source_unavailable'
    return { status: 'partial', issues: [{ code, path: claudeJsonPath }] }
  }
  const usage = isRecord(read.value) && isRecord(read.value.skillUsage) ? read.value.skillUsage : {}
  const counters = Object.entries(usage)
    .map(([name, entry]) => counterFrom(name, entry))
    .filter((counter): counter is SkillCounter => counter !== null)

  const insert = db.prepare(
    `INSERT INTO claude_skill_usage (skill_name, usage_count, last_used_at)
     VALUES (@skill_name, @usage_count, @last_used_at)`
  )
  db.transaction(() => {
    assertConfigRootAvailable()
    db.prepare('DELETE FROM claude_skill_usage').run()
    for (const counter of counters) insert.run(counter)
  })()
  return { status: 'complete' }
}
