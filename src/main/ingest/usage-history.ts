import type Database from 'better-sqlite3'
import { assertConfigRootAvailable } from '../config-root'
import {
  countLineageTokens,
  exceedsCounters,
  ownUsage,
  readLineages,
  readSessions,
  readTotals,
  settleSharedStarts,
  terminalFor,
  TOKEN_COLUMNS,
  unexplainedTotals,
  type ArchivedSession,
  type Lineage,
  type TokenColumn
} from './archived-lineages'
import { archiveCosts, archiveTurnFacts } from './cost-history'
import { doubtfulSessions, settleSharedReplies } from './shared-replies'
import { allocateCost } from './skill-cost-allocation'

type RecordedTokens = Record<TokenColumn, number>
interface ArchivedTurn extends RecordedTokens {
  logical_turn_key: string
  source_uuid: string
  session_id: string
  model: string
  invoked_at: string
  active_skill: string | null
}

// Never copied by a backup or a restore.
export const DERIVED_TABLES = [
  'history_token_shares',
  'history_undated_tokens',
  'history_lineage_costs',
  'history_cost_shares'
]

export type CoverageTable = 'history_coverage' | 'history_transcript_coverage'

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

  if (!claimCoverage) return
  recordCoverage(
    archive,
    'history_transcript_coverage',
    transcriptCoverageStart(index, now),
    coverageEnd(now)
  )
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
  const insertTurn = archive
    .prepare(
      `INSERT INTO history_turns VALUES
    (@logical_turn_key,@source_uuid,@session_id,@model,@invoked_at,
     @input_tokens,@output_tokens,@cache_read_tokens,@cache_creation_tokens)
    ON CONFLICT DO UPDATE SET ${TOKEN_COLUMNS.map((column) => `${column}=MAX(${column},excluded.${column})`).join(',')}
    RETURNING logical_turn_key`
    )
    .pluck()
  const insertFacts = archiveTurnFacts(archive)
  for (const row of index
    .prepare(
      `SELECT logical_turn_key, source_uuid, session_id, model, invoked_at,
      effort, agent_id, active_skill, ${TOKEN_COLUMNS.join(',')} FROM turn_usage`
    )
    .iterate() as Iterable<ArchivedTurn & { effort: string | null; agent_id: string | null }>) {
    onStep()
    if (!Number.isFinite(Date.parse(row.invoked_at))) continue
    // The row may already be archived under another key, matched by its record id.
    insertFacts(insertTurn.get(row) as string, row)
  }
}

function splitTokens(total: number, turns: ArchivedTurn[], column: TokenColumn): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new Error('Invalid recorded token count')
  let weights = turns.map((turn) => turn[column])
  if (!weights.some((weight) => weight > 0)) weights = turns.map((turn) => turn.output_tokens)
  if (!weights.some((weight) => weight > 0)) weights = turns.map(() => 1)
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0))
    throw new Error('Invalid token allocation weight')
  const sum = weights.reduce((result, weight) => result + weight, 0)
  let cumulative = 0
  let allocated = 0
  return weights.map((weight, index) => {
    cumulative += weight
    // Cumulative integer boundaries preserve each recorded category exactly, including tiny totals.
    const boundary = index === weights.length - 1 ? total : Math.floor(total * (cumulative / sum))
    const share = boundary - allocated
    allocated = boundary
    return share
  })
}

function turnsByLineage(
  archive: Database.Database,
  onStep: () => void
): Map<string, Map<string, ArchivedTurn[]>> {
  const sessions = readSessions(archive)
  const turnsByTerminal = new Map<string, Map<string, ArchivedTurn[]>>()
  const terminals = new Map<string, ArchivedSession | null>()
  for (const id of sessions.keys()) terminals.set(id, terminalFor(id, sessions))
  for (const turn of archive
    .prepare(
      `SELECT t.*, f.active_skill FROM history_turns t
       LEFT JOIN history_turn_facts f ON f.logical_turn_key = t.logical_turn_key
       ORDER BY t.invoked_at, t.logical_turn_key`
    )
    .iterate() as Iterable<ArchivedTurn>) {
    onStep()
    const terminal = terminals.get(turn.session_id)
    if (!terminal) continue
    const models = turnsByTerminal.get(terminal.session_id) ?? new Map<string, ArchivedTurn[]>()
    const turns = models.get(turn.model) ?? []
    turns.push(turn)
    models.set(turn.model, turns)
    turnsByTerminal.set(terminal.session_id, models)
  }
  return turnsByTerminal
}

