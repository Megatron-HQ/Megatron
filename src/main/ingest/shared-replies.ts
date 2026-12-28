import type Database from 'better-sqlite3'
import {
  counterWriter,
  readCounters,
  readSessions,
  sharedStartGroups,
  TOKEN_COLUMNS,
  type CounterModel,
  type SessionCounter,
  type TokenTotals
} from './archived-lineages'

// The counter a fork started from can't always be named: once its source went on, restarted or was
// deleted, only an older relative still fits, and both counters then include the replies between
// that relative and the fork. A fork's transcript starts with a copy of its source's replies, so the
// replies two sessions both hold show how much of their counters is the same usage
// (docs/usage-analytics.md, hazard 3).

export interface Reply extends TokenTotals {
  logical_turn_key: string
  model: string
  invoked_at: string
}

export interface ReplySource {
  repliesOf: (sessionId: string) => Reply[] // oldest first; empty once its transcript is gone
  holds: (sessionId: string, logicalTurnKey: string) => boolean
}

// What the replies `holder` copied along with `other` used, by model. Once the transcript of `other`
// is gone, the archive may have filed some of its replies under a relative. A fork copies its source's
// replies before it adds its own, so those from before the last one known to be shared are shared too.
function sharedUsage(
  holder: SessionCounter,
  other: SessionCounter,
  source: ReplySource
): Map<string, TokenTotals> {
  const replies = source
    .repliesOf(holder.session_id)
    .filter((reply) => reply.invoked_at >= holder.counter_start)
  const isHeld = (reply: Reply): boolean => source.holds(other.session_id, reply.logical_turn_key)
  const isGone = source.repliesOf(other.session_id).length === 0
  const lastShared = isGone ? replies.findLast(isHeld)?.invoked_at : undefined
  const used = new Map<string, TokenTotals>()
  for (const reply of replies) {
    if (!isHeld(reply) && !(lastShared !== undefined && reply.invoked_at < lastShared)) continue
    const total = used.get(reply.model)
    used.set(
      reply.model,
      Object.fromEntries(
        TOKEN_COLUMNS.map((column) => [column, (total?.[column] ?? 0) + reply[column]])
      ) as TokenTotals
    )
  }
  return used
}

function startAt(model: CounterModel, shared: TokenTotals, output: number): CounterModel {
  const { recorded, inherited } = model
  const part =
    (output - inherited.output_tokens) / (recorded.output_tokens - inherited.output_tokens)
  const start = { ...inherited }
  start.cost_usd += Math.max(0, recorded.cost_usd - inherited.cost_usd) * part
  for (const column of TOKEN_COLUMNS)
    start[column] = Math.min(recorded[column], Math.max(inherited[column], shared[column]))
  start.output_tokens = output
  return { ...model, inherited: start }
}

// The counter with a start past every reply that one of `others` already counts. Its cost is split
// by output tokens, like all cost placed at replies, so a start moved here is an estimate.
export function startPastShared(
  counter: SessionCounter,
  others: SessionCounter[],
  source: ReplySource
): SessionCounter {
  let settled = counter
  for (const other of others) {
    if (other.session_id === counter.session_id || other.counter_start !== counter.counter_start)
      continue
    for (const [holder, copy] of [
      [counter, other],
      [other, counter]
    ])
      for (const [name, shared] of sharedUsage(holder, copy, source)) {
        const mine = settled.models.find(({ model }) => model === name)
        const theirs = other.models.find(({ model }) => model === name)
        if (!mine || !theirs) continue
        const output = Math.min(
          shared.output_tokens,
          mine.recorded.output_tokens,
          theirs.recorded.output_tokens
        )
        if (output <= Math.max(mine.inherited.output_tokens, theirs.inherited.output_tokens))
          continue
        const moved = startAt(mine, shared, output)
        settled = {
          ...settled,
          is_estimate: 1,
          inherited_cost_usd:
            settled.inherited_cost_usd + moved.inherited.cost_usd - mine.inherited.cost_usd,
          models: settled.models.map((model) => (model === mine ? moved : model))
        }
      }
  }
  return settled
}

// Of two counters that include the same replies, the one that starts later gives them up: the other
// still counts everything before.
export function byStart(a: SessionCounter, b: SessionCounter): number {
  return (
    Number(a.parent_session_id !== null) - Number(b.parent_session_id !== null) ||
    a.inherited_cost_usd - b.inherited_cost_usd ||
    (a.session_id < b.session_id ? -1 : 1)
  )
}

