import type Database from 'better-sqlite3'
import {
  counterKey,
  earlierReading,
  inheritFrom,
  keepStart,
  ownUsage,
  readCounters,
  readSessions,
  terminalFor,
  type SessionCounter
} from '../ingest/archived-lineages'
import {
  partialReader,
  readIndexCounters,
  uncountedResponses,
  type IndexCounter
} from '../ingest/cost-history'
import { knownReplies, startPastShared, type ReplySource } from '../ingest/shared-replies'
import { allocateCost, type WeightedTurn } from '../ingest/skill-cost-allocation'
import { hasUsageArchive } from './known-calls'

// Every cost Megatron knows of, each once: what the usage archive kept, plus what the index has
// read since (docs/data-model.md, Read back through an attachment). Archive tables are named
// without their schema: the index has no history_ table, so SQLite finds the attached one.

const COST_EPSILON = 0.000001

export interface KnownLineage {
  id: string
  project: string
  totalCostUsd: number
  timedCostUsd: number // the part placed at a time, over all history
  outputTokens: number
  hasUnknownModelCost: boolean
  isEstimate: boolean
  isPartial: boolean // a floor: some of its cost was never recorded
}

export interface CostShare {
  lineageId: string
  skillName: string | null
  model: string | null
  allocatedAt: string
  costUsd: number
  project?: string // when it isn't the lineage's: a fork counted with a deleted source until archived
}

export interface KnownSession {
  project: string
  startedAt: string
  isContinued: boolean
}

export interface KnownCosts {
  sessions: Map<string, KnownSession>
  lineages: Map<string, KnownLineage>
  lineageOf: Map<string, string> // every session whose cost is known, by the lineage counting it
  recorded: Set<string> // those with a cost of their own, not only that of a session continuing them
  shares: CostShare[] // from `since` on, oldest first
}

interface LineageRow {
  id: string
  project: string
  totalCostUsd: number
  timedCostUsd: number
  outputTokens: number
  unknownModel: number
  estimate: number
  partial: number
}

const toLineage = ({ unknownModel, estimate, partial, ...row }: LineageRow): KnownLineage => ({
  ...row,
  hasUnknownModelCost: unknownModel === 1,
  isEstimate: estimate === 1,
  isPartial: partial === 1
})

function readKnownSessions(db: Database.Database): Map<string, KnownSession> {
  const sessions = new Map<string, KnownSession>()
  if (hasUsageArchive(db)) {
    for (const session of readSessions(db).values())
      sessions.set(session.session_id, {
        project: session.project,
        startedAt: session.started_at,
        isContinued: session.continued_in_session_id !== null
      })
  }
  for (const { id, project, startedAt, next } of db
    .prepare(
      `SELECT session_id AS id, cwd AS project, started_at AS startedAt,
         continued_in_session_id AS next FROM sessions_meta`
    )
    .all() as Array<{ id: string; project: string; startedAt: string; next: string | null }>)
    sessions.set(id, {
      project,
      startedAt,
      isContinued: next !== null || sessions.get(id)?.isContinued === true
    })
  return sessions
}

function addArchivedLineages(db: Database.Database, costs: KnownCosts, since: string): void {
  // A version that doesn't know the cost tables can leave a total behind for a session it removed or
  // linked to another one.
  const sessions = readSessions(db)
  const isCurrent = ({ id }: LineageRow): boolean => terminalFor(id, sessions)?.session_id === id
  const rows = db
    .prepare(
      `SELECT l.session_id AS id, s.project, l.total_cost_usd AS totalCostUsd,
         COALESCE(t.total, 0) AS timedCostUsd,
         COALESCE((SELECT SUM(output_tokens) FROM history_models m
                   WHERE m.session_id = l.session_id), 0) AS outputTokens,
         l.has_unknown_model_cost AS unknownModel, l.is_estimate AS estimate,
         l.is_partial AS partial
       FROM history_lineage_costs l JOIN history_sessions s ON s.session_id = l.session_id
       LEFT JOIN (SELECT session_id, SUM(cost_usd) AS total FROM history_cost_shares
                  GROUP BY session_id) t ON t.session_id = l.session_id`
    )
    .all() as LineageRow[]
  for (const row of rows.filter(isCurrent)) costs.lineages.set(row.id, toLineage(row))
  for (const id of sessions.keys()) {
    const end = terminalFor(id, sessions)
    if (end && costs.lineages.has(end.session_id)) costs.lineageOf.set(id, end.session_id)
  }
  addShares(
    costs,
    db
      .prepare(
        `SELECT session_id AS lineageId, skill_name AS skillName, model,
           allocated_at AS allocatedAt, cost_usd AS costUsd
         FROM history_cost_shares WHERE allocated_at >= ?`
      )
      .all(since) as CostShare[]
  )
}

