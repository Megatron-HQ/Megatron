import Database from 'better-sqlite3'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openUsageArchive } from './db/usage-archive'
import { BACKUP_FORMAT_VERSION, readManifest, writeBackup } from './usage-backup'

const NOW = new Date('2026-12-24T12:00:00.000Z')
let root: string
let dataFolder: string
let archivePath: string
let destination: string
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-backup-'))
  dataFolder = join(root, 'megatron')
  mkdirSync(dataFolder)
  mkdirSync(join(root, 'documents'))
  archivePath = join(dataFolder, 'usage-history.db')
  destination = join(root, 'documents', 'backup.megatron')
  archive = openUsageArchive(archivePath)
})
afterEach(() => {
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

const back = (target = destination): Promise<unknown> =>
  writeBackup({
    archivePath,
    destination: target,
    privateDirectory: dataFolder,
    origin: { appVersion: '0.6.6', claudeFolder: '/home/ada/.claude', now: NOW }
  })
function addPrompts(count: number, prefix = 's'): void {
  const insert = archive.prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, 1)')
  // One transaction: a commit per row took the slowest CI disk past the test's time limit.
  archive.transaction(() => {
    for (let index = 0; index < count; index++)
      insert.run(`${prefix}${index}`, '/repo', '2026-11-01T00:00:00.000Z')
  })()
}
function open(path = destination): Database.Database {
  return new Database(path, { readonly: true })
}

describe('writing a backup', () => {
  it('saves one self-contained file holding every record', async () => {
    addPrompts(500)
    await back()
    expect(readdirSync(join(root, 'documents'))).toEqual(['backup.megatron'])
    const copy = open()
    expect(copy.prepare('SELECT COUNT(*) FROM history_prompts').pluck().get()).toBe(500)
    // Reading it must not create -wal or -shm files beside the user's backup.
    expect(readdirSync(join(root, 'documents'))).toEqual(['backup.megatron'])
    copy.close()
  })

  it('records where it came from and how many rows each table holds', async () => {
    addPrompts(3)
    await back()
    const copy = open()
    expect(readManifest(copy)).toMatchObject({
      formatVersion: 2,
      appVersion: '0.6.6',
      createdAt: '2026-12-24T12:00:00.000Z',
      claudeFolder: '/home/ada/.claude',
      rowCounts: { history_prompts: 3, history_turns: 0 }
    })
    copy.close()
  })

  it('never adds the manifest to the live archive', async () => {
    await back()
    expect(
      archive.prepare("SELECT 1 FROM sqlite_master WHERE name = 'backup_manifest'").get()
    ).toBeUndefined()
  })

  it('stays consistent while the archive is being written', async () => {
    addPrompts(20_000)
    let writes = 0
    const writer = setInterval(() => {
      archive.transaction(() => addPrompts(2, `during-${writes++}-`))()
    }, 0)
    try {
      await back()
    } finally {
      clearInterval(writer)
    }
    const copy = open()
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok')
    const count = copy.prepare('SELECT COUNT(*) FROM history_prompts').pluck().get() as number
    expect(count).toBeGreaterThanOrEqual(20_000)
    // Each write adds two rows in one transaction, so an odd count would be half a write.
    expect(count % 2).toBe(0)
    copy.close()
  })

  // One archive seen on a real computer held tables from an unreleased build, with JSON evidence.
  // What Megatron can't describe, it can't promise is free of prompts.
  it('leaves out tables Megatron does not know, along with their text', async () => {
    archive.exec('CREATE TABLE history_experiment (evidence TEXT)')
    archive.prepare('INSERT INTO history_experiment VALUES (?)').run('a private sentence')
    await back()
    const copy = open()
    expect(
      copy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'history_experiment'").get()
    ).toBeUndefined()
    copy.close()
    expect(readFileSync(destination).includes('a private sentence')).toBe(false)
    expect(archive.prepare('SELECT * FROM history_experiment').all()).toHaveLength(1)
  })

  it('replaces an earlier backup only once the new one is complete', async () => {
    writeFileSync(destination, 'the earlier backup')
    archive.close()
    writeFileSync(archivePath, 'not a database '.repeat(1000))
    await expect(back()).rejects.toMatchObject({ code: 'archive_damaged' })
    expect(readFileSync(destination, 'utf8')).toBe('the earlier backup')
    expect(readdirSync(join(root, 'documents'))).toEqual(['backup.megatron'])
    archive = new Database(':memory:')
  })

  it('refuses to back up an archive whose pages are damaged', async () => {
    addPrompts(2000)
    archive.close()
    const bytes = readFileSync(archivePath)
    bytes.fill(7, 4096 * 20, 4096 * 24)
    writeFileSync(archivePath, bytes)
    await expect(back()).rejects.toMatchObject({ code: 'archive_damaged' })
    expect(readdirSync(join(root, 'documents'))).toEqual([])
    archive = new Database(':memory:')
  })

  it.each(['usage-history.db', 'preferences.json', 'new-file.megatron'])(
    'refuses to save over or beside its own files (%s)',
    async (name) => {
      addPrompts(5)
      await expect(back(join(dataFolder, name))).rejects.toMatchObject({
        code: 'inside_data_folder'
      })
      expect(archive.prepare('SELECT COUNT(*) FROM history_prompts').pluck().get()).toBe(5)
    }
  )

  it('reports a destination folder that no longer exists', async () => {
    await expect(back(join(root, 'unplugged', 'backup.megatron'))).rejects.toMatchObject({
      code: 'file_access'
    })
  })

  it('cleans up when the file cannot be put in place', async () => {
    mkdirSync(destination)
    writeFileSync(join(destination, 'keep.txt'), '')
    await expect(back()).rejects.toMatchObject({ name: 'ArchiveError' })
    expect(readdirSync(join(root, 'documents'))).toEqual(['backup.megatron'])
    expect(existsSync(join(destination, 'keep.txt'))).toBe(true)
  })

  it.runIf(process.platform !== 'win32')('lets only its owner read the file', async () => {
    await back()
    expect(statSync(destination).mode & 0o777).toBe(0o600)
  })
})

describe('the backup format', () => {
  // Older versions refuse a backup by this number alone. If this fails because the archive gained a
  // table or column, raise BACKUP_FORMAT_VERSION, add a combining rule in db/archive-merge.ts, and
  // add the new shape here under the new version.
  it('has a new version whenever the archive changes shape', () => {
    const shape = Object.fromEntries(
      (
        archive
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .pluck()
          .all() as string[]
      ).map((table) => [
        table.replace('history_', ''),
        (archive.prepare(`PRAGMA table_info(${table})`).all() as unknown[]).length
      ])
    )
    expect({ version: BACKUP_FORMAT_VERSION, shape }).toEqual({
      version: 2,
      shape: {
        cost_shares: 5,
        costs: 8,
        coverage: 2,
        lineage_costs: 5,
        mcp_calls: 11,
        model_costs: 13,
        models: 6,
        plugin_skills: 3,
        prompts: 5,
        sessions: 6,
        skill_invocations: 8,
        token_shares: 8,
        transcript_coverage: 2,
        turn_facts: 4,
        turns: 9,
        undated_tokens: 6
      }
    })
  })
})
