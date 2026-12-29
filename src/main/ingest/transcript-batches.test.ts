import Database from 'better-sqlite3'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applySchema } from '../db/schema'
import { grantPath, resetGrantedPaths } from '../permissions'
import {
  mcpUse,
  OPUS,
  skillUse,
  transcript,
  type TranscriptRecord
} from './fixtures/transcripts/build'
import { scanTranscripts } from './transcript-scanner'

const EVERY_SESSION = 1 // byte: each session fills a batch on its own
const INDEX_TABLES = [
  'sessions_meta',
  'turn_usage',
  'session_turn',
  'session_call',
  'skill_invocations',
  'mcp_tool_calls',
  'session_cost',
  'session_model_cost',
  'cost_lineage',
  'lineage_cost',
  'lineage_model_cost',
  'session_skill_cost',
  'timed_skill_cost'
]

let root: string
let projects: string
const databases: Database.Database[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-transcript-batches-'))
  projects = join(root, 'projects')
  grantPath(root)
})

afterEach(() => {
  for (const database of databases.splice(0)) database.close()
  resetGrantedPaths()
  rmSync(root, { recursive: true, force: true })
})

function newIndex(): Database.Database {
  const database = new Database(':memory:')
  applySchema(database)
  databases.push(database)
  return database
}

function write(project: string, sessionId: string, records: TranscriptRecord[]): void {
  mkdirSync(join(projects, project), { recursive: true })
  writeFileSync(
    join(projects, project, `${sessionId}.jsonl`),
    records.map((record) => JSON.stringify(record)).join('\n')
  )
}

// Every session replays one shared response, as a fork does, and adds calls and cost of its own.
function writeSession(project: string, sessionId: string, output = 20): void {
  const build = transcript(sessionId, { version: '2.1.346' })
  write(project, sessionId, [
    build.prompt(`${sessionId}-prompt`, 0),
    build.turn('shared-turn', 1, { messageId: 'shared-message' }),
    build.turn(`${sessionId}-turn`, 2, {
      messageId: `${sessionId}-message`,
      tokens: [10, output, 0, 0],
      content: [
        skillUse(`${sessionId}-skill`, 'review'),
        mcpUse(`${sessionId}-mcp`, 'server__tool')
      ]
    }),
    build.costState({
      usd: output,
      startMinute: 0,
      models: { [OPUS]: { usd: output, tokens: [10, output, 0, 0] } }
    })
  ])
}

const NAMES = ['a', 'b', 'c', 'd', 'e', 'f']
const writeHistory = (): void => {
  NAMES.forEach((name, index) => writeSession(`project-${index % 2}`, name, 20 + index))
}

const contents = (database: Database.Database): Record<string, string[]> =>
  Object.fromEntries(
    INDEX_TABLES.map((table) => [
      table,
      database
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .map((row) => JSON.stringify({ ...(row as Record<string, unknown>), id: undefined }))
        .sort()
    ])
  )

const sessionIds = (database: Database.Database): string[] =>
  database
    .prepare('SELECT session_id FROM sessions_meta ORDER BY session_id')
    .pluck()
    .all() as string[]

// A stopped worker rolls back its open transaction, just as a throw does.
const stopAfter = (steps: number): (() => void) => {
  let taken = 0
  return () => {
    if (++taken > steps) throw new Error('stopped')
  }
}

describe('a transcript scan stopped partway', () => {
  it('keeps the new sessions it read, and a later scan ends as if it had never stopped', () => {
    writeHistory()
    const uninterrupted = newIndex()
    expect(scanTranscripts(uninterrupted, projects).status).toBe('complete')
    const kept = new Set<number>()

    for (let steps = 1; steps <= NAMES.length; steps++) {
      const database = newIndex()
      expect(() =>
        scanTranscripts(database, projects, undefined, {
          batchBytes: EVERY_SESSION,
          onStep: stopAfter(steps)
        })
      ).toThrow('stopped')
      kept.add(sessionIds(database).length)
      expect(scanTranscripts(database, projects).status).toBe('complete')
      expect(contents(database)).toEqual(contents(uninterrupted))
    }

    expect(Math.max(...kept)).toBeGreaterThan(Math.min(...kept))
    expect(Math.max(...kept)).toBeGreaterThanOrEqual(NAMES.length - 1)
  })

  it('holds small sessions back until a batch is full', () => {
    writeHistory()
    const database = newIndex()
    expect(() =>
      scanTranscripts(database, projects, undefined, { onStep: stopAfter(NAMES.length - 1) })
    ).toThrow('stopped')
    expect(sessionIds(database)).toEqual([])
  })

  it('leaves changed and deleted sessions as they were', () => {
    writeHistory()
    const database = newIndex()
    scanTranscripts(database, projects)
    const before = contents(database)
    writeSession('project-0', 'a', 500)
    writeSession('project-0', 'c', 600)
    rmSync(join(projects, 'project-1', 'b.jsonl'))

    for (let steps = 1; steps <= NAMES.length; steps++) {
      expect(() =>
        scanTranscripts(database, projects, undefined, {
          batchBytes: EVERY_SESSION,
          onStep: stopAfter(steps)
        })
      ).toThrow('stopped')
      expect(contents(database)).toEqual(before)
    }

    expect(scanTranscripts(database, projects).status).toBe('complete')
    const fresh = newIndex()
    scanTranscripts(fresh, projects)
    expect(contents(database)).toEqual(contents(fresh))
  })
})

describe('a transcript scan in batches', () => {
  it('reads a session stored in two project folders as one, as a single batch does', () => {
    writeHistory()
    writeSession('project-9', 'a', 900)
    const build = transcript('a', { version: '2.1.346' })
    write('project-9', 'a', [
      build.prompt('a-prompt', 0),
      build.turn('a-only-in-copy', 3, { messageId: 'a-copy-message' })
    ])
    const single = newIndex()
    scanTranscripts(single, projects)
    const batched = newIndex()
    scanTranscripts(batched, projects, undefined, { batchBytes: EVERY_SESSION })

    expect(
      single
        .prepare(
          `SELECT source_uuid FROM turn_usage WHERE source_uuid LIKE 'a-%' ORDER BY source_uuid`
        )
        .pluck()
        .all()
    ).toEqual(['a-only-in-copy', 'a-turn'])
    expect(contents(batched)).toEqual(contents(single))
    const first = contents(single)
    scanTranscripts(single, projects)
    scanTranscripts(batched, projects, undefined, { batchBytes: EVERY_SESSION })
    expect(contents(single).turn_usage).toEqual(first.turn_usage)
    expect(contents(batched)).toEqual(contents(single))
  })

  it('brings back a response whose owner was deleted from a session read in an earlier batch', () => {
    writeSession('project-0', 'a')
    const database = newIndex()
    scanTranscripts(database, projects)
    rmSync(join(projects, 'project-0', 'a.jsonl'))
    writeSession('project-0', 'b')
    scanTranscripts(database, projects, undefined, { batchBytes: EVERY_SESSION })

    expect(
      database
        .prepare('SELECT source_uuid, session_id FROM turn_usage ORDER BY source_uuid')
        .raw()
        .all()
    ).toEqual([
      ['b-turn', 'b'],
      ['shared-turn', 'b']
    ])
  })

  it('reports a step for every transcript it looks at, unchanged ones included', () => {
    writeHistory()
    const database = newIndex()
    scanTranscripts(database, projects)
    let steps = 0
    scanTranscripts(database, projects, undefined, { onStep: () => steps++ })
    expect(steps).toBeGreaterThanOrEqual(NAMES.length)
  })
})
