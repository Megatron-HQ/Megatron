import type Database from 'better-sqlite3'

// What the usage archive knows about sessions that belong together. Each session keeps its own
// counter and what that counter started from (history_costs), so what a session used itself is the
// difference, and a lineage's total is a sum that no deleted or resumed member can change.

export const TOKEN_COLUMNS = [
  'input_tokens',
  'output_tokens',
  'cache_read_tokens',
  'cache_creation_tokens'
] as const
export type TokenColumn = (typeof TOKEN_COLUMNS)[number]
export const AMOUNT_COLUMNS = ['cost_usd', ...TOKEN_COLUMNS] as const
export type Amounts = Record<(typeof AMOUNT_COLUMNS)[number], number>

export interface ArchivedSession {
  session_id: string
  project: string
  started_at: string
  continued_in_session_id: string | null
  has_totals: number
  is_zeroed: number
}

export interface CounterModel {
  model: string
  recorded: Amounts
  inherited: Amounts
}

// One run of a session's cost-state counter. A restart begins another (docs/usage-analytics.md,
// hazard 11).
export interface SessionCounter {
  session_id: string
  counter_start: string // '' when Claude Code recorded none
  total_cost_usd: number
  inherited_cost_usd: number
  parent_session_id: string | null
  has_unknown_model_cost: number
  is_estimate: number
  is_partial: number
  models: CounterModel[]
}

export type TokenTotals = Record<TokenColumn, number>
export type TotalsBySession = Map<string, Map<string, TokenTotals>>

export interface Lineage {
  end: ArchivedSession
  members: string[]
  counters: SessionCounter[]
}

export function readSessions(archive: Database.Database): Map<string, ArchivedSession> {
  return new Map(
    (archive.prepare('SELECT * FROM history_sessions').all() as ArchivedSession[]).map(
      (session) => [session.session_id, session]
    )
  )
}

export function terminalFor(
  id: string,
  sessions: Map<string, ArchivedSession>
): ArchivedSession | null {
  const visited = new Set<string>()
  let session = sessions.get(id)
  while (session?.continued_in_session_id) {
    if (visited.has(session.session_id)) return null
    visited.add(session.session_id)
    session = sessions.get(session.continued_in_session_id)
  }
  return session && session.has_totals === 1 && session.is_zeroed === 0 ? session : null
}

export function readTotals(archive: Database.Database): TotalsBySession {
  const totals: TotalsBySession = new Map()
  for (const { session_id, model, ...tokens } of archive
    .prepare('SELECT * FROM history_models')
    .all() as Array<TokenTotals & { session_id: string; model: string }>) {
    const models = totals.get(session_id) ?? new Map<string, TokenTotals>()
    models.set(model, tokens)
    totals.set(session_id, models)
  }
  return totals
}

export const counterKey = (sessionId: string, start: string): string => `${sessionId}\u0000${start}`

type ModelCostRow = Amounts & { [Column in keyof Amounts as `inherited_${Column}`]: number } & {
  session_id: string
  counter_start: string
  model: string
}

// Empty for a backup written before Megatron kept counters. pragma_table_list also sees an attached
// archive, which sqlite_master does not.
export function readCounters(archive: Database.Database): Map<string, SessionCounter> {
  const counters = new Map<string, SessionCounter>()
  const tables = archive
    .prepare(
      "SELECT COUNT(*) FROM pragma_table_list WHERE name IN ('history_costs', 'history_model_costs')"
    )
    .pluck()
    .get()
  if (tables !== 2) return counters
  for (const row of archive.prepare('SELECT * FROM history_costs').all() as SessionCounter[])
    counters.set(counterKey(row.session_id, row.counter_start), { ...row, models: [] })
  // Written out: every scan reads all of them several times, and building each from its column names
  // took most of that time.
  for (const row of archive.prepare('SELECT * FROM history_model_costs').all() as ModelCostRow[])
    counters.get(counterKey(row.session_id, row.counter_start))?.models.push({
      model: row.model,
      recorded: {
        cost_usd: row.cost_usd,
        input_tokens: row.input_tokens,
        output_tokens: row.output_tokens,
        cache_read_tokens: row.cache_read_tokens,
        cache_creation_tokens: row.cache_creation_tokens
      },
      inherited: {
        cost_usd: row.inherited_cost_usd,
        input_tokens: row.inherited_input_tokens,
        output_tokens: row.inherited_output_tokens,
        cache_read_tokens: row.inherited_cache_read_tokens,
        cache_creation_tokens: row.inherited_cache_creation_tokens
      }
    })
  return counters
}

