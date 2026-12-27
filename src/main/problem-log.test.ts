import { describe, expect, it, vi } from 'vitest'
import { createProblemLog } from './problem-log'

describe('createProblemLog', () => {
  it('logs each problem as before and counts it by code alone', () => {
    const log = vi.fn()
    const problems = createProblemLog(log)
    const error = new Error('C:\\Users\\pat-example\\secret')
    problems.report('scan_failed', '[ingest] scan failed', error)
    problems.report('scan_failed', '[ingest] scan failed', error)
    problems.report('watch_failed', '[inventory] watch failed', error)
    expect(log).toHaveBeenCalledWith('[ingest] scan failed', error)
    expect(problems.counts()).toEqual([
      { code: 'scan_failed', count: 2 },
      { code: 'watch_failed', count: 1 }
    ])
  })
})
