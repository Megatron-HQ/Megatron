import type Database from 'better-sqlite3'
import type { CoverageTable } from '../ingest/usage-history'

// The usage archive (usage-history.db) keeps Skill Invocations, MCP calls, agent runs and responses after
// Claude Code prunes their transcripts (#51). Main attaches it to its index connection under this name so one
// query can read both; the scan worker and tests that never attach it read the index alone.
const ARCHIVE_SCHEMA = 'usage_archive'
const REQUIRED_TABLES = [
  'history_skill_invocations',
  'history_mcp_calls',
  'history_subagent_runs',
  'history_transcript_coverage',
  'history_subagent_coverage',
  'history_sessions',
  'history_models',
  'history_turns',
  'history_turn_facts',
  'history_costs',
  'history_model_costs',
  'history_lineage_costs',
  'history_cost_shares'
] as const

export function hasUsageArchive(db: Database.Database): boolean {
  return (
    db.prepare('SELECT 1 FROM pragma_database_list WHERE name = ?').get(ARCHIVE_SCHEMA) !==
    undefined
  )
}

// The caller opens the file with openUsageArchive() first, which creates the tables. Anything else
// is detached again so every query stays on the index rather than failing on a missing table.
export function attachUsageArchive(db: Database.Database, archivePath: string): void {
  if (hasUsageArchive(db)) return
  db.prepare(`ATTACH DATABASE ? AS ${ARCHIVE_SCHEMA}`).run(archivePath)
  try {
    const present = new Set(
      db
        .prepare(`SELECT name FROM ${ARCHIVE_SCHEMA}.sqlite_master WHERE type = 'table'`)
        .pluck()
        .all() as string[]
    )
    const missing = REQUIRED_TABLES.filter((table) => !present.has(table))
    if (missing.length > 0) throw new Error(`${archivePath} is not a usage archive`)
  } catch (error) {
    db.prepare(`DETACH DATABASE ${ARCHIVE_SCHEMA}`).run()
    throw error
  }
}

export function detachUsageArchive(db: Database.Database): void {
  if (hasUsageArchive(db)) db.prepare(`DETACH DATABASE ${ARCHIVE_SCHEMA}`).run()
}

const INDEX_INVOCATIONS = `
  SELECT si.source_uuid, si.session_id, si.skill_name, si.invoked_at, si.trigger_type,
    si.agent_id, sm.cwd AS cwd, si.id AS index_id, si.args_text, si.preceding_user_text,
    sm.git_branch, 0 AS transcript_pruned, si.skill_path
  FROM skill_invocations si JOIN sessions_meta sm ON sm.session_id = si.session_id`

// skill_name and invoked_at come straight from the archive row so a filter on them can use its
// index: a source_uuid never changes skill or time. The rest prefers the index's current reading.
const ARCHIVED_INVOCATIONS = `
  SELECT a.source_uuid, a.session_id, a.skill_name, a.invoked_at,
    COALESCE(si.trigger_type, a.trigger_type) AS trigger_type,
    CASE WHEN si.id IS NULL THEN a.agent_id ELSE si.agent_id END AS agent_id,
    COALESCE(sm.cwd, a.project) AS cwd, si.id AS index_id, si.args_text, si.preceding_user_text,
    sm.git_branch, CASE WHEN si.id IS NULL THEN 1 ELSE 0 END AS transcript_pruned,
    COALESCE(si.skill_path, a.skill_path) AS skill_path
  FROM ${ARCHIVE_SCHEMA}.history_skill_invocations a
  LEFT JOIN skill_invocations si ON si.source_uuid = a.source_uuid
  LEFT JOIN sessions_meta sm ON sm.session_id = si.session_id`

// A parenthesized subquery: every Skill Invocation Megatron knows of, each once. Columns:
// source_uuid, session_id, skill_name, invoked_at, trigger_type, agent_id, cwd (the session's),
// index_id, args_text, preceding_user_text, git_branch, transcript_pruned (1 when only the
// archive holds it, so its args, prompt and branch are gone with the transcript), skill_path (the
// folder Claude Code ran it from, when recorded).
export function knownSkillInvocationsSql(db: Database.Database): string {
  if (!hasUsageArchive(db)) return `(${INDEX_INVOCATIONS})`
  return `(${ARCHIVED_INVOCATIONS}
    UNION ALL ${INDEX_INVOCATIONS}
    WHERE NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_skill_invocations a
                      WHERE a.source_uuid = si.source_uuid))`
}

