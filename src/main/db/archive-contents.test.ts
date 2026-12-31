import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readArchiveContents } from './archive-contents'
import { openUsageArchive } from './usage-archive'

let folder: string
let path: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'megatron-archive-contents-'))
  path = join(folder, 'usage-history.db')
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

describe('readArchiveContents', () => {
  it('reads an empty archive as nothing recorded', () => {
    openUsageArchive(path).close()
    expect(readArchiveContents(path)).toEqual({
      prompts: 0,
      sessions: 0,
      responses: 0,
      skillUses: 0,
      mcpCalls: 0,
      agentRuns: 0,
      firstActivityAt: null,
      lastActivityAt: null,
      promptCoverage: { ranges: 0, startAt: null, endAt: null },
      transcriptCoverage: { ranges: 0, startAt: null, endAt: null }
    })
  })

  it('counts repeated prompts and spans every coverage range', () => {
    const archive = openUsageArchive(path)
    archive
      .prepare('INSERT INTO history_prompts VALUES (?, ?, ?, 0, ?)')
      .run('session', '/work', '2026-10-02T00:00:00.000Z', 3)
    archive.exec(`INSERT INTO history_coverage VALUES
      ('2026-10-01T00:00:00.000Z', '2026-10-05T00:00:00.000Z'),
      ('2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`)
    archive.close()
    expect(readArchiveContents(path)).toMatchObject({
      prompts: 3,
      firstActivityAt: '2026-10-02T00:00:00.000Z',
      lastActivityAt: '2026-10-02T00:00:00.000Z',
      promptCoverage: {
        ranges: 2,
        startAt: '2026-10-01T00:00:00.000Z',
        endAt: '2026-12-01T00:00:00.000Z'
      }
    })
  })
})
