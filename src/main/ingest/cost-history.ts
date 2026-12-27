import type Database from 'better-sqlite3'
import {
  AMOUNT_COLUMNS,
  counterKey,
  counterWriter,
  descendsFrom,
  earlierReading,
  inheritFrom,
  keepStart,
  laterReading,
  NOTHING,
  readCounters,
  type Amounts,
  type SessionCounter
} from './archived-lineages'

// Copies what the index holds about cost and turns into the archive, which keeps it after Claude
// Code deletes the transcripts (docs/data-model.md, usage-history.db).

interface CounterRow {
  session_id: string
  counter_start: string
  total_cost_usd: number
  has_unknown_model_cost: number
  parent_session_id: string | null
  continued_in_session_id: string | null
}

export type IndexCounter = SessionCounter & { continued_in_session_id: string | null }

export function readIndexCounters(index: Database.Database): IndexCounter[] {
  const selectModels = index.prepare(
    `SELECT model, ${AMOUNT_COLUMNS.join()} FROM session_model_cost WHERE session_id = ?`
  )
  return (
    index
      .prepare(
        `SELECT sc.session_id, COALESCE(sc.cost_state_start_time, '') AS counter_start,
           sc.total_cost_usd, sc.has_unknown_model_cost, cl.parent_session_id,
           sm.continued_in_session_id
         FROM session_cost sc JOIN sessions_meta sm ON sm.session_id = sc.session_id
         LEFT JOIN cost_lineage cl ON cl.session_id = sc.session_id
         WHERE sc.is_zeroed = 0`
      )
      .all() as CounterRow[]
  ).map((row) => ({
    ...row,
    inherited_cost_usd: 0,
    is_estimate: 0,
    is_partial: 0,
    models: (selectModels.all(row.session_id) as Array<Amounts & { model: string }>).map(
      ({ model, ...recorded }) => ({ model, recorded, inherited: NOTHING })
    )
  }))
}

// Responses from before a session's counter began that no other session's counter covers: what
// those cost was never recorded (hazard 11). A fork's copies of its source's responses are covered
// by the source.
export function uncountedResponses(index: Database.Database): Map<string, string[]> {
  const heldTurns = `FROM session_turn st JOIN session_cost sc ON sc.session_id = st.session_id
    JOIN turn_usage tu ON tu.logical_turn_key = st.logical_turn_key WHERE sc.is_zeroed = 0`
  const early = index
    .prepare(
      `SELECT st.session_id, st.logical_turn_key ${heldTurns}
       AND tu.invoked_at < sc.cost_state_start_time`
    )
    .all() as Array<{ session_id: string; logical_turn_key: string }>
  const uncounted = new Map<string, string[]>()
  if (early.length === 0) return uncounted
  const covered = new Set(
    index
      .prepare(
        `SELECT DISTINCT st.logical_turn_key ${heldTurns}
         AND tu.invoked_at >= COALESCE(sc.cost_state_start_time, '')`
      )
      .pluck()
      .all() as string[]
  )
  for (const { session_id, logical_turn_key } of early) {
    if (covered.has(logical_turn_key)) continue
    const responses = uncounted.get(session_id) ?? []
    responses.push(logical_turn_key)
    uncounted.set(session_id, responses)
  }
  return uncounted
}

// A counter seen for the first time also covers less than the session when it restarted, unless
// the archive had read every earlier response together with the counter before it.
export function partialReader(
  index: Database.Database,
  archive: Database.Database,
  stored: Map<string, SessionCounter>
): (reading: SessionCounter, previous: SessionCounter | undefined) => number {
  const uncounted = uncountedResponses(index)
  const archivedBefore = archive
    .prepare('SELECT 1 FROM history_turn_facts WHERE logical_turn_key = ?')
    .pluck()
  const hadCounter = new Set([...stored.values()].map((counter) => counter.session_id))
  return ({ session_id, counter_start }, previous) => {
    // Without a start nothing shows which responses came before it.
    if (counter_start === '') return previous?.is_partial ?? 0
    const responses = uncounted.get(session_id) ?? []
    if (responses.length === 0) return 0
    if (previous) return previous.is_partial
    const allRead =
      hadCounter.has(session_id) && responses.every((key) => archivedBefore.get(key) !== undefined)
    return allRead ? 0 : 1
  }
}

// Must run before the Scan's responses are archived: partialReader asks what an earlier one held.
export function archiveCosts(index: Database.Database, archive: Database.Database): void {
  const stored = readCounters(archive)
  const seenBefore = new Set(stored.keys())
  const current = readIndexCounters(index)
  const bySession = new Map(current.map((counter) => [counter.session_id, counter]))
  const isPartial = partialReader(index, archive, stored)
  const write = counterWriter(archive)

  for (const reading of current) {
    const previous = earlierReading(stored, reading)
    const start = reading.counter_start || (previous?.counter_start ?? '')
    const parentOf = (id: string): string | null | undefined =>
      stored.get(counterKey(id, start))?.parent_session_id
    const parent =
      bySession.get(reading.parent_session_id ?? '') ?? continuedCounter(reading, current)
    // A smaller reading than the archived one comes from an older copy of the file.
    const latest = previous ? laterReading(previous, reading) : reading
    const archived = keepStart(latest, previous)
    const read =
      parent && !descendsFrom(parent.session_id, reading.session_id, parentOf)
        ? { ...inheritFrom(latest, [parent]), parent_session_id: parent.session_id, is_estimate: 0 }
        : archived
    // A start once learned stands: the same parent can go on after the fork, and a session already
    // archived then was no better match, whatever its counter suggests now. Only one read for the
    // first time can be nearer, and only if it explains more.
    const knowsStart =
      previous?.parent_session_id != null &&
      (seenBefore.has(counterKey(read.parent_session_id ?? '', start)) ||
        read.inherited_cost_usd <= archived.inherited_cost_usd)
    const counter: SessionCounter = {
      ...(knowsStart ? archived : read),
      counter_start: start,
      is_partial: isPartial(reading, previous)
    }
    write(counter)
    stored.delete(counterKey(reading.session_id, ''))
    stored.set(counterKey(reading.session_id, start), counter)
  }
}

// cost-lineage.ts leaves out sessions with a model Claude Code couldn't price, but one that
// continues another with the same start time still carries its counter.
function continuedCounter(
  counter: SessionCounter,
  current: IndexCounter[]
): SessionCounter | undefined {
  if (counter.counter_start === '') return undefined
  return current
    .filter(
      (source) =>
        source.continued_in_session_id === counter.session_id &&
        source.counter_start === counter.counter_start &&
        source.total_cost_usd <= counter.total_cost_usd
    )
    .sort((a, b) => b.total_cost_usd - a.total_cost_usd)[0]
}

export function archiveTurnFacts(
  archive: Database.Database
): (
  logicalTurnKey: string,
  facts: { effort: string | null; agent_id: string | null; active_skill: string | null }
) => void {
  const upsert = archive.prepare(`INSERT INTO history_turn_facts
    (logical_turn_key, effort, agent_id, active_skill) VALUES (?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET effort = COALESCE(excluded.effort, effort),
      agent_id = excluded.agent_id, active_skill = excluded.active_skill`)
  return (key, { effort, agent_id, active_skill }) => {
    upsert.run(key, effort, agent_id, active_skill)
  }
}
