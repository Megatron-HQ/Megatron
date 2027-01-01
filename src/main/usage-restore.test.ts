import Database from 'better-sqlite3'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  truncateSync,
  statSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { combineArchives, replaceArchive } from './db/archive-merge'
import { openUsageArchive } from './db/usage-archive'
import { listSafetyCopies } from './usage-archive-files'
import { BACKUP_FORMAT_VERSION, MANIFEST_TABLE, readManifest, writeBackup } from './usage-backup'
import {
  discardRestoreSource,
  inspectBackup,
  restoreBackup,
  restoreSourcePath,
  undoRestore
} from './usage-restore'

const NOVEMBER = '2026-11-01T10:00:00.000Z'
const DECEMBER = '2026-12-01T10:00:00.000Z'
const FOLDER = '/home/ada/.claude'
const at = (hour: number): Date => new Date(Date.UTC(2026, 11, 24, hour))
const origin = (hour: number): { appVersion: string; claudeFolder: string; now: Date } => ({
  appVersion: '0.6.6',
  claudeFolder: FOLDER,
  now: at(hour)
})

let root: string
let dataFolder: string
let archivePath: string
let chosen: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-restore-'))
  dataFolder = join(root, 'megatron')
  mkdirSync(dataFolder)
  mkdirSync(join(root, 'documents'))
  archivePath = join(dataFolder, 'usage-history.db')
  chosen = join(root, 'documents', 'backup.megatron')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function change<T>(path: string, run: (database: Database.Database) => T): T {
  const database = openUsageArchive(path)
  try {
    return run(database)
  } finally {
    database.close()
  }
}
function edit(path: string, run: (database: Database.Database) => void): void {
  const database = new Database(path)
  try {
    run(database)
  } finally {
    database.close()
  }
}
function addPrompt(database: Database.Database, id: string, typedAt = NOVEMBER, copies = 1): void {
  database
    .prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, ?)')
    .run(id, '/repo', typedAt, copies)
}
function fill(database: Database.Database): void {
  addPrompt(database, 's', NOVEMBER, 2)
  addPrompt(database, 's', DECEMBER)
  database.exec(`
    INSERT INTO history_sessions VALUES ('s', '/repo', '${NOVEMBER}', NULL, 1, 0);
    INSERT INTO history_models VALUES ('s', 'opus', 10, 100, 0, 0);
    INSERT INTO history_costs VALUES ('s', '${NOVEMBER}', 1.25, 0, NULL, 0, 0, 0);
    INSERT INTO history_model_costs VALUES
      ('s', '${NOVEMBER}', 'opus', 1.25, 10, 100, 0, 0, 0, 0, 0, 0, 0);
    INSERT INTO history_turn_facts VALUES ('t', 'high', NULL, 'review');
    INSERT INTO history_turns VALUES ('t', 'u', 's', 'opus', '${NOVEMBER}', 1, 1, 0, 0);
    INSERT INTO history_skill_invocations VALUES
      ('use', 's', '/repo', 'review', '${NOVEMBER}', 'user', NULL, NULL);
    INSERT INTO history_mcp_calls (tool_use_id, session_id, project, qualified_name, invoked_at)
      VALUES ('call', 's', '/repo', 'mcp__a__b', '${NOVEMBER}');`)
}
const promptIds = (): unknown =>
  change(archivePath, (database) =>
    database.prepare('SELECT session_id FROM history_prompts ORDER BY session_id').pluck().all()
  )
const backUp = (hour = 1): Promise<void> =>
  writeBackup({
    archivePath,
    destination: chosen,
    privateDirectory: dataFolder,
    origin: origin(hour)
  })
const inspect = (claudeFolder = FOLDER): ReturnType<typeof inspectBackup> =>
  inspectBackup({ chosenPath: chosen, archivePath, claudeFolder })
const restore = (hour = 2): ReturnType<typeof restoreBackup> =>
  restoreBackup({ archivePath, origin: origin(hour) })

