import { join } from 'path'
import type {
  ArchiveErrorCode,
  ArchiveSummary,
  ChosenBackup,
  UsageHistoryFailure,
  UsageHistoryOutcome,
  UsageHistoryStatus
} from '../shared/usage-archive'
import type { ProblemLog } from './problem-log'
import { listSafetyCopies, toArchiveError, type ArchiveHealth } from './usage-archive-files'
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
  // Waits while a change holds the archive, so it must not be called from inside one.
  checkHealth: (archivePath: string) => Promise<ArchiveHealth>
  // Resolves once nothing reads or writes the archive; scans and checks then wait for the release.
  holdScans: () => Promise<() => void>
  startFreshArchive: (now: Date) => string
  lastBackup: { read: () => string | null; write: (at: string) => void }
  // The archive holds something else now: scan again, so it is brought up to date.
  changed: () => void
  reportProblem: ProblemLog['report']
}

// The native dialog belongs to the requesting window, so each call brings its own.
type PickFile = () => Promise<string | null>

export interface UsageHistory {
  status: () => Promise<UsageHistoryStatus>
  backUp: (pick: (suggestedName: string) => Promise<string | null>) => Promise<UsageHistoryOutcome>
  chooseBackup: (pick: PickFile) => Promise<ChosenBackup>
  restore: (selection: number, otherFolderConfirmed: boolean) => Promise<UsageHistoryOutcome>
  undo: (createdAt: string) => Promise<UsageHistoryOutcome>
  startFresh: () => Promise<UsageHistoryOutcome>
  discardBackup: (selection: number) => void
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
  let chosen: { selection: number; summary: ArchiveSummary; archiveDamaged: boolean } | null = null
  let selections = 0
  let running: Promise<unknown> | null = null

  function reportFailure(error: unknown): UsageHistoryFailure {
    const { code, message } = toArchiveError(error, 'archive_damaged')
    deps.reportProblem('usage_history_failed', `[usage-history] ${code}: ${message}`)
    return failed(code)
  }

  const origin = (): BackupOrigin => ({
    appVersion: deps.appVersion,
    claudeFolder: deps.claudeFolder().key,
    now: deps.now()
  })

  async function exclusively<Result>(
    job: () => Promise<Result>
  ): Promise<Result | UsageHistoryFailure> {
    if (running) return failed('busy')
    const attempt = job().catch(reportFailure)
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

  function discardChosen(): void {
    chosen = null
    discardRestoreSource(deps.archivePath())
  }

  async function restoreChosen(archiveDamaged: boolean, onFresh: () => void): Promise<void> {
    const restore = (): Promise<void> =>
      deps.run({ task: 'restore', archivePath: deps.archivePath(), origin: origin() })
    try {
      await restore()
    } catch (error) {
      // Setting an archive aside is only for one the confirmation already called damaged.
      if (!archiveDamaged || toArchiveError(error, 'damaged').code !== 'archive_damaged')
        throw error
      deps.startFreshArchive(deps.now())
      onFresh()
      await restore()
    }
  }

  return {
    async status() {
      const archivePath = deps.archivePath()
      return {
        health: await deps.checkHealth(archivePath),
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
        discardChosen()
        const archivePath = deps.archivePath()
        const { key, path } = deps.claudeFolder()
        const summary = await deps.run({
          task: 'inspect',
          chosenPath,
          archivePath,
          claudeFolder: key
        })
        const archiveDamaged = (await deps.checkHealth(archivePath)) === 'damaged'
        const selection = ++selections
        chosen = { selection, summary, archiveDamaged }
        return { outcome: 'chosen', selection, summary, currentClaudeFolder: path, archiveDamaged }
      }),
    restore: (selection, otherFolderConfirmed) =>
      exclusively<UsageHistoryOutcome>(async () => {
        if (chosen?.selection !== selection) return failed('choice_replaced')
        const confirmed = chosen
        const { summary, archiveDamaged } = confirmed
        if (summary.sameClaudeFolder !== true && !otherFolderConfirmed)
          return failed('other_folder')
        let startedFresh = false
        try {
          const outcome = await changeArchive(() =>
            restoreChosen(archiveDamaged, () => (startedFresh = true))
          )
          chosen = null
          return outcome
        } catch (error) {
          if (!startedFresh) throw error
          chosen = { ...confirmed, archiveDamaged: false }
          deps.changed()
          return { ...reportFailure(error), startedFresh }
        }
      }),
    undo: (createdAt) =>
      exclusively(() =>
        changeArchive(() =>
          deps.run({ task: 'undo', archivePath: deps.archivePath(), createdAt, origin: origin() })
        )
      ),
    startFresh: () =>
      exclusively(() => changeArchive(async () => deps.startFreshArchive(deps.now()))),
    discardBackup(selection) {
      // A running restore is still reading the copy, and removes it itself.
      if (!running && chosen?.selection === selection) discardChosen()
    },
    async idle() {
      while (running) await running
    }
  }
}
