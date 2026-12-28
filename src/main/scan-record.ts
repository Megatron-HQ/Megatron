import type { ScanSourceSummary } from '../shared/ipc'

// The name a stopped worker's failure carries when it was between sources (scan-all.ts).
const WORKER = 'scanWorker'

export interface ScanSourceRecord {
  source: ScanSourceSummary
  finishedAt: string
}

export interface ScanRecord {
  add: (sources: ScanSourceSummary[], finishedAt: string) => void
  sources: () => ScanSourceRecord[]
}

// The latest result of every source. A scan summary covers only its own scope, so after a plugin or
// inventory refresh it no longer says how transcripts or the archive did.
export function createScanRecord(): ScanRecord {
  const latest = new Map<string, ScanSourceRecord>()
  return {
    add(sources, finishedAt) {
      for (const source of sources) {
        latest.set(source.name, { source, finishedAt })
        // No source is ever named after the worker, so nothing else would replace its old failure.
        if (source.name !== WORKER) latest.delete(WORKER)
      }
    },
    sources: () => [...latest.values()]
  }
}
