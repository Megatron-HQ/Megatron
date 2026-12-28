import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CostStats, UsageOverview } from '../../shared/ipc'
import { readProjectIdentity } from '../../shared/project-identity'
import {
  skillUse,
  transcript,
  type Tokens,
  type TranscriptBuilder
} from '../ingest/fixtures/transcripts/build'
import { scanTranscripts } from '../ingest/transcript-scanner'
import { archiveUsageHistory } from '../ingest/usage-history'
import { grantPath, resetGrantedPaths } from '../permissions'
import { getUsageOverviewData } from '../usage-projects'
import { combineArchives } from './archive-merge'
import { attachUsageArchive, detachUsageArchive } from './known-calls'
import { applySchema } from './schema'
import { openUsageArchive } from './usage-archive'

const NOW = new Date('2026-12-01T14:00:00.000Z')
const identity = readProjectIdentity({ locations: [], claudeCodeFolders: [] })

let root: string
let index: Database.Database
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-known-costs-'))
  mkdirSync(join(root, 'projects', 'repo'), { recursive: true })
  grantPath(root)
  index = new Database(':memory:')
  applySchema(index)
  archive = openUsageArchive(join(root, 'usage-history.db'))
  attachUsageArchive(index, join(root, 'usage-history.db'))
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
}
const counter = (id: string, { usd, out, startMinute = 0 }: Counter): object =>
  session(id).costState({
    usd,
    startMinute,
    models: { 'claude-opus-5': { usd, tokens: output(out) } }
  })

// Replies by id and output tokens. A fork holds its source's replies under its own session id.
// Sessions with one start time and first record are forks of each other.
const conversation = (
  id: string,
  replies: Array<[string, number]>,
  end: Counter,
  startMinute = 0
): object[] => [
  session(id).prompt('p1', startMinute),
  ...replies.map(([uuid, out], position) =>
    session(id).turn(uuid, startMinute + position + 1, { tokens: output(out) })
  ),
  counter(id, { startMinute, ...end })
]
const other = (id: string, replies: Array<[string, number]>, end: Counter): object[] =>
  conversation(id, replies, end, 20)
const inFolder = (cwd: string, records: object[]): object[] =>
  records.map((record) => ('cwd' in record ? { ...record, cwd } : record))

type Files = Record<string, object[] | null>

// null deletes the transcript, as Claude Code's cleanup does.
function readTranscripts(files: Files): boolean {
  for (const [name, records] of Object.entries(files)) {
    const path = join(root, 'projects', 'repo', `${name}.jsonl`)
    mkdirSync(dirname(path), { recursive: true })
    rmSync(path, { force: true })
    if (records) writeFileSync(path, records.map((record) => JSON.stringify(record)).join('\n'))
  }
  return scanTranscripts(index, join(root, 'projects')).status === 'complete'
}
function save(transcriptsComplete = true): void {
  archiveUsageHistory(
    index,
    archive,
    { prompts: false, transcripts: true, transcriptsComplete },
    NOW
  )
}
const scan = (files: Files = {}): void => save(readTranscripts(files))

const overview = (): Omit<UsageOverview, 'scanComplete' | 'scanSummary'> =>
  getUsageOverviewData(index, archive, identity, NOW)
function cost(): CostStats {
  const stats = overview().cost
  if (stats === null) throw new Error('no cost')
  return stats
}
const dayUsd = (): number => cost().last24h.totalCostUsd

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

