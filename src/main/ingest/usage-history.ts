import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import {
  countLineageTokens,
  settleSharedStarts,
  TOKEN_COLUMNS,
  unexplainedTotals,
  type ArchivedSession,
  type TokenColumn
} from './archived-lineages'
import { archiveCosts, archiveTurnFacts } from './cost-history'
import { settleSharedReplies } from './shared-replies'
import { rebuildShares } from './usage-shares'

interface IndexedTurn extends Record<TokenColumn, number> {
  logical_turn_key: string
  source_uuid: string
  session_id: string
  model: string
  invoked_at: string
  effort: string | null
  agent_id: string | null
  active_skill: string | null
}

export type CoverageTable =
  'history_coverage' | 'history_transcript_coverage' | 'history_subagent_coverage'

// Coverage end is exclusive, one millisecond past the scan, so a row stamped at the scan is inside.
export function coverageEnd(now: Date): string {
  return new Date(now.getTime() + 1).toISOString()
}

// Merges [start, end) with every range it overlaps or touches, so contiguous scans form one range
// and only time no scan observed stays a gap.
export function recordCoverage(
  archive: Database.Database,
  table: CoverageTable,
  start: string,
  end: string
): void {
  let earliest = start
  let latest = end
  const ranges = archive
    .prepare(`SELECT start_at, end_at FROM ${table} WHERE end_at >= ? AND start_at <= ?`)
    .all(earliest, latest) as Array<{ start_at: string; end_at: string }>
  for (const range of ranges) {
    if (range.start_at < earliest) earliest = range.start_at
    if (range.end_at > latest) latest = range.end_at
  }
  archive.prepare(`DELETE FROM ${table} WHERE end_at >= ? AND start_at <= ?`).run(earliest, latest)
  archive.prepare(`INSERT INTO ${table} (start_at, end_at) VALUES (?, ?)`).run(earliest, latest)
}

function archivePrompts(index: Database.Database, archive: Database.Database, now: Date): void {
  const insert = archive.prepare(`INSERT INTO history_prompts VALUES
    (@session_id, @project, @typed_at, @is_slash_command, @copies)
    ON CONFLICT DO UPDATE SET copies = MAX(copies, excluded.copies)`)
  let earliest = now.toISOString()
  for (const row of index
    .prepare(
      `SELECT session_id, project, typed_at, is_slash_command,
      COUNT(*) AS copies FROM prompt_history GROUP BY session_id, project, typed_at, is_slash_command`
    )
    .iterate() as Iterable<{
    session_id: string
    project: string
    typed_at: string
    is_slash_command: number
    copies: number
  }>) {
    if (!Number.isFinite(Date.parse(row.typed_at)) || row.typed_at > now.toISOString()) continue
    insert.run(row)
    if (row.typed_at < earliest) earliest = row.typed_at
  }
  recordCoverage(archive, 'history_coverage', earliest, coverageEnd(now))
}

// Claude Code prunes transcript files by mtime, so every moment at or after the oldest retained
// transcript's mtime belongs to a file that is still there: that span is complete whatever
// cleanupPeriodDays is. Rows older than it may be partial.
function transcriptCoverageStart(index: Database.Database, now: Date): string {
  const oldest = index.prepare('SELECT MIN(source_mtime_ms) FROM sessions_meta').pluck().get() as
    number | null
  if (oldest === null || !Number.isFinite(oldest) || oldest > now.getTime())
    return now.toISOString()
  return new Date(oldest).toISOString()
}

