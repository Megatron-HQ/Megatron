import { join } from 'path'
import type {
  ArchiveErrorCode,
  ArchiveSummary,
  ChosenBackup,
  UsageHistoryFailure,
  UsageHistoryOutcome,
  UsageHistoryStatus
} from '../shared/usage-archive'
import { listSafetyCopies, toArchiveError } from './usage-archive-files'
import type { ArchiveRequest, ArchiveResult } from './usage-archive-tasks'
import type { BackupOrigin } from './usage-backup'
import { discardRestoreSource } from './usage-restore'

export interface UsageHistoryDependencies {
  archivePath: () => string
  privateDirectory: string
  // key: the canonical folder, which decides whose history this is. path: how the user spells it.
  claudeFolder: () => { key: string; path: string }
  appVersion: string
  now: () => Date
  run: <Request extends ArchiveRequest>(request: Request) => Promise<ArchiveResult<Request>>
  // Resolves once no Scan writes the archive; scans wait until the returned function is called.
  holdScans: () => Promise<() => void>
  startFreshArchive: (now: Date) => string
  lastBackup: { read: () => string | null; write: (at: string) => void }
  // The archive holds something else now: scan again, so it is brought up to date.
  changed: () => void
}

// The native dialog belongs to the requesting window, so each call brings its own.
type PickFile = () => Promise<string | null>

export interface UsageHistory {
  status: () => Promise<UsageHistoryStatus>
  backUp: (pick: (suggestedName: string) => Promise<string | null>) => Promise<UsageHistoryOutcome>
  chooseBackup: (pick: PickFile) => Promise<ChosenBackup>
  restore: (otherFolderConfirmed: boolean) => Promise<UsageHistoryOutcome>
  undo: (createdAt: string) => Promise<UsageHistoryOutcome>
  startFresh: () => Promise<UsageHistoryOutcome>
  discardBackup: () => void
  // Resolves once no job is running, so a relaunch doesn't cut one short.
  idle: () => Promise<void>
}

function suggestedName(now: Date): string {
  const [month, day] = [now.getMonth() + 1, now.getDate()].map((part) =>
    String(part).padStart(2, '0')
  )
  return `megatron-usage-${now.getFullYear()}-${month}-${day}.db`
}

// Without a folder the dialog opens where it last was, so a missing one never blocks a backup.
export function suggestedBackupPath(name: string, documentsFolder: () => string): string {
  try {
    return join(documentsFolder(), name)
  } catch {
    return name
  }
}

const failed = (code: ArchiveErrorCode): UsageHistoryFailure => ({ outcome: 'failed', code })

export function createUsageHistory(deps: UsageHistoryDependencies): UsageHistory {
  // What the user confirmed is what main inspected: the window only answers yes or no.
  let chosen: { summary: ArchiveSummary; archiveDamaged: boolean } | null = null
  let running: Promise<unknown> | null = null

  const origin = (): BackupOrigin => ({
    appVersion: deps.appVersion,
    claudeFolder: deps.claudeFolder().key,
    now: deps.now()
  })

  async function exclusively<Result>(
    job: () => Promise<Result>
  ): Promise<Result | UsageHistoryFailure> {
    if (running) return failed('busy')
    const attempt = job().catch((error: unknown) => {
      const { code, message } = toArchiveError(error, 'archive_damaged')
      console.error(`[usage-history] ${code}: ${message}`)
      return failed(code)
    })
    running = attempt
    try {
      return await attempt
    } finally {
      running = null
    }
  }

  async function changeArchive(change: () => Promise<unknown>): Promise<UsageHistoryOutcome> {
    const release = await deps.holdScans()
    try {
      await change()
    } finally {
      release()
    }
    deps.changed()
    return { outcome: 'done' }
  }

  function discardBackup(): void {
    chosen = null
    discardRestoreSource(deps.archivePath())
  }

  async function restoreChosen(archiveDamaged: boolean): Promise<void> {
    const restore = (): Promise<void> =>
      deps.run({ task: 'restore', archivePath: deps.archivePath(), origin: origin() })
    try {
      await restore()
    } catch (error) {
      // Setting an archive aside is only for one the confirmation already called damaged.
      if (!archiveDamaged || toArchiveError(error, 'damaged').code !== 'archive_damaged')
        throw error
      deps.startFreshArchive(deps.now())
      await restore()
    }
  }

  return {
    async status() {
      const archivePath = deps.archivePath()
      return {
        health: await deps.run({ task: 'health', archivePath }),
        lastBackupAt: deps.lastBackup.read(),
        safetyCopies: listSafetyCopies(archivePath).map((copy) => copy.createdAt)
      }
    },
    backUp: (pick) =>
      exclusively<UsageHistoryOutcome>(async () => {
        const destination = await pick(suggestedName(deps.now()))
        if (destination === null) return { outcome: 'canceled' }
        const from = origin()
        await deps.run({
          task: 'back-up',
          archivePath: deps.archivePath(),
          destination,
          privateDirectory: deps.privateDirectory,
          origin: from
        })
        deps.lastBackup.write(from.now.toISOString())
        return { outcome: 'done' }
      }),
    chooseBackup: (pick) =>
      exclusively<ChosenBackup>(async () => {
        const chosenPath = await pick()
        if (chosenPath === null) return { outcome: 'canceled' }
        discardBackup()
        const archivePath = deps.archivePath()
        const { key, path } = deps.claudeFolder()
        const summary = await deps.run({
          task: 'inspect',
          chosenPath,
          archivePath,
          claudeFolder: key
        })
        const archiveDamaged = (await deps.run({ task: 'health', archivePath })) === 'damaged'
        chosen = { summary, archiveDamaged }
        return { outcome: 'chosen', summary, currentClaudeFolder: path, archiveDamaged }
      }),
    restore: (otherFolderConfirmed) =>
      exclusively<UsageHistoryOutcome>(async () => {
        if (chosen === null) return failed('file_access')
        const { summary, archiveDamaged } = chosen
        if (summary.sameClaudeFolder !== true && !otherFolderConfirmed)
          return failed('other_folder')
        const outcome = await changeArchive(() => restoreChosen(archiveDamaged))
        chosen = null
        return outcome
      }),
    undo: (createdAt) =>
      exclusively(() =>
        changeArchive(() =>
          deps.run({ task: 'undo', archivePath: deps.archivePath(), createdAt, origin: origin() })
        )
      ),
    startFresh: () =>
      exclusively(() => changeArchive(async () => deps.startFreshArchive(deps.now()))),
    discardBackup() {
      // A running restore is still reading the copy, and removes it itself.
      if (!running) discardBackup()
    },
    async idle() {
      while (running) await running
    }
  }
}
