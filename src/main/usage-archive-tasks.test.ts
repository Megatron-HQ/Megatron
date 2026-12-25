import { describe, expect, it } from 'vitest'
import { startArchiveTask } from './usage-archive-tasks'

const worker = (body: string): URL =>
  new URL(
    `data:text/javascript,${encodeURIComponent(
      `import { parentPort, workerData } from 'node:worker_threads'; ${body}`
    )}`
  )
const health = { task: 'health', archivePath: '/data/usage-history.db' } as const

describe('running archive work off the main thread', () => {
  it('hands the worker its request and returns its answer', async () => {
    const task = startArchiveTask(
      worker(`parentPort.postMessage({ ok: true, value: workerData.request })`),
      health
    )
    expect(await task.result).toEqual(health)
  })

  it('keeps the reason a request failed', async () => {
    const task = startArchiveTask(
      worker(`parentPort.postMessage({ ok: false, code: 'disk_full', message: 'No space' })`),
      health
    )
    await expect(task.result).rejects.toMatchObject({
      name: 'ArchiveError',
      code: 'disk_full',
      message: 'No space'
    })
  })

  it.each([
    ['throws', `throw new Error('broken')`],
    ['exits without answering', `process.exit(0)`]
  ])('fails instead of waiting forever when the worker %s', async (_name, body) => {
    await expect(startArchiveTask(worker(body), health).result).rejects.toMatchObject({
      code: 'unexpected'
    })
  })

  // Stopping a worker while SQLite's native code loads aborts the whole app (scan-all.ts).
  it('lets an exiting app wait until the worker has loaded SQLite', async () => {
    const task = startArchiveTask(
      worker(`setTimeout(() => {
        Atomics.store(workerData.databaseLoaded, 0, 1)
        Atomics.notify(workerData.databaseLoaded, 0)
        setTimeout(() => parentPort.postMessage({ ok: true, value: 'ok' }), 100)
      }, 100)`),
      health
    )
    let answered = false
    void task.result.then(() => (answered = true))
    const startedAt = performance.now()
    task.waitForDatabaseLoad()
    expect(performance.now() - startedAt).toBeGreaterThan(50)
    expect(answered).toBe(false)
    await task.result
  })
})
