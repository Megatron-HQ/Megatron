import type Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ProjectActivity } from '../../shared/ipc'
import { readProjectIdentity } from '../../shared/project-identity'
import type { UsageProjectLocation } from '../../shared/usage-projects'
import { getUsageOverviewData } from '../usage-projects'
import { listProjectActivity } from './project-activity'
import { openIndex } from './schema'
import { openUsageArchive } from './usage-archive'

const NOW = new Date('2026-12-31T12:00:00.000Z')
const location = (
  id: string,
  path: string,
  overrides: Partial<UsageProjectLocation> = {}
): UsageProjectLocation => ({ id, path, kind: 'repository', status: 'available', ...overrides })
const identity = readProjectIdentity({
  claudeCodeFolders: [],
  locations: [
    location('app', 'C:\\Work\\App'),
    location('tree', 'D:\\trees\\fix', { linkedTo: 'app', worktree: true }),
    location('other', 'C:\\Else\\App')
  ]
})
let root: string
let index: Database.Database
let archive: Database.Database

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-project-activity-'))
  index = openIndex(join(root, 'index.db'), root)
  archive = openUsageArchive(join(root, 'archive.db'))
})
afterEach(() => {
  index.close()
  archive.close()
  rmSync(root, { recursive: true, force: true })
})

const prompt = (session: string, project: string, typedAt: string, isSlash = 0): void => {
  archive
    .prepare('INSERT INTO history_prompts VALUES (?, ?, ?, ?, 1)')
    .run(session, project, typedAt, isSlash)
}
const archivedSession = (session: string, project: string, startedAt: string): void => {
  archive
    .prepare('INSERT INTO history_sessions VALUES (?, ?, ?, NULL, 1, 0)')
    .run(session, project, startedAt)
}
const indexSession = (
  session: string,
  project: string,
  startedAt: string,
  writtenAt = startedAt
): void => {
  index
    .prepare(
      `INSERT INTO sessions_meta (session_id, cwd, started_at, message_count, source_mtime_ms)
       VALUES (?, ?, ?, 1, ?)`
    )
    .run(session, project, startedAt, Date.parse(writtenAt))
}
const indexResponse = (session: string, at: string): void => {
  index
    .prepare(
      `INSERT INTO turn_usage (logical_turn_key, source_uuid, session_id, turn_index, model,
         input_tokens, cache_read_tokens, cache_creation_tokens, cache_creation_5m_tokens,
         cache_creation_1h_tokens, output_tokens, invoked_at)
       VALUES (?, ?, ?, 1, 'opus', 1, 0, 0, 0, 0, 1, ?)`
    )
    .run(at, at, session, at)
}
const activityOf = (id: string): ProjectActivity | undefined =>
  listProjectActivity(index, archive, identity, NOW).projects.find((entry) => entry.id === id)

describe('sessions in a project', () => {
  it('count once each in every period that holds a prompt, across its worktrees', () => {
    prompt('today', 'C:\\Work\\App', '2026-12-31T09:00:00.000Z')
    prompt('today', 'C:\\Work\\App\\web', '2026-12-31T10:00:00.000Z')
    prompt('today', 'D:\\trees\\fix', '2026-12-31T11:00:00.000Z')
    prompt('week', 'c:/work/app', '2026-12-27T09:00:00.000Z')
    prompt('month', 'C:\\Work\\App', '2026-12-10T09:00:00.000Z')
    prompt('old', 'C:\\Work\\App', '2026-06-10T09:00:00.000Z')
    prompt('elsewhere', 'C:\\Else\\App', '2026-12-31T09:00:00.000Z')
    expect(activityOf('app')?.sessions).toEqual({ last24h: 1, last7d: 2, last30d: 3, all: 4 })
    expect(activityOf('other')?.sessions).toEqual({ last24h: 1, last7d: 1, last30d: 1, all: 1 })
  })

  it('agree with the Usage page, which leaves out sessions of slash commands alone', () => {
    prompt('real', 'C:\\Work\\App', '2026-12-30T09:00:00.000Z')
    prompt('real', 'C:\\Work\\App', '2026-12-30T10:00:00.000Z', 1)
    prompt('slash', 'C:\\Work\\App', '2026-12-30T11:00:00.000Z', 1)
    prompt('other', 'C:\\Else\\App', '2026-12-10T09:00:00.000Z')
    const { activity } = getUsageOverviewData(index, archive, identity, NOW)
    expect([activity.last7d.sessions, activity.last30d.sessions]).toEqual([1, 2])
    expect(activityOf('app')?.sessions).toEqual({ last24h: 0, last7d: 1, last30d: 1, all: 1 })
    expect(activityOf('other')?.sessions).toMatchObject({ last7d: 0, last30d: 1 })
  })

  it('a session that moved between two projects counts in both', () => {
    prompt('moved', 'C:\\Work\\App', '2026-12-31T09:00:00.000Z')
    prompt('moved', 'C:\\Else\\App', '2026-12-31T10:00:00.000Z')
    expect(['app', 'other'].map((id) => activityOf(id)?.sessions.all)).toEqual([1, 1])
  })
})