// Explicit column lists, unlike the older copies above, so a column added to the archive later
// can't break these inserts. While the index holds a row its reading wins (a parser fix can
// reclassify it); a pruned row keeps what was archived. A call's result never regresses to
// unrecorded, since a result can't leave a transcript that still holds the call.
function archiveTranscriptCalls(
  index: Database.Database,
  archive: Database.Database,
  now: Date,
  claimCoverage: boolean,
  onStep: () => void
): void {
  const insertInvocation = archive.prepare(`INSERT INTO history_skill_invocations
    (source_uuid, session_id, project, skill_name, invoked_at, trigger_type, agent_id, skill_path)
    VALUES (@source_uuid, @session_id, @project, @skill_name, @invoked_at, @trigger_type, @agent_id,
      @skill_path)
    ON CONFLICT DO UPDATE SET session_id = excluded.session_id, project = excluded.project,
      skill_name = excluded.skill_name, invoked_at = excluded.invoked_at,
      trigger_type = excluded.trigger_type, agent_id = excluded.agent_id,
      skill_path = COALESCE(excluded.skill_path, skill_path)`)
  for (const row of index
    .prepare(
      `SELECT si.source_uuid, si.session_id, sm.cwd AS project, si.skill_name, si.invoked_at,
         si.trigger_type, si.agent_id, si.skill_path
       FROM skill_invocations si JOIN sessions_meta sm ON sm.session_id = si.session_id`
    )
    .iterate() as Iterable<{ invoked_at: string }>) {
    onStep()
    if (Number.isFinite(Date.parse(row.invoked_at))) insertInvocation.run(row)
  }

  const insertCall = archive.prepare(`INSERT INTO history_mcp_calls
    (tool_use_id, session_id, cwd, project, qualified_name, invoked_at, agent_id,
     is_error, is_denied, result_chars, result_images)
    VALUES (@tool_use_id, @session_id, @cwd, @project, @qualified_name, @invoked_at, @agent_id,
      @is_error, @is_denied, @result_chars, @result_images)
    ON CONFLICT DO UPDATE SET session_id = excluded.session_id, cwd = excluded.cwd,
      project = excluded.project, qualified_name = excluded.qualified_name,
      invoked_at = excluded.invoked_at, agent_id = excluded.agent_id,
      is_error = COALESCE(excluded.is_error, is_error),
      is_denied = COALESCE(excluded.is_denied, is_denied),
      result_chars = COALESCE(excluded.result_chars, result_chars),
      result_images = COALESCE(excluded.result_images, result_images)`)
  for (const row of index
    .prepare(
      `SELECT c.tool_use_id, c.session_id, c.cwd, sm.cwd AS project, c.qualified_name,
         c.invoked_at, c.agent_id, c.is_error, c.is_denied, c.result_chars, c.result_images
       FROM mcp_tool_calls c JOIN sessions_meta sm ON sm.session_id = c.session_id`
    )
    .iterate() as Iterable<{ invoked_at: string }>) {
    onStep()
    if (Number.isFinite(Date.parse(row.invoked_at))) insertCall.run(row)
  }

  const insertRun = archive.prepare(`INSERT INTO history_subagent_runs
    (agent_id, session_id, project, cwd, agent_name, is_built_in, started_at)
    VALUES (@agent_id, @session_id, @project, @cwd, @agent_name, @is_built_in, @started_at)
    ON CONFLICT DO UPDATE SET session_id = excluded.session_id, project = excluded.project,
      cwd = excluded.cwd, agent_name = excluded.agent_name, started_at = excluded.started_at,
      is_built_in = COALESCE(excluded.is_built_in, is_built_in)`)
  for (const row of index
    .prepare(
      `SELECT r.agent_id, r.session_id, sm.cwd AS project, r.cwd, r.agent_name, r.is_built_in,
         r.started_at
       FROM subagent_runs r JOIN sessions_meta sm ON sm.session_id = r.session_id`
    )
    .iterate() as Iterable<{ started_at: string }>) {
    onStep()
    if (Number.isFinite(Date.parse(row.started_at))) insertRun.run(row)
  }

  if (!claimCoverage) return
  const start = transcriptCoverageStart(index, now)
  for (const table of ['history_transcript_coverage', 'history_subagent_coverage'] as const)
    recordCoverage(archive, table, start, coverageEnd(now))
}

// Fork lineages (cost-lineage.ts) reach the archive as plain continued-in links: every member
// points at its head. countLineageTokens then gives the head the lineage's tokens.
function copyTokenSources(
  index: Database.Database,
  archive: Database.Database,
  onStep: () => void
): void {
  const insertSession = archive.prepare(`INSERT INTO history_sessions VALUES
    (@session_id, @project, @started_at, @continued_in_session_id, @has_totals, @is_zeroed)
    ON CONFLICT DO UPDATE SET project=excluded.project, started_at=excluded.started_at,
      continued_in_session_id=excluded.continued_in_session_id,
      has_totals=excluded.has_totals, is_zeroed=excluded.is_zeroed`)
  const deleteModels = archive.prepare('DELETE FROM history_models WHERE session_id = ?')
  const selectHeadModels = index.prepare(
    `SELECT head_session_id AS session_id,model,${TOKEN_COLUMNS.join(',')}
     FROM lineage_model_cost WHERE head_session_id = ?`
  )
  const selectModels = index.prepare(
    `SELECT session_id,model,${TOKEN_COLUMNS.join(',')} FROM session_model_cost WHERE session_id = ?`
  )
  const insertModel = archive.prepare(`INSERT INTO history_models VALUES
    (@session_id,@model,@input_tokens,@output_tokens,@cache_read_tokens,@cache_creation_tokens)`)
  const storedNext = archive
    .prepare('SELECT continued_in_session_id FROM history_sessions WHERE session_id = ?')
    .pluck()
  const indexed = new Set(index.prepare('SELECT session_id FROM sessions_meta').pluck().all())
  for (const row of index
    .prepare(
      `SELECT sm.session_id, sm.cwd AS project, sm.started_at,
      CASE WHEN cl.session_id IS NULL THEN sm.continued_in_session_id
           ELSE NULLIF(cl.head_session_id, sm.session_id) END AS continued_in_session_id,
      CASE WHEN sc.session_id IS NULL THEN 0 ELSE 1 END AS has_totals,
      COALESCE(sc.is_zeroed,0) AS is_zeroed, cl.head_session_id = sm.session_id AS is_head
      FROM sessions_meta sm LEFT JOIN session_cost sc ON sm.session_id=sc.session_id
      LEFT JOIN cost_lineage cl ON cl.session_id = sm.session_id`
    )
    .iterate() as Iterable<ArchivedSession & { is_head: number | null }>) {
    onStep()
    const { is_head: isHead, ...session } = row
    // A head pruned from the index left its lineage's tokens in the archive. Its surviving
    // members now resolve to a new head in the index, so they keep pointing at the archived one
    // rather than being counted a second time. A link to a session still indexed is never kept:
    // the index's own resolution of it is current.
    const previous = storedNext.get(session.session_id) as string | null | undefined
    if (session.continued_in_session_id === null && previous && !indexed.has(previous)) {
      session.continued_in_session_id = previous
    }
    insertSession.run(session)
    deleteModels.run(session.session_id)
    const models = isHead === 1 ? selectHeadModels : selectModels
    for (const model of models.iterate(session.session_id)) insertModel.run(model)
  }
}

