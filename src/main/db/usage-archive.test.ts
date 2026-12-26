import Database from 'better-sqlite3'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openUsageArchive, usageArchiveFilename } from './usage-archive'

// The archive outlives Claude Code's ~30-day history.jsonl retention, so it can never be rebuilt.
// This is the shape every archive written so far has. Changes must be additive (new tables, or a
// guarded nullable/defaulted ADD COLUMN); see "usage-history.db is additive-only" in
// docs/data-model.md. Never edit this literal to make a test pass.
const SHIPPED_ARCHIVE_DDL = `
  CREATE TABLE history_prompts (
    session_id TEXT NOT NULL, project TEXT NOT NULL, typed_at TEXT NOT NULL,
    is_slash_command INTEGER NOT NULL, copies INTEGER NOT NULL,
    PRIMARY KEY(session_id, project, typed_at, is_slash_command)
  );
  CREATE TABLE history_coverage (start_at TEXT PRIMARY KEY, end_at TEXT NOT NULL);
  CREATE TABLE history_sessions (
    session_id TEXT PRIMARY KEY, project TEXT NOT NULL, started_at TEXT NOT NULL,
    continued_in_session_id TEXT, has_totals INTEGER NOT NULL, is_zeroed INTEGER NOT NULL
  );
  CREATE TABLE history_models (
    session_id TEXT NOT NULL, model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL, cache_creation_tokens INTEGER NOT NULL,
    PRIMARY KEY(session_id, model)
  );
  CREATE TABLE history_turns (
    logical_turn_key TEXT PRIMARY KEY, source_uuid TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL, model TEXT NOT NULL, invoked_at TEXT NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL, cache_creation_tokens INTEGER NOT NULL
  );
  CREATE TABLE history_token_shares (
    session_id TEXT NOT NULL, project TEXT NOT NULL, model TEXT NOT NULL, allocated_at TEXT NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL, cache_creation_tokens INTEGER NOT NULL
  );
  CREATE TABLE history_undated_tokens (
    session_id TEXT NOT NULL, model TEXT NOT NULL,
    input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL, cache_creation_tokens INTEGER NOT NULL
  );
  CREATE TABLE history_plugin_skills (
    plugin_name TEXT NOT NULL, skill_name TEXT NOT NULL, first_seen_at TEXT NOT NULL,
    PRIMARY KEY(plugin_name, skill_name)
  );
  CREATE TABLE history_skill_invocations (
    source_uuid TEXT PRIMARY KEY, session_id TEXT NOT NULL, project TEXT NOT NULL,
    skill_name TEXT NOT NULL, invoked_at TEXT NOT NULL, trigger_type TEXT NOT NULL,
    agent_id TEXT
  );
  CREATE TABLE history_mcp_calls (
    tool_use_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, cwd TEXT, project TEXT NOT NULL,
    qualified_name TEXT NOT NULL, invoked_at TEXT NOT NULL, agent_id TEXT,
    is_error INTEGER, is_denied INTEGER, result_chars INTEGER, result_images INTEGER
  );
  CREATE TABLE history_transcript_coverage (start_at TEXT PRIMARY KEY, end_at TEXT NOT NULL);
`

// Frozen like the literal above from the first version that keeps cost (#126).
const SHIPPED_COST_DDL = `
  CREATE TABLE history_costs (
    session_id TEXT NOT NULL, counter_start TEXT NOT NULL,
    total_cost_usd REAL NOT NULL, inherited_cost_usd REAL NOT NULL, parent_session_id TEXT,
    has_unknown_model_cost INTEGER NOT NULL, is_estimate INTEGER NOT NULL,
    is_partial INTEGER NOT NULL, PRIMARY KEY(session_id, counter_start)
  );
  CREATE TABLE history_model_costs (
    session_id TEXT NOT NULL, counter_start TEXT NOT NULL, model TEXT NOT NULL,
    cost_usd REAL NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
    cache_read_tokens INTEGER NOT NULL, cache_creation_tokens INTEGER NOT NULL,
    inherited_cost_usd REAL NOT NULL, inherited_input_tokens INTEGER NOT NULL,
    inherited_output_tokens INTEGER NOT NULL, inherited_cache_read_tokens INTEGER NOT NULL,
    inherited_cache_creation_tokens INTEGER NOT NULL,
    PRIMARY KEY(session_id, counter_start, model)
  );
  CREATE TABLE history_turn_facts (
    logical_turn_key TEXT NOT NULL PRIMARY KEY, effort TEXT, agent_id TEXT, active_skill TEXT
  ) WITHOUT ROWID;
  CREATE TABLE history_lineage_costs (
    session_id TEXT PRIMARY KEY, total_cost_usd REAL NOT NULL,
    has_unknown_model_cost INTEGER NOT NULL, is_estimate INTEGER NOT NULL,
    is_partial INTEGER NOT NULL
  );
  CREATE TABLE history_cost_shares (
    session_id TEXT NOT NULL, skill_name TEXT, model TEXT, allocated_at TEXT NOT NULL,
    cost_usd REAL NOT NULL
  );
`

type Shape = Record<string, { name: string; type: string; notnull: number; pk: number }[]>

function shapeOf(db: Database.Database): Shape {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[]
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      (
        db.prepare(`PRAGMA table_info(${name})`).all() as {
          name: string
          type: string
          notnull: number
          pk: number
        }[]
      ).map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk }))
    ])
  )
}

