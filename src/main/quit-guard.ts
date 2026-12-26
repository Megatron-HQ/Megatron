import type { QuitState } from '../shared/ipc'

export const QUIT_WAIT_MS = 10_000
const SEVERAL_CHANGES = 'changes'

export type QuitAnswer = 'wait' | 'quit'

export interface QuitGuardOptions {
  // What each running change is called, e.g. "plugin update".
  running: () => string[]
  // Resolves once nothing in running() is left.
  idle: () => Promise<void>
  broadcast: (state: QuitState | null) => void
  // Brings the window that shows the state forward; false when no window can show it.
  showWindow: () => boolean
  // The signal takes the question away once its answer no longer matters.
  askNatively: (signal: AbortSignal) => Promise<QuitAnswer>
}

export interface QuitGuard {
  // True when the quit has to wait; `proceed` then runs once it may go on.
  holds(proceed: () => void): boolean
  state(): QuitState | null
  keepWaiting(): void
  quitAnyway(): void
  // The window crashed, and any question in it with it.
  windowLost(): void
  // The computer is shutting down, which Megatron never delays.
  sessionEnding(): void
}

interface Hold {
  proceed: () => void
  timer: ReturnType<typeof setTimeout>
  question: AbortController | null
}

// Quitting stops a `claude` command that is still running, which could leave a plugin or MCP change
// half-made. So a quit waits for it, and asks only when that takes long.
export function createQuitGuard({
  running,
  idle,
  broadcast,
  showWindow,
  askNatively
}: QuitGuardOptions): QuitGuard {
  let hold: Hold | null = null
  let state: QuitState | null = null
  let quitChosen = false
  let shuttingDown = false

  function setPhase(phase: QuitState['phase']): void {
    const actions = running()
    state = { phase, action: actions.length === 1 ? actions[0] : SEVERAL_CHANGES }
    broadcast(state)
  }

  function withdrawQuestion(): void {
    hold?.question?.abort()
    if (hold) hold.question = null
  }

  function drop(): void {
    if (!hold) return
    clearTimeout(hold.timer)
    withdrawQuestion()
    hold = null
    state = null
    broadcast(null)
  }

  function release(): void {
    const proceed = hold?.proceed
    drop()
    proceed?.()
  }

  function ask(): void {
    setPhase('asking')
    if (!showWindow()) askOutsideWindow()
  }

  function askOutsideWindow(): void {
    if (!hold) return
    withdrawQuestion()
    const question = new AbortController()
    hold.question = question
    void askNatively(question.signal).then((answer) => {
      if (question.signal.aborted) return
      if (answer === 'quit') quitAnyway()
      else keepWaiting()
    })
  }

  async function releaseWhenIdle(waiting: Hold): Promise<void> {
    while (running().length > 0) await idle()
    if (hold === waiting) release()
  }

  function keepWaiting(): void {
    if (state?.phase !== 'asking') return
    withdrawQuestion()
    setPhase('kept')
  }

  function quitAnyway(): void {
    if (state === null || state.phase === 'waiting') return
    quitChosen = true
    // The choice covers only the changes running now, in case the quit itself doesn't happen.
    void idle().then(() => (quitChosen = false))
    release()
  }

  return {
    holds(proceed) {
      if (shuttingDown || quitChosen) return false
      if (hold) {
        // The window still offers "Quit anyway", so only without one is the question repeated.
        if (state?.phase === 'kept' && !showWindow()) {
          setPhase('asking')
          askOutsideWindow()
        }
        return true
      }
      if (running().length === 0) return false
      hold = { proceed, timer: setTimeout(ask, QUIT_WAIT_MS), question: null }
      setPhase('waiting')
      void releaseWhenIdle(hold)
      return true
    },
    state: () => state,
    keepWaiting,
    quitAnyway,
    windowLost() {
      if (state?.phase === 'asking') ask()
    },
    // Dropped, not released: the held request may be an update's restart, and a shutdown must not
    // start an installer.
    sessionEnding() {
      shuttingDown = true
      drop()
    }
  }
}
