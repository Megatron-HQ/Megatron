import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuitState } from '../shared/ipc'
import { createQuitGuard, QUIT_WAIT_MS, type QuitAnswer, type QuitGuard } from './quit-guard'

let running: string[]
let idleWaiters: (() => void)[]
let broadcast: ReturnType<typeof vi.fn<(state: QuitState | null) => void>>
let windowCanAsk: boolean
let nativeQuestion: { signal: AbortSignal; answer: (answer: QuitAnswer) => void } | null
let nativeQuestions: number
let proceed: ReturnType<typeof vi.fn<() => void>>
let guard: QuitGuard

// Lets every waiter on an already settled promise run.
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

async function finish(label: string): Promise<void> {
  running = running.filter((action) => action !== label)
  if (running.length === 0) for (const resolve of idleWaiters.splice(0)) resolve()
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  running = ['plugin update']
  idleWaiters = []
  broadcast = vi.fn()
  windowCanAsk = true
  nativeQuestion = null
  nativeQuestions = 0
  proceed = vi.fn()
  guard = createQuitGuard({
    running: () => running,
    idle: () =>
      running.length === 0
        ? Promise.resolve()
        : new Promise((resolve) => idleWaiters.push(resolve)),
    broadcast,
    showWindow: () => windowCanAsk,
    askNatively: (signal) => {
      nativeQuestions += 1
      return new Promise((answer) => (nativeQuestion = { signal, answer }))
    }
  })
})

afterEach(() => vi.useRealTimers())

describe('with nothing running', () => {
  it('lets Megatron quit at once', () => {
    running = []
    expect(guard.holds(proceed)).toBe(false)
    expect(broadcast).not.toHaveBeenCalled()
  })
})

