import { describe, expect, it } from 'vitest'
import { createUsageReader, type UsageReader } from './usage-reader'

const request = { read: 'mcp-servers', check: null } as const
const PREAMBLE = `import { parentPort, threadId, workerData } from 'node:worker_threads';
  const loaded = () => { Atomics.store(workerData.databaseLoaded, 0, 1); Atomics.notify(workerData.databaseLoaded, 0) };
  const reply = (id, value) => parentPort.postMessage({ id, ok: true, value });`
const reader = (body: string): UsageReader =>
  createUsageReader(
    new URL(`data:text/javascript,${encodeURIComponent(`${PREAMBLE} ${body}`)}`),
    () => ({ databasePath: 'index.db', archivePath: 'archive.db' })
  )
const ANSWERS_WITH_THREAD = `loaded(); parentPort.on('message', (message) => {
  if (message.close) return parentPort.close();
  reply(message.id, threadId) })`

describe('the usage reader', () => {
  it('answers each request with its own reply, whatever the order', async () => {
    const usage = reader(`const held = []; parentPort.on('message', (message) => {
      if (message.close) return parentPort.close();
      held.push(message.id);
      if (held.length === 2) for (const id of held.reverse()) reply(id, 'answer ' + id) })`)
    const answers = await Promise.all([usage.read(request), usage.read(request)])
    expect(new Set(answers).size).toBe(2)
    expect(answers).toEqual([...answers].sort())
    await usage.close()
  })

  it('keeps one worker for all requests', async () => {
    const usage = reader(ANSWERS_WITH_THREAD)
    expect(await usage.read(request)).toBe(await usage.read(request))
    await usage.close()
  })

  it('reports a failed read and stays usable', async () => {
    const usage = reader(`let first = true; parentPort.on('message', (message) => {
      if (message.close) return parentPort.close();
      if (first) { first = false; parentPort.postMessage({ id: message.id, ok: false, message: 'damaged' }) }
      else reply(message.id, 'fine') })`)
    await expect(usage.read(request)).rejects.toThrow('damaged')
    expect(await usage.read(request)).toBe('fine')
    await usage.close()
  })

  it.each([
    ['throws', `throw new Error('broken')`],
    ['exits without answering', `process.exit(0)`]
  ])(
    'rejects the waiting requests when the worker %s, and starts a new one',
    async (_name, end) => {
      const usage = reader(`parentPort.on('message', (message) => {
      if (message.close) return parentPort.close();
      ${end} })`)
      await expect(usage.read(request)).rejects.toThrow()
      await expect(usage.read(request)).rejects.toThrow()
      await usage.close()
    }
  )

  it('has released its files once it is closed, and opens them again when asked', async () => {
    const usage = reader(`const alive = new Int32Array(workerData.databaseLoaded.buffer);
      ${ANSWERS_WITH_THREAD}`)
    const before = await usage.read(request)
    await usage.close()
    expect(await usage.read(request)).not.toBe(before)
    await usage.close()
  })

  it('closes at once when it never started', async () => {
    await reader(ANSWERS_WITH_THREAD).close()
  })

  // Stopping a worker while SQLite's native code loads aborts the whole app (scan-all.ts).
  it('lets an exiting app wait until the worker has loaded SQLite', async () => {
    const usage = reader(`setTimeout(() => { loaded();
      parentPort.on('message', (message) => message.close ? parentPort.close() : reply(message.id, 1)) }, 100)`)
    const answer = usage.read(request)
    const startedAt = performance.now()
    usage.waitForDatabaseLoad()
    expect(performance.now() - startedAt).toBeGreaterThan(50)
    await answer
    await usage.close()
    usage.waitForDatabaseLoad()
  })
})
