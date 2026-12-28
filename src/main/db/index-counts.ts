import type Database from 'better-sqlite3'
import { hasUsageArchive } from './known-calls'

export interface IndexCounts {
  globalSkills: number
  projectSkills: number
  pluginSkills: number
  pluginInstalls: number
  mcpDeclarations: number
  sessions: number
  // False when the archive couldn't be attached: lifetime counts then cover kept transcripts only.
  readsUsageHistory: boolean
}

export function readIndexCounts(db: Database.Database): IndexCounts {
  const counts = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM skills WHERE source_type = 'global') AS globalSkills,
        (SELECT COUNT(*) FROM skills WHERE source_type = 'project') AS projectSkills,
        (SELECT COUNT(*) FROM skills WHERE source_type = 'plugin') AS pluginSkills,
        (SELECT COUNT(*) FROM plugin_registry) AS pluginInstalls,
        (SELECT COUNT(*) FROM mcp_declarations) AS mcpDeclarations,
        (SELECT COUNT(*) FROM sessions_meta) AS sessions`
    )
    .get() as Omit<IndexCounts, 'readsUsageHistory'>
  return { ...counts, readsUsageHistory: hasUsageArchive(db) }
}
