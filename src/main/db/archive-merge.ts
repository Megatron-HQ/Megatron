import type Database from 'better-sqlite3'
import {
  countLineageTokens,
  counterKey,
  counterWriter,
  earlierReading,
  keepStart,
  laterReading,
  readCounters,
  readSessions,
  settleSharedStarts,
  terminalFor,
  TOKEN_COLUMNS,
  unexplainedTotals,
  type ArchivedSession,
  type SessionCounter,
  type TokenColumn
} from '../ingest/archived-lineages'
import { coverageEnd, recordCoverage, type CoverageTable } from '../ingest/usage-history'
import { DERIVED_TABLES, rebuildShares } from '../ingest/usage-shares'

// How a backup joins the current archive (docs/data-model.md, Backup and restore). Both functions
// run inside one transaction on the live file, so a failure or a killed process changes nothing.
// `source` must already have passed validateArchive: its rows are trusted here.

type Row = Record<string, string | number | null>
type SessionLinks = Map<string, ArchivedSession>

const COVERAGE_TABLES: CoverageTable[] = [
  'history_coverage',
  'history_transcript_coverage',
  'history_subagent_coverage'
]

const INDEPENDENT_TABLES: { table: string; onConflict: string }[] = [
  { table: 'history_prompts', onConflict: 'copies = MAX(copies, excluded.copies)' },
  {
    table: 'history_plugin_skills',
    onConflict: 'first_seen_at = MIN(first_seen_at, excluded.first_seen_at)'
  },
  // A response can be archived while it is still streaming, so the larger count is the later one.
  {
    table: 'history_turns',
    onConflict: TOKEN_COLUMNS.map(
      (column) => `${column} = MAX(${column}, excluded.${column})`
    ).join()
  },
  {
    table: 'history_skill_invocations',
    onConflict: 'skill_path = COALESCE(skill_path, excluded.skill_path)'
  },
  {
    table: 'history_mcp_calls',
    onConflict: ['is_error', 'is_denied', 'result_chars', 'result_images']
      .map((column) => `${column} = COALESCE(${column}, excluded.${column})`)
      .join()
  },
  {
    table: 'history_subagent_runs',
    onConflict:
      'is_built_in = COALESCE(is_built_in, excluded.is_built_in), cwd = COALESCE(cwd, excluded.cwd)'
  }
]

function columnsOf(database: Database.Database, table: string): string[] {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(
    (column) => column.name
  )
}

// Copies by column name, and only columns both files have: an older backup lacks the newest ones.
function copyRows(
  archive: Database.Database,
  source: Database.Database,
  table: string,
  onConflict = ''
): void {
  const available = new Set(columnsOf(source, table))
  const columns = columnsOf(archive, table).filter((column) => available.has(column))
  if (columns.length === 0) return
  const insert = archive.prepare(
    `INSERT INTO ${table} (${columns.join()}) VALUES (${columns.map((column) => `@${column}`).join()})
     ${onConflict === '' ? '' : `ON CONFLICT DO UPDATE SET ${onConflict}`}`
  )
  const rows = source.prepare(`SELECT ${columns.join()} FROM ${table}`)
  for (const row of rows.iterate() as Iterable<Row>) insert.run(row)
}

// A fork's transcript replays its source's responses, so the archive that saw only the fork files
// the source's responses under the fork.
function currentOwnersOfBackupTurns(
  archive: Database.Database,
  source: Database.Database,
  current: SessionLinks
): Map<string, string> {
  const ownerOf = archive
    .prepare('SELECT session_id FROM history_turns WHERE logical_turn_key = ?')
    .pluck()
  const owners = new Map<string, string>()
  const turns = source.prepare('SELECT logical_turn_key, session_id FROM history_turns')
  for (const turn of turns.iterate() as Iterable<{
    logical_turn_key: string
    session_id: string
  }>) {
    if (current.has(turn.session_id) || owners.has(turn.session_id)) continue
    const owner = ownerOf.get(turn.logical_turn_key) as string | undefined
    if (owner !== undefined && current.has(owner)) owners.set(turn.session_id, owner)
  }
  return owners
}