// A lineage's end counts too: an older archive can hold its total without any counter.
function readRecorded(db: Database.Database, costs: KnownCosts): Set<string> {
  const ids = (sql: string): string[] => db.prepare(sql).pluck().all() as string[]
  return new Set(
    [
      ...costs.lineages.keys(),
      ...ids('SELECT session_id FROM session_cost WHERE is_zeroed = 0'),
      ...(hasUsageArchive(db) ? ids('SELECT session_id FROM history_costs') : [])
    ].filter((id) => costs.lineageOf.has(id))
  )
}

function addShares(costs: KnownCosts, shares: CostShare[]): void {
  for (const share of shares) if (costs.lineages.has(share.lineageId)) costs.shares.push(share)
}

// Index lineages by the session each ends in.
function indexLineages(db: Database.Database): Map<string, string[]> {
  const members = new Map<string, string[]>()
  for (const { id, head } of db
    .prepare(
      `SELECT cl.session_id AS id, cl.head_session_id AS head FROM cost_lineage cl
       JOIN lineage_cost lc ON lc.head_session_id = cl.head_session_id`
    )
    .all() as Array<{ id: string; head: string }>)
    members.set(head, [...(members.get(head) ?? []), id])
  return members
}

function addWholeIndexLineages(
  db: Database.Database,
  costs: KnownCosts,
  lineages: Map<string, string[]>,
  since: string
): void {
  if (lineages.size === 0) return
  const uncounted = uncountedResponses(db)
  for (const row of db
    .prepare(
      `SELECT lc.head_session_id AS id, sm.cwd AS project, lc.total_cost_usd AS totalCostUsd,
         COALESCE(t.total, 0) AS timedCostUsd,
         COALESCE((SELECT SUM(output_tokens) FROM lineage_model_cost m
                   WHERE m.head_session_id = lc.head_session_id), 0) AS outputTokens,
         lc.has_unknown_model_cost AS unknownModel, lc.is_estimate AS estimate, 0 AS partial
       FROM lineage_cost lc JOIN sessions_meta sm ON sm.session_id = lc.head_session_id
       LEFT JOIN (SELECT session_id, SUM(est_cost_usd) AS total FROM timed_skill_cost
                  GROUP BY session_id) t ON t.session_id = lc.head_session_id`
    )
    .all() as LineageRow[]) {
    const members = lineages.get(row.id)
    if (!members) continue
    const isPartial = members.some((id) => uncounted.has(id))
    costs.lineages.set(row.id, { ...toLineage(row), isPartial })
    for (const id of members) costs.lineageOf.set(id, row.id)
  }
  addShares(
    costs,
    (
      db
        .prepare(
          `SELECT session_id AS lineageId, skill_name AS skillName, model,
             allocated_at AS allocatedAt, est_cost_usd AS costUsd
           FROM timed_skill_cost WHERE allocated_at >= ?`
        )
        .all(since) as CostShare[]
    ).filter((share) => lineages.has(share.lineageId))
  )
}

type Relative = SessionCounter & Partial<Pick<IndexCounter, 'continued_in_session_id'>>

// Archived counters by what forks of one session share: its first record and the counter's start.
// A fork can outlive its source in the index, so only the archive may still know the two belong
// together. Like the archive, this leaves out counters with a model Claude Code couldn't price.
class ArchivedStarts {
  private readonly counters = new Map<string, SessionCounter[]>()

  constructor(
    stored: Iterable<SessionCounter>,
    private readonly costs: KnownCosts
  ) {
    for (const counter of stored) {
      if (!costs.lineageOf.has(counter.session_id)) continue
      const key = this.keyOf(counter)
      if (key !== null) this.counters.set(key, [...(this.counters.get(key) ?? []), counter])
    }
  }

