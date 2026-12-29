import { describe, expect, it } from 'vitest'
import * as scans from './scan-all'
import type { ScanSummary } from '../../shared/ipc'

const summary: ScanSummary = {
  outcome: 'complete',
  completedAt: '2026-10-10T00:00:00.000Z',
  sources: []
}
const workerUrl = (body: string): URL => new URL(`data:text/javascript,${encodeURIComponent(body)}`)
const api = scans as typeof scans & {
  startScanWorker: (
    entry: URL,
    input: object,
    limits?: scans.ScanTimeLimits
  ) => { result: Promise<ScanSummary>; cancel: () => Promise<void> }
  createScanController: (
    start: () => { result: Promise<ScanSummary>; cancel: () => Promise<void> }
  ) => {
    request: (options?: { fresh?: boolean }) => Promise<ScanSummary>
    cancel: () => Promise<void>
  }
}

const idleTask: scans.ScanWorkerTask = {
  result: new Promise(() => {}),
  cancel: async () => undefined,
  waitForDatabaseLoad: () => undefined
}

const within = (totalMs: number): scans.ScanTimeLimits => ({ idleMs: totalMs, totalMs })
const wait = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)'

describe('isolated scans', () => {
  it('settles active and queued requests on suspension and starts once after resume', async () => {
    let starts = 0
    let finishCancellation!: () => void
    const controller = scans.createScanController(() => {
      starts++
      return {
        ...idleTask,
        result: new Promise<ScanSummary>(() => {}),
        cancel: () =>
          new Promise<void>((resolve) => {
            finishCancellation = resolve
          })
      }
    })
    const pending = ['all', 'inventory', 'plugins'].map((scope) =>
      controller.request({ scope: scope as scans.ScanScope }).catch((error) => error)
    )
    const suspended = controller.suspend()
    await Promise.resolve()
    expect((await Promise.all(pending)).every((error) => error instanceof Error)).toBe(true)
    await expect(controller.request()).rejects.toThrow('unavailable')
    expect(starts).toBe(1)
    finishCancellation()
    await suspended
    await expect(controller.request({ scope: 'inventory' })).rejects.toThrow('unavailable')
    controller.resume()
    void controller.request()
    expect(starts).toBe(2)
  })

  it('stops the active scan for a hold, and runs it and later requests after release', async () => {
    const starts: string[] = []
    const finishes: ((summary: ScanSummary) => void)[] = []
    let stopped = 0
    const controller = scans.createScanController((scope) => {
      starts.push(scope)
      return {
        ...idleTask,
        result: new Promise<ScanSummary>((resolve) => finishes.push(resolve)),
        cancel: async () => {
          stopped++
        }
      }
    })
    const active = controller.request()
    const release = await controller.hold()
    expect(stopped).toBe(1)
    const queued = controller.request({ scope: 'inventory' })
    controller.resume()
    await controller.cancel()
    expect(starts).toEqual(['all'])
    release()
    expect(starts).toEqual(['all', 'all'])
    finishes[1](summary)
    expect(await active).toEqual(summary)
    expect(starts).toEqual(['all', 'all', 'inventory'])
    finishes[2](summary)
    expect(await queued).toEqual(summary)
  })

  it('waits for every hold, and a hold released twice counts once', async () => {
    let starts = 0
    const controller = scans.createScanController(() => {
      starts++
      return idleTask
    })
    const first = await controller.hold()
    const second = await controller.hold()
    void controller.request()
    first()
    first()
    expect(starts).toBe(0)
    second()
    expect(starts).toBe(1)
  })

  it('goes on scanning when the active scan could not be stopped for a hold', async () => {
    const finishes: ((summary: ScanSummary) => void)[] = []
    const controller = scans.createScanController(() => ({
      ...idleTask,
      result: new Promise<ScanSummary>((resolve) => finishes.push(resolve)),
      cancel: async () => {
        throw new Error('stuck')
      }
    }))
    const active = controller.request()
    await expect(controller.hold()).rejects.toThrow('stuck')
    finishes[0](summary)
    expect(await active).toEqual(summary)
    void controller.request()
    expect(finishes).toHaveLength(2)
  })

  it('runs an inventory-only snapshot after a full scan without losing its queued request', async () => {
    const starts: string[] = []
    const finishes: ((summary: ScanSummary) => void)[] = []
    const controller = scans.createScanController((scope) => {
      starts.push(scope)
      return {
        ...idleTask,
        result: new Promise<ScanSummary>((resolve) => finishes.push(resolve)),
        cancel: async () => undefined
      }
    })
    const full = controller.request()
    const inventory = controller.request({ scope: 'inventory', fresh: true })
    finishes[0](summary)
    await full
    expect(starts).toEqual(['all', 'inventory'])
    finishes[1](summary)
    expect(await inventory).toEqual(summary)
  })

  it('waits for the final summary after source progress messages', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { parentPort, workerData } from 'node:worker_threads';
      parentPort.postMessage({ type: 'source-started', name: 'scanTranscripts' });
      parentPort.postMessage({ type: 'source-complete', source: { name: 'scanTranscripts', status: 'complete' } });
      setTimeout(() => parentPort.postMessage(workerData), 20);
    `),
      summary
    )
    expect(await task.result).toMatchObject(summary)
  })

  it('retains successful source results when a later source times out', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { parentPort } from 'node:worker_threads';
      parentPort.postMessage({ type: 'source-complete', source: { name: 'scanTranscripts', status: 'complete' } });
      parentPort.postMessage({ type: 'source-started', name: 'scanSkills' });
      while (true) {}
    `),
      {},
      within(500)
    )
    await expect(task.result).rejects.toMatchObject({
      summary: {
        outcome: 'partial',
        sources: [
          { name: 'scanTranscripts', status: 'complete' },
          { name: 'scanSkills', status: 'failed', failureReason: 'timeout' }
        ]
      }
    })
  })
  it('prioritizes a post-update plugin scan and resumes the interrupted full scan afterward', async () => {
    const starts: string[] = []
    const finishes: ((summary: ScanSummary) => void)[] = []
    const controller = scans.createScanController((scope) => {
      starts.push(scope)
      let rejectTask!: (error: Error) => void
      return {
        ...idleTask,
        result: new Promise<ScanSummary>((resolve, reject) => {
          finishes.push(resolve)
          rejectTask = reject
        }),
        cancel: async () => rejectTask(new Error('Interrupted'))
      }
    })
    const background = controller.request()
    const updated = controller.request({ scope: 'plugins', fresh: true })
    await new Promise((resolve) => setImmediate(resolve))
    expect(starts).toEqual(['all', 'plugins'])
    finishes[1]({ ...summary, sources: [{ name: 'scanPluginRegistry', status: 'complete' }] })
    expect((await updated).sources).toEqual([{ name: 'scanPluginRegistry', status: 'complete' }])
    expect(starts).toEqual(['all', 'plugins', 'all'])
    finishes[2](summary)
    expect(await background).toEqual(summary)
  })

  it('does not restart a preempted scan until a folder permission change is finished', async () => {
    let releaseCancellation!: () => void
    let finish!: (summary: ScanSummary) => void
    const starts: string[] = []
    const controller = scans.createScanController((scope) => {
      starts.push(scope)
      return {
        ...idleTask,
        result: new Promise<ScanSummary>((resolve) => (finish = resolve)),
        cancel: () => new Promise<void>((resolve) => (releaseCancellation = resolve))
      }
    })
    const background = controller.request()
    const updated = controller.request({ scope: 'plugins', fresh: true })
    const permissionChange = controller.cancel()
    await Promise.resolve()
    releaseCancellation()
    await permissionChange
    await Promise.resolve()
    expect(starts).toEqual(['all'])
    controller.request()
    expect(starts).toEqual(['all', 'plugins'])
    finish(summary)
    await updated
    finish(summary)
    await background
  })

  it('waits for a scan started after a plugin change instead of returning the older snapshot', async () => {
    let version = '1.0.0'
    const finishes: (() => void)[] = []
    const controller = api.createScanController(() => {
      const snapshot = version
      return {
        result: new Promise((resolve) => {
          finishes.push(() => resolve({ ...summary, completedAt: snapshot }))
        }),
        cancel: async () => undefined
      }
    })
    const background = controller.request()
    version = '2.0.0'
    const afterAction = controller.request({ fresh: true })
    const secondAction = controller.request({ fresh: true })
    finishes[0]()
    await Promise.resolve()
    expect(finishes).toHaveLength(2)
    finishes[1]()
    expect((await afterAction).completedAt).toBe('2.0.0')
    expect(await secondAction).toEqual(await afterAction)
    expect(await background).toEqual(await afterAction)
  })

  it('runs the requested fresh scan even if the older scan fails', async () => {
    let failOld!: (error: Error) => void
    let started = 0
    const controller = api.createScanController(() => ({
      result:
        started++ === 0
          ? new Promise<ScanSummary>((_resolve, reject) => {
              failOld = reject
            })
          : Promise.resolve(summary),
      cancel: async () => undefined
    }))
    const background = controller.request()
    const refreshed = controller.request({ fresh: true })
    failOld(new Error('Old scan failed'))
    expect(await refreshed).toEqual(summary)
    expect(await background).toEqual(summary)
    expect(started).toBe(2)
  })

  it('holds requests made during termination for the replacement scan', async () => {
    let started = 0
    let finish!: (value: ScanSummary) => void
    let releaseCancel!: () => void
    const controller = api.createScanController(() => {
      started++
      return {
        result: new Promise((resolve) => {
          finish = resolve
        }),
        cancel: () =>
          new Promise((resolve) => {
            releaseCancel = resolve
          })
      }
    })
    const first = controller.request()
    const cancelled = controller.cancel()
    const duringCancellation = controller.request()
    expect(duringCancellation).toBe(first)
    expect(started).toBe(1)
    await Promise.resolve()
    finish(summary)
    releaseCancel()
    await cancelled
    expect(started).toBe(1)
    const restarted = controller.request()
    expect(started).toBe(2)
    const replacement = { ...summary, completedAt: '2026-10-20T00:00:00.000Z' }
    finish(replacement)
    expect(await first).toEqual(replacement)
    expect(await duringCancellation).toEqual(replacement)
    expect(await restarted).toEqual(replacement)
  })
  // Stopping a worker while better-sqlite3's native code is still loading aborts the whole app.
  it('lets a worker finish loading its database module before a cancelled scan stops it', async () => {
    const loaded = new Int32Array(new SharedArrayBuffer(4))
    const task = api.startScanWorker(
      workerUrl(`
      import { workerData } from 'node:worker_threads';
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
      Atomics.store(workerData.loaded, 0, 1);
      Atomics.store(workerData.databaseLoaded, 0, 1); Atomics.notify(workerData.databaseLoaded, 0);
      while (true) {}
    `),
      { loaded }
    )
    const cancelled = expect(task.result).rejects.toThrow('Scan cancelled')
    await task.cancel()
    await cancelled
    expect(Atomics.load(loaded, 0)).toBe(1)
  })

  // Quitting tears the worker down just as abruptly, and an exiting app can't await anything.
  it('blocks a quitting app until the running worker has loaded its database module', async () => {
    const loaded = new Int32Array(new SharedArrayBuffer(4))
    const controller = scans.createScanController(() =>
      scans.startScanWorker(
        workerUrl(`
        import { workerData } from 'node:worker_threads';
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
        Atomics.store(workerData.loaded, 0, 1);
        Atomics.store(workerData.databaseLoaded, 0, 1); Atomics.notify(workerData.databaseLoaded, 0);
        while (true) {}
      `),
        { loaded }
      )
    )
    void controller.request().catch(() => undefined)
    controller.waitForDatabaseLoad()
    expect(Atomics.load(loaded, 0)).toBe(1)
    await controller.cancel()
  })

  it('does not hold up quitting when no scan is running', () => {
    const started = Date.now()
    scans.createScanController(() => ({ ...idleTask })).waitForDatabaseLoad()
    expect(Date.now() - started).toBeLessThan(100)
  })

  it('does not wait for a database module to load in a worker that already failed', async () => {
    const task = api.startScanWorker(workerUrl("throw new Error('fixture crash')"), {})
    await expect(task.result).rejects.toThrow('fixture crash')
    const started = Date.now()
    await task.cancel()
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('stops a worker that never finishes loading its database module', async () => {
    const task = api.startScanWorker(workerUrl('while(true) {}'), {}, within(200))
    const cancelled = expect(task.result).rejects.toThrow('Scan cancelled')
    await task.cancel()
    await cancelled
  })

  it('returns the worker result without blocking the calling event loop', async () => {
    const task = api.startScanWorker(
      workerUrl(
        "import {parentPort,workerData} from 'node:worker_threads'; parentPort.postMessage(workerData)"
      ),
      summary
    )
    expect(await task.result).toMatchObject(summary)
  })

  it('delivers the replacement result after terminating a real running worker', async () => {
    let started = 0
    const controller = api.createScanController(() =>
      api.startScanWorker(
        started++ === 0
          ? workerUrl(
              "import {workerData} from 'node:worker_threads'; Atomics.store(workerData.databaseLoaded, 0, 1); Atomics.notify(workerData.databaseLoaded, 0); while(true) {}"
            )
          : workerUrl(
              "import {parentPort,workerData} from 'node:worker_threads'; parentPort.postMessage(workerData)"
            ),
        summary
      )
    )
    const first = controller.request()
    await controller.cancel()
    const replacement = controller.request()
    expect(await first).toMatchObject(summary)
    expect(await replacement).toMatchObject(summary)
  })

  it('keeps repo findings from a finished source when a later source times out', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { parentPort } from 'node:worker_threads';
      parentPort.postMessage({ type: 'source-complete', source: { name: 'scanSkills', status: 'complete' }, findings: { worktrees: [{ path: '/wt', canonical: '/app' }], canonicalCheckouts: [{ path: '/app', repository: '1:2:3' }] } });
      parentPort.postMessage({ type: 'source-started', name: 'runLinter' });
      while (true) {}
    `),
      {},
      within(500)
    )
    await expect(task.result).rejects.toMatchObject({
      summary: {
        findings: {
          worktrees: [{ path: '/wt', canonical: '/app' }],
          canonicalCheckouts: [{ path: '/app', repository: '1:2:3' }]
        }
      }
    })
  })

  it('terminates a worker that exceeds its time budget', async () => {
    const task = api.startScanWorker(workerUrl('while(true) {}'), {}, within(100))
    await expect(task.result).rejects.toThrow(/time limit/)
  })

  it('lets a scan that keeps making progress run past the idle limit', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { parentPort, workerData } from 'node:worker_threads';
      for (let step = 0; step < 60; step++) { Atomics.add(workerData.steps, 0, 1); ${wait}; }
      parentPort.postMessage({ outcome: 'complete', sources: [], completedAt: 'done' });
    `),
      {},
      { idleMs: 400, totalMs: 20_000 }
    )
    expect(await task.result).toMatchObject({ outcome: 'complete' })
  })

  it('stops a scan that made progress and then got stuck', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { workerData } from 'node:worker_threads';
      for (let step = 0; step < 5; step++) { Atomics.add(workerData.steps, 0, 1); ${wait}; }
      while (true) {}
    `),
      {},
      { idleMs: 300, totalMs: 60_000 }
    )
    await expect(task.result).rejects.toThrow(/time limit/)
  })

  it('stops a scan that never ends, whatever progress it reports', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { workerData } from 'node:worker_threads';
      while (true) { Atomics.add(workerData.steps, 0, 1); ${wait}; }
    `),
      {},
      { idleMs: 200, totalMs: 600 }
    )
    await expect(task.result).rejects.toThrow(/time limit/)
  })

  // A computer that slept, or a busy main process, wakes to one late check, not to a lost minute.
  it('does not count the time this thread was blocked against a scan', async () => {
    const task = api.startScanWorker(
      workerUrl(`
      import { parentPort, workerData } from 'node:worker_threads';
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      parentPort.postMessage({ outcome: 'complete', sources: [], completedAt: 'done' });
    `),
      {},
      within(1000)
    )
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200)
    expect(await task.result).toMatchObject({ outcome: 'complete' })
  })

  it('surfaces worker crashes rather than reporting a complete scan', async () => {
    const task = api.startScanWorker(workerUrl("throw new Error('fixture crash')"), {})
    await expect(task.result).rejects.toThrow('fixture crash')
  })

  it('coalesces requests and waits for cancellation before another scan starts', async () => {
    let started = 0
    let finish!: (value: ScanSummary) => void
    let releaseCancel!: () => void
    const controller = api.createScanController(() => {
      started++
      return {
        result: new Promise((resolve) => {
          finish = resolve
        }),
        cancel: () =>
          new Promise((resolve) => {
            releaseCancel = resolve
          })
      }
    })
    const first = controller.request()
    expect(controller.request()).toBe(first)
    expect(started).toBe(1)
    const cancelled = controller.cancel()
    await Promise.resolve()
    releaseCancel()
    finish(summary)
    await cancelled
    const second = controller.request()
    expect(started).toBe(2)
    const replacement = { ...summary, completedAt: '2026-10-20T00:00:00.000Z' }
    finish(replacement)
    expect(await first).toEqual(replacement)
    expect(await second).toEqual(replacement)
  })

  it('ignores a superseded worker rejection that arrives after its replacement starts', async () => {
    let failOld!: (error: Error) => void
    let finishNew!: (value: ScanSummary) => void
    let started = 0
    const controller = api.createScanController(() => ({
      result: new Promise<ScanSummary>((resolve, reject) => {
        if (started++ === 0) failOld = reject
        else finishNew = resolve
      }),
      cancel: async () => undefined
    }))
    const first = controller.request()
    await controller.cancel()
    const second = controller.request()
    failOld(new Error('Scan cancelled after folder permissions changed'))
    finishNew(summary)
    expect(await first).toEqual(summary)
    expect(await second).toEqual(summary)
  })

  it('keeps the running worker and its callers if termination fails', async () => {
    let finish!: (value: ScanSummary) => void
    let started = 0
    const controller = api.createScanController(() => {
      started++
      return {
        result: new Promise<ScanSummary>((resolve) => (finish = resolve)),
        cancel: async () => {
          throw new Error('Worker termination failed')
        }
      }
    })
    const first = controller.request()
    await expect(controller.cancel()).rejects.toThrow('Worker termination failed')
    expect(controller.request()).toBe(first)
    expect(started).toBe(1)
    finish(summary)
    expect(await first).toEqual(summary)
  })

  it('delivers a result that arrived while a failed termination was pending', async () => {
    let finish!: (value: ScanSummary) => void
    let failCancellation!: (error: Error) => void
    const controller = api.createScanController(() => ({
      result: new Promise<ScanSummary>((resolve) => (finish = resolve)),
      cancel: () => new Promise<void>((_resolve, reject) => (failCancellation = reject))
    }))
    const scanning = controller.request()
    const cancelling = controller.cancel()
    await Promise.resolve()
    finish(summary)
    await Promise.resolve()
    failCancellation(new Error('Worker termination failed'))
    await expect(cancelling).rejects.toThrow('Worker termination failed')
    expect(await scanning).toEqual(summary)
  })

  it('reports replacement startup failures to waiting callers and allows a later retry', async () => {
    let interrupt!: (error: Error) => void
    let started = 0
    const controller = api.createScanController(() => {
      started++
      if (started === 2) throw new Error('Replacement could not start')
      return {
        result:
          started === 1
            ? new Promise<ScanSummary>((_resolve, reject) => (interrupt = reject))
            : Promise.resolve(summary),
        cancel: async () => interrupt(new Error('Cancelled'))
      }
    })
    const first = controller.request()
    await controller.cancel()
    const replacement = controller.request()
    await expect(first).rejects.toThrow('Replacement could not start')
    await expect(replacement).rejects.toThrow('Replacement could not start')
    expect(await controller.request()).toEqual(summary)
  })
})
