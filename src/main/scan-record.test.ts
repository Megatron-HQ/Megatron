import { describe, expect, it } from 'vitest'
import { createScanRecord } from './scan-record'

describe('createScanRecord', () => {
  it("keeps each source's latest result when a smaller scan follows a full one", () => {
    const record = createScanRecord()
    record.add([{ name: 'scanTranscripts', status: 'complete' }], '2026-12-27T10:00:00.000Z')
    record.add([{ name: 'scanSkills', status: 'complete' }], '2026-12-27T10:00:01.000Z')
    record.add(
      [{ name: 'scanSkills', status: 'failed', failureReason: 'timeout' }],
      '2026-12-27T11:00:00.000Z'
    )
    expect(record.sources()).toEqual([
      {
        source: { name: 'scanTranscripts', status: 'complete' },
        finishedAt: '2026-12-27T10:00:00.000Z'
      },
      {
        source: { name: 'scanSkills', status: 'failed', failureReason: 'timeout' },
        finishedAt: '2026-12-27T11:00:00.000Z'
      }
    ])
  })

  it('forgets a stopped worker once another scan reads something', () => {
    const record = createScanRecord()
    record.add(
      [{ name: 'scanWorker', status: 'failed', failureReason: 'worker_crash' }],
      '2026-12-27T10:00:00.000Z'
    )
    expect(record.sources()).toHaveLength(1)
    record.add([{ name: 'scanSkills', status: 'complete' }], '2026-12-27T11:00:00.000Z')
    expect(record.sources().map(({ source }) => source.name)).toEqual(['scanSkills'])
  })
})
