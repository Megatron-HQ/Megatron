import { parentPort, workerData } from 'worker_threads'
import Database from 'better-sqlite3'
import { markDatabaseLoaded } from './ingest/scan-all'
import type { UsageReaderMessage, UsageReaderReply } from './usage-reader'
import { openUsageReads, type UsageReadPaths, type UsageReads } from './usage-reads'

const { databaseLoaded, ...paths } = workerData as UsageReadPaths & { databaseLoaded: Int32Array }
// The first open is what loads the native module.
new Database(':memory:').close()
markDatabaseLoaded(databaseLoaded)

let reads: UsageReads | undefined

function reply({ id, request }: Extract<UsageReaderMessage, { id: number }>): UsageReaderReply {
  try {
    reads ??= openUsageReads(paths)
    return { id, ok: true, value: reads.answer(request) }
  } catch (error) {
    return { id, ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

parentPort?.on('message', (message: UsageReaderMessage) => {
  if (!message.close) return parentPort?.postMessage(reply(message))
  reads?.close()
  parentPort?.close()
})