function swapCase(path: string): string {
  return [...path].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-archive-test-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('usage archive compatibility', () => {
  it('keeps every shipped column with its type, nullability and key unchanged', () => {
    const shipped = new Database(':memory:')
    shipped.exec(SHIPPED_ARCHIVE_DDL)
    const current = openUsageArchive(':memory:')
    const currentShape = shapeOf(current)
    for (const [table, columns] of Object.entries(shapeOf(shipped)))
      expect(currentShape[table], table).toEqual(expect.arrayContaining(columns))
    shipped.close()
    current.close()
  })

  // Shipped versions write these with INSERT … VALUES (…) and no column names, so one more column
  // would make every scan of an older Megatron fail on the same archive.
  it.each([
    'history_prompts',
    'history_sessions',
    'history_models',
    'history_turns',
    'history_token_shares',
    'history_undated_tokens'
  ])('gives %s exactly the columns older versions fill by position', (table) => {
    const shipped = new Database(':memory:')
    shipped.exec(SHIPPED_ARCHIVE_DDL)
    const current = openUsageArchive(':memory:')
    expect(shapeOf(current)[table]).toEqual(shapeOf(shipped)[table])
    shipped.close()
    current.close()
  })

  it('gives an archive from before recorded cost the tables for it', () => {
    const path = join(root, 'usage-history.db')
    const shipped = new Database(path)
    shipped.exec(SHIPPED_ARCHIVE_DDL)
    shipped.close()
    const cost = new Database(':memory:')
    cost.exec(SHIPPED_COST_DDL)
    const upgraded = openUsageArchive(path)
    const upgradedShape = shapeOf(upgraded)
    for (const [table, columns] of Object.entries(shapeOf(cost)))
      expect(upgradedShape[table], table).toEqual(expect.arrayContaining(columns))
    cost.close()
    upgraded.close()
  })

  it('adds the recorded skill folder to a shipped archive as an optional column', () => {
    const path = join(root, 'usage-history.db')
    const shipped = new Database(path)
    shipped.exec(SHIPPED_ARCHIVE_DDL)
    shipped.close()

    const upgraded = openUsageArchive(path)
    expect(shapeOf(upgraded).history_skill_invocations).toContainEqual({
      name: 'skill_path',
      type: 'TEXT',
      notnull: 0,
      pk: 0
    })
    upgraded.close()
  })

  it('brings a shipped archive up to the current shape without losing rows', () => {
    const path = join(root, 'usage-history.db')
    const shipped = new Database(path)
    shipped.exec(SHIPPED_ARCHIVE_DDL)
    shipped
      .prepare(
        "INSERT INTO history_coverage (start_at, end_at) VALUES ('2026-01-01', '2026-01-31')"
      )
      .run()
    shipped.close()

    const upgraded = openUsageArchive(path)
    const fresh = openUsageArchive(':memory:')
    expect(shapeOf(upgraded)).toEqual(shapeOf(fresh))
    expect(upgraded.prepare('SELECT start_at, end_at FROM history_coverage').all()).toEqual([
      { start_at: '2026-01-01', end_at: '2026-01-31' }
    ])
    upgraded.close()
    fresh.close()
  })
})

describe('usageArchiveFilename', () => {
  // Deliberately not realpath'd: macOS's tmpdir sits behind /var -> /private/var, and Windows's can
  // hold 8.3 short names, so a name that leans on the lexical path would change under these tests.
  let home: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'megatron-archive-home-'))
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('keeps usage-history.db for ~/.claude, so existing archives need no migration', () => {
    expect(usageArchiveFilename(join(home, '.claude'), home)).toBe('usage-history.db')
  })

  it('shares usage-history.db with a folder that links to ~/.claude', () => {
    mkdirSync(join(home, '.claude'))
    symlinkSync(
      join(home, '.claude'),
      join(home, 'claude-link'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    expect(usageArchiveFilename(join(home, 'claude-link'), home)).toBe('usage-history.db')
  })

  it('keeps usage-history.db for ~/.claude spelled in another case', ({ skip }) => {
    mkdirSync(join(home, '.claude'))
    const value = swapCase(join(home, '.claude'))
    if (!existsSync(value)) skip('case-sensitive filesystem')
    expect(usageArchiveFilename(value, home)).toBe('usage-history.db')
  })

  it('gives each other folder its own archive', () => {
    const work = usageArchiveFilename(join(home, '.claude-work'), home)
    const personal = usageArchiveFilename(join(home, '.claude-personal'), home)
    expect(work).toMatch(/^usage-history-[0-9a-f]{16}\.db$/)
    expect(personal).toMatch(/^usage-history-[0-9a-f]{16}\.db$/)
    expect(work).not.toBe(personal)
  })

  it('keeps a folder’s archive once the missing folder is created', () => {
    const work = join(home, '.claude-work')
    const before = usageArchiveFilename(work, home)
    mkdirSync(work)
    expect(usageArchiveFilename(work, home)).toBe(before)
  })

  it.runIf(process.platform === 'win32')('names a folder the same regardless of case', () => {
    const work = join(home, '.claude-work')
    expect(usageArchiveFilename(work.toUpperCase(), home)).toBe(usageArchiveFilename(work, home))
  })
})