// Replaces a counter with its models. A counter without a start time is the same one Claude Code
// later gave a start time, so a session never keeps both.
export function counterWriter(archive: Database.Database): (counter: SessionCounter) => void {
  const hasStart = archive.prepare(
    "SELECT 1 FROM history_costs WHERE session_id = ? AND counter_start <> ''"
  )
  const remove = ['history_costs', 'history_model_costs'].map((table) =>
    archive.prepare(`DELETE FROM ${table} WHERE session_id = ? AND counter_start IN ('', ?)`)
  )
  const insert = archive.prepare(`INSERT INTO history_costs
    (session_id, counter_start, total_cost_usd, inherited_cost_usd, parent_session_id,
     has_unknown_model_cost, is_estimate, is_partial)
    VALUES (@session_id, @counter_start, @total_cost_usd, @inherited_cost_usd, @parent_session_id,
     @has_unknown_model_cost, @is_estimate, @is_partial)`)
  const inherited = AMOUNT_COLUMNS.map((column) => `inherited_${column}`)
  const insertModel = archive.prepare(`INSERT INTO history_model_costs
    (session_id, counter_start, model, ${AMOUNT_COLUMNS.join()}, ${inherited.join()})
    VALUES (?, ?, ?, ${[...AMOUNT_COLUMNS, ...inherited].map(() => '?').join()})`)
  return ({ models, ...counter }) => {
    if (counter.counter_start === '' && hasStart.get(counter.session_id) !== undefined) return
    for (const statement of remove) statement.run(counter.session_id, counter.counter_start)
    insert.run(counter)
    for (const { model, recorded, inherited: start } of models)
      insertModel.run(
        counter.session_id,
        counter.counter_start,
        model,
        ...AMOUNT_COLUMNS.map((column) => recorded[column]),
        ...AMOUNT_COLUMNS.map((column) => start[column])
      )
  }
}

export const NOTHING: Amounts = Object.freeze({
  cost_usd: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_read_tokens: 0,
  cache_creation_tokens: 0
})

const combine = (a: Amounts, b: Amounts, pick: (a: number, b: number) => number): Amounts =>
  Object.fromEntries(
    AMOUNT_COLUMNS.map((column) => [column, pick(a[column], b[column])])
  ) as Amounts

const modelCost = (counter: SessionCounter): number =>
  counter.models.reduce((sum, { recorded }) => sum + recorded.cost_usd, 0)

// The counter as one that started from `sources`: the most any of them had recorded, and never
// more than the counter itself holds.
export function inheritFrom(counter: SessionCounter, sources: SessionCounter[]): SessionCounter {
  const models = counter.models.map(({ model, recorded }) => {
    const most = sources
      .map((source) => source.models.find((candidate) => candidate.model === model)?.recorded)
      .reduce<Amounts>((a, b) => combine(a, b ?? NOTHING, Math.max), NOTHING)
    return { model, recorded, inherited: combine(recorded, most, Math.min) }
  })
  // Cost Claude Code gave no model for can be shared too.
  const unattributed = Math.min(
    Math.max(0, counter.total_cost_usd - modelCost(counter)),
    Math.max(0, ...sources.map((source) => source.total_cost_usd - modelCost(source)))
  )
  return {
    ...counter,
    models,
    inherited_cost_usd: models.reduce(
      (sum, { inherited }) => sum + inherited.cost_usd,
      unattributed
    )
  }
}

// The counter with another reading's start, which later growth of either session doesn't move.
export function keepStart(
  counter: SessionCounter,
  previous: SessionCounter | undefined
): SessionCounter {
  const startOf = new Map(previous?.models.map(({ model, inherited }) => [model, inherited]))
  return {
    ...counter,
    parent_session_id: previous?.parent_session_id ?? null,
    is_estimate: previous?.is_estimate ?? 0,
    inherited_cost_usd: previous?.inherited_cost_usd ?? 0,
    models: counter.models.map((model) => ({
      ...model,
      inherited: startOf.get(model.model) ?? NOTHING
    }))
  }
}

// The archived reading of the same counter. One of the two may come from before Claude Code gave the
// counter a start time; when a session has several starts, nothing says which of them it was.
export function earlierReading(
  counters: Map<string, SessionCounter>,
  { session_id, counter_start }: Pick<SessionCounter, 'session_id' | 'counter_start'>
): SessionCounter | undefined {
  const exact = counters.get(counterKey(session_id, counter_start))
  if (exact || counter_start !== '') return exact ?? counters.get(counterKey(session_id, ''))
  const candidates = [...counters.values()].filter((counter) => counter.session_id === session_id)
  return candidates.length === 1 ? candidates[0] : undefined
}