// project: the call's own folder, else its session's (a session can move folders).
const INDEX_CALLS = `
  SELECT c.tool_use_id, c.session_id, c.cwd, c.qualified_name, c.invoked_at, c.agent_id,
    c.is_error, c.is_denied, c.result_chars, c.result_images,
    COALESCE(c.cwd, sm.cwd) AS project
  FROM mcp_tool_calls c LEFT JOIN sessions_meta sm ON sm.session_id = c.session_id`

const ARCHIVED_CALLS = `
  SELECT a.tool_use_id, a.session_id,
    CASE WHEN c.tool_use_id IS NULL THEN a.cwd ELSE c.cwd END AS cwd,
    a.qualified_name, a.invoked_at,
    CASE WHEN c.tool_use_id IS NULL THEN a.agent_id ELSE c.agent_id END AS agent_id,
    COALESCE(c.is_error, a.is_error) AS is_error, COALESCE(c.is_denied, a.is_denied) AS is_denied,
    COALESCE(c.result_chars, a.result_chars) AS result_chars,
    COALESCE(c.result_images, a.result_images) AS result_images,
    CASE WHEN c.tool_use_id IS NULL THEN COALESCE(a.cwd, a.project)
         ELSE COALESCE(c.cwd, sm.cwd, a.project) END AS project
  FROM ${ARCHIVE_SCHEMA}.history_mcp_calls a
  LEFT JOIN mcp_tool_calls c ON c.tool_use_id = a.tool_use_id
  LEFT JOIN sessions_meta sm ON sm.session_id = c.session_id`

// A parenthesized subquery with mcp_tool_calls' columns plus project: every MCP call Megatron knows
// of, once.
export function knownMcpCallsSql(db: Database.Database): string {
  if (!hasUsageArchive(db)) return `(${INDEX_CALLS})`
  return `(${ARCHIVED_CALLS}
    UNION ALL ${INDEX_CALLS}
    WHERE NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_mcp_calls a
                      WHERE a.tool_use_id = c.tool_use_id))`
}

const INDEX_RUNS = `
  SELECT r.agent_id, r.session_id, sm.cwd AS project, r.cwd, r.agent_name, r.is_built_in, r.started_at,
    0 AS transcript_pruned
  FROM subagent_runs r JOIN sessions_meta sm ON sm.session_id = r.session_id`

const ARCHIVED_RUNS = `
  SELECT a.agent_id, COALESCE(r.session_id, a.session_id) AS session_id,
    COALESCE(sm.cwd, a.project) AS project, CASE WHEN r.agent_id IS NULL THEN a.cwd ELSE r.cwd END AS cwd,
    COALESCE(r.agent_name, a.agent_name) AS agent_name,
    COALESCE(r.is_built_in, a.is_built_in) AS is_built_in,
    COALESCE(r.started_at, a.started_at) AS started_at,
    CASE WHEN r.agent_id IS NULL THEN 1 ELSE 0 END AS transcript_pruned
  FROM ${ARCHIVE_SCHEMA}.history_subagent_runs a
  LEFT JOIN subagent_runs r ON r.agent_id = a.agent_id
  LEFT JOIN sessions_meta sm ON sm.session_id = r.session_id`

// A parenthesized subquery: every agent run Megatron knows of, once. project is its session's
// folder, cwd its own; transcript_pruned is 1 when only the archive holds the run.
export function knownSubagentRunsSql(db: Database.Database): string {
  if (!hasUsageArchive(db)) return `(${INDEX_RUNS})`
  return `(${ARCHIVED_RUNS}
    UNION ALL ${INDEX_RUNS}
    WHERE NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_subagent_runs a
                      WHERE a.agent_id = r.agent_id))`
}

const AGENT_TOKENS = ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_creation_tokens']
const NOT_IN_INDEX = ['logical_turn_key', 'source_uuid']
  .map((key) => `NOT EXISTS (SELECT 1 FROM turn_usage tu WHERE tu.${key} = a.${key})`)
  .join(' AND ')

