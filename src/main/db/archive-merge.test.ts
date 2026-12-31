import type Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { combineArchives, replaceArchive } from './archive-merge'
import { openUsageArchive } from './usage-archive'

const NOW = new Date('2026-12-24T12:00:00.000Z')
const NOVEMBER = '2026-11-01T10:00:00.000Z'
const DECEMBER = '2026-12-01T10:00:00.000Z'

let current: Database.Database
let backup: Database.Database

beforeEach(() => {
  current = openUsageArchive(':memory:')
  backup = openUsageArchive(':memory:')
})
afterEach(() => {
  current.close()
  backup.close()
})

function session(
  archive: Database.Database,
  id: string,
  {
    next = null,
    output,
    zeroed = false
  }: { next?: string | null; output?: number; zeroed?: boolean } = {}
): void {
  archive
    .prepare('INSERT INTO history_sessions VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, '/repo', NOVEMBER, next, output === undefined ? 0 : 1, zeroed ? 1 : 0)
  if (output !== undefined)
    archive.prepare('INSERT INTO history_models VALUES (?, ?, 0, ?, 0, 0)').run(id, 'opus', output)
}
function turn(
  archive: Database.Database,
  key: string,
  owner: string,
  output = 1,
  uuid = `uuid-${key}`
): void {
  archive
    .prepare('INSERT INTO history_turns VALUES (?, ?, ?, ?, ?, 0, ?, 0, 0)')
    .run(key, uuid, owner, 'opus', NOVEMBER, output)
}
function prompt(archive: Database.Database, copies: number, typedAt = NOVEMBER): void {
  archive
    .prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, ?)')
    .run('s', '/repo', typedAt, copies)
}
function mcpCall(archive: Database.Database, isError: number | null, chars: number | null): void {
  archive
    .prepare(
      `INSERT INTO history_mcp_calls (tool_use_id, session_id, project, qualified_name, invoked_at,
         is_error, result_chars) VALUES ('call', 's', '/repo', 'mcp__a__b', ?, ?, ?)`
    )
    .run(NOVEMBER, isError, chars)
}
function agentRun(archive: Database.Database, id: string, builtIn: number | null): void {
  archive
    .prepare(
      `INSERT INTO history_subagent_runs (agent_id, session_id, project, agent_name, is_built_in,
         started_at) VALUES (?, 's', '/repo', 'reviewer', ?, ?)`
    )
    .run(id, builtIn, NOVEMBER)
}
function skillUse(archive: Database.Database, name: string, path: string | null): void {
  archive
    .prepare(
      `INSERT INTO history_skill_invocations (source_uuid, session_id, project, skill_name,
         invoked_at, trigger_type, skill_path) VALUES ('use', 's', '/repo', ?, ?, 'user', ?)`
    )
    .run(name, NOVEMBER, path)
}
function covered(archive: Database.Database, table: string, start: string, end: string): void {
  archive.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run(start, end)
}
interface Counter {
  usd: number
  start?: string
  parent?: string | null
  from?: number // what it inherited; output tokens are 100 for each dollar
  estimate?: boolean
}
function counter(
  archive: Database.Database,
  id: string,
  { usd, start = NOVEMBER, parent = null, from = 0, estimate = false }: Counter
): void {
  archive
    .prepare('INSERT INTO history_costs VALUES (?, ?, ?, ?, ?, 0, ?, 0)')
    .run(id, start, usd, from, parent, estimate ? 1 : 0)
  archive
    .prepare('INSERT INTO history_model_costs VALUES (?, ?, ?, ?, 0, ?, 0, 0, ?, 0, ?, 0, 0)')
    .run(id, start, 'opus', usd, usd * 100, from, from * 100)
}
const countedCost = (archive: Database.Database): unknown =>
  archive.prepare('SELECT SUM(total_cost_usd) FROM history_lineage_costs').pluck().get()
const rows = (archive: Database.Database, sql: string): unknown[] => archive.prepare(sql).all()
const countedOutput = (archive: Database.Database): unknown =>
  archive
    .prepare(
      `SELECT (SELECT COALESCE(SUM(output_tokens), 0) FROM history_token_shares) +
              (SELECT COALESCE(SUM(output_tokens), 0) FROM history_undated_tokens)`
    )
    .pluck()
    .get()

