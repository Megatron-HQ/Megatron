import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasUsageArchive } from './known-calls'
import { openUsageArchive } from './usage-archive'

const electron = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { isPackaged: true, getName: () => 'megatron', getPath: () => electron.userData }
}))
const NOW = new Date('2026-12-24T12:00:00.000Z')

let database: typeof import('./index')
beforeEach(async () => {
  electron.userData = mkdtempSync(join(tmpdir(), 'megatron-db-'))
  vi.resetModules()
  database = await import('./index')
})
afterEach(() => {
  database.getDb().close()
  try {
    database.getUsageArchive().close()
  } catch {
    /* A damaged archive never opened. */
  }
  rmSync(electron.userData, { recursive: true, force: true })
})

const archivedPrompts = (): unknown =>
  database.getUsageArchive().prepare('SELECT COUNT(*) FROM history_prompts').pluck().get()

function addPrompts(count: number): void {
  const archive = openUsageArchive(database.usageArchivePath())
  const insert = archive.prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, 1)')
  archive.transaction(() => {
    for (let index = 0; index < count; index++)
      insert.run(`session-${index}`, '/repo', '2026-11-01T00:00:00.000Z')
  })()
  archive.close()
}

describe('starting a fresh archive', () => {
  it('replaces one that never opened, keeps it, and counts from the new one', () => {
    const damaged = 'damaged '.repeat(1024)
    writeFileSync(database.usageArchivePath(), damaged)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(hasUsageArchive(database.getDb())).toBe(false)
    const aside = database.startFreshArchive(NOW)
    expect(archivedPrompts()).toBe(0)
    expect(hasUsageArchive(database.getDb())).toBe(true)
    expect(readFileSync(aside, 'utf8')).toBe(damaged)
  })

  // The harder case on Windows: two of this process's own connections hold the file.
  it('replaces one that opened although some of its pages are damaged', () => {
    addPrompts(2000)
    const path = database.usageArchivePath()
    const bytes = readFileSync(path)
    bytes.fill(7, 4096 * 20, 4096 * 24)
    writeFileSync(path, bytes)
    expect(hasUsageArchive(database.getDb())).toBe(true)
    const aside = database.startFreshArchive(NOW)
    expect(archivedPrompts()).toBe(0)
    expect(hasUsageArchive(database.getDb())).toBe(true)
    expect(existsSync(aside)).toBe(true)
  })

  it('counts from the archive again once it can be opened', () => {
    writeFileSync(database.usageArchivePath(), 'damaged '.repeat(1024))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    database.reattachUsageArchive()
    expect(hasUsageArchive(database.getDb())).toBe(false)
    rmSync(database.usageArchivePath())
    database.reattachUsageArchive()
    expect(hasUsageArchive(database.getDb())).toBe(true)
  })

  it('refuses to replace a working archive and goes on using it', () => {
    addPrompts(3)
    database.getDb()
    expect(() => database.startFreshArchive(NOW)).toThrow(/not damaged/)
    expect(archivedPrompts()).toBe(3)
    expect(hasUsageArchive(database.getDb())).toBe(true)
    expect(readdirSync(electron.userData).filter((name) => name.includes('damaged'))).toEqual([])
  })
})
