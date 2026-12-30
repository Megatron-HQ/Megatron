import { createHash } from 'crypto'
import type Database from 'better-sqlite3'
import {
  exceedsCounters,
  ownUsage,
  readLineages,
  readTotals,
  TOKEN_COLUMNS,
  type ArchivedSession,
  type Lineage,
  type TokenColumn,
  type TokenTotals,
  type TotalsBySession
} from './archived-lineages'
import { doubtfulSessions } from './shared-replies'
import { allocateCost } from './skill-cost-allocation'

// The archive's recorded tokens and cost, placed at the time of each response. Calculated from
// everything else the archive holds (docs/data-model.md, usage-history.db).

type RecordedTokens = Record<TokenColumn, number>
interface ArchivedTurn extends RecordedTokens {
  logical_turn_key: string
  session_id: string
  model: string
  invoked_at: string
  active_skill: string | null
}

const UNKEYED_SHARE_TABLES = [
  'history_token_shares',
  'history_undated_tokens',
  'history_cost_shares'
]
// What each lineage's shares were calculated from, so a scan leaves those that still hold alone.
export const SHARE_STATE_TABLE = 'history_share_state'
// Never copied by a restore.
export const DERIVED_TABLES = [...UNKEYED_SHARE_TABLES, 'history_lineage_costs', SHARE_STATE_TABLE]

// Raise it with any change to how shares are calculated, or old ones stay.
const SHARE_VERSION = 1
// No session has an empty id, so this row can hold what describes the share tables as a whole.
const WHOLE_ARCHIVE = ''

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

function turnReader(archive: Database.Database): (lineage: Lineage) => Map<string, ArchivedTurn[]> {
  const select = archive.prepare(
    `SELECT t.*, f.active_skill FROM history_turns t
     LEFT JOIN history_turn_facts f ON f.logical_turn_key = t.logical_turn_key
     WHERE t.session_id IN (SELECT value FROM json_each(?))
     ORDER BY t.invoked_at, t.logical_turn_key`
  )
  return ({ members }) => {
    const byModel = new Map<string, ArchivedTurn[]>()
    for (const turn of select.iterate(JSON.stringify(members)) as Iterable<ArchivedTurn>) {
      const turns = byModel.get(turn.model) ?? []
      turns.push(turn)
      byModel.set(turn.model, turns)
    }
    return byModel
  }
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
  totals: TotalsBySession,
  isDoubtful: (lineage: Lineage) => boolean
): (lineage: Lineage, turnsByModel: Map<string, ArchivedTurn[]>) => void {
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
      isDoubtful(lineage) ? 1 : some('is_estimate'),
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

// Everything a lineage's shares depend on except its responses, which are too many to read each time:
// `changedSessions` tells about those.
function signatureOf(
  { end, members, counters }: Lineage,
  totals: Map<string, TokenTotals> | undefined,
  isDoubtful: boolean
): string {
  const inputs = [
    SHARE_VERSION,
    end.project,
    [...members].sort(),
    counters,
    [...(totals ?? [])].sort(([a], [b]) => (a < b ? -1 : 1)),
    isDoubtful
  ]
  return createHash('sha256').update(JSON.stringify(inputs)).digest('base64')
}

// An older Megatron empties the share tables and fills them again without updating the signatures.
// SQLite then numbers the rows from the start, so the last row no longer has the number noted here.
function lastShareRows(archive: Database.Database): string {
  return ['history_token_shares', 'history_cost_shares']
    .map((table) => archive.prepare(`SELECT MAX(rowid) FROM ${table}`).pluck().get() ?? 0)
    .join()
}

// The indexes find one session's shares to renew. They are made here, while the tables are empty,
// and not when the archive opens: the main process opens it, and would freeze on an old, full one.
function emptyShareTables(archive: Database.Database): void {
  for (const table of DERIVED_TABLES) archive.prepare(`DELETE FROM ${table}`).run()
  for (const table of UNKEYED_SHARE_TABLES)
    archive.exec(`CREATE INDEX IF NOT EXISTS ${table}_session ON ${table}(session_id)`)
}

export interface ShareRebuildOptions {
  // Whose transcript the index holds, which the archive alone can't know.
  isRead?: (sessionId: string) => boolean
  // Sessions whose archived responses changed since the last rebuild. Without it every share is
  // calculated anew.
  changedSessions?: ReadonlySet<string>
  onStep?: () => void
}

// Calculates the shares of every lineage whose inputs changed. The archive only grows, so doing it
// for all of them made each scan slower for as long as Megatron was used (#167). Responses are read
// one lineage at a time: all of them at once don't fit the worker's memory.
export function rebuildShares(
  archive: Database.Database,
  { isRead = () => false, changedSessions, onStep = () => undefined }: ShareRebuildOptions = {}
): void {
  const signatures = new Map(
    archive.prepare(`SELECT session_id, signature FROM ${SHARE_STATE_TABLE}`).raw().all() as Array<
      [string, string]
    >
  )
  const isKnown =
    changedSessions !== undefined && signatures.get(WHOLE_ARCHIVE) === lastShareRows(archive)
  if (!isKnown) {
    signatures.clear()
    emptyShareTables(archive)
  }
  signatures.delete(WHOLE_ARCHIVE)

  const removals = DERIVED_TABLES.map((table) =>
    archive.prepare(`DELETE FROM ${table} WHERE session_id = ?`)
  )
  const removeShares = (sessionId: string): void => {
    for (const removal of removals) removal.run(sessionId)
  }
  const saveSignature = archive.prepare(
    `INSERT OR REPLACE INTO ${SHARE_STATE_TABLE} (session_id, signature) VALUES (?, ?)`
  )
  const totals = readTotals(archive)
  const doubtful = doubtfulSessions(archive, isRead)
  const isDoubtful = ({ counters }: Lineage): boolean =>
    counters.some((counter) => doubtful.has(counter.session_id))
  const readTurns = turnReader(archive)
  const addTokens = shareTokens(archive)
  const addCosts = shareCosts(archive, totals, isDoubtful)
  for (const lineage of readLineages(archive)) {
    onStep()
    const id = lineage.end.session_id
    const signature = signatureOf(lineage, totals.get(id), isDoubtful(lineage))
    const previous = signatures.get(id)
    signatures.delete(id)
    if (previous === signature && !lineage.members.some((member) => changedSessions?.has(member)))
      continue
    if (previous !== undefined) removeShares(id)
    const turnsByModel = readTurns(lineage)
    addTokens(lineage.end, turnsByModel)
    addCosts(lineage, turnsByModel)
    saveSignature.run(id, signature)
  }
  // Sessions that no longer end a lineage: another one continues them now.
  for (const id of signatures.keys()) removeShares(id)
  saveSignature.run(WHOLE_ARCHIVE, lastShareRows(archive))
}