describe('combining a backup with the current archive', () => {
  it('adds what only the backup holds and keeps what only the current archive holds', () => {
    prompt(backup, 1, NOVEMBER)
    prompt(current, 1, DECEMBER)
    session(backup, 'old', { output: 100 })
    session(current, 'new', { output: 20 })
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT typed_at FROM history_prompts ORDER BY typed_at')).toEqual([
      { typed_at: NOVEMBER },
      { typed_at: DECEMBER }
    ])
    expect(countedOutput(current)).toBe(120)
  })

  it('changes nothing when the same backup is combined again', () => {
    prompt(backup, 2)
    session(backup, 's', { output: 100 })
    turn(backup, 't', 's')
    mcpCall(backup, 0, 5)
    skillUse(backup, 'review', '/skills/review')
    covered(backup, 'history_coverage', NOVEMBER, DECEMBER)
    combineArchives(current, backup, NOW)
    const once = current.serialize()
    combineArchives(current, backup, NOW)
    for (const table of ['prompts', 'sessions', 'models', 'turns', 'token_shares', 'coverage'])
      expect(rows(current, `SELECT * FROM history_${table}`), table).toHaveLength(1)
    expect(countedOutput(current)).toBe(100)
    expect(current.serialize().length).toBe(once.length)
  })

  it.each([
    [2, 5, 5],
    [5, 2, 5]
  ])('keeps the larger prompt count (current %i, backup %i)', (mine, theirs, expected) => {
    prompt(current, mine)
    prompt(backup, theirs)
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT copies FROM history_prompts')).toEqual([{ copies: expected }])
  })

  it('keeps the larger token count of a response both archives hold', () => {
    turn(current, 'partial', 's', 3)
    turn(backup, 'partial', 's', 40)
    turn(current, 'full', 's', 50)
    turn(backup, 'full', 's', 4)
    combineArchives(current, backup, NOW)
    expect(
      rows(
        current,
        'SELECT logical_turn_key AS key, output_tokens AS output FROM history_turns ORDER BY key'
      )
    ).toEqual([
      { key: 'full', output: 50 },
      { key: 'partial', output: 40 }
    ])
  })

  it('counts a response once when only its record id matches', () => {
    turn(current, 'key-a', 's', 3, 'same-uuid')
    turn(backup, 'key-b', 's', 9, 'same-uuid')
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT output_tokens FROM history_turns')).toEqual([{ output_tokens: 9 }])
  })

  it('keeps the earliest sighting of a plugin skill', () => {
    const insert = 'INSERT INTO history_plugin_skills VALUES (?, ?, ?)'
    current.prepare(insert).run('p@m', 'p:late', DECEMBER)
    backup.prepare(insert).run('p@m', 'p:late', NOVEMBER)
    current.prepare(insert).run('p@m', 'p:early', NOVEMBER)
    backup.prepare(insert).run('p@m', 'p:early', DECEMBER)
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT DISTINCT first_seen_at FROM history_plugin_skills')).toEqual([
      { first_seen_at: NOVEMBER }
    ])
  })

  it('fills details the current archive never recorded without changing those it did', () => {
    mcpCall(current, 1, null)
    mcpCall(backup, 0, 700)
    skillUse(current, 'current-name', null)
    skillUse(backup, 'backup-name', '/skills/review')
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT is_error, result_chars FROM history_mcp_calls')).toEqual([
      { is_error: 1, result_chars: 700 }
    ])
    expect(rows(current, 'SELECT skill_name, skill_path FROM history_skill_invocations')).toEqual([
      { skill_name: 'current-name', skill_path: '/skills/review' }
    ])
  })

  it('counts an agent run both archives hold once, and adds the ones only the backup has', () => {
    agentRun(current, 'both', null)
    agentRun(backup, 'both', 0)
    agentRun(backup, 'older', 1)
    combineArchives(current, backup, NOW)
    expect(
      rows(current, 'SELECT agent_id, is_built_in FROM history_subagent_runs ORDER BY agent_id')
    ).toEqual([
      { agent_id: 'both', is_built_in: 0 },
      { agent_id: 'older', is_built_in: 1 }
    ])
  })

  it('combines a backup made before agent runs were kept', () => {
    backup.exec('DROP TABLE history_subagent_runs')
    agentRun(current, 'mine', 0)
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT agent_id FROM history_subagent_runs')).toHaveLength(1)
  })

  it.each(['history_coverage', 'history_transcript_coverage', 'history_subagent_coverage'])(
    'joins overlapping %s and keeps a real gap',
    (table) => {
      covered(current, table, '2026-11-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')
      covered(backup, table, '2026-11-01T00:00:00.000Z', '2026-11-25T00:00:00.000Z')
      covered(backup, table, '2026-09-01T00:00:00.000Z', '2026-09-05T00:00:00.000Z')
      combineArchives(current, backup, NOW)
      expect(rows(current, `SELECT * FROM ${table} ORDER BY start_at`)).toEqual([
        { start_at: '2026-09-01T00:00:00.000Z', end_at: '2026-09-05T00:00:00.000Z' },
        { start_at: '2026-11-01T00:00:00.000Z', end_at: '2026-12-20T00:00:00.000Z' }
      ])
    }
  )

  it('never claims time that has not happened yet', () => {
    covered(backup, 'history_coverage', NOVEMBER, '2031-01-01T00:00:00.000Z')
    covered(backup, 'history_coverage', '2032-01-01T00:00:00.000Z', '2033-01-01T00:00:00.000Z')
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT * FROM history_coverage')).toEqual([
      { start_at: NOVEMBER, end_at: '2026-12-24T12:00:00.001Z' }
    ])
  })

  it('keeps one session and its models from a single archive', () => {
    session(current, 's', { output: 100 })
    session(backup, 's', { output: 90 })
    backup.prepare("INSERT INTO history_models VALUES ('s', 'haiku', 0, 7, 0, 0)").run()
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT model, output_tokens FROM history_models')).toEqual([
      { model: 'opus', output_tokens: 100 }
    ])
  })
})