describe('while a change runs', () => {
  it('holds the quit and says what it is waiting for', () => {
    expect(guard.holds(proceed)).toBe(true)
    expect(guard.state()).toEqual({ phase: 'waiting', action: 'plugin update' })
    expect(broadcast).toHaveBeenLastCalledWith({ phase: 'waiting', action: 'plugin update' })
  })

  it('names several changes together', () => {
    running = ['plugin update', 'MCP server change']
    guard.holds(proceed)
    expect(guard.state()?.action).toBe('changes')
  })

  it('quits by itself as soon as the change finishes', async () => {
    guard.holds(proceed)
    await finish('plugin update')
    expect(proceed).toHaveBeenCalledOnce()
    expect(guard.state()).toBeNull()
    expect(broadcast).toHaveBeenLastCalledWith(null)
    expect(guard.holds(proceed)).toBe(false)
  })

  it('never asks once the change has finished', async () => {
    guard.holds(proceed)
    await finish('plugin update')
    await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS)
    expect(guard.state()).toBeNull()
  })

  it('waits for a change that started while it was already waiting', async () => {
    guard.holds(proceed)
    running = ['MCP server change']
    for (const resolve of idleWaiters.splice(0)) resolve()
    await settle()
    expect(proceed).not.toHaveBeenCalled()
    await finish('MCP server change')
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('keeps the first request when asked to quit again, without skipping the wait', async () => {
    const second = vi.fn()
    guard.holds(proceed)
    expect(guard.holds(second)).toBe(true)
    expect(guard.state()?.phase).toBe('waiting')
    await finish('plugin update')
    expect(proceed).toHaveBeenCalledOnce()
    expect(second).not.toHaveBeenCalled()
  })
})

describe('when the change outlasts the wait', () => {
  beforeEach(async () => {
    guard.holds(proceed)
    await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS - 1)
    expect(guard.state()?.phase).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
  })

  it('asks after the wait', () => {
    expect(guard.state()).toEqual({ phase: 'asking', action: 'plugin update' })
    expect(proceed).not.toHaveBeenCalled()
  })

  it('does not ask twice when asked to quit again', () => {
    const announced = broadcast.mock.calls.length
    expect(guard.holds(proceed)).toBe(true)
    expect(broadcast).toHaveBeenCalledTimes(announced)
  })

  it('quits at once on "Quit anyway", and only once', async () => {
    guard.quitAnyway()
    expect(proceed).toHaveBeenCalledOnce()
    expect(guard.holds(proceed)).toBe(false)
    await finish('plugin update')
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('protects later changes when "Quit anyway" did not end in a quit', async () => {
    guard.quitAnyway()
    await finish('plugin update')
    running = ['MCP server change']
    expect(guard.holds(proceed)).toBe(true)
  })

  it('goes on waiting on "Keep waiting", then quits when the change finishes', async () => {
    guard.keepWaiting()
    expect(guard.state()?.phase).toBe('kept')
    await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS * 2)
    expect(guard.state()?.phase).toBe('kept')
    await finish('plugin update')
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('does not repeat the question when asked to quit again after "Keep waiting"', () => {
    guard.keepWaiting()
    expect(guard.holds(proceed)).toBe(true)
    expect(guard.state()?.phase).toBe('kept')
    expect(nativeQuestions).toBe(0)
  })

  it('asks on its own when the window showing the question is lost', async () => {
    windowCanAsk = false
    guard.windowLost()
    expect(nativeQuestions).toBe(1)
    nativeQuestion?.answer('quit')
    await settle()
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('can still quit anyway after "Keep waiting"', () => {
    guard.keepWaiting()
    guard.quitAnyway()
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('leaves the question to the window when one can show it', () => {
    expect(nativeQuestions).toBe(0)
  })
})

describe('when no window can show the question', () => {
  beforeEach(async () => {
    windowCanAsk = false
    guard.holds(proceed)
    await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS)
  })

  it('asks on its own and quits on "Quit anyway"', async () => {
    nativeQuestion?.answer('quit')
    await settle()
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('goes on waiting on "Keep waiting"', async () => {
    nativeQuestion?.answer('wait')
    await settle()
    expect(guard.state()?.phase).toBe('kept')
    expect(proceed).not.toHaveBeenCalled()
  })

  it('takes the question away when the change finishes, and ignores its late answer', async () => {
    await finish('plugin update')
    expect(nativeQuestion?.signal.aborted).toBe(true)
    nativeQuestion?.answer('quit')
    await settle()
    expect(proceed).toHaveBeenCalledOnce()
  })

  it('asks again when asked to quit again after "Keep waiting"', () => {
    guard.keepWaiting()
    guard.holds(proceed)
    expect(nativeQuestions).toBe(2)
    expect(guard.state()?.phase).toBe('asking')
  })

  it('ignores an old answer once the question is asked again', async () => {
    const first = nativeQuestion
    guard.keepWaiting()
    guard.holds(proceed)
    first?.answer('quit')
    await settle()
    expect(proceed).not.toHaveBeenCalled()
    expect(guard.state()?.phase).toBe('asking')
  })
})

describe('when a window is lost with no question showing', () => {
  it('asks nothing', () => {
    guard.windowLost()
    guard.holds(proceed)
    guard.windowLost()
    expect(guard.state()?.phase).toBe('waiting')
    expect(nativeQuestions).toBe(0)
  })
})

describe('answers nobody was asked for', () => {
  it('ignores both answers when nothing is being held', () => {
    guard.keepWaiting()
    guard.quitAnyway()
    expect(broadcast).not.toHaveBeenCalled()
    expect(guard.holds(proceed)).toBe(true)
  })

  it('ignores both answers before the question is asked', () => {
    guard.holds(proceed)
    guard.keepWaiting()
    guard.quitAnyway()
    expect(guard.state()?.phase).toBe('waiting')
    expect(proceed).not.toHaveBeenCalled()
  })
})

describe('when the computer shuts down', () => {
  it('does not hold the quit', () => {
    guard.sessionEnding()
    expect(guard.holds(proceed)).toBe(false)
  })

  // The held request may be "Update and restart", and a shutdown must not start an installer.
  it('drops a quit it was already holding without running it', async () => {
    guard.holds(proceed)
    guard.sessionEnding()
    expect(guard.state()).toBeNull()
    expect(guard.holds(proceed)).toBe(false)
    await finish('plugin update')
    expect(proceed).not.toHaveBeenCalled()
  })
})