// A counter only grows, so of two readings of one the larger is the later. Tokens decide between
// equal costs: a model Claude Code can't price adds tokens and no dollars. A count the later one
// no longer records keeps its earlier value. A model only the earlier one holds is left out: it
// can be the same model under a name Megatron has since normalized, which would count it twice.
export function laterReading(a: SessionCounter, b: SessionCounter): SessionCounter {
  const tokens = ({ models }: SessionCounter): number =>
    models.reduce(
      (sum, { recorded }) => TOKEN_COLUMNS.reduce((all, column) => all + recorded[column], sum),
      0
    )
  const aIsLater = (a.total_cost_usd - b.total_cost_usd || tokens(a) - tokens(b)) > 0
  const [later, earlier] = aIsLater ? [a, b] : [b, a]
  const before = new Map(earlier.models.map(({ model, recorded }) => [model, recorded]))
  return {
    ...later,
    models: later.models.map((model) => ({
      ...model,
      recorded: combine(model.recorded, before.get(model.model) ?? NOTHING, Math.max)
    }))
  }
}

// Whether `id` is `ancestor` or started from it, however many forks ago.
export function descendsFrom(
  id: string,
  ancestor: string,
  parentOf: (id: string) => string | null | undefined
): boolean {
  const visited = new Set<string>()
  let current: string | null | undefined = id
  while (current && !visited.has(current)) {
    if (current === ancestor) return true
    visited.add(current)
    current = parentOf(current)
  }
  return false
}

// Sessions whose counters started from a common one, as cost-lineage.ts groups them: the same
// start time and first record, or one continuing the other. Those with a model Claude Code couldn't
// price stand alone there, and here.
export function sharedStartGroups(
  counters: SessionCounter[],
  sessions: Map<string, ArchivedSession>
): SessionCounter[][] {
  const groups = new Map<string, SessionCounter[]>()
  const groupOf = new Map<string, string>()
  for (const counter of counters) {
    const session = sessions.get(counter.session_id)
    if (!session || counter.counter_start === '' || counter.has_unknown_model_cost === 1) continue
    const key = counterKey(session.started_at, counter.counter_start)
    groups.set(key, [...(groups.get(key) ?? []), counter])
    groupOf.set(counterKey(counter.session_id, counter.counter_start), key)
  }
  for (const counter of counters) {
    const next = sessions.get(counter.session_id)?.continued_in_session_id
    const from = groupOf.get(counterKey(counter.session_id, counter.counter_start))
    const to = next && groupOf.get(counterKey(next, counter.counter_start))
    if (!from || !to || from === to) continue
    const moved = groups.get(from)!
    groups.set(to, [...groups.get(to)!, ...moved])
    groups.delete(from)
    for (const member of moved) groupOf.set(counterKey(member.session_id, member.counter_start), to)
  }
  return [...groups.values()]
}

// Counters of one group that all seem to start from nothing really started from a session nobody
// recorded in time. How much they share is unknown, so the largest counts whole and the others only
// add what it can't hold: a low estimate, where adding them all would count the start repeatedly.
// All of them carry the mark, because a restart can part the largest from the rest.
export function settleSharedStarts(archive: Database.Database): void {
  const write = counterWriter(archive)
  const groups = sharedStartGroups([...readCounters(archive).values()], readSessions(archive))
  for (const group of groups) {
    const roots = group
      .filter((member) => member.parent_session_id === null)
      .sort((a, b) => b.total_cost_usd - a.total_cost_usd || (a.session_id < b.session_id ? -1 : 1))
    const is_estimate = roots.length > 1 ? 1 : 0
    if (is_estimate === 0 && roots.every((root) => root.is_estimate === 0)) continue
    // The largest too: it may have been a smaller one, with a start to forget, before it grew.
    roots.forEach((root, position) =>
      write({ ...inheritFrom(root, roots.slice(0, position)), is_estimate })
    )
  }
}

const counterOrder = ({ session_id, counter_start }: SessionCounter): string =>
  counterKey(session_id, counter_start)

// Every lineage with something to count, by the session it ends in. A counter without a start time
// can't be compared with others, so only the one its lineage ends in counts.
export function readLineages(archive: Database.Database): Lineage[] {
  const sessions = readSessions(archive)
  const lineages = new Map<string, Lineage>()
  const lineageOf = new Map<string, Lineage>()
  for (const id of sessions.keys()) {
    const end = terminalFor(id, sessions)
    if (end === null) continue
    const lineage = lineages.get(end.session_id) ?? { end, members: [], counters: [] }
    lineage.members.push(id)
    lineages.set(end.session_id, lineage)
    lineageOf.set(id, lineage)
  }
  for (const counter of readCounters(archive).values()) {
    const lineage = lineageOf.get(counter.session_id)
    if (!lineage) continue
    if (counter.counter_start !== '' || lineage.end.session_id === counter.session_id)
      lineage.counters.push(counter)
  }
  // A scan rewrites counters in any order, and a sum of fractions depends on it.
  for (const { counters } of lineages.values())
    counters.sort((a, b) => (counterOrder(a) < counterOrder(b) ? -1 : 1))
  return [...lineages.values()]
}