describe('checking a chosen file', () => {
  it('describes a backup before anything is restored', async () => {
    change(archivePath, fill)
    await backUp()
    expect(inspect()).toEqual({
      createdAt: '2026-12-24T01:00:00.000Z',
      appVersion: '0.6.6',
      claudeFolder: FOLDER,
      sameClaudeFolder: true,
      hasUnknownData: false,
      firstActivityAt: NOVEMBER,
      lastActivityAt: DECEMBER,
      prompts: 3,
      sessions: 1,
      responses: 1,
      skillUses: 1,
      mcpCalls: 1,
      agentRuns: 0
    })
  })

  it('says when a backup belongs to another Claude Code folder', async () => {
    change(archivePath, fill)
    await backUp()
    expect(inspect('/home/ada/.claude-work')).toMatchObject({
      claudeFolder: FOLDER,
      sameClaudeFolder: false
    })
  })

  it('accepts a copy made by hand, with an unknown origin', () => {
    change(archivePath, fill)
    copyFileSync(archivePath, chosen)
    expect(inspect()).toMatchObject({ createdAt: null, sameClaudeFolder: null, prompts: 3 })
  })

  it('includes recent writes a hand-made copy still keeps in its -wal file', () => {
    const live = openUsageArchive(archivePath)
    addPrompt(live, 'only-in-wal')
    copyFileSync(archivePath, chosen)
    copyFileSync(`${archivePath}-wal`, `${chosen}-wal`)
    live.close()
    expect(inspect().prompts).toBe(1)
  })

  it('ignores a leftover -wal file beside a backup Megatron wrote', async () => {
    const live = openUsageArchive(archivePath)
    addPrompt(live, 'older-hand-made-copy')
    copyFileSync(`${archivePath}-wal`, `${chosen}-wal`)
    live.exec('DELETE FROM history_prompts')
    live.close()
    await backUp()
    expect(inspect().prompts).toBe(0)
  })

  it('leaves the chosen file and its folder exactly as they were', () => {
    change(archivePath, fill)
    copyFileSync(archivePath, chosen)
    const before = readFileSync(chosen)
    inspect()
    expect(readFileSync(chosen).equals(before)).toBe(true)
    expect(readdirSync(join(root, 'documents'))).toEqual(['backup.megatron'])
  })

  // Still in WAL mode, unlike a backup, so SQLite can only open it when it may write.
  it('reads a hand-made copy marked read-only, then removes its own copy', () => {
    const live = openUsageArchive(archivePath)
    addPrompt(live, 'only-in-wal')
    for (const suffix of ['', '-wal']) {
      copyFileSync(archivePath + suffix, chosen + suffix)
      chmodSync(chosen + suffix, 0o444)
    }
    live.close()
    expect(inspect().prompts).toBe(1)
    expect(statSync(restoreSourcePath(archivePath)).mode & 0o200).toBe(0o200)
    discardRestoreSource(archivePath)
    expect(existsSync(restoreSourcePath(archivePath))).toBe(false)
    for (const suffix of ['', '-wal']) chmodSync(chosen + suffix, 0o666)
  })

  it('accepts an archive from the first version that kept one', () => {
    edit(chosen, (database) => {
      const shape = openUsageArchive(':memory:')
      for (const table of [
        'prompts',
        'coverage',
        'sessions',
        'models',
        'turns',
        'token_shares',
        'undated_tokens'
      ])
        database.exec(
          shape
            .prepare('SELECT sql FROM sqlite_master WHERE name = ?')
            .pluck()
            .get(`history_${table}`) as string
        )
      shape.close()
      addPrompt(database, 's')
    })
    expect(inspect()).toMatchObject({ prompts: 1, skillUses: 0, mcpCalls: 0 })
  })

  it('reports data it cannot restore from a hand-made copy', () => {
    change(archivePath, (database) => {
      fill(database)
      database.exec('CREATE TABLE history_experiment (evidence TEXT)')
    })
    copyFileSync(archivePath, chosen)
    expect(inspect()).toMatchObject({ hasUnknownData: true, prompts: 3 })
  })

  it.each([
    ['a text file', () => writeFileSync(chosen, 'hello')],
    ['an empty file', () => writeFileSync(chosen, '')],
    ['a folder', () => mkdirSync(chosen)],
    ['another program’s database', () => edit(chosen, (db) => db.exec('CREATE TABLE notes (a)'))],
    [
      'a database whose table only shares a name',
      () => edit(chosen, (db) => db.exec('CREATE TABLE history_prompts (a TEXT)'))
    ]
  ])('refuses %s as not usage history', (_name, create) => {
    create()
    expect(() => inspect()).toThrow(expect.objectContaining({ code: 'not_an_archive' }))
    expect(existsSync(restoreSourcePath(archivePath))).toBe(false)
  })

  it('refuses a backup from a newer format', async () => {
    change(archivePath, fill)
    await backUp()
    edit(chosen, (database) =>
      database.exec(
        `UPDATE ${MANIFEST_TABLE} SET manifest = json_set(manifest, '$.formatVersion', ${BACKUP_FORMAT_VERSION + 1})`
      )
    )
    expect(() => inspect()).toThrow(expect.objectContaining({ code: 'newer_version' }))
  })

  it.each<[string, () => void]>([
    [
      'is cut off',
      () => {
        truncateSync(chosen, statSync(chosen).size - 4096 * 5)
      }
    ],
    [
      'lost rows since it was made',
      () => edit(chosen, (db) => db.exec("DELETE FROM history_prompts WHERE session_id = 's'"))
    ],
    [
      'holds a negative count',
      () => edit(chosen, (db) => db.exec('UPDATE history_models SET output_tokens = -5'))
    ],
    [
      'holds a negative cost',
      () => edit(chosen, (db) => db.exec('UPDATE history_costs SET total_cost_usd = -0.5'))
    ],
    [
      'holds a cost too large to count in cents',
      () => edit(chosen, (db) => db.exec('UPDATE history_costs SET inherited_cost_usd = 1e308'))
    ],
    [
      'holds a cost without end',
      () => edit(chosen, (db) => db.exec('UPDATE history_costs SET total_cost_usd = 9e999'))
    ],
    [
      'holds a fraction where a count belongs',
      () => edit(chosen, (db) => db.exec('UPDATE history_turns SET input_tokens = 1.5'))
    ],
    [
      'holds a count too large to add up exactly',
      () =>
        edit(chosen, (db) => db.exec('UPDATE history_turns SET input_tokens = 9007199254740993'))
    ],
    [
      'holds text where a count belongs',
      () => edit(chosen, (db) => db.exec("UPDATE history_prompts SET copies = 'many'"))
    ],
    [
      'has a yes-or-no value that is neither',
      () => edit(chosen, (db) => db.exec('UPDATE history_sessions SET has_totals = 2'))
    ],
    [
      'holds a date nothing can read',
      () => edit(chosen, (db) => db.exec("UPDATE history_turns SET invoked_at = 'yesterday'"))
    ],
    [
      'holds an agent run at a time nothing can read',
      () =>
        edit(chosen, (db) =>
          db.exec(
            "INSERT INTO history_subagent_runs VALUES ('a', 's', '/r', NULL, 'x', 0, 'unknown')"
          )
        )
    ],
    [
      'holds bytes where text belongs',
      () => edit(chosen, (db) => db.exec("UPDATE history_turns SET model = x'00ff'"))
    ],
    [
      'has a broken manifest',
      () => edit(chosen, (db) => db.exec(`UPDATE ${MANIFEST_TABLE} SET manifest = '{'`))
    ]
  ])('refuses a backup that %s as damaged', async (_name, damage) => {
    change(archivePath, fill)
    await backUp()
    damage()
    expect(() => inspect()).toThrow(expect.objectContaining({ code: 'damaged' }))
    expect(existsSync(restoreSourcePath(archivePath))).toBe(false)
  })

  it('reports a file that is gone', () => {
    expect(() => inspect()).toThrow(expect.objectContaining({ code: 'file_access' }))
  })
})