describe('when a project was last active', () => {
  it('is its latest prompt, slash command or session start, from the archive or the index', () => {
    prompt('a', 'C:\\Work\\App', '2026-12-01T09:00:00.000Z')
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-01T09:00:00.000Z')
    prompt('a', 'D:\\trees\\fix', '2026-12-02T09:00:00.000Z', 1)
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-02T09:00:00.000Z')
    archivedSession('b', 'C:\\Work\\App', '2026-12-03T09:00:00.000Z')
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-03T09:00:00.000Z')
    indexSession('c', 'C:\\Work\\App', '2026-12-04T09:00:00.000Z')
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-04T09:00:00.000Z')
  })

  it('is known for a project whose sessions hold no typed prompt', () => {
    indexSession('headless', 'C:\\Else\\App', '2026-12-04T09:00:00.000Z')
    expect(activityOf('other')).toEqual({
      id: 'other',
      sessions: { last24h: 0, last7d: 0, last30d: 0, all: 0 },
      lastActiveAt: '2026-12-04T09:00:00.000Z'
    })
  })

  it('follows a session a program keeps using, from the archive or the index', () => {
    const turn = (session: string, at: string): void => {
      archive
        .prepare("INSERT INTO history_turns VALUES (?, ?, ?, 'opus', ?, 1, 1, 0, 0)")
        .run(at, at, session, at)
    }
    archivedSession('daily', 'C:\\Work\\App', '2026-12-01T09:00:00.000Z')
    turn('daily', '2026-12-20T09:00:00.000Z')
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-20T09:00:00.000Z')
    indexSession('daily', 'C:\\Work\\App', '2026-12-01T09:00:00.000Z')
    indexResponse('daily', '2026-12-31T09:00:00.000Z')
    expect(activityOf('app')).toMatchObject({
      sessions: { all: 0 },
      lastActiveAt: '2026-12-31T09:00:00.000Z'
    })
  })

  it('finds the session in use among many that started later', () => {
    const last = '2026-12-31T09:00:00.000Z'
    indexSession('daily', 'C:\\Work\\App', '2026-12-01T09:00:00.000Z', last)
    indexResponse('daily', last)
    for (let number = 10; number < 60; number++)
      indexSession(`short-${number}`, 'C:\\Work\\App', `2026-12-20T09:${number}:00.000Z`)
    expect(activityOf('app')?.lastActiveAt).toBe(last)
  })

  it('is never in the future, after a clock was set back', () => {
    prompt('a', 'C:\\Work\\App', '2026-12-30T09:00:00.000Z')
    prompt('a', 'C:\\Work\\App', '2027-03-01T09:00:00.000Z')
    indexSession('b', 'C:\\Work\\App', '2027-03-01T09:00:00.000Z')
    expect(activityOf('app')?.lastActiveAt).toBe('2026-12-30T09:00:00.000Z')
  })
})

describe('the list', () => {
  it('leaves out projects with no activity, and folders no project is known for', () => {
    prompt('a', 'C:\\Work\\App', '2026-12-30T09:00:00.000Z')
    prompt('b', 'E:\\unknown', '2026-12-30T09:00:00.000Z')
    const { projects } = listProjectActivity(index, archive, identity, NOW)
    expect(projects.map(({ id }) => id)).toEqual(['app'])
    expect(JSON.stringify(projects)).not.toContain('unknown')
  })

  it('says since when prompts were kept', () => {
    expect(listProjectActivity(index, archive, identity, NOW).since).toBeNull()
    archive.exec(`INSERT INTO history_coverage VALUES
      ('2026-11-01T00:00:00.000Z', '2026-12-31T00:00:00.000Z'),
      ('2026-08-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z')`)
    expect(listProjectActivity(index, archive, identity, NOW).since).toBe(
      '2026-08-01T00:00:00.000Z'
    )
  })
})