// A parenthesized subquery with agent_id and the token counts: every response an agent run got, once,
// with the larger count of the two. It has no session, because a response keeps the one it was first
// archived under while knownSubagentRunsSql gives the run's current one, so the two can't be joined.
// CROSS JOIN makes SQLite start from the few responses of agents rather than from every archived one.
export function knownAgentResponsesSql(db: Database.Database): string {
  if (!hasUsageArchive(db))
    return `(SELECT agent_id, ${AGENT_TOKENS.join(', ')}
             FROM turn_usage WHERE agent_id IS NOT NULL)`
  const largerCounts = AGENT_TOKENS.map(
    (tokens) => `MAX(tu.${tokens}, COALESCE(a.${tokens}, same.${tokens}, 0)) AS ${tokens}`
  )
  return `(SELECT tu.agent_id, ${largerCounts.join(', ')}
    FROM turn_usage tu
    LEFT JOIN ${ARCHIVE_SCHEMA}.history_turns a ON a.logical_turn_key = tu.logical_turn_key
    LEFT JOIN ${ARCHIVE_SCHEMA}.history_turns same ON a.logical_turn_key IS NULL
      AND same.source_uuid = tu.source_uuid
      AND NOT EXISTS (SELECT 1 FROM turn_usage k WHERE k.logical_turn_key = same.logical_turn_key)
    WHERE tu.agent_id IS NOT NULL
    UNION ALL
    SELECT f.agent_id, ${AGENT_TOKENS.map((tokens) => `a.${tokens}`).join(', ')}
    FROM ${ARCHIVE_SCHEMA}.history_turn_facts f
    CROSS JOIN ${ARCHIVE_SCHEMA}.history_turns a ON a.logical_turn_key = f.logical_turn_key
    WHERE f.agent_id IS NOT NULL AND ${NOT_IN_INDEX})`
}

const indexResponses = (withProject: boolean): string => `
  SELECT tu.model, tu.effort, tu.output_tokens, tu.invoked_at${withProject ? ', sm.cwd AS project' : ''}
  FROM turn_usage tu
  ${withProject ? 'LEFT JOIN sessions_meta sm ON sm.session_id = tu.session_id' : ''}`

// The archive keeps the largest token counts it saw, and a response's first model and time.
const archivedResponses = (withProject: boolean): string => `
  SELECT a.model, COALESCE(tu.effort, same.effort, f.effort) AS effort,
    MAX(a.output_tokens, COALESCE(tu.output_tokens, same.output_tokens, 0)) AS output_tokens,
    a.invoked_at${withProject ? ', s.project' : ''}
  FROM ${ARCHIVE_SCHEMA}.history_turns a
  ${withProject ? `LEFT JOIN ${ARCHIVE_SCHEMA}.history_sessions s ON s.session_id = a.session_id` : ''}
  LEFT JOIN ${ARCHIVE_SCHEMA}.history_turn_facts f ON f.logical_turn_key = a.logical_turn_key
  LEFT JOIN turn_usage tu ON tu.logical_turn_key = a.logical_turn_key
  LEFT JOIN turn_usage same ON tu.logical_turn_key IS NULL AND same.source_uuid = a.source_uuid
    AND NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_turns k
                    WHERE k.logical_turn_key = same.logical_turn_key)`

// A parenthesized subquery with model, effort (NULL when not recorded), output_tokens and
// invoked_at: every model response Megatron knows of, once. The archive may hold one under another
// key, matched by its record id. Its session's project is joined only when asked for.
export function knownResponsesSql(
  db: Database.Database,
  { withProject = false }: { withProject?: boolean } = {}
): string {
  if (!hasUsageArchive(db)) return `(${indexResponses(withProject)})`
  return `(${archivedResponses(withProject)}
    UNION ALL ${indexResponses(withProject)}
    WHERE NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_turns a
                      WHERE a.logical_turn_key = tu.logical_turn_key)
      AND NOT EXISTS (SELECT 1 FROM ${ARCHIVE_SCHEMA}.history_turns a
                      WHERE a.source_uuid = tu.source_uuid))`
}

// Since when every use is counted: the start of the latest unbroken transcript coverage. Before
// any is recorded, the oldest retained transcript's mtime, the point from which Claude Code's
// mtime-based pruning has left every transcript in place. Older known uses are still counted.
export function usageHistorySince(db: Database.Database): string | null {
  return latestCoverageStart(db, 'history_transcript_coverage') ?? oldestTranscriptChange(db)
}

// The same for agent runs, which the archive began to keep later. Null until a Scan has archived
// them: other uses going back further say nothing about runs.
export function agentRunsSince(db: Database.Database): string | null {
  return hasUsageArchive(db)
    ? latestCoverageStart(db, 'history_subagent_coverage')
    : oldestTranscriptChange(db)
}

function latestCoverageStart(db: Database.Database, table: CoverageTable): string | null {
  if (!hasUsageArchive(db)) return null
  const start = db
    .prepare(`SELECT start_at FROM ${ARCHIVE_SCHEMA}.${table} ORDER BY end_at DESC LIMIT 1`)
    .pluck()
    .get() as string | undefined
  return start ?? null
}

function oldestTranscriptChange(db: Database.Database): string | null {
  const oldest = db.prepare('SELECT MIN(source_mtime_ms) FROM sessions_meta').pluck().get() as
    number | null
  return oldest === null ? null : new Date(oldest).toISOString()
}
