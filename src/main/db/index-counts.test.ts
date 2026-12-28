import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { readIndexCounts } from './index-counts'
import { attachUsageArchive } from './known-calls'
import { applySchema } from './schema'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { openUsageArchive } from './usage-archive'

function index(): Database.Database {
  const db = new Database(':memory:')
  applySchema(db)
  return db
}

describe('readIndexCounts', () => {
  it('counts an empty index as zeros', () => {
    expect(readIndexCounts(index())).toEqual({
      globalSkills: 0,
      projectSkills: 0,
      pluginSkills: 0,
      pluginInstalls: 0,
      mcpDeclarations: 0,
      sessions: 0,
      readsUsageHistory: false
    })
  })

  it('counts skills by where they come from', () => {
    const db = index()
    const insert = db.prepare(
      `INSERT INTO skills (name, source_type, source_path, last_scanned_at) VALUES (?, ?, ?, ?)`
    )
    for (const [name, type] of [
      ['a', 'global'],
      ['b', 'plugin'],
      ['c', 'plugin']
    ])
      insert.run(name, type, `/skills/${name}`, '2026-12-27T00:00:00.000Z')
    expect(readIndexCounts(db)).toMatchObject({
      globalSkills: 1,
      projectSkills: 0,
      pluginSkills: 2
    })
  })

  it('says whether the index reads the usage archive', () => {
    const folder = mkdtempSync(join(tmpdir(), 'megatron-index-counts-'))
    const db = index()
    try {
      openUsageArchive(join(folder, 'usage-history.db')).close()
      attachUsageArchive(db, join(folder, 'usage-history.db'))
      expect(readIndexCounts(db).readsUsageHistory).toBe(true)
    } finally {
      db.close()
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