// The link one archive knows and the other lost. Without it both sessions count tokens they share.
function recoverableLink(
  session: ArchivedSession,
  current: SessionLinks,
  owners: Map<string, string>
): string | null {
  const mine = current.get(session.session_id)
  if (mine === undefined)
    return session.continued_in_session_id === null
      ? (owners.get(session.session_id) ?? null)
      : null
  const next = session.continued_in_session_id
  // A target the current archive holds was resolved by it, and its own reading wins.
  return mine.continued_in_session_id === null && next !== null && !current.has(next) ? next : null
}

type ModelTotals = Record<TokenColumn, number> & { model: string }

function modelTotals(database: Database.Database): (sessionId: string) => ModelTotals[] {
  const select = database.prepare('SELECT * FROM history_models WHERE session_id = ?')
  return (sessionId) => select.all(sessionId) as ModelTotals[]
}

// A fork's counter starts from its source's, so a head that holds a session's usage is never smaller.
function covers(head: ModelTotals[], session: ModelTotals[]): boolean {
  return session.every((mine) => {
    const total = head.find(({ model }) => model === mine.model)
    return TOKEN_COLUMNS.every((column) => (total?.[column] ?? 0) >= mine[column])
  })
}

// A later link can move the head an earlier one was checked against. Undoing one link can move
// another's head again, so this goes on until every session counted before is still covered. A
// session that outgrew the backup's head never stands in for another: it was counted beside it.
function keepCounted(
  current: SessionLinks,
  combined: SessionLinks,
  outgrown: Set<string>,
  coveredBy: (head: ArchivedSession, id: string) => boolean
): void {
  const lowered = ([id, session]: [string, ArchivedSession]): boolean => {
    if (combined.get(id) === session || terminalFor(id, current) === null) return false
    const head = terminalFor(id, combined)
    return head === null || outgrown.has(head.session_id) || !coveredBy(head, id)
  }
  let found: [string, ArchivedSession] | undefined
  while ((found = [...current].find(lowered))) combined.set(...found)
}

// A session and its model totals are one unit, taken whole from the current archive when it has it.
function combineSessions(archive: Database.Database, source: Database.Database): void {
  const current = readSessions(archive)
  const backup = readSessions(source)
  const owners = currentOwnersOfBackupTurns(archive, source, current)
  const combined: SessionLinks = new Map([...backup, ...current])
  const currentTotals = modelTotals(archive)
  const backupTotals = modelTotals(source)
  const coveredBy = (head: ArchivedSession, id: string): boolean => {
    const totalsOf = current.has(head.session_id) ? currentTotals : backupTotals
    return covers(totalsOf(head.session_id), currentTotals(id))
  }
  // Sessions that took the head's place from a backup that no longer covers them.
  const outgrown = new Set<string>()
  for (const session of backup.values()) {
    const next = recoverableLink(session, current, owners)
    if (next === null) continue
    const id = session.session_id
    const unlinked = combined.get(id)!
    combined.set(id, { ...unlinked, continued_in_session_id: next })
    // A circle, or an end without usable totals, would drop this session's tokens altogether.
    const head = terminalFor(id, combined)
    if (head === null) {
      combined.set(id, unlinked)
      continue
    }
    if (terminalFor(id, current) === null || coveredBy(head, id)) continue
    // The session went on after the backup, so linking it would lower what is counted now. It
    // becomes the head instead, which still counts the start it shares with the backup's head once.
    combined.set(id, unlinked)
    if (current.has(head.session_id)) continue
    combined.set(head.session_id, { ...head, continued_in_session_id: id })
    outgrown.add(id)
  }
  keepCounted(current, combined, outgrown, coveredBy)

  const relink = archive.prepare(
    'UPDATE history_sessions SET continued_in_session_id = ? WHERE session_id = ?'
  )
  const insertSession = archive.prepare(`INSERT INTO history_sessions
    (session_id, project, started_at, continued_in_session_id, has_totals, is_zeroed) VALUES
    (@session_id, @project, @started_at, @continued_in_session_id, @has_totals, @is_zeroed)`)
  const insertModel = archive.prepare(`INSERT INTO history_models
    (session_id, model, ${TOKEN_COLUMNS.join()})
    VALUES (@session_id, @model, ${TOKEN_COLUMNS.map((column) => `@${column}`).join()})`)
  for (const id of backup.keys()) {
    const session = combined.get(id)!
    if (current.has(id)) {
      if (session !== current.get(id)) relink.run(session.continued_in_session_id, id)
      continue
    }
    insertSession.run(session)
    for (const model of backupTotals(id)) insertModel.run(model)
  }
}

