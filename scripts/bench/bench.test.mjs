import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import Database from 'better-sqlite3'
import { ageArchive, copiedColumnSql } from './age-archive.mjs'
import budgets from './budgets.json' with { type: 'json' }
import { SIZES, appendTurn, createRandom, deleteTranscript, generateFixture } from './generate.mjs'
import { failureKind, overBudget, toMarkdown } from './report.mjs'
import { STEADY_SPREAD, median, repeat, summarize } from './statistics.mjs'

const TINY = {
  sessions: 60,
  repos: 3,
  nested: 1,
  worktrees: 1,
  folders: 20,
  skills: 3,
  servers: 2
}

function withFolder(body) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'megatron-bench-test-')))
  try {
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// Every file under a folder, with the folder's own path taken out of names and contents.
function contents(root) {
  const spellings = [root, JSON.stringify(root).slice(1, -1)]
  return Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [
        relative(root, path).split(sep).join('/'),
        spellings.reduce(
          (text, spelling) => text.replaceAll(spelling, ''),
          readFileSync(path, 'utf8')
        )
      ])
  )
}

const recordsOf = (path) =>
  readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })

test('the same seed writes the same data and another seed does not', () => {
  const first = withFolder((root) => (generateFixture(root, TINY, 1), contents(root)))
  const again = withFolder((root) => (generateFixture(root, TINY, 1), contents(root)))
  const other = withFolder((root) => (generateFixture(root, TINY, 2), contents(root)))
  assert.deepEqual(again, first)
  assert.notDeepEqual(other, first)
})

test('the generator counts each response and call once, however many files repeat it', () => {
  withFolder((root) => {
    const { counts, config } = generateFixture(root, TINY)
    const files = readdirSync(join(config, 'projects'), { recursive: true })
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => join(config, 'projects', name))
    const records = files.flatMap(recordsOf)
    const blocks = records.flatMap(({ message }) =>
      Array.isArray(message?.content) ? message.content : []
    )
    const responses = records.filter(({ type }) => type === 'assistant')
    const distinct = (values) => new Set(values).size
    assert.equal(distinct(responses.map(({ message }) => message.id)), counts.turns)
    assert.ok(responses.length > counts.turns, 'forks repeat their source')
    assert.equal(
      distinct(blocks.filter(({ name }) => name?.startsWith('mcp__')).map(({ id }) => id)),
      counts.mcpCalls
    )
    assert.equal(files.filter((path) => !path.includes('subagents')).length, counts.sessions)
    assert.equal(files.length - counts.sessions, counts.agentRuns)
    assert.ok(counts.agentRuns > 0, 'some sessions have subagents')
    assert.ok(records.some(({ type }) => type === 'continued-in'))
  })
})

test('a transcript can grow and be deleted with its subagents', () => {
  withFolder((root) => {
    const { transcripts } = generateFixture(root, TINY)
    const [first] = transcripts
    const before = recordsOf(first.path).length
    appendTurn(first, 1)
    assert.equal(recordsOf(first.path).length, before + 2)
    deleteTranscript(first)
    assert.throws(() => readFileSync(first.path))
  })
})

test('random numbers stay inside their range', () => {
  const random = createRandom(7)
  for (let count = 0; count < 1_000; count++) {
    const value = random.integer(3, 5)
    assert.ok(value >= 3 && value <= 5)
  }
})

test('an aged archive repeats its rows with new ids and earlier dates', () => {
  const archive = new Database(':memory:')
  try {
    archive.exec(`
      CREATE TABLE history_sessions (session_id TEXT PRIMARY KEY, project TEXT, started_at TEXT,
        continued_in_session_id TEXT);
      CREATE TABLE history_costs (session_id TEXT, counter_start TEXT);
      CREATE TABLE history_coverage (start_at TEXT PRIMARY KEY, end_at TEXT);
      CREATE TABLE history_token_shares (session_id TEXT, allocated_at TEXT);
      INSERT INTO history_sessions VALUES ('a', '/p', '2026-12-01T10:00:00.250Z', 'b');
      INSERT INTO history_sessions VALUES ('b', '/p', '2026-12-01T11:00:00.000Z', NULL);
      INSERT INTO history_costs VALUES ('a', '');
      INSERT INTO history_coverage VALUES ('x', 'y');
      INSERT INTO history_token_shares VALUES ('a', 'x');`)
    assert.equal(ageArchive(archive, 2, ['history_token_shares']), 6)
    assert.deepEqual(
      archive.prepare("SELECT * FROM history_sessions WHERE session_id = 'a~1'").get(),
      {
        session_id: 'a~1',
        project: '/p',
        started_at: '2026-11-01T10:00:00.250Z',
        continued_in_session_id: 'b~1'
      }
    )
    assert.equal(
      archive
        .prepare("SELECT continued_in_session_id FROM history_sessions WHERE session_id = 'b~2'")
        .pluck()
        .get(),
      null
    )
    const count = (table) => archive.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()
    assert.equal(
      archive.prepare("SELECT COUNT(*) FROM history_costs WHERE counter_start = ''").pluck().get(),
      3
    )
    assert.equal(count('history_coverage'), 1)
    assert.equal(count('history_token_shares'), 1)
  } finally {
    archive.close()
  }
})