// The index holds every reply of a transcript it read, copies included. The archive files each
// reply under one session, which is all that is left of a deleted transcript.
export function knownReplies(
  index: Database.Database,
  archive: Database.Database | null
): ReplySource {
  const selectHeld = index.prepare(
    `SELECT tu.logical_turn_key, tu.model, tu.invoked_at,
       ${TOKEN_COLUMNS.map((column) => `tu.${column}`).join()}
     FROM session_turn st JOIN turn_usage tu ON tu.logical_turn_key = st.logical_turn_key
     WHERE st.session_id = ? ORDER BY tu.invoked_at, tu.logical_turn_key`
  )
  const selectFiled = archive
    ?.prepare('SELECT logical_turn_key FROM history_turns WHERE session_id = ?')
    .pluck()
  const replies = new Map<string, Reply[]>()
  const keys = new Map<string, Set<string>>()
  const repliesOf = (id: string): Reply[] => {
    const known = replies.get(id) ?? (selectHeld.all(id) as Reply[])
    replies.set(id, known)
    return known
  }
  const holds = (id: string, key: string): boolean => {
    const known =
      keys.get(id) ??
      new Set([
        ...repliesOf(id).map((reply) => reply.logical_turn_key),
        ...((selectFiled?.all(id) ?? []) as string[])
      ])
    keys.set(id, known)
    return known.has(key)
  }
  return { repliesOf, holds }
}

// Whether a counter whose transcript is gone may include replies another fork counts too: it claims
// more output than the replies filed under it, by at least one reply from before they began. Versions
// up to v0.7.1 saved such counters as exact, and a backup can bring one back.
function sharesUnseen(
  archive: Database.Database
): (counter: SessionCounter, group: SessionCounter[]) => boolean {
  const select = archive.prepare(
    `SELECT model, invoked_at, output_tokens FROM history_turns
     WHERE session_id = ? AND invoked_at >= ? AND output_tokens > 0`
  )
  type Filed = Pick<Reply, 'model' | 'invoked_at' | 'output_tokens'>
  const filedUnder = ({ session_id, counter_start }: SessionCounter): Filed[] =>
    select.all(session_id, counter_start) as Filed[]
  return (counter, group) => {
    const hasSibling = group.some(
      (other) =>
        other.session_id !== counter.session_id &&
        other.parent_session_id === counter.parent_session_id
    )
    if (!hasSibling) return false
    const mine = filedUnder(counter)
    const began = mine.reduce<string | null>(
      (first, { invoked_at }) => (first === null || invoked_at < first ? invoked_at : first),
      null
    )
    const earlier = group
      .filter((other) => other.session_id !== counter.session_id)
      .flatMap(filedUnder)
      .filter((reply) => began === null || reply.invoked_at < began)
    return counter.models.some(({ model, recorded, inherited }) => {
      const claimed = recorded.output_tokens - inherited.output_tokens
      const unexplained = mine
        .filter((reply) => reply.model === model)
        .reduce((left, reply) => left - reply.output_tokens, claimed)
      return earlier.some((reply) => reply.model === model && reply.output_tokens <= unexplained)
    })
  }
}

// Sessions whose counter may include what another fork counts, by session id. Calculated with the
// lineage totals and never stored with the counter, so it goes once the transcript is read again.
export function doubtfulSessions(
  archive: Database.Database,
  isRead: (sessionId: string) => boolean
): Set<string> {
  const shares = sharesUnseen(archive)
  return new Set(
    sharedStartGroups([...readCounters(archive).values()], readSessions(archive)).flatMap((group) =>
      group
        .filter(
          (counter) =>
            counter.parent_session_id !== null &&
            !isRead(counter.session_id) &&
            shares(counter, group)
        )
        .map((counter) => counter.session_id)
    )
  )
}

// Must run after settleSharedStarts, which decides what counters without a known source start from.
export function settleSharedReplies(index: Database.Database, archive: Database.Database): void {
  const write = counterWriter(archive)
  const source = knownReplies(index, archive)
  for (const group of sharedStartGroups(
    [...readCounters(archive).values()],
    readSessions(archive)
  )) {
    const settled: SessionCounter[] = []
    for (const counter of [...group].sort(byStart)) {
      const next =
        counter.parent_session_id === null ? counter : startPastShared(counter, settled, source)
      if (next !== counter) write(next)
      settled.push(next)
    }
  }
}