// Two archives can each have guessed another order for the same sessions. A circle of sources would
// count nothing for any of them, and a source is never larger than what started from it.
function breakCircles(counters: Map<string, SessionCounter>): void {
  for (const first of [...counters.values()]) {
    const path: SessionCounter[] = []
    let next: SessionCounter | undefined = first
    while (next && !path.includes(next)) {
      path.push(next)
      next = counters.get(counterKey(next.parent_session_id ?? '', next.counter_start))
    }
    if (!next) continue
    const smallest = path
      .slice(path.indexOf(next))
      .reduce((a, b) => (b.total_cost_usd < a.total_cost_usd ? b : a))
    counters.set(
      counterKey(smallest.session_id, smallest.counter_start),
      keepStart(smallest, undefined)
    )
  }
}

// The later of two readings of one counter. What a session started from is known where its source was
// read, and only a reading with a start time can tell that no response came before it.
function combineReadings(mine: SessionCounter, theirs: SessionCounter): SessionCounter {
  const knowsStart = mine.parent_session_id !== null || theirs.parent_session_id === null
  const stamped = [mine, theirs].filter((reading) => reading.counter_start !== '')
  return {
    ...keepStart(laterReading(theirs, mine), knowsStart ? mine : theirs),
    counter_start: stamped[0]?.counter_start ?? '',
    is_partial: Math.min(
      ...(stamped.length > 0 ? stamped : [mine, theirs]).map((reading) => reading.is_partial)
    )
  }
}

// Which of several runs a reading without a start time belongs to can't be known. Taking it for the
// largest adds the least any of them could, so the total stays a floor.
function placeUnstamped(
  readings: Map<string, SessionCounter>,
  counters: Map<string, SessionCounter>
): void {
  const runsOf = new Map<string, SessionCounter[]>()
  for (const counter of counters.values()) {
    if (counter.counter_start === '') continue
    runsOf.set(counter.session_id, [...(runsOf.get(counter.session_id) ?? []), counter])
  }
  for (const [id, runs] of runsOf) {
    const unstamped = readings.get(counterKey(id, ''))
    if (runs.length === 1 || !unstamped) continue
    const largest = runs.reduce((a, b) => (b.total_cost_usd > a.total_cost_usd ? b : a))
    const later = laterReading(unstamped, largest)
    readings.delete(counterKey(id, ''))
    counters.set(counterKey(id, largest.counter_start), {
      ...keepStart(later, largest),
      counter_start: largest.counter_start,
      has_unknown_model_cost: Math.max(
        later.has_unknown_model_cost,
        largest.has_unknown_model_cost
      ),
      is_partial: largest.is_partial
    })
  }
}

function combineCounters(archive: Database.Database, source: Database.Database): void {
  const combined = readCounters(archive)
  const incoming = readCounters(source)
  placeUnstamped(combined, incoming)
  placeUnstamped(incoming, combined)
  for (const theirs of incoming.values()) {
    const mine = earlierReading(combined, theirs)
    const counter = mine ? combineReadings(mine, theirs) : theirs
    combined.delete(counterKey(theirs.session_id, ''))
    combined.set(counterKey(counter.session_id, counter.counter_start), counter)
  }
  breakCircles(combined)
  const write = counterWriter(archive)
  for (const counter of combined.values()) write(counter)
}

