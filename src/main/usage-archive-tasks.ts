import { Worker } from 'worker_threads'
import type { ArchiveErrorCode, ArchiveSummary } from '../shared/usage-archive'
import type { ArchiveContents } from './db/archive-contents'
import { markDatabaseLoaded } from './ingest/scan-all'
import { ArchiveError, type ArchiveHealth } from './usage-archive-files'
import type { BackupOrigin } from './usage-backup'

// better-sqlite3 blocks the thread it runs on, and checking or copying a large archive takes
// seconds, so all of it happens in usage-archive-worker.ts.
export type ArchiveRequest =
  | { task: 'health'; archivePath: string }
  | { task: 'contents'; archivePath: string }
  | {
      task: 'back-up'
      archivePath: string
      destination: string
      privateDirectory: string
      origin: BackupOrigin
    }
  | { task: 'inspect'; chosenPath: string; archivePath: string; claudeFolder: string }
  | { task: 'restore'; archivePath: string; origin: BackupOrigin }
  | { task: 'undo'; archivePath: string; createdAt: string; origin: BackupOrigin }

interface ArchiveResults {
  health: ArchiveHealth
  contents: ArchiveContents
  'back-up': void
  inspect: ArchiveSummary
  restore: void
  undo: void
}
export type ArchiveResult<Request extends ArchiveRequest> = ArchiveResults[Request['task']]

export type ArchiveReply =
  { ok: true; value: unknown } | { ok: false; code: ArchiveErrorCode; message: string }

export interface ArchiveTask<Result> {
  result: Promise<Result>
  // Blocks this thread, for an app that is exiting (scan-all.ts, markDatabaseLoaded).
  waitForDatabaseLoad: () => void
}

const EXIT_LOAD_WAIT_MS = 1_000

export function startArchiveTask<Request extends ArchiveRequest>(
  entry: string | URL,
  request: Request
): ArchiveTask<ArchiveResult<Request>> {
  const databaseLoaded = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
  const worker = new Worker(entry, { workerData: { request, databaseLoaded } })
  const result = new Promise<ArchiveResult<Request>>((resolve, reject) => {
    worker.once('message', (reply: ArchiveReply) => {
      if (reply.ok) resolve(reply.value as ArchiveResult<Request>)
      else reject(new ArchiveError(reply.code, reply.message))
    })
    worker.once('error', (error) =>
      reject(new ArchiveError('unexpected', error.message, { cause: error }))
    )
    worker.once('exit', (code) => {
      markDatabaseLoaded(databaseLoaded)
      reject(new ArchiveError('unexpected', `The archive worker stopped early (${code})`))
    })
  })
  return {
    result,
    waitForDatabaseLoad: () => void Atomics.wait(databaseLoaded, 0, 0, EXIT_LOAD_WAIT_MS)
  }
}
