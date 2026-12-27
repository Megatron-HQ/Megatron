import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ChosenBackup, UsageHistoryOutcome } from '../shared/usage-archive'
import { readArchiveContents } from './db/archive-contents'
import { openUsageArchive } from './db/usage-archive'
import { archiveHealth, setDamagedArchiveAside } from './usage-archive-files'
import type { ArchiveRequest } from './usage-archive-tasks'
import { writeBackup } from './usage-backup'
import { createUsageHistory, suggestedBackupPath, type UsageHistory } from './usage-history-service'
import { inspectBackup, restoreBackup, undoRestore } from './usage-restore'

const DAMAGED = 'damaged '.repeat(1024)
let root: string
let archivePath: string
let chosen: string
let clock: number
let claudeFolder: string
let lastBackup: string | null
let events: string[]
let problems: string[]
let beforeRun: (request: ArchiveRequest) => void | Promise<void>
let history: UsageHistory
// The one the open confirmation shows.
let selection: number

// The real engine, called here instead of in its worker.
async function runHere(request: ArchiveRequest): Promise<unknown> {
  events.push(request.task)
  await beforeRun(request)
  switch (request.task) {
    case 'health':
      return archiveHealth(request.archivePath)
    case 'contents':
      return readArchiveContents(request.archivePath)
    case 'back-up':
      return writeBackup(request)
    case 'inspect':
      return inspectBackup(request)
    case 'restore':
      return restoreBackup(request)
    case 'undo':
      return undoRestore(request)
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'megatron-history-service-'))
  mkdirSync(join(root, 'megatron'))
  archivePath = join(root, 'megatron', 'usage-history.db')
  chosen = join(root, 'backup.db')
  clock = Date.UTC(2026, 11, 24, 12)
  claudeFolder = '/home/ada/.claude'
  lastBackup = null
  events = []
  problems = []
  beforeRun = () => undefined
  selection = 0
  history = createUsageHistory({
    archivePath: () => archivePath,
    privateDirectory: join(root, 'megatron'),
    claudeFolder: () => ({ key: claudeFolder, path: claudeFolder }),
    appVersion: '0.7.0',
    now: () => new Date((clock += 1000)),
    run: runHere as never,
    checkHealth: (path) => runHere({ task: 'health', archivePath: path }) as never,
    holdScans: async () => {
      events.push('hold')
      return () => void events.push('release')
    },
    startFreshArchive: (now) => {
      events.push('fresh')
      return setDamagedArchiveAside(archivePath, now)
    },
    lastBackup: { read: () => lastBackup, write: (at) => void (lastBackup = at) },
    changed: () => void events.push('changed'),
    reportProblem: (code) => void problems.push(code)
  })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function setPrompts(...ids: string[]): void {
  const archive = openUsageArchive(archivePath)
  archive.exec('DELETE FROM history_prompts')
  for (const id of ids)
    archive
      .prepare("INSERT INTO history_prompts VALUES (?, '/repo', '2026-11-01T00:00:00.000Z', 0, 1)")
      .run(id)
  archive.close()
}
function prompts(): unknown {
  const archive = openUsageArchive(archivePath)
  try {
    return archive.prepare('SELECT session_id FROM history_prompts ORDER BY 1').pluck().all()
  } finally {
    archive.close()
  }
}
const pick = async (): Promise<string> => chosen

it('reports a failed job as a problem, and a cancelled one as none', async () => {
  expect(await history.backUp(async () => null)).toEqual({ outcome: 'canceled' })
  expect(problems).toEqual([])
  writeFileSync(chosen, DAMAGED)
  expect(await history.chooseBackup(pick)).toMatchObject({ outcome: 'failed' })
  expect(problems).toEqual(['usage_history_failed'])
})

async function choose(): Promise<ChosenBackup> {
  const choice = await history.chooseBackup(pick)
  if (choice.outcome === 'chosen') selection = choice.selection
  return choice
}
const restore = (otherFolderConfirmed: boolean): Promise<UsageHistoryOutcome> =>
  history.restore(selection, otherFolderConfirmed)
const cancel = async (): Promise<null> => null
const privateCopies = (): string[] =>
  readdirSync(join(root, 'megatron')).filter((name) => name.includes('restore-source'))