  sharedWith(reading: SessionCounter): SessionCounter[] {
    const key = this.keyOf(reading)
    return key === null ? [] : (this.counters.get(key) ?? [])
  }

  private keyOf({
    session_id,
    counter_start,
    has_unknown_model_cost
  }: SessionCounter): string | null {
    if (counter_start === '' || has_unknown_model_cost === 1) return null
    return counterKey(this.costs.sessions.get(session_id)?.startedAt ?? session_id, counter_start)
  }
}

// What a reading adds to the archive, as a counter that starts where the archived ones end. Null
// when it adds nothing, or when the archive could not say which counter it is either.
function unsavedPart(
  reading: IndexCounter,
  stored: Map<string, SessionCounter>,
  relatives: Relative[],
  isLineageEnd: boolean,
  replies: ReplySource
): SessionCounter | null {
  const previous = earlierReading(stored, reading)
  if (previous) {
    if (reading.total_cost_usd - previous.total_cost_usd <= COST_EPSILON) return null
    return inheritFrom(reading, [previous])
  }
  if (reading.counter_start === '') {
    const hasStored = [...stored.values()].some((kept) => kept.session_id === reading.session_id)
    if (hasStored || !isLineageEnd) return null
  }
  const sameStart = relatives.filter((other) => other.counter_start === reading.counter_start)
  // The last one is the parent's current reading; its archived one can be from before the fork.
  const parent = sameStart.findLast((other) => other.session_id === reading.parent_session_id)
  if (parent) return startPastShared(inheritFrom(reading, [parent]), sameStart, replies)
  const isContinuation = sameStart.some(
    (other) => other.continued_in_session_id === reading.session_id
  )
  return {
    ...inheritFrom(reading, sameStart),
    is_estimate: sameStart.length > 0 && !isContinuation ? 1 : 0
  }
}

// Where a session's unsaved cost goes: at the replies it holds that neither the archive nor a part
// placed before has. A reply is filed under one session only, so its copies count here too.
function unsavedTurns(
  db: Database.Database,
  sessionId: string,
  placed: Set<string>
): Map<string, WeightedTurn[]> {
  const turns = (
    db
      .prepare(
        `SELECT tu.logical_turn_key AS key, tu.model, tu.output_tokens, tu.active_skill,
           tu.invoked_at,
           EXISTS (SELECT 1 FROM history_turns a
                   WHERE a.logical_turn_key = tu.logical_turn_key) AS saved
         FROM session_turn st JOIN turn_usage tu ON tu.logical_turn_key = st.logical_turn_key
         WHERE st.session_id = ? ORDER BY tu.invoked_at, tu.logical_turn_key`
      )
      .all(sessionId) as Array<WeightedTurn & { key: string; saved: number }>
  ).filter((turn) => Number.isFinite(Date.parse(turn.invoked_at)))
  const unsaved = turns.filter((turn) => turn.saved === 0 && !placed.has(turn.key))
  for (const { key } of unsaved) placed.add(key)
  const byModel = new Map<string, WeightedTurn[]>()
  for (const turn of unsaved.length > 0 ? unsaved : turns)
    byModel.set(turn.model, [...(byModel.get(turn.model) ?? []), turn])
  return byModel
}

// The project the archive will file an index lineage under: that of the session it ends in, unless
// the archive already ends it in one whose transcript is gone.
function projectOnceArchived(
  head: string,
  costs: KnownCosts,
  isIndexed: (sessionId: string) => boolean
): string {
  const archived = costs.lineages.get(costs.lineageOf.get(head) ?? '')
  return archived && !isIndexed(archived.id) ? archived.project : costs.sessions.get(head)!.project
}

