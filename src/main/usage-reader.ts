import { Worker } from 'worker_threads'
import { markDatabaseLoaded } from './ingest/scan-all'
import type { UsageReadPaths, UsageReadRequest, UsageReadResult } from './usage-reads'

export type UsageReaderMessage =
  { close: true } | { close?: undefined; id: number; request: UsageReadRequest }
export type UsageReaderReply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; message: string }

export interface UsageReader {
  read: <Name extends UsageReadRequest['read']>(
    request: UsageReadRequest<Name>
  ) => Promise<UsageReadResult<Name>>
  // Resolves once the worker has ended and its files are free. Call it with no read running; the
  // next read starts a new worker.
  close: () => Promise<void>
  // Blocks this thread, for an app that is exiting (scan-all.ts, markDatabaseLoaded).
  waitForDatabaseLoad: () => void
}

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}
interface Running {
  worker: Worker
  pending: Map<number, Pending>
  databaseLoaded: Int32Array
  ended: Promise<void>
}

const EXIT_LOAD_WAIT_MS = 1_000

// One worker for every read, kept between them: opening the databases anew each time would throw
// away their caches. `paths` is asked when a worker starts.
export function createUsageReader(entry: string | URL, paths: () => UsageReadPaths): UsageReader {
  let running: Running | null = null
  let lastId = 0

  function start(): Running {
    const databaseLoaded = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
    const worker = new Worker(entry, { workerData: { ...paths(), databaseLoaded } })
    const pending = new Map<number, Pending>()
    let failure = new Error('The usage reader stopped early')
    const ended = new Promise<void>((resolve) => {
      worker.once('exit', () => {
        markDatabaseLoaded(databaseLoaded)
        if (running === started) running = null
        for (const { reject } of pending.values()) reject(failure)
        resolve()
      })
    })
    const started: Running = { worker, pending, databaseLoaded, ended }
    // Always followed by 'exit'.
    worker.once('error', (error) => (failure = error))
    worker.on('message', (reply: UsageReaderReply) => {
      const waiting = pending.get(reply.id)
      pending.delete(reply.id)
      if (reply.ok) waiting?.resolve(reply.value)
      else waiting?.reject(new Error(reply.message))
    })
    return started
  }

  return {
    read<Name extends UsageReadRequest['read']>(request: UsageReadRequest<Name>) {
      const { worker, pending } = (running ??= start())
      const id = ++lastId
      return new Promise<UsageReadResult<Name>>((resolve, reject) => {
        pending.set(id, { resolve: resolve as Pending['resolve'], reject })
        worker.postMessage({
          id,
          request: request as UsageReadRequest
        } satisfies UsageReaderMessage)
      })
    },
    async close() {
      if (!running) return
      const { worker, ended } = running
      running = null
      worker.postMessage({ close: true } satisfies UsageReaderMessage)
      await ended
    },
    waitForDatabaseLoad() {
      if (running) Atomics.wait(running.databaseLoaded, 0, 0, EXIT_LOAD_WAIT_MS)
    }
  }
}
