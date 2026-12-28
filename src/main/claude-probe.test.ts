import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveClaudeCommand } from './claude-cli'
import { CLAUDE_NOT_FOUND_MESSAGE, runClaude, type RunClaudeResult } from './claude-process'
import { probeClaudeCli } from './claude-probe'

vi.mock('./claude-cli')
vi.mock('./claude-process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./claude-process')>()),
  runClaude: vi.fn()
}))

const command = (prefixArguments: string[] = []): ReturnType<typeof resolveClaudeCommand> => ({
  executable: '/Users/pat-example/.local/bin/claude',
  prefixArguments,
  environment: {}
})
const answers = (result: RunClaudeResult): void =>
  void vi.mocked(runClaude).mockResolvedValue(result)
const probe = (held = false): ReturnType<typeof probeClaudeCli> =>
  probeClaudeCli({ workingDirectory: '/data', held })

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(resolveClaudeCommand).mockReturnValue(command())
})

describe('probeClaudeCli', () => {
  it('reads the version of a native install', async () => {
    answers({ ok: true, stdout: '2.1.326 (Claude Code)\n' })
    expect(await probe()).toEqual({ status: 'found', install: 'native', version: '2.1.326' })
    expect(runClaude).toHaveBeenCalledWith(['--version'], expect.objectContaining({ cwd: '/data' }))
  })

  it('tells an npm install apart', async () => {
    vi.mocked(resolveClaudeCommand).mockReturnValue(command(['/lib/cli.js']))
    answers({ ok: true, stdout: '2.1.326 (Claude Code)' })
    expect(await probe()).toMatchObject({ install: 'npm' })
  })

  it.each([
    '/usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
    'C:\\Users\\pat-example\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe'
  ])('knows the native program inside the npm package: %s', async (executable) => {
    vi.mocked(resolveClaudeCommand).mockReturnValue({
      executable,
      prefixArguments: [],
      environment: {}
    })
    answers({ ok: true, stdout: '2.1.358 (Claude Code)' })
    expect(await probe()).toEqual({ status: 'found', install: 'npm', version: '2.1.358' })
  })

  it('never runs anything while the Claude Code folder is held or no CLI is found', async () => {
    expect(await probe(true)).toEqual({ status: 'held', install: null, version: null })
    vi.mocked(resolveClaudeCommand).mockReturnValue(null)
    expect(await probe()).toEqual({ status: 'not_found', install: null, version: null })
    expect(runClaude).not.toHaveBeenCalled()
  })

  it('gives a fixed status instead of what a failing CLI printed', async () => {
    answers({ ok: false, error: '/Users/pat-example/.claude is locked' })
    expect(await probe()).toEqual({ status: 'failed', install: 'native', version: null })
    answers({ ok: false, error: CLAUDE_NOT_FOUND_MESSAGE })
    expect(await probe()).toMatchObject({ status: 'not_found' })
    vi.mocked(runClaude).mockImplementation(async (_args, { timeoutMessage }) => ({
      ok: false,
      error: timeoutMessage
    }))
    expect(await probe()).toMatchObject({ status: 'timed_out' })
  })

  it('leaves the version out when the output is not one', async () => {
    answers({ ok: true, stdout: 'Welcome back pat-example' })
    expect(await probe()).toEqual({ status: 'found', install: 'native', version: null })
  })
})
