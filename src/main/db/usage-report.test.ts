import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readProjectIdentity } from '../../shared/project-identity'
import { lastMonth, thisMonth, thisYear } from '../../shared/report-period'
import {
  CLAUDE_APP_CHATS_GROUP,
  type UsageReport,
  type UsageReportRequest
} from '../../shared/usage-report'
import { attachUsageArchive } from './known-calls'
import { applySchema } from './schema'
import { openUsageArchive } from './usage-archive'
import { getUsageReport } from './usage-report'

const NO_LINKS = readProjectIdentity({ locations: [], claudeCodeFolders: [] })
const at = (year: number, month: number, day: number, hour = 12): string =>
  new Date(year, month - 1, day, hour).toISOString()

let previousTimezone: string | undefined
let root: string
let index: Database.Database
let archive: Database.Database
let now: Date

beforeAll(() => {
  previousTimezone = process.env.TZ
  process.env.TZ = 'America/Chicago'
})
afterAll(() => {
  if (previousTimezone === undefined) delete process.env.TZ
  else process.env.TZ = previousTimezone
})
beforeEach(() => {
  now = new Date(2026, 10, 20, 12)
  root = mkdtempSync(join(tmpdir(), 'megatron-report-'))
  index = new Database(':memory:')
  applySchema(index)
  archive = openUsageArchive(join(root, 'usage-history.db'))
  attachUsageArchive(index, join(root, 'usage-history.db'))
})
afterEach(() => {
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

function observed(from: string, to = now.toISOString()): void {
  for (const table of ['history_coverage', 'history_transcript_coverage'])
    archive.prepare(`INSERT INTO ${table} VALUES (?, ?)`).run(from, to)
}
function prompts(typedAt: string, copies = 1, project = '/repo', isSlashCommand = 0): void {
  archive
    .prepare('INSERT INTO history_prompts VALUES (?, ?, ?, ?, ?)')
    .run('s', project, typedAt, isSlashCommand, copies)
}
function tokens(allocatedAt: string, input: number, project = '/repo', model = 'opus'): void {
  archive
    .prepare('INSERT INTO history_token_shares VALUES (?, ?, ?, ?, ?, 2, 3, 4)')
    .run('s', project, model, allocatedAt, input)
}
function session(id: string, startedAt: string, project = '/repo'): void {
  archive
    .prepare('INSERT INTO history_sessions VALUES (?, ?, ?, NULL, 1, 0)')
    .run(id, project, startedAt)
}
interface Cost {
  project?: string
  model?: string | null
  isPartial?: boolean
}
function cost(
  id: string,
  allocatedAt: string,
  usd: number,
  { project = '/repo', model = 'opus', isPartial = false }: Cost = {}
): void {
  session(id, allocatedAt, project)
  archive
    .prepare('INSERT INTO history_lineage_costs VALUES (?, ?, 0, 0, ?)')
    .run(id, usd, Number(isPartial))
  archive
    .prepare('INSERT INTO history_cost_shares VALUES (?, NULL, ?, ?, ?)')
    .run(id, model, allocatedAt, usd)
}
function response(id: string, invokedAt: string, effort: string | null, sessionId = 's'): void {
  archive
    .prepare("INSERT INTO history_turns VALUES (?, ?, ?, 'opus', ?, 0, 10, 0, 0)")
    .run(id, id, sessionId, invokedAt)
  archive.prepare('INSERT INTO history_turn_facts VALUES (?, ?, NULL, NULL)').run(id, effort)
}

const report = (request: Partial<UsageReportRequest> = {}, identity = NO_LINKS): UsageReport =>
  getUsageReport(
    index,
    identity,
    { period: thisMonth(now), groupBy: 'project', project: null, ...request },
    now
  )
const sumOf = (parts: Array<{ prompts: number | null }>): number =>
  parts.reduce((sum, part) => sum + (part.prompts ?? 0), 0)

describe('a report', () => {
  it('adds up what falls inside its local days, and nothing beside them', () => {
    observed(at(2026, 9, 1))
    prompts(at(2026, 11, 1, 0), 2)
    prompts(at(2026, 11, 20, 11), 3)
    prompts(new Date(new Date(2026, 10, 1).getTime() - 1).toISOString(), 50)
    prompts(at(2026, 11, 20, 13), 70)
    prompts(at(2026, 11, 2), 90, '/repo', 1)
    tokens(at(2026, 11, 1, 0), 10)
    tokens(at(2026, 12, 1, 0), 500)
    cost('a', at(2026, 11, 3), 1.5)
    expect(report()).toMatchObject({
      prompts: 5,
      tokens: { input: 10, output: 2, cacheRead: 3, cacheWrite: 4, total: 19 },
      cost: { usd: 1.5, hasPartialCost: false },
      isRunning: true,
      startAt: at(2026, 11, 1, 0)
    })
  })

  it('has the same sum in its groups and its days, through a change of the clocks', () => {
    observed(at(2026, 9, 1))
    for (let hour = 0; hour < 72; hour++)
      prompts(
        new Date(new Date(2026, 9, 31).getTime() + hour * 3_600_000).toISOString(),
        1,
        `/p${hour % 3}`
      )
    const october = report({ period: { kind: 'custom', from: '2026-10-31', to: '2026-11-02' } })
    expect(october.trend.map(({ key, prompts }) => [key, prompts])).toEqual([
      ['2026-10-31', 24],
      ['2026-11-01', 25],
      ['2026-11-02', 23]
    ])
    expect(sumOf(october.groups)).toBe(october.prompts)
    expect(sumOf(october.trend)).toBe(october.prompts)
  })

  it('has a bar for each month when it is long', () => {
    observed(at(2026, 1, 1, 0))
    prompts(at(2026, 2, 28, 23))
    const { trend, bucketSize } = report({ period: thisYear(now) })
    expect(bucketSize).toBe('month')
    expect(trend).toHaveLength(12)
    expect(trend[1]).toMatchObject({ key: '2026-02-01', prompts: 1 })
    expect(trend[10]).toMatchObject({ isRunning: true })
    expect(trend[11]).toMatchObject({ prompts: null, coverage: { prompts: 'future' } })
  })
})

describe('time that was not observed', () => {
  it('is unknown, while an observed day without use is zero', () => {
    observed(at(2026, 11, 10, 0))
    tokens(at(2026, 10, 1), 1)
    const { trend } = report()
    expect(trend[8]).toMatchObject({ prompts: null, tokens: null, cost: null })
    expect(trend[8].coverage).toEqual({
      prompts: 'unavailable',
      tokens: 'unavailable',
      responses: 'unavailable',
      cost: 'unavailable'
    })
    expect(trend[9]).toMatchObject({ prompts: 0, tokens: { total: 0 } })
  })

  it('leaves the total partial, with what is known in it', () => {
    observed(at(2026, 11, 10, 0))
    prompts(at(2026, 11, 2), 4)
    expect(report()).toMatchObject({ prompts: 4, tokens: null, coverage: { prompts: 'partial' } })
  })

  it('does not count what came after today’s last Scan as missing', () => {
    observed(at(2026, 9, 1), at(2026, 11, 20, 9))
    expect(report().coverage).toMatchObject({ prompts: 'available', responses: 'available' })
    now = new Date(2026, 10, 21, 12)
    expect(report().coverage).toMatchObject({ prompts: 'partial', responses: 'partial' })
  })

  it('includes every cost from before the first recorded one', () => {
    observed(at(2026, 9, 1))
    expect(report()).toMatchObject({
      cost: null,
      costSince: null,
      coverage: { cost: 'unavailable' }
    })
    cost('a', at(2026, 11, 5), 2)
    expect(report()).toMatchObject({
      cost: { usd: 2 },
      costSince: at(2026, 11, 5),
      coverage: { cost: 'partial', responses: 'available' },
      previous: { cost: null, coverage: { cost: 'unavailable' } }
    })
  })
})

describe('a session without a recorded counter', () => {
  beforeEach(() => {
    observed(at(2026, 9, 1))
    cost('priced', at(2026, 9, 2), 1)
    tokens(at(2026, 9, 2), 1)
    session('open', at(2026, 11, 5), '/b')
    response('1', at(2026, 11, 5), 'high', 'open')
    response('2', at(2026, 11, 7), 'high', 'open')
    prompts(at(2026, 11, 5), 1, '/b')
    prompts(at(2026, 11, 5), 1, '/a')
  })

  it('makes tokens and cost unknown where nothing else is recorded, never zero', () => {
    const { trend, groups, ...total } = report()
    expect(total).toMatchObject({ tokens: null, cost: null, sessionsWithoutCost: 1 })
    expect(trend[3]).toMatchObject({ tokens: { total: 0 }, cost: { usd: 0 } })
    for (const day of [4, 6]) expect(trend[day]).toMatchObject({ tokens: null, cost: null })
    expect(groups).toMatchObject([
      { key: '/a', tokens: { total: 0 }, cost: { usd: 0 } },
      { key: '/b', tokens: null, cost: null }
    ])
  })

  it('leaves the time between its responses alone', () => {
    expect(report().trend[5]).toMatchObject({ tokens: { total: 0 }, cost: { usd: 0 } })
    session('resumed', at(2026, 9, 5))
    response('3', at(2026, 11, 9), 'high', 'resumed')
    expect(report()).toMatchObject({
      sessionsWithoutCost: 2,
      previous: { sessionsWithoutCost: 0, tokens: { total: 0 }, cost: { usd: 0 } }
    })
  })

  it('is counted beside what is recorded, and keeps the time covered', () => {
    tokens(at(2026, 11, 6), 5)
    expect(report()).toMatchObject({
      tokens: { input: 5 },
      coverage: { tokens: 'available', cost: 'available' },
      previous: { sessionsWithoutCost: 0 }
    })
  })
})

it('covers no tokens from before the first recorded ones', () => {
  observed(at(2026, 9, 1))
  tokens(at(2026, 11, 5), 1)
  expect(report()).toMatchObject({
    coverage: { tokens: 'partial', responses: 'available' },
    previous: { tokens: null, coverage: { tokens: 'unavailable' } }
  })
})

describe('the groups', () => {
  beforeEach(() => observed(at(2026, 9, 1)))

  it('are projects, with their worktrees', () => {
    const repo = { id: 'r', path: '/repo', kind: 'repository' as const, label: 'repo' }
    const worktree = { id: 'w', path: '/tree', kind: 'repository' as const, linkedTo: 'r' }
    const identity = readProjectIdentity({
      locations: [repo, { ...worktree, label: 'tree' }] as never,
      claudeCodeFolders: []
    })
    prompts(at(2026, 11, 2), 1, '/repo')
    prompts(at(2026, 11, 2), 2, '/tree')
    tokens(at(2026, 9, 2), 1)
    tokens(at(2026, 11, 2), 5, '/other')
    expect(report({}, identity).groups).toMatchObject([
      { key: '/other', prompts: 0, tokens: { input: 5 } },
      { key: '/repo', prompts: 3, tokens: { total: 0 } }
    ])
  })

  it('are models, whose prompts are not recorded', () => {
    tokens(at(2026, 11, 2), 5, '/repo', 'haiku')
    tokens(at(2026, 11, 2), 50)
    cost('a', at(2026, 11, 2), 3)
    cost('b', at(2026, 11, 2), 1, { model: null })
    expect(report({ groupBy: 'model' }).groups).toMatchObject([
      { key: 'opus', prompts: null, tokens: { input: 50 }, cost: { usd: 3 } },
      { key: 'haiku', prompts: null, tokens: { input: 5 } },
      { key: 'unattributed', prompts: null, cost: { usd: 1 } }
    ])
  })

  it('are effort levels, which only responses have', () => {
    session('s', at(2026, 11, 1))
    response('1', at(2026, 11, 2), 'high')
    response('2', at(2026, 11, 2), 'high')
    response('3', at(2026, 11, 2), null)
    response('4', at(2026, 11, 2), 'a later level')
    response('5', at(2026, 10, 2), 'low')
    const { groups, responses, previous } = report({ groupBy: 'effort' })
    expect(groups).toEqual([
      {
        key: 'high',
        prompts: null,
        tokens: null,
        cost: null,
        responses: { count: 2, outputTokens: 20 }
      },
      {
        key: 'not_recorded',
        prompts: null,
        tokens: null,
        cost: null,
        responses: { count: 2, outputTokens: 20 }
      }
    ])
    expect(responses).toEqual({ count: 4, outputTokens: 40 })
    expect(previous.responses).toEqual({ count: 1, outputTokens: 10 })
  })

  it('have responses only by effort, because finding those takes longest', () => {
    session('s', at(2026, 11, 1))
    response('1', at(2026, 11, 2), 'high')
    expect(report({ groupBy: 'model' })).toMatchObject({
      responses: null,
      previous: { responses: null }
    })
  })

  it('have one row for every chat from the Claude app', () => {
    const chat = (suffix: string): string =>
      `C:\\Claude\\scratch-workspaces\\a\\b\\scratch-2026-11-02-${suffix}`
    prompts(at(2026, 11, 2), 2, chat('aa'))
    prompts(at(2026, 11, 2), 3, chat('bb'))
    cost('a', at(2026, 11, 2), 1, { project: chat('aa') })
    session('uncounted', at(2026, 11, 3), chat('bb'))
    prompts(at(2026, 11, 2), 1)
    expect(report().groups).toMatchObject([
      { key: CLAUDE_APP_CHATS_GROUP, prompts: 5, tokens: null, cost: { usd: 1 } },
      { key: '/repo', prompts: 1 }
    ])
  })

  it('past the limit are added together', () => {
    for (let project = 0; project < 130; project++) prompts(at(2026, 11, 2), 1, `/p${project}`)
    const { groups, others, prompts: total } = report()
    expect(groups).toHaveLength(100)
    expect(others).toMatchObject({ count: 30, prompts: 30 })
    expect(total).toBe(130)
  })
})

describe('one project', () => {
  it('leaves every other one out of every figure', () => {
    observed(at(2026, 9, 1))
    for (const [id, project] of [
      ['a', '/repo'],
      ['b', '/other']
    ]) {
      prompts(at(2026, 11, 2), 2, project)
      tokens(at(2026, 11, 2), 5, project)
      cost(id, at(2026, 11, 2), 3, { project })
      response(id, at(2026, 11, 2), 'high', id)
      session(`${id}-free`, at(2026, 11, 3), project)
    }
    expect(report({ project: '/repo', groupBy: 'effort' })).toMatchObject({
      prompts: 2,
      tokens: { input: 5 },
      cost: { usd: 3 },
      responses: { count: 1 },
      groups: [{ key: 'high', responses: { count: 1 } }],
      sessionsWithoutCost: 1,
      undated: null
    })
    expect(report()).toMatchObject({ prompts: 4, cost: { usd: 6 }, sessionsWithoutCost: 2 })
  })
})

it('finds a project under any path that leads to it, with all its continued work', () => {
  const entry = { kind: 'repository' as const }
  const identity = readProjectIdentity({
    locations: [
      { ...entry, id: 'r', path: '/repo' },
      { ...entry, id: 'w', path: '/tree', linkedTo: 'r' }
    ] as never,
    claudeCodeFolders: []
  })
  observed(at(2026, 9, 1))
  cost('end', at(2026, 11, 3), 2)
  session('start', at(2026, 11, 2), '/elsewhere')
  archive
    .prepare(
      "UPDATE history_sessions SET continued_in_session_id = 'end' WHERE session_id = 'start'"
    )
    .run()
  response('1', at(2026, 11, 2), 'high', 'start')
  response('2', at(2026, 11, 3), 'high', 'end')
  const ask = (project: string): UsageReport => report({ project, groupBy: 'effort' }, identity)
  expect(ask('/tree')).toMatchObject({ cost: { usd: 2 }, responses: { count: 2 } })
  expect(ask('/elsewhere')).toMatchObject({ responses: { count: 0 } })
})

describe('the period before', () => {
  it('ends where this one has got to', () => {
    observed(at(2026, 9, 1))
    prompts(at(2026, 10, 20, 11), 4)
    prompts(at(2026, 10, 20, 13), 9)
    expect(report().previous).toMatchObject({ prompts: 4, coverage: { prompts: 'available' } })
    expect(report({ period: lastMonth(now) })).toMatchObject({ prompts: 13, isRunning: false })
  })
})

it('names the usage that belongs to no time', () => {
  observed(at(2026, 9, 1))
  archive.prepare("INSERT INTO history_undated_tokens VALUES ('s', 'opus', 1, 2, 3, 4)").run()
  cost('a', at(2026, 11, 2), 3)
  archive.prepare('UPDATE history_lineage_costs SET total_cost_usd = 5').run()
  expect(report().undated).toEqual({ tokens: 10, costUsd: 2 })
})

it('says when a figure is a floor', () => {
  observed(at(2026, 9, 1))
  cost('a', at(2026, 11, 2), 3, { isPartial: true })
  cost('b', at(2026, 11, 3), 3, { project: '/other' })
  const { cost: total, groups } = report()
  expect(total).toMatchObject({ usd: 6, hasPartialCost: true })
  expect(groups.map(({ key, cost }) => [key, cost?.hasPartialCost])).toEqual([
    ['/other', false],
    ['/repo', true]
  ])
})