describe('restoring', () => {
  it('gives back identical counts after the history is lost', async () => {
    change(archivePath, fill)
    await backUp()
    const before = inspect()
    rmSync(archivePath)
    inspect()
    await restore()
    await writeBackup({
      archivePath,
      destination: chosen,
      privateDirectory: dataFolder,
      origin: origin(1)
    })
    expect(inspect()).toEqual(before)
  })

  it('gives back recorded cost, effort and skill', async () => {
    change(archivePath, fill)
    await backUp()
    rmSync(archivePath)
    inspect()
    await restore()
    change(archivePath, (database) => {
      expect(database.prepare('SELECT * FROM history_cost_shares').all()).toEqual([
        {
          session_id: 's',
          skill_name: 'review',
          model: 'opus',
          allocated_at: NOVEMBER,
          cost_usd: 1.25
        }
      ])
      expect(database.prepare('SELECT effort FROM history_turn_facts').pluck().get()).toBe('high')
    })
  })

  it('restores a backup v0.7.0 wrote, which has no cost', async () => {
    change(archivePath, fill)
    await backUp()
    edit(chosen, (database) => {
      for (const table of ['costs', 'model_costs', 'turn_facts', 'lineage_costs', 'cost_shares'])
        database.exec(`DROP TABLE history_${table};
          UPDATE ${MANIFEST_TABLE} SET manifest =
            json_remove(manifest, '$.rowCounts.history_${table}')`)
      database.exec(
        `UPDATE ${MANIFEST_TABLE} SET manifest = json_set(manifest, '$.formatVersion', 1)`
      )
    })
    rmSync(archivePath)
    expect(inspect()).toMatchObject({ prompts: 3, responses: 1, hasUnknownData: false })
    await restore()
    change(archivePath, (database) => {
      expect(
        database.prepare('SELECT SUM(output_tokens) FROM history_token_shares').pluck().get()
      ).toBe(100)
      expect(database.prepare('SELECT * FROM history_lineage_costs').all()).toEqual([])
    })
  })

  it('keeps history recorded since the backup', async () => {
    change(archivePath, (database) => addPrompt(database, 'a-before'))
    await backUp()
    change(archivePath, (database) => {
      database.exec('DELETE FROM history_prompts')
      addPrompt(database, 'b-after')
    })
    inspect()
    await restore()
    expect(promptIds()).toEqual(['a-before', 'b-after'])
  })

  it('restores what was confirmed, even if the chosen file changes meanwhile', async () => {
    change(archivePath, (database) => addPrompt(database, 'confirmed'))
    await backUp()
    rmSync(archivePath)
    inspect()
    writeFileSync(chosen, 'replaced')
    await restore()
    expect(promptIds()).toEqual(['confirmed'])
  })

  it('removes its private copy afterwards and keeps the previous state', async () => {
    change(archivePath, (database) => addPrompt(database, 'mine'))
    await backUp()
    inspect()
    await restore()
    expect(existsSync(restoreSourcePath(archivePath))).toBe(false)
    const [copy, ...rest] = listSafetyCopies(archivePath)
    expect(rest).toEqual([])
    const safety = new Database(copy.path, { readonly: true })
    expect(readManifest(safety)?.rowCounts.history_prompts).toBe(1)
    safety.close()
  })

  it('works while Megatron has the archive open, and shows it the result', async () => {
    change(archivePath, (database) => addPrompt(database, 'a-backup'))
    await backUp()
    const running = openUsageArchive(archivePath)
    running.exec('DELETE FROM history_prompts')
    addPrompt(running, 'b-live')
    inspect()
    await restore()
    expect(
      running.prepare('SELECT session_id FROM history_prompts ORDER BY 1').pluck().all()
    ).toEqual(['a-backup', 'b-live'])
    running.close()
  })

  it('never brings in extra tables, triggers or views from the chosen file', async () => {
    change(archivePath, fill)
    copyFileSync(archivePath, chosen)
    edit(chosen, (database) =>
      database.exec(`CREATE TABLE extra (a); CREATE VIEW peek AS SELECT 1;
        CREATE TRIGGER sneaky AFTER INSERT ON history_prompts BEGIN DELETE FROM history_turns; END`)
    )
    inspect()
    await restore()
    const names = change(archivePath, (database) =>
      database.prepare('SELECT name FROM sqlite_master').pluck().all()
    )
    for (const name of ['extra', 'peek', 'sneaky', MANIFEST_TABLE])
      expect(names).not.toContain(name)
  })

  it('asks for a damaged archive to be set aside first, and leaves it alone', async () => {
    change(archivePath, fill)
    await backUp()
    const damaged = 'damaged '.repeat(1024)
    writeFileSync(archivePath, damaged)
    inspect()
    await expect(restore()).rejects.toMatchObject({ code: 'archive_damaged' })
    expect(readFileSync(archivePath, 'utf8')).toBe(damaged)
    expect(listSafetyCopies(archivePath)).toEqual([])
    // Still there, so restoring can go on after Start fresh without choosing the file again.
    expect(existsSync(restoreSourcePath(archivePath))).toBe(true)
  })

  it('changes nothing when the archive stays locked', async () => {
    change(archivePath, (database) => addPrompt(database, 'mine'))
    await backUp()
    change(archivePath, (database) => database.exec('DELETE FROM history_prompts'))
    inspect()
    const other = new Database(archivePath)
    other.exec('BEGIN IMMEDIATE')
    await expect(
      restoreBackup({ archivePath, origin: origin(2), busyTimeoutMs: 50 })
    ).rejects.toMatchObject({ code: 'in_use' })
    other.exec('ROLLBACK')
    other.close()
    expect(promptIds()).toEqual([])
    // A copy of a state that never changed would push out a useful one.
    expect(listSafetyCopies(archivePath)).toEqual([])
  })
})

