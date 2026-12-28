import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applySchema } from '../db/schema'
import { openUsageArchive } from '../db/usage-archive'
import { grantPath, resetGrantedPaths } from '../permissions'
import {
  skillUse,
  transcript,
  type Tokens,
  type TranscriptBuilder,
  type TranscriptRecord
} from './fixtures/transcripts/build'
import { scanTranscripts } from './transcript-scanner'
import { archiveUsageHistory } from './usage-history'

let root: string
let index: Database.Database
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-cost-history-'))
  mkdirSync(join(root, 'projects', 'repo'), { recursive: true })
  grantPath(root)
  index = new Database(':memory:')
  applySchema(index)
  archive = openUsageArchive(join(root, 'usage-history.db'))
})
afterEach(() => {
  resetGrantedPaths()
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

const session = (id: string): TranscriptBuilder => transcript(id, { version: '2.1.358' })
const output = (tokens: number): Tokens => [0, tokens, 0, 0]

interface Counter {
  usd: number
  out: number
  startMinute?: number
  unknownModel?: boolean
}
function counter(id: string, { usd, out, startMinute = 0, unknownModel }: Counter): object {
  return {
    ...session(id).costState({
      usd,
      startMinute,
      models: { 'claude-opus-5': { usd, tokens: output(out) } }
    }),
    ...(unknownModel ? { hasUnknownModelCost: true } : {})
  }
}
// Replies by id and output tokens. A fork holds its source's replies under its own session id.
function conversation(id: string, replies: Array<[string, number]>, end: Counter): object[] {
  return [
    session(id).prompt('p1', 0),
    ...replies.map(([uuid, out], position) =>
      session(id).turn(uuid, position + 1, { tokens: output(out) })
    ),
    counter(id, end)
  ]
}

// null deletes the transcript, as Claude Code's cleanup does.
function scan(files: Record<string, object[] | null> = {}, complete = true): void {
  for (const [name, records] of Object.entries(files)) {
    const path = join(root, 'projects', 'repo', `${name}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    rmSync(path, { force: true })
    if (records) writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n'))
  }
  const { status } = scanTranscripts(index, join(root, 'projects'))
  archiveUsageHistory(index, archive, {
    prompts: false,
    transcripts: true,
    transcriptsComplete: complete && status === 'complete'
  })
}
const savedRows = (): unknown[] =>
  [
    'history_costs',
    'history_model_costs',
    'history_lineage_costs',
    'history_cost_shares',
    'history_token_shares'
  ].map((table) => archive.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all())
function lineages(): unknown[] {
  return archive
    .prepare(
      `SELECT session_id AS id, total_cost_usd AS usd, is_estimate AS estimate,
         is_partial AS partial FROM history_lineage_costs ORDER BY id`
    )
    .all()
}
const saved = (): unknown =>
  archive
    .prepare(
      `SELECT ROUND(SUM(total_cost_usd), 6) AS usd, MAX(is_estimate) AS estimate
       FROM history_lineage_costs`
    )
    .get()
const total = (sql: string): unknown => archive.prepare(sql).pluck().get()
const archivedOutput = (): unknown => total('SELECT SUM(output_tokens) FROM history_token_shares')

const SOURCE = conversation('source', [['t1', 200]], { usd: 2, out: 200 })
const FORK_A = conversation(
  'fork-a',
  [
    ['t1', 200],
    ['a1', 150]
  ],
  { usd: 3.5, out: 350 }
)
const FORK_B = conversation(
  'fork-b',
  [
    ['t1', 200],
    ['b1', 100]
  ],
  { usd: 3, out: 300 }
)

describe('what a response ran as', () => {
  it('keeps effort, subagent and skill after Claude Code deletes the transcript', () => {
    const agent = transcript('alpha', { version: '2.1.358', sidechain: true })
    scan({
      alpha: [
        session('alpha').prompt('p1', 0),
        session('alpha').turn('t1', 1, { content: [skillUse('toolu_1', 'review')] }),
        session('alpha').turn('t2', 2, { effort: 'medium' }),
        session('alpha').turn('t3', 3, { effort: undefined })
      ],
      'alpha/subagents/agent-1': [agent.prompt('g0', 1), agent.turn('g1', 2)]
    })
    scan({ alpha: null, 'alpha/subagents/agent-1': null })
    expect(
      archive
        .prepare(
          `SELECT t.source_uuid AS id, f.effort, f.agent_id AS agent, f.active_skill AS skill
           FROM history_turns t JOIN history_turn_facts f USING (logical_turn_key) ORDER BY id`
        )
        .all()
    ).toEqual([
      { id: 'g1', effort: 'high', agent: 'agent-1', skill: null },
      { id: 't1', effort: 'high', agent: null, skill: 'review' },
      { id: 't2', effort: 'medium', agent: null, skill: 'review' },
      { id: 't3', effort: null, agent: null, skill: 'review' }
    ])
  })
})

describe('what a session inherited', () => {
  it('stays known when the session it continued is deleted but an older one is not', () => {
    const middle: Array<[string, number]> = [
      ['t1', 200],
      ['m1', 100]
    ]
    scan({
      source: SOURCE,
      middle: conversation('middle', middle, { usd: 3, out: 300 }),
      last: conversation('last', [...middle, ['l1', 50]], { usd: 3.5, out: 350 })
    })
    scan({ middle: null })
    expect(lineages()).toEqual([{ id: 'last', usd: 3.5, estimate: 0, partial: 0 }])
    expect(archivedOutput()).toBe(350)
  })

  // Background requests bill the source without a reply, so the index keeps naming it the parent.
  it('stays what it was when the source goes on without a reply', () => {
    const start: Array<[string, number]> = [['t1', 100]]
    scan({
      source: conversation('source', start, { usd: 2, out: 200 }),
      fork: conversation('fork', [...start, ['f1', 100]], { usd: 3, out: 400 })
    })
    scan({ source: conversation('source', start, { usd: 2.5, out: 250 }) })
    expect(lineages()).toEqual([{ id: 'fork', usd: 3.5, estimate: 0, partial: 0 }])
    expect(archivedOutput()).toBe(450)
  })

  // Grown by $1.10 without a reply, fork-c could also have started from its sibling's $3.
  it('is not mistaken for a sibling when a fork goes on without a reply', () => {
    const replies: Array<[string, number]> = [
      ['t1', 200],
      ['c1', 150]
    ]
    scan({ source: SOURCE, 'fork-b': FORK_B })
    scan({ 'fork-c': conversation('fork-c', replies, { usd: 3.5, out: 350 }) })
    scan({ 'fork-c': conversation('fork-c', replies, { usd: 4.6, out: 460 }) })
    expect(total('SELECT SUM(total_cost_usd) FROM history_lineage_costs')).toBeCloseTo(5.6, 9)
    expect(archivedOutput()).toBe(560)
  })

  // The index can't name middle any more, and source used $0.50 that last never held.
  it('is found in the archive when the session it continued goes as it is first read', () => {
    const middle: Array<[string, number]> = [
      ['t1', 200],
      ['m1', 100]
    ]
    scan({ source: SOURCE, middle: conversation('middle', middle, { usd: 3, out: 300 }) })
    const longer: Array<[string, number]> = [
      ['t1', 200],
      ['s2', 50]
    ]
    scan({ source: conversation('source', longer, { usd: 2.5, out: 250 }) })
    scan({
      middle: null,
      last: conversation('last', [...middle, ['l1', 60]], { usd: 3.6, out: 360 })
    })
    for (let scans = 0; scans < 2; scans++) {
      expect(saved()).toEqual({ usd: 4.1, estimate: 0 })
      expect(archivedOutput()).toBe(410)
      scan()
    }
  })

  it('is not taken from a deleted session that went another way', () => {
    scan({ 'fork-a': FORK_A })
    const forkC: Array<[string, number]> = [
      ['t1', 200],
      ['c1', 400]
    ]
    scan({ 'fork-a': null, 'fork-c': conversation('fork-c', forkC, { usd: 6, out: 600 }) })
    expect(saved()).toEqual({ usd: 6, estimate: 1 })
  })

  // Every reply fork-a has is a copy, but fork-b's own $2 doesn't fit in the $1 between the two.
  it('is not taken from a deleted fork that only made background requests', () => {
    scan({ 'fork-a': conversation('fork-a', [['t1', 200]], { usd: 3, out: 300 }) })
    const forkB: Array<[string, number]> = [
      ['t1', 200],
      ['b1', 200]
    ]
    scan({ 'fork-a': null, 'fork-b': conversation('fork-b', forkB, { usd: 4, out: 400 }) })
    expect(saved()).toEqual({ usd: 4, estimate: 1 })
  })

  // The same misfit, with b1 archived already under a fork that recorded no cost. All of them used $5:
  // $2 for t1, $2 for b1 and $1 for what fork-a did in the background.
  it('is not taken from one that leaves no room for a reply another fork had', () => {
    const forkB: Array<[string, number]> = [
      ['t1', 200],
      ['b1', 200]
    ]
    scan({ 'fork-a': conversation('fork-a', [['t1', 200]], { usd: 3, out: 300 }) })
    scan({ 'fork-c': conversation('fork-c', forkB, { usd: 0, out: 0 }) })
    scan({
      'fork-a': null,
      'fork-c': null,
      'fork-b': conversation('fork-b', forkB, { usd: 4, out: 400 })
    })
    for (let scans = 0; scans < 2; scans++) {
      expect(saved()).toEqual({ usd: 5, estimate: 1 })
      scan()
    }
  })

  // a-fork is read first, so the archive files t2, which source made, under a-fork.
  it('is found although its last reply was archived under a fork of it', () => {
    const grown: Array<[string, number]> = [
      ['t1', 200],
      ['t2', 100]
    ]
    const fork = (id: string, own: number): object[] =>
      conversation(id, [...grown, [`${id}1`, own]], { usd: 3 + own / 100, out: 300 + own })
    scan({ source: SOURCE })
    scan({
      'a-fork': fork('a-fork', 100),
      source: conversation('source', grown, { usd: 3, out: 300 })
    })
    scan({ 'a-fork': null, source: null, g: fork('g', 100), h: fork('h', 80) })
    expect(saved()).toEqual({ usd: 5.8, estimate: 0 })
  })

  // Three forks of a source nobody read. The largest is certain; what the others add is not.
  it('never drops below the largest fork when another one is read later', () => {
    const fork = (id: string, own: number): object[] =>
      conversation(
        id,
        [
          ['t1', 100],
          [`${id}1`, own]
        ],
        { usd: (100 + own) / 100, out: 100 + own }
      )
    scan({ b: fork('b', 200), c: fork('c', 300) })
    expect(archivedOutput()).toBe(400)
    scan({ a: fork('a', 100) })
    expect(lineages()).toEqual([{ id: 'c', usd: 4, estimate: 1, partial: 0 }])
    expect(archivedOutput()).toBe(400)
  })

  // The index can then only name the session before it, which explains less of the start.
  it.each([
    ['goes on', { usd: 4.5, out: 450 }, 5],
    ['restarts its counter', { usd: 1, out: 100, startMinute: 60 }, 4.5]
  ])('stays known when the session it continued %s', (_how, end, usd) => {
    const middle: Array<[string, number]> = [
      ['t1', 200],
      ['m1', 100]
    ]
    scan({
      source: SOURCE,
      middle: conversation('middle', middle, { usd: 3, out: 300 }),
      last: conversation('last', [...middle, ['l1', 50]], { usd: 3.5, out: 350 })
    })
    scan({ middle: conversation('middle', [...middle, ['m2', 150]], end) })
    expect(total('SELECT SUM(total_cost_usd) FROM history_lineage_costs')).toBe(usd)
    expect(archivedOutput()).toBe(usd * 100)
  })

  // Background requests bill the source without a reply, so its counter could also have started
  // from the fork's. Believing that as well would make each the other's source.
  it('is never turned around when the source goes on after its fork', () => {
    scan({ source: SOURCE, 'fork-b': FORK_B })
    scan({
      source: conversation(
        'source',
        [
          ['t1', 200],
          ['t2', 100]
        ],
        { usd: 10, out: 1000 }
      )
    })
    expect(lineages()).toEqual([{ id: 'source', usd: 11, estimate: 0, partial: 0 }])
    expect(archivedOutput()).toBe(1100)
  })

  // $2.50 is still less than the fork's $3, so the index keeps calling it the start.
  it('does not grow when the source goes on a little after its fork', () => {
    scan({ source: SOURCE, 'fork-b': FORK_B })
    scan({
      source: conversation(
        'source',
        [
          ['t1', 200],
          ['t2', 50]
        ],
        { usd: 2.5, out: 250 }
      )
    })
    expect(lineages()).toEqual([{ id: 'fork-b', usd: 3.5, estimate: 0, partial: 0 }])
    expect(archivedOutput()).toBe(350)
  })

  it('is corrected once the source can be read', () => {
    scan({ 'fork-a': FORK_A, 'fork-b': FORK_B })
    expect(lineages()).toEqual([{ id: 'fork-a', usd: 3.5, estimate: 1, partial: 0 }])
    scan({ source: SOURCE })
    expect(lineages()).toEqual([{ id: 'fork-a', usd: 4.5, estimate: 0, partial: 0 }])
  })

  it('follows a continued session Claude Code could not fully price', () => {
    scan({
      first: [
        ...conversation('first', [['t1', 200]], { usd: 2, out: 200, unknownModel: true }),
        session('first').continuedIn('next')
      ],
      next: conversation(
        'next',
        [
          ['t1', 200],
          ['n1', 100]
        ],
        { usd: 3, out: 300, unknownModel: true }
      )
    })
    expect(lineages()).toEqual([{ id: 'next', usd: 3, estimate: 0, partial: 0 }])
    expect(total('SELECT has_unknown_model_cost FROM history_lineage_costs')).toBe(1)
  })
})

it('counts a fork with an unknown start whole once it outgrows the largest', () => {
  const forkB = (own: number): object[] =>
    conversation(
      'fork-b',
      [
        ['t1', 200],
        ['b1', own]
      ],
      { usd: (200 + own) / 100, out: 200 + own }
    )
  scan({ 'fork-a': FORK_A, 'fork-b': forkB(100) })
  scan({ 'fork-b': forkB(600) })
  expect(lineages()).toEqual([{ id: 'fork-b', usd: 8, estimate: 1, partial: 0 }])
  expect(archivedOutput()).toBe(800)
})

it('keeps calling forks with an unknown start an estimate after the largest restarts', () => {
  scan({ 'fork-a': FORK_A, 'fork-b': FORK_B })
  scan({
    'fork-a': [
      ...FORK_A.slice(0, -1),
      session('fork-a').turn('a2', 65, { tokens: output(50) }),
      counter('fork-a', { usd: 0.5, out: 50, startMinute: 60 })
    ]
  })
  expect(lineages()).toContainEqual(expect.objectContaining({ id: 'fork-a', usd: 4, estimate: 1 }))
})

// source: t1. middle, forked from it: t1 m1. last, forked from middle: t1 m1 l1. The index can then
// name only source as last's start, which would count m1 twice.
describe('a fork of a fork whose own source can no longer be matched', () => {
  const START: Array<[string, number]> = [
    ['t1', 200],
    ['m1', 100]
  ]
  const middle = conversation('middle', START, { usd: 3, out: 300 })
  const middleWentOn = conversation('middle', [...START, ['m2', 70]], { usd: 3.7, out: 370 })
  const middleRestarted = [
    ...middle.slice(0, -1),
    session('middle').turn('m2', 65, { tokens: output(70) }),
    counter('middle', { usd: 0.7, out: 70, startMinute: 60 })
  ]
  const last = conversation('last', [...START, ['l1', 50]], { usd: 3.5, out: 350 })
  it.each<[string, Array<Record<string, object[] | null>>, number]>([
    [
      'was deleted',
      [
        { source: SOURCE, middle },
        { middle: null, last }
      ],
      3.5
    ],
    [
      'restarted its counter',
      [
        { source: SOURCE, middle },
        { middle: middleRestarted, last }
      ],
      4.2
    ],
    [
      'went on',
      [
        { source: SOURCE, middle },
        { middle: middleWentOn, last }
      ],
      4.2
    ],
    ['went on before the first scan', [{ source: SOURCE, middle: middleWentOn, last }], 4.2]
  ])('counts what they share once when it %s', (_how, steps, usd) => {
    for (const step of steps) scan(step)
    for (let scans = 0; scans < 3; scans++) {
      expect(saved()).toEqual({ usd, estimate: 1 })
      expect(archivedOutput()).toBe(usd * 100)
      scan()
    }
    scan({ source: null, middle: null, last: null })
    expect(saved()).toEqual({ usd, estimate: 1 })
  })

  // With no older session left to name instead, the archive says which one last came from.
  it('is matched in the archive when it was deleted with the oldest one', () => {
    scan({ source: SOURCE, middle })
    scan({ source: null, middle: null, last })
    for (let scans = 0; scans < 3; scans++) {
      expect(saved()).toEqual({ usd: 3.5, estimate: 0 })
      expect(archivedOutput()).toBe(350)
      scan()
    }
    scan({ last: null })
    expect(saved()).toEqual({ usd: 3.5, estimate: 0 })
  })

  it('counts only what either uses from then on', () => {
    scan({ source: SOURCE, middle: middleWentOn, last })
    scan({
      last: conversation('last', [...START, ['l1', 50], ['l2', 400]], { usd: 7.5, out: 750 })
    })
    expect(saved()).toEqual({ usd: 8.2, estimate: 1 })
    scan({
      middle: conversation('middle', [...START, ['m2', 70], ['m3', 500]], { usd: 8.7, out: 870 })
    })
    expect(saved()).toEqual({ usd: 13.2, estimate: 1 })
    expect(archivedOutput()).toBe(1320)
  })

  // As v0.7.1 saved it: both start from source, and nothing says the total is not exact.
  const writeAsV071 = (): void => {
    archive.exec(`UPDATE history_costs SET inherited_cost_usd = 2, is_estimate = 0
        WHERE session_id IN ('middle', 'last');
      UPDATE history_model_costs SET inherited_cost_usd = 2, inherited_output_tokens = 200
        WHERE session_id IN ('middle', 'last');
      UPDATE history_models SET output_tokens = 520 WHERE session_id = 'middle'`)
  }

  it.each<[string, Record<string, null>]>([
    ['every transcript', {}],
    ['the transcript that shows what they share', { last: null }]
  ])('corrects what v0.7.1 saved with %s', (_which, deleted) => {
    scan({ source: SOURCE, middle: middleWentOn, last })
    writeAsV071()
    scan(deleted)
    expect(saved()).toEqual({ usd: 4.2, estimate: 1 })
    expect(archivedOutput()).toBe(420)
    const corrected = savedRows()
    for (const complete of [true, false, true]) {
      scan({}, complete)
      expect(savedRows()).toEqual(corrected)
    }
  })

  // Each start is known, so v0.7.1 saved these totals right.
  it.each<[string, Record<string, object[]>, number]>([
    ['two forks of one session', { source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B }, 4.5],
    ['a fork of a fork', { source: SOURCE, middle, last }, 3.5]
  ])('leaves the exact total of %s alone, whichever transcripts go', (_which, files, usd) => {
    const names = Object.keys(files)
    for (let gone = 0; gone < 2 ** names.length; gone++) {
      scan(files)
      expect(saved()).toEqual({ usd, estimate: 0 })
      const deleted = names.filter((_, position) => gone & (1 << position))
      for (const complete of [false, true]) {
        scan(Object.fromEntries(deleted.map((name) => [name, null])), complete)
        expect(saved(), `without ${deleted.join()}`).toEqual({ usd, estimate: 0 })
      }
    }
  })

  // The archive files m1 under last alone, so nothing shows that middle held it too.
  it.each<[string, Record<string, null>]>([
    ['middle', { middle: null }],
    ['every fork', { source: null, middle: null, last: null }]
  ])('calls what v0.7.1 saved an estimate once %s is gone', (_which, deleted) => {
    scan({ source: SOURCE, middle: middleWentOn, last })
    writeAsV071()
    scan(deleted)
    expect(saved()).toEqual({ usd: 5.2, estimate: 1 })
  })

  it('does not take a reply made in the same moment as a shared one for shared', () => {
    const atMinuteOne = (id: string, own: string, tokens: number): object[] => [
      session(id).prompt('p1', 0),
      session(id).turn('t1', 1, { tokens: output(200) }),
      session(id).turn(own, 1, { tokens: output(tokens) }),
      counter(id, { usd: 2 + tokens / 100, out: 200 + tokens })
    ]
    scan({ source: SOURCE, 'fork-a': atMinuteOne('fork-a', 'a1', 150) })
    scan({ 'fork-a': null, 'fork-b': atMinuteOne('fork-b', 'b1', 100) })
    expect(saved()).toEqual({ usd: 4.5, estimate: 0 })
  })

  it('trusts a fork again once its transcript is back', () => {
    // fork-b used 200 output tokens on background requests, as much as the reply before its own.
    const forkB = [...FORK_B.slice(0, -1), counter('fork-b', { usd: 3.4, out: 500 })]
    scan({ source: SOURCE, 'fork-a': FORK_A, 'fork-b': forkB })
    expect(saved()).toEqual({ usd: 4.9, estimate: 0 })
    scan({ 'fork-b': null })
    expect(saved()).toEqual({ usd: 4.9, estimate: 1 })
    scan({ 'fork-b': forkB })
    expect(saved()).toEqual({ usd: 4.9, estimate: 0 })
  })

  it('leaves forks whose shared start is known exact', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B })
    scan({ source: null })
    scan({ 'fork-a': null })
    expect(saved()).toEqual({ usd: 4.5, estimate: 0 })
  })
})

describe('cost recorded for only part of a session', () => {
  it('is marked when the counter began after replies nobody else counted', () => {
    scan({
      alpha: [
        session('alpha').prompt('p1', 0),
        session('alpha').turn('t1', 1, { tokens: output(100) }),
        session('alpha').turn('t2', 65, { tokens: output(300) }),
        counter('alpha', { usd: 3, out: 300, startMinute: 60 })
      ]
    })
    expect(lineages()).toEqual([{ id: 'alpha', usd: 3, estimate: 0, partial: 1 }])
  })

  it.each([
    ['is not marked when Megatron read the counter before it restarted', [], 0],
    [
      'is marked when replies came between that reading and the restart',
      [session('alpha').turn('unread', 30, { tokens: output(70) })],
      1
    ]
  ])('%s', (_name, unread, partial) => {
    const before = [
      session('alpha').prompt('p1', 0),
      session('alpha').turn('t1', 1, { tokens: output(100) })
    ]
    scan({ alpha: [...before, counter('alpha', { usd: 5, out: 100 })] })
    const after = [
      ...before,
      ...unread,
      session('alpha').turn('t2', 65, { tokens: output(50) }),
      counter('alpha', { usd: 1, out: 50, startMinute: 60 })
    ]
    for (let scans = 0; scans < 2; scans++) {
      scan({ alpha: after })
      expect(lineages()).toEqual([{ id: 'alpha', usd: 6, estimate: 0, partial }])
    }
  })

  it('is not marked for a fork whose earlier replies its source counted, even once that is gone', () => {
    const fork = [
      session('fork').prompt('p1', 0),
      session('fork').turn('t1', 1, { tokens: output(200) }),
      session('fork').turn('f1', 65, { tokens: output(300) }),
      counter('fork', { usd: 3, out: 300, startMinute: 60 })
    ]
    const both = [
      { id: 'fork', usd: 3, estimate: 0, partial: 0 },
      { id: 'source', usd: 2, estimate: 0, partial: 0 }
    ]
    scan({ source: SOURCE, fork })
    expect(lineages()).toEqual(both)
    scan({ source: null })
    expect(lineages()).toEqual(both)
  })
})

describe('two readings of one counter', () => {
  it('keep a token count the later one no longer records', () => {
    scan({ alpha: conversation('alpha', [['t1', 200]], { usd: 2, out: 200 }) })
    scan({ alpha: conversation('alpha', [['t1', 200]], { usd: 3, out: 0 }) })
    expect(lineages()).toEqual([{ id: 'alpha', usd: 3, estimate: 0, partial: 0 }])
    expect(archivedOutput()).toBe(200)
  })

  it('keep the larger one when only the smaller has a start time', () => {
    const unstamped = { ...counter('alpha', { usd: 5, out: 500 }), startTime: undefined }
    const reply = conversation('alpha', [['t1', 200]], { usd: 2, out: 200 })
    scan({ alpha: [...reply.slice(0, -1), unstamped] })
    scan({ alpha: reply })
    expect(lineages()).toEqual([{ id: 'alpha', usd: 5, estimate: 0, partial: 0 }])
    expect(total("SELECT COUNT(*) FROM history_costs WHERE counter_start <> ''")).toBe(1)
  })
})

describe('a reading without a start time', () => {
  it('says nothing about replies from before the counter began', () => {
    const records = [
      session('alpha').prompt('p1', 0),
      session('alpha').turn('t1', 1, { tokens: output(100) }),
      session('alpha').turn('t2', 65, { tokens: output(300) })
    ]
    const end = counter('alpha', { usd: 3, out: 300, startMinute: 60 })
    scan({ alpha: [...records, end] })
    scan({ alpha: [...records, { ...end, startTime: undefined }] })
    expect(lineages()).toEqual([{ id: 'alpha', usd: 3, estimate: 0, partial: 1 }])
  })
})

describe('archives an older Megatron wrote', () => {
  // v0.7.0 archived one exact token total for the lineage and no cost.
  const forgetCost = (): void =>
    archive.exec(`DELETE FROM history_costs; DELETE FROM history_model_costs;
      DELETE FROM history_turn_facts; DELETE FROM history_lineage_costs;
      DELETE FROM history_cost_shares`)

  it('keep their tokens when the source was deleted before the update', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B })
    forgetCost()
    scan({ source: null })
    expect(archivedOutput()).toBe(450)
    // What the source cost is gone for good, so the rest is a minimum.
    expect(lineages()).toEqual([{ id: 'fork-a', usd: 3.5, estimate: 1, partial: 1 }])
  })

  it('keep their tokens when every transcript was deleted before the update', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B })
    forgetCost()
    scan({ source: null, 'fork-a': null, 'fork-b': null })
    expect(archivedOutput()).toBe(450)
    expect(lineages()).toEqual([])
  })

  it.each([
    ['smaller', { usd: 1, out: 60 }],
    ['zeroed', { usd: 0, out: 0, startMinute: 60 }]
  ])('keep a larger total when the transcript now has a %s counter', (_name, end) => {
    scan({ alpha: conversation('alpha', [['t1', 100]], { usd: 2, out: 100 }) })
    forgetCost()
    scan({ alpha: conversation('alpha', [['t1', 100]], end) })
    scan()
    expect(archivedOutput()).toBe(100)
  })

  it('recover after an older version lowered a total on the same archive', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B })
    scan({ source: null })
    archive.exec("UPDATE history_models SET output_tokens = 350 WHERE session_id = 'fork-a'")
    scan()
    expect(archivedOutput()).toBe(450)
    expect(lineages()).toEqual([{ id: 'fork-a', usd: 4.5, estimate: 0, partial: 0 }])
  })
})

describe('cost over time', () => {
  it('places each response’s share under its model and skill, and keeps it after deletion', () => {
    const records: TranscriptRecord[] = [
      session('alpha').prompt('p1', 0),
      session('alpha').turn('t1', 1, { tokens: output(100) }),
      session('alpha').turn('t2', 2, {
        tokens: output(300),
        content: [skillUse('toolu_1', 'review')]
      })
    ]
    scan({ alpha: [...records, counter('alpha', { usd: 4, out: 400 })] })
    scan({ alpha: null })
    expect(
      archive
        .prepare(
          'SELECT session_id, skill_name, model, allocated_at, cost_usd FROM history_cost_shares ORDER BY allocated_at'
        )
        .all()
    ).toEqual([
      {
        session_id: 'alpha',
        skill_name: null,
        model: 'claude-opus-5',
        allocated_at: '2026-12-01T10:01:00.000Z',
        cost_usd: 1
      },
      {
        session_id: 'alpha',
        skill_name: 'review',
        model: 'claude-opus-5',
        allocated_at: '2026-12-01T10:02:00.000Z',
        cost_usd: 3
      }
    ])
  })
})