// For an index lineage the archive already counts a session of, adds only what the counters grew by
// since, placed at the replies the archive has not seen. Returns the lineages it holds nothing of.
function addUnsavedGrowth(
  db: Database.Database,
  costs: KnownCosts,
  held: Map<string, string[]>,
  since: string
): Map<string, string[]> {
  const stored = readCounters(db)
  const readings = new Map(readIndexCounters(db).map((counter) => [counter.session_id, counter]))
  const starts = new ArchivedStarts(stored.values(), costs)
  const unknown = new Map<string, string[]>()
  const replies = knownReplies(db, db)
  const placed = new Set<string>()
  const indexed = new Set(db.prepare('SELECT session_id FROM sessions_meta').pluck().all())
  const isIndexed = (id: string): boolean => indexed.has(id)
  let partial: ReturnType<typeof partialReader> | undefined
  for (const [head, members] of held) {
    const counters = members.flatMap((id) => readings.get(id) ?? [])
    const relatives: Relative[] = counters.flatMap((reading) => starts.sharedWith(reading))
    const target = [...members, ...relatives.map((counter) => counter.session_id)]
      .map((id) => costs.lineageOf.get(id))
      .find((id) => id !== undefined)
    if (target === undefined) {
      unknown.set(head, members)
      continue
    }
    const isSaved = (reading: IndexCounter): boolean =>
      earlierReading(stored, reading) !== undefined
    const unsaved = counters
      .filter((reading) => !isSaved(reading))
      .sort((a, b) => a.total_cost_usd - b.total_cost_usd)
    const project = projectOnceArchived(head, costs, isIndexed)
    for (const id of members) {
      const archived = costs.lineages.get(costs.lineageOf.get(id) ?? '')
      if (!archived) costs.lineageOf.set(id, target)
      else if (members.includes(archived.id))
        costs.lineages.set(archived.id, { ...archived, project })
    }
    for (const reading of [...counters.filter(isSaved), ...unsaved]) {
      const previous = earlierReading(stored, reading)
      const part = unsavedPart(reading, stored, relatives, reading.session_id === head, replies)
      // Nothing can start from a reading that isn't counted.
      if (part === null && !previous) continue
      // A later fork is compared with where this one started, not with what it grew by.
      relatives.push({ ...reading, ...(previous ? keepStart(reading, previous) : part) })
      if (part === null) continue
      partial ??= partialReader(db, db, stored)
      const is_partial = partial(reading, previous)
      const lineageId = costs.lineageOf.get(reading.session_id) ?? target
      addPart(costs, { id: lineageId, project }, { ...part, is_partial }, since, () =>
        unsavedTurns(db, reading.session_id, placed)
      )
    }
  }
  return unknown
}

function addPart(
  costs: KnownCosts,
  { id: lineageId, project }: Pick<KnownLineage, 'id' | 'project'>,
  part: SessionCounter,
  since: string,
  turns: () => Map<string, WeightedTurn[]>
): void {
  const { totalCostUsd, models } = ownUsage({ counters: [part] })
  const { timed } = allocateCost(
    totalCostUsd,
    [...models].map(([model, { cost_usd }]) => ({ model, cost_usd })),
    turns()
  )
  const lineage = costs.lineages.get(lineageId)!
  costs.lineages.set(lineageId, {
    ...lineage,
    totalCostUsd: lineage.totalCostUsd + totalCostUsd,
    timedCostUsd: lineage.timedCostUsd + timed.reduce((sum, { amount }) => sum + amount, 0),
    outputTokens:
      lineage.outputTokens + [...models.values()].reduce((sum, own) => sum + own.output_tokens, 0),
    hasUnknownModelCost: lineage.hasUnknownModelCost || part.has_unknown_model_cost === 1,
    isEstimate: lineage.isEstimate || part.is_estimate === 1,
    isPartial: lineage.isPartial || part.is_partial === 1
  })
  for (const { amount, ...share } of timed)
    if (share.allocatedAt >= since)
      costs.shares.push({ ...share, lineageId, project, costUsd: amount })
}

export function readKnownCosts(db: Database.Database, since: string): KnownCosts {
  const costs: KnownCosts = {
    sessions: readKnownSessions(db),
    lineages: new Map(),
    lineageOf: new Map(),
    recorded: new Set(),
    shares: []
  }
  let indexOnly = indexLineages(db)
  if (hasUsageArchive(db)) {
    addArchivedLineages(db, costs, since)
    indexOnly = addUnsavedGrowth(db, costs, indexOnly, since)
  }
  addWholeIndexLineages(db, costs, indexOnly, since)
  costs.recorded = readRecorded(db, costs)
  costs.shares.sort((a, b) =>
    a.allocatedAt < b.allocatedAt ? -1 : a.allocatedAt > b.allocatedAt ? 1 : 0
  )
  return costs
}