// What the lineage's sessions used themselves, by model.
export function ownUsage({ counters }: Pick<Lineage, 'counters'>): {
  totalCostUsd: number
  models: Map<string, Amounts>
} {
  const models = new Map<string, Amounts>()
  let totalCostUsd = 0
  for (const counter of counters) {
    totalCostUsd += Math.max(0, counter.total_cost_usd - counter.inherited_cost_usd)
    for (const { model, recorded, inherited } of counter.models) {
      const own = combine(recorded, inherited, (all, start) => Math.max(0, all - start))
      models.set(
        model,
        combine(models.get(model) ?? NOTHING, own, (a, b) => a + b)
      )
    }
  }
  return { totalCostUsd, models }
}

// Whether the archive holds more tokens for a lineage than its counters explain: a session of it was
// archived by a version that kept no counters, and is only in that total.
export function exceedsCounters(
  total: Map<string, TokenTotals> | undefined,
  own: Map<string, Amounts>
): boolean {
  return [...(total ?? [])].some(([model, tokens]) =>
    TOKEN_COLUMNS.some((column) => tokens[column] > (own.get(model)?.[column] ?? 0))
  )
}

// Read before anything changes the archive, because a later Scan or restore must not lower these.
export function unexplainedTotals(archive: Database.Database): TotalsBySession {
  const totals = readTotals(archive)
  const unexplained: TotalsBySession = new Map()
  for (const lineage of readLineages(archive)) {
    const id = lineage.end.session_id
    const total = totals.get(id)
    if (total && exceedsCounters(total, ownUsage(lineage).models)) unexplained.set(id, total)
  }
  return unexplained
}

const larger = (a: TokenTotals, b: TokenTotals): TokenTotals =>
  Object.fromEntries(
    TOKEN_COLUMNS.map((column) => [column, Math.max(a[column], b[column])])
  ) as TokenTotals

// A counter that restarted at $0 reads as unusable, but what was read before it still counts.
function markRecordedUsable(archive: Database.Database): void {
  archive.exec(`UPDATE history_sessions SET has_totals = 1, is_zeroed = 0
    WHERE session_id IN (SELECT session_id FROM history_costs)`)
}

const sameTotals = (a: Map<string, TokenTotals>, b: Map<string, TokenTotals>): boolean =>
  a.size === b.size &&
  [...a].every(([model, tokens]) => {
    const other = b.get(model)
    return other !== undefined && TOKEN_COLUMNS.every((column) => tokens[column] === other[column])
  })

// Gives the session each lineage ends in the lineage's token totals, never lowering what
// `unexplained` says was already counted.
export function countLineageTokens(archive: Database.Database, unexplained: TotalsBySession): void {
  markRecordedUsable(archive)
  const markUsable = archive.prepare(
    'UPDATE history_sessions SET has_totals = 1, is_zeroed = 0 WHERE session_id = ?'
  )
  for (const id of unexplained.keys()) markUsable.run(id)

  const archived = readTotals(archive)
  const remove = archive.prepare('DELETE FROM history_models WHERE session_id = ?')
  const insert = archive.prepare(`INSERT INTO history_models
    (session_id, model, ${TOKEN_COLUMNS.join()}) VALUES (?, ?, ${TOKEN_COLUMNS.map(() => '?').join()})`)
  for (const lineage of readLineages(archive)) {
    const earlier = lineage.members.flatMap((id) => [...(unexplained.get(id) ?? [])])
    // Without counters the archived total is all there is, unless this Scan just dropped it.
    const end = lineage.end.session_id
    const known = archived.get(end)
    if (lineage.counters.length === 0 && (known || earlier.length === 0)) continue
    const totals = new Map<string, TokenTotals>(ownUsage(lineage).models)
    for (const [model, tokens] of earlier)
      totals.set(model, larger(totals.get(model) ?? NOTHING, tokens))
    // Most lineages are long finished, and rewriting them all grew each scan with the archive.
    if (known && sameTotals(known, totals)) continue
    remove.run(end)
    for (const [model, tokens] of totals)
      insert.run(end, model, ...TOKEN_COLUMNS.map((column) => tokens[column]))
  }
}