describe('after Claude Code deletes transcripts', () => {
  const agent = transcript('mixed', { version: '2.1.358', sidechain: true })
  const mixed: Files = {
    mixed: inFolder('/synthetic/other', [
      session('mixed').prompt('p1', 4),
      session('mixed').turn('m1', 5, {
        tokens: output(100),
        content: [skillUse('toolu_1', 'review')]
      }),
      session('mixed').turn('m2', 65, {
        tokens: output(300),
        model: 'claude-sonnet-5',
        effort: 'low'
      }),
      session('mixed').costState({
        usd: 5,
        startMinute: 4,
        models: {
          'claude-opus-5': { usd: 3, tokens: output(150) },
          'claude-sonnet-5': { usd: 1, tokens: output(300) }
        }
      })
    ]),
    'mixed/subagents/agent-1': [agent.prompt('g0', 6), agent.turn('g1', 7, { tokens: output(50) })],
    untracked: [
      session('untracked').prompt('p1', 30),
      session('untracked').turn('u1', 31, { effort: undefined })
    ]
  }

  it('shows the same cost, effort and skills as before', () => {
    const forks: Files = { source: SOURCE, 'fork-a': FORK_A, 'fork-b': FORK_B }
    scan({ ...forks, ...mixed })
    const before = overview()
    expect(before.cost?.last24h.totalCostUsd).toBeCloseTo(9.5, 9)
    expect(before.cost?.unusableSessionCount).toBe(1)
    expect(before.models.last24h.byEffort).toEqual([
      { effort: 'high', turnCount: 5, outputTokens: 600 },
      { effort: 'low', turnCount: 1, outputTokens: 300 },
      { effort: 'not_recorded', turnCount: 1, outputTokens: 0 }
    ])
    for (const deleted of [['source'], Object.keys({ ...forks, ...mixed })]) {
      scan(Object.fromEntries(deleted.map((name) => [name, null])))
      scan()
      expect(overview()).toEqual(before)
    }
  })

  it('splits the same total by project, by model, by day and by skill', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A, ...mixed })
    scan({ source: null, mixed: null })
    const { last24h, last7d } = cost()
    const sum = (rows: Array<{ costUsd: number }>): number =>
      rows.reduce((all, row) => all + row.costUsd, 0)
    expect(last24h.totalCostUsd).toBeCloseTo(8.5, 9)
    expect(sum(last24h.byModel)).toBeCloseTo(8.5, 9)
    expect(sum(last24h.byProject)).toBeCloseTo(8.5, 9)
    expect(sum(last24h.byHourChronological)).toBeCloseTo(8.5, 9)
    expect(sum(last7d.byDay)).toBeCloseTo(8.5, 9)
    expect(last24h.byProject.map((row) => row.project)).toEqual([
      '/synthetic/other',
      '/synthetic/repo'
    ])
    const { attribution, unpricedInvocationCount } = overview().skills.last24h
    expect(attribution.totalEstimatedCostCents).toBe(850)
    expect(attribution.rows.reduce((all, row) => all + row.estimatedCostCents, 0)).toBe(850)
    expect(unpricedInvocationCount).toBe(0)
  })
})