function shareTokens(
  archive: Database.Database
): (session: ArchivedSession, turnsByModel: Map<string, ArchivedTurn[]>) => void {
  const insert = archive.prepare(`INSERT INTO history_token_shares VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const undated = archive.prepare('INSERT INTO history_undated_tokens VALUES (?, ?, ?, ?, ?, ?)')
  const selectModels = archive.prepare('SELECT * FROM history_models WHERE session_id = ?')
  return (session, turnsByModel) => {
    for (const model of selectModels.all(session.session_id) as Array<
      RecordedTokens & { model: string }
    >) {
      const turns = turnsByModel.get(model.model) ?? []
      if (turns.length === 0) {
        undated.run(
          session.session_id,
          model.model,
          ...TOKEN_COLUMNS.map((column) => model[column])
        )
        continue
      }
      const allocations = TOKEN_COLUMNS.map((column) => splitTokens(model[column], turns, column))
      turns.forEach((turn, index) =>
        insert.run(
          session.session_id,
          session.project,
          model.model,
          turn.invoked_at,
          ...allocations.map((category) => category[index])
        )
      )
    }
  }
}

function shareCosts(
  archive: Database.Database,
  doubtful: Set<string>
): (lineage: Lineage, turnsByModel: Map<string, ArchivedTurn[]>) => void {
  const totals = readTotals(archive)
  const insertTotal = archive.prepare(`INSERT INTO history_lineage_costs
    (session_id, total_cost_usd, has_unknown_model_cost, is_estimate, is_partial)
    VALUES (?, ?, ?, ?, ?)`)
  const insertShare = archive.prepare(`INSERT INTO history_cost_shares
    (session_id, skill_name, model, allocated_at, cost_usd) VALUES (?, ?, ?, ?, ?)`)
  return (lineage, turnsByModel) => {
    if (lineage.counters.length === 0) return
    const id = lineage.end.session_id
    const { totalCostUsd, models } = ownUsage(lineage)
    const some = (flag: 'has_unknown_model_cost' | 'is_estimate' | 'is_partial'): number =>
      lineage.counters.some((counter) => counter[flag] === 1) ? 1 : 0
    insertTotal.run(
      id,
      totalCostUsd,
      some('has_unknown_model_cost'),
      lineage.counters.some((counter) => doubtful.has(counter.session_id))
        ? 1
        : some('is_estimate'),
      exceedsCounters(totals.get(id), models) ? 1 : some('is_partial')
    )
    const { timed } = allocateCost(
      totalCostUsd,
      [...models].map(([model, { cost_usd }]) => ({ model, cost_usd })),
      turnsByModel
    )
    for (const { skillName, model, allocatedAt, amount } of timed)
      insertShare.run(id, skillName, model, allocatedAt, amount)
  }
}

// Tokens and cost placed in time, calculated anew from everything else the archive holds. `isRead`
// says whose transcript the index holds, which the archive alone can't know.
export function rebuildShares(
  archive: Database.Database,
  isRead: (sessionId: string) => boolean = () => false,
  onStep: () => void = () => undefined
): void {
  for (const table of DERIVED_TABLES) archive.prepare(`DELETE FROM ${table}`).run()
  const turns = turnsByLineage(archive, onStep)
  const addTokens = shareTokens(archive)
  const addCosts = shareCosts(archive, doubtfulSessions(archive, isRead))
  for (const lineage of readLineages(archive)) {
    onStep()
    const turnsByModel = turns.get(lineage.end.session_id) ?? new Map<string, ArchivedTurn[]>()
    addTokens(lineage.end, turnsByModel)
    addCosts(lineage, turnsByModel)
  }
}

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
      settleSharedStarts(archive)
      onStep()
      settleSharedReplies(index, archive)
      onStep()
      countLineageTokens(archive, unexplained)
      onStep()
      const read = new Set(
        index.prepare('SELECT DISTINCT session_id FROM session_turn').pluck().all()
      )
      rebuildShares(archive, (sessionId) => read.has(sessionId), onStep)
      archiveTranscriptCalls(index, archive, now, sources.transcriptsComplete ?? true, onStep)
    }
    assertConfigRootAvailable()
  })()
}