describe('backing up', () => {
  it('suggests the Documents folder', () => {
    expect(suggestedBackupPath('backup.db', () => root)).toBe(join(root, 'backup.db'))
  })

  // Electron throws when Windows has no such folder: deleted, or moved to a drive that is gone.
  it('still suggests a name when there is no Documents folder', () => {
    const missing = (): string => {
      throw new Error("Failed to get 'documents' path")
    }
    expect(suggestedBackupPath('backup.db', missing)).toBe('backup.db')
  })

  it('saves the file, remembers when, and leaves scans alone', async () => {
    setPrompts('a')
    let suggested = ''
    const outcome = await history.backUp(async (name) => {
      suggested = name
      return chosen
    })
    expect(outcome).toEqual({ outcome: 'done' })
    expect(suggested).toMatch(/^megatron-usage-2026-12-2\d\.db$/)
    expect(existsSync(chosen)).toBe(true)
    expect((await history.status()).lastBackupAt).toBe(lastBackup)
    expect(lastBackup).toMatch(/^2026-12-24T12:/)
    expect(events).not.toContain('hold')
  })

  it('does nothing when the dialog is closed', async () => {
    expect(await history.backUp(cancel)).toEqual({ outcome: 'canceled' })
    expect(events).toEqual([])
    expect(lastBackup).toBeNull()
  })

  it('reports why it failed and keeps the previous backup date', async () => {
    lastBackup = '2026-12-01T00:00:00.000Z'
    writeFileSync(archivePath, DAMAGED)
    expect(await history.backUp(pick)).toEqual({ outcome: 'failed', code: 'archive_damaged' })
    expect(lastBackup).toBe('2026-12-01T00:00:00.000Z')
  })
})