describe('readings the archive does not hold yet', () => {
  const first = other('alpha', [['x1', 100]], { usd: 1, out: 100 })
  const longer = other(
    'alpha',
    [
      ['x1', 100],
      ['x2', 100]
    ],
    { usd: 2.5, out: 200 }
  )
  const restarted = [
    session('alpha').prompt('p1', 20),
    session('alpha').turn('x1', 21, { tokens: output(100) }),
    session('alpha').turn('x2', 65, { tokens: output(50) }),
    counter('alpha', { usd: 0.5, out: 50, startMinute: 60 })
  ]
  const continued = [...SOURCE, session('source').continuedIn('next')]
  const next = conversation(
    'next',
    [
      ['t1', 200],
      ['n1', 100]
    ],
    { usd: 3, out: 300 }
  )

  const restartedSource = [
    session('source').prompt('p1', 0),
    session('source').turn('t1', 1, { tokens: output(200) }),
    session('source').turn('t2', 65, { tokens: output(50) }),
    counter('source', { usd: 0.5, out: 50, startMinute: 60 })
  ]

  // Forked from fork-a before it went on, so they share t1 and a1.
  const forkWentOn = [
    ...FORK_A.slice(0, -1),
    session('fork-a').turn('a2', 8, { tokens: output(70) }),
    counter('fork-a', { usd: 4.2, out: 420 })
  ]
  const last = [
    session('last').prompt('p1', 0),
    session('last').turn('t1', 1, { tokens: output(200) }),
    session('last').turn('a1', 2, { tokens: output(150) }),
    session('last').turn('l1', 9, { tokens: output(50) }),
    counter('last', { usd: 4, out: 400 })
  ]

  // Whatever the screen says before the archive step must be what it says after.
  it.each<[string, Files, Files, number]>([
    ['a new session', { source: SOURCE }, { alpha: first }, 3],
    ['a session that went on', { alpha: first }, { alpha: longer }, 2.5],
    ['a counter that restarted', { alpha: first }, { alpha: restarted }, 1.5],
    ['a new fork', { source: SOURCE, 'fork-a': FORK_A }, { 'fork-b': FORK_B }, 4.5],
    ['a continued session', { source: SOURCE }, { source: continued, next }, 3],
    ['a fork whose source is gone', { source: SOURCE, 'fork-a': FORK_A }, { source: null }, 3.5],
    [
      'a fork whose source went at once',
      { source: SOURCE },
      { source: null, 'fork-a': FORK_A },
      3.5
    ],
    [
      'a fork whose source restarted at once',
      { source: SOURCE },
      { source: restartedSource, 'fork-a': FORK_A },
      4
    ],
    [
      'a fork of a fork that went on',
      { source: SOURCE, 'fork-a': FORK_A },
      { 'fork-a': forkWentOn, last },
      4.7
    ],
    ['forks read together', {}, { source: SOURCE, 'fork-a': forkWentOn, last }, 4.7],
    ['nothing', { alpha: longer }, { alpha: first }, 2.5]
  ])('count once: %s', (_name, saved, unsaved, usd) => {
    scan(saved)
    readTranscripts(unsaved)
    expect(dayUsd()).toBeCloseTo(usd, 9)
    const responses = overview().models.last24h
    save()
    expect(dayUsd()).toBeCloseTo(usd, 9)
    expect(overview().models.last24h).toEqual(responses)
  })

  it.each<[string, Files, Files]>([
    [
      'a session continued in another folder',
      { source: SOURCE },
      { source: continued, next: inFolder('/synthetic/new', next) }
    ],
    [
      'a fork in another folder',
      { source: SOURCE },
      { 'fork-a': inFolder('/synthetic/new', FORK_A) }
    ],
    [
      'a fork in another folder whose source went at once',
      { source: SOURCE },
      { source: null, 'fork-a': inFolder('/synthetic/new', FORK_A) }
    ]
  ])('count under the same project as once archived: %s', (_name, saved, unsaved) => {
    scan(saved)
    readTranscripts(unsaved)
    const before = cost().last24h.byProject
    save()
    expect(before).toEqual(cost().last24h.byProject)
    expect(before.map((row) => row.project)).toContain('/synthetic/new')
  })

  // The two part when the source restarts, but only the archive step can split what is saved for both.
  it('leave saved cost under its project when a source restarts beside its fork', () => {
    scan({ source: SOURCE, 'fork-a': inFolder('/synthetic/new', FORK_A) })
    readTranscripts({ source: restartedSource })
    expect(cost().last24h.byProject).toEqual([
      { project: '/synthetic/new', costUsd: 3.5 },
      { project: '/synthetic/repo', costUsd: 0.5 }
    ])
  })

  // Without start times only the session a chain ends in counts, so nothing starts from the middle one.
  it('count a chain of continued sessions without start times like the archive does', () => {
    const unstamped = (
      id: string,
      replies: Array<[string, number]>,
      usd: number,
      next?: string
    ): object[] => [
      ...conversation(id, replies, { usd, out: usd * 100 }).slice(0, -1),
      { ...counter(id, { usd, out: usd * 100 }), startTime: undefined },
      ...(next ? [session(id).continuedIn(next)] : [])
    ]
    scan({ one: unstamped('one', [['t1', 100]], 1) })
    readTranscripts({
      one: unstamped('one', [['t1', 100]], 1, 'two'),
      two: unstamped('two', [['t2', 100]], 2, 'three'),
      three: unstamped('three', [['t3', 100]], 3)
    })
    expect(dayUsd()).toBeCloseTo(3, 9)
    save()
    expect(dayUsd()).toBeCloseTo(3, 9)
  })

  // Background requests make cost and output tokens disagree: t1 cost $2, t2 $5, the fork $1.
  it('start a fork from what its source had reached, not from what was archived', () => {
    scan({ source: SOURCE })
    const grown: Array<[string, number]> = [
      ['t1', 200],
      ['t2', 100]
    ]
    readTranscripts({
      source: conversation('source', grown, { usd: 7, out: 300 }),
      zfork: conversation('zfork', [...grown, ['f1', 300]], { usd: 8, out: 600 })
    })
    expect(dayUsd()).toBeCloseTo(8, 9)
    expect(cost().last24h.hasEstimatedCost).toBe(false)
  })

  it('place growth at the new replies even when a fork is read first', () => {
    const late: Array<[string, number]> = [['t1', 200]]
    scan({ source: conversation('source', late, { usd: 2, out: 200 }) })
    const withNew = (id: string, own: object[], usd: number, out: number): object[] => [
      session(id).prompt('p1', 0),
      session(id).turn('t1', 1, { tokens: output(200) }),
      session(id).turn('t2', 125, { tokens: output(100) }),
      ...own,
      counter(id, { usd, out })
    ]
    const hours = (): number[] =>
      cost().last24h.byHourChronological.flatMap(({ costUsd }) => (costUsd > 0 ? [costUsd] : []))
    readTranscripts({
      source: withNew('source', [], 3, 300),
      'a-fork': withNew(
        'a-fork',
        [session('a-fork').turn('f1', 185, { tokens: output(50) })],
        3.5,
        350
      )
    })
    expect(hours()).toEqual([2, 1, 0.5])
  })

  it('place what a session grew by at its new replies', () => {
    scan({ alpha: first })
    readTranscripts({ alpha: longer })
    expect(
      cost().last24h.byHourChronological.flatMap(({ costUsd }) => (costUsd > 0 ? [costUsd] : []))
    ).toEqual([2.5])
    const { attribution } = overview().skills.last24h
    expect(attribution).toMatchObject({ totalEstimatedCostCents: 250, trackedSessionCount: 1 })
  })

  it('are saved by a partial scan without being counted twice', () => {
    readTranscripts({ source: SOURCE, alpha: first })
    save(false)
    save(false)
    expect(dayUsd()).toBe(3)
    expect(cost().pricedSessionCount).toBe(2)
  })
})

