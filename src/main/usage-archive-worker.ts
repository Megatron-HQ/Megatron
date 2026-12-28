import Database from 'better-sqlite3'
import { parentPort, workerData } from 'worker_threads'
import { readArchiveContents } from './db/archive-contents'
import { markDatabaseLoaded } from './ingest/scan-all'
import { archiveHealth, toArchiveError } from './usage-archive-files'
import type { ArchiveReply, ArchiveRequest } from './usage-archive-tasks'
import { writeBackup } from './usage-backup'
import { inspectBackup, restoreBackup, undoRestore } from './usage-restore'

const { request, databaseLoaded } = workerData as {
  request: ArchiveRequest
  databaseLoaded: Int32Array
}

function run(): unknown {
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

async function reply(): Promise<ArchiveReply> {
  try {
    // The first open is what loads the native module.
    new Database(':memory:').close()
    markDatabaseLoaded(databaseLoaded)
    return { ok: true, value: await run() }
  } catch (error) {
    const { code, message } = toArchiveError(error, 'archive_damaged')
    return { ok: false, code, message }
  }
}

parentPort?.postMessage(await reply())
