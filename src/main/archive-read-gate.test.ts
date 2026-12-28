import { describe, expect, it } from 'vitest'
import { createArchiveReadGate } from './archive-read-gate'

function deferred(): { promise: Promise<void>; resolve: () => void; reject: () => void } {
  let resolve!: () => void
  let reject!: () => void
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve
    reject = () => onReject(new Error('failed'))
  })
  return { promise, resolve, reject }
}
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('createArchiveReadGate', () => {
  it('waits for running reads, failed ones included, before it holds the archive', async () => {
    const gate = createArchiveReadGate()
    const [good, bad] = [deferred(), deferred()]
    const reads = Promise.allSettled([gate.read(() => good.promise), gate.read(() => bad.promise)])
    let held = false
    const hold = gate.hold().then((release) => {
      held = true
      return release
    })
    good.resolve()
    await settled()
    expect(held).toBe(false)
    bad.reject()
    await hold
    expect(held).toBe(true)
    expect((await reads).map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
  })

  it('starts no read while a hold waits or lasts, then runs those that waited', async () => {
    const gate = createArchiveReadGate()
    const running = deferred()
    const events: string[] = []
    const first = gate.read(() => running.promise)
    const hold = gate.hold()
    const late = gate.read(async () => events.push('late'))
    await settled()
    expect(events).toEqual([])
    running.resolve()
    await first
    const release = await hold
    await settled()
    expect(events).toEqual([])
    release()
    await late
    expect(events).toEqual(['late'])
  })

  it('makes a second hold wait for the first', async () => {
    const gate = createArchiveReadGate()
    const release = await gate.hold()
    let held = false
    const second = gate.hold().then((releaseSecond) => {
      held = true
      return releaseSecond
    })
    await settled()
    expect(held).toBe(false)
    release()
    ;(await second)()
    expect(await gate.read(async () => 'read')).toBe('read')
  })
})