// Follows the responses, which keep the key the current archive gave them.
function combineTurnFacts(archive: Database.Database, source: Database.Database): void {
  if (columnsOf(source, 'history_turn_facts').length === 0) return
  const keptKey = archive
    .prepare('SELECT logical_turn_key FROM history_turns WHERE source_uuid = ?')
    .pluck()
  const insert = archive.prepare(`INSERT INTO history_turn_facts
    (logical_turn_key, effort, agent_id, active_skill)
    VALUES (@logical_turn_key, @effort, @agent_id, @active_skill)
    ON CONFLICT DO UPDATE SET effort = COALESCE(effort, excluded.effort),
      agent_id = COALESCE(agent_id, excluded.agent_id),
      active_skill = COALESCE(active_skill, excluded.active_skill)`)
  const rows = source.prepare(`SELECT f.*, t.source_uuid FROM history_turn_facts f
    LEFT JOIN history_turns t ON t.logical_turn_key = f.logical_turn_key`)
  for (const { source_uuid, ...facts } of rows.iterate() as Iterable<Row>)
    insert.run({ ...facts, logical_turn_key: keptKey.get(source_uuid) ?? facts.logical_turn_key })
}

// Megatron writes every moment in one spelling and compares them as text. Clamped to
// now: a clock that was ahead must not make days to come read as observed.
function combineCoverage(archive: Database.Database, source: Database.Database, now: Date): void {
  const limit = coverageEnd(now)
  for (const table of COVERAGE_TABLES) {
    if (columnsOf(source, table).length === 0) continue
    for (const range of source.prepare(`SELECT start_at, end_at FROM ${table}`).all() as {
      start_at: string
      end_at: string
    }[]) {
      const start = new Date(range.start_at).toISOString()
      const end = new Date(range.end_at).toISOString()
      if (start < limit) recordCoverage(archive, table, start, end < limit ? end : limit)
    }
  }
}

// The current archive wins where both hold a record, except for the rules above. Idempotent.
export function combineArchives(
  archive: Database.Database,
  source: Database.Database,
  now: Date
): void {
  archive
    .transaction(() => {
      const mine = unexplainedTotals(archive)
      const theirs = unexplainedTotals(source)
      // Before the turns, whose owners in the current archive reveal forks.
      combineSessions(archive, source)
      combineCounters(archive, source)
      settleSharedStarts(archive)
      const sessions = readSessions(archive)
      // One that no longer ends its lineage includes usage now counted under another session.
      const stillEnds = [...theirs].filter(([id]) => terminalFor(id, sessions)?.session_id === id)
      countLineageTokens(archive, new Map([...stillEnds, ...mine]))
      for (const { table, onConflict } of INDEPENDENT_TABLES)
        copyRows(archive, source, table, onConflict)
      combineTurnFacts(archive, source)
      combineCoverage(archive, source, now)
      rebuildShares(archive)
    })
    .immediate()
}

// Undoing a restore: the archive becomes the safety copy again. A table newer than the copy keeps
// its rows, since the copy says nothing about them, except those describing what it removes.
export function replaceArchive(archive: Database.Database, source: Database.Database): void {
  archive
    .transaction(() => {
      const tables = archive
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .pluck()
        .all() as string[]
      for (const table of tables) {
        if (DERIVED_TABLES.includes(table) || columnsOf(source, table).length === 0) continue
        archive.prepare(`DELETE FROM ${table}`).run()
        copyRows(archive, source, table)
      }
      archive.exec(`
        DELETE FROM history_costs
          WHERE session_id NOT IN (SELECT session_id FROM history_sessions);
        DELETE FROM history_model_costs
          WHERE session_id NOT IN (SELECT session_id FROM history_sessions);
        DELETE FROM history_turn_facts
          WHERE logical_turn_key NOT IN (SELECT logical_turn_key FROM history_turns)`)
      // Counters kept from before the undo agree with the restored totals only once these are recounted.
      countLineageTokens(archive, unexplainedTotals(archive))
      rebuildShares(archive)
    })
    .immediate()
}