describe('tables added to the archive later', () => {
  // One plausible row for any table, so a table without a combining rule fails here rather than
  // silently losing its rows in every restore.
  function fillEveryTable(archive: Database.Database): string[] {
    const tables = archive
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table'
         AND name NOT IN ('history_token_shares', 'history_undated_tokens',
                          'history_lineage_costs', 'history_cost_shares')`
      )
      .pluck()
      .all() as string[]
    for (const table of tables) {
      const columns = archive.prepare(`PRAGMA table_info(${table})`).all() as {
        name: string
        type: string
      }[]
      const values = columns.map(({ name, type }) =>
        type === 'INTEGER' || type === 'REAL' ? 1 : name.endsWith('_at') ? NOVEMBER : 'text'
      )
      archive.prepare(`INSERT INTO ${table} VALUES (${values.map(() => '?')})`).run(...values)
    }
    return tables
  }

  it('restores every table the archive has', () => {
    const tables = fillEveryTable(backup)
    combineArchives(current, backup, NOW)
    for (const table of tables)
      expect(rows(current, `SELECT * FROM ${table}`), table).toHaveLength(1)
  })

  it('undoes every table the archive has', () => {
    const tables = fillEveryTable(backup)
    replaceArchive(current, backup)
    for (const table of tables)
      expect(rows(current, `SELECT * FROM ${table}`), table).toHaveLength(1)
  })
})

describe('combining coverage', () => {
  it('compares moments, not their spelling', () => {
    covered(backup, 'history_coverage', '2026-12-24T13:00:00+02:00', '2026-12-24T13:30:00+02:00')
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT * FROM history_coverage')).toEqual([
      { start_at: '2026-12-24T11:00:00.000Z', end_at: '2026-12-24T11:30:00.000Z' }
    ])
  })
})

describe('combining forked sessions', () => {
  // The source's 300 are part of the fork's 450. The fork's transcript is gone and the current
  // archive was started fresh, so only the backup knows the two belong together.
  it('counts a shared start once when the current archive lost the link', () => {
    session(backup, 'source', { next: 'fork', output: 300 })
    session(backup, 'fork', { output: 450 })
    session(current, 'source', { output: 300 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(450)
  })

  // The source went on after the fork, so the backup's fork no longer covers what it used.
  it('never counts less than the current archive did when the backup has an older fork', () => {
    session(backup, 'source', { next: 'fork', output: 300 })
    session(backup, 'fork', { output: 450 })
    session(current, 'source', { output: 600 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(600)
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(600)
  })

  it('counts two grown sessions of one lineage without counting their fork again', () => {
    for (const id of ['a', 'b']) session(backup, id, { next: 'fork', output: 100 })
    session(backup, 'fork', { output: 450 })
    session(current, 'a', { output: 600 })
    session(current, 'b', { output: 700 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(1300)
  })

  // The fork covers a, but not b, which then becomes the head. b is no evidence of what a used,
  // even when its totals happen to be larger.
  it.each([
    ["b doesn't cover a", 800, 10],
    ['b covers a by itself', 300, 700]
  ])('never lowers what two sessions sharing an older fork used: %s', (_case, ofA, ofB) => {
    const cached = (id: string, tokens: number): unknown =>
      current
        .prepare('UPDATE history_models SET cache_read_tokens = ? WHERE session_id = ?')
        .run(tokens, id)
    for (const id of ['a', 'b']) session(backup, id, { next: 'fork', output: 100 })
    session(backup, 'fork', { output: 450 })
    backup.exec("UPDATE history_models SET cache_read_tokens = 1000 WHERE session_id = 'fork'")
    session(current, 'a', { output: 100 })
    cached('a', ofA)
    session(current, 'b', { output: 600 })
    cached('b', ofB)
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(700)
    expect(
      rows(current, 'SELECT SUM(cache_read_tokens) AS cached FROM history_undated_tokens')
    ).toEqual([{ cached: ofA + ofB }])
  })

  it('keeps the current link when both archives resolved the lineage', () => {
    session(backup, 'source', { next: 'old-head', output: 300 })
    session(backup, 'old-head', { output: 450 })
    session(current, 'source', { output: 300 })
    session(current, 'old-head', { next: 'new-head', output: 450 })
    session(current, 'new-head', { output: 600 })
    combineArchives(current, backup, NOW)
    expect(
      rows(
        current,
        "SELECT continued_in_session_id AS next FROM history_sessions WHERE session_id='source'"
      )
    ).toEqual([{ next: null }])
  })

  it('keeps counting a session whose link leads to one without usable totals', () => {
    session(backup, 'source', { next: 'fork', output: 300 })
    session(backup, 'fork', { output: 450, zeroed: true })
    session(current, 'source', { output: 300 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(300)
  })

  it('never links sessions in a circle', () => {
    session(backup, 'a', { next: 'b', output: 10 })
    session(backup, 'b', { next: 'c', output: 20 })
    session(backup, 'c', { output: 30 })
    session(current, 'a', { output: 10 })
    session(current, 'c', { next: 'a', output: 30 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(10)
  })

  // The backup predates the fork. The current archive saw only the fork, whose transcript replays
  // the source's responses and whose counter started from the source's total.
  it('counts a source from an older backup once when the current archive holds its fork', () => {
    session(backup, 'source', { output: 300 })
    turn(backup, 'shared', 'source')
    session(current, 'fork', { output: 450 })
    turn(current, 'shared', 'fork')
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(450)
  })

  it('counts both sessions when they share no response', () => {
    session(backup, 'one', { output: 300 })
    turn(backup, 'first', 'one')
    session(current, 'two', { output: 450 })
    turn(current, 'second', 'two')
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(750)
  })
})

describe('combining recorded cost', () => {
  it('restores the cost of a session only the backup holds', () => {
    session(backup, 's', { output: 200 })
    counter(backup, 's', { usd: 2 })
    combineArchives(current, backup, NOW)
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(2)
    expect(countedOutput(current)).toBe(200)
  })

  it.each([
    ['the current archive', 5, 2],
    ['the backup', 2, 5]
  ])('takes the later reading of one counter from %s', (_where, mine, theirs) => {
    for (const [archive, usd] of [
      [current, mine],
      [backup, theirs]
    ] as const) {
      session(archive, 's', { output: usd * 100 })
      counter(archive, 's', { usd })
    }
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(5)
    expect(countedOutput(current)).toBe(500)
  })

  it('adds a counter that restarted after the backup', () => {
    session(backup, 's', { output: 200 })
    counter(backup, 's', { usd: 2 })
    session(current, 's', { output: 100 })
    counter(current, 's', { usd: 1, start: DECEMBER })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(3)
    expect(countedOutput(current)).toBe(300)
  })

  it('learns from the backup what a fork started from', () => {
    session(backup, 'source', { next: 'fork', output: 200 })
    counter(backup, 'source', { usd: 2 })
    session(backup, 'fork', { output: 300 })
    counter(backup, 'fork', { usd: 3, parent: 'source', from: 2 })
    session(current, 'fork', { output: 450 })
    counter(current, 'fork', { usd: 4.5, from: 4, estimate: true })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(4.5)
    expect(rows(current, 'SELECT is_estimate FROM history_lineage_costs')).toEqual([
      { is_estimate: 0 }
    ])
  })

  it('never makes two sessions the start of each other', () => {
    for (const archive of [current, backup]) {
      const [parent, child] = archive === current ? ['a', 'b'] : ['b', 'a']
      session(archive, parent, { next: child, output: 200 })
      counter(archive, parent, { usd: 2 })
      session(archive, child, { output: 300 })
      counter(archive, child, { usd: 3, parent, from: 2 })
    }
    combineArchives(current, backup, NOW)
    // a went on to $3 as well: 3 in a, and 1 beyond the $2 that b started from.
    expect(countedCost(current)).toBe(4)
  })

  // Each archive saw one of the two sessions, so neither knew the other's counter.
  it('counts a start once when each archive saw one side of the fork', () => {
    session(backup, 'source', { output: 300 })
    counter(backup, 'source', { usd: 3 })
    session(current, 'fork', { output: 450 })
    counter(current, 'fork', { usd: 4.5 })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(4.5)
    expect(countedOutput(current)).toBe(450)
  })

  it('keeps tokens from a version that recorded no cost', () => {
    session(backup, 's', { output: 900 })
    session(current, 'other', { output: 200 })
    counter(current, 'other', { usd: 2 })
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(1100)
    expect(countedCost(current)).toBe(2)
  })

  // Each archive guessed another order: B before A here, A before C before B in the backup.
  it('never lets sources learned from two archives form a circle', () => {
    for (const id of ['A', 'B']) session(current, id, { output: 300 })
    counter(current, 'B', { usd: 2 })
    counter(current, 'A', { usd: 3, parent: 'B', from: 2 })
    for (const id of ['A', 'B', 'C']) session(backup, id, { output: 300 })
    counter(backup, 'B', { usd: 5, parent: 'C', from: 4 })
    counter(backup, 'C', { usd: 4, parent: 'A', from: 3 })
    counter(backup, 'A', { usd: 3 })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(5)
  })

  it('takes the reading with more tokens when both cost the same', () => {
    for (const [archive, tokens] of [
      [current, 100],
      [backup, 200]
    ] as const) {
      session(archive, 's', { output: tokens })
      counter(archive, 's', { usd: 1 })
      archive.prepare('UPDATE history_model_costs SET output_tokens = ?').run(tokens)
    }
    combineArchives(current, backup, NOW)
    expect(countedOutput(current)).toBe(200)
  })

  it('keeps a larger reading that recorded no start time', () => {
    session(current, 's', { output: 500 })
    counter(current, 's', { usd: 5, start: '' })
    session(backup, 's', { output: 200 })
    counter(backup, 's', { usd: 2 })
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT counter_start, total_cost_usd AS usd FROM history_costs')).toEqual(
      [{ counter_start: NOVEMBER, usd: 5 }]
    )
  })

  it('takes a larger reading without a start time from the backup', () => {
    session(current, 's', { output: 200 })
    counter(current, 's', { usd: 2 })
    session(backup, 's', { output: 500 })
    counter(backup, 's', { usd: 5, start: '' })
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT counter_start, total_cost_usd AS usd FROM history_costs')).toEqual(
      [{ counter_start: NOVEMBER, usd: 5 }]
    )
  })

  it('keeps the partial mark when only a reading without a start time lacks it', () => {
    for (const archive of [current, backup]) session(archive, 's', { output: 200 })
    counter(current, 's', { usd: 2 })
    current.exec('UPDATE history_costs SET is_partial = 1')
    counter(backup, 's', { usd: 2, start: '' })
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT is_partial FROM history_lineage_costs')).toEqual([
      { is_partial: 1 }
    ])
  })

  // Whichever run the $5 was a reading of, it adds nothing the $6 doesn't already hold.
  it('adds nothing for a reading without a start time that the largest run covers', () => {
    session(current, 's', { output: 500 })
    counter(current, 's', { usd: 5, start: '' })
    session(backup, 's', { output: 700 })
    counter(backup, 's', { usd: 1 })
    counter(backup, 's', { usd: 6, start: DECEMBER })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(7)
  })

  // One of the runs reached $10. If it was the $6 one, they add up to $11, and to more otherwise.
  it.each([
    ['the current archive', () => [current, backup]],
    ['the backup', () => [backup, current]]
  ])('never lowers a reading without a start time that only %s holds', (_where, archives) => {
    const [unstamped, stamped] = archives()
    session(unstamped, 's', { output: 1000 })
    counter(unstamped, 's', { usd: 10, start: '' })
    session(stamped, 's', { output: 700 })
    counter(stamped, 's', { usd: 1 })
    counter(stamped, 's', { usd: 6, start: DECEMBER })
    for (let restore = 0; restore < 2; restore++) {
      combineArchives(current, backup, NOW)
      expect(countedCost(current)).toBe(11)
      expect(countedOutput(current)).toBe(1100)
    }
  })

  it('keeps counting a reading without a start time once the session was continued', () => {
    session(current, 's', { output: 1000 })
    counter(current, 's', { usd: 10, start: '' })
    session(backup, 's', { next: 'later', output: 700 })
    counter(backup, 's', { usd: 1 })
    counter(backup, 's', { usd: 6, start: DECEMBER })
    session(backup, 'later', { output: 1300 })
    counter(backup, 'later', { usd: 12, start: DECEMBER, parent: 's', from: 6 })
    combineArchives(current, backup, NOW)
    // $1 and $10 in s, and the $6 that the later session added to the $6 it started from.
    expect(countedCost(current)).toBe(17)
    expect(countedOutput(current)).toBe(1700)
  })

  it('keeps what a run started from when it takes a reading without a start time', () => {
    session(current, 's', { output: 1000 })
    counter(current, 's', { usd: 10, start: '' })
    session(backup, 'source', { next: 's', output: 200 })
    counter(backup, 'source', { usd: 2, start: DECEMBER })
    session(backup, 's', { output: 700 })
    counter(backup, 's', { usd: 1 })
    counter(backup, 's', { usd: 6, start: DECEMBER, parent: 'source', from: 2 })
    backup.exec('UPDATE history_costs SET is_partial = 1 WHERE total_cost_usd = 6')
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(11)
    expect(
      rows(
        current,
        `SELECT parent_session_id AS parent, inherited_cost_usd AS inherited, is_partial
         FROM history_costs WHERE total_cost_usd = 10`
      )
    ).toEqual([{ parent: 'source', inherited: 2, is_partial: 1 }])
  })

  // Settled as one of p's forks, the $7 would add nothing.
  it('keeps a run with an unpriced model apart when it takes a reading without a start time', () => {
    session(current, 's', { output: 700 })
    counter(current, 's', { usd: 1, start: DECEMBER })
    counter(current, 's', { usd: 6 })
    current.exec('UPDATE history_costs SET has_unknown_model_cost = 1 WHERE total_cost_usd = 6')
    session(current, 'p', { output: 1000 })
    counter(current, 'p', { usd: 10 })
    session(backup, 's', { output: 700 })
    counter(backup, 's', { usd: 7, start: '' })
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(18)
  })

  // s and p share a start, so of p's $4 nothing is added to the $10.
  it('ignores the unpriced model of a reading without a start time that a run outgrew', () => {
    session(current, 's', { output: 1100 })
    counter(current, 's', { usd: 1, start: DECEMBER })
    counter(current, 's', { usd: 10 })
    session(current, 'p', { output: 400 })
    counter(current, 'p', { usd: 4 })
    session(backup, 's', { output: 700 })
    counter(backup, 's', { usd: 7, start: '' })
    backup.exec('UPDATE history_costs SET has_unknown_model_cost = 1')
    combineArchives(current, backup, NOW)
    expect(countedCost(current)).toBe(11)
  })

  it('files what a response ran as under the key the current archive gave it', () => {
    turn(current, 'key-a', 's', 3, 'same-uuid')
    turn(backup, 'key-b', 's', 3, 'same-uuid')
    backup.exec("INSERT INTO history_turn_facts VALUES ('key-b', 'high', NULL, 'review')")
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT * FROM history_turn_facts')).toEqual([
      { logical_turn_key: 'key-a', effort: 'high', agent_id: null, active_skill: 'review' }
    ])
  })

  it('fills in what a response ran as, without changing what is known', () => {
    const facts = 'INSERT INTO history_turn_facts VALUES (?, ?, ?, ?)'
    current.prepare(facts).run('t', 'high', null, null)
    backup.prepare(facts).run('t', 'low', 'agent-1', 'review')
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT * FROM history_turn_facts')).toEqual([
      { logical_turn_key: 't', effort: 'high', agent_id: 'agent-1', active_skill: 'review' }
    ])
  })
})

describe('changing the current archive', () => {
  it('leaves it exactly as it was when a restored value cannot be used', () => {
    prompt(current, 1)
    prompt(backup, 9)
    session(backup, 'bad', { output: -5 })
    turn(backup, 't', 'bad')
    expect(() => combineArchives(current, backup, NOW)).toThrow()
    expect(rows(current, 'SELECT copies FROM history_prompts')).toEqual([{ copies: 1 }])
    expect(rows(current, 'SELECT * FROM history_sessions')).toEqual([])
  })

  it('puts a safety copy back, removing what came after it', () => {
    prompt(backup, 1)
    session(backup, 's', { output: 100 })
    prompt(current, 9)
    prompt(current, 1, DECEMBER)
    session(current, 's', { output: 50 })
    session(current, 'later', { output: 50 })
    replaceArchive(current, backup)
    expect(rows(current, 'SELECT typed_at, copies FROM history_prompts')).toEqual([
      { typed_at: NOVEMBER, copies: 1 }
    ])
    expect(countedOutput(current)).toBe(100)
  })

  it('leaves a table alone when the safety copy is too old to have it', () => {
    backup.exec('DROP TABLE history_mcp_calls')
    mcpCall(current, 0, 5)
    replaceArchive(current, backup)
    expect(rows(current, 'SELECT tool_use_id FROM history_mcp_calls')).toHaveLength(1)
  })

  it('undoes to a copy from before recorded cost without keeping cost of what it removes', () => {
    session(backup, 'kept', { output: 100 })
    turn(backup, 'kept-turn', 'kept')
    for (const table of ['history_costs', 'history_model_costs', 'history_turn_facts'])
      backup.exec(`DROP TABLE ${table}`)
    for (const id of ['kept', 'removed']) {
      session(current, id, { output: 100 })
      turn(current, `${id}-turn`, id)
      counter(current, id, { usd: 1 })
      current
        .prepare("INSERT INTO history_turn_facts VALUES (?, 'high', NULL, NULL)")
        .run(`${id}-turn`)
    }
    replaceArchive(current, backup)
    for (const table of ['history_costs', 'history_model_costs'])
      expect(rows(current, `SELECT session_id FROM ${table}`), table).toEqual([
        { session_id: 'kept' }
      ])
    expect(rows(current, 'SELECT logical_turn_key FROM history_turn_facts')).toEqual([
      { logical_turn_key: 'kept-turn' }
    ])
  })

  it('still counts recorded cost and its tokens when the safety copy had no totals for the session', () => {
    session(backup, 's')
    backup.exec('DROP TABLE history_costs; DROP TABLE history_model_costs')
    session(current, 's', { output: 200 })
    counter(current, 's', { usd: 2 })
    replaceArchive(current, backup)
    expect(countedCost(current)).toBe(2)
    expect(countedOutput(current)).toBe(200)
  })

  it('reads a backup written before skills recorded their folder', () => {
    backup.exec('ALTER TABLE history_skill_invocations DROP COLUMN skill_path')
    backup
      .prepare(
        "INSERT INTO history_skill_invocations VALUES ('use', 's', '/repo', 'review', ?, 'user', NULL)"
      )
      .run(NOVEMBER)
    combineArchives(current, backup, NOW)
    expect(rows(current, 'SELECT skill_name, skill_path FROM history_skill_invocations')).toEqual([
      { skill_name: 'review', skill_path: null }
    ])
  })
})