describe('restoring', () => {
  beforeEach(async () => {
    setPrompts('from-backup')
    await history.backUp(pick)
    setPrompts('current')
    events = []
  })

  it('combines after confirmation while scans wait, then asks for a new scan', async () => {
    const choice = await choose()
    expect(choice).toMatchObject({
      outcome: 'chosen',
      archiveDamaged: false,
      currentClaudeFolder: '/home/ada/.claude',
      summary: { prompts: 1, sameClaudeFolder: true }
    })
    expect(prompts()).toEqual(['current'])
    events = []
    expect(await restore(false)).toEqual({ outcome: 'done' })
    expect(events).toEqual(['hold', 'restore', 'release', 'changed'])
    expect(prompts()).toEqual(['current', 'from-backup'])
  })

  it('refuses a backup from another folder until that is confirmed too', async () => {
    claudeFolder = '/home/ada/.claude-work'
    expect(await choose()).toMatchObject({ summary: { sameClaudeFolder: false } })
    expect(await restore(false)).toEqual({ outcome: 'failed', code: 'other_folder' })
    expect(prompts()).toEqual(['current'])
    expect(await restore(true)).toEqual({ outcome: 'done' })
    expect(prompts()).toEqual(['current', 'from-backup'])
  })

  it('refuses a hand-made copy of unknown origin until that is confirmed too', async () => {
    writeFileSync(chosen, readFileSync(archivePath))
    expect(await choose()).toMatchObject({ summary: { sameClaudeFolder: null } })
    expect(await restore(false)).toEqual({ outcome: 'failed', code: 'other_folder' })
  })

  it('refuses to restore when nothing was chosen, or the choice was given up', async () => {
    expect(await restore(true)).toMatchObject({ outcome: 'failed' })
    await choose()
    history.discardBackup(selection)
    expect(privateCopies()).toEqual([])
    expect(await restore(true)).toMatchObject({ outcome: 'failed' })
    expect(prompts()).toEqual(['current'])
  })

  // Settings can choose another file while the Usage view still asks about the first.
  it('restores only the backup its confirmation showed', async () => {
    await choose()
    const shown = selection
    await choose()
    expect(await history.restore(shown, true)).toEqual({
      outcome: 'failed',
      code: 'choice_replaced'
    })
    expect(prompts()).toEqual(['current'])
    history.discardBackup(shown)
    expect(await restore(false)).toEqual({ outcome: 'done' })
  })

  it('restores each choice once', async () => {
    await choose()
    await restore(false)
    expect(await restore(false)).toMatchObject({ outcome: 'failed' })
  })

  it('forgets an earlier choice when a new file cannot be used', async () => {
    await choose()
    writeFileSync(chosen, 'not a backup')
    expect(await choose()).toEqual({ outcome: 'failed', code: 'not_an_archive' })
    expect(await restore(true)).toMatchObject({ outcome: 'failed' })
    expect(prompts()).toEqual(['current'])
  })

  it('starts a new archive from the backup when the current one is damaged', async () => {
    writeFileSync(archivePath, DAMAGED)
    expect(await choose()).toMatchObject({ archiveDamaged: true })
    expect(await restore(false)).toEqual({ outcome: 'done' })
    expect(prompts()).toEqual(['from-backup'])
    const aside = readdirSync(join(root, 'megatron')).find((name) => name.includes('.damaged-'))
    expect(readFileSync(join(root, 'megatron', aside!), 'utf8')).toBe(DAMAGED)
  })

  it('says a new history was started when the restore after it fails, and scans again', async () => {
    writeFileSync(archivePath, DAMAGED)
    await choose()
    beforeRun = ({ task }) => {
      if (task === 'restore' && events.includes('fresh'))
        throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    events = []
    expect(await restore(false)).toEqual({
      outcome: 'failed',
      code: 'disk_full',
      startedFresh: true
    })
    expect(events).toEqual(['hold', 'restore', 'fresh', 'restore', 'release', 'changed'])
    beforeRun = () => undefined
    expect(await restore(false)).toEqual({ outcome: 'done' })
    expect(prompts()).toEqual(['from-backup'])
  })

  it('never sets the archive aside when the user was not told it is damaged', async () => {
    await choose()
    writeFileSync(archivePath, DAMAGED)
    expect(await restore(false)).toEqual({ outcome: 'failed', code: 'archive_damaged' })
    expect(readFileSync(archivePath, 'utf8')).toBe(DAMAGED)
  })

  it('lets scans go on after a failure, and can be tried again', async () => {
    await choose()
    beforeRun = () => {
      throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    }
    events = []
    expect(await restore(false)).toEqual({ outcome: 'failed', code: 'disk_full' })
    expect(events).toEqual(['hold', 'restore', 'release'])
    beforeRun = () => undefined
    expect(await restore(false)).toEqual({ outcome: 'done' })
  })
})

describe('undoing and starting fresh', () => {
  it('lists the safety copies and returns to one', async () => {
    setPrompts('from-backup')
    await history.backUp(pick)
    setPrompts('current')
    await choose()
    await restore(false)
    const { safetyCopies } = await history.status()
    expect(safetyCopies).toHaveLength(1)
    events = []
    expect(await history.undo(safetyCopies[0])).toEqual({ outcome: 'done' })
    expect(events).toEqual(['hold', 'undo', 'release', 'changed'])
    expect(prompts()).toEqual(['current'])
  })

  it('starts fresh only from a damaged archive', async () => {
    setPrompts('current')
    expect(await history.startFresh()).toMatchObject({ outcome: 'failed' })
    expect(prompts()).toEqual(['current'])
    writeFileSync(archivePath, DAMAGED)
    expect((await history.status()).health).toBe('damaged')
    events = []
    expect(await history.startFresh()).toEqual({ outcome: 'done' })
    expect(events).toEqual(['hold', 'fresh', 'release', 'changed'])
    expect((await history.status()).health).toBe('ok')
  })
})

describe('one thing at a time', () => {
  it('refuses a second job while one runs, and lets a relaunch wait for it', async () => {
    setPrompts('a')
    let finish!: () => void
    beforeRun = () => new Promise<void>((resolve) => (finish = resolve))
    const running = history.backUp(pick)
    await expect.poll(() => events).toContain('back-up')
    expect(await choose()).toEqual({ outcome: 'failed', code: 'busy' })
    let idle = false
    const waiting = history.idle().then(() => (idle = true))
    await Promise.resolve()
    expect(idle).toBe(false)
    finish()
    expect(await running).toEqual({ outcome: 'done' })
    await waiting
  })
})
