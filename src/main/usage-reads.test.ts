import type Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readProjectIdentity } from '../shared/project-identity'
import { attachUsageArchive, detachUsageArchive, usageHistorySince } from './db/known-calls'
import { getContextBudget, listSkills } from './db/queries'
import { listMcpServers } from './db/mcp-queries'
import { getMcpUsageStats } from './db/mcp-usage'
import { openIndex } from './db/schema'
import { openUsageArchive } from './db/usage-archive'
import { archiveUsageHistory } from './ingest/usage-history'
import { getProjectUsageCalendar, getProjectUsageDay, getUsageOverviewData } from './usage-projects'
import { openUsageReads, type UsageReads } from './usage-reads'

const now = new Date('2026-11-03T12:00:00.000Z')
const snapshot = { locations: [], claudeCodeFolders: [] }
const identity = readProjectIdentity(snapshot)
let root: string
let index: Database.Database
let archive: Database.Database
let reads: UsageReads

const paths = (): { databasePath: string; archivePath: string } => ({
  databasePath: join(root, 'index.db'),
  archivePath: join(root, 'archive.db')
})

function addSession(id: string): void {
  const at = '2026-11-02T10:00:00.000Z'
  index
    .prepare(
      `INSERT INTO sessions_meta (session_id,cwd,started_at,message_count,source_mtime_ms)
       VALUES (?, '/repo', ?, 2, 0)`
    )
    .run(id, at)
  index.prepare("INSERT INTO prompt_history VALUES (?, '/repo', ?, 0)").run(id, at)
  index.prepare('INSERT INTO session_cost (session_id,total_cost_usd) VALUES (?, 1)').run(id)
  index
    .prepare(`INSERT INTO session_model_cost VALUES (?, 'sonnet', 1, 10, 20, 30, 40, 0, 0)`)
    .run(id)
  index
    .prepare(
      `INSERT INTO turn_usage
       (logical_turn_key,source_uuid,session_id,turn_index,model,input_tokens,output_tokens,
        cache_read_tokens,cache_creation_tokens,cache_creation_5m_tokens,cache_creation_1h_tokens,invoked_at)
       VALUES (?, ?, ?, 0, 'sonnet', 1, 1, 1, 1, 0, 0, ?)`
    )
    .run(id, id, id, at)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-usage-reads-'))
  index = openIndex(paths().databasePath, root)
  archive = openUsageArchive(paths().archivePath)
  attachUsageArchive(index, paths().archivePath)
  addSession('first')
  archiveUsageHistory(index, archive, { prompts: true, transcripts: true }, now)
  reads = openUsageReads(paths())
})
afterEach(() => {
  reads.close()
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

describe('reads from a second connection', () => {
  it('give the answers the main connection gives', () => {
    expect(reads.answer({ read: 'overview', identity: snapshot }, now)).toEqual(
      getUsageOverviewData(index, archive, identity, now)
    )
    expect(reads.answer({ read: 'calendar', year: 2026, identity: snapshot }, now)).toEqual(
      getProjectUsageCalendar(archive, 2026, identity, now)
    )
    expect(reads.answer({ read: 'day', date: '2026-11-02', identity: snapshot }, now)).toEqual(
      getProjectUsageDay(archive, '2026-11-02', identity, now)
    )
    expect(reads.answer({ read: 'mcp-usage', identity: snapshot }, now)).toEqual(
      getMcpUsageStats(index, identity, now)
    )
    expect(reads.answer({ read: 'mcp-servers', check: null }, now)).toEqual(
      listMcpServers(index, null, () => 'unknown')
    )
    expect(
      reads.answer({ read: 'skills', identity: snapshot, usageTrusted: true }, now)
    ).toMatchObject({ skills: listSkills(index, identity), budget: getContextBudget(index) })
  })

  it('see what a scan has written since', () => {
    const prompts = (): number =>
      reads.answer({ read: 'calendar', year: 2026, identity: snapshot }, now).prompts
    expect(prompts()).toBe(1)
    addSession('second')
    archiveUsageHistory(index, archive, { prompts: true, transcripts: true }, now)
    expect(prompts()).toBe(2)
  })

  it('can write to neither database', () => {
    reads.answer({ read: 'mcp-usage', identity: snapshot }, now) // Attaches the archive.
    expect(() => reads.index.exec('DELETE FROM sessions_meta')).toThrow(/readonly/)
    expect(() => reads.index.exec('DELETE FROM usage_archive.history_turns')).toThrow(/readonly/)
  })

  it('answer from the index alone while the archive is damaged, and refuse to make one', () => {
    detachUsageArchive(index)
    reads.close()
    reads = openUsageReads({ ...paths(), archivePath: join(root, 'missing.db') })
    expect(
      reads.answer({ read: 'skills', identity: snapshot, usageTrusted: false }, now).usesSince
    ).toBe(usageHistorySince(index))
    expect(() => reads.answer({ read: 'calendar', year: 2026, identity: snapshot }, now)).toThrow(
      /unable to open/
    )
  })
})
