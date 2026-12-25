import Database from 'better-sqlite3'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openUsageArchive } from './db/usage-archive'
import {
  archiveHealth,
  listSafetyCopies,
  pruneSafetyCopies,
  removeLeftovers,
  safetyCopyPath,
  setDamagedArchiveAside
} from './usage-archive-files'

const NOW = new Date('2026-12-24T12:00:00.000Z')
let root: string
let archivePath: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-archive-files-'))
  archivePath = join(root, 'usage-history.db')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function writeArchive(rows = 2000): void {
  const archive = openUsageArchive(archivePath)
  const insert = archive.prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, 1)')
  archive.transaction(() => {
    for (let index = 0; index < rows; index++)
      insert.run(`session-${index}`, '/repo', '2026-11-01T00:00:00.000Z')
  })()
  archive.close()
}

describe('archive health', () => {
  it('is ok for a working archive, and for none yet', () => {
    expect(archiveHealth(archivePath)).toBe('ok')
    writeArchive()
    expect(archiveHealth(archivePath)).toBe('ok')
  })

  it('is damaged when the file is not a database', () => {
    writeFileSync(archivePath, 'not a database '.repeat(500))
    expect(archiveHealth(archivePath)).toBe('damaged')
  })

  it('is damaged when the file still opens but its pages are overwritten', () => {
    writeArchive()
    const bytes = readFileSync(archivePath)
    bytes.fill(7, 4096 * 20, 4096 * 24)
    writeFileSync(archivePath, bytes)
    openUsageArchive(archivePath).close()
    expect(archiveHealth(archivePath)).toBe('damaged')
  })

  it('is damaged when the file is cut off', () => {
    writeArchive()
    truncateSync(archivePath, statSync(archivePath).size - 4096 * 10)
    expect(archiveHealth(archivePath)).toBe('damaged')
  })

  it('is unavailable, never damaged, while another program locks it', () => {
    writeArchive()
    const other = new Database(archivePath)
    other.pragma('locking_mode = EXCLUSIVE')
    other.exec('BEGIN EXCLUSIVE')
    try {
      expect(archiveHealth(archivePath, 50)).toBe('unavailable')
    } finally {
      other.close()
    }
  })

  it('is unavailable when the path cannot be opened as a file', () => {
    expect(archiveHealth(root)).toBe('unavailable')
  })
})

describe('setting a damaged archive aside', () => {
  it('keeps the file and its sidecars under one new name', () => {
    // Page-sized: SQLite deletes the -wal of a database shorter than one page when it opens it.
    const damaged = 'damaged '.repeat(1024)
    writeFileSync(archivePath, damaged)
    writeFileSync(`${archivePath}-wal`, 'recent writes')
    const aside = setDamagedArchiveAside(archivePath, NOW)
    expect(readFileSync(aside, 'utf8')).toBe(damaged)
    expect(readFileSync(`${aside}-wal`, 'utf8')).toBe('recent writes')
    for (const suffix of ['', '-wal', '-shm']) expect(existsSync(archivePath + suffix)).toBe(false)
  })

  it('refuses to set a working archive aside', () => {
    writeArchive()
    expect(() => setDamagedArchiveAside(archivePath, NOW)).toThrow(/not damaged/)
    expect(archiveHealth(archivePath)).toBe('ok')
  })
})

describe('what a closed or crashed app leaves behind', () => {
  it('removes half-made files for every archive and keeps everything finished', () => {
    const leftovers = [
      'usage-history.db.restore-source',
      'usage-history.db.restore-source-wal',
      'usage-history-0123456789abcdef.db.restore-source',
      'usage-history.db.before-restore-20261224T120000000Z.1798113600000.partial',
      'usage-history.db.before-restore-20261224T120000000Z.1798113600000.partial-journal'
    ]
    const kept = [
      'usage-history.db',
      'usage-history.db.before-restore-20261224T120000000Z',
      'usage-history.db.damaged-20261224T120000000Z-wal',
      'notes.partial'
    ]
    for (const name of [...leftovers, ...kept]) writeFileSync(join(root, name), '')
    removeLeftovers(root)
    expect(readdirSync(root).sort()).toEqual(kept.sort())
  })
})

describe('safety copies', () => {
  const at = (day: number): Date => new Date(Date.UTC(2026, 11, day))
  const createCopies = (...days: number[]): void => {
    for (const day of days) writeFileSync(safetyCopyPath(archivePath, at(day)), '')
  }

  it('lists the newest first with the time each was made', () => {
    createCopies(3, 21, 12)
    expect(listSafetyCopies(archivePath).map((copy) => copy.createdAt)).toEqual([
      '2026-12-21T00:00:00.000Z',
      '2026-12-12T00:00:00.000Z',
      '2026-12-03T00:00:00.000Z'
    ])
  })

  it('keeps the two newest and never touches damaged files, other folders or backups', () => {
    createCopies(3, 21, 12)
    const others = [
      'usage-history.db.damaged-20261201T000000000Z',
      'usage-history-0123456789abcdef.db.before-restore-20261201T000000000Z',
      'usage-history.db.before-restore-notes.txt'
    ]
    for (const name of others) writeFileSync(join(root, name), '')
    pruneSafetyCopies(archivePath)
    expect(listSafetyCopies(archivePath).map((copy) => copy.createdAt.slice(8, 10))).toEqual([
      '21',
      '12'
    ])
    for (const name of others) expect(existsSync(join(root, name)), name).toBe(true)
  })
})