describe('archives and backups', () => {
  // Shipped before v0.7.1: tokens, but neither cost nor what a response ran as.
  const forgetCost = (): void =>
    archive.exec(`DELETE FROM history_costs; DELETE FROM history_model_costs;
      DELETE FROM history_turn_facts; DELETE FROM history_lineage_costs;
      DELETE FROM history_cost_shares`)

  const emptyArchive = (): void => {
    const tables = archive
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'history_%'`)
      .pluck()
      .all() as string[]
    archive.exec(tables.map((table) => `DELETE FROM ${table}`).join(';'))
  }

  it('from before cost was kept show what the transcripts still say', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A })
    forgetCost()
    expect(dayUsd()).toBe(3.5)
    expect(overview().models.last24h.byEffort).toMatchObject([{ effort: 'high', turnCount: 2 }])
  })

  it('never turn cost or effort that was lost into zero', () => {
    scan({ source: SOURCE, alpha: other('alpha', [['x1', 10]], { usd: 1, out: 10 }) })
    forgetCost()
    scan({ source: null })
    expect(cost()).toMatchObject({ pricedSessionCount: 1, preTrackingSessionCount: 1 })
    expect(overview().models.last24h.byEffort).toMatchObject([
      { effort: 'high', turnCount: 1 },
      { effort: 'not_recorded', turnCount: 1 }
    ])
    scan({ alpha: null })
    forgetCost()
    expect(overview().cost).toBeNull()
  })

  it('add a restored backup once', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A })
    const before = overview()
    const backupPath = join(root, 'backup.db')
    archive.prepare('VACUUM INTO ?').run(backupPath)
    const backup = new Database(backupPath)
    emptyArchive()
    readTranscripts({ source: null, 'fork-a': null })
    expect(overview().cost).toBeNull()
    for (let restores = 0; restores < 2; restores++) {
      combineArchives(archive, backup, NOW)
      expect(overview().cost).toEqual(before.cost)
      expect(overview().models).toEqual(before.models)
    }
    backup.close()
  })

  // v0.7.1 counted m1 for middle and for last: $5.20 as exact, where $4.20 is right.
  it.each<[string, Files, number]>([
    ['corrected while a transcript shows what forks share', {}, 4.2],
    ['called an estimate once none does', { source: null, middle: null, last: null }, 5.2]
  ])('from v0.7.1 that count a reply twice are %s', (_how, deleted, usd) => {
    const shared: Array<[string, number]> = [
      ['t1', 200],
      ['m1', 100]
    ]
    scan({
      source: SOURCE,
      middle: conversation('middle', [...shared, ['m2', 70]], { usd: 3.7, out: 370 }),
      last: conversation('last', [...shared, ['l1', 50]], { usd: 3.5, out: 350 })
    })
    const backupPath = join(root, 'v071.db')
    archive.prepare('VACUUM INTO ?').run(backupPath)
    const backup = new Database(backupPath)
    backup.exec(`UPDATE history_costs SET inherited_cost_usd = 2, is_estimate = 0
        WHERE session_id IN ('middle', 'last');
      UPDATE history_model_costs SET inherited_cost_usd = 2, inherited_output_tokens = 200
        WHERE session_id IN ('middle', 'last');
      UPDATE history_models SET output_tokens = 520 WHERE session_id = 'middle'`)
    emptyArchive()
    readTranscripts(deleted)
    combineArchives(archive, backup, NOW)
    backup.close()
    for (let scans = 0; scans < 3; scans++) {
      scan()
      expect(dayUsd()).toBeCloseTo(usd, 9)
      expect(cost().last24h.hasEstimatedCost).toBe(true)
    }
  })

  // v0.7.0 does not know the cost tables, so undoing a restore there leaves their rows behind.
  it('ignore cost left behind for a session the archive no longer holds', () => {
    scan({ source: SOURCE, alpha: other('alpha', [['x1', 10]], { usd: 1, out: 10 }) })
    readTranscripts({ source: null })
    archive.exec("DELETE FROM history_sessions WHERE session_id = 'source'")
    expect(dayUsd()).toBe(1)
  })

  it('are not needed: without one the index is read alone', () => {
    scan({ source: SOURCE, 'fork-a': FORK_A })
    const { cost: attached, models } = overview()
    detachUsageArchive(index)
    expect(overview()).toMatchObject({ cost: attached, models })
    readTranscripts({ source: null, 'fork-a': null })
    expect(overview().cost).toBeNull()
  })
})

describe('cost recorded for only part of a session', () => {
  const late = [
    session('late').prompt('p1', 0),
    session('late').turn('l1', 1, { tokens: output(100) }),
    session('late').turn('l2', 125, { tokens: output(300) }),
    counter('late', { usd: 3, out: 300, startMinute: 120 })
  ]
  const partialHours = (): boolean[] =>
    cost()
      .last24h.byHourChronological.filter((hour) => hour.costUsd > 0)
      .map((hour) => hour.hasPartialCost)

  it.each([
    ['saved', () => save()],
    ['not saved yet', () => undefined],
    ['read without an archive', () => detachUsageArchive(index)]
  ])('is a floor wherever it counts, when %s', (_name, step) => {
    const whole = conversation(
      'whole',
      [
        ['w1', 10],
        ['w2', 10]
      ],
      { usd: 1, out: 20 },
      80
    )
    readTranscripts({ late, whole })
    step()
    expect(cost().last24h.hasPartialCost).toBe(true)
    expect(partialHours()).toEqual([true, false, true])
    expect(overview().skills.last24h.attribution.hasPartialCost).toBe(true)
  })

  it('is never rounded up in the skills total', () => {
    scan({
      late: [...late.slice(0, -1), counter('late', { usd: 1.996, out: 300, startMinute: 120 })]
    })
    const { totalEstimatedCostCents, rows } = overview().skills.last24h.attribution
    expect(totalEstimatedCostCents).toBe(199)
    expect(rows.reduce((all, row) => all + row.estimatedCostCents, 0)).toBe(199)
  })

  it('is told apart from an estimate, which may be too high', () => {
    scan({ late })
    expect(overview().skills.last24h.attribution.hasEstimatedCost).toBe(false)
    scan({ 'fork-a': FORK_A, 'fork-b': FORK_B })
    const both = { hasPartialCost: true, hasEstimatedCost: true }
    expect(cost().last24h).toMatchObject(both)
    expect(overview().skills.last24h.attribution).toMatchObject(both)
  })

  it('does not mark windows it adds nothing to', () => {
    scan({ source: SOURCE })
    expect(cost().last24h.hasPartialCost).toBe(false)
    expect(overview().skills.last24h.attribution.hasPartialCost).toBe(false)
  })
})

it('dates cost history from the first session with a recorded cost', () => {
  const early = [session('early').prompt('p1', -600), session('early').turn('e1', -599)]
  scan({ early, source: SOURCE })
  const expected = { trackedSince: '2026-12-01T10:00:00.000Z', preTrackingSessionCount: 1 }
  expect(cost()).toMatchObject(expected)
  scan({ early: null, source: null })
  expect(cost()).toMatchObject(expected)
})

it.each([
  ['saved', () => save()],
  ['read without an archive', () => detachUsageArchive(index)]
])('does not date it from a continued session without a recorded cost, when %s', (_how, step) => {
  readTranscripts({
    early: [
      session('early').prompt('p1', -600),
      session('early').turn('e1', -599),
      session('early').continuedIn('source')
    ],
    source: SOURCE
  })
  step()
  expect(cost()).toMatchObject({
    trackedSince: '2026-12-01T10:00:00.000Z',
    preTrackingSessionCount: 1,
    unusableSessionCount: 0
  })
})

it('dates it from a continued session whose own cost was recorded', () => {
  const early = conversation('early', [['e1', 100]], { usd: 1, out: 100 }, -600)
  scan({ early: [...early, session('early').continuedIn('source')], source: SOURCE })
  expect(cost().trackedSince).toBe('2026-12-01T00:00:00.000Z')
})

it('shows an effort level this version does not know as not recorded', () => {
  scan({ source: SOURCE })
  scan({ source: null })
  archive.exec("UPDATE history_turn_facts SET effort = 'ultra'")
  expect(overview().models.last24h.matrix).toMatchObject([
    { byEffort: { high: 0, not_recorded: 1 }, total: 1 }
  ])
})

describe('totals an older version left behind', () => {
  // Megatron before v0.7.1 changes sessions but not the cost tables it doesn't know.
  it('are not added beside the lineage a session now belongs to', () => {
    scan({ source: SOURCE, alpha: other('alpha', [['x1', 100]], { usd: 1, out: 100 }) })
    archive.exec(
      "UPDATE history_sessions SET continued_in_session_id = 'alpha' WHERE session_id = 'source'"
    )
    index.exec('DELETE FROM cost_lineage; DELETE FROM lineage_cost')
    expect(cost().totalTrackedCostUsd).toBe(1)
  })

  it('do not break the overview when no session is usable', () => {
    scan({ source: SOURCE })
    archive.exec('UPDATE history_sessions SET has_totals = 0')
    index.exec('DELETE FROM cost_lineage; DELETE FROM lineage_cost')
    expect(overview().cost).toBeNull()
  })
})
