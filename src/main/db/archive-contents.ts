import Database from 'better-sqlite3'

const BUSY_TIMEOUT_MS = 5_000

export interface ArchiveActivity {
  prompts: number
  sessions: number
  responses: number
  skillUses: number
  mcpCalls: number
  agentRuns: number
  firstActivityAt: string | null
  lastActivityAt: string | null
}

export interface CoverageRange {
  ranges: number
  startAt: string | null
  endAt: string | null
}

export interface ArchiveContents extends ArchiveActivity {
  promptCoverage: CoverageRange
  transcriptCoverage: CoverageRange
}

// `has` is for a backup, which an older Megatron may have written without the newer tables.
export function readArchiveActivity(
  database: Database.Database,
  has: (table: string) => boolean = () => true
): ArchiveActivity {
  const count = (table: string): number =>
    has(table) ? (database.prepare(`SELECT COUNT(*) FROM "${table}"`).pluck().get() as number) : 0
  const activity = database
    .prepare(
      `SELECT MIN(at) AS first, MAX(at) AS last FROM
         (SELECT typed_at AS at FROM history_prompts UNION ALL SELECT invoked_at FROM history_turns)`
    )
    .get() as { first: string | null; last: string | null }
  return {
    prompts: database
      .prepare('SELECT COALESCE(SUM(copies), 0) FROM history_prompts')
      .pluck()
      .get() as number,
    sessions: count('history_sessions'),
    responses: count('history_turns'),
    skillUses: count('history_skill_invocations'),
    mcpCalls: count('history_mcp_calls'),
    agentRuns: count('history_subagent_runs'),
    firstActivityAt: activity.first,
    lastActivityAt: activity.last
  }
}

// Slow on a large archive, so it runs in usage-archive-worker.ts.
export function readArchiveContents(archivePath: string): ArchiveContents {
  const archive = new Database(archivePath, { readonly: true, timeout: BUSY_TIMEOUT_MS })
  const coverage = (table: string): CoverageRange =>
    archive
      .prepare(
        `SELECT COUNT(*) AS ranges, MIN(start_at) AS startAt, MAX(end_at) AS endAt FROM ${table}`
      )
      .get() as CoverageRange
  try {
    return {
      ...readArchiveActivity(archive),
      promptCoverage: coverage('history_coverage'),
      transcriptCoverage: coverage('history_transcript_coverage')
    }
  } finally {
    archive.close()
  }
}