// Copies the index's responses and returns the sessions whose archived ones it changed. Most are
// archived already, so each is compared before it is written.
function copyTurns(
  index: Database.Database,
  archive: Database.Database,
  onStep: () => void
): Set<string> {
  const upsert = archive.prepare(
    `INSERT INTO history_turns VALUES
    (@logical_turn_key,@source_uuid,@session_id,@model,@invoked_at,
     @input_tokens,@output_tokens,@cache_read_tokens,@cache_creation_tokens)
    ON CONFLICT DO UPDATE SET ${TOKEN_COLUMNS.map((column) => `${column}=MAX(${column},excluded.${column})`).join(',')}
    RETURNING logical_turn_key, session_id`
  )
  // The row may already be archived under another key, matched by its record id.
  const [byKey, byRecord] = ['logical_turn_key', 'source_uuid'].map((column) =>
    archive.prepare(
      `SELECT ${TOKEN_COLUMNS.map((name) => `t.${name}`).join()}, f.effort, f.agent_id,
         f.active_skill, f.logical_turn_key IS NOT NULL AS has_facts
       FROM history_turns t LEFT JOIN history_turn_facts f ON f.logical_turn_key = t.logical_turn_key
       WHERE t.${column} = ?`
    )
  )
  const writeFacts = archiveTurnFacts(archive)
  const changedSessions = new Set<string>()
  for (const turn of index
    .prepare(
      `SELECT logical_turn_key, source_uuid, session_id, model, invoked_at,
      effort, agent_id, active_skill, ${TOKEN_COLUMNS.join(',')} FROM turn_usage`
    )
    .iterate() as Iterable<IndexedTurn>) {
    onStep()
    if (!Number.isFinite(Date.parse(turn.invoked_at))) continue
    const archived = (byKey.get(turn.logical_turn_key) ?? byRecord.get(turn.source_uuid)) as
      (IndexedTurn & { has_facts: number }) | undefined
    if (archived && holdsAlready(archived, turn)) continue
    const written = upsert.get(turn) as { logical_turn_key: string; session_id: string }
    writeFacts(written.logical_turn_key, turn)
    changedSessions.add(written.session_id)
  }
  return changedSessions
}

const holdsAlready = (archived: IndexedTurn & { has_facts: number }, turn: IndexedTurn): boolean =>
  archived.has_facts === 1 &&
  TOKEN_COLUMNS.every((column) => archived[column] >= turn[column]) &&
  (turn.effort === null || archived.effort === turn.effort) &&
  archived.agent_id === turn.agent_id &&
  archived.active_skill === turn.active_skill

// `transcriptsComplete: false` copies what the index holds after a partial transcript scan (its
// rows are each session's last good reading, and every copy is an idempotent upsert) without
// claiming the span as observed: one unreadable file must not freeze the archive (#81).
export function archiveUsageHistory(
  index: Database.Database,
  archive: Database.Database,
  sources: { prompts: boolean; transcripts: boolean; transcriptsComplete?: boolean },
  now: Date = new Date(),
  onStep: () => void = () => undefined
): void {
  archive.transaction(() => {
    assertConfigRootAvailable()
    if (sources.prompts) archivePrompts(index, archive, now)
    if (sources.transcripts) {
      const unexplained = unexplainedTotals(archive)
      onStep()
      archiveCosts(index, archive)
      onStep()
      copyTokenSources(index, archive, onStep)
      const changedSessions = copyTurns(index, archive, onStep)
      settleSharedStarts(archive)
      onStep()
      settleSharedReplies(index, archive)
      onStep()
      countLineageTokens(archive, unexplained)
      onStep()
      const read = new Set(
        index.prepare('SELECT DISTINCT session_id FROM session_turn').pluck().all()
      )
      rebuildShares(archive, {
        isRead: (sessionId) => read.has(sessionId),
        changedSessions,
        onStep
      })
      archiveTranscriptCalls(index, archive, now, sources.transcriptsComplete ?? true, onStep)
    }
    assertConfigRootAvailable()
  })()
}