// Once the archive has changed, a file that can't be tidied away must not read as a failed restore.
describe('tidying up after a change', () => {
  beforeEach(async () => {
    change(archivePath, (database) => addPrompt(database, 'backup'))
    await backUp()
    change(archivePath, (database) => database.exec('DELETE FROM history_prompts'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => vi.restoreAllMocks())

  // rmSync refuses a folder unless told otherwise, on every system.
  const block = (path: string): void => {
    rmSync(path, { force: true })
    mkdirSync(path)
  }

  it('reports a restore as done when an old safety copy cannot be removed', async () => {
    for (const day of ['20261201', '20261202', '20261203'])
      block(`${archivePath}.before-restore-${day}T000000000Z`)
    inspect()
    await restore()
    expect(promptIds()).toEqual(['backup'])
    expect(console.error).toHaveBeenCalled()
  })

  it('reports a restore as done when its private copy cannot be removed', async () => {
    inspect()
    // The one sidecar SQLite never opens for a finished backup, which has no -wal file.
    block(`${restoreSourcePath(archivePath)}-shm`)
    await restore()
    expect(promptIds()).toEqual(['backup'])
  })
})

describe('undoing a restore', () => {
  it('returns to the safety copy and keeps a copy of what it replaced', async () => {
    change(archivePath, (database) => addPrompt(database, 'backup'))
    await backUp()
    change(archivePath, (database) => {
      database.exec('DELETE FROM history_prompts')
      addPrompt(database, 'original')
    })
    inspect()
    await restore(2)
    const [{ createdAt }] = listSafetyCopies(archivePath)
    await undoRestore({ archivePath, createdAt, origin: origin(3) })
    expect(promptIds()).toEqual(['original'])
    await undoRestore({
      archivePath,
      createdAt: at(3).toISOString(),
      origin: origin(4)
    })
    expect(promptIds()).toEqual(['backup', 'original'])
  })

  it('can return to the older of the two copies although a new one is made', async () => {
    for (const [hour, id] of [
      [2, 'first'],
      [3, 'second'],
      [4, 'third']
    ] as const) {
      change(archivePath, (database) => {
        database.exec('DELETE FROM history_prompts')
        addPrompt(database, id)
      })
      await backUp()
      inspect()
      await restore(hour)
    }
    expect(listSafetyCopies(archivePath)).toHaveLength(2)
    await undoRestore({ archivePath, createdAt: at(3).toISOString(), origin: origin(5) })
    expect(promptIds()).toEqual(['second'])
    expect(listSafetyCopies(archivePath)).toHaveLength(2)
  })

  // Checks meant for a file from elsewhere must not take Undo away from Megatron's own copy.
  it('returns to a state holding a value a backup may not have', async () => {
    change(archivePath, fill)
    await backUp()
    edit(archivePath, (database) => database.exec('UPDATE history_sessions SET has_totals = 2'))
    inspect()
    await restore(2)
    change(archivePath, (database) => database.exec('DELETE FROM history_prompts'))
    const [{ createdAt }] = listSafetyCopies(archivePath)
    await undoRestore({ archivePath, createdAt, origin: origin(3) })
    expect(promptIds()).toEqual(['s', 's'])
  })

  it('refuses a copy that is not listed', async () => {
    change(archivePath, fill)
    await expect(
      undoRestore({ archivePath, createdAt: '../../elsewhere', origin: origin(3) })
    ).rejects.toMatchObject({ code: 'file_access' })
  })

  it('leaves the archive alone when the safety copy is damaged', async () => {
    change(archivePath, (database) => addPrompt(database, 'mine'))
    await backUp()
    inspect()
    await restore(2)
    const [copy] = listSafetyCopies(archivePath)
    writeFileSync(copy.path, 'damaged '.repeat(1024))
    await expect(
      undoRestore({ archivePath, createdAt: copy.createdAt, origin: origin(3) })
    ).rejects.toMatchObject({ code: 'damaged' })
    expect(promptIds()).toEqual(['mine'])
  })
})

describe('a crash while the archive is being changed', () => {
  // The files as they are on disk halfway through the change are what the next launch would open.
  it.each([
    ['restore', combineArchives],
    ['undo', replaceArchive]
  ] as const)('leaves the archive as it was (%s)', (_name, run) => {
    const crashed = join(root, 'crashed.db')
    const source = openUsageArchive(':memory:')
    source.transaction(() => {
      for (let index = 0; index < 5000; index++) addPrompt(source, `restored-${index}`)
    })()
    const archive = openUsageArchive(archivePath)
    addPrompt(archive, 'original')
    // A tiny cache writes the unfinished change to disk instead of holding it in memory.
    archive.pragma('cache_size = 5')
    let snapshots = 0
    archive.function('crash', () => {
      if (snapshots++ === 0)
        for (const suffix of ['', '-wal']) copyFileSync(archivePath + suffix, crashed + suffix)
      return 0
    })
    archive.exec(`CREATE TEMP TRIGGER halfway AFTER INSERT ON main.history_prompts
      WHEN NEW.session_id = 'restored-4000' BEGIN SELECT crash(); END`)
    run(archive, source, at(2))
    archive.close()
    source.close()
    expect(snapshots).toBe(1)
    const next = new Database(crashed)
    expect(next.pragma('integrity_check', { simple: true })).toBe('ok')
    expect(next.prepare('SELECT session_id FROM history_prompts').pluck().all()).toEqual([
      'original'
    ])
    next.close()
  })
})
