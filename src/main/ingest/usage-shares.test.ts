import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applySchema } from '../db/schema'
import { openUsageArchive } from '../db/usage-archive'
import { grantPath, resetGrantedPaths } from '../permissions'
import { OPUS, SONNET, transcript, type TranscriptRecord } from './fixtures/transcripts/build'
import { scanTranscripts } from './transcript-scanner'
import { archiveUsageHistory } from './usage-history'
import { rebuildShares } from './usage-shares'

const SHARE_TABLES = [
  'history_token_shares',
  'history_undated_tokens',
  'history_lineage_costs',
  'history_cost_shares'
]

let root: string
let index: Database.Database
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-usage-shares-'))
  mkdirSync(join(root, 'projects', 'repo'), { recursive: true })
  grantPath(root)
  index = new Database(':memory:')
  applySchema(index)
  archive = openUsageArchive(':memory:')
})
afterEach(() => {
  resetGrantedPaths()
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

const pathOf = (id: string): string => join(root, 'projects', 'repo', `${id}.jsonl`)
const write = (id: string, records: TranscriptRecord[]): void =>
  writeFileSync(pathOf(id), records.map((record) => JSON.stringify(record)).join('\n'))
const remove = (id: string): void => rmSync(pathOf(id), { force: true })

// Replies by id and output tokens; a fork repeats its source's under its own session id.
function conversation(
  id: string,
  replies: Array<[string, number]>,
  { startMinute = 0, costed = true, model = OPUS } = {}
): TranscriptRecord[] {
  const build = transcript(id, { version: '2.1.358' })
  const total = replies.reduce((sum, [, tokens]) => sum + tokens, 0)
  return [
    build.prompt('p1', 0),
    ...replies.map(([uuid, tokens], position) =>
      build.turn(uuid, position + 1, {
        model,
        tokens: [1, tokens, 2, 3],
        ...(tokens % 2 ? { attributionSkill: 'review' } : {})
      })
    ),
    ...(costed
      ? [
          build.costState({
            usd: total / 100,
            startMinute,
            models: {
              [model]: {
                usd: total / 100,
                tokens: [replies.length, total, 2 * replies.length, 3 * replies.length]
              }
            }
          })
        ]
      : [])
  ]
}

function scan(): void {
  const { status } = scanTranscripts(index, join(root, 'projects'))
  archiveUsageHistory(index, archive, {
    prompts: false,
    transcripts: true,
    transcriptsComplete: status === 'complete'
  })
}

const sharesIn = (database: Database.Database): Record<string, string[]> =>
  Object.fromEntries(
    SHARE_TABLES.map((table) => [
      table,
      database
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort()
    ])
  )

function fullyRebuilt(): Record<string, string[]> {
  const copy = new Database(archive.serialize())
  try {
    const read = new Set(
      index.prepare('SELECT DISTINCT session_id FROM session_turn').pluck().all()
    )
    rebuildShares(copy, { isRead: (id) => read.has(id) })
    return sharesIn(copy)
  } finally {
    copy.close()
  }
}

// The sessions whose rows in `tables` are written or removed by `run`.
function sessionsRewrittenBy(run: () => void, tables = SHARE_TABLES): string[] {
  archive.exec('CREATE TEMP TABLE IF NOT EXISTS rewritten (session_id TEXT)')
  archive.exec('DELETE FROM rewritten')
  for (const table of tables)
    for (const [event, row] of [
      ['INSERT', 'NEW'],
      ['DELETE', 'OLD']
    ])
      archive.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${table}_${event} AFTER ${event} ON main.${table}
        BEGIN INSERT INTO rewritten VALUES (${row}.session_id); END`)
  run()
  return archive
    .prepare('SELECT DISTINCT session_id FROM rewritten ORDER BY 1')
    .pluck()
    .all() as string[]
}

describe('shares after a scan', () => {
  it('equal a full rebuild however the history changed', () => {
    let seed = 11
    const random = (limit: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * limit)
    }
    const replies = new Map<string, Array<[string, number]>>()
    let nextReply = 0
    const reply = (): [string, number] => [`r${nextReply++}`, 1 + random(200)]
    for (let step = 0; step < 60; step++) {
      const id = `s${random(9)}`
      const action = random(5)
      if (action === 0) remove(id)
      else {
        const source = replies.get(`s${random(9)}`)
        const before = replies.get(id) ?? (action === 1 && source ? source : [])
        const after = [...before, ...Array.from({ length: 1 + random(3) }, reply)]
        replies.set(id, after)
        write(
          id,
          conversation(id, after, {
            startMinute: random(8) === 0 ? 2 : 0,
            costed: random(5) > 0,
            model: random(6) === 0 ? SONNET : OPUS
          })
        )
      }
      scan()
      expect(sharesIn(archive), `step ${step}`).toEqual(fullyRebuilt())
    }
  })

  it('are left alone when nothing changed', () => {
    write('a', conversation('a', [['a1', 100]]))
    write('b', conversation('b', [['b1', 50]]))
    scan()
    expect(sessionsRewrittenBy(scan)).toEqual([])
  })

  it('are rewritten only for the sessions that changed', () => {
    // Counters with one start belong to forks of each other, so these begin at different ones.
    write('a', conversation('a', [['a1', 100]], { startMinute: 0 }))
    write('b', conversation('b', [['b1', 100]], { startMinute: 1 }))
    write('c', conversation('c', [['c1', 100]], { startMinute: 2 }))
    scan()
    write(
      'b',
      conversation(
        'b',
        [
          ['b1', 100],
          ['b2', 40]
        ],
        { startMinute: 1 }
      )
    )
    expect(sessionsRewrittenBy(scan)).toEqual(['b'])
  })

  it('follow a response that ran as another skill, though no total changed', () => {
    write('a', conversation('a', [['a1', 101]]))
    scan()
    const skills = (): unknown[] =>
      archive.prepare('SELECT DISTINCT skill_name FROM history_cost_shares').pluck().all()
    expect(skills()).toEqual(['review'])
    index.prepare("UPDATE turn_usage SET active_skill = 'grill'").run()
    scan()
    expect(skills()).toEqual(['grill'])
  })

  it('leave a deleted session as it was', () => {
    write('a', conversation('a', [['a1', 100]]))
    write('b', conversation('b', [['b1', 50]]))
    scan()
    const before = sharesIn(archive)
    remove('a')
    expect(sessionsRewrittenBy(scan)).toEqual([])
    expect(sharesIn(archive)).toEqual(before)
    expect(sessionsRewrittenBy(scan, ['history_models'])).toEqual(['b'])
  })
})

describe('shares an older Megatron wrote', () => {
  it('get their indexes from the scan, not from opening the archive on the main process', () => {
    const indexes = (): unknown[] =>
      archive
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE '%_session'")
        .pluck()
        .all()
    expect(indexes()).toEqual(['history_turns_session'])
    scan()
    expect(indexes()).toHaveLength(4)
  })

  it('are rebuilt once when the archive has no record of what they were made from', () => {
    archive.close()
    archive = openUsageArchive(join(root, 'usage-history.db'))
    write('a', conversation('a', [['a1', 100]]))
    scan()
    archive.exec('DROP TABLE history_share_state')
    archive.close()
    archive = openUsageArchive(join(root, 'usage-history.db'))
    expect(sessionsRewrittenBy(scan)).toEqual(['a'])
    expect(sessionsRewrittenBy(scan)).toEqual([])
  })

  // It empties the share tables and fills them again, and knows nothing of the record.
  it('are rebuilt after it ran on an archive this version had used', () => {
    write('a', conversation('a', [['a1', 100]]))
    write('b', conversation('b', [['b1', 50]]))
    scan()
    const expected = sharesIn(archive)
    archive.exec(`DELETE FROM history_token_shares;
      INSERT INTO history_token_shares VALUES ('gone', '/repo', 'model', '2026-12-01T00:00:00.000Z', 9, 9, 9, 9)`)
    scan()
    expect(sharesIn(archive)).toEqual(expected)
  })
})