test('a column the archive copy does not know stops it', () => {
  assert.throws(
    () => copiedColumnSql('history_turns', 'something_new'),
    /history_turns.something_new/
  )
})

test('medians and spread describe the samples', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([4, 1, 2, 3]), 2.5)
  assert.throws(() => median([]))
  assert.deepEqual(summarize([100, 90, 120]), {
    median: 100,
    min: 90,
    max: 120,
    spread: 0.15,
    runs: 3
  })
})

test('an unsteady measurement is repeated, but not without end', async () => {
  const steady = await repeat((run) => 100 + run, 3)
  assert.equal(steady.length, 3)
  const settles = await repeat((run) => [100, 200, 100, 100, 100, 100][run], 3)
  assert.ok(settles.length > 3)
  const never = await repeat((run) => (run % 2 === 0 ? 1 : 100), 3)
  assert.equal(never.length, 6)
  assert.ok(summarize(never).spread > STEADY_SPREAD)
})

const summary = (ms) => summarize([ms, ms, ms])
const result = {
  size: 'small',
  fixture: {
    sessions: 100,
    turns: 1_000,
    skillCalls: 10,
    mcpCalls: 20,
    agentRuns: 5,
    transcriptsMb: 5,
    archivedSessions: 1_200
  },
  runtime: { electron: '1' },
  limits: { idleMs: 60_000, totalMs: 600_000, heapMb: 384 },
  load: {
    before: { cpuBusy: 0.5, freeMemoryMb: 1 },
    after: { cpuBusy: 0.1, freeMemoryMb: 1 }
  },
  scans: { first: { wallMs: summary(900), sources: { archiveTokens: summary(80) } } },
  queries: { new: { skillsList: summary(5) }, oldArchive: { skillsList: summary(50) } },
  memory: {
    first: { heapMb: 10, memoryMb: 20 },
    oldArchive: { heapMb: 30, memoryMb: 40 }
  },
  databases: {
    new: { indexMb: 1, archiveMb: 1, walMb: 1 },
    oldArchive: { indexMb: 1, archiveMb: 9, walMb: 1 }
  }
}
const machine = { label: 'Test', cpu: 'CPU', cores: 1, memoryGb: 1, commit: 'abc' }

test('a report names what is over budget and when the computer was busy', () => {
  const limits = { small: { 'scan.first': 800, 'query.oldArchive.skillsList': 60 } }
  assert.deepEqual(overBudget(result, limits), [
    { label: 'First scan', medianMs: 900, budgetMs: 800 }
  ])
  const markdown = toMarkdown({ machine, results: [result] }, limits)
  assert.match(markdown, /First scan \| 900 ms .* 800 ms \*\*over\*\*/)
  assert.match(markdown, /Not quiet enough for a baseline/)
  assert.deepEqual(overBudget({ ...result, size: 'large' }, limits), [])
})

test('a failed scan is reported by its kind, never by a message that could hold a path', () => {
  const outOfMemory = 'Worker terminated due to reaching memory limit: JS heap out of memory'
  assert.equal(failureKind(outOfMemory), 'out of memory')
  assert.equal(failureKind("ENOENT: open '/invented/home/index.db'"), 'unexpected error')
})

test('a report says when an old archive stopped the scan', () => {
  const stopped = {
    ...result,
    memory: { first: result.memory.first },
    oldArchiveError: 'No memory'
  }
  assert.match(
    toMarkdown({ machine, results: [stopped] }, {}),
    /10\.0 MB \| scan failed: No memory/
  )
})

test('a limits report names what the scan could not finish', () => {
  const probe = {
    limit: 50_000,
    sessions: 0,
    indexedSessions: 0,
    wallMs: 900,
    heapMb: 10,
    issues: ['source_unavailable', 'source_unavailable'],
    failed: [],
    partial: ['scanSkills']
  }
  const { runtime, limits, load } = result
  const probes = { discoveryFolders: probe }
  const report = { machine, results: [{ size: 'limits', runtime, limits, load, probes }] }
  assert.match(toMarkdown(report, {}), /\| source_unavailable, scanSkills partial \|/)
})

test('docs/performance.md states the budgets the command checks', () => {
  const file = readFileSync(join(import.meta.dirname, '../../docs/performance.md'), 'utf8')
  const doc = file.split('\n## Budgets\n')[1].split('\n## ')[0]
  const rows = doc
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()))
  for (const [size, limits] of Object.entries(budgets)) {
    const column = rows[0].indexOf(`${SIZES[size].sessions.toLocaleString('en-US')} sessions`)
    assert.ok(column > 0, `${size} has a column`)
    for (const [key, ms] of Object.entries(limits)) {
      const row = rows.find((cells) => cells.includes(`\`${key}\``))
      assert.equal(row?.[column], ms.toLocaleString('en-US'), `${size} ${key}`)
    }
  }
})
